"""Worker primitives for the durable AXE execution kernel.

It runs separately from FastAPI. Keeping long agent work out of the API
process prevents it from starving health/chat endpoints.
"""
from __future__ import annotations

import asyncio
import contextlib
import json
import logging
import os
import socket
import time
from collections.abc import Awaitable, Callable
from typing import Any

from agent_loop import ApprovalRequired
from provider_router import WaitingForCapacity
from task_runtime import TaskRepository

try:  # agent_loop levert deze klasse volgens het gedeelde contract.
    from agent_loop import TaskCancelled
except ImportError:  # pragma: no cover
    # Vangnet zodat dit bestand importeerbaar blijft zolang agent_loop hem nog
    # niet heeft. Zodra hij er staat, wint de echte import hierboven vanzelf.
    class TaskCancelled(Exception):
        """Een taak is onderweg geannuleerd; de lus is netjes gestopt."""

log = logging.getLogger("axe_task_worker")

DEFAULT_CONCURRENCY = 10
# Hoe lang een zware taak wacht als alle DAX-slots bezet zijn.
DAX_DEFER_SECONDS = int(os.environ.get("AXE_DAX_DEFER_SECONDS", "20"))
CONCURRENCY_MAX = 10


def concurrency_count(gevraagd: int | None = None, env: str | None = None) -> int:
    """Aantal slots: default 10, nooit boven CONCURRENCY_MAX, nooit onder 1."""
    raw = gevraagd if gevraagd is not None else int(
        env if env is not None else os.environ.get("AXE_TASK_CONCURRENCY", str(DEFAULT_CONCURRENCY))
    )
    return max(1, min(int(raw), CONCURRENCY_MAX))

TaskHandler = Callable[[dict[str, Any], "TaskContext"], Awaitable[dict[str, Any]]]

# Oude rijen in core_tasks hadden 'code'/'trading'/'research' als capability.
# Alleen `agentic` had een handler (gemeten 25 sep: no_handler). Die namen
# gaan naar dezelfde lus; northsea_desk heeft zijn eigen drafts-only pad.
AGENTIC_ALIASSEN = ("code", "trading", "research", "browser", "build", "computer_use", "general", "chat")


def kies_handler(handlers: dict[str, TaskHandler], capability: str | None) -> TaskHandler | None:
    cap = capability or "general"
    if cap in handlers:
        return handlers[cap]
    if cap in AGENTIC_ALIASSEN:
        return handlers.get("agentic")
    return None

# Hetzelfde geval, alleen gezien via de repo: iemand heeft de taak op
# 'cancelled' gezet terwijl wij hem draaiden, dus require_transition weigert
# elke volgende overgang. Dat is geen fout van de handler en zeker geen reden
# om te retryen -- de taak is met opzet gestopt.
CANCELLED_TRANSITION_PREFIX = "invalid task transition: cancelled ->"


def is_cancelled_race(exc: BaseException) -> bool:
    """True als deze fout betekent: de taak is onder ons vandaan geannuleerd."""
    return isinstance(exc, ValueError) and str(exc).startswith(CANCELLED_TRANSITION_PREFIX)


# Hoe vaak de agent-lus hoogstens echt naar de status van zijn eigen taak vraagt.
STOP_CHECK_SECONDS = 5.0


def normalize_agent_result(value: Any) -> str:
    """Turn OpenHands' several finish envelopes into one AXE-facing message."""
    if isinstance(value, dict):
        if value.get("name") == "finish":
            params = value.get("parameters") or {}
            return str(params.get("message") or value.get("message") or "").strip()
        return str(value.get("message") or value.get("response") or value.get("result") or "").strip()
    text = str(value or "").strip()
    if not text:
        return ""
    try:
        decoded = json.loads(text)
    except (json.JSONDecodeError, TypeError):
        return text
    normalized = normalize_agent_result(decoded)
    return normalized or text


def verification_evidence(result: dict[str, Any]) -> dict[str, Any]:
    """Only claim checks for evidence the worker actually possesses.

    The openhands_run_identified check only applies when a handler's result
    actually claims to come from OpenHands (the key is present at all) —
    task_manage_handler's results have no such key and would otherwise fail
    verification for every non-agentic task, forever.
    """
    # A handler that proved its own work outranks anything inferable here.
    # agent_loop runs a command that demonstrates the result exists and puts the
    # outcome in result["verification"]; re-deriving a verdict from the shape of
    # the dict would only ever weaken it. Before this existed, the checks below
    # were the ONLY gate, and "is there a summary string?" passes for a plan that
    # built nothing — which is how a request to create an Obsidian vault
    # completed while creating no vault.
    proven = result.get("verification")
    if isinstance(proven, dict) and "passed" in proven:
        return proven

    checks = [{"name": "agent_result_present", "passed": bool(result.get("summary"))}]
    if "openhands_task_id" in result:
        checks.append({"name": "openhands_run_identified", "passed": bool(result.get("openhands_task_id"))})
    checks.append({"name": "result_persisted", "passed": True})
    return {"passed": all(item["passed"] for item in checks), "checks": checks}


