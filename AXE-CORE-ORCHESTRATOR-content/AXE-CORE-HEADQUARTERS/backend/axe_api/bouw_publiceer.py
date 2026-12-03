"""Het werk van de bouwlus vastleggen en op GitHub zetten, als draft-PR.

Tot 17 okt bleef elke bouwrun ongecommit in de checkout op de Mac mini staan
("Commit en push NIET; Luka bekijkt de diff"). Run na run stapelde zich op in
één werkboom die niemand zag; Luka vroeg om autopilot zonder dat werk kwijtraakt
of achterloopt. Nu: na een geslaagde schrijfrun met echte wijzigingen

  1. weigeren als er iets geheims mee zou gaan (een .env, een sleutelbestand, of
     een regel die op een sleutel lijkt);
  2. commit_en_push uit agent_runner: alleen op de werkbranch, nooit main of
     master, geen --force, geen lege commit;
  3. één draft-PR per werkbranch (bestaat hij al, dan werkt de push hem bij).

Wat dit NIET doet: mergen, of een PR uit draft halen. Dat blijft bij Luka.
Uitzetten zonder uitrol: AXE_BOUW_PUSH=0 in de omgeving van de planner.

## 28 okt: 61 pushes, nul PR's, en gebouwd op code van 11 september

Twee gaten, gemeten op de Mac mini:
  * elke run zei "no GITHUB_TOKEN on this host". Er werd wel gepusht (git heeft
    zijn eigen login), maar een PR vraagt de GitHub-API en die kreeg geen
    sleutel. github_token() gebruikt nu dezelfde login als git zelf;
  * de werkbranch haalde main nooit binnen. axe-agent in AXE Companion stond 27
    commits voor en 142 achter: elke "volgende stap" werd gebouwd op een
    checkout van 11 september. ververs_werkbranch() haalt main binnen voor elke
    schrijfrun. Botst dat, dan gaat de oude branch als archief naar GitHub
    (er raakt niets weg) en begint de werkbranch opnieuw op main. Dat is de enige
    plek met --force-with-lease, en alleen op de eigen werkbranch van de lus.

## Trading OS (28 okt, ná de drie gaten hierboven)

Niet TRADING-AXE-OS / TRADING-OS / main. Canon: Ldezeeuw445/trading-os-app,
basis main (pull vóór elke run, draft-PR daarheen; nooit direct op main committen).
Taken uit docs/BOUWLIJST.md op die tak, in volgorde, wat [x] is overslaan.
Nooit uitrollen, nooit migraties, nooit live orders. Draait op Luka's
CLI-stoelen (Claude / ChatGPT / Cursor op mini en iMac), niet op Grok Bot.
"""
from __future__ import annotations

import base64
import binascii
import json
import os
import re
import shutil
import signal
import subprocess
import tempfile
import time
from datetime import datetime, timezone
from typing import Callable, Optional

import httpx

LINT_BASIS = "eslint-baseline.json"
LINT_REGELS_MAX = 8
LINT_LOG_MAX = 1_000_000
_LINT_EXT = r"ts|tsx|js|jsx|mjs|cjs"
_LINT_UNIX = re.compile(
    rf"^(?P<file>\S+\.(?:{_LINT_EXT})):(?P<line>\d+):(?P<col>\d+):\s+"
    rf"(?P<msg>.*?)\s+\[(?P<rule>[^\]]+)\]\s*$"
)
_LINT_GATE = re.compile(
    rf"^(?P<file>\S+\.(?:{_LINT_EXT})):(?P<line>\d+):(?P<col>\d+)\s+"
    rf"(?P<sev>error|warning)\s+(?P<rule>\S+)\s+(?P<msg>.+)$"
)
_LINT_STYLISH = re.compile(
    r"^\s+(?P<line>\d+):(?P<col>\d+)\s+(?P<sev>error|warning)\s+"
    r"(?P<msg>.*)\s+(?P<rule>@?[\w./-]+)\s*$"
)
_LINT_KOP = re.compile(rf"(?P<file>\S+\.(?:{_LINT_EXT}))\s*$")

# Paden die nooit mee mogen, ook niet als .gitignore ze vergeet.
VERBODEN_PAD = re.compile(
    r"(^|/)(\.env(\.[\w-]+)?|[^/]*\.pem|[^/]*\.p12|[^/]*\.key|id_rsa[^/]*|id_ed25519[^/]*|"
    r"credentials(\.json)?|service[-_]account[^/]*\.json)$", re.I)
TOEGESTAAN_PAD = re.compile(r"(^|/)\.env\.(example|sample|template)$", re.I)
# Toegevoegde regels die op een echte sleutel lijken.
GEHEIM_REGEL = re.compile(
    r"(sk-(ant-|proj-)?[A-Za-z0-9_-]{20,}|(sk|rk)_live_[A-Za-z0-9]{20,}|sb_secret_[A-Za-z0-9_-]{20,}|"
    r"AKIA[0-9A-Z]{16}|ghp_[A-Za-z0-9]{30,}|github_pat_[A-Za-z0-9_]{30,}|xox[abp]-[A-Za-z0-9-]{20,}|"
    r"-----BEGIN [A-Z ]*PRIVATE KEY-----)")
# Een Supabase-JWT is alleen geheim met role service_role; een anon-sleutel staat in elke frontend.
JWT = re.compile(r"eyJ[A-Za-z0-9_-]{8,}\.(eyJ[A-Za-z0-9_-]{8,})\.[A-Za-z0-9_-]{8,}")


def lijkt_geheim(tekst: str) -> bool:
    if GEHEIM_REGEL.search(tekst):
        return True
    for m in JWT.finditer(tekst):
        deel = m.group(1)
        try:
            inhoud = base64.urlsafe_b64decode(deel + "=" * (-len(deel) % 4)).decode("utf-8", "replace")
        except (ValueError, binascii.Error):
            continue
        if '"service_role"' in inhoud:
            return True
    return False

Git = Callable[..., object]  # (pad, *args, timeout=...) -> CompletedProcess


def aan() -> bool:
    return os.environ.get("AXE_BOUW_PUSH", "1").strip() != "0"


