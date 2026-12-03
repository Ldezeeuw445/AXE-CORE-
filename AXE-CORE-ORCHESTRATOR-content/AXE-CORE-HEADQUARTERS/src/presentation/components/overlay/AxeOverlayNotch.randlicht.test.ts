import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { NOTCH_TOESTANDEN } from '@/domain/overlay/notchLeven';

/**
 * Het randlicht op de onderrand van het eiland (2 dec, Luka: "light op de
 * edge").
 *
 * De toestand was al zichtbaar in het ademende gezicht en het statuswoord,
 * maar die zitten ín de strook. Luka vroeg een rand die meekleurt, zoals hij
 * dat bij Glance zag: iets dat je uit je ooghoeken opmerkt zonder te kijken.
 * Deze test bewaakt dat die rand echt op de schil zit (niet op een kaart die
 * alleen open bestaat), dat elke toestand een kleur heeft, en dat de rand
 * een lijn en een gloed is — nooit een gekleurde vulling (wet 10).
 *
 * Draait zonder DOM, zoals de rest van de suite: hij leest de bron.
 */

const hier = dirname(fileURLToPath(import.meta.url));
const ruw = readFileSync(join(hier, 'AxeOverlayNotch.tsx'), 'utf8');
const css = readFileSync(join(hier, 'AxeOverlayNotch.css'), 'utf8');
// Zonder commentaar: uitleg die een klassenaam noemt mag de test niet voeden.
const tsx = ruw.replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/.*$/gm, '');

describe('het randlicht op de onderrand van het eiland', () => {
  it('zet de toestand op de schil, vóór de bol, zodat de CSS de rand kan kleuren', () => {
    const schil = tsx.indexOf('data-toestand={leven.toestand}');
    const bol = tsx.indexOf('axe-ov__bol');
    expect(schil).toBeGreaterThan(-1);
    expect(bol).toBeGreaterThan(-1);
    // De eerste vermelding is die van de schil; de bol volgt later.
    expect(schil).toBeLessThan(bol);
  });

  it('elke toestand heeft een eigen randkleur in de CSS', () => {
    const missend = NOTCH_TOESTANDEN.filter(
      (t) => !css.includes(`.axe-ov[data-toestand='${t}']`),
    );
    expect(missend, `toestand zonder randkleur: ${missend.join(', ')}`).toEqual([]);
  });

  it('de rand is een lijn en een gloed in de box-shadow, geen vulling', () => {
    expect(css).toContain('inset 0 -1px 0 var(--rand-lijn)');
    // Geen enkele regel die aan de rand werkt mag een background zetten.
    const randRegels = css.split('\n').filter((r) => r.includes('--rand-'));
    const metVulling = randRegels.filter((r) => /background(-color)?:/.test(r));
    expect(metVulling, `rand met vulling (wet 10): ${metVulling.join(' | ')}`).toEqual([]);
  });

  it('een peek laat de rand kort oplichten (axe-ov--blik)', () => {
    expect(tsx).toContain('axe-ov--blik');
    expect(css).toContain('.axe-ov.axe-ov--blik');
  });

  it('wie op jou wacht, ziet een zachte puls — tenzij beweging uit staat', () => {
    expect(css).toMatch(/\.axe-ov\[data-toestand='wacht'\]\s*\{[^}]*animation:\s*axe-rand-wacht/s);
    expect(css).toContain('@keyframes axe-rand-wacht');
    // Het media-blok mag méér regels bevatten (de haarlijn ::before staat er ook in,
    // commit 4fa6519b); we eisen alleen dat de wacht-puls er uit gaat.
    expect(css).toMatch(
      /@media \(prefers-reduced-motion: reduce\) \{\s*\.axe-ov\[data-toestand='wacht'\] \{ animation: none; \}/,
    );
  });
});