def blokkade_uit_rapport(result: dict[str, Any]) -> dict[str, Any] | None:
    """Zegt de agent zelf dat hij vastzit of Luka nodig heeft? Dan is de taak niet klaar.

    Een bewezen "MILESTONE: blocked REASON: ..." of "MILESTONE: human REASON: ..."
    werd tot 11 okt als voltooid opgeslagen; alleen de missie wist beter. Nu
    wordt de taak zelf 'blocked' met de reden, zodat geen enkele lijst hem als
    gedaan toont.
    """
    try:
        from missies import lees_rapport
    except Exception:  # noqa: BLE001
        return None
    oordeel, toelichting = lees_rapport(str(result.get("summary") or ""))
    if oordeel == "blocked":
        return {"code": "agent_blocked", "message": toelichting or "The agent reported it is blocked."}
    if oordeel == "human":
        return {"code": "needs_human", "message": toelichting or "The agent needs a decision from Luka."}
    return None


def terugzetten_na_stop(repo: TaskRepository, task: dict[str, Any], context: Any, worker_id: str) -> bool:
    """Zet een lopende taak bij het stoppen van de worker terug in de rij.

    defer_core_task geeft de poging terug en werkt alleen met de eigen lease,
    dus een taak die intussen al verder was (verifying, cancelled) blijft
    gewoon staan. Faalt het, dan valt alles terug op het oude gedrag: de lease
    verloopt en een volgende claim pakt hem op.
    """
    token = (getattr(context, "task", None) or {}).get("lease_token") or task.get("lease_token")
    try:
        repo.defer(task["id"], worker_id, token, 5, "worker_restart")
        log.info("[task_worker] task %s back in the queue (worker stopping)", task["id"])
        return True
    except Exception as exc:  # noqa: BLE001 -- bij stoppen nooit zelf crashen
        log.warning("[task_worker] could not requeue %s on stop: %s", task["id"], exc)
        return False


async def _taakverslag(task: dict[str, Any], status: str, result: dict[str, Any] | None = None,
                       error: Any = None) -> None:
    """Geheugen terugschrijven (taak_verslag.py). Nooit een reden om te falen."""
    try:
        import taak_verslag
        from agent_loop import _db_voor_stoelen
        db = _db_voor_stoelen()
        if db is not None:
            await asyncio.to_thread(taak_verslag.schrijf, db, task, status, result, error)
    except Exception:  # noqa: BLE001
        pass


class TaskContext:
    def __init__(self, repo: TaskRepository, task: dict[str, Any], lease_seconds: int):
        self.repo = repo
        self.task = task
        self.lease_seconds = lease_seconds

    async def checkpoint(self, value: dict[str, Any]) -> None:
        self.task = await asyncio.to_thread(
            self.repo.heartbeat,
            self.task["id"],
            self.task["worker_id"],
            self.task["lease_token"],
            self.lease_seconds,
            value,
        )

    async def event(self, event_type: str, message: str, data: dict[str, Any] | None = None) -> None:
        await asyncio.to_thread(
            self.repo.append_event,
            self.task["id"],
            event_type,
            actor_type="axe",
            actor_id="axe",
            message=message,
            data=data,
        )


