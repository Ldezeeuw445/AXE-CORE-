import { describe, expect, it } from 'vitest';
import {
  BEGINSTAND,
  isStatusOpSlot,
  OP_SLOT_TOEGESTAAN,
  opSlotGeldt,
  magLuisterenOpSlot,
  magToolOpSlot,
  OP_SLOT_STATUS,
  opSlotAanVan,
  opSlotWeigering,
  standVan,
} from './opSlotBeleid';
import { TOOL_CATALOG } from '@/domain/tools/toolCatalog';
import type { LuisterBron } from './luisterBeleid';

describe('op slot luistert AXE alleen als je het aanzette', () => {
  it('standaard staat het uit, en dan opent niets de microfoon', () => {
    // Een microfoon die uit zichzelf meeluistert op een vergrendelde machine
    // zet je niet aan zonder dat iemand erom vroeg.
    for (const bron of ['wake', 'clap', 'mic-tik', 'sneltoets', 'auto'] as LuisterBron[]) {
      expect(magLuisterenOpSlot(bron, { aan: false, wakeAan: true, stand: 'op-slot' })).toBe(false);
    }
  });

  it('aan: alleen het wekwoord en klappen', () => {
    expect(magLuisterenOpSlot('wake', { aan: true, wakeAan: true, stand: 'op-slot' })).toBe(true);
    expect(magLuisterenOpSlot('clap', { aan: true, wakeAan: false, stand: 'op-slot' })).toBe(true);
  });

  it('niet via de mic-knop of de sneltoets: die bestaan niet op het inlogscherm', () => {
    expect(magLuisterenOpSlot('mic-tik', { aan: true, wakeAan: true, stand: 'op-slot' })).toBe(false);
    expect(magLuisterenOpSlot('sneltoets', { aan: true, wakeAan: true, stand: 'op-slot' })).toBe(false);
  });

  it('en het wekwoord alleen als het wekwoord zelf aanstaat', () => {
    expect(magLuisterenOpSlot('wake', { aan: true, wakeAan: false, stand: 'op-slot' })).toBe(false);
  });

  it('auto mag nergens, net als in luisterBeleid', () => {
    expect(magLuisterenOpSlot('auto', { aan: true, wakeAan: true, stand: 'op-slot' })).toBe(false);
  });

  it('de instelling is alleen aan bij een echte waarheid', () => {
    for (const ja of [true, 'true', 1, '1']) expect(opSlotAanVan(ja)).toBe(true);
    for (const nee of [false, 'false', 0, '0', '', null, undefined, 'ja']) {
      expect(opSlotAanVan(nee)).toBe(false);
    }
  });
});

