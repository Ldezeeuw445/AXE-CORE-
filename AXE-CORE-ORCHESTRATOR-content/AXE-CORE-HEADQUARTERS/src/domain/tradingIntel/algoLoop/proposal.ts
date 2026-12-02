/**
 * Observe → diagnose → één begrensde wijziging.
 *
 * Claude 250: de dagelijkse audit stelt precies EÉN regelwijziging voor,
 * voor een toekomstig experiment. Harness2: Propose–Probe–Compose, en
 * alleen lessen met bewijs blijven. Geen LLM hier — de playbook is
 * deterministisch, auditeerbaar, en de evaluator blijft de baas.
 */

import type { LabBar } from '@/domain/tradingIntel/strategyLab/simulate';
import { runCard } from './evaluator';
import { splitByTime } from '@/domain/tradingIntel/strategyLab/robustness';
import { isBoundedChange, proposalGrid } from './ruleCard';
import type { FailureLabel, RuleCard, SignalFn } from './types';

export interface Diagnosis {
  labels: FailureLabel[];
  evidence: string;
}

export function diagnose(
  bars: readonly LabBar[],
  signal: SignalFn,
  current: RuleCard,
): Diagnosis {
  const [dev] = splitByTime(bars.length, [0.5, 0.25, 0.25]);
  const net = runCard(bars, signal, current, 1, dev);
  const gross = runCard(bars, signal, current, 0, dev);
  const labels: FailureLabel[] = [];
  const bits: string[] = [];
  if (net.metrics.netProfit <= 0) {
    labels.push('NEGATIVE_NET');
    bits.push(`dev net ${net.metrics.netProfit.toFixed(2)}`);
  }
  if (gross.metrics.netProfit > 0 && (gross.metrics.netProfit - net.metrics.netProfit) > 0.5 * gross.metrics.netProfit) {
    labels.push('COST_DRAG');
    bits.push('costs ate more than half of gross');
  }
  if (current.volMax == null && net.metrics.maxDrawdownPct > 0.08) {
    labels.push('HIGH_VOL_DEGRADATION');
    bits.push(`drawdown ${(net.metrics.maxDrawdownPct * 100).toFixed(1)}% without a vol filter`);
  }
  if (net.metrics.totalTrades < 30) {
    labels.push('TOO_FEW_TRADES');
    bits.push(`only ${net.metrics.totalTrades} trades on development`);
  }
  return { labels, evidence: bits.join('; ') || 'no named failure on development' };
}

export interface Proposal {
  card: RuleCard;
  why: string;
}

/**
 * Hoogstens `budget` kaarten, elk één knop anders dan `current`.
 * Diagnose stuurt de volgorde; zonder diagnose blijft het raster.
 */
export function proposeOne(
  current: RuleCard,
  diagnosis: Diagnosis,
  alreadyTried: ReadonlySet<string>,
  budget = 1,
): Proposal[] {
  const grid = proposalGrid(current).filter(c => isBoundedChange(current, c));
  const scored = grid.map(card => {
    let score = 0;
    let why = `bounded change from ${fmt(current)} to ${fmt(card)}`;
    if (diagnosis.labels.includes('HIGH_VOL_DEGRADATION') && card.volMax != null && current.volMax == null) {
      score += 3;
      why = `turbulent periods hurt: skip entries when ATR/median ATR > ${card.volMax}`;
    }
    if (diagnosis.labels.includes('COST_DRAG') && (card.atrMultiple > current.atrMultiple || (card.rewardRisk ?? 0) > (current.rewardRisk ?? 0))) {
      score += 2;
      why = 'costs dominate: demand a wider stop or larger target so fewer scratch trades fire';
    }
    if (diagnosis.labels.includes('TOO_FEW_TRADES') && card.atrMultiple < current.atrMultiple) {
      score += 1;
      why = 'too few trades: a tighter stop lets more setups complete';
    }
    if (diagnosis.labels.includes('NEGATIVE_NET') && card.volMax != null) score += 1;
    return { card, why, score };
  });
  scored.sort((a, b) => b.score - a.score);
  const out: Proposal[] = [];
  for (const s of scored) {
    const key = `${s.card.atrMultiple}|${s.card.rewardRisk}|${s.card.volMax}`;
    if (alreadyTried.has(key)) continue;
    out.push({ card: s.card, why: s.why });
    if (out.length >= budget) break;
  }
  return out;
}

function fmt(c: RuleCard): string {
  return `${c.atrMultiple}×ATR/${c.rewardRisk ?? '—'}R${c.volMax != null ? `/vol${c.volMax}` : ''}`;
}
