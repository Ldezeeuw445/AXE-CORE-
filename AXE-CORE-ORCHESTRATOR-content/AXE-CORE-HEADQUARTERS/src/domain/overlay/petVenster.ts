/**
 * De desktop-pet: het AXE-driehoekje als eigen venster op het bureaublad.
 *
 * Waarom deze getallen hier staan en niet in de pagina of de gateway: de
 * venstermaat, de sleepdrempel en de startplek zijn één ontwerpbeslissing,
 * en twee van de drie plekken die ze nodig hebben (FloatPet en
 * zwevendeVensters) mogen elkaar niet hoeven kennen. Zie notchMaten.ts voor
 * hetzelfde patroon bij de notch.
 */

import type { NotchToestand } from '@/domain/overlay/notchLeven';

/** Vierkant venster; het gezicht zelf is ~150px, de rest is sleepruimte. */
export const PET_VENSTER_B = 220;
export const PET_VENSTER_H = 220;

/** Minder dan dit aantal pixels bewogen = een klik, geen sleep. Zes px is de
 *  grens die macOS zelf ook hanteert tussen klik en drag. */
export const PET_SLEEP_DREMPEL = 6;

/** Zo lang blijft het blije gezicht staan na een klik, daarna weer rust. */
export const PET_BLIJ_MS = 1600;

/** Afstand tot de rechter- en onderrand als er nog geen bewaarde plek is. De
 *  90 is geen toeval: daar moet het Dock nog onder kunnen. */
export const PET_RAND_X = 40;
export const PET_RAND_Y = 90;

/** Of de pet aan stond toen de app sloot; dan komt hij bij de volgende start
 *  vanzelf terug. localStorage is gedeeld tussen de vensters van dezelfde
 *  app, dus de pet zelf en de schil lezen dezelfde sleutel. */
const PET_AAN_SLEUTEL = 'axe_pet_aan';

export function leesPetAan(): boolean {
  try {
    return typeof localStorage !== 'undefined' && localStorage.getItem(PET_AAN_SLEUTEL) === '1';
  } catch {
    return false;
  }
}

export function bewaarPetAan(aan: boolean): void {
  try {
    if (typeof localStorage !== 'undefined') localStorage.setItem(PET_AAN_SLEUTEL, aan ? '1' : '0');
  } catch { /* alleen niet onthouden */ }
}

export interface PetScherm { x: number; y: number; b: number; h: number }

/** Eerste plek: rechtsonder op het scherm waar je zit, boven het Dock. */
export function petPlek(scherm: PetScherm): { x: number; y: number } {
  return {
    x: scherm.x + scherm.b - PET_VENSTER_B - PET_RAND_X,
    y: scherm.y + scherm.h - PET_VENSTER_H - PET_RAND_Y,
  };
}

/** Klik of sleep? Alleen de afstand telt; de pagina meet, deze beslist. */
export function isSleep(dx: number, dy: number): boolean {
  return Math.hypot(dx, dy) >= PET_SLEEP_DREMPEL;
}

/** Hoe vaak de pet de status opvraagt. Dezelfde bronnen als de notch
 *  (taken + approvals + bereikbaarheid), maar alleen als aantallen — de pet
 *  toont een gezicht, geen lijst. */
export const PET_STATUS_MS = 5000;

/**
 * Dezelfde vertaling als AXE_STEMMING in AxeOverlayNotch: luistert is voor
 * de pet gewoon rust (hij heeft zelf geen microfoon), denkt telt als werkt,
 * en onbereikbaar is de enige echte fout die hij kent.
 */
export function petStemming(t: NotchToestand): 'rust' | 'werkt' | 'wacht' | 'fout' {
  switch (t) {
    case 'werkt':
    case 'denkt':
      return 'werkt';
    case 'wacht':
      return 'wacht';
    case 'onbereikbaar':
      return 'fout';
    default:
      return 'rust';
  }
}

/** Waar een klik heen gaat: wacht er iets óp Luka, dan meteen naar die
 *  vraag. Anders naar het gesprek. */
export function petKlikDoel(t: NotchToestand): 'approvals' | 'chat' {
  return t === 'wacht' ? 'approvals' : 'chat';
}

/* ── Leven (2 dec, Luka: "zoals de Kimi-pet") ──────────────────────────────
 * In rust doet de pet af en toe iets uit zichzelf: even opleven, dan weer
 * stil. Wacht er iets óp Luka, dan hupt hij zachtjes tot het beantwoord is.
 * De keuzes en getallen staan hier zodat ze zonder DOM te toetsen zijn; de
 * pagina houdt alleen timers bij. */

export const PET_IDLE_ACTIES = ['draai', 'wiebel', 'spring', 'kijk'] as const;
export type PetIdleActie = (typeof PET_IDLE_ACTIES)[number];

/** Tussen twee eigen initiatieven. Korter wordt afleiding, langer wordt een
 *  standbeeld. */
export const PET_IDLE_MIN_MS = 18_000;
export const PET_IDLE_MAX_MS = 40_000;

export function idleWachtMs(willekeur: () => number = Math.random): number {
  return PET_IDLE_MIN_MS + Math.floor(willekeur() * (PET_IDLE_MAX_MS - PET_IDLE_MIN_MS));
}

/** Niet twee keer dezelfde achter elkaar — dat leest als een hapering in
 *  plaats van een gewoonte. */
export function kiesIdleActie(vorige: PetIdleActie | null, willekeur: () => number = Math.random): PetIdleActie {
  const keuze = PET_IDLE_ACTIES.filter((a) => a !== vorige);
  return keuze[Math.floor(willekeur() * keuze.length)];
}

/** Hoe lang elke one-shot duurt; de keyframes in FloatPet.css volgen dit. */
export const PET_ACTIE_MS: Record<PetIdleActie, number> = {
  draai: 900,
  wiebel: 1200,
  spring: 750,
  kijk: 1400,
};

/** Zo lang blijft de ballon staan. */
export const PET_BALLON_MS = 4000;

/**
 * Een ballon verschijnt alleen bij een verandering die Luka moet weten —
 * niet bij elke poll, want een ballon die er altijd staat lees je nooit
 * meer. De tekst is de uitleg van beoordeelNotch: dezelfde woorden als de
 * notch, zodat pet en strook één verhaal vertellen.
 */
export function petBallon(vorige: NotchToestand, nu: NotchToestand, uitleg: string): string | null {
  if (vorige === nu) return null;
  if (nu === 'wacht' || nu === 'onbereikbaar') return uitleg;
  return null;
}
