/**
 * Ideekaarten bewegen door stage-inboxes. Research, bouw, verificatie,
 * validatie en portfolio lopen naast elkaar — ATH pipeline protocol,
 * zonder het filesystem of AlgoTradingHub.
 *
 * Niets wordt gewist. Retired blijft geteld. Hold-out fail = retired,
 * nooit opnieuw tunen.
 */

import { DESK_SETTINGS } from './deskSettings';
import {
  addRevision, gateR, mintIdeaId, seedGoldMeanReversion,
  type IdeaCard, type PipelineStage,
} from './ideaCard';
import { assertMayPerform, type DeskAction } from './separation';
import type { RuleCard } from './types';

const ORDER: PipelineStage[] = [
  'research', 'build', 'verify', 'validate', 'holdout', 'incubation', 'library',
];

const CLAIM_ACTION: Partial<Record<PipelineStage, DeskAction>> = {
  build: 'build',
  verify: 'verify',
  validate: 'judge',
  holdout: 'judge',
};

export interface PipelineState {
  cards: IdeaCard[];
  nextId: number;
}

export function emptyPipeline(at = new Date().toISOString()): PipelineState {
  return { cards: [seedGoldMeanReversion(at)], nextId: 2 };
}

export function cardsIn(pipe: PipelineState, stage: PipelineStage): IdeaCard[] {
  return pipe.cards.filter(c => c.stage === stage);
}

export function cardById(pipe: PipelineState, id: string): IdeaCard | null {
  return pipe.cards.find(c => c.id === id) ?? null;
}

function replace(pipe: PipelineState, card: IdeaCard): PipelineState {
  return { ...pipe, cards: pipe.cards.map(c => c.id === card.id ? card : c) };
}

function log(card: IdeaCard, actor: string, line: string, at: string): IdeaCard {
  return { ...card, log: [...card.log, { at, actor, line }].slice(-40) };
}

export function admitIdea(
  pipe: PipelineState,
  draft: Omit<IdeaCard, 'id' | 'stage' | 'retiredReason' | 'holdoutFailed' | 'weight' | 'warnings' | 'log'> & {
    warnings?: IdeaCard['warnings'];
    log?: IdeaCard['log'];
  },
  at = new Date().toISOString(),
): { pipeline: PipelineState; card: IdeaCard; gate: ReturnType<typeof gateR> } {
  const card: IdeaCard = {
    ...draft,
    id: mintIdeaId(pipe.nextId),
    warnings: draft.warnings ?? [],
    stage: 'research',
    retiredReason: null,
    holdoutFailed: false,
    weight: 1,
    log: [...(draft.log ?? []), { at, actor: 'analyst', line: 'admitted' }],
  };
  const gate = gateR(card);
  if (!gate.pass) {
    return { pipeline: pipe, card, gate };
  }
  return {
    pipeline: { cards: [card, ...pipe.cards], nextId: pipe.nextId + 1 },
    card,
    gate,
  };
}

export function wipFull(pipe: PipelineState, stage: PipelineStage): boolean {
  const cap = DESK_SETTINGS.wip[stage as keyof typeof DESK_SETTINGS.wip];
  if (cap == null) return false;
  return cardsIn(pipe, stage).length >= cap;
}

export function passOn(
  pipe: PipelineState,
  id: string,
  actor: string,
  at = new Date().toISOString(),
): PipelineState {
  const card = cardById(pipe, id);
  if (!card) throw new Error(`unknown card ${id}`);
  if (card.stage === 'retired' || card.stage === 'parked' || card.stage === 'library') {
    throw new Error(`ILLEGAL_MOVE ${card.stage}`);
  }
  const i = ORDER.indexOf(card.stage);
  const next = ORDER[i + 1];
  if (!next) throw new Error(`ILLEGAL_MOVE ${card.stage}->`);
  if (wipFull(pipe, next)) throw new Error(`WIP_FULL ${next}`);
  const action = CLAIM_ACTION[card.stage];
  if (action) assertMayPerform(actor, action);
  return replace(pipe, log({ ...card, stage: next }, actor, `passed → ${next}`, at));
}

export function retire(
  pipe: PipelineState,
  id: string,
  actor: string,
  reason: string,
  holdoutFailed = false,
  at = new Date().toISOString(),
): PipelineState {
  const card = cardById(pipe, id);
  if (!card) throw new Error(`unknown card ${id}`);
  return replace(pipe, log({
    ...card,
    stage: 'retired',
    retiredReason: reason.slice(0, 240),
    holdoutFailed: holdoutFailed || card.holdoutFailed,
  }, actor, `retired: ${reason.slice(0, 120)}`, at));
}

/** V6 fail: de strategie gaat naar retired en mag nooit opnieuw getuned. */
export function retireHoldoutFail(
  pipe: PipelineState,
  id: string,
  at = new Date().toISOString(),
): PipelineState {
  return retire(pipe, id, 'quant', 'V6 hold-out failed — retired, never retuned', true, at);
}

export function mayRetune(card: IdeaCard): boolean {
  return !card.holdoutFailed && card.stage !== 'retired';
}

export function recordRevision(
  pipe: PipelineState,
  id: string,
  params: RuleCard,
  hypothesis: string,
  at = new Date().toISOString(),
): PipelineState {
  const card = cardById(pipe, id);
  if (!card) throw new Error(`unknown card ${id}`);
  if (!mayRetune(card)) throw new Error(`HOLD_OUT_RETIRED ${id}`);
  return replace(pipe, addRevision(card, params, hypothesis, at));
}

export function setWeight(pipe: PipelineState, id: string, weight: number): PipelineState {
  const card = cardById(pipe, id);
  if (!card) throw new Error(`unknown card ${id}`);
  return replace(pipe, { ...card, weight: Math.max(0, weight) });
}
