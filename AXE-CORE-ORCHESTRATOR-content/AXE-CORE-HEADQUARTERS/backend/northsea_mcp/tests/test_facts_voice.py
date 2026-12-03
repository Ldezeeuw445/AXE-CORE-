"""Feiten/stem: FILL IN telt niet; onbevestigde prijs wordt [needs fact]."""
from pathlib import Path

from northsea_mcp.engine_rules import autosend_block_reason
from northsea_mcp.facts_voice import (
    LEEG_FEIT,
    blanco_niet_bevestigd,
    lees_feiten,
    lees_stem_nooit,
    never_phrases,
)

BRAIN = Path(__file__).resolve().parents[5] / "brain"


def test_scaffold_heeft_geen_feiten_wel_poort_never():
    feiten = lees_feiten((BRAIN / "facts.md").read_text(encoding="utf-8"))
    assert feiten.feiten == []
    assert any("LME-registered" in n or "lme-registered" in n.lower() for n in feiten.nooit)
    stem = lees_stem_nooit((BRAIN / "voice-brand.md").read_text(encoding="utf-8"))
    assert "Dear Sir or Madam" in stem
    assert all("[FILL IN]" not in n for n in stem)


def test_blanco_en_poort():
    stand = lees_feiten("- Cathode at 8400 USD per MT. (Source: Luka, 2026-12-02)\n")
    # Zonder ## kop telt de parser niets; expliciet:
    stand = lees_feiten("## What We Sell And What It Costs\n- Cathode at 8400 USD per MT. (Source: Luka, 2026-12-02)\n")
    assert LEEG_FEIT in blanco_niet_bevestigd("Offer at 500 USD per MT.", stand)
    assert "8400 USD per MT" in blanco_niet_bevestigd("Offer at 8400 USD per MT.", stand)
    body = "Dear Sir or Madam,\n\nWe offer 500 USD per MT."
    assert autosend_block_reason(
        body, full_name="Chanda Mwansa", email="chanda@mine.example",
        company_name="Mopani", has_thread=True, require_personal_body=False,
        never_phrases=never_phrases(
            (BRAIN / "facts.md").read_text(encoding="utf-8"),
            [(BRAIN / "voice-brand.md").read_text(encoding="utf-8")],
        ),
    ) == "generic salutation"
    assert autosend_block_reason(
        f"Dear Chanda,\n\nPrice {LEEG_FEIT}.",
        full_name="Chanda Mwansa", email="chanda@mine.example",
        company_name="Mopani", has_thread=True, require_personal_body=False,
    ) == "unsourced claim ([needs fact])"
