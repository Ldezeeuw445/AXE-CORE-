"""
planner.py — alleen doorgaan met wat Luka vroeg, of een echte storing.

## Waarom dit bestaat

De cron "Planner: agents plannen hun werk" (elke 3 uur) liet vier agents tot
drie taken verzinnen. Dat werd een stapel die niemand had gevraagd. De cron
blijft; hij verzint geen projecten meer.

## Wat hij mag, per ronde

1. Een taak die Luka zelf vroeg (requested_by luka, of een gesproken verzoek)
   voortzetten als er een echte volgende stap is (vastgelopen, wacht op akkoord).
2. Eén bestaande storing oppakken: een cron met last_status die niet ok is, een
   NorthSea-item dat al op zijn akkoord wacht, of een check die faalde.

Anders schrijft hij niets. Geen nieuwe ideeën, geen mail, geen auto_send.

Taken binnen het staande plan voert hij zelf uit. Northsea-mails die dat
plan al toestaat horen daarbij. Alleen een send die het plan niet toestaat,
geld, of een dealverzet wacht op Luka; daarna draait de Code Agent ze
met acceptEdits in de repo en laat hij de wijzigingen ongecommit staan.

## Drie dingen die hier met opzet zo zijn

- **Status 'pending', nooit 'queued'.** claim_next_core_task pakt ELKE queued
  taak, ongeacht capability, en de worker op de VPS heeft geen handler voor
  'planner' -- hij zou ze als no_handler laten falen. De planner claimt zijn
  eigen taken met een voorwaardelijke update op capability='planner'.
- **Eigen goedkeuring in metadata**, niet via core_approvals: die zet een
  goedgekeurde taak terug op 'queued', en dan pakt de VPS hem alsnog.
- **Een dagbudget per abonnement**, en een abonnement dat zijn limiet noemt
  wordt overgeslagen tot de tijd die de CLI zelf geeft. Op 13 september maakte
  één lus Codex twee keer op; dat mag een planner nooit doen.

Draait alleen met AXE_PLANNER=1. Dezelfde main.py draait op de VPS, en daar
staan de abonnementen niet.
"""
from __future__ import annotations

import asyncio
import json
import logging
import os
import re
import subprocess
import threading
from datetime import datetime, timedelta, timezone
from typing import Any, Callable, Optional

log = logging.getLogger("axe_core_api.planner")

AGENTS = ("axe-core", "code-agent", "axe-algo", "maps-agent")
AGENT_LABEL = {"axe-core": "AXE Core", "code-agent": "Code Agent", "axe-algo": "AXE Algo",
               "maps-agent": "Northsea Desk"}
# De namespace in de tabel `memory` waar de uitkomsten van deze agent landen.
GEHEUGEN_AGENT = {"axe-core": "global", "code-agent": "axe_code", "axe-algo": "axe_research",
                  "maps-agent": "global"}
STANDAARD_MOTOREN = {"axe-core": "claude", "code-agent": "cursor", "axe-algo": "codex",
                     "maps-agent": "sleutels"}
ABONNEMENTEN = ("claude", "claude2", "claude3", "claude4", "codex", "codex2", "codex3", "cursor", "cursor2", "kimi", "opencode", "kilo", "agy")

STAAT_PAD = os.path.expanduser(os.environ.get("AXE_PLANNER_STAAT", "~/.axe/planner.json"))
INTERVAL_S = max(60, int(os.environ.get("AXE_PLANNER_INTERVAL_S", "300")))
DAGBUDGET = int(os.environ.get("AXE_PLANNER_DAGBUDGET", "10"))
MAX_VOORSTELLEN = 3
MAX_POGINGEN = 2
PLANNER_RUN_S = 300
# Een bouwrun schrijft code en draait daarna tests, typecheck, lint en build. In
# 300 s lukte dat niet ("Claude Code 4 liep langer dan 300s", 15 okt).
BOUW_RUN_S = 1500
BOUW_CHECKS_S = 1200
# De sleutel-route: de proxy op de VPS vult zijn eigen server-sleutel aan.
PROXY_URL = os.environ.get("AXE_PLANNER_PROXY", "https://api.axecompanion.com/proxy/ai")
SLEUTEL_MODEL = {"provider": "groq", "model": "openai/gpt-oss-120b", "format": "openai",
                 "baseUrl": "https://api.groq.com/openai/v1"}

# ── Bedenken gaat over sleutels, uitvoeren over het abonnement ───────────────
#
# Gemeten 14 september: 29 abonnement-runs op één dag, waarvan claude er 10 deed
# en daarmee zijn dagbudget opmaakte. Per agent per ronde zijn er tot drie runs:
# het bedenken van taken, een leestaak en een goedgekeurde schrijftaak. De
# eerste is de goedkoopste van de drie -- een kort verzoek om drie regels JSON --
# en juist die ging op een abonnement dat Luka zelf nodig heeft voor chatten en
# coderen.
#
# Dus: bedenken op sleutels (groq via de VPS-proxy), uitvoeren op het abonnement
# van de agent. Dat scheelt tot vier runs per ronde, oftewel tot 32 per dag.
#
# De TAAK houdt de motor van de agent, niet deze: _voer_uit leest die uit de
# taak, en een schrijftaak wordt overgeslagen als daar geen CLI-motor staat.
#
# Op "agent" zetten geeft het oude gedrag terug, zonder deze code aan te raken.
PLAN_MOTOR = os.environ.get("AXE_PLANNER_PLAN_MOTOR", "sleutels")


def is_planantwoord(tekst: Optional[str]) -> bool:
    """Gaf de motor een antwoord in de gevraagde vorm, ook als dat leeg is?

    "[]" betekent "niets te doen" en is een geldig antwoord. Terugvallen op het
    abonnement hoort alleen als de sleutelroute faalde (geen tekst) of iets
    anders dan een JSON-array gaf. Anders kostte elke rustige ronde alsnog
    een abonnement-run -- precies wat het plannen op sleutels moest voorkomen.
    """
    blok = re.search(r"\[[\s\S]*\]", tekst or "")
    if not blok:
        return False
    try:
        return isinstance(json.loads(blok.group(0)), list)
    except json.JSONDecodeError:
        return False


# ── Uitvoeren alleen op een CLI die echt ingelogd is ────────────────────────
#
# Gemeten 11 oktober: de Code Agent stond in de planner-staat op "sleutels", een
# chatmodel zonder repo of gereedschap. Elke "Continue: Build next step" kwam
# terug als een keurig verslag over code die het model nooit zag -- en werd als
# 'completed' weggeschreven. Tegelijk faalde de echte bouwtaak op Cursor (een
# onbetaalde factuur) en AXE Core op Claude (OAuth verlopen), terwijl claude2-4
# en codex op dezelfde Mac gewoon ingelogd waren.
#
# Dus: een taak voert alleen uit op een abonnement-CLI. Kan de eigen motor niet,
# dan eerst een ander account van dezelfde familie, dan een abonnement dat bij
# geen andere agent hoort (één abonnement per agent, Luka 13 sep). AXE Algo valt
# nooit terug op een abonnement: trading gaat nooit via subscriptions. En een
# account dat stuk is, is geen taak maar één melding aan Luka.
ACCOUNT_RUST_S = int(os.environ.get("AXE_PLANNER_ACCOUNT_RUST_S", str(6 * 3600)))
ZONDER_TERUGVAL = ("axe-algo",)
# Waar de stoelen ingelogd moeten worden: de Mac waarop deze planner draait,
# niet altijd de Mac mini (9 nov: Claude 2 op de iMac).
_DEZE_MAC = os.environ.get("AXE_MAC_NAAM") or (os.uname().nodename.split(".")[0] or "this Mac")

_ACCOUNTFOUT = (
    (re.compile(r"unpaid invoice|payment required|billing|insufficient (credits|balance)", re.I),
     "betaling nodig (onbetaalde factuur of geen tegoed)"),
    (re.compile(r"disabled claude subscription access|not allowed for this organization", re.I),
     "door de organisatie geblokkeerd"),
    (re.compile(r"oauth session expired|could not be refreshed|not logged in|please (log|sign) in|"
                r"login required|failed to authenticate|authentication (failed|required)|invalid_grant", re.I),
     "login verlopen"),
)
# 25-28 okt: elke planner-ronde "fail" op één Code Agent-taak. Een Codex-stoel met
# een ChatGPT-login weigert zijn eigen standaardmodel: "The 'gpt-5-codex' model is
# not supported when using Codex with a ChatGPT account" (model_not_found). Dat
# is geen account dat stuk is en geen taak die fout is: een andere stoel kan het.
_MODELFOUT = re.compile(
    r"gpt-6-astra|requires a newer version|not supported when using codex with a chatgpt account"
    r"|\bmodel_not_found\b|unsupported model|model is not supported",
    re.I,
)


def account_fout(tekst: Optional[str]) -> Optional[str]:
    """De reden als deze fout over het ACCOUNT gaat (niet over de taak), anders None."""
    for patroon, reden in _ACCOUNTFOUT:
        if patroon.search(tekst or ""):
            return reden
    return None


def model_fout(tekst: Optional[str]) -> Optional[str]:
    """CLI weigert het gevraagde model. Ander abonnement mag het overnemen."""
    if _MODELFOUT.search(tekst or ""):
        return "model not supported on this CLI"
    return None


def markeer_kapot(staat: dict, motor: str, fout: str, nu: datetime) -> Optional[str]:
    """Zet de stoel in account_kapot als de fout over het account gaat. Geeft de reden."""
    reden = account_fout(fout)
    if reden:
        vorig = (staat.get("account_kapot") or {}).get(motor) or {}
        staat.setdefault("account_kapot", {})[motor] = {
            "reden": reden, "fout": fout[-300:],
            "tot": (nu + timedelta(seconds=ACCOUNT_RUST_S)).isoformat(),
            # Eén melding per kapotte periode, niet één per ronde.
            "gemeld": bool(vorig.get("gemeld")) and vorig.get("reden") == reden,
        }
    return reden


# Een check-in per Claude-stoel als hij zo lang niets deed. De planner draait elke
# drie uur, dus dit wordt hooguit één korte run per stoel per dag.
WARM_ELKE_S = int(os.environ.get("AXE_PLANNER_WARM_ELKE_S", str(20 * 3600)))


def warm_nodig(staat: dict, nu: datetime) -> list[str]:
    """Claude-stoelen zonder geslaagde run of check-in in de laatste WARM_ELKE_S."""
    uit = []
    for motor in ABONNEMENTEN:
        if familie(motor) != "claude":
            continue
        rij = (staat.get("warm") or {}).get(motor) or {}
        try:
            recent = (nu - datetime.fromisoformat(rij["at"])).total_seconds() < WARM_ELKE_S
        except (KeyError, TypeError, ValueError):
            recent = False
        # Een mislukte check-in telt niet als warm: volgende ronde opnieuw.
        if not (recent and rij.get("ok")):
            uit.append(motor)
    return uit


def wissel_motor(tekst: Optional[str]) -> Optional[str]:
    """Account kapot óf model dat deze CLI niet draait: volgende stoel."""
    return account_fout(tekst) or model_fout(tekst)


