"""Lobbying spend per listed company (Trading OS Flows desk, Bloomberg plan F4).

28 nov 2026: the Senate LDA site and API refuse every request from outside
the US (Akamai "Access Denied", also in a real browser from NL), so an API
key cannot help and we do not route around it. Every LD-2 quarterly report is
filed with the House too, and the House Clerk publishes all of them as one
ZIP of XML files per quarter (disclosurespreview.house.gov/data/LD/), keyless
and reachable. One quarter is ~50 MB zipped, ~26,000 files, ~330 MB of XML:
too heavy for an edge function, so this weekly VPS job reads the latest
complete quarter and the one before it, adds up what each client spent, maps
the client to a listed ticker by SEC's own company names, and writes one
snapshot to the feed cache the Trading OS intel-proxy reads
(`cache:lobbying:v1` in intel_external_snapshots).

Rules, so nothing looks more certain than it is:
- Spend is what the LD-2 reports: `income` (an outside firm, paid by the
  client) or `expenses` (the client's own in-house lobbying). Under $5,000 is
  left blank in the form and counts as 0 here.
- An amendment replaces the original report of the same registrant/client.
- A ticker only when the normalised client name equals a SEC company name, or
  through the short ALIAS list below. The client name is always shown as filed.

Read-only at the source. Nothing is sent.
"""
from __future__ import annotations

import io
import json
import logging
import re
import zipfile
from collections import Counter
from datetime import date, datetime, timedelta, timezone
from typing import Any, Callable

from intel_feeds import _laatste_sync, _log_sync

log = logging.getLogger("axe.intel_lobby")

UA = "TradingOS intel (support@axeheadquarters.com)"
LD_BASE = "https://disclosurespreview.house.gov/data/LD/"
SEC_TICKERS = "https://www.sec.gov/files/company_tickers.json"
FEED = "lobbying"
CACHE_ID = "cache:lobbying:v1"
# Reports are due 20 days after the quarter; a week more for the late ones.
KLAAR_NA_DAGEN = 27
ELKE_S = 6 * 86400
TOP_BEDRIJVEN = 30
TOP_KLANTEN = 15
# The largest outside-firm fees are about $1-2M a quarter; one report above this
# is shown, but marked, never silently trusted (a $20M one from an unknown filer
# was in 2026 Q3).
ONGEWOON_EXTERN_USD = 5_000_000

# Subsidiaries that lobby under their own name. Only unambiguous, wholly owned ones.
ALIAS: dict[str, str] = {
    "google": "GOOGL",
    "google client services": "GOOGL",
    "amazon com services": "AMZN",
    "amazon web services": "AMZN",
    "microsoft": "MSFT",
    "apple": "AAPL",
    "pfizer": "PFE",
    "comcast": "CMCSA",
    "nbcuniversal media": "CMCSA",
    "at and t services": "T",
    "verizon communications": "VZ",
    "pacific gas and electric": "PCG",
    "bytedance": "",  # private: listed by name, never a ticker
}

ORD = {1: "1st", 2: "2nd", 3: "3rd", 4: "4th"}

_SUFFIX = re.compile(
    r"\b(incorporated|inc|corporation|corp|company|co|ltd|limited|plc|sa|nv|ag|se|the|llc|l l c|lp|l p|llp|"
    r"class [a-c]|cl [a-c]|common stock|ordinary shares|ads|adr)\b")


def norm_naam(naam: str) -> str:
    """'AMAZON.COM SERVICES LLC' → 'amazon com services'; same rules as Trading OS normName, plus LLC/LP."""
    s = naam.lower().replace("&amp;", "&").replace("&", " and ")
    s = re.sub(r"\(.*?\)", " ", s)  # "(formerly ...)", "(on behalf of ...)"
    s = re.sub(r"\b(and|&) (its )?(various )?(subsidiaries|affiliates)\b.*$", " ", s)
    s = re.sub(r"[.,'’()/-]", " ", s)
    s = _SUFFIX.sub(" ", s)
    return re.sub(r"\s+", " ", s).strip()


def ticker_index(sec: dict[str, Any]) -> dict[str, str]:
    """SEC company_tickers.json → normalised title → ticker (first listing wins, BRK-B → BRK.B)."""
    uit: dict[str, str] = {}
    for r in sec.values():
        k = norm_naam(str(r.get("title", "")))
        # Preferred shares (PCG-PE) are not the company's stock.
        if k and k not in uit and not re.search(r"-P[A-Z]?$", str(r.get("ticker", "")).upper()):
            uit[k] = re.sub(r"-([A-Z])$", r".\1", str(r.get("ticker", "")).upper())
    return uit


def kwartalen(nu: date) -> tuple[tuple[int, int], tuple[int, int]]:
    """(year, q) of the latest quarter whose reports are in, and the quarter before it."""
    j, q = nu.year, (nu.month - 1) // 3 + 1
    for _ in range(8):
        q -= 1
        if q == 0:
            j, q = j - 1, 4
        einde = date(j + (q == 4), (q * 3) % 12 + 1, 1) - timedelta(days=1)
        if nu >= einde + timedelta(days=KLAAR_NA_DAGEN):
            vorige = (j, q - 1) if q > 1 else (j - 1, 4)
            return (j, q), vorige
    raise ValueError("geen afgerond kwartaal")


