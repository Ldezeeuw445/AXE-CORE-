/**
 * De vaste 3D-scènes van het vak (26 nov, Luka: "realistisch, echte goeie beelden").
 *
 * Tot 2 dec waren dit vier gepubliceerde Spline-pagina's in een frame. Op het
 * gratis plan stond in elke scène rechtsonder "Built with Spline", ze eisten
 * WebGPU (anders een zwart vak), en in de opstelling stond "AXE" verticaal op
 * het iMac-scherm omdat Spline de tekst per letter afbrak. Luka, 2 dec: "ja doe
 * three.js". Nu tekent AXE Core ze zelf met Three.js
 * (presentation/components/axe-core/sphere/eigenScene/), en staat hier alleen
 * wat erin hoort: welke scènes er zijn, en de data die erin getekend wordt.
 *
 * Een scène wordt aangewezen met zijn id, nooit met een adres: er komt dus geen
 * willekeurige site meer in een frame op Home, en een verzonnen scène bestaat niet.
 */
import { PLAATSEN } from '@/domain/northsea/plaatsen';

export type Scene3dId = 'core' | 'northsea-globe' | 'fleet' | 'studio';

export interface Scene3dDef {
  id: Scene3dId;
  titel: string;
  omschrijving: string;
}

export const SCENE3D_TABEL: readonly Scene3dDef[] = [
  {
    id: 'core',
    titel: 'AXE core',
    omschrijving: 'De core-bol op een donkere vloer met studiolicht — de ruststand van het podium.',
  },
  {
    id: 'northsea-globe',
    titel: 'NorthSea trade corridors',
    omschrijving: 'Wereldbol met de NorthSea-handelsroutes.',
  },
  {
    id: 'fleet',
    titel: 'Macs and servers',
    omschrijving: "De Macs en de drie VPS'en als 3D-opstelling.",
  },
  {
    id: 'studio',
    titel: 'Product studio',
    omschrijving: 'Lege studio voor productbeelden.',
  },
];

export function isScene3dId(x: unknown): x is Scene3dId {
  return typeof x === 'string' && SCENE3D_TABEL.some((s) => s.id === x);
}

export function scene3dById(id: string): Scene3dDef | null {
  return SCENE3D_TABEL.find((s) => s.id === id) ?? null;
}

/** Welke vaste scène een projectie toont (data.scene); null = geen of onbekend. */
export function scene3dVanPayload(p: { data?: Record<string, unknown> }): Scene3dId | null {
  const s = p.data?.scene;
  return isScene3dId(s) ? s : null;
}

/**
 * Het podium in rust: de core-scène staat achter de tegels zolang er geen antwoord
 * of projectie is en niemand praat. Praat Luka of AXE, dan komt de canvas-bol terug,
 * want die volgt de microfoon en het afspeelniveau; de core-scène doet dat niet.
 *
 * `laden`: de scène mag er staan (blijft staan tijdens een spraakbeurt, zodat hij
 * niet bij elke beurt opnieuw opbouwt; verborgen tekent hij niet). Alleen bij een
 * volle podiumkracht: op een zwakke GPU of met reduced-motion blijft het plat.
 *
 * Geen WebGPU-eis meer: dat was Spline's eis. De eigen scène heeft WebGL nodig,
 * en zonder WebGL is de kracht al 'plat' (podiumKrachtVan).
 */
export function rustScene(input: {
  heeftInhoud: boolean;
  spraakActief: boolean;
  kracht: 'vol' | 'licht' | 'plat';
}): { laden: boolean; zichtbaar: boolean } {
  const laden = input.kracht === 'vol' && !input.heeftInhoud;
  return { laden, zichtbaar: laden && !input.spraakActief };
}

/* ------------------------------------------------------------------ */
/* NorthSea-wereldbol                                                  */
/* ------------------------------------------------------------------ */

/**
 * De corridors op de wereldbol: ALLEEN wat op 26 nov in de NorthSea-deals stond
 * (northsea_list_deals). Een momentopname, geen live kaart; "laat de NorthSea-
 * routes zien" zonder 3D/wereldbol blijft de live kaart.
 *
 * - rijst Thailand -> Jebel Ali. De deal noemt alleen het land; de rijst-
 *   leveranciers zitten in Bangkok, dus het punt staat daar, met "Thailand" als naam.
 * - koper Jebel Ali, Sohar, Mersin, Novorossiysk -> Duitsland. Hamburg is de enige
 *   Duitse haven in de data, dus daar komt de boog aan.
 * - koper Dar es Salaam -> Qinzhou (DEAL-002).
 *
 * Coördinaten komen uit PLAATSEN (domain/northsea/plaatsen.ts), dezelfde lijst als
 * de NorthSea-kaart: één plek voor waar een haven ligt.
 */
