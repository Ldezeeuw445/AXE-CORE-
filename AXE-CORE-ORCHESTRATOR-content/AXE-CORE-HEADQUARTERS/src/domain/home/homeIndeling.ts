/**
 * Home als één inrichtbaar dashboard (3 dec 2026).
 *
 * Luka: "alle vakken strak", "zelf in te richten net als de Trading OS-workspace".
 * Het model is dat van Trading OS (`lib/workspaces/desk.ts`): tegels op een
 * raster, x/y/w/h in cellen, en na elke wijziging een `settle` die overlap
 * oplost door alleen naar beneden te schuiven. Niets springt omhoog: een lege
 * rij die je zelf maakte blijft staan.
 *
 * Waarom alles in breuken: op de Mac mini hadden vakken te veel lucht en op
 * de iMac te weinig, omdat de oude Home vaste pixelmaten (64px KPI's, 204px
 * onderrij) mengde met wat er overbleef. Nu delen kolommen de breedte en rijen
 * de hoogte (`rijHoogte`), dus elke indeling vult elk scherm precies.
 *
 * Alles hier is puur: de editor roept het aan en bewaart wat terugkomt.
 */

/** Het raster op een breed scherm. Opgeslagen indelingen zijn altijd in deze eenheid. */
export const HOME_KOLOMMEN = 24;
/** Onder deze containerbreedte valt Home terug op de helft van de kolommen. */
export const HOME_SMAL_PX = 1000;
const MAX_RIJEN = 400;

export const HOME_MODULES = [
  { id: 'kpis', titel: 'KPI row', minW: 8, minH: 2 },
  { id: 'kern', titel: 'Core overview', minW: 4, minH: 5 },
  { id: 'diensten', titel: 'Services & devices', minW: 3, minH: 3 },
  { id: 'needs', titel: 'Needs you', minW: 3, minH: 3 },
  { id: 'sphere', titel: 'AXE CORE', minW: 5, minH: 8 },
  { id: 'reality', titel: 'Reality Studio', minW: 5, minH: 8 },
  { id: 'brief', titel: 'Morning brief', minW: 3, minH: 3 },
  { id: 'acties', titel: 'Next best actions', minW: 3, minH: 3 },
  { id: 'feed', titel: 'Live feed', minW: 4, minH: 4 },
  { id: 'systeem', titel: 'System status', minW: 3, minH: 3 },
  { id: 'llm', titel: 'LLM providers', minW: 3, minH: 3 },
  { id: 'apps', titel: 'Apps health', minW: 4, minH: 4 },
  { id: 'agents', titel: 'Agents', minW: 3, minH: 4 },
  { id: 'vandaag', titel: 'Today', minW: 3, minH: 3 },
  { id: 'limieten', titel: 'AI limits', minW: 3, minH: 3 },
  { id: 'connectors', titel: 'Connectors', minW: 3, minH: 4 },
  { id: 'accounts', titel: 'Trading accounts', minW: 3, minH: 4 },
  { id: 'mail', titel: 'Mail', minW: 3, minH: 3 },
  { id: 'tradingos', titel: 'Trading OS', minW: 3, minH: 3 },
  { id: 'monitor', titel: 'System monitor', minW: 3, minH: 4 },
  { id: 'ecosysteem', titel: 'Your ecosystem', minW: 3, minH: 4 },
  { id: 'abonnementen', titel: 'Subscriptions', minW: 3, minH: 4 },
  { id: 'sleutels', titel: 'Key status', minW: 3, minH: 3 },
  { id: 'autonoom', titel: 'Autonomous layer', minW: 3, minH: 3 },
  { id: 'persoonlijk', titel: 'Your day', minW: 3, minH: 3 },
] as const;

export type HomeModuleId = (typeof HOME_MODULES)[number]['id'];

export type HomeTegel = { id: HomeModuleId; x: number; y: number; w: number; h: number };

export type HomeIndeling = {
  v: 1;
  tegels: HomeTegel[];
  /** Vakken die je wegklikte; ze staan in "Add" om terug te zetten. */
  verborgen: HomeModuleId[];
};

const SPEC = new Map<string, (typeof HOME_MODULES)[number]>(HOME_MODULES.map((m) => [m.id, m]));

function isHomeModule(id: unknown): id is HomeModuleId {
  return typeof id === 'string' && SPEC.has(id);
}

export function moduleTitel(id: HomeModuleId): string {
  return SPEC.get(id)!.titel;
}

/**
 * De standaardindeling: 24 kolommen × 24 rijen, en die 24 rijen vullen precies
 * de hoogte van het scherm (UI-MAATSTAF: de pagina schuift nooit). Bovenin de
 * band met de twee 3D-vakken naast elkaar in het midden (links 5, midden 14,
 * rechts 5), daaronder twee lage banden met de rest. Elke band sluit aan, dus
 * alle onderkanten liggen op één lijn.
 */
