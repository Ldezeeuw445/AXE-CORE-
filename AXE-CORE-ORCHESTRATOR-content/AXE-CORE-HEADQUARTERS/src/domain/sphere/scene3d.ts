/**
 * Een 3D-scène uit Spline in het vak (26 nov, Luka: "realistisch, echte goeie beelden").
 *
 * Spline bouwt scènes in zijn eigen editor (via de Spline-MCP, met Luka's account);
 * een gepubliceerde scène heeft een publiek adres. Alleen die adressen mogen in het
 * vak, zodat er nooit een willekeurige site in een frame op Home komt.
 */
const SPLINE = /^https:\/\/(?:my\.spline\.design\/[A-Za-z0-9_-]+\/?|prod\.spline\.design\/[A-Za-z0-9_-]+\/scene\.splinecode)(?:\?[^\s#]*)?$/;

export function isSplineUrl(url: unknown): url is string {
  return typeof url === 'string' && SPLINE.test(url.trim());
}

/** my.spline.design is een viewerpagina (iframe); .splinecode heeft de viewer nodig. */
export function splineVorm(url: string): 'pagina' | 'scene' {
  return /\.splinecode(?:\?|$)/.test(url) ? 'scene' : 'pagina';
}

/**
 * De vaste scènes uit docs/SPLINE-OPDRACHT.md (26 nov). De adressen ontstaan in
 * de Spline-editor (Spline-MCP, Luka's account) en komen hier als enige plek in
 * de code — de resolver en het podium lezen alleen deze tabel, zodat een scène
 * nooit uit losse prompt-tekst of een verzonnen adres kan ontstaan.
 *
 * url: null = nog niet gepubliceerd. De resolver weigert die scène dan eerlijk
 * in plaats van een leeg of fout vak te tonen.
 */
export interface Scene3dDef {
  id: 'core' | 'northsea-globe' | 'fleet' | 'studio';
  titel: string;
  omschrijving: string;
  url: string | null;
}

export const SCENE3D_TABEL: readonly Scene3dDef[] = [
  {
    id: 'core',
    titel: 'AXE core',
    omschrijving: 'De core-bol op een donkere vloer met studiolicht — de ruststand van het podium.',
    url: null,
  },
  {
    id: 'northsea-globe',
    titel: 'NorthSea routes',
    omschrijving: 'Wereldbol met de NorthSea-handelsroutes.',
    url: null,
  },
  {
    id: 'fleet',
    titel: 'De opstelling',
    omschrijving: "De Macs en de drie VPS'en als 3D-opstelling.",
    url: null,
  },
  {
    id: 'studio',
    titel: 'Studio',
    omschrijving: 'Lege studio voor productbeelden.',
    url: null,
  },
];

export function scene3dById(id: string): Scene3dDef | null {
  return SCENE3D_TABEL.find((s) => s.id === id) ?? null;
}

/** Alleen een scène met een echt gepubliceerd Spline-adres mag het vak in. */
export function scene3dGepubliceerd(def: Scene3dDef | null): def is Scene3dDef & { url: string } {
  return def != null && typeof def.url === 'string' && isSplineUrl(def.url);
}