def familie(motor: str) -> str:
    return re.sub(r"\d+$", "", motor)


def motor_reden(staat: dict, motor: str, engines: dict, nu: datetime) -> Optional[str]:
    """None als deze motor nu een taak mag draaien, anders waarom niet."""
    if motor not in ABONNEMENTEN:
        return "geen CLI: een chatmodel ziet de repo niet"
    e = engines.get(motor) or {}
    if not e.get("aanwezig"):
        return "niet geïnstalleerd"
    if e.get("ingelogd") is False:
        return "niet ingelogd"
    kapot = (staat.get("account_kapot") or {}).get(motor)
    if kapot:
        try:
            if nu < datetime.fromisoformat(kapot["tot"]):
                return kapot.get("reden") or "account werkt niet"
        except (KeyError, ValueError):
            pass
    if koelt(staat, motor, nu):
        return f"limiet tot {staat['koeling'][motor]}"
    if budget_over(staat, motor, nu.strftime("%Y-%m-%d")) <= 0:
        return f"dagbudget van {DAGBUDGET} runs op"
    try:
        from provider_router import provider_skip_reden
        extra = provider_skip_reden(motor, nu=nu)
        if extra:
            return extra
    except Exception:
        pass
    return None


def kies_motor(staat: dict, agent: str, gewenst: str, motoren: dict, engines: dict,
               nu: datetime, uitsluiten: tuple[str, ...] | set[str] = (),
               *, taak: dict | None = None, credits: dict | None = None) -> tuple[Optional[str], dict]:
    """(motor, {motor: reden} van wat afviel). None = keten op, caller deferred.

    `uitsluiten`: stoelen die deze taak al probeerden. Zonder dat koos de lus in
    _voer_uit na een modelfout gewoon dezelfde stoel opnieuw, drie keer.
    Minste planner-gebruik eerst; familie/voorkeur is tiebreaker.
    Geen stoel vrij → volgende schijf van de provider-keten (Grok, API, VPS).
    axe-algo blijft van abonnementen af (trading).
    """
    bezet = {m for a, m in motoren.items() if a != agent} | set(uitsluiten)
    redenen: dict[str, str] = {}
    if agent in ZONDER_TERUGVAL:
        kandidaten = [gewenst] if gewenst not in uitsluiten else []
        for m in kandidaten:
            reden = motor_reden(staat, m, engines, nu)
            if reden is None:
                return m, redenen
            redenen[m] = reden
        return None, redenen

    if gewenst not in ABONNEMENTEN and gewenst not in uitsluiten:
        reden = motor_reden(staat, gewenst, engines, nu)
        if reden:
            redenen[gewenst] = reden

    dag = nu.strftime("%Y-%m-%d")
    vrij: list[tuple[tuple, str]] = []
    for m in ABONNEMENTEN:
        if m in bezet:
            continue
        reden = motor_reden(staat, m, engines, nu)
        if reden:
            redenen[m] = reden
            continue
        gebruikt = int((staat.get("gebruik") or {}).get(dag, {}).get(m, 0) or 0)
        score = (
            gebruikt,
            0 if familie(m) == familie(gewenst) else 1,
            0 if m == gewenst else 1,
            ABONNEMENTEN.index(m) if m in ABONNEMENTEN else 99,
        )
        vrij.append((score, m))
    vrij.sort()
    if vrij:
        return vrij[0][1], redenen

    if taak and is_bouw_next_step(taak):
        redenen["_keten"] = "bouwloop uses Luka's CLI seats only"
        return None, redenen

    api = _keten_na_stoelen(agent, gewenst, bezet, nu, taak=taak, credits=credits)
    if api:
        return api, redenen
    redenen["_keten"] = "alle providers op"
    return None, redenen


def _keten_na_stoelen(agent: str, gewenst: str, bezet: set[str], nu: datetime,
                      *, taak: dict | None = None, credits: dict | None = None) -> Optional[str]:
    """Eerste niet-stoel uit de router-keten. Geen netwerk."""
    try:
        from provider_router import route
    except Exception:
        return None
    rij = taak or {
        "assignee": agent,
        "capability": "code" if agent == "code-agent" or gewenst in ABONNEMENTEN else "klein",
        "metadata": {"agent": agent, "motor": gewenst},
    }
    uit = route(rij, credits=credits, nu=nu, uitsluiten=bezet)
    for k in uit.get("kandidaten") or []:
        pid = str(k.get("id") or "")
        if not pid or pid in bezet or pid in ABONNEMENTEN:
            continue
        skip = k.get("reden")
        if skip:
            continue
        return pid
    return None


def plan_motor_voor(motor: str) -> str:
    """Welke motor het BEDENKEN doet voor een agent die op `motor` draait."""
    return motor if PLAN_MOTOR == "agent" else PLAN_MOTOR
LUKA_TEKST_ID = "acff7a12-1111-481d-a7a9-cc07583b8069-axe-core"


def _proxy_headers() -> dict:
    """De Bearer voor /proxy/ai, die sinds 14 september achter AUTH staat.

    De planner draait in hetzelfde proces als main.py, dus AXE_API_KEY staat
    er al. AXE_PLANNER_PROXY_KEY bestaat voor een planner die een ándere box
    aanroept dan de zijne (AXE_PLANNER_PROXY), met een andere sleutel. Zonder
    sleutel geen lege header: dan zegt de proxy eerlijk 401/403.
    """
    sleutel = os.environ.get("AXE_PLANNER_PROXY_KEY") or os.environ.get("AXE_API_KEY") or ""
    return {"Authorization": f"Bearer {sleutel}"} if sleutel else {}


def bouw_publiceer_aan() -> bool:
    """Zelfde schakelaar als het pushen: AXE_BOUW_PUSH=0 laat de checkout ook verder met rust."""
    return os.environ.get("AXE_BOUW_PUSH", "1").strip() != "0"


def planner_aan() -> bool:
    return os.environ.get("AXE_PLANNER", "").strip() == "1"


# ── Pure onderdelen (getest in test_planner.py) ──────────────────────────────

# Welke app-kolom in Taken bij welke repo hoort (domain/apps.ts in de app).
REPO_APP = {"axe-core": "axe_core", "axe-companion": "axe_companion",
            "trading-os": "trading_os", "axon-memory": "axon_memory"}
# Namen die een model voor een repo aanziet. cloudflare-migration-2 is de
# branch van AXE Companion, geen repo -- de Code Agent noemde hem zo.
#
# Northsea Commodity is geen eigen app en geen eigen repo: de hele desk wordt
# een dashboard op de 3D Maps-tab van AXE CORE (Luka, 14 september). Werk
# ervoor gaat dus naar axe-core, en de taak staat in de kolom Northsea.
REPO_ALIAS = {"cloudflare-migration-2": "axe-companion", "companion": "axe-companion",
              "northsea-commodity": "axe-core", "northsea": "axe-core", "trading os": "trading-os",
              "trading-os-app": "trading-os"}

# Repos die AXE CORE's code-agent niet mag bouwen: ze horen bij een andere
# manager. Trading OS zelf bouwt de Mac mini-bouwlus wél, in trading-os-app
# op main, op Luka's CLI-stoelen. axe-trading-core blijft van
# `trading` — dat in de AXE-CORE-checkout zetten was 25-28 okt het gat.
ANDERE_MANAGER_REPOS = {
    "axe-trading-core": "trading",
}


def repo_uit_tekst(tekst: str) -> Optional[str]:
    """De repo die een voorstel bij naam noemt, als het er precies één is.

    Gemeten 14 september: alle drie de voorstellen van de Code Agent hadden
    "repo": null, terwijl de titel "axon-memory" of "cloudflare-migration-2"
    zei. Zonder repo viel een goedgekeurde schrijftaak terug op axe-core en
    zou daar een privacy-link voor Axon schrijven. Twee of nul namen: None.
    """
    plat = re.sub(r"[^a-z0-9]", "", (tekst or "").lower())
    genoemd = {n for n in REPO_APP if n.replace("-", "") in plat}
    genoemd |= {doel for alias, doel in REPO_ALIAS.items() if re.sub(r"[^a-z0-9]", "", alias) in plat}
    return next(iter(genoemd)) if len(genoemd) == 1 else None


def app_voor_repo(repo: Optional[str], agent: str = "", tekst: str = "") -> str:
    if agent == "maps-agent" or "northsea" in (tekst or "").lower():
        return "northsea"
    return REPO_APP.get(repo or "", "axe_core")


def is_bouw_next_step(taak: dict) -> bool:
    """De bouwlus-taken: titel of oorsprong_bouw, niet elke vermelding van een app."""
    titel = str(taak.get("title") or "")
    meta = taak.get("metadata") or {}
    return meta.get("oorsprong_bouw") == "ja" or titel.lower().startswith("build next step")


BOUW_BEURT_STATUS = ("pending", "running", "completed", "failed")


def bouw_beurt_telt(taak: dict) -> bool:
    """Meetlat van core_bouw_aanvullen: welke rij telt als beurt van een app.

    Gearchiveerde retries (queued → VPS no_handler → archiver) mogen de beurt
    niet stelen, anders krijgt Trading OS nooit een verse pending-taak.
    """
    meta = taak.get("metadata") if isinstance(taak.get("metadata"), dict) else {}
    if meta.get("oorsprong_bouw") != "ja":
        return False
    if meta.get("archived"):
        return False
    return str(taak.get("status") or "") in BOUW_BEURT_STATUS


def andere_manager_voor(repo: Optional[str], titel: str = "", doel: str = "") -> Optional[str]:
    """Manager-id als deze bouwrepo van iemand anders is, anders None."""
    sleutel = (repo or "").strip().lower()
    if sleutel in REPO_ALIAS:
        sleutel = REPO_ALIAS[sleutel]
    if sleutel in ANDERE_MANAGER_REPOS:
        return ANDERE_MANAGER_REPOS[sleutel]
    plat = re.sub(r"[^a-z0-9]+", " ", f"{titel} {doel} {repo or ''}".lower()).strip()
    for naam, manager in ANDERE_MANAGER_REPOS.items():
        alias = naam.replace("-", " ")
        if re.search(rf"(^| ){re.escape(alias)}( |$)", plat):
            return manager
        if naam.replace("-", "") in re.sub(r"[^a-z0-9]", "", plat):
            return manager
    return None


