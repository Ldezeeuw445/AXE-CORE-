import { describe, expect, it } from 'vitest';
import {
  bijVergrendelen,
  magProberen,
  MAX_POGINGEN,
  naPoging,
  POGING_RUST_MS,
  weigerTekst,
  type OntgrendelStand,
} from './ontgrendelBeleid';

const KLAAR: OntgrendelStand = {
  opSlot: true,
  wachtwoord: true,
  toegankelijkheid: true,
  pogingen: 0,
  laatstePoging: 0,
};

describe('alles klaar: dan mag het', () => {
  it('geen weigering', () => {
    expect(magProberen(KLAAR)).toBeNull();
  });
});

describe('wat een poging tegenhoudt', () => {
  it('geen wachtwoord bewaard', () => {
    expect(magProberen({ ...KLAAR, wachtwoord: false })).toBe('geen-wachtwoord');
  });

  it('geen Accessibility', () => {
    expect(magProberen({ ...KLAAR, toegankelijkheid: false })).toBe('geen-toegankelijkheid');
  });

  it('scherm staat open — dan valt er niets te ontgrendelen', () => {
    expect(magProberen({ ...KLAAR, opSlot: false })).toBe('scherm-open');
  });

  it('en de volgorde is die van wat je eraan kunt doen', () => {
    // Alles mis tegelijk: dan hoort hij het instelbare te horen, niet de
    // stand van het moment. Wie "te snel" hoort terwijl er nog geen
    // wachtwoord staat, zoekt de fout de verkeerde kant op.
    const alles: OntgrendelStand = {
      opSlot: false, wachtwoord: false, toegankelijkheid: false,
      pogingen: 99, laatstePoging: Date.now(),
    };
    expect(magProberen(alles)).toBe('geen-wachtwoord');
    expect(magProberen({ ...alles, wachtwoord: true })).toBe('geen-toegankelijkheid');
    expect(magProberen({ ...alles, wachtwoord: true, toegankelijkheid: true })).toBe('scherm-open');
  });
});

describe('niet blijven proberen', () => {
  it('na MAX_POGINGEN is het op', () => {
    // Dit is waar dit bestand voor bestaat. macOS telt mislukte pogingen op
    // het inlogvenster: eerst vertraging, en met bepaald beleid gaat het
    // account op slot. Een functie om sneller binnen te komen mag je niet
    // buitensluiten.
    expect(magProberen({ ...KLAAR, pogingen: MAX_POGINGEN - 1 })).toBeNull();
    expect(magProberen({ ...KLAAR, pogingen: MAX_POGINGEN })).toBe('pogingen-op');
    expect(magProberen({ ...KLAAR, pogingen: MAX_POGINGEN + 5 })).toBe('pogingen-op');
  });

  it('en niet sneller dan de rustpauze', () => {
    const nu = 1_000_000;
    expect(magProberen({ ...KLAAR, laatstePoging: nu - 1 }, nu)).toBe('te-snel');
    expect(magProberen({ ...KLAAR, laatstePoging: nu - POGING_RUST_MS + 1 }, nu)).toBe('te-snel');
    expect(magProberen({ ...KLAAR, laatstePoging: nu - POGING_RUST_MS }, nu)).toBeNull();
  });

  it('de rustpauze hier is ruimer dan de harde ondergrens in Rust (3000 ms)', () => {
    // Rust bewaakt de ondergrens; deze kant hoort er niet net onder te gaan
    // zitten, want dan weigert de Rust-kant en lijkt het alsof het niet werkt.
    expect(POGING_RUST_MS).toBeGreaterThan(3000);
  });
});

describe('de teller', () => {
  it('loopt op bij een mislukte poging', () => {
    const na = naPoging(KLAAR, false, 5000);
    expect(na.pogingen).toBe(1);
    expect(na.laatstePoging).toBe(5000);
  });

  it('en gaat terug naar nul als het lukte', () => {
    // Anders telt een geslaagde ontgrendeling mee tegen de volgende keer.
    const na = naPoging({ ...KLAAR, pogingen: 2 }, true, 5000);
    expect(na.pogingen).toBe(0);
  });

  it('en begint schoon zodra het scherm opnieuw op slot gaat', () => {
    // Vergrendelen is iets wat alleen een mens veroorzaakt. Dat telt dus als
    // "iemand probeert het opnieuw" en niet als een lus die zichzelf voedt.
    const op = { ...KLAAR, opSlot: false, pogingen: MAX_POGINGEN, laatstePoging: 9999 };
    const opnieuw = bijVergrendelen(op);
    expect(opnieuw.pogingen).toBe(0);
    expect(opnieuw.laatstePoging).toBe(0);
    expect(opnieuw.opSlot).toBe(true);
    expect(magProberen(opnieuw)).toBeNull();
  });
});

describe('elke weigering zegt wat je eraan kunt doen', () => {
  it('geen enkele tekst is een doodlopend "dat kan niet"', () => {
    const redenen = ['scherm-open', 'geen-wachtwoord', 'geen-toegankelijkheid', 'pogingen-op', 'te-snel'] as const;
    for (const r of redenen) {
      const t = weigerTekst(r);
      expect(t.length, `${r} heeft geen tekst`).toBeGreaterThan(20);
      expect(t.toLowerCase()).not.toMatch(/^(cannot|can't|failed)\b/);
    }
  });

  it('en noemt bij Accessibility waar die knop staat', () => {
    expect(weigerTekst('geen-toegankelijkheid')).toContain('Accessibility');
  });
});