class TaskWorker:
    def __init__(
        self,
        repo: TaskRepository,
        handlers: dict[str, TaskHandler],
        *,
        worker_id: str | None = None,
        lease_seconds: int = 60,
        dax: Any = None,
    ):
        self.repo = repo
        self.handlers = handlers
        self.worker_id = worker_id or f"{socket.gethostname()}:{id(self):x}"
        self.lease_seconds = lease_seconds
        # dax.DaxRegister, of None. Gezet = zware taken vragen eerst een slot.
        self.dax = dax
        # Het slot leeft net iets langer dan de lease en wordt met de heartbeat
        # verlengd. Crasht de worker, dan komt de capaciteit binnen ~2 leases vrij.
        self.slot_seconden = max(30, lease_seconds * 2)

    async def _dax_slot(self, task: dict[str, Any]) -> tuple[bool, bool]:
        """(mag draaien, heeft een slot). Geen DAX of geen zware taak = altijd door."""
        if self.dax is None:
            return True, False
        from dax import zwaar
        if not zwaar(task):
            return True, False
        agent = str(task.get("assignee") or (task.get("payload") or {}).get("agent") or "axe")
        try:
            from agent_workspace import dax_voor, laad_workspace
            dax_id = dax_voor(laad_workspace(agent))
        except Exception:
            dax_id = None
        gekregen = await asyncio.to_thread(
            self.dax.slot, task["id"], dax_id, self.worker_id, lease_seconds=self.slot_seconden,
        )
        return gekregen, gekregen

    async def run_once(self) -> bool:
        task = await asyncio.to_thread(self.repo.claim, self.worker_id, self.lease_seconds)
        if not task:
            return False
        mag, heeft_slot = await self._dax_slot(task)
        if not mag:
            # Vol. Terug in de rij zonder dat het een poging kost; zodra er een
            # slot vrijkomt pakt een volgende claim hem op. Geen werk gedaan,
            # dus False: dit slot zakt in zijn gewone wachttempo.
            await asyncio.to_thread(
                self.repo.defer, task["id"], self.worker_id, task["lease_token"], DAX_DEFER_SECONDS,
            )
            return False
        try:
            return await self._draai(task, heeft_slot)
        finally:
            if heeft_slot:
                with contextlib.suppress(Exception):
                    await asyncio.to_thread(self.dax.geef_vrij, task["id"])

    async def _draai(self, task: dict[str, Any], heeft_slot: bool = False) -> bool:
        handler = kies_handler(self.handlers, task.get("capability") or "general")
        if not handler and task.get("capability") == "planner" and hasattr(self.repo, "geef_terug_aan_planner"):
            # Van de Planner op de Mac, niet van ons: teruggeven i.p.v. laten falen.
            terug = await asyncio.to_thread(
                self.repo.geef_terug_aan_planner, task["id"], self.worker_id, task["lease_token"],
            )
            if terug:
                return False
        if not handler:
            await asyncio.to_thread(
                self.repo.transition,
                task["id"],
                "failed",
                worker_id=self.worker_id,
                lease_token=task["lease_token"],
                error={"code": "no_handler", "message": f"No handler for {task.get('capability') or 'general'}"},
            )
            await _taakverslag(task, "failed", error={"code": "no_handler",
                                                      "message": f"geen handler voor {task.get('capability') or 'general'}"})
            return True

        context = TaskContext(self.repo, task, self.lease_seconds)
        heartbeat = asyncio.create_task(self._keep_lease(context, heeft_slot))
        try:
            result = await handler(task, context)
            verifying = await asyncio.to_thread(
                self.repo.transition,
                task["id"],
                "verifying",
                worker_id=self.worker_id,
                lease_token=context.task["lease_token"],
                checkpoint=context.task.get("checkpoint") or {},
                result=result,
            )
            context.task = verifying
            evidence = verification_evidence(result)
            if not evidence["passed"]:
                raise RuntimeError("worker result did not satisfy its verification recipe")
            await context.event(
                "verification.passed",
                "AXE verified the persisted coding-agent evidence.",
                evidence,
            )
            geblokkeerd = blokkade_uit_rapport(result)
            if geblokkeerd is not None:
                # Bewezen dat hij het probeerde, maar hij zit vast: dat is GEEN
                # voltooide taak. 'blocked' met de reden; de missie neemt het over.
                await context.event("task.blocked", geblokkeerd["message"][:500], geblokkeerd)
                await asyncio.to_thread(
                    self.repo.transition,
                    task["id"],
                    "blocked",
                    worker_id=self.worker_id,
                    lease_token=context.task["lease_token"],
                    checkpoint=context.task.get("checkpoint") or {},
                    result={**result, "verification": evidence, "outcome": geblokkeerd["code"]},
                    error=geblokkeerd,
                )
                return True
            await asyncio.to_thread(
                self.repo.transition,
                task["id"],
                "completed",
                worker_id=self.worker_id,
                lease_token=context.task["lease_token"],
                checkpoint=context.task.get("checkpoint") or {},
                result={**result, "verification": evidence},
            )
            # 18 nov: elke AI-sessie eindigt met een regel in het gedeelde log.
            # 19 nov (punt 4): dat is nu een verslag -- gedaan / werkte / faalde /
            # besluit / volgende -- en het komt er ook bij een mislukte taak.
            await _taakverslag(task, "completed", result)
        except ApprovalRequired:
            # The handler already parked this task in waiting_approval and gave
            # up its lease. Falling through to the generic branch below would
            # overwrite that with retrying/failed and lose the pending question.
            log.info("[task_worker] task %s is waiting for approval", task["id"])
        except WaitingForCapacity as wacht:
            # Geen rode 'Taak mislukt': terug in de rij tot een stoel of API kan.
            log.info("[task_worker] task %s waiting for capacity (%ss)", task["id"], wacht.retry_after_s)
            await context.event(
                "task.deferred",
                str(wacht)[:500],
                {"retry_after_s": wacht.retry_after_s,
                 # Stoelfouten eerst: met [:8] vielen ze altijd achter de afkoelende API's weg.
                 "errors": ([e for e in wacht.errors if e.startswith("seat/")]
                            + [e for e in wacht.errors if not e.startswith("seat/")])[:10]},
            )
            await asyncio.to_thread(
                self.repo.defer,
                task["id"], self.worker_id, context.task.get("lease_token") or task.get("lease_token"),
                wacht.retry_after_s, "provider_capacity",
            )
        except asyncio.CancelledError:
            # De worker stopt (deploy, herstart, SIGTERM) terwijl deze taak loopt.
            # Gevonden live 9 nov: een autodeploy herstartte de worker twee
            # minuten nadat hij een taak op zijn laatste poging pakte; de lease
            # verliep en claim_next_core_task maakte er 'worker_lost' van. Een
            # herstart is geen fout van de taak: terug in de rij, poging terug.
            # Blokkerend aangeroepen, want deze coroutine is net geannuleerd en
            # een volgende await zou meteen weer afbreken.
            terugzetten_na_stop(self.repo, task, context, self.worker_id)
            raise
        except TaskCancelled:
            # Annuleren is geen mislukking. De taak staat al op 'cancelled' en
            # heeft geen lease meer; verifying of retrying proberen zou alleen
            # maar een "invalid task transition" opleveren en de taak daarna
            # opnieuw in de wachtrij zetten -- precies wat de gebruiker net
            # afzette.
            log.info("[task_worker] task %s was cancelled while it ran", task["id"])
        except Exception as exc:
            if is_cancelled_race(exc):
                # Dezelfde situatie, alleen zag de repo het eerder dan de lus.
                log.info("[task_worker] task %s was cancelled while it ran", task["id"])
                return True
            target = "retrying" if task["attempt"] < task["max_attempts"] else "failed"
            latest_checkpoint = context.task.get("checkpoint") or {}
            retried = await asyncio.to_thread(
                self.repo.transition,
                task["id"],
                target,
                worker_id=self.worker_id,
                lease_token=context.task["lease_token"],
                checkpoint=latest_checkpoint,
                error={"code": "handler_error", "message": str(exc)[:1000]},
            )
            if target == "failed":
                await _taakverslag(task, "failed", error={"code": "handler_error", "message": str(exc)[:1000]})
            if target == "retrying":
                await asyncio.to_thread(
                    self.repo.transition,
                    task["id"],
                    "queued",
                    checkpoint=retried.get("checkpoint") or latest_checkpoint,
                    error={"code": "handler_error", "message": str(exc)[:1000]},
                )
        finally:
            heartbeat.cancel()
            with contextlib.suppress(asyncio.CancelledError):
                await heartbeat
        return True

    async def _keep_lease(self, context: TaskContext, heeft_slot: bool = False) -> None:
        while True:
            await asyncio.sleep(max(5, self.lease_seconds // 3))
            if heeft_slot and self.dax is not None:
                # Het DAX-slot verloopt net als de lease; zolang de taak leeft, verlengen.
                with contextlib.suppress(Exception):
                    await asyncio.to_thread(
                        self.dax.slot, context.task["id"], None, self.worker_id,
                        lease_seconds=self.slot_seconden,
                    )
            try:
                await context.checkpoint(context.task.get("checkpoint") or {})
            except Exception as exc:
                # A heartbeat can arrive just after the task released its lease
                # on purpose -- parking for approval does exactly that. Dying
                # here would surface as a task failure in the `finally` that
                # awaits this coroutine, turning a normal pause into an error.
                log.debug("[task_worker] heartbeat skipped: %s", exc)
                return


async def agentic_handler(task: dict[str, Any], context: TaskContext) -> dict[str, Any]:
    """Run one durable action request as a real tool-using agent loop.

    This used to POST the whole request to the OpenHands sandbox once and store
    whatever text came back. That failed in two ways at the same time, and both
    are recorded in core_tasks:

      * The sandbox 504'd on every smoke test, so nothing ran at all.
      * When it did answer, a *plan* came back ("1. Create a folder named
        Trading, 2. Organize subfolders...") and the plan was filed as the
        finished work. No folder was ever created.

    A single request/response cannot do real work: looking at the result of a
    command and deciding what to do next IS the job. So the loop lives here now
    (see agent_loop.py), with a shell and a filesystem, and finishing requires
    running a command that proves the result exists.

    OpenHands stays reachable as a tool bridge for callers that ask for it by
    name; it is simply no longer the only road, and no longer a road that has to
    boot a sandbox before anything can happen.
    """
    from agent_loop import MAX_STEPS, ApprovalRequired, run_agent_loop

    request_text = str((task.get("payload") or {}).get("request") or task.get("goal") or "").strip()
    if not request_text:
        raise ValueError("task payload has no request")

    plan = await asyncio.to_thread(
        context.repo.create_step,
        task["id"],
        "execute_agent",
        "Execute the request with AXE's agent loop",
        step_order=0,
        kind="agent",
        input_data={"request": request_text},
    )
    await asyncio.to_thread(context.repo.update_step, plan["id"], "running")
    checkpoint = context.task.get("checkpoint") or {}
    await context.checkpoint({
        **checkpoint, "stage": "agent_running", "step_id": plan["id"],
    })
    await context.event(
        "axe.progress",
        f"AXE started working directly, with a budget of {MAX_STEPS} steps.",
    )

    async def on_event(kind: str, message: str, data: dict[str, Any] | None = None) -> None:
        # Every step is streamed, not just the outcome. Without this a task is a
        # black box for however long it runs, which is most of why the old one
        # felt like nothing was happening.
        await context.event(kind, message, data or {})

    # Commands Luka already approved on this task, so a resumed attempt runs
    # straight through what it stopped on last time instead of asking again.
    snapshot = await asyncio.to_thread(context.repo.get, task["id"])
    approved = tuple(
        str((a.get("metadata") or {}).get("command") or "")
        for a in ((snapshot or {}).get("approvals") or [])
        if a.get("status") == "approved" and (a.get("metadata") or {}).get("command")
    )
    if approved:
        await context.event(
            "axe.progress",
            f"Resuming with {len(approved)} approved command(s).",
        )
    # Vaste toestemming (Luka zei "altijd"): die commando's vraagt AXE niet meer.
    try:
        import vaste_toestemming
        from agent_loop import _db_voor_stoelen
        _db = _db_voor_stoelen()
        if _db is not None:
            approved = approved + await asyncio.to_thread(vaste_toestemming.lees, _db)
    except Exception:  # noqa: BLE001 -- zonder lijst vraagt AXE gewoon, zoals voorheen
        pass

    # Annuleren moet ONDERWEG aankomen. Zonder dit loopt een taak van een half
    # uur gewoon door nadat hij is afgezet, en pas aan het eind blijkt dat er
    # niets meer te schrijven valt. Daarom vraagt de lus dit zelf tussen de
    # stappen door.
    #
    # Goedkoop houden is hier het hele punt: één kolom van één rij (niet
    # repo.get, die haalt ook alle steps, approvals en events op), en hoogstens
    # eens per STOP_CHECK_SECONDS echt naar de database. De agent-lus mag dit
    # dus elke stap aanroepen zonder de database te belasten.
    laatste_check: dict[str, Any] = {"tijd": 0.0, "gestopt": False}

    async def should_stop() -> bool:
        nu = time.monotonic()
        if laatste_check["tijd"] and nu - laatste_check["tijd"] < STOP_CHECK_SECONDS:
            return bool(laatste_check["gestopt"])
        laatste_check["tijd"] = nu
        try:
            rows = await asyncio.to_thread(
                lambda: context.repo._db().table("core_tasks")
                .select("status").eq("id", task["id"]).limit(1).execute().data
            )
        except Exception as exc:  # noqa: BLE001 — een hapering mag niets afbreken
            log.debug("[task_worker] stop-check skipped: %s", exc)
            return bool(laatste_check["gestopt"])
        laatste_check["gestopt"] = bool(rows) and (rows[0] or {}).get("status") == "cancelled"
        return bool(laatste_check["gestopt"])

    try:
        # The durable task already carries the roster owner in assignee/payload.
        # Pass it into the loop: without this every background job used the
        # generic AXE prompt even though Home showed Developer/NorthSea/etc.
        agent_id = str(task.get("assignee") or (task.get("payload") or {}).get("agent") or "axe")
        from agent_workspace import WorkspaceOntbreekt, crew_voor, laad_workspace
        try:
            agent_ws = laad_workspace(agent_id)
        except WorkspaceOntbreekt:
            raise
        payload = task.get("payload") or {}
        pinned_device = payload.get("device") or agent_ws.get("preferred_device")
        # One writable sandbox per durable run. Parallel agents never share a
        # cwd anymore; artifacts/checkouts for one job cannot trample another.
        workspace_root = os.environ.get("AXE_TASK_WORKSPACES", "/opt/axe-task-workspaces")
        safe_agent = "".join(ch for ch in agent_id if ch.isalnum() or ch in "-_") or "axe"
        safe_task = "".join(ch for ch in str(task["id"]) if ch.isalnum() or ch in "-_")
        task_workspace = os.path.join(workspace_root, safe_agent, safe_task)
        try:
            os.makedirs(task_workspace, exist_ok=True)
        except OSError:
            pass
        branch_name = f"axe/{safe_agent}/{safe_task[:12]}"
        # 26 nov: werk aan de VPS zelf (eigen ronde, systemctl, ...) blijft op de VPS.
        from agent_workspace import draait_op_dax
        uitvoerder = await _dax_uitvoerder(agent_ws, safe_task, context) if draait_op_dax(task) else None
        if uitvoerder is not None:
            task_workspace = uitvoerder.werkmap
        await context.event("axe.progress", f"{agent_id} workspace ready.", {
            "agent": agent_id, "workspace": task_workspace, "branch": branch_name,
            "dax": uitvoerder.computer.id if uitvoerder is not None else None,
        })
        agent_request = request_text
        # DAX-bouw (dax_bouw.py): de developer werkt zoals Grok Bot in een eigen
        # worktree, en na de lus legt AXE vast, test, pusht en opent de PR.
        bouw_prep: dict[str, Any] | None = None
        bouw_repo = str(payload.get("repo") or "")
        if agent_id == "developer" and payload.get("dax_bouw") and uitvoerder is not None and bouw_repo:
            import dax_bouw
            from bouw_publiceer import github_token
            bouw_prep = await asyncio.to_thread(
                dax_bouw.voorbereid, uitvoerder, bouw_repo, str(task["id"]), github_token())
            if bouw_prep.get("fout"):
                raise RuntimeError(f"DAX build checkout failed: {bouw_prep['fout']}")
            uitvoerder.werkmap = bouw_prep["pad"]
            task_workspace = bouw_prep["pad"]
            branch_name = bouw_prep["branch"]
            await context.event("axe.progress", f"DAX build: {bouw_repo} on {branch_name}.", {
                "repo": bouw_repo, "branch": branch_name, "basis": bouw_prep.get("basis")})
            agent_request += dax_bouw.contract(bouw_prep, bouw_repo, payload.get("axon_taak"))
        elif agent_id == "developer":
            agent_request += (
                "\n\n[AXE execution contract] You own this coding run. Work in an isolated "
                f"checkout/worktree on branch {branch_name}. Inspect the target app/device first. "
                "Never edit the canonical orchestrator checkout in place. Build/test before commit. "
                "The integration target is orchestrator; push/merge remains subject to AXE approval "
                "rules and you must not claim it is live until that integration actually succeeds."
            )
        # Een missie kan de CrewAI-ronde uitzetten (payload.crew=False): de vaste
        # DAX-routines doen hun werk met een script op de eigen computer, en een
        # crew van ~185 MB op de VPS per ronde voegt daar alleen gepraat aan toe.
        crew_ids = crew_voor(agent_ws) if payload.get("crew", True) is not False else []
        if crew_ids:
            from crew_runner import run_crew
            await context.event("axe.progress", "CrewAI running from this agent's workspace.", {
                "agent": agent_id, "specialists": crew_ids,
            })
            crew_out = await asyncio.to_thread(run_crew, agent_request, None, None, crew_ids)
            status = crew_out.get("status")
            stuk = crew_out.get("result") or crew_out.get("error") or json.dumps(crew_out)[:4000]
            await context.event(
                "axe.progress",
                f"CrewAI {status}: {str(stuk)[:160]}",
                {"status": status, "specialists": crew_ids},
            )
            agent_request += (
                "\n\n[CrewAI workspace result]\n"
                f"status={status}\n{stuk}"
            )
        output = await run_agent_loop(
            agent_request, task["id"], on_event, approved,
            read_only=task.get("execution_mode") == "read",
            agent=agent_id,
            workspace=task_workspace,
            device=str(pinned_device) if pinned_device else None,
            should_stop=should_stop,
            dax=uitvoerder,
            alleen_gratis=payload.get("free_models") is True,
        )
        if bouw_prep is not None:
            import dax_bouw
            publicatie = await asyncio.to_thread(
                dax_bouw.afronden, uitvoerder, bouw_prep, bouw_repo,
                str(task.get("title") or "DAX build"), str(output.get("summary") or ""), str(task["id"]),
                taak=payload.get("axon_taak"))
            output = {**output, "publicatie": publicatie}
            regel = ("merged" if publicatie.get("gemerged") else
                     f"PR {publicatie['pr']}" if publicatie.get("pr") else
                     publicatie.get("reden") or "no PR")
            await context.event("axe.progress", f"DAX build {bouw_repo}: {regel}", {"publicatie": publicatie})
        await asyncio.to_thread(context.repo.update_step, plan["id"], "completed", output=output)
        await context.checkpoint({"stage": "agent_completed", "step_id": plan["id"]})
        await context.event(
            "axe.progress",
            f"AXE finished in {output.get('steps_used')} steps and proved the result.",
        )
        return output
    except ApprovalRequired as pause:
        # Not a failure: park the task and ask. request_approval flips it to
        # waiting_approval and drops the lease; deciding it puts the task back
        # to queued, so the worker resumes it on its own.
        await asyncio.to_thread(
            context.repo.update_step, plan["id"], "waiting_approval",
        )
        await asyncio.to_thread(
            context.repo.request_approval,
            task["id"],
            {
                "kind": "shell_command",
                "title": f"AXE wants to run: {pause.command[:120]}",
                "detail": (
                    f"This command {pause.reason}, so it is outside what AXE may "
                    f"do unattended.\n\nCommand:\n{pause.command}"
                ),
                "requested_by": "axe",
                "target_type": "task",
                "target_id": task["id"],
                "metadata": {"command": pause.command, "reason": pause.reason},
            },
        )
        raise
    except WaitingForCapacity:
        # Geen failed-stap: _draai parkeert de taak via defer_core_task.
        raise
    except TaskCancelled:
        # Afgebroken, niet mislukt. Een stap op 'failed' zou bij een volgende
        # poging ook nog eens door reset_steps_for_retry op pending gezet
        # worden, alsof er niets aan de hand was.
        await asyncio.to_thread(context.repo.update_step, plan["id"], "cancelled")
        raise
    except Exception as exc:
        await asyncio.to_thread(
            context.repo.update_step,
            plan["id"],
            "failed",
            error={"message": str(exc)[:1000]},
        )
        raise


async def _dax_uitvoerder(agent_ws: dict[str, Any], safe_task: str, context: TaskContext) -> Any:
    """Zet de DAX-computer van deze agent klaar, of None (dan: VPS zoals altijd).

    Alleen met AXE_DAX_ENABLED=1. Lukt het starten niet, dan faalt de taak --
    stilletjes terugvallen op de VPS zou betekenen dat werk op de verkeerde
    computer gebeurt terwijl Home iets anders laat zien.
    """
    from agent_workspace import dax_voor
    from dax import DAX_WORKSPACE, DaxRegister, DaxUitvoerder, dax_aan, runtime_voor
    dax_id = dax_voor(agent_ws)
    if not dax_id or not dax_aan():
        return None
    register = DaxRegister(context.repo._client_factory)
    computer = await asyncio.to_thread(register.haal, dax_id)
    if computer is None:
        raise RuntimeError(f"DAX {dax_id} is not registered (core_dax_computers)")
    runtime = runtime_voor(computer)
    try:
        start = await asyncio.to_thread(runtime.ensure_running, computer)
        await asyncio.to_thread(register.meld, dax_id, status="running")
    except Exception as exc:
        await asyncio.to_thread(register.meld, dax_id, status="error", fout=str(exc))
        raise
    werkmap = f"{DAX_WORKSPACE}/tasks/{safe_task}"
    await context.event("dax.ready", f"{dax_id} {start.get('action')}; working in {werkmap}", {
        "dax": dax_id, "action": start.get("action"), "workspace": werkmap,
    })
    return DaxUitvoerder(computer, runtime, werkmap)


AXE_CORE_DEFAULT_USER_ID = "acff7a12-1111-481d-a7a9-cc07583b8069-axe-core"


async def task_manage_handler(task: dict[str, Any], context: TaskContext) -> dict[str, Any]:
    """capability='task_manage' — the Task Agent's own work, distinct from
    'agentic' (which always delegates to the OpenHands coding sandbox). Most
    tasks created from the Tasks tab are plain tracked items ("remember to
    renew the domain"), not coding work; routing them through OpenHands would
    be dishonest (nothing there can act on them) and wasteful (spins up a
    sandbox for nothing). This handler is what makes task_agent a real agent
    instead of a name with no logic behind it: it acknowledges the task, logs
    one tracked step, and leaves a real memory entry tagged agentId
    'task_agent' — the same write-site pattern cron_manager and
    crewai_manager already use, so Task Agent's activity shows up in its own
    Neural/Memory hub bucket instead of nowhere.
    """
    goal = str(task.get("goal") or task.get("title") or "").strip()
    if not goal:
        raise ValueError("task has no goal or title")

    step = await asyncio.to_thread(
        context.repo.create_step, task["id"], "acknowledge",
        "Task Agent acknowledged and is tracking this task", step_order=0,
        kind="action", input_data={"goal": goal},
    )
    await asyncio.to_thread(context.repo.update_step, step["id"], "running")
    await context.event("axe.progress", "Task Agent picked this up and is tracking it.")

    summary = f"Tracking: {goal[:200]}"
    try:
        db = context.repo._db()
        await asyncio.to_thread(
            lambda: db.table("global_memory").upsert({
                "user_id": AXE_CORE_DEFAULT_USER_ID,
                "category": "task",
                "key": f"task_agent:{task['id']}",
                "value": json.dumps({"title": task.get("title"), "goal": goal, "status": "acknowledged"}),
                "confidence": 1,
                "metadata": {"kind": "agent_run", "agentId": "task_agent", "summary": summary, "task_id": task["id"]},
            }, on_conflict="user_id,key").execute()
        )
    except Exception as exc:  # noqa: BLE001 — a memory-write failure must not fail the task
        log.warning(f"[task_agent] memory write failed: {exc}")

    output = {"summary": summary}
    await asyncio.to_thread(context.repo.update_step, step["id"], "completed", output=output)
    return output


# --- De lus die de VPS draait -------------------------------------------------
#
# Idle backoff.
#
# Dit sliep een vlakke 2s zodra er niets te claimen viel, dus één
# claim_next_core_task per twee seconden, voor altijd. Gemeten 2026-08-19 in
# Supabase's edge logs: 1565 aanroepen in één uur -- meer dan al het andere
# verkeer naar de database bij elkaar (de nummer twee stond op 172).
#
# claim_next_core_task neemt een row lock. Dat 26x per minuut doen tegen een
# Nano-tier Postgres is wat de ShareLock-waits en statement timeouts in de
# postgres-logs opleverde, en als de database stokt, stokt auth mee -- daarom
# kon Luka steeds niet inloggen terwijl Supabase én de VPS er van buiten gezond
# uitzagen. Dat waren ze ook: AXE verhongerde zijn eigen database.
#
# Terugzakken tijdens stilte kost niets wat ertoe doet -- er is per definitie
# geen werk -- en zodra er wél iets is, staat de vertraging weer op 2s.
IDLE_MIN, IDLE_MAX = 2, 30

# Sinds er meer dan één slot draait, geldt die meting dubbel: K slots die
# allemaal om de 30s pollen zijn K keer zoveel lockverkeer op een stille bak,
# en dat is precies wat hierboven de database omver duwde. Daarom pollt alleen
# slot 0 (de verkenner) op het snelle tempo; de andere slots liggen stil op
# SLEEPING_SECONDS en gaan pas mee in het snelle tempo nadat ze zélf iets
# geclaimd hebben. Ze hoeven ook niet te pollen om werk op tijd te zien: wie
# iets claimt port de rest meteen wakker (WorkSignal). Het lange interval is
# alleen het vangnet voor het geval de verkenner zelf een taak van een half uur
# draait en dus even niemand kijkt.
SLEEPING_SECONDS = 120


class WorkSignal:
    """Het portje van het slot dat werk vond naar de slapende slots.

    Eén Event per slot, want met één gedeelde Event weet niemand wie hem mag
    wissen en blijft er altijd iemand achter.
    """

    def __init__(self, count: int):
        self._events = [asyncio.Event() for _ in range(max(1, count))]

    def wake_others(self, index: int) -> None:
        for i, event in enumerate(self._events):
            if i != index:
                event.set()

    async def wait(self, index: int) -> None:
        event = self._events[index]
        await event.wait()
        event.clear()


async def _idle(
    signal: WorkSignal | None,
    index: int,
    seconds: float,
    sleep: Callable[[float], Awaitable[None]],
) -> None:
    """Wacht `seconds`, maar kom meteen terug als een ander slot werk vond."""
    if signal is None:
        await sleep(seconds)
        return
    tick = asyncio.ensure_future(sleep(seconds))
    poke = asyncio.ensure_future(signal.wait(index))
    try:
        await asyncio.wait({tick, poke}, return_when=asyncio.FIRST_COMPLETED)
    finally:
        for pending in (tick, poke):
            if not pending.done():
                pending.cancel()
                with contextlib.suppress(asyncio.CancelledError):
                    await pending


async def run_slot(
    worker: TaskWorker,
    *,
    scout: bool = True,
    signal: WorkSignal | None = None,
    index: int = 0,
    stop: Callable[[], bool] | None = None,
    sleep: Callable[[float], Awaitable[None]] = asyncio.sleep,
) -> None:
    """Eén claim-lus. Blijft claimen en draaien tot `stop()` True zegt."""
    # Gevonden live 2026-08-17: de 15s postgrest-timeout maakt van een
    # voorbijgaande Supabase-hik tijdens claim() een *verwachte*, gewone
    # gebeurtenis -- maar niets ving hem op, dus elke keer ging het hele proces
    # eraan. systemd herstartte in een strakke lus (69 herstarts in enkele
    # minuten) in plaats van dat de worker het een tik later nog eens probeerde.
    # Een gecrashte worker betekent bovendien dat geen enkele duurzame taak --
    # ook het werk dat chat uitbesteedt -- opgepakt wordt tot de volgende start.
    consecutive_errors = 0
    ceiling = IDLE_MAX if scout else SLEEPING_SECONDS
    idle_delay: float = IDLE_MIN if scout else ceiling
    while stop is None or not stop():
        try:
            worked = await worker.run_once()
        except Exception as exc:
            consecutive_errors += 1
            log.error(
                f"[task_worker] run_once failed on {worker.worker_id} "
                f"(consecutive={consecutive_errors}): {exc}"
            )
            # Verder terugzakken bij aanhoudende fouten (Supabase echt plat)
            # in plaats van er elke 2s tegenaan te blijven beuken.
            await sleep(min(2 * consecutive_errors, IDLE_MAX))
            continue
        consecutive_errors = 0
        if worked:
            idle_delay = IDLE_MIN
            if signal is not None:
                # Er was werk, dus er is waarschijnlijk meer. De slapers hoeven
                # niet tot hun volgende ronde te wachten.
                signal.wake_others(index)
            continue
        await _idle(signal, index, idle_delay, sleep)
        idle_delay = ceiling if idle_delay >= IDLE_MAX else min(idle_delay * 2, IDLE_MAX)


async def run_slots(
    repo: TaskRepository,
    handlers: dict[str, TaskHandler],
    *,
    concurrency: int | None = None,
    lease_seconds: int = 90,
    stop: Callable[[], bool] | None = None,
    sleep: Callable[[float], Awaitable[None]] = asyncio.sleep,
    dax: Any = None,
) -> None:
    """K onafhankelijke claim-lussen in één proces.

    Hiervoor bouwde run_forever één TaskWorker en await'te run_once() in een
    lus. Drie taken die de app tegelijk uitzette, toonden "3 agents running"
    terwijl ze op de server keurig achter elkaar stonden te wachten: een taak
    van dertig minuten hield alles erachter tegen. Elk slot heeft zijn eigen
    worker_id ("<host>:slot-N"), zodat lease en heartbeat per taak blijven
    kloppen.
    """
    count = concurrency_count(concurrency)
    host = socket.gethostname()
    signal = WorkSignal(count)
    workers = [
        TaskWorker(repo, handlers, worker_id=f"{host}:slot-{n}", lease_seconds=lease_seconds, dax=dax)
        for n in range(count)
    ]
    await asyncio.gather(*[
        run_slot(worker, scout=(n == 0), signal=signal, index=n, stop=stop, sleep=sleep)
        for n, worker in enumerate(workers)
    ])


async def run_forever() -> None:
    from dotenv import load_dotenv
    from supabase import create_client

    load_dotenv()
    url = os.environ["SUPABASE_URL"]
    key = os.environ["SUPABASE_SERVICE_ROLE"]

    def db():
        client = create_client(url, key)
        client.options.postgrest_client_timeout = 15
        return client

    repo = TaskRepository(db)
    from dax import DaxRegister, dax_aan
    from northsea_desk_handler import northsea_desk_handler
    slots = run_slots(
        repo,
        {
            "agentic": agentic_handler,
            "task_manage": task_manage_handler,
            "northsea_desk": northsea_desk_handler,
        },
        lease_seconds=int(os.environ.get("TASK_LEASE_SECONDS", "90")),
        dax=DaxRegister(db) if dax_aan() else None,
    )
    from mission_engine import MissieMotor, missies_aan, run_mission_engine
    # Live voortgang in het managergesprek (taak_voortgang.py): hier, in dit
    # ene proces, zodat elke regel precies één keer in de chat komt.
    from taak_voortgang import run_voortgang
    voortgang = run_voortgang(db)
    if not missies_aan():
        extra = [_dax_slaapronde(DaxRegister(db))] if dax_aan() else []
        await asyncio.gather(slots, voortgang, *extra)
        return
    from goedkeuring_melding import schrijf_goedkeuring_melding
    from missies import MissieRepository
    motor = MissieMotor(
        MissieRepository(db), repo,
        melden=lambda titel, detail: schrijf_goedkeuring_melding(db(), titel, detail),
    )
    # De missielus naast de slots, in hetzelfde proces onder systemd: geen app,
    # geen browser, geen open websocket nodig om door te werken.
    lussen = [slots, run_mission_engine(motor), voortgang]
    if dax_aan():
        lussen.append(_dax_slaapronde(DaxRegister(db)))
    await asyncio.gather(*lussen)


async def _dax_slaapronde(register: Any, elke: int = 300) -> None:
    """Elke 5 minuten: DAX-containers die niets doen gaan slapen (volumes blijven)."""
    from dax import slaap_inactieven
    while True:
        await asyncio.sleep(elke)
        try:
            gestopt = await asyncio.to_thread(slaap_inactieven, register)
            if gestopt:
                log.info("[dax] asleep: %s", ", ".join(gestopt))
        except Exception as exc:  # noqa: BLE001 -- slapen is zuinigheid, geen kernwerk
            log.warning("[dax] sleep round failed: %s", exc)


async def _main() -> None:
    """run_forever, maar SIGTERM/SIGINT annuleren hem netjes.

    Zonder dit stopt Python bij SIGTERM (systemctl restart) meteen, zonder
    finally of except: lopende taken bleven 'running' tot hun lease verliep en
    verloren daarna een poging. Nu annuleert het signaal de hoofdtaak, elke
    lopende _draai zet zijn taak terug in de rij, en dan pas stopt het proces.
    """
    import signal as _signal
    loop = asyncio.get_running_loop()
    hoofd = asyncio.ensure_future(run_forever())
    for sig in (_signal.SIGTERM, _signal.SIGINT):
        with contextlib.suppress(NotImplementedError, RuntimeError):
            loop.add_signal_handler(sig, hoofd.cancel)
    with contextlib.suppress(asyncio.CancelledError):
        await hoofd


if __name__ == "__main__":
    asyncio.run(_main())