export const STANDAARD_RIJEN = 24;
export const STANDAARD_TEGELS: readonly HomeTegel[] = [
  // Band 1 — rijen 0–14
  { id: 'kern', x: 0, y: 0, w: 5, h: 6 },
  { id: 'diensten', x: 0, y: 6, w: 5, h: 3 },
  { id: 'apps', x: 0, y: 9, w: 5, h: 6 },
  { id: 'kpis', x: 5, y: 0, w: 14, h: 3 },
  { id: 'sphere', x: 5, y: 3, w: 7, h: 12 },
  { id: 'reality', x: 12, y: 3, w: 7, h: 12 },
  { id: 'feed', x: 19, y: 0, w: 5, h: 6 },
  { id: 'systeem', x: 19, y: 6, w: 5, h: 3 },
  { id: 'llm', x: 19, y: 9, w: 5, h: 3 },
  { id: 'mail', x: 19, y: 12, w: 5, h: 3 },
  // Band 2 — rijen 15–19
  { id: 'needs', x: 0, y: 15, w: 3, h: 5 },
  { id: 'sleutels', x: 3, y: 15, w: 3, h: 5 },
  { id: 'brief', x: 6, y: 15, w: 4, h: 5 },
  { id: 'acties', x: 10, y: 15, w: 4, h: 5 },
  { id: 'agents', x: 14, y: 15, w: 4, h: 5 },
  { id: 'vandaag', x: 18, y: 15, w: 3, h: 5 },
  { id: 'limieten', x: 21, y: 15, w: 3, h: 5 },
  // Band 3 — rijen 20–23
  { id: 'connectors', x: 0, y: 20, w: 3, h: 4 },
  { id: 'accounts', x: 3, y: 20, w: 3, h: 4 },
  { id: 'tradingos', x: 6, y: 20, w: 3, h: 4 },
  { id: 'monitor', x: 9, y: 20, w: 3, h: 4 },
  { id: 'ecosysteem', x: 12, y: 20, w: 3, h: 4 },
  { id: 'abonnementen', x: 15, y: 20, w: 3, h: 4 },
  { id: 'autonoom', x: 18, y: 20, w: 3, h: 4 },
  { id: 'persoonlijk', x: 21, y: 20, w: 3, h: 4 },
];

/**
 * Hoe hoog één rij wordt: de beschikbare hoogte gelijk verdeeld over de rijen
 * van de indeling, zodat het raster precies het scherm vult. Onder `min` zou
 * tekst onleesbaar worden; dan blijft de rij `min` hoog en schuift alleen het
 * raster (het enige geval waarin dat mag: een te klein venster).
 */
export function rijHoogte(beschikbaar: number, rijen: number, gat: number, min = 15): { rij: number; past: boolean } {
  if (!(beschikbaar > 0) || rijen <= 0) return { rij: min, past: false };
  const rij = Math.floor((beschikbaar - (rijen - 1) * gat) / rijen);
  return rij >= min ? { rij, past: true } : { rij: min, past: false };
}

export function standaardIndeling(): HomeIndeling {
  return { v: 1, tegels: STANDAARD_TEGELS.map((t) => ({ ...t })), verborgen: [] };
}

export function botst(a: HomeTegel, b: HomeTegel): boolean {
  if (a.id === b.id) return false;
  return a.x < b.x + b.w && b.x < a.x + a.w && a.y < b.y + b.h && b.y < a.y + a.h;
}

function klem(t: HomeTegel, kolommen: number): HomeTegel {
  const s = SPEC.get(t.id)!;
  const minW = Math.min(s.minW, kolommen);
  const w = Math.max(minW, Math.min(kolommen, Math.round(t.w)));
  const h = Math.max(s.minH, Math.min(MAX_RIJEN, Math.round(t.h)));
  const x = Math.max(0, Math.min(kolommen - w, Math.round(t.x)));
  const y = Math.max(0, Math.round(t.y));
  return { ...t, x, y, w, h };
}

/**
 * Geen overlap, zo weinig mogelijk verschoven: elke tegel blijft staan tenzij
 * hij een tegel erboven raakt; dan zakt hij net onder die tegel. De `vast`
 * tegel (die je net verschoof of schaalde) wint. Volgorde van de invoer blijft.
 */
export function zetNeer(tegels: readonly HomeTegel[], vastId?: HomeModuleId, kolommen = HOME_KOLOMMEN): HomeTegel[] {
  const geklemd = tegels.map((t) => klem(t, kolommen));
  const vast = vastId ? geklemd.find((t) => t.id === vastId) : undefined;
  const staan: HomeTegel[] = vast ? [vast] : [];
  const rest = geklemd.filter((t) => t !== vast).sort((a, b) => a.y - b.y || a.x - b.x);
  for (const t of rest) {
    let y = t.y;
    for (;;) {
      const raak = staan.filter((s) => botst({ ...t, y }, s));
      if (!raak.length) break;
      y = Math.max(...raak.map((s) => s.y + s.h));
    }
    staan.push({ ...t, y });
  }
  const op = new Map(staan.map((t) => [t.id, t]));
  return tegels.map((t) => op.get(t.id)!).filter(Boolean);
}

