"""De Grok Bot-managers (zes sinds 27 okt, zeven sinds 3 dec met intelmgr): identiteit, pulse, peer-berichten, harde grenzen.

Luka, 27 okt 2026: dezelfde bots als in Grok Bot, naast de bestaande
24/7-agents, niet in plaats van. staande_diensten.py plant de pulses;
deze module voert ze uit. Geen tweede war room, geen mail, geen orders,
geen geld, geen auto_send_*-vlaggen.
"""
from __future__ import annotations

import logging
import os
import re
from datetime import datetime, timedelta, timezone
from typing import Any

log = logging.getLogger("axe_grok_managers")

GROK_IDS: tuple[str, ...] = (
    "axemanager",
    "projectsmgr",
    "companionmgr",
    "axon",
    "tradingos",
    "northseamgr",
    "intelmgr",
)

BAAS = "axemanager"

AUTO_SEND_VLAGGEN = (
    "auto_send_qualification",
    "auto_reply_nonbinding",
    "auto_send_followups",
)

REPO_SCOPE: dict[str, dict[str, Any]] = {
    "axemanager": {"repos": ["AXE-CORE-"], "tools": "full"},
    "projectsmgr": {"repos": ["AXE-CORE-"], "tools": "write"},
    "companionmgr": {"repos": ["AXE-COMPANION-OS-"], "tools": "write"},
    "axon": {"repos": ["axon-memory"], "supabase": "ktaditgtbubonrahyiig", "tools": "write"},
    "tradingos": {"repos": ["trading-os-app", "axe-trading-core", "TRADING-OS"], "tools": "write"},
    "northseamgr": {"repos": ["AXE-CORE-"], "tools": "read"},
    "intelmgr": {"repos": ["trading-os-app"], "tools": "write"},
}

PULSE_CRON: dict[str, str] = {
    "axemanager": "*/10 * * * *",
    "projectsmgr": "*/15 * * * *",
    "companionmgr": "*/20 * * * *",
    "axon": "*/20 * * * *",
    "tradingos": "*/15 * * * *",
    "northseamgr": "*/15 * * * *",
    "intelmgr": "*/20 * * * *",
}

_SEND_RE = re.compile(
    r"\b(send[-_ ]?email|send[-_ ]?message|verstuur|outbound|smtp|mailgun|sendgrid|imessage|whatsapp)\b",
    re.I,
)
_TRADE_RE = re.compile(
    r"\b(place[-_ ]?order|live[-_ ]?order|broker|metaapi|mt5|open (a )?(long|short)|market order)\b",
    re.I,
)
_MONEY_RE = re.compile(r"\b(wire[-_ ]?transfer|send[-_ ]?money|buy credits|top up|iban|bank details)\b", re.I)
_DEAL_RE = re.compile(
    r"\b(deal go|go/no-go|stage move|close (the )?deal|disclose (identity|counterparty)|auto_disclose)\b",
    re.I,
)
_NON_HUMAN = re.compile(r"manager|service:|bot\b|axe-core|northsea-desk|\bagent\b", re.I)


class Verboden(ValueError):
    """Harde grens: de pulse mag dit niet doen."""

    def __init__(self, code: str, reason: str):
        super().__init__(reason)
        self.code = code
        self.reason = reason


def is_human_principal(principal: str | None, client_id: str | None = None) -> bool:
    """Alleen Luka (allowlist). Een manager keurt nooit zichzelf goed."""
    p = (principal or "").strip().lower()
    c = (client_id or "").strip().lower()
    if not p:
        return False
    if p in GROK_IDS or c in GROK_IDS:
        return False
    if _NON_HUMAN.search(p) or (c and _NON_HUMAN.search(c)):
        return False
    allowed = {
        x.strip().lower()
        for x in os.environ.get("NORTHSEA_HUMAN_PRINCIPALS", "").split(",")
        if x.strip()
    }
    allowed.update({"luka", "claude-ai"})
    return p in allowed


def mag_peer_bericht(from_agent: str, to_agent: str) -> bool:
    if from_agent not in GROK_IDS or to_agent not in GROK_IDS or from_agent == to_agent:
        return False
    if from_agent == BAAS:
        return True
    return to_agent == BAAS


def toets_actie(
    soort: str,
    tekst: str = "",
    *,
    principal: str | None = None,
    client_id: str | None = None,
    bestaande_thread: bool = False,
    luka_ja: bool = False,
) -> None:
    blob = f"{soort} {tekst}".lower()
    if any(v in blob for v in AUTO_SEND_VLAGGEN):
        raise Verboden("auto_send", "Never flip auto_send_* flags.")
    if _TRADE_RE.search(blob) or soort == "live_order":
        raise Verboden("live_trade", "No live trading orders.")
    if _MONEY_RE.search(blob) or soort == "money":
        raise Verboden("money", "No money movement.")
    if _DEAL_RE.search(blob) or soort == "deal_move":
        raise Verboden("deal", "No deal go/no-go, stage move or identity disclosure.")
    if _SEND_RE.search(blob) or soort == "send":
        chase_ok = bestaande_thread and luka_ja and is_human_principal(principal, client_id)
        if not chase_ok:
            if not is_human_principal(principal, client_id):
                raise Verboden(
                    "not_human",
                    "Sends need Luka (is_human). Managers cannot approve themselves.",
                )
            raise Verboden(
                "send",
                "No out-of-plan send. Existing-thread chase only after Luka's own yes.",
            )


def _rijen(db: Any, tabel: str, kolommen: str, limiet: int = 200, **eq: Any) -> list[dict[str, Any]]:
    try:
        q = db.table(tabel).select(kolommen)
        for k, v in eq.items():
            q = q.eq(k, v)
        return q.limit(limiet).execute().data or []
    except Exception as exc:  # noqa: BLE001
        log.warning("grok: %s onleesbaar (%s)", tabel, exc)
        return []


def _schrijf(db: Any, tabel: str, rij: dict[str, Any]) -> dict[str, Any] | None:
    try:
        data = db.table(tabel).insert(rij).execute().data or []
        return data[0] if data else rij
    except Exception as exc:  # noqa: BLE001
        log.warning("grok: kon %s niet schrijven (%s)", tabel, exc)
        return None


def stuur_bericht(db: Any, from_agent: str, to_agent: str, kind: str, body: str) -> dict[str, Any] | None:
    if not mag_peer_bericht(from_agent, to_agent):
        raise Verboden("peer", f"{from_agent} may not message {to_agent}")
    toets_actie(kind, body)
    return _schrijf(db, "core_manager_messages", {
        "from_agent": from_agent,
        "to_agent": to_agent,
        "kind": kind,
        "body": body[:4000],
    })


def inbox(db: Any, agent: str) -> list[dict[str, Any]]:
    return [
        r for r in _rijen(db, "core_manager_messages", "id,from_agent,to_agent,kind,body,created_at,read_at", limiet=80)
        if r.get("to_agent") == agent and not r.get("read_at")
    ]


def _les_schrijven(db: Any, agent: str, les: str) -> str:
    """Alleen een échte les, via het geheugenhek (cap 120, geen HOLD/cycle)."""
    if not les or not les.strip():
        return "leeg"
    try:
        from memory_schrijfhek import inhoud_hash, mag_schrijven
    except Exception:  # noqa: BLE001
        return "hek_ontbreekt"
    reden = mag_schrijven(key=f"mgr:{agent}:les", content=les)
    if reden != "ok":
        return reden
    h = inhoud_hash(les)
    _schrijf(db, "memory", {
        "agent": f"axe_{agent}",
        "kind": "lesson",
        "key": f"mgr:{agent}:les:{h}",
        "content": les.strip()[:2000],
        "source": f"standing:{agent}",
        "metadata": {"agentId": agent, "kind": "lesson"},
    })
    return "ok"


OPNIEUW_VRAGEN_NA = timedelta(hours=24)


