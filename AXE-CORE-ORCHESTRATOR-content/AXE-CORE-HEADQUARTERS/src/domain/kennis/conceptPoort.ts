/**
 * Of een concept verstuurd mag worden. Zelfde inhoudspoort als
 * engine_rules.autosend_block_reason / outbound_gate.ts (PR #362), plus
 * lege feiten en extra never-zinnen uit voice-*.md.
 *
 * Geen tweede poort: dezelfde reden-strings, dezelfde aanhef-regex.
 * auto_send_* blijft onaangeroerd. Een geblokkeerd concept is niet sendable.
 */
import { heeftLegeFeiten, LEEG_FEIT } from './feiten';

/** Zelfde regex als engine_rules._GENERIC_SALUTATION en outbound_gate.ts. */
export const GENERIEKE_AANHEF =
  /^\s*(?:dear\s+(?:sir(?:\s+or\s+madam)?|madam(?:\s+or\s+sir)?|sirs|sir\s*\/\s*madam|valued\s+\w+)|to\s+whom\s+it\s+may\s+concern)\b/im;

export function heeftGeneriekeAanhef(tekst: string | null | undefined): boolean {
  return GENERIEKE_AANHEF.test(tekst ?? '');
}

function verbodenZin(tekst: string, nooit: readonly string[]): string | null {
  const t = (tekst ?? '').toLowerCase();
  const hit = nooit.find((z) => z.trim().length >= 3 && t.includes(z.trim().toLowerCase()));
  return hit ? hit.trim() : null;
}

/**
 * Waarom dit concept niet de deur uit mag. Null = sendable (voor zover de
 * inhoudspoort reikt; unnamed contact blijft de Python/Deno-poort).
 */
export function conceptBlokReden(
  body: string | null | undefined,
  opts: { neverPhrases?: readonly string[]; subject?: string | null } = {},
): string | null {
  const tekst = `${opts.subject ?? ''}\n${body ?? ''}`;
  if (heeftGeneriekeAanhef(tekst) || heeftGeneriekeAanhef(body)) return 'generic salutation';
  if (heeftLegeFeiten(tekst)) return `unsourced claim (${LEEG_FEIT})`;
  const zin = verbodenZin(tekst, opts.neverPhrases ?? []);
  if (zin) return `banned phrase: ${zin}`;
  return null;
}

export function isVerstuurbaar(
  body: string | null | undefined,
  opts: { neverPhrases?: readonly string[]; subject?: string | null; sensitive?: boolean } = {},
): boolean {
  if (opts.sensitive) return false;
  return conceptBlokReden(body, opts) == null;
}
