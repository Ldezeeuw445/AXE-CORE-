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
 *
 * Gebouwd en gepubliceerd 27 nov - 1 dec via de Spline-MCP (gratis plan: elke
 * pagina draagt rechtsonder "Built with Spline"). Wat erin staat moet kloppen,
 * dus per scène waar de inhoud vandaan komt:
 * - core: glazen bol met chromen kern en cyaan ring, ademt in rust. Geen data.
 * - northsea-globe: ALLEEN havens en corridors die op 26 nov in de NorthSea-deals
 *   stonden (northsea_list_deals): rijst Thailand -> Jebel Ali; koper Jebel Ali,
 *   Sohar, Mersin, Novorossiysk -> Duitsland (Hamburg, de enige Duitse haven in de
 *   data); koper Dar es Salaam -> Qinzhou (DEAL-002). Een momentopname, geen live
 *   kaart; "laat de NorthSea-routes zien" zonder 3D/wereldbol blijft de live kaart.
 * - fleet: Mac mini (brein) + iMac, en de drie VPS'en uit ECOSYSTEM/BOUWLIJST:
 *   API-VPS, Strato (Ollama + DAX), Strato MT5-bridge. Lijnen Mac mini-iMac
 *   (Tailscale), Mac mini-API, API-Strato, API-MT5. Geen IP's of hostnamen: de
 *   scène staat op een openbaar adres.
 * - studio: lege productstudio (plint met cyaan rand, twee softboxen). Geen data.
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
    url: 'https://my.spline.design/axecore-RxPT0m4fMU6JQN1aVzk0RcCS/',
  },
  {
    id: 'northsea-globe',
    titel: 'NorthSea trade corridors',
    omschrijving: 'Wereldbol met de NorthSea-handelsroutes.',
    url: 'https://my.spline.design/northseaglobe-hrv1ZGHrOKMJiU8rDPezlHku/',
  },
  {
    id: 'fleet',
    titel: 'Macs and servers',
    omschrijving: "De Macs en de drie VPS'en als 3D-opstelling.",
    url: 'https://my.spline.design/axesetup-XqFAXaRw2OsuHBwsJklLiunW/',
  },
  {
    id: 'studio',
    titel: 'Product studio',
    omschrijving: 'Lege studio voor productbeelden.',
    url: 'https://my.spline.design/axestudio-s8epk5YgH1ABo3ZMdt5pWub8/',
  },
];

export function scene3dById(id: string): Scene3dDef | null {
  return SCENE3D_TABEL.find((s) => s.id === id) ?? null;
}

/** Alleen een scène met een echt gepubliceerd Spline-adres mag het vak in. */
export function scene3dGepubliceerd(def: Scene3dDef | null): def is Scene3dDef & { url: string } {
  return def != null && typeof def.url === 'string' && isSplineUrl(def.url);
}

/** De core-scène als podium in rust (Home, geen antwoord of projectie in beeld). */
export const CORE_SCENE_URL: string | null = (() => {
  const core = scene3dById('core');
  return scene3dGepubliceerd(core) ? core.url : null;
})();

/**
 * Het podium in rust: de core-scène staat achter de tegels zolang er geen antwoord
 * of projectie is en niemand praat. Praat Luka of AXE, dan komt de canvas-bol terug,
 * want die volgt de microfoon en het afspeelniveau; de Spline-scène doet dat niet.
 *
 * `laden`: het frame mag er staan (blijft staan tijdens een spraakbeurt, zodat de
 * scène niet bij elke beurt opnieuw laadt). Alleen bij een volle podiumkracht:
 * op een zwakke GPU of met reduced-motion blijft het plat.
 */
export function rustScene(input: {
  heeftInhoud: boolean;
  spraakActief: boolean;
  kracht: 'vol' | 'licht' | 'plat';
  /** Alleen 'ja' laadt: de Spline-scènes eisen WebGPU (zie webgpuStandVan). */
  webgpu: 'ja' | 'nee' | 'onbekend';
  url?: string | null;
}): { laden: boolean; zichtbaar: boolean } {
  const url = input.url === undefined ? CORE_SCENE_URL : input.url;
  const laden = !!url && isSplineUrl(url) && input.kracht === 'vol' && input.webgpu === 'ja' && !input.heeftInhoud;
  return { laden, zichtbaar: laden && !input.spraakActief };
}
