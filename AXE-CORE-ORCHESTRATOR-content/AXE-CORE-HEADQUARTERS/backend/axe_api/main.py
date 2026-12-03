"""
AXE Core API — God Mode Backend Service
========================================
Runs on VPS (212.227.91.79) alongside n8n.
Gives AXE CORE frontend privileged access to:
  • Supabase   — service_role key (bypasses ALL RLS)
  • n8n        — workflow CRUD + triggers
  • GitHub     — file read/write, commits, PRs

All write operations are audit-logged to core_audit_log.
Protected by Bearer token auth (AXE_API_KEY env var).
CORS restricted to axeheadquarters.com. Never Vercel — not now, not ever.

Future: Cloudflare, Railway, MetaAPI
"""

from __future__ import annotations
import base64
import json
import logging
import math
import os
import re
import threading
import time
from datetime import datetime, timedelta, timezone
from typing import Any, Optional

from dotenv import load_dotenv
load_dotenv()  # Load .env from current directory automatically

import asyncio
import httpx
from fastapi import Body, Depends, FastAPI, Header, HTTPException, Request, Response
from fastapi.middleware.cors import CORSMiddleware
from fastapi.security import HTTPAuthorizationCredentials, HTTPBearer
from proxy_ai_stream import proxy_ai_stream_response, wil_stream
from pydantic import BaseModel, Field
from supabase import Client, create_client

from crew_runner import CrewRunRequest, run_crew
from geheimen import is_config_sleutel, verberg_geheimen
from zuinig import Bezet, lagere_prioriteit, slot as zuinig_slot
import contextlib as _contextlib

# ── agent_runner: beschermd ingeladen ────────────────────────────────────────
#
# Dit bestand draait op TWEE machines: de VPS en de lokale API op de Mac mini.
# Op de Mac staat agent_runner.py naast dit bestand; op de VPS niet -- daar staat
# hij in een checkout ín /opt/axe-core-api, en die map moet eerst in sys.path.
#
# De git-versie importeerde hier kaal (`from agent_runner import ...`). Op de VPS
# had dat de hele API bij het opstarten laten crashen: trading, chat, alles. De
# serverversie deed het wel goed -- sys.path aanvullen, en de import in een try,
# zodat een ontbrekende module alleen /claude/* laat weigeren. Die aanpak is hier
# overgenomen en naar BOVEN gehaald, omdat de planner-code verderop `run_agent`
# al bij het laden nodig heeft.
import sys as _sys
import logging as _logging

_CLAUDE_RUNNER_DIR = os.path.join(
    os.path.dirname(os.path.abspath(__file__)),
    "AXE-CORE-ORCHESTRATOR-content", "AXE-CORE-HEADQUARTERS", "backend", "axe_api",
)
if os.path.isdir(_CLAUDE_RUNNER_DIR) and _CLAUDE_RUNNER_DIR not in _sys.path:
    _sys.path.append(_CLAUDE_RUNNER_DIR)

try:
    from agent_runner import (  # noqa: E402
        run_agent,
        engine_status as agent_engine_status,
        agent_usage_status,
        coding_seats_status,
        repo_status as claude_repo_status,
        cli_available as claude_cli_available,
        ALLOWED_PERMISSION_MODES,
        werkboom_status,
        commit_en_push,
    )
    _CLAUDE_IMPORT_ERROR = None
except Exception as _e:  # noqa: BLE001
    _CLAUDE_IMPORT_ERROR = f"{type(_e).__name__}: {str(_e)[:200]}"
    ALLOWED_PERMISSION_MODES = ()
    _logging.getLogger("axe_api").warning(
        "agent_runner niet ingeladen (%s) -- /claude/* weigert", _CLAUDE_IMPORT_ERROR)

    def _geen_agent_runner(*_a, **_k):
        raise RuntimeError(f"agent_runner niet beschikbaar: {_CLAUDE_IMPORT_ERROR}")

    run_agent = werkboom_status = commit_en_push = _geen_agent_runner  # type: ignore[assignment]

    def agent_engine_status(*_a, **_k) -> dict:  # type: ignore[misc]
        return {}

    def agent_usage_status(*_a, **_k) -> dict:  # type: ignore[misc]
        return {}

    def coding_seats_status(*_a, **_k) -> list:  # type: ignore[misc]
        return []

    def claude_repo_status(*_a, **_k) -> dict:  # type: ignore[misc]
        return {}

    def claude_cli_available(*_a, **_k) -> bool:  # type: ignore[misc]
        return False
from task_runtime import TaskRepository
from browser_ai_agents import router as browser_ai_router

# ── Logging ───────────────────────────────────────────────────────────────────
logging.basicConfig(level=logging.INFO, format="%(asctime)s [%(levelname)s] %(message)s")
log = logging.getLogger("axe_core_api")

class _RedactSleutels(logging.Filter):
    """httpx logt GET-URL's op INFO, inclusief apikey=. Die horen niet in journald."""

    _pat = re.compile(r"(?i)((?:api[_-]?key|apikey|authorization|token)=)[^&\s]+")

    def filter(self, record: logging.LogRecord) -> bool:
        try:
            tekst = record.getMessage()
        except Exception:  # noqa: BLE001
            return True
        if self._pat.search(tekst):
            record.msg = self._pat.sub(r"\1REDACTED", tekst)
            record.args = ()
        return True

_redact = _RedactSleutels()
logging.getLogger("httpx").setLevel(logging.WARNING)
logging.getLogger("httpcore").setLevel(logging.WARNING)
for _naam in ("httpx", "httpcore", "axe_core_api"):
    logging.getLogger(_naam).addFilter(_redact)

# ── Config ────────────────────────────────────────────────────────────────────
AXE_API_KEY      = os.environ["AXE_API_KEY"]            # Secret bearer token
SUPABASE_URL     = os.environ["SUPABASE_URL"]            # https://xxx.supabase.co
SUPABASE_SRK     = os.environ["SUPABASE_SERVICE_ROLE"]   # service_role key
N8N_URL          = os.environ.get("N8N_URL", "http://localhost:5678")
N8N_API_KEY      = os.environ.get("N8N_API_KEY", "")
# Self-hosted scheduler secret. The VPS crontab pings /cron/tick every minute
# with this secret (X-Cron-Secret header) — no n8n, no third-party account.
# Named CRON_SECRET to match AXE Companion / Trading OS so the SAME secret works
# across all three (CRON_KEY still read as a fallback for older .env files).
CRON_SECRET      = os.environ.get("CRON_SECRET") or os.environ.get("CRON_KEY", "")
GITHUB_TOKEN     = os.environ.get("GITHUB_TOKEN", "")
SMARTTHINGS_TOKEN = os.environ.get("SMARTTHINGS_TOKEN", "")

# Local agent services running on this VPS. Each is OFF until its URL is set:
# point the env var at the tool's real execute endpoint (full URL incl. path),
# e.g. OPENHANDS_URL=http://127.0.0.1:3000/api/conversations. The matching
# *_API_KEY (optional) is sent as a Bearer token. Until a URL is set, the
# route returns a clear 503 instead of a dead 404 — no fabricated results.
AGENT_SERVICES = {
    "openhands":  (os.environ.get("OPENHANDS_URL", ""),  os.environ.get("OPENHANDS_API_KEY", "")),
    "openjarvis": (os.environ.get("OPENJARVIS_URL", ""), os.environ.get("OPENJARVIS_API_KEY", "")),
    "openclaw":   (os.environ.get("OPENCLAW_URL", ""),   os.environ.get("OPENCLAW_API_KEY", "")),
    "kilocode":   (os.environ.get("KILOCODE_URL", ""),   os.environ.get("KILOCODE_API_KEY", "")),
    "hermes":     (os.environ.get("HERMES_URL", ""),     os.environ.get("HERMES_API_KEY", "")),
}
# This VPS has 6 cores / 7.7GB RAM — it cannot run more than one OpenHands
# sandbox at a time (2026-07-28: concurrent sandboxes from overlapping test
# calls hung the entire VPS network stack twice, each requiring a hard
# reboot). A second call while one is in flight waits here rather than
# spawning a competing sandbox.
_OPENHANDS_SEMAPHORE = asyncio.Semaphore(1)
ALLOWED_ORIGINS  = os.environ.get(
    "ALLOWED_ORIGINS",
    "https://www.axeheadquarters.com,https://axeheadquarters.com,"
    "http://localhost:5173,http://localhost:5001,tauri://localhost,http://tauri.localhost"
).split(",")

# ── App ───────────────────────────────────────────────────────────────────────
app = FastAPI(
    title="AXE Core API",
    version="1.0.0",
    docs_url=None,   # Disable public docs
    redoc_url=None,
)

# NorthSea en de MCP-hub lezen via verbindingen die alleen op de Mac mini staan. Is er een
# omgekeerde tunnel naar die Mac (AXE_AGENT_TUNNEL_URL, bv. http://127.0.0.1:18001), dan
# gaat dat verkeer erdoorheen; zonder de variabele, of met een dode tunnel, verandert er
# niets. Moet VÓÓR CORSMiddleware staan: zie agent_tunnel.py.
AGENT_TUNNEL = None
if os.environ.get("AXE_AGENT_TUNNEL_URL"):
    from agent_tunnel import install as _installeer_agent_tunnel
    AGENT_TUNNEL = _installeer_agent_tunnel(app, os.environ["AXE_AGENT_TUNNEL_URL"], AXE_API_KEY)

app.add_middleware(
    CORSMiddleware,
    allow_origins=ALLOWED_ORIGINS,
    allow_methods=["GET", "POST", "PUT", "PATCH", "DELETE", "OPTIONS"],
    allow_headers=["Authorization", "Content-Type", "X-AXE-Repo"],
    max_age=86400,
)

# ── Auth ──────────────────────────────────────────────────────────────────────
_security = HTTPBearer()

def require_auth(
    credentials: HTTPAuthorizationCredentials = Depends(_security),
) -> str:
    if credentials.credentials != AXE_API_KEY:
        raise HTTPException(status_code=401, detail="Invalid API key")
    return credentials.credentials

AUTH = Depends(require_auth)


@app.get("/agent-tunnel/status", dependencies=[AUTH])
async def agent_tunnel_status():
    """Is de Mac mini nu bereikbaar via de tunnel? Voor een statusregel, niet voor beslissingen."""
    if AGENT_TUNNEL is None:
        return {"configured": False, "up": False}
    return {"configured": True, "up": await AGENT_TUNNEL.bereikbaar()}

# Browser AI providers share the AXE API auth wall.  The router existed for
# DeepSeek, Browser Use and Camofox but was never mounted, so the three Browser
# composers could render while every VPS request ended at a 404.
app.include_router(browser_ai_router, dependencies=[AUTH])

# ── Supabase (service_role) ───────────────────────────────────────────────────
#
# Found live 2026-08-11: supabase-py's default postgrest_client_timeout is
# 120 SECONDS. /cron/tick is called every 60s by the VPS crontab and does an
# unguarded sb().table(...).execute(). During a real Supabase-side outage
# (Cloudflare 522s on the origin — confirmed in Supabase's own dashboard,
# unrelated to this app), each tick's query could hang for up to 120s instead
# of failing fast. With the crontab firing every 60s regardless of whether the
# previous tick finished, and only 2 uvicorn workers, that stacks up faster
# than it drains: within a few minutes every worker slot is pinned on a
# 120s-timeout call, and the ENTIRE API — every endpoint, not just cron,
# including the memory/agent-tagging work built this session — goes
# unresponsive. Confirmed via journalctl: a genuine traceback from this exact
# path, timestamped during a live Supabase 522.
#
# 15s is generous for a real query against this project's tables and turns a
# hung request into a fast, loud failure instead of a slow-motion worker leak.
#
# The timeout is set AFTER construction, not via ClientOptions(...) — that was
# the first attempt and it broke every endpoint. dataclasses.fields() on this
# installed version's ClientOptions shows no `storage` field, yet
# Client.__init__'s own no-args default path builds one with a storage kwarg,
# and passing our own ClientOptions() skips that path entirely: auth-client
# init then reads client_options.storage unconditionally and throws
# AttributeError. Letting create_client() build its normal, working default
# client and mutating .options.postgrest_client_timeout on the result sidesteps
# that entirely — confirmed live: the value takes effect (a deliberately slow
# query genuinely timed out at 15s instead of hanging toward 120s) and nothing
# else about client construction changes.
def sb() -> Client:
    client = create_client(SUPABASE_URL, SUPABASE_SRK)
    client.options.postgrest_client_timeout = 15
    return client

# ── Audit logging ─────────────────────────────────────────────────────────────
async def audit(action: str, resource: str, details: dict, ip: str = ""):
    try:
        sb().table("core_audit_log").insert({
            "action": action,
            "resource": resource,
            "details": details,
            "performed_by": "axe_core_api",
            "ip_address": ip,
        }).execute()
    except Exception as e:
        log.warning(f"Audit log failed: {e}")

# ── Models ────────────────────────────────────────────────────────────────────
class SqlRequest(BaseModel):
    sql: str

class RowData(BaseModel):
    data: dict[str, Any]

class FileUpdate(BaseModel):
    repo: str        # "owner/repo"
    path: str        # "src/foo.tsx"
    content: str     # file content (plain text)
    message: str     # commit message
    branch: str = "orchestrator"

class PrRequest(BaseModel):
    repo: str
    title: str
    body: str
    head: str
    base: str = "main"

class BranchRequest(BaseModel):
    repo: str                       # "owner/repo"
    branch: str                     # new branch name, e.g. "axe/fix-readme-typo"
    from_branch: str = "orchestrator"

class PrMergeRequest(BaseModel):
    repo: str
    merge_method: str = "merge"     # merge | squash | rebase

# ── CrewAI (Branch A: VPS Ollama → 9 specialist agents) ───────────────────
class ClaudeRunRequest(BaseModel):
    repo: str
    prompt: str
    permission_mode: Optional[str] = None
    timeout: Optional[int] = None
    # 'claude' of 'codex'. Beide gaan door dezelfde bewakingen in agent_runner;
    # alleen het commando verschilt. Weggelaten is 'claude'.
    engine: Optional[str] = None
    # Het model dat deze motor moet draaien. Leeg = de CLI houdt zijn eigen
    # standaard, die met een update meebeweegt (zie domain/motorModellen.ts).
    model: Optional[str] = None

class ExecRequest(BaseModel):
    command: str
    timeout: Optional[int] = 30  # seconds; capped at 120 below

class TaskCreateRequest(BaseModel):
    title: str
    goal: str
    description: Optional[str] = None
    priority: str = "medium"
    requested_by: str = "luka"
    source_app: str = "axe_core"
    capability: Optional[str] = None
    assignee: Optional[str] = None
    execution_mode: str = "execute"
    idempotency_key: Optional[str] = None
    parent_task_id: Optional[str] = None
    payload: dict[str, Any] = Field(default_factory=dict)
    metadata: dict[str, Any] = Field(default_factory=dict)

class TaskUpdateRequest(BaseModel):
    title: Optional[str] = None
    goal: Optional[str] = None
    description: Optional[str] = None
    priority: Optional[str] = None
    metadata: Optional[dict[str, Any]] = None
    payload: Optional[dict[str, Any]] = None

class TaskClaimRequest(BaseModel):
    worker_id: str
    lease_seconds: int = 60

class TaskHeartbeatRequest(BaseModel):
    worker_id: str
    lease_token: str
    lease_seconds: int = 60
    checkpoint: Optional[dict[str, Any]] = None

class TaskTransitionRequest(BaseModel):
    status: str
    worker_id: Optional[str] = None
    lease_token: Optional[str] = None
    checkpoint: Optional[dict[str, Any]] = None
    result: Optional[dict[str, Any]] = None
    error: Optional[dict[str, Any]] = None

class TaskCancelRequest(BaseModel):
    by: str = "user"
    reason: Optional[str] = None

class TaskRetryRequest(BaseModel):
    by: str = "luka"

class TaskFixRequest(BaseModel):
    by: str = "luka"

class TaskApprovalRequest(BaseModel):
    kind: str
    title: str
    detail: str
    target_type: str = "task"
    target_id: Optional[str] = None
    requested_by: str = "axe"
    expires_at: Optional[str] = None
    metadata: dict[str, Any] = Field(default_factory=dict)

class TaskApprovalDecision(BaseModel):
    approved: bool
    decided_by: str = "luka"
    reason: Optional[str] = None
    # "Altijd" (vaste_toestemming.py): dit precieze commando hoeft niet meer
    # gevraagd te worden. Nooit voor push/verwijderen/geld/versturen.
    altijd: bool = False

class MemoryEntry(BaseModel):
    user_id: str
    category: str
    key: str
    value: str
    confidence: float = 1.0
    metadata: Optional[dict] = None

class WebhookIngest(BaseModel):
    user_id: str = "webhook"
    payload: dict

# ══════════════════════════════════════════════════════════════════════════════
# HEALTH
# ══════════════════════════════════════════════════════════════════════════════

@app.get("/health")
async def health():
    # status blijft "ok" zolang dit proces leeft; wat er naast de API stilligt
    # (Supabase, de crontab, de task worker, northsea-mcp) staat in checks en
    # degraded. Zie gezondheid.py; gemeten hooguit eens per 20 s. Ontbreekt de
    # module op de box, dan blijft /health gewoon antwoorden: anders meldt de
    # bewaker de hele API offline om een meting die erbij hoort.
    try:
        import gezondheid
        extra = await gezondheid.controles(SUPABASE_URL, SUPABASE_SRK)
    except ImportError:
        extra = {"checks": {}, "degraded": [], "checks_missing": "gezondheid.py not deployed"}
    return {
        "status": "ok",
        "service": "axe-core-api",
        "timestamp": datetime.now(timezone.utc).isoformat(),
        "supabase": bool(SUPABASE_URL),
        "n8n": bool(N8N_API_KEY),
        "github": bool(GITHUB_TOKEN),
        "cron": bool(CRON_SECRET),
        **extra,
    }


# ══════════════════════════════════════════════════════════════════════════════
# ORCHESTRATOR LUS (Fase 2) — facade; /tasks blijft de UI-queue
# ══════════════════════════════════════════════════════════════════════════════

@app.get("/orchestrator/status", dependencies=[AUTH])
async def orchestrator_status():
    """Fase 2: status van de één-lus orchestrator + geregistreerde plugins."""
    try:
        import orchestrator_lus
        return orchestrator_lus.status()
    except ImportError:
        return {"fase": 2, "stap": 6, "error": "orchestrator_lus.py not deployed"}


class OrchestratorVoorstel(BaseModel):
    title: Optional[str] = None
    detail: Optional[str] = None
    goal: Optional[str] = None
    kind: Optional[str] = None
    metadata: Optional[dict] = None
    command: Optional[str] = None
    app: Optional[str] = None
    dax: bool = False


@app.post("/orchestrator/beoordeel", dependencies=[AUTH])
async def orchestrator_beoordeel(req: OrchestratorVoorstel):
    """Stap 2 dry-run: access/approval via beslis_beleid. Geen execute, geen side-effects."""
    try:
        import orchestrator_lus
    except ImportError as exc:
        raise HTTPException(503, "orchestrator_lus.py not deployed") from exc
    voorstel = {
        k: v for k, v in {
            "title": req.title, "detail": req.detail, "goal": req.goal,
            "kind": req.kind, "metadata": req.metadata or {},
        }.items() if v is not None
    }
    return orchestrator_lus.beoordeel_voorstel(
        voorstel, command=req.command, app=req.app, dax=req.dax,
    )


@app.get("/orchestrator/providers", dependencies=[AUTH])
async def orchestrator_providers(agent: Optional[str] = "axe", alleen_gratis: bool = False):
    """Stap 3: provider-fallback keten via provider_router (geen netwerk-calls)."""
    try:
        import orchestrator_lus
    except ImportError as exc:
        raise HTTPException(503, "orchestrator_lus.py not deployed") from exc
    return orchestrator_lus.provider_fallback(agent, alleen_gratis=alleen_gratis)


class OrchestratorPluginReq(BaseModel):
    naam: str
    payload: Optional[dict] = None


@app.post("/orchestrator/plugin", dependencies=[AUTH])
async def orchestrator_plugin(req: OrchestratorPluginReq):
    """Stap 4–6: roep device_actions / northsea_crews / trading_demo aan.

    Guards: geen live trades/payments/signing. NorthSea deal-mails (staande toestemming) OK.
    """
    try:
        import orchestrator_lus
    except ImportError as exc:
        raise HTTPException(503, "orchestrator_lus.py not deployed") from exc
    if not (req.naam or "").strip():
        raise HTTPException(422, "naam verplicht")
    return orchestrator_lus.roep_plugin(req.naam.strip(), req.payload or {})


# ══════════════════════════════════════════════════════════════════════════════
# DURABLE TASK KERNEL
# ══════════════════════════════════════════════════════════════════════════════

def task_repo() -> TaskRepository:
    return TaskRepository(sb)

@app.post("/tasks", dependencies=[AUTH], status_code=202)
async def create_task(req: TaskCreateRequest, request: Request):
    if not req.title.strip() or not req.goal.strip():
        raise HTTPException(422, "title and goal are required")
    try:
        task, created = task_repo().create(req.model_dump())
    except Exception as exc:
        log.exception("create_task failed")
        raise HTTPException(503, f"Task store unavailable: {exc}") from exc
    await audit("task_create", task["id"], {
        "created": created, "priority": task["priority"], "capability": task.get("capability"),
    }, request.client.host if request.client else "")
    return {"task": task, "created": created}

@app.get("/tasks", dependencies=[AUTH])
async def list_tasks(status: Optional[str] = None, limit: int = 50):
    """De lijst die de frontend al vroeg (listDurableTasks) maar die hier ontbrak."""
    try:
        return {"tasks": task_repo().list(status, limit)}
    except Exception as exc:
        raise HTTPException(503, f"Task store unavailable: {exc}") from exc

@app.patch("/tasks/{task_id}", dependencies=[AUTH])
async def update_task(task_id: str, req: TaskUpdateRequest, request: Request):
    try:
        task = task_repo().update(task_id, req.model_dump(exclude_none=True))
    except KeyError as exc:
        raise HTTPException(404, "Task not found") from exc
    except ValueError as exc:
        raise HTTPException(422, str(exc)) from exc
    await audit("task_update", task_id, {
        "fields": list(req.model_dump(exclude_none=True)),
    }, request.client.host if request.client else "")
    return {"task": task}

@app.delete("/tasks/{task_id}", dependencies=[AUTH])
async def delete_task_blocked(task_id: str):
    raise HTTPException(403, "deleting data is hard-blocked")

@app.get("/tasks/{task_id}", dependencies=[AUTH])
async def get_task(task_id: str, after_sequence: int = 0):
    try:
        snapshot = task_repo().get(task_id, max(after_sequence, 0))
    except (ValueError, TypeError) as exc:
        raise HTTPException(422, "Invalid task id") from exc
    if snapshot is None:
        raise HTTPException(404, "Task not found")
    return snapshot

@app.post("/tasks/claim", dependencies=[AUTH])
async def claim_task(req: TaskClaimRequest):
    if not req.worker_id.strip():
        raise HTTPException(422, "worker_id is required")
    return {"task": task_repo().claim(
        req.worker_id.strip(), max(10, min(req.lease_seconds, 600)),
    )}

@app.post("/tasks/{task_id}/heartbeat", dependencies=[AUTH])
async def heartbeat_task(task_id: str, req: TaskHeartbeatRequest):
    try:
        task = task_repo().heartbeat(
            task_id, req.worker_id, req.lease_token,
            max(10, min(req.lease_seconds, 600)), req.checkpoint,
        )
        return {"task": task}
    except Exception as exc:
        raise HTTPException(409, f"Lease lost or task unavailable: {exc}") from exc

@app.post("/tasks/{task_id}/transition", dependencies=[AUTH])
async def transition_task(task_id: str, req: TaskTransitionRequest, request: Request):
    try:
        task = task_repo().transition(
            task_id, req.status, worker_id=req.worker_id, lease_token=req.lease_token,
            checkpoint=req.checkpoint, result=req.result, error=req.error,
        )
    except KeyError as exc:
        raise HTTPException(404, "Task not found") from exc
    except (ValueError, PermissionError, RuntimeError) as exc:
        raise HTTPException(409, str(exc)) from exc
    await audit("task_transition", task_id, {
        "status": req.status, "worker_id": req.worker_id,
    }, request.client.host if request.client else "")
    return {"task": task}

@app.post("/tasks/{task_id}/cancel", dependencies=[AUTH])
async def cancel_task(
    task_id: str, request: Request, req: Optional[TaskCancelRequest] = None,
):
    """Stop een lopende taak. Een statuswijziging, geen verwijdering.

    DELETE /tasks blijft hard geblokkeerd en dat hoort zo: een gestopte taak
    moet achteraf nog te lezen zijn -- wie hem stopzette, wanneer en waarom.
    Annuleren zet dus de status om en laat de rij, de stappen en de
    gebeurtenissen staan, en loopt langs dezelfde AUTH- en auditweg als
    /transition.

    Het lichaam mag weg: een knop die alleen "stop" bedoelt, hoeft niets te
    sturen. Dan is het Luka die stopt, zonder reden erbij.
    """
    req = req or TaskCancelRequest()
    try:
        task = await task_repo().cancel(task_id, by=req.by, reason=req.reason)
    except LookupError as exc:
        # Onbekende taak: niets om te stoppen.
        raise HTTPException(404, "Task not found") from exc
    except ValueError as exc:
        # Al klaar, mislukt of eerder gestopt -- daar valt niets meer af te breken.
        raise HTTPException(409, str(exc)) from exc
    await audit("task_cancel", task_id, {
        "by": req.by, "reason": req.reason,
    }, request.client.host if request.client else "")
    return {"task": task}

@app.post("/tasks/{task_id}/retry", dependencies=[AUTH])
async def retry_task(
    task_id: str, request: Request, req: Optional[TaskRetryRequest] = None,
):
    """Nieuwe queued-kopie van een mislukte taak. Geen send, geen order."""
    req = req or TaskRetryRequest()
    try:
        task = task_repo().retry(task_id, by=req.by)
    except KeyError as exc:
        raise HTTPException(404, "Task not found") from exc
    except ValueError as exc:
        raise HTTPException(409, str(exc)) from exc
    await audit("task_retry", task_id, {"by": req.by, "new_id": task.get("id")},
                request.client.host if request.client else "")
    return {"task": task}

@app.post("/tasks/{task_id}/fix", dependencies=[AUTH])
async def fix_task(
    task_id: str, request: Request, req: Optional[TaskFixRequest] = None,
):
    """Nieuwe reparatietaak voor lint/project-check. Geen send, geen order."""
    req = req or TaskFixRequest()
    try:
        task = task_repo().fix(task_id, by=req.by)
    except KeyError as exc:
        raise HTTPException(404, "Task not found") from exc
    except ValueError as exc:
        raise HTTPException(409, str(exc)) from exc
    await audit("task_fix", task_id, {"by": req.by, "new_id": task.get("id")},
                request.client.host if request.client else "")
    return {"task": task}

@app.get("/approvals", dependencies=[AUTH])
async def list_approvals(status: str = "pending", limit: int = 20):
    """What AXE is waiting on, across every task.

    The phone's notification watcher polls this. It cannot read core_approvals
    from Supabase directly -- that table grants nothing below service_role --
    and a lock-screen surface that silently sees zero pending approvals is
    worse than one that errors, because the task stays parked and nobody knows.
    """
    try:
        from goedkeuring_melding import verval_oude_shell_vragen
        from beslis_beleid import pas_beleid_toe_op_pending, beslis_goedkeuring
        verval_oude_shell_vragen(sb())
        if status == "pending":
            pas_beleid_toe_op_pending(sb())
        rijen = task_repo().list_approvals(status, min(limit, 100))
        for r in rijen:
            try:
                besluit = beslis_goedkeuring(r)
                r["wat"] = besluit.wat
                r["waarom"] = besluit.waarom
            except Exception:
                pass
        return {"approvals": rijen}
    except Exception as exc:
        raise HTTPException(503, f"Could not read approvals: {exc}") from exc

@app.post("/tasks/{task_id}/approvals", dependencies=[AUTH], status_code=202)
async def request_task_approval(task_id: str, req: TaskApprovalRequest, request: Request):
    try:
        if task_repo().get(task_id) is None:
            raise HTTPException(404, "Task not found")
        approval = task_repo().request_approval(task_id, req.model_dump())
    except HTTPException:
        raise
    except Exception as exc:
        raise HTTPException(409, f"Could not request approval: {exc}") from exc
    await audit("approval_request", task_id, {
        "approval_id": approval["id"], "kind": req.kind,
    }, request.client.host if request.client else "")
    return {"approval": approval}

@app.post("/tasks/{task_id}/approvals/{approval_id}/decision", dependencies=[AUTH])
async def decide_task_approval(
    task_id: str, approval_id: str, req: TaskApprovalDecision, request: Request,
):
    try:
        approval = task_repo().decide_approval(
            task_id, approval_id, req.approved, req.decided_by, req.reason,
        )
    except KeyError as exc:
        raise HTTPException(404, "Pending approval not found") from exc
    except RuntimeError as exc:
        raise HTTPException(409, str(exc)) from exc
    if approval.get("already_decided"):
        return {"approval": approval}
    vast = None
    if req.approved and req.altijd:
        import vaste_toestemming as _vt
        cmd = ((approval.get("metadata") or {}).get("command")) if isinstance(approval, dict) else None
        vast = (await asyncio.to_thread(_vt.geef, sb(), str(cmd or ""), req.decided_by or "luka")
                if cmd else {"ok": False, "reden": "deze vraag heeft geen commando om vast te zetten"})
    await audit("approval_decision", task_id, {
        "approval_id": approval_id, "approved": req.approved,
        "decided_by": req.decided_by, "altijd": bool(req.altijd),
    }, request.client.host if request.client else "")
    return {"approval": approval, **({"vast": vast} if vast is not None else {})}


@app.get("/toestemming", dependencies=[AUTH])
async def vaste_toestemmingen():
    """Wat AXE zonder vragen mag (Luka zei "altijd")."""
    import vaste_toestemming as _vt
    return {"toestemmingen": list(await asyncio.to_thread(_vt.lees, sb()))}


class ToestemmingIntrekken(BaseModel):
    sleutel: str


@app.post("/toestemming/intrekken", dependencies=[AUTH])
async def vaste_toestemming_intrekken(body: ToestemmingIntrekken):
    import vaste_toestemming as _vt
    return {"ok": await asyncio.to_thread(_vt.trek_in, sb(), body.sleutel)}

# ══════════════════════════════════════════════════════════════════════════════
# MISSIES, AGENT-ACTIVITEIT, DAX, OBSERVABILITY — zie missie_api.py
# ══════════════════════════════════════════════════════════════════════════════
from missie_api import maak_router as _missie_router  # noqa: E402
from device_notify import maak_router as _device_notify_router  # noqa: E402

app.include_router(_missie_router(sb), dependencies=[AUTH], tags=["missions"])
# Device-token, geen AXE_API_KEY: de Android-poller mag de service-sleutel
# niet op het toestel bewaren. AUTH hangt hier bewust niet op.
app.include_router(_device_notify_router(sb), tags=["device"])

# De modelbox via deze API: de app heeft geen eigen Ollama-sleutel nodig (zie modelbox.py).
from modelbox import maak_router as _modelbox_router  # noqa: E402
app.include_router(_modelbox_router(), dependencies=[AUTH], tags=["ollama"])

# ══════════════════════════════════════════════════════════════════════════════
# PROXIES — LLM providers, Exa search, Fish TTS
# ══════════════════════════════════════════════════════════════════════════════
# Deze routes stonden open, met als redenering: de client stuurt zijn eigen
# providersleutel mee, de proxy omzeilt alleen CORS en bewaakt geen geheim van
# ons. Dat klopte tot 2 sep 2026. Toen kreeg de proxy _SERVER_KEYS als
# terugval (zie hieronder), en EXA_API_KEY / FISH_AUDIO_API_KEY stonden er al.
# Vanaf dat moment kon iedereen die dit adres kende op Luka's kosten OpenAI,
# Anthropic, Exa en Fish aanroepen met een lege sleutel.
#
# Gemeten 14 sep 2026: POST /proxy/ai met '{}' gaf 400, een validatiefout, dus
# voorbij elke authcontrole. Daarom nu achter AUTH, net als de rest.
#
# Wie ze aanroept en zijn Bearer meestuurt:
#   - de verpakte Tauri-app en de Android-schil: apiUrl.ts -> vpsAuthHeaders()
#   - de planner in dit proces: planner.py -> _proxy_headers()
#   - functions/api/_forward.ts (Cloudflare Pages) stuurt BEWUST geen sleutel
#     mee. Die route controleert niet wie er belt, dus een sleutel erbij maakt
#     van de Pages-URL dezelfde open kraan. Eerst een gebruikerscontrole daar.

def _openai_chat_url(base_url: str) -> str:
    """Het chat-adres voor een OpenAI-vormige basis, in welke vorm hij ook komt.

    Aanbieders publiceren hun basis verschillend: Groq als
    api.groq.com/openai/v1, OpenRouter als openrouter.ai/api, Tokenra als
    tokenra.io/v1. Beide vormen zijn juist zoals gepubliceerd, en er
    /v1/chat/completions achter plakken maakt van de eerste soort
    /v1/v1/chat/completions.

    Dat werd opgelost door een aanbieder bij naam uit te zonderen. Dat werkt
    voor de aanbieder die iemand opmerkte en voor niemand anders -- en de app
    laat gebruikers zelf aanbieders toevoegen, waar deze fout terugkomt als een
    kale "Proxy HTTP 502", niet te onderscheiden van een dode sleutel.

    /v1beta telt niet als versiemap: dat is een echt Google-pad.
    """
    base = (base_url or "").rstrip("/")
    tail = base.rsplit("/", 1)[-1]
    versioned = len(tail) > 1 and tail[0] == "v" and tail[1:].isdigit()
    return f"{base}/chat/completions" if versioned else f"{base}/v1/chat/completions"


# ── Sleutels horen op de server ───────────────────────────────────────────────
#
# Deze proxy las de sleutel alleen uit de aanvraag (`body["key"]`). Dat werkte
# zolang elke client zijn eigen sleutel had: de Tauri-app kreeg ze via .env bij
# het bouwen, en de webapp via user_settings in Supabase.
#
# Op 2 sep 2026 is dat veranderd. Een lokaal gebouwde webbundel met
# VITE_-sleutels erin bleek publiek leesbaar, dus die zijn eruit gehaald. De
# gehoste app stuurt sindsdien een lege sleutel mee, en dan ging hier een lege
# Authorization-header naar boven. Dat kwam terug als 401 en werd in de UI
# getoond als "provider failed" -- wat leest als een dode sleutel in plaats van
# als een sleutel die er nooit was.
#
# De sleutel hoort daarom hier te staan, waar de browser er niet bij kan.
# Wat de client meestuurt wint nog steeds, zodat een eigen sleutel per gebruiker
# blijft werken; dit is de terugval, niet de vervanging.
#
# Namen die nog niet in .env staan mogen hier gewoon in: zodra je er een
# toevoegt werkt die provider, zonder dat deze code weer aangeraakt hoeft te
# worden.
_SERVER_KEYS: dict[str, tuple[str, ...]] = {
    "google":      ("GEMINI_API_KEY", "GOOGLE_API_KEY"),
    "gemini":      ("GEMINI_API_KEY", "GOOGLE_API_KEY"),
    "groq":        ("GROQ_API_KEY",),
    "hermes":      ("HERMES_API_KEY",),
    "openai":      ("OPENAI_API_KEY",),
    "anthropic":   ("ANTHROPIC_API_KEY",),
    "openrouter":  ("OPENROUTER_API_KEY",),
    "openrouter2": ("OPENROUTER2_API_KEY", "OPENROUTER_API_KEY"),
    "xai":         ("XAI_API_KEY", "GROK_API_KEY"),
    "grok":        ("XAI_API_KEY", "GROK_API_KEY"),
    "cerebras":    ("CEREBRAS_API_KEY",),
    "moonshot":    ("MOONSHOT_API_KEY", "KIMI_API_KEY"),
    "kimi":        ("MOONSHOT_API_KEY", "KIMI_API_KEY"),
    "deepseek":    ("DEEPSEEK_API_KEY",),
    "elevenlabs":  ("ELEVENLABS_API_KEY",),
    # ollama heeft geen sleutel nodig en staat hier bewust niet in.
}


def _server_key_for(provider: str) -> str:
    """De eerste gevulde sleutel voor deze provider, of een lege string."""
    for name in _SERVER_KEYS.get((provider or "").lower(), ()):
        value = os.environ.get(name)
        if value:
            return value
    return ""


@app.post("/realtime/client-secret", dependencies=[AUTH])
async def realtime_client_secret():
    """Mint one short-lived OpenAI Realtime client secret centrally.

    All AXE surfaces use this same route. The long-lived OPENAI_API_KEY stays
    on AXE Core; iPad/iPhone browsers never need or receive it. The returned
    value is OpenAI's ephemeral Realtime credential and is only used for the
    WebRTC handshake.
    """
    key = _server_key_for("openai")
    if not key:
        raise HTTPException(503, "OpenAI Realtime is not configured on AXE Core")
    try:
        async with httpx.AsyncClient(timeout=10) as client:
            response = await client.post(
                "https://api.openai.com/v1/realtime/client_secrets",
                headers={"Authorization": f"Bearer {key}", "Content-Type": "application/json"},
                json={"session": {"type": "realtime", "model": "gpt-realtime"}},
            )
    except httpx.HTTPError as exc:
        raise HTTPException(502, f"OpenAI Realtime is unreachable: {str(exc)[:160]}") from exc
    if response.is_error:
        # Never forward provider response bodies: they may contain operational
        # details. The status is enough for the client to surface a real error.
        raise HTTPException(502, f"OpenAI Realtime rejected AXE Core ({response.status_code})")
    data = response.json()
    secret = data.get("value") or (data.get("client_secret") or {}).get("value")
    if not secret:
        raise HTTPException(502, "OpenAI returned no Realtime client secret")
    return {"value": secret, "model": "gpt-realtime", "source": "axe-core"}


