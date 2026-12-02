/**
 * Wat een regelkaart mag zijn, en hoe één begrensde wijziging eruitziet.
 *
 * De evaluator rekent op deze grenzen. Een voorstel buiten de kaart is geen
 * "creatieve parameter" — het is ongeldig, en de lus telt het als mislukte
 * hypothese, niet als experiment.
 */

import type { RuleCard } from './types';
import { fingerprint } from './hash';

const ATR = { min: 1, max: 3, step: 0.25 };
const RR = { min: 1, max: 4, step: 0.5 };
const VOL = { min: 0.8, max: 3, step: 0.25 };

export function validateRuleCard(card: RuleCard): RuleCard {
  if (!Number.isFinite(card.atrMultiple) || card.atrMultiple < ATR.min || card.atrMultiple > ATR.max) {
    throw new Error(`atrMultiple ${card.atrMultiple} outside ${ATR.min}–${ATR.max}`);
  }
  if (card.rewardRisk != null && (card.rewardRisk < RR.min || card.rewardRisk > RR.max)) {
    throw new Error(`rewardRisk ${card.rewardRisk} outside ${RR.min}–${RR.max}`);
  }
  if (card.volMax != null && (card.volMax < VOL.min || card.volMax > VOL.max)) {
    throw new Error(`volMax ${card.volMax} outside ${VOL.min}–${VOL.max}`);
  }
  return {
    atrMultiple: roundTo(card.atrMultiple, ATR.step),
    rewardRisk: card.rewardRisk == null ? null : roundTo(card.rewardRisk, RR.step),
    volMax: card.volMax == null ? null : roundTo(card.volMax, VOL.step),
  };
}

function roundTo(n: number, step: number): number {
  return Math.round(n / step) * step;
}

export function cardKey(card: RuleCard): string {
  return fingerprint(validateRuleCard(card));
}

export function cardsEqual(a: RuleCard, b: RuleCard): boolean {
  return cardKey(a) === cardKey(b);
}

/** Aantal knoppen dat van de baseline verschilt — de lus mag er precies één draaien. */
function changedKeys(from: RuleCard, to: RuleCard): Array<keyof RuleCard> {
  const keys: Array<keyof RuleCard> = ['atrMultiple', 'rewardRisk', 'volMax'];
  return keys.filter(k => from[k] !== to[k]);
}

export function isBoundedChange(from: RuleCard, to: RuleCard): boolean {
  try {
    validateRuleCard(to);
  } catch {
    return false;
  }
  return changedKeys(from, to).length === 1;
}

export function neighbours(card: RuleCard): RuleCard[] {
  const out: RuleCard[] = [];
  const add = (patch: Partial<RuleCard>) => {
    try { out.push(validateRuleCard({ ...card, ...patch })); } catch { /* buiten de kaart */ }
  };
  add({ atrMultiple: card.atrMultiple - ATR.step });
  add({ atrMultiple: card.atrMultiple + ATR.step });
  if (card.rewardRisk != null) {
    add({ rewardRisk: card.rewardRisk - RR.step });
    add({ rewardRisk: card.rewardRisk + RR.step });
  }
  if (card.volMax != null) {
    add({ volMax: card.volMax - VOL.step });
    add({ volMax: card.volMax + VOL.step });
  }
  return out.filter(n => !cardsEqual(n, card));
}

/** De rasterpunten waaruit één voorstel mag kiezen. */
export function proposalGrid(current: RuleCard): RuleCard[] {
  const out: RuleCard[] = [];
  for (let a = ATR.min; a <= ATR.max + 1e-9; a += ATR.step) {
    if (Math.abs(a - current.atrMultiple) < 1e-9) continue;
    out.push(validateRuleCard({ ...current, atrMultiple: a }));
  }
  for (let r = RR.min; r <= RR.max + 1e-9; r += RR.step) {
    if (current.rewardRisk != null && Math.abs(r - current.rewardRisk) < 1e-9) continue;
    out.push(validateRuleCard({ ...current, rewardRisk: r }));
  }
  for (const v of [1, 1.25, 1.5, 2, 2.5]) {
    if (current.volMax != null && Math.abs(v - current.volMax) < 1e-9) continue;
    out.push(validateRuleCard({ ...current, volMax: v }));
  }
  return out;
}

