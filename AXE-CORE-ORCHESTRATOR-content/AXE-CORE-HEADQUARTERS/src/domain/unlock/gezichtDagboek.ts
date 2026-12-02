/**
 * Wat er bij de laatste ontgrendelpoging gebeurde.
 *
 * ## Waarom dit bestaat
 *
 * De lus draait achter een vergrendeld scherm. Daar kan niemand een
 * foutmelding zien, dus ving `useGezichtUnlock` elke fout stil op. Dat leek
 * netjes en was een vergissing: toen het bij Luka niet werkte -- groen
 * cameralampje, maar de Mac bleef dicht -- was er geen enkel spoor om uit af
 * te leiden wát er misging. Niet of de camera beelden gaf, niet of er een
 * gezicht in beeld was, niet of het matchte, niet of het typen geweigerd werd.
 *
 * Een fout die je niet kunt zien is geen opgevangen fout; het is een fout die
 * je kwijt bent. Dit houdt één regel vast over de laatste poging, die ná het
 * ontgrendelen te lezen is in Settings.
 *
 * ## Wat er NIET in staat
 *
 * Geen beeld, geen embedding, geen wachtwoord. Alleen tellingen en een reden.
 * Het staat in localStorage en niet in een instelling: instellingen
 * synchroniseren naar Supabase, en waar Luka's gezicht wel of niet herkend
 * werd hoort op zijn machine te blijven.
 */

export const DAGBOEK_SLEUTEL = 'axe_gezicht_laatste_poging';

export interface Poging {
  /** ms sinds epoch. */
  op: number;
  /** Hoeveel beelden er bekeken zijn. */
  blikken: number;
  /** Hoe vaak daarvan er een gezicht in beeld was. */
  gezichten: number;
  /** De hoogste gelijkenis die we zagen, of null als er nooit een gezicht was. */
  besteGelijkenis: number | null;
  /** De laatste reden waarom het geen match was. */
  reden: string | null;
  /** Is er geprobeerd te ontgrendelen? */
  geprobeerd: boolean;
  /** De fout van de Rust-kant, of null als het lukte / niet geprobeerd is. */
  fout: string | null;
}

/**
 * Eén regel die vertelt waar het op vastliep.
 *
 * De volgorde van de gevallen is de volgorde waarin je ze moet uitsluiten:
 * eerst of de camera überhaupt beelden gaf, dan of er een gezicht was, dan of
 * het paste, en pas daarna het typen. Wie met de drempel gaat schuiven
 * terwijl er nul beelden binnenkwamen, zoekt op de verkeerde plek.
 */
export function pogingTekst(p: Poging | null): string {
  if (!p) return 'No attempt yet.';
  const wanneer = new Date(p.op).toLocaleTimeString();
  if (p.blikken === 0) return `${wanneer} — the camera gave no frames at all.`;
  if (p.gezichten === 0) {
    return `${wanneer} — looked ${p.blikken}× but never saw a face. Camera blocked, dark, or out of view.`;
  }
  if (p.geprobeerd && p.fout) return `${wanneer} — recognised you, but unlocking failed: ${p.fout}`;
  if (p.geprobeerd) return `${wanneer} — recognised you and typed the password.`;
  const g = p.besteGelijkenis === null ? '?' : p.besteGelijkenis.toFixed(2);
  return `${wanneer} — saw a face ${p.gezichten}× of ${p.blikken}, best match ${g}. ${p.reden ?? ''}`.trim();
}

export function leesPoging(opslag: Pick<Storage, 'getItem'> | null | undefined): Poging | null {
  try {
    const ruw = opslag?.getItem(DAGBOEK_SLEUTEL);
    if (!ruw) return null;
    const p = JSON.parse(ruw) as Poging;
    return typeof p?.op === 'number' && typeof p?.blikken === 'number' ? p : null;
  } catch {
    return null;
  }
}

export function bewaarPoging(opslag: Pick<Storage, 'setItem'> | null | undefined, p: Poging): void {
  try {
    opslag?.setItem(DAGBOEK_SLEUTEL, JSON.stringify(p));
  } catch {
    /* vol of privémodus: dan alleen geen dagboek */
  }
}