from provider_probe import probe_provider as _probe_provider  # noqa: E402


@app.get("/status/axe-core", dependencies=[AUTH])
async def axe_core_runtime_status():
    """Truthful shared AXE status for every UI surface.

    ONLINE means at least one centrally configured chat provider accepted an
    authenticated request right now. Merely having a key, local cache or a
    selected Primary never makes this green.
    """
    order = ("openai", "groq", "google", "anthropic", "openrouter")
    results: dict[str, dict[str, Any]] = {}
    for provider in order:
        key = _server_key_for(provider)
        if not key:
            results[provider] = {"configured": False, "reachable": False}
            continue
        ok, detail = await _probe_provider(provider, key)
        results[provider] = {"configured": True, "reachable": ok, "detail": detail}
        if ok:
            return {"online": True, "provider": provider, "providers": results, "source": "axe-core"}
    # De eigen modelbox heeft geen sleutel en geen tegoed: antwoordt hij, dan is AXE online.
    try:
        async with httpx.AsyncClient(timeout=6) as client:
            r = await client.get(os.environ.get("OLLAMA_HOST", "https://ollama.axecompanion.com").rstrip("/") + "/api/tags")
        ok_modelbox = r.status_code == 200 and bool(r.json().get("models"))
    except (httpx.HTTPError, ValueError):
        ok_modelbox = False
    results["ollama"] = {"configured": True, "reachable": ok_modelbox, "detail": "modelbox"}
    if ok_modelbox:
        return {"online": True, "provider": "ollama", "providers": results, "source": "axe-core"}
    return {"online": False, "provider": None, "providers": results, "source": "axe-core"}


@app.get("/voice/health", dependencies=[AUTH])
async def axe_voice_health():
    """Real central voice check: validates the server OpenAI credential."""
    key = _server_key_for("openai")
    if not key:
        return {"online": False, "voice": "marin", "reason": "not_configured", "source": "axe-core"}
    ok, detail = await _probe_provider("openai", key)
    return {"online": ok, "voice": "marin", "reason": None if ok else detail, "source": "axe-core"}


class VoiceTtsRequest(BaseModel):
    text: str


@app.post("/voice/tts", dependencies=[AUTH])
async def axe_voice_tts(req: VoiceTtsRequest):
    """Canonical AXE spoken output. Same central key and Marin identity everywhere."""
    text = (req.text or "").strip()
    if not text:
        raise HTTPException(422, "text is required")
    key = _server_key_for("openai")
    if not key:
        raise HTTPException(503, "AXE voice is not configured")
    payload = {
        "model": "gpt-4o-mini-tts",
        "voice": "marin",
        "input": text[:12000],
        "instructions": (
            "Speak in the language of the input, calm, low, warm and natural. "
            "Use fluent neutral Dutch for Dutch and a subtle calm British accent for English. "
            "Avoid announcer cadence, exaggerated enthusiasm and theatrical emphasis."
        ),
        "response_format": "mp3",
    }
    try:
        async with httpx.AsyncClient(timeout=45) as client:
            r = await client.post(
                "https://api.openai.com/v1/audio/speech",
                headers={"Authorization": f"Bearer {key}", "Content-Type": "application/json"},
                json=payload,
            )
    except httpx.HTTPError as exc:
        raise HTTPException(502, f"AXE voice unreachable: {type(exc).__name__}") from exc
    if r.is_error:
        raise HTTPException(502, f"AXE voice provider rejected request ({r.status_code})")
    return Response(content=r.content, media_type="audio/mpeg")


@app.get("/proxy/ai/providers", dependencies=[AUTH])
async def proxy_ai_providers():
    """Welke providers deze server zelf kan bedienen.

    Bestaat omdat het instellingenscherm anders liegt. Het keek alleen naar de
    sleutel in de browser, en sinds die er (terecht) uit is, stond bij elke
    provider "Not Configured" -- ook bij OpenAI en Groq, die aantoonbaar
    antwoorden. Een scherm dat een lege eigen la ziet en daaruit concludeert
    dat er niets is, is precies het soort stille misleiding dat deze codebase
    elders opruimt.

    Geeft namen terug, nooit waarden. Achter AUTH net als /proxy/ai: de lijst
    zegt precies welke betaalde sleutels hier te gebruiken zijn.
    """
    return {
        "providers": sorted({
            name for name in _SERVER_KEYS
            if _server_key_for(name)
        }),
        # ollama heeft geen sleutel nodig maar wordt wel bediend.
        "keyless": ["ollama"],
    }


def _rate_limit_headers(headers) -> dict:
    """Sanitized provider quota telemetry; never return auth/cookie headers."""
    out = {}
    for k, v in headers.items():
        lk = str(k).lower()
        if "ratelimit" in lk or lk == "retry-after":
            out[lk] = str(v)[:120]
    return out


@app.post("/proxy/ai/usage", dependencies=[AUTH])
async def proxy_ai_usage(body: dict = Body(...)):
    """Exact balance/credit information where the provider exposes it.

    Important distinction: a provider's purchased balance is NOT the same as
    its per-minute/day rate limit. Providers without a balance endpoint return
    supported=false; the frontend then shows last-known rate-limit telemetry
    from real model calls instead of inventing a percentage.
    """
    provider = str(body.get("provider") or "").strip().lower()
    key = str(body.get("key") or "").strip() or _server_key_for(provider)
    if not provider:
        raise HTTPException(400, "provider is required")
    if not key:
        return {"provider": provider, "configured": False, "supported": False, "reason": "no_key"}

    try:
        async with httpx.AsyncClient(timeout=10) as client:
            if provider in {"openrouter", "openrouter2"}:
                r = await client.get(
                    "https://openrouter.ai/api/v1/key",
                    headers={"Authorization": f"Bearer {key}"},
                )
                if r.is_error:
                    return {"provider": provider, "configured": True, "supported": True,
                            "error": f"OpenRouter HTTP {r.status_code}"}
                data = (r.json() or {}).get("data") or {}
                return {
                    "provider": provider, "configured": True, "supported": True,
                    "kind": "balance", "unit": "credits",
                    "usage": data.get("usage"),
                    "usage_daily": data.get("usage_daily"),
                    "usage_weekly": data.get("usage_weekly"),
                    "usage_monthly": data.get("usage_monthly"),
                    "limit": data.get("limit"),
                    "limit_remaining": data.get("limit_remaining"),
                    "limit_reset": data.get("limit_reset"),
                    "is_free_tier": data.get("is_free_tier"),
                    "rate_limit": data.get("rate_limit"),
                }

            if provider == "deepseek":
                r = await client.get(
                    "https://api.deepseek.com/user/balance",
                    headers={"Authorization": f"Bearer {key}"},
                )
                if r.is_error:
                    return {"provider": provider, "configured": True, "supported": True,
                            "error": f"DeepSeek HTTP {r.status_code}"}
                data = r.json() or {}
                return {
                    "provider": provider, "configured": True, "supported": True,
                    "kind": "balance", "unit": "currency",
                    "is_available": data.get("is_available"),
                    "balances": data.get("balance_infos") or [],
                }

            if provider == "elevenlabs":
                r = await client.get(
                    "https://api.elevenlabs.io/v1/user/subscription",
                    headers={"xi-api-key": key},
                )
                if r.is_error:
                    return {"provider": provider, "configured": True, "supported": True,
                            "error": f"ElevenLabs HTTP {r.status_code}"}
                data = r.json() or {}
                used = data.get("character_count")
                limit = data.get("character_limit")
                remaining = (max(0, limit - used)
                             if isinstance(limit, int) and isinstance(used, int) else None)
                return {
                    "provider": provider, "configured": True, "supported": True,
                    "kind": "balance", "unit": "credits",
                    "tier": data.get("tier"),
                    "status": data.get("status"),
                    "used": used,
                    "limit": limit,
                    "remaining": remaining,
                    "reset_unix": data.get("next_character_count_reset_unix"),
                    "billing_period": data.get("billing_period"),
                    "current_overage": data.get("current_overage"),
                }

        return {
            "provider": provider,
            "configured": True,
            "supported": False,
            "kind": "rate_limit",
            "reason": "provider_does_not_expose_balance_via_standard_key",
        }
    except httpx.HTTPError as e:
        return {"provider": provider, "configured": True, "supported": False,
                "error": str(e)[:200]}


@app.post("/proxy/ai", dependencies=[AUTH])
async def proxy_ai(body: dict = Body(...)):
    provider = body.get("provider")
    key = body.get("key", "")
    # Wat de client stuurt wint; anders de sleutel van deze server.
    if not key:
        key = _server_key_for(provider)
    model = body.get("model")
    fmt = body.get("format")
    base_url = (body.get("baseUrl") or "").rstrip("/")
    messages = body.get("messages")
    # Native tool calling. Afwezig bij elke bestaande aanroeper, dus het
    # marker-pad blijft ongemoeid: geen tools erin, geen tools eruit.
    tools = body.get("tools")
    tool_choice = body.get("toolChoice")
    if not all([provider, model, fmt, base_url]) or not isinstance(messages, list):
        raise HTTPException(400, "Missing required fields: provider, model, format, baseUrl, messages")

    # Opt-in: de chat vraagt first-token. Zonder stream blijft {text}.
    if wil_stream(body):
        return await proxy_ai_stream_response({**body, "key": key})

    raw_content = None
    stop_reason = None
    usage = None
    quota = None
    try:
        # Ollama cold-loads a model on first use after it's been evicted
        # (expected often now — OLLAMA_MAX_LOADED_MODELS=1 on the Hetzner
        # VPS unloads the previous model on every switch) and that alone can
        # take 20-90s on this box's CPU-only inference. The frontend already
        # budgets 90s for Ollama specifically (llmGateway.ts's isOllama
        # AbortSignal.timeout), but this backend call was cutting its own
        # upstream request off at a flat 25s regardless of provider — so a
        # perfectly healthy but cold Ollama model 502'd here long before the
        # frontend's own patience ran out. Match it for Ollama; every other
        # provider is a fast cloud API and keeps the original budget.
        proxy_timeout = 90 if provider == "ollama" else 25
        async with httpx.AsyncClient(timeout=proxy_timeout) as client:
            if fmt == "anthropic":
                sys_msg = next((m["content"] for m in messages if m.get("role") == "system"), None)
                # Anthropic's endpoint is BASE + /v1/messages, so the base must
                # not already end in /v1 — and for OpenAI-shaped providers it
                # usually does, which is exactly why someone types it here.
                #
                # Seen live 2026-08-20: POST https://api.anthropic.com/v1/v1/messages
                # -> 404, over and over, while Luka was adding credits to an
                # account that was never the problem.
                #
                # THE BRANCH ITSELF WAS ALSO WRONG, and that one cost more. The
                # chain read `if anthro_base.endswith("/v1") / elif fmt ==
                # "google" / else`, so it dispatched on the URL instead of the
                # format: every provider whose base ends in /v1 was sent down
                # the Anthropic path. https://api.openai.com/v1 ends in /v1, so
                # an OpenAI key went out as x-api-key to /v1/messages and came
                # back as a bare "Proxy HTTP 502" — which reads as a dead key,
                # not as a router sending the request to the wrong vendor.
                anthro_base = (base_url or "https://api.anthropic.com").rstrip("/")
                if anthro_base.endswith("/v1"):
                    anthro_base = anthro_base[:-3].rstrip("/")
                r = await client.post(
                    f"{anthro_base}/v1/messages",
                    headers={"x-api-key": key, "anthropic-version": "2023-06-01", "content-type": "application/json"},
                    json={
                        "model": model, "max_tokens": 4096,
                        **({"system": sys_msg} if sys_msg else {}),
                        **({"tools": tools} if tools else {}),
                        **({"tool_choice": tool_choice} if tool_choice else {}),
                        "messages": [m for m in messages if m.get("role") != "system"],
                    },
                )
                if r.is_error:
                    err = r.json().get("error", {}).get("message", f"Anthropic HTTP {r.status_code}") if r.headers.get("content-type", "").startswith("application/json") else f"Anthropic HTTP {r.status_code}"
                    raise HTTPException(502, err)
                # Het hele content-blok, niet alleen content[0].text.
                _d = r.json()
                _blocks = _d.get("content") or []
                text = next((b.get("text", "") for b in _blocks if b.get("type") == "text"), "")
                raw_content = _blocks
                stop_reason = _d.get("stop_reason")
                usage = _d.get("usage")
                quota = _rate_limit_headers(r.headers)

            elif fmt == "google":
                sys_msg = next((m["content"] for m in messages if m.get("role") == "system"), None)
                r = await client.post(
                    f"{base_url}/v1beta/models/{model}:generateContent",
                    params={"key": key},
                    json={
                        "contents": [
                            {"role": "user" if m.get("role") == "user" else "model", "parts": [{"text": m.get("content", "")}]}
                            for m in messages if m.get("role") != "system"
                        ],
                        **({"systemInstruction": {"parts": [{"text": sys_msg}]}} if sys_msg else {}),
                        "generationConfig": {"maxOutputTokens": 8192},
                    },
                )
                if r.is_error:
                    err = r.json().get("error", {}).get("message", f"Google HTTP {r.status_code}") if r.headers.get("content-type", "").startswith("application/json") else f"Google HTTP {r.status_code}"
                    raise HTTPException(502, err)
                _g = r.json()
                cands = _g.get("candidates") or [{}]
                text = ((cands[0].get("content") or {}).get("parts") or [{}])[0].get("text", "")
                usage = _g.get("usageMetadata")
                quota = _rate_limit_headers(r.headers)

            else:  # openai-compatible: OpenAI, OpenRouter, Groq, xAI, Krater, Ollama
                chat_url = _openai_chat_url(base_url)
                headers = {"Content-Type": "application/json"}
                if key:
                    headers["Authorization"] = f"Bearer {key}"
                r = await client.post(chat_url, headers=headers, json={"model": model, "messages": messages, **({"tools": tools} if tools else {}), **({"tool_choice": tool_choice} if tool_choice else {}), "max_tokens": 4096, "temperature": 0.7})
                try:  # verbruik per sleutel; alleen sleutels van deze server hebben een naam
                    import sleutel_teller
                    sleutel_teller.tel(key, r.status_code, int(((r.json() or {}).get("usage") or {}).get("total_tokens") or 0) if r.status_code == 200 else 0,
                                       tekst=r.text[:400] if r.status_code != 200 else None)
                except Exception:  # noqa: BLE001
                    pass
                if r.is_error:
                    err = r.json().get("error", {}).get("message", f"{provider} HTTP {r.status_code}") if r.headers.get("content-type", "").startswith("application/json") else f"{provider} HTTP {r.status_code}"
                    raise HTTPException(502, err)
                _j = r.json()
                _msg = ((_j.get("choices") or [{}])[0].get("message") or {})
                text = _msg.get("content", "") or ""
                raw_content = _msg.get("tool_calls") or []
                stop_reason = ((_j.get("choices") or [{}])[0]).get("finish_reason")
                usage = _j.get("usage")
                quota = _rate_limit_headers(r.headers)

        # "text" blijft ongewijzigd het eerste veld, dus elke bestaande
        # aanroeper werkt precies hetzelfde. De rest leest alleen de tool-lus.
        out = {"text": text}
        if raw_content:
            out["content"] = raw_content
        if stop_reason:
            out["stopReason"] = stop_reason
        if usage:
            out["usage"] = usage
        if quota:
            out["quota"] = quota
        return out
    except httpx.HTTPError as e:
        raise HTTPException(502, str(e)[:300])


@app.post("/proxy/exa", dependencies=[AUTH])
async def proxy_exa(body: dict = Body(...)):
    key = os.environ.get("EXA_API_KEY") or body.get("key", "")
    query = (body.get("query") or "").strip()
    if not key:
        raise HTTPException(503, "Exa not configured (set EXA_API_KEY on the server, or save your key in the app).")
    if not query:
        raise HTTPException(400, "Missing query")
    try:
        async with httpx.AsyncClient(timeout=20) as client:
            r = await client.post(
                "https://api.exa.ai/search",
                headers={"Content-Type": "application/json", "x-api-key": key},
                json={
                    "query": query,
                    "numResults": body.get("numResults") or 5,
                    "type": "auto",
                    "contents": {"text": {"maxCharacters": 500}},
                },
            )
        return Response(content=r.content, status_code=r.status_code, media_type="application/json")
    except httpx.HTTPError as e:
        raise HTTPException(502, str(e)[:300])


_AXON_FUNCTIES = "https://ktaditgtbubonrahyiig.supabase.co/functions/v1"
# Alleen deze twee: schrijven wat AXE wil onthouden en terughalen wat relevant is.
_AXON_PADEN = {"remember": "POST", "context-pack": "GET"}


@app.post("/proxy/axon", dependencies=[AUTH])
async def proxy_axon(body: dict = Body(...)):
    """AXON Memory via de VPS. 15 nov: AXON's functies staan alleen
    app.axon-memory.com toe (CORS), dus vanuit de app faalde élke aanroep --
    schrijven én lezen -- en stond AXON op 'Failed'. Server-naar-server heeft
    geen CORS. De sleutel komt uit de app (Luka kiest welk AXON-account) of
    AXON_API_KEY; hij wordt niet bewaard of gelogd."""
    pad = str(body.get("path") or "")
    methode = _AXON_PADEN.get(pad)
    if not methode:
        raise HTTPException(400, f"path must be one of {', '.join(_AXON_PADEN)}")
    key = (str(body.get("key") or "") or os.environ.get("AXON_API_KEY", "")).strip()
    if not key:
        raise HTTPException(503, "No AXON key: save it in Settings, or set AXON_API_KEY on the server.")
    kop = {"Authorization": f"Bearer {key}", "Content-Type": "application/json"}
    try:
        async with httpx.AsyncClient(timeout=20) as client:
            if methode == "GET":
                params = {k: str(v) for k, v in (body.get("query") or {}).items() if v is not None}
                r = await client.get(f"{_AXON_FUNCTIES}/{pad}", headers=kop, params=params)
            else:
                r = await client.post(f"{_AXON_FUNCTIES}/{pad}", headers=kop, json=body.get("payload") or {})
        return Response(content=r.content, status_code=r.status_code,
                        media_type=r.headers.get("content-type", "application/json"))
    except httpx.HTTPError as e:
        raise HTTPException(502, str(e)[:300])


@app.post("/proxy/fish-tts", dependencies=[AUTH])
async def proxy_fish_tts(body: dict = Body(...)):
    # Fish Audio's API doesn't answer CORS preflight (OPTIONS) requests
    # properly — it 401s them instead of returning Access-Control-Allow-*
    # headers — so a packaged Tauri app calling it directly from the webview
    # gets silently blocked before the real POST ever goes out ("Load
    # failed"). Same fix as Exa/the LLM providers: proxy server-to-server,
    # where CORS doesn't apply. Verified working via direct curl.
    key = os.environ.get("FISH_AUDIO_API_KEY") or body.get("key", "")
    text = (body.get("text") or "").strip()
    voice_id = body.get("voiceId") or body.get("reference_id") or ""
    if not key:
        raise HTTPException(503, "Fish Audio not configured (set FISH_AUDIO_API_KEY on the server, or save your key in the app).")
    if not text or not voice_id:
        raise HTTPException(400, "Missing text or voiceId")
    try:
        async with httpx.AsyncClient(timeout=30) as client:
            r = await client.post(
                "https://api.fish.audio/v1/tts",
                headers={"Authorization": f"Bearer {key}", "Content-Type": "application/json", "model": "s2.1-pro-free"},
                json={"text": text[:4000], "reference_id": voice_id, "format": "mp3", "speed": body.get("speed") or 1.0},
            )
        if r.is_error:
            raise HTTPException(502, f"Fish Audio HTTP {r.status_code}: {r.text[:200]}")
        return Response(content=r.content, status_code=200, media_type="audio/mpeg")
    except httpx.HTTPError as e:
        raise HTTPException(502, str(e)[:300])

# ══════════════════════════════════════════════════════════════════════════════
# MARKET DATA — real historical candles + news, server-side keys only
# ══════════════════════════════════════════════════════════════════════════════
# AXE ALGO's risk/backtest engine reads MetaAPI's own broker history first
# (tradingAgentEngine.ts, backtestEngine.ts) — these exist for when that isn't
# enough: no MT5 connected yet, a symbol the broker doesn't carry, or deeper
# history than the broker keeps. TWELVEDATA_API_KEY/FINNHUB_API_KEY were
# already provisioned in this VPS's .env from the AXE-VAULT sync but nothing
# used them until now. Keys stay server-side on purpose: a Vite app bakes
# every VITE_-prefixed env var straight into its shipped JS bundle, so a paid
# key would be trivially extractable from the packaged Tauri app if it lived
# client-side — trading-os.json in the vault has the same note carved in for
# exactly this reason. Gated behind AUTH (like /proxy/exa): this gets hit
# every autopilot cycle x every symbol, and an open unauthenticated proxy
# would let anyone who finds the URL burn through a paid quota.

_TD_SYMBOL_MAP = {
    "XAUUSD": "XAU/USD", "XAGUSD": "XAG/USD",
    "EURUSD": "EUR/USD", "GBPUSD": "GBP/USD", "USDJPY": "USD/JPY",
    "USDCHF": "USD/CHF", "AUDUSD": "AUD/USD", "NZDUSD": "NZD/USD", "USDCAD": "USD/CAD",
    "BTCUSD": "BTC/USD", "ETHUSD": "ETH/USD",
}


def _td_symbol(symbol: str) -> str:
    # Falls through unmapped (indices, commodities beyond XAU/XAG) as-is —
    # TwelveData's own error message is more honest than a guessed ticker.
    return _TD_SYMBOL_MAP.get(symbol.strip().upper(), symbol.strip().upper())


# TwelveData's name for markets the broker calls something else.
#
# Measured 2026-08-23: ETHUSD and XAUUSD resolve fine, NAS100 / US30 / GER40 all
# come back "symbol parameter is missing or invalid". The crew then wrote
# "Price: unavailable right now — do not fabricate a level" into its own brief
# and reasoned about an index without a price, which is the failure mode this
# whole registry idea exists to prevent: one market, a different name per
# provider.
#
# FX and crypto pass through untouched — TwelveData uses the same names there,
# and mapping what already works is how a table like this starts drifting.
# Verified against the live API on 2026-08-23, one call at a time so a rate
# limit could not be mistaken for a bad name — which is exactly what a first,
# faster pass did read like.
#
# The mapping is correct and the data still is not free: NAS100 -> NDX changed
# the answer from "symbol is invalid" to "available starting with the Grow or
# Venture plan". That is a better error, not a working feature. Indices need a
# paid TwelveData tier; FX, metals and crypto do not, and those are what the
# crew gets a real price for today.
#
# Left in place deliberately. When the plan is upgraded these start working
# with no code change, and until then the error says the true reason instead
# of blaming the symbol.
_TWELVEDATA_SYMBOL = {
    "NAS100": "NDX",     # paid tier
    "US500": "SPX",      # paid tier
    "US30": "DJI",       # name still not accepted — not yet solved
    "GER40": "DAX",      # resolves; empty on this plan
    "UK100": "UKX",
    "JP225": "N225",
    "WTIUSD": "WTI/USD",
    "BCOUSD": "BRENT/USD",
}


import twelvedata_budget as _td_budget


def _td_engine_env() -> dict[str, str]:
    """Zelfde .env voor de engines, maar zonder sleutel als het dagbudget op is.

    Geen wijziging aan orderlogica: alleen of de subprocess de sleutel meekrijgt.
    """
    env = {**os.environ}
    if not _td_budget.mag("handel"):
        env["TWELVEDATA_API_KEY"] = ""
        return env
    _td_budget.boek(1)
    return env


async def _fetch_twelvedata_history(
    symbol: str, interval: str, outputsize: int, *, prioriteit: str = "handel",
) -> dict:
    # Canonical AXE name in, provider name out. Unmapped symbols pass through.
    symbol = _TWELVEDATA_SYMBOL.get(symbol.upper(), symbol)
    outputsize = max(50, min(outputsize, 5000))
    cached = _td_budget.cache_get(symbol, interval, outputsize)
    if cached:
        return cached
    if not _td_budget.mag(prioriteit):
        return {"ok": False, "error": "TwelveData: daily credit budget reserved for trading"}
    key = os.environ.get("TWELVEDATA_API_KEY", "")
    if not key:
        return {"ok": False, "error": "TWELVEDATA_API_KEY not configured on the server."}
    td_symbol = _td_symbol(symbol)
    async with httpx.AsyncClient(timeout=20) as client:
        r = await client.get(
            "https://api.twelvedata.com/time_series",
            params={"symbol": td_symbol, "interval": interval, "outputsize": outputsize, "apikey": key, "order": "ASC"},
        )
    try:
        data = r.json()
    except ValueError as exc:
        return {"ok": False, "error": f"TwelveData: invalid response ({exc.__class__.__name__})"}
    if not isinstance(data, dict):
        return {"ok": False, "error": "TwelveData: unexpected payload"}
    if data.get("status") == "error":
        fout = f"TwelveData: {data.get('message', 'unknown error')}"
        if _td_budget.credits_op(fout) or r.status_code == 429:
            _td_budget.uitgeput()
        return {"ok": False, "error": fout}
    values = data.get("values") or []
    candles = []
    for v in values:
        try:
            candles.append(
                {
                    "time": v.get("datetime"),
                    "open": float(v["open"]), "high": float(v["high"]),
                    "low": float(v["low"]), "close": float(v["close"]),
                    "volume": float(v.get("volume") or 0),
                }
            )
        except (KeyError, TypeError, ValueError):
            continue
    if not candles:
        return {"ok": False, "error": f"TwelveData: no candles for {td_symbol}"}
    _td_budget.boek(1)
    result = {"ok": True, "symbol": symbol.upper(), "source": "twelvedata", "candles": candles}
    _td_budget.cache_put(symbol, interval, outputsize, result)
    return result


@app.get("/backtest/vectorbt", dependencies=[AUTH])
async def backtest_vectorbt(symbol: str, interval: str = "1h", outputsize: int = 1000):
    """AXE Algo's vectorbt self-test engine. Runs the clean vbt:* strategies
    over real candles in an ISOLATED venv (/opt/axe-trading) — its heavy pinned
    deps never touch this API's env — and returns per-strategy metrics that
    AXE Core folds into the per-pair×strategy ledger as backtest priors."""
    py = "/opt/axe-trading/venv/bin/python"
    script = "/opt/axe-trading/vbt_backtest.py"
    if not os.path.exists(py) or not os.path.exists(script):
        raise HTTPException(status_code=503, detail="vectorbt self-test engine not installed on this host")
    try:
        proc = await asyncio.create_subprocess_exec(
            py, script, symbol, interval, str(outputsize),
            stdout=asyncio.subprocess.PIPE, stderr=asyncio.subprocess.PIPE,
            env=_td_engine_env(),
        )
        out, err = await asyncio.wait_for(proc.communicate(), timeout=150)
    except asyncio.TimeoutError:
        raise HTTPException(status_code=504, detail="vectorbt backtest timed out")
    try:
        return json.loads(out.decode() or "{}")
    except Exception:
        detail = (err.decode() or out.decode() or "no output")[:400]
        raise HTTPException(status_code=500, detail=f"vectorbt output not JSON: {detail}")


@app.get("/signal/vectorbt", dependencies=[AUTH])
async def signal_vectorbt(symbol: str, interval: str = "1h", outputsize: int = 400):
    """Current buy/sell/hold per vbt:* strategy on the latest bar — lets AXE
    Algo actually TRADE a vectorbt strategy the ledger selected, not just rank
    it. Same isolated engine as /backtest/vectorbt, run in 'signal' mode."""
    py = "/opt/axe-trading/venv/bin/python"
    script = "/opt/axe-trading/vbt_backtest.py"
    if not os.path.exists(py) or not os.path.exists(script):
        raise HTTPException(status_code=503, detail="vectorbt engine not installed on this host")
    try:
        proc = await asyncio.create_subprocess_exec(
            py, script, symbol, interval, str(outputsize), "signal",
            stdout=asyncio.subprocess.PIPE, stderr=asyncio.subprocess.PIPE,
            env=_td_engine_env(),
        )
        out, err = await asyncio.wait_for(proc.communicate(), timeout=90)
    except asyncio.TimeoutError:
        raise HTTPException(status_code=504, detail="vectorbt signal timed out")
    try:
        return json.loads(out.decode() or "{}")
    except Exception:
        detail = (err.decode() or out.decode() or "no output")[:400]
        raise HTTPException(status_code=500, detail=f"vectorbt output not JSON: {detail}")


# ── NautilusTrader engine ───────────────────────────────────────────────────
#
# Second framework, own venv, same contract as vectorbt. It needs python>=3.11
# and vectorbt does not, which is the whole reason these are separate venvs
# rather than one shared "trading" env: upgrading one must never be able to
# break the other.
#
# The vectorbt routes above are deliberately left as they are. They are running
# in production and a refactor of working code buys nothing here; the shared
# helper below exists so this engine does not add a third and fourth copy of
# the same subprocess dance.

NAUTILUS_PY = "/opt/axe-nautilus/venv/bin/python"
NAUTILUS_SCRIPT = "/opt/axe-nautilus/nautilus_backtest.py"


async def _run_engine(py: str, script: str, label: str, args: list[str], timeout: int) -> dict:
    """Run a framework engine out-of-process and return its JSON.

    Engines are separate processes on purpose: a numba or Rust import that dies
    takes its own subprocess with it and not this API."""
    if not os.path.exists(py) or not os.path.exists(script):
        raise HTTPException(status_code=503, detail=f"{label} engine not installed on this host")
    # Hoeveel engines tegelijk: zie zuinig.py. Een TradingAgents-debat of
    # -backtest duurt minuten en vraagt ~360 MB, dus één tegelijk; de rest
    # (vbt, nautilus, kronos) twee. Het signaal leest alleen een cache.
    if label.endswith("signal"):
        beperking = _contextlib.nullcontext()
    elif label.startswith("tradingagents"):
        beperking = zuinig_slot("ta", 1, 0, sleutel=f"{label} {args}")
    else:
        beperking = zuinig_slot("engine", 2, 0, sleutel=f"{label} {args}")
    try:
        with beperking:
            proc = await asyncio.create_subprocess_exec(
                py, script, *args,
                stdout=asyncio.subprocess.PIPE, stderr=asyncio.subprocess.PIPE,
                env=_td_engine_env(),
                preexec_fn=lagere_prioriteit,
            )
            try:
                out, err = await asyncio.wait_for(proc.communicate(), timeout=timeout)
            except asyncio.TimeoutError:
                # Afmaken, niet laten doorlopen: een verlopen run hield zijn
                # geheugen vast tot hij uit zichzelf klaar was.
                proc.kill()
                raise HTTPException(status_code=504, detail=f"{label} timed out")
    except Bezet as e:
        raise HTTPException(status_code=429, detail=f"{label}: {e}")
    try:
        return json.loads(out.decode() or "{}")
    except Exception:
        detail = (err.decode() or out.decode() or "no output")[:400]
        raise HTTPException(status_code=500, detail=f"{label} output not JSON: {detail}")


@app.get("/backtest/nautilus", dependencies=[AUTH])
async def backtest_nautilus(symbol: str, interval: str = "1h", outputsize: int = 1000):
    """NautilusTrader self-test. Runs the nt:* strategies through a real
    matching engine — each one a bracket with a stop and a target filled
    against every bar's high and low — and returns the same six metrics
    vectorbt does, which AXE Core folds into the same ledger as priors.

    Slower than vectorbt by nature: this simulates order by order rather than
    vectorising, so the timeout is longer."""
    return await _run_engine(
        NAUTILUS_PY, NAUTILUS_SCRIPT, "nautilus backtest",
        [symbol, interval, str(outputsize)], 300,
    )


KRONOS_PY = "/opt/axe-kronos/venv/bin/python"
KRONOS_SCRIPT = "/opt/axe-kronos/kronos_forecast.py"


@app.get("/backtest/kronos", dependencies=[AUTH])
async def backtest_kronos(symbol: str, interval: str = "1h", outputsize: int = 512):
    """Kronos walk-forward self-test -> ledger prior.

    Bounded by design. Every step is a sampled transformer forecast on CPU, so
    a full sweep would not return inside any sane timeout and would leave the
    ledger with no row at all. Measured 2026-08-21: one forecast takes ~12s on
    this box, so forty steps is roughly eight minutes."""
    return await _run_engine(
        KRONOS_PY, KRONOS_SCRIPT, "kronos backtest",
        [symbol, interval, str(outputsize)], 900,
    )


@app.get("/signal/kronos", dependencies=[AUTH])
async def signal_kronos(symbol: str, interval: str = "1h", outputsize: int = 512):
    """What Kronos expects the close to be HORIZON bars out, turned into a side.

    The model returns prices, not buy/sell. The translation lives in the engine
    and is deliberately conservative: a move must clear a fraction of ATR before
    it counts, because anything smaller is inside the noise the sampler itself
    produces."""
    return await _run_engine(
        KRONOS_PY, KRONOS_SCRIPT, "kronos signal",
        [symbol, interval, str(outputsize), "signal"], 120,
    )


@app.get("/signal/nautilus", dependencies=[AUTH])
async def signal_nautilus(symbol: str, interval: str = "1h", outputsize: int = 400):
    """Current buy/sell/hold per nt:* strategy on the latest bar, so AXE Algo
    can trade a Nautilus strategy the ledger selected. Signal mode does not
    start the matching engine at all — it reads the same signal definitions the
    backtest uses, so the two can never disagree."""
    return await _run_engine(
        NAUTILUS_PY, NAUTILUS_SCRIPT, "nautilus signal",
        [symbol, interval, str(outputsize), "signal"], 90,
    )


# ── TradingAgents engine ────────────────────────────────────────────────────
#
# Third framework, and the one with a different cost shape: every decision is a
# real multi-agent LLM conversation, so it is priced in minutes where the other
# two are priced in seconds. It runs against this box's OWN Ollama, so it costs
# no provider quota and cannot be broken by a revoked key -- which is what makes
# it safe for the autopilot to call at all.

TA_PY = "/opt/axe-tradingagents/venv/bin/python"
TA_SCRIPT = "/opt/axe-tradingagents/tradingagents_engine.py"


@app.get("/backtest/tradingagents", dependencies=[AUTH])
async def backtest_tradingagents(symbol: str, interval: str = "1h", outputsize: int = 0, dates: int = 4):
    """Small walk-forward: a handful of dates, each a full debate, scored on
    what the price actually did next. Deliberately few -- this is the honest
    alternative to pretending a thousand-bar sweep is possible with an LLM in
    the loop."""
    return await _run_engine(
        TA_PY, TA_SCRIPT, "tradingagents backtest",
        [symbol, interval, str(outputsize), "backtest", str(dates)], 1800,
    )


@app.get("/signal/tradingagents", dependencies=[AUTH])
async def signal_tradingagents(symbol: str, interval: str = "1h"):
    """The firm's LAST decision, read from cache. Never runs a model.

    Measured on this box: one debate runs past four minutes on the 8B model and
    on the 3B one alike -- the cost is the number of sequential tool-using
    calls, not the model. So a live signal path that waits for a debate would
    stall every trading cycle, and capping it shorter just means ta:debate gets
    promoted by the ledger and then times out into hold forever: wired, ranked,
    and silently never trading.

    Hence the split. This reads what /refresh wrote, in milliseconds. A missing
    or day-old cache comes back as hold with a reason attached."""
    return await _run_engine(
        TA_PY, TA_SCRIPT, "tradingagents signal",
        [symbol, interval, "0", "signal"], 30,
    )


@app.get("/refresh/tradingagents", dependencies=[AUTH])
async def refresh_tradingagents(symbol: str, interval: str = "1h"):
    """Run a real debate and cache the answer. Minutes, by design — call it on
    a schedule, not in a trading loop."""
    return await _run_engine(
        TA_PY, TA_SCRIPT, "tradingagents refresh",
        [symbol, interval, "0", "refresh"], 1800,
    )


@app.get("/frameworks/status", dependencies=[AUTH])
async def frameworks_status():
    """Which engines are actually on this box.

    The Frameworks tab used to decide "wired" from a constant in the frontend,
    which meant it would have claimed an engine was live the moment the code
    naming it shipped — regardless of whether anything was installed here. This
    project has been caught by written-but-never-connected three times; a tab
    whose whole purpose is to say which frameworks are real should not be
    reading its answer off a hard-coded list."""
    return {
        "ok": True,
        "frameworks": {
            "vbt": {"installed": os.path.exists("/opt/axe-trading/venv/bin/python")
                    and os.path.exists("/opt/axe-trading/vbt_backtest.py")},
            "nt": {"installed": os.path.exists(NAUTILUS_PY) and os.path.exists(NAUTILUS_SCRIPT)},
            "kr": {"installed": os.path.exists(KRONOS_PY) and os.path.exists(KRONOS_SCRIPT)},
            "ta": {"installed": os.path.exists(TA_PY) and os.path.exists(TA_SCRIPT)},
        },
    }


async def _fetch_finnhub_news(category: str, limit: int) -> dict:
    key = os.environ.get("FINNHUB_API_KEY", "")
    if not key:
        return {"ok": False, "error": "FINNHUB_API_KEY not configured on the server."}
    limit = max(1, min(limit, 50))
    async with httpx.AsyncClient(timeout=15) as client:
        r = await client.get("https://finnhub.io/api/v1/news", params={"category": category, "token": key})
    if r.is_error:
        return {"ok": False, "error": f"Finnhub HTTP {r.status_code}: {r.text[:200]}"}
    items = r.json() or []
    news = [
        {
            "id": str(a.get("id")), "headline": a.get("headline"), "summary": a.get("summary"),
            "url": a.get("url"), "source": a.get("source"), "datetime": a.get("datetime"),
            "image": a.get("image"),
        }
        for a in items[:limit]
    ]
    return {"ok": True, "category": category, "source": "finnhub", "news": news}


