"""Register van voorgestelde managers naast de canonieke (zeven sinds 3 dec).

Luka, 3 dec 2026: elk terrein krijgt een volwaardige always-on manager.

## Product-agent of manager

Een PRODUCT-AGENT is wat een gebruiker in een app krijgt: AXE Companion, AXE INTEL
en AXE ALGO. Een MANAGER is de always-on DAX-bot in AXE CORE die zo'n app en zijn
product-agent gezond houdt, verbetert en nieuwe dingen laat leren. Dat zijn twee
verschillende dingen en ze krijgen verschillende id's (companion en companionmgr,
intel en intelmgr, algo en algomgr). PRODUCT_AGENTS legt de koppeling vast.

## Bestaande id's hergebruiken

Eén ding, één plek, één naam. Waar agent_workspace al een agent heeft (cron, task,
memory, finance, apps) gebruikt dit register dat id; er komt geen cronmgr naast.
`werkplek=True` betekent: die werkplek bestaat al, er ontbreken alleen computer,
routine en test. De test controleert dit tegen AGENT_WORKSPACES.

## Los van CANONIEKE_MANAGERS

Dit bestand verandert niets aan wat live draait. Een manager wordt pas canoniek
als hij het volledige skelet heeft (zie ADR-2026-12-03-manager-register.md).
Geld en buitenwereld blijven per actie een ok vragen; mandaten (L3) bestaan nog niet.
"""
from __future__ import annotations

from dataclasses import dataclass
from typing import Final

from manager_identiteit import (
    ALIAS_NAAR_CANONIEK, CANONIEKE_MANAGERS, GEDEELDE_COMPUTERS,
)

STAGES: Final[tuple[str, ...]] = ("spec", "skelet", "draait", "getest", "bewezen")
SKELET: Final[tuple[str, ...]] = (
    "identiteit", "computer", "hartslag", "buildlist", "handoffs",
    "geheugen", "gesprek", "toestemming", "gezondheid",
)
RAAKT: Final[tuple[str, ...]] = ("intern", "buitenwereld", "geld")

# De drie agents die een gebruiker bij de app krijgt, en de manager in AXE CORE die ze beheert.
PRODUCT_AGENTS: Final[dict[str, str]] = {
    "AXE Companion": "companionmgr",
    "AXE INTEL": "intelmgr",
    "AXE ALGO": "algomgr",
}


@dataclass(frozen=True)
class Voorgesteld:
    id: str
    naam: str
    terrein: str
    raakt: str = "intern"
    computer: str | None = None
    stage: str = "spec"
    werkplek: bool = False  # staat de agent al in agent_workspace.AGENT_WORKSPACES?


VOORGESTELD: Final[tuple[Voorgesteld, ...]] = (
    # Bestaande agents: werkplek en brief zijn er al, computer/routine/test niet.
    Voorgesteld("cron", "Cron Manager", "Alle schema's en vaste rondes", werkplek=True),
    Voorgesteld("task", "Task Manager", "Taken in gewone taal routeren naar de juiste manager en buildlist", werkplek=True),
    Voorgesteld("memory", "Memory Manager", "Geheugen binnen AXE CORE, los van AXON Memory", werkplek=True),
    Voorgesteld("finance", "Finance Manager", "Kosten, abonnementen en credits", raakt="geld", werkplek=True),
    Voorgesteld("apps", "App Manager", "Alle apps: status, uitrol, gezondheid", werkplek=True),
    # Nieuw id. algomgr beheert de product-agent AXE ALGO. intelmgr (AXE INTEL) is sinds
    # 3 dec canoniek (manager_identiteit) en staat daarom niet meer in dit register.
    Voorgesteld("algomgr", "AXE ALGO Manager", "AXE ALGO: strategieen, backtests, paper trading", raakt="geld"),
    Voorgesteld("browsermgr", "Browser Manager", "Internettoegang binnen autorisaties; beheert de gedeelde computer",
                raakt="buitenwereld", computer=GEDEELDE_COMPUTERS["browser"]),
    Voorgesteld("marketingmgr", "Marketing/Social Media Manager", "Promotie en social media", raakt="buitenwereld"),
    Voorgesteld("developermgr", "AXE Developer Manager", "Code-editor, later eigen app", raakt="buitenwereld"),
    Voorgesteld("thinktankmgr", "ThinkTank Manager", "Continu ideeen ontwikkelen"),
    Voorgesteld("supportmgr", "Support Manager", "Gebruikersondersteuning (voorstel)", raakt="buitenwereld"),
    Voorgesteld("legalmgr", "Legal Manager", "Juridisch en compliance (voorstel)", raakt="buitenwereld"),
    Voorgesteld("securitymgr", "Security Manager", "Beveiliging en geheimen (voorstel)"),
)


