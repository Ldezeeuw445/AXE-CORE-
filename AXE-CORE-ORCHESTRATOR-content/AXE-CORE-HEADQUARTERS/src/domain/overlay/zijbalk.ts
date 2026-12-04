/**
 * De zijbalk (3 dec, Luka: "dat ik uiteindelijk alles op de computer
 * eigenlijk met AXE Core zou kunnen doen").
 *
 * Het rand-paneel was één ding: Claude live. Nu is het een zijbalk met
 * secties die je zelf inricht (volgorde, verbergen, inklappen), een zoekveld
 * dat over alles zoekt, en snelle acties op de Mac.
 *
 * Hier staan alleen de beslissingen die zonder scherm te toetsen zijn. Geen
 * I/O: de Tauri-opdrachten en de computer-worker zitten in
 * infrastructure/gateways/zijbalkMac.ts.
 *
 * De belangrijkste regel van dit bestand: een actie kiest NOOIT zelf of hij
 * om bevestiging vraagt. Elke actie noemt een tool-id van de risicoladder
 * (riskTiers.ts) en de ladder beslist. Dat is dezelfde reden waarom de ladder
 * bestaat: een vlag per knop drijft weg, een trede niet.
 */
import { RISK_TIERS, tierFor, type RiskTier } from '@/domain/tools/riskTiers';
import { jobLoopt, type AxeJob } from '@/domain/tierRouter/axeJobRegels';

/* ── Secties en indeling ─────────────────────────────────────────────── */

export const SECTIES = ['claude', 'mac', 'open', 'agents', 'klembord'] as const;
export type SectieId = (typeof SECTIES)[number];

export const SECTIE_NAAM: Record<SectieId, string> = {
  claude: 'Claude live',
  mac: 'Mac',
  open: 'Open',
  agents: 'Managers',
  klembord: 'Clipboard & files',
};

export interface Indeling {
  /** Volgorde van boven naar onder. Altijd alle secties, precies één keer. */
  volgorde: SectieId[];
  /** Weggezet in "inrichten"; staat niet in de strook en niet in het paneel. */
  verborgen: SectieId[];
  /** Ingeklapt: alleen de kop is zichtbaar. */
  ingeklapt: SectieId[];
  /** Vastgezet: het paneel klapt niet in als de muis weggaat. */
  vast: boolean;
}

export const STANDAARD_INDELING: Indeling = {
  volgorde: [...SECTIES],
  verborgen: [],
  ingeklapt: [],
  vast: false,
};

function isSectie(x: unknown): x is SectieId {
  return typeof x === 'string' && (SECTIES as readonly string[]).includes(x);
}

/**
 * Maakt van wat er in localStorage stond een geldige indeling. Onbekende
 * secties vallen weg, dubbele ook, en een sectie die later is bijgekomen komt
 * achteraan — anders zou een nieuwe sectie onzichtbaar blijven voor iedereen
 * die de zijbalk ooit had ingericht.
 */
export function normaliseerIndeling(ruw: unknown): Indeling {
  const r = (ruw && typeof ruw === 'object' ? ruw : {}) as Partial<Record<keyof Indeling, unknown>>;
  const lijst = (x: unknown): SectieId[] =>
    Array.isArray(x) ? x.filter(isSectie).filter((s, i, a) => a.indexOf(s) === i) : [];
  const volgorde = lijst(r.volgorde);
  for (const s of SECTIES) if (!volgorde.includes(s)) volgorde.push(s);
  return {
    volgorde,
    verborgen: lijst(r.verborgen),
    ingeklapt: lijst(r.ingeklapt),
    vast: r.vast === true,
  };
}

/** Een sectie één plek omhoog (-1) of omlaag (+1). Aan de rand gebeurt niets. */
export function verplaats(ind: Indeling, id: SectieId, richting: -1 | 1): Indeling {
  const v = [...ind.volgorde];
  const i = v.indexOf(id);
  const j = i + richting;
  if (i < 0 || j < 0 || j >= v.length) return ind;
  [v[i], v[j]] = [v[j], v[i]];
  return { ...ind, volgorde: v };
}

function wissel(lijst: SectieId[], id: SectieId): SectieId[] {
  return lijst.includes(id) ? lijst.filter((s) => s !== id) : [...lijst, id];
}

