"""Kimi (Moonshot AI) overal in AXE Core, 1 dec 2026: stoel, quota, provider, manager-brein."""
from __future__ import annotations

import json


import abonnement_verbruik as av
import agent_runner as ar
import llm_cascade as llm
import manager_werk as mw
import usage_credits as uc


# ── stoel en motor ───────────────────────────────────────────────────────────

def test_kimi_is_een_stoel_met_kimi_login():
    assert "kimi" in ar.ENGINES
    assert "kimi" in ar.SEAT_VOLGORDE
    assert ar.ENGINES["kimi"]["login"] == "kimi login"
    # Een Moonshot-sleutel in de omgeving zou het abonnement omzeilen.
    assert "MOONSHOT_API_KEY" in ar.ENGINES["kimi"]["blocked_env"]


def test_kimi_cmd_print_modus_met_model():
    assert ar._kimi_cmd("kimi", "doe iets", "acceptEdits", "/tmp/x") == ["kimi", "-p", "doe iets"]
    assert ar._kimi_cmd("kimi", "doe iets", "acceptEdits", "/tmp/x", model="kimi-code/kimi-for-coding")[-2:] == [
        "-m", "kimi-code/kimi-for-coding"]


def test_kimi_kan_niet_alleen_lezen_en_plan_kiest_hem_nooit(monkeypatch):
    assert ar.ENGINES["kimi"]["alleen_lezen"] is False
    monkeypatch.setattr(ar, "_binary", lambda m: "/bin/true")
    monkeypatch.setattr(ar, "_stoel_koelt", lambda naam, nu=None: False)
    monkeypatch.setattr(ar, "agent_usage_status", lambda: {})
    ar.vergeet_accounts()
    assert ar.kies_vrije_stoel("kimi", alleen_lezen=False) == "kimi"
    gekozen = ar.kies_vrije_stoel("kimi", alleen_lezen=True)
    assert gekozen is not None and gekozen != "kimi"
    # Ook in balanceermodus (achtergrondbouw) komt een plan-run nooit op Kimi.
    overslaan = set(ar.SEAT_VOLGORDE) - {"kimi"}
    assert ar.kies_vrije_stoel("claude", overslaan=overslaan, balanceer=True, alleen_lezen=True) is None


def test_kimi_antwoord_haalt_de_bolletjes_weg():
    assert ar.kimi_antwoord("• Eerste alinea\n• Tweede\n") == "Eerste alinea\nTweede"
    assert ar.kimi_antwoord("") == ""


def test_kimi_account_uit_credentials(tmp_path):
    assert ar._kimi_account(str(tmp_path)) == {"ingelogd": False, "account": None, "org_id": None}
    (tmp_path / "credentials" / "mcp").mkdir(parents=True)
    (tmp_path / "credentials" / "mcp" / "srv-1.json").write_text("{}")
    assert ar._kimi_account(str(tmp_path))["ingelogd"] is False  # MCP-login is geen Kimi-login
    import base64
    claims = base64.urlsafe_b64encode(json.dumps({"email": "iemand@voorbeeld.nl"}).encode()).decode().rstrip("=")
    (tmp_path / "credentials" / "kimi-code.json").write_text(json.dumps({"access_token": f"h.{claims}.s"}))
    uit = ar._kimi_account(str(tmp_path))
    assert uit == {"ingelogd": True, "account": "iemand@voorbeeld.nl", "org_id": None}


# ── quota ────────────────────────────────────────────────────────────────────

ECHT = {
    "user": {"membership": {"level": "LEVEL_INTERMEDIATE"}},
    "usage": {"limit": "100", "used": "29", "remaining": "71", "resetTime": "2026-10-02T12:58:51Z"},
    "limits": [{"window": {"duration": 300, "timeUnit": "TIME_UNIT_MINUTE"},
                "detail": {"limit": "100", "used": "88", "remaining": "12", "resetTime": "2026-10-01T01:58:51Z"}}],
    "usages": {"limit_5h": {"used_ratio": 0}, "limit_7d": {"used_ratio": 0}},
}


def test_vertaal_kimi_sessie_en_week():
    uit = av.vertaal_kimi(ECHT)
    assert uit["sessie"]["procent"] == 88.0
    assert uit["week"]["procent"] == 29.0
    assert uit["plan"] == "Intermediate"
    assert "limiet_bereikt" not in uit


def test_kimi_verbruik_zonder_login_en_met(tmp_path):
    assert av._kimi(thuis=str(tmp_path))["status"] == "not_logged_in"
    (tmp_path / "credentials").mkdir()
    (tmp_path / "credentials" / "kimi-code.json").write_text(json.dumps({"access_token": "geheim"}))
    gezien = {}

    def get(url, headers):
        gezien.update(url=url, auth=headers.get("Authorization"))
        return 200, ECHT

    uit = av._kimi(get=get, thuis=str(tmp_path))
    assert gezien["url"] == av.KIMI_URL
    assert uit["status"] == "ok" and uit["sessie"]["procent"] == 88.0
    assert "geheim" not in json.dumps(uit)  # het token komt nooit in het antwoord
    assert av._kimi(get=lambda u, h: (200, {}), thuis=str(tmp_path))["reden"].endswith("(not measured).")
    assert av._kimi(get=lambda u, h: (401, "nope"), thuis=str(tmp_path))["status"] == "expired"


def test_usage_credits_kent_kimi():
    assert "kimi" in uc.STOEL_IDS
    assert uc.normaliseer_stoel("moonshot") == "kimi"


# ── manager-brein ────────────────────────────────────────────────────────────

def test_kimi_aanbieder_in_de_keten():
    kimi = next(a for a in llm.AANBIEDERS if a.naam == "kimi")
    assert kimi.sleutel_env == "MOONSHOT_API_KEY"
    assert kimi.url.endswith("/v1/chat/completions")
    assert kimi.url.startswith("https://api.moonshot.ai")


def test_manager_krijgt_kimi_alleen_als_gekozen(monkeypatch):
    monkeypatch.delenv("AXE_MANAGER_KIMI", raising=False)
    assert ("kimi", "MOONSHOT_API_KEY") not in mw.sleutel_volgorde("projectsmgr")
    monkeypatch.setenv("AXE_MANAGER_KIMI", "projectsmgr")
    assert mw.sleutel_volgorde("projectsmgr")[0] == ("kimi", "MOONSHOT_API_KEY")
    assert ("kimi", "MOONSHOT_API_KEY") not in mw.sleutel_volgorde("axon")
    assert mw.manager_keten("projectsmgr")[0].naam == "kimi"
    monkeypatch.setenv("AXE_MANAGER_KIMI", "*")
    assert all(mw.sleutel_volgorde(m)[0][0] == "kimi" for m in mw.MANAGERS)


def test_agent_loop_probeert_kimi_eerst_voor_gekozen_manager(monkeypatch):
    import asyncio
    import agent_loop as al
    monkeypatch.setenv("AXE_MANAGER_KIMI", "projectsmgr")
    monkeypatch.setenv("MOONSHOT_API_KEY", "test-sleutel")
    gezien: list[str] = []

    async def nep(contents, url, key, model, *a, **k):
        gezien.append(url)
        return {"text": "ok"}

    monkeypatch.setattr(al, "_call_openai_compat", nep)
    monkeypatch.setattr(al, "_huidige_agent", lambda: "projectsmgr")
    try:
        asyncio.run(al._call_model([{"role": "user", "parts": [{"text": "hoi"}]}], None))
    except Exception:  # noqa: BLE001 -- de vorm van het antwoord doet hier niet toe
        pass
    assert gezien and gezien[0] == al._KIMI_URL
