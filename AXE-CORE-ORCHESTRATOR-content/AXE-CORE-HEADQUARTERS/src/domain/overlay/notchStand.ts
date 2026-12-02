/**
 * Welke vorm de notch nú heeft, en hoe groot zijn venster daarvoor moet zijn.
 *
 * ## Waarom dit een eigen bestand is
 *
 * Deze keuze stond als één regel in `FloatAxe.tsx`:
 *
 *     const height = handvat ? HANDVAT_HOOGTE : open ? (groot ? m.uitklapH :
 *       m.compactH) : m.inklapH + (peekAan ? PEEK_EXTRA_H : 0);
 *
 * Dat is vier beslissingen in één expressie, in een React-pagina, met
 * module-variabelen (`handvat`, `groot`, `peekAan`) als invoer. De suite
 * draait zonder DOM (`vitest.config.ts`: node), dus daar was geen enkel geval
 * van te toetsen — en bij vijf standen in plaats van vier is "welke wint van
 * welke" juist de hele logica.
 *
 * ## De volgorde, en waarom die zo is
 *
 *  1. `handvat` — Luka heeft hem zelf weggeklapt. Een expliciete keuze van de
 *     gebruiker wint van alles wat de app zelf bedenkt; anders zou een
 *     binnenkomende melding de notch terugduwen die hij net wegklikte.
 *  2. `open` — hij staat open omdat erin geklikt is. Groot of compact komt uit
 *     `notchGrootte.ts`.
 *  3. `peek` / `hover` — de strook: er is iets te zien, of je bent erheen
 *     gegaan.
 *  4. anders de pil: rust.
 *
 * `peek` dekt twee dingen die er hetzelfde uitzien en dat ook horen te doen:
 * een regel die vijf seconden uitzakt (`PEEK_MS`), en een goedkeuring die
 * blijft staan tot Luka hem afhandelt (`kiesOkStrook`). Ze delen dezelfde
 * strook onder de balk, dus dezelfde extra hoogte, en de component meldt ze al
 * als één signaal (`onPeekChange(peek || okStrook)`). Er een tweede vlag voor
 * maken zou betekenen dat twee plekken moeten blijven kloppen over één ding —
 * en dan kromp de notch na vijf seconden terug over een goedkeuring heen die
 * nog steeds op hem wacht.
 *
 * Geen DOM, geen Tauri: puur rekenen.
 */
import {
  HANDVAT_BREEDTE,
  HANDVAT_HOOGTE,
  type NotchMaten,
} from './notchMaten';

/** De vijf vormen, van klein naar groot. */
export const NOTCH_STANDEN = ['handvat', 'pil', 'strook', 'compact', 'groot'] as const;

export type NotchStand = (typeof NOTCH_STANDEN)[number];

/**
 * Zoveel zakt de dichte notch uit voor één peek-regel.
 *
 * Stond in `FloatAxe.tsx`, waar het de enige maat was die niet uit
 * `notchMaten` kwam.
 */
export const PEEK_EXTRA_H = 58;

/**
 * Hoe lang de schil erover doet om van pil naar strook te schuiven.
 *
 * Dit getal staat ook in de CSS (`--axe-notch-veer`). Twee getallen die gelijk
 * moeten lopen en dat niet afdwingen, lopen uit elkaar -- precies de val die
 * `--axe-notch-h` op drie plekken liet staan. Hier is de JS-kant de bron: hij
 * moet weten wanneer de schil klaar is met krimpen voordat hij het venster
 * verkleint. `notchVeerKlopt.test.ts` houdt de CSS eraan vast.
 */
export const PIL_VEER_MS = 260;

export interface StandSignalen {
  /** Luka klapte hem weg tot het handvat. Onthouden over herstarts. */
  handvat: boolean;
  /** Hij staat open (erin geklikt, of een commando van AXE). */
  open: boolean;
  /** Open én groot in plaats van compact (zie notchGrootte.ts). */
  groot: boolean;
  /**
   * Er staat iets onder de balk: een peek, of een goedkeuring die wacht.
   * Eén vlag, want het is één strook — zie de kop van dit bestand.
   */
  peek: boolean;
  /** De muis is op de notch. */
  hover: boolean;
}

export function notchStand(s: StandSignalen): NotchStand {
  if (s.handvat) return 'handvat';
  if (s.open) return s.groot ? 'groot' : 'compact';
  if (s.peek || s.hover) return 'strook';
  return 'pil';
}

export interface VensterMaat {
  b: number;
  h: number;
}

/**
 * Het venster dat bij een stand hoort.
 *
 * `peek` staat er los van de stand in, omdat alleen de strook een peek-regel
 * laat uitzakken: in compact en groot staat de peek binnen het paneel en zou
 * extra hoogte een lege strook onderaan geven.
 */
export function notchVenster(stand: NotchStand, m: NotchMaten, peek = false): VensterMaat {
  switch (stand) {
    case 'handvat':
      return { b: HANDVAT_BREEDTE, h: HANDVAT_HOOGTE };
    case 'pil':
      return { b: m.pilB, h: m.pilH };
    case 'strook':
      return { b: m.b, h: m.inklapH + (peek ? PEEK_EXTRA_H : 0) };
    case 'compact':
      return { b: m.b, h: m.compactH };
    case 'groot':
      return { b: m.b, h: m.uitklapH };
  }
}

/**
 * Groeit de notch, of krimpt hij?
 *
 * Dit bepaalt de volgorde van twee dingen die niet samen kunnen. Het venster
 * verandert in één keer (`dock_notch_frame`); de schil erbinnen schuift met
 * een CSS-overgang. Groeit hij, dan moet het venster éérst groot zijn, anders
 * loopt de schil tegen een rand van 190px en zie je hem knippen in plaats van
 * uitrekken. Krimpt hij, dan moet de schil éérst klein zijn, anders staat er
 * een frame lang een pil-groot venster met een strook-brede schil erin.
 *
 * Het is dus niet "mooier", het is de enige volgorde waarin je geen sprong
 * ziet.
 */
export function groeit(van: NotchStand, naar: NotchStand): boolean {
  return NOTCH_STANDEN.indexOf(naar) > NOTCH_STANDEN.indexOf(van);
}
