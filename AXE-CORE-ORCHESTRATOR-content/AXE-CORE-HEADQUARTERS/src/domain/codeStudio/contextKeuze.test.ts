import { describe, expect, it } from 'vitest';
import { importKandidaten, kiesVerwanteBestanden, zoektermenUit } from './contextKeuze';

/**
 * Punt 4.3c uit `BOUWLIJST.md`.
 *
 * De oude `gatherContext` bouwde één zoekopdracht uit een regex op
 * CamelCase-namen, en als die niets vond uit **de eerste vier woorden van de
 * instructie**. De tests hieronder gebruiken daarom instructies zoals Luka ze
 * echt typt — Nederlands, zonder nette componentnaam vooraan — want precies
 * daar sloeg de oude weg om in "zoek op `maak de knop in`".
 */

const termen = (s: string) => zoektermenUit(s).map((t) => t.term);

describe('zoektermen uit een instructie zoals hij echt getypt wordt', () => {
  it('een Nederlandse zin zonder componentnaam levert de inhoudswoorden, geen lidwoorden', () => {
    const uit = termen('maak de knop in de statusbalk wat smaller');
    expect(uit).toContain('statusbalk');
    expect(uit).toContain('knop');
    // Dit is wat de oude weg opleverde: 'maak de knop in' als zoekopdracht.
    expect(uit).not.toContain('maak');
    expect(uit).not.toContain('de');
    expect(uit).not.toContain('in');
  });

  it('een pad is het zekerste wat je kunt hebben en staat dus vooraan', () => {
    const uit = zoektermenUit('kijk in src/domain/overlay/notchMaten.ts waarom de notch te laag is');
    expect(uit[0]).toEqual({ term: 'src/domain/overlay/notchMaten.ts', soort: 'pad' });
  });

  it('een losse bestandsnaam telt ook als pad', () => {
    expect(termen('de hoogte staat fout in notchMaten.ts')).toContain('notchMaten.ts');
  });

  it('wat tussen quotes staat is letterlijke tekst om te zoeken', () => {
    const uit = zoektermenUit('de knop "Sync now" moet groen worden');
    expect(uit.find((t) => t.soort === 'citaat')?.term).toBe('Sync now');
  });

  it('een CSS-variabele blijft heel', () => {
    expect(termen('--axe-notch-h staat op de verkeerde waarde')).toContain('--axe-notch-h');
  });

  it('identifiers worden herkend, ook zonder Page/Service-achtervoegsel', () => {
    // De oude regex eiste zo'n achtervoegsel; `applyPatch` en `notch_hoogte`
    // vielen daarbuiten en werden dus nooit gevonden.
    const uit = termen('applyPatch moet null geven bij twee treffers');
    expect(uit).toContain('applyPatch');
    expect(termen('de kolom notch_hoogte klopt niet')).toContain('notch_hoogte');
  });

  it('paden gaan voor citaten, citaten voor namen, namen voor losse woorden', () => {
    const uit = zoektermenUit('in src/a/b.ts staat "Open groot" en applyPatch doet iets raars');
    const soorten = uit.map((t) => t.soort);
    expect(soorten.indexOf('pad')).toBeLessThan(soorten.indexOf('citaat'));
    expect(soorten.indexOf('citaat')).toBeLessThan(soorten.indexOf('naam'));
  });

  it('een instructie zonder enig aanknopingspunt levert liever niets dan ruis', () => {
    // Eerlijker dan vier stopwoorden: de aanroeper weet dan dat zoeken geen
    // zin heeft en kan op de imports leunen.
    expect(zoektermenUit('doe dat even voor mij')).toEqual([]);
  });

  it('nooit meer dan het maximum', () => {
    expect(zoektermenUit('alpha bravo charlie delta echo foxtrot golf hotel india', 4)).toHaveLength(4);
  });
});