describe('op slot staat het hele gereedschapsregister uit', () => {
  it('geen enkele tool uit de catalogus mag draaien', () => {
    expect(TOOL_CATALOG.length).toBeGreaterThan(0);
    for (const t of TOOL_CATALOG) {
      expect(magToolOpSlot(t.id), `${t.id} (gate ${t.gate}) mag niet op slot`).toBe(false);
    }
  });

  it('de toelatingslijst is leeg, en dat hoort zo', () => {
    // Staat hier zodat een naam erbij een bewuste daad is. Wie deze regel
    // rood ziet heeft iets toegelaten op een vergrendeld scherm en moet
    // opschrijven waarom.
    expect([...OP_SLOT_TOEGESTAAN]).toEqual([]);
  });

  it('ook een naam die nog niet bestaat valt dicht, niet open', () => {
    // Dit is het verschil tussen een toelatingslijst en een verbodslijst.
    // Een verbodslijst laat door wat niemand voorzag; die fout zie je pas als
    // het al gebeurd is.
    for (const verzonnen of ['iets_nieuws', 'harmless_lookup', '', 'READ_ONLY']) {
      expect(magToolOpSlot(verzonnen)).toBe(false);
    }
  });

  it('`gate: auto` is bewezen géén veilige grens — er zitten schrijvers tussen', () => {
    // Dit is de meting die het ontwerp bepaalde, en hij staat hier zodat hij
    // blijft kloppen. `auto` heet in toolCatalog.ts "read-only, or produces
    // only a reviewable artifact". Dat is een redelijke grens voor Luka aan
    // een open scherm, en geen grens voor wie er toevallig bij zijn bureau
    // staat: deze drie staan op auto en veranderen wel degelijk iets.
    const auto = new Set(TOOL_CATALOG.filter(t => t.gate === 'auto').map(t => t.id));
    for (const schrijver of ['obsidian_write', 'git_branch', 'git_pr']) {
      expect(auto.has(schrijver), `${schrijver} staat niet meer op auto — her-ijk deze aanname`).toBe(true);
      expect(magToolOpSlot(schrijver)).toBe(false);
    }
  });

  it('een goedkeuringskaart vragen is op slot erger dan weigeren', () => {
    // De kaart verschijnt ín de app, en die zit achter het inlogscherm. Zou
    // AXE er een vragen, dan hoort Luka "ik ben ermee bezig" terwijl er tot
    // hij ontgrendelt niets gebeurt.
    const gated = TOOL_CATALOG.filter(t => t.gate === 'approval');
    expect(gated.length).toBeGreaterThan(0);
    for (const t of gated) expect(magToolOpSlot(t.id)).toBe(false);
  });

  it('en hij zegt waaróm, niet "dat kan ik niet"', () => {
    const zin = opSlotWeigering('db_sql');
    expect(zin).toContain('db_sql');
    expect(zin.toLowerCase()).toContain('locked');
    // "Dat kan ik niet" is onwaar en laat Luka denken dat er iets stuk is.
    expect(zin.toLowerCase()).not.toMatch(/^i can't do that/);
  });
});

describe('wat er wél door de deur past', () => {
  it('vijf statusvragen, bij naam', () => {
    expect([...OP_SLOT_STATUS]).toEqual(['systeem', 'taken', 'wacht-aantal', 'markt', 'agenda']);
  });

  it('en niets daarbuiten', () => {
    for (const naam of OP_SLOT_STATUS) expect(isStatusOpSlot(naam)).toBe(true);
    // Lezen is niet hetzelfde als status. Zijn inbox voorlezen aan wie er
    // toevallig staat is geen status.
    for (const niet of ['berichten', 'bestanden', 'notities', 'rekeningen', 'db_read', 'local_read']) {
      expect(isStatusOpSlot(niet), `${niet} hoort niet door de deur`).toBe(false);
    }
  });
});

describe('een melding die we niet snappen telt als op slot', () => {
  it('open is alleen open bij een duidelijk signaal', () => {
    expect(standVan(false)).toBe('open');
    expect(standVan('open')).toBe('open');
    expect(standVan('unlocked')).toBe('open');
  });

  it('al het andere in een melding is op slot', () => {
    // Er is iets gemeten en we snappen het niet. Dan is dicht de veilige kant.
    for (const raar of [undefined, null, '', 'misschien', 0, {}, 'LOCKED', true]) {
      expect(standVan(raar)).toBe('op-slot');
    }
  });
});

describe('maar géén melding gehad is iets anders dan op slot', () => {
  it('de beginstand is onbekend, niet op slot', () => {
    expect(BEGINSTAND).toBe('onbekend');
  });

  it('en dan gelden de beperkingen niet', () => {
    // Dit is de stille regressie die deze test voorkomt. Zou `onbekend` als
    // `op-slot` tellen, dan weigert AXE zijn hele gereedschapsregister op
    // elke machine waar de meting niet draait -- terwijl Luka er gewoon
    // achter zit. Dat ziet eruit als "AXE is stuk", niet als een grens.
    expect(opSlotGeldt('onbekend')).toBe(false);
    expect(opSlotGeldt('open')).toBe(false);
    expect(opSlotGeldt('op-slot')).toBe(true);
  });

  it('en de microfoon gaat er ook niet van open', () => {
    // De andere kant van dezelfde fout: wél meeluisteren op een machine
    // waarvan we de stand niet kennen.
    for (const stand of ['onbekend', 'open'] as const) {
      expect(magLuisterenOpSlot('wake', { aan: true, wakeAan: true, stand })).toBe(false);
      expect(magLuisterenOpSlot('clap', { aan: true, wakeAan: true, stand })).toBe(false);
    }
  });
});
