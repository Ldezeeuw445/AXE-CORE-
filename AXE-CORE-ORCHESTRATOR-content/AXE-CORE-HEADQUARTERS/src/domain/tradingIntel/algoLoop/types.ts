/**
 * algoLoop — gedeelde vormen van de verbeterlus.
 *
 * De lus mag een kandidaat voorstellen; de poorten, de stages en de
 * rolverdicten staan hier vast, zodat een voorstel ze niet kan herschrijven.
 * Paper/demo only: een live-stage bestaat als geweigerde bestemming, niet als
 * pad.
 */

import type { LabBar, LabMetrics, LabSignal } from '@/domain/tradingIntel/strategyLab/simulate';

/** De regelkaart die de lus mag wijzigen — één knop per voorstel. */
export interface RuleCard {
  atrMultiple: number;
  rewardRisk: number | null;
  /**
   * Sla een instap over als ATR / mediane ATR tot dan boven deze drempel zit.
   * null = geen filter. Overgenomen uit de selfbot-les "turbulent periods hurt".
   */
  volMax: number | null;
}

export const BASE_RULE_CARD: RuleCard = {
  atrMultiple: 1.5,
  rewardRisk: 1.5,
  volMax: null,
};

export const HARNESS_ID = 'axe-algo-eval-v1';

export const EVAL_GATES = [
  'oos_luck',
  'baseline',
  'costs',
  'trades',
  'walk_forward',
  'plateau',
  'fragility',
  'lookahead',
  'survivorship',
] as const;

export type EvalGate = (typeof EVAL_GATES)[number];

export type EvalVerdict = 'PASS' | 'REJECT';

export type RoleStatus = 'PASS' | 'REJECT' | 'SKIP' | 'UNKNOWN';

export const ROLE_IDS = ['universe', 'signal', 'risk', 'executor'] as const;
export type RoleId = (typeof ROLE_IDS)[number];

export const ROLE_LABELS: Record<RoleId, string> = {
  universe: 'Universe / data',
  signal: 'Signal',
  risk: 'Risk / sizing',
  executor: 'Paper executor',
};

export interface RoleVerdict {
  id: RoleId;
  status: RoleStatus;
  reason: string;
}

export const PROMOTION_STAGES = ['research', 'validated', 'paper', 'promoted'] as const;
export type PromotionStage = (typeof PROMOTION_STAGES)[number];

/** Bestemmingen die de lus nooit mag kiezen. */
export const FORBIDDEN_STAGES = ['live'] as const;
export type ForbiddenStage = (typeof FORBIDDEN_STAGES)[number];

export const FAILURE_LABELS = [
  'HIGH_VOL_DEGRADATION',
  'COST_DRAG',
  'NEGATIVE_NET',
  'NO_EDGE',
  'LOOKAHEAD',
  'TOO_FEW_TRADES',
  'FRAGILE',
  'SPIKE',
  'WALK_FORWARD',
  'SURVIVORSHIP',
  'SEALED_FAIL',
  'MISSING_DATA',
] as const;

export type FailureLabel = (typeof FAILURE_LABELS)[number];

export interface DataQuality {
  flag: 'FRESH' | 'STALE' | 'DELAYED' | 'INVALID' | 'MISSING';
  eventTime: string | null;
  receivedAt: string | null;
  ageMs: number | null;
  source: string;
  detail: string;
}

export interface EvalSegment {
  metrics: LabMetrics;
  sharpe: number;
  netReturn: number;
  trades: number;
}

export interface EvalRecord {
  params: RuleCard;
  dataset: string;
  nTrials: number;
  train: EvalSegment;
  val: EvalSegment;
  luckBar: number;
  buyHoldValSharpe: number;
  neighboursPositive: number | null;
  full: boolean;
  checks: Partial<Record<EvalGate, boolean>>;
  verdict: EvalVerdict;
  reasons: EvalGate[];
  failureLabels: FailureLabel[];
  harness: typeof HARNESS_ID;
}

export interface ExperimentRecord {
  id: number;
  version: string;
  parent: string | null;
  dataset: string;
  trialNo: number;
  harness: typeof HARNESS_ID;
  params: RuleCard;
  hypothesis: string;
  verdict: EvalVerdict | 'SEALED_OK' | 'SEALED_FAIL';
  reasons: EvalGate[];
  failureLabels: FailureLabel[];
  valSharpe: number;
  valNet: number;
  trades: number;
  luckBar: number;
  /** Compacte poortuitslag — blijft staan als `record` bij persist wordt gestript. */
  checks: Partial<Record<EvalGate, boolean>>;
  record: EvalRecord | null;
  prevHash: string | null;
  hash: string;
  at: string;
}

export interface Lesson {
  id: string;
  label: FailureLabel;
  text: string;
  evidence: string;
  createdAt: string;
  lastSeenAt: string;
  /** 1 bij ontstaan; daalt met de tijd tot hij verdwijnt. */
  weight: number;
}

export interface RegistryEntry {
  version: string;
  params: RuleCard;
  fromStage: PromotionStage | null;
  toStage: PromotionStage;
  actor: string;
  note: string;
  at: string;
}

export type SignalFn = (bars: readonly LabBar[], i: number) => LabSignal;

export type { LabBar, LabSignal };
