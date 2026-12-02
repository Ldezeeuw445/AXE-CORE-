"""Feiten en stem uit brain/*.md. Niets verzinnen; FILL IN telt niet.

Zelfde never-lijst en [needs fact]-blanco als de TS-laag. De inhoudspoort
blijft engine_rules.autosend_block_reason; never_phrases gaat daar naartoe.
"""
from __future__ import annotations

import os
import re
from dataclasses import dataclass, field
from pathlib import Path
from typing import Iterable, Optional

LEEG_FEIT = "[needs fact]"
VUL_IN = "[FILL IN]"
_BRON = re.compile(r"\(source:\s*([^)]+)\)", re.I)
_PRIJS = re.compile(
    r"(?:\$|€|£|usd|eur|gbp)\s*[\d,.]+|[\d,.]+\s*(?:usd|eur|gbp|us\$|mt|/\s*mt|per\s*mt)",
    re.I,
)
_CITAAT = re.compile(r"[“\"]([^”\"]+)[”\"]")
_ENFORCED = re.compile(r"\s*\(enforced:[^)]+\)\s*$", re.I)


@dataclass
class Feit:
    veld: str
    waarde: str
    bron: str


@dataclass
class FeitenStand:
    feiten: list[Feit] = field(default_factory=list)
    nooit: list[str] = field(default_factory=list)


def _kandidaten() -> list[Path]:
    uit: list[Path] = []
    env = (os.environ.get("AXE_BRAIN_DIR") or "").strip()
    if env:
        uit.append(Path(env))
    hier = Path(__file__).resolve()
    for p in hier.parents:
        uit.append(p / "brain")
    return uit


def _lees(naam: str) -> str:
    for d in _kandidaten():
        pad = d / naam
        try:
            if pad.is_file():
                return pad.read_text(encoding="utf-8")
        except OSError:
            continue
    return ""


def is_lege_plek(regel: str) -> bool:
    t = (regel or "").strip()
    if not t:
        return True
    if re.match(r"^nothing (confirmed|given) yet\.?$", t, re.I):
        return True
    return VUL_IN in t


def _koppen(tekst: str) -> list[tuple[str, str]]:
    delen = re.split(r"^## ", tekst, flags=re.M)[1:]
    uit = []
    for blok in delen:
        nl = blok.find("\n")
        kop = blok if nl < 0 else blok[:nl]
        lijf = "" if nl < 0 else blok[nl + 1:]
        uit.append((kop.strip(), lijf))
    return uit


def _kogels(lijf: str) -> list[str]:
    return [r[2:].strip() for r in lijf.splitlines() if r.strip().startswith("- ")]


def lees_feiten(tekst: str) -> FeitenStand:
    feiten: list[Feit] = []
    nooit: list[str] = []
    for kop, lijf in _koppen(tekst):
        if re.search(r"what we never claim", kop, re.I):
            for r in _kogels(lijf):
                if is_lege_plek(r):
                    continue
                nooit.append(_ENFORCED.sub("", r).strip())
            continue
        if re.match(r"^history$", kop, re.I):
            continue
        for r in _kogels(lijf):
            if is_lege_plek(r):
                continue
            m = _BRON.search(r)
            if not m:
                continue
            feiten.append(Feit(veld=kop, waarde=_BRON.sub("", r).strip(), bron=m.group(1).strip()))
    return FeitenStand(feiten=feiten, nooit=nooit)


def lees_stem_nooit(tekst: str) -> list[str]:
    nooit: list[str] = []
    for kop, lijf in _koppen(tekst):
        if not re.search(r"never", kop, re.I):
            continue
        for r in _kogels(lijf):
            if is_lege_plek(r):
                continue
            q = _CITAAT.search(r)
            zin = q.group(1).strip() if q else _ENFORCED.sub("", r).strip()
            if zin and not is_lege_plek(zin) and not re.match(r"^opens with:|^signs off with:", zin, re.I):
                nooit.append(zin)
    return nooit


def bekende_waarden(stand: FeitenStand, extra: Iterable[str] = ()) -> list[str]:
    uit: list[str] = []
    for f in stand.feiten:
        uit.extend(m.group(0).replace(" ", " ").strip().lower() for m in _PRIJS.finditer(f.waarde))
        uit.append(f.waarde.lower())
    for e in extra:
        s = (e or "").strip()
        if s:
            uit.append(re.sub(r"\s+", " ", s).lower())
    return uit


def blanco_niet_bevestigd(tekst: str, stand: FeitenStand, extra: Iterable[str] = ()) -> str:
    bekend = bekende_waarden(stand, extra)

    def vervang(m: re.Match[str]) -> str:
        sleutel = re.sub(r"\s+", " ", m.group(0)).strip().lower()
        if any(sleutel in b or b in sleutel for b in bekend if b):
            return m.group(0)
        return LEEG_FEIT

    return _PRIJS.sub(vervang, tekst or "")


def never_phrases(feiten_tekst: Optional[str] = None, stem_teksten: Optional[list[str]] = None) -> list[str]:
    feiten = lees_feiten(feiten_tekst if feiten_tekst is not None else _lees("facts.md"))
    teksten = stem_teksten if stem_teksten is not None else [_lees("voice-me.md"), _lees("voice-brand.md")]
    gezien: set[str] = set()
    uit: list[str] = []
    for z in [*feiten.nooit, *[x for t in teksten for x in lees_stem_nooit(t)]]:
        k = z.lower()
        if k in gezien or len(z.strip()) < 3:
            continue
        gezien.add(k)
        uit.append(z)
    return uit


def pas_toe(tekst: str, extra_sourced: Iterable[str] = ()) -> tuple[str, list[str]]:
    """Blancoot onbevestigde prijzen. Geeft (tekst, notities) terug."""
    stand = lees_feiten(_lees("facts.md"))
    nieuw = blanco_niet_bevestigd(tekst, stand, extra_sourced)
    notes: list[str] = []
    if LEEG_FEIT in nieuw and LEEG_FEIT not in (tekst or ""):
        notes.append(f"Unsourced number blanked to {LEEG_FEIT}. Not sendable until Luka confirms the fact.")
    return nieuw, notes


def feiten_stand() -> FeitenStand:
    return lees_feiten(_lees("facts.md"))
