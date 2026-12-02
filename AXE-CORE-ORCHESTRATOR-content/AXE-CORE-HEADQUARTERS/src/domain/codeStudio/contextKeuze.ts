/**
 * Welke bestanden de code-agent te zien krijgt.
 *
 * ## Wat hiervoor stond
 *
 * `gatherContext` in `localCodeAgent.ts` gaf het model het open bestand plus
 * maximaal drie "verwante" bestanden. Die drie kwamen uit één zoekopdracht,
 * en die zoekopdracht werd zo gemaakt:
 *
 *   een regex op CamelCase-namen die eindigen op Page/Component/Service/…
 *   en als die niets vond: **de eerste vier woorden van je instructie**
 *
 * Dat tweede geval is de ramp. "maak de knop in de statusbalk smaller" zoekt
 * dan letterlijk op `maak de knop in` — ripgrep vindt daar niets of iets
 * willekeurigs, en het model werkt verder met alleen het open bestand. Dan
 * patcht het wat het ziet in plaats van wat het zou moeten zien.
 *
 * ## Wat hier in plaats daarvan gebeurt
 *
 * Twee bronnen, in deze volgorde van zekerheid:
 *
 *  1. **De imports van het open bestand.** Als je `FloatAxe.tsx` bewerkt en
 *     die haalt `notchMaten` binnen, dan is dat bestand vrijwel zeker
 *     relevant. Dit kost geen zoekopdracht en geen index — het staat in de
 *     eerste twintig regels van het bestand dat je al open hebt.
 *  2. **Zoektermen die ergens op lijken.** Paden, dingen tussen quotes,
 *     identifiers, CSS-variabelen — en pas als laatste losse woorden, zonder
 *     stopwoorden. Meerdere termen, meerdere zoekopdrachten, en wie door de
 *     meeste termen geraakt wordt staat bovenaan.
 *
 * Alles hier is zuivere functie: geen DOM, geen netwerk, geen Tauri. De suite
 * draait zonder browser (zie `vitest.config.ts`), dus dit is te toetsen tegen
 * echte instructies in plaats van tegen een screenshot.
 */

export type ZoektermSoort = 'pad' | 'citaat' | 'naam' | 'woord';

export interface Zoekterm {
  term: string;
  soort: ZoektermSoort;
}

/** Hoe zeker een soort term is; lager = eerst zoeken. */
const SOORT_RANG: Record<ZoektermSoort, number> = { pad: 0, citaat: 1, naam: 2, woord: 3 };

/**
 * Woorden die niets zeggen over waar de code staat.
 *
 * Nederlands en Engels door elkaar, want Luka typt door elkaar. Dit is geen
 * volledige lijst en hoeft dat niet te zijn: hij hoeft alleen te voorkomen
 * dat "de", "maak" of "even" als zoekterm de drie plekken opvullen die een
 * echte naam had moeten krijgen.
 */
const STOPWOORDEN = new Set([
  // NL
  'de', 'het', 'een', 'en', 'of', 'maar', 'ook', 'niet', 'geen', 'is', 'zijn',
  'was', 'wordt', 'worden', 'moet', 'moeten', 'mag', 'kan', 'kun', 'kunnen',
  'wil', 'willen', 'doe', 'doen', 'maak', 'maken', 'zet', 'zetten', 'haal',
  'halen', 'voeg', 'toe', 'weg', 'even', 'graag', 'nog', 'even', 'dat', 'dit',
  'die', 'deze', 'er', 'in', 'op', 'aan', 'van', 'voor', 'met', 'bij', 'naar',
  'uit', 'over', 'onder', 'als', 'dan', 'toch', 'wel', 'heel', 'hele', 'ff',
  'ik', 'je', 'jij', 'me', 'mij', 'mijn', 'we', 'wij', 'ons', 'onze', 'jou',
  'jouw', 'hij', 'hem', 'zij', 'ze', 'haar', 'zo', 'nu', 'fix',
  'wat', 'wie', 'waar', 'hoe', 'waarom', 'welke', 'iets', 'niets', 'alles',
  'weer', 'altijd', 'nooit', 'soms', 'misschien', 'gewoon', 'echt', 'erg',
  // EN
  'the', 'a', 'an', 'and', 'or', 'but', 'not', 'is', 'are', 'was', 'were',
  'be', 'been', 'should', 'must', 'can', 'could', 'would', 'will', 'make',
  'add', 'remove', 'move', 'set', 'get', 'please', 'also', 'this', 'that',
  'these', 'those', 'it', 'its', 'in', 'on', 'at', 'to', 'for', 'with', 'from',
  'of', 'by', 'as', 'so', 'now', 'just', 'some', 'any', 'all',
]);

