"""bouw_publiceer met echte git: een lokale kale repo speelt GitHub, de API is nagebootst."""
import shutil
import base64
import json
import os
import subprocess
from pathlib import Path

import httpx
import pytest

import agent_runner
import bouw_publiceer as bp


def sh(pad, *args):
    return subprocess.run(["git", *args], cwd=pad, capture_output=True, text=True, check=True).stdout


@pytest.fixture
def repo(tmp_path, monkeypatch):
    remote = tmp_path / "remote.git"
    werk = tmp_path / "werk"
    subprocess.run(["git", "init", "--bare", "-b", "main", str(remote)], check=True, capture_output=True)
    subprocess.run(["git", "init", "-b", "main", str(werk)], check=True, capture_output=True)
    sh(werk, "config", "user.email", "test@example.com")
    sh(werk, "config", "user.name", "Test")
    (werk / "app.py").write_text("print('hoi')\n")
    sh(werk, "add", "-A")
    sh(werk, "commit", "-m", "begin")
    # get-url zegt GitHub (voor de PR), pushen gaat naar de lokale kale repo.
    sh(werk, "remote", "add", "origin", "https://github.com/Ldezeeuw445/voorbeeld.git")
    sh(werk, "config", "remote.origin.pushurl", str(remote))
    sh(werk, "push", "-q", str(remote), "main")
    sh(werk, "checkout", "-q", "-b", "axe-agent")
    monkeypatch.setenv("AGENT_REPOS", f"voorbeeld={werk}")
    return werk, remote


def github(bestaande_pr=None):
    gezien = []

    def handler(request: httpx.Request):
        gezien.append((request.method, request.url.path, request.url.params.get("head"),
                       json.loads(request.content) if request.content else None))
        if request.method == "GET" and request.url.path.endswith("/pulls"):
            return httpx.Response(200, json=[{"html_url": bestaande_pr}] if bestaande_pr else [])
        if request.method == "GET":
            return httpx.Response(200, json={"default_branch": "main"})
        return httpx.Response(201, json={"html_url": "https://github.com/Ldezeeuw445/voorbeeld/pull/7"})
    return httpx.Client(transport=httpx.MockTransport(handler)), gezien


def publiceer(token="t", http=None):
    return bp.publiceer("voorbeeld", "Build next step: voorbeeld", "TOS-SEC-4: done, tests green", "taak-1",
                        git=agent_runner._git, commit_en_push=agent_runner.commit_en_push,
                        repo_pad=agent_runner._repo_pad, token=token, http=http)


def test_legt_vast_pusht_en_opent_een_draft_pr(repo):
    werk, remote = repo
    (werk / "app.py").write_text("print('hallo')\n")
    (werk / "nieuw.ts").write_text("export const x = 1;\n")
    client, gezien = github()
    uit = publiceer(http=client)
    assert uit["gepusht"] is True and uit["branch"] == "axe-agent"
    assert uit["pr"] == "https://github.com/Ldezeeuw445/voorbeeld/pull/7" and uit["nieuw"] is True
    # De commit staat echt op de remote, met de taak in het bericht.
    bericht = sh(remote, "log", "-1", "--format=%B", "axe-agent")
    assert "Build next step: voorbeeld" in bericht and "TOS-SEC-4" in bericht and "task taak-1" in bericht
    post = [g for g in gezien if g[0] == "POST"][0]
    assert post[3]["draft"] is True and post[3]["head"] == "axe-agent" and post[3]["base"] == "main"
    assert ("GET", "/repos/Ldezeeuw445/voorbeeld/pulls", "Ldezeeuw445:axe-agent", None) in gezien


def test_een_bestaande_pr_wordt_alleen_bijgewerkt(repo):
    werk, _ = repo
    (werk / "app.py").write_text("print('weer')\n")
    client, gezien = github(bestaande_pr="https://github.com/Ldezeeuw445/voorbeeld/pull/3")
    uit = publiceer(http=client)
    assert uit["pr"].endswith("/pull/3") and uit["nieuw"] is False
    assert not [g for g in gezien if g[0] == "POST"]


@pytest.mark.parametrize("pad,inhoud", [
    (".env", "OPENAI_API_KEY=iets\n"),
    ("config/.env.local", "X=1\n"),
    ("deploy/server.pem", "certificaat\n"),
    ("src/sleutel.ts", "export const k = 'sk-ant-" + "a" * 40 + "';\n"),
    ("src/stripe.ts", "const s = 'sk_live_" + "b" * 30 + "';\n"),
])
def test_geheimen_gaan_nooit_mee(repo, pad, inhoud):
    werk, remote = repo
    doel = werk / pad
    doel.parent.mkdir(parents=True, exist_ok=True)
    doel.write_text(inhoud)
    voor = sh(werk, "rev-parse", "HEAD")
    uit = publiceer(http=github()[0])
    assert uit["gepusht"] is False and uit["geblokkeerd"] is True
    assert sh(werk, "rev-parse", "HEAD") == voor, "er mag niets gecommit zijn"


def _jwt(rol: str) -> str:
    deel = base64.urlsafe_b64encode(json.dumps({"iss": "supabase", "role": rol}).encode()).decode().rstrip("=")
    return f"eyJhbGciOiJIUzI1NiJ9.{deel}.handtekeninghandtekening"


def test_service_role_jwt_is_geheim_anon_niet(repo):
    assert bp.lijkt_geheim(f"const k = '{_jwt('service_role')}'") is True
    assert bp.lijkt_geheim(f"const k = '{_jwt('anon')}'") is False


def test_een_voorbeeld_env_mag_wel(repo):
    werk, _ = repo
    (werk / ".env.example").write_text("POLYGON_API_KEY=\n")
    uit = publiceer(http=github()[0])
    assert uit["gepusht"] is True


def test_zonder_token_wel_gepusht_maar_geen_pr(repo):
    werk, remote = repo
    (werk / "app.py").write_text("print('x')\n")
    uit = publiceer(token="")
    assert uit["gepusht"] is True and uit["pr"] is None and "GITHUB_TOKEN" in uit["reden_geen_pr"]
    assert sh(remote, "rev-parse", "axe-agent").strip()


