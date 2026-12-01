import asyncio

import mt5_bridge_status as mb


def test_stand_is_nooit_groen_op_aanname():
    assert mb.stand(False, "ok") == "offline"
    assert mb.stand(True, "unmeasured") == "connected"
    assert mb.stand(True, "down") == "bridge_down"
    assert mb.stand(True, "ok") == "works"


class _Antwoord:
    def __init__(self, code, body=None):
        self.status_code = code
        self.is_success = 200 <= code < 300
        self._body = {"ok": True, "trading": True} if body is None else body

    def json(self):
        return self._body


class _Client:
    def __init__(self, code, body=None):
        self.code = code
        self.body = body
        self.urls = []

    async def get(self, url, timeout=5):
        self.urls.append(url)
        return _Antwoord(self.code, self.body)


def _met_tcp(monkeypatch, open_):
    async def nep(host, poort, timeout=4.0):
        return (open_, 12 if open_ else None)
    monkeypatch.setattr(mb, "tcp_open", nep)


def test_health_url_uit_dan_verbonden_maar_niet_gemeten(monkeypatch):
    _met_tcp(monkeypatch, True)
    uit = asyncio.run(mb.meet(_Client(200), env={"MT5_BRIDGE_HEALTH_URL": "off"}))
    assert uit["stand"] == "connected" and uit["bridge"] == "unmeasured" and uit["latency_ms"] == 12
    assert "31.70" not in str(uit), "open endpoint: geen IP-adres in het antwoord"


def test_zonder_env_meet_hij_de_tunnel(monkeypatch):
    # 26 nov: zonder adres bleef het "not measured" terwijl de bridge uren plat lag.
    _met_tcp(monkeypatch, True)
    client = _Client(200)
    uit = asyncio.run(mb.meet(client, env={}))
    assert client.urls == ["https://mt5-bridge.axecompanion.com/health"]
    assert uit["stand"] == "works" and uit["detail"] == "bridge healthy · trading on"


def test_bridge_antwoordt_maar_mt5_niet_verbonden(monkeypatch):
    _met_tcp(monkeypatch, True)
    uit = asyncio.run(mb.meet(_Client(200, {"ok": False, "trading": True}), env={}))
    assert uit["stand"] == "bridge_down" and "not connected" in uit["detail"]


def test_tunnel_werkt_ook_als_poort_22_dicht_is(monkeypatch):
    _met_tcp(monkeypatch, False)
    uit = asyncio.run(mb.meet(_Client(200), env={}))
    assert uit["stand"] == "works" and uit["reachable"] is True


def test_met_health_url_werkt_of_niet(monkeypatch):
    _met_tcp(monkeypatch, True)
    env = {"MT5_BRIDGE_HEALTH_URL": "http://x/health"}
    assert asyncio.run(mb.meet(_Client(200), env=env))["stand"] == "works"
    assert asyncio.run(mb.meet(_Client(503), env=env))["stand"] == "bridge_down"


def test_offline(monkeypatch):
    _met_tcp(monkeypatch, False)
    uit = asyncio.run(mb.meet(_Client(502), env={"MT5_BRIDGE_HEALTH_URL": "http://x/health"}))
    assert uit["stand"] == "offline" and uit["reachable"] is False


def test_echte_tcp_meting_tegen_een_dichte_poort():
    ok, ms = asyncio.run(mb.tcp_open("127.0.0.1", 9, timeout=1))
    assert ok is False and ms is None


# ── Bridge-wacht in de Companion-manager (1 dec 2026) ───────────────────────
from datetime import datetime as _dt, timedelta as _td, timezone as _tz  # noqa: E402

import grok_managers as _gm  # noqa: E402
import mt5_bridge_status as _mbs  # noqa: E402
from test_projecten_bewaker import FakeDb as _FakeDb  # noqa: E402

_NU = _dt(2026, 12, 1, 9, 14, tzinfo=_tz.utc)
_OK = {"bridge": "ok", "detail": "bridge healthy · trading on"}
_WEG = {"bridge": "down", "detail": "bridge health HTTP 502"}
_UIT = {"bridge": "ok", "detail": "bridge healthy · trading off"}


def test_wacht_weg_zegt_sinds_en_watchdog():
    b = _mbs.wacht(_WEG, "", _NU)
    assert b == [("mt5_bridge_weg", "MetaTrader 5-bridge antwoordt niet sinds 09:14 UTC",
                  "de watchdog herstart hem binnen 2 min (bridge health HTTP 502)")]


def test_wacht_houdt_het_oude_sinds_aan():
    vorige = "Vaste jobs: MetaTrader 5-bridge antwoordt niet sinds 08:50 UTC."
    assert _mbs.wacht(_WEG, vorige, _NU)[0][1] == "MetaTrader 5-bridge antwoordt niet sinds 08:50 UTC"


def test_wacht_terug_is_rustig_en_trading_uit_apart():
    assert _mbs.wacht(_OK, "MetaTrader 5-bridge antwoordt niet sinds 08:50 UTC", _NU) == []
    assert [c for c, _t, _d in _mbs.wacht(_UIT, "", _NU)] == ["mt5_bridge_trading_uit"]
    assert _mbs.wacht({"bridge": "unmeasured"}, "", _NU) == []


def test_companionmgr_meldt_weg_eenmaal_als_info_en_daarna_terug(monkeypatch):
    db = _FakeDb()
    db.db["core_schedules"] = []
    monkeypatch.setattr(_gm, "_bridge_meting", lambda: _WEG)
    uit = _gm.run_companionmgr(db, _NU)
    assert uit["bevindingen"] == ["mt5_bridge_weg"] and uit["voor_luka"] == []
    # Geen goedkeuringskaart: info komt onder "zie ik".
    assert not db.rows("core_approvals")

    def rapporten():
        return [r["body"] for r in db.rows("core_manager_messages")
                if r["from_agent"] == "companionmgr" and r["to_agent"] == _gm.BAAS]
    assert "MetaTrader 5-bridge antwoordt niet sinds 09:14 UTC" in rapporten()[-1]
    # Vijf minuten later nog steeds weg: zelfde "sinds", dus geen tweede rapport.
    _gm.run_companionmgr(db, _NU + _td(minutes=20))
    assert len(rapporten()) == 1
    # Terug: de normale rustige melding.
    monkeypatch.setattr(_gm, "_bridge_meting", lambda: _OK)
    _gm.run_companionmgr(db, _NU + _td(minutes=40))
    assert len(rapporten()) == 2 and "alles draait" in rapporten()[-1]
    # Trading uit: apart gemeld.
    monkeypatch.setattr(_gm, "_bridge_meting", lambda: _UIT)
    uit = _gm.run_companionmgr(db, _NU + _td(minutes=60))
    assert uit["bevindingen"] == ["mt5_bridge_trading_uit"]
    assert "trading staat uit" in rapporten()[-1]


def test_meetfout_breekt_de_pulse_niet(monkeypatch):
    db = _FakeDb()
    db.db["core_schedules"] = []

    def stuk():
        raise OSError("tunnel weg")
    monkeypatch.setattr(_gm, "_bridge_meting", stuk)
    assert _gm.run_companionmgr(db, _NU)["bevindingen"] == []
