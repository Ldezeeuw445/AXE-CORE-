import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

/**
 * 29 nov: VPS Health toonde "API box · OFFLINE" en "MT5 bridge · OFFLINE"
 * terwijl de VPS 40 van de 40 keer binnen 0,4 s antwoordde. Eén meting die de
 * 6 s-grens miste (de Mac stond op load 30) zette beide 30 s op rood.
 * Regel: pas offline na twee missers op rij; de eerste misser meet na 5 s
 * opnieuw en laat de stand staan.
 */

const SRC = new URL('../../../', import.meta.url).pathname;
const sidebar = readFileSync(join(SRC, 'presentation/components/layout/Sidebar.tsx'), 'utf8');

describe('VPS Health: één gemiste meting is geen storing', () => {
  it('API box gaat pas offline bij de tweede misser op rij', () => {
    expect(sidebar).toMatch(/if \(\+\+stratoMis < 2\) \{ opnieuw\(tickStrato\); return; \}\s*setStrato\(\{ status: 'offline'/);
    expect(sidebar).toMatch(/stratoMis = 0;/);
  });

  it('modelbox-via-VPS en MT5 bridge idem', () => {
    expect(sidebar).toMatch(/if \(\+\+agentsMis < 2\) \{ opnieuw\(tickGcp\); return; \}\s*setGcp\(\{ status: 'offline'/);
    expect(sidebar).toMatch(/agentsMis = 0;/);
  });

  it('de herhaling wordt opgeruimd bij unmount', () => {
    expect(sidebar).toMatch(/herhalingen\.forEach\(\(t\) => window\.clearTimeout\(t\)\)/);
  });
});
