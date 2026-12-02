"""2 dec: generieke first-touch ging nog de deur uit na PR #333.

Live (kbimnuepbecbyezedvih), actor send-approved-reply, approval_basis=policy_allowed,
generated_by=northsea-mcp, purpose=NorthSea MCP outreach: supplier_qualification,
subject=Copper Cathode — supply qualification, body opent met Dear Sir or Madam:

- info@atlantic-copper.es  29 nov 16:37
- sksexp@sarkuysan.com     29 nov 17:07   (geen rol-localpart, wel geen persoonsnaam)
- office@espatech.eu        1 dec 19:07   (full_name 'ESPATECH Sales', office@-roladres)
"""
from __future__ import annotations

import uuid

import pytest

from northsea_mcp.engine_rules import (
    autosend_block_reason as gate,
    has_generic_salutation,
    is_generic_qualification_template,
    is_named_contact,
    is_role_mailbox,
)
from northsea_mcp.policy import SCOPES, PolicyDenied
from northsea_mcp.service import Caller, NorthSeaService, eerste_contact_tekst

from fakes import CONTACT_S, OPP, FakeRepo

ALL = frozenset(SCOPES)

GENERIC_BODY = (
    "Dear Sir or Madam,\n\n"
    "NorthSea Commodity Partners is an independent commodity intermediary. "
    "We are reviewing a requirement for Copper Cathode and would like to understand whether you can supply it.\n\n"
    "To progress this opportunity without disclosing the buyer at this stage, please confirm the legal selling entity, "
    "whether you are the principal or an authorised seller, current executable allocation, origin/refinery/brand, "
    "loading point, available Incoterms, accepted payment instruments, lead time, and the documents and inspection "
    "package available for the material.\n\n"
    "No counterparty introduction or binding commercial commitment is being made by this email.\n\n"
    "Kind regards,\nNorthSea Commodity Partners\ntrade@northseacommodity.com"
)
GENERIC_SUBJECT = "Copper Cathode — supply qualification"
GENERIC_PURPOSE = "NorthSea MCP outreach: supplier_qualification"

# Exact de drie auto-sends ná deploy van 710800a0.
CASES = (
    {
        "to": "info@atlantic-copper.es",
        "full_name": None,
        "company": "Atlantic Copper S.L.U.",
        "why": "no named contact",
    },
    {
        "to": "sksexp@sarkuysan.com",
        "full_name": None,
        "company": "Sarkuysan Elektrolitik Bakır Sanayi ve Ticaret A.Ş.",
        "why": "no named contact",
    },
    {
        "to": "office@espatech.eu",
        "full_name": "ESPATECH Sales",
        "company": "ESPATECH GmbH",
        "why": "no named contact",
    },
)


def test_drie_live_adressen_vallen_op_de_poort():
    assert is_role_mailbox("info@atlantic-copper.es")
    assert is_role_mailbox("office@espatech.eu")
    assert not is_role_mailbox("sksexp@sarkuysan.com")
    assert has_generic_salutation(GENERIC_BODY)
    assert is_generic_qualification_template(subject=GENERIC_SUBJECT, purpose=GENERIC_PURPOSE, has_thread=False)
    assert not is_generic_qualification_template(
        subject="Re: " + GENERIC_SUBJECT, purpose="Follow-up 1 (engine)", has_thread=True)

    for c in CASES:
        assert not is_named_contact(full_name=c["full_name"], email=c["to"]), c["to"]
        reden = gate(
            GENERIC_BODY, full_name=c["full_name"], email=c["to"], company_name=c["company"],
            subject=GENERIC_SUBJECT, purpose=GENERIC_PURPOSE, has_thread=False, require_personal_body=False,
        )
        assert reden == c["why"], (c["to"], reden)


def test_generiek_sjabloon_blokkeert_ook_met_genoemde_persoon():
    reden = gate(
        GENERIC_BODY.replace("Dear Sir or Madam", "Dear Chanda"),
        full_name="Chanda Mwale", email="chanda@mopani.com",
        company_name="Mopani Copper Mines PLC",
        subject=GENERIC_SUBJECT, purpose=GENERIC_PURPOSE,
        has_thread=False, require_personal_body=False,
    )
    assert reden == "generic supply qualification template"


def test_eerste_contact_tekst_schrijft_geen_sir_or_madam_meer():
    ruw = (
        "Thank you for your interest in working with NorthSea Commodity Partners.\n\n"
        "To progress this opportunity without disclosing the buyer at this stage, please confirm origin."
    )
    rol = eerste_contact_tekst(ruw, product="Copper Cathode", kant="supplier",
                               full_name="Sales desk", company_name="Atlantic Copper S.L.U.")
    assert rol.startswith("Dear colleagues at Atlantic Copper S.L.U.,")
    assert "Dear Sir" not in rol
    persoon = eerste_contact_tekst(ruw, product="Copper Cathode", kant="supplier",
                                   full_name="Chanda Mwale", company_name="Mopani Copper Mines PLC")
    assert persoon.startswith("Dear Chanda,")
    leeg = eerste_contact_tekst(ruw, product="Copper Cathode", kant="supplier")
    assert leeg.startswith("Dear colleagues,")
    assert "Dear Sir" not in leeg


