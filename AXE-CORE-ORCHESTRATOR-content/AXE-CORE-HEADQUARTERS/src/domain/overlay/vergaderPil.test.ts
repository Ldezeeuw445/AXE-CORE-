import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { PIL_NA_MIN, PIL_VOOR_MIN, vergaderPil, type Aankomend } from './notchWidgets';

/**
 * De vergader-pil (2 dec, Luka): vlak voor een call is de notch juist dicht,
 * en dan helpt de Join-kaart in de widgets niet — die bestaat alleen open.
 * De pil zakt daarom onder de DICHTE balk uit, via hetzelfde kanaal als een
 * peek (het venster groeit met precies één rij).
 *
 * Deze suite draait zonder DOM; de bedrading wordt bewezen door de bron te
 * lezen, zoals vensterSchaduw.test.ts dat doet.
 */

const hier = dirname(fileURLToPath(import.meta.url));
const notch = readFileSync(join(hier, '../../presentation/components/overlay/AxeOverlayNotch.tsx'), 'utf8');
const css = readFileSync(join(hier, '../../presentation/components/overlay/AxeOverlayNotch.css'), 'utf8');

function pil(over: number): Aankomend {
  return { id: `a-${over}`, titel: 'Call', tijd: '14:00', over, link: 'https://meet.google.com/abc-defg-hij', nu: true };
}

describe('de vergader-pil', () => {
  it('verschijnt vanaf 5 min voor de start tot 10 min erna', () => {
    expect(vergaderPil(null)).toBeNull();
    expect(vergaderPil(pil(PIL_VOOR_MIN + 1))).toBeNull();
    expect(vergaderPil(pil(PIL_VOOR_MIN))?.titel).toBe('Call');
    expect(vergaderPil(pil(0))?.titel).toBe('Call');
    expect(vergaderPil(pil(-PIL_NA_MIN))?.titel).toBe('Call');
    expect(vergaderPil(pil(-PIL_NA_MIN - 1))).toBeNull();
  });

  it('de notch laadt de agenda ook als hij dicht is', () => {
    expect(notch).toContain('laadAfspraken');
    expect(notch).toContain('AFSPRAKEN_EVENT');
    expect(notch).toContain('vergaderPil(aankomend(');
  });

  it('deelt het venstergroei-kanaal met peeks en de goedkeur-strook', () => {
    // Anders zakt de pil uit terwijl het venster niet meegroeit, en valt hij
    // buiten beeld — dan heb je een pil die niemand ziet.
    expect(notch).toContain('pilZichtbaar');
    expect(notch).toMatch(/onPeekChange\?\.\(Boolean\(peek \|\| okStrook \|\| pilZichtbaar\)\)/);
  });

  it('heeft een camera, de aftelling en een Join-knop bij een link', () => {
    expect(notch).toContain('axe-ov__vergader');
    expect(notch).toContain('Video');
    expect(notch).toContain('overTekst(pil.over)');
    expect(notch).toContain("invoke('open_link'");
    expect(css).toContain('.axe-ov__vergader');
  });
});