def _recent_beantwoord(db: Any, titel: str, nu: datetime | None = None) -> bool:
    grens = ((nu or datetime.now(timezone.utc)) - OPNIEUW_VRAGEN_NA).isoformat()
    try:
        rijen = (db.table("core_approvals").select("id").eq("title", titel)
                 .neq("status", "pending").gte("created_at", grens).limit(1).execute().data) or []
    except Exception:  # noqa: BLE001 -- bij twijfel liever vragen dan zwijgen
        return False
    return bool(rijen)


def _vraag_luka(db: Any, agent: str, wat: str, waarom: str) -> None:
    """Zet een echte core_approvals-rij klaar. Managers keuren dit niet zelf."""
    toets_actie("ask", wat)
    bestaande = _rijen(db, "core_approvals", "id,title,status", status="pending")
    if any((r.get("title") or "") == wat for r in bestaande):
        return
    # Al beantwoord in de laatste 24 uur (door Luka of door het beleid): niet
    # elke pulse opnieuw vragen. 17 nov: 53x dezelfde vraag op één dag.
    if _recent_beantwoord(db, wat):
        return
    taak = _schrijf(db, "core_tasks", {
        "title": wat,
        "status": "waiting_approval",
        "assignee": agent,
        "capability": "task_manage",
        "source_app": "axe_core",
        "metadata": {"agent": agent, "goedkeuring": "nodig", "manager": True},
        "goal": waarom,
    })
    taak_id = (taak or {}).get("id")
    # Via de ene helper die de planner en de crews ook gebruiken. Hier stond
    # een eigen insert met de kolommen `wat` en `waarom`, die core_approvals
    # niet heeft: de insert faalde stil (_schrijf slikt fouten), dus sinds
    # 27 okt heeft geen manager ooit een kaart bij Luka kunnen neerleggen.
    # Gevonden 6 nov: de NorthSea-melding kwam wel, de kaart niet.
    if not taak_id:
        return
    from goedkeuring_melding import vraag_luka
    vraag_luka(
        db, taak_id,
        titel=wat, detail=waarom, kind="manager_ask",
        requested_by=agent, metadata={"agent": agent, "manager": True},
    )
    # 18 nov, Luka: "ik moet het in me gesprek met een manager kunnen doen ...
    # net als dat jij zoiets vraagt en ik het hier goed keur". Een vraag die
    # écht bij Luka blijft (het beleid keurt hem niet zelf goed) staat nu ook als
    # bericht in het gesprek van deze manager. 'ja'/'nee' daar beslist hem
    # (ManagersDesk: followupIsAkkoord + beslisAgentOk).
    try:
        from beslis_beleid import ACTIE_ASK, beslis_goedkeuring
        if beslis_goedkeuring({"kind": "manager_ask", "title": wat, "detail": waarom}).actie == ACTIE_ASK:
            import manager_draad as md
            md.vertel_luka(db, agent, vraag_tekst(wat, waarom))
    except Exception:  # noqa: BLE001 -- een chatregel mag de vraag zelf nooit breken
        log.warning("%s: vraag niet in het gesprek gezet", agent)


def vraag_tekst(wat: str, waarom: str) -> str:
    """De vraag zoals een collega hem stelt: wat, waarom, en hoe je antwoordt."""
    wat = " ".join(str(wat or "").split()).rstrip(".")
    waarom = " ".join(str(waarom or "").split())
    return (f"Vraag aan jou: {wat}.\n\n{waarom}\n\n"
            "Zeg hier gewoon 'ja' of 'nee', dan regel ik de rest.").replace("\n\n\n\n", "\n\n")


def _laatste_rapporten(db: Any) -> dict[str, dict[str, Any]]:
    uit: dict[str, dict[str, Any]] = {}
    for m in GROK_IDS:
        if m == BAAS:
            continue
        try:
            rij = (db.table("core_manager_messages").select("body,created_at").eq("from_agent", m)
                   .eq("to_agent", BAAS).eq("kind", "report").order("created_at", desc=True)
                   .limit(1).execute().data) or []
        except Exception:  # noqa: BLE001
            rij = []
        if rij:
            uit[m] = rij[0]
    return uit


def _sluit_opgeloste_vragen(db: Any, vragen: list[dict[str, Any]], rapporten: dict[str, dict[str, Any]],
                            nu: datetime) -> list[dict[str, Any]]:
    """Wat de baas zelf mag: een manager-vraag die de manager niet meer meldt
    van Luka's lijst halen. 9 nov stond "er komt geen mail meer binnen" er
    nog, drie dagen nadat de mail weer binnenkwam."""
    import baas_bewaker as bb
    gesloten = []
    for v in bb.opgeloste_vragen(vragen, rapporten, nu):
        reden = f"{v.get('requested_by')} meldt dit niet meer (rapport {rapporten[v['requested_by']].get('created_at')})"
        meta = v.get("metadata") if isinstance(v.get("metadata"), dict) else {}
        try:
            db.table("core_approvals").update({
                "status": "expired",
                "metadata": {**meta, "gesloten_door": BAAS, "reden": reden, "gesloten_op": nu.isoformat()},
            }).eq("id", v["id"]).eq("status", "pending").execute()
            if v.get("task_id"):
                db.table("core_tasks").update({"status": "cancelled"}).eq("id", v["task_id"]) \
                    .eq("status", "waiting_approval").execute()
            gesloten.append(v)
        except Exception as exc:  # noqa: BLE001
            log.warning("axemanager: kon vraag %s niet sluiten (%s)", v.get("id"), exc)
    return gesloten


def _axe_overzicht(db: Any, nu: datetime, axe_vragen: int, managers_ok: bool, ophaler: Any = None) -> bool:
    """AXE Core zelf (agent `axe`) vertelt Luka hoe het staat; zie axe_overzicht.py."""
    import axe_overzicht as ao
    try:
        laatste = (db.table("core_manager_messages").select("created_at").eq("from_agent", ao.AXE)
                   .eq("to_agent", "luka").order("created_at", desc=True).limit(1).execute().data) or []
        t = datetime.fromisoformat(str(laatste[0]["created_at"]).replace("Z", "+00:00")) if laatste else None
    except Exception:  # noqa: BLE001
        t = None
    if not ao.mag_nu(t, nu):
        return False
    ns: int | None = None
    eerst = ""
    try:
        import northsea_bewaker as bewaker
        _, ops, _ = bewaker.haal(ophaler)
        goed = ops.get("approval_required") or {}
        ns = int(goed.get("count") or 0)
        eerst = next((str(i.get("subject") or "")[:90] for i in (goed.get("items") or []) if i.get("subject")), "")
    except Exception as exc:  # noqa: BLE001 -- dan zegt het bericht dat de telling ontbreekt
        log.warning("axe: northsea niet gelezen voor overzicht (%s)", exc)
    begin = nu.replace(hour=0, minute=0, second=0, microsecond=0).isoformat()
    try:
        zelf = len((db.table("core_approvals").select("id").eq("decided_by", "axe").eq("status", "approved")
                    .gte("decided_at", begin).limit(500).execute().data) or [])
    except Exception:  # noqa: BLE001
        zelf = 0
    import manager_draad as md
    return md.vertel_luka(db, ao.AXE, ao.tekst(ao.Stand(axe_vragen, ns, eerst, zelf, managers_ok)))