def lees_voorstellen(tekst: str) -> list[dict]:
    """De taken uit een antwoord, ook als het model er praat omheen zet.

    Pakt het eerste JSON-array (ook binnen ```json-blokken). Houdt alleen
    voorstellen met titel en doel, kapt ze af, en normaliseert risico en
    prioriteit. Nooit meer dan MAX_VOORSTELLEN.
    """
    if not tekst:
        return []
    blok = re.search(r"\[[\s\S]*\]", tekst)
    if not blok:
        return []
    try:
        ruw = json.loads(blok.group(0))
    except json.JSONDecodeError:
        return []
    uit = []
    for v in ruw if isinstance(ruw, list) else []:
        if not isinstance(v, dict):
            continue
        titel = str(v.get("titel") or v.get("title") or "").strip()
        doel = str(v.get("doel") or v.get("goal") or "").strip()
        if not titel or not doel:
            continue
        risico = str(v.get("risico") or v.get("risk") or "lezen").strip().lower()
        risico = "schrijven" if risico in ("schrijven", "write", "patch", "edit") else "lezen"
        prio = str(v.get("prioriteit") or v.get("priority") or "medium").strip().lower()
        prio = prio if prio in ("low", "medium", "high") else "medium"
        uit.append({
            "titel": titel[:120],
            "doel": doel[:1200],
            "waarom": str(v.get("waarom") or v.get("why") or "").strip()[:400],
            "risico": risico,
            "prioriteit": prio,
            "repo": str(v.get("repo") or "").strip()[:60] or None,
        })
        if len(uit) >= MAX_VOORSTELLEN:
            break
    return uit


def limiet_tot(melding: str, nu: datetime) -> Optional[datetime]:
    """'try again at 3:40 AM' → het eerstvolgende moment met die kloktijd (lokaal).

    None als de melding geen limiet is. Een limiet zonder tijd koelt een uur.
    """
    if not re.search(r"usage limit|rate limit|quota exceeded|too many requests", melding or "", re.I):
        return None
    m = re.search(r"try again at\s+(\d{1,2}):(\d{2})\s*([AP]M)?", melding, re.I)
    if not m:
        return nu + timedelta(hours=1)
    uur, minuut = int(m.group(1)), int(m.group(2))
    ampm = (m.group(3) or "").upper()
    if ampm == "PM" and uur != 12:
        uur += 12
    if ampm == "AM" and uur == 12:
        uur = 0
    kandidaat = nu.replace(hour=uur % 24, minute=minuut, second=0, microsecond=0)
    if kandidaat <= nu:
        kandidaat += timedelta(days=1)
    return kandidaat


def budget_over(staat: dict, motor: str, vandaag: str) -> int:
    """Hoeveel runs dit abonnement vandaag nog van de planner mag."""
    if motor not in ABONNEMENTEN:
        return 10 ** 6  # sleutels: geen abonnementslimiet om te bewaken
    gebruikt = staat.get("gebruik", {}).get(vandaag, {}).get(motor, 0)
    return max(0, DAGBUDGET - gebruikt)


def tel_gebruik(staat: dict, motor: str, vandaag: str) -> dict:
    dag = staat.setdefault("gebruik", {}).setdefault(vandaag, {})
    dag[motor] = dag.get(motor, 0) + 1
    # Alleen de laatste week bewaren.
    for oud in sorted(staat["gebruik"])[:-7]:
        staat["gebruik"].pop(oud, None)
    return staat


def koelt(staat: dict, motor: str, nu: datetime) -> bool:
    tot = staat.get("koeling", {}).get(motor)
    if not tot:
        return False
    try:
        return datetime.fromisoformat(tot) > nu
    except ValueError:
        return False


def planprompt(agent: str, context: str, open_taken: list[str]) -> str:
    """Niet meer gebruikt om te verzinnen. Blijft staan zodat oude tests de vorm kennen."""
    rol = {
        "axe-core": "de hoofdassistent van Luka: overzicht, geheugen, afspraken, wat er blijft liggen",
        "code-agent": "de Code Agent: de repo's van AXE (bugs, tests, opruimen, kleine verbeteringen)",
        "axe-algo": "AXE Algo, de trading-desk op demo-accounts: onderzoek, lessen, strategie-controles",
        "maps-agent": ("de Northsea Desk: Northsea Commodity Partners -- sourcing, koper-leverancier matching, "
                       "verificatie en deal-coördinatie. Er is geen aparte app: de hele desk wordt gebouwd als "
                       "dashboard op de 3D Maps-tab in AXE CORE (repo axe-core, route /maps-3d). Plan wat er "
                       "nodig is om die desk daar te bouwen en te laten draaien"),
    }[agent]
    open_regels = "\n".join(f"- {t}" for t in open_taken[:12]) or "- (geen)"
    return (
        f"Je bent {rol}. Je plant zelf je werk voor de komende uren, zonder dat Luka iets vraagt.\n\n"
        f"CONTEXT\n{context[:6000]}\n\n"
        f"AL OPEN (niet opnieuw voorstellen)\n{open_regels}\n\n"
        "Stel hooguit 3 taken voor die nu echt waarde hebben. Liever 1 goede dan 3 vage.\n"
        "Een LEES-taak verandert niets: onderzoeken, controleren, samenvatten. Die mag je zelf doen.\n"
        "Een SCHRIJF-taak verandert bestanden of instellingen: die legt Luka eerst goed.\n"
        "Nooit: handelen met echt geld, pushen, iets verwijderen, sleutels aanraken.\n\n"
        "Antwoord ALLEEN met een JSON-array, zonder uitleg eromheen:\n"
        '[{"titel": "...", "doel": "wat er precies moet gebeuren", "waarom": "...", '
        '"risico": "lezen" | "schrijven", "prioriteit": "low" | "medium" | "high", "repo": "naam of null"}]'
    )


# ── Wat hij nog mag schrijven (geen verzinsels) ──────────────────────────────

LUKA_BRONNEN = ("luka",)
LUKA_ROUTES = ("user", "axe_tier_router", "axe-core")
ECHTE_OORSPRONG = ("vervolg", "storing")
VOLGENDE_STAP = ("blocked", "failed", "waiting_approval", "retrying")
# "skipped" (24 nov): een cron die bewust niet draaide -- buiten de uren, of
# wachtend op Luka's autorisatie (Review Desk) -- is geen storing. Er kwam elke
# keer een "Fix:"-taak van die een agent niet kan oplossen.
OK_STATUS = ("ok", "success", "succeeded", "skipped")


def is_luka_vraag(rij: dict) -> bool:
    meta = rij.get("metadata") or {}
    gevraagd = str(rij.get("requested_by") or meta.get("requested_by") or "").strip().lower()
    routed = str(meta.get("routedBy") or meta.get("conversation_source") or "").strip()
    return gevraagd in LUKA_BRONNEN or routed in LUKA_ROUTES


def is_verzonnen_planner(rij: dict) -> bool:
    """De stapel die niemand vroeg: requested_by planner, geen vervolg/storing."""
    meta = rij.get("metadata") or {}
    if meta.get("oorsprong") in ECHTE_OORSPRONG:
        return False
    if is_luka_vraag(rij):
        return False
    gevraagd = str(rij.get("requested_by") or "").strip().lower()
    return gevraagd == "planner" or bool(meta.get("planner")) or rij.get("capability") == "planner"


def heeft_echte_volgende_stap(rij: dict) -> bool:
    if not is_luka_vraag(rij):
        return False
    return str(rij.get("status") or "").strip().lower() in VOLGENDE_STAP


def is_echte_storing(rij: dict) -> bool:
    status = str(rij.get("last_status") or rij.get("status") or "").strip().lower()
    return bool(status) and status not in OK_STATUS


# Versturen, geld of een deal verlaten het plan. Northsea-mails die dat plan
# al toestaat (kwalificatie, follow-up, niet-bindend) horen erin.
_VERSTUURT = re.compile(r"\b(send|email|mail|imessage|whatsapp|verstuur|stuur een)\b|auto_send|auto_reply", re.I)
_GELD = re.compile(r"\b(spend|betaal|betalen|payment|invoice|live order|market order|place (an? )?order|plaats (een )?order|wire money|transfer money)\b", re.I)
_DEAL = re.compile(r"\b(move (the |a )?deal|verplaats (de |een )?deal|deal naar|close (the |a )?deal|sluit (de |een )?deal|change deal|update deal (stage|status)|deal stage)\b", re.I)
_NORTHSEA_TOEGESTAAN = re.compile(r"\bqualif|\bfollow[- ]?up|\bfollowup|\bnon[- ]?binding", re.I)
_NORTHSEA_NIET = re.compile(
    r"\b(introduc|identity disclos|buyer identity|seller identity|counterparty identity|"
    r"bank account|banking|swift|iban|commission|imfpa|ncnnda|ncnda|binding|"
    r"contract execution|we accept|accept (price|offer)|sign(ature)?|whatsapp|imessage)\b",
    re.I,
)


def northsea_send_binnen_plan(tekst: str) -> bool:
    bron = tekst or ""
    if not _NORTHSEA_TOEGESTAAN.search(bron):
        return False
    rest = _NORTHSEA_TOEGESTAAN.sub(" ", bron)
    return _NORTHSEA_NIET.search(rest) is None


def verlaat_app_plan(tekst: str, app: str | None = None) -> bool:
    """True als de actie het staande plan verlaat. Northsea-send die het plan
    al toestaat telt niet."""
    bron = tekst or ""
    if _VERSTUURT.search(bron):
        if app == "northsea" and northsea_send_binnen_plan(bron):
            return False
        return True
    return bool(_GELD.search(bron) or _DEAL.search(bron))


def goedkeuring_voor_taak(titel: str, doel: str = "", app: str | None = None) -> str:
    try:
        from beslis_beleid import ACTIE_ASK, beslis_goedkeuring
        besluit = beslis_goedkeuring(
            {"title": titel, "detail": doel, "kind": "leave_plan", "metadata": {"app": app}},
            app=app,
        )
        return "nodig" if besluit.actie == ACTIE_ASK else "niet_nodig"
    except Exception:
        return "nodig" if verlaat_app_plan(f"{titel} {doel}", app) else "niet_nodig"



def is_yes_needed_wacht(titel: str | None) -> bool:
    """True als de titel een open 'Yes needed' (of Continue/Fix daarvan) is.

    Zo'n vraag wacht op Luka (RULE 13). De planner mag geen Fix/Continue
    ernaast zetten en mag duplicaten later opruimen — hij mag de deal niet
    zelf goed- of afkeuren.
    """
    t = str(titel or "").strip()
    if not t:
        return False
    # Strip herhaalde Continue:/Fix: voorvoegsels
    while True:
        nieuw = re.sub(r"^(Continue|Fix):\s*", "", t, flags=re.IGNORECASE).strip()
        if nieuw == t:
            break
        t = nieuw
    return bool(re.match(r"yes needed\b", t, re.IGNORECASE))


def yes_needed_sleutel(titel: str | None) -> str:
    """Genormaliseerde deal/onderwerp-sleutel voor Yes-needed-duplicaten."""
    t = str(titel or "").strip()
    while True:
        nieuw = re.sub(r"^(Continue|Fix):\s*", "", t, flags=re.IGNORECASE).strip()
        if nieuw == t:
            break
        t = nieuw
    t = re.sub(r"(?i)^Yes needed:\s*", "", t).strip()
    return t[:90].lower()


