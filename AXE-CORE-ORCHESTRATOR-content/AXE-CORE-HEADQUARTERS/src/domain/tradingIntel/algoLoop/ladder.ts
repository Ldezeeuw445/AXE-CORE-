/**
 * Validatieladder V1–V6 + P, naast de bevroren negen poorten.
 *
 * De evaluator blijft de baas voor KEEP/REJECT van een regelkaart. Deze
 * ladder is de ATH-volgorde op een idee-kaart: V4 (walk-forward) is hier
 * een waarschuwing, V6 fail retireert het idee voorgoed. Geen tweede
 * simulator — cijfers komen uit de bestaande eval / sealed / bootstrap.
 */

import { DESK_SETTINGS } from './deskSettings';
import type { EvalRecord } from './types';
import type { SealedResult } from './evaluator';
import type { BootstrapReport } from '@/domain/tradingIntel/strategyLab/robustness';

export const LADDER_STAGES = ['V1', 'V2', 'V3', 'V4', 'V5', 'V6', 'P'] as const;
export type LadderStage = (typeof LADDER_STAGES)[number];
export type LadderMark = 'PASS' | 'FAIL' | 'WARN' | 'SKIP';

export interface LadderRow {
  stage: LadderStage;
  mark: LadderMark;
  detail: string;
}

export interface LadderReport {
  rows: LadderRow[];
  warnings: string[];
  hardFail: boolean;
  retireHoldout: boolean;
}

export function deflatedSharpe(sharpe: number, nTrials: number): number {
  if (!Number.isFinite(sharpe) || nTrials < 1) return 0;
  return sharpe / Math.sqrt(Math.log(Math.max(Math.E, nTrials)));
}

export function runLadder(input: {
  eval: EvalRecord | null;
  sealed: SealedResult | null;
  profitableBlocks: number | null;
  blockCount: number | null;
  monteCarlo: Pick<BootstrapReport, 'probLoss' | 'maxDrawdown'> | null;
  incubationKill: boolean | null;
}): LadderReport {
  const s = DESK_SETTINGS;
  const rows: LadderRow[] = [];
  const warnings: string[] = [];
  const ev = input.eval;

  const v1 = ev
    ? (ev.checks.baseline === true && ev.checks.costs === true && ev.checks.trades === true)
    : null;
  rows.push({
    stage: 'V1',
    mark: ev == null ? 'SKIP' : v1 ? 'PASS' : 'FAIL',
    detail: ev == null ? 'no evaluation yet' : v1 ? 'baseline, costs and trades clear the bar' : `failed ${ev.reasons.join(',')}`,
  });

  const v2 = ev?.checks.plateau;
  rows.push({
    stage: 'V2',
    mark: v2 === true ? 'PASS' : v2 === false ? 'FAIL' : 'SKIP',
    detail: v2 === true ? 'neighbours hold — not a spike' : v2 === false ? 'cliff / plateau failed' : 'plateau not run',
  });

  const blocksOk = input.profitableBlocks != null && input.blockCount != null
    ? input.profitableBlocks >= s.robustness.minProfitableBlocks
      && input.blockCount >= s.robustness.blocks
    : null;
  const mcOk = input.monteCarlo
    ? input.monteCarlo.probLoss <= s.robustness.monteCarloMaxRuinedShare + 1e-9
      && input.monteCarlo.maxDrawdown.p95 * 100 <= s.robustness.monteCarloMaxDdP95Percent
    : null;
  const v3frag = ev?.checks.fragility;
  const v3 = v3frag === false || blocksOk === false || mcOk === false
    ? false
    : v3frag === true || blocksOk === true || mcOk === true
      ? true
      : null;
  rows.push({
    stage: 'V3',
    mark: v3 === true ? 'PASS' : v3 === false ? 'FAIL' : 'SKIP',
    detail: v3 === true ? 'stressed costs / blocks / Monte Carlo hold' : v3 === false ? 'robustness failed' : 'robustness not run',
  });

  const wf = ev?.checks.walk_forward;
  if (wf === false) {
    warnings.push('V4 walk-forward below bar — warning only, does not fail the ladder');
  }
  rows.push({
    stage: 'V4',
    mark: wf === false ? 'WARN' : wf === true ? 'PASS' : 'SKIP',
    detail: s.walkForward.warningOnly
      ? (wf === false ? 'walk-forward warning (ATH: never a fail)' : wf === true ? 'folds hold' : 'not run')
      : 'walk-forward',
  });

  const defl = ev ? deflatedSharpe(ev.val.sharpe, ev.nTrials) : null;
  let v5: LadderMark = 'SKIP';
  let v5detail = 'no evaluation';
  if (defl != null) {
    if (defl < s.validation.deflatedSharpeFail) {
      v5 = 'FAIL';
      v5detail = `deflated Sharpe ${defl.toFixed(2)} below luck line ${s.validation.deflatedSharpeFail}`;
    } else if (defl < s.validation.deflatedSharpeWarn) {
      v5 = 'WARN';
      v5detail = `deflated Sharpe ${defl.toFixed(2)} — more trials needed`;
      warnings.push(v5detail);
    } else {
      v5 = 'PASS';
      v5detail = `deflated Sharpe ${defl.toFixed(2)}`;
    }
  }
  rows.push({ stage: 'V5', mark: v5, detail: v5detail });

  const v6 = input.sealed;
  rows.push({
    stage: 'V6',
    mark: v6 == null ? 'SKIP' : v6.ok ? 'PASS' : 'FAIL',
    detail: v6 == null ? 'hold-out sealed' : v6.ok ? 'one look passed' : 'hold-out failed — retire, never retune',
  });

  rows.push({
    stage: 'P',
    mark: input.incubationKill == null ? 'SKIP' : input.incubationKill ? 'FAIL' : 'PASS',
    detail: input.incubationKill == null
      ? 'no incubation match yet'
      : input.incubationKill
        ? 'paper diverged from the same-day backtest'
        : 'paper matches backtest of the same days',
  });

  const hardFail = rows.some(r => r.stage !== 'V4' && r.mark === 'FAIL');
  return {
    rows,
    warnings,
    hardFail,
    retireHoldout: v6 != null && !v6.ok,
  };
}