async def _fetch_finnhub_calendar() -> dict:
    key = os.environ.get("FINNHUB_API_KEY", "")
    if not key:
        return {"ok": False, "error": "FINNHUB_API_KEY not configured on the server."}
    async with httpx.AsyncClient(timeout=15) as client:
        r = await client.get("https://finnhub.io/api/v1/calendar/economic", params={"token": key})
    if r.is_error:
        # Finnhub's economic calendar is a paid-tier endpoint on some plans —
        # surface that honestly rather than pretend it's empty.
        return {"ok": False, "error": f"Finnhub calendar HTTP {r.status_code}: {r.text[:200]}"}
    raw_events = (r.json() or {}).get("economicCalendar") or []
    # Finnhub's own field is `time`; DataPlanePanel.tsx's CalendarEvent
    # expects `date`. Normalized here so it's already correct whenever this
    # unlocks on a higher Finnhub tier.
    events = [
        {"event": e.get("event"), "date": e.get("time"), "impact": e.get("impact"), "country": e.get("country")}
        for e in raw_events
    ]
    return {"ok": True, "source": "finnhub", "events": events}


_FRED_SERIES = {"real_yield_10y": "DFII10", "dxy": "DTWEXBGS", "fed_funds": "FEDFUNDS"}


async def _fetch_fred_series(name: str) -> dict:
    key = os.environ.get("FRED_API_KEY", "")
    if not key:
        return {"ok": False, "error": "FRED_API_KEY not configured on the server."}
    series_id = _FRED_SERIES.get(name)
    if not series_id:
        return {"ok": False, "error": f"Unknown macro series '{name}'."}
    async with httpx.AsyncClient(timeout=15) as client:
        r = await client.get(
            "https://api.stlouisfed.org/fred/series/observations",
            params={"series_id": series_id, "api_key": key, "file_type": "json", "sort_order": "desc", "limit": 1},
        )
    if r.is_error:
        return {"ok": False, "error": f"FRED HTTP {r.status_code}: {r.text[:200]}"}
    obs = (r.json() or {}).get("observations") or []
    return {"ok": True, "source": "fred", "series_id": series_id, "observations": obs}


# De releases waarvan FRED een echte agenda kent, met hun release_id.
# FOMC (101) staat er bewust NIET in: dat geeft 127 opeenvolgende kalenderdagen
# terug, want FRED modelleert het als een dagelijkse reeks. Meenemen zou de
# trechter elke USD-pair elke dag laten blokkeren -- een poort die altijd vuurt
# is een gesloten desk.
_FRED_HIGH_IMPACT_RELEASES = {
    50: "Employment Situation",
    10: "Consumer Price Index",
    46: "Producer Price Index",
    53: "Gross Domestic Product",
    54: "Personal Income and Outlays",
    9: "Advance Monthly Sales for Retail and Food Services",
}