def _paden(git: Git, pad: str) -> list[str]:
    uit = git(pad, "status", "--porcelain", "--untracked-files=all")
    paden = []
    for regel in (uit.stdout or "").splitlines():
        p = regel[3:].strip()
        if " -> " in p:
            p = p.split(" -> ", 1)[1]
        if p:
            paden.append(p.strip('"'))
    return paden


def _toegevoegd(git: Git, pad: str, paden: list[str]) -> str:
    """Alle regels die erbij komen: de diff tegen HEAD plus de nieuwe bestanden."""
    diff = git(pad, "diff", "HEAD", "--unified=0", "--no-color").stdout or ""
    regels = [r[1:] for r in diff.splitlines() if r.startswith("+") and not r.startswith("+++")]
    bekend = set((git(pad, "ls-files").stdout or "").split())
    for p in paden:
        if p in bekend:
            continue
        try:
            with open(os.path.join(pad, p), encoding="utf-8", errors="replace") as fh:
                regels.append(fh.read(200_000))
        except OSError:
            continue
    return "\n".join(regels)


def controleer(git: Git, pad: str) -> Optional[str]:
    """None als het veilig is om te committen, anders waarom niet."""
    paden = _paden(git, pad)
    verboden = [p for p in paden if VERBODEN_PAD.search(p) and not TOEGESTAAN_PAD.search(p)]
    if verboden:
        return "secret-looking files would be committed: " + ", ".join(verboden[:5])
    if lijkt_geheim(_toegevoegd(git, pad, paden)):
        return "an added line looks like an API key or private key"
    return None


def github_token(env: dict | None = None, run: Callable[..., subprocess.CompletedProcess] = subprocess.run) -> str:
    """Een GitHub-sleutel voor de PR, zonder dat Luka er een hoeft te zetten.

    Volgorde: GITHUB_TOKEN of GH_TOKEN; anders `gh auth token`; anders de login
    die git zelf gebruikt om te pushen (`git credential fill` voor github.com).
    Dat laatste is precies de sleutel waarmee de push al slaagde: een PR openen
    vraagt niets wat de push niet al mocht. Wordt nooit gelogd of teruggegeven.
    """
    env = dict(os.environ if env is None else env)
    token = (env.get("GITHUB_TOKEN") or env.get("GH_TOKEN") or "").strip()
    if token:
        return token
    stil = {**env, "GIT_TERMINAL_PROMPT": "0", "GH_PROMPT_DISABLED": "1"}
    try:
        p = run(["gh", "auth", "token", "--hostname", "github.com"], capture_output=True, text=True,
                timeout=10, env=stil)
        if p.returncode == 0 and (p.stdout or "").strip():
            return p.stdout.strip()
    except (OSError, subprocess.SubprocessError):
        pass
    try:
        p = run(["git", "credential", "fill"], input="protocol=https\nhost=github.com\n\n",
                capture_output=True, text=True, timeout=10, env=stil)
        if p.returncode == 0:
            for regel in (p.stdout or "").splitlines():
                if regel.startswith("password="):
                    return regel.split("=", 1)[1].strip()
    except (OSError, subprocess.SubprocessError):
        pass
    return ""


BESCHERMD = {"main", "master"}
TRADING_OS = "trading-os"
TRADING_OS_BASIS = "main"
TRADING_OS_REPO = "Ldezeeuw445/trading-os-app"
TRADING_OS_TAKEN = "docs/BOUWLIJST.md"
# Hardcoded naast de regels bovenaan BOUWLIJST.md: de lus mag dit niet "vergeten"
# als het bestand ontbreekt of de kop verandert.
TRADING_OS_GRENZEN = (
    "HARD LIMITS (enforced by the build loop, not optional): never commit directly on "
    "main or master; never deploy; never apply migrations; never place live orders; "
    "never call a broker or MetaAPI to execute. Work on the work branch. Open PRs into main."
)
CHECKBOX = re.compile(r"^\s*(?:[-*]|\d+[.)])\s+\[([ xX])\]\s+(.*)$")
TAAK_ID = re.compile(
    r"^(?:\*\*)?([A-Za-z][A-Za-z0-9._-]*|\d+(?:\.\d+)*[a-z]?)(?:\*\*)?\s*[:.—–-]?\s*(.*)$"
)


def _basis(git: Git, pad: str) -> str | None:
    """origin/<standaardbranch>, zoals de remote hem noemt."""
    kop = (git(pad, "symbolic-ref", "--short", "refs/remotes/origin/HEAD").stdout or "").strip()
    if kop:
        return kop
    for naam in ("origin/main", "origin/master"):
        if git(pad, "rev-parse", "--verify", "--quiet", naam).returncode == 0:
            return naam
    return None


def _korte_ref(ref: str) -> str:
    return (ref or "").rsplit("/", 1)[-1]


def archieven(git: Git, pad: str, branch: str, max_n: int = 2) -> list[str]:
    """Archieven van deze werkbranch op origin, nieuwste eerst (de naam draagt de tijd).

    29 okt: op axe-companion stond 11 dagen bouwwerk (gratis intel-bronnen,
    push-fixes, TOS-SEC-2) in axe-agent-archief-20261028-1113, en de lus begon
    daarna dezelfde drie taken opnieuw vanaf main. Wie het archief kent, port.
    """
    if not branch:
        return []
    p = git(pad, "ls-remote", "--heads", "origin", f"{branch}-archief-*", timeout=60)
    if p.returncode != 0:
        return []
    namen = {r.split("refs/heads/", 1)[1] for r in (p.stdout or "").splitlines() if "refs/heads/" in r}
    return sorted(namen, reverse=True)[:max_n]


def archief_aantal(git: Git, pad: str, branch: str) -> int:
    """Hoeveel archieven deze werkbranch op origin heeft. Gooit nooit.

    `archieven()` geeft met opzet maar de nieuwste paar terug — dat is wat de
    lus moet lezen. Voor de vraag "draait hij rond?" is juist het totaal nodig.
    """
    if not branch:
        return 0
    try:
        p = git(pad, "ls-remote", "--heads", "origin", f"{branch}-archief-*", timeout=60)
    except Exception:  # noqa: BLE001
        return 0
    if p.returncode != 0:
        return 0
    return len({r.split("refs/heads/", 1)[1] for r in (p.stdout or "").splitlines() if "refs/heads/" in r})


