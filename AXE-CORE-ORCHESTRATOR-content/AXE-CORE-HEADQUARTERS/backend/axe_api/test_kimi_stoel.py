"""Kimi Code als abonnement-stoel: commando, antwoord, quotum en 'geen plan'. Nooit een token naar buiten."""
import json
import os
import time

import abonnement_verbruik as v
import agent_runner as ar

# Gemeten 29 nov, kimi-code CLI 1.31.0, met een account zonder Kimi Code-plan.
GEEN_PLAN = ("error: failed to run prompt: provider.api_error: 403 Your current subscription does not have "
             "access to Kimi Code right now. Upgrade your plan to keep coding with Kimi Code: "
             "https://www.kimi.com/code/#pricing")


def test_kimi_cmd_headless_stream_json_en_model_alias():
    cmd = ar._kimi_cmd("/b/kimi", "doe iets", "plan", "", "kimi-for-coding")
    assert cmd[:5] == ["/b/kimi", "-p", "doe iets", "--output-format", "stream-json"]
    assert cmd[-2:] == ["-m", "kimi-code/kimi-for-coding"]
    # --plan/--yolo/--auto weigert de CLI samen met -p.
    assert not {"--plan", "--yolo", "--auto"} & set(cmd)
    assert "-m" not in ar._kimi_cmd("/b/kimi", "x", "plan", "", "")
    assert ar._kimi_cmd("/b/kimi", "x", "plan", "", "kimi-code/k3")[-1] == "kimi-code/k3"


def test_kimi_antwoord_neemt_laatste_assistent_tekst():
    regels = [
        {"role": "assistant", "content": "even kijken", "tool_calls": [{"id": "1"}]},
        {"role": "tool", "tool_call_id": "1", "content": "README"},
        {"role": "assistant", "content": "Klaar: het is OK."},
        "geen json",
    ]
    stdout = "\n".join(json.dumps(r) if isinstance(r, dict) else r for r in regels)
    assert ar.kimi_antwoord(stdout) == "Klaar: het is OK."
    assert ar.kimi_antwoord("") == ""


def test_geen_plan_is_stoelfout_zodat_de_volgende_stoel_het_overneemt():
    assert ar.kimi_geen_plan(GEEN_PLAN)
    assert ar._auth_fout(GEEN_PLAN)
    assert not ar.kimi_geen_plan("Reply: OK")


def test_kimi_is_een_stoel_met_plan_in_kopie():
    m = ar.ENGINES["kimi"]
    assert m["cmd"] is ar._kimi_cmd and m["plan_in_kopie"] and m["alleen_lezen"]
    assert "KIMI_API_KEY" in m["blocked_env"] and "MOONSHOT_API_KEY" in m["blocked_env"]
    assert "kimi" in ar.SEAT_VOLGORDE


def test_vertaal_kimi_week_en_5u_venster():
    body = {"usage": {"name": "Weekly limit", "used": 40, "limit": 1000, "resetAt": "2026-12-01T00:00:00Z"},
            "limits": [{"detail": {"used": 30, "limit": 100}, "window": {"duration": 300, "timeUnit": "TIME_UNIT_MINUTE"}}]}
    uit = v.vertaal_kimi(body)
    assert uit["week"] == {"procent": 4.0, "reset": "2026-12-01T00:00:00Z"}
    assert uit["sessie"]["procent"] == 30.0
    assert "limiet_bereikt" not in uit
    assert v.vertaal_kimi({"limits": [{"detail": {"remaining": 0, "limit": 50, "name": "5h limit"}}]})["limiet_bereikt"]


def _schrijf_login(thuis, verloopt_over_s):
    os.makedirs(os.path.join(thuis, "credentials"))
    with open(os.path.join(thuis, "credentials", "kimi-code-env-x.json"), "w") as f:
        json.dump({"access_token": "a.eyJ1c2VyX2lkIjoidTEifQ.c", "refresh_token": "r",
                   "expires_at": time.time() + verloopt_over_s}, f)
    with open(os.path.join(thuis, "config.toml"), "w") as f:
        f.write('[providers."managed:kimi-code"]\nbase_url = "https://api.kimi.ai/coding/v1"\ntype = "kimi"\n')


def test_kimi_leeg_antwoord_is_geen_plan_en_token_blijft_binnen(tmp_path):
    thuis = str(tmp_path / "kimi")
    _schrijf_login(thuis, 600)
    gezien = {}

    def get(url, headers):
        gezien["url"], gezien["headers"] = url, headers
        return 200, {}

    uit = v._kimi(get=get, thuis=thuis)
    assert gezien["url"] == "https://api.kimi.ai/coding/v1/usages"
    assert gezien["headers"]["Authorization"].startswith("Bearer ")
    assert uit["status"] == "blocked" and "no Kimi Code plan" in uit["reden"]
    assert "a.eyJ" not in json.dumps(uit)
    assert v.kimi_login(thuis) == {"ingelogd": True, "org_id": "u1"}


def test_kimi_met_plan_geeft_balken_en_daarna_de_laatste_meting(tmp_path):
    thuis = str(tmp_path / "kimi")
    _schrijf_login(thuis, 600)
    body = {"usage": {"used": 10, "limit": 100}, "limits": [{"detail": {"used": 5, "limit": 10, "name": "5h limit"}}]}
    uit = v._kimi(get=lambda u, h: (200, body), thuis=thuis, nu=1000.0)
    assert uit["status"] == "ok" and uit["sessie"]["procent"] == 50.0 and uit["week"]["procent"] == 10.0
    # Token verlopen: we verversen niet zelf, maar tonen de vorige meting met zijn leeftijd.
    with open(os.path.join(thuis, "credentials", "kimi-code-env-x.json")) as f:
        d = json.load(f)
    d["expires_at"] = 0
    with open(os.path.join(thuis, "credentials", "kimi-code-env-x.json"), "w") as f:
        json.dump(d, f)
    later = v._kimi(get=lambda u, h: (_ for _ in ()).throw(AssertionError("geen netwerk")), thuis=thuis, nu=1000.0 + 600)
    assert later["status"] == "ok" and later["reden"].startswith("Measured 10 min ago")


def test_kimi_zonder_login(tmp_path):
    assert v._kimi(thuis=str(tmp_path))["status"] == "not_logged_in"
    assert v.kimi_login(str(tmp_path)) == {"ingelogd": False, "org_id": None}
