/**
 * Werkruimtes (Rowline, 3 dec, Luka): "zet mijn NorthSea-werkruimte klaar" --
 * een benoemde opstelling van wat er open staat (AXE-pagina, zwevende
 * vensters, eigen apps) die je met één zin of één klik terugzet.
 *
 * De lijst 2 dec zei: pas zinvol als A-C er staan. Die staan er nu
 * (goedkeur-toets, randlicht, rand-paneel), dus dit is het laatste open
 * punt ervan.
 *
 * Geen I/O hier. Deze laag weet wat een werkruimte ís en hoe een zin eraan
 * komt; het vastleggen en terugzetten staat in application/axe/werkruimtes.
 */

export type WerkruimteVenster = 'notes' | 'phone' | 'axe' | 'pet' | 'paneel';

export interface WerkruimteApp {
  id: string;
  scherm?: 'dit' | 'ander';
  vorm?: 'bureaublad' | 'telefoon' | 'tablet';
}

export interface Werkruimte {
  /** slug van de naam: 'northsea', 'focus'. */
  id: string;
  naam: string;
  /** De AXE-route die hoort bij deze opstelling, bv. '/northsea'. */
  pagina?: string;
  vensters: WerkruimteVenster[];
  apps: WerkruimteApp[];
  /** ms sinds epoch */
  op: number;
}

export type WerkruimteOpdracht =
  | { soort: 'klaar'; naam: string }
  | { soort: 'bewaar'; naam: string }
  | { soort: 'weg'; naam: string }
  | { soort: 'lijst' };

export function slugVan(naam: string): string {
  return naam.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 40);
}

/** "northsea-werkruimte" en "werkruimte northsea" zijn dezelfde naam. */
export function naamVan(ruw: string): string {
  const t = ruw.trim().replace(/[-\s]?(?:werkruimte|workspace)$/i, '').replace(/\s+/g, ' ').trim();
  if (!t) return '';
  return t.charAt(0).toUpperCase() + t.slice(1);
}

/* De vangwoorden: zonder "werkruimte/workspace" in de zin doen we niets --
   "zet mijn notities klaar" is geen werkruimte-opdracht en hoort bij een
   andere laag. */
const WOORD = '(?:werkruimte|workspace)';
const NAAM = '([a-zA-Z0-9][a-zA-Z0-9 -]{0,38}?)';

const KLAAR = [
  /* "zet mijn northsea-werkruimte klaar", "zet northsea werkruimte klaar" */
  new RegExp(`^(?:axe[,\\s]+)?(?:zet|open|start|laad|load)\\s+(?:(?:mijn|de|het|my|the)\\s+)?${NAAM}[-\\s]?${WOORD}\\s*(?:klaar|open|aan)?\\s*[.!]*$`, 'i'),
  /* "zet mijn werkruimte northsea klaar", "open my workspace focus" */
  new RegExp(`^(?:axe[,\\s]+)?(?:zet|open|start|laad|load)\\s+(?:mijn|de|het|my|the)\\s+${WOORD}\\s+${NAAM}\\s*(?:klaar|open|aan)?\\s*[.!]*$`, 'i'),
  /* "northsea-werkruimte klaarzetten" */
  new RegExp(`^(?:axe[,\\s]+)?${NAAM}[-\\s]?${WOORD}\\s+klaar(?:zetten)?\\s*[.!]*$`, 'i'),
];
const BEWAAR = new RegExp(`^(?:axe[,\\s]+)?(?:bewaar|sla|save)\\s+(?:dit|deze|this)(?:\\s+op)?\\s+(?:als|as)\\s+${WOORD}\\s+${NAAM}\\s*[.!]*$`, 'i');
const WEG = new RegExp(`^(?:axe[,\\s]+)?(?:vergeet|verwijder|wis|delete|forget|remove)\\s+(?:mijn|de|het|my|the)?\\s*${WOORD}\\s+${NAAM}\\s*[.!]*$`, 'i');
const LIJST = /^(?:axe[,\s]+)?(?:(?:welke|which)\s+(?:werkruimtes|workspaces)(?:\s+(?:zijn er|heb ik|are there))?|(?:mijn|my)\s+(?:werkruimtes|workspaces))\s*[?.!]*$/i;

/** Null als dit geen werkruimte-zin is; de woorden "klaar/open" alleen volstaan niet. */
export function werkruimteOpdracht(tekst: string): WerkruimteOpdracht | null {
  const t = (tekst ?? '').trim().replace(/\s+/g, ' ');
  if (!t || t.length > 90) return null;
  if (LIJST.test(t)) return { soort: 'lijst' };
  const bewaar = BEWAAR.exec(t);
  if (bewaar) {
    const naam = naamVan(bewaar[1]);
    return naam ? { soort: 'bewaar', naam } : null;
  }
  const weg = WEG.exec(t);
  if (weg) {
    const naam = naamVan(weg[1]);
    return naam ? { soort: 'weg', naam } : null;
  }
  for (const re of KLAAR) {
    const m = re.exec(t);
    if (m) {
      const naam = naamVan(m[1]);
      if (naam) return { soort: 'klaar', naam };
    }
  }
  return null;
}

/* ── Antwoorden (Nederlands, zoals bureau) ─────────────────────────────── */

function inhoud(w: Werkruimte): string {
  const delen: string[] = [];
  if (w.pagina) delen.push('pagina');
  if (w.vensters.length) delen.push(`${w.vensters.length} venster${w.vensters.length === 1 ? '' : 's'}`);
  if (w.apps.length) delen.push(w.apps.map((a) => a.id).join(', '));
  return delen.join(' + ') || 'niets vastgelegd';
}

export function lijstAntwoordW(lijst: readonly Werkruimte[]): string {
  if (!lijst.length) return 'Er zijn nog geen werkruimtes. Zeg: bewaar dit als werkruimte Focus.';
  const namen = lijst.map((w) => w.naam).join(', ');
  return `${lijst.length === 1 ? 'Één werkruimte' : `${lijst.length} werkruimtes`}: ${namen}. Zeg "zet mijn <naam>-werkruimte klaar".`;
}

export function bewaardAntwoordW(w: Werkruimte): string {
  return `Bewaard als ${w.naam} (${inhoud(w)}). Zet terug met: zet mijn ${w.naam.toLowerCase()}-werkruimte klaar.`;
}

export function klaarAntwoordW(w: Werkruimte): string {
  return `${w.naam}-werkruimte staat klaar (${inhoud(w)}).`;
}

export function wegAntwoordW(naam: string): string {
  return `Werkruimte ${naam} is weg.`;
}

export function onbekendAntwoord(naam: string, lijst: readonly Werkruimte[]): string {
  if (!lijst.length) return `Die werkruimte ken ik niet -- er zijn er nog geen. Zeg: bewaar dit als werkruimte ${naam}.`;
  return `Die werkruimte ken ik niet. Je hebt: ${lijst.map((w) => w.naam).join(', ')}.`;
}
