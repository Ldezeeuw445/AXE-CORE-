/**
 * Welke accounts de autopilot NIET mag laten handelen, ook als ze aanstaan.
 *
 * Luka, 3 dec 2026: AXE mag het Upcomers perpetuals-account handelen, maar de
 * twee Upcomers Instant-accounts niet, tot AXE Algo bewezen heeft op een
 * demo/paper-account. Dit geldt alleen voor NIEUWE orders van de autopilot.
 * De noodstop en het sluiten van posities lopen via andere paden en blijven
 * werken.
 *
 * Opheffen = deze regel aanpassen, op Luka's woord. Niet via een vlag in de
 * app: een vinkje dat per ongeluk aangaat is precies wat dit voorkomt.
 */

const UPCOMERS_INSTANT_RE = /\bupcomers\b[\s\S]*\binstant\b|\binstant\b[\s\S]*\bupcomers\b/i;

export const UPCOMERS_INSTANT_REFUSAL =
  'Upcomers Instant stays off for the autopilot until AXE Algo has proven itself on a demo/paper account (Luka, 3 Dec 2026)';

export function autopilotAccountRefusal(input: {
  label?: string | null;
  serverOrProvider?: string | null;
}): string | null {
  const blob = `${input.label ?? ''} ${input.serverOrProvider ?? ''}`;
  if (UPCOMERS_INSTANT_RE.test(blob)) return UPCOMERS_INSTANT_REFUSAL;
  return null;
}

export const NO_ACCOUNT_ENABLED =
  'no trading account is switched on — nothing traded (the stored active account is not used as a fallback)';

/**
 * Mag de autopilot zonder account (de oude enkele MetaAPI-config) handelen?
 * Alleen als er nog nooit een accountlijst is opgeslagen. Staat er een lijst
 * en staat alles uit, dan is "uit" het antwoord — niet het actieve account,
 * dat op 3 dec een live Upcomers Instant was.
 */
export function accountlessFallbackAllowed(storedAccountCount: number | null): boolean {
  return storedAccountCount === 0;
}