def test_nooit_op_main(repo):
    werk, _ = repo
    sh(werk, "checkout", "-q", "main")
    (werk / "app.py").write_text("print('main')\n")
    uit = publiceer(http=github()[0])
    assert uit["gepusht"] is False and "beschermde branch" in uit["reden"]


def test_noodknop(monkeypatch):
    monkeypatch.setenv("AXE_BOUW_PUSH", "0")
    assert bp.aan() is False
    monkeypatch.delenv("AXE_BOUW_PUSH")
    assert bp.aan() is True


# ── 28 okt: de werkbranch haalt main binnen, en de PR krijgt een sleutel ─────

@pytest.fixture
def twee_kanten(tmp_path):
    """Een kale remote met main, een werk-checkout op axe-agent, en een tweede kloon die main bijwerkt."""
    remote = tmp_path / "remote.git"
    subprocess.run(["git", "init", "--bare", "-b", "main", str(remote)], check=True, capture_output=True)
    werk = tmp_path / "werk"
    subprocess.run(["git", "clone", "-q", str(remote), str(werk)], check=True, capture_output=True)
    for pad in (werk,):
        sh(pad, "config", "user.email", "test@example.com")
        sh(pad, "config", "user.name", "Test")
    (werk / "app.py").write_text("regel = 1\n")
    sh(werk, "add", "-A")
    sh(werk, "commit", "-q", "-m", "begin")
    sh(werk, "push", "-q", "origin", "main")
    sh(werk, "remote", "set-head", "origin", "main")
    sh(werk, "checkout", "-q", "-b", "axe-agent")
    sh(werk, "push", "-q", "-u", "origin", "axe-agent")
    ander = tmp_path / "ander"
    subprocess.run(["git", "clone", "-q", str(remote), str(ander)], check=True, capture_output=True)
    sh(ander, "config", "user.email", "ander@example.com")
    sh(ander, "config", "user.name", "Ander")
    return werk, remote, ander


def main_krijgt(ander, bestand, inhoud):
    (ander / bestand).write_text(inhoud)
    sh(ander, "add", "-A")
    sh(ander, "commit", "-q", "-m", f"main: {bestand}")
    sh(ander, "push", "-q", "origin", "main")


def test_een_werkbranch_die_achterloopt_haalt_main_binnen(twee_kanten):
    werk, _, ander = twee_kanten
    (werk / "agent.py").write_text("x = 1\n")
    sh(werk, "add", "-A")
    sh(werk, "commit", "-q", "-m", "werk van de lus")
    main_krijgt(ander, "nieuw_op_main.py", "y = 2\n")
    uit = bp.ververs_werkbranch(agent_runner._git, str(werk), "axe-agent")
    assert uit["actie"] == "gemerged" and uit["achter"] == 1
    assert (werk / "nieuw_op_main.py").exists() and (werk / "agent.py").exists()


def test_botst_main_dan_gaat_het_oude_werk_naar_een_archief_en_begint_de_branch_op_main(twee_kanten):
    from datetime import datetime, timezone
    werk, remote, ander = twee_kanten
    (werk / "app.py").write_text("regel = 'van de lus'\n")
    sh(werk, "commit", "-q", "-am", "oud werk op oude code")
    sh(werk, "push", "-q", "origin", "axe-agent")
    oud = sh(werk, "rev-parse", "HEAD").strip()
    main_krijgt(ander, "app.py", "regel = 'van main'\n")
    uit = bp.ververs_werkbranch(agent_runner._git, str(werk), "axe-agent",
                                nu=datetime(2026, 10, 28, 9, 0, tzinfo=timezone.utc))
    assert uit["actie"] == "opnieuw" and uit["archief"] == "axe-agent-archief-20261028-0900"
    assert "reden" not in uit
    # Niets weg: het oude werk staat op GitHub onder het archief.
    assert sh(remote, "rev-parse", "axe-agent-archief-20261028-0900").strip() == oud
    # De werkbranch staat nu op main, lokaal en op de remote.
    assert (werk / "app.py").read_text() == "regel = 'van main'\n"
    assert sh(remote, "rev-parse", "axe-agent").strip() == sh(remote, "rev-parse", "main").strip()


def test_de_lus_hoort_welk_archief_er_ligt_zodat_hij_port_in_plaats_van_herschrijft(twee_kanten):
    from datetime import datetime, timezone
    werk, _, ander = twee_kanten
    assert bp.archieven(agent_runner._git, str(werk), "axe-agent") == []
    for uur in (9, 11):
        (werk / "app.py").write_text(f"regel = 'lus {uur}'\n")
        sh(werk, "commit", "-q", "-am", f"werk {uur}")
        sh(werk, "push", "-q", "-f", "origin", "axe-agent")
        main_krijgt(ander, "app.py", f"regel = 'main {uur}'\n")
        sh(werk, "fetch", "-q", "origin")
        assert bp.ververs_werkbranch(agent_runner._git, str(werk), "axe-agent",
                                     nu=datetime(2026, 10, 28, uur, 13, tzinfo=timezone.utc))["actie"] == "opnieuw"
    namen = bp.archieven(agent_runner._git, str(werk), "axe-agent")
    assert namen == ["axe-agent-archief-20261028-1113", "axe-agent-archief-20261028-0913"]
    tekst = bp.archief_prompt(namen, "origin/main")
    assert "axe-agent-archief-20261028-1113" in tekst and "origin/main..origin/axe-agent-archief-20261028-1113" in tekst
    assert bp.archief_prompt([]) == "" and bp.archieven(agent_runner._git, str(werk), "") == []


def test_een_vuile_checkout_wordt_niet_aangeraakt(twee_kanten):
    werk, _, ander = twee_kanten
    main_krijgt(ander, "nieuw.py", "z = 3\n")
    (werk / "app.py").write_text("half werk\n")
    uit = bp.ververs_werkbranch(agent_runner._git, str(werk), "axe-agent")
    assert uit["actie"] == "geen" and "uncommitted" in uit["reden"]
    assert (werk / "app.py").read_text() == "half werk\n"