def run_axemanager(db: Any, nu: datetime) -> dict[str, Any]:
    """Baas: ziet of de managers zelf draaien, haalt vragen die opgelost zijn
    van Luka's lijst, en zegt alleen iets als er iets verandert."""
    import baas_bewaker as bb
    vragen = _rijen(db, "core_approvals", "id,title,status,kind,requested_by,task_id,metadata,created_at",
                    status="pending")
    roosters = _rijen(db, "core_schedules", "name,job_key,enabled,last_status,consecutive_failures,last_run_at",
                      limiet=500)
    rapporten = _laatste_rapporten(db)
    gesloten = _sluit_opgeloste_vragen(db, vragen, rapporten, nu)
    weg = {v.get("id") for v in gesloten}
    open_vragen = [v for v in vragen if v.get("id") not in weg]

    bevindingen = bb.beoordeel(roosters, tuple(m for m in GROK_IDS if m != BAAS), nu)
    voor_luka = [b for b in bevindingen if b.voor == "luka"]
    for b in voor_luka:
        _eerst_zelf(db, BAAS, b, nu)

    # Geen directives meer elke pulse: 720 per dag "stuur niets" was ruis in
    # het gesprek dat Luka leest. Ongelezen rapporten worden wel gelezen.
    for r in inbox(db, BAAS):
        try:
            db.table("core_manager_messages").update({"read_at": nu.isoformat()}).eq("id", r["id"]).execute()
        except Exception:  # noqa: BLE001
            pass

    delen = [b.titel for b in bevindingen]
    if gesloten:
        delen.insert(0, "opgelost en van je lijst gehaald: " + "; ".join(str(v.get("title")) for v in gesloten))
    aanbeveling = (f"Aanbeveling: {len(open_vragen)} vragen wachten op jou"
                   + ("; " + "; ".join(delen) if delen else "; alle managers draaien") + ".")
    gerapporteerd = False
    if gesloten:
        # Eén keer per gesloten vraag, zodat Luka in het managersgesprek ziet
        # waarom een kaart verdween. (Baas -> baas valt buiten mag_peer_bericht.)
        toets_actie("report", aanbeveling)
        gerapporteerd = _schrijf(db, "core_manager_messages", {
            "from_agent": BAAS, "to_agent": BAAS, "kind": "report", "body": aanbeveling[:4000],
        }) is not None
    chat = _chat_met_luka(
        db, BAAS, bevindingen,
        gedaan=[f"Vraag '{v.get('title')}' van je lijst gehaald: de manager die hem stelde meldt het niet meer"
                for v in gesloten],
        rustig=(f"Alle managers draaien. Er wachten {len(open_vragen)} vragen van de managers op jou."
                if open_vragen else "Alle managers draaien. De managers zelf hebben geen open vraag aan jou; "
                "wat er per app op je wacht (zoals de NorthSea-desk) staat in het gesprek met die manager."))
    overzicht = _axe_overzicht(db, nu, len(open_vragen), managers_ok=not voor_luka)
    return {
        "job": "orchestrate managers",
        "overzicht": overzicht,
        "aanbeveling": aanbeveling,
        "pending_ok": len(open_vragen),
        "gesloten": [v.get("title") for v in gesloten],
        "voor_luka": [b.code for b in voor_luka],
        "bevindingen": [b.code for b in bevindingen],
        "gerapporteerd": gerapporteerd,
        "chat": chat,
        "taal": "nl",
    }


OPEN_TAAK = ("pending", "queued", "retrying", "waiting_approval", "planning", "running", "in_progress", "verifying")


def _open_taken(db: Any) -> list[dict[str, Any]]:
    """Alleen de open rijen. Zonder filter las de manager 200 willekeurige van
    ruim 2.200 taken (vooral oude afgeronde) en telde daarop."""
    try:
        return (db.table("core_tasks").select("id,status,assignee,title,capability,created_at,updated_at,metadata,"
                                              "attempt,max_attempts")
                .in_("status", list(OPEN_TAAK)).limit(1000).execute().data) or []
    except Exception as exc:  # noqa: BLE001
        log.warning("grok: open taken onleesbaar (%s)", exc)
        return []


def _rapporteer_bij_verandering(db: Any, agent: str, body: str) -> bool:
    """Een rapport aan de baas alleen als het iets nieuws zegt.

    Elk kwartier "31 open rows" is ruis in het managersgesprek dat Luka leest.
    """
    try:
        eerdere = (db.table("core_manager_messages").select("body,created_at").eq("from_agent", agent)
                   .eq("to_agent", BAAS).eq("kind", "report").order("created_at", desc=True)
                   .limit(1).execute().data) or []
    except Exception:  # noqa: BLE001 -- liever één rapport te veel dan stil
        eerdere = []
    if eerdere and (eerdere[0].get("body") or "").strip() == body.strip():
        return False
    stuur_bericht(db, agent, BAAS, "report", body)
    return True


def _met_sleutels(db: Any, app: str, body: str) -> str:
    """Rapport plus één zin over kapotte sleutels van deze app (sleutels.py).

    Alleen als er iets kapot is, en het rapport verandert alleen als dat
    verandert: geen ruis, wel één bericht zodra een sleutel stuk gaat."""
    try:
        import sleutels
        regel = sleutels.manager_regel(db, app)
    except Exception:  # noqa: BLE001
        regel = ""
    return f"{body} {regel}." if regel else body


def _chat_met_luka(db: Any, agent: str, bevindingen: list[Any], gedaan: list[str] | None = None,
                   app: str | None = None, rustig: str | None = None) -> bool:
    """Zelfde pulse, nu ook als gewoon chatbericht aan Luka (manager_draad.py).

    Wat Luka moet doen (voor == "luka") staat bovenaan onder "nodig"; de rest
    onder "zie ik". Kapotte sleutels van de eigen app horen bij "nodig". Alleen
    als het anders is dan het vorige bericht van deze manager."""
    try:
        import manager_draad as md
        # Wat de manager eerst zelf probeert, is (nog) niet iets voor Luka: dat
        # staat onder "gedaan" tot de poging mislukt en er een vraag bij Luka ligt.
        try:
            open_vragen = {str(r.get("title") or ""): str(r.get("detail") or "")
                           for r in _rijen(db, "core_approvals", "title,detail,status", status="pending")}
        except Exception:  # noqa: BLE001
            open_vragen = {}
        zelf = [b for b in bevindingen if b.voor == "luka" and b.code in ZELF_PROBEREN and b.titel not in open_vragen]
        # 16 nov: de vraag na een eigen poging zegt wát hij vond ("tegoed op");
        # in de chat stond alleen de kale bevinding. Dan de tekst van de vraag.
        nodig = [f"{b.titel}. {open_vragen.get(b.titel) or b.detail}".strip()
                 for b in bevindingen if b.voor == "luka" and b not in zelf]
        gedaan = list(gedaan or []) + [_zelf_regel(db, agent, b) for b in zelf]
        gezien = [f"{b.titel}. {b.detail}".strip() for b in bevindingen if b.voor != "luka"]
        if app:
            import sleutels
            for r in sleutels.problemen(sleutels.lees(db), app):
                if _sleutel_technisch(r):
                    # 16 nov: "dax-developer-01 login broken (DAX is in error: installing
                    # dax-routine failed: ssh ...)" is geen login van Luka maar een kapotte
                    # installatie. Eerst zelf; pas als dat niet lukt een vraag.
                    import northsea_bewaker as nb
                    naam = r.split(" ", 1)[0]
                    b = nb.Bevinding(code="sleutel_technisch", voor="luka", titel=f"Sleutel {naam} werkt niet", detail=r)
                    if _eerst_zelf(db, agent, b, datetime.now(timezone.utc)) == "luka":
                        nodig.append(f"{b.titel}. {open_vragen.get(b.titel) or r}")
                    else:
                        gedaan.append(_zelf_regel(db, agent, b))
                else:
                    nodig.append(f"Sleutel {r}")
        tekst = md.bericht(gedaan or [], gezien, nodig, rustig or "Alles loopt, ik hoef je nergens voor.")
        return md.vertel_luka(db, agent, tekst)
    except Exception:  # noqa: BLE001 -- de chat mag de pulse nooit breken
        return False


# ── Eerst zelf proberen (16 nov) ──────────────────────────────────────────
# Luka: AXE moet "dingen uit zichzelf kunnen ... zonder dat ik alles moet
# approven". Een manager die een technisch probleem ziet, zet eerst een taak
# voor zichzelf uit (logs lezen, oorzaak zoeken, binnen de regels repareren,
# verslag doen). Pas als dat niet lukt -- de poging faalde, of twee pogingen
# op een dag hielpen niet -- vraagt hij Luka, met erbij wat hij probeerde.
ZELF_PROBEREN = frozenset({
    # Niet inbound_stil: daarvoor is Luka's testmail nodig (de mailroute-stap).
    "planner_fout", "motor_stil", "manager_stil", "manager_faalt",
    "jobs_falen", "jobs_achter", "wachtrij_vast", "actief_vast",
    "limiet_vol_door_notities", "ruis_in_geheugen", "sleutel_technisch",
})
ZELF_OPNIEUW_NA = timedelta(hours=6)
ZELF_MAX_PER_DAG = 2
_ZELF_KLAAR_MIS = ("failed", "blocked", "cancelled")