export const wisselVerborgen = (ind: Indeling, id: SectieId): Indeling => ({ ...ind, verborgen: wissel(ind.verborgen, id) });
export const wisselIngeklapt = (ind: Indeling, id: SectieId): Indeling => ({ ...ind, ingeklapt: wissel(ind.ingeklapt, id) });

/** Wat de strook en het paneel tonen, in jouw volgorde. */
export function zichtbareSecties(ind: Indeling): SectieId[] {
  return ind.volgorde.filter((s) => !ind.verborgen.includes(s));
}

/* ── Acties op de Mac ────────────────────────────────────────────────── */

/**
 * Hoe een actie uitgevoerd wordt.
 *  - `lokaal`: een Tauri-opdracht die al bestaat (notch-knoppen, schakelaars,
 *    Finder, klembord). Werkt zonder login en zonder worker.
 *  - `worker`: een tool van de computer-worker, via core_tasks — dezelfde weg
 *    als AXE's [COMPUTER:] en [COMPUTER_RUN:].
 *  - `axe`: een vraag aan AXE zelf. "Wat staat er op mijn scherm?" heeft een
 *    vision-model nodig dat de schermfoto leest; dat doet AXE's gesprek al
 *    (screen.observe + groundScreenObservation). Hier nog een keer nabouwen
 *    zou een tweede waarheid worden.
 */
export type Uitvoering = 'lokaal' | 'worker' | 'axe';

export interface MacActie {
  id: string;
  label: string;
  /** Kort, voor de zoekresultaten. */
  uitleg: string;
  /** Het tool-id op de risicoladder. De ladder beslist over bevestigen. */
  tool: string;
  uitvoering: Uitvoering;
  /** Extra zoekwoorden (Nederlands en Engels door elkaar, zoals Luka praat). */
  woorden: string[];
  /** Staat in een eigen rij (helderheid naast volume), niet als tegel. */
  rij?: 'helderheid';
}

/**
 * Lokale acties hangen aan `mac.schakel` op de ladder: ze veranderen iets op
 * de Mac dat je met dezelfde knop terugdraait. De ladder kent geen apart id
 * voor "volume" — een eigen id toevoegen zou het ook in de [COMPUTER_RUN:]
 * catalogus van het model zetten, en de worker kent het niet.
 */
export const MAC_ACTIES: MacActie[] = [
  { id: 'mute', label: 'Mute', uitleg: 'Sound on/off', tool: 'mac.schakel', uitvoering: 'lokaal', woorden: ['mute', 'stil', 'geluid', 'sound', 'volume'] },
  { id: 'scherm-uit', label: 'Screen off', uitleg: 'Display to sleep', tool: 'mac.schakel', uitvoering: 'lokaal', woorden: ['scherm uit', 'display sleep', 'slaap'] },
  { id: 'donker', label: 'Dark / light', uitleg: 'Switch appearance', tool: 'mac.schakel', uitvoering: 'lokaal', woorden: ['donker', 'licht', 'dark mode', 'light mode', 'thema'] },
  { id: 'iconen', label: 'Desktop icons', uitleg: 'Hide or show desktop icons', tool: 'mac.schakel', uitvoering: 'lokaal', woorden: ['iconen', 'bureaublad', 'desktop icons', 'opruimen'] },
  { id: 'wakker', label: 'Stay awake', uitleg: 'Keep the Mac awake (8 h)', tool: 'mac.schakel', uitvoering: 'lokaal', woorden: ['wakker', 'caffeinate', 'awake', 'niet slapen'] },
  { id: 'schermafbeelding', label: 'Screenshot', uitleg: 'Pick an area, saved to the Desktop', tool: 'mac.schakel', uitvoering: 'lokaal', woorden: ['screenshot', 'schermafbeelding', 'schermfoto', 'capture'] },
  { id: 'wat-zie-ik', label: 'What is on screen?', uitleg: 'AXE looks and answers in the chat', tool: 'screen.observe', uitvoering: 'axe', woorden: ['scherm', 'wat zie ik', 'screen', 'kijk mee'] },
  { id: 'helder-op', label: 'Brighter', uitleg: 'Screen brightness up', tool: 'mac.schakel', uitvoering: 'lokaal', rij: 'helderheid', woorden: ['helderheid', 'helderder', 'brightness', 'lichter'] },
  { id: 'helder-neer', label: 'Dimmer', uitleg: 'Screen brightness down', tool: 'mac.schakel', uitvoering: 'lokaal', rij: 'helderheid', woorden: ['helderheid', 'donkerder', 'brightness', 'dimmen'] },
  { id: 'instellingen', label: 'System Settings', uitleg: 'Open System Settings (shows only)', tool: 'app.open', uitvoering: 'worker', woorden: ['systeeminstellingen', 'instellingen', 'system settings', 'preferences'] },
];