/** Zet het hele vak van één tegel (slepen = alleen x/y, schalen vanaf links/boven = alles). */
export function zetVak(i: HomeIndeling, id: HomeModuleId, vak: { x: number; y: number; w: number; h: number }): HomeIndeling {
  if (!i.tegels.some((t) => t.id === id)) return i;
  const tegels = i.tegels.map((t) => (t.id === id ? { ...t, ...vak } : t));
  return { ...i, tegels: zetNeer(tegels, id) };
}

export function verberg(i: HomeIndeling, id: HomeModuleId): HomeIndeling {
  if (!i.tegels.some((t) => t.id === id)) return i;
  return { ...i, tegels: i.tegels.filter((t) => t.id !== id), verborgen: [...i.verborgen.filter((v) => v !== id), id] };
}

/** Zet een verborgen vak terug op de eerste vrije plek van boven-links, op zijn standaardmaat. */
export function toon(i: HomeIndeling, id: HomeModuleId): HomeIndeling {
  if (i.tegels.some((t) => t.id === id)) return i;
  const std = STANDAARD_TEGELS.find((t) => t.id === id)!;
  const onder = i.tegels.reduce((n, t) => Math.max(n, t.y + t.h), 0);
  let plek: HomeTegel = { ...std, x: 0, y: onder };
  zoek: for (let y = 0; y <= onder; y++) {
    for (let x = 0; x + std.w <= HOME_KOLOMMEN; x++) {
      const probe = { ...std, x, y };
      if (!i.tegels.some((t) => botst(probe, t))) { plek = probe; break zoek; }
    }
  }
  return { ...i, tegels: [...i.tegels, plek], verborgen: i.verborgen.filter((v) => v !== id) };
}

/**
 * Lees een opgeslagen indeling voorzichtig: onbekende vakken vallen weg,
 * dubbele ook, en een vak dat er sinds de opslag bij kwam (en dat je niet
 * verborg) verschijnt op een vrije plek — anders zag je een nieuw vak nooit.
 */
export function leesIndeling(ruw: unknown): HomeIndeling {
  if (!ruw || typeof ruw !== 'object') return standaardIndeling();
  const o = ruw as { v?: unknown; tegels?: unknown; verborgen?: unknown };
  if (o.v !== 1 || !Array.isArray(o.tegels)) return standaardIndeling();
  const gezien = new Set<string>();
  const tegels: HomeTegel[] = [];
  for (const r of o.tegels as unknown[]) {
    if (!r || typeof r !== 'object') continue;
    const t = r as Record<string, unknown>;
    if (!isHomeModule(t.id) || gezien.has(t.id)) continue;
    const getal = (v: unknown) => (typeof v === 'number' && Number.isFinite(v) ? v : NaN);
    const vak = { x: getal(t.x), y: getal(t.y), w: getal(t.w), h: getal(t.h) };
    if (Object.values(vak).some(Number.isNaN)) continue;
    gezien.add(t.id);
    tegels.push({ id: t.id, ...vak });
  }
  const verborgen = (Array.isArray(o.verborgen) ? o.verborgen : []).filter(isHomeModule).filter((v) => !gezien.has(v));
  let i: HomeIndeling = { v: 1, tegels: zetNeer(tegels), verborgen: [...new Set(verborgen)] };
  for (const m of HOME_MODULES) {
    if (!gezien.has(m.id) && !i.verborgen.includes(m.id)) i = toon(i, m.id);
  }
  return i;
}

/**
 * De indeling voor een smaller raster (12 kolommen onder HOME_SMAL_PX).
 * Alleen voor het tonen: wat je opslaat blijft op 24 kolommen, zodat een
 * indeling niet verandert doordat je een keer op een klein scherm keek.
 */
export function schaalNaar(tegels: readonly HomeTegel[], kolommen: number): HomeTegel[] {
  if (kolommen >= HOME_KOLOMMEN) return tegels.map((t) => ({ ...t }));
  const f = kolommen / HOME_KOLOMMEN;
  const geschaald = tegels.map((t) => {
    const x = Math.floor(t.x * f);
    const w = Math.max(1, Math.round((t.x + t.w) * f) - x);
    return { ...t, x, w };
  });
  return zetNeer(geschaald, undefined, kolommen);
}

/** Hoeveel rijen het raster beslaat (voor de hoogte van de container). */
export function rasterRijen(tegels: readonly HomeTegel[]): number {
  return tegels.reduce((n, t) => Math.max(n, t.y + t.h), 0);
}