def test_main_zelf_wordt_nooit_ververst(twee_kanten):
    werk, _, _ = twee_kanten
    assert bp.ververs_werkbranch(agent_runner._git, str(werk), "main")["actie"] == "geen"


def test_github_token_gebruikt_de_login_van_git_als_er_geen_sleutel_staat():
    gezien = []

    def run(cmd, **kw):
        gezien.append(cmd[:2])
        if cmd[:2] == ["gh", "auth"]:
            raise FileNotFoundError("gh")
        assert kw["env"]["GIT_TERMINAL_PROMPT"] == "0"
        return subprocess.CompletedProcess(cmd, 0, stdout="protocol=https\nhost=github.com\nusername=x\npassword=gho_test\n")
    assert bp.github_token(env={}, run=run) == "gho_test"
    assert gezien == [["gh", "auth"], ["git", "credential"]]
    assert bp.github_token(env={"GITHUB_TOKEN": "uit-env"}, run=run) == "uit-env"


def test_github_token_zonder_enige_login_is_leeg():
    def run(cmd, **kw):
        return subprocess.CompletedProcess(cmd, 1, stdout="", stderr="no")
    assert bp.github_token(env={}, run=run) == ""


def test_een_checkout_van_de_oude_repo_wordt_een_kloon_van_de_nieuwe(tmp_path):
    oud = tmp_path / "oud"
    subprocess.run(["git", "init", "-q", "-b", "axe-agent", str(oud)], check=True)
    sh(oud, "remote", "add", "origin", "https://github.com/Ldezeeuw445/axon-memory-app.git")
    nieuw_remote = tmp_path / "axon-memory.git"
    subprocess.run(["git", "init", "-q", "--bare", "-b", "main", str(nieuw_remote)], check=True)
    zaad = tmp_path / "zaad"
    subprocess.run(["git", "clone", "-q", str(nieuw_remote), str(zaad)], check=True, capture_output=True)
    sh(zaad, "config", "user.email", "t@example.com")
    sh(zaad, "config", "user.name", "T")
    (zaad / "README.md").write_text("AXON\n")
    sh(zaad, "add", "-A")
    sh(zaad, "commit", "-q", "-m", "begin")
    sh(zaad, "push", "-q", "origin", "main")
    werk_map = tmp_path / "werk"
    overrides = werk_map / "agent-repos.json"
    uit = bp.zorg_voor_canon(agent_runner._git, "axon-memory", str(oud), werk_map=str(werk_map),
                             overrides_pad=str(overrides), url_voor=lambda r: str(nieuw_remote))
    assert uit["actie"] == "overgezet" and uit["van"] == "Ldezeeuw445/axon-memory-app"
    assert uit["naar"] == "Ldezeeuw445/axon-memory"
    kloon = werk_map / "axon-memory"
    assert (kloon / "README.md").read_text() == "AXON\n"
    assert sh(kloon, "rev-parse", "--abbrev-ref", "HEAD").strip() == "axe-agent"
    assert json.loads(overrides.read_text()) == {"axon-memory": str(kloon)}


@pytest.fixture
def eigen_checkout(tmp_path):
    """~/AXE-CORE- op de Mac mini: een kloon op orchestrator, waar AXE zelf uit draait."""
    remote = tmp_path / "AXE-CORE-.git"
    subprocess.run(["git", "init", "-q", "--bare", "-b", "orchestrator", str(remote)], check=True)
    hoofd = tmp_path / "AXE-CORE-"
    subprocess.run(["git", "clone", "-q", str(remote), str(hoofd)], check=True, capture_output=True)
    sh(hoofd, "config", "user.email", "t@example.com")
    sh(hoofd, "config", "user.name", "T")
    (hoofd / "backend").mkdir()
    (hoofd / "backend" / "planner.py").write_text("# app\n")
    sh(hoofd, "add", "-A")
    sh(hoofd, "commit", "-q", "-m", "begin")
    sh(hoofd, "push", "-q", "origin", "orchestrator")
    werk_map = tmp_path / ".axe" / "werk"
    kw = {"eigen_pad": str(hoofd / "backend"), "werk_map": str(werk_map),
          "overrides_pad": str(werk_map / "agent-repos.json"), "basis_naam": "orchestrator"}
    return hoofd, werk_map, kw


def test_de_lus_krijgt_een_eigen_worktree_en_een_vastgelopen_mac_komt_los(eigen_checkout):
    hoofd, werk_map, kw = eigen_checkout
    # Zoals de Mac mini op 29 okt: de lus had de app-checkout op axe-agent gezet.
    sh(hoofd, "checkout", "-q", "-B", "axe-agent", "origin/orchestrator")
    uit = bp.zorg_voor_eigen_worktree(agent_runner._git, "axe-core", str(hoofd), **kw)
    assert uit == {"actie": "worktree", "pad": str(werk_map / "axe-core"), "terug_op": "orchestrator"}
    assert sh(hoofd, "rev-parse", "--abbrev-ref", "HEAD").strip() == "orchestrator"
    assert sh(werk_map / "axe-core", "rev-parse", "--abbrev-ref", "HEAD").strip() == "axe-agent"
    assert json.loads((werk_map / "agent-repos.json").read_text()) == {"axe-core": str(werk_map / "axe-core")}
    # De volgende ronde: niets meer te doen, de hoofdcheckout blijft op orchestrator.
    assert bp.zorg_voor_eigen_worktree(agent_runner._git, "axe-core", str(hoofd), **kw) == {
        "actie": "worktree", "pad": str(werk_map / "axe-core")}
    assert sh(hoofd, "rev-parse", "--abbrev-ref", "HEAD").strip() == "orchestrator"


