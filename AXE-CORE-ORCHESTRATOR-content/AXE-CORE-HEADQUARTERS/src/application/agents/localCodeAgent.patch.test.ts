import { describe, expect, it } from 'vitest';
import {
  COMMANDO_LIMIET_S,
  applyPatch,
  laatsteUitvoer,
  pasPatchToe,
  patchRedenTekst,
} from './localCodeAgent';

/**
 * Punt 4.3a en 4.3b uit `BOUWLIJST.md`.
 *
 * De code-agent mag liegen noch verminken. Drie dingen deden dat:
 *
 *  1. `content.replace(search, replace)` met een string vervangt alleen de
 *     EERSTE treffer, zonder te kijken of de zoektekst vaker voorkomt. In
 *     `axe-look.css` staat dezelfde token soms drie keer (val 3 in AGENTS.md),
 *     dus patchte hij de bovenste en meldde succes.
 *  2. Dezelfde `replace` behandelt `$&`, `` $` ``, `$'` en `$1` in de
 *     VERVANGING als patroonverwijzing. Gemeten: `'const a=1'` met
 *     vervanging ``'a=$` x'`` werd `const a=const  x`. Een agent die code
 *     schrijft met een `$` erin verminkte dus het bestand.
 *  3. De uitvoer van zijn eigen controle werd afgekapt op de EERSTE 4000
 *     tekens, terwijl testfouten onderaan staan.
 */

const patch = (search: string, replace: string) => ({ search, replace });

describe('een patch wordt toegepast of eerlijk geweigerd', () => {
  it('één treffer: toegepast', () => {
    const uit = pasPatchToe('const a = 1;\n', patch('a = 1', 'a = 2'));
    expect(uit).toEqual({ ok: true, inhoud: 'const a = 2;\n' });
  });

  it('geen treffer: niet-gevonden, en niets verzonnen', () => {
    const uit = pasPatchToe('const a = 1;\n', patch('b = 1', 'b = 2'));
    expect(uit).toEqual({ ok: false, reden: 'niet-gevonden', treffers: 0 });
    expect(applyPatch('const a = 1;\n', patch('b = 1', 'b = 2'))).toBeNull();
  });

  it('twee treffers: geweigerd in plaats van de eerste gokken', () => {
    // Dit is het geval dat de oude code fout deed: hij gaf
    // '--kleur: rood;\n--iets: 1;\n--kleur: blauw;' terug en meldde succes.
    const css = '--kleur: blauw;\n--iets: 1;\n--kleur: blauw;\n';
    const uit = pasPatchToe(css, patch('--kleur: blauw;', '--kleur: rood;'));
    expect(uit.ok).toBe(false);
    if (!uit.ok) {
      expect(uit.reden).toBe('meerdere-treffers');
      expect(uit.treffers).toBeGreaterThan(1);
    }
    expect(applyPatch(css, patch('--kleur: blauw;', '--kleur: rood;'))).toBeNull();
  });

  it('drie treffers tellen ook als meerdere, zonder het hele bestand af te zoeken', () => {
    const uit = pasPatchToe('x\nx\nx\n', patch('x', 'y'));
    expect(uit.ok).toBe(false);
    if (!uit.ok) expect(uit.reden).toBe('meerdere-treffers');
  });

  it('een lege zoektekst patcht niet alles', () => {
    // '' zit in élke string; `includes('')` is waar en `replace('', v)` zet v
    // vooraan. Dat is nooit de bedoeling van een patch.
    expect(pasPatchToe('abc', patch('', 'X'))).toEqual({ ok: false, reden: 'niet-gevonden', treffers: 0 });
  });
});