export function macActie(id: string): MacActie | undefined {
  return MAC_ACTIES.find((a) => a.id === id);
}

/** De tegels in het raster: alles behalve wat een eigen rij heeft. */
export const MAC_TEGELS = MAC_ACTIES.filter((a) => !a.rij);

/* ── Draaiende apps ──────────────────────────────────────────────────── */

export interface DraaiendeApp { naam: string; actief: boolean }

/**
 * Leest wat app.list van de worker teruggeeft (JSON-array uit
 * NSWorkspace.runningApplications, alleen gewone apps). De actieve bovenaan,
 * de rest op naam. AXE CORE zelf laten we weg: daar "naartoe wisselen" vanuit
 * zijn eigen zijbalk is een knop die niets doet.
 */
export function leesDraaiendeApps(ruw: string): DraaiendeApp[] {
  let lijst: unknown;
  try { lijst = JSON.parse(ruw); } catch { return []; }
  if (!Array.isArray(lijst)) return [];
  const uit: DraaiendeApp[] = [];
  for (const a of lijst) {
    const naam = typeof a?.name === 'string' ? a.name.trim() : '';
    if (!naam || /^axe core$/i.test(naam) || uit.some((x) => x.naam === naam)) continue;
    uit.push({ naam, actief: a.active === true });
  }
  return uit.sort((a, b) => Number(b.actief) - Number(a.actief) || a.naam.localeCompare(b.naam));
}

/* ── Stand van een manager ───────────────────────────────────────────── */

export type ManagerStaat = 'leeg' | 'bezig' | 'wacht' | 'klaar' | 'fout';
export interface ManagerStand { staat: ManagerStaat; tekst: string }

/** Hoe lang een afgeronde job nog als "laatste stand" telt. */
export const MANAGER_KLAAR_ZICHTBAAR_MS = 12 * 60 * 60 * 1000;

/**
 * De stand van één manager uit de echte jobs (axe_jobs_v1, dezelfde store
 * als de jobbalk), niet uit het gesprek geraden:
 *  - een job die op Luka wacht (goedkeuring) gaat voor alles;
 *  - dan een lopende job, met zijn laatste stap;
 *  - dan de laatst afgeronde van de laatste 12 uur;
 *  - anders het laatste bericht uit het gesprek (`chatTekst`), of "leeg".
 * Een job hoort bij een manager via `chat` (in wiens gesprek hij begon) of
 * omdat de manager hem zelf draait (`agent`).
 */
export function managerStand(
  jobs: readonly AxeJob[],
  id: string,
  nu: number,
  chatTekst: string | null,
): ManagerStand {
  const van = jobs
    .filter((j) => j.chat === id || j.agent === id)
    .sort((a, b) => b.startedAt - a.startedAt);
  const wacht = van.find((j) => j.state === 'waiting');
  if (wacht) return { staat: 'wacht', tekst: wacht.approvalVraag || `Waiting for you: ${wacht.title}` };
  const loopt = van.find((j) => jobLoopt(j.state));
  if (loopt) {
    const stap = loopt.stappen?.[loopt.stappen.length - 1];
    return { staat: 'bezig', tekst: stap ? `${loopt.title} · ${stap}` : loopt.title };
  }
  const af = van.find((j) => nu - (j.finishedAt ?? j.startedAt) < MANAGER_KLAAR_ZICHTBAAR_MS);
  if (af) return { staat: af.state === 'failed' ? 'fout' : 'klaar', tekst: af.summary || af.title };
  if (chatTekst) return { staat: 'klaar', tekst: chatTekst };
  return { staat: 'leeg', tekst: 'No conversation yet' };
}