def _policy_draft(repo: FakeRepo, *, to: str, full_name, company_name: str, company_id: str, contact_id: str) -> str:
    repo.t["companies"].append({
        "id": company_id, "company_name": company_name, "company_type": "supplier",
        "verification_status": "unverified",
    })
    repo.t["contacts"].append({
        "id": contact_id, "company_id": company_id, "full_name": full_name,
        "email": to, "is_primary": True, "verification_status": "unverified",
    })
    did = str(uuid.uuid4())
    repo.t["reply_drafts"].append({
        "id": did, "communication_id": None, "company_id": company_id, "contact_id": contact_id,
        "opportunity_id": OPP, "to_email": to, "subject": GENERIC_SUBJECT, "body": GENERIC_BODY,
        "purpose": GENERIC_PURPOSE, "generated_by": "northsea-mcp",
        "approval_status": "not_required", "lifecycle_state": "policy_allowed",
        "sensitive_action": False, "sent_at": None, "resend_email_id": None,
        "policy_decision": {
            "rule": "luka_standing_rule_2026_11_16", "action": "auto_qualification_reply",
            "allowed": True, "reason": "first non-binding qualification, within daily limit",
        },
    })
    return did


@pytest.mark.parametrize("case", CASES, ids=lambda c: c["to"].split("@")[1])
async def test_send_policy_allowed_weigert_de_drie_live_sends(case):
    """Laatste poort: een al-gemarkeerd not_required concept zoals live op 29 nov/1 dec."""
    repo = FakeRepo()
    repo.t["deal_automation_policy"][0].update(auto_send_qualification=True, auto_reply_nonbinding=True)
    cid, co_id = str(uuid.uuid4()), str(uuid.uuid4())
    did = _policy_draft(repo, to=case["to"], full_name=case["full_name"],
                        company_name=case["company"], company_id=co_id, contact_id=cid)
    service = NorthSeaService(repo, None, None)
    with pytest.raises(PolicyDenied) as err:
        await service.send_policy_allowed(
            type("C", (), {"principal": "northsea-desk-manager", "is_human": False})(),
            draft_id=did,
        )
    assert err.value.code == "policy_send_not_allowed"
    assert repo.sends == []
    # Edge-function-spiegel weigert hetzelfde, ook zonder de service-laag.
    res = await repo.send_approved_reply(did)
    assert res["ok"] is False and res["error"] == "policy_send_not_allowed"


async def test_prepare_outreach_slaat_generiek_first_touch_pending_op_niet_als_auto_send():
    repo = FakeRepo()
    repo.t["deal_automation_policy"][0].update(auto_send_qualification=True, auto_reply_nonbinding=True)
    repo.t["communications"].clear()
    next(c for c in repo.t["contacts"] if c["id"] == CONTACT_S).update(
        full_name=None, email="info@atlantic-copper.es")
    d = await NorthSeaService(repo, None, None).prepare_outreach(
        Caller(principal="acff7a12-1111-481d-a7a9-cc07583b8069", client_id="test-client", scopes=ALL),
        opportunity_id=OPP, template="supplier_qualification",
        objective="qualify the seller", save_as_pending_draft=True, policy_allowed=True,
    )
    assert d.saved_status == "pending" and d.saved_draft_id
    saved = next(x for x in repo.t["reply_drafts"] if x["id"] == d.saved_draft_id)
    assert saved["approval_status"] == "pending"
    assert saved.get("approval_actor_type") is None
    assert "Dear Sir" not in saved["body"]
    assert "supply qualification" in saved["subject"].lower()
    assert any("Not auto-sent" in n for n in d.notes)
    assert repo.sends == []


def test_inbound_antwoord_aan_genoemde_persoon_mag_door():
    """resend-inbound: Thank you for your message, geen Dear Sir, named contact.

    Zonder full_name blokkeert de poort — dat was de Vercel-vondst op PR #362.
    """
    body = (
        "Thank you for your message.\n\n"
        "To progress this opportunity without disclosing the buyer at this stage, please confirm origin.\n"
    )
    assert gate(
        body, full_name="Chanda Mwale", email="chanda@mopani.com",
        subject="Re: Copper cathode", has_thread=True, require_personal_body=False,
    ) is None
    assert gate(
        body, full_name=None, email="chanda@mopani.com",
        subject="Re: Copper cathode", has_thread=True, require_personal_body=False,
    ) == "no named contact"
    assert gate(
        body, full_name="Atlantic Copper", email="info@atlantic-copper.es",
        subject="Re: Copper cathode", has_thread=True, require_personal_body=False,
    ) == "no named contact"


async def test_persoonlijke_document_request_mag_nog_onder_de_vaste_regel():
    """De regel van 16 nov blijft voor first-touch dat géén canned supply qualification is."""
    repo = FakeRepo()
    repo.t["deal_automation_policy"][0].update(auto_send_qualification=True, auto_reply_nonbinding=True)
    repo.t["communications"].clear()
    d = await NorthSeaService(repo, None, None).prepare_outreach(
        Caller(principal="acff7a12-1111-481d-a7a9-cc07583b8069", client_id="test-client", scopes=ALL),
        opportunity_id=OPP, template="document_request",
        objective="request documents", save_as_pending_draft=True, policy_allowed=True,
    )
    assert d.saved_status == "not_required" and d.saved_draft_id
    uit = await NorthSeaService(repo, None, None).send_policy_allowed(
        type("C", (), {"principal": "engine", "is_human": False})(), draft_id=d.saved_draft_id)
    assert uit.submitted is True and repo.sends == [d.saved_draft_id]
