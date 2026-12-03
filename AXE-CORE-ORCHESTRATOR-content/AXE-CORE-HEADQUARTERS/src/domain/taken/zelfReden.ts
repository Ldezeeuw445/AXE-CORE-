/**
 * Waarom AXE een stap niet overneemt, in woorden die Luka iets zeggen.
 *
 * De VPS weigert geld, trading, akkoorden en wissen; dat komt terug als
 * `AXE API 409: <reden>`. Die statuscode is voor ons, niet voor hem -- onder
 * de stap hoort de reden te staan, niet het nummer waarmee de server hem
 * meldde.
 *
 * Een lege melding wordt een eerlijke zin en niet een lege regel: een stap die
 * zonder uitleg blijft staan ziet eruit als een stap die vastloopt, en dan ga
 * je zoeken naar een storing die er niet is.
 *
 * Dit stond in `WiensBeurt.tsx`. Daar kostte het de takenmap zijn fast
 * refresh (een bestand met componenten mag niets anders exporteren), en het is
 * zuiver tekst: geen React, geen netwerk, dus hier te toetsen zonder browser.
 */
export function zelfReden(e: unknown): string {
  const t = e instanceof Error ? e.message : String(e ?? '');
  return t.replace(/^AXE API \d+:\s*/, '') || 'AXE could not take this over.';
}