#: Vanaf hoeveel archieven we niet meer "port het maar over" zeggen.
#: Twee keer kan pech zijn. Drie keer is een patroon, en dan is porten het
#: verkeerde antwoord: dan moet eerst weg wat elke keer botst.
TREDMOLEN_DREMPEL = 3


def archief_prompt(namen: list[str], basis: str = "origin/main", aantal: int | None = None) -> str:
    """Wat de lus te horen krijgt over bewaard werk van zijn eigen branch.

    2 dec: op axe-companion stonden **dertien** archieven, van 28 okt tot 2 dec.
    Elke ronde bouwde echt werk, botste op de merge, werd gearchiveerd en begon
    opnieuw vanaf main; de ronde daarna haalde het uit het archief, bouwde
    verder, en botste weer. Vijf weken hetzelfde werk.

    Het botste altijd op hetzelfde: `package.json` hield 112 testpaden op één
    regel van 4320 tekens, dus elke tak die een test toevoegde raakte diezelfde
    regel als main. Dat is inmiddels weg (`scripts/run-tests.mjs` zoekt de tests
    op), maar de les blijft: vanaf drie archieven is "port het over" het
    verkeerde antwoord. Dan is porten het rondje in stand houden, en hoort er
    eerst uit wat elke keer botst.
    """
    if not namen:
        return ""
    lijst = ", ".join(namen)
    eerste = namen[0]
    kop = (
        f"Eerder werk van deze branch staat in {lijst} op origin: het liet zich niet meer mergen met "
        f"{basis}, dus het is bewaard en de branch begon opnieuw. Kijk daar eerst "
        f"(git fetch origin {eerste}; git log --oneline {basis}..origin/{eerste}; git show). Breng over "
        "wat nog ontbreekt en nog klopt met de huidige code, in plaats van het opnieuw te schrijven, "
        "en zeg in je verslag wat je uit het archief hebt overgenomen.\n"
    )
    if aantal is None or aantal < TREDMOLEN_DREMPEL:
        return kop
    return kop + (
        f"LET OP: deze branch is al {aantal} keer gearchiveerd en opnieuw begonnen. Dat is geen pech "
        "meer, dat is elke ronde hetzelfde conflict. Porten houdt dat rondje in stand. Zoek daarom "
        f"eerst UIT WAT er botst — `git merge {basis}` en kijk welke bestanden in conflict komen — en "
        "ruim die oorzaak op als eerste taak van deze ronde, vóór je iets anders bouwt. Is dat één "
        "regel of één bestand dat beide kanten altijd aanraken (een lijst, een gegenereerd bestand, "
        "een versienummer), maak dan dát samenvoegbaar in plaats van het conflict opnieuw op te "
        "lossen. Zeg in je verslag wat er botste en wat je eraan gedaan hebt. Kun je de oorzaak niet "
        "wegnemen, zeg dan expliciet dat de lus zich vastdraait en waarop, in plaats van nog een "
        "ronde te maken.\n"
    )


def ververs_werkbranch(git: Git, pad: str, branch: str, nu: datetime | None = None,
                       basis_naam: str | None = None, verboden: set[str] | None = None) -> dict:
    """Haal de basisbranch binnen voordat de lus verder bouwt. Gooit nooit.

    {"actie": "geen" | "gemerged" | "opnieuw", ...}; "opnieuw" noemt het archief.
    `basis_naam` (bijv. main) wint van origin/HEAD. Trading OS volgt nu main,
    net als Companion en AXON: mergen van de basis, draft-PR daarheen.
    """
    verboden = set() if verboden is None else set(verboden)
    nooit_werk = BESCHERMD | {TRADING_OS_BASIS} | verboden
    if basis_naam:
        nooit_werk.add(basis_naam)
    if not branch or branch in nooit_werk:
        return {"actie": "geen", "reden": "not a work branch"}
    if (git(pad, "status", "--porcelain").stdout or "").strip():
        return {"actie": "geen", "reden": "uncommitted changes in the checkout; left as is"}
    if basis_naam:
        if git(pad, "fetch", "--quiet", "origin", basis_naam, timeout=180).returncode != 0:
            return {"actie": "geen", "reden": f"fetch {basis_naam} failed"}
        basis = f"origin/{basis_naam}"
        if git(pad, "rev-parse", "--verify", "--quiet", basis).returncode != 0:
            return {"actie": "geen", "reden": f"missing {basis}"}
    else:
        if git(pad, "fetch", "--quiet", "origin", timeout=180).returncode != 0:
            return {"actie": "geen", "reden": "fetch failed"}
        basis = _basis(git, pad)
        if not basis:
            return {"actie": "geen", "reden": "no default branch on origin"}
    if _korte_ref(basis) in verboden:
        return {"actie": "geen", "reden": f"refusing to merge {_korte_ref(basis)}"}
    try:
        achter = int((git(pad, "rev-list", "--count", f"HEAD..{basis}").stdout or "0").strip() or 0)
    except ValueError:
        achter = 0
    if achter == 0:
        return {"actie": "geen", "achter": 0, "basis": basis}
    m = git(pad, "merge", "--no-edit", "-m", f"Merge {basis} into {branch} (AXE build loop)", basis, timeout=180)
    if m.returncode == 0:
        return {"actie": "gemerged", "achter": achter, "basis": basis}
    git(pad, "merge", "--abort")
    archief = f"{branch}-archief-{(nu or datetime.now(timezone.utc)).strftime('%Y%m%d-%H%M')}"
    git(pad, "branch", "-f", archief, "HEAD")
    if git(pad, "push", "--quiet", "origin", f"{archief}:refs/heads/{archief}", timeout=180).returncode != 0:
        return {"actie": "geen", "achter": achter,
                "reden": "base does not merge cleanly and the old branch could not be archived; nothing reset"}
    git(pad, "reset", "--hard", basis)
    weg = git(pad, "push", "--quiet", "--force-with-lease", "origin", f"{branch}:refs/heads/{branch}", timeout=180)
    return {"actie": "opnieuw", "achter": achter, "basis": basis, "archief": archief,
            **({} if weg.returncode == 0 else {"reden": "reset locally; the remote work branch was not updated"})}