def test_open_werk_in_de_app_checkout_wordt_nooit_verplaatst(eigen_checkout):
    hoofd, werk_map, kw = eigen_checkout
    sh(hoofd, "checkout", "-q", "-B", "axe-agent", "origin/orchestrator")
    (hoofd / "backend" / "planner.py").write_text("# half werk\n")
    uit = bp.zorg_voor_eigen_worktree(agent_runner._git, "axe-core", str(hoofd), **kw)
    assert uit["actie"] == "geen" and "uncommitted" in uit["reden"]
    assert sh(hoofd, "rev-parse", "--abbrev-ref", "HEAD").strip() == "axe-agent"
    assert (hoofd / "backend" / "planner.py").read_text() == "# half werk\n"
    assert not (werk_map / "axe-core").exists()


def test_een_andere_repo_dan_de_eigen_blijft_waar_hij_is(eigen_checkout, tmp_path):
    _, werk_map, kw = eigen_checkout
    ander = tmp_path / "axe-companion"
    subprocess.run(["git", "init", "-q", "-b", "axe-agent", str(ander)], check=True)
    assert bp.zorg_voor_eigen_worktree(agent_runner._git, "axe-companion", str(ander), **kw) == {"actie": "geen"}
    assert not werk_map.exists()


def test_de_juiste_repo_of_een_onbekende_naam_blijft_zoals_hij_is(tmp_path):
    goed = tmp_path / "goed"
    subprocess.run(["git", "init", "-q", str(goed)], check=True)
    sh(goed, "remote", "add", "origin", "git@github.com:Ldezeeuw445/axon-memory.git")
    kw = {"werk_map": str(tmp_path / "w"), "overrides_pad": str(tmp_path / "w" / "o.json")}
    assert bp.zorg_voor_canon(agent_runner._git, "axon-memory", str(goed), **kw) == {"actie": "geen"}
    assert bp.zorg_voor_canon(agent_runner._git, "iets-anders", str(goed), **kw) == {"actie": "geen"}
    lokaal = tmp_path / "lokaal"
    subprocess.run(["git", "init", "-q", str(lokaal)], check=True)
    assert bp.zorg_voor_canon(agent_runner._git, "axon-memory", str(lokaal), **kw) == {"actie": "geen"}
    assert not (tmp_path / "w").exists()


def test_de_whitelist_volgt_alleen_een_override_binnen_de_werkmap(tmp_path, monkeypatch):
    werk_map = tmp_path / "werk"
    (werk_map / "axon-memory").mkdir(parents=True)
    (werk_map / "agent-repos.json").write_text(json.dumps({
        "axon-memory": str(werk_map / "axon-memory"), "nieuw": str(werk_map / "x"), "axe-core": "/etc"}))
    monkeypatch.setattr(agent_runner, "WERK_MAP", str(werk_map))
    monkeypatch.setattr(agent_runner, "WERK_OVERRIDES", str(werk_map / "agent-repos.json"))
    monkeypatch.setenv("AGENT_REPOS", f"axon-memory={tmp_path}/oud,axe-core={tmp_path}/core")
    repos = agent_runner._repos()
    assert repos["axon-memory"] == os.path.realpath(werk_map / "axon-memory")
    assert repos["axe-core"] == str(tmp_path / "core") and "nieuw" not in repos


# ── Trading OS: trading-os-app @ main, taken uit BOUWLIJST.md ──

BOUWLIJST = """# Trading OS — bouwlijst

Never deploy. Never apply migrations. Never place live orders.
Never commit directly on main. PRs go into main.

## Foundation

- [x] **T0** Repo boots and tests run
- [ ] **T1** Persist chart drawings per user, symbol and timeframe
- [ ] **T2** Local indicator engine (EMA, SMA, RSI)
"""


def test_bouwljist_pakt_de_eerste_open_taak_in_volgorde_en_bewaart_de_regels():
    uit = bp.parse_bouwljist(BOUWLIJST)
    assert "Never deploy" in uit["regels"] and "Never apply migrations" in uit["regels"]
    assert "Never place live orders" in uit["regels"] and "Never commit directly on main" in uit["regels"]
    assert [t["id"] for t in uit["taken"]] == ["T0", "T1", "T2"]
    assert uit["taken"][0]["done"] is True
    assert uit["volgende"]["id"] == "T1"
    assert "chart drawings" in uit["volgende"]["titel"]
    leeg = bp.parse_bouwljist("# done\n\n- [x] **T0** klaar\n")
    assert leeg["volgende"] is None
    prompt = bp.trading_os_prompt({**uit, "ok": True})
    assert "T1" in prompt and "trading-os-app" in prompt and "Base branch: main" in prompt
    assert "Never deploy" in prompt and "TRADING-AXE-OS" in prompt


def test_volgende_bouwljist_leest_het_bestand_in_de_checkout(tmp_path):
    docs = tmp_path / "docs"
    docs.mkdir()
    (docs / "BOUWLIJST.md").write_text(BOUWLIJST)
    uit = bp.volgende_bouwljist_in(str(tmp_path))
    assert uit["ok"] is True and uit["volgende"]["id"] == "T1"
    assert bp.volgende_bouwljist_in(str(tmp_path / "leeg"))["ok"] is False


def test_genummerde_live_queue_is_geen_lege_bouwlijst():
    tekst = """# BOUWLIJST
Rules: never deploy without approval.
## Queue (top = next)
1. DONE 2026-10-28: P11a merged.
2. DONE 2026-10-28: P11b merged.
3. Review B1 PR #35, then request approval for main.
4. P11c: sync broker accounts.
## Blocked on Luka
1. Bank instructions and live orders.
"""
    uit = bp.parse_bouwljist(tekst)
    assert len(uit["taken"]) == 4
    assert uit["volgende"]["id"] == "3"
    assert "Review B1" in uit["volgende"]["titel"]
    assert "never deploy" in uit["regels"]
    assert not any("Bank" in t["titel"] for t in uit["taken"])


