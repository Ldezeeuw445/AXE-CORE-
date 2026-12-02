"""Gedeeld voor de backend-tests: geen echte netwerkmetingen vanuit een pulse.

1 dec 2026: de Companion-manager meet elke pulse de MT5-bridge. Zonder dit
zou elke test die run_companionmgr draait de echte bridge bellen (traag, en
de uitkomst hangt af van of Strato toevallig antwoordt).
"""
import pytest


@pytest.fixture(autouse=True)
def _geen_echte_bridge(monkeypatch):
    import grok_managers
    monkeypatch.setattr(grok_managers, "_bridge_meting", lambda: {"bridge": "unmeasured"})
