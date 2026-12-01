"""/coding-seats laat ook de eigen stoelen van de VPS zien (1 dec 2026).

Alleen de Macs schreven core_coding_seats. Claude 1, Codex 1, Cursor 1 en Kimi
staan op de VPS en verschenen dus nooit: Home toonde 3x Claude en 2x ChatGPT.
Supabase en de CLI-check zijn nagebootst; er gaat geen echt verzoek uit.
"""
import os
import tempfile

os.environ.setdefault("AXE_API_KEY", "test-sleutel")
os.environ.setdefault("SUPABASE_URL", "http://localhost.invalid")
os.environ.setdefault("SUPABASE_SERVICE_ROLE", "test-service-role")
if "WORKSPACE_DIR" not in os.environ:
    os.environ["WORKSPACE_DIR"] = tempfile.mkdtemp(prefix="axe-test-workspace-")

from fastapi.testclient import TestClient  # noqa: E402

import main  # noqa: E402

SLEUTEL = {"Authorization": f"Bearer {main.AXE_API_KEY}"}


class NepTabel:
    def __init__(self, rijen):
        self.rijen = rijen

    def select(self, *_a, **_k):
        return self

    def order(self, *_a, **_k):
        return self

    def limit(self, *_a, **_k):
        return self

    def execute(self):
        return type("R", (), {"data": list(self.rijen)})()


class NepSb:
    def __init__(self, rijen):
        self.rijen = rijen

    def table(self, _naam):
        return NepTabel(self.rijen)


MAC_RIJ = {
    "id": "mini-van-luka-6:claude2", "seat_id": "claude2", "provider": "claude",
    "machine": "mini-van-luka-6", "logged_in": True, "email": "a@x.nl",
    "last_seen_at": "2026-12-01T10:00:00+00:00",
}


def _stoel(sid, ingelogd):
    return {"id": sid, "provider": sid.rstrip("0123456789"), "label": sid, "email": None,
            "machine": "ubuntu", "logged_in": ingelogd, "login_command": f"{sid} login"}


def _zet(monkeypatch, vps):
    monkeypatch.setattr(main, "sb", lambda: NepSb([MAC_RIJ]))
    monkeypatch.setattr(main, "coding_seats_status", lambda: vps)
    main._vps_stoelen_cache.update(t=0.0, rijen=[])


def test_vps_stoelen_komen_erbij_met_machine_vps(monkeypatch):
    _zet(monkeypatch, [_stoel("claude", True), _stoel("claude2", False), _stoel("claude4", False),
                       _stoel("codex", True), _stoel("cursor", True), _stoel("kimi", None),
                       _stoel("opencode", None)])
    r = TestClient(main.app).get("/coding-seats", headers=SLEUTEL)
    assert r.status_code == 200
    stoelen = r.json()["seats"]
    vps = {s["seat_id"]: s for s in stoelen if s.get("machine") == "vps" and s.get("provider") != "xai"}
    # claude2 hoort op de Mac mini, opencode is geen abonnement: niet vanuit de VPS.
    assert set(vps) == {"claude", "claude4", "codex", "cursor", "kimi"}
    assert vps["claude"]["id"] == "vps:claude"
    assert vps["claude4"]["logged_in"] is False
    assert all(s["last_seen_at"] and s["config_exists"] for s in vps.values())
    # De Mac-rij staat er nog gewoon.
    assert any(s.get("id") == MAC_RIJ["id"] for s in stoelen)


def test_vps_meting_stuk_geeft_alleen_de_macs(monkeypatch):
    def kapot():
        raise RuntimeError("cli weg")

    monkeypatch.setattr(main, "sb", lambda: NepSb([MAC_RIJ]))
    monkeypatch.setattr(main, "coding_seats_status", kapot)
    main._vps_stoelen_cache.update(t=0.0, rijen=[])
    r = TestClient(main.app).get("/coding-seats", headers=SLEUTEL)
    assert r.status_code == 200
    assert any(s.get("id") == MAC_RIJ["id"] for s in r.json()["seats"])


def test_vps_meting_wordt_bewaard(monkeypatch):
    tel = {"n": 0}

    def meet():
        tel["n"] += 1
        return [_stoel("claude", True)]

    monkeypatch.setattr(main, "coding_seats_status", meet)
    main._vps_stoelen_cache.update(t=0.0, rijen=[])
    main._vps_stoelrijen()
    main._vps_stoelrijen()
    assert tel["n"] == 1
