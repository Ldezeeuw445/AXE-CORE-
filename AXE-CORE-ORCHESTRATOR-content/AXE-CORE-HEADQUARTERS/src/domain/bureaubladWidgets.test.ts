import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import { WIDGETS, accountZonderBron, axonFoutUitleg, geld, lastKleur, metTeken, ouderdom, plKleur, positieSamenvatting } from './bureaubladWidgets';

describe('bureaubladWidgets', () => {
  it('heeft dezelfde ids als CATALOGUS in widgets.rs', () => {
    const rust = readFileSync(resolve(__dirname, '../../src-tauri/src/widgets.rs'), 'utf8');
    const blok = rust.slice(rust.indexOf('pub const CATALOGUS'), rust.indexOf('];', rust.indexOf('pub const CATALOGUS')));
    const ids = [...blok.matchAll(/\("([a-z]+)",/g)].map((m) => m[1]);
    expect(ids).toEqual(WIDGETS.map((w) => w.id));
  });

  it('geeft elke widget een bron', () => {
    for (const w of WIDGETS) expect(w.bron.length).toBeGreaterThan(5);
  });

  it('ouderdom kort en eerlijk', () => {
    expect(ouderdom(null)).toBe('—');
    expect(ouderdom(12)).toBe('12s');
    expect(ouderdom(240)).toBe('4m');
    expect(ouderdom(3 * 3600)).toBe('3h');
    expect(ouderdom(3 * 86400)).toBe('3d');
  });

  it('geld en teken', () => {
    expect(geld(103145.4, 'USD')).toBe('103,145.40 USD');
    expect(geld(null)).toBe('—');
    expect(metTeken(12.3)).toBe('+12.30');
    expect(metTeken(-4)).toBe('-4.00');
    expect(metTeken(0)).toBe('0.00');
  });

  it('kleur zit in de betekenis', () => {
    expect(plKleur(1)).toBe('happened');
    expect(plKleur(-1)).toBe('broken');
    expect(plKleur(0)).toBe('idle');
    expect(lastKleur(50)).toBe('happened');
    expect(lastKleur(85)).toBe('budget');
    expect(lastKleur(97)).toBe('broken');
    expect(lastKleur(null)).toBe('idle');
  });

  it('posities: slechtste eerst, totaal klopt', () => {
    const s = positieSamenvatting([
      { symbol: 'XAUUSD', profit: 10, type: 'POSITION_TYPE_BUY' },
      { symbol: 'BTCUSD', profit: -25 },
      { symbol: 'US500', profit: 5 },
      { symbol: 'EURUSD', profit: -1 },
    ]);
    expect(s.aantal).toBe(4);
    expect(s.totaal).toBe(-11);
    expect(s.slechtste.map((r) => r.symbol)).toEqual(['BTCUSD', 'EURUSD', 'US500']);
    expect(positieSamenvatting([]).totaal).toBe(0);
  });
});

describe('accounts zonder bron', () => {
  it('toont 1-Step 10K Perpetuals zolang hij niet in de echte lijst staat', () => {
    expect(accountZonderBron(['Upcomers 50K Instant (Apex 4%)', 'Upcomers 5K Instant (Apex 3%)'])).toEqual(['Upcomers 1-Step 10K Perpetuals']);
  });
  it('valt weg zodra hij er wel staat, ook met andere schrijfwijze', () => {
    expect(accountZonderBron(['1STEP 10K PERPETUALS UPCOMERS'.replace(' UPCOMERS', '')])).toEqual([]);
    expect(accountZonderBron(['Upcomers 1-Step 10K Perpetuals'])).toEqual([]);
  });
});

describe('axonFoutUitleg', () => {
  it('maakt van 401 een opdracht die alleen Luka kan uitvoeren', () => {
    expect(axonFoutUitleg('Unauthorized')).toMatch(/app\.axon-memory\.com/);
    expect(axonFoutUitleg('HTTP 401')).toMatch(/Settings › Providers › AXON Memory/);
  });
  it('laat andere fouten staan', () => {
    expect(axonFoutUitleg('AXON did not answer within 20s.')).toBe('AXON did not answer within 20s.');
    expect(axonFoutUitleg(undefined)).toBe('AXON did not answer');
  });
});
