// Zelfde inhoudspoort als northsea_mcp.engine_rules.autosend_block_reason.
// 2 dec: PR #333 poortte alleen vervolgmails; first-touch 'Dear Sir or Madam' /
// 'Copper Cathode — supply qualification' ging via send-approved-reply alsnog weg.
// Alleen policy-allowed auto-send; een door Luka goedgekeurde brief mag er nog door.

const GENERIC_SALUTATION =
  /^\s*(?:dear\s+(?:sir(?:\s+or\s+madam)?|madam(?:\s+or\s+sir)?|sirs|sir\s*\/\s*madam|valued\s+\w+)|to\s+whom\s+it\s+may\s+concern)\b/im;
const PERSONAL_DEAR = /^\s*Dear\s+([A-Za-zÀ-ÿ][A-Za-zÀ-ÿ'’\-]{1,39})(?:\s+[A-Za-zÀ-ÿ][A-Za-zÀ-ÿ'’\-]{1,39})?\s*,/m;
const TITELS = new Set(["mr", "mrs", "ms", "miss", "dr", "sir", "madam", "prof"]);
const NIET_IEMAND = new Set([
  "sir", "madam", "sirs", "team", "colleagues", "colleague", "all", "whom", "valued",
  "sales", "info", "contact", "enquiry", "enquiries", "inquiry", "inquiries", "office",
  "hello", "procurement", "purchasing", "export", "import", "admin", "support",
  "webmaster", "noreply", "desk", "department", "staff", "reception",
]);
const ROLE_NAMEN = new Set([
  "sales", "sales desk", "info", "contact", "enquiry", "enquiries", "inquiry", "inquiries",
  "office", "hello", "team", "procurement", "purchasing", "export", "import", "admin",
  "support", "webmaster", "noreply", "no-reply", "customer service", "sales team",
  "export desk", "import desk", "desk", "department", "staff", "reception",
]);
const ROLE_LOCALPARTS = new Set([
  "sales", "info", "contact", "enquiries", "enquiry", "inquiry", "inquiries", "office",
  "hello", "export", "import", "admin", "support", "team", "procurement", "purchasing",
  "webmaster", "noreply", "no-reply", "mail", "desk",
]);
const BANNED_CLAIMS: [string, RegExp][] = [
  ["lme_registered", /\blme[\s-]*registered\b/i],
  ["delivery_guarantee", /\b(delivery\s+guarante\w*|guaranteed\s+(?:delivery|shipment)|(?:we|northsea)\s+(?:can|will|shall)\s+deliver)\b/i],
  ["cif_offer", /\b(?:(?:we|northsea)\b.{0,40}\bcif\b|\bcif\s+[a-z][a-z .'-]{1,40}\s*(?:at|@|usd|eur|gbp|\$|€)|(?:offer|quote|price|indication).{0,30}\bcif\b)/i],
  ["fixed_tonnage_offer", /\b(?:we|northsea)\s+(?:can\s+|will\s+|shall\s+)?(?:offer|supply|ship|provide|deliver)\s+\d/i],
];

export function isRoleMailbox(email: string | null | undefined): boolean {
  const local = (email ?? "").split("@", 1)[0].trim().toLowerCase().split("+", 1)[0];
  return Boolean(local) && (ROLE_LOCALPARTS.has(local) || local.endsWith(".sales"));
}

export function personFirstName(fullName: string | null | undefined): string | null {
  const naam = (fullName ?? "").trim().replace(/\s+/g, " ");
  if (!naam || naam.includes("@")) return null;
  if (ROLE_NAMEN.has(naam.toLowerCase())) return null;
  let delen = naam.split(/[\s,]+/).filter(Boolean);
  if (delen.length && TITELS.has(delen[0].toLowerCase().replace(/\.$/, ""))) delen = delen.slice(1);
  if (!delen.length) return null;
  const first = delen[0];
  if (!/^[A-Za-zÀ-ÿ][A-Za-zÀ-ÿ'’\-]{1,39}$/.test(first)) return null;
  if (NIET_IEMAND.has(first.toLowerCase()) || TITELS.has(first.toLowerCase())) return null;
  return first.slice(0, 1).toUpperCase() + first.slice(1);
}

export function isNamedContact(opts: { fullName?: string | null; email?: string | null }): boolean {
  if (isRoleMailbox(opts.email)) return false;
  return personFirstName(opts.fullName) != null;
}

export function hasGenericSalutation(text: string | null | undefined): boolean {
  return GENERIC_SALUTATION.test(text ?? "");
}

export function addressesNamedPerson(text: string | null | undefined): boolean {
  const m = PERSONAL_DEAR.exec(text ?? "");
  if (!m) return false;
  return !NIET_IEMAND.has(m[1].toLowerCase());
}

export function bannedOutboundClaims(text: string | null | undefined): string[] {
  const t = text ?? "";
  return BANNED_CLAIMS.filter(([, pat]) => pat.test(t)).map(([code]) => code);
}

export function isGenericQualificationTemplate(opts: {
  subject?: string | null;
  purpose?: string | null;
  template?: string | null;
  hasThread?: boolean;
}): boolean {
  if (opts.hasThread) return false;
  const subj = (opts.subject ?? "").trim();
  if (subj.toLowerCase().startsWith("re:")) return false;
  if (subj.toLowerCase().includes("supply qualification")) return true;
  let t = (opts.template ?? "").trim().toLowerCase();
  if (!t && opts.purpose) {
    const p = opts.purpose.toLowerCase();
    if (p.includes("follow")) return false;
    if (p.includes("supplier_qualification")) t = "supplier_qualification";
  }
  return t === "supplier_qualification";
}

export function autosendBlockReason(
  body: string | null | undefined,
  opts: {
    fullName?: string | null;
    email?: string | null;
    companyName?: string | null;
    subject?: string | null;
    purpose?: string | null;
    template?: string | null;
    hasThread?: boolean;
    requirePersonalBody?: boolean;
    neverPhrases?: string[] | null;
  } = {},
): string | null {
  const requirePersonal = opts.requirePersonalBody !== false;
  if (!isNamedContact({ fullName: opts.fullName, email: opts.email })) return "no named contact";
  if (hasGenericSalutation(body)) return "generic salutation";
  if ((body ?? "").includes("[needs fact]") || (body ?? "").includes("[FILL IN]")) {
    return "unsourced claim ([needs fact])";
  }
  for (const zin of opts.neverPhrases ?? []) {
    const t = zin.trim();
    if (t.length >= 3 && (body ?? "").toLowerCase().includes(t.toLowerCase())) {
      return `banned phrase: ${t}`;
    }
  }
  if (isGenericQualificationTemplate({
    subject: opts.subject, purpose: opts.purpose, template: opts.template, hasThread: opts.hasThread,
  })) return "generic supply qualification template";
  const claims = bannedOutboundClaims(body);
  if (claims.length) return `banned claim: ${claims[0]}`;
  if (requirePersonal) {
    if (!addressesNamedPerson(body)) return "body does not address a named person";
    const first = personFirstName(opts.fullName);
    if (first && !(body ?? "").toLowerCase().includes(first.toLowerCase())) return "named contact not in body";
    const company = (opts.companyName ?? "").trim();
    if (company && !(body ?? "").toLowerCase().includes(company.toLowerCase())) return "company name not in body";
  }
  return null;
}