# Waar elk product NU leeft. De naam op de whitelist van de Mac mini is een
# sleutel; de checkout erachter kan verouderd zijn. 28 okt: "axon-memory" wees
# naar een kloon van axon-memory-app, terwijl AXON sinds 17 okt in axon-memory
# wordt gebouwd. 21 bouwruns gingen zo naar een repo waar niemand meer kijkt.
# Trading OS: niet TRADING-AXE-OS / TRADING-OS — Ldezeeuw445/trading-os-app
# op main (niet meer de achterstallige snapshot-2026-10-17), taken uit docs/BOUWLIJST.md.
# Alleen wat hier staat wordt afgedwongen; een onbekende naam blijft zoals hij is.
# Waarde is "owner/repo" of {"repo", "basis", "taken"}.
CANON = {
    "axon-memory": {"repo": "Ldezeeuw445/axon-memory"},
    "axe-companion": {"repo": "Ldezeeuw445/AXE-COMPANION-OS-"},
    "axe-core": {"repo": "Ldezeeuw445/AXE-CORE-", "basis": "orchestrator"},
    "trading-os": {
        "repo": TRADING_OS_REPO,
        "basis": TRADING_OS_BASIS,
        "taken": TRADING_OS_TAKEN,
    },
}
WERKBRANCH = "axe-agent"


def canon_info(naam: str, canon: dict | None = None) -> dict:
    waarde = (CANON if canon is None else canon).get(naam)
    if isinstance(waarde, str) and waarde.strip():
        return {"repo": waarde.strip()}
    if isinstance(waarde, dict) and (waarde.get("repo") or "").strip():
        return waarde
    return {}


def basis_voor(naam: str, canon: dict | None = None) -> str | None:
    return canon_info(naam, canon).get("basis") or None


def verboden_basis(naam: str, canon: dict | None = None) -> set[str]:
    """Branches this app must never receive a PR. Empty for Companion, AXON and
    Trading OS (their base is main). Direct commits on main/master stay blocked
    by BESCHERMD in the work-branch helpers."""
    info = canon_info(naam, canon)
    return set(info.get("verboden") or ())


def zorg_voor_canon(git: Git, naam: str, pad: str | None, *, werk_map: str, overrides_pad: str,
                    canon: dict | None = None, url_voor: Callable[[str], str] | None = None) -> dict:
    """Wijst `naam` naar een checkout van de repo uit CANON? Zo niet: kloon hem in
    werk_map, zet de werkbranch, en laat de whitelist daarheen wijzen. Gooit nooit."""
    info = canon_info(naam, canon)
    doel = info.get("repo")
    if not doel:
        return {"actie": "geen"}
    huidig = _eigenaar_repo(git, pad) if pad else None
    # Alleen een GitHub-checkout van een ÁNDERE repo wordt omgezet. Geen origin of
    # geen GitHub (een test, een lokale map): niets doen, nooit gokken.
    if not huidig or huidig.lower() == doel.lower():
        return {"actie": "geen"}
    url_voor = url_voor or (lambda r: f"https://github.com/{r}.git")
    nieuw = os.path.join(werk_map, naam)
    basis_naam = info.get("basis")
    try:
        os.makedirs(werk_map, exist_ok=True)
        if not os.path.isdir(os.path.join(nieuw, ".git")):
            args = ["clone", "--quiet"]
            if basis_naam:
                args += ["--branch", basis_naam]
            args += [url_voor(doel), nieuw]
            if git(werk_map, *args, timeout=900).returncode != 0:
                return {"actie": "geen", "reden": f"could not clone {doel}"
                        + (f"@{basis_naam}" if basis_naam else "")}
        gezet = zorg_voor_werkbranch(git, nieuw, basis_naam=basis_naam)
        if gezet.get("reden") and gezet.get("actie") == "geen" and gezet.get("branch") != WERKBRANCH:
            if (git(nieuw, "rev-parse", "--abbrev-ref", "HEAD").stdout or "").strip() != WERKBRANCH:
                return {"actie": "geen", "reden": gezet.get("reden") or f"could not create {WERKBRANCH} in {doel}"}
        try:
            with open(overrides_pad) as fh:
                data = json.load(fh) or {}
        except (OSError, ValueError):
            data = {}
        data[naam] = nieuw
        tijdelijk = overrides_pad + ".tmp"
        with open(tijdelijk, "w") as fh:
            json.dump(data, fh, indent=2)
        os.replace(tijdelijk, overrides_pad)
    except OSError as e:
        return {"actie": "geen", "reden": f"{type(e).__name__}: {e}"[:200]}
    return {"actie": "overgezet", "van": huidig, "naar": doel, "pad": nieuw}


def _toplevel(git: Git, pad: str | None) -> str | None:
    if not pad:
        return None
    uit = git(pad, "rev-parse", "--show-toplevel")
    t = (uit.stdout or "").strip() if uit.returncode == 0 else ""
    return os.path.realpath(t) if t else None