def test_hostcontroles_draaien_echt_en_geven_nooit_een_cli_verhaal_als_bewijs(tmp_path):
    (tmp_path / "package.json").write_text(json.dumps({"scripts": {
        "test": "vitest", "build": "vite build", "deploy": "do-not-run"}}))
    (tmp_path / "node_modules").mkdir()
    gezien = []
    def run(cmd, **kw):
        gezien.append((cmd, kw))
        return subprocess.CompletedProcess(cmd, 0)
    uit = bp.verifieer_bouw(str(tmp_path), run=run, zoek=lambda _: "/bin/npm")
    assert uit["passed"] is True
    assert [c[0][1:] for c in gezien] == [["run", "test", "--", "--run"], ["run", "build"]]
    assert all(c[1].get("shell", False) is False for c in gezien)
    assert all(c[1]["env"]["CI"] == "true" for c in gezien)


def test_mislukte_hostcontrole_blokkeert_publicatie(tmp_path):
    (tmp_path / "package.json").write_text('{"scripts":{"test":"node --test", "build":"vite build"}}')
    (tmp_path / "node_modules").mkdir()
    gezien = []
    def run(cmd, **kw):
        gezien.append(cmd)
        return subprocess.CompletedProcess(cmd, 1)
    uit = bp.verifieer_bouw(str(tmp_path), run=run, zoek=lambda _: "npm")
    assert uit["passed"] is False and len(gezien) == 1
    assert uit["reason"] == "Project check failed: test"


def test_dependencies_zonder_lifecycle_scripts_en_geen_verzonnen_succes(tmp_path):
    (tmp_path / "package.json").write_text('{"scripts":{"build":"vite build"}}')
    assert bp.verifieer_bouw(str(tmp_path), zoek=lambda _: "npm")["passed"] is False
    (tmp_path / "package-lock.json").write_text('{}')
    calls = []
    def run(cmd, **kw):
        calls.append(cmd)
        return subprocess.CompletedProcess(cmd, 0)
    assert bp.verifieer_bouw(str(tmp_path), run=run, zoek=lambda _: "npm")["passed"] is True
    assert "--ignore-scripts" in calls[0]


LINT_STYLISH = """/tmp/hq/src/presentation/store/voiceStore.ts
  12:5  error  'foo' is defined but never used. Allowed unused vars must match /^_/u  @typescript-eslint/no-unused-vars
  14:5  error  'bar' is defined but never used. Allowed unused vars must match /^_/u  @typescript-eslint/no-unused-vars

/tmp/hq/src/presentation/pages/tradingIntel/useTradingDeskState.ts
  40:3  error  Error: Calling setState synchronously within an effect can trigger cascading renders  react-hooks/set-state-in-effect

✖ 3 problems (3 errors, 0 warnings)
"""

LINT_NIEUW = """/tmp/hq/src/presentation/store/voiceStore.ts
  12:5  error  'foo' is defined but never used. Allowed unused vars must match /^_/u  @typescript-eslint/no-unused-vars
  14:5  error  'bar' is defined but never used. Allowed unused vars must match /^_/u  @typescript-eslint/no-unused-vars
  80:1  error  'baz' is defined but never used. Allowed unused vars must match /^_/u  @typescript-eslint/no-unused-vars

✖ 3 problems (3 errors, 0 warnings)
"""


def _lint_run(log: str, codes=None):
    codes = codes or {}

    def run(cmd, **kw):
        naam = cmd[2] if len(cmd) > 2 else ""
        stdout = kw.get("stdout")
        if stdout is not None and naam == "lint":
            stdout.write(log.encode())
            stdout.flush()
        return subprocess.CompletedProcess(cmd, codes.get(naam, 1 if naam == "lint" else 0))
    return run


def _basis(vondsten):
    tel = {}
    for v in vondsten:
        k = (v["file"], v["rule"], v["message"])
        tel[k] = tel.get(k, 0) + 1
    return {"version": 1, "findings": [
        {"file": f, "rule": r, "message": m, "count": n} for (f, r, m), n in tel.items()
    ]}


def test_lint_vinger_negeert_code_frame_met_absoluut_pad():
    lang = ("Error: Calling setState synchronously within an effect can trigger cascading renders\n\n"
            "/Users/luka/AXE-CORE-/src/app/App.tsx:207:18\n  useEffect(() => {")
    kort = "Error: Calling setState synchronously within an effect can trigger cascading renders"
    a = {"file": "src/app/App.tsx", "rule": "react-hooks/set-state-in-effect", "message": lang}
    b = {"file": "src/app/App.tsx", "rule": "react-hooks/set-state-in-effect",
         "message": kort + "\n/agent/repos/other/src/app/App.tsx:1"}
    assert bp.nieuwe_lint_vondsten([b], {bp._lint_vinger(a): 1}) == []
    assert "/Users/" not in bp.vondst_regel(a)


def test_lint_stylish_houdt_regel_aan_het_eind_niet_een_woord_uit_de_message():
    v = bp.lint_vondsten_uit(LINT_STYLISH)
    assert len(v) == 3
    assert v[0]["file"] == "src/presentation/store/voiceStore.ts"
    assert v[0]["rule"] == "@typescript-eslint/no-unused-vars"
    assert "Allowed unused vars" in v[0]["message"]
    assert v[2]["rule"] == "react-hooks/set-state-in-effect"
    regel = bp.vondst_regel(v[0])
    assert "voiceStore.ts:12:5" in regel and "@typescript-eslint/no-unused-vars" in regel


def test_lint_zonder_baseline_faalt_met_bestand_en_regel_niet_stil(tmp_path):
    (tmp_path / "package.json").write_text('{"scripts":{"lint":"eslint src"}}')
    (tmp_path / "node_modules").mkdir()
    uit = bp.verifieer_bouw(str(tmp_path), run=_lint_run(LINT_STYLISH), zoek=lambda _: "npm")
    assert uit["passed"] is False
    assert "Project check failed: lint" in uit["reason"]
    assert "voiceStore.ts:12:5" in uit["reason"]
    assert "@typescript-eslint/no-unused-vars" in uit["reason"]
    assert uit["lint_findings"][0].startswith("src/presentation/store/voiceStore.ts:12:5")
    assert "Do not grow" in uit["reason"]