export type CorridorProduct = 'rijst' | 'koper';

export interface Corridor {
  product: CorridorProduct;
  /** Sleutel in PLAATSEN. */
  van: string;
  naar: string;
  /** Afwijkende naam op de bol (alleen Thailand). */
  vanLabel?: string;
}

export const NORTHSEA_CORRIDORS: readonly Corridor[] = [
  { product: 'rijst', van: 'bangkok', vanLabel: 'Thailand', naar: 'jebel ali' },
  { product: 'koper', van: 'jebel ali', naar: 'hamburg' },
  { product: 'koper', van: 'sohar', naar: 'hamburg' },
  { product: 'koper', van: 'mersin', naar: 'hamburg' },
  { product: 'koper', van: 'novorossiysk', naar: 'hamburg' },
  { product: 'koper', van: 'dar es salaam', naar: 'qinzhou' },
];

export interface GlobePunt {
  naam: string;
  /** [lengtegraad, breedtegraad] */
  lonlat: [number, number];
}

export interface GlobeBoog {
  product: CorridorProduct;
  van: GlobePunt;
  naar: GlobePunt;
}

function punt(sleutel: string, label?: string): GlobePunt {
  const p = PLAATSEN.get(sleutel);
  if (!p) throw new Error(`NorthSea-plaats ontbreekt: ${sleutel}`);
  return { naam: label ?? p.naam, lonlat: p.lonlat };
}

export function northseaBogen(): GlobeBoog[] {
  return NORTHSEA_CORRIDORS.map((c) => ({ product: c.product, van: punt(c.van, c.vanLabel), naar: punt(c.naar) }));
}

/** Elke haven één keer, ook als hij begin- én eindpunt is (Jebel Ali). */
export function northseaHavens(): GlobePunt[] {
  const gezien = new Map<string, GlobePunt>();
  for (const b of northseaBogen()) {
    for (const p of [b.van, b.naar]) if (!gezien.has(p.naam)) gezien.set(p.naam, p);
  }
  return [...gezien.values()];
}

/**
 * Lengte- en breedtegraad naar een punt op een bol met straal r (y omhoog,
 * lengtegraad 0 richting +z). Zo ligt de bol in Three.js zoals een atlas.
 */
export function lonLatNaarXyz(lon: number, lat: number, r: number): [number, number, number] {
  const phi = (lat * Math.PI) / 180;
  const lambda = (lon * Math.PI) / 180;
  return [r * Math.cos(phi) * Math.sin(lambda), r * Math.sin(phi), r * Math.cos(phi) * Math.cos(lambda)];
}

/* ------------------------------------------------------------------ */
/* De opstelling                                                       */
/* ------------------------------------------------------------------ */

/**
 * De Macs en de drie VPS'en uit ECOSYSTEM/BOUWLIJST. Geen IP's of hostnamen:
 * de scène is een plaatje en zo'n plaatje gaat rond (schermdeling, screenshot).
 */
export type OpstellingSoort = 'mac-mini' | 'imac' | 'vps';

export interface OpstellingKnoop {
  id: 'mac-mini' | 'imac' | 'api' | 'strato' | 'mt5';
  soort: OpstellingSoort;
  naam: string;
  rol: string;
}

export const OPSTELLING_KNOPEN: readonly OpstellingKnoop[] = [
  { id: 'mac-mini', soort: 'mac-mini', naam: 'Mac mini', rol: 'Brain · local API · planner' },
  { id: 'imac', soort: 'imac', naam: 'iMac', rol: 'Desk' },
  { id: 'api', soort: 'vps', naam: 'API VPS', rol: 'Backend · proxy' },
  { id: 'strato', soort: 'vps', naam: 'Strato', rol: 'Ollama + DAX' },
  { id: 'mt5', soort: 'vps', naam: 'Strato MT5', rol: 'MT5 bridge' },
];

export const OPSTELLING_LIJNEN: readonly { van: OpstellingKnoop['id']; naar: OpstellingKnoop['id']; label?: string }[] = [
  { van: 'mac-mini', naar: 'imac', label: 'Tailscale' },
  { van: 'mac-mini', naar: 'api' },
  { van: 'api', naar: 'strato' },
  { van: 'api', naar: 'mt5' },
];

/** Wat op het iMac-scherm staat. Eén regel, horizontaal (Spline brak hem per letter af). */
export const IMAC_SCHERM_TEKST = 'AXE';