def zorg_voor_eigen_worktree(git: Git, naam: str, pad: str | None, *, eigen_pad: str, werk_map: str,
                             overrides_pad: str, basis_naam: str | None) -> dict:
    """Werk nooit in de checkout waar AXE zelf uit draait.

    29 okt: de lus zette ~/AXE-CORE- op de Mac mini op axe-agent (checkout -B in
    zorg_voor_werkbranch). Daar draaien de app, de lokale API en axe-autosync
    uit, en die laatste slaat een checkout buiten orchestrator over, dus de Mac
    mini bleef sinds 28 okt op oude code. Nu krijgt de lus een eigen worktree in
    werk_map/<naam> op de werkbranch, en de whitelist wijst daarheen.

    Staat de hoofdcheckout schoon op de werkbranch zonder eigen commits, dan
    gaat hij eerst terug naar de basis: dat haalt een vastgelopen Mac los. Met
    open wijzigingen of eigen commits blijft hij staan, en dat staat in "reden".
    Gooit nooit.
    """
    eigen, top = _toplevel(git, eigen_pad), _toplevel(git, pad)
    if not eigen or not top or eigen != top or not basis_naam:
        return {"actie": "geen"}
    nieuw = os.path.join(werk_map, naam)
    try:
        if git(top, "fetch", "--quiet", "origin", basis_naam, timeout=180).returncode != 0:
            return {"actie": "geen", "reden": f"fetch {basis_naam} failed"}
        huidig = (git(top, "rev-parse", "--abbrev-ref", "HEAD").stdout or "").strip()
        terug = None
        if huidig == WERKBRANCH:
            open_ = (git(top, "status", "--porcelain", "--untracked-files=no").stdout or "").strip()
            eigen_commits = (git(top, "rev-list", "--count", f"origin/{basis_naam}..HEAD").stdout or "0").strip()
            if open_ or eigen_commits not in ("", "0"):
                return {"actie": "geen", "reden": f"{top} is on {WERKBRANCH} with "
                        + ("uncommitted changes" if open_ else f"{eigen_commits} own commit(s)") + "; left as is"}
            if git(top, "checkout", "-q", basis_naam).returncode != 0:
                return {"actie": "geen", "reden": f"could not put {top} back on {basis_naam}"}
            git(top, "merge", "-q", "--ff-only", f"origin/{basis_naam}")
            terug = basis_naam
        if not os.path.isdir(nieuw):
            os.makedirs(werk_map, exist_ok=True)
            if git(top, "worktree", "add", "-q", "-B", WERKBRANCH, nieuw, f"origin/{basis_naam}",
                   timeout=300).returncode != 0:
                return {"actie": "geen", "reden": f"could not add a worktree at {nieuw}",
                        **({"terug_op": terug} if terug else {})}
        try:
            with open(overrides_pad) as fh:
                data = json.load(fh) or {}
        except (OSError, ValueError):
            data = {}
        if data.get(naam) != nieuw:
            data[naam] = nieuw
            tijdelijk = overrides_pad + ".tmp"
            with open(tijdelijk, "w") as fh:
                json.dump(data, fh, indent=2)
            os.replace(tijdelijk, overrides_pad)
    except OSError as e:
        return {"actie": "geen", "reden": f"{type(e).__name__}: {e}"[:200]}
    return {"actie": "worktree", "pad": nieuw, **({"terug_op": terug} if terug else {})}


def zorg_voor_werkbranch(git: Git, pad: str, branch: str = WERKBRANCH,
                         basis_naam: str | None = None) -> dict:
    """Zet de checkout op de werkbranch, vanaf de basis. Nooit main.

    Staat hij al op de werkbranch, dan niets. Staat hij op main/master of op de
    basis zelf, dan checkout -B vanaf origin/<basis>. De werkbranch is nooit main.
    Gooit nooit.
    """
    huidig = (git(pad, "rev-parse", "--abbrev-ref", "HEAD").stdout or "").strip()
    if huidig == branch:
        return {"actie": "geen", "branch": branch}
    beschermd = set(BESCHERMD)
    if basis_naam:
        beschermd.add(basis_naam)
    if huidig not in beschermd and huidig not in ("HEAD", "", "DETACHED"):
        return {"actie": "geen", "branch": huidig, "reden": "already on a work branch"}
    if branch in BESCHERMD:
        return {"actie": "geen", "reden": f"refusing to use {branch} as a work branch"}
    if basis_naam:
        if git(pad, "fetch", "--quiet", "origin", basis_naam, timeout=180).returncode != 0:
            return {"actie": "geen", "reden": f"fetch {basis_naam} failed"}
        bron = f"origin/{basis_naam}"
        if git(pad, "rev-parse", "--verify", "--quiet", bron).returncode != 0:
            return {"actie": "geen", "reden": f"missing {bron}"}
    else:
        bron = f"origin/{branch}"
        if git(pad, "rev-parse", "--verify", "--quiet", bron).returncode != 0:
            bron = _basis(git, pad) or "origin/main"
    if git(pad, "checkout", "-q", "-B", branch, bron).returncode != 0:
        return {"actie": "geen", "reden": f"could not create {branch} from {bron}"}
    return {"actie": "gezet", "branch": branch, "van": huidig, "basis": bron}


def parse_bouwljist(tekst: str) -> dict:
    """Checklist of genummerde Queue, zonder de sectie 'Blocked on Luka' te bouwen."""
    regels_lijnen: list[str] = []
    taken: list[dict] = []
    gezien_check = False
    in_queue = False
    for regel in (tekst or "").splitlines():
        kop = re.match(r"^\s*#{1,6}\s+(.+?)\s*$", regel)
        if kop:
            naam = kop.group(1).strip().lower()
            if naam.startswith(("blocked", "blokk", "waiting", "wacht")):
                break
            in_queue = naam in ("queue", "taken", "bouwvolgorde", "ordered queue") or naam.startswith("queue ")
        m = CHECKBOX.match(regel)
        nummer = re.match(r"^\s*(\d+)[.)]\s+(.+)$", regel) if in_queue and not m else None
        if not m:
            if nummer:
                gezien_check = True
                rest = nummer.group(2).strip()
                done = bool(re.match(r"(?:\*\*)?(?:DONE|COMPLETED|KLAAR)\b", rest, re.I))
                taken.append({"id": nummer.group(1), "titel": rest, "done": done, "regel": rest})
                continue
            if not gezien_check:
                regels_lijnen.append(regel)
            continue
        gezien_check = True
        done = m.group(1).lower() == "x"
        rest = m.group(2).strip()
        id_m = TAAK_ID.match(rest)
        if id_m and id_m.group(1):
            tid, titel = id_m.group(1), (id_m.group(2) or rest).strip()
        else:
            tid, titel = rest[:40], rest
        taken.append({"id": tid, "titel": titel or rest, "done": done, "regel": rest})
    volgende = next((t for t in taken if not t["done"]), None)
    regels = "\n".join(regels_lijnen).strip()
    return {"regels": regels, "taken": taken, "volgende": volgende}


def volgende_bouwljist_in(pad: str, rel: str = TRADING_OS_TAKEN) -> dict:
    """Leest docs/BOUWLIJST.md in de checkout. Gooit nooit."""
    bestand = os.path.join(pad, rel)
    try:
        tekst = open(bestand, encoding="utf-8").read()
    except OSError as e:
        return {"ok": False, "reden": f"could not read {rel}: {type(e).__name__}"}
    parsed = parse_bouwljist(tekst)
    if not parsed["volgende"]:
        return {"ok": False, "reden": f"no open tasks in {rel}", **parsed}
    return {"ok": True, **parsed}