def test_lint_met_baseline_neemt_bestaande_schuld_niet_als_breuk(tmp_path):
    (tmp_path / "package.json").write_text('{"scripts":{"lint":"eslint src","typecheck":"tsc"}}')
    (tmp_path / "node_modules").mkdir()
    (tmp_path / "eslint-baseline.json").write_text(json.dumps(_basis(bp.lint_vondsten_uit(LINT_STYLISH))))
    gezien = []

    def run(cmd, **kw):
        naam = cmd[2] if len(cmd) > 2 else ""
        gezien.append(naam)
        stdout = kw.get("stdout")
        if stdout is not None and naam == "lint":
            stdout.write(LINT_STYLISH.encode())
            stdout.flush()
        return subprocess.CompletedProcess(cmd, 0 if naam == "typecheck" else 1)

    uit = bp.verifieer_bouw(str(tmp_path), run=run, zoek=lambda _: "npm")
    assert uit["passed"] is True
    assert gezien == ["typecheck", "lint"]
    lint = next(c for c in uit["checks"] if c["name"] == "lint")
    assert lint["passed"] is True and lint["exit_code"] == 1
    assert "0 new" in lint["detail"]


def test_lint_met_baseline_faalt_alleen_op_de_nieuwe_vondst(tmp_path):
    (tmp_path / "package.json").write_text('{"scripts":{"lint":"eslint src"}}')
    (tmp_path / "node_modules").mkdir()
    (tmp_path / "eslint-baseline.json").write_text(json.dumps(_basis(bp.lint_vondsten_uit(LINT_STYLISH))))
    uit = bp.verifieer_bouw(str(tmp_path), run=_lint_run(LINT_NIEUW), zoek=lambda _: "npm")
    assert uit["passed"] is False
    assert "1 new" in uit["reason"]
    assert "baz" in uit["reason"]
    assert "useTradingDeskState" not in uit["reason"]
    assert any("baz" in r for r in uit["lint_findings"])


def test_lint_kapotte_baseline_json_wordt_niet_stil_groen(tmp_path):
    (tmp_path / "package.json").write_text('{"scripts":{"lint":"eslint src"}}')
    (tmp_path / "node_modules").mkdir()
    (tmp_path / "eslint-baseline.json").write_text("dit is geen json{")
    uit = bp.verifieer_bouw(str(tmp_path), run=_lint_run(LINT_STYLISH), zoek=lambda _: "npm")
    assert uit["passed"] is False
    assert "Project check failed: lint" in uit["reason"]
    assert "could not read" in uit["reason"] or "voiceStore" in uit["reason"]


def test_lint_zonder_parseerbare_vondsten_wordt_niet_stil_groen(tmp_path):
    (tmp_path / "package.json").write_text('{"scripts":{"lint":"eslint src"}}')
    (tmp_path / "node_modules").mkdir()
    (tmp_path / "eslint-baseline.json").write_text(json.dumps({"version": 1, "findings": []}))
    uit = bp.verifieer_bouw(str(tmp_path), run=_lint_run("eslint crashed: cannot find config"), zoek=lambda _: "npm")
    assert uit["passed"] is False
    assert "Project check failed: lint" in uit["reason"]
    assert "cannot find config" in uit["reason"]


def _node() -> str:
    """node, ook als de test met een kale PATH draait (vps_sync onder launchd:
    /usr/bin:/bin, terwijl node in /opt/homebrew/bin staat)."""
    gevonden = shutil.which("node")
    if gevonden:
        return gevonden
    for kandidaat in ("/opt/homebrew/bin/node", "/usr/local/bin/node", os.path.expanduser("~/.volta/bin/node")):
        if os.path.exists(kandidaat):
            return kandidaat
    raise AssertionError("node niet gevonden in PATH, /opt/homebrew/bin of /usr/local/bin — de lintpoort heeft node nodig")


def test_eslint_gate_node_unit():
    hq = Path(__file__).resolve().parents[2]
    r = subprocess.run([_node(), "--test", str(hq / "scripts" / "eslint-gate.test.mjs")],
                       cwd=str(hq), capture_output=True, text=True)
    assert r.returncode == 0, r.stdout + r.stderr


def test_lint_gate_output_eerste_n_regels_in_reden():
    regels = [
        f"src/f{i}.ts:1:1  error  no-empty  Empty block statement."
        for i in range(12)
    ]
    log = "eslint-gate: FAIL 12 new / 0 known\n" + "\n".join(regels)
    oordeel = bp.beoordeel_lint(1, log, "/tmp/no-such-basis")
    assert oordeel["passed"] is False
    assert len(oordeel["findings"]) == bp.LINT_REGELS_MAX
    reden = bp.lint_reden(oordeel)
    assert "f0.ts:1:1" in reden and "+4 more" in reden
    assert "f11.ts" not in reden


@pytest.fixture(autouse=True)
def eigen_werk_map(tmp_path, monkeypatch):
    """Elke test een eigen ~/.axe/werk. Op de Mac mini staat daar een echte
    agent-repos.json die `trading-os` naar de checkout van de lus laat wijzen;
    zonder dit las een test die checkout in plaats van zijn tmp-repo (9 nov:
    test_trading_os_pr_gaat_naar_snapshot_niet_main rood op de Mac, groen in de
    cloud), en kon publiceer daar committen en pushen."""
    werk_map = tmp_path / "axe-werk"
    werk_map.mkdir(exist_ok=True)
    monkeypatch.setattr(agent_runner, "WERK_MAP", str(werk_map))
    monkeypatch.setattr(agent_runner, "WERK_OVERRIDES", str(werk_map / "agent-repos.json"))


