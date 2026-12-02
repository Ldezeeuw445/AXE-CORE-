"""Keys per app: eerlijke status, nooit een waarde."""
from __future__ import annotations

import json
from datetime import datetime, timedelta, timezone

import sleutels as sl

NU = datetime(2026, 11, 9, 18, 0, tzinfo=timezone.utc)
GEHEIM = "sk-dit-is-geheim-1234567890abcdef"


def _app(over, naam):
    return next(a for a in over["apps"] if a["app"] == naam)


def _key(over, app, naam):
    return next(k for k in _app(over, app)["keys"] if k["name"] == naam)


def test_geen_waarde_komt_ooit_in_het_overzicht():
    env = {k["naam"]: GEHEIM for k in sl.CATALOGUS}
    over = sl.status([], NU, env)
    assert GEHEIM not in json.dumps(over)


def test_vps_sleutel_aanwezig_ontbreekt_en_bewezen():
    sync = [{"feed_id": "energyFlows", "last_sync_at": (NU - timedelta(hours=1)).isoformat(), "last_error": None}]
    over = sl.status(sync, NU, {"EIA_API_KEY": "x", "GROQ_API_KEY": "y"})
    assert _key(over, "Trading OS", "EIA_API_KEY")["status"] == "works"
    assert _key(over, "AXE Core", "GROQ_API_KEY")["status"] == "present"
    assert _key(over, "AXE Core", "CRON_SECRET")["status"] == "missing"
    assert _key(over, "AXE Core", "DEEPSEEK_API_KEY")["status"] == "unused"
    assert _key(over, "AXE Core", "PERPLEXITY_API_KEY")["status"] == "optional"


def test_401_in_de_feed_is_kapot_ook_als_hij_aanwezig_is():
    sync = [{"feed_id": "congressTrades", "last_sync_at": "2026-11-08T10:00:00+00:00",
             "last_error": "alphavantage_401: invalid api key"}]
    over = sl.status(sync, NU, {"ALPHAVANTAGE_API_KEY": "x"})
    k = _key(over, "AXE Companion", "ALPHAVANTAGE_API_KEY")
    assert k["status"] == "broken" and "congressTrades" in k["detail"]


def test_wat_de_vps_niet_ziet_heet_niet_ok():
    over = sl.status([], NU, {})
    k = _key(over, "AXE Companion", "STRIPE_SECRET_KEY")
    assert k["status"] == "unseen" and "not visible" in k["detail"]


def test_vite_sleutels_krijgen_een_waarschuwing():
    over = sl.status([], NU, {})
    assert "browser bundle" in _key(over, "Trading OS", "VITE_POLYGON_API_KEY")["warning"]


def test_elke_app_heeft_sleutels_en_een_manager():
    over = sl.status([], NU, {})
    assert [a["app"] for a in over["apps"]] == list(sl.APPS)
    for a in over["apps"]:
        assert a["keys"] and a["manager"]


def test_manager_meldt_alleen_kapot_of_ontbrekend_met_feed():
    over = sl.status([], NU, {})  # alles ontbreekt op de VPS
    p = sl.problemen(over, "AXE Core")
    assert not any("DEEPSEEK" in r for r in p)  # bewust niet gebruikt: geen melding
    p = sl.problemen(over, "Trading OS")
    assert any(r.startswith("EIA_API_KEY missing") for r in p)
    assert not any("AISSTREAM" in r for r in p)  # optioneel: geen melding


def test_manager_regel_leeg_als_alles_goed_is(monkeypatch):
    monkeypatch.setattr(sl, "lees", lambda db, nu=None: sl.status([], NU, {k["naam"]: "x" for k in sl.CATALOGUS}))
    assert sl.manager_regel(None, "NorthSea") == ""


def test_openhands_is_geen_ontbrekende_sleutel():
    k = _key(sl.status([], NU, {}), "AXE Core", "OPENHANDS_API_KEY")
    assert k["status"] == "unused" and k["provider"] == "openhands"