def trading_os_prompt(bouwljist: dict | None) -> str:
    """Opdracht voor één Trading OS-bouwrun: canon-repo, basis main, BOUWLIJST, grenzen."""
    delen = [
        f"Repo: {TRADING_OS_REPO} (not TRADING-AXE-OS / TRADING-OS).",
        f"Base branch: {TRADING_OS_BASIS}. Pull it before you start. Open the PR into that "
        "branch. Never commit directly on main or master.",
        TRADING_OS_GRENZEN,
    ]
    if bouwljist and bouwljist.get("regels"):
        delen.append("Rules from the top of docs/BOUWLIJST.md — follow them:\n"
                     + str(bouwljist["regels"])[:2500])
    volg = (bouwljist or {}).get("volgende") if bouwljist else None
    if volg:
        delen.append(
            f"This run's task is the first undone item in {TRADING_OS_TAKEN}, in order: {volg['id']}.\n"
            f"{volg.get('titel') or volg.get('regel') or ''}\n"
            "Skip everything already marked done ([x] or DONE). Implement only this item.\n"
            f"Start your report with the task id {volg['id']}."
        )
    else:
        reden = (bouwljist or {}).get("reden") or f"no open item in {TRADING_OS_TAKEN}"
        delen.append(f"Do not invent work. {reden}")
    return "\n\n".join(delen)


def _norm_lint_bestand(pad: str) -> str:
    pad = (pad or "").strip().replace("\\", "/")
    i = pad.find("/src/")
    if i >= 0:
        return pad[i + 1 :]
    if pad.startswith("src/"):
        return pad
    return pad.lstrip("./")


def _norm_lint_bericht(msg: str) -> str:
    # react-hooks plakt een code-frame met het absolute pad; dat verschilt per machine.
    return str(msg or "").split("\n", 1)[0].strip()


def _lint_vinger(v: dict) -> tuple[str, str, str]:
    return (_norm_lint_bestand(str(v.get("file") or "")), str(v.get("rule") or ""),
            _norm_lint_bericht(str(v.get("message") or "")))


def vondst_regel(v: dict) -> str:
    """Eén regel die Home en een Fix-knop kunnen tonen: bestand:regel  severity  rule  message."""
    plek = _norm_lint_bestand(str(v.get("file") or "?"))
    if v.get("line"):
        plek += f":{v['line']}"
        if v.get("column"):
            plek += f":{v['column']}"
    return (f"{plek}  {v.get('severity') or 'error'}  {v.get('rule') or '?'}  "
            f"{_norm_lint_bericht(str(v.get('message') or ''))}")


def _vondsten_uit_eslint_json(data) -> list[dict]:
    uit: list[dict] = []
    if not isinstance(data, list):
        return uit
    for f in data:
        if not isinstance(f, dict):
            continue
        pad = _norm_lint_bestand(str(f.get("filePath") or ""))
        for m in f.get("messages") or []:
            if not isinstance(m, dict):
                continue
            uit.append({
                "file": pad,
                "line": m.get("line"),
                "column": m.get("column"),
                "severity": "warning" if m.get("severity") == 1 else "error",
                "rule": m.get("ruleId") or "eslint",
                "message": _norm_lint_bericht(str(m.get("message") or "")),
            })
    return uit


def lint_vondsten_uit(tekst: str) -> list[dict]:
    """Stylish, unix, eslint-gate of eslint-JSON — de eerste echte file+rule-regels."""
    if not tekst:
        return []
    s = tekst.strip()
    i, j = s.find("["), s.rfind("]")
    if i >= 0 and j > i:
        try:
            uit = _vondsten_uit_eslint_json(json.loads(s[i:j + 1]))
            if uit:
                return uit
        except ValueError:
            pass
    uit: list[dict] = []
    bestand = ""
    for regel in tekst.splitlines():
        unix = _LINT_UNIX.match(regel)
        if unix:
            uit.append({
                "file": _norm_lint_bestand(unix.group("file")),
                "line": int(unix.group("line")), "column": int(unix.group("col")),
                "severity": "error", "rule": unix.group("rule"),
                "message": _norm_lint_bericht(unix.group("msg")),
            })
            continue
        gate = _LINT_GATE.match(regel)
        if gate:
            uit.append({
                "file": _norm_lint_bestand(gate.group("file")),
                "line": int(gate.group("line")), "column": int(gate.group("col")),
                "severity": gate.group("sev"), "rule": gate.group("rule"),
                "message": _norm_lint_bericht(gate.group("msg")),
            })
            continue
        stylish = _LINT_STYLISH.match(regel)
        if stylish and bestand:
            uit.append({
                "file": bestand,
                "line": int(stylish.group("line")), "column": int(stylish.group("col")),
                "severity": stylish.group("sev"), "rule": stylish.group("rule"),
                "message": _norm_lint_bericht(stylish.group("msg")),
            })
            continue
        kop = _LINT_KOP.search(regel)
        if kop and not regel[:1].isspace():
            bestand = _norm_lint_bestand(kop.group("file"))
    return uit


def lees_lint_basis(root) -> Optional[dict[tuple[str, str, str], int]]:
    """None = geen bestand. Lege findings = we claimen nul schuld. Gooit bij kapotte JSON."""
    from pathlib import Path
    pad = Path(root) / LINT_BASIS
    if not pad.is_file():
        return None
    data = json.loads(pad.read_text(encoding="utf-8"))
    tel: dict[tuple[str, str, str], int] = {}
    for f in data.get("findings") or []:
        k = (_norm_lint_bestand(str(f.get("file") or "")), str(f.get("rule") or ""),
             _norm_lint_bericht(str(f.get("message") or "")))
        tel[k] = tel.get(k, 0) + int(f.get("count") or 1)
    return tel


def nieuwe_lint_vondsten(huidig: list[dict], basis: dict[tuple[str, str, str], int]) -> list[dict]:
    rest = dict(basis)
    nieuw: list[dict] = []
    for v in huidig:
        k = _lint_vinger(v)
        n = rest.get(k, 0)
        if n > 0:
            rest[k] = n - 1
        else:
            nieuw.append(v)
    return nieuw