@dataclass(frozen=True)
class Gepromoveerd:
    """Een manager die via dit register canoniek werd, met waar hij nu staat en waarom."""
    id: str
    stage: str
    computer: str
    bewijs: str


# Managers die het register verlieten omdat ze canoniek werden. Hun stage loopt
# hier door; de zes managers van vóór het register (27 nov) staan hier niet in.
GEPROMOVEERD: Final[tuple[Gepromoveerd, ...]] = (
    # 4 dec (Luka): "zet intelmgr in het register op getest".
    Gepromoveerd(
        "intelmgr", "getest", "dax-intel-01",
        "3 dec: commit 30a0cad5 (PR 366), vereiste pytest-set 79 passed; migratie 20261203063823 "
        "intelmgr_dax toegepast. 4 dec gemeten: dax-intel-01 draait 26 uur, hartslag 08:15 UTC, "
        "routine intel-watch zonder blokkades, missie 'App watch (AXE INTEL Manager)' op monitoring.",
    ),
)


def stage_van(agent: str) -> str | None:
    """Stage van een voorgestelde of via het register gepromoveerde manager; None als onbekend."""
    for r in (*VOORGESTELD, *GEPROMOVEERD):
        if r.id == agent:
            return r.stage
    return None


def fouten() -> list[str]:
    """Lege lijst = het register klopt met manager_identiteit."""
    uit: list[str] = []
    ids = [v.id for v in VOORGESTELD]
    for dubbel in {i for i in ids if ids.count(i) > 1}:
        uit.append(f"{dubbel}: dubbele id")
    for v in VOORGESTELD:
        if v.id in CANONIEKE_MANAGERS:
            uit.append(f"{v.id}: staat al in CANONIEKE_MANAGERS")
        if v.id in ALIAS_NAAR_CANONIEK:
            uit.append(f"{v.id}: is een alias van {ALIAS_NAAR_CANONIEK[v.id]}")
        if v.stage not in STAGES:
            uit.append(f"{v.id}: onbekende stage {v.stage}")
        if v.raakt not in RAAKT:
            uit.append(f"{v.id}: onbekende waarde raakt={v.raakt}")
        if v.stage != "spec" and not v.computer:
            uit.append(f"{v.id}: stage {v.stage} zonder computer")
    import agent_workspace as aw
    for g in GEPROMOVEERD:
        if g.id not in CANONIEKE_MANAGERS:
            uit.append(f"{g.id}: gepromoveerd maar niet canoniek")
        if g.id in ids:
            uit.append(f"{g.id}: staat zowel voorgesteld als gepromoveerd")
        if g.stage not in STAGES or g.stage in ("spec", "skelet"):
            uit.append(f"{g.id}: stage {g.stage} past niet bij een canonieke manager")
        if aw.dax_voor(aw.laad_workspace(g.id)) != g.computer:
            uit.append(f"{g.id}: computer {g.computer} klopt niet met agent_workspace")
        if not g.bewijs.strip():
            uit.append(f"{g.id}: stage {g.stage} zonder bewijs")
    bekend = set(ids) | set(CANONIEKE_MANAGERS)
    for product, mgr in PRODUCT_AGENTS.items():
        if mgr not in bekend:
            uit.append(f"{product}: manager {mgr} staat nergens in de lijsten")
    return uit


def geld_managers() -> tuple[str, ...]:
    return tuple(v.id for v in VOORGESTELD if v.raakt == "geld")