def test_metaapi_bewezen_door_echte_trades():
    over = sl.status([], NU, {}, tabel_bewijs={"broker_trades": (NU - timedelta(hours=8)).isoformat()})
    k = _key(over, "AXE Companion", "METAAPI_TOKEN")
    assert k["status"] == "works" and "broker_trades" in k["detail"]


def test_tweede_vps_dax_logins():
    dax = [{"id": "dax-developer-01", "owner_agent": "developer", "status": "running",
            "stats": {"engines": {"claude_logged_in": False, "codex_logged_in": False}}},
           {"id": "dax-trading-01", "owner_agent": "trading", "status": "error", "last_error": "heartbeat exit 1"}]
    rijen = {k["name"]: k for k in _app(sl.status([], NU, {}, dax=dax), "AXE Core")["keys"]}
    assert rijen["dax-developer-01 login"]["status"] == "missing"
    assert rijen["dax-trading-01 login"]["status"] == "broken"
    assert "STRATO" in rijen["dax-developer-01 login"]["where"]


def test_instellingen_sleutels_zijn_zichtbaar_zonder_waarde():
    over = sl.status([], NU, {}, instellingen={"exa": True})
    assert _key(over, "AXE Core", "EXA_API_KEY")["status"] == "present"
    assert _key(over, "AXE Core", "ELEVENLABS_API_KEY")["status"] == "optional"
    zonder = sl.status([], NU, {})
    assert _key(zonder, "AXE Core", "EXA_API_KEY")["status"] == "unseen"


def test_instellingen_lezen_geeft_alleen_ja_nee():
    class Q:
        def __init__(self, data): self.data = data
        def select(self, *_): return self
        def eq(self, *_): return self
        def limit(self, *_): return self
        def execute(self): return self
    class DB:
        def table(self, _): return Q([{"value": {"exa": {"key": GEHEIM}, "groq": {"key": ""}, "x": "raar"}}])
    uit = sl._instellingen(DB())
    assert uit == {"exa": True} and GEHEIM not in json.dumps(uit)


def test_vercel_namen_maken_companion_en_trading_os_zichtbaar():
    vercel = {"axe-companion-os": frozenset({"STRIPE_SECRET_KEY", "COINGECKO_DEMO_API_KEY"}),
              "trading-os": frozenset({"POLYGON_API_KEY"})}
    over = sl.status([], NU, {}, vercel=vercel)
    assert _key(over, "AXE Companion", "STRIPE_SECRET_KEY")["status"] == "present"
    cg = _key(over, "AXE Companion", "COINGECKO_API_KEY")
    assert cg["status"] == "present" and "COINGECKO_DEMO_API_KEY" in cg["detail"]
    # verplicht en niet in Vercel: echt "missing", geen "unseen"
    assert _key(over, "AXE Companion", "SUPABASE_SERVICE_ROLE_KEY")["status"] == "missing"
    assert _key(over, "AXE Companion", "ALPACA_API_KEY_ID")["status"] == "optional"
    pg = _key(over, "Trading OS", "VITE_POLYGON_API_KEY")
    assert pg["status"] == "present" and "no VITE_ copy" in pg["detail"]
    assert _key(over, "Trading OS", "VITE_FRED_API_KEY")["status"] == "unused"
    # edge blijft eerlijk onzichtbaar
    assert _key(over, "Trading OS", "INTEL_CRON_SECRET")["status"] == "unseen"


def test_vercel_lezen_bewaart_alleen_namen(monkeypatch):
    import io
    import urllib.request

    body = json.dumps({"envs": [{"key": "STRIPE_SECRET_KEY", "value": GEHEIM, "target": ["production"]},
                                {"key": "ALLEEN_PREVIEW", "value": GEHEIM, "target": ["preview"]}]}).encode()

    class Antw(io.BytesIO):
        def __enter__(self): return self
        def __exit__(self, *_): return False

    gevraagd = []
    monkeypatch.setenv("VERCEL_TOKEN", "t")
    monkeypatch.setattr(urllib.request, "urlopen", lambda req, timeout: gevraagd.append(req.full_url) or Antw(body))
    sl._VERCEL_CACHE.update(t=None, namen=None)
    uit = sl._vercel_namen(NU)
    assert uit["axe-companion-os"] == frozenset({"STRIPE_SECRET_KEY"})
    assert GEHEIM not in repr(uit)
    assert all("decrypt" not in u for u in gevraagd)
    sl._VERCEL_CACHE.update(t=None, namen=None)


