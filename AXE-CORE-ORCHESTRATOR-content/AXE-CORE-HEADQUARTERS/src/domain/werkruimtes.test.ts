import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import {
  bewaardAntwoordW, klaarAntwoordW, lijstAntwoordW, naamVan, onbekendAntwoord, slugVan,
  werkruimteOpdracht, type Werkruimte,
} from './werkruimtes';

/**
 * Werkruimtes (Rowline, 3 dec): "zet mijn NorthSea-werkruimte klaar".
 * De parse en de antwoorden zijn echt getoetst; dat de chat en de pagina de
 * beurt ook aankoppelen wordt -- zoals bij de notch -- bewezen door de bron
 * te lezen, want deze suite draait zonder DOM en zonder Tauri.
 */

const hier = dirname(fileURLToPath(import.meta.url));
const lees = (p: string) => readFileSync(resolve(hier, p), 'utf8');

const w = (naam: string, extra: Partial<Werkruimte> = {}): Werkruimte =>
  ({ id: slugVan(naam), naam, vensters: [], apps: [], op: 1, ...extra });

describe('de werkruimte-opdracht', () => {
  it('"zet mijn northsea-werkruimte klaar" in al zijn vormen', () => {
    expect(werkruimteOpdracht('zet mijn northsea-werkruimte klaar')).toEqual({ soort: 'klaar', naam: 'Northsea' });
    expect(werkruimteOpdracht('zet northsea werkruimte klaar')).toEqual({ soort: 'klaar', naam: 'Northsea' });
    expect(werkruimteOpdracht('zet mijn werkruimte northsea klaar')).toEqual({ soort: 'klaar', naam: 'Northsea' });
    expect(werkruimteOpdracht('northsea-werkruimte klaarzetten')).toEqual({ soort: 'klaar', naam: 'Northsea' });
    expect(werkruimteOpdracht('open my workspace focus')).toEqual({ soort: 'klaar', naam: 'Focus' });
  });

  it('bewaar, weg en lijst', () => {
    expect(werkruimteOpdracht('bewaar dit als werkruimte Focus')).toEqual({ soort: 'bewaar', naam: 'Focus' });
    expect(werkruimteOpdracht('sla dit op als werkruimte Ochtend')).toEqual({ soort: 'bewaar', naam: 'Ochtend' });
    expect(werkruimteOpdracht('save this as workspace Focus')).toEqual({ soort: 'bewaar', naam: 'Focus' });
    expect(werkruimteOpdracht('vergeet werkruimte Focus')).toEqual({ soort: 'weg', naam: 'Focus' });
    expect(werkruimteOpdracht('verwijder mijn werkruimte Ochtend')).toEqual({ soort: 'weg', naam: 'Ochtend' });
    expect(werkruimteOpdracht('welke werkruimtes zijn er')).toEqual({ soort: 'lijst' });
    expect(werkruimteOpdracht('mijn werkruimtes')).toEqual({ soort: 'lijst' });
  });

  it('laat andere zinnen met rust -- "werkruimte" is het vangwoord', () => {
    expect(werkruimteOpdracht('open northsea')).toBeNull();
    expect(werkruimteOpdracht('zet mijn notities klaar')).toBeNull();
    expect(werkruimteOpdracht('bewaar https://x.com in Tools: iets')).toBeNull();
    expect(werkruimteOpdracht('hoe laat is het')).toBeNull();
  });

  it('namen en slugs zijn voorspelbaar', () => {
    expect(slugVan('NorthSea Deals')).toBe('northsea-deals');
    expect(naamVan('northsea-werkruimte')).toBe('Northsea');
    expect(naamVan('focus workspace')).toBe('Focus');
  });
});

describe('de antwoorden', () => {
  it('lijst, bewaard, klaar en onbekend', () => {
    expect(lijstAntwoordW([])).toContain('nog geen werkruimtes');
    expect(lijstAntwoordW([w('Focus'), w('NorthSea')])).toContain('Focus, NorthSea');
    expect(bewaardAntwoordW(w('Focus', { pagina: '/chats', vensters: ['pet', 'paneel'] }))).toContain('Focus');
    expect(klaarAntwoordW(w('Focus', { apps: [{ id: 'trading-os' }] }))).toContain('trading-os');
    expect(onbekendAntwoord('X', [w('Focus')])).toContain('Focus');
  });
});

describe('de werkruimtes zijn aangesloten, niet alleen gebouwd', () => {
  const sphere = lees('../presentation/store/installSpherePresent.ts');
  const pagina = lees('../presentation/pages/AllesPage.tsx');
  const toepassing = lees('../application/axe/werkruimtes.ts');

  it('de chat-router kent de beurt', () => {
    expect(sphere).toContain('werkruimteBeurt');
    /* Los van het woord "from": de laag-test (architecture.test.ts) leest
       ruwe bron en zou zo'n letterlijke import-tekst hier als echte import
       zien -- een nep-kruising in een domain-test. */
    expect(sphere).toContain('application/axe/werkruimtes');
  });

  it('de Everything-pagina toont en gebruikt ze', () => {
    expect(pagina).toContain('haalWerkruimtes');
    expect(pagina).toContain('zetKlaar');
    expect(pagina).toContain('bewaarWerkruimte');
  });

  it('de toepassing slaat op in user_settings en zet echt terug', () => {
    expect(toepassing).toContain('axe_werkruimtes_v1');
    expect(toepassing).toContain('openZwevend');
    expect(toepassing).toContain('openEigenApp');
    expect(toepassing).toContain('window.location.hash');
  });
});
