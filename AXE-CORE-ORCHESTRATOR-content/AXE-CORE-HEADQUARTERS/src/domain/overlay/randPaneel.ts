/**
 * Het rand-paneel (2 dec, Luka — Pulsar's diff-paneel in AXE-vorm): een
 * strook aan de rechterrand die bij hover uitklapt. Hier staan alleen de
 * beslissingen die zonder scherm te toetsen zijn: de maten, en het lezen
 * van `git diff --stat` + `git status --porcelain` (geschreven door de
 * Tauri-opdracht git_wijzigingen). Puur, geen I/O.
 */

/** Ingeklapt is het paneel een strook icoontjes van 46 px aan de rechterrand. */
export const PANEEL_STRIP_B = 46;
/** Uitgeklapt is het een paneel van 384 px (3 dec: 340 → 384, de zijbalk draagt nu vijf secties en een zoekveld). */
export const PANEEL_B = 384;
/** Het paneel neemt nooit meer dan dit deel van de schermhoogte. */
export const PANEEL_H_DEEL = 0.6;
/** Maar ook nooit hoger dan dit — anders wordt het een tweede hoofdvenster. */
export const PANEEL_H_MAX = 640;

export function paneelHoogte(schermH: number): number {
  return Math.min(PANEEL_H_MAX, Math.round(schermH * PANEEL_H_DEEL));
}

export interface GitStand {
  bestanden: number;
  plus: number;
  min: number;
  /** Ongetrackte bestanden (?? in git status --porcelain). */
  ongetrackt: number;
  leeg: boolean;
}

const SAMENVATTING_RE = /(\d+)\s+files?\s+changed(?:,\s+(\d+)\s+insertions?\(\+\))?(?:,\s+(\d+)\s+deletions?\(-\))?/;

/**
 * Leest de kale uitvoer van de Tauri-opdracht git_wijzigingen: eerst de
 * diff-stat, dan de scheiding `-- ongetrackt --`, dan de porcelain-regels.
 * Elke onbekende vorm telt als leeg — een paneel dat oude cijfers toont
 * omdat het parsen faalde is erger dan een paneel dat niets toont.
 */
export function leesGitStand(ruw: string): GitStand {
  const [diffDeel, statusDeel = ''] = ruw.split('-- ongetrackt --');
  const m = diffDeel.match(SAMENVATTING_RE);
  const ongetrackt = statusDeel.split('\n').filter((r) => r.startsWith('??')).length;
  if (!m) {
    return { bestanden: 0, plus: 0, min: 0, ongetrackt, leeg: ongetrackt === 0 };
  }
  const bestanden = Number(m[1]);
  const plus = Number(m[2] ?? 0);
  const min = Number(m[3] ?? 0);
  return { bestanden, plus, min, ongetrackt, leeg: bestanden === 0 && ongetrackt === 0 };
}

/** De cijfers als één regel: "7 files · +120 −30 · 2 new". */
export function gitStandTekst(g: GitStand): string {
  const delen: string[] = [];
  if (g.bestanden > 0) delen.push(`${g.bestanden} file${g.bestanden === 1 ? '' : 's'}`);
  if (g.plus > 0 || g.min > 0) delen.push(`+${g.plus} −${g.min}`);
  if (g.ongetrackt > 0) delen.push(`${g.ongetrackt} new`);
  return delen.length ? delen.join(' · ') : 'No changes';
}