@pytest.fixture
def trading_os_repo(tmp_path, monkeypatch):
    """Kale remote met main (canon-basis) en een achterstallige snapshot; werkcheckout op axe-agent vanaf main."""
    remote = tmp_path / "trading-os-app.git"
    subprocess.run(["git", "init", "--bare", "-b", "main", str(remote)], check=True, capture_output=True)
    zaad = tmp_path / "zaad"
    subprocess.run(["git", "clone", "-q", str(remote), str(zaad)], check=True, capture_output=True)
    sh(zaad, "config", "user.email", "test@example.com")
    sh(zaad, "config", "user.name", "Test")
    (zaad / "app.py").write_text("print('main')\n")
    docs = zaad / "docs"
    docs.mkdir()
    (docs / "BOUWLIJST.md").write_text(BOUWLIJST)
    sh(zaad, "add", "-A")
    sh(zaad, "commit", "-q", "-m", "on main + bouwlijst")
    sh(zaad, "push", "-q", "origin", "main")
    sh(zaad, "checkout", "-q", "-b", "snapshot-2026-10-17")
    (zaad / "app.py").write_text("print('snapshot')\n")
    sh(zaad, "add", "-A")
    sh(zaad, "commit", "-q", "-m", "stale snapshot")
    sh(zaad, "push", "-q", "-u", "origin", "snapshot-2026-10-17")
    sh(zaad, "checkout", "-q", "main")
    werk = tmp_path / "werk"
    subprocess.run(["git", "clone", "-q", "--branch", "main", str(remote), str(werk)],
                   check=True, capture_output=True)
    sh(werk, "config", "user.email", "test@example.com")
    sh(werk, "config", "user.name", "Test")
    sh(werk, "checkout", "-q", "-B", "axe-agent", "origin/main")
    monkeypatch.setenv("AGENT_REPOS", f"trading-os={werk}")
    return werk, remote, zaad


def github_default(default="main"):
    gezien = []

    def handler(request: httpx.Request):
        gezien.append((request.method, request.url.path,
                       json.loads(request.content) if request.content else None))
        if request.method == "GET" and request.url.path.endswith("/pulls"):
            return httpx.Response(200, json=[])
        if request.method == "GET":
            return httpx.Response(200, json={"default_branch": default})
        return httpx.Response(201, json={"html_url": "https://github.com/Ldezeeuw445/trading-os-app/pull/4"})
    return httpx.Client(transport=httpx.MockTransport(handler)), gezien


def test_canon_heeft_trading_os_app_niet_trading_axe_os():
    info = bp.canon_info("trading-os")
    assert info["repo"] == "Ldezeeuw445/trading-os-app"
    assert info["basis"] == "main"
    assert "main" not in bp.verboden_basis("trading-os")
    assert bp.basis_voor("trading-os") == "main"
    assert bp.basis_voor("axe-companion") in (None, "")
    assert "main" not in bp.verboden_basis("axe-companion")


def test_oude_trading_os_checkout_wordt_trading_os_app_vanaf_main(tmp_path):
    oud = tmp_path / "oud"
    subprocess.run(["git", "init", "-q", "-b", "axe-agent", str(oud)], check=True)
    sh(oud, "remote", "add", "origin", "https://github.com/TRADING-AXE-OS-APPS/TRADING-OS.git")
    nieuw_remote = tmp_path / "trading-os-app.git"
    subprocess.run(["git", "init", "-q", "--bare", "-b", "main", str(nieuw_remote)], check=True)
    zaad = tmp_path / "zaad"
    subprocess.run(["git", "clone", "-q", str(nieuw_remote), str(zaad)], check=True, capture_output=True)
    sh(zaad, "config", "user.email", "t@example.com")
    sh(zaad, "config", "user.name", "T")
    (zaad / "README.md").write_text("Trading OS app\n")
    sh(zaad, "add", "-A")
    sh(zaad, "commit", "-q", "-m", "main")
    sh(zaad, "push", "-q", "origin", "main")
    werk_map = tmp_path / "werk"
    overrides = werk_map / "agent-repos.json"
    uit = bp.zorg_voor_canon(agent_runner._git, "trading-os", str(oud), werk_map=str(werk_map),
                             overrides_pad=str(overrides), url_voor=lambda r: str(nieuw_remote))
    assert uit["actie"] == "overgezet"
    assert uit["van"] == "TRADING-AXE-OS-APPS/TRADING-OS"
    assert uit["naar"] == "Ldezeeuw445/trading-os-app"
    kloon = werk_map / "trading-os"
    assert (kloon / "README.md").read_text() == "Trading OS app\n"
    assert sh(kloon, "rev-parse", "--abbrev-ref", "HEAD").strip() == "axe-agent"


def test_trading_os_op_main_gaat_naar_axe_agent_vanaf_main(trading_os_repo):
    werk, _, _ = trading_os_repo
    sh(werk, "checkout", "-q", "main")
    assert sh(werk, "rev-parse", "--abbrev-ref", "HEAD").strip() == "main"
    uit = bp.zorg_voor_werkbranch(agent_runner._git, str(werk), basis_naam=bp.TRADING_OS_BASIS)
    assert uit["actie"] == "gezet" and uit["branch"] == "axe-agent"
    assert uit["basis"] == "origin/main"
    assert sh(werk, "rev-parse", "--abbrev-ref", "HEAD").strip() == "axe-agent"
    assert (werk / "app.py").read_text() == "print('main')\n"


def test_trading_os_haalt_main_binnen_niet_oude_snapshot(trading_os_repo):
    werk, _, zaad = trading_os_repo
    (werk / "agent.py").write_text("x = 1\n")
    sh(werk, "add", "-A")
    sh(werk, "commit", "-q", "-m", "werk van de lus")
    sh(zaad, "checkout", "-q", "snapshot-2026-10-17")
    (zaad / "nieuw_op_snapshot.py").write_text("y = 2\n")
    sh(zaad, "add", "-A")
    sh(zaad, "commit", "-q", "-m", "nieuw op snapshot")
    sh(zaad, "push", "-q", "origin", "snapshot-2026-10-17")
    sh(zaad, "checkout", "-q", "main")
    (zaad / "alleen_op_main.py").write_text("z = 3\n")
    sh(zaad, "add", "-A")
    sh(zaad, "commit", "-q", "-m", "alleen op main")
    sh(zaad, "push", "-q", "origin", "main")
    uit = bp.ververs_werkbranch(agent_runner._git, str(werk), "axe-agent",
                                basis_naam=bp.TRADING_OS_BASIS, verboden=bp.verboden_basis("trading-os"))
    assert uit["actie"] == "gemerged" and uit["basis"] == "origin/main"
    assert (werk / "alleen_op_main.py").exists()
    assert not (werk / "nieuw_op_snapshot.py").exists()
    # Een expliciet verboden main blijft geweigerd (generieke guard).
    assert bp.ververs_werkbranch(agent_runner._git, str(werk), "axe-agent",
                                 basis_naam="main", verboden={"main"})["actie"] == "geen"