def beoordeel_lint(returncode: int, log: str, root) -> dict:
    """Exit 0 is groen. Exit ≠ 0 faalt alleen op vondsten die de basis niet dekt.

    Geen baseline, geen parseerbare vondsten, of een kapotte baseline: niet stil
    groen. Dat is het pad terug: de poort blijft aan, de backlog staat in
    eslint-baseline.json, en die krimpt met npm run lint:baseline.
    """
    vondsten = lint_vondsten_uit(log)
    regels = [vondst_regel(v) for v in vondsten]
    if returncode == 0:
        return {"passed": True, "findings": regels[:LINT_REGELS_MAX], "nieuw": []}
    if not vondsten:
        return {"passed": False, "findings": [], "nieuw": [],
                "reason_extra": (log or "")[-1500:]}
    try:
        basis = lees_lint_basis(root)
    except (OSError, ValueError) as e:
        return {"passed": False, "findings": regels[:LINT_REGELS_MAX], "nieuw": vondsten,
                "reason_extra": f"could not read {LINT_BASIS}: {type(e).__name__}"}
    if basis is None:
        return {"passed": False, "findings": regels[:LINT_REGELS_MAX], "nieuw": vondsten}
    nieuw = nieuwe_lint_vondsten(vondsten, basis)
    if not nieuw:
        return {"passed": True, "findings": [], "nieuw": [], "known": len(vondsten),
                "detail": f"lint: {len(vondsten)} known findings, 0 new vs {LINT_BASIS}"}
    return {"passed": False, "findings": [vondst_regel(v) for v in nieuw][:LINT_REGELS_MAX],
            "nieuw": nieuw, "known": max(0, len(vondsten) - len(nieuw))}


def lint_reden(oordeel: dict) -> str:
    nieuw = oordeel.get("nieuw") or []
    bekend = int(oordeel.get("known") or 0)
    kop = f"Project check failed: lint ({len(nieuw)} new"
    if bekend:
        kop += f", {bekend} known"
    kop += ")"
    delen = [kop]
    regels = oordeel.get("findings") or []
    if regels:
        delen.append("\n".join(regels))
        if len(nieuw) > len(regels):
            delen.append(f"+{len(nieuw) - len(regels)} more")
    extra = oordeel.get("reason_extra") or ""
    if extra and not regels:
        delen.append(extra[-800:])
    delen.append(
        "Fix the new findings. After a real cleanup, shrink the committed "
        f"{LINT_BASIS} with npm run lint:baseline. Do not grow it to hide new errors."
    )
    return "\n".join(delen)


def taak_fout_veld(fout: str, bewijs: Optional[dict] = None) -> dict:
    """error-object voor core_tasks: korte reden plus de eerste lintregels."""
    uit: dict = {"message": (fout or "")[:2500]}
    v = (bewijs or {}).get("verification") or {}
    findings = list(v.get("lint_findings") or [])
    if not findings:
        for c in v.get("checks") or []:
            if c.get("name") == "lint" and c.get("findings"):
                findings = list(c["findings"])
                break
    if findings:
        uit["findings"] = findings[:LINT_REGELS_MAX]
        uit["detail"] = "\n".join(findings[:LINT_REGELS_MAX])[:1500]
    return uit


def _draai_controle(cmd: list[str], *, timeout: float, **kw):
    """Stop bij timeout ook de test/build-kindprocessen, niet alleen npm."""
    with subprocess.Popen(cmd, start_new_session=True, **kw) as proc:
        try:
            proc.wait(timeout=timeout)
        except subprocess.TimeoutExpired:
            try:
                os.killpg(proc.pid, signal.SIGKILL)
            except ProcessLookupError:
                pass
            proc.wait()
            raise
        return subprocess.CompletedProcess(cmd, proc.returncode)


def verifieer_bouw(pad: str, *, run: Callable = _draai_controle,
                   zoek: Callable = shutil.which, budget_s: int = 1200) -> dict:
    """De host draait repo-controles zelf; een CLI-verslag is nooit testbewijs.

    Alleen vaste npm-scriptnamen, zonder shell of nieuwe CLI-rechten. Een
    ontbrekende dependency krijgt één lockfile-installatie zonder lifecycle-
    scripts. Uitvoer blijft lokaal: geen sleutels of testdata in meldingen.
    """
    from pathlib import Path
    root = Path(pad)
    if not (root / "package.json").is_file():
        hq = root / "AXE-CORE-ORCHESTRATOR-content/AXE-CORE-HEADQUARTERS"
        if (hq / "package.json").is_file():
            root = hq
    try:
        package = json.loads((root / "package.json").read_text(encoding="utf-8"))
        scripts = package.get("scripts") or {}
    except (OSError, ValueError, AttributeError):
        return {"passed": False, "reason": "No readable package.json; configure project checks first", "checks": []}
    npm = zoek("npm")
    if not npm:
        return {"passed": False, "reason": "npm is unavailable on this worker", "checks": []}
    namen = [n for n in ("typecheck", "lint") if scripts.get(n)]
    test = next((n for n in ("test", "test:unit", "test:naming") if scripts.get(n)), None)
    if test:
        namen.append(test)
    if scripts.get("build"):
        namen.append("build")
    if not namen:
        return {"passed": False, "reason": "No project checks configured", "checks": []}
    checks: list[dict] = []
    deadline = time.monotonic() + budget_s

    def _lees_log(logbestand, *, alles: bool) -> str:
        from geheimen import verberg_geheimen
        logbestand.seek(0, os.SEEK_END)
        grootte = logbestand.tell()
        if alles:
            logbestand.seek(0)
            ruw = logbestand.read(LINT_LOG_MAX)
        else:
            logbestand.seek(max(0, grootte - 4000))
            ruw = logbestand.read()
        return verberg_geheimen(ruw.decode("utf-8", "replace"))

    def uitvoeren(naam: str, args: list[str]) -> bool:
        try:
            # Geen onbeperkte capture_output: een testlus kan veel uitvoer maken.
            with tempfile.TemporaryFile() as logbestand:
                p = run([npm, *args], cwd=str(root), stdin=subprocess.DEVNULL,
                        stdout=logbestand, stderr=subprocess.STDOUT,
                        env={**os.environ, "CI": "true"},
                        timeout=max(1, deadline - time.monotonic()))
                lint = naam == "lint"
                detail = ""
                if p.returncode or lint:
                    detail = _lees_log(logbestand, alles=lint)
                    if not lint:
                        detail = detail[-2000:]
            if lint:
                oordeel = beoordeel_lint(p.returncode, detail, root)
                check: dict = {"name": naam, "command": ["npm", *args],
                               "exit_code": p.returncode, "passed": oordeel["passed"]}
                if oordeel.get("findings"):
                    check["findings"] = oordeel["findings"]
                if oordeel.get("detail"):
                    check["detail"] = oordeel["detail"]
                elif not oordeel["passed"] and detail:
                    check["detail"] = "\n".join(oordeel["findings"]) if oordeel.get("findings") else detail[-2000:]
                if not oordeel["passed"]:
                    check["reason"] = lint_reden(oordeel)
                checks.append(check)
                return oordeel["passed"]
            checks.append({"name": naam, "command": ["npm", *args],
                           "exit_code": p.returncode, "passed": p.returncode == 0,
                           **({"detail": detail} if detail else {})})
            return p.returncode == 0
        except (OSError, subprocess.TimeoutExpired):
            checks.append({"name": naam, "passed": False, "reason": "command unavailable or timed out"})
            return False

    if not (root / "node_modules").is_dir():
        if not (root / "package-lock.json").is_file():
            return {"passed": False, "reason": "Dependencies missing and no npm lockfile; setup required", "checks": []}
        if not uitvoeren("dependencies", ["ci", "--ignore-scripts", "--no-audit", "--no-fund"]):
            return {"passed": False, "reason": "Dependency setup failed", "checks": checks}
    for naam in namen:
        args = ["run", naam]
        if naam == test and re.search(r"\bvitest\b", scripts[naam]) and not re.search(r"\bvitest\s+run\b", scripts[naam]):
            args += ["--", "--run"]
        if not uitvoeren(naam, args):
            laatste = checks[-1] if checks else {}
            reden = laatste.get("reason") or f"Project check failed: {naam}"
            uit = {"passed": False, "reason": reden, "checks": checks}
            if laatste.get("findings"):
                uit["lint_findings"] = laatste["findings"]
            return uit
    return {"passed": True, "checks": checks, "reason": "Project checks passed; deployment not measured"}


