/**
 * De maten van de notch, op één plek.
 *
 * ## Waarom dit een eigen bestand is
 *
 * De hoogte stond op drie plekken: het Tauri-venster (`zwevendeVensters.ts`),
 * de CSS (`--axe-notch-h`) en `FloatAxe.tsx`, dat bij het opstarten de
 * CSS-variabele én het venster overschrijft.
 *
 * Op 5 november stonden de eerste twee op 80 en de derde op 44. De eerste
 * twee repareren hielp dus niets: `FloatAxe` zette hem bij elke start meteen
 * terug naar 44, en de icoontjes werden weer tegen de onderrand geknipt. Dat
 * is precies de val die eerder al een test kreeg — alleen dekte die test twee
 * van de drie plekken, en de derde hield het laatste woord.
 *
 * Twee getallen die gelijk moeten lopen en dat niet afdwingen, lopen uit
 * elkaar; drie is erger. Hier staat er één. `notchHoogteKlopt.test.ts` houdt
 * de CSS en het venster eraan vast.
 *
 * Geen DOM, geen Tauri: puur rekenen, zodat elk geval te toetsen is.
 */

/** Hoogte van de ingeklapte strook. De CSS is hierop getekend bij schaal 1. */
export const NOTCH_HOOGTE = 80;

/**
 * Het handvat: wat er van de notch over is als je hem inklapt (Luka, 6 nov:
 * "goed in kunnen klappen en er alleen een handle is dan"). Breed genoeg om
 * zonder te mikken te raken, laag genoeg om binnen de menubalk (24-30pt) te
 * blijven en niets af te dekken.
 */
export const HANDVAT_BREEDTE = 180;
export const HANDVAT_HOOGTE = 16;

/**
 * De pil: de notch in rust (Luka, 1 dec 2026 -- "de vorm en beweging, zoals
 * Glance").
 *
 * Tot nu was de rusttoestand de hele strook: 80px hoog en minstens 900 breed,
 * met vijf knoppen en een statuswoord, altijd. Dat is geen notch maar een
 * balk, en een balk die altijd alles toont heeft geen rust -- er is geen
 * verschil tussen "er gebeurt niets" en "er gebeurt iets".
 *
 * Daarom krimpt hij in rust naar de maat van een echte MacBook-notch (±200x32
 * punten). Luka werkt op een iMac en een Mac mini, dus er is geen fysieke
 * notch om omheen te zitten: de pil is er zelf een, bovenaan gecentreerd, met
 * alleen het gezicht van AXE erin en een getal als er iets wacht.
 *
 * Hij rekt uit naar de strook bij drie dingen, in deze volgorde van
 * betrouwbaarheid: er gebeurt iets (peek of goedkeuring), je klikt erop, of je
 * gaat er met de muis op. Die drie staan er niet voor de sier. Een
 * niet-focusable venster op niveau 25 krijgt niet op elke macOS-versie
 * mouse-enter, dus hover mag nooit de enige uitweg zijn: dan zou een notch die
 * niet opengaat de enige notch zijn die je hebt.
 */
export const PIL_BREEDTE = 190;
export const PIL_HOOGTE = 34;

/**
 * Compact open (Luka, 27 nov): "niet altijd zo groot als hij uitvouwt maar
 * net als op deze foto's". De strook (80) plus één kaart eronder. Groot
 * (`uitklapH`) gaat alleen open als hij erom vraagt; zie notchGrootte.ts.
 */
export const NOTCH_COMPACT_HOOGTE = 216;

/** Smaller dan dit lopen de knoppen links en rechts op elkaar. */
export const NOTCH_MIN_BREEDTE = 900;

/**
 * Deel van de schermbreedte dat de notch pakt.
 *
 * Stond op 0,34. Luka op 5 nov: "hij mag van mij sowieso wel wat breder."
 * Breder helpt ook de inhoud: op 0,34 van een 1440-scherm (490px, dus de
 * ondergrens) staat het statuswoord naast de bol al bijna tegen de knoppen
 * rechts aan.
 */
const NOTCH_BREEDTE_DEEL = 0.46;

export interface NotchMaten {
  /** Breedte van het venster. */
  b: number;
  /** Breedte in rust: de pil. Altijd `PIL_BREEDTE`. */
  pilB: number;
  /** Hoogte in rust: de pil. Altijd `PIL_HOOGTE`. */
  pilH: number;
  /** Hoogte ingeklapt — altijd `NOTCH_HOOGTE`. */
  inklapH: number;
  /** Hoogte compact open: de strook plus één kaart. De standaard. */
  compactH: number;
  /** Hoogte groot open: het hele paneel. Alleen als Luka erom vraagt. */
  uitklapH: number;
}

export function notchMaten(schermB: number, schermH: number): NotchMaten {
  const b = Math.max(NOTCH_MIN_BREEDTE, Math.round(schermB * NOTCH_BREEDTE_DEEL));
  return {
    b,
    pilB: PIL_BREEDTE,
    pilH: PIL_HOOGTE,
    inklapH: NOTCH_HOOGTE,
    compactH: NOTCH_COMPACT_HOOGTE,
    uitklapH: Math.max(Math.round(b * 0.7), Math.round(schermH * 0.42), 720),
  };
}