def bestand(j: int, q: int) -> str:
    return f"{LD_BASE}{j}_{ORD[q]}Quarter_XML.zip"


def _tag(x: str, t: str) -> str:
    m = re.search(rf"<{t}>([^<]*)</{t}>", x)
    return m.group(1).strip() if m else ""


def _bedrag(s: str) -> float:
    s = re.sub(r"[^0-9.]", "", s)
    try:
        return float(s) if s else 0.0
    except ValueError:
        return 0.0


def _getekend(s: str) -> datetime:
    try:
        return datetime.strptime(s.strip(), "%m/%d/%Y %I:%M:%S %p")
    except ValueError:
        return datetime.min


def lees_rapport(xml: str) -> dict[str, Any] | None:
    """One LD-2 XML → the fields we add up, or None when it is not a quarterly report."""
    # Q3 = the report, 3T = termination (also a full report), 3A = amendment,
    # 3@ = amended termination. The newest signed one per registrant/client counts.
    soort = _tag(xml, "reportType")
    if not re.match(r"^Q?[1-4][TA@]?$", soort):
        return None
    klant = _tag(xml, "clientName").replace("&amp;", "&")
    if not klant:
        return None
    inkomen, kosten = _bedrag(_tag(xml, "income")), _bedrag(_tag(xml, "expenses"))
    return {
        "sleutel": _tag(xml, "senateID") or f"{_tag(xml, 'organizationName')}|{klant}",
        "klant": klant,
        "firma": _tag(xml, "organizationName").replace("&amp;", "&"),
        "bedrag": inkomen or kosten,
        "extern": bool(inkomen),
        "onderwerpen": [c for c in re.findall(r"<issueAreaCode>([A-Z]{3})</issueAreaCode>", xml)],
        "getekend": _getekend(_tag(xml, "signedDate")),
    }


def lees_kwartaal(zip_bytes: bytes) -> dict[str, dict[str, Any]]:
    """All reports of one quarter, amendments applied, added up per normalised client."""
    laatste: dict[str, dict[str, Any]] = {}
    with zipfile.ZipFile(io.BytesIO(zip_bytes)) as z:
        for naam in z.namelist():
            if not naam.lower().endswith(".xml"):
                continue
            r = lees_rapport(z.read(naam).decode("utf-8", "replace"))
            if r is None:
                continue
            oud = laatste.get(r["sleutel"])
            if oud is None or r["getekend"] >= oud["getekend"]:
                laatste[r["sleutel"]] = r
    per: dict[str, dict[str, Any]] = {}
    for r in laatste.values():
        k = norm_naam(r["klant"])
        if not k:
            continue
        p = per.setdefault(k, {"klant": r["klant"], "bedrag": 0.0, "firmas": set(), "rapporten": 0,
                               "onderwerpen": Counter(), "_grootste": -1.0, "ongewoon": False,
                               "_eigen": 0.0, "_extern": 0.0})
        if r["extern"] and r["bedrag"] > ONGEWOON_EXTERN_USD:
            p["ongewoon"] = True
        # A client that files its own report (in-house `expenses`) already counts what it
        # paid outside firms in that total (LDA guidance; OpenSecrets does the same).
        # Then only its own report counts; otherwise the outside firms' income adds up.
        p["_extern" if r["extern"] else "_eigen"] += r["bedrag"]
        p["bedrag"] = p["_eigen"] or p["_extern"]
        p["rapporten"] += 1
        p["firmas"].add(r["firma"])
        p["onderwerpen"].update(set(r["onderwerpen"]))
        if r["bedrag"] > p["_grootste"]:  # show the name the biggest report used
            p["_grootste"], p["klant"] = r["bedrag"], r["klant"]
    return per


def ticker_voor(k: str, namen: dict[str, str]) -> str | None:
    if k in ALIAS:
        return ALIAS[k] or None
    return namen.get(k)