def _eigenaar_repo(git: Git, pad: str) -> Optional[str]:
    url = (git(pad, "remote", "get-url", "origin").stdout or "").strip()
    m = re.search(r"github\.com[:/]([^/]+/[^/]+?)(\.git)?$", url)
    return m.group(1) if m else None


def zorg_voor_pr(http: httpx.Client, token: str, eigenaar_repo: str, branch: str,
                 titel: str, tekst: str, basis: str | None = None,
                 verboden: set[str] | None = None) -> dict:
    """Bestaande open PR van deze branch, of een nieuwe draft-PR naar de basisbranch."""
    kop = {"Authorization": f"Bearer {token}", "Accept": "application/vnd.github+json"}
    api = f"https://api.github.com/repos/{eigenaar_repo}"
    eigenaar = eigenaar_repo.split("/", 1)[0]
    r = http.get(f"{api}/pulls", headers=kop, params={"head": f"{eigenaar}:{branch}", "state": "open"})
    r.raise_for_status()
    if r.json():
        return {"pr": r.json()[0]["html_url"], "nieuw": False}
    verboden = set() if verboden is None else set(verboden)
    if not basis:
        info = http.get(api)
        info.raise_for_status()
        basis = info.json()["default_branch"]
    if not basis or basis in verboden:
        return {"pr": None, "reden_geen_pr": f"refusing PR into protected branch {basis or '(none)'}"}
    r = http.post(f"{api}/pulls", headers=kop, json={
        "title": titel, "head": branch, "base": basis, "body": tekst, "draft": True})
    r.raise_for_status()
    return {"pr": r.json()["html_url"], "nieuw": True, "basis": basis}


PR_TEKST = (
    "Work from the AXE Core build loop (planner on the Mac mini). Each commit is one run: "
    "the task and the agent's report are in the commit message.\n\n"
    "Draft on purpose: nothing here is merged or deployed by the loop. Review, then merge "
    "or close. Stop the pushes with AXE_BOUW_PUSH=0 on the Mac mini."
)


def publiceer(repo: str, titel: str, verslag: str, taak_id: str, *, git: Git,
              commit_en_push: Callable[..., dict], repo_pad: Callable[[str], tuple],
              token: str = "", http: Optional[httpx.Client] = None) -> dict:
    """Leg vast, push, en zorg voor een draft-PR. Gooit nooit; het antwoord zegt wat er gebeurde."""
    pad, branch, fout = repo_pad(repo)
    if fout:
        return {"gepusht": False, "reden": fout}
    try:
        weigering = controleer(git, pad)
    except Exception as e:  # noqa: BLE001
        return {"gepusht": False, "reden": f"could not inspect the changes: {type(e).__name__}"}
    if weigering:
        return {"gepusht": False, "geblokkeerd": True, "reden": weigering}
    bericht = f"{titel}\n\n{(verslag or '').strip()[:3000]}\n\nAXE build loop, task {taak_id}"
    uit = commit_en_push(repo, bericht)
    if uit.get("status") != "ok":
        return {"gepusht": bool(uit.get("gepusht")), "gecommit": bool(uit.get("gecommit")),
                "sha": uit.get("sha"), "reden": uit.get("error")}
    resultaat = {"gepusht": True, "branch": branch, "sha": uit.get("sha")}
    eigenaar_repo = _eigenaar_repo(git, pad)
    if not token or not eigenaar_repo:
        resultaat["pr"] = None
        resultaat["reden_geen_pr"] = "no GITHUB_TOKEN on this host" if not token else "origin is not a GitHub repo"
        return resultaat
    eigen = http is None
    http = http or httpx.Client(timeout=20)
    try:
        resultaat.update(zorg_voor_pr(
            http, token, eigenaar_repo, branch, f"AXE build loop: {repo} ({branch})", PR_TEKST,
            basis=basis_voor(repo), verboden=verboden_basis(repo)))
    except (httpx.HTTPError, KeyError, ValueError) as e:
        resultaat["pr"] = None
        resultaat["reden_geen_pr"] = f"GitHub: {type(e).__name__}"
    finally:
        if eigen:
            http.close()
    return resultaat
