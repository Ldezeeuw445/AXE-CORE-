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
  /** Wekelijkse goedkeuringen die deze score hebben beïnvloed. */
  pinned: FailureLabel[];
}

/**
 * Hoogstens `budget` kaarten, elk één knop anders dan `current`.
 * Diagnose stuurt de volgorde; goedgekeurde wekelijkse lessen tillen
 * dezelfde knop extra — begrensd (één knop, zelfde raster, poorten blijven
 * baas) en auditeerbaar (de `why` noemt de pin).
 */
function active(diagnosis: Diagnosis, pinned: readonly FailureLabel[], label: FailureLabel): {
  on: boolean;
  fromPin: boolean;
} {
  const fromPin = pinned.includes(label);
  return { on: diagnosis.labels.includes(label) || fromPin, fromPin };
}

function withPin(text: string, fromPin: boolean, label: FailureLabel): string {
  return fromPin ? `${text} — pinned by weekly approval (${label})` : text;
}

export function proposeOne(
  current: RuleCard,
  diagnosis: Diagnosis,
  alreadyTried: ReadonlySet<string>,
  budget = 1,
  pinned: readonly FailureLabel[] = [],
): Proposal[] {
  const grid = proposalGrid(current).filter(c => isBoundedChange(current, c));
  const scored = grid.map(card => {
    let score = 0;
    let why = `bounded change from ${fmt(current)} to ${fmt(card)}`;
    const used: FailureLabel[] = [];
    const vol = active(diagnosis, pinned, 'HIGH_VOL_DEGRADATION');
    if (vol.on && card.volMax != null && current.volMax == null) {
      score += 3 + (vol.fromPin ? 2 : 0);
      why = withPin(`turbulent periods hurt: skip entries when ATR/median ATR > ${card.volMax}`, vol.fromPin, 'HIGH_VOL_DEGRADATION');
      if (vol.fromPin) used.push('HIGH_VOL_DEGRADATION');
    }
    const cost = active(diagnosis, pinned, 'COST_DRAG');
    if (cost.on && (card.atrMultiple > current.atrMultiple || (card.rewardRisk ?? 0) > (current.rewardRisk ?? 0))) {
      score += 2 + (cost.fromPin ? 2 : 0);
      why = withPin('costs dominate: demand a wider stop or larger target so fewer scratch trades fire', cost.fromPin, 'COST_DRAG');
      if (cost.fromPin) used.push('COST_DRAG');
    }
    const few = active(diagnosis, pinned, 'TOO_FEW_TRADES');
    if (few.on && card.atrMultiple < current.atrMultiple) {
      score += 1 + (few.fromPin ? 2 : 0);
      why = withPin('too few trades: a tighter stop lets more setups complete', few.fromPin, 'TOO_FEW_TRADES');
      if (few.fromPin) used.push('TOO_FEW_TRADES');
    }
    const neg = active(diagnosis, pinned, 'NEGATIVE_NET');
    if (neg.on && card.volMax != null) {
      score += 1 + (neg.fromPin ? 2 : 0);
      if (neg.fromPin) {
        why = withPin(why, true, 'NEGATIVE_NET');
        used.push('NEGATIVE_NET');
      }
    }
    return { card, why, score, pinned: used };
  });
  scored.sort((a, b) => b.score - a.score);
  const out: Proposal[] = [];
  for (const s of scored) {
    const key = `${s.card.atrMultiple}|${s.card.rewardRisk}|${s.card.volMax}`;
    if (alreadyTried.has(key)) continue;
    out.push({ card: s.card, why: s.why, pinned: s.pinned });
    if (out.length >= budget) break;
  }
  return out;
}

function fmt(c: RuleCard): string {
  return `${c.atrMultiple}×ATR/${c.rewardRisk ?? '—'}R${c.volMax != null ? `/vol${c.volMax}` : ''}`;
}
