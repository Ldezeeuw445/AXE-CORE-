/**
 * De zijbalk (3 dec). Puur te toetsen: de indeling, de ladder-beslissing,
 * zoeken, het klembordfilter. De bedrading (Rust-opdrachten, route-
 * allowlist, pagina) bewijzen we door de bron te lezen — dezelfde aanpak als
 * randPaneel.test.ts, want de suite draait zonder DOM.
 */
import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { TOOL_TIERS } from '@/domain/tools/riskTiers';
import {
  MAC_ACTIES, OPEN_ITEMS, SECTIES, STANDAARD_INDELING, kiesDezeMac, klembordRegel, leesRecenteBestanden,
  magInGeschiedenis, moetBevestigen, normaliseerIndeling, verplaats, voegToeAanKlembord, wisselIngeklapt,
  wisselVerborgen, zichtbareSecties, zoek, zoekScore, type ZoekItem,
} from './zijbalk';

const ROOT = join(__dirname, '..', '..', '..');
const lees = (p: string) => readFileSync(join(ROOT, p), 'utf8');

describe('indeling', () => {
  it('een lege of kapotte opslag geeft de standaard', () => {
    expect(normaliseerIndeling(null)).toEqual(STANDAARD_INDELING);
    expect(normaliseerIndeling('rommel')).toEqual(STANDAARD_INDELING);
  });

  it('onbekende en dubbele secties vallen weg; nieuwe secties komen achteraan', () => {
    const ind = normaliseerIndeling({ volgorde: ['mac', 'mac', 'bestaatniet', 'claude'], verborgen: ['open', 'x'], vast: true });
    expect(ind.volgorde.slice(0, 2)).toEqual(['mac', 'claude']);
    expect([...ind.volgorde].sort()).toEqual([...SECTIES].sort());
    expect(ind.verborgen).toEqual(['open']);
    expect(ind.vast).toBe(true);
  });

  it('verplaatsen wisselt met de buur en doet aan de rand niets', () => {
    const omlaag = verplaats(STANDAARD_INDELING, 'claude', 1);
    expect(omlaag.volgorde.slice(0, 2)).toEqual(['mac', 'claude']);
    expect(verplaats(STANDAARD_INDELING, 'claude', -1)).toBe(STANDAARD_INDELING);
    const laatste = SECTIES[SECTIES.length - 1];
    expect(verplaats(STANDAARD_INDELING, laatste, 1)).toBe(STANDAARD_INDELING);
  });

  it('verbergen haalt een sectie uit beeld, nogmaals wisselen zet hem terug', () => {
    const weg = wisselVerborgen(STANDAARD_INDELING, 'agents');
    expect(zichtbareSecties(weg)).not.toContain('agents');
    expect(zichtbareSecties(wisselVerborgen(weg, 'agents'))).toContain('agents');
    expect(wisselIngeklapt(STANDAARD_INDELING, 'mac').ingeklapt).toEqual(['mac']);
  });
});

describe('moetBevestigen — de ladder beslist, niet de knop', () => {
  it('elke actie in de zijbalk staat op de ladder', () => {
    for (const a of MAC_ACTIES) expect(TOOL_TIERS[a.tool], a.id).toBeDefined();
  });

  it('observe vraagt nooit', () => {
    expect(moetBevestigen('files.search', 'getypt')).toBe(false);
  });

  it('safe_execute: een klik op een benoemde knop is genoeg, getypt vraagt', () => {
    expect(moetBevestigen('app.open', 'knop')).toBe(false);
    expect(moetBevestigen('app.open', 'getypt')).toBe(true);
    expect(moetBevestigen('app.open', 'getypt', true)).toBe(false);
  });

  it('een vrije terminal-opdracht vraagt altijd, ook onthouden en ook als knop', () => {
    expect(moetBevestigen('terminal.free', 'knop')).toBe(true);
    expect(moetBevestigen('terminal.free', 'knop', true)).toBe(true);
    expect(moetBevestigen('files.write', 'knop', true)).toBe(true);
  });

  it('een tool die niemand indeelde draait niet', () => {
    expect(() => moetBevestigen('mac.alles_mag', 'knop')).toThrow(/not on the risk ladder/);
  });
});

describe('kiesDezeMac', () => {
  const online = [{ id: 'mac-mini' }, { id: 'imac' }];
  it('de Mac waar je achter zit wint, ook van de voorkeur', () => {
    expect(kiesDezeMac(online, 'iMac.local', 'mac-mini')?.id).toBe('imac');
  });
  it('zonder eigen worker: de voorkeur', () => {
    expect(kiesDezeMac(online, 'macbook', 'mac-mini')?.id).toBe('mac-mini');
  });
  it('twee en geen keuze = niet raden', () => {
    expect(kiesDezeMac(online, null, null)).toBeNull();
    expect(kiesDezeMac([{ id: 'imac' }], null, null)?.id).toBe('imac');
  });
});