/** Leest de bewaarde job-store (zustand persist) zonder hem te importeren. */
export function leesJobOpslag(ruw: string | null): AxeJob[] {
  if (!ruw) return [];
  try {
    const j = JSON.parse(ruw) as { state?: { jobs?: unknown } };
    return Array.isArray(j?.state?.jobs) ? (j.state!.jobs as AxeJob[]) : [];
  } catch { return []; }
}

/** Apps die in één klik open moeten (via app.open van de worker). */
export const SNELLE_APPS = ['Finder', 'Safari', 'Mail', 'Calendar', 'Notes', 'Terminal', 'Messages', 'Spotify'] as const;

/**
 * Hoe de actie gestart werd. Dat telt, en dat is de hele reden voor deze
 * functie:
 *  - `knop`: Luka klikte een knop waar de actie letterlijk op staat
 *    ("Mute", "Open Safari"). Die klik ís de bevestiging.
 *  - `getypt`: de actie komt uit vrije tekst (zoekveld + Enter, een
 *    terminal-opdracht, een appnaam die je intypte). Daar kan een typfout of
 *    een verkeerd zoekresultaat in zitten, dus de ladder mag strenger zijn.
 */
export type Aanleiding = 'knop' | 'getypt';

/**
 * Moet de zijbalk eerst een bevestigingskaart tonen?
 *
 * Leunt volledig op de ladder:
 *  - observe ('auto') vraagt nooit.
 *  - safe_execute ('auto_per_workspace'): een directe klik op een benoemde knop
 *    is genoeg; uit getypte tekst vragen we, tenzij die trede onthouden is.
 *  - write en consequential vragen altijd, hoe ook gestart, en `onthouden`
 *    helpt daar nooit (canBeRemembered: false) — een vrije terminal-opdracht
 *    wordt dus nooit automatisch.
 * Een tool die niet op de ladder staat gooit (tierFor), en dat is goed: wat
 * niemand indeelde draait niet.
 */
export function moetBevestigen(tool: string, aanleiding: Aanleiding, onthouden = false): boolean {
  const spec = RISK_TIERS[tierFor(tool)];
  if (spec.behaviour === 'auto') return false;
  if (spec.behaviour === 'auto_per_workspace') {
    if (aanleiding === 'knop') return false;
    return !(onthouden && spec.canBeRemembered);
  }
  return true;
}

/** Welke trede op de bevestigingskaart staat, zodat Mute en een vrije terminal-opdracht nooit hetzelfde ogen. */
export function trede(tool: string): { label: string; tier: RiskTier } {
  const tier = tierFor(tool);
  return { label: RISK_TIERS[tier].label, tier };
}

/**
 * Welke worker voert een Mac-actie uit de zijbalk uit?
 *
 * De zijbalk staat op een scherm van één Mac, dus "open Safari" hoort op
 * DIE Mac te gebeuren — niet op de voorkeursmachine van AXE's chat, die de
 * iMac kan zijn terwijl je achter de Mac mini zit. De worker meldt zich aan
 * onder zijn korte hostnaam (worker.mjs: hostname().split('.')[0]), dus die
 * vergelijken we. Pas als deze Mac geen worker heeft: de voorkeur, en anders
 * alleen als er precies één online is. Twee en geen keuze = niet raden.
 */
export function kiesDezeMac<T extends { id: string }>(
  online: readonly T[],
  hostnaam: string | null,
  voorkeur: string | null,
): T | null {
  const kort = (hostnaam ?? '').split('.')[0].toLowerCase();
  if (kort) {
    const hier = online.find((d) => d.id.toLowerCase() === kort);
    if (hier) return hier;
  }
  if (voorkeur) {
    const v = online.find((d) => d.id === voorkeur);
    if (v) return v;
  }
  return online.length === 1 ? online[0] : null;
}

/* ── Zoeken over alles ───────────────────────────────────────────────── */

export type ZoekSoort = 'actie' | 'app' | 'tab' | 'manager' | 'klembord' | 'bestand' | 'open' | 'notitie';

export interface ZoekItem {
  soort: ZoekSoort;
  id: string;
  titel: string;
  sub?: string;
  woorden?: string[];
}

