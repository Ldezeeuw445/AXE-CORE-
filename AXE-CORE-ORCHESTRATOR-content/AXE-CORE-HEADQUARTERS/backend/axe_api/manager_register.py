"""Register van voorgestelde managers naast de zes canonieke.

Luka, 3 dec 2026: elk terrein krijgt een volwaardige manager, niet een capability.
Dit bestand is bewust LOS van manager_identiteit.py. CANONIEKE_MANAGERS blijft
de enige lijst die dax_wacht, de UI en de managerlus gebruiken; een manager
wordt pas canoniek als hij een computer, een vaste routine in dax_wacht.ROUTINES,
een agent_workspace en een test heeft (zie SKELET). Tot dan staat hij hier als
'spec' en verandert er niets aan wat live draait.

Wat hier NIET staat: geen toestemming voor geld of buitenwereld. Niveau L3
(mandaat) bestaat nog niet; zie ADR-2026-12-03-manager-register.md.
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


@dataclass(frozen=True)
class Voorgesteld:
    id: str
    naam: str
    terrein: str
    raakt: str = "intern"
    computer: str | None = None
    stage: str = "spec"


VOORGESTELD: Final[tuple[Voorgesteld, ...]] = (
    Voorgesteld("cronmgr", "Cron Manager", "Alle schema's en vaste rondes"),
    Voorgesteld("taskmgr", "Task Manager", "Taken in gewone taal routeren naar de juiste manager en buildlist"),
    Voorgesteld("memorymgr", "Memory Manager", "Geheugen binnen AXE CORE, los van AXON Memory"),
    Voorgesteld("financemgr", "Finance Manager", "Kosten, abonnementen en credits", raakt="geld"),
    Voorgesteld("browsermgr", "Browser Manager", "Internettoegang binnen autorisaties; beheert de gedeelde computer",
                raakt="buitenwereld", computer=GEDEELDE_COMPUTERS["browser"]),
    Voorgesteld("appmgr", "App Manager", "Alle apps: status, uitrol, gezondheid"),
    Voorgesteld("marketingmgr", "Marketing/Social Media Manager", "Promotie en social media", raakt="buitenwereld"),
    Voorgesteld("algomgr", "AXE ALGO Manager", "Algo-strategieen, backtests, paper trading", raakt="geld"),
    Voorgesteld("intelmgr", "AXE INTEL Manager", "Signalen en intel per gebruiker"),
    Voorgesteld("developermgr", "AXE Developer Manager", "Code-editor, later eigen app", raakt="buitenwereld"),
    Voorgesteld("thinktankmgr", "ThinkTank Manager", "Continu ideeen ontwikkelen"),
    Voorgesteld("supportmgr", "Support Manager", "Gebruikersondersteuning (voorstel)", raakt="buitenwereld"),
    Voorgesteld("legalmgr", "Legal Manager", "Juridisch en compliance (voorstel)", raakt="buitenwereld"),
    Voorgesteld("securitymgr", "Security Manager", "Beveiliging en geheimen (voorstel)"),
)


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
    return uit


def geld_managers() -> tuple[str, ...]:
    return tuple(v.id for v in VOORGESTELD if v.raakt == "geld")
