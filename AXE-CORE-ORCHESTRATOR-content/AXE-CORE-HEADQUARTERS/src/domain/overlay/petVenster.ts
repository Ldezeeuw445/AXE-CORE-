/**
 * De desktop-pet: het AXE-driehoekje als eigen venster op het bureaublad.
 *
 * Waarom deze getallen hier staan en niet in de pagina of de gateway: de
 * venstermaat, de sleepdrempel en de startplek zijn één ontwerpbeslissing,
 * en twee van de drie plekken die ze nodig hebben (FloatPet en
 * zwevendeVensters) mogen elkaar niet hoeven kennen. Zie notchMaten.ts voor
 * hetzelfde patroon bij de notch.
 */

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