const norm = (s: string) => s.toLowerCase().normalize('NFD').replace(/[̀-ͯ]/g, '').trim();

/**
 * Score van één item tegen de zoektekst. 0 = geen treffer.
 * Begin van de titel > begin van een woord > ergens in titel > zoekwoord > sub.
 * Bewust simpel en voorspelbaar: wie "ma" typt moet Mail en Managers boven
 * "Format" zien, elke keer weer, anders leert je hand de lijst niet.
 */
export function zoekScore(item: ZoekItem, q: string): number {
  const n = norm(q);
  if (!n) return 0;
  const titel = norm(item.titel);
  if (titel === n) return 100;
  if (titel.startsWith(n)) return 80;
  if (titel.split(/[\s/·\-_.]+/).some((w) => w.startsWith(n))) return 60;
  if (titel.includes(n)) return 40;
  if ((item.woorden ?? []).some((w) => norm(w).includes(n))) return 30;
  if (item.sub && norm(item.sub).includes(n)) return 10;
  return 0;
}

/** Volgorde bij gelijke score: wat je doet boven wat je leest. */
const SOORT_GEWICHT: Record<ZoekSoort, number> = {
  actie: 6, app: 5, open: 5, tab: 4, manager: 3, notitie: 3, bestand: 2, klembord: 1,
};

export function zoek(items: ZoekItem[], q: string, max = 12): ZoekItem[] {
  return items
    .map((it, i) => ({ it, i, s: zoekScore(it, q) }))
    .filter((x) => x.s > 0)
    .sort((a, b) => b.s - a.s || SOORT_GEWICHT[b.it.soort] - SOORT_GEWICHT[a.it.soort] || a.i - b.i)
    .slice(0, max)
    .map((x) => x.it);
}

/* ── Klembordgeschiedenis ────────────────────────────────────────────── */

export const KLEMBORD_MAX = 25;
export const KLEMBORD_TEKST_MAX = 5000;

/**
 * Mag deze tekst in de geschiedenis (localStorage)?
 *
 * Luka kopieert sleutels uit AXE-VAULT. Die mogen nooit in localStorage
 * belanden, en "het is maar lokaal" is geen argument: elk venster van de app
 * leest dezelfde opslag. Dus: alles wat op een sleutel, token of wachtwoord
 * lijkt blijft eruit. Liever een paar onschuldige strings te veel weigeren
 * dan één sleutel bewaren.
 */
export function magInGeschiedenis(tekst: string): boolean {
  const t = tekst.trim();
  if (!t || t.length > KLEMBORD_TEKST_MAX) return false;
  // Bekende sleutelvormen.
  if (/\b(sk|pk|rk)[-_](live|test|proj|ant|or)?[-_]?[A-Za-z0-9_-]{12,}/.test(t)) return false;
  if (/\beyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}/.test(t)) return false; // JWT
  if (/\b(ghp|gho|github_pat|glpat|xox[abp]|AKIA|AIza)[A-Za-z0-9_-]{10,}/.test(t)) return false;
  if (/-----BEGIN [A-Z ]*PRIVATE KEY-----/.test(t)) return false;
  if (/\b[A-Z0-9_]*(KEY|TOKEN|SECRET|PASSWORD|PASSWD)[A-Z0-9_]*\s*[=:]\s*\S{6,}/i.test(t)) return false;
  // Eén lang woord zonder spaties dat op willekeur lijkt: hex of base64.
  if (!/\s/.test(t) && t.length >= 24 && !/^https?:\/\//.test(t) && !t.includes('/')) {
    const soorten = [/[a-z]/, /[A-Z]/, /\d/].filter((r) => r.test(t)).length;
    if (/^[A-Fa-f0-9]+$/.test(t) || soorten >= 3) return false;
  }
  return true;
}

/** Nieuwe tekst bovenaan; een eerdere kopie van dezelfde tekst schuift mee omhoog. */
export function voegToeAanKlembord(lijst: string[], tekst: string): string[] {
  if (!magInGeschiedenis(tekst)) return lijst;
  if (lijst[0] === tekst) return lijst;
  return [tekst, ...lijst.filter((x) => x !== tekst)].slice(0, KLEMBORD_MAX);
}