def _sleutel_technisch(regel: str) -> bool:
    laag = regel.lower()
    if any(w in laag for w in ("logged out", "not logged in", "login required", "missing (")):
        return False
    return any(w in laag for w in ("error", "failed", "exited", "timeout", "time-out"))


def _zelf_titel(b: Any) -> str:
    return f"Zelf oplossen: {b.titel}"[:200]


def _pogingen(db: Any, agent: str, b: Any) -> list[dict[str, Any]]:
    try:
        return (db.table("core_tasks").select("id,status,created_at,result,error")
                .eq("assignee", agent).eq("title", _zelf_titel(b))
                .order("created_at", desc=True).limit(5).execute().data) or []
    except Exception:  # noqa: BLE001
        return []


def _samenvatting(p: dict[str, Any] | None) -> str:
    if not p:
        return ""
    r, e = p.get("result"), p.get("error")
    wat = str(r.get("summary") or "") if isinstance(r, dict) else ""
    return wat or (str(e.get("message") or "") if isinstance(e, dict) else "")


# 16 nov, eerste echte poging: companionmgr vond in 2 minuten dat de testjobs
# falen op opgebruikt OpenAI/Gemini-tegoed en schreef "Luka must add credits".
# Daarna stond er nog uren "Ik ben zelf bezig" in de chat. Zegt de poging zelf
# dat Luka nodig is, dan meteen naar Luka -- niet 6 uur wachten op een herkansing.
_LUKA_NODIG = re.compile(r"\bluka\b|\byou must\b|\bneeds? (?:a |your )?(?:login|payment|credits?|decision)|"
                         r"\b(?:add|top up) (?:credits?|funds)\b|\bbilling\b", re.I)


def _zelf_regel(db: Any, agent: str, b: Any) -> str:
    laatste = next(iter(_pogingen(db, agent, b)), None)
    if laatste and laatste.get("status") not in OPEN_TAAK and (wat := _samenvatting(laatste)):
        return f"Zelf bekeken: {b.titel.rstrip('.')}. Wat ik vond: {wat[:300]}"
    return f"Ik ben zelf bezig met: {b.titel.rstrip('.')}; lukt het niet, dan vraag ik het je"


def _eerst_zelf(db: Any, agent: str, b: Any, nu: datetime) -> str:
    """'zelf' (taak uitgezet), 'bezig', 'wacht' (net geprobeerd) of 'luka' (gevraagd)."""
    if b.code not in ZELF_PROBEREN:
        _vraag_luka(db, agent, b.titel, b.detail)
        return "luka"
    pogingen = _pogingen(db, agent, b)
    if any(p.get("status") in OPEN_TAAK for p in pogingen):
        return "bezig"

    def _tijd(p: dict[str, Any]) -> datetime | None:
        try:
            t = datetime.fromisoformat(str(p.get("created_at")).replace("Z", "+00:00"))
        except ValueError:
            return None
        return t if t.tzinfo else t.replace(tzinfo=timezone.utc)

    vandaag = [p for p in pogingen if (t := _tijd(p)) and nu - t < timedelta(hours=24)]
    laatste = vandaag[0] if vandaag else None
    wat = _samenvatting(laatste)
    if laatste and _LUKA_NODIG.search(wat):
        _vraag_luka(db, agent, b.titel, f"{b.detail} Ik heb zelf gekeken; hier ben jij voor nodig: {wat[:400]}".strip())
        return "luka"
    if laatste and (laatste.get("status") in _ZELF_KLAAR_MIS or len(vandaag) >= ZELF_MAX_PER_DAG):
        _vraag_luka(db, agent, b.titel, (f"{b.detail} Ik heb het {len(vandaag)}x zelf geprobeerd; "
                                         f"het lukte niet. Laatste poging: {wat[:300] or laatste.get('status')}.").strip())
        return "luka"
    if laatste and (t := _tijd(laatste)) and nu - t < ZELF_OPNIEUW_NA:
        return "wacht"
    _schrijf(db, "core_tasks", {
        "title": _zelf_titel(b),
        "goal": (f"You are {agent}, one of the AXE managers. Your 24/7 round found a problem: {b.titel}. {b.detail}\n"
                 "Fix it yourself if you can: read the relevant logs and state, find the root cause, and apply a fix "
                 "that stays inside your normal tools and limits (no mail, no money, no orders, no approvals on "
                 "Luka's behalf, no deploys to production). If a fix needs Luka (a login, a decision, a payment), "
                 "say exactly what he must do. End with what you found, what you changed, and whether it is solved."),
        "status": "queued", "priority": "high", "source_app": "axe_core",
        "requested_by": agent, "capability": "agentic", "assignee": agent,
        "metadata": {"agent": agent, "manager": True, "zelf_fix": b.code, "app": "axe_core"},
        "created_at": nu.isoformat(),
    })
    return "zelf"


def _dagoverzicht(db: Any, nu: datetime, naam: str, bevindingen: list[Any]) -> bool:
    if not _dagoverzicht_tijd(nu):
        return False
    try:
        from goedkeuring_melding import schrijf_goedkeuring_melding
        regels = [f"{b.titel}. {b.detail}".strip() for b in bevindingen][:5]
        # Zelfde kop binnen 24 uur = geen tweede (ontdubbeling in de melding).
        return schrijf_goedkeuring_melding(
            db, f"{naam} vandaag {nu.strftime('%d-%m')}", " | ".join(regels) or "Niets dat op jou wacht.") is not None
    except Exception:  # noqa: BLE001
        return False


def _ruim_dubbele_voorstellen_op(db: Any, rijen: list[dict[str, Any]], nu: datetime) -> list[dict[str, Any]]:
    """Wat de manager zelf mag oplossen: dubbele `pending`-voorstellen.

    Alleen voorstellen die nog niemand oppakte; de nieuwste blijft staan, de
    rest wordt `cancelled` met de reden erbij (terug te zetten als het fout was).
    """
    import projecten_bewaker as pb
    opgeruimd = []
    for r in pb.dubbele_voorstellen(rijen)[:pb.MAX_OPRUIMEN_PER_PULSE]:
        meta = r.get("metadata") if isinstance(r.get("metadata"), dict) else {}
        try:
            db.table("core_tasks").update({
                "status": "cancelled",
                "metadata": {**meta, "opgeruimd_door": "projectsmgr", "reden": "dubbel voorstel",
                             "opgeruimd_op": nu.isoformat()},
            }).eq("id", r["id"]).eq("status", "pending").execute()
            opgeruimd.append(r)
        except Exception as exc:  # noqa: BLE001
            log.warning("projectsmgr: kon dubbel voorstel %s niet opruimen (%s)", r.get("id"), exc)
    return opgeruimd


def _archiveer_verouderde_voorstellen(db: Any, rijen: list[dict[str, Any]], nu: datetime) -> list[dict[str, Any]]:
    """Planner-voorstellen die een maand niemand oppakte: zelf archiveren (16 nov)."""
    import projecten_bewaker as pb
    gedaan = []
    for r in pb.verouderde_voorstellen(rijen, nu)[:20]:
        meta = r.get("metadata") if isinstance(r.get("metadata"), dict) else {}
        try:
            db.table("core_tasks").update({
                "status": "cancelled",
                "metadata": {**meta, "opgeruimd_door": "projectsmgr", "reden": "verouderd voorstel: een maand niemand opgepakt",
                             "opgeruimd_op": nu.isoformat(), "terugzetten": "status weer op pending"},
            }).eq("id", r["id"]).eq("status", "pending").execute()
            gedaan.append(r)
        except Exception as exc:  # noqa: BLE001
            log.warning("projectsmgr: kon voorstel %s niet archiveren (%s)", r.get("id"), exc)
    return gedaan