def test_edge_namen_zichtbaar_en_rare_namen_kapot():
    edge = {"companion": frozenset({"UW_TOKEN", "ACLED_PASSWORD", "MARKETSTACK _API_KEY", "iemand@example.com"}),
            "commodities": frozenset({"RESEND_API_KEY"})}
    over = sl.status([], NU, {}, edge=edge)
    uw = _key(over, "AXE Companion", "UNUSUAL_WHALES_TOKEN")
    assert uw["status"] == "present" and "UW_TOKEN" in uw["detail"]
    assert _key(over, "AXE Companion", "ACLED_PASSWORD")["status"] == "present"
    assert _key(over, "NorthSea", "RESEND_API_KEY")["status"] == "present"
    assert "Commodities" in _key(over, "NorthSea", "RESEND_API_KEY")["detail"]
    assert _key(over, "Trading OS", "INTEL_CRON_SECRET")["status"] == "missing"
    rare = [k for k in _app(over, "AXE Companion")["keys"] if k["purpose"] == "Odd edge-secret name"]
    assert {k["name"] for k in rare} == {"MARKETSTACK _API_KEY", "(name hidden)"}
    assert all(k["status"] == "broken" for k in rare)
    assert "iemand@example.com" not in json.dumps(over)
    # zonder edge-namen blijft het eerlijk "unseen"
    assert _key(sl.status([], NU, {}), "NorthSea", "RESEND_API_KEY")["status"] == "unseen"


def test_dax_server_storing_is_geen_sleutelprobleem():
    over = sl.status([], NU, {}, dax=[{"id": "dax-trading-01", "status": "error", "last_error": "timeout"}])
    assert _key(over, "AXE Core", "dax-trading-01 login")["status"] == "broken"
    assert not any("dax-trading-01" in r for r in sl.problemen(over, "AXE Core"))


# ── sleutel-proef (1 dec 2026): een echte aanvraag is het bewijs ────────────

PROEF = {"checked_at": "2026-11-09T17:30:00+00:00", "keys": [
    {"name": "TWELVEDATA_API_KEY", "provider": "twelvedata", "status": "refused", "http": 200},
    {"name": "NEWSDATA_API_KEY", "provider": "newsdata", "status": "refused", "http": 401},
    {"name": "FMP_API_KEY", "provider": "fmp", "status": "plan", "http": 403},
    {"name": "MASSIVE_API_KEY", "provider": "polygon", "status": "rate_limited", "http": 429},
    {"name": "FRED_API_KEY", "provider": "fred", "status": "works", "http": 200},
    {"name": "FINNHUB_API_KEY", "provider": "finnhub", "status": "works", "http": 200},
    {"name": "FINNHUB_API_KEY_2", "provider": "finnhub", "status": "rate_limited", "http": 429},
]}
EDGE = {"companion": frozenset({"TWELVEDATA_API_KEY", "NEWSDATA_API_KEY", "FMP_API_KEY", "MASSIVE_API_KEY",
                                "FRED_API_KEY", "FINNHUB_API_KEY", "FINNHUB_API_KEY_2"})}


def _engine(over, naam):
    return next(k for k in _app(over, "Trading OS")["keys"] if k["name"] == naam and k["where"].startswith("Supabase"))


def test_geweigerd_is_kapot_en_werkt_is_werkt():
    over = sl.status([], NU, {}, edge=EDGE, proef=PROEF)
    assert _engine(over, "TWELVEDATA_API_KEY")["status"] == "broken"
    assert _engine(over, "NEWSDATA_API_KEY")["status"] == "broken"
    assert "HTTP 401" in _engine(over, "NEWSDATA_API_KEY")["detail"]
    assert _engine(over, "FRED_API_KEY")["status"] == "works"