describe('de imports van het open bestand', () => {
  const inhoud = `
    import { useState } from 'react';
    import { notchMaten } from '@/domain/overlay/notchMaten';
    import { NotchResultaat } from './NotchResultaat';
    import { iets } from '../gateways/zwevendeVensters';
    const x = require('@/domain/codeStudio/boomFilter');
  `;

  it('pakt eigen code en laat pakketten liggen', () => {
    const uit = importKandidaten('src/presentation/components/overlay/AxeOverlayNotch.tsx', inhoud);
    expect(uit.some((p) => p.includes('react'))).toBe(false);
    expect(uit).toContain('src/domain/overlay/notchMaten.ts');
  });

  it('lost een relatieve import op tegen de map van het open bestand', () => {
    const uit = importKandidaten('src/presentation/components/overlay/AxeOverlayNotch.tsx', inhoud);
    expect(uit).toContain('src/presentation/components/overlay/NotchResultaat.tsx');
    expect(uit).toContain('src/presentation/components/gateways/zwevendeVensters.ts');
  });

  it('probeert meerdere extensies, want een import heeft er geen', () => {
    const uit = importKandidaten('src/a/b.ts', "import x from './c';");
    expect(uit).toEqual(['src/a/c.ts', 'src/a/c.tsx', 'src/a/c/index.ts', 'src/a/c/index.tsx']);
  });

  it('verzint geen @/-pad als het open bestand niet onder src staat', () => {
    const uit = importKandidaten('scripts/iets.mjs', "import a from '@/domain/x';");
    expect(uit).toEqual([]);
  });

  it('noemt het open bestand niet als zijn eigen verwante bestand', () => {
    const uit = importKandidaten('src/a/b.ts', "import x from './b';");
    expect(uit).not.toContain('src/a/b.ts');
  });
});

describe('welke treffers het model krijgt', () => {
  it('meer verschillende termen wint van meer regels', () => {
    const treffers = [
      // één term, vijf keer geraakt
      ...Array.from({ length: 5 }, () => ({ file: 'src/veel.ts', term: 'autopilot' })),
      // twee termen, twee keer geraakt
      { file: 'src/raak.ts', term: 'autopilot' },
      { file: 'src/raak.ts', term: 'StatusStrip' },
    ];
    expect(kiesVerwanteBestanden(treffers, { max: 1 })).toEqual(['src/raak.ts']);
  });

  it('sluit het open bestand en de imports uit, zodat context niet dubbel gaat', () => {
    const treffers = [
      { file: 'src/open.ts', term: 'x' },
      { file: 'src/al-gelezen.ts', term: 'x' },
      { file: 'src/nieuw.ts', term: 'x' },
    ];
    expect(kiesVerwanteBestanden(treffers, { uitsluiten: ['src/open.ts', 'src/al-gelezen.ts'] }))
      .toEqual(['src/nieuw.ts']);
  });

  it('laat node_modules en .git liggen', () => {
    const treffers = [
      { file: 'node_modules/iets/index.js', term: 'x' },
      { file: '.git/COMMIT_EDITMSG', term: 'x' },
      { file: 'src/echt.ts', term: 'x' },
    ];
    expect(kiesVerwanteBestanden(treffers)).toEqual(['src/echt.ts']);
  });

  it('bij gelijke stand wint het kortste pad', () => {
    const treffers = [
      { file: 'src/a/b/c/diep/weggestopt.ts', term: 'x' },
      { file: 'src/kort.ts', term: 'x' },
    ];
    expect(kiesVerwanteBestanden(treffers, { max: 1 })).toEqual(['src/kort.ts']);
  });

  it('geeft nooit meer dan het maximum', () => {
    const treffers = Array.from({ length: 10 }, (_, i) => ({ file: `src/f${i}.ts`, term: 'x' }));
    expect(kiesVerwanteBestanden(treffers, { max: 3 })).toHaveLength(3);
  });

  it('geen treffers is geen fout', () => {
    expect(kiesVerwanteBestanden([])).toEqual([]);
  });
});
