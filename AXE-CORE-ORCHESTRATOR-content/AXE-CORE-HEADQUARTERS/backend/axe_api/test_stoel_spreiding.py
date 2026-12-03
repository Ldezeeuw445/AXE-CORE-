"""3 dec 2026: het werk ging altijd naar de eerste vrije stoel (Claude 2: 18 sessies in een
week, toen op zijn limiet) terwijl Claude 3, Claude 4, Cursor en Kimi op 0 stonden."""
import time
from datetime import datetime, timezone

import device_actions as da
import provider_router as pr

MINI = "mac-mini-van-luka-6"


def rij(seat, runs, email, provider="claude", machine=MINI, logged_in=True):
    t = datetime.now(timezone.utc).isoformat()
    return {"machine": machine, "seat_id": seat, "provider": provider, "email": email, "runs_7d": runs,
            "logged_in": logged_in, "rate_limited": False, "rate_limit_until": None, "last_seen_at": t}


class Db:
    def __init__(self, rijen): self.rijen = rijen
    def table(self, n): self.n = n; return self
    def select(self, *_a): return self
    def execute(self):
        return type("R", (), {"data": self.rijen if self.n == "core_coding_seats" else []})()


def test_claude_run_gaat_naar_het_minst_gebruikte_account():
    db = Db([
        rij("claude", 6, "a@x.nl"),
        rij("claude2", 18, "b@x.nl"),
        rij("claude3", 0, "c@x.nl"),
    ])
    vrij = da._vrije_stoelen(db, time.time())[MINI]
    # Zo ging het: de eerste in de lijst (claude/claude2), nooit claude3.
    assert da.kies_stoel("claude_code.run", vrij) == "claude3"


def test_twee_mappen_op_een_account_tellen_samen():
    # claude3 zelf is leeg, maar zijn account draait al 20 runs via een andere map/machine.
    db = Db([
        rij("claude2", 8, "b@x.nl"),
        rij("claude3", 0, "c@x.nl"),
        rij("claude4", 20, "c@x.nl", machine="vps"),
    ])
    assert da.kies_stoel("claude_code.run", da._vrije_stoelen(db, time.time())[MINI]) == "claude2"


def test_uitgelogde_stoel_telt_nooit_mee():
    db = Db([rij("claude2", 18, "b@x.nl"), rij("claude3", 0, None, logged_in=False)])
    assert da.kies_stoel("claude_code.run", da._vrije_stoelen(db, time.time())[MINI]) == "claude2"


def test_kimi_met_echte_procenten_verliest_niet_meer_van_runs():
    nu = datetime.now(timezone.utc).isoformat()
    basis = {"machine": MINI, "logged_in": True, "rate_limited": False, "current_task": None, "last_seen_at": nu}
    rijen = [
        {**basis, "seat_id": "claude2", "provider": "claude", "email": "b@x.nl", "runs_7d": 18},
        {**basis, "seat_id": "kimi", "provider": "kimi", "email": None, "used_week": 10, "runs_7d": 0},
    ]
    # Tot 3 dec: claude2 = 1000 - 18 = 982, kimi = 100 - 10 = 90 -> kimi kreeg nooit werk.
    assert pr.kies_stoel(rijen)["seat_id"] == "kimi"