def bouw_snapshot(nu_kw: dict[str, dict[str, Any]], vorig_kw: dict[str, dict[str, Any]],
                  namen: dict[str, str], kw: tuple[int, int], vorig: tuple[int, int], nu: datetime) -> dict[str, Any]:
    """Pure: two quarters + SEC names → the snapshot the Flows desk shows."""
    def rij(k: str, p: dict[str, Any]) -> dict[str, Any]:
        oud = vorig_kw.get(k, {}).get("bedrag")
        return {
            "client": p["klant"],
            "ticker": ticker_voor(k, namen),
            "spendUsd": round(p["bedrag"]),
            "prevUsd": round(oud) if oud is not None else None,
            "changePct": round((p["bedrag"] - oud) / oud * 100, 1) if oud else None,
            "firms": len(p["firmas"]),
            "reports": p["rapporten"],
            "issues": [c for c, _ in sorted(p["onderwerpen"].items(), key=lambda kv: (-kv[1], kv[0]))[:3]],
            "unusual": p["ongewoon"],
        }

    alle = sorted(nu_kw.items(), key=lambda kv: -kv[1]["bedrag"])
    bedrijven = [rij(k, p) for k, p in alle if ticker_voor(k, namen)][:TOP_BEDRIJVEN]
    return {
        "quarter": f"{kw[0]} Q{kw[1]}",
        "prevQuarter": f"{vorig[0]} Q{vorig[1]}",
        "totals": {
            "clients": len(nu_kw),
            "reports": sum(p["rapporten"] for p in nu_kw.values()),
            "spendUsd": round(sum(p["bedrag"] for p in nu_kw.values())),
            "listedClients": sum(1 for k in nu_kw if ticker_voor(k, namen)),
        },
        "companies": bedrijven,
        "topClients": [rij(k, p) for k, p in alle[:TOP_KLANTEN]],
        "source": "house_clerk_ld2",
        "fetchedAt": nu.isoformat().replace("+00:00", "Z"),
    }


Haler = Callable[[str], bytes]


def _haal(url: str) -> bytes:
    import httpx
    r = httpx.get(url, headers={"User-Agent": UA, "Accept-Encoding": "gzip"}, timeout=180, follow_redirects=True)
    if r.status_code != 200:
        raise RuntimeError(f"{url.rsplit('/', 1)[-1]}: HTTP {r.status_code}")
    return r.content


def _schrijf_cache(db: Any, body: str | None, fout: str | None, nu: datetime) -> None:
    stempel = nu.isoformat()
    rij: dict[str, Any] = {"feed_id": CACHE_ID, "last_error": fout, "updated_at": stempel,
                           "url": f"internal:{CACHE_ID}", "label": CACHE_ID,
                           "content_type": "application/json", "interval_minutes": 0}
    if body is not None:
        rij.update(body=body, fetched_at=stempel)
    else:
        # A failure keeps the last good body: only mark the error.
        bestaand = db.table("intel_external_snapshots").select("feed_id").eq("feed_id", CACHE_ID).limit(1).execute().data
        if bestaand:
            db.table("intel_external_snapshots").update({"last_error": fout, "updated_at": stempel}) \
                .eq("feed_id", CACHE_ID).execute()
            return
        rij.update(body="", fetched_at=datetime(1970, 1, 1, tzinfo=timezone.utc).isoformat())
    db.table("intel_external_snapshots").upsert(rij, on_conflict="feed_id").execute()


def run_lobby(db: Any, nu: datetime, haal: Haler = _haal, forceer: bool = False) -> dict[str, Any]:
    """Weekly: the latest complete quarter against the one before it."""
    uit: dict[str, Any] = {"job": "lobbying spend (House Clerk LD-2)"}
    laatst = _laatste_sync(db, FEED)
    if not forceer and laatst is not None and (nu - laatst).total_seconds() < ELKE_S:
        uit["overgeslagen"] = f"laatste ronde {laatst.isoformat()}"
        return uit
    try:
        kw, vorig = kwartalen(nu.date())
        nu_kw = lees_kwartaal(haal(bestand(*kw)))
        if len(nu_kw) < 1000:  # a real quarter has ~10,000 clients; fewer means a broken file
            raise RuntimeError(f"{kw}: maar {len(nu_kw)} klanten")
        vorig_kw = lees_kwartaal(haal(bestand(*vorig)))
        namen = ticker_index(json.loads(haal(SEC_TICKERS)))
        snap = bouw_snapshot(nu_kw, vorig_kw, namen, kw, vorig, nu)
        _schrijf_cache(db, json.dumps(snap, separators=(",", ":")), None, nu)
        _log_sync(db, FEED, "house_clerk_ld2", len(snap["companies"]), None, nu)
        uit.update(kwartaal=snap["quarter"], klanten=snap["totals"]["clients"], bedrijven=len(snap["companies"]))
    except Exception as exc:  # noqa: BLE001 — the last good snapshot stays
        fout = str(exc)[:300]
        log.warning("intel_lobby: %s", fout)
        try:
            _schrijf_cache(db, None, fout, nu)
        except Exception:  # noqa: BLE001
            pass
        _log_sync(db, FEED, "house_clerk_ld2", 0, fout, nu)
        uit["fout"] = fout
    return uit


def diensten() -> tuple[dict[str, Any], ...]:
    return (
        {
            "agent": "intel-lobby", "name": "Intel feeds: lobbying spend per listed company",
            "job_key": "axe_core:staande-intel-lobby", "cron_expr": "20 5 * * *",
            "wat": "Read the House Clerk LD-2 quarterly XML (latest complete quarter and the one before), add up "
                   "lobbying spend per client, map to SEC tickers and write cache:lobbying:v1 for the Trading OS "
                   "Flows desk. Runs at most every 6 days. Read-only at the source.",
            "run": run_lobby,
        },
    )


__all__ = ["run_lobby", "diensten", "kwartalen", "lees_kwartaal", "bouw_snapshot", "norm_naam", "ticker_index"]
