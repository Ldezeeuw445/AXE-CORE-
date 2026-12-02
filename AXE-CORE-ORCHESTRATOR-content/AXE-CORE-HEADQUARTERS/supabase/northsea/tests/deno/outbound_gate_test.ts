import { assertEquals } from "jsr:@std/assert@1";
import { autosendBlockReason, isNamedContact, isRoleMailbox } from "../../functions/_shared/outbound_gate.ts";

const BODY = "Dear Sir or Madam,\n\nNorthSea Commodity Partners is an independent commodity intermediary. We are reviewing a requirement for Copper Cathode.\n";

Deno.test("the three 29 nov / 1 dec auto-sends are blocked", () => {
  assertEquals(isRoleMailbox("info@atlantic-copper.es"), true);
  assertEquals(isRoleMailbox("office@espatech.eu"), true);
  assertEquals(isRoleMailbox("sksexp@sarkuysan.com"), false);
  assertEquals(isNamedContact({ fullName: null, email: "sksexp@sarkuysan.com" }), false);
  for (const c of [
    { email: "info@atlantic-copper.es", fullName: null as string | null },
    { email: "sksexp@sarkuysan.com", fullName: null },
    { email: "office@espatech.eu", fullName: "ESPATECH Sales" },
  ]) {
    assertEquals(autosendBlockReason(BODY, {
      fullName: c.fullName, email: c.email, subject: "Copper Cathode — supply qualification",
      purpose: "NorthSea MCP outreach: supplier_qualification", hasThread: false, requirePersonalBody: false,
    }), "no named contact");
  }
});

Deno.test("generic supply qualification template blocks even a named person", () => {
  assertEquals(autosendBlockReason("Dear Chanda,\n\nWe are reviewing a requirement for Copper Cathode.\n", {
    fullName: "Chanda Mwale", email: "chanda@mopani.com", companyName: "Mopani Copper Mines PLC",
    subject: "Copper Cathode — supply qualification", purpose: "NorthSea MCP outreach: supplier_qualification",
    hasThread: false, requirePersonalBody: false,
  }), "generic supply qualification template");
});

Deno.test("human-thread follow-up with personal body is clean", () => {
  assertEquals(autosendBlockReason("Dear Chanda,\n\nI am following up with Mopani Copper Mines PLC on our earlier email.\n", {
    fullName: "Chanda Mwale", email: "chanda@mopani.com", companyName: "Mopani Copper Mines PLC",
    subject: "Re: Copper Cathode — supply qualification", purpose: "Follow-up 1 (engine)",
    hasThread: true, requirePersonalBody: true,
  }), null);
});

// resend-inbound v12 liet fullName weg: dan is élke auto-reply 'no named contact'.
const INBOUND_BODY = "Thank you for your message.\n\nTo progress this opportunity without disclosing the buyer at this stage, please confirm origin.\n\nNo counterparty introduction or binding commercial commitment is being made by this email.\n";

Deno.test("inbound qualification reply to a named contact is allowed", () => {
  assertEquals(autosendBlockReason(INBOUND_BODY, {
    fullName: "Chanda Mwale", email: "chanda@mopani.com",
    subject: "Re: Copper cathode", hasThread: true, requirePersonalBody: false,
  }), null);
});

Deno.test("inbound qualification reply without fullName is blocked", () => {
  assertEquals(autosendBlockReason(INBOUND_BODY, {
    email: "chanda@mopani.com",
    subject: "Re: Copper cathode", hasThread: true, requirePersonalBody: false,
  }), "no named contact");
});

Deno.test("inbound qualification reply to a role mailbox stays blocked", () => {
  assertEquals(autosendBlockReason(INBOUND_BODY, {
    fullName: "Atlantic Copper", email: "info@atlantic-copper.es",
    subject: "Re: Copper cathode", hasThread: true, requirePersonalBody: false,
  }), "no named contact");
});