/** Wat er van een lang klembord-item op één regel past. */
export function klembordRegel(tekst: string, max = 70): string {
  const een = tekst.replace(/\s+/g, ' ').trim();
  return een.length > max ? `${een.slice(0, max - 1)}…` : een;
}

/* ── Recente bestanden ───────────────────────────────────────────────── */

export interface RecentBestand {
  pad: string;
  naam: string;
  map: string;
}

/**
 * Leest de uitvoer van de Tauri-opdracht recente_bestanden (één pad per
 * regel, nieuwste eerst). Verborgen bestanden en Library-rommel vallen weg;
 * dat zijn geen bestanden die jij "net open had".
 */
export function leesRecenteBestanden(ruw: string, max = 12): RecentBestand[] {
  const uit: RecentBestand[] = [];
  for (const regel of ruw.split('\n')) {
    const pad = regel.trim();
    if (!pad.startsWith('/')) continue;
    if (/\/\.|\/Library\/|\/node_modules\//.test(pad)) continue;
    const delen = pad.split('/');
    const naam = delen.pop() || pad;
    const map = delen.slice(-1)[0] ?? '';
    if (uit.some((b) => b.pad === pad)) continue;
    uit.push({ pad, naam, map });
    if (uit.length >= max) break;
  }
  return uit;
}

/* ── Notities, geheugen en mail doorzoeken ───────────────────────────── */

/** Opgeschoonde notitie-HTML naar platte tekst (alleen voor zoeken en tonen). */
export function notitieTekst(html: string): string {
  return html
    .replace(/<br\s*\/?>|<\/(p|div|li)>/gi, ' ')
    .replace(/<[^>]+>/g, '')
    .replace(/&nbsp;/g, ' ')
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/\s+/g, ' ')
    .trim();
}

/**
 * Zoeken in Gmail opent je eigen inbox in de browser met de zoekopdracht —
 * de app heeft geen eigen mail-API (de Review Desk-bron leest alleen
 * concepten op de VPS). Zo staat er nooit mail in de app die er niet hoort.
 */
export function gmailZoekUrl(q: string): string {
  return `https://mail.google.com/mail/u/0/#search/${encodeURIComponent(q.trim())}`;
}

/* ── Open in één klik ────────────────────────────────────────────────── */

export type OpenDoel =
  | { soort: 'route'; route: string }
  | { soort: 'venster'; venster: 'notes' | 'phone' }
  | { soort: 'link'; url: string };

export interface OpenItem {
  id: string;
  label: string;
  doel: OpenDoel;
  woorden: string[];
}

/**
 * Notities, agenda, mail, taken, rekeningen — waar ze in AXE al wonen. Geen
 * nieuwe schermen: elk item opent wat er al is (een tab in het hoofdvenster,
 * een zwevend venster, of je gewone mail in de browser).
 */
export const OPEN_ITEMS: OpenItem[] = [
  { id: 'notes', label: 'Notes', doel: { soort: 'venster', venster: 'notes' }, woorden: ['notities', 'notes', 'kladblok'] },
  { id: 'calendar', label: 'Calendar', doel: { soort: 'route', route: '/calendar' }, woorden: ['agenda', 'calendar', 'afspraken'] },
  { id: 'mail', label: 'Mail', doel: { soort: 'link', url: 'https://mail.google.com/' }, woorden: ['mail', 'gmail', 'inbox', 'email'] },
  { id: 'tasks', label: 'Tasks', doel: { soort: 'route', route: '/tasks' }, woorden: ['taken', 'tasks', 'todo'] },
  { id: 'wacht', label: 'Waiting on you', doel: { soort: 'route', route: '/wacht' }, woorden: ['wacht op jou', 'goedkeuren', 'approvals'] },
  { id: 'finance', label: 'Accounts', doel: { soort: 'route', route: '/finance' }, woorden: ['rekeningen', 'accounts', 'finance', 'geld', 'bank'] },
  { id: 'memory', label: 'Memory', doel: { soort: 'route', route: '/memory' }, woorden: ['geheugen', 'memory', 'onthouden'] },
  { id: 'phone', label: 'Phone', doel: { soort: 'venster', venster: 'phone' }, woorden: ['telefoon', 'phone', 'a17'] },
];