def ids_yes_needed_duplicaten(rijen: list[dict]) -> list[str]:
    """Pending Yes-needed-taken: houd er één per sleutel, annuleer de rest.

    Voorkeur: titel die met 'Yes needed:' begint, anders oudste Continue/Fix.
    Geeft de ids die dicht mogen — nooit de keeper, nooit een beslissing.
    """
    groepen: dict[str, list[dict]] = {}
    for r in rijen:
        if str(r.get("status") or "") != "pending":
            continue
        titel = str(r.get("title") or "")
        if not is_yes_needed_wacht(titel):
            continue
        sleutel = yes_needed_sleutel(titel) or titel.lower()
        groepen.setdefault(sleutel, []).append(r)

    te_sluiten: list[str] = []
    for rows in groepen.values():
        if len(rows) < 2:
            continue

        def rank(r: dict) -> tuple:
            t = str(r.get("title") or "")
            if re.match(r"(?i)^Yes needed:", t):
                pref = 0
            elif re.match(r"(?i)^Continue:", t):
                pref = 1
            else:
                pref = 2
            return (pref, str(r.get("created_at") or ""))

        rows_sorted = sorted(rows, key=rank)
        for r in rows_sorted[1:]:
            if r.get("id"):
                te_sluiten.append(str(r["id"]))
    return te_sluiten


def planner_pass(gevraagd: list[dict], kapot: list[dict]) -> list[dict]:
    """Wat deze ronde mag landen. Leeg als er niets te vervolgen is en niets stuk is."""
    uit: list[dict] = []
    gezien: set[str] = set()
    for t in gevraagd:
        if not heeft_echte_volgende_stap(t):
            continue
        meta = t.get("metadata") or {}
        # De bouwlus zet zelf de volgende stap klaar; een "Continue" ernaast
        # werd een tweede, lege taak voor hetzelfde werk.
        if meta.get("oorsprong_bouw") == "ja":
            continue
        # Faalde hij op het account (login, factuur), dan lost een vervolgtaak
        # niets op: dat wordt één melding (zie Planner._meld_accounts).
        if account_fout(str((t.get("error") or {}).get("message") or "")):
            continue
        titel = str(t.get("title") or "asked work").strip()
        # 29 okt: 38 open "Continue: Yes needed: DEAL-001 — Copper Cathode" sinds 10
        # okt. Een "Yes needed" wacht op Luka's ja (RULE 13); een vervolgtaak kan
        # daar niets aan doen. En "Continue: Continue: ..." is nooit bedoeld.
        if is_yes_needed_wacht(titel) or re.match(r"continue\b", titel, re.IGNORECASE):
            continue
        # 25 nov live: "Continue: > Trading OS Manager: "Goed idee, en dit…"" -- een afgekapte
        # titel als heel het doel. De motor wist niet wat te doen, ging verkennen (ook in
        # ~/.config/axe en ~/bin) en faalde twee Planner-runs. Het echte doel gaat mee;
        # zonder echt doel is er niets concreets om te vervolgen.
        bron_doel = " ".join(str(t.get("goal") or "").split())
        if bron_doel.lower().startswith("continue the work"):
            bron_doel = ""
        afgekapt = titel.endswith(("…", "..."))
        if afgekapt and len(bron_doel) < 40:
            continue
        sleutel = f"vervolg:{t.get('id') or titel}"
        if sleutel in gezien or f"titel:{titel.lower()}" in gezien:
            continue
        gezien.add(sleutel)
        gezien.add(f"titel:{titel.lower()}")
        uit.append({
            "titel": f"Continue: {titel}"[:120],
            "doel": (f"Continue the work Luka asked for: {titel}"
                     + (f"\n\nOriginal request:\n{bron_doel}" if bron_doel and bron_doel != titel else "")
                     + "\n\nWork only inside the repository; never read or change ~/.config, ~/bin, keys "
                       "or other home folders.")[:1200],
            "waarom": "continuation of a spoken or requested task",
            "risico": "lezen",
            "prioriteit": "high",
            "repo": None,
            "oorsprong": "vervolg",
            "bron_id": t.get("id"),
            "agent": (t.get("metadata") or {}).get("agent") or t.get("assignee") or "axe-core",
        })
    for p in kapot:
        if not is_echte_storing(p):
            continue
        bron = str(p.get("id") or p.get("job_key") or p.get("naam") or p.get("name") or "")
        sleutel = f"storing:{bron}"
        if sleutel in gezien:
            continue
        naam = str(p.get("naam") or p.get("name") or bron or "failed check").strip()
        # Waiting-approval "Yes needed" is geen storing om te "Fixen" — Luka moet kiezen.
        if is_yes_needed_wacht(naam):
            continue
        gezien.add(sleutel)
        status = str(p.get("last_status") or p.get("status") or "fail")
        uit.append({
            "titel": f"Fix: {naam}"[:120],
            "doel": f"Real failure: {naam} last_status={status}"[:1200],
            "waarom": "existing cron, approval or check is not ok",
            "risico": "lezen",
            "prioriteit": "high",
            "repo": None,
            "oorsprong": "storing",
            "bron_id": bron,
            "agent": p.get("agent") or "axe-core",
            "soort": p.get("soort") or "cron",
        })
    return uit


def storing_taken_te_sluiten(open_taken: list[dict], kapot: list[dict]) -> list[str]:
    """Open "Fix:"-taken waarvan de bron niet meer kapot is (24 nov).

    Gemeten: "Fix: ... sleutel dax-northsea-01" bleef sinds 21 nov open terwijl
    de bron die dag al klaar was; elke ronde liet Claude er 5 minuten op vastlopen
    en de ronde telde als 'fail'. Alleen pending (een lopende run maakt zichzelf af).
    """
    nog_kapot = {str(p.get("id")) for p in kapot if p.get("id")}
    uit = []
    for t in open_taken:
        meta = t.get("metadata") or {}
        bron = meta.get("bron_id") or (t.get("payload") or {}).get("bron_id")
        if (str(t.get("status") or "") == "pending" and meta.get("oorsprong") == "storing"
                and bron and str(bron) not in nog_kapot):
            uit.append(str(t.get("id")))
    return uit


def ids_verzonnen_te_sluiten(rijen: list[dict]) -> list[str]:
    """Pending verzinsels, één keer dicht. Luka's eigen taken blijven."""
    uit = []
    for r in rijen:
        if not is_verzonnen_planner(r):
            continue
        if str(r.get("status") or "") != "pending":
            continue
        if (r.get("metadata") or {}).get("goedkeuring") == "ja":
            continue
        if r.get("id"):
            uit.append(str(r["id"]))
    return uit


# ── Staat op schijf ──────────────────────────────────────────────────────────

def lees_staat() -> dict:
    try:
        with open(STAAT_PAD, "r", encoding="utf-8") as f:
            return json.load(f)
    except (OSError, json.JSONDecodeError):
        return {}


def schrijf_staat(staat: dict) -> None:
    os.makedirs(os.path.dirname(STAAT_PAD), exist_ok=True)
    tmp = STAAT_PAD + ".tmp"
    with open(tmp, "w", encoding="utf-8") as f:
        json.dump(staat, f, ensure_ascii=False, indent=1)
    os.replace(tmp, STAAT_PAD)


# ── De ronde ─────────────────────────────────────────────────────────────────