describe('zoeken', () => {
  const items: ZoekItem[] = [
    { soort: 'tab', id: '/managers', titel: 'Managers' },
    { soort: 'open', id: 'mail', titel: 'Mail', woorden: ['gmail'] },
    { soort: 'bestand', id: '/a', titel: 'format.md' },
    { soort: 'actie', id: 'mute', titel: 'Mute', woorden: ['geluid'] },
  ];
  it('begin van de titel boven ergens erin', () => {
    expect(zoek(items, 'ma').map((i) => i.id)).toEqual(['mail', '/managers', '/a']);
  });
  it('zoekwoorden tellen mee, accenten niet', () => {
    expect(zoek(items, 'géluid')[0].id).toBe('mute');
    expect(zoekScore(items[1], 'gmail')).toBeGreaterThan(0);
  });
  it('leeg zoeken geeft niets', () => {
    expect(zoek(items, '  ')).toEqual([]);
  });
});

describe('klembord', () => {
  it('sleutels, tokens en wachtwoorden komen er nooit in', () => {
    const nee = [
      'sk-ant-api03-abcdefghijklmnopqrstuvwxyz012345',
      'sk_live_51HxYzAbCdEfGhIjKlMnOp',
      'eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxMjM0NTY3ODkwIn0.abc',
      'ghp_abcdefghijklmnopqrstuvwxyz0123456789',
      'OPENAI_API_KEY=sk-abc123def456',
      'password: hunter2hunter2',
      '-----BEGIN OPENSSH PRIVATE KEY-----\nabc',
      '3f9a1c0be47d2a5f8e6b1c3d9a0f7e2b',
      'Zx8kP2mQ9vL4nR7tY1wB3cF6',
    ];
    for (const t of nee) expect(magInGeschiedenis(t), t).toBe(false);
  });

  it('gewone tekst, paden en links wel', () => {
    for (const t of ['Bel Jan om 3 uur', '/Users/luka/AXE-CORE-/ECOSYSTEM.md', 'https://axeheadquarters.com/northsea?tab=deals', 'git status']) {
      expect(magInGeschiedenis(t), t).toBe(true);
    }
  });

  it('nieuw bovenaan, dubbel schuift omhoog, nooit langer dan 25', () => {
    expect(voegToeAanKlembord(['b', 'a'], 'a')).toEqual(['a', 'b']);
    const l = ['x'];
    expect(voegToeAanKlembord(l, 'x')).toBe(l);
    const vol = Array.from({ length: 25 }, (_, i) => `regel ${i}`);
    expect(voegToeAanKlembord(vol, 'nieuw')).toHaveLength(25);
  });

  it('een lang item past op één regel', () => {
    expect(klembordRegel('a\n\n b', 70)).toBe('a b');
    expect(klembordRegel('x'.repeat(100), 10)).toHaveLength(10);
  });
});

describe('leesRecenteBestanden', () => {
  it('slaat verborgen, Library en dubbele paden over', () => {
    const ruw = ['/Users/l/Documents/plan.pdf', '/Users/l/.zshrc', '/Users/l/Library/Caches/x', '/Users/l/Documents/plan.pdf', 'rommel', '/Users/l/Desktop/foto.png'].join('\n');
    expect(leesRecenteBestanden(ruw)).toEqual([
      { pad: '/Users/l/Documents/plan.pdf', naam: 'plan.pdf', map: 'Documents' },
      { pad: '/Users/l/Desktop/foto.png', naam: 'foto.png', map: 'Desktop' },
    ]);
  });
});

describe('bedrading', () => {
  it('de drie nieuwe Rust-opdrachten bestaan én zijn geregistreerd', () => {
    const lib = lees('src-tauri/src/lib.rs');
    for (const c of ['klembord_lees', 'recente_bestanden', 'schermafbeelding']) {
      expect(lib).toContain(`fn ${c}`);
      expect(lib).toContain(`${c},`);
    }
  });

  it('elke tab die de zijbalk opent staat op de allowlist van het hoofdvenster', () => {
    const deeplink = lees('src/infrastructure/gateways/installOverlayDeeplink.ts');
    expect(deeplink).toContain('NAV_ITEMS.map((n) => n.path)');
    const nav = lees('src/domain/navRegistry.ts');
    for (const it of OPEN_ITEMS) {
      if (it.doel.soort === 'route') expect(nav, it.id).toContain(`path: '${it.doel.route}'`);
    }
  });

  it('de pagina laat de ladder beslissen en loopt via de bestaande relay', () => {
    const pagina = lees('src/presentation/pages/FloatPaneel.tsx');
    expect(pagina).toContain('moetBevestigen(tool, aanleiding)');
    const gw = lees('src/infrastructure/gateways/zijbalkMac.ts');
    expect(gw).toContain('dispatchComputerTask');
    expect(gw).toContain("'axe://open-route'");
    expect(gw).not.toMatch(/from\s+['"]node:child_process['"]/);
  });

  it('het schakelwoord voor slapen is hetzelfde als in Rust', () => {
    expect(lees('src/infrastructure/gateways/zijbalkMac.ts')).toContain("'slapen-mag'");
    expect(lees('src-tauri/src/notchknoppen.rs')).toContain('"slapen-mag"');
  });
});
