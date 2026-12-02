import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { AANWEZIG_POLL_MS, TERUG_S, WEG_S, beoordeelAanwezigheid } from './aanwezigheid';

/**
 * Aanwezigheid via de systeem-idletijd (2 dec, Luka: "zoals Glance").
 * Geen camera en geen gezicht — macOS vertelt hoe lang muis en toetsen stil
 * zijn, en dat is genoeg voor "hij zit er weer". Werkt daarom ook op de
 * Mac mini, waar Glance zelf niets kan zonder webcam.
 */

const hier = dirname(fileURLToPath(import.meta.url));
const notch = readFileSync(join(hier, '../../presentation/components/overlay/AxeOverlayNotch.tsx'), 'utf8');
const pet = readFileSync(join(hier, '../../presentation/pages/FloatPet.tsx'), 'utf8');

describe('aanwezigheid', () => {
  it('ziet pas weg als het echt stil is geweest (geen koffiepauze-groet)', () => {
    expect(WEG_S).toBeGreaterThanOrEqual(240);
    expect(beoordeelAanwezigheid(null, WEG_S).weg).toBe(true);
    expect(beoordeelAanwezigheid(null, WEG_S - 1).weg).toBe(false);
  });

  it('groet precies één keer: op de overgang van weg naar terug', () => {
    // Eerste meting na app-start: nooit groeten voor het opstarten zelf.
    expect(beoordeelAanwezigheid(null, 0).kwamTerug).toBe(false);
    // Weg → terug: groet.
    expect(beoordeelAanwezigheid(true, 0).kwamTerug).toBe(true);
    // Terug → terug: NIET elke poll opnieuw groeten.
    expect(beoordeelAanwezigheid(false, 0).kwamTerug).toBe(false);
    // Nog net aan het bewegen (boven de drempel) telt niet als terug.
    expect(beoordeelAanwezigheid(true, TERUG_S).kwamTerug).toBe(false);
    expect(beoordeelAanwezigheid(true, TERUG_S - 1).kwamTerug).toBe(true);
  });

  it('is bedraad: de notch pollt de idle-klok en groet met een peek', () => {
    expect(AANWEZIG_POLL_MS).toBeLessThanOrEqual(60_000);
    expect(notch).toContain('beoordeelAanwezigheid');
    expect(notch).toContain("invoke<number | null>('systeem_idle_s')");
    expect(notch).toContain("soort: 'aanwezig'");
    // De pet hoort het ook en wordt even blij.
    expect(notch).toContain("emit('axe-pet:terug')");
    expect(pet).toContain("listen('axe-pet:terug'");
  });
});