class Planner:
    """Eén ronde plannen en uitvoeren. sb: supabase-client-fabriek; run_agent uit agent_runner."""

    def __init__(self, sb: Callable[[], Any], run_agent: Callable[..., dict], repos: Callable[[], dict],
                 houd_warm: Optional[Callable[[str], dict]] = None):
        self.sb = sb
        self.run_agent = run_agent
        self.repos = repos
        # agent_runner.houd_warm op de agent-host; None = geen check-ins (tests, VPS).
        self.houd_warm = houd_warm
        self.bezig = False
        self._ronde_slot = threading.Lock()

    # context ---------------------------------------------------------------
    def _herinneringen(self, agent: str, n: int = 25) -> str:
        try:
            rijen = (self.sb().table("memory").select("agent,kind,content,created_at")
                     .in_("agent", list({GEHEUGEN_AGENT[agent], "global"}))
                     .order("created_at", desc=True).limit(n).execute().data) or []
        except Exception as e:  # noqa: BLE001
            log.warning("planner: geheugen lezen faalde: %s", e)
            return ""
        regels = [f"- [{r.get('kind')}] {str(r.get('content') or '')[:220]}" for r in rijen]
        # Ook het doorzoekbare geheugen (rag_memories): daar schrijven de chat en
        # de code-runs op een abonnement hun uitkomst. Zonder dit plande de
        # planner naast wat je vandaag in de chat besprak in plaats van erop.
        try:
            rag = (self.sb().table("rag_memories").select("category,content,created_at")
                   .in_("category", ["agent", "user"])
                   .order("created_at", desc=True).limit(15).execute().data) or []
            regels += [f"- [{r.get('category')}] {str(r.get('content') or '')[:220]}" for r in rag]
        except Exception as e:  # noqa: BLE001
            log.warning("planner: rag_memories lezen faalde: %s", e)
        return "\n".join(regels)

    def _git(self) -> str:
        regels = []
        for naam, pad in sorted(self.repos().items()):
            try:
                st = subprocess.run(["git", "-C", pad, "status", "--short", "--branch"],
                                    capture_output=True, text=True, timeout=15).stdout.strip().splitlines()
                lg = subprocess.run(["git", "-C", pad, "log", "-5", "--format=%h %ar %s"],
                                    capture_output=True, text=True, timeout=15).stdout.strip()
            except Exception as e:  # noqa: BLE001
                regels.append(f"## {naam}: git niet leesbaar ({e})")
                continue
            regels.append(f"## {naam} ({pad})\n{st[0] if st else ''}  · {max(0, len(st) - 1)} gewijzigde bestanden\n{lg}")
        return "\n".join(regels)

    def _context(self, agent: str) -> str:
        delen = [f"Nu: {datetime.now().strftime('%A %d %B %Y %H:%M')}"]
        if agent == "code-agent":
            delen.append("REPO'S\n" + self._git())
        delen.append("RECENT GEHEUGEN\n" + self._herinneringen(agent))
        return "\n\n".join(delen)

    def _open_taken(self, agent: str) -> list[dict]:
        try:
            return (self.sb().table("core_tasks").select(
                        "id,title,goal,status,assignee,requested_by,capability,execution_mode,"
                        "payload,metadata,created_at,updated_at")
                    .eq("capability", "planner").eq("assignee", agent)
                    .in_("status", ["pending", "running"])
                    .order("created_at", desc=False).limit(100).execute().data) or []
        except Exception as e:  # noqa: BLE001
            log.warning("planner: open taken lezen faalde: %s", e)
            return []

    # motoren ---------------------------------------------------------------
    def _werkrepo(self, voorkeur: Optional[str], streng: bool = False) -> Optional[str]:
        """De repo om in te werken.

        streng (schrijftaken): noemt de taak een repo, dan DIE of niets. Gemeten
        14 september: de Code Agent stelde "Privacy-link in axon-memory" voor,
        en axon-memory staat op main. Terugvallen op axe-core zou na goedkeuring
        in de verkeerde repo schrijven.
        """
        from agent_runner import repo_status
        status = repo_status()
        if voorkeur and status.get(voorkeur, {}).get("runnable"):
            return voorkeur
        if streng and voorkeur:
            return None
        bruikbaar = sorted(n for n, s in status.items() if s.get("runnable"))
        return "axe-core" if "axe-core" in bruikbaar else (bruikbaar[0] if bruikbaar else None)

    def _sleutels(self, prompt: str) -> tuple[Optional[str], str]:
        import httpx
        try:
            r = httpx.post(PROXY_URL, headers=_proxy_headers(),
                           json={**SLEUTEL_MODEL, "key": "",
                                 "messages": [{"role": "user", "content": prompt}]}, timeout=60)
            if r.status_code != 200:
                return None, f"sleutels: proxy {r.status_code} {r.text[:200]}"
            return str(r.json().get("text") or ""), ""
        except Exception as e:  # noqa: BLE001
            return None, f"sleutels: {e}"

    def _vraag(self, staat: dict, motor: str, prompt: str, repo: str, modus: str = "plan") -> tuple[Optional[str], str]:
        """Eén sessie. Geeft (tekst, fout). Houdt budget en koeling bij.

        Cursor leest sinds 14 september in `--mode ask` (zie agent_runner), dus
        die plant en leest nu ook zelf.
        """
        nu = datetime.now()
        vandaag = nu.strftime("%Y-%m-%d")
        if motor == "sleutels" or motor not in ABONNEMENTEN:
            staat["laatste_motor"] = motor
            return self._sleutels(prompt)
        if koelt(staat, motor, nu):
            return None, f"{motor} koelt tot {staat['koeling'][motor]}"
        if budget_over(staat, motor, vandaag) <= 0:
            return None, f"{motor}: dagbudget van {DAGBUDGET} runs op"
        # Jouw werk gaat voor. Is deze motor nu bezig (een run uit de Code Editor
        # of de chat), dan begint de planner er niet aan: de volgende ronde komt
        # vanzelf. En hooguit vijf minuten, zodat een run van jou die er tóch
        # tussen komt nooit lang op de planner wacht (agent_runner: één sessie
        # per motor tegelijk).
        try:
            from agent_runner import _motor_slot
            if _motor_slot(motor).locked():
                return None, f"{motor} is bezig met ander werk; volgende ronde"
        except ImportError:
            pass
        if modus == "acceptEdits":
            uit = self.run_agent(repo, prompt, modus, BOUW_RUN_S, motor, checks=True)
        else:
            uit = self.run_agent(repo, prompt, modus, PLANNER_RUN_S, motor)
        # De runner kan zelf een andere stoel kiezen. Boek op de werkelijke
        # stoelen, niet iedere beurt op de voorkeur die niet eens draaide.
        for gebruikt in dict.fromkeys(uit.get("seats_tried") or [uit.get("engine") or motor]):
            tel_gebruik(staat, gebruikt, vandaag)
        staat["laatste_motor"] = uit.get("engine") or motor
        # Stoelen die onderweg uitvielen: ook als een andere het overnam moet
        # Luka weten dat die ene opnieuw moet inloggen (9 nov: Claude 2).
        overgenomen_door = uit.get("engine") if uit.get("status") == "ok" else None
        for stoel, stoelfout in (uit.get("seat_errors") or {}).items():
            if markeer_kapot(staat, stoel, str(stoelfout), nu) and overgenomen_door:
                staat["account_kapot"][stoel]["overgenomen_door"] = overgenomen_door
        if uit.get("status") == "ok":
            gebruikte = uit.get("engine") or motor
            (staat.get("account_kapot") or {}).pop(gebruikte, None)
            if gebruikte == motor:
                (staat.get("account_kapot") or {}).pop(motor, None)
            # Een echte run ververst het token net zo goed als een check-in.
            staat.setdefault("warm", {})[motor] = {"at": nu.isoformat(), "ok": True, "via": "run"}
            return str(uit.get("result") or ""), ""
        fout = str(uit.get("error") or uit.get("result") or "onbekende fout")
        tot = limiet_tot(fout, nu)
        if tot:
            staat.setdefault("koeling", {})[motor] = tot.isoformat()
        markeer_kapot(staat, motor, fout, nu)
        return None, fout[-400:]

    def _houd_warm(self, staat: dict, nu: datetime, engines: Optional[dict] = None) -> dict:
        """Check-in op elke Claude-stoel die een dag niets deed (agent_runner.houd_warm).

        Lukt hij niet op login, dan staat de stoel meteen in account_kapot en
        meldt _meld_accounts het deze ronde nog -- niet pas als een taak hem nodig heeft.
        """
        nodig = warm_nodig(staat, nu)
        if not nodig or self.houd_warm is None:
            return {}
        engines = engines if engines is not None else self._engines()
        verslag: dict[str, str] = {}
        for motor in nodig:
            e = engines.get(motor) or {}
            if not e.get("aanwezig") or e.get("ingelogd") is False:
                verslag[motor] = "overgeslagen: " + ("niet ingelogd" if e.get("aanwezig") else "niet geïnstalleerd")
                continue
            uit = self.houd_warm(motor)
            if uit.get("status") == "skip":
                verslag[motor] = "overgeslagen: " + str(uit.get("reden"))
                continue
            ok = uit.get("status") == "ok"
            rij: dict[str, Any] = {"at": nu.isoformat(), "ok": ok, "via": "check-in"}
            if ok:
                (staat.get("account_kapot") or {}).pop(motor, None)
            else:
                rij["fout"] = str(uit.get("error") or "")[-300:]
                markeer_kapot(staat, motor, rij["fout"], nu)
            staat.setdefault("warm", {})[motor] = rij
            verslag[motor] = "ok" if ok else "fout"
        return verslag

    def _engines(self) -> dict:
        try:
            from agent_runner import engine_status
            return engine_status()
        except Exception as e:  # noqa: BLE001
            log.warning("planner: motorstatus lezen faalde: %s", e)
            return {}

    def _meld_accounts(self, staat: dict, engines: dict) -> list[str]:
        """Eén core_notifications-rij per account dat net stuk ging. Geeft de meldingen terug."""
        gemeld = []
        for motor, k in (staat.get("account_kapot") or {}).items():
            if k.get("gemeld"):
                continue
            e = engines.get(motor) or {}
            wie = e.get("label") or motor
            r = str(k.get("reden", ""))
            if r.startswith("betaling"):
                actie, reden = "pay the open invoice with the provider", "payment needed"
            elif r.startswith("door de organisatie"):
                actie, reden = ("turn subscription access for Claude Code back on in that organisation's "
                                "settings, or log this slot in with another account"), "blocked by its organisation"
            else:
                actie, reden = (f"log in again on {_DEZE_MAC}: {e.get('login') or motor + ' login'}",
                                "login expired")
            door = k.get("overgenomen_door")
            if door:
                door_label = (engines.get(door) or {}).get("label") or door
                overname = f"{door_label} took over its work, nothing stopped."
            else:
                overname = "The agents switch to another logged-in account where allowed."
            tekst = f"{wie} stopped working for the agents ({reden}). {overname} Fix: {actie}."
            try:
                self.sb().table("core_notifications").insert({"type": "error", "message": tekst[:1900]}).execute()
                k["gemeld"] = True
                gemeld.append(tekst)
            except Exception as e2:  # noqa: BLE001
                log.warning("planner: accountmelding faalde: %s", e2)
        return gemeld

    def _bewijs(self, repo: str) -> dict:
        """Wat er in de repo echt veranderde: de diff, niet het verhaal van het model."""
        pad = (self.repos() or {}).get(repo)
        if not pad:
            return {"repo": repo, "leesbaar": False}
        try:
            stat = subprocess.run(["git", "-C", pad, "diff", "--stat", "HEAD"],
                                  capture_output=True, text=True, timeout=20).stdout.strip()
            nieuw = subprocess.run(["git", "-C", pad, "ls-files", "--others", "--exclude-standard"],
                                   capture_output=True, text=True, timeout=20).stdout.split()
        except Exception as e:  # noqa: BLE001
            return {"repo": repo, "leesbaar": False, "fout": str(e)[:200]}
        return {"repo": repo, "leesbaar": True, "diffstat": stat[-1500:], "nieuwe_bestanden": nieuw[:50],
                "veranderd": bool(stat or nieuw)}

    # schrijven -------------------------------------------------------------
    def _maak_taak(self, agent: str, motor: str, v: dict) -> Optional[dict]:
        repo = v.get("repo")
        repo = REPO_ALIAS.get(repo or "", repo) or repo_uit_tekst(f"{v['titel']} {v['doel']}")
        oorsprong = v.get("oorsprong") if v.get("oorsprong") in ECHTE_OORSPRONG else None
        if not oorsprong:
            return None
        app = app_voor_repo(repo, agent, f"{v['titel']} {v['doel']}")
        row = {
            "title": v["titel"],
            "goal": v["doel"],
            "description": v.get("waarom") or None,
            "status": "pending",
            "priority": v["prioriteit"],
            "assignee": agent,
            "capability": "planner",
            "execution_mode": "read" if v["risico"] == "lezen" else "patch",
            "source_app": "axe_core",
            "requested_by": "planner",
            "payload": {"repo": repo, "bron_id": v.get("bron_id")},
            "metadata": {
                "planner": True, "agent": agent, "motor": motor, "risico": v["risico"],
                "goedkeuring": goedkeuring_voor_taak(v["titel"], v.get("doel") or "", app),
                "uiStatus": "todo", "app": app,
                "oorsprong": oorsprong, "bron_id": v.get("bron_id"),
            },
        }
        try:
            gemaakt = self.sb().table("core_tasks").insert(row).execute().data[0]
        except Exception as e:  # noqa: BLE001
            log.warning("planner: taak wegschrijven faalde: %s", e)
            return None
        if gemaakt and row["metadata"].get("goedkeuring") == "nodig":
            try:
                from goedkeuring_melding import vraag_luka
                vraag_luka(
                    self.sb(), gemaakt["id"],
                    titel=v["titel"],
                    detail=v.get("doel") or v.get("waarom") or "",
                    kind="leave_plan",
                    requested_by="planner",
                )
            except Exception as e:  # noqa: BLE001
                log.warning("planner: goedkeuring-rij schrijven faalde: %s", e)
        return gemaakt

    def _claim(self, taak_id: str) -> bool:
        rijen = (self.sb().table("core_tasks")
                 .update({"status": "running", "worker_id": "planner-mac",
                          "started_at": datetime.now(timezone.utc).isoformat(),
                          # Zonder lease ziet claim_next_core_task een 'running'-taak als
                          # verweesd: de VPS-worker pakte hem binnen een minuut over en
                          # zette er "No handler for planner" op (10-11 okt). Drie runs
                          # (de accountterugval) plus marge.
                          "lease_expires_at": (datetime.now(timezone.utc)
                                               + timedelta(seconds=3 * BOUW_RUN_S + BOUW_CHECKS_S + 300)).isoformat()})
                 .eq("id", taak_id).eq("status", "pending").eq("capability", "planner")
                 .execute().data)
        return bool(rijen)

    def _sluit(self, taak: dict, tekst: Optional[str], fout: str,
               motor: Optional[str] = None, bewijs: Optional[dict] = None) -> None:
        meta = dict(taak.get("metadata") or {})
        if motor:
            meta["motor_gebruikt"] = motor
        if bewijs is not None:
            meta["bewijs"] = bewijs
            if bewijs.get("leesbaar") and not bewijs.get("veranderd"):
                # Eerlijk in de lijst: het model zegt misschien dat het bouwde,
                # de repo zegt van niet.
                meta["geen_wijziging"] = True
                tekst = f"[No changes in the repo after this run]\n\n{tekst}" if tekst else tekst
        meta["uiStatus"] = "done" if tekst else "blocked"
        if is_bouw_next_step(taak) and tekst:
            # Een coding-run kan klaar zijn terwijl het product nog niet live is.
            publicatie = (bewijs or {}).get("publicatie") or {}
            levering = "review_required" if publicatie.get("gepusht") else "not_delivered"
            meta["delivery_status"] = levering
            meta["uiStatus"] = "in-progress" if levering == "review_required" else "blocked"
            meta["progress"] = 75 if levering == "review_required" else 0
        meta["pogingen"] = int(meta.get("pogingen") or 0) + (0 if tekst else 1)
        # Niet eindeloos opnieuw: dat kost elke ronde budget voor niets.
        opgegeven = not tekst and meta["pogingen"] >= MAX_POGINGEN
        velden = {
            "status": "completed" if tekst else ("failed" if opgegeven else "pending"),
            "worker_id": None,
            "lease_expires_at": None,
            "metadata": meta,
            "updated_at": datetime.now(timezone.utc).isoformat(),
        }
        if tekst and motor:
            velden["provider_used"] = motor
        if tekst:
            velden["result"] = {"output": tekst[:8000], **({"bewijs": bewijs} if bewijs else {})}
            velden["completed_at"] = datetime.now(timezone.utc).isoformat()
            # Een oude fout (no_handler, verlopen login) hoort niet bij een geslaagde run.
            velden["error"] = None
        else:
            import bouw_publiceer
            velden["error"] = bouw_publiceer.taak_fout_veld(fout, bewijs)
            if bewijs:
                velden["result"] = {"output": fout[:4000], "bewijs": bewijs}
        self.sb().table("core_tasks").update(velden).eq("id", taak["id"]).execute()
        if is_bouw_next_step(taak):
            self._meld_bouw(taak, meta, tekst, fout, bewijs)
        if tekst:
            agent = meta.get("agent") or "axe-core"
            try:
                self.sb().table("memory").insert({
                    "agent": GEHEUGEN_AGENT.get(agent, "global"),
                    "user_id": LUKA_TEKST_ID,
                    "kind": "planner_uitkomst",
                    "key": f"planner:{taak['id']}",
                    "content": f"{taak.get('title')}\n\n{tekst[:4000]}",
                    "category": "planner",
                    "source": "planner",
                    "importance": 0.6,
                }).execute()
            except Exception as e:  # noqa: BLE001
                log.warning("planner: uitkomst naar geheugen faalde: %s", e)

    def _meld_bouw(self, taak: dict, meta: dict, tekst: Optional[str], fout: str,
                   bewijs: Optional[dict]) -> None:
        """Eén korte, eerlijke uitkomst naar dezelfde bel op Macs en Samsung."""
        titel = str(taak.get("title") or "Product build")[:140]
        pub = (bewijs or {}).get("publicatie") or {}
        if not tekst:
            soort, status = "error", "blocked"
            detail = f"{fout[:900]}\nAXE will retry within its task budget, then move to other work."
        elif pub.get("gepusht"):
            soort, status = "info", "ready for review"
            detail = f"Project checks passed. Code is pushed. Integration and deployment are not verified. {pub.get('pr') or ''}"
        else:
            soort, status = "warning", "not delivered"
            detail = str(pub.get("reden") or "No verified code delivery. AXE has not marked this product live.")[:400]
        sleutel = f"{taak['id']}:{status}:{detail}"
        if (taak.get("metadata") or {}).get("last_build_notice") == sleutel:
            return
        try:
            self.sb().table("core_notifications").insert({
                "type": soort, "message": f"Task {status}: {titel}\n{detail}"[:1900],
            }).execute()
            meta["last_build_notice"] = sleutel
            self.sb().table("core_tasks").update({"metadata": meta}).eq("id", taak["id"]).execute()
        except Exception as exc:  # noqa: BLE001
            log.warning("planner: bouwmelding kon niet worden opgeslagen: %s", exc)

    def _voer_uit(self, staat: dict, taak: dict, motoren: Optional[dict] = None,
                  engines: Optional[dict] = None) -> dict:
        meta = taak.get("metadata") or {}
        gevraagd = (REPO_ALIAS.get((taak.get("payload") or {}).get("repo") or "")
                    or (taak.get("payload") or {}).get("repo")
                    or repo_uit_tekst(f"{taak.get('title') or ''} {taak.get('goal') or ''}"))
        eigenaar = andere_manager_voor(gevraagd, str(taak.get("title") or ""), str(taak.get("goal") or ""))
        if eigenaar and is_bouw_next_step(taak):
            return self._handoff_andere_manager(taak, eigenaar, gevraagd)
        agent = meta.get("agent") or taak.get("assignee") or "axe-core"
        if agent not in AGENTS:
            agent = "axe-core"
        motoren = motoren or STANDAARD_MOTOREN
        gewenst = meta.get("motor") or motoren.get(agent) or STANDAARD_MOTOREN[agent]
        schrijven = meta.get("risico") == "schrijven"
        if schrijven and agent not in ("code-agent", "maps-agent"):
            return {"taak": taak["id"], "overgeslagen": "alleen de Code Agent en de Northsea Desk voeren schrijftaken uit"}
        if schrijven and not gevraagd:
            # Nooit raden waar geschreven wordt: zie repo_uit_tekst.
            return {"taak": taak["id"], "overgeslagen": "schrijftaak noemt geen (bekende) repo"}
        # Eerst de checkout op de repo waar het product nu leeft (en bij Trading OS
        # van main/snapshot af op de werkbranch), anders weigert _werkrepo een
        # oude TRADING-OS-boom op main voordat we hem kunnen omzetten.
        canon = self._canon(gevraagd) if gevraagd else {"actie": "geen"}
        if canon.get("geblokkeerd"):
            return {"taak": taak["id"], "overgeslagen": canon["geblokkeerd"]}
        repo = self._werkrepo(gevraagd, streng=schrijven)
        if not repo:
            return {"taak": taak["id"], "overgeslagen":
                    f"repo {gevraagd} mag niet (beschermde branch of niet op de whitelist)" if gevraagd
                    else "geen bruikbare repo (alle op main/master of weg)"}
        engines = engines if engines is not None else self._engines()
        motor, afgevallen = kies_motor(staat, agent, gewenst, motoren, engines, datetime.now(),
                                       taak=taak)
        if not motor:
            return self._blokkeer(taak, afgevallen)
        if is_bouw_next_step(taak) and motor not in ABONNEMENTEN:
            afgevallen[motor] = "bouwloop uses Luka's CLI seats only (Claude/ChatGPT/Cursor)"
            motor, meer = kies_motor(staat, agent, gewenst, motoren, engines, datetime.now(),
                                     uitsluiten={motor}, taak=taak)
            afgevallen.update(meer)
            if not motor:
                return self._blokkeer(taak, afgevallen)
        if not self._claim(taak["id"]):
            return {"taak": taak["id"], "overgeslagen": "al opgepakt"}
        # Faalt de motor op zijn ACCOUNT, dan meteen het volgende account: de
        # taak kan er niets aan doen. Hooguit drie, zodat een kapotte dag geen
        # abonnementen opbrandt.
        tekst, fout, geprobeerd = None, "", []
        vers = self._ververs(repo) if schrijven and bouw_publiceer_aan() else None
        bouwljist = self._bouwljist(repo) if schrijven and repo == "trading-os" else None
        if bouwljist is not None and not bouwljist.get("ok"):
            bewijs = {"repo": repo, "leesbaar": True, "veranderd": False, "bouwljist": bouwljist}
            if vers and vers.get("actie") != "geen":
                bewijs["werkbranch"] = vers
            reden = bouwljist.get("reden") or "no open BOUWLIJST task"
            self._sluit(taak, f"Skipped: {reden}", "", motor, bewijs)
            return {"taak": taak["id"], "ok": True, "overgeslagen": reden, "bewijs": bewijs,
                    "motoren": [motor]}
        extra = ""
        eerder = ((meta.get("bewijs") or {}).get("verification") or {})
        if eerder.get("passed") is False:
            extra += "\nPrevious host verification failed. Fix this before adding new work:\n" + json.dumps(eerder, ensure_ascii=False)[-6000:] + "\n"
        if bouwljist is not None:
            import bouw_publiceer
            extra += "\n" + bouw_publiceer.trading_os_prompt(bouwljist) + "\n"
        if schrijven and bouw_publiceer_aan():
            extra += self._archief_hint(repo, vers)
        prompt = (
            f"Taak van de planner ({AGENT_LABEL[agent]}): {taak.get('title')}\n\n{taak.get('goal')}\n"
            + extra
            + ("Je mag bestanden in deze repo aanpassen. Commit en push NIET zelf: de planner legt je "
               "wijzigingen na afloop vast op deze branch en zet ze in een draft-PR voor Luka.\n"
               if schrijven else "Alleen lezen: verander niets. Geef een beknopt, concreet verslag.\n")
            + "Zet je volledige verslag in je antwoord zelf. Schrijf geen plan- of verslagbestand.\n"
        )
        for _ in range(3):
            geprobeerd.append(motor)
            tekst, fout = self._vraag(staat, motor, prompt, repo, "acceptEdits" if schrijven else "plan")
            if tekst or not wissel_motor(fout):
                break
            afgevallen[motor] = wissel_motor(fout) or "account werkt niet"
            motor, meer = kies_motor(staat, agent, gewenst, motoren, engines, datetime.now(),
                                     uitsluiten=set(geprobeerd), taak=taak)
            afgevallen.update(meer)
            if not motor:
                break
        bewijs = self._bewijs(repo) if schrijven and tekst else None
        if bewijs is not None and vers and vers.get("actie") != "geen":
            bewijs["werkbranch"] = vers
        if bewijs is not None and canon.get("actie") == "overgezet":
            bewijs["repo_overgezet"] = canon
        if bewijs is not None and bouwljist is not None:
            bewijs["bouwljist"] = {
                "id": (bouwljist.get("volgende") or {}).get("id"),
                "titel": (bouwljist.get("volgende") or {}).get("titel"),
                "bestand": "docs/BOUWLIJST.md",
                "basis": bouw_publiceer.TRADING_OS_BASIS,
                "repo": "Ldezeeuw445/trading-os-app",
            }
        if is_bouw_next_step(taak) and bewijs and bewijs.get("veranderd"):
            import bouw_publiceer
            from agent_runner import _repo_pad
            pad, _, pad_fout = _repo_pad(repo)
            verificatie = ({"passed": False, "reason": pad_fout, "checks": []} if pad_fout else
                           bouw_publiceer.verifieer_bouw(pad, budget_s=BOUW_CHECKS_S))
            bewijs["verification"] = verificatie
            if not verificatie.get("passed"):
                bewijs["agent_report"] = str(tekst or "")[:4000]
                fout = str(verificatie.get("reason") or "Project checks are not verified")
                self._sluit(taak, None, fout, staat.get("laatste_motor") or geprobeerd[-1], bewijs)
                return {"taak": taak["id"], "ok": False, "fout": fout, "bewijs": bewijs, "motoren": geprobeerd}
        if bewijs and bewijs.get("veranderd"):
            # Vastleggen en als draft-PR op GitHub, anders stapelt het werk zich
            # ongezien op in de checkout op de Mac (zie bouw_publiceer.py).
            pub = self._publiceer(repo, taak, tekst)
            bewijs["publicatie"] = pub
            if pub.get("gepusht"):
                regel = f"[Pushed {pub.get('sha')} to {pub.get('branch')}" + (f"; draft PR: {pub['pr']}]" if pub.get("pr") else "]")
                tekst = f"{regel}\n\n{tekst}"
            elif pub.get("geblokkeerd"):
                tekst = f"[Not pushed: {pub.get('reden')}. The change stays in the checkout for review.]\n\n{tekst}"
        self._sluit(taak, tekst, fout, staat.get("laatste_motor") or geprobeerd[-1], bewijs)
        return {"taak": taak["id"], "ok": bool(tekst), "fout": fout or None, "motoren": geprobeerd,
                **({"bewijs": bewijs} if bewijs else {})}

    def _handoff_andere_manager(self, taak: dict, manager: str, repo: Optional[str]) -> dict:
        """Sluit de bouwlus-taak en zet een nieuwe klaar voor de eigenaar-manager.

        Niet bouwen in AXE CORE: axe-trading-core hoort bij `trading`. Trading OS
        zelf blijft in deze lus (trading-os-app, main).
        """
        if not self._claim(taak["id"]):
            return {"taak": taak["id"], "overgeslagen": "al opgepakt"}
        titel = str(taak.get("title") or "Build next step")
        meta = dict(taak.get("metadata") or {})
        nieuw = {
            "title": titel,
            "goal": taak.get("goal") or "",
            "description": (
                f"Handoff from AXE CORE: repo {repo or titel!r} is owned by {manager}, "
                "not built in the AXE CORE checkout."
            ),
            "status": "pending",
            "priority": taak.get("priority") or "medium",
            "assignee": manager,
            "capability": manager,
            "execution_mode": "patch",
            "source_app": "axe_core",
            "requested_by": taak.get("requested_by") or "luka",
            "payload": {**(taak.get("payload") or {}), "repo": repo, "handoff_from": taak["id"]},
            "metadata": {
                **meta,
                "agent": manager,
                "oorsprong": "handoff",
                "handoff_from": taak["id"],
                "niet_in_axe_core": True,
            },
        }
        try:
            gemaakt = self.sb().table("core_tasks").insert(nieuw).execute().data[0]
            nieuw_id = (gemaakt or {}).get("id")
        except Exception as e:  # noqa: BLE001
            fout = f"Handoff to {manager} failed: {e}"
            self._sluit(taak, None, fout, None)
            return {"taak": taak["id"], "ok": False, "fout": fout}
        tekst = (
            f"Handed off to {manager}: repo {repo or titel!r} is owned by that manager, "
            f"not built in AXE CORE. New task: {nieuw_id}."
        )
        self._sluit(taak, tekst, "", None)
        return {"taak": taak["id"], "ok": True, "handoff": manager, "nieuw": nieuw_id}

    def _publiceer(self, repo: str, taak: dict, verslag: Optional[str]) -> dict:
        import bouw_publiceer
        if not bouw_publiceer.aan():
            return {"gepusht": False, "reden": "AXE_BOUW_PUSH=0"}
        try:
            from agent_runner import _git, _repo_pad, commit_en_push
        except ImportError as e:
            return {"gepusht": False, "reden": f"agent_runner: {e}"}
        return bouw_publiceer.publiceer(
            repo, str(taak.get("title") or "AXE build run"), verslag or "", str(taak.get("id")),
            git=_git, commit_en_push=commit_en_push, repo_pad=_repo_pad,
            token=bouw_publiceer.github_token())

    def _canon(self, repo: str) -> dict:
        """Werk in de repo waar het product nu leeft (bouw_publiceer.zorg_voor_canon)."""
        import bouw_publiceer
        try:
            from agent_runner import WERK_MAP, WERK_OVERRIDES, _git, _repos
        except ImportError as e:
            return {"actie": "geen", "reden": f"agent_runner: {e}"}
        # 26 nov: de werkkopie stond op /Volumes/EagetSSD en die schijf hing niet
        # aan de Mac. git(cwd=<weg>) gaf FileNotFoundError en de HELE ronde viel
        # om (9x op rij "Failing" op Home). Nu: alleen deze taak overslaan, met
        # waarom -- de rest van de ronde loopt door.
        pad_nu = _repos().get(repo)
        if pad_nu and not os.path.exists(pad_nu):
            return {"actie": "geen", "geblokkeerd": f"{repo}: {pad_nu} is not there (external disk unplugged?)"}
        uit = bouw_publiceer.zorg_voor_canon(_git, repo, _repos().get(repo),
                                             werk_map=WERK_MAP, overrides_pad=WERK_OVERRIDES)
        if uit.get("actie") == "overgezet":
            log.info("planner: %s wijst nu naar %s (%s)", repo, uit.get("naar"), uit.get("pad"))
        # De eigen checkout van AXE (waar de app en axe-autosync uit draaien)
        # nooit van branch laten wisselen: een eigen worktree voor de lus.
        eigen = bouw_publiceer.zorg_voor_eigen_worktree(
            _git, repo, _repos().get(repo), eigen_pad=os.path.dirname(os.path.abspath(__file__)),
            werk_map=WERK_MAP, overrides_pad=WERK_OVERRIDES, basis_naam=bouw_publiceer.basis_voor(repo))
        if eigen.get("actie") == "worktree" or eigen.get("reden"):
            uit = {**uit, "eigen_worktree": eigen}
            log.info("planner: %s eigen worktree: %s", repo, eigen)
        if eigen.get("reden") and eigen.get("actie") == "geen":
            # Liever geen run dan een run die de checkout van de app verplaatst.
            return {**uit, "geblokkeerd": eigen["reden"]}
        pad = _repos().get(repo)
        if pad:
            werk = bouw_publiceer.zorg_voor_werkbranch(
                _git, pad, basis_naam=bouw_publiceer.basis_voor(repo))
            if werk.get("actie") == "gezet":
                uit = {**uit, "werkbranch": werk}
                log.info("planner: %s staat nu op %s vanaf %s", repo, werk.get("branch"), werk.get("basis"))
        return uit

    def _ververs(self, repo: str) -> dict:
        """Basisbranch binnenhalen op de werkbranch voor een schrijfrun."""
        import bouw_publiceer
        try:
            from agent_runner import _git, _repo_pad
        except ImportError as e:
            return {"actie": "geen", "reden": f"agent_runner: {e}"}
        pad, branch, fout = _repo_pad(repo)
        if fout:
            return {"actie": "geen", "reden": fout}
        return bouw_publiceer.ververs_werkbranch(
            _git, pad, branch,
            basis_naam=bouw_publiceer.basis_voor(repo),
            verboden=bouw_publiceer.verboden_basis(repo))

    def _archief_hint(self, repo: str, vers: dict | None) -> str:
        """Bewaard werk van deze werkbranch noemen, zodat de lus port in plaats van herschrijft."""
        import bouw_publiceer
        try:
            from agent_runner import _git, _repo_pad
        except ImportError:
            return ""
        pad, branch, fout = _repo_pad(repo)
        if fout:
            return ""
        try:
            namen = bouw_publiceer.archieven(_git, pad, branch)
            aantal = bouw_publiceer.archief_aantal(_git, pad, branch)
        except Exception as e:  # noqa: BLE001
            log.info("planner: archieven van %s onleesbaar (%s)", repo, e)
            return ""
        basis = (vers or {}).get("basis") or f"origin/{bouw_publiceer.basis_voor(repo) or 'main'}"
        if aantal >= bouw_publiceer.TREDMOLEN_DREMPEL:
            # Zichtbaar in het log, niet alleen in het prompt: een lus die zich
            # vastdraait hoort op te vallen zonder dat iemand de takken telt.
            log.warning("planner: %s is al %d keer gearchiveerd op %s — zoekt de lus de oorzaak?",
                        repo, aantal, branch)
        return "\n" + bouw_publiceer.archief_prompt(namen, basis, aantal) if namen else ""

    def _bouwljist(self, repo: str) -> dict:
        """Eerste open taak uit docs/BOUWLIJST.md in de (net ververste) checkout."""
        import bouw_publiceer
        try:
            from agent_runner import _repo_pad
        except ImportError as e:
            return {"ok": False, "reden": f"agent_runner: {e}"}
        pad, _, fout = _repo_pad(repo)
        if fout:
            return {"ok": False, "reden": fout}
        rel = (bouw_publiceer.canon_info(repo).get("taken") or bouw_publiceer.TRADING_OS_TAKEN)
        return bouw_publiceer.volgende_bouwljist_in(pad, rel)

    def _blokkeer(self, taak: dict, afgevallen: dict) -> dict:
        """Keten op: deferred, nooit failed. Zichtbaar geblokkeerd tot er weer plek is."""
        from provider_router import WACHT_STANDAARD_S, wacht_na_keten
        reden = "no logged-in CLI engine: " + "; ".join(f"{m}: {r}" for m, r in afgevallen.items())
        wacht = wacht_na_keten(afgevallen)
        tot = datetime.now(timezone.utc) + timedelta(seconds=wacht or WACHT_STANDAARD_S)
        meta = dict(taak.get("metadata") or {})
        meta["uiStatus"] = "blocked"
        meta["geblokkeerd"] = reden[:600]
        meta["wacht_tot"] = tot.isoformat()
        try:
            self.sb().table("core_tasks").update({
                "metadata": meta, "error": {"message": reden[:1000]},
                "next_attempt_at": tot.isoformat(),
                "updated_at": datetime.now(timezone.utc).isoformat(),
            }).eq("id", taak["id"]).eq("status", "pending").execute()
        except Exception as e:  # noqa: BLE001
            log.warning("planner: blokkeren faalde: %s", e)
        return {"taak": taak["id"], "geblokkeerd": reden, "deferred": True, "retry_after_s": wacht}

    def _luka_werk(self) -> list[dict]:
        try:
            rijen = (self.sb().table("core_tasks")
                     .select("id,title,goal,status,assignee,requested_by,capability,metadata,error")
                     .in_("status", list(VOLGENDE_STAP))
                     .order("updated_at", desc=True).limit(40).execute().data) or []
        except Exception as e:  # noqa: BLE001
            log.warning("planner: luka-werk lezen faalde: %s", e)
            return []
        return [r for r in rijen if is_luka_vraag(r)]

    def _echte_storingen(self) -> list[dict]:
        kapot: list[dict] = []
        self._storingen_compleet = False
        gelezen = 0
        try:
            crons = (self.sb().table("core_schedules")
                     .select("id,name,job_key,last_status,enabled,metadata")
                     .eq("enabled", True).limit(80).execute().data) or []
            for c in crons:
                if not is_echte_storing(c):
                    continue
                kapot.append({
                    "id": c.get("job_key") or c.get("id"),
                    "naam": c.get("name"),
                    "last_status": c.get("last_status"),
                    "soort": "cron",
                    "agent": "axe-core",
                })
            gelezen += 1
        except Exception as e:  # noqa: BLE001
            log.warning("planner: crons lezen faalde: %s", e)
        try:
            wacht = (self.sb().table("core_tasks")
                     .select("id,title,status,assignee,metadata")
                     .eq("status", "waiting_approval").limit(40).execute().data) or []
            for t in wacht:
                meta = t.get("metadata") or {}
                app = str(meta.get("app") or "")
                if app != "northsea" and "northsea" not in str(t.get("title") or "").lower():
                    continue
                # Yes needed wacht op Luka — geen Fix-storing van maken.
                if is_yes_needed_wacht(t.get("title")):
                    continue
                kapot.append({
                    "id": t.get("id"),
                    "naam": t.get("title") or "NorthSea approval",
                    "last_status": "waiting_approval",
                    "soort": "northsea",
                    "agent": meta.get("agent") or t.get("assignee") or "maps-agent",
                })
            gelezen += 1
        except Exception as e:  # noqa: BLE001
            log.warning("planner: northsea-wacht lezen faalde: %s", e)
        self._storingen_compleet = gelezen == 2
        return kapot

    def _sluit_herstelde_storingen(self, kapot: list[dict]) -> int:
        """Fix-taken dicht als hun bron weer goed is. Niets als de storingen niet
        volledig gelezen konden worden: dan weten we het niet."""
        if not getattr(self, "_storingen_compleet", False):
            return 0
        open_taken: list[dict] = []
        for agent in AGENTS:
            open_taken.extend(self._open_taken(agent))
        ids = storing_taken_te_sluiten(open_taken, kapot)
        nu = datetime.now(timezone.utc).isoformat()
        for tid in ids:
            try:
                rij = next((r for r in open_taken if str(r.get("id")) == tid), {})
                meta = dict(rij.get("metadata") or {})
                meta["uiStatus"] = "done"
                meta["gesloten_omdat"] = "bron hersteld"
                self.sb().table("core_tasks").update({
                    "status": "cancelled",
                    "cancelled_at": nu,
                    "updated_at": nu,
                    "metadata": meta,
                    "error": {"message": "source is no longer failing; nothing to fix"},
                }).eq("id", tid).eq("status", "pending").eq("capability", "planner").execute()
            except Exception as e:  # noqa: BLE001
                log.warning("planner: herstelde storing sluiten faalde voor %s: %s", tid, e)
        return len(ids)

    def _open_echte_bronnen(self) -> set[str]:
        gezien: set[str] = set()
        try:
            rijen = (self.sb().table("core_tasks")
                     .select("id,status,title,metadata,payload")
                     .eq("capability", "planner")
                     .in_("status", ["pending", "running"])
                     .limit(200).execute().data) or []
        except Exception as e:  # noqa: BLE001
            log.warning("planner: open echte rijen lezen faalde: %s", e)
            return gezien
        for r in rijen:
            meta = r.get("metadata") or {}
            bron = meta.get("bron_id") or (r.get("payload") or {}).get("bron_id")
            if bron:
                gezien.add(str(bron))
            # Ook op titel: een bron die steeds met een nieuw id terugkomt (dezelfde
            # NorthSea-vraag) mag geen tweede open vervolgtaak geven.
            if r.get("title"):
                gezien.add("titel:" + str(r["title"]).strip().lower())
        return gezien

    def _sluit_verzonnen_eenmaal(self, staat: dict) -> int:
        if staat.get("verzonnen_gesloten"):
            return 0
        try:
            rijen = (self.sb().table("core_tasks")
                     .select("id,status,requested_by,capability,metadata")
                     .eq("capability", "planner").eq("status", "pending")
                     .limit(500).execute().data) or []
        except Exception as e:  # noqa: BLE001
            log.warning("planner: verzonnen rijen lezen faalde: %s", e)
            return 0
        ids = ids_verzonnen_te_sluiten(rijen)
        nu = datetime.now(timezone.utc).isoformat()
        for tid in ids:
            try:
                rij = next((r for r in rijen if str(r.get("id")) == tid), {})
                meta = dict(rij.get("metadata") or {})
                meta["invented"] = True
                meta["uiStatus"] = "blocked"
                self.sb().table("core_tasks").update({
                    "status": "cancelled",
                    "cancelled_at": nu,
                    "updated_at": nu,
                    "metadata": meta,
                    "error": {"message": "invented by planner; not asked"},
                }).eq("id", tid).eq("status", "pending").eq("capability", "planner").execute()
            except Exception as e:  # noqa: BLE001
                log.warning("planner: verzonnen sluiten faalde voor %s: %s", tid, e)
        staat["verzonnen_gesloten"] = True
        return len(ids)


    def _sluit_yes_needed_duplicaten_eenmaal(self, staat: dict) -> int:
        """Eén open Yes-needed per deal; rest cancelled. Geen approve/reject."""
        if staat.get("yes_needed_dedupe"):
            return 0
        try:
            rijen = (self.sb().table("core_tasks")
                     .select("id,status,title,created_at,metadata")
                     .ilike("title", "%Yes needed%")
                     .eq("status", "pending")
                     .limit(500).execute().data) or []
        except Exception as e:  # noqa: BLE001
            log.warning("planner: yes-needed duplicaten lezen faalde: %s", e)
            return 0
        ids = ids_yes_needed_duplicaten(rijen)
        nu = datetime.now(timezone.utc).isoformat()
        for tid in ids:
            try:
                rij = next((r for r in rijen if str(r.get("id")) == tid), {})
                meta = dict(rij.get("metadata") or {})
                meta["dedupe"] = "yes_needed_duplicate"
                meta["uiStatus"] = "blocked"
                self.sb().table("core_tasks").update({
                    "status": "cancelled",
                    "cancelled_at": nu,
                    "updated_at": nu,
                    "metadata": meta,
                    "error": {"message": "duplicate Yes needed; kept one open ask"},
                }).eq("id", tid).eq("status", "pending").execute()
            except Exception as e:  # noqa: BLE001
                log.warning("planner: yes-needed dedupe faalde voor %s: %s", tid, e)
        staat["yes_needed_dedupe"] = True
        return len(ids)

    # ronde -----------------------------------------------------------------
    def ronde(self, motoren: Optional[dict] = None) -> dict:
        if not self._ronde_slot.acquire(blocking=False):
            return {"overgeslagen": "er loopt al een ronde"}
        self.bezig = True
        staat = lees_staat()
        motoren = {**STANDAARD_MOTOREN, **(motoren or staat.get("motoren") or {})}
        verslag: dict[str, Any] = {"begon": datetime.now(timezone.utc).isoformat(), "agents": {}, "gemaakt": []}
        try:
            verslag["verzonnen_gesloten"] = self._sluit_verzonnen_eenmaal(staat)
            verslag["yes_needed_dedupe"] = self._sluit_yes_needed_duplicaten_eenmaal(staat)
            kapot = self._echte_storingen()
            verslag["storing_hersteld_gesloten"] = self._sluit_herstelde_storingen(kapot)
            voorstellen = planner_pass(self._luka_werk(), kapot)
            al_open = self._open_echte_bronnen()
            gemaakt: list[dict] = []
            for v in voorstellen:
                bron = str(v.get("bron_id") or "")
                titel_sleutel = "titel:" + str(v.get("titel") or "").strip().lower()
                if (bron and bron in al_open) or titel_sleutel in al_open:
                    continue
                agent = v.get("agent") if v.get("agent") in AGENTS else "axe-core"
                motor = motoren.get(agent, STANDAARD_MOTOREN[agent])
                taak = self._maak_taak(agent, motor, v)
                if taak:
                    gemaakt.append(taak)
                    if bron:
                        al_open.add(bron)
            verslag["gemaakt"] = [t.get("title") for t in gemaakt]
            verslag["aantal"] = len(gemaakt)
            # Geen model om taken te verzinnen. Binnen het plan mag hij door;
            # een actie die het plan verlaat alleen na ja.
            # Motorstatus pas lezen als er iets uit te voeren is: het zijn
            # subprocessen (auth status), en een rustige ronde hoeft ze niet.
            engines: Optional[dict] = None
            fouten: list[str] = []
            for agent in AGENTS:
                motor = motoren.get(agent, STANDAARD_MOTOREN[agent])
                a: dict[str, Any] = {"motor": motor, "voorstellen": []}
                goed = next((t for t in self._open_taken(agent)
                             if t.get("status") == "pending"
                             and (is_luka_vraag(t) or (t.get("metadata") or {}).get("oorsprong") in ECHTE_OORSPRONG)
                             and ((t.get("metadata") or {}).get("goedkeuring") == "ja"
                                  or (t.get("metadata") or {}).get("goedkeuring") == "niet_nodig")), None)
                if goed:
                    if engines is None:
                        engines = self._engines()
                    uit = self._voer_uit(staat, goed, motoren, engines)
                    a["goedgekeurd_uitgevoerd"] = uit
                    if uit.get("geblokkeerd"):
                        fouten.append(f"{AGENT_LABEL[agent]}: {uit['geblokkeerd']}")
                    elif uit.get("ok") is False:
                        fouten.append(f"{AGENT_LABEL[agent]}: {uit.get('fout') or 'run failed'}")
                verslag["agents"][agent] = a
            if self.houd_warm is not None and warm_nodig(staat, datetime.now()):
                if engines is None:
                    engines = self._engines()
                verslag["check_in"] = self._houd_warm(staat, datetime.now(), engines)
            verslag["accountmeldingen"] = self._meld_accounts(staat, engines or {})
            # Het grootboek moet zien dat een agent faalde: een ronde met een
            # mislukte of geblokkeerde taak is geen 'ok' (_mac_actie leest dit).
            verslag["fouten"] = fouten
        finally:
            verslag["klaar"] = datetime.now(timezone.utc).isoformat()
            staat["laatste_ronde"] = verslag
            try:
                schrijf_staat(staat)
            finally:
                self.bezig = False
                self._ronde_slot.release()
        return verslag


async def lus(planner: Planner) -> None:
    """Elke INTERVAL_S een ronde, de eerste pas na tien minuten (niet bij elke herstart)."""
    await asyncio.sleep(600)
    while True:
        staat = lees_staat()
        if staat.get("aan", True):
            try:
                await asyncio.to_thread(planner.ronde)
            except Exception:  # noqa: BLE001
                log.exception("planner: ronde faalde")
        await asyncio.sleep(INTERVAL_S)