def _taken_met_open_kaart(db: Any) -> set[str] | None:
    try:
        res = db.table("core_approvals").select("task_id").eq("status", "pending").limit(500).execute()
    except Exception as exc:  # noqa: BLE001 -- niet kunnen kijken = niets sluiten
        log.warning("projectsmgr: core_approvals niet leesbaar (%s)", exc)
        return None
    return {str(r.get("task_id")) for r in (res.data or []) if r.get("task_id")}


def _sluit_wees_wachters(db: Any, rijen: list[dict[str, Any]], nu: datetime) -> list[dict[str, Any]]:
    """waiting_approval zonder kaart: niemand kan ja zeggen, dus zelf sluiten (16 nov)."""
    import projecten_bewaker as pb
    met_kaart = _taken_met_open_kaart(db)
    if met_kaart is None:
        return []
    gedaan = []
    for r in pb.wees_wachters(rijen, met_kaart, nu)[:20]:
        meta = r.get("metadata") if isinstance(r.get("metadata"), dict) else {}
        try:
            db.table("core_tasks").update({
                "status": "cancelled",
                "metadata": {**meta, "opgeruimd_door": "projectsmgr",
                             "reden": "wachtte op een ja, maar de goedkeuringskaart ontbrak of was verlopen",
                             "opgeruimd_op": nu.isoformat(), "terugzetten": "status weer op waiting_approval en een nieuwe kaart vragen"},
            }).eq("id", r["id"]).eq("status", "waiting_approval").execute()
            gedaan.append(r)
        except Exception as exc:  # noqa: BLE001
            log.warning("projectsmgr: kon wees-taak %s niet sluiten (%s)", r.get("id"), exc)
    return gedaan


def _faal_vastgelopen_taken(db: Any, rijen: list[dict[str, Any]], nu: datetime) -> list[dict[str, Any]]:
    """ACTIEF-taken die al > ACTIEF_DOOD_NA geen beweging maken: zelf force-failen.

    23 nov: een self-fix-taak (`_eerst_zelf`) kan een vastgelopen rij in
    core_tasks nooit zelf sluiten -- hij heeft geen schrijfrecht op die tabel,
    alleen run_shell/read_file/write_file. Zonder dit bleef "actief_vast" dus
    elke pulse opnieuw dezelfde onuitvoerbare taak uitzetten. Terug op
    'failed' is veilig: `claim_next_core_task` claimt nooit een 'failed'-rij,
    en de metadata wijst terug hoe je hem herstart als het toch een levende
    taak was.
    """
    import projecten_bewaker as pb
    gedaan = []
    for r in pb.vastgelopen_actieve_taken(rijen, nu)[:pb.MAX_OPRUIMEN_PER_PULSE]:
        meta = r.get("metadata") if isinstance(r.get("metadata"), dict) else {}
        try:
            db.table("core_tasks").update({
                "status": "failed",
                "error": {"code": "stuck_no_progress",
                          "message": f"projectsmgr: geen beweging na {pb._duur(pb._leeftijd(r, nu))}, force-failed"},
                "metadata": {**meta, "opgeruimd_door": "projectsmgr", "reden": "vastgelopen: geen beweging, nooit afgesloten",
                             "opgeruimd_op": nu.isoformat(), "terugzetten": "status weer op queued om opnieuw te proberen"},
            }).eq("id", r["id"]).eq("status", r["status"]).execute()
            gedaan.append(r)
        except Exception as exc:  # noqa: BLE001
            log.warning("projectsmgr: kon vastgelopen taak %s niet force-failen (%s)", r.get("id"), exc)
    return gedaan


def _geef_poging_terug(db: Any, rijen: list[dict[str, Any]], nu: datetime) -> list[dict[str, Any]]:
    """Wachtrij-taken zonder pogingen krijgen er één terug, zodat de worker ze weer pakt."""
    import projecten_bewaker as pb
    gedaan = []
    for r in pb.zonder_pogingen(rijen)[:25]:
        meta = r.get("metadata") if isinstance(r.get("metadata"), dict) else {}
        maxi = int(r.get("max_attempts") or 3)
        try:
            rij = db.table("core_tasks").update({
                "attempt": max(0, maxi - 1),
                "next_attempt_at": nu.isoformat(),
                "metadata": {**meta, "poging_terug": {"door": "projectsmgr", "op": nu.isoformat(),
                                                      "was": int(r.get("attempt") or 0)}},
            }).eq("id", r["id"]).eq("status", r["status"]).eq("attempt", r.get("attempt")).execute().data
            if rij:
                gedaan.append(r)
                db.table("core_task_events").insert({
                    "task_id": r["id"], "event_type": "task.unstuck", "actor_type": "system",
                    "actor_id": "projectsmgr",
                    "message": "In the queue with no attempts left; gave one back so a worker picks it up.",
                }).execute()
        except Exception as exc:  # noqa: BLE001
            log.warning("projectsmgr: kon poging niet teruggeven aan %s (%s)", r.get("id"), exc)
    return gedaan


def run_projectsmgr(db: Any, nu: datetime) -> dict[str, Any]:
    """Eigenaar van de takenlijst: ziet wat stilstaat, ruimt dubbels op, roept
    Luka alleen voor wat hij zelf niet kan oplossen."""
    import projecten_bewaker as pb
    rijen = _open_taken(db)
    opgeruimd = _ruim_dubbele_voorstellen_op(db, rijen, nu)
    weg = {r.get("id") for r in opgeruimd}
    rijen = [r for r in rijen if r.get("id") not in weg]
    gearchiveerd = _archiveer_verouderde_voorstellen(db, rijen, nu)
    wees = _sluit_wees_wachters(db, rijen, nu)
    vastgelopen = _faal_vastgelopen_taken(db, rijen, nu)
    terug = _geef_poging_terug(db, rijen, nu)
    weg = {r.get("id") for r in gearchiveerd} | {r.get("id") for r in wees} | {r.get("id") for r in vastgelopen}
    rijen = [r for r in rijen if r.get("id") not in weg]

    bevindingen = pb.beoordeel(rijen, nu)
    voor_luka = [b for b in bevindingen if b.voor == "luka"]
    for b in voor_luka:
        _eerst_zelf(db, "projectsmgr", b, nu)
    overzicht = _dagoverzicht(db, nu, "Taken", bevindingen)

    delen = [b.titel for b in bevindingen]
    if opgeruimd:
        delen.insert(0, f"{len(opgeruimd)} dubbele voorstellen opgeruimd")
    gerapporteerd = _rapporteer_bij_verandering(
        db, "projectsmgr", _met_sleutels(
            db, "AXE Core", "Taken: " + ("; ".join(delen) if delen else "niets staat stil") + "."))
    chat = _chat_met_luka(
        db, "projectsmgr", bevindingen,
        gedaan=([f"{len(opgeruimd)} dubbele voorstellen opgeruimd"] if opgeruimd else []) + (
            [f"{len(gearchiveerd)} verouderde voorstellen gearchiveerd (een maand niemand opgepakt, terug te zetten): "
             + "; ".join(str(r.get('title'))[:60] for r in gearchiveerd[:3])] if gearchiveerd else []) + (
            [f"{len(wees)} taken gesloten die op jouw ja wachtten zonder dat er een kaart was (je kon ze nergens goedkeuren): "
             + "; ".join(str(r.get('title'))[:60] for r in wees[:3])] if wees else []) + (
            [f"{len(vastgelopen)} vastgelopen taken force-failed (geen beweging, terug te zetten op queued): "
             + "; ".join(str(r.get('title'))[:60] for r in vastgelopen[:3])] if vastgelopen else []) + (
            [f"{len(terug)} taken in de wachtrij hadden geen poging meer (pakte niemand op); één teruggegeven: "
             + "; ".join(str(r.get('title'))[:60] for r in terug[:3])] if terug else []), app="AXE Core",
        rustig="Op de takenlijst staat niets stil.")
    return {
        "job": "projects and tasks",
        "open": len(rijen),
        "voor_luka": [b.code for b in voor_luka],
        "bevindingen": [b.code for b in bevindingen],
        "opgeruimd": len(opgeruimd),
        "gearchiveerd": len(gearchiveerd),
        "wees_gesloten": len(wees),
        "vastgelopen_gefaald": len(vastgelopen),
        "poging_terug": len(terug),
        "chat": chat,
        "dagoverzicht": overzicht,
        "gerapporteerd": gerapporteerd,
        "directives": len(inbox(db, "projectsmgr")),
    }