async def _fetch_fred_calendar(days: int = 7, back: int = 0) -> dict:
    """De hoog-impact releases rond vandaag, per release opgevraagd.

    /fred/releases/dates over een bereik kan deze vraag niet beantwoorden: met
    include_release_dates_with_no_data=true is het een raster waarin elke
    release elke dag staat, en met false komen alleen de releases van vandaag
    terug. Per release werkt wel, en levert de echte maandelijkse data.

    `back` opent hetzelfde venster naar áchteren. Zonder dat kon dit endpoint
    alleen zeggen wát er aankomt, en niet wat het de vorige keren deed — en dat
    tweede is waar een positiegrootte uit volgt. De poort in
    domain/tradingIntel/economicCalendar.ts vraagt vooruit; de impactgeschiedenis
    in gebeurtenisImpact.ts vraagt terug. Eén tool, twee richtingen, in plaats
    van een tweede endpoint dat hetzelfde nog eens op zijn eigen manier doet.

    Bij `back=0` gaat de aanvraag er woordelijk hetzelfde uit als voorheen:
    dezelfde params, dezelfde limit. De beslisfunnel draait hier al maanden op
    en die mag hier niets van merken.
    """
    key = os.environ.get("FRED_API_KEY", "")
    if not key:
        return {"ok": False, "error": "FRED_API_KEY not configured on the server."}
    try:
        days = max(1, min(int(days), 90))
    except (TypeError, ValueError):
        days = 7

    try:
        back = max(0, min(int(back), 800))
    except (TypeError, ValueError):
        back = 0

    vandaag = datetime.now(timezone.utc).date()
    start = vandaag - timedelta(days=back)
    end = vandaag + timedelta(days=days)

    # Zes volstaat voor een blik vooruit; over een jaar terug zijn het er per
    # release een stuk of dertien. Te laag zetten geeft geen fout maar een
    # stilzwijgend afgekapte geschiedenis, en dat is precies het soort gat dat
    # er als een rustige periode uitziet.
    limiet = 6 if back == 0 else max(6, min(((back + days) // 25) + 4, 100))
    out = []
    async with httpx.AsyncClient(timeout=25) as client:
        for rid, name in _FRED_HIGH_IMPACT_RELEASES.items():
            try:
                r = await client.get(
                    "https://api.stlouisfed.org/fred/release/dates",
                    params={
                        "release_id": rid,
                        "api_key": key,
                        "file_type": "json",
                        "include_release_dates_with_no_data": "true",
                        "sort_order": "asc",
                        "limit": limiet,
                        # realtime_end alleen meesturen wanneer er terug wordt
                        # gekeken: bij back=0 blijft de aanvraag identiek aan
                        # hoe hij maanden heeft gedraaid.
                        **({"realtime_end": end.isoformat()} if back else {}),
                        "realtime_start": start.isoformat(),
                    },
                )
                if r.is_error:
                    continue
                for row in (r.json().get("release_dates") or []):
                    d = row.get("date")
                    if d and start.isoformat() <= d <= end.isoformat():
                        # De naam komt uit onze eigen tabel: dit endpoint geeft
                        # hem niet mee, en de app filtert op exacte naam.
                        out.append({"date": d, "release_name": name})
            except Exception as e:
                logging.warning(f"[fred_calendar] release {rid} failed: {e}")

    out.sort(key=lambda x: x["date"])
    return {"ok": True, "source": "fred", "release_dates": out}


async def _fetch_polymarket_bias() -> dict:
    # Public API, no key. Not filtered per-symbol — the top-volume market
    # catalog skews sports/entertainment moment to moment, so a plain
    # "?order=volume" listing was mostly noise for a trading context. A
    # macro-keyword search keeps this to the Fed/inflation/rates markets
    # that actually bear on FX and index decisions.
    try:
        async with httpx.AsyncClient(timeout=15) as client:
            r = await client.get(
                "https://gamma-api.polymarket.com/public-search",
                params={"q": "fed rate inflation recession", "limit_per_type": 8},
            )
        if r.is_error:
            return {"ok": False, "error": f"Polymarket HTTP {r.status_code}: {r.text[:200]}"}
        events = (r.json() or {}).get("events") or []
        items = [
            {"question": m.get("question"), "outcomePrices": m.get("outcomePrices"), "volume": m.get("volume")}
            for e in events
            for m in (e.get("markets") or [])[:2]
        ]
        items.sort(key=lambda m: float(m.get("volume") or 0), reverse=True)
        return {"ok": True, "source": "polymarket", "markets": items[:8]}
    except httpx.HTTPError as e:
        return {"ok": False, "error": str(e)[:300]}


@app.get("/market/history", dependencies=[AUTH])
async def market_history(symbol: str, interval: str = "1h", outputsize: int = 300):
    try:
        result = await _fetch_twelvedata_history(symbol, interval, outputsize)
    except httpx.HTTPError as e:
        raise HTTPException(502, str(e)[:300])
    if not result["ok"]:
        raise HTTPException(503 if "not configured" in result["error"] else 502, result["error"])
    return result


# NorthSea-desk: koper, Brent en DXY (24 nov). Zie markt_dag.py waarom niet via
# fetchMarketSnapshot. 5 min cache: de desk ververst elke 5 min per open venster.
import markt_dag as _markt_dag
_MARKT_DAG_CACHE: dict[str, tuple[float, dict]] = {}


@app.get("/market/daily", dependencies=[AUTH])
async def market_daily(symbol: str):
    sym = symbol.upper().replace("/", "")
    if sym not in _markt_dag.DESK_SYMBOLEN:
        raise HTTPException(400, f"unknown desk symbol {symbol!r}; allowed: {sorted(_markt_dag.DESK_SYMBOLEN)}")
    nu = time.monotonic()
    hit = _MARKT_DAG_CACHE.get(sym)
    if hit and nu - hit[0] < 300:
        return hit[1]
    yahoo = _markt_dag.DESK_SYMBOLEN[sym][0]
    try:
        async with httpx.AsyncClient(timeout=10) as client:
            r = await client.get(f"https://query1.finance.yahoo.com/v8/finance/chart/{yahoo}",
                                 params={"range": "3mo", "interval": "1d"},
                                 headers={"User-Agent": "Mozilla/5.0 (AXE desk)"})
        uit = _markt_dag.samenvatting(sym, _markt_dag.dag_balken(r.json()))
    except (httpx.HTTPError, ValueError) as e:
        uit = {"ok": False, "symbol": sym, "error": str(e)[:200]}
    if uit.get("ok"):
        _MARKT_DAG_CACHE[sym] = (nu, uit)
    return uit


@app.get("/market/news", dependencies=[AUTH])
async def market_news(category: str = "forex", limit: int = 20):
    try:
        result = await _fetch_finnhub_news(category, limit)
    except httpx.HTTPError as e:
        raise HTTPException(502, str(e)[:300])
    if not result["ok"]:
        raise HTTPException(503 if "not configured" in result["error"] else 502, result["error"])
    return result


# ── Agent toolbox — catalog + generic dispatch + standing decision context ──
# Backs DataPlanePanel.tsx (agent toolbox + macro/calendar/news/crowd-bias
# context), which was already fully built client-side against this exact
# contract (MarketTool/MarketToolResult/MacroBrief) with nothing behind it —
# every call 404'd. All actual fetching reuses the helpers above.

_MARKET_TOOLS = [
    {"name": "twelvedata_history", "args": {"symbol": "EURUSD", "interval": "1h"}, "description": "Historical OHLC candles (TwelveData)", "env": "TWELVEDATA_API_KEY"},
    {"name": "finnhub_news", "args": {"category": "forex"}, "description": "Market news headlines (Finnhub)", "env": "FINNHUB_API_KEY"},
    {"name": "finnhub_calendar", "args": {}, "description": "Economic calendar (Finnhub)", "env": "FINNHUB_API_KEY"},
    {"name": "fred_macro", "args": {"name": "fed_funds"}, "description": "Macro series: real yield / dollar index / fed funds (FRED)", "env": "FRED_API_KEY"},
    {"name": "fred_calendar", "args": {"days": 7}, "description": "US economic release schedule (FRED)", "env": "FRED_API_KEY"},
    {"name": "polymarket_bias", "args": {}, "description": "Crowd-sourced prediction-market odds (Polymarket, no key needed)", "env": None},
]


@app.get("/marketdata/tools", dependencies=[AUTH])
async def marketdata_tools():
    tools = [
        {**{k: v for k, v in t.items() if k != "env"}, "configured": bool(t["env"] is None or os.environ.get(t["env"]))}
        for t in _MARKET_TOOLS
    ]
    return {"tools": tools, "configured_count": sum(1 for t in tools if t["configured"]), "total": len(tools)}


class MarketToolCallRequest(BaseModel):
    tool: str
    args: dict = {}


@app.post("/marketdata/call", dependencies=[AUTH])
async def marketdata_call(req: MarketToolCallRequest):
    try:
        if req.tool == "twelvedata_history":
            data = await _fetch_twelvedata_history(
                req.args.get("symbol", "EURUSD"), req.args.get("interval", "1h"), int(req.args.get("outputsize", 300)),
            )
        elif req.tool == "finnhub_news":
            data = await _fetch_finnhub_news(req.args.get("category", "forex"), int(req.args.get("limit", 20)))
        elif req.tool == "finnhub_calendar":
            data = await _fetch_finnhub_calendar()
        elif req.tool == "fred_macro":
            data = await _fetch_fred_series(req.args.get("name", "fed_funds"))
        elif req.tool == "fred_calendar":
            data = await _fetch_fred_calendar(req.args.get("days", 7), req.args.get("back", 0))
        elif req.tool == "polymarket_bias":
            data = await _fetch_polymarket_bias()
        else:
            raise HTTPException(400, f"Unknown tool '{req.tool}'")
    except httpx.HTTPError as e:
        return {"tool": req.tool, "ok": False, "source": "", "data": None, "error": str(e)[:300]}
    source = data.get("source", "")
    ok = bool(data.get("ok"))
    return {"tool": req.tool, "ok": ok, "source": source, "data": data if ok else None, "error": None if ok else data.get("error")}


@app.get("/marketdata/brief/{symbol}", dependencies=[AUTH])
async def marketdata_brief(symbol: str):
    macro_names = list(_FRED_SERIES.keys())
    # History is fetched here too. TWELVEDATA_API_KEY has been configured on
    # this box the whole time and nothing ever called it: the toolbox listed
    # the tool as available, the panel reported "key set, not used here", and
    # no code path in the app requested it. A key that is present and unused is
    # indistinguishable from a key that is missing, right up until someone
    # checks.
    #
    # It goes in the brief because the brief is what the decision reads, and
    # because the broker keeps far less history than TwelveData does — which is
    # the reason this key was obtained.
    macro_results, calendar, news, bias, history = await asyncio.gather(
        asyncio.gather(*[_fetch_fred_series(n) for n in macro_names]),
        _fetch_finnhub_calendar(),
        _fetch_finnhub_news("forex", 10),
        _fetch_polymarket_bias(),
        _fetch_twelvedata_history(symbol, "1h", 120),
    )

    def _as_tool_result(name: str, result: dict, data: object = None) -> dict:
        ok = bool(result.get("ok"))
        return {"tool": name, "ok": ok, "source": result.get("source", ""), "data": data if ok else None, "error": None if ok else result.get("error")}

    # DataPlanePanel.tsx (already built, this endpoint's only consumer) casts
    # `.data` straight to CalendarEvent[]/NewsItem[]/BiasMarket[] and calls
    # .filter/.slice/.map on it directly — it expects the bare array, not the
    # {ok, source, events/news/markets} wrapper _fetch_finnhub_* etc. return.
    # Handing it the wrapper object crashed the whole page on mount (.filter
    # is not a function on a plain object). Macro is the one exception: the
    # panel reads r.data.observations, so that one keeps the full object.
    news_items = [
        {"title": n.get("headline"), "url": n.get("url"), "source": n.get("source")}
        for n in (news.get("news") or [])
    ]

    # Summarised, not shipped whole. 120 candles is ~14 KB of JSON per brief
    # and the decision does not read individual bars — it reads where price sits
    # in its recent range. Sending the lot would cost the payload and answer a
    # question nobody asked.
    history_summary = None
    if history.get("ok"):
        candles = history.get("candles") or []
        closes = [c["close"] for c in candles if isinstance(c.get("close"), (int, float))]
        if closes:
            hi, lo, last = max(closes), min(closes), closes[0]
            span = hi - lo
            history_summary = {
                "bars": len(closes),
                "interval": "1h",
                "last": last,
                "high": hi,
                "low": lo,
                # Where in its own range price sits, 0 = at the low, 1 = at the
                # high. A raw price says nothing without the range around it.
                "position_in_range": round((last - lo) / span, 3) if span > 0 else None,
                "change_pct": round(((last - closes[-1]) / closes[-1]) * 100, 2) if closes[-1] else None,
            }

    return {
        "symbol": symbol.upper(),
        "as_of": datetime.now(timezone.utc).isoformat(),
        "macro": {name: _as_tool_result(f"fred_{name}", res, res) for name, res in zip(macro_names, macro_results)},
        "calendar": _as_tool_result("finnhub_calendar", calendar, calendar.get("events")),
        "news": _as_tool_result("finnhub_news", news, news_items),
        "crowd_bias": _as_tool_result("polymarket_bias", bias, bias.get("markets")),
        "history": _as_tool_result("twelvedata_history", history, history_summary),
    }

# ══════════════════════════════════════════════════════════════════════════════
# SUPABASE — Full read/write via service_role (bypasses RLS)
# ══════════════════════════════════════════════════════════════════════════════

@app.get("/supabase/tables", dependencies=[AUTH])
async def list_tables():
    """All tables with row counts (via get_table_stats RPC)."""
    result = sb().rpc("get_table_stats").execute()
    return result.data or []

@app.post("/supabase/sql", dependencies=[AUTH])
async def run_sql(req: SqlRequest, request: Request):
    """Execute arbitrary SQL via exec_sql RPC (SELECT or write)."""
    result = sb().rpc("exec_sql", {"query": req.sql}).execute()
    await audit("sql", "supabase", {"sql": req.sql[:500]}, request.client.host if request.client else "")
    return result.data

@app.get("/supabase/table/{table_name}", dependencies=[AUTH])
async def get_table_rows(
    table_name: str,
    limit: int = 50,
    offset: int = 0,
    order_by: Optional[str] = None,
    order_dir: str = "desc",
    filter_col: Optional[str] = None,
    filter_val: Optional[str] = None,
):
    """Get rows from any table. Supports basic filter + order."""
    q = sb().table(table_name).select("*").limit(limit).offset(offset)
    if order_by:
        q = q.order(order_by, desc=(order_dir == "desc"))
    if filter_col and filter_val is not None:
        q = q.eq(filter_col, filter_val)
    result = q.execute()
    return result.data or []

@app.post("/supabase/table/{table_name}", dependencies=[AUTH])
async def insert_row(table_name: str, req: RowData, request: Request):
    """Insert a row into any table."""
    data = req.data
    if table_name in ("memory", "rag_memories", "global_memory"):
        try:
            import memory_schrijfhek as hek
            reden, data = hek.filter_rij(sb(), table_name, data)
            if reden == "vervang" and data is not None:
                rij_id = data.pop("id")
                result = sb().table(table_name).update(data).eq("id", rij_id).execute()
                return result.data
            if reden != "ok" or data is None:
                return {"skipped": reden}
        except Exception as hek_err:
            log.warning("memory hek failed, writing anyway: %s", hek_err)
            data = req.data
    result = sb().table(table_name).insert(data).execute()
    await audit("insert", table_name, {"data": data}, request.client.host if request.client else "")
    return result.data

@app.patch("/supabase/table/{table_name}/{row_id}", dependencies=[AUTH])
async def update_row(table_name: str, row_id: str, req: RowData, request: Request):
    """Update a row by ID."""
    result = sb().table(table_name).update(req.data).eq("id", row_id).execute()
    await audit("update", f"{table_name}/{row_id}", {"data": req.data}, request.client.host if request.client else "")
    return result.data

@app.delete("/supabase/table/{table_name}/{row_id}", dependencies=[AUTH])
async def delete_row(table_name: str, row_id: str, request: Request):
    """Delete a row by ID."""
    sb().table(table_name).delete().eq("id", row_id).execute()
    await audit("delete", f"{table_name}/{row_id}", {}, request.client.host if request.client else "")
    return {"deleted": True}

# ══════════════════════════════════════════════════════════════════════════════
# MEMORY — canonical global_memory table (recordEvent / saveGlobalMemory land here)
# ══════════════════════════════════════════════════════════════════════════════
# Dedicated endpoints rather than /supabase/table/global_memory directly: an
# upsert on (user_id, key) needs on_conflict, which the generic insert route
# above doesn't support — every memoryRecorder/globalMemoryService write is a
# key-addressed fact (append-only events get a unique timestamped key,
# preferences/performance counters reuse one key on purpose to overwrite).

@app.post("/memory/upsert", dependencies=[AUTH])
async def memory_upsert(entries: list[MemoryEntry]):
    """Found live 2026-08-11: a batch containing two entries with the same
    (user_id, key) — e.g. the same dedupeKey-based preference saved twice
    within one client flush window — made Postgres reject the WHOLE batch
    with 'ON CONFLICT DO UPDATE command cannot affect row a second time'.
    ON CONFLICT genuinely cannot touch the same row twice in one multi-row
    statement; that is a Postgres constraint, not a bug in the schema. The
    fix is to de-duplicate client-side, before the request ever reaches
    Postgres, keeping the LAST occurrence of each key — the same
    last-write-wins semantics the batch would have if sent as separate
    calls instead of one."""
    if not entries:
        return []
    deduped: dict[tuple[str, str], MemoryEntry] = {}
    for e in entries:
        deduped[(e.user_id, e.key)] = e
    rows = [e.model_dump() for e in deduped.values()]
    # Ook als het hek hieronder faalt: geen sleutel in het geheugen (zie geheimen.py).
    for rij in rows:
        if not is_config_sleutel(rij.get("key")):
            rij["value"] = verberg_geheimen(rij.get("value"))
    import memory_schrijfhek as hek
    eigen = [r for r in rows if hek.is_eigen(r)]
    rows = [r for r in rows if not hek.is_eigen(r)]
    try:
        rows, _skipped = hek.filter_batch(sb(), "global_memory", rows) if rows else (rows, {})
    except Exception as hek_err:
        log.warning("memory hek batch failed, writing anyway: %s", hek_err)
    rows = eigen + rows
    if not rows:
        return []
    # Na het hek kunnen twee rijen dezelfde stabiele sleutel hebben.
    uniek: dict[tuple[str, str], dict] = {}
    for rij in rows:
        uniek[(str(rij.get("user_id") or ""), str(rij.get("key") or ""))] = rij
    result = sb().table("global_memory").upsert(list(uniek.values()), on_conflict="user_id,key").execute()
    return result.data

@app.get("/memory", dependencies=[AUTH])
async def memory_list(
    user_id: str,
    category: Optional[str] = None,
    key_prefix: Optional[str] = None,
    limit: int = 100,
):
    q = sb().table("global_memory").select("*").eq("user_id", user_id).order("updated_at", desc=True).limit(limit)
    if category:
        q = q.eq("category", category)
    if key_prefix:
        q = q.like("key", f"{key_prefix}%")
    # Configuratie (cfg:) alleen voor wie erom vraagt; de rest gaat naar prompts
    # en krijgt nooit een sleutel mee, ook niet uit rijen van voor geheimen.py.
    vraagt_config = is_config_sleutel(key_prefix)
    if not vraagt_config:
        q = q.not_.like("key", "cfg:%")
    rijen = q.execute().data or []
    if not vraagt_config:
        for rij in rijen:
            rij["value"] = verberg_geheimen(rij.get("value"))
    return rijen

@app.get("/memory/stats", dependencies=[AUTH])
async def memory_stats(user_id: str):
    result = sb().table("global_memory").select("category, updated_at").eq("user_id", user_id).execute()
    rows = result.data or []
    by_category: dict[str, int] = {}
    last_updated: Optional[str] = None
    for row in rows:
        cat = row.get("category") or "unknown"
        by_category[cat] = by_category.get(cat, 0) + 1
        updated = row.get("updated_at")
        if updated and (last_updated is None or updated > last_updated):
            last_updated = updated
    return {"total": len(rows), "by_category": by_category, "last_updated": last_updated}

# ══════════════════════════════════════════════════════════════════════════════
# WEBHOOKS — external data in, straight into memory
# ══════════════════════════════════════════════════════════════════════════════
# core_webhook_secrets is a flat name/value table (e.g. "ring_webhook_secret",
# "ring_webhook_user_id" already exist there for the planned Ring integration
# — verified live, there is no separate `source`/`secret`/`active` schema).
# {source}_webhook_secret authorizes the call; {source}_webhook_user_id (if
# present) picks whose memory the payload lands in. Generic ingestion, not
# per-source parsing: the payload becomes one structured global_memory +
# rag_memories entry. Real per-source handling is separate follow-up work.

@app.post("/webhooks/{source}")
async def webhook_ingest(source: str, body: WebhookIngest, request: Request):
    secret_header = request.headers.get("x-webhook-secret", "")
    rows = (
        sb().table("core_webhook_secrets")
        .select("name, value")
        .in_("name", [f"{source}_webhook_secret", f"{source}_webhook_user_id"])
        .execute()
    )
    kv = {r["name"]: r["value"] for r in (rows.data or [])}
    expected_secret = kv.get(f"{source}_webhook_secret")
    if not expected_secret or expected_secret != secret_header:
        raise HTTPException(401, "Unknown or unauthorized webhook source")
    user_id = kv.get(f"{source}_webhook_user_id") or body.user_id

    ts = int(datetime.now(timezone.utc).timestamp() * 1000)
    payload_json = json.dumps(body.payload)[:4000]
    sb().table("global_memory").upsert(
        [{
            "user_id": user_id,
            "category": "system_event",
            "key": f"webhook:{source}:{ts}",
            "value": payload_json,
            "confidence": 1.0,
            "metadata": {"kind": "webhook", "source": source},
        }],
        on_conflict="user_id,key",
    ).execute()
    try:
        sb().table("rag_memories").insert({
            "app_source": "axe-core",
            "user_id": user_id,
            "category": "system",
            "content": f"[webhook:{source}] {payload_json[:1000]}",
            "importance": 5,
            "metadata": {"source": "webhook", "webhook_source": source},
        }).execute()
    except Exception as e:  # noqa: BLE001 — memory write must not fail the webhook ack
        log.warning(f"webhook rag_memories write failed: {e}")

    await audit("webhook_ingest", source, {"user_id": user_id}, request.client.host if request.client else "")
    return {"ok": True}

# ══════════════════════════════════════════════════════════════════════════════
# MEMORY RETENTION
# ══════════════════════════════════════════════════════════════════════════════
# Now that every app event is recorded, global_memory grows without bound, and
# an unbounded memory degrades the thing it exists for: recall gets slower and
# noisier as year-old tool calls compete with this morning's context.
#
# The policy turns on one distinction — whether an entry is something AXE
# LEARNS FROM or merely something that HAPPENED. Preferences, corrections and
# the trading journal shape future behaviour, so they never expire however old
# they get. Tool calls, sessions and agent runs are evidence of activity; they
# are useful while recent and are noise once stale.
#
# Two safety rails, because deletion is not reversible:
#   - dry_run defaults to True, so the destructive call has to be deliberate
#   - a floor per kind keeps the newest N rows regardless of age, so a quiet
#     month can never empty a category and leave recall blind

# kind -> days to keep. Kinds absent from this map are kept forever.
MEMORY_RETENTION_DAYS: dict = {
    "session": 14,      # one row per day at most; pure activity trace
    "tool_call": 30,    # which tools work is learned via reflections, not raw calls
    "agent_run": 45,
    "resource": 90,
    "error": 90,        # genuinely instructive, but a stale error misleads
    "conversation": 180,
}

# Never expires, regardless of age:
#   preference   standing instructions about how to work
#   reflection   what Luka corrected — the highest-signal rows in the table
#   insight      inferred conclusions
#   anything keyed `ta:`  the trading journal (lessons, mistakes, theses,
#                         wins/losses) whose whole value is the long record

MEMORY_KEEP_MIN_PER_KIND = 50


@app.post("/memory/prune", dependencies=[AUTH])
async def memory_prune(user_id: str, dry_run: bool = True, request: Request = None):
    """Age out activity-trace memories. Defaults to a dry run."""
    report: dict = {"dry_run": dry_run, "policy": MEMORY_RETENTION_DAYS, "deleted": {}, "kept_by_floor": {}}
    total = 0

    for kind, days in MEMORY_RETENTION_DAYS.items():
        cutoff = (datetime.now(timezone.utc) - timedelta(days=days)).isoformat()

        # The journal is exempt even when a row's kind would otherwise age out.
        rows = (
            sb().table("global_memory")
            .select("id,key,created_at")
            .eq("user_id", user_id)
            .eq("metadata->>kind", kind)
            .order("created_at", desc=True)
            .execute()
            .data
            or []
        )
        rows = [r for r in rows if not str(r.get("key", "")).startswith("ta:")]

        # Newest-first, so everything before the floor is retained on recency
        # alone and only what is both old AND beyond the floor is removed.
        floor = rows[:MEMORY_KEEP_MIN_PER_KIND]
        candidates = rows[MEMORY_KEEP_MIN_PER_KIND:]
        stale = [r for r in candidates if (r.get("created_at") or "") < cutoff]

        report["kept_by_floor"][kind] = len(floor)
        report["deleted"][kind] = len(stale)
        total += len(stale)

        if stale and not dry_run:
            ids = [r["id"] for r in stale]
            for i in range(0, len(ids), 100):
                sb().table("global_memory").delete().in_("id", ids[i:i + 100]).execute()

    report["total"] = total
    if not dry_run and request is not None:
        await audit("memory_prune", "global_memory", report,
                    request.client.host if request.client else "")
    return report


# ══════════════════════════════════════════════════════════════════════════════
# N8N — Workflow management
# ══════════════════════════════════════════════════════════════════════════════

async def _n8n(method: str, path: str, data: dict | None = None) -> Any:
    if not N8N_API_KEY:
        raise HTTPException(503, "n8n API key not configured (N8N_API_KEY)")
    async with httpx.AsyncClient(timeout=30) as client:
        r = await client.request(
            method,
            f"{N8N_URL}/api/v1{path}",
            json=data,
            headers={"X-N8N-API-KEY": N8N_API_KEY},
        )
        if not r.is_success:
            raise HTTPException(r.status_code, f"n8n error: {r.text[:200]}")
        return r.json() if r.content else {}

@app.get("/n8n/workflows", dependencies=[AUTH])
async def list_workflows():
    data = await _n8n("GET", "/workflows?limit=50")
    return data.get("data", data)

@app.get("/n8n/workflows/{wf_id}", dependencies=[AUTH])
async def get_workflow(wf_id: str):
    return await _n8n("GET", f"/workflows/{wf_id}")

@app.put("/n8n/workflows/{wf_id}", dependencies=[AUTH])
async def update_workflow(wf_id: str, payload: dict = Body(...), request: Request = None):
    result = await _n8n("PUT", f"/workflows/{wf_id}", payload)
    await audit("workflow_update", f"n8n/{wf_id}", {"keys": list(payload.keys())})
    return result

@app.post("/n8n/workflows/{wf_id}/activate", dependencies=[AUTH])
async def activate_workflow(wf_id: str):
    result = await _n8n("POST", f"/workflows/{wf_id}/activate")
    await audit("workflow_activate", f"n8n/{wf_id}", {})
    return result

@app.post("/n8n/workflows/{wf_id}/deactivate", dependencies=[AUTH])
async def deactivate_workflow(wf_id: str):
    result = await _n8n("POST", f"/workflows/{wf_id}/deactivate")
    await audit("workflow_deactivate", f"n8n/{wf_id}", {})
    return result

@app.post("/n8n/workflows/{wf_id}/execute", dependencies=[AUTH])
async def execute_workflow(wf_id: str):
    result = await _n8n("POST", f"/executions", {"workflowId": wf_id})
    await audit("workflow_execute", f"n8n/{wf_id}", {})
    return result

@app.get("/n8n/executions", dependencies=[AUTH])
async def list_executions(wf_id: Optional[str] = None, limit: int = 20):
    path = f"/executions?limit={limit}"
    if wf_id:
        path += f"&workflowId={wf_id}"
    data = await _n8n("GET", path)
    return data.get("data", data)

# ══════════════════════════════════════════════════════════════════════════════
# GITHUB — Code read/write
# ══════════════════════════════════════════════════════════════════════════════

async def _gh(method: str, path: str, data: dict | None = None) -> Any:
    if not GITHUB_TOKEN:
        raise HTTPException(503, "GitHub token not configured (GITHUB_TOKEN)")
    async with httpx.AsyncClient(timeout=30) as client:
        r = await client.request(
            method,
            f"https://api.github.com{path}",
            json=data,
            headers={
                "Authorization": f"token {GITHUB_TOKEN}",
                "Accept": "application/vnd.github.v3+json",
                "X-GitHub-Api-Version": "2022-11-28",
            },
        )
        if not r.is_success:
            raise HTTPException(r.status_code, f"GitHub error: {r.text[:200]}")
        return r.json() if r.content else {}

@app.get("/github/repos", dependencies=[AUTH])
async def list_repos():
    return await _gh("GET", "/user/repos?per_page=50&sort=updated&type=owner")

@app.get("/github/file", dependencies=[AUTH])
async def get_file(repo: str, path: str, branch: str = "orchestrator"):
    """Get decoded file content. repo = 'owner/repo'"""
    data = await _gh("GET", f"/repos/{repo}/contents/{path}?ref={branch}")
    content = base64.b64decode(data["content"].replace("\n", "")).decode("utf-8")
    return {"path": path, "content": content, "sha": data["sha"], "size": data["size"]}

@app.put("/github/file", dependencies=[AUTH])
async def update_file(req: FileUpdate, request: Request):
    """Create or update a file (makes a commit)."""
    sha: str | None = None
    try:
        existing = await _gh("GET", f"/repos/{req.repo}/contents/{req.path}?ref={req.branch}")
        sha = existing.get("sha")
    except HTTPException:
        pass  # New file

    payload: dict = {
        "message": req.message,
        "content": base64.b64encode(req.content.encode()).decode(),
        "branch": req.branch,
    }
    if sha:
        payload["sha"] = sha

    result = await _gh("PUT", f"/repos/{req.repo}/contents/{req.path}", payload)
    await audit("github_file_update", f"{req.repo}/{req.path}", {"message": req.message}, request.client.host if request.client else "")
    return {
        "committed": True,
        "sha": result.get("commit", {}).get("sha"),
        "url": result.get("content", {}).get("html_url"),
    }

@app.post("/github/pr", dependencies=[AUTH])
async def create_pr(req: PrRequest, request: Request):
    """Create a pull request."""
    result = await _gh("POST", f"/repos/{req.repo}/pulls", {
        "title": req.title,
        "body": req.body,
        "head": req.head,
        "base": req.base,
    })
    await audit("github_pr", req.repo, {"title": req.title}, request.client.host if request.client else "")
    return {"pr_url": result.get("html_url"), "number": result.get("number")}

@app.get("/github/branches", dependencies=[AUTH])
async def list_branches(repo: str):
    return await _gh("GET", f"/repos/{repo}/branches")

@app.get("/github/tree", dependencies=[AUTH])
async def get_tree(repo: str, branch: str = "orchestrator"):
    """Get full file tree of a repo."""
    data = await _gh("GET", f"/repos/{repo}/git/trees/{branch}?recursive=1")
    return [f["path"] for f in data.get("tree", []) if f["type"] == "blob"]

@app.post("/github/branch", dependencies=[AUTH])
async def create_branch(req: BranchRequest, request: Request):
    """Create a branch from the head of from_branch (the safe start of the
    branch -> commit -> PR -> preview -> approved-merge loop)."""
    src = await _gh("GET", f"/repos/{req.repo}/git/ref/heads/{req.from_branch}")
    sha = src.get("object", {}).get("sha")
    if not sha:
        raise HTTPException(502, f"Could not resolve head of {req.from_branch}")
    await _gh("POST", f"/repos/{req.repo}/git/refs", {"ref": f"refs/heads/{req.branch}", "sha": sha})
    await audit("github_branch_create", f"{req.repo}@{req.branch}", {"from": req.from_branch, "sha": sha}, request.client.host if request.client else "")
    return {"created": True, "branch": req.branch, "from": req.from_branch, "sha": sha}

@app.get("/github/pr/{number}", dependencies=[AUTH])
async def get_pr(number: int, repo: str):
    """PR status: open/merged/mergeable + head/base + URL."""
    pr = await _gh("GET", f"/repos/{repo}/pulls/{number}")
    return {
        "number": pr.get("number"),
        "state": pr.get("state"),
        "merged": bool(pr.get("merged")),
        "mergeable": pr.get("mergeable"),
        "mergeable_state": pr.get("mergeable_state"),
        "title": pr.get("title"),
        "head": pr.get("head", {}).get("ref"),
        "base": pr.get("base", {}).get("ref"),
        "html_url": pr.get("html_url"),
    }

@app.post("/github/pr/{number}/merge", dependencies=[AUTH])
async def merge_pr(number: int, req: PrMergeRequest, request: Request):
    """Merge a pull request. The caller (chat tool layer) is responsible for
    Luka's approval gate — this endpoint just executes and audits it."""
    result = await _gh("PUT", f"/repos/{req.repo}/pulls/{number}/merge", {"merge_method": req.merge_method})
    await audit("github_pr_merge", f"{req.repo}#{number}", {"method": req.merge_method}, request.client.host if request.client else "")
    return {"merged": bool(result.get("merged")), "sha": result.get("sha"), "message": result.get("message")}


# ══════════════════════════════════════════════════════════════════════════════
# OSINT — real map data (adapters ported from the Intelligence Terminal)
# ══════════════════════════════════════════════════════════════════════════════

from osint.router import router as osint_router  # noqa: E402 — after app setup by design
app.include_router(osint_router, prefix="/osint", dependencies=[AUTH], tags=["osint"])

# Perplexity Agent API: onderzoek met actuele bronnen. Achter AUTH omdat elke
# vraag geld kost, anders dan /proxy/exa. Zie perplexity_agent.py voor waarom
# de Agent API en niet de Router, en waarom het dagbudget op de server staat.
# Beschermd: een onderzoeksfunctie mag nooit de hele API laten omvallen omdat
# een deploy dit bestand vergat. Dan bestaat /research/perplexity gewoon niet
# (404), en de app leest dat als "nog niet ingesteld op de server".
try:
    from perplexity_agent import router as perplexity_router  # noqa: E402
    app.include_router(perplexity_router, prefix="/research", dependencies=[AUTH], tags=["research"])
except Exception as _e:  # noqa: BLE001
    log.warning("perplexity_agent niet ingeladen (%s) -- /research/perplexity bestaat niet", _e)

# Trading-cockpit: alleen-lezen zicht op het bureau (accounts, risico, posities,
# beslissingen, crew, P&L, bewijs, lab, autopilot-lease) voor een telefoon of
# tweede scherm. Geen schrijfpad, geen MetaAPI-tokens -- zie trading_cockpit.py.
try:
    from trading_cockpit import build_router as _trading_router  # noqa: E402
    app.include_router(_trading_router(sb), prefix="/trading", dependencies=[AUTH], tags=["trading"])
except Exception as _e:  # noqa: BLE001
    log.warning("trading_cockpit niet ingeladen (%s) -- /trading/* bestaat niet", _e)

try:
    from cli_laag import build_router as _cli_router  # noqa: E402
    app.include_router(
        _cli_router(sb, task_repo, audit),
        prefix="/cli", dependencies=[AUTH], tags=["cli"],
    )
except Exception as _e:  # noqa: BLE001
    log.warning("cli_laag niet ingeladen (%s) -- /cli/* bestaat niet", _e)

try:
    from chats_zoek import build_router as _chats_router  # noqa: E402
    app.include_router(_chats_router(sb), prefix="/chats", dependencies=[AUTH], tags=["chats"])
except Exception as _e:  # noqa: BLE001
    log.warning("chats_zoek niet ingeladen (%s) -- /chats/* bestaat niet", _e)


@app.get("/home/trading-accounts", dependencies=[AUTH])
async def trading_accounts_per_app():
    """Home (26 nov): accounts per app -- AXE Companion uit user_broker_accounts,
    zonder login of sleutel; Trading OS eerlijk als nog niet leesbaar. Alleen lezen."""
    import trading_accounts_overzicht as _tao
    return await asyncio.to_thread(_tao.overzicht, sb())


# ══════════════════════════════════════════════════════════════════════════════
# WORKSPACE FILES — backs the in-app Code Editor (Cursor-style IDE)
# ══════════════════════════════════════════════════════════════════════════════
# A real editable file tree on the VPS. WORKSPACE_DIR is the sandbox root;
# every path is resolved and confined to it (no traversal outside). This is
# what makes the editor's file tree, open/save, and AI patch-apply actually
# work — the frontend calls these via the axecore proxy (/files/*).
import shutil as _shutil

WORKSPACE_DIR = os.path.realpath(os.environ.get("WORKSPACE_DIR", "/opt/axe-workspace"))
os.makedirs(WORKSPACE_DIR, exist_ok=True)
_SKIP_DIRS = {".git", "node_modules", ".venv", "venv", "__pycache__", "dist", "build", ".next"}

def _safe_path(rel: str, root: str | None = None) -> str:
    """Resolve a path relative to `root` (default WORKSPACE_DIR) and confine it there."""
    root = root or WORKSPACE_DIR
    rel = (rel or "").lstrip("/")
    full = os.path.realpath(os.path.join(root, rel))
    if full != root and not full.startswith(root + os.sep):
        raise HTTPException(400, "Path escapes the workspace")
    return full


def _werkmap(request: Request) -> str:
    """De map waarin de Code Editor werkt: WORKSPACE_DIR, of een repo uit AGENT_REPOS.

    De editor stuurt `X-AXE-Repo: <naam>` mee. Alleen een naam uit dezelfde
    whitelist als de code-agents (agent_runner._repos) mag -- een pad uit het
    verzoek zelf nooit. Zo bewerk je in de editor precies de repo's waar de
    agent ook in mag, en toont de boom dezelfde checkout als waar de agent in
    schrijft. Een onbekende naam is een 400 en geen stille terugval: anders kijk
    je naar de ene repo terwijl je denkt in de andere te zitten.
    """
    naam = (request.headers.get("x-axe-repo") or "").strip()
    if not naam:
        return WORKSPACE_DIR
    from agent_runner import whitelisted_repos
    repos = whitelisted_repos()
    pad = repos.get(naam)
    if not pad:
        raise HTTPException(400, f"Repo '{naam}' staat niet in AGENT_REPOS op deze host")
    pad = os.path.realpath(pad)
    if not os.path.isdir(pad):
        raise HTTPException(404, f"Repo '{naam}' wijst naar {pad}, dat hier niet bestaat")
    return pad

class FileWrite(BaseModel):
    path: str
    content: str

class FileCreate(BaseModel):
    path: str
    type: str = "file"   # "file" | "folder"

class FileSearch(BaseModel):
    query: str
    glob: Optional[str] = None
    maxResults: int = 100
    caseSensitive: bool = False

# ══════════════════════════════════════════════════════════════════════════════
# SMARTTHINGS — server-side token, so every client (Mac app, future phone
# app, anything else calling this VPS) controls devices without holding its
# own copy of the token. Same AUTH gate as /internal/exec — this executes
# real actions in the physical world, treated with the same care.
# ══════════════════════════════════════════════════════════════════════════════

ST_API = "https://api.smartthings.com/v1"

class StCommandBody(BaseModel):
    capability: str
    command: str
    arguments: list = []
    component: str = "main"

def _st_headers() -> dict:
    if not SMARTTHINGS_TOKEN:
        raise HTTPException(503, "SmartThings not configured on the VPS (set SMARTTHINGS_TOKEN in .env)")
    return {"Authorization": f"Bearer {SMARTTHINGS_TOKEN}"}

@app.get("/smartthings/devices", dependencies=[AUTH])
async def st_list_devices():
    async with httpx.AsyncClient(timeout=15) as client:
        r = await client.get(f"{ST_API}/devices", headers=_st_headers())
        if r.is_error:
            raise HTTPException(r.status_code, r.text[:500])
        return r.json()

@app.get("/smartthings/devices/{device_id}/status", dependencies=[AUTH])
async def st_device_status(device_id: str):
    async with httpx.AsyncClient(timeout=15) as client:
        r = await client.get(f"{ST_API}/devices/{device_id}/status", headers=_st_headers())
        if r.is_error:
            raise HTTPException(r.status_code, r.text[:500])
        return r.json()

@app.post("/smartthings/devices/{device_id}/commands", dependencies=[AUTH])
async def st_device_command(device_id: str, body: StCommandBody, request: Request):
    async with httpx.AsyncClient(timeout=15) as client:
        r = await client.post(
            f"{ST_API}/devices/{device_id}/commands",
            headers={**_st_headers(), "Content-Type": "application/json"},
            json={"commands": [{"component": body.component, "capability": body.capability, "command": body.command, "arguments": body.arguments}]},
        )
        if r.is_error:
            raise HTTPException(r.status_code, r.text[:500])
    await audit("smart_home_command", device_id, {"capability": body.capability, "command": body.command}, request.client.host if request.client else "")
    return r.json()

@app.get("/files/tree", dependencies=[AUTH])
async def files_tree(request: Request, path: str = ""):
    """List one directory level (folders first, then files)."""
    root = _werkmap(request)
    full = _safe_path(path, root)
    if not os.path.isdir(full):
        raise HTTPException(404, "Not a directory")
    nodes = []
    for name in sorted(os.listdir(full)):
        if name in _SKIP_DIRS:
            continue
        p = os.path.join(full, name)
        rel = os.path.relpath(p, root)
        nodes.append({"path": rel, "name": name, "type": "folder" if os.path.isdir(p) else "file"})
    nodes.sort(key=lambda n: (n["type"] != "folder", n["name"].lower()))
    return {"nodes": nodes}

@app.get("/files/read", dependencies=[AUTH])
async def files_read(request: Request, path: str):
    full = _safe_path(path, _werkmap(request))
    if not os.path.isfile(full):
        raise HTTPException(404, "Not a file")
    if os.path.getsize(full) > 2_000_000:
        raise HTTPException(413, "File too large to open (>2MB)")
    try:
        with open(full, "r", encoding="utf-8", errors="replace") as f:
            return {"content": f.read()}
    except Exception as e:
        raise HTTPException(500, f"Read failed: {e}")

@app.put("/files/write", dependencies=[AUTH])
async def files_write(req: FileWrite, request: Request):
    full = _safe_path(req.path, _werkmap(request))
    os.makedirs(os.path.dirname(full), exist_ok=True)
    with open(full, "w", encoding="utf-8") as f:
        f.write(req.content)
    await audit("file_write", req.path, {"bytes": len(req.content)}, request.client.host if request.client else "")
    return {"written": True, "path": req.path}

@app.post("/files/create", dependencies=[AUTH])
async def files_create(req: FileCreate, request: Request):
    full = _safe_path(req.path, _werkmap(request))
    if os.path.exists(full):
        raise HTTPException(409, "Already exists")
    if req.type == "folder":
        os.makedirs(full, exist_ok=True)
    else:
        os.makedirs(os.path.dirname(full), exist_ok=True)
        open(full, "a").close()
    await audit("file_create", req.path, {"type": req.type}, request.client.host if request.client else "")
    return {"created": True, "path": req.path}

@app.delete("/files/delete", dependencies=[AUTH])
async def files_delete(path: str, request: Request):
    root = _werkmap(request)
    full = _safe_path(path, root)
    if full == root:
        raise HTTPException(400, "Refusing to delete the workspace root")
    if os.path.isdir(full):
        _shutil.rmtree(full)
    elif os.path.exists(full):
        os.remove(full)
    else:
        raise HTTPException(404, "Not found")
    await audit("file_delete", path, {}, request.client.host if request.client else "")
    return {"deleted": True, "path": path}

class FileMove(BaseModel):
    from_path: str
    to_path: str

@app.post("/files/move", dependencies=[AUTH])
async def files_move(req: FileMove, request: Request):
    root = _werkmap(request)
    src = _safe_path(req.from_path, root)
    dst = _safe_path(req.to_path, root)
    if src == root or dst == root:
        raise HTTPException(400, "Refusing to move the workspace root")
    if not os.path.exists(src):
        raise HTTPException(404, "Source not found")
    if os.path.exists(dst):
        raise HTTPException(409, "Destination already exists")
    os.makedirs(os.path.dirname(dst), exist_ok=True)
    try:
        _shutil.move(src, dst)
    except Exception as e:
        raise HTTPException(500, f"Move failed: {e}")
    await audit("file_move", req.from_path, {"to": req.to_path}, request.client.host if request.client else "")
    return {"moved": True, "from": req.from_path, "to": req.to_path}

@app.post("/files/search", dependencies=[AUTH])
async def files_search(req: FileSearch, request: Request):
    """Grep the workspace (ripgrep if present, else Python walk)."""
    root = _werkmap(request)
    results: list[dict] = []
    rg = _shutil.which("rg")
    if rg:
        cmd = [rg, "--line-number", "--column", "--no-heading", "--color", "never", "--max-count", "20"]
        if not req.caseSensitive:
            cmd.append("-i")
        if req.glob:
            cmd += ["--glob", req.glob]
        cmd += ["--", req.query, root]
        try:
            proc = await asyncio.create_subprocess_exec(*cmd, stdout=asyncio.subprocess.PIPE, stderr=asyncio.subprocess.DEVNULL)
            out, _ = await asyncio.wait_for(proc.communicate(), timeout=20)
            for line in out.decode(errors="replace").splitlines():
                parts = line.split(":", 3)
                if len(parts) == 4:
                    fpath, ln, col, text = parts
                    results.append({"file": os.path.relpath(fpath, root), "line": int(ln), "col": int(col), "text": text[:300]})
                    if len(results) >= req.maxResults:
                        break
        except Exception:
            pass
    else:
        needle = req.query if req.caseSensitive else req.query.lower()
        for map_, dirs, filenames in os.walk(root):
            dirs[:] = [d for d in dirs if d not in _SKIP_DIRS]
            for fn in filenames:
                if len(results) >= req.maxResults:
                    break
                fp = os.path.join(map_, fn)
                try:
                    with open(fp, "r", encoding="utf-8", errors="ignore") as f:
                        for i, line in enumerate(f, 1):
                            hay = line if req.caseSensitive else line.lower()
                            if needle in hay:
                                results.append({"file": os.path.relpath(fp, root), "line": i, "col": hay.index(needle) + 1, "text": line.strip()[:300]})
                                if len(results) >= req.maxResults:
                                    break
                except Exception:
                    continue
    return {"results": results}


# ══════════════════════════════════════════════════════════════════════════════
# LIVE PREVIEW — a real dev-server process for the Code Editor's Preview tab
# ══════════════════════════════════════════════════════════════════════════════
# Unlike /internal/exec (which blocks until the command exits, capped at
# 120s), this spawns a long-running process and returns immediately, so a
# real `npm run dev` can keep serving while the caller polls /preview/status.
# One preview at a time on a fixed port, so nginx can proxy it at a stable
# path (see the /preview location in nginx_api.conf) instead of needing a
# new rule per run. PREVIEW_PUBLIC_URL is unset until that nginx step is
# done — /preview/status reports that honestly via "configured".
PREVIEW_PORT = int(os.environ.get("PREVIEW_PORT", "4700"))
PREVIEW_PUBLIC_URL = os.environ.get("PREVIEW_PUBLIC_URL", "")  # e.g. https://api.axecompanion.com/preview/
_preview_proc: Optional[asyncio.subprocess.Process] = None
_preview_log: list[str] = []
_preview_command: str = ""
MAX_PREVIEW_LOG = 200

class PreviewStartBody(BaseModel):
    command: Optional[str] = None  # defaults to a Vite/CRA-style dev server on PREVIEW_PORT

_preview_map: str = ""


def _projectmap(root: str) -> Optional[str]:
    """De map met het package.json dat een dev-script heeft, zo dicht mogelijk bij root.

    Gemeten 14 september: de preview startte `npm run dev` in WORKSPACE_DIR
    (/opt/axe-workspace), los van de repo die in de editor gekozen was, en gaf
    "ENOENT ... package.json". En in de repo axe-core staat package.json niet in
    de git-root maar in AXE-CORE-ORCHESTRATOR-content/AXE-CORE-HEADQUARTERS.
    Dus: in de gekozen repo, breedte eerst, hooguit drie niveaus diep, zonder
    node_modules en verborgen mappen.
    """
    rij = [(root, 0)]
    while rij:
        map_, diepte = rij.pop(0)
        pj = os.path.join(map_, "package.json")
        if os.path.isfile(pj):
            try:
                with open(pj, "r", encoding="utf-8") as f:
                    if "dev" in (json.load(f).get("scripts") or {}):
                        return map_
            except Exception:  # noqa: BLE001
                pass
        if diepte >= 3:
            continue
        try:
            kinderen = sorted(os.listdir(map_))
        except OSError:
            continue
        for k in kinderen:
            if k.startswith(".") or k in ("node_modules", "dist", "build", "target"):
                continue
            pad = os.path.join(map_, k)
            if os.path.isdir(pad) and not os.path.islink(pad):
                rij.append((pad, diepte + 1))
    return None


def _preview_url(request: Request) -> Optional[str]:
    """Waar de app de preview kan openen. Op de VPS via nginx; lokaal rechtstreeks."""
    if PREVIEW_PUBLIC_URL:
        return PREVIEW_PUBLIC_URL
    if (request.url.hostname or "") in ("127.0.0.1", "localhost"):
        return f"http://127.0.0.1:{PREVIEW_PORT}/"
    return None

async def _drain_preview_output(stream: asyncio.StreamReader) -> None:
    while True:
        line = await stream.readline()
        if not line:
            break
        _preview_log.append(line.decode(errors="replace").rstrip())
        _preview_log[:] = _preview_log[-MAX_PREVIEW_LOG:]

@app.post("/preview/start", dependencies=[AUTH])
async def preview_start(body: PreviewStartBody, request: Request):
    global _preview_proc, _preview_command, _preview_map
    if _preview_proc is not None and _preview_proc.returncode is None:
        raise HTTPException(409, "Preview server already running — stop it first")
    werk = _werkmap(request)
    projectmap = _projectmap(werk)
    if not projectmap:
        raise HTTPException(400, f"Geen package.json met een dev-script gevonden in {werk} (tot drie mappen diep).")
    # 127.0.0.1 en niet 0.0.0.0: op de Mac zou 0.0.0.0 de dev-server op het
    # hele wifi zetten, en op de VPS proxyt nginx toch naar localhost.
    command = body.command or f"npm run dev -- --host 127.0.0.1 --port {PREVIEW_PORT}"
    _preview_log.clear()
    _preview_command = command
    _preview_map = projectmap
    try:
        _preview_proc = await asyncio.create_subprocess_shell(
            command, cwd=projectmap,
            # PORT ook als variabele: vite.config.ts in axe-core weigert te
            # starten zonder ("PORT environment variable is required").
            env={**os.environ, "PORT": str(PREVIEW_PORT)},
            stdout=asyncio.subprocess.PIPE, stderr=asyncio.subprocess.STDOUT,
        )
    except Exception as e:
        raise HTTPException(500, f"Could not start preview server: {e}")
    asyncio.create_task(_drain_preview_output(_preview_proc.stdout))
    return {"started": True, "command": command, "port": PREVIEW_PORT, "url": _preview_url(request), "map": projectmap}

@app.post("/preview/stop", dependencies=[AUTH])
async def preview_stop():
    global _preview_proc
    if _preview_proc is None or _preview_proc.returncode is not None:
        _preview_proc = None
        return {"stopped": True, "was_running": False}
    _preview_proc.terminate()
    try:
        await asyncio.wait_for(_preview_proc.wait(), timeout=5)
    except asyncio.TimeoutError:
        _preview_proc.kill()
    _preview_proc = None
    return {"stopped": True, "was_running": True}

@app.get("/preview/status", dependencies=[AUTH])
async def preview_status(request: Request):
    running = _preview_proc is not None and _preview_proc.returncode is None
    url = _preview_url(request)
    return {
        "running": running,
        "command": _preview_command,
        "port": PREVIEW_PORT,
        "url": url,
        "map": _preview_map,
        "log": _preview_log[-40:],
        "configured": bool(url),
    }


# ══════════════════════════════════════════════════════════════════════════════
# BROWSER AGENT — real Playwright-driven browser control
# ══════════════════════════════════════════════════════════════════════════════
#
# PROXIED, NOT MOUNTED, AND THAT IS THE FIX.
#
# This used to include the router directly. browser_agent keeps its sessions in
# a module-level dict — a Playwright page is a live connection, not something
# you can serialise — while this API runs --workers 12. Twelve processes,
# twelve dicts: POST /session created one wherever it landed and every
# following call had an eleven-in-twelve chance of hitting a worker that had
# never heard of it. Measured 2026-08-22 on the live box: create returned
# bs_1787356939_1, then navigate, read and screenshot all answered "session not
# found or expired". Every piece tested fine on its own, which is exactly why
# this survived so long.
#
# The browser now lives in axe-browser-agent.service on 8002 with ONE worker.
# Auth stays here, in front of the proxy.
BROWSER_AGENT_BASE = "http://127.0.0.1:8002"


@app.api_route(
    "/browser/agent/{path:path}",
    methods=["GET", "POST"],
    dependencies=[AUTH],
    tags=["browser-agent"],
)
async def browser_agent_proxy(path: str, request: Request):
    """Forward to the single-worker browser service, body and query intact."""
    import httpx
    url = f"{BROWSER_AGENT_BASE}/browser/agent/{path}"
    body = await request.body()
    try:
        async with httpx.AsyncClient(timeout=120) as client:
            r = await client.request(
                request.method, url,
                params=dict(request.query_params),
                content=body or None,
                headers={"content-type": request.headers.get("content-type", "application/json")},
            )
    except httpx.ConnectError:
        raise HTTPException(
            status_code=503,
            detail="browser agent service is not running (systemctl start axe-browser-agent)",
        )
    except httpx.ReadTimeout:
        raise HTTPException(status_code=504, detail="browser agent timed out")
    # Screenshots come back as image bytes, everything else as JSON — pass the
    # content type through rather than assuming one of them.
    return Response(
        content=r.content,
        status_code=r.status_code,
        media_type=r.headers.get("content-type", "application/json"),
    )


# ══════════════════════════════════════════════════════════════════════════════
# LOCAL AGENT BRIDGES — OpenHands / OpenJarvis / OpenClaw / Kilo Code / Hermes
# ══════════════════════════════════════════════════════════════════════════════
# Generic, env-configured passthroughs. The frontend already calls
# /internal/{tool}/execute; each forwards the JSON body to that tool's real
# endpoint ({TOOL}_URL) and returns its response verbatim. This is deliberately
# a thin bridge, not a guess at each tool's request schema: set {TOOL}_URL to
# the exact endpoint that already accepts your payload, and it works; leave it
# unset and you get an honest "not configured" instead of a fake success.

async def _agent_passthrough(tool: str, body: dict, request: Request) -> Any:
    url, key = AGENT_SERVICES.get(tool, ("", ""))
    if not url:
        raise HTTPException(
            503,
            f"{tool} is not configured. Set {tool.upper()}_URL in the axe_api .env "
            f"to the tool's execute endpoint (full URL incl. path), then restart the service.",
        )
    headers = {"Content-Type": "application/json"}
    if key:
        headers["Authorization"] = f"Bearer {key}"
    try:
        async with httpx.AsyncClient(timeout=120) as client:
            r = await client.post(url, json=body, headers=headers)
    except httpx.HTTPError as e:
        await audit(f"agent_{tool}", "vps", {"error": str(e)[:300]}, request.client.host if request.client else "")
        raise HTTPException(502, f"{tool} call failed: {str(e)[:200]}")
    await audit(f"agent_{tool}", "vps", {"status_code": r.status_code}, request.client.host if request.client else "")
    if not r.is_success:
        raise HTTPException(r.status_code, f"{tool} error: {r.text[:300]}")
    try:
        return r.json()
    except ValueError:
        return {"status": "ok", "tool": tool, "result": r.text[:20000]}


async def _openhands_wait_for_sandbox(task_id: str, url: str, budget_s: float = 90) -> dict:
    """Poll the app-conversation start-task until its sandbox is READY (or it
    fails). Returns the task dict. OpenHands' own POST /api/v1/app-conversations
    returns immediately with status=WORKING — the sandbox container that
    actually runs the agent takes several seconds to boot."""
    deadline = asyncio.get_event_loop().time() + budget_s
    async with httpx.AsyncClient(timeout=15) as client:
        while asyncio.get_event_loop().time() < deadline:
            try:
                r = await client.get(f"{url}/api/v1/app-conversations/start-tasks/search", params={"limit": 20})
            except httpx.HTTPError:
                await asyncio.sleep(2)
                continue
            if r.is_error:
                await asyncio.sleep(2)
                continue
            for item in (r.json() or {}).get("items", []):
                if item.get("id") == task_id:
                    status = item.get("status")
                    if status in ("READY", "ERROR", "FAILED"):
                        return item
                    break
            await asyncio.sleep(2)
    raise HTTPException(504, f"OpenHands sandbox didn't become ready within {budget_s}s")

async def _openhands_wait_for_reply(
    sandbox_url: str, sandbox_id: str, conversation_id: str, budget_s: float = 90,
) -> str | None:
    """The agent keeps working after the sandbox is READY — poll its own
    agent_final_response endpoint (on the per-conversation sandbox, a
    different host:port than the main OpenHands app) until it has one.
    Needs the sandbox's session key, which isn't in any API response —
    only in the container's own env — so this reads it via `docker inspect`
    rather than `docker exec` (no code execution, just metadata)."""
    proc = await asyncio.create_subprocess_exec(
        "docker", "inspect", sandbox_id, "--format", "{{range .Config.Env}}{{println .}}{{end}}",
        stdout=asyncio.subprocess.PIPE, stderr=asyncio.subprocess.PIPE,
    )
    out, _ = await proc.communicate()
    session_key = next(
        (line.split("=", 1)[1] for line in out.decode().splitlines() if line.startswith("OH_SESSION_API_KEYS_0=")),
        None,
    )
    if not session_key:
        raise HTTPException(502, "Could not read OpenHands sandbox session key")

    base = sandbox_url.replace("host.docker.internal", "127.0.0.1")
    headers = {"X-Session-API-Key": session_key}
    deadline = asyncio.get_event_loop().time() + budget_s
    async with httpx.AsyncClient(timeout=15) as client:
        while asyncio.get_event_loop().time() < deadline:
            try:
                r = await client.get(f"{base}/api/conversations/{conversation_id}/agent_final_response", headers=headers)
            except httpx.HTTPError:
                # The sandbox can be genuinely slow to answer this (or briefly
                # unreachable right as it boots) — that's a "not ready yet",
                # not a hard failure; keep polling within the overall budget.
                await asyncio.sleep(3)
                continue
            if r.is_error:
                await asyncio.sleep(3)
                continue
            data = r.json()
            raw = data.get("response")
            if raw:
                # The agent's last action is usually a `finish` tool call —
                # {"name": "finish", "parameters": {"message": "..."}} — the
                # actual reply text is nested in .parameters.message, not
                # the top-level string.
                try:
                    parsed = json.loads(raw)
                    if isinstance(parsed, dict):
                        if parsed.get("name") == "finish":
                            return parsed.get("parameters", {}).get("message", raw)
                        return parsed.get("response", raw)
                    return raw
                except (json.JSONDecodeError, TypeError):
                    return raw
            await asyncio.sleep(3)
    return None

async def _openhands_find_task(task_id: str, url: str) -> dict | None:
    async with httpx.AsyncClient(timeout=15) as client:
        r = await client.get(
            f"{url}/api/v1/app-conversations/start-tasks/search",
            params={"limit": 100},
        )
    if r.is_error:
        raise HTTPException(r.status_code, f"OpenHands status error: {r.text[:300]}")
    return next((item for item in (r.json() or {}).get("items", []) if item.get("id") == task_id), None)

@app.post("/internal/openhands/execute", dependencies=[AUTH])
async def exec_openhands(request: Request, body: dict = Body(default={})):
    # Serialized — see _OPENHANDS_SEMAPHORE's comment. A second caller waits
    # here instead of spawning a competing sandbox the VPS can't handle.
    if _OPENHANDS_SEMAPHORE.locked():
        logging.info("[openhands] a request is already running — this one is queued, not concurrent")
    async with _OPENHANDS_SEMAPHORE:
        openhands_base = AGENT_SERVICES["openhands"][0].rsplit("/api/v1/app-conversations", 1)[0]
        existing_task_id = body.pop("openhands_task_id", None)
        if existing_task_id:
            ready = await _openhands_find_task(existing_task_id, openhands_base)
            if not ready:
                raise HTTPException(404, "Persisted OpenHands task was not found")
            if ready.get("status") not in ("READY", "ERROR", "FAILED"):
                ready = await _openhands_wait_for_sandbox(existing_task_id, openhands_base)
            if ready.get("status") != "READY":
                raise HTTPException(502, f"OpenHands sandbox failed: {ready.get('detail') or ready.get('status')}")
            text = await _openhands_wait_for_reply(
                ready["agent_server_url"], ready["sandbox_id"], ready["app_conversation_id"],
            )
            return {
                "status": "ok" if text else "running",
                "result": text,
                "openhands_task_id": existing_task_id,
                "conversation_id": ready["app_conversation_id"],
            }

        # OpenHands' own /api/v1/app-conversations schema takes initial_message as
        # a {role, content: [...]} block, not the {task, context} shape every
        # other AXE tool call sends. Translate here (only for this tool — the
        # others stay a true passthrough) so the task text actually reaches the
        # agent instead of silently starting an empty conversation.
        if "task" in body and "initial_message" not in body:
            parts = [{"type": "text", "text": body["task"]}]
            if body.get("context"):
                parts.append({"type": "text", "text": f"Context: {body['context']}"})
            body = {
                **{k: v for k, v in body.items() if k not in ("task", "context")},
                # run:true is required — SendMessageRequest defaults it to false,
                # which creates the conversation but never starts the agent loop
                # (silently, no error) so the task text sits there unexecuted.
                "initial_message": {"role": "user", "content": parts, "run": True},
                "agent_type": body.get("agent_type", "default"),
            }
        created = await _agent_passthrough("openhands", body, request)
        task_id = created.get("id")
        if not task_id:
            return created  # not our translated shape (e.g. caller already passed conversation_id directly) — passthrough as-is

        # POST only ever returns the task's initial WORKING state (see docstring
        # above) — this is the piece that was missing: without polling for the
        # real reply, every call "succeeded" with an empty body, which is what
        # showed up in Settings as "openhands agent returned no content".
        # OPENHANDS_URL is the full create-conversation endpoint
        # (.../api/v1/app-conversations) — strip that suffix for the base URL
        # the status-polling and openapi paths hang off of.
        ready = await _openhands_wait_for_sandbox(task_id, openhands_base)
        if ready.get("status") != "READY":
            raise HTTPException(502, f"OpenHands sandbox failed: {ready.get('detail') or ready.get('status')}")
        text = await _openhands_wait_for_reply(
            ready["agent_server_url"], ready["sandbox_id"], ready["app_conversation_id"],
        )
        return {
            "status": "ok" if text else "running",
            "result": text,
            "openhands_task_id": task_id,
            "conversation_id": ready["app_conversation_id"],
        }

@app.post("/internal/openjarvis/execute", dependencies=[AUTH])
async def exec_openjarvis(request: Request, body: dict = Body(default={})):
    return await _agent_passthrough("openjarvis", body, request)

@app.post("/internal/openclaw/execute", dependencies=[AUTH])
async def exec_openclaw(request: Request, body: dict = Body(default={})):
    return await _agent_passthrough("openclaw", body, request)

@app.post("/internal/kilocode/execute", dependencies=[AUTH])
async def exec_kilocode(request: Request, body: dict = Body(default={})):
    return await _agent_passthrough("kilocode", body, request)

@app.post("/internal/hermes/execute", dependencies=[AUTH])
async def exec_hermes(request: Request, body: dict = Body(default={})):
    return await _agent_passthrough("hermes", body, request)

@app.get("/internal/agents/status", dependencies=[AUTH])
async def agents_status():
    """Which local agent bridges are wired (URL set) vs not — honest status
    for the UI, no fabrication."""
    return {tool: {"configured": bool(url)} for tool, (url, _key) in AGENT_SERVICES.items()}


# Origins known to have a real /health endpoint, for the VPS-side agents each
# report against. These are 127.0.0.1-only ports — the browser can never
# reach them directly (no public route, no CORS story), so this has to run
# server-side, where axe-core-api already sits next to every one of them.
_HEALTH_OVERRIDE = {
    "openhands": "http://127.0.0.1:3000/health",
}

async def _check_vps_services() -> dict:
    """Live-reachability status for every VPS-hosted agent bridge + Ollama —
    the actual check logic behind /status/vps-agents, pulled out so the
    self-heal background job (below) can reuse it without an HTTP round-trip
    to itself."""
    from service_probes import http_health, runtime_health

    async def check(name: str, url: str, key: str) -> dict:
        if not url:
            return {"configured": False, "reachable": False}
        health_url = _HEALTH_OVERRIDE.get(name)
        if not health_url:
            try:
                from urllib.parse import urlparse
                p = urlparse(url)
                health_url = f"{p.scheme}://{p.netloc}/health"
            except Exception:
                return {"configured": True, "reachable": False, "error": "could not derive health URL"}
        async with httpx.AsyncClient(timeout=4) as client:
            return await http_health(client, health_url, key)

    names = list(AGENT_SERVICES)
    # CrewAI heeft geen HTTP-bridge. De probe importeert de geïsoleerde runtime
    # en leest zijn versie; dat bewijst nog niet dat een crew-taak slaagt.
    crew_venv = os.environ.get("CREW_VENV_PY", "/opt/axe-crew-venv/bin/python3")
    tags_url = os.environ.get("AXE_MODELBOX_URL", "https://ollama.axecompanion.com/api/tags")

    async def ollama_health():
        async with httpx.AsyncClient(timeout=4) as client:
            return await http_health(client, tags_url, models=True)

    checked, runtimes, ollama = await asyncio.gather(
        asyncio.gather(*(check(tool, *AGENT_SERVICES[tool]) for tool in names)),
        runtime_health(GITHUB_TOKEN, crew_venv),
        ollama_health(),
    )
    results = {**dict(zip(names, checked)), **runtimes, "ollama": ollama}
    # AXE Terminal (terminal-server.cjs, systemd axe-terminal). Hij luistert alleen
    # op 127.0.0.1:4022; nginx geeft van buiten alleen de websocket (/terminal) door,
    # dus de app vroeg een /terminal-health op dat niet bestaat en zag altijd
    # "offline" terwijl de terminal gewoon werkte (21 nov). Van hieruit wel te meten.
    try:
        async with httpx.AsyncClient(timeout=4) as client:
            results["terminal"] = await http_health(
                client, os.environ.get("AXE_TERMINAL_HEALTH_URL", "http://127.0.0.1:4022/health"))
    except Exception as e:  # noqa: BLE001
        results["terminal"] = {"configured": True, "reachable": False, "error": str(e)[:150]}
    # Hermes is not a separate daemon — it is the Ollama model hermes3:8b.
    # HERMES_URL historically pointed at .../v1/chat/completions, so the
    # generic "/health" derivation 404'd and the Models & Tests card stayed
    # Failed/Testing even while hermes3 answered through /proxy/ai. Derive
    # reachability from modelbox Ollama tags instead of that dead health URL.
    try:
        ollama_ok = bool(results.get("ollama", {}).get("reachable"))
        has_hermes = False
        if ollama_ok:
            async with httpx.AsyncClient(timeout=4) as client:
                tags = await client.get(tags_url)
                if tags.is_success:
                    models = (tags.json() or {}).get("models") or []
                    has_hermes = any(
                        str(m.get("name", "")).removesuffix(":latest") == "hermes3:8b"
                        for m in models
                        if isinstance(m, dict)
                    )
        results["hermes"] = {
            "configured": True,
            "reachable": has_hermes,
            "latency_ms": results.get("ollama", {}).get("latency_ms"),
            "note": "ollama model hermes3:8b (not a separate HTTP gateway)",
        }
    except Exception as e:  # noqa: BLE001
        results["hermes"] = {
            "configured": True,
            "reachable": False,
            "error": str(e)[:150],
            "note": "ollama model hermes3:8b (not a separate HTTP gateway)",
        }
    # Branch C. Counts only — this endpoint is open (no AXE_API_KEY), so repo
    # paths and branch names stay behind /claude/repos, which is authed.
    try:
        _claude_repos = claude_repo_status()
        _runnable = [n for n, r in _claude_repos.items() if r.get("runnable")]
        results["claude_code"] = {
            "configured": bool(_claude_repos),
            "reachable": any(m.get("aanwezig") for m in agent_engine_status().values()),
            "engines": {n: bool(m.get("aanwezig")) for n, m in agent_engine_status().items()},
            "repos": len(_claude_repos),
            "runnable_repos": len(_runnable),
            "note": "local CLI in a whitelisted checkout, not a network service; auth is `claude auth login`, never ANTHROPIC_API_KEY",
        }
    except Exception as e:  # noqa: BLE001
        results["claude_code"] = {"configured": False, "reachable": False, "error": str(e)[:150]}
    # OpenClaw is a real running service but a messaging gateway, not the
    # browsing/computer-use agent AXE's [AGENT:] tool describes — flagged
    # here so the UI can show "reachable" honestly without implying it's
    # wired as an AXE agent (see toolCatalog.ts's [AGENT:] promptDoc).
    if "openclaw" in results:
        results["openclaw"]["note"] = "messaging gateway (Telegram/WhatsApp/...), not wired as an AXE agent yet"
    # Branch C. Alleen aantallen — dit endpoint is open (geen AXE_API_KEY), dus
    # repo-paden en branchnamen blijven achter /claude/repos, dat wél authed is.
    try:
        _cr = claude_repo_status()
        _motoren = agent_engine_status()
        results["claude_code"] = {
            "configured": bool(_cr),
            "reachable": any(m.get("aanwezig") for m in _motoren.values()),
            "engines": {n: bool(m.get("aanwezig")) for n, m in _motoren.items()},
            "repos": len(_cr),
            "runnable_repos": len([n for n, r in _cr.items() if r.get("runnable")]),
            "note": "local CLI in a whitelisted checkout, not a network service; auth is `claude auth login`, never ANTHROPIC_API_KEY",
        }
    except Exception as e:  # noqa: BLE001
        results["claude_code"] = {"configured": False, "reachable": False, "error": str(e)[:150]}

    # MT5-bridge-server (Strato, 24 nov): verbonden = de machine antwoordt; werkt =
    # het health-adres van de bridge (standaard via de Cloudflare-tunnel, 26 nov)
    # zegt ok. Zie mt5_bridge_status.py.
    try:
        import mt5_bridge_status
        async with httpx.AsyncClient(timeout=5) as client:
            results["mt5_bridge"] = await mt5_bridge_status.meet(client)
    except Exception as e:  # noqa: BLE001
        results["mt5_bridge"] = {"configured": True, "reachable": False, "stand": "offline", "error": str(e)[:150]}

    return results


@app.get("/status/vps-agents")
async def vps_agents_status():
    """Open (no AXE_API_KEY) live-reachability status for every VPS-hosted
    agent bridge + Ollama — booleans and latency only, nothing sensitive, so
    the packaged Tauri app (and AXE itself) can always show real status
    instead of the browser trying and failing to reach a 127.0.0.1 port that
    was never publicly routable in the first place."""
    return await _check_vps_services()


# ══════════════════════════════════════════════════════════════════════════════
# CREWAI — Branch A: VPS Ollama → 9 specialist agents
# ══════════════════════════════════════════════════════════════════════════════

# Matches AXE_USER_ID for app_source 'axe-core' in chatPersistence.ts, so
# crew runs land in the same memory stream as chat instead of a separate one.
AXE_CORE_DEFAULT_USER_ID = "acff7a12-1111-481d-a7a9-cc07583b8069-axe-core"

# The bare uuid (chatPersistence.ts's AXE_USER_BASE / AXE_USER_UUID) — NOT the
# "-axe-core" suffixed AXE_CORE_DEFAULT_USER_ID above. agent_learning_episodes.user_id
# happens to be a text column, so the suffixed id would insert without error, but
# agentLoopHealth() (agentFeedbackService.ts) filters episodes by currentUserId(sb),
# which is the signed-in session's bare auth uid — never the app-suffixed one (that
# suffix exists only for global_memory's cross-app namespacing; see
# axe-core-user-id-valkuil). Confirmed against the live table: every existing
# agent_learning_episodes row (trading/wingman/intel/companion/chat) already uses
# this exact bare uuid.
AXE_CORE_EPISODE_USER_ID = "acff7a12-1111-481d-a7a9-cc07583b8069"

# AXE's stem loopt over /voice/tts en /voice/health (hierboven, rond regel 690).
# Hier stond daarnaast een proxy naar een eigen Kokoro-dienst op 127.0.0.1:8766
# (George, systemd axe-tts / com.axe.tts). Die stem is op 29 september vervangen
# door de ene centrale Marin-stem; de app riep /tts en /tts/health daarna nooit
# meer aan. Een dode proxy achter AUTH is nog steeds een deur -- weg, 1 okt 2026.

@app.post("/crew/run", dependencies=[AUTH])
async def crew_run(req: CrewRunRequest, request: Request):
    """
    Run the AXE CORE CrewAI crew (9 specialist agents) on the VPS against Ollama.

    Body: { "task": "...", "context": "...", "conversation": [...],
            "specialists": ["axe_core", "dollar_bill", "intel"] }
    The crew runs in an isolated venv (see crew_runner.py) so it never touches
    this FastAPI/Supabase venv. Heavy work is offloaded to a thread so the
    event loop stays free.
    """
    loop = asyncio.get_event_loop()
    result = await loop.run_in_executor(
        None, lambda: run_crew(req.task, req.context, req.conversation, req.specialists)
    )
    await audit(
        "crew_run", "crewai",
        {"task": (req.task or "")[:200], "status": result.get("status"),
         "specialists": result.get("specialists") or req.specialists or []},
        request.client.host if request.client else "",
    )

    # Beyond the audit trail above: land the run in the same memory/RAG/Neural
    # layer chat and agents already use, tagged tab:crew — previously crew
    # runs only reached core_audit_log, invisible to Memory Hub and recall.
    try:
        ts = int(datetime.now(timezone.utc).timestamp() * 1000)
        specialists = result.get("specialists") or []
        result_text = str(result.get("result") or result.get("error") or "")[:2000]
        sb().table("global_memory").upsert(
            [{
                "user_id": AXE_CORE_DEFAULT_USER_ID,
                "category": "system_event",
                "key": f"crew:{ts}",
                "value": json.dumps({
                    "task": (req.task or "")[:500],
                    "specialists": specialists,
                    "status": result.get("status"),
                    "result": result_text,
                }),
                "confidence": 0.8,
                "metadata": {"kind": "agent_run", "tab": "crew", "specialists": specialists},
            }],
            on_conflict="user_id,key",
        ).execute()
        if result.get("status") == "ok" and result_text:
            sb().table("rag_memories").insert({
                "app_source": "axe-core",
                "user_id": AXE_CORE_DEFAULT_USER_ID,
                "category": "agent",
                "content": f"[crew:{','.join(specialists) or 'crew'}] {(req.task or '')[:200]} → {result_text[:400]}",
                "importance": 6,
                "metadata": {"source": "crew_run", "specialists": specialists, "tab": "crew"},
            }).execute()
    except Exception as e:  # noqa: BLE001 — a memory-write failure must not fail the crew response
        log.warning(f"crew_run memory write failed: {e}")

    return result


# ══════════════════════════════════════════════════════════════════════════════
# CLAUDE CODE — Branch C: a real Claude Code session inside a whitelisted repo
# ══════════════════════════════════════════════════════════════════════════════

@app.post("/claude/run", dependencies=[AUTH])
async def claude_run(req: ClaudeRunRequest, request: Request):
    """
    Run one Claude Code session against a whitelisted repository on this host.

    Body: { "repo": "axe-core", "prompt": "...", "permission_mode": "acceptEdits" }

    Unlike /crew/run this one writes to a working tree, so claude_runner refuses
    the call before starting anything when: the repo is not in CLAUDE_CODE_REPOS,
    the checkout is on main/master, or permission_mode is not one of
    ALLOWED_PERMISSION_MODES. It also strips ANTHROPIC_API_KEY/ANTHROPIC_AUTH_TOKEN
    from the subprocess environment, so the CLI uses the host's `claude auth login`
    subscription rather than silently billing a metered API key.

    Auth on this host is deliberately NOT configured through an env var here —
    it is `claude auth login`, run once by the operator. See CLAUDE_CODE_SETUP.md.
    """
    if _CLAUDE_IMPORT_ERROR:
        return {"status": "error", "error": f"agent_runner niet beschikbaar: {_CLAUDE_IMPORT_ERROR}"}
    loop = asyncio.get_event_loop()
    result = await loop.run_in_executor(
        None,
        lambda: run_agent(req.repo, req.prompt, req.permission_mode, req.timeout, req.engine or "claude", req.model or ""),
    )
    await audit(
        "claude_run", "claude_code",
        {
            "repo": (req.repo or "")[:100],
            "prompt": (req.prompt or "")[:200],
            "branch": result.get("branch"),
            "permission_mode": result.get("permission_mode"),
            "status": result.get("status"),
        },
        request.client.host if request.client else "",
    )

    # Same memory/RAG landing as /crew/run, tagged tab:code — a code session
    # that only reaches core_audit_log is invisible to Memory Hub and recall.
    try:
        ts = int(datetime.now(timezone.utc).timestamp() * 1000)
        result_text = str(result.get("result") or result.get("error") or "")[:2000]
        sb().table("global_memory").upsert(
            [{
                "user_id": AXE_CORE_DEFAULT_USER_ID,
                "category": "system_event",
                "key": f"claude:{ts}",
                "value": json.dumps({
                    "repo": (req.repo or "")[:100],
                    "branch": result.get("branch"),
                    "prompt": (req.prompt or "")[:500],
                    "status": result.get("status"),
                    "result": result_text,
                }),
                "confidence": 0.8,
                "metadata": {"kind": "agent_run", "tab": "code", "repo": req.repo, "branch": result.get("branch")},
            }],
            on_conflict="user_id,key",
        ).execute()
        if result.get("status") == "ok" and result_text:
            sb().table("rag_memories").insert({
                "app_source": "axe-core",
                "user_id": AXE_CORE_DEFAULT_USER_ID,
                "category": "agent",
                "content": f"[claude:{req.repo}@{result.get('branch')}] {(req.prompt or '')[:200]} → {result_text[:400]}",
                "importance": 6,
                "metadata": {"source": "claude_run", "repo": req.repo, "branch": result.get("branch"), "tab": "code"},
            }).execute()
    except Exception as e:  # noqa: BLE001 — a memory-write failure must not fail the response
        log.warning(f"claude_run memory write failed: {e}")

    return result


@app.get("/agent-tiers", dependencies=[AUTH])
async def list_agent_tiers():
    """Read-only tierkaart: agent → tier → model → stoel. Geen UI, geen writes."""
    try:
        from provider_router import laad_kaart
        return laad_kaart()
    except Exception as exc:
        raise HTTPException(503, f"Could not read agent tiers: {exc}") from exc


# Welke stoelen op de VPS zelf horen: het VPS-vak in terminalSnelacties.ts
# (Claude 1, Claude 4, Codex 1, Cursor 1, Kimi). claude2/claude3 hebben hier
# geen map; die zouden alleen als lege rij naast de echte van de Mac staan.
_VPS_STOELEN = ("claude", "claude4", "codex", "cursor", "kimi")
_VPS_STOELEN_TTL_S = 60.0
_vps_stoelen_cache: dict = {"t": 0.0, "rijen": []}
_vps_stoelen_slot = threading.Lock()


def _vps_stoelrijen() -> list[dict]:
    """De eigen stoelen van de VPS, in de vorm van een Mac-hartslagrij.

    1 dec 2026: alleen de twee Macs schreven core_coding_seats. Claude 1, Codex 1,
    Cursor 1 en Kimi staan op de VPS en kwamen dus nooit in beeld -- Home toonde
    3x Claude en 2x ChatGPT. De status komt uit dezelfde CLI-check als op de Mac
    (auth status / auth.json, geen modelaanroep), 60 s bewaard. Loopt er al een
    meting, dan krijgt de volgende aanroep de vorige uitkomst in plaats van een
    tweede rij subprocessen naast de eerste.
    """
    nu = time.monotonic()
    if nu - _vps_stoelen_cache["t"] < _VPS_STOELEN_TTL_S:
        return _vps_stoelen_cache["rijen"]
    if not _vps_stoelen_slot.acquire(blocking=False):
        return _vps_stoelen_cache["rijen"]
    try:
        gezien = datetime.now(timezone.utc).isoformat()
        rijen = []
        for s in coding_seats_status():
            sid = str(s.get("id") or "")
            if sid not in _VPS_STOELEN:
                continue
            rijen.append({
                **s,
                "id": f"vps:{sid}",
                "seat_id": sid,
                "machine": "vps",
                "host": "vps",
                "config_exists": True,
                "last_seen_at": gezien,
                "updated_at": gezien,
            })
        _vps_stoelen_cache.update(t=time.monotonic(), rijen=rijen)
        return rijen
    finally:
        _vps_stoelen_slot.release()


@app.get("/coding-seats", dependencies=[AUTH])
async def list_coding_seats():
    """Hartslag van de Macs (core_coding_seats) plus de eigen stoelen van de VPS.

    xAI staat niet op een Mac-CLI: die rij komt hier uit XAI_API_KEY op de VPS.
    """
    try:
        rijen = (
            sb().table("core_coding_seats").select("*")
            .order("last_seen_at", desc=True).limit(300).execute().data
        ) or []
        # Spooknamen van de Macs eruit (stoelen_actueel.py, 20 nov).
        from stoelen_actueel import actuele_stoelen
        rijen = actuele_stoelen(rijen)
    except Exception as exc:
        raise HTTPException(503, f"Could not read coding seats: {exc}") from exc
    try:
        from provider_router import xai_stoel
        grok = xai_stoel()
        if not any(str(r.get("seat_id") or r.get("id") or "") == "xai" for r in rijen):
            rijen.append(grok)
    except Exception:
        pass
    # In een thread: elke CLI-check is een subprocess (tot 15 s). Te traag of
    # stuk = alleen de Macs, zoals voorheen; de cache vult zich wel voor de volgende.
    try:
        vps = await asyncio.wait_for(asyncio.to_thread(_vps_stoelrijen), timeout=20)
    except Exception as exc:  # noqa: BLE001
        log.warning("coding-seats: VPS-stoelen niet gemeten (%s)", type(exc).__name__)
        vps = _vps_stoelen_cache["rijen"]
    eigen = {str(r.get("id")) for r in rijen}
    rijen.extend(r for r in vps if str(r.get("id")) not in eigen)
    return {"seats": rijen}


@app.get("/usage-credits", dependencies=[AUTH])
async def usage_credits():
    """Per-stoel sessies + app-budgetten, uit core_tasks / core_coding_seats.

    Schrijft niets. `config` is wat de load balancer (stap 2) leest.
    Zonder de tabel core_usage_config valt hij terug op de catalogus in code.
    """
    try:
        import usage_credits as _uc
    except Exception as exc:
        raise HTTPException(503, f"usage_credits unavailable: {exc}") from exc
    try:
        rijen = (
            sb().table("core_coding_seats").select("*")
            .order("last_seen_at", desc=True).limit(300).execute().data
        ) or []
        # Spooknamen van de Macs eruit (stoelen_actueel.py, 20 nov).
        from stoelen_actueel import actuele_stoelen
        rijen = actuele_stoelen(rijen)
    except Exception as exc:
        raise HTTPException(503, f"Could not read coding seats: {exc}") from exc
    try:
        from provider_router import xai_stoel
        grok = xai_stoel()
        if not any(str(r.get("seat_id") or r.get("id") or "") in {"xai", "vps:xai"} for r in rijen):
            rijen.append(grok)
    except Exception:
        pass
    try:
        taken = _uc.lees_taken(sb())
    except Exception as exc:
        log.warning("usage-credits taken: %s", exc)
        taken = []
    try:
        pogingen = _uc.lees_pogingen(sb())
    except Exception:
        pogingen = []
    try:
        cfg = _uc.lees_config(sb())
    except Exception:
        cfg = None
    return _uc.aggregeer(taken, rijen, config_rijen=cfg, pogingen=pogingen)


@app.get("/usage-credits/config", dependencies=[AUTH])
async def usage_credits_config():
    """Alleen de caps. Load balancer (stap 2) mag dit lezen zonder de telling."""
    try:
        import usage_credits as _uc
    except Exception as exc:
        raise HTTPException(503, f"usage_credits unavailable: {exc}") from exc
    try:
        cfg = _uc.lees_config(sb())
    except Exception:
        cfg = None
    return _uc.config_voor_balancer(_uc.catalogus_uit(cfg))


@app.get("/claude/subscriptions/usage", dependencies=[AUTH])
async def claude_subscriptions_usage(fresh: int = 0):
    """Per abonnement-account: sessie- en weekverbruik zoals de aanbieder het meet."""
    try:
        import agent_runner as _ar
        from abonnement_verbruik import verbruik as _verbruik
    except Exception as e:  # noqa: BLE001
        raise HTTPException(503, f"agent_runner niet beschikbaar: {type(e).__name__}")
    accounts = await asyncio.to_thread(_verbruik, _ar.ENGINES, agent_engine_status(), _ar._binary, bool(fresh))
    return {"accounts": accounts}


@app.get("/keys/overview", dependencies=[AUTH])
async def keys_overview():
    """Keys per app: naam, doel, plek en status. Nooit een waarde (sleutels.py)."""
    import sleutels as _sl
    uit = await asyncio.to_thread(_sl.lees, sb())
    # Verbruik per sleutel (sleutel_teller.py, 23 nov). Ontbreekt de tabel, dan zonder.
    try:
        import sleutel_teller as _st
        verbruik = await asyncio.to_thread(_st.lees, sb())
        for app_rij in uit.get("apps") or []:
            for k in app_rij.get("keys") or []:
                if k.get("name") in verbruik:
                    k["usage"] = verbruik[k["name"]]
        uit["usage_since"] = "2026-11-23"
    except Exception as exc:  # noqa: BLE001
        log.warning("keys usage: %s", exc)
    return uit


@app.post("/keys/provider-test/{key}", dependencies=[AUTH])
async def provider_key_test(key: str):
    groq = {"GROQ_AGENTS_API_KEY", "GROQ_LIGHT_API_KEY", "GROQ_RESERVE_API_KEY"}
    openrouter = {f"OPENROUTER{slot}_API_KEY" for slot in (3, 4, 5)}
    if key not in groq | openrouter | {"CEREBRAS_API_KEY", "MOONSHOT_API_KEY"}:
        raise HTTPException(404, "Unknown provider slot")
    secret = os.environ.get(key, "").strip()
    if not secret:
        return {"status": "Not configured"}
    if key in groq:
        url = "https://api.groq.com/openai/v1/chat/completions"
        model = "openai/gpt-oss-120b" if key == "GROQ_AGENTS_API_KEY" else "openai/gpt-oss-20b"
    elif key == "CEREBRAS_API_KEY":
        url = "https://api.cerebras.ai/v1/chat/completions"
        model = os.environ.get("AXE_AGENT_CEREBRAS_MODEL", "gpt-oss-120b")
    elif key == "MOONSHOT_API_KEY":
        # Kimi (Moonshot): OpenAI-compatibel. Een test is één woord, een fractie van een cent.
        url = os.environ.get("KIMI_BASE_URL", "https://api.moonshot.ai/v1").rstrip("/") + "/chat/completions"
        model = os.environ.get("KIMI_MODEL", "kimi-k2.6")
    else:
        url = "https://openrouter.ai/api/v1/chat/completions"
        model = "openrouter/free"
    try:
        async with httpx.AsyncClient(timeout=20) as client:
            response = await client.post(url, headers={"Authorization": f"Bearer {secret}"}, json={
                "model": model, "messages": [{"role": "user", "content": "Reply OK"}],
                "max_tokens": 128,
            })
        try:  # een test is ook een echte aanroep: telt mee in het verbruik
            import sleutel_teller
            sleutel_teller.tel(key, response.status_code, tekst=response.text[:400] if response.status_code != 200 else None)
        except Exception:  # noqa: BLE001
            pass
        if response.is_success and response.json().get("choices"):
            return {"status": "Works"}
        return {"status": "Rate limited" if response.status_code == 429 else f"Test failed ({response.status_code})"}
    except (httpx.HTTPError, ValueError):
        return {"status": "Test unavailable"}


class ManagerBericht(BaseModel):
    agent: str
    role: str = "user"
    text: str


@app.get("/managers/thread", dependencies=[AUTH])
async def managers_thread(since: Optional[str] = None, limit: int = 500):
    """Het gesprek tussen Luka en de managers, op elk apparaat hetzelfde (manager_draad.py)."""
    import manager_draad as _md
    return {"messages": await asyncio.to_thread(_md.draad, sb(), since, limit)}


@app.post("/managers/thread", dependencies=[AUTH])
async def managers_thread_write(body: ManagerBericht):
    import manager_draad as _md
    try:
        return await asyncio.to_thread(_md.schrijf, sb(), body.agent, body.role, body.text)
    except ValueError as e:
        raise HTTPException(400, str(e))


@app.post("/managers/thread/read", dependencies=[AUTH])
async def managers_thread_read(body: dict):
    import manager_draad as _md
    agent = str(body.get("agent") or "")
    if agent:
        await asyncio.to_thread(_md.markeer_gelezen, sb(), agent)
    return {"ok": True}


class LogRegel(BaseModel):
    actor: str
    tekst: str


def _lees_log(limit: int) -> list[dict]:
    import gedeeld_log as _gl
    rijen = (sb().table("core_manager_messages").select("from_agent,body,created_at")
             .eq("to_agent", _gl.LOG).order("created_at", desc=True).limit(max(1, min(limit, 200))).execute().data) or []
    return [_gl.als_regel(r) for r in rijen]


@app.get("/log", dependencies=[AUTH])
async def gedeeld_log_lezen(limit: int = 20):
    """Het gedeelde log van alle AI's (gedeeld_log.py), nieuwste eerst."""
    return {"regels": await asyncio.to_thread(_lees_log, limit)}


@app.get("/log/ritme", dependencies=[AUTH])
async def gedeeld_log_ritme(dagen: int = 30):
    """Ritme: logregels per dag, laatste `dagen` dagen (oudste eerst)."""
    import gedeeld_log as _gl
    from datetime import date as _date, timedelta as _td
    dagen = max(7, min(dagen, 90))
    vanaf = (_date.today() - _td(days=dagen - 1)).isoformat()
    rijen = await asyncio.to_thread(lambda: (sb().table("core_manager_messages").select("created_at")
                                             .eq("to_agent", _gl.LOG).gte("created_at", vanaf)
                                             .limit(5000).execute().data) or [])
    reeks = _gl.ritme([r.get("created_at") for r in rijen], _date.today().isoformat(), dagen)
    return {"dagen": reeks, "totaal": sum(d["aantal"] for d in reeks)}


@app.post("/log", dependencies=[AUTH])
async def gedeeld_log_schrijven(body: LogRegel):
    import gedeeld_log as _gl
    try:
        rij = _gl.log_rij(body.actor, body.tekst)
    except ValueError as e:
        raise HTTPException(400, str(e))
    await asyncio.to_thread(lambda: sb().table("core_manager_messages").insert(rij).execute())
    return {"ok": True}


class LesInvoer(BaseModel):
    regel: str
    waarom: str = ""
    toepassen: str = ""
    actor: str = "luka"


@app.get("/lessen", dependencies=[AUTH])
async def lessen_lezen(limit: int = 50):
    """Correcties als geheugen (gedeeld_log.py): elke AI leest ze voor hij werkt."""
    import gedeeld_log as _gl
    rijen = await asyncio.to_thread(lambda: (sb().table("core_manager_messages").select("from_agent,body,created_at")
                                              .eq("to_agent", _gl.LESSEN).order("created_at", desc=True)
                                              .limit(max(1, min(limit, 200))).execute().data) or [])
    return {"lessen": [{"wie": r.get("from_agent"), "les": r.get("body"), "wanneer": r.get("created_at")} for r in rijen]}


@app.get("/agents/register", dependencies=[AUTH])
async def agent_register_lezen():
    """Eén agent-register (audit 19 nov, punt 5): core_agents, gelijk aan wat de lus draait."""
    import agent_register as _ar
    return await asyncio.to_thread(_ar.lees, sb())


@app.get("/tools/register", dependencies=[AUTH])
async def tool_register_lezen(agent: str | None = None):
    """Eén tool-register (audit 19 nov, punt 6): per tool input/output/rechten/fouten/wie.

    Met ?agent=X alleen de tools van die agent -- dezelfde set die de lus hem geeft.
    """
    import tool_register as _tr
    tools = _tr.register()
    if agent:
        mijn = set(_tr.tools_van(agent))
        tools = [t for t in tools if t["name"] in mijn]
    return {"tools": tools, "gaten": _tr.gaten()}


@app.on_event("startup")
async def _agent_register_sync():
    """Bij elke start: core_agents gelijk aan de werkplekken waarop de lus draait."""
    import agent_register as _ar

    def _doe() -> None:
        try:
            uit = _ar.sync(sb())
            log.info("[register] core_agents bijgewerkt: %s", uit)
        except Exception as e:  # noqa: BLE001 -- een register mag de API nooit tegenhouden
            log.warning("[register] sync mislukt: %s", e)

    asyncio.get_running_loop().run_in_executor(None, _doe)


@app.get("/managers/gezondheid", dependencies=[AUTH])
async def managers_gezondheid():
    """Audit 22 nov: per manager wat er gebeurt (taken, succes, dubbel tegengehouden, ongeldige
    modeluitvoer, geblokkeerde problemen) plus alarmen. Zie manager_betrouwbaar.py."""
    import manager_werk as _mw
    from datetime import datetime as _dt, timezone as _tz
    return await asyncio.to_thread(_mw.gezondheid, sb(), _dt.now(_tz.utc))


@app.get("/managers/{agent}/context", dependencies=[AUTH])
async def manager_context_lezen(agent: str):
    """Eén managercontext (audit 19 nov): wat deze manager nu moet weten."""
    import manager_context as _mc
    tekst, bronnen = await asyncio.to_thread(_mc.lees_context_met_bronnen, sb(), agent)
    return {"agent": _mc.groep_van(agent)[0], "context": tekst, "bronnen": bronnen}


@app.post("/lessen", dependencies=[AUTH])
async def les_schrijven(body: LesInvoer):
    import gedeeld_log as _gl
    from datetime import date as _date
    try:
        rij = _gl.les_rij(body.actor, body.regel, body.waarom, body.toepassen, _date.today().isoformat())
    except ValueError as e:
        raise HTTPException(400, str(e))
    await asyncio.to_thread(lambda: sb().table("core_manager_messages").insert(rij).execute())
    return {"ok": True, "les": rij["body"]}


@app.get("/stappen", dependencies=[AUTH])
async def gedeelde_stappen():
    """Wat er open staat, en wiens beurt het is (Luka of een AI)."""
    import gedeeld_log as _gl
    taken = await asyncio.to_thread(lambda: (sb().table("core_tasks").select("id,title,goal,status,assignee,capability,created_at")
                                              .in_("status", list(_gl.OPEN)).order("created_at", desc=True)
                                              .limit(200).execute().data) or [])
    return _gl.verdeel_stappen(taken)


class StapNieuw(BaseModel):
    titel: str
    wie: str = "luka"
    waarom: str = ""
    actor: str = "onbekend"


class StapAf(BaseModel):
    uitkomst: str = ""
    actor: str = "onbekend"


@app.post("/stappen", dependencies=[AUTH], status_code=201)
async def stap_nieuw(body: StapNieuw):
    """`axe stap-nieuw`: één stap in de gedeelde lijst, door welke AI ook (gedeeld_log.py)."""
    import gedeeld_log as _gl
    try:
        payload = _gl.stap_taak(body.titel, body.wie, body.actor, body.waarom)
    except ValueError as e:
        raise HTTPException(400, str(e))
    taak, _ = await asyncio.to_thread(task_repo().create, payload)
    await asyncio.to_thread(_gl.schrijf, sb(), body.actor, f"Nieuwe stap voor {payload['assignee']}: {payload['title']}")
    return {"ok": True, "stap": {"id": taak["id"], "titel": taak["title"], "wie": taak.get("assignee")}}


class RijActie(BaseModel):
    actie: str = "begin"  # begin | stop
    actor: str = "luka"


@app.get("/stappen/rij", dependencies=[AUTH])
async def rij_stand():
    """Hoe staat 'doe de rij'? (rij.py)"""
    import rij as _rij
    return await asyncio.to_thread(_rij.stand, sb())


@app.post("/stappen/rij", dependencies=[AUTH])
async def rij_actie(body: RijActie):
    """'Doe de rij': de open AI-stappen één voor één laten afwerken, of de rij stoppen."""
    import rij as _rij
    if body.actie == "stop":
        return await asyncio.to_thread(_rij.stop, sb(), body.actor)
    if body.actie != "begin":
        raise HTTPException(422, "actie is begin of stop")
    return await asyncio.to_thread(_rij.begin, sb(), body.actor)


class ZelfActie(BaseModel):
    actor: str = "luka"


@app.post("/stappen/{stap_id}/zelf", dependencies=[AUTH])
async def stap_zelf(stap_id: str, body: ZelfActie):
    """'Do it for me': AXE neemt één open stap over en werkt hem op de achtergrond af (rij.doe_zelf).
    Geen geld, trading, akkoorden of wissen: dan 409 met de reden."""
    import rij as _rij
    import uuid as _uuid
    try:
        _uuid.UUID(stap_id)
    except ValueError:
        raise HTTPException(422, "geen geldige stap-id")
    uit = await asyncio.to_thread(_rij.doe_zelf, sb(), stap_id, body.actor)
    if not uit.get("ok"):
        raise HTTPException(404 if uit.get("reden") == "Step not found." else 409, uit.get("reden"))
    return uit


@app.post("/stappen/{stap_id}/af", dependencies=[AUTH])
async def stap_af(stap_id: str, body: StapAf):
    """`axe stap-af`: een stap dicht met de uitkomst, plus één regel in het log."""
    import gedeeld_log as _gl
    from datetime import datetime as _dt, timezone as _tz
    import uuid as _uuid
    try:
        _uuid.UUID(stap_id)
    except ValueError:
        raise HTTPException(422, "geen geldige stap-id")
    rijen = await asyncio.to_thread(lambda: sb().table("core_tasks").select("id,title,status,capability,revision")
                                    .eq("id", stap_id).limit(1).execute().data or [])
    if not rijen:
        raise HTTPException(404, "stap niet gevonden")
    taak = rijen[0]
    reden = _gl.waarom_niet_af(taak)
    if reden:
        raise HTTPException(409, reden)
    velden = _gl.af_velden(body.uitkomst, body.actor, _dt.now(_tz.utc).isoformat())
    velden["revision"] = int(taak.get("revision") or 0) + 1
    klaar = await asyncio.to_thread(lambda: sb().table("core_tasks").update(velden).eq("id", stap_id)
                                    .eq("revision", taak.get("revision") or 0).execute().data or [])
    if not klaar:
        raise HTTPException(409, "de stap veranderde net; probeer opnieuw")
    await asyncio.to_thread(_gl.schrijf, sb(), body.actor, f"{taak.get('title')}: {velden['result']['summary']}")
    return {"ok": True, "stap": {"id": stap_id, "titel": taak.get("title"), "status": "completed"}}


class NorthSeaOpruimen(BaseModel):
    tekst: str


@app.post("/northsea/opruimen", dependencies=[AUTH])
async def northsea_opruimen_ok(body: NorthSeaOpruimen):
    """Luka zei in de chat "ok V1": precies dat opruimvoorstel uitvoeren (northsea_opruimen.py).

    Alleen wegzetten; versturen en goedkeuren kan deze weg niet."""
    import northsea_opruimen as _no
    codes = _no.codes_uit(body.tekst)
    if not codes:
        return {"herkend": False}
    return {"herkend": True, **await asyncio.to_thread(_no.voer_uit, sb(), codes)}


class VoiceClaim(BaseModel):
    device_id: str
    device_name: Optional[str] = None
    trigger: str = "wake"
    idle_s: Optional[float] = None


@app.post("/voice/claim", dependencies=[AUTH])
async def voice_claim(body: VoiceClaim):
    """ADR-01: één apparaat luistert als meerdere "hey AXE" horen (stem_vloer.py)."""
    import stem_vloer as _sv
    return await asyncio.to_thread(_sv.claim, sb(), body.device_id, body.device_name, body.trigger, body.idle_s)


@app.get("/claude/repos", dependencies=[AUTH])
async def claude_repos():
    """Which repos this host will let Claude Code touch, and whether each one is
    currently runnable (exists, and not sitting on a protected branch).

    In een thread met time-out. Gemeten 14 september: na elke rebuild van AXE CORE
    (ad-hoc ondertekend, dus voor macOS een nieuwe app) blijft open() op de
    externe SSD hangen tot iemand "toegang tot verwijderbaar volume" toestaat.
    Synchroon in deze async route hield dat de HELE API stil, ook /health.
    """
    if _CLAUDE_IMPORT_ERROR:
        return {"repos": {}, "permission_modes": [], "error": _CLAUDE_IMPORT_ERROR}
    try:
        repos = await asyncio.wait_for(asyncio.to_thread(claude_repo_status), timeout=6)
    except asyncio.TimeoutError:
        raise HTTPException(503, "De repo's op de externe schijf antwoorden niet. Staat er een macOS-venster "
                                 "'AXE CORE wil toegang tot bestanden op een verwijderbaar volume'? Klik Sta toe.")
    return {
        "repos": repos,
        "permission_modes": list(ALLOWED_PERMISSION_MODES),
        # Welke CLI's op deze machine staan. Alleen aanwezigheid — of je
        # ingelogd bent kost een echte aanroep, en een statuspaneel hoort geen
        # sessie van je abonnement op te maken.
        "engines": agent_engine_status(),
        "usage": agent_usage_status(),
        "seats": coding_seats_status(),
    }


class AgentCommitRequest(BaseModel):
    repo: str
    # 'bericht' en niet 'message': de rest van deze API is Nederlands en een
    # half-Engelse body is precies hoe je later twee velden krijgt die hetzelfde
    # betekenen.
    bericht: str
    push: bool = True


@app.get("/claude/changes", dependencies=[AUTH])
async def claude_changes(repo: str):
    """Wat er in deze checkout gewijzigd is, vóór er iets vastgelegd wordt.

    Bestaat omdat de volgende stap onomkeerbaar is: zodra er gepusht is, staat
    het op GitHub. Een knop die commit zonder dat er iets te lezen viel, is een
    knop die je op een dag indrukt terwijl er iets in staat dat je niet bedoelde.
    """
    if _CLAUDE_IMPORT_ERROR:
        return {"status": "error", "error": f"agent_runner niet beschikbaar: {_CLAUDE_IMPORT_ERROR}"}
    loop = asyncio.get_event_loop()
    return await loop.run_in_executor(None, lambda: werkboom_status(repo))


@app.post("/claude/commit", dependencies=[AUTH])
async def claude_commit(req: AgentCommitRequest, request: Request):
    """Leg vast wat de agent veranderde, en zet het op de werkbranch.

    Dezelfde bewakingen als een agent-run, via dezelfde functies: repo op de
    whitelist, checkout is git, en nooit op main of master. Geen force, geen
    rebase, geen amend — dit duwt vooruit of het faalt.

    Altijd geaudit, ook als het misgaat. Een push is naar buiten gaan, en dat
    hoort een spoor te hebben dat niet afhangt van of het lukte.
    """
    if _CLAUDE_IMPORT_ERROR:
        return {"status": "error", "error": f"agent_runner niet beschikbaar: {_CLAUDE_IMPORT_ERROR}"}
    loop = asyncio.get_event_loop()
    result = await loop.run_in_executor(
        None, lambda: commit_en_push(req.repo, req.bericht, req.push)
    )
    await audit(
        "agent_commit", "claude_code",
        {
            "repo": (req.repo or "")[:100],
            "bericht": (req.bericht or "")[:200],
            "branch": result.get("branch"),
            "sha": result.get("sha"),
            "gepusht": result.get("gepusht"),
            "status": result.get("status"),
        },
        request.client.host if request.client else "",
    )
    return result


# ══════════════════════════════════════════════════════════════════════════════
# EXEC — arbitrary shell execution on this VPS
# ══════════════════════════════════════════════════════════════════════════════
# Deliberately unrestricted (no allowlist) per explicit decision: full shell
# access, not a curated command set. The tradeoff (prompt injection or a
# wrong instruction can run anything as whatever user this service runs as)
# was accepted knowingly. What this endpoint still guarantees:
#   - real stdout/stderr/exit code back to the caller, never fabricated
#   - every call audit-logged (command, exit code, truncated output) to
#     core_audit_log before returning, so there's always a real record
#   - a hard timeout so a hung command can't block the worker forever
#   - output size capped so one call can't blow up the response/DB row
MAX_EXEC_OUTPUT = 20_000  # chars, per stream

@app.post("/internal/exec", dependencies=[AUTH])
async def internal_exec(req: ExecRequest, request: Request):
    """
    Run an arbitrary shell command on this VPS and return real output.

    Body: { "command": "...", "timeout": 30 }
    No allowlist, no confirmation step - this is intentionally full access.
    """
    timeout = min(max(req.timeout or 30, 1), 120)
    try:
        proc = await asyncio.create_subprocess_shell(
            req.command,
            stdout=asyncio.subprocess.PIPE,
            stderr=asyncio.subprocess.PIPE,
        )
        try:
            stdout_b, stderr_b = await asyncio.wait_for(proc.communicate(), timeout=timeout)
            timed_out = False
        except asyncio.TimeoutError:
            proc.kill()
            await proc.wait()
            stdout_b, stderr_b = b"", b""
            timed_out = True
        stdout = stdout_b.decode(errors="replace")[:MAX_EXEC_OUTPUT]
        stderr = stderr_b.decode(errors="replace")[:MAX_EXEC_OUTPUT]
        exit_code = proc.returncode
    except Exception as e:
        stdout, stderr, exit_code, timed_out = "", str(e), None, False

    await audit(
        "internal_exec", "vps",
        {
            "command": req.command[:500],
            "exit_code": exit_code,
            "timed_out": timed_out,
            "stdout_preview": stdout[:500],
            "stderr_preview": stderr[:500],
        },
        request.client.host if request.client else "",
    )

    return {
        "command": req.command,
        "exit_code": exit_code,
        "timed_out": timed_out,
        "stdout": stdout,
        "stderr": stderr,
    }


# ══════════════════════════════════════════════════════════════════════════════
# MCP — Model Context Protocol server management + tool execution
# ══════════════════════════════════════════════════════════════════════════════

class McpServerUpdate(BaseModel):
    id: str
    status: Optional[str] = None
    latency: Optional[int] = None
    envKey: Optional[str] = None
    baseUrl: Optional[str] = None

@app.get("/mcp/servers", dependencies=[AUTH])
async def list_mcp_servers():
    """List all configured MCP servers from Supabase."""
    try:
        result = sb().table("core_mcp_servers").select("*").order("display_name").execute()
        return result.data or []
    except Exception as e:
        log.warning(f"MCP list failed: {e}")
        return []

@app.post("/mcp/servers", dependencies=[AUTH])
async def save_mcp_servers(servers: list[dict], request: Request):
    """Upsert MCP server configurations."""
    try:
        sb().table("core_mcp_servers").upsert(servers, on_conflict="name").execute()
        await audit("mcp_servers_update", "mcp", {"count": len(servers)}, request.client.host if request.client else "")
        return {"saved": True, "count": len(servers)}
    except Exception as e:
        raise HTTPException(500, f"MCP save failed: {e}")

@app.post("/mcp/servers/{server_id}/test", dependencies=[AUTH])
async def test_mcp_server(server_id: str, request: Request):
    """Test connectivity to an MCP server with real verification."""
    try:
        row = sb().table("core_mcp_servers").select("*").eq("name", server_id).single().execute()
        server = row.data
        if not server:
            raise HTTPException(404, "MCP server not found")

        meta = server.get("metadata") or {}
        base_url = meta.get("baseUrl") or meta.get("url")
        if not base_url:
            return {"status": "not_configured", "latency": None, "error": "No endpoint configured"}

        start = datetime.now(timezone.utc)
        async with httpx.AsyncClient(timeout=15) as client:
            paths_to_try = ["/", "/health", "/sse", "/tools/list"]
            best = None
            for path in paths_to_try:
                try:
                    r = await client.get(base_url.rstrip("/") + path, follow_redirects=True)
                    if r.is_success:
                        best = r
                        break
                except Exception:
                    continue
            latency = int((datetime.now(timezone.utc) - start).total_seconds() * 1000)
            if best:
                return {"status": "online", "latency": latency, "http": best.status_code, "path": str(best.url.path)}
            return {"status": "offline", "latency": latency, "error": "No response from any endpoint"}
    except HTTPException:
        raise
    except Exception as e:
        return {"status": "offline", "latency": None, "error": str(e)[:200]}

@app.post("/mcp/tools/call", dependencies=[AUTH])
async def call_mcp_tool(server_name: str = Body(...), tool_name: str = Body(...), arguments: dict = Body(default_factory=dict), request: Request = None):
    """
    Execute an MCP tool call through the backend.
    Currently supports: direct HTTP proxy to MCP server endpoints.
    """
    try:
        row = sb().table("core_mcp_servers").select("*").eq("name", server_name).single().execute()
        server = row.data
        if not server:
            raise HTTPException(404, f"MCP server '{server_name}' not found")

        meta = server.get("metadata") or {}
        base_url = meta.get("baseUrl") or meta.get("url")
        if not base_url:
            raise HTTPException(400, "MCP server has no endpoint configured")

        async with httpx.AsyncClient(timeout=30) as client:
            r = await client.post(
                f"{base_url.rstrip('/')}/tools/call",
                json={"name": tool_name, "arguments": arguments},
                headers={"Content-Type": "application/json"},
            )
            if not r.is_success:
                return {"status": "error", "error": f"HTTP {r.status_code}: {r.text[:300]}"}
            return {"status": "ok", "result": r.json() if r.content else {}}
    except HTTPException:
        raise
    except Exception as e:
        return {"status": "error", "error": str(e)[:300]}


# ══════════════════════════════════════════════════════════════════════════════
# TERMINAL — WebSocket proxy to local terminal-server (Docker 4022)
# ══════════════════════════════════════════════════════════════════════════════

from fastapi import WebSocket, WebSocketDisconnect
import websockets

TERMINAL_WS = "ws://axe-terminal-server:4022/"

@app.websocket("/terminal/ws")
async def terminal_proxy(ws: WebSocket):
    await ws.accept()
    try:
        async with websockets.connect(TERMINAL_WS, max_size=None) as backend:
            async def client_to_backend():
                try:
                    while True:
                        msg = await ws.receive_text()
                        await backend.send(msg)
                except WebSocketDisconnect:
                    pass
                except Exception:
                    pass

            async def backend_to_client():
                try:
                    async for msg in backend:
                        if msg.__class__.__name__ == "str":
                            await ws.send_text(msg)
                        else:
                            await ws.send_bytes(msg.data if hasattr(msg, "data") else bytes(msg))
                except Exception:
                    pass

            import asyncio
            await asyncio.gather(client_to_backend(), backend_to_client())
    except Exception:
        pass


# ══════════════════════════════════════════════════════════════════════════════
# SELF-HOSTED SCHEDULER (replaces n8n for cron)
# ══════════════════════════════════════════════════════════════════════════════
# Schedules live in Supabase (core_schedules). The VPS system crontab pings
# POST /cron/tick every minute with the CRON_SECRET; that runs every schedule whose
# next_run_at is due, then re-computes the next run. CRUD is bearer-authed like
# the rest of the API. No n8n, no third-party account — AXE owns the whole loop.
from croniter import croniter  # noqa: E402
try:
    from zoneinfo import ZoneInfo  # py3.9+
except Exception:  # pragma: no cover
    ZoneInfo = None  # type: ignore

import planning as _planning  # noqa: E402 — één planner + grootboek, zie planning.py
import push_meldingen as _push  # noqa: E402 — meldingen naar de slotschermen

CRON_ACTIONS = _planning.ALLE_SOORTEN


class ScheduleBody(BaseModel):
    name: str
    cron_expr: str
    timezone: str = "UTC"
    action_type: str = "prompt"
    action_payload: dict[str, Any] = {}
    enabled: bool = True
    metadata: dict[str, Any] = {}
    app: Optional[str] = None
    executor: str = "vps"
    job_key: Optional[str] = None
    description: Optional[str] = None
    max_runtime_s: int = 300


class ScheduleUpdate(BaseModel):
    name: Optional[str] = None
    cron_expr: Optional[str] = None
    timezone: Optional[str] = None
    action_type: Optional[str] = None
    action_payload: Optional[dict[str, Any]] = None
    enabled: Optional[bool] = None
    metadata: Optional[dict[str, Any]] = None
    app: Optional[str] = None
    executor: Optional[str] = None
    description: Optional[str] = None
    max_runtime_s: Optional[int] = None


def _check_schedule_fields(action_type: Optional[str], executor: Optional[str], app: Optional[str], max_runtime_s: Optional[int]) -> None:
    if action_type is not None and action_type not in CRON_ACTIONS:
        raise HTTPException(400, f"action_type must be one of {CRON_ACTIONS}")
    if executor is not None and executor not in _planning.EXECUTORS:
        raise HTTPException(400, f"executor must be one of {_planning.EXECUTORS}")
    if app is not None and app not in _planning.APPS:
        raise HTTPException(400, f"app must be one of {_planning.APPS}")
    if max_runtime_s is not None and not 5 <= max_runtime_s <= 3600:
        raise HTTPException(400, "max_runtime_s must be 5-3600")
    if action_type and executor and action_type != "observed" and action_type not in _planning.UITVOERBAAR.get(executor, ()):
        raise HTTPException(400, f"action_type '{action_type}' cannot run on executor '{executor}'")


def _compute_next_run(cron_expr: str, tz_name: str = "UTC") -> str:
    """Next fire time for a 5-field cron expression, returned as a UTC ISO string.
    Raises ValueError on a bad expression so the caller can 400."""
    if not croniter.is_valid(cron_expr):
        raise ValueError(f"Invalid cron expression: {cron_expr!r}")
    tz = None
    if ZoneInfo is not None and tz_name and tz_name != "UTC":
        try:
            tz = ZoneInfo(tz_name)
        except Exception:
            tz = None
    base = datetime.now(tz) if tz else datetime.now(timezone.utc)
    nxt = croniter(cron_expr, base).get_next(datetime)
    if nxt.tzinfo is None:
        nxt = nxt.replace(tzinfo=tz or timezone.utc)
    return nxt.astimezone(timezone.utc).isoformat()


# ── Website Review Desk: de eigen bronworker (review_desk_bron.py) ──────────────────────────────────────
# Draait op de bestaande scheduler (core_schedules, action_type "review_desk", executor 'mac': de sleutels staan in
# de kluis op de Mac, niet op de VPS). Lege controles kosten geen AI; zie de docstring van de module.

def _review_desk_opslag(http):
    import review_desk_bron as rd
    url, sleutel = os.environ.get("SUPABASE_URL", ""), os.environ.get("SUPABASE_SERVICE_ROLE", "")
    if not url or not sleutel:
        raise RuntimeError("review_desk: SUPABASE_URL / SUPABASE_SERVICE_ROLE ontbreken op deze host")
    return rd.SupabaseOpslag(url, sleutel, http)


def _review_desk_gratis_model(berichten: list[dict]) -> str:
    """Eén antwoord van een GRATIS aanbieder (Groq of de eigen modelbox); nooit OpenAI of Gemini."""
    import llm_cascade
    tekst, _wie = asyncio.run(llm_cascade.chat(berichten, max_tokens=500, timeout=90.0, alleen=("groq", "ollama")))
    return tekst


def _review_desk_run_sync(trigger: str) -> dict:
    import review_desk_bron as rd
    sleutels = rd.laad_sleutels()
    with httpx.Client(timeout=30) as http:
        opslag = _review_desk_opslag(http)
        concept = None
        if os.environ.get("REVIEW_DESK_CONCEPTEN") == "1" and not rd.ontbrekende_autorisatie(sleutels).get("gmail"):
            concept = rd.concept_fabriek(http, sleutels, _review_desk_gratis_model)
        uit = rd.run_bronrun(opslag, http, sleutels, trigger=trigger, concept_maker=concept)
    return {"status": uit["status"], "output": uit["output"]}


def _review_desk_limieten_sync() -> dict:
    import review_desk_bron as rd
    with httpx.Client(timeout=20) as http:
        opslag = _review_desk_opslag(http)
        rij = opslag.lees(rd.RAPPORT_SLEUTEL)
        staat_rij = opslag.lees(rd.STAAT_SLEUTEL, rij.user_id) if rij else None
        staat = staat_rij.value if staat_rij and isinstance(staat_rij.value, dict) else rd.lege_staat()
        if not staat_rij and rij:
            staat["proposals"] = rd._seed_uit_rapport(rij.value)
    return {**rd.acquisitie_ruimte(staat, datetime.now(timezone.utc)), "overname": rd.overname_status(staat)}


@app.get("/review-desk/limits", dependencies=[AUTH])
async def review_desk_limits():
    """De centrale acquisitieruimte (max 2 per Amsterdamse dag, 20 totaal, 08:00-20:00) voor elke uitvoerder."""
    try:
        return await asyncio.to_thread(_review_desk_limieten_sync)
    except Exception as exc:  # noqa: BLE001
        raise HTTPException(503, f"Review Desk limits unavailable: {exc.__class__.__name__}") from exc


@app.post("/review-desk/run", dependencies=[AUTH])
async def review_desk_run():
    """Eén handmatige bronrun. Telt niet mee voor de overname: alleen geplande runs doen dat."""
    return await asyncio.to_thread(_review_desk_run_sync, "manual")


async def _run_schedule_action(action_type: str, payload: dict) -> dict:
    """Execute one schedule's action. Returns {status, output}. Never raises —
    a failing job records last_status='fail' and keeps the scheduler alive."""
    payload = payload or {}
    try:
        if action_type == "exec":
            command = (payload.get("command") or "").strip()
            if not command:
                return {"status": "fail", "output": "exec: no command in payload"}
            timeout = min(max(int(payload.get("timeout") or 60), 1), 300)
            proc = await asyncio.create_subprocess_shell(
                command,
                stdout=asyncio.subprocess.PIPE,
                stderr=asyncio.subprocess.PIPE,
            )
            try:
                out_b, err_b = await asyncio.wait_for(proc.communicate(), timeout=timeout)
            except asyncio.TimeoutError:
                proc.kill(); await proc.wait()
                return {"status": "fail", "output": f"timed out after {timeout}s"}
            out = (out_b.decode(errors="replace") + err_b.decode(errors="replace")).strip()
            ok = proc.returncode == 0
            return {"status": "ok" if ok else "fail", "output": f"exit={proc.returncode}\n{out}"[:4000]}

        if action_type == "webhook":
            url = (payload.get("url") or "").strip()
            if not url:
                return {"status": "fail", "output": "webhook: no url in payload"}
            method = (payload.get("method") or "POST").upper()
            headers = payload.get("headers") or {}
            # Convenience: forward the shared CRON_SECRET to your own apps so a
            # webhook can hit AXE Companion / Trading OS cron endpoints that
            # expect it. Sent as `Authorization: Bearer <secret>` — the Vercel
            # Cron convention those apps use (CRON_SECRET). (Accepts the older
            # include_cron_key flag name too.)
            if (payload.get("include_cron_secret") or payload.get("include_cron_key")) and CRON_SECRET:
                headers = {**headers, "Authorization": f"Bearer {CRON_SECRET}"}
            body = payload.get("body")
            async with httpx.AsyncClient(timeout=30) as client:
                r = await client.request(method, url, json=body if body is not None else None, headers=headers)
            ok = r.status_code < 400
            return {"status": "ok" if ok else "fail", "output": f"{r.status_code} {r.text[:1000]}"}

        if action_type == "northsea":
            # De NorthSea Communication Engine, Deal & Operations en Discovery-sweep
            # draaien in de NorthSea-MCP op dezelfde box. De sleutels staan in de
            # omgeving van deze API (nooit in core_schedules). Verzenden alleen via
            # het bestaande approve+send-pad, nooit door auto_send_* om te zetten.
            def _zichtbaar(job_naam: str, antwoord: dict) -> None:
                try:
                    from northsea_crew_zichtbaar import schrijf_zichtbaar
                    schrijf_zichtbaar(sb(), job_naam, antwoord)
                except Exception:
                    pass

            job = (payload.get("job") or "engine_tick").strip()
            if job == "engine_tick":
                token = os.environ.get("NORTHSEA_ENGINE_TOKEN", "").strip()
                if not token:
                    return {"status": "fail", "output": "northsea: NORTHSEA_ENGINE_TOKEN not set on this host"}
                url = os.environ.get("NORTHSEA_ENGINE_URL", "http://127.0.0.1:8040/internal/engine/tick")
                params = {"dry_run": "1"} if payload.get("dry_run") else {}
                async with httpx.AsyncClient(timeout=260) as client:
                    r = await client.post(url, params=params, headers={"Authorization": f"Bearer {token}"})
                try:
                    data = r.json()
                except ValueError:
                    data = {"raw": r.text[:500]}
                if r.status_code == 504:
                    # Zijn eigen tijdbudget op (bv. een achterstand onderzoek na een storing).
                    # Wat klaar was is per stuk opgeslagen; de volgende run gaat verder.
                    # Geen fout: anders gaat een inhalende job na 5 keer in rust (10 okt).
                    return {"status": "skipped", "output": f"northsea {job}: hit its time budget; progress is saved and the next run continues"}
                if r.status_code == 409:
                    return {"status": "skipped", "output": "northsea engine: previous tick still running"}
                ok = r.status_code == 200 and not data.get("errors")
                samenvatting = {"summary": data.get("summary"), "errors": (data.get("errors") or [])[:10],
                                "sent": data.get("sent"), "notices": (data.get("notices") or [])[:8],
                                "http": r.status_code}
                if ok:
                    _zichtbaar(job, data)
                return {"status": "ok" if ok else "fail", "output": json.dumps(samenvatting, default=str)[:4000]}
            if job == "discovery_sweep":
                token = os.environ.get("NORTHSEA_DISCOVERY_TOKEN", "").strip()
                if not token:
                    return {"status": "fail", "output": "northsea: NORTHSEA_DISCOVERY_TOKEN not set on this host"}
                url = os.environ.get("NORTHSEA_DISCOVERY_URL", "http://127.0.0.1:8040/internal/discovery/sweep")
                params = {"dry_run": "1"} if payload.get("dry_run") else {}
                async with httpx.AsyncClient(timeout=130) as client:
                    r = await client.post(url, params=params, headers={"Authorization": f"Bearer {token}"})
                try:
                    data = r.json()
                except ValueError:
                    data = {"raw": r.text[:500]}
                if r.status_code == 504:
                    # Zijn eigen tijdbudget op (bv. een achterstand onderzoek na een storing).
                    # Wat klaar was is per stuk opgeslagen; de volgende run gaat verder.
                    # Geen fout: anders gaat een inhalende job na 5 keer in rust (10 okt).
                    return {"status": "skipped", "output": f"northsea {job}: hit its time budget; progress is saved and the next run continues"}
                if r.status_code == 409:
                    return {"status": "skipped", "output": "northsea discovery: previous sweep still running"}
                ok = r.status_code == 200 and not data.get("errors")
                samenvatting = {"created": data.get("created"), "considered_pairs": data.get("considered_pairs"),
                               "errors": (data.get("errors") or [])[:10],
                               "notices": (data.get("notices") or [])[:8], "http": r.status_code}
                if ok:
                    _zichtbaar(job, data)
                return {"status": "ok" if ok else "fail", "output": json.dumps(samenvatting, default=str)[:4000]}
            if job == "operations_sweep":
                # Zelfde engine-token. Crews doen jacht/kwalificatie/benadering;
                # een ja gaat naar Luka of de Desk Manager. auto_send_* blijft.
                token = os.environ.get("NORTHSEA_ENGINE_TOKEN", "").strip()
                if not token:
                    return {"status": "fail", "output": "northsea: NORTHSEA_ENGINE_TOKEN not set on this host"}
                url = os.environ.get("NORTHSEA_OPERATIONS_URL", "http://127.0.0.1:8040/internal/operations/sweep")
                params = {"dry_run": "1"} if payload.get("dry_run") else {}
                async with httpx.AsyncClient(timeout=240) as client:
                    r = await client.post(url, params=params, headers={"Authorization": f"Bearer {token}"})
                try:
                    data = r.json()
                except ValueError:
                    data = {"raw": r.text[:500]}
                if r.status_code == 504:
                    # Zijn eigen tijdbudget op (bv. een achterstand onderzoek na een storing).
                    # Wat klaar was is per stuk opgeslagen; de volgende run gaat verder.
                    # Geen fout: anders gaat een inhalende job na 5 keer in rust (10 okt).
                    return {"status": "skipped", "output": f"northsea {job}: hit its time budget; progress is saved and the next run continues"}
                if r.status_code == 409:
                    return {"status": "skipped", "output": "northsea operations: previous sweep still running"}
                ok = r.status_code == 200 and data.get("status") not in ("error", "failed")
                samenvatting = {"status": data.get("status"), "selected": data.get("selected"),
                                "results": (data.get("results") or [])[:12], "sent": data.get("sent", 0),
                                "approved": data.get("approved", 0),
                                "notices": (data.get("notices") or [])[:8], "http": r.status_code}
                if ok:
                    _zichtbaar(job, data)
                return {"status": "ok" if ok else "fail", "output": json.dumps(samenvatting, default=str)[:4000]}
            return {"status": "fail", "output": f"northsea: unknown job {job!r}"}

        if action_type == "review_desk":
            return await asyncio.to_thread(_review_desk_run_sync, "scheduled")

        if action_type == "dax":
            # De DAX-wacht: elke bot always-on, gemeten (heartbeat), met zijn vaste missie of
            # een eerlijke blokkade. Geen LLM in deze ronde. Zie dax_wacht.py.
            import dax_wacht
            uit = await asyncio.to_thread(dax_wacht.ronde, sb)
            return {"status": dax_wacht.ronde_status(uit), "output": json.dumps(uit, default=str)[:4000]}

        if action_type == "staande":
            # 24/7-loops voor agents zonder DAX (Wingman/Memory/Task/Cron/…).
            # Alleen meten en rapporteren: geen mail, geen orders, geen geld.
            import staande_diensten
            agent = str((payload or {}).get("agent") or "").strip()
            uit = await asyncio.to_thread(staande_diensten.voer_uit, agent, sb())
            return {"status": uit.get("status", "fail"), "output": str(uit.get("output") or "")[:4000]}

        if action_type in ("crew", "prompt"):
            task = (payload.get("task") or payload.get("prompt") or "").strip()
            if not task:
                return {"status": "fail", "output": f"{action_type}: no task/prompt in payload"}
            loop = asyncio.get_event_loop()
            res = await loop.run_in_executor(
                None, lambda: run_crew(task, payload.get("context"), None, payload.get("specialists"))
            )
            status = res.get("status", "ok") if isinstance(res, dict) else "ok"
            output = str(res.get("result") if isinstance(res, dict) else res)[:4000]
            return {"status": "ok" if status not in ("fail", "error") else "fail", "output": output}

        return {"status": "fail", "output": f"unknown action_type: {action_type}"}
    except Exception as e:  # noqa: BLE001 — a bad job must not kill the tick loop
        return {"status": "fail", "output": str(e)[:2000]}


def _notify_if_requested(schedule_name: str, payload: dict, result: dict) -> None:
    """A schedule's payload can carry `"notify": true` to surface its result
    as a real in-app notification (core_notifications), not just a value
    sitting in core_schedules.last_result that nobody looks at. This is the
    generic wingman hook — the Daily Briefing schedule uses it, but so can
    any future notify-worthy schedule without new backend code."""
    if not payload.get("notify"):
        return
    try:
        # core_notifications columns are id/recipient/type/message/read/created_at
        # only — no title or source. This previously inserted both, which
        # Postgres rejected on every single call (silently swallowed by the
        # except below), so notify:true schedules have never actually written
        # a row since this was built. Fold the schedule name into the message
        # instead of a separate title column.
        sb().table("core_notifications").insert({
            "type": "success" if result["status"] == "ok" else "error",
            "message": f"{schedule_name}: {result['output'][:1900]}",
        }).execute()
    except Exception as e:  # noqa: BLE001 — a notify failure must not fail the run
        log.warning(f"notify insert failed: {e}")


@app.get("/cron/schedules", dependencies=[AUTH])
async def cron_list_schedules():
    data = sb().table("core_schedules").select("*").order("created_at", desc=True).limit(200).execute()
    return {"schedules": data.data or []}


@app.post("/cron/schedules", dependencies=[AUTH])
async def cron_create_schedule(body: ScheduleBody, request: Request):
    app_id = body.app or (body.metadata or {}).get("app") or "axe_core"
    _check_schedule_fields(body.action_type, body.executor, app_id, body.max_runtime_s)
    try:
        next_run = _compute_next_run(body.cron_expr, body.timezone) if body.enabled else None
    except ValueError as e:
        raise HTTPException(400, str(e))
    row = {
        "name": body.name,
        "cron_expr": body.cron_expr,
        "timezone": body.timezone,
        "action_type": body.action_type,
        "action_payload": body.action_payload,
        "enabled": body.enabled,
        "next_run_at": next_run,
        "metadata": {**(body.metadata or {}), "app": app_id},
        "app": app_id,
        "executor": body.executor,
        "job_key": body.job_key,
        "description": body.description,
        "max_runtime_s": body.max_runtime_s,
    }
    res = sb().table("core_schedules").insert(row).execute()
    await audit("schedule_create", "cron", {"name": body.name, "cron": body.cron_expr}, request.client.host if request.client else "")
    return {"schedule": (res.data or [None])[0]}


@app.put("/cron/schedules/{schedule_id}", dependencies=[AUTH])
async def cron_update_schedule(schedule_id: str, body: ScheduleUpdate):
    patch: dict[str, Any] = {}
    for field in ("name", "cron_expr", "timezone", "action_type", "action_payload", "enabled", "metadata",
                  "app", "executor", "description", "max_runtime_s"):
        val = getattr(body, field)
        if val is not None:
            patch[field] = val
    if not patch:
        raise HTTPException(400, "nothing to update")
    if "metadata" in patch and "app" not in patch and isinstance(patch["metadata"], dict) and patch["metadata"].get("app") in _planning.APPS:
        patch["app"] = patch["metadata"]["app"]
    if any(k in patch for k in ("action_type", "executor")):
        huidig = sb().table("core_schedules").select("action_type, executor").eq("id", schedule_id).single().execute().data or {}
        _check_schedule_fields(patch.get("action_type", huidig.get("action_type")), patch.get("executor", huidig.get("executor")),
                               patch.get("app"), patch.get("max_runtime_s"))
    else:
        _check_schedule_fields(None, None, patch.get("app"), patch.get("max_runtime_s"))
    if "enabled" in patch and patch["enabled"]:
        patch["consecutive_failures"] = 0
    # Recompute next_run_at when the schedule or its enabled state changes.
    if "cron_expr" in patch or "timezone" in patch or "enabled" in patch:
        cur = sb().table("core_schedules").select("cron_expr, timezone, enabled").eq("id", schedule_id).single().execute()
        base = cur.data or {}
        enabled = patch.get("enabled", base.get("enabled", True))
        if enabled:
            try:
                patch["next_run_at"] = _compute_next_run(
                    patch.get("cron_expr", base.get("cron_expr")),
                    patch.get("timezone", base.get("timezone") or "UTC"),
                )
            except ValueError as e:
                raise HTTPException(400, str(e))
        else:
            patch["next_run_at"] = None
    res = sb().table("core_schedules").update(patch).eq("id", schedule_id).execute()
    return {"schedule": (res.data or [None])[0]}


@app.delete("/cron/schedules/{schedule_id}", dependencies=[AUTH])
async def cron_delete_schedule(schedule_id: str):
    sb().table("core_schedules").delete().eq("id", schedule_id).execute()
    return {"deleted": True}


@app.post("/cron/schedules/{schedule_id}/run", dependencies=[AUTH])
async def cron_run_now(schedule_id: str):
    """Manually fire a schedule right now (does not change its next_run_at)."""
    cur = sb().table("core_schedules").select("*").eq("id", schedule_id).single().execute()
    if not cur.data:
        raise HTTPException(404, "schedule not found")
    s = cur.data
    if s.get("action_type") == "observed":
        raise HTTPException(400, "observed jobs run elsewhere and cannot be fired from here")
    executor = s.get("executor") or "vps"
    if executor != _deze_uitvoerder():
        raise HTTPException(409, f"this job runs on '{executor}', not on this host ('{_deze_uitvoerder()}')")
    uit = await _uitvoerder(executor).voer_uit(s, trigger="manual")
    rij = sb().table("core_schedules").select("last_status, last_result").eq("id", schedule_id).single().execute().data or {}
    return {"result": {"status": rij.get("last_status") or uit.get("status"), "output": rij.get("last_result") or ""}, "run": uit}


def _deze_uitvoerder() -> str:
    """'mac' op de agent-host (AXE_MAC_EXECUTOR=1), anders 'vps'."""
    return "mac" if os.environ.get("AXE_MAC_EXECUTOR", "").strip() == "1" else "vps"


def _meld_run(naam: str, payload: dict, resultaat: dict) -> None:
    _notify_if_requested(naam, payload, {"status": resultaat["status"], "output": resultaat.get("output") or ""})
    # Eén melding bij het ingaan van de rust, niet bij elke volgende mislukte poging.
    if resultaat.get("uitgezet"):
        try:
            sb().table("core_notifications").insert({
                "type": "error",
                "message": f"{naam}: {_planning.MAX_FAILS} mislukte runs op rij — in rust, probeert het straks zelf opnieuw (wacht oplopend tot 6 u). Laatste fout: {(resultaat.get('output') or '')[:1500]}",
            }).execute()
        except Exception as e:  # noqa: BLE001
            log.warning(f"disable notify failed: {e}")


async def _mac_actie(soort: str, payload: dict) -> dict:
    if soort == "planner":
        if _planner is None:
            return {"status": "fail", "output": "planner niet ingeladen op deze host"}
        uit = await asyncio.to_thread(_planner.ronde)
        # Een ronde waarin een agent faalde of geen motor had, is geen groene run.
        status = "fail" if uit.get("fouten") else ("skipped" if uit.get("overgeslagen") else "ok")
        return {"status": status, "output": json.dumps(uit, default=str)[:4000]}
    return await _run_schedule_action(soort, payload)


def _uitvoerder(executor: str) -> "_planning.Uitvoerder":
    import socket as _socket
    actie = _mac_actie if executor == "mac" else _run_schedule_action
    return _planning.Uitvoerder(sb, executor, f"{executor}:{_socket.gethostname()}:{os.getpid()}", actie, meld=_meld_run)


# ── Grootboek en agenda: alle jobs en taken van alle apps op één plek ────────

@app.get("/ledger", dependencies=[AUTH])
async def ledger(app_id: Optional[str] = None, source: Optional[str] = None, hours: int = 168, limit: int = 500):
    if app_id is not None and app_id not in _planning.APPS:
        raise HTTPException(400, f"app_id must be one of {_planning.APPS}")
    if source is not None and source not in ("schedule", "planner", "launchd", "northsea", "manual", "pg_cron", "task"):
        raise HTTPException(400, "invalid source")
    since = datetime.now(timezone.utc) - timedelta(hours=max(1, min(hours, 24 * 90)))
    rows = sb().rpc("core_ledger", {"p_since": since.isoformat(), "p_app": app_id, "p_source": source,
                                    "p_limit": max(1, min(limit, 2000))}).execute().data or []
    return {"entries": rows, "since": since.isoformat(), "apps": list(_planning.APPS)}


@app.get("/ledger/overview", dependencies=[AUTH])
async def ledger_overview(app_id: Optional[str] = None, source: Optional[str] = None, hours: int = 168,
                          limit: int = 500, fails_only: bool = False):
    """Grootboek dat klopt (23 nov): tellers over het hele venster + de regels die ertoe doen.

    /ledger kapt op 2000 regels en de minuut-crons vullen die in ~16 uur. Hier komen de
    tellers uit core_ledger_stand (alles, per app/bron/status) en de regels uit
    core_ledger_belangrijk (zonder gelukte routine-crons; optioneel alleen mislukte)."""
    if app_id is not None and app_id not in _planning.APPS:
        raise HTTPException(400, f"app_id must be one of {_planning.APPS}")
    if source is not None and source not in ("schedule", "planner", "launchd", "northsea", "manual", "pg_cron", "task"):
        raise HTTPException(400, "invalid source")
    since = datetime.now(timezone.utc) - timedelta(hours=max(1, min(hours, 24 * 90)))

    def lees():
        stand = sb().rpc("core_ledger_stand", {"p_since": since.isoformat(), "p_source": source}).execute().data or []
        rijen = sb().rpc("core_ledger_belangrijk", {"p_since": since.isoformat(), "p_app": app_id, "p_source": source,
                                                    "p_limit": max(1, min(limit, 2000)), "p_alleen_fout": bool(fails_only)}).execute().data or []
        return stand, rijen

    stand, rijen = await asyncio.to_thread(lees)
    return {"entries": rijen, "totals": stand, "since": since.isoformat(), "apps": list(_planning.APPS)}


@app.get("/calendar/jobs", dependencies=[AUTH])
async def calendar_jobs(van: Optional[str] = None, tot: Optional[str] = None, app_id: Optional[str] = None, tz: str = "Europe/Amsterdam"):
    try:
        start = datetime.fromisoformat(van.replace("Z", "+00:00")) if van else datetime.now(timezone.utc) - timedelta(days=1)
        einde = datetime.fromisoformat(tot.replace("Z", "+00:00")) if tot else start + timedelta(days=8)
    except ValueError:
        raise HTTPException(400, "van/tot must be ISO timestamps")
    if einde - start > timedelta(days=45):
        raise HTTPException(400, "window max 45 days")
    schedules = sb().table("core_schedules").select("*").limit(500).execute().data or []
    pg = sb().rpc("core_pg_cron_jobs", {}).execute().data or []
    items = _planning.agenda(schedules, pg, start, einde, tz)
    if app_id:
        items = [i for i in items if i["app"] == app_id]
    jobs = [{"job_key": s.get("job_key") or f"schedule:{s['id']}", "id": s["id"], "bron": "schedule", "naam": s.get("name"),
             "app": _planning.app_of(s.get("app")), "executor": s.get("executor"), "soort": s.get("action_type"), "cron": s.get("cron_expr"),
             "timezone": s.get("timezone"), "enabled": s.get("enabled"), "next_run_at": s.get("next_run_at"), "last_run_at": s.get("last_run_at"),
             "last_status": s.get("last_status"), "consecutive_failures": s.get("consecutive_failures"), "description": s.get("description")}
            for s in schedules]
    jobs += [{"job_key": f"pg_cron:{j['jobname']}", "id": None, "bron": "pg_cron", "naam": j["jobname"], "app": j["app"], "executor": "supabase",
              "soort": "pg_cron", "cron": j["schedule"], "timezone": "UTC", "enabled": j["active"],
              "next_run_at": _planning.volgende(j["schedule"]).isoformat() if j["active"] and _planning.geldig(j["schedule"]) else None,
              "last_run_at": None, "last_status": None, "consecutive_failures": None, "description": None} for j in pg]
    if app_id:
        jobs = [j for j in jobs if j["app"] == app_id]
    return {"items": items, "jobs": jobs, "van": start.isoformat(), "tot": einde.isoformat()}


@app.post("/ledger/report", dependencies=[AUTH])
async def ledger_report(body: dict = Body(...)):
    """Een run die elders draaide (launchd op de Mac, de planner-lus) in het grootboek zetten."""
    try:
        rij = _planning.rapport_rij(body, datetime.now(timezone.utc))
    except ValueError as e:
        raise HTTPException(400, str(e))
    s = (sb().table("core_schedules").select("*").eq("job_key", rij["job_key"]).limit(1).execute().data or [None])[0]
    if s:
        rij["schedule_id"] = s["id"]
        rij["app"] = _planning.app_of(s.get("app"))
    try:
        ins = sb().table("core_job_runs").insert(rij).execute()
    except Exception as e:  # noqa: BLE001
        if "23505" in str(e) or "duplicate key" in str(e):
            return {"recorded": False, "duplicate": True}
        raise
    if s and rij["status"] != "running":
        teller, uit = _planning.na_run(rij["status"], int(s.get("consecutive_failures") or 0))
        patch = {"last_run_at": rij["finished_at"] or rij["started_at"], "last_status": rij["status"],
                 "last_result": (rij.get("output") or rij.get("error") or "")[:4000], "consecutive_failures": teller}
        try:
            patch["next_run_at"] = _planning.volgende(s["cron_expr"], s.get("timezone") or "UTC").isoformat()
        except ValueError:
            pass
        sb().table("core_schedules").update(patch).eq("id", s["id"]).execute()
        if uit:
            _meld_run(s.get("name") or rij["job_name"], {}, {"status": rij["status"], "output": rij.get("error") or "", "uitgezet": False})
    return {"recorded": True, "run": (ins.data or [None])[0]}


# ══════════════════════════════════════════════════════════════════════════════
# ALWAYS-AWAKE BACKGROUND JOBS — server-side port of conversationReviewService.ts
# (client-side, Tauri-app-open-gated). Checked every /cron/tick (already
# ticking every minute via the VPS crontab independent of the app — see
# LOCAL_DEV.md), so self-review now runs on a day the app is never opened,
# closing the single biggest gap in "AXE is awake even when you're not
# looking at it". The client version still exists for on-demand / Settings-
# panel runs; this is additive, not a replacement.
#
# Memory decay does NOT need a Python port: a Postgres-native
# run_memory_decay_pass() already exists (SECURITY DEFINER function,
# functionally identical to memoryDecayService.ts) and is scheduled directly
# via pg_cron ('axe-memory-decay-weekly', Sundays 03:00 UTC) — see
# cron.job in Supabase. That runs inside Postgres itself, independent of
# even the VPS being up, which is strictly more "always awake" than an HTTP
# round-trip from here would be. Duplicating it here would just mean two
# systems decaying the same rows.
# ══════════════════════════════════════════════════════════════════════════════


def _claim_job_run(job_name: str, run_key: str) -> bool:
    """Atomic claim via the (job_name, run_key) primary key — a real mutual
    exclusion regardless of which uvicorn worker/connection gets there first,
    unlike a read-then-write "does a marker exist" check (which has a race
    window a ~90s job easily falls into when cron ticks every 60s)."""
    try:
        sb().table("core_background_job_runs").insert(
            {"job_name": job_name, "run_key": run_key}
        ).execute()
        return True
    except Exception:
        return False  # primary key conflict = another worker already claimed it


_REVIEW_SYSTEM_PROMPT = (
    "You are AXE's self-review process. You will be shown one real exchange — "
    "the user's actual message and AXE's actual reply. Score it honestly, without flattery:\n"
    '{"clarity": 1-5, "correctness": 1-5, "proactiveness": 1-5, "flagged": true|false, '
    '"notes": "one sentence, only when flagged, describing what a better reply would have done differently"}\n'
    "Flag it (flagged: true) if ANY score is 3 or lower. Respond ONLY with the JSON object, "
    "no markdown fences, no other text."
)


async def _score_exchange(user_text: str, axe_text: str) -> Optional[dict]:
    """Local Ollama does the scoring — a real scorer with no dependency on the
    user's own cloud provider keys (which only ever live in the app, not on
    the VPS)."""
    try:
        async with httpx.AsyncClient(timeout=60) as client:
            r = await client.post(
                "http://127.0.0.1:11434/api/chat",
                json={
                    "model": "hermes3:8b",
                    "messages": [
                        {"role": "system", "content": _REVIEW_SYSTEM_PROMPT},
                        {"role": "user", "content": f"User message:\n{user_text}\n\nAXE's reply:\n{axe_text}"},
                    ],
                    "stream": False,
                    "format": "json",
                },
            )
        if r.is_error:
            return None
        raw = (r.json().get("message") or {}).get("content", "").strip()
        if raw.startswith("```"):
            raw = raw.strip("`")
            if raw.lower().startswith("json"):
                raw = raw[4:]
        parsed = json.loads(raw)
        if all(isinstance(parsed.get(k), (int, float)) for k in ("clarity", "correctness", "proactiveness")):
            return parsed
    except Exception:
        pass
    return None


async def run_conversation_review(limit: int = 6) -> dict:
    """Same algorithm as conversationReviewService.ts's runConversationReview()."""
    reviewed = 0
    flagged = 0
    try:
        rows = (
            sb().table("messages")
            .select("conversation_id,role,content,created_at")
            .order("created_at", desc=True)
            .limit(300)
            .execute()
        ).data or []
    except Exception as e:
        logging.warning(f"[conversation_review] load failed: {e}")
        return {"reviewed": 0, "flagged": 0}

    by_conv: dict[str, list[dict]] = {}
    for r in rows:
        by_conv.setdefault(r["conversation_id"], []).append(r)

    exchanges = []
    for conv_id, msgs in by_conv.items():
        chrono = list(reversed(msgs))
        for i in range(len(chrono) - 1):
            if chrono[i]["role"] == "user" and chrono[i + 1]["role"] == "assistant":
                exchanges.append({
                    "conversation_id": conv_id,
                    "user_text": (chrono[i]["content"] or "")[:1500],
                    "axe_text": (chrono[i + 1]["content"] or "")[:1500],
                    "created_at": chrono[i + 1]["created_at"],
                })
    exchanges.sort(key=lambda e: e["created_at"], reverse=True)
    exchanges = exchanges[:limit]

    for ex in exchanges:
        review = await _score_exchange(ex["user_text"], ex["axe_text"])
        if not review:
            continue
        reviewed += 1
        try:
            sb().table("core_conversation_reviews").insert({
                "conversation_id": ex["conversation_id"],
                "user_excerpt": ex["user_text"][:500],
                "axe_excerpt": ex["axe_text"][:500],
                "clarity_score": review["clarity"],
                "correctness_score": review["correctness"],
                "proactiveness_score": review["proactiveness"],
                "flagged": bool(review.get("flagged")),
                "notes": review.get("notes"),
            }).execute()
        except Exception as e:
            logging.warning(f"[conversation_review] insert failed: {e}")
            continue

        if review.get("flagged"):
            flagged += 1
            try:
                at = datetime.now(timezone.utc).isoformat()
                body = "\n".join([
                    f"## Self-review flagged a reply (clarity {review['clarity']}, "
                    f"correctness {review['correctness']}, proactiveness {review['proactiveness']})",
                    "",
                    f"**When:** {at}",
                    "**Outcome:** failed",
                    "**Category:** conversation_quality",
                    "",
                    "### What happened",
                    f'User asked: "{ex["user_text"][:300]}"\nAXE replied: "{ex["axe_text"][:300]}"',
                    "",
                    "### Lesson",
                    review.get("notes") or "Below AXE's own bar on at least one axis.",
                    "",
                    "[[Reflections]]",
                ])
                sb().table("core_obsidian_notes").insert({
                    "path": f"AXE/Reflections/self-review-flagged-{int(datetime.now(timezone.utc).timestamp())}.md",
                    "title": "Reflection: Self-review flagged a reply",
                    "content": body,
                    "tags": ["reflection", "failed", "conversation_quality"],
                    "wikilinks": ["Reflections"],
                    "source": "reflection",
                    "metadata": {"outcome": "failed", "category": "conversation_quality", "at": at},
                    "updated_at": at,
                }).execute()
            except Exception as e:
                logging.warning(f"[conversation_review] reflection write failed: {e}")
    return {"reviewed": reviewed, "flagged": flagged}


async def _nightly_review_due() -> bool:
    try:
        today = datetime.now(timezone.utc).date().isoformat()
        rows = (
            sb().table("core_conversation_reviews")
            .select("created_at")
            .gte("created_at", f"{today}T00:00:00+00:00")
            .limit(1)
            .execute()
        ).data
        return not rows
    except Exception as e:
        logging.warning(f"[conversation_review] due-check failed, skipping this tick: {e}")
        return False


async def run_self_heal_check() -> dict:
    """Re-runs the same reachability check /status/vps-agents does, but
    diffs it against the last check and only writes an Obsidian note when
    something FLIPS from reachable to unreachable — a service that was
    already known-broken doesn't spam a new note every hour. This is the
    "AXE would have caught the Gemini key revocation / Groq outage itself"
    piece: previously this only surfaced if you happened to open Settings.
    Scoped to VPS-hosted services on purpose — the cloud provider keys
    (Gemini/OpenAI/Anthropic/...) only ever live in the app's localStorage,
    never sent to or stored on the VPS, so those can't be checked from here
    without a much bigger (and worse) trust trade-off; the app itself now
    does the equivalent check client-side for those."""
    current = await _check_vps_services()
    try:
        prev_rows = (
            sb().table("core_obsidian_notes")
            .select("metadata")
            .eq("path", "AXE/System/self-heal-last-check.md")
            .limit(1)
            .execute()
        ).data
        prev = (prev_rows[0]["metadata"] if prev_rows else {}) or {}
    except Exception as e:
        logging.warning(f"[self_heal] could not load previous check: {e}")
        prev = {}

    newly_broken = [
        name for name, status in current.items()
        if status.get("configured") and not status.get("reachable")
        and (prev.get(name) or {}).get("reachable") is True
    ]
    recovered = [
        name for name, status in current.items()
        if status.get("reachable")
        and (prev.get(name) or {}).get("reachable") is False
    ]

    def _status_line(name: str, s: dict) -> str:
        if s.get("reachable"):
            return f"- **{name}**: ✅ reachable"
        err = s.get("error")
        return f"- **{name}**: ❌ unreachable" + (f" — {err}" if err else "")

    at = datetime.now(timezone.utc).isoformat()
    try:
        sb().table("core_obsidian_notes").upsert({
            "path": "AXE/System/self-heal-last-check.md",
            "title": "Self-heal — last VPS service check",
            "content": "\n".join([
                "## VPS service health (self-heal check)",
                f"**At:** {at}",
                "",
                *(_status_line(name, s) for name, s in current.items()),
            ]),
            "tags": ["system", "self-heal"],
            "source": "system",
            "metadata": current,
            "updated_at": at,
        }, on_conflict="path").execute()
    except Exception as e:
        logging.warning(f"[self_heal] status note write failed: {e}")

    if newly_broken:
        try:
            sb().table("core_obsidian_notes").insert({
                "path": f"AXE/Reflections/self-heal-alert-{int(datetime.now(timezone.utc).timestamp())}.md",
                "title": f"Self-heal alert: {', '.join(newly_broken)} went down",
                "content": "\n".join([
                    f"## Service(s) that stopped responding: {', '.join(newly_broken)}",
                    "",
                    f"**When:** {at}",
                    "**Outcome:** failed",
                    "**Category:** self_heal",
                    "",
                    "### What happened",
                    *(f"- **{name}**: {current[name].get('error', 'no longer reachable')}" for name in newly_broken),
                    "",
                    "### Lesson",
                    "This was working on the previous hourly check and isn't now — surface it to Luka rather than silently retrying, he needs to know a service he's relying on just broke.",
                    "",
                    "[[Reflections]]",
                ]),
                "tags": ["reflection", "failed", "self_heal"],
                "source": "reflection",
                "metadata": {"outcome": "failed", "category": "self_heal", "newly_broken": newly_broken, "at": at},
                "updated_at": at,
            }).execute()
        except Exception as e:
            logging.warning(f"[self_heal] alert write failed: {e}")

    return {"newly_broken": newly_broken, "recovered": recovered}


async def _ingest_unusual_whales() -> dict:
    """Vult intel_unusual_options en intel_market_tide.

    De desk-lanen van AXE Core lezen deze tabellen; de app die ze vulde draait
    niet meer, en ze stonden 12,5 dagen stil. Deze job zet de eigenaar van de
    data gelijk aan de app die hem nodig heeft.

    Fouten worden gelogd en niet doorgegooid: dit hangt aan /cron/tick, en een
    ingest die de tick laat falen zou de zelfherstelcheck en de nachtelijke
    review meenemen. Geen data is een gemis; een dode tick is een storing.
    """
    key = os.environ.get("UNUSUAL_WHALES_API_KEY", "")
    if not key:
        return {"skipped": "UNUSUAL_WHALES_API_KEY not set"}

    headers = {"Authorization": f"Bearer {key}", "Accept": "application/json"}
    now = datetime.now(timezone.utc).isoformat()
    wrote = {"options": 0, "tide": 0}

    async with httpx.AsyncClient(timeout=25) as client:
        try:
            r = await client.get(
                "https://api.unusualwhales.com/api/option-trades/flow-alerts",
                headers=headers, params={"limit": 50},
            )
            if not r.is_error:
                rows = []
                for a in (r.json().get("data") or []):
                    sym = a.get("ticker") or a.get("underlying_symbol") or a.get("symbol")
                    if not sym:
                        continue
                    # intel_unusual_options has CHECK (side IN ('CALL','PUT'));
                    # Unusual Whales sends "call"/"put" lowercase. One rejected
                    # row fails the whole insert, so an unknown kind is skipped
                    # rather than allowed to take the other forty-nine with it.
                    side = str(a.get("type") or a.get("side") or "").upper()
                    if side not in ("CALL", "PUT"):
                        continue
                    rows.append({
                        "symbol": sym,
                        "strike": a.get("strike"),
                        "expiry": a.get("expiry"),
                        "volume": a.get("volume"),
                        "open_interest": a.get("open_interest"),
                        "side": side,
                        "premium": a.get("total_premium") or a.get("premium"),
                        "is_sweep": bool(a.get("has_sweep") or a.get("is_sweep")),
                        "rule": (a.get("alert_rule") or a.get("rule")),
                        "snapshot_time": a.get("created_at") or now,
                    })
                if rows:
                    sb().table("intel_unusual_options").insert(rows).execute()
                    wrote["options"] = len(rows)
        except Exception as e:
            logging.warning(f"[intel_ingest] flow-alerts failed: {e}")

        try:
            r = await client.get(
                "https://api.unusualwhales.com/api/market/market-tide", headers=headers
            )
            if not r.is_error:
                data = r.json().get("data") or []
                latest = data[-1] if data else None
                if latest:
                    call_p = float(latest.get("net_call_premium") or 0)
                    put_p = float(latest.get("net_put_premium") or 0)
                    ratio = (call_p / put_p) if put_p else None
                    sb().table("intel_market_tide").insert({
                        "net_call_premium": call_p,
                        "net_put_premium": put_p,
                        "call_put_ratio": ratio,
                        "bias": "bullish" if call_p > put_p else "bearish" if put_p > call_p else "neutral",
                        "snapshot_time": latest.get("timestamp") or now,
                    }).execute()
                    wrote["tide"] = 1
        except Exception as e:
            logging.warning(f"[intel_ingest] market-tide failed: {e}")

    return wrote


async def run_always_awake_jobs() -> None:
    """Called from every /cron/tick. The due-check is one cheap indexed
    query; the heavy pass only runs when actually due AND this tick wins the
    atomic claim, so ticking this every minute is fine — including with
    multiple uvicorn workers. (Memory decay isn't here — see the module
    docstring above; it's pg_cron's job, not this process's.)"""
    today = datetime.now(timezone.utc).date().isoformat()
    this_hour = datetime.now(timezone.utc).strftime("%Y-%m-%dT%H")
    try:
        if _claim_job_run("self_heal_check", this_hour):
            await run_self_heal_check()
    except Exception as e:
        logging.warning(f"[always_awake] self-heal check failed: {e}")
    try:
        quarter = datetime.now(timezone.utc).strftime("%Y-%m-%dT%H:") + str(datetime.now(timezone.utc).minute // 15)
        if _claim_job_run("intel_ingest", quarter):
            await _ingest_unusual_whales()
    except Exception as e:
        logging.warning(f"[always_awake] intel ingest failed: {e}")
    # NorthSea-mail: eens per NORTHSEA_MAILWACHTER_INTERVAL_MIN (standaard 5).
    # Elke tik (6 nov) hamerde de zeven inbound-tabellen; 10 nov lag Commodities.
    # Vijf minuten, niet vijftien: een getekende NCNDA hoort snel op het slotscherm.
    try:
        import northsea_mailwachter
        nu = datetime.now(timezone.utc)
        if northsea_mailwachter.mag_ronde(_claim_job_run, nu):
            await asyncio.wait_for(northsea_mailwachter.ronde(sb(), _claim_job_run, nu), timeout=25)
    except Exception as e:
        logging.warning(f"[always_awake] northsea mail failed: {e}")
    try:
        if await _nightly_review_due() and _claim_job_run("conversation_review", today):
            await run_conversation_review(6)
    except Exception as e:
        logging.warning(f"[always_awake] nightly review failed: {e}")


@app.post("/cron/tick")
async def cron_tick(
    x_cron_secret: str = Header(default=""),
    x_cron_key: str = Header(default=""),
):
    """Run all due schedules. Called every minute by the VPS crontab with the
    CRON_SECRET. Secured by that shared secret, NOT the bearer key, so the
    crontab line doesn't need the full API key. Accepts X-Cron-Secret (new) or
    X-Cron-Key (legacy)."""
    provided = x_cron_secret or x_cron_key
    if not CRON_SECRET or provided != CRON_SECRET:
        raise HTTPException(401, "Invalid cron secret")
    try:
        import gezondheid
        gezondheid.tick_ontvangen()
    except ImportError:
        pass
    now = datetime.now(timezone.utc)

    # Whole body guarded: this used to have no try/except at all. The
    # postgrest_client_timeout fix on sb() bounds any single call to 15s, but
    # a tick can make many calls (one select + up to 2 per due schedule), so a
    # sustained Supabase-side outage could still chain several bounded
    # timeouts into one very slow tick. The crontab fires every 60s
    # regardless of whether the previous tick finished; a run that reliably
    # takes longer than that has the same worker-exhaustion effect as the
    # unbounded version did, just slower to arrive. Failing the whole tick
    # fast and loud on the first error is safer than limping through the
    # remaining schedules on a backend that has already shown it is down.
    try:
        # Claim met lease (planning.py): een job die langer dan een minuut duurt start
        # niet nog eens, en elke run staat in core_job_runs.
        try:
            import staande_diensten
            staande_diensten.zorg_voor_roosters(sb())
        except Exception as staande_err:
            print(f"[cron_tick] standing schedules: {staande_err}", flush=True)
        ran = await _uitvoerder("vps").tick()
        for r in ran:
            if r.get("status") == "skipped":
                continue
            # Run-logs blijven in core_job_runs, niet in global_memory. Elke
            # tik een agent_run:cron:* rij was hoe Neural 9k cron-herinneringen
            # kreeg zonder dat er iets geleerd werd.
            try:
                # Gives cron a real learning-loop episode, same table and shape
                # as openEpisode()/closeEpisode() in agentFeedbackService.ts
                # (agent_learning_episodes). Open+close happen back-to-back
                # here because the whole tick — and so the run's outcome — has
                # already completed by the time we get here; CrewAI.tsx's
                # wingman wiring does the same open-then-immediately-close for
                # a synchronous result. No memoryIds/memoryKeys: this loop
                # never retrieves memory before firing a schedule, so there is
                # nothing to reinforce — same reasoning as wingman's episodes.
                verdict = "good" if r["status"] == "ok" else ("poor" if r["status"] in ("fail", "timeout") else "unknown")
                # 19 nov (punt 7): een geslaagde run schrijft geen episode meer.
                # Zonder herinneringen valt er niets te versterken, en het waren
                # ~50.000 rijen per maand die alleen de database belastten. Wat
                # misgaat, telt wel: daar valt iets aan te zien.
                if verdict == "good":
                    continue
                ins = sb().table("agent_learning_episodes").insert({
                    "user_id": AXE_CORE_EPISODE_USER_ID,
                    "agent": "cron",
                    "subject": str(r.get("name") or r["id"])[:500],
                    "memory_ids": [],
                    "memory_keys": [],
                }).execute()
                ep_id = (ins.data or [{}])[0].get("id")
                if ep_id:
                    sb().table("agent_learning_episodes").update({
                        "verdict": verdict,
                        "outcome_note": f"{r['name']} -> {r['status']}"[:500],
                        "closed_at": now.isoformat(),
                    }).eq("id", ep_id).execute()
            except Exception as ep_err:
                print(f"[cron_tick] episode write failed for {r['id']}: {ep_err}", flush=True)
        await audit("cron_tick", "cron", {"ran": len(ran), "details": ran})
        await run_always_awake_jobs()
        # Meldingen naar de slotschermen. Eigen try/except: een pushronde die
        # misgaat (verlopen abonnement, pushdienst traag) mag de cron-tik niet
        # omver halen -- die draait ook de planner en het grootboek.
        meldingen = {"verstuurd": 0, "opgeruimd": 0}
        try:
            if os.environ.get("AXE_PUSH_OWNER", "vps") != "observer":
                meldingen = await _push.stuur_meldingen(sb, now)
        except Exception as push_err:
            print(f"[cron_tick] push failed: {push_err}", flush=True)
        return {"ran": len(ran), "at": now.isoformat(), "details": ran, "push": meldingen}
    except Exception as e:
        # Logged and returned as a normal (non-500) response on purpose: the
        # only caller is a crontab curl piped to /dev/null, so a 500 here
        # would be invisible anyway. What matters is that this request
        # completes — quickly, one way or the other — rather than joining a
        # pile of stuck workers.
        print(f"[cron_tick] failed: {e}", flush=True)
        return {"ran": 0, "at": now.isoformat(), "error": str(e)[:500]}

# ── London Strategic Edge ─────────────────────────────────────────────
# Overgezet uit infra/axe-core-api/main.py. Die kopie werd bijgewerkt,
# maar uvicorn draait DIT bestand -- vandaar dat de route 404 gaf terwijl
# de commit "put the endpoint in the main.py that actually runs" heette.
LSE_API_KEY      = os.environ.get("LSE_API_KEY", "")

_LSE_BASE = "https://api.londonstrategicedge.com"

# Only these reach upstream. Verified live 2026-09-09 by calling without a key:
# 401 "missing x-api-key" means the route exists, 404 means it does not.
# /vault/candle, /vault/chains, /vault/options, /vault/symbols and /vault/macro
# all 404 despite looking plausible — options data comes through candles with a
# dataset parameter, not a path of its own.
_LSE_PATHS = {"candles", "series", "catalog", "reference"}

# The caller does not get to choose the credential or the target.
_LSE_BLOCKED_PARAMS = {"path", "api_key", "apikey", "key", "x-api-key"}


@app.get("/market/lse", dependencies=[AUTH])
async def market_lse(request: Request, path: str):
    """London Strategic Edge — history, macro series, options with greeks.

    Proxied here rather than called from the app for two reasons. Measured
    2026-09-09, LSE answers the CORS preflight with allow-methods and
    allow-headers but no allow-origin, so a browser — including the packaged
    Tauri webview, which carries no HTTP plugin and so is bound by CORS like
    any other — discards the response however good the key is. The failure
    arrives as a bare "Load failed", which reads as a broken key and sends you
    off to regenerate one that was never the problem.

    Second, it keeps the key here. LSE permit their data in your own research,
    models and internal work including commercially, and forbid making it
    available to third parties. A key that ships to a client is a key anyone
    can lift and run as their own feed.
    """
    if path not in _LSE_PATHS:
        raise HTTPException(404, f"unknown_lse_path:{path}")
    if not LSE_API_KEY:
        raise HTTPException(503, "LSE_API_KEY not configured")

    params = {k: v for k, v in request.query_params.items()
              if k.lower() not in _LSE_BLOCKED_PARAMS}

    try:
        async with httpx.AsyncClient(timeout=30) as client:
            r = await client.get(
                f"{_LSE_BASE}/vault/{path}",
                params=params,
                headers={"x-api-key": LSE_API_KEY, "Accept": "application/json"},
            )
    except httpx.HTTPError as e:
        raise HTTPException(502, f"lse_unreachable: {str(e)[:300]}")

    if r.status_code >= 400:
        # Upstream's own words. "429 rate limit" and "401 bad key" need opposite
        # fixes, and a tidy generic message hides which one you are looking at.
        return {"ok": False, "error": f"lse_http_{r.status_code}", "detail": r.text[:400]}

    try:
        return {"ok": True, "data": r.json()}
    except ValueError:
        # Not every vault route answers JSON; reference files may not.
        return {"ok": True, "raw": r.text[:200_000]}


# ── Agent toolbox — catalog + generic dispatch + standing decision context ──
# Backs DataPlanePanel.tsx (agent toolbox + macro/calendar/news/crowd-bias
# context), which was already fully built client-side against this exact
# contract (MarketTool/MarketToolResult/MacroBrief) with nothing behind it —
# every call 404'd. All actual fetching reuses the helpers above.

_MARKET_TOOLS = [
    {"name": "twelvedata_history", "args": {"symbol": "EURUSD", "interval": "1h"}, "description": "Historical OHLC candles (TwelveData)", "env": "TWELVEDATA_API_KEY"},
    {"name": "finnhub_news", "args": {"category": "forex"}, "description": "Market news headlines (Finnhub)", "env": "FINNHUB_API_KEY"},
    {"name": "finnhub_calendar", "args": {}, "description": "Economic calendar (Finnhub)", "env": "FINNHUB_API_KEY"},
    {"name": "fred_macro", "args": {"name": "fed_funds"}, "description": "Macro series: real yield / dollar index / fed funds (FRED)", "env": "FRED_API_KEY"},
    {"name": "fred_calendar", "args": {"days": 7}, "description": "US economic release schedule (FRED)", "env": "FRED_API_KEY"},
    {"name": "polymarket_bias", "args": {}, "description": "Crowd-sourced prediction-market odds (Polymarket, no key needed)", "env": None},
]




# ══════════════════════════════════════════════════════════════════════════════
# PLANNER — de drie hoofdagents plannen zelf (zie planner.py)
# ══════════════════════════════════════════════════════════════════════════════
#
# Endpoints bestaan overal, zodat de app eerlijk kan zeggen "staat uit"; de lus
# draait alleen met AXE_PLANNER=1 (de Mac mini, waar de abonnementen staan).
# Beschermd, om dezelfde reden als agent_runner bovenaan: planner.py stond niet
# op de VPS, en een kale import had de hele API bij het opstarten laten vallen.
# Zonder planner antwoorden deze routes 503 in plaats van dat niets meer werkt.
try:
    import planner as _planner_mod
    import agent_runner as _planner_runner
    from agent_runner import whitelisted_repos as _planner_repos
    # getattr: een oudere agent_runner op een box zonder check-in mag de planner niet uitzetten.
    _planner = _planner_mod.Planner(sb, run_agent, _planner_repos,
                                    houd_warm=getattr(_planner_runner, "houd_warm", None))
    _PLANNER_IMPORT_ERROR = None
except Exception as _e:  # noqa: BLE001
    _planner_mod = None  # type: ignore[assignment]
    _planner = None  # type: ignore[assignment]
    _PLANNER_IMPORT_ERROR = f"{type(_e).__name__}: {str(_e)[:200]}"
    log.warning("planner niet ingeladen (%s) -- /planner/* weigert", _PLANNER_IMPORT_ERROR)


def _planner_of_503():
    if _planner_mod is None:
        raise HTTPException(503, f"Planner niet beschikbaar op deze host: {_PLANNER_IMPORT_ERROR}")


class PlannerMotoren(BaseModel):
    motoren: dict[str, str]


class PlannerAan(BaseModel):
    aan: bool


class PlannerBesluit(BaseModel):
    goedkeuren: bool


@app.on_event("startup")
async def _planner_start():
    if _deze_uitvoerder() == "mac":
        # Eén planner: op de agent-host draait de planner als job in core_schedules
        # (executor 'mac', action 'planner'), zichtbaar in agenda en grootboek. De oude
        # eigen lus draait dan NIET, anders loopt hij dubbel.
        if _planner_mod is not None and _planner_mod.planner_aan():
            try:
                bestaand = sb().table("core_schedules").select("id").eq("job_key", "axe_core:planner").limit(1).execute().data
                if not bestaand:
                    sb().table("core_schedules").insert({
                        "name": "Planner: agents plannen hun werk", "job_key": "axe_core:planner", "app": "axe_core", "executor": "mac",
                        "action_type": "planner", "action_payload": {}, "cron_expr": "*/5 * * * *", "timezone": "Europe/Amsterdam",
                        "enabled": True, "max_runtime_s": 7200, "metadata": {"app": "axe_core"},
                        "next_run_at": _planning.volgende("*/5 * * * *", "Europe/Amsterdam").isoformat(),
                        "description": "Alleen een vervolg op wat Luka vroeg, of één echte storing. Verzint geen projecten (planner.py).",
                    }).execute()
            except Exception as e:  # noqa: BLE001
                log.warning("[planner] schema registreren faalde: %s", e)
        asyncio.create_task(_mac_lus())
        log.info("[planner] Mac-uitvoerder aan: jobs met executor 'mac' uit core_schedules, elke minuut")
    elif _planner_mod is not None and _planner_mod.planner_aan():
        asyncio.create_task(_planner_mod.lus(_planner))
        log.info("[planner] aan: eerste ronde over 10 minuten, daarna elke %ss", _planner_mod.INTERVAL_S)


async def _mac_lus() -> None:
    await asyncio.sleep(30)
    ronde_nr = 0
    while True:
        try:
            await _uitvoerder("mac").tick()
        except Exception as e:  # noqa: BLE001 — de lus mag nooit stoppen
            log.warning("[mac-uitvoerder] tick faalde: %s", str(e)[:300])
        if ronde_nr % 5 == 0:
            # De Mac bewaakt de VPS: draait de dax-wacht niet meer, dan een melding
            # op Home en telefoon (worker_wacht.vps_ronde). Elke 5 min, mag nooit breken.
            try:
                import worker_wacht
                await asyncio.to_thread(worker_wacht.vps_ronde, sb())
            except Exception as e:  # noqa: BLE001
                log.warning("[mac-uitvoerder] vps-wacht faalde: %s", str(e)[:300])
        ronde_nr += 1
        await asyncio.sleep(60)


@app.get("/planner/status", dependencies=[AUTH])
async def planner_status():
    _planner_of_503()
    staat = _planner_mod.lees_staat()
    vandaag = datetime.now().strftime("%Y-%m-%d")
    return {
        "host_kan": _planner_mod.planner_aan(),
        "aan": bool(staat.get("aan", True)) and _planner_mod.planner_aan(),
        "bezig": _planner.bezig,
        "interval_s": _planner_mod.INTERVAL_S,
        "dagbudget": _planner_mod.DAGBUDGET,
        "gebruik_vandaag": staat.get("gebruik", {}).get(vandaag, {}),
        "koeling": staat.get("koeling", {}),
        "motoren": staat.get("motoren") or _planner_mod.STANDAARD_MOTOREN,
        "laatste_ronde": staat.get("laatste_ronde"),
    }


@app.put("/planner/motoren", dependencies=[AUTH])
async def planner_motoren(body: PlannerMotoren):
    _planner_of_503()
    """De verdeling uit Instellingen → Motoren per agent. Die leeft in de app
    (localStorage); de planner draait hier en moet hem dus aangereikt krijgen."""
    geldig = {a: m for a, m in body.motoren.items()
              if a in _planner_mod.AGENTS and m in (*_planner_mod.ABONNEMENTEN, "sleutels")}
    staat = _planner_mod.lees_staat()
    staat["motoren"] = {**_planner_mod.STANDAARD_MOTOREN, **geldig}
    _planner_mod.schrijf_staat(staat)
    return {"motoren": staat["motoren"]}


@app.put("/planner/aan", dependencies=[AUTH])
async def planner_zet_aan(body: PlannerAan):
    _planner_of_503()
    staat = _planner_mod.lees_staat()
    staat["aan"] = body.aan
    _planner_mod.schrijf_staat(staat)
    return {"aan": body.aan, "host_kan": _planner_mod.planner_aan()}


@app.post("/planner/ronde", dependencies=[AUTH], status_code=202)
async def planner_ronde_nu():
    _planner_of_503()
    if not _planner_mod.planner_aan():
        raise HTTPException(409, "De planner draait niet op deze host (AXE_PLANNER staat niet op 1).")
    if _planner.bezig:
        return {"gestart": False, "reden": "er loopt al een ronde"}
    asyncio.create_task(asyncio.to_thread(_planner.ronde))
    return {"gestart": True}


@app.get("/planner/taken", dependencies=[AUTH])
async def planner_taken(limit: int = 40):
    _planner_of_503()
    rijen = (sb().table("core_tasks")
             .select("id,title,goal,description,status,priority,assignee,metadata,result,error,created_at,completed_at")
             .eq("capability", "planner").order("created_at", desc=True)
             .limit(max(1, min(limit, 100))).execute().data) or []
    return {"taken": rijen}


@app.post("/planner/taken/{taak_id}/besluit", dependencies=[AUTH])
async def planner_besluit(taak_id: str, body: PlannerBesluit):
    _planner_of_503()
    rij = (sb().table("core_tasks").select("id,status,metadata").eq("id", taak_id)
           .eq("capability", "planner").limit(1).execute().data)
    if not rij:
        raise HTTPException(404, "Geen planner-taak met dit id")
    meta = dict(rij[0].get("metadata") or {})
    if meta.get("goedkeuring") != "nodig" or rij[0].get("status") != "pending":
        raise HTTPException(409, "Deze taak wacht niet op goedkeuring")
    meta["goedkeuring"] = "ja" if body.goedkeuren else "afgewezen"
    meta["uiStatus"] = "todo" if body.goedkeuren else "blocked"
    velden = {"metadata": meta, "updated_at": datetime.now(timezone.utc).isoformat()}
    if not body.goedkeuren:
        velden["status"] = "cancelled"
        velden["cancelled_at"] = datetime.now(timezone.utc).isoformat()
    sb().table("core_tasks").update(velden).eq("id", taak_id).execute()
    try:
        open_vragen = (sb().table("core_approvals").select("id")
                       .eq("task_id", taak_id).eq("status", "pending").execute().data) or []
        for vraag in open_vragen:
            task_repo().decide_approval(
                taak_id, vraag["id"], body.goedkeuren, "luka", "planner besluit",
            )
    except Exception:
        pass
    return {"id": taak_id, "goedkeuring": meta["goedkeuring"]}


# ══════════════════════════════════════════════════════════════════════════════
# MCP HUB — echte MCP-verbindingen op de agent-host. Zie mcp_hub.py.
#
# Naast /mcp/servers (de oude route, die nooit MCP sprak) en niet in plaats
# ervan: de VPS draait die oude nog, en niets weggooien wat een andere client
# misschien leest. De app gebruikt deze.
# ══════════════════════════════════════════════════════════════════════════════

import mcp_hub as _mcp_hub


class McpRoep(BaseModel):
    tool: str
    arguments: dict = {}


class McpSleutel(BaseModel):
    waarde: str


class McpVerbinding(BaseModel):
    sjabloon: str
    label: str
    velden: dict = {}


@app.get("/mcp/hub", dependencies=[AUTH])
async def mcp_hub_lijst():
    try:
        return await asyncio.wait_for(asyncio.to_thread(_mcp_hub.overzicht), timeout=8)
    except asyncio.TimeoutError:
        raise HTTPException(503, _mcp_hub.SSD_MELDING)


@app.post("/mcp/hub/verbinding", dependencies=[AUTH])
async def mcp_hub_verbinding(body: McpVerbinding):
    """Nog een project of account van een sjabloon dat er meerdere mag hebben."""
    try:
        return await asyncio.to_thread(_mcp_hub.voeg_toe, body.sjabloon, body.label, body.velden)
    except KeyError:
        raise HTTPException(404, f"Onbekend sjabloon: {body.sjabloon}")
    except ValueError as e:
        raise HTTPException(422, str(e))


@app.delete("/mcp/hub/verbinding/{verbinding_id}", dependencies=[AUTH])
async def mcp_hub_verbinding_weg(verbinding_id: str):
    try:
        await asyncio.to_thread(_mcp_hub.verwijder, verbinding_id)
    except KeyError:
        raise HTTPException(404, "Alleen een toegevoegde verbinding kan weg.")
    return {"verwijderd": verbinding_id}


@app.post("/mcp/hub/{server_id}/test", dependencies=[AUTH])
async def mcp_hub_test(server_id: str):
    try:
        return await _mcp_hub.test(server_id)
    except KeyError:
        raise HTTPException(404, f"Onbekende MCP-verbinding: {server_id}")


@app.post("/mcp/hub/{server_id}/call", dependencies=[AUTH])
async def mcp_hub_roep(server_id: str, body: McpRoep):
    try:
        return await _mcp_hub.roep(server_id, body.tool, body.arguments)
    except KeyError:
        raise HTTPException(404, f"Onbekende MCP-verbinding: {server_id}")


@app.put("/mcp/hub/{server_id}/sleutel", dependencies=[AUTH])
async def mcp_hub_sleutel(server_id: str, body: McpSleutel):
    """Een zelf ingevulde sleutel bewaren op deze machine (600). Geeft nooit de waarde terug."""
    if server_id not in _mcp_hub.verbindingen():
        raise HTTPException(404, f"Onbekende MCP-verbinding: {server_id}")
    if len(body.waarde.strip()) < 8:
        raise HTTPException(422, "Dat lijkt geen sleutel.")
    try:
        naam = await asyncio.to_thread(_mcp_hub.bewaar_sleutel, server_id, body.waarde)
    except ValueError as e:
        raise HTTPException(400, str(e))
    return {"opgeslagen": naam, **(await _mcp_hub.test(server_id))}


# ══════════════════════════════════════════════════════════════════════════════
# NORTHSEA — de commodity desk leest AXE Commodities, alleen-lezen. Zie northsea.py.
# ══════════════════════════════════════════════════════════════════════════════

import northsea as _northsea
import northsea_gateway as _gateway
import northsea_verstuur as _verstuur


@app.get("/northsea/overzicht", dependencies=[AUTH])
async def northsea_overzicht(vers: bool = False):
    try:
        return await _northsea.overzicht(vers=vers)
    except _northsea.NorthseaFout as e:
        raise HTTPException(502, str(e))


class NorthseaVerstuurRequest(BaseModel):
    """Wie het vraagt. Het concept moet al goedgekeurd zijn MET menselijke
    herkomst; dat controleert de edge function, niet deze route."""
    requested_by: str = "axe-core-desk"


@app.get("/northsea/verstuur/status", dependencies=[AUTH])
async def northsea_verstuur_status():
    """Kan deze Mac versturen? De desk vraagt dit voordat hij een knop toont."""
    kan, reden = _verstuur.gereed()
    return {"kan_versturen": kan, "reden": reden}


@app.post("/northsea/concept/{draft_id}/verstuur", dependencies=[AUTH])
async def northsea_verstuur_concept(draft_id: str, req: NorthseaVerstuurRequest):
    """Eén goedgekeurd concept versturen.

    Het antwoord van de edge function gaat ONVERANDERD terug, ook bij een
    weigering: `human_approval_provenance_missing`, `contact_policy_blocked` en
    `draft_not_approved` vragen elk om iets anders, en dat verschil mag niet
    verdwijnen in een nette foutzin.
    """
    try:
        status, body = await _verstuur.verstuur(draft_id, req.requested_by)
    except _verstuur.VerstuurNietKlaar as e:
        raise HTTPException(503, f"versturen niet ingesteld op deze Mac ({e})")
    except httpx.HTTPError as e:
        raise HTTPException(502, f"northsea_onbereikbaar: {str(e)[:200]}")
    if status >= 400:
        raise HTTPException(status, body.get("error", "verstuur_geweigerd") if isinstance(body, dict) else "verstuur_geweigerd")
    return body


@app.get("/northsea/deal/{deal_id}", dependencies=[AUTH])
async def northsea_deal(deal_id: str):
    """Eén deal op id, ook als hij niet in de actieve lijst staat (1 dec)."""
    try:
        return await _northsea.deal(deal_id)
    except _northsea.OnbekendTabblad as e:
        raise HTTPException(400, str(e))
    except _northsea.NorthseaFout as e:
        raise HTTPException(502, str(e))


@app.get("/northsea/tab/{naam}", dependencies=[AUTH])
async def northsea_tab(naam: str, vers: bool = False):
    """De data van één tabblad naast Live Map. De naam kiest een vaste query; zie northsea.TAB_SQL."""
    try:
        return await _northsea.tab(naam, vers=vers)
    except _northsea.OnbekendTabblad as e:
        raise HTTPException(404, str(e))
    except _northsea.NorthseaFout as e:
        raise HTTPException(502, str(e))


# ══════════════════════════════════════════════════════════════════════════════
# NORTHSEA GOVERNED ACTIONS -- AXE CORE als MCP-client van de NorthSea MCP.
# Geen tweede CrewGateway: dit zet één toegestane business-actie door naar
# dezelfde governed grens die ChatGPT/Claude al gebruiken. Zie northsea_gateway.py.
# ══════════════════════════════════════════════════════════════════════════════

class NorthseaActionRequest(BaseModel):
    params: dict = {}


@app.post("/northsea/action/{action}", dependencies=[AUTH])
async def northsea_action(action: str, req: NorthseaActionRequest):
    try:
        return await _gateway.call_action(action, req.params)
    except _gateway.NorthSeaGatewayError as e:
        status = {"unknown_action": 404, "missing_params": 422, "not_configured": 503,
                  "upstream_unreachable": 502, "tool_error": 502, "bad_response": 502}.get(e.code, 502)
        raise HTTPException(status, f"{e.code}: {e.message}")


class NorthseaMensGoedkeurRequest(BaseModel):
    draft_ids: list[str]
    user_token: str


@app.post("/northsea/mens/goedkeuren", dependencies=[AUTH])
async def northsea_mens_goedkeuren(req: NorthseaMensGoedkeurRequest):
    """Luka keurt NorthSea-mails goed vanuit "Wacht op jou" (17 nov 2026).

    `user_token` is Luka's eigen AXE-sessie; de NorthSea-server controleert hem
    zelf. Deze route geeft alleen door."""
    try:
        return await _gateway.mens_keurt_goed(req.draft_ids, req.user_token)
    except _gateway.NorthSeaGatewayError as e:
        status = {"not_signed_in": 401, "upstream_unreachable": 502, "rate_limited": 429}.get(e.code, 502)
        raise HTTPException(status, f"{e.code}: {e.message}")


class NorthseaMensBeslisRequest(BaseModel):
    draft_ids: list[str]
    action: str
    user_token: str


@app.post("/northsea/mens/beslis", dependencies=[AUTH])
async def northsea_mens_beslis(req: NorthseaMensBeslisRequest):
    """Approve of reject zonder te wachten op Resend. Send is een aparte actie."""
    try:
        return await _gateway.mens_beslist(req.draft_ids, req.action, req.user_token)
    except _gateway.NorthSeaGatewayError as e:
        status = {"not_signed_in": 401, "upstream_unreachable": 502, "invalid_action": 400,
                  "rate_limited": 429}.get(e.code, 502)
        raise HTTPException(status, f"{e.code}: {e.message}")


class NorthseaMensItemsRequest(BaseModel):
    items: list[dict]
    action: str
    user_token: str


@app.post("/northsea/mens/items", dependencies=[AUTH])
async def northsea_mens_items(req: NorthseaMensItemsRequest):
    """Taken en ingekomen mails afhandelen vanuit "Wacht op jou" (20 nov)."""
    try:
        return await _gateway.mens_beslist_items(req.items, req.action, req.user_token)
    except _gateway.NorthSeaGatewayError as e:
        status = {"not_signed_in": 401, "upstream_unreachable": 502, "invalid_action": 400,
                  "rate_limited": 429}.get(e.code, 502)
        raise HTTPException(status, f"{e.code}: {e.message}")


# Three read-only NorthSea MCP tools, each as its own GET endpoint rather than
# going through /northsea/action/{action} — App Manager (AppsPage.tsx) wants
# these on load, the same way it already calls /vps/status and /build/status,
# not behind a POST-with-body action call. Each is a thin wrapper over the
# same governed call_action() used above: no new transport, auth or error
# taxonomy, just this route's own error-status mapping (no "unknown_action"
# here since the action name is fixed, not caller-supplied).
_NORTHSEA_READ_ERROR_STATUS = {
    "missing_params": 422, "not_configured": 503,
    "upstream_unreachable": 502, "tool_error": 502, "bad_response": 502,
}


@app.get("/northsea/pipeline-summary", dependencies=[AUTH])
async def northsea_pipeline_summary():
    """Real deal-pipeline counts (open/active/blocked/awaiting-approval/won) plus the
    stage and gate funnel, straight from the NorthSea MCP's own
    northsea_get_pipeline_summary tool (backend/northsea_mcp/northsea_mcp/readtools.py
    ::pipeline_summary). The response is that tool's own structured result, unchanged —
    nothing here computes, filters or invents a field."""
    try:
        result = await _gateway.call_action("get_pipeline_summary", {})
    except _gateway.NorthSeaGatewayError as e:
        raise HTTPException(_NORTHSEA_READ_ERROR_STATUS.get(e.code, 502), f"{e.code}: {e.message}")
    return result["result"]


@app.get("/northsea/system-health", dependencies=[AUTH])
async def northsea_system_health():
    """Scheduler/database/CrewAI-availability status straight from the NorthSea MCP's
    own northsea_get_system_health tool (readtools.py::system_health). See
    northsea_pipeline_summary() above for the same governed-proxy reasoning."""
    try:
        result = await _gateway.call_action("get_system_health", {})
    except _gateway.NorthSeaGatewayError as e:
        raise HTTPException(_NORTHSEA_READ_ERROR_STATUS.get(e.code, 502), f"{e.code}: {e.message}")
    return result["result"]


@app.get("/northsea/communications-metrics", dependencies=[AUTH])
async def northsea_communications_metrics(weeks: int = 12):
    """Weekly inbound/outbound communication volume straight from the NorthSea MCP's
    own northsea_get_communications_metrics tool (readtools.py::communications_metrics).
    See northsea_pipeline_summary() above for the same governed-proxy reasoning."""
    try:
        result = await _gateway.call_action("get_communications_metrics", {"weeks": weeks})
    except _gateway.NorthSeaGatewayError as e:
        raise HTTPException(_NORTHSEA_READ_ERROR_STATUS.get(e.code, 502), f"{e.code}: {e.message}")
    return result["result"]


# ══════════════════════════════════════════════════════════════════════════════
# APP MANAGER — real VPS status, build freshness, and service restart.
#
# The App Manager tab (AppsPage.tsx) has always shown a guessed, opaque
# up/down state (a no-cors fetch against a public URL). The honest data —
# which of the six systemd units are actually running, whether the checkout
# this process runs from matches the latest commit, and the ability to
# restart a unit — already existed as MCP tools (`axe_vps_status`,
# `axe_build`, `axe_vps_service`), but those only run inside a Claude Code/
# Desktop session, never from AXE CORE's own deployed runtime (no .mcp.json
# ships with this repo). These three endpoints are the equivalent surface
# through the same proxy pattern every other privileged call already uses
# (see /frameworks/status above) — new logic, since nothing in this file
# previously shelled out to systemctl or read host load/disk/memory.
# ══════════════════════════════════════════════════════════════════════════════

import platform as _platform
import subprocess as _subprocess

# The six units this host may actually be running. /vps/status reports all
# six unconditionally (a host that isn't the VPS just reports them all
# "unknown" — systemctl absent); /vps/service/restart uses this same tuple
# as an allowlist so the service name can never come from free-form request
# text.
_VPS_SERVICES = (
    "axe-browser-agent", "axe-companion", "axe-core-api",
    "axe-task-worker", "axe-terminal", "axe-tunnel-relay",
)


async def _systemctl_is_active(systemctl_bin: str, name: str) -> dict:
    try:
        proc = await asyncio.create_subprocess_exec(
            systemctl_bin, "is-active", name,
            stdout=asyncio.subprocess.PIPE, stderr=asyncio.subprocess.PIPE,
        )
        out, err = await asyncio.wait_for(proc.communicate(), timeout=5)
        state = (out or b"").decode().strip() or (err or b"").decode().strip()
        # systemctl is-active exits non-zero for "inactive"/"failed"/"unknown"
        # too — the STATE STRING is the signal, not the exit code.
        return {"active": state == "active", "state": state or None}
    except asyncio.TimeoutError:
        return {"active": None, "error": "systemctl did not answer within 5s"}
    except Exception as e:  # noqa: BLE001
        return {"active": None, "error": str(e)[:150]}


def _disk_usage_summary(path: str = "/") -> dict:
    try:
        total, used, free = _shutil.disk_usage(path)
        return {
            "total_gb": round(total / 1e9, 1),
            "used_gb": round(used / 1e9, 1),
            "free_gb": round(free / 1e9, 1),
            "used_pct": round(used / total * 100, 1) if total else None,
        }
    except Exception as e:  # noqa: BLE001
        return {"error": str(e)[:150]}


def _memory_usage_summary() -> dict:
    """/proc/meminfo, not psutil — psutil is not a dependency of this service
    (checked requirements.txt) and this file already prefers stdlib-only
    system calls (see _disk_usage_summary above). Linux-only by nature (the
    VPS); the Mac-mini copy of this same API reports honestly that it can't
    answer rather than guessing."""
    if _platform.system() != "Linux":
        return {"available": False, "reason": f"not implemented on {_platform.system()}"}
    try:
        info = {}
        with open("/proc/meminfo") as f:
            for line in f:
                key, _, rest = line.partition(":")
                parts = rest.strip().split()
                if parts:
                    info[key] = int(parts[0])  # kB
        total_kb = info.get("MemTotal", 0)
        avail_kb = info.get("MemAvailable", total_kb)
        used_kb = max(total_kb - avail_kb, 0)
        return {
            "available": True,
            "total_mb": round(total_kb / 1024, 1),
            "used_mb": round(used_kb / 1024, 1),
            "used_pct": round(used_kb / total_kb * 100, 1) if total_kb else None,
        }
    except Exception as e:  # noqa: BLE001
        return {"available": False, "error": str(e)[:150]}


@app.get("/vps/status", dependencies=[AUTH])
async def vps_status():
    """Same shape of information the `axe_vps_status` MCP tool reports — the
    six systemd units' up/down state plus load/disk/memory — but reachable
    from AXE CORE's own runtime, not only a Claude Code/Desktop session."""
    systemctl_bin = _shutil.which("systemctl")
    services = {}
    for name in _VPS_SERVICES:
        if not systemctl_bin:
            services[name] = {"active": None, "error": "systemctl not available on this host"}
        else:
            services[name] = await _systemctl_is_active(systemctl_bin, name)
    return {
        "ok": True,
        "host": _platform.node(),
        "services": services,
        "load": list(os.getloadavg()) if hasattr(os, "getloadavg") else None,
        "disk": _disk_usage_summary("/"),
        "memory": _memory_usage_summary(),
        "timestamp": datetime.now(timezone.utc).isoformat(),
    }


# ── Plaatsen in de buurt (OpenStreetMap) ───────────────────────────────────────────
# De app zoekt "de dichtstbijzijnde elektronicawinkel" via Overpass en Nominatim. Beide weigeren een
# verzoek zonder herkenbare User-Agent (Overpass geeft 406 op een browser-UA), en een webview kan die
# header niet zetten. Dus gaat het via deze twee routes, met een eigen UA. Alleen-lezen en begrensd.
PLACES_UA = "AXE-CORE/1.0 (https://axeheadquarters.com; support@axeheadquarters.com)"
OVERPASS_MIRRORS = (
    "https://overpass-api.de/api/interpreter",
    "https://overpass.private.coffee/api/interpreter",
    "https://overpass.kumi.systems/api/interpreter",
)
# Zoekopdrachten van de laatste tien minuten: dezelfde vraag ("restaurant bij de Dam") twee keer stellen
# hoeft de gedeelde, vaak drukke publieke servers niet twee keer te belasten.
_PLACES_CACHE: dict[str, tuple[float, dict]] = {}
_PLACES_CACHE_TTL_S = 600
_PLACES_CACHE_MAX = 64


class PlacesOverpassBody(BaseModel):
    query: str


def _overpass_antwoord_ok(data: object) -> bool:
    """Een 200 is niet genoeg: Overpass antwoordt ook 200 met 'Query timed out' en nul elementen."""
    if not isinstance(data, dict) or "elements" not in data:
        return False
    remark = str(data.get("remark", ""))
    return not (not data["elements"] and ("timed out" in remark or "runtime error" in remark))


@app.post("/places/overpass", dependencies=[AUTH])
async def places_overpass(body: PlacesOverpassBody):
    q = body.query.strip()
    if not q.startswith("[out:json]") or len(q) > 3000:
        raise HTTPException(400, "Only [out:json] Overpass queries up to 3000 characters.")
    nu = time.time()
    hit = _PLACES_CACHE.get(q)
    if hit and nu - hit[0] < _PLACES_CACHE_TTL_S:
        return hit[1]
    fouten: list[str] = []
    # Elke spiegel hooguit 14 s: de gedeelde servers zijn vaak druk, en wie langer wacht heeft er niets
    # aan. /places/nearby (Nominatim) is de snelle weg; dit is de terugval met de volledigere lijst.
    async with httpx.AsyncClient(timeout=14.0, headers={"User-Agent": PLACES_UA}) as c:
        for url in OVERPASS_MIRRORS:
            try:
                res = await c.post(url, data={"data": q})
                if res.status_code == 200:
                    data = res.json()
                    if _overpass_antwoord_ok(data):
                        if len(_PLACES_CACHE) >= _PLACES_CACHE_MAX:
                            _PLACES_CACHE.pop(next(iter(_PLACES_CACHE)))
                        _PLACES_CACHE[q] = (nu, data)
                        return data
                    fouten.append(f"{url.split('/')[2]} timed out")
                    continue
                fouten.append(f"{url.split('/')[2]} {res.status_code}")
                # Een kapotte zoekopdracht (400) wordt door een andere spiegel niet beter.
                if res.status_code == 400:
                    break
            except (httpx.HTTPError, ValueError) as exc:
                fouten.append(f"{url.split('/')[2]} {exc.__class__.__name__}")
    raise HTTPException(502, "Map service busy: " + "; ".join(fouten or ["no mirror answered"]))


_NEARBY_FILTER_RE = re.compile(r"^[a-z_]{2,30}=[a-z_]{2,40}$")


@app.get("/places/nearby", dependencies=[AUTH])
async def places_nearby(filters: str, lat: float, lng: float, r: int = 3000):
    """Zaken van een soort binnen een straal, via Nominatim (snel, en met uren en telefoon uit extratags).

    Het antwoord heeft de vorm van Overpass (`elements` met `tags`), zodat de app één parser heeft voor
    beide bronnen. `filters` is "shop=electronics,shop=computer". Nominatim vraagt maximaal één
    verzoek per seconde; meerdere filters gaan dus met een pauze achter elkaar."""
    lijst = [f for f in filters.split(",") if f]
    if not lijst or len(lijst) > 4 or not all(_NEARBY_FILTER_RE.match(f) for f in lijst):
        raise HTTPException(400, "filters must be 1-4 comma-separated key=value pairs.")
    if not (-90 <= lat <= 90 and -180 <= lng <= 180 and 200 <= r <= 20000):
        raise HTTPException(400, "lat/lng out of range, or r not between 200 and 20000 metres.")
    sleutel = f"nearby|{','.join(sorted(lijst))}|{lat:.3f}|{lng:.3f}|{r}"
    nu = time.time()
    hit = _PLACES_CACHE.get(sleutel)
    if hit and nu - hit[0] < _PLACES_CACHE_TTL_S:
        return hit[1]
    dlat = r / 111320.0
    dlng = r / (111320.0 * max(0.05, math.cos(math.radians(lat))))
    viewbox = f"{lng - dlng:.5f},{lat + dlat:.5f},{lng + dlng:.5f},{lat - dlat:.5f}"
    elementen: list[dict] = []
    gezien: set[tuple[str, int]] = set()
    async with httpx.AsyncClient(timeout=10.0, headers={"User-Agent": PLACES_UA}) as c:
        for i, f in enumerate(lijst):
            if i:
                await asyncio.sleep(1.1)
            k, v = f.split("=")
            try:
                res = await c.get(
                    "https://nominatim.openstreetmap.org/search",
                    params={"q": f"[{k}={v}]", "viewbox": viewbox, "bounded": 1, "format": "jsonv2",
                            "extratags": 1, "addressdetails": 1, "limit": 40},
                )
            except httpx.HTTPError as exc:
                raise HTTPException(502, f"Geocoder unavailable: {exc.__class__.__name__}") from exc
            if res.status_code != 200:
                raise HTTPException(502, f"Geocoder answered {res.status_code}")
            for x in res.json():
                naam = (x.get("name") or "").strip()
                sl = (x.get("osm_type", ""), int(x.get("osm_id", 0)))
                if not naam or sl in gezien:
                    continue
                gezien.add(sl)
                a = x.get("address") or {}
                tags = {**(x.get("extratags") or {}), "name": naam, k: v}
                for tagnaam, bron in (("addr:street", "road"), ("addr:housenumber", "house_number"), ("addr:postcode", "postcode")):
                    if a.get(bron):
                        tags[tagnaam] = a[bron]
                stad = a.get("city") or a.get("town") or a.get("village") or a.get("suburb")
                if stad:
                    tags["addr:city"] = stad
                elementen.append({"type": sl[0] or "node", "id": sl[1], "lat": float(x["lat"]), "lon": float(x["lon"]), "tags": tags})
    uit = {"source": "nominatim", "elements": elementen}
    if len(_PLACES_CACHE) >= _PLACES_CACHE_MAX:
        _PLACES_CACHE.pop(next(iter(_PLACES_CACHE)))
    _PLACES_CACHE[sleutel] = (nu, uit)
    return uit


@app.get("/places/geocode", dependencies=[AUTH])
async def places_geocode(q: str):
    q = q.strip()
    if not q or len(q) > 200:
        raise HTTPException(400, "q must be 1-200 characters.")
    async with httpx.AsyncClient(timeout=10.0, headers={"User-Agent": PLACES_UA}) as c:
        try:
            res = await c.get("https://nominatim.openstreetmap.org/search", params={"format": "json", "limit": 1, "q": q})
        except httpx.HTTPError as exc:
            raise HTTPException(502, f"Geocoder unavailable: {exc.__class__.__name__}") from exc
    if res.status_code != 200:
        raise HTTPException(502, f"Geocoder answered {res.status_code}")
    return res.json()


# ── Slotscherm van de telefoon ──────────────────────────────────────────────────────
# Zie lockscreen.py voor wat hier echt is en wat bewust ontbreekt.
import lockscreen as _lockscreen
import mt5_host_metrics as _mt5_hm

_LS_CACHE = _lockscreen.TTLCache()
_LS_LAST_QUOTES = _lockscreen.LastGoodQuotes()
_MT5_LAST_GOOD = _mt5_hm.LastGood()
IMAC_SSH = os.environ.get("AXE_IMAC_SSH", "lukadezeeuw@100.65.216.90")
# De modelbox (Strato, ollama.axecompanion.com): de Mac mini meet hem via SSH met de axe-core-vps-sleutel.
MODELBOX_SSH = os.environ.get("AXE_MODELBOX_SSH", "root@217.160.135.111")
MODELBOX_KEY = os.environ.get("AXE_MODELBOX_KEY", os.path.expanduser("~/.ssh/axe-core-vps"))
MODELBOX_URL = os.environ.get("AXE_MODELBOX_URL", "https://ollama.axecompanion.com/api/tags")
# De MT5-bridge VPS (Strato). SSH is alleen-lezen, hetzelfde LINUX_PROBE als de modelbox.
# De gebruiker bestaat pas na Luka's ja (docs/MT5-VPS-METRICS-SETUP.md).
MT5BRIDGE_SSH = os.environ.get("AXE_MT5BRIDGE_SSH", "mt5metrics@31.70.196.19")
MT5BRIDGE_KEY = os.environ.get("AXE_MT5BRIDGE_KEY", MODELBOX_KEY)


@app.get("/host/metrics", dependencies=[AUTH])
async def host_metrics(target: str = "self"):
    """CPU, geheugen en schijf van deze machine (of, vanaf de Mac mini, van de iMac), in procenten."""
    try:
        if target == "self":
            metrics = await _lockscreen.run_blocking(_lockscreen.local_metrics)
        elif target == "imac":
            metrics = await _lockscreen.run_blocking(_lockscreen.imac_metrics, IMAC_SSH)
        elif target == "modelbox":
            metrics = await _lockscreen.run_blocking(_lockscreen.linux_ssh_metrics, MODELBOX_SSH, MODELBOX_KEY)
        elif target == "mt5bridge":
            metrics = await _lockscreen.run_blocking(_lockscreen.linux_ssh_metrics, MT5BRIDGE_SSH, MT5BRIDGE_KEY)
        else:
            raise HTTPException(400, "target must be 'self', 'imac', 'modelbox' or 'mt5bridge'")
    except HTTPException:
        raise
    except Exception as exc:  # noqa: BLE001 - ssh uit, time-out, parse: allemaal "niet bereikt"
        raise HTTPException(502, f"{target} niet bereikt: {str(exc)[:120]}") from exc
    naam = {"imac": "main-imac-luka", "modelbox": "modelbox", "mt5bridge": "mt5bridge"}.get(target, _platform.node())
    systeem = "Darwin" if target == "imac" else "Linux" if target in ("modelbox", "mt5bridge") else _platform.system()
    return {"host": naam, "os": systeem, **metrics}


async def _ls_markets() -> list[dict]:
    """Koersen voor het slotscherm: vrije tickers eerst, Twelve Data alleen als er budget is.

    De 800-credits-dag (1014 gebruikt, 17 okt) kwam deels hier vandaan: vier
    time_series-calls per 300 s × twee workers. Coinbase/Yahoo/Stooq kosten
    geen credit. Twelve Data krijgt prioriteit='overig' en stopt bij OVERIG_MAX.
    """
    symbols = _lockscreen.parse_symbols(os.environ.get("LOCKSCREEN_SYMBOLS"))

    async def one(symbol: str, label: str, client: httpx.AsyncClient) -> dict:
        summary = None
        try:
            summary = await _lockscreen.haal_vrije_koers(symbol, client)
        except Exception as exc:  # noqa: BLE001
            log.warning("lockscreen free %s: %s", label, exc)
        if summary is None:
            try:
                r = await _fetch_twelvedata_history(symbol, "1h", 50, prioriteit="overig")
                if r.get("ok"):
                    summary = _lockscreen.candle_summary(r.get("candles") or [])
                else:
                    log.warning("lockscreen market %s: %s", label, r.get("error"))
            except Exception as exc:  # noqa: BLE001
                log.warning("lockscreen market %s: %s", label, exc)
        return _lockscreen.market_row(symbol, label, summary, _LS_LAST_QUOTES)

    async with httpx.AsyncClient(timeout=12) as client:
        return [await one(s, l, client) for s, l in symbols]


async def _ls_systems() -> list[dict]:
    async def vps() -> dict:
        return _lockscreen.machine_row("vps", "VPS API", await _lockscreen.run_blocking(_lockscreen.local_metrics))

    async def modelbox() -> dict:
        """De tweede VPS. Online = de box antwoordt over HTTPS (dat meet deze VPS zelf, dus het klopt ook als de
        Mac mini uit staat); de cijfers komen via de Mac mini en blijven dan leeg ("—") in plaats van te liegen."""
        try:
            async with httpx.AsyncClient(timeout=6.0) as c:
                up = (await c.get(MODELBOX_URL)).status_code < 500
        except httpx.HTTPError:
            up = False
        if not up:
            return _lockscreen.machine_row("modelbox", "VPS Models", None)
        data = None
        if AGENT_TUNNEL:
            try:
                data = await AGENT_TUNNEL.get_json("/host/metrics", {"target": "modelbox"}, timeout=25.0)
            except Exception:  # noqa: BLE001 - geen cijfers is geen reden om hem offline te noemen
                data = None
        return _lockscreen.machine_row("modelbox", "VPS Models", data or {"cpu": None, "mem": None, "disk": None})

    async def remote(machine_id: str, name: str, params: dict | None) -> dict:
        data = await AGENT_TUNNEL.get_json("/host/metrics", params, timeout=25.0) if AGENT_TUNNEL else None
        return _lockscreen.machine_row(machine_id, name, data)

    async def _mt5_endpoint() -> dict | None:
        token = _mt5_hm.metrics_token()
        if not token:
            return None
        try:
            async with httpx.AsyncClient(timeout=6.0) as c:
                r = await c.get(
                    _mt5_hm.metrics_url(),
                    headers={"auth-token": token, "Authorization": f"Bearer {token}"},
                )
            if r.status_code != 200:
                return None
            body = r.json()
            return body if isinstance(body, dict) else None
        except (httpx.HTTPError, ValueError):
            return None

    async def _mt5_ssh() -> dict | None:
        if not AGENT_TUNNEL:
            return None
        try:
            data = await AGENT_TUNNEL.get_json("/host/metrics", {"target": "mt5bridge"}, timeout=25.0)
        except Exception:  # noqa: BLE001
            return None
        if not isinstance(data, dict):
            return None
        # SSH just ran; stamp it now so freshness is honest.
        data = {**data, "source": "ssh", "measured_at": data.get("measured_at") or _mt5_hm.to_iso(_mt5_hm.now_utc())}
        return data

    async def mt5bridge() -> dict:
        """De derde VPS (Strato, MT5-bridge). Online = de SSH-poort of de metrics-endpoint
        antwoordt. Cijfers: eerst GET /host/metrics, anders SSH (LINUX_PROBE, zoals de
        modelbox). Een korte storing toont de laatste goede waarde als stale, nooit een
        verzonnen getal."""
        host = (os.environ.get("MT5_BRIDGE_HOST") or "31.70.196.19").strip()
        poort = int(os.environ.get("MT5_BRIDGE_PORT") or 22)
        try:
            _r, w = await asyncio.wait_for(asyncio.open_connection(host, poort), timeout=4.0)
            w.close()
            up = True
        except (OSError, asyncio.TimeoutError):
            up = False
        endpoint = await _mt5_endpoint()
        ssh = None
        if not _mt5_hm.is_fresh(endpoint):
            ssh = await _mt5_ssh()
        if _mt5_hm.has_numbers(endpoint) or _mt5_hm.has_numbers(ssh):
            up = True
        picked = _mt5_hm.choose(endpoint, ssh, _MT5_LAST_GOOD.get())
        _MT5_LAST_GOOD.put(picked)
        return _mt5_hm.snapshot_row(up, picked)

    rows = await asyncio.gather(
        remote("macmini", "Mac mini", None), remote("imac", "iMac", {"target": "imac"}), vps(), modelbox(), mt5bridge(),
    )
    return list(rows)


async def _ls_services() -> list[dict]:
    async def database() -> dict:
        try:
            await _lockscreen.run_blocking(lambda: sb().table("core_schedules").select("id").limit(1).execute())
            return _lockscreen.service_row("database", "Database", True)
        except Exception as exc:  # noqa: BLE001
            return _lockscreen.service_row("database", "Database", False, str(exc)[:80])

    async def models() -> dict:
        try:
            async with httpx.AsyncClient(timeout=4) as c:
                ok = (await c.get("https://ollama.axecompanion.com/")).status_code == 200
            return _lockscreen.service_row("models", "Models", ok)
        except httpx.HTTPError as exc:
            return _lockscreen.service_row("models", "Models", False, exc.__class__.__name__)

    async def workers() -> dict:
        bin_ = _shutil.which("systemctl")
        if not bin_:
            return _lockscreen.service_row("workers", "Workers", None, "no systemctl")
        st = await _systemctl_is_active(bin_, "axe-task-worker")
        return _lockscreen.service_row("workers", "Workers", bool(st.get("active")))

    async def northsea() -> dict:
        if not AGENT_TUNNEL:
            return _lockscreen.service_row("northsea", "NorthSea", None, "no tunnel")
        data = await _LS_CACHE.get("ls-northsea", 120, lambda: AGENT_TUNNEL.get_json("/northsea/system-health", timeout=20.0))
        ok = bool(data and (data.get("database") or {}).get("reachable"))
        return _lockscreen.service_row("northsea", "NorthSea", ok)

    async def mcp() -> dict:
        if not AGENT_TUNNEL:
            return _lockscreen.service_row("mcp", "MCP", None, "no tunnel")
        data = await _LS_CACHE.get("ls-mcp", 120, lambda: AGENT_TUNNEL.get_json("/mcp/hub", timeout=15.0))
        return _lockscreen.service_row("mcp", "MCP", bool(data and data.get("servers")))

    rest = await asyncio.gather(database(), models(), workers(), northsea(), mcp())
    return [_lockscreen.service_row("api", "AXE API", True), *rest]


async def _ls_attention(now: datetime) -> list[dict]:
    def read():
        approvals = task_repo().list_approvals("pending", 30)
        since = (now.timestamp() - 24 * 3600)
        schedules = sb().table("core_schedules").select("name,job_key,last_status,consecutive_failures,last_run_at").limit(200).execute().data or []
        failed = []
        for s in schedules:
            when = _lockscreen._parse_ts(s.get("last_run_at"))
            if (s.get("consecutive_failures") or 0) > 0 and (s.get("last_status") or "ok") not in ("ok", "success", "skipped") \
                    and when and when.timestamp() >= since:
                failed.append(s)
        cutoff = datetime.fromtimestamp(since, timezone.utc).isoformat()
        notes = sb().table("core_notifications").select("type,message,created_at").gte("created_at", cutoff) \
            .order("created_at", desc=True).limit(20).execute().data or []
        return approvals, failed, notes

    try:
        approvals, failed, notes = await _lockscreen.run_blocking(read)
    except Exception as exc:  # noqa: BLE001
        log.warning("lockscreen attention: %s", exc)
        return []
    return _lockscreen.attention_items(approvals, failed, notes, now)


@app.get("/lockscreen/snapshot", dependencies=[AUTH])
async def lockscreen_snapshot():
    """Eén antwoord voor het slotscherm. 20 s gecachet: een telefoon die vijf keer wakker wordt in een
    minuut mag de bronnen niet vijf keer raken. Koersen hebben een eigen, langere cache (credits)."""
    async def build():
        now = datetime.now(timezone.utc)
        markets_f = _LS_CACHE.get("ls-markets", 300, _ls_markets, bewaar=_lockscreen.verse_koersen)
        markets, systems, services, attention = await asyncio.gather(
            markets_f, _ls_systems(), _ls_services(), _ls_attention(now),
        )
        return _lockscreen.assemble(markets, systems, services, attention, now)

    return await _LS_CACHE.get("ls-snapshot", 20, build)


@app.get("/build/status", dependencies=[AUTH])
async def build_status():
    """Mirrors what the `axe_build` MCP tool reports — git branch, last
    commit, uncommitted file count, and whether the code actually running
    predates the checkout's latest commit — for whichever host runs this
    process (VPS or the Mac-mini copy of this same API; see the comment atop
    this file on why it runs on both).

    Reports `applicable: false` honestly when this process isn't running out
    of a git checkout at all, rather than fabricating a comparison — the VPS
    deploy path (deploy.sh) copies files into place with `cp`, so a from-
    scratch install may have no .git directory at every level this file
    could be running from. This project has already been burned once by
    silently trusting the wrong one of several identically-named files
    (three main.py, only one running) — `running_file` below is reported for
    exactly that reason, so App Manager can show which file answered."""
    this_file = os.path.abspath(__file__)
    start_dir = os.path.dirname(this_file)
    git_bin = _shutil.which("git")
    if not git_bin:
        return {"ok": True, "applicable": False, "reason": "git is not installed on this host", "running_file": this_file}

    loop = asyncio.get_event_loop()

    def _git(*args):
        return _subprocess.run([git_bin, *args], cwd=start_dir, capture_output=True, text=True, timeout=6)

    try:
        toplevel = await loop.run_in_executor(None, lambda: _git("rev-parse", "--show-toplevel"))
    except Exception as e:  # noqa: BLE001
        return {"ok": True, "applicable": False, "reason": f"git check failed: {e}", "running_file": this_file}

    if toplevel.returncode != 0:
        return {
            "ok": True, "applicable": False,
            "reason": "no git checkout found for this running process — this host may run a copied "
                      "(non-git) deployment rather than a live checkout",
            "running_file": this_file,
        }
    repo_root = toplevel.stdout.strip()

    def _git_at_root(*args):
        return _subprocess.run([git_bin, *args], cwd=repo_root, capture_output=True, text=True, timeout=6)

    branch_p, last_p, status_p = await asyncio.gather(
        loop.run_in_executor(None, lambda: _git_at_root("rev-parse", "--abbrev-ref", "HEAD")),
        loop.run_in_executor(None, lambda: _git_at_root("log", "-1", "--format=%H%x1f%h%x1f%s%x1f%cI")),
        loop.run_in_executor(None, lambda: _git_at_root("status", "--porcelain")),
    )

    branch_name = branch_p.stdout.strip() if branch_p.returncode == 0 else None
    commit_parts = (last_p.stdout or "").strip().split("\x1f") if last_p.returncode == 0 else []
    uncommitted = (
        len([ln for ln in (status_p.stdout or "").splitlines() if ln.strip()])
        if status_p.returncode == 0 else None
    )

    commit_info = None
    if len(commit_parts) == 4:
        commit_info = {
            "sha": commit_parts[0], "short_sha": commit_parts[1],
            "message": commit_parts[2], "date": commit_parts[3],
        }

    # Build freshness: does the file actually answering this request predate
    # the checkout's latest commit? If so, the checkout moved since this
    # process last started — the "commits to the repo did nothing" trap this
    # codebase hit once already, made visible here instead of silent.
    stale = None
    try:
        running_mtime = datetime.fromtimestamp(os.path.getmtime(this_file), tz=timezone.utc)
        if commit_info and commit_info["date"]:
            stale = running_mtime < datetime.fromisoformat(commit_info["date"])
    except Exception:  # noqa: BLE001
        stale = None

    return {
        "ok": True,
        "applicable": True,
        "repo_root": repo_root,
        "running_file": this_file,
        "branch": branch_name,
        "commit": commit_info,
        "uncommitted_files": uncommitted,
        "stale_vs_latest_commit": stale,
    }


class VpsServiceRequest(BaseModel):
    service: str


@app.post("/vps/service/restart", dependencies=[AUTH])
async def vps_service_restart(req: VpsServiceRequest, request: Request):
    """Equivalent of `axe_vps_service(service, "restart")`, reachable from
    AXE CORE's own runtime. Destructive: restarts a live systemd unit, so
    `service` is checked against the exact six-name allowlist /vps/status
    reports on (_VPS_SERVICES) — never taken as free-form text.

    Deliberately NOT invoked anywhere in this codebase yet; AppsPage.tsx's
    confirm dialog is meant to be the only caller. Also deliberately
    fire-and-forget: if `service` is axe-core-api, the process handling this
    very request is the one about to be killed, so awaiting systemctl's exit
    would race the restart it just triggered — the response confirms
    dispatch, not completion. Callers should re-check /vps/status shortly
    after to confirm the unit came back up."""
    service = (req.service or "").strip()
    if service not in _VPS_SERVICES:
        raise HTTPException(400, f"Unknown service '{service}'. Allowed: {', '.join(_VPS_SERVICES)}")
    systemctl_bin = _shutil.which("systemctl")
    if not systemctl_bin:
        raise HTTPException(503, "systemctl is not available on this host")

    client_ip = request.client.host if request.client else ""
    log.warning("VPS SERVICE RESTART requested: %s (from %s)", service, client_ip or "unknown")
    await audit("vps_service_restart", "app_manager", {"service": service}, client_ip)

    try:
        await asyncio.create_subprocess_exec(
            systemctl_bin, "restart", service,
            stdout=asyncio.subprocess.DEVNULL, stderr=asyncio.subprocess.DEVNULL,
        )
    except Exception as e:  # noqa: BLE001
        raise HTTPException(500, f"Failed to invoke systemctl restart: {e}")

    return {
        "ok": True, "service": service, "action": "restart",
        "note": "restart dispatched; check /vps/status shortly to confirm it came back up",
    }

# ── Keystore & cron control plane ─────────────────────────────────────────────
# Twee dingen woonden op te veel plekken tegelijk. Sleutels stonden in de
# .env.local van de Companion-VPS, in /opt/axe-core-api/.env op dezelfde box,
# in de Edge-secrets van Supabase, en een stuk of tien stonden er na de
# verhuizing van Vercel leeg in — met als gevolg dat MT5 zichzelf stil uitzette
# en niemand kon zien waarom. Schema's stonden in pg_cron, dat alleen vastlegt
# dát de SQL liep en nooit wat de app antwoordde: de broadcast-feed gaf twee
# maanden lang 200 terug met "KRATER_API_KEY is not configured" erin.
#
# Beide hebben nu één huis in Supabase (axe_ops.app_secret, axe_ops.cron_job +
# cron_run). Deze endpoints zijn de brug: de app in de browser mag de
# service_role-sleutel nooit zien, dus alles loopt hier langs.

class KeystoreValue(BaseModel):
    value: str
    description: str | None = None


@app.get("/keystore/{app_name}", dependencies=[AUTH])
async def keystore_list(app_name: str):
    """Namen en of ze gevuld zijn — nooit waarden.

    Dit is wat een beheerscherm nodig heeft: welke sleutels een app kent,
    wanneer ze voor het laatst veranderden, en of er echt iets in staat. De
    waarde zelf verlaat de database alleen richting de app die hem draait.
    """
    try:
        res = sb().rpc("axe_list_app_secrets", {"p_app": app_name}).execute()
        return {"app": app_name, "keys": res.data or []}
    except Exception as exc:
        raise HTTPException(503, f"Keystore niet leesbaar: {exc}") from exc


@app.put("/keystore/{app_name}/{key}", dependencies=[AUTH])
async def keystore_set(app_name: str, key: str, body: KeystoreValue, request: Request):
    """Zet of roteer één sleutel.

    De waarde gaat versleuteld naar de Vault; deze tabel houdt alleen de
    verwijzing. Het audit-log krijgt de naam, nooit de waarde.
    """
    if not body.value.strip():
        raise HTTPException(400, "Lege waarde: gebruik DELETE om een sleutel te verwijderen")
    try:
        sb().rpc("axe_set_app_secret", {
            "p_app": app_name,
            "p_key": key,
            "p_value": body.value,
            "p_description": body.description,
        }).execute()
    except Exception as exc:
        raise HTTPException(503, f"Kon sleutel niet opslaan: {exc}") from exc

    await audit("keystore_set", f"{app_name}:{key}", {"app": app_name, "key": key},
                request.client.host if request.client else "")
    return {"ok": True, "app": app_name, "key": key}


@app.delete("/keystore/{app_name}/{key}", dependencies=[AUTH])
async def keystore_delete(app_name: str, key: str, request: Request):
    """Haal de sleutel uit het register én uit de Vault."""
    try:
        sb().rpc("axe_delete_app_secret", {"p_app": app_name, "p_key": key}).execute()
    except Exception as exc:
        raise HTTPException(503, f"Kon sleutel niet verwijderen: {exc}") from exc

    await audit("keystore_delete", f"{app_name}:{key}", {"app": app_name, "key": key},
                request.client.host if request.client else "")
    return {"ok": True, "app": app_name, "key": key}


@app.get("/cron/jobs", dependencies=[AUTH])
async def cron_jobs(app_name: str = "companion"):
    """Elk schema met zijn laatste uitkomst.

    `last_ok` kijkt naar het antwoord van de app, niet alleen naar de
    statuscode: een 200 met "status":"failed" of "not configured" in de body
    telt als mislukt. Precies die controle miste, en daarom stond alles op
    groen terwijl de feed stilstond.
    """
    try:
        res = sb().rpc("axe_cron_status", {"p_app": app_name}).execute()
        return {"app": app_name, "jobs": res.data or []}
    except Exception as exc:
        raise HTTPException(503, f"Cron-status niet leesbaar: {exc}") from exc


@app.get("/cron/runs", dependencies=[AUTH])
async def cron_runs(app_name: str = "companion", name: str | None = None, limit: int = 50):
    """De geschiedenis, om te zien sinds wanneer iets misgaat."""
    try:
        res = sb().rpc("axe_cron_runs", {
            "p_app": app_name, "p_name": name, "p_limit": limit,
        }).execute()
        return {"app": app_name, "runs": res.data or []}
    except Exception as exc:
        raise HTTPException(503, f"Cron-historie niet leesbaar: {exc}") from exc


@app.post("/cron/jobs/{app_name}/{name}/run", dependencies=[AUTH], status_code=202)
async def cron_run_now(app_name: str, name: str, request: Request):
    """Draai één job nu.

    De HTTP-aanroep gaat via Supabase, niet vanaf deze machine: daar ligt het
    gedeelde geheim in de Vault en daar wordt de run ook vastgelegd, zodat een
    handmatige run dezelfde geschiedenis binnenloopt als een geplande.

    202, geen 200: pg_net vuurt asynchroon. Het antwoord van de app staat
    binnen een minuut in /cron/runs.
    """
    try:
        jobs = sb().rpc("axe_cron_status", {"p_app": app_name}).execute().data or []
    except Exception as exc:
        raise HTTPException(503, f"Cron-status niet leesbaar: {exc}") from exc

    job = next((j for j in jobs if j.get("name") == name), None)
    if job is None:
        raise HTTPException(404, f"Onbekende job '{name}' voor app '{app_name}'")

    try:
        res = sb().rpc("axe_dispatch_cron", {
            "p_job": f"handmatig-{name}", "p_path": job["path"],
        }).execute()
    except Exception as exc:
        raise HTTPException(503, f"Kon job niet starten: {exc}") from exc

    await audit("cron_run_now", f"{app_name}:{name}", {"path": job["path"]},
                request.client.host if request.client else "")
    return {"ok": True, "app": app_name, "job": name, "request_id": res.data,
            "note": "asynchroon gestart; de uitkomst staat binnen een minuut in /cron/runs"}


@app.post("/cron/jobs/{app_name}/{name}/toggle", dependencies=[AUTH])
async def cron_toggle(app_name: str, name: str, enabled: bool, request: Request):
    """Zet een job aan of uit in het register.

    Let op: pg_cron vuurt vandaag nog onafhankelijk van dit vlaggetje. Het
    telt zodra de worker hier eigenaar van is (`owner = 'axe_core'`); tot die
    tijd is dit de bedoeling, niet de rem.
    """
    try:
        sb().rpc("axe_cron_set_job", {
            "p_app": app_name, "p_name": name, "p_enabled": enabled, "p_owner": None,
        }).execute()
    except Exception as exc:
        raise HTTPException(503, f"Kon job niet bijwerken: {exc}") from exc

    await audit("cron_toggle", f"{app_name}:{name}", {"enabled": enabled},
                request.client.host if request.client else "")
    return {"ok": True, "app": app_name, "job": name, "enabled": enabled}
