import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

/**
 * Pauzeren als dicht (BOUWLIJST notch, 3 dec): de dichte notch in rust
 * tekent niet de hele dag opnieuw. Gelezen uit de bron, zoals
 * vergaderPil.test.ts -- hier draait geen DOM.
 */
const hier = dirname(fileURLToPath(import.meta.url));
const css = readFileSync(join(hier, '../../presentation/components/overlay/AxeOverlayNotch.css'), 'utf8');

/** Alle regels (selector + body) waarvan de selector `stuk` bevat. */
function regels(stuk: string): string[] {
  const uit: string[] = [];
  const re = /([^{}]+)\{([^{}]*)\}/g;
  for (let m = re.exec(css); m; m = re.exec(css)) if (m[1].includes(stuk)) uit.push(`${m[1]}{${m[2]}}`);
  return uit;
}

describe('notch pauzeert als hij dicht is en rust', () => {
  it('de randlijn staat stil in pil en handvat, alleen in rust en niet tijdens een peek', () => {
    const r = regels("[data-toestand='rust']:not(.axe-ov--blik)::before").join('\n');
    expect(r).toMatch(/data-axe-notch-stand='pil'/);
    expect(r).toMatch(/data-axe-notch-stand='handvat'/);
    expect(r).toMatch(/animation:\s*none/);
  });

  it('de bol ademt niet in de dichte rust-notch', () => {
    const r = regels("[data-toestand='rust'] .axe-ov__blob").filter((x) => x.includes('data-axe-notch-stand')).join('\n');
    expect(r).toMatch(/'pil'/);
    expect(r).toMatch(/animation:\s*none/);
  });

  it('werkt, denkt, luistert en wacht blijven bewegen (informatie, geen versiering)', () => {
    const pauze = regels('data-axe-notch-stand').filter((x) => /animation:\s*none/.test(x)).join('\n');
    for (const t of ['werkt', 'denkt', 'luistert', 'wacht']) expect(pauze).not.toContain(`'${t}'`);
  });
});