ROOSTER_KOLOMMEN = ("id,name,app,job_key,enabled,last_status,last_result,consecutive_failures,"
                   "next_run_at,last_run_at,lease_owner,lease_until,metadata")


def _herkans_vroeg(db: Any, rijen: list[dict[str, Any]], nu: datetime) -> list[dict[str, Any]]:
    """Wat de manager zelf mag oplossen: na een tijdelijke fout (502, time-out)
    de terugval-rust van de planner inkorten, één keer per uur per job.

    8 nov: een databasestoring van een uur hield de NorthSea-motor door de
    6-uursrust tot 14:13 stil. De job blijft dezelfde job met dezelfde grenzen.
    """
    import roosters_bewaker as rb
    gedaan = []
    for r in rb.herkansen(rijen, nu):
        meta = r.get("metadata") if isinstance(r.get("metadata"), dict) else {}
        try:
            db.table("core_schedules").update({
                "next_run_at": nu.isoformat(),
                "metadata": {**meta, "vroeg_herkanst_op": nu.isoformat(), "vroeg_herkanst_door": "companionmgr"},
            }).eq("id", r["id"]).eq("enabled", True).execute()
            gedaan.append(r)
        except Exception as exc:  # noqa: BLE001
            log.warning("companionmgr: kon %s niet herkansen (%s)", r.get("job_key"), exc)
    return gedaan


def _bridge_meting() -> dict[str, Any]:
    """Eén echte meting (mt5_bridge_status.meet): health-adres, geen sleutel."""
    import asyncio

    import httpx

    import mt5_bridge_status as mbs

    async def _meet() -> dict[str, Any]:
        async with httpx.AsyncClient() as client:
            return await mbs.meet(client)
    return asyncio.run(_meet())


def _bridge_wacht(db: Any, nu: datetime) -> list[Any]:
    """MT5-bridge: weg, terug, of trading uit (mt5_bridge_status.wacht).

    Alleen lezen; aan de bridge zelf verandert niets. Een meetfout mag de
    pulse nooit breken: dan zeggen we niets."""
    import roosters_bewaker as rb
    import mt5_bridge_status as mbs
    try:
        meting = _bridge_meting()
        eerdere = (db.table("core_manager_messages").select("body").eq("from_agent", "companionmgr")
                   .eq("to_agent", BAAS).eq("kind", "report").order("created_at", desc=True)
                   .limit(1).execute().data) or []
        vorige = str((eerdere[0] if eerdere else {}).get("body") or "")
        return [rb.Bevinding(code=c, voor="info", titel=t, detail=d) for c, t, d in mbs.wacht(meting, vorige, nu)]
    except Exception as exc:  # noqa: BLE001
        log.warning("companionmgr: bridge-wacht mislukt (%s)", exc)
        return []


def run_companionmgr(db: Any, nu: datetime) -> dict[str, Any]:
    """Eigenaar van de vaste jobs: ziet wat faalt of blijft liggen, herkanst
    na een tijdelijke storing, roept Luka alleen als het blijft falen."""
    import roosters_bewaker as rb
    rijen = _rijen(db, "core_schedules", ROOSTER_KOLOMMEN, limiet=500)
    herkanst = _herkans_vroeg(db, rijen, nu)
    bevindingen = rb.beoordeel(rijen, nu)
    voor_luka = [b for b in bevindingen if b.voor == "luka"]
    for b in voor_luka:
        _eerst_zelf(db, "companionmgr", b, nu)
    # Trading Team: NO-DATA-reeks en stille runner, als directe warning (17 nov).
    try:
        trading = rb.trading_ronde(db, rijen, nu)
    except Exception as exc:  # noqa: BLE001 — mag de pulse nooit breken
        trading = {"error": str(exc)[:200]}
    bevindingen = bevindingen + _bridge_wacht(db, nu)
    overzicht = _dagoverzicht(db, nu, "Vaste jobs", bevindingen)

    delen = [b.titel for b in bevindingen]
    if herkanst:
        delen.insert(0, "nu opnieuw gestart: " + ", ".join(str(r.get("name") or r.get("job_key")) for r in herkanst))
    gerapporteerd = _rapporteer_bij_verandering(
        db, "companionmgr", _met_sleutels(
            db, "AXE Companion", "Vaste jobs: " + ("; ".join(delen) if delen else "alles draait") + "."))
    chat = _chat_met_luka(
        db, "companionmgr", bevindingen,
        gedaan=[f"{r.get('name') or r.get('job_key')} opnieuw gestart, die liep vast op een tijdelijke storing"
                for r in herkanst], app="AXE Companion",
        rustig="Alle vaste jobs draaien.")
    aan = [r for r in rijen if r.get("enabled")]
    return {
        "job": "companion and standing jobs owner",
        "repo": "AXE-COMPANION-OS-",
        "jobs": len(aan),
        "failing": sum(1 for r in aan if r.get("last_status") in ("fail", "timeout")),
        "herkanst": [r.get("job_key") for r in herkanst],
        "trading": trading,
        "chat": chat,
        "voor_luka": [b.code for b in voor_luka],
        "bevindingen": [b.code for b in bevindingen],
        "dagoverzicht": overzicht,
        "gerapporteerd": gerapporteerd,
        "deployed": 0,
    }


def _vandaag(db: Any, tabel: str, kolommen: str, nu: datetime) -> list[dict[str, Any]]:
    """Alleen de rijen van vandaag (UTC, zoals de daglimiet telt): licht lezen."""
    try:
        dag = nu.strftime("%Y-%m-%dT00:00:00+00:00")
        return (db.table(tabel).select(kolommen).gte("created_at", dag).limit(500).execute().data) or []
    except Exception as exc:  # noqa: BLE001
        log.warning("axon: %s onleesbaar (%s)", tabel, exc)
        return []


def _lokaal_uur(nu: datetime) -> int:
    try:
        from zoneinfo import ZoneInfo
        return nu.astimezone(ZoneInfo("Europe/Amsterdam")).hour
    except Exception:  # noqa: BLE001
        return nu.hour


def run_axon(db: Any, nu: datetime) -> dict[str, Any]:
    """Eigenaar van het geheugen: ziet of de agents vandaag nog kunnen leren en
    of er ruis langs het hek komt. Roept Luka alleen als hij het niet zelf kan."""
    import axon_bewaker as ab
    rag = _vandaag(db, "rag_memories", "id,category,metadata->>source,created_at", nu)
    # PostgREST geeft metadata->>source terug als "source".
    rag = [{**r, "metadata": {"source": r["source"]}} if "source" in r else r for r in rag]
    memory = _vandaag(db, "memory", "id,agent,key,content,created_at", nu)
    t = ab.tel(rag, memory)
    bevindingen = ab.beoordeel(rag, memory, _lokaal_uur(nu))
    voor_luka = [b for b in bevindingen if b.voor == "luka"]
    for b in voor_luka:
        _eerst_zelf(db, "axon", b, nu)
    overzicht = _dagoverzicht(db, nu, "Geheugen", bevindingen)
    kop = f"vandaag {t['lessen']} lessen, {t['notities']} notities (limiet {ab.GEHEUGEN_MAG_PER_DAG})"
    gerapporteerd = _rapporteer_bij_verandering(
        db, "axon", f"Geheugen: {kop}; " + ("; ".join(b.titel for b in bevindingen) or "hek houdt") + ".")
    chat = _chat_met_luka(db, "axon", bevindingen, rustig="Geheugen is in orde, het hek houdt.")
    return {
        "job": "axon memory owner",
        "repo": "axon-memory",
        "supabase": "ktaditgtbubonrahyiig",
        **t,
        "voor_luka": [b.code for b in voor_luka],
        "bevindingen": [b.code for b in bevindingen],
        "dagoverzicht": overzicht,
        "gerapporteerd": gerapporteerd,
        "invented": 0,
        "chat": chat,
    }


