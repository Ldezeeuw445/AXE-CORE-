/**
 * Eén idee = één strategie. Elke variant is een revisie, niets verdwijnt.
 *
 * ATH: een economische rationale is verplicht (geen indicator-mining);
 * waarschuwingen reizen mee en niemand haalt er één af. Gate R staat op
 * de kaart vóór er gebouwd wordt.
 */

import type { RuleCard } from './types';
import { BASE_RULE_CARD } from './types';
import type { CriteriaLock } from './criteriaLock';
import { writeCriteria } from './criteriaLock';
import { DESK_SETTINGS } from './deskSettings';

export const PIPELINE_STAGES = [
  'research', 'build', 'verify', 'validate', 'holdout', 'incubation', 'library',
  'parked', 'retired',
] as const;
export type PipelineStage = (typeof PIPELINE_STAGES)[number];

export interface EconomicRationale {
  whoPays: string;
  whyPersist: string;
  whatWouldKill: string;
}

export interface IdeaWarning {
  at: string;
  stage: string;
  text: string;
}

export interface IdeaRevision {
  number: number;
  params: RuleCard;
  hypothesis: string;
  at: string;
}

export interface CardLogLine {
  at: string;
  actor: string;
  line: string;
}

export interface IdeaCard {
  id: string;
  title: string;
  strategy: string;
  instrument: string;
  hypothesis: string;
  rationale: EconomicRationale;
  expectedTradesPerYear: number;
  warnings: IdeaWarning[];
  revisions: IdeaRevision[];
  stage: PipelineStage;
  retiredReason: string | null;
  holdoutFailed: boolean;
  weight: number;
  criteriaLock: CriteriaLock | null;
  log: CardLogLine[];
}

export function emptyRationale(): EconomicRationale {
  return { whoPays: '', whyPersist: '', whatWouldKill: '' };
}

export function mintIdeaId(next: number): string {
  return `Q-${String(Math.max(1, next)).padStart(4, '0')}`;
}

export function seedGoldMeanReversion(at = new Date().toISOString()): IdeaCard {
  return {
    id: 'Q-0001',
    title: 'Gold mean reversion after a stretch',
    strategy: 'mean-reversion',
    instrument: 'XAUUSD',
    hypothesis: 'A stretch away from the recent mean on gold tends to retrace within the same session once overnight inventory is faded.',
    rationale: {
      whoPays: 'Breakout chasers who enter late after the stretch and supply the fade.',
      whyPersist: 'Session inventory and stop placement around round numbers keep repeating on XAUUSD.',
      whatWouldKill: 'A persistent trend regime where pullbacks no longer retrace inside the session.',
    },
    expectedTradesPerYear: 120,
    warnings: [],
    revisions: [{ number: 1, params: { ...BASE_RULE_CARD }, hypothesis: 'baseline 1.5×ATR / 1.5R', at }],
    stage: 'research',
    retiredReason: null,
    holdoutFailed: false,
    weight: 1,
    criteriaLock: writeCriteria(at),
    log: [{ at, actor: 'system', line: 'seeded from existing AXE Algo mean-reversion card' }],
  };
}

export function gateR(card: IdeaCard): { pass: boolean; reasons: string[] } {
  const reasons: string[] = [];
  if (!card.hypothesis.trim()) reasons.push('no hypothesis');
  if (!card.rationale.whoPays.trim()) reasons.push('no one on the other side');
  if (!card.rationale.whyPersist.trim()) reasons.push('no reason the edge should persist');
  if (!card.rationale.whatWouldKill.trim()) reasons.push('no kill condition');
  if (card.expectedTradesPerYear < DESK_SETTINGS.passBar.minTradesPerWindow) {
    reasons.push('expected trades below the desk minimum');
  }
  if (card.revisions.length < 1) reasons.push('no revision to evaluate');
  return { pass: reasons.length === 0, reasons };
}

/** Waarschuwingen gaan alleen bij, nooit af. */
export function addWarning(card: IdeaCard, warning: IdeaWarning): IdeaCard {
  return { ...card, warnings: [...card.warnings, warning] };
}

/**
 * Een variant is een revisie van hetzelfde idee. Mislukte revisies blijven
 * staan zodat de trial-teller ze blijft meetellen.
 */
export function addRevision(
  card: IdeaCard,
  params: RuleCard,
  hypothesis: string,
  at = new Date().toISOString(),
): IdeaCard {
  if (card.holdoutFailed) {
    throw new Error(`HOLD_OUT_RETIRED ${card.id}: sealed fail is never retuned`);
  }
  const number = (card.revisions[0]?.number ?? 0) + 1;
  return {
    ...card,
    revisions: [{ number, params, hypothesis: hypothesis.slice(0, 240), at }, ...card.revisions],
    log: [...card.log, { at, actor: 'builder', line: `revision ${number}: ${hypothesis.slice(0, 120)}` }].slice(-40),
  };
}

export function currentParams(card: IdeaCard): RuleCard {
  return card.revisions[0]?.params ?? { ...BASE_RULE_CARD };
}