describe('de vervanging is letterlijk, ook met een dollar erin', () => {
  it('$& wordt niet uitgebreid naar de treffer', () => {
    const uit = pasPatchToe('abc', patch('b', '[$&]'));
    expect(uit).toEqual({ ok: true, inhoud: 'a[$&]c' });
  });

  it('$-backtick wordt niet uitgebreid naar de tekst ervoor', () => {
    // Gemeten op de oude code: dit werd 'const a=const  x'.
    const uit = pasPatchToe('const a=1', patch('a=1', 'a=$` x'));
    expect(uit).toEqual({ ok: true, inhoud: 'const a=$` x' });
  });

  it('$1 blijft $1 — een agent die een regex schrijft houdt zijn code', () => {
    const uit = pasPatchToe('const r = OUD;', patch('OUD', "s.replace(/(\\d+)/, '$1px')"));
    expect(uit.ok).toBe(true);
    if (uit.ok) expect(uit.inhoud).toBe("const r = s.replace(/(\\d+)/, '$1px');");
  });
});

describe('de reden is te lezen voor het model', () => {
  it('zegt bij meerdere treffers wat het model moet doen', () => {
    const tekst = patchRedenTekst({ ok: false, reden: 'meerdere-treffers', treffers: 3 });
    expect(tekst).toContain('3x');
    expect(tekst).toMatch(/meer omliggende regels/);
  });

  it('en bij geen treffer dat de zoektekst er niet staat', () => {
    expect(patchRedenTekst({ ok: false, reden: 'niet-gevonden', treffers: 0 }))
      .toContain('staat niet in het bestand');
  });
});

describe('de uitvoer die het model terugkrijgt', () => {
  it('korte uitvoer gaat er ongewijzigd door', () => {
    expect(laatsteUitvoer('  2 tests, 0 failures  ')).toBe('2 tests, 0 failures');
  });

  it('bij lange uitvoer blijft het EINDE staan, niet het begin', () => {
    // Zo ziet een testrun eruit: banner bovenaan, de fout onderaan.
    const ruis = 'RUN v3.2.7 /repo\n'.repeat(500);
    const fout = 'FAIL  src/thing.test.ts > het klopt niet\nAssertionError: expected 1 to be 2';
    const ruw = `${ruis}${fout}`;

    // Het venster is hier net zo groot als de fout zelf, zodat "het einde"
    // ook echt alleen het einde kan zijn.
    const uit = laatsteUitvoer(ruw, fout.length + 4);
    expect(uit).toContain('AssertionError: expected 1 to be 2');
    expect(uit).not.toContain('RUN v3.2.7');

    // En het bewijs dat deze test de oude code afkeurt: die nam de eerste
    // tekens, en daar staat de fout niet in.
    expect(ruw.slice(0, fout.length + 4)).not.toContain('AssertionError');

    // Met een ruimer venster mag er banner bij staan — dat is geen fout, als
    // de fout zelf er maar in zit.
    expect(laatsteUitvoer(ruw, 4000)).toContain('AssertionError: expected 1 to be 2');
  });

  it('en zegt dat er iets is weggelaten', () => {
    const uit = laatsteUitvoer('a'.repeat(5000), 100);
    expect(uit).toMatch(/tekens eerder weggelaten/);
    expect(uit.length).toBeLessThan(200);
  });

  it('knipt niet midden in de laatste regel als dat te vermijden is', () => {
    const uit = laatsteUitvoer(`${'x'.repeat(300)}\nde laatste regel\n`, 60);
    expect(uit.endsWith('de laatste regel')).toBe(true);
  });
});

describe('de agent kan zijn eigen controle afmaken', () => {
  it('de tijdslimiet haalt de eigen testsuite', () => {
    // `npx vitest run` op deze repo duurde 89,8 s (8 nov 2026, 3266 tests in
    // 432 bestanden). Met de oude 60 liep de verificatiestap altijd af, en
    // een afgelopen commando leest voor het model als een kapotte build.
    expect(COMMANDO_LIMIET_S).toBeGreaterThan(90);
    // Ruim, zodat een koude cache of een tragere machine er ook in valt.
    expect(COMMANDO_LIMIET_S).toBeGreaterThanOrEqual(180);
  });
});