def _nieuwste(db: Any, tabel: str, kolommen: str, kolom: str) -> dict[str, Any] | None:
    """De nieuwste rij op `kolom`. Zonder sorteren gaf de database zomaar een rij."""
    try:
        rijen = (db.table(tabel).select(kolommen).order(kolom, desc=True).limit(1).execute().data) or []
    except Exception as exc:  # noqa: BLE001
        log.warning("grok: %s onleesbaar (%s)", tabel, exc)
        return None
    return rijen[0] if rijen else None


def run_tradingos(db: Any, nu: datetime) -> dict[str, Any]:
    """Eigenaar van Trading OS (alleen lezen): zegt eerlijk hoe vers de data is.
    Geen orders, geen advies; een oude bias heet niet actueel."""
    import intel_bewaker as ib
    tide = _nieuwste(db, "intel_market_tide", "bias,snapshot_time", "snapshot_time")
    feeds = _rijen(db, "intel_sync_log", "feed_id,source,last_sync_at,rows_synced,last_error", limiet=100)
    sig = ib.signaal(tide, nu)
    bevindingen = ib.beoordeel(feeds, tide, nu)
    overzicht = _dagoverzicht(db, nu, "Trading OS", bevindingen)
    kop = f"bias {sig['bias']} ({sig['at']})" if sig["vers"] else "geen actueel signaal"
    gerapporteerd = _rapporteer_bij_verandering(
        db, "tradingos", _met_sleutels(db, "Trading OS", f"Trading OS: {kop}; "
        + ("; ".join(b.titel for b in bevindingen if b.code != "signaal_oud") or "feeds vers")
        + ". Orders: 0."))
    chat = _chat_met_luka(
        db, "tradingos", bevindingen, app="Trading OS",
        rustig="Alle marktfeeds zijn vers. Ik plaats geen orders.")
    return {
        "job": "trading os owner",
        "repos": list(REPO_SCOPE["tradingos"]["repos"]),
        "bias": sig["bias"],
        "signaal_op": sig["at"],
        "bevindingen": [b.code for b in bevindingen],
        "dagoverzicht": overzicht,
        "gerapporteerd": gerapporteerd,
        "orders": 0,
        "chat": chat,
        "live": False,
    }


# Eén keer per dag een overzicht, bij de eerste pulse na dit uur (Amsterdam).
DAGOVERZICHT_UUR = 8


def _dagoverzicht_tijd(nu: datetime) -> bool:
    try:
        from zoneinfo import ZoneInfo
        lokaal = nu.astimezone(ZoneInfo("Europe/Amsterdam"))
    except Exception:  # noqa: BLE001
        lokaal = nu
    return lokaal.hour >= DAGOVERZICHT_UUR


def meld_mailduidingen(db: Any) -> int:
    """Afgeronde leesbeurten van de mailwachter (northsea_mailwachter.zet_analyse_klaar)
    naar Luka: een bericht in het managersgesprek en een melding in de bel.

    Een taak die klaar is maar nergens gemeld wordt, is voor Luka niet gebeurd.
    Elke duiding één keer: daarna staat metadata.gemeld op True.
    """
    from northsea_mailwachter import ANALYSE_DOOR
    try:
        rijen = (db.table("core_tasks").select("id,title,result,metadata,status")
                 .eq("requested_by", ANALYSE_DOOR).eq("status", "completed").execute().data) or []
    except Exception:  # noqa: BLE001
        return 0
    gemeld = 0
    for r in rijen:
        meta = r.get("metadata") if isinstance(r.get("metadata"), dict) else {}
        if meta.get("gemeld"):
            continue
        res = r.get("result") if isinstance(r.get("result"), dict) else {}
        duiding = str(res.get("summary") or "").strip()
        if not duiding:
            continue
        kop = str(r.get("title") or "NorthSea mail")[:120]
        try:
            stuur_bericht(db, "northseamgr", BAAS, "report", f"{kop}\n{duiding}")
        except Verboden:
            pass  # de tekst van een model mag de melding hieronder niet tegenhouden
        try:
            from goedkeuring_melding import LUKA_USER_ID, melding_voor_goedkeuring
            db.table("core_notifications").insert({
                "recipient": LUKA_USER_ID, "type": "info",
                "message": melding_voor_goedkeuring(kop, duiding[:600]),
            }).execute()
            db.table("core_tasks").update({"metadata": {**meta, "gemeld": True}}).eq("id", r["id"]).execute()
            gemeld += 1
        except Exception:  # noqa: BLE001 -- volgende pulse opnieuw
            continue
    return gemeld


def run_northseamgr(db: Any, nu: datetime, ophaler: Any = None) -> dict[str, Any]:
    """NorthSea-eigenaar: kijkt in de échte NorthSea-database, niet in AXE's eigen tabellen.

    Wat Luka moet doen wordt een vraag (approval + push). De rest komt één keer
    per dag in een overzicht. Niets versturen, niets goedkeuren, geen vlaggen.
    """
    import northsea_bewaker as bewaker
    duidingen = meld_mailduidingen(db)
    try:
        health, ops, metrics = bewaker.haal(ophaler)
    except Exception as exc:  # noqa: BLE001
        # Niet stil zijn als hij niet kan kijken: dat was precies het probleem.
        _rapporteer_bij_verandering(db, "northseamgr", f"NorthSea: kan de desk niet lezen ({str(exc)[:160]}).")
        return {"job": "northsea desk owner", "priority": "first deal", "gelezen": False, "fout": str(exc)[:300],
                "sent": 0, "flags": "untouched"}

    bevindingen = bewaker.beoordeel(health, ops, metrics, nu)
    voor_luka = [b for b in bevindingen if b.voor == "luka"]
    for b in voor_luka:
        _eerst_zelf(db, "northseamgr", b, nu)

    # Opruimen + voorstellen (10 nov): één keer per dag, na het dagoverzichtsuur.
    opruimen: dict[str, Any] = {}
    if _dagoverzicht_tijd(nu):
        try:
            import northsea_opruimen
            opruimen = northsea_opruimen.dagelijks(db, nu)
        except Exception as exc:  # noqa: BLE001 -- opruimen mag de pulse nooit breken
            opruimen = {"fout": str(exc)[:200]}

    overzicht = False
    if _dagoverzicht_tijd(nu):
        try:
            from goedkeuring_melding import schrijf_goedkeuring_melding
            regels = [f"{b.titel}. {b.detail}".strip() for b in bevindingen][:5]
            kop = f"NorthSea vandaag {nu.strftime('%d-%m')}"
            # Zelfde kop binnen 24 uur = geen tweede (ontdubbeling in de melding).
            overzicht = schrijf_goedkeuring_melding(
                db, kop, " | ".join(regels) or "Niets dat op jou wacht.") is not None
        except Exception:  # noqa: BLE001
            overzicht = False

    # 16 nov: niet meer de wachtrij tellen (89, 90, 90...) maar de drie deals
    # die het dichtst bij een deal zijn, met waar ze op vastzitten en de
    # volgende stap. De telling blijft in het rapport en het dagoverzicht.
    focus: list[tuple[str, str]] = []
    try:
        import northsea_focus
        focus = northsea_focus.focus(nu, ophaler)
    except Exception as exc:  # noqa: BLE001 -- focus mag de pulse nooit breken
        log.warning("northseamgr: focus niet gelezen (%s)", exc)
    chat_bevindingen = ([b for b in bevindingen if b.code != "wachtrij"] if focus else list(bevindingen)) + [
        bewaker.Bevinding(code="focus", voor="info", titel=t, detail=d) for t, d in focus]

    samenvatting = "; ".join(b.titel for b in bevindingen) or "desk loopt, niets voor Luka"
    # Alleen bij verandering: 8 nov 97 keer per dag hetzelfde rapport.
    _rapporteer_bij_verandering(db, "northseamgr", _met_sleutels(db, "NorthSea", f"NorthSea: {samenvatting}."))
    chat = _chat_met_luka(
        db, "northseamgr", chat_bevindingen,
        gedaan=[f"{duidingen} binnengekomen mails van een korte duiding voorzien"] if duidingen else [],
        app="NorthSea", rustig="De desk loopt, er wacht niets op jou.")
    return {
        "job": "northsea desk owner",
        "priority": "first deal",
        "gelezen": True,
        "voor_luka": [b.code for b in voor_luka],
        "bevindingen": [b.code for b in bevindingen],
        "dagoverzicht": overzicht,
        "mailduidingen": duidingen,
        "chat": chat,
        "focus": [t for t, _ in focus],
        "opruimen": opruimen,
        "sent": 0,
        "flags": "untouched",
    }