def test_limiet_en_plan_breken_de_statuslijst_niet_maar_worden_gemeld():
    over = sl.status([], NU, {}, edge=EDGE, proef=PROEF)
    fmp, massive = _engine(over, "FMP_API_KEY"), _engine(over, "MASSIVE_API_KEY")
    assert fmp["status"] == "present" and "not on your plan" in fmp["warning"]
    assert massive["status"] == "present" and "at its limit" in massive["warning"]
    # FMP is niet meer "unused": engine-proxy gebruikt hem.
    assert fmp["need"] != "unused"
    finnhub = _engine(over, "FINNHUB_API_KEY")
    assert finnhub["status"] == "works" and "FINNHUB_API_KEY_2" in finnhub["warning"]
    regels = sl.problemen(over, "Trading OS")
    assert any(r.startswith("TWELVEDATA_API_KEY broken") for r in regels)
    assert any(r.startswith("NEWSDATA_API_KEY broken") for r in regels)
    assert any(r.startswith("FMP_API_KEY limited") and "plan" in r for r in regels)
    assert any(r.startswith("MASSIVE_API_KEY limited") for r in regels)
    assert any(r.startswith("FINNHUB_API_KEY limited") for r in regels)
    assert not any(r.startswith("FRED_API_KEY") for r in regels)
    # Statussen blijven binnen de bekende lijst van de UI.
    bekend = {"works", "present", "missing", "broken", "unseen", "optional", "unused"}
    assert all(k["status"] in bekend for a in over["apps"] for k in a["keys"])


def test_genummerde_edge_naam_telt_als_aanwezig():
    over = sl.status([], NU, {}, edge={"companion": frozenset({"PERIGON_API_KEY_3"})})
    assert _engine(over, "PERIGON_API_KEY")["status"] == "present"
    assert _engine(over, "THENEWS_API_KEY")["status"] == "optional"


def test_zonder_proef_blijft_het_oude_bewijs():
    over = sl.status([], NU, {}, edge=EDGE)
    assert _engine(over, "TWELVEDATA_API_KEY")["status"] == "present"
    assert not any("limited" in r for r in sl.problemen(over, "Trading OS"))


def test_proef_wordt_drie_uur_bewaard_en_fout_een_half_uur(monkeypatch):
    monkeypatch.setenv("SUPABASE_URL", "https://x.supabase.co")
    monkeypatch.setenv("SUPABASE_SERVICE_ROLE_KEY", GEHEIM)
    sl._PROEF_CACHE.update(t=None, uitslag=None, geldig=sl.PROEF_GELDIG)
    oproepen = []

    def haal(url, headers):
        oproepen.append(url)
        assert GEHEIM not in url
        return PROEF

    assert sl._proef(NU, haal) == PROEF
    assert sl._proef(NU + timedelta(hours=2, minutes=59), haal) == PROEF
    assert len(oproepen) == 1
    sl._proef(NU + timedelta(hours=3, minutes=1), haal)
    assert len(oproepen) == 2

    def stuk(url, headers):
        oproepen.append(url)
        raise OSError(f"kon niet {url}")

    t = NU + timedelta(hours=7)
    assert sl._proef(t, stuk) is None
    assert sl._proef(t + timedelta(minutes=29), stuk) is None
    assert len(oproepen) == 3
    sl._PROEF_CACHE.update(t=None, uitslag=None, geldig=sl.PROEF_GELDIG)


def test_twee_workers_met_een_andere_proeftijd_geven_hetzelfde_rapport():
    """2 dec live: worker A proefde om 00:01, worker B om 00:20; met de tijd in
    de tekst wisselde het rapport en kwam dezelfde melding vier keer."""
    a = sl.problemen(sl.status([], NU, {}, edge=EDGE, proef=PROEF), "Trading OS")
    b = sl.problemen(sl.status([], NU, {}, edge=EDGE, proef={**PROEF, "checked_at": "2026-11-09T17:49:00+00:00"}),
                     "Trading OS")
    assert a == b