def test_trading_os_pr_gaat_naar_main(trading_os_repo):
    werk, remote, _ = trading_os_repo
    sh(werk, "remote", "set-url", "origin", "https://github.com/Ldezeeuw445/trading-os-app.git")
    sh(werk, "config", "remote.origin.pushurl", str(remote))
    (werk / "app.py").write_text("print('lus')\n")
    client, gezien = github_default("main")
    uit = bp.publiceer(
        "trading-os", "Build next step: Trading OS", "T1: done, tests green", "taak-tos",
        git=agent_runner._git, commit_en_push=agent_runner.commit_en_push,
        repo_pad=agent_runner._repo_pad, token="t", http=client)
    assert uit["gepusht"] is True and uit["pr"].endswith("/pull/4")
    post = [g for g in gezien if g[0] == "POST"][0]
    assert post[2]["base"] == "main"
    assert post[2]["draft"] is True
    assert post[2]["head"] == "axe-agent"


def test_trading_os_pr_naar_main_is_toegestaan():
    gezien = []

    def handler(request: httpx.Request):
        gezien.append(request.method)
        if request.method == "GET" and str(request.url.path).endswith("/pulls"):
            return httpx.Response(200, json=[])
        if request.method == "GET":
            return httpx.Response(200, json={"default_branch": "main"})
        return httpx.Response(201, json={"html_url": "https://example/pull/1"})

    client = httpx.Client(transport=httpx.MockTransport(handler))
    uit = bp.zorg_voor_pr(client, "t", "Ldezeeuw445/trading-os-app", "axe-agent",
                          "x", "y", basis=None, verboden=bp.verboden_basis("trading-os"))
    assert uit.get("pr") == "https://example/pull/1"
    assert "POST" in gezien


def test_zorg_voor_pr_weiger_expliciet_verboden_main():
    gezien = []

    def handler(request: httpx.Request):
        gezien.append(request.method)
        if request.method == "GET" and str(request.url.path).endswith("/pulls"):
            return httpx.Response(200, json=[])
        if request.method == "GET":
            return httpx.Response(200, json={"default_branch": "main"})
        return httpx.Response(201, json={"html_url": "https://example/pull/1"})

    client = httpx.Client(transport=httpx.MockTransport(handler))
    uit = bp.zorg_voor_pr(client, "t", "Ldezeeuw445/trading-os-app", "axe-agent",
                          "x", "y", basis=None, verboden={"main"})
    assert uit.get("pr") is None and "main" in uit["reden_geen_pr"]
    assert "POST" not in gezien


def test_vanaf_drie_archieven_zegt_de_lus_niet_meer_port_het_over(twee_kanten):
    """De tredmolen moet luid worden, niet nog een ronde.

    2 dec: op axe-companion stonden dertien archieven, van 28 okt tot 2 dec.
    Elke ronde bouwde echt werk, botste op `package.json` (112 testpaden op één
    regel), werd gearchiveerd en begon opnieuw; de ronde daarna haalde het uit
    het archief en liep tegen hetzelfde conflict op. Vijf weken hetzelfde werk,
    en het prompt zei elke keer alleen "port het over" — precies het antwoord
    dat het rondje in stand houdt.
    """
    from datetime import datetime, timezone
    werk, _, ander = twee_kanten
    assert bp.archief_aantal(agent_runner._git, str(werk), "axe-agent") == 0
    assert bp.archief_aantal(agent_runner._git, str(werk), "") == 0

    for uur in (9, 11, 13):
        (werk / "app.py").write_text(f"regel = 'lus {uur}'\n")
        sh(werk, "commit", "-q", "-am", f"werk {uur}")
        sh(werk, "push", "-q", "-f", "origin", "axe-agent")
        main_krijgt(ander, "app.py", f"regel = 'main {uur}'\n")
        sh(werk, "fetch", "-q", "origin")
        assert bp.ververs_werkbranch(
            agent_runner._git, str(werk), "axe-agent",
            nu=datetime(2026, 10, 28, uur, 13, tzinfo=timezone.utc))["actie"] == "opnieuw"

    aantal = bp.archief_aantal(agent_runner._git, str(werk), "axe-agent")
    assert aantal == 3, aantal
    # archieven() geeft met opzet maar de nieuwste twee; het totaal is wat de
    # vraag "draait hij rond?" beantwoordt, en dat is precies waarom er een
    # eigen teller is.
    assert len(bp.archieven(agent_runner._git, str(werk), "axe-agent")) == 2

    namen = bp.archieven(agent_runner._git, str(werk), "axe-agent")
    kaal = bp.archief_prompt(namen, "origin/main")
    luid = bp.archief_prompt(namen, "origin/main", aantal)

    # Zonder het aantal blijft het prompt precies zoals het was: port het over.
    assert "LET OP" not in kaal
    # Mét het aantal staat er iets anders: zoek uit wat er botst, en ruim dat op.
    assert "LET OP" in luid and "3 keer gearchiveerd" in luid
    assert "WAT er botst" in luid and "git merge origin/main" in luid
    assert "vastdraait" in luid
    # En het oude advies blijft eronder staan: porten is niet verboden, het is
    # alleen niet het eerste wat je doet.
    assert namen[0] in luid

    # Twee keer kan pech zijn; dan nog niet.
    assert "LET OP" not in bp.archief_prompt(namen, "origin/main", 2)
    assert "LET OP" in bp.archief_prompt(namen, "origin/main", bp.TREDMOLEN_DREMPEL)