const PAD = /\b[\w.@/-]*\/[\w.@/-]*\.(?:tsx?|jsx?|css|mjs|json|rs|py|md|sql)\b|\b[\w-]+\.(?:tsx?|jsx?|css|mjs|rs|py|sql)\b/g;
const CITAAT = /["'`]([^"'`\n]{3,60})["'`]/g;
const CSS_VAR = /--[a-z][a-z0-9-]{2,}/gi;
const IDENT = /\b(?:[a-z][a-zA-Z0-9]*[A-Z][a-zA-Z0-9]*|[A-Z][a-zA-Z0-9]{2,}|[a-z][a-z0-9]{2,}_[a-z0-9_]{2,})\b/g;
const WOORD = /\b[\p{L}][\p{L}\d]{2,}\b/gu;

function voegToe(uit: Zoekterm[], gezien: Set<string>, term: string, soort: ZoektermSoort): void {
  const schoon = term.trim();
  if (schoon.length < 3) return;
  const sleutel = schoon.toLowerCase();
  if (gezien.has(sleutel)) return;
  gezien.add(sleutel);
  uit.push({ term: schoon, soort });
}

/**
 * Zoektermen uit een instructie, van zeker naar vaag.
 *
 * Geeft nooit méér dan `max` terug, en geen enkel stopwoord als losse 'woord'.
 * Vindt hij niets bruikbaars, dan is de lijst leeg — en dat is eerlijker dan
 * "de eerste vier woorden", want dan weet de aanroeper dat zoeken geen zin
 * heeft en kan hij op de imports leunen.
 */
export function zoektermenUit(instructie: string, max = 6): Zoekterm[] {
  const uit: Zoekterm[] = [];
  const gezien = new Set<string>();
  const tekst = instructie ?? '';

  for (const m of tekst.matchAll(PAD)) voegToe(uit, gezien, m[0], 'pad');
  for (const m of tekst.matchAll(CITAAT)) voegToe(uit, gezien, m[1], 'citaat');
  for (const m of tekst.matchAll(CSS_VAR)) voegToe(uit, gezien, m[0], 'naam');
  for (const m of tekst.matchAll(IDENT)) voegToe(uit, gezien, m[0], 'naam');
  for (const m of tekst.matchAll(WOORD)) {
    if (STOPWOORDEN.has(m[0].toLowerCase())) continue;
    voegToe(uit, gezien, m[0], 'woord');
  }

  return uit
    .sort((a, b) => SOORT_RANG[a.soort] - SOORT_RANG[b.soort] || b.term.length - a.term.length)
    .slice(0, max);
}

/**
 * De lokale imports van een bestand, als paden die je kunt proberen te lezen.
 *
 * Alleen eigen code: `./x`, `../x` en `@/x`. Pakketten uit `node_modules`
 * slaan we over — die helpen het model niet en kosten alleen context.
 *
 * `@/` is in dit project `src/`, maar dat weten we alleen als het open
 * bestand zelf onder een `src/` staat; dan is het voorvoegsel daarvan af te
 * leiden. Staat het ergens anders, dan laten we die imports liggen in plaats
 * van een pad te verzinnen dat niet bestaat.
 *
 * Een import heeft geen extensie, dus per import komen er meerdere kandidaten
 * terug, in de volgorde waarin je ze moet proberen.
 */
export function importKandidaten(actiefPad: string, inhoud: string): string[] {
  const specs = new Set<string>();
  for (const m of (inhoud ?? '').matchAll(/(?:from|import|require\()\s*['"]([^'"]+)['"]/g)) {
    specs.add(m[1]);
  }

  const map = actiefPad.includes('/') ? actiefPad.slice(0, actiefPad.lastIndexOf('/')) : '';
  const srcEind = actiefPad.indexOf('src/');
  const srcWortel = srcEind >= 0 ? actiefPad.slice(0, srcEind + 'src/'.length) : null;

  const uit: string[] = [];
  const gezien = new Set<string>();
  for (const spec of specs) {
    let basis: string | null = null;
    if (spec.startsWith('./') || spec.startsWith('../')) basis = normaliseer(`${map}/${spec}`);
    else if (spec.startsWith('@/') && srcWortel) basis = `${srcWortel}${spec.slice(2)}`;
    if (!basis) continue;

    for (const kandidaat of extensies(basis)) {
      if (kandidaat === actiefPad || gezien.has(kandidaat)) continue;
      gezien.add(kandidaat);
      uit.push(kandidaat);
    }
  }
  return uit;
}

/** `a/b/../c` → `a/c`, en `a/./b` → `a/b`. */
function normaliseer(pad: string): string {
  const delen: string[] = [];
  for (const deel of pad.split('/')) {
    if (deel === '' || deel === '.') continue;
    if (deel === '..') delen.pop();
    else delen.push(deel);
  }
  return (pad.startsWith('/') ? '/' : '') + delen.join('/');
}

/** Al heeft een import geen extensie, een bestand wel. */
function extensies(basis: string): string[] {
  if (/\.(tsx?|jsx?|css|mjs|json)$/.test(basis)) return [basis];
  return [`${basis}.ts`, `${basis}.tsx`, `${basis}/index.ts`, `${basis}/index.tsx`];
}

export interface Trefferregel {
  /** Pad zoals ripgrep het teruggeeft. */
  file: string;
  /** De zoekterm die dit opleverde. */
  term: string;
}

/**
 * Welke gevonden bestanden het model krijgt, en in welke volgorde.
 *
 * Wie door méér verschillende zoektermen geraakt wordt, staat voor. Dat is de
 * hele truc: één term kan overal in voorkomen, maar een bestand dat zowel
 * `StatusStrip` als `autopilot` bevat gaat vrijwel zeker over wat je vroeg.
 * Bij gelijk aantal termen wint het aantal regels, en daarna het kortste pad
 * — een bestand dicht bij de wortel is meestal het echte, en een pad diep in
 * een testmap of een generatie-map niet.
 *
 * `uitsluiten` houdt het open bestand en alles wat al via de imports
 * meekwam eruit, zodat we geen context verspillen aan dubbele inhoud.
 */
export function kiesVerwanteBestanden(
  treffers: Trefferregel[],
  opts: { uitsluiten?: readonly string[]; max?: number } = {},
): string[] {
  const max = opts.max ?? 3;
  const weg = new Set(opts.uitsluiten ?? []);
  const perBestand = new Map<string, { termen: Set<string>; regels: number }>();

  for (const { file, term } of treffers) {
    if (!file || weg.has(file)) continue;
    if (file.includes('node_modules') || file.includes('/.git/') || file.startsWith('.git/')) continue;
    const rij = perBestand.get(file) ?? { termen: new Set<string>(), regels: 0 };
    rij.termen.add(term);
    rij.regels += 1;
    perBestand.set(file, rij);
  }

  return [...perBestand.entries()]
    .sort((a, b) =>
      b[1].termen.size - a[1].termen.size ||
      b[1].regels - a[1].regels ||
      a[0].length - b[0].length ||
      a[0].localeCompare(b[0]))
    .slice(0, max)
    .map(([file]) => file);
}