# ── AXE INTEL Manager (3 dec) ─────────────────────────────────────────────
# Eigenaar van de product-agent AXE INTEL (agent-id `intel`), niet van de
# marktfeeds: die leest run_tradingos via intel_bewaker. Hier alleen: wat deed
# de product-agent zelf het laatste etmaal, en loopt er iets vast of mis.
PRODUCT_AGENT_INTEL = "intel"
INTEL_FAALT_VANAF = 3


def _intel_taken(db: Any, nu: datetime) -> list[dict[str, Any]]:
    grens = (nu - timedelta(hours=24)).isoformat()
    try:
        return (db.table("core_tasks").select("id,status,title,created_at,updated_at")
                .eq("assignee", PRODUCT_AGENT_INTEL).gte("created_at", grens)
                .limit(500).execute().data) or []
    except Exception as exc:  # noqa: BLE001
        log.warning("intelmgr: taken van %s onleesbaar (%s)", PRODUCT_AGENT_INTEL, exc)
        return []


def beoordeel_intel(taken: list[dict[str, Any]]) -> list[Any]:
    """Bevindingen over de product-agent zelf. Alleen tellen, niets verzinnen."""
    import roosters_bewaker as rb
    mislukt = [t for t in taken if t.get("status") == "failed"]
    uit: list[Any] = []
    if len(mislukt) >= INTEL_FAALT_VANAF:
        uit.append(rb.Bevinding(
            code="manager_faalt", voor="luka",
            titel=f"AXE INTEL: {len(mislukt)} taken mislukt in 24 uur",
            detail="Laatste: " + "; ".join(str(t.get("title") or t.get("id"))[:60] for t in mislukt[:3])))
    elif mislukt:
        uit.append(rb.Bevinding(code="intel_mislukt", voor="info",
                                titel=f"AXE INTEL: {len(mislukt)} taak mislukt in 24 uur", detail=""))
    return uit


def run_intelmgr(db: Any, nu: datetime) -> dict[str, Any]:
    """Eigenaar van de product-agent AXE INTEL: kijkt wat die het laatste etmaal
    deed en of er iets misloopt. Geen feeds (tradingos), geen orders, niets verstuurd."""
    taken = _intel_taken(db, nu)
    bevindingen = beoordeel_intel(taken)
    voor_luka = [b for b in bevindingen if b.voor == "luka"]
    for b in voor_luka:
        _eerst_zelf(db, "intelmgr", b, nu)
    overzicht = _dagoverzicht(db, nu, "AXE INTEL", bevindingen)
    open_n = sum(1 for t in taken if t.get("status") in OPEN_TAAK)
    klaar_n = sum(1 for t in taken if t.get("status") == "completed")
    kop = f"24 uur: {len(taken)} taken van de product-agent, {klaar_n} klaar, {open_n} open"
    gerapporteerd = _rapporteer_bij_verandering(
        db, "intelmgr", f"AXE INTEL: {kop}; " + ("; ".join(b.titel for b in bevindingen) or "niets mis") + ".")
    chat = _chat_met_luka(db, "intelmgr", bevindingen, rustig="AXE INTEL loopt, er wacht niets op jou.")
    return {
        "job": "axe intel owner",
        "repos": list(REPO_SCOPE["intelmgr"]["repos"]),
        "product_agent": PRODUCT_AGENT_INTEL,
        "taken_24u": len(taken),
        "voor_luka": [b.code for b in voor_luka],
        "bevindingen": [b.code for b in bevindingen],
        "dagoverzicht": overzicht,
        "gerapporteerd": gerapporteerd,
        "orders": 0,
        "sent": 0,
        "chat": chat,
    }


RUNNERS: dict[str, Any] = {
    "axemanager": run_axemanager,
    "projectsmgr": run_projectsmgr,
    "companionmgr": run_companionmgr,
    "axon": run_axon,
    "tradingos": run_tradingos,
    "northseamgr": run_northseamgr,
    "intelmgr": run_intelmgr,
}


# 28 nov (Luka): één manager = één always-on bot met één hartslag, zoals in Grok Bot.
# De pulse van een manager is zijn hartslag: eerst zijn eigen check (RUNNERS), daarna
# zijn eigen initiatiefronde (manager_werk.eigen_ronde, zelf begrensd op 1x per 2 uur).
# Daarnaast bestaan alleen nog de inbox (manager_werk, elke 2 min: antwoorden en
# terugmelden) en de computerwacht (dax_wacht, geen LLM): geen tweede wekker meer.
HARTSLAG_RONDE_BUDGET_S = 45.0


def hartslag(agent: str, db: Any, nu: datetime) -> dict[str, Any]:
    """Eén hartslag van één manager."""
    import time

    begin = time.monotonic()
    uit = RUNNERS[agent](db, nu)
    uit = dict(uit) if isinstance(uit, dict) else {"pulse": uit}
    if time.monotonic() - begin > HARTSLAG_RONDE_BUDGET_S:
        uit["eigen_ronde"] = "overgeslagen: de check duurde al te lang"
        return uit
    try:
        import manager_werk

        gestart = manager_werk.eigen_ronde(db, agent, nu)
        uit["eigen_ronde"] = gestart[:120] if gestart else None
    except Exception as exc:  # noqa: BLE001 — de check is al gedaan; de ronde mag hem niet kielen
        uit["eigen_ronde_fout"] = str(exc)[:200]
    return uit


def _hartslag_van(agent: str) -> Any:
    return lambda db, nu: hartslag(agent, db, nu)


def diensten() -> tuple[dict[str, Any], ...]:
    namen = {
        "axemanager": "AXE CORE Manager pulse",
        "projectsmgr": "Projects Manager pulse",
        "companionmgr": "AXE Companion Manager pulse",
        "axon": "AXON Memory Manager pulse",
        "tradingos": "Trading OS Manager pulse",
        "northseamgr": "Northsea Desk Manager pulse",
        "intelmgr": "AXE INTEL Manager pulse",
    }
    wat = {
        "axemanager": "Direct other managers; Dutch recommendation first; ask Luka only out-of-plan.",
        "projectsmgr": "Read project/task rows; assign to specialists. No sends.",
        "companionmgr": "Companion repo/VPS/smoke. No out-of-plan deploy.",
        "axon": "AXON Memory owner. Real lessons only, cap respected.",
        "tradingos": "Trading OS owner. Never live orders.",
        "northseamgr": "NorthSea desk. Sends only after Luka; never flip auto_send_*.",
        "intelmgr": "AXE INTEL product agent owner. Not the market feeds (Trading OS). No sends, no orders.",
    }
    return tuple(
        {
            "agent": aid,
            "name": namen[aid],
            "job_key": f"axe_core:staande-{aid}",
            "cron_expr": PULSE_CRON[aid],
            "wat": wat[aid],
            "run": _hartslag_van(aid),
        }
        for aid in GROK_IDS
    )
