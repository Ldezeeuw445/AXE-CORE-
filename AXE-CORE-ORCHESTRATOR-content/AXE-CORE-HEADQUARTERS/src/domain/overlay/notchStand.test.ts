import { describe, expect, it } from 'vitest';
import {
  groeit,
  notchStand,
  notchVenster,
  NOTCH_STANDEN,
  PEEK_EXTRA_H,
  type StandSignalen,
} from './notchStand';
import { HANDVAT_BREEDTE, HANDVAT_HOOGTE, NOTCH_HOOGTE, PIL_BREEDTE, PIL_HOOGTE, notchMaten } from './notchMaten';

const RUST: StandSignalen = { handvat: false, open: false, groot: false, peek: false, hover: false };
const M = notchMaten(2560, 1440);

describe('in rust is de notch een pil, geen balk', () => {
  it('niets aan de hand = pil', () => {
    // Dit is de hele wijziging van 1 dec. Vóór deze dag was er geen pil: de
    // rusttoestand was de strook van 80x900+, met vijf knoppen en een
    // statuswoord, altijd. Faalt deze regel, dan is de notch weer een balk.
    expect(notchStand(RUST)).toBe('pil');
  });

  it('en dan is het venster de maat van een MacBook-notch', () => {
    const v = notchVenster('pil', M);
    expect(v).toEqual({ b: PIL_BREEDTE, h: PIL_HOOGTE });
    // Kleiner dan de strook in beide richtingen, anders is het geen pil.
    expect(v.b).toBeLessThan(M.b);
    expect(v.h).toBeLessThan(M.inklapH);
  });

  it('op elk scherm dezelfde pil: hij hoort bij de hardware, niet bij de resolutie', () => {
    for (const [b, h] of [[1440, 900], [2560, 1440], [3840, 2160], [800, 600]]) {
      expect(notchMaten(b, h).pilB).toBe(PIL_BREEDTE);
      expect(notchMaten(b, h).pilH).toBe(PIL_HOOGTE);
    }
  });
});

describe('wat de pil laat uitrekken', () => {
  it('een peek', () => {
    expect(notchStand({ ...RUST, peek: true })).toBe('strook');
  });

  it('de muis erop', () => {
    expect(notchStand({ ...RUST, hover: true })).toBe('strook');
  });

  it('en de goedkeuring deelt die vlag, want ze delen de strook', () => {
    // AxeOverlayNotch meldt `peek || okStrook` als één signaal. Dat is met
    // opzet: een peek duurt 5 s (PEEK_MS), een goedkeuring blijft tot Luka
    // hem afhandelt, maar ze staan in dezelfde strook onder de balk en kosten
    // dus dezelfde extra hoogte. Twee vlaggen voor één strook zou betekenen
    // dat twee plekken moeten blijven kloppen -- en de fout die dat oplevert
    // is een notch die na vijf seconden terugkrimpt over een goedkeuring heen.
    expect(notchStand({ ...RUST, peek: true })).toBe('strook');
  });

  it('en de strook zakt verder uit voor de peek-regel, maar niet voor de goedkeuring', () => {
    // De OkStrook staat binnen de 80px; een peek komt eronder.
    expect(notchVenster('strook', M, true).h).toBe(NOTCH_HOOGTE + PEEK_EXTRA_H);
    expect(notchVenster('strook', M, false).h).toBe(NOTCH_HOOGTE);
  });

  it('compact en groot zakken niet extra uit voor een peek', () => {
    // Daar staat de peek ín het paneel. Extra hoogte gaf een lege strook.
    expect(notchVenster('compact', M, true).h).toBe(M.compactH);
    expect(notchVenster('groot', M, true).h).toBe(M.uitklapH);
  });
});

describe('het handvat wint van alles', () => {
  it('ook van een goedkeuring, een peek en de muis samen', () => {
    // Luka klikte hem zelf weg. Zou een melding hem terugduwen, dan is
    // wegklikken geen keuze maar een suggestie.
    expect(notchStand({ handvat: true, open: true, groot: true, peek: true, hover: true })).toBe('handvat');
    expect(notchVenster('handvat', M)).toEqual({ b: HANDVAT_BREEDTE, h: HANDVAT_HOOGTE });
  });
});

describe('open gaat voor op hover', () => {
  it('open en compact blijft compact als je er met de muis op staat', () => {
    expect(notchStand({ ...RUST, open: true, hover: true })).toBe('compact');
  });

  it('open en groot blijft groot', () => {
    expect(notchStand({ ...RUST, open: true, groot: true, peek: true })).toBe('groot');
  });
});

describe('groeit of krimpt', () => {
  it('de standen staan van klein naar groot, want daar rekent groeit() mee', () => {
    const hoogtes = NOTCH_STANDEN.map((s) => notchVenster(s, M).h);
    for (let i = 1; i < hoogtes.length; i += 1) {
      expect(hoogtes[i], `${NOTCH_STANDEN[i]} moet hoger zijn dan ${NOTCH_STANDEN[i - 1]}`)
        .toBeGreaterThan(hoogtes[i - 1]!);
    }
  });

  it('pil naar strook groeit, strook naar pil niet', () => {
    expect(groeit('pil', 'strook')).toBe(true);
    expect(groeit('strook', 'pil')).toBe(false);
  });

  it('en dezelfde stand groeit niet, zodat er geen volgorde te kiezen valt', () => {
    for (const s of NOTCH_STANDEN) expect(groeit(s, s)).toBe(false);
  });
});
