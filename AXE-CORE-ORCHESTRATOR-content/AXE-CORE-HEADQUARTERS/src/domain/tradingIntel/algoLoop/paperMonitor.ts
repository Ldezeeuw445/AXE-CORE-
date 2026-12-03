/**
 * Paper/shadow monitor: dezelfde assets, dezelfde data, agent versus hold.
 *
 * Claude 250 en oodahost meten allebei tegen buy-and-hold, mét kosten.
 * Zonder die vergelijking is een groene paper-curve niet te onderscheiden
 * van een markt die sowieso steeg.
 */

import type { LabBar } from '@/domain/tradingIntel/strategyLab/simulate';
import { DEFAULT_COSTS } from './evaluator';

export interface EquityPoint {
  time: string;
  equity: number;
}

export interface HoldComparison {
  start: string;
  end: string;
  startingCash: number;
  agentEnd: number;
  holdEnd: number;
  agentReturnPct: number;
  holdReturnPct: number;
  agentMinusHoldPct: number;
  agentTrades: number;
  costsPaid: number;
  holdCostsPaid: number;
  note: string;
}

function roundTripCost(notional: number): number {
  const perSide = (DEFAULT_COSTS.spread / Math.max(notional, 1e-9)) + 0.0010 + 0.0005;
  return notional * perSide * 2;
}

/**
 * Equal-weight hold van de gegeven series, één aankoop op de eerste open
 * ná `from`, mark-to-market op de laatste close, round-trip kosten eraf.
 * Geen verzonnen ticks: ontbrekende of te korte series → null.
 */
export function buyAndHold(
  series: readonly { symbol: string; bars: readonly LabBar[] }[],
  startingCash: number,
  from: string,
  to: string,
): { end: number; costs: number; start: string; endTime: string } | null {
  const usable = series
    .map(s => ({
      symbol: s.symbol,
      bars: s.bars.filter(b => b.time >= from && b.time <= to && b.open > 0 && b.close > 0),
    }))
    .filter(s => s.bars.length >= 2);
  if (!usable.length || startingCash <= 0) return null;
  const per = startingCash / usable.length;
  let end = 0;
  let costs = 0;
  let start = usable[0].bars[0].time;
  let endTime = usable[0].bars[usable[0].bars.length - 1].time;
  for (const s of usable) {
    const first = s.bars[0];
    const last = s.bars[s.bars.length - 1];
    const c = roundTripCost(per);
    costs += c;
    const units = (per - c / 2) / first.open;
    end += units * last.close - c / 2;
    if (first.time < start) start = first.time;
    if (last.time > endTime) endTime = last.time;
  }
  return { end, costs, start, endTime };
}

export function compareToHold(input: {
  agent: EquityPoint[];
  series: readonly { symbol: string; bars: readonly LabBar[] }[];
  startingCash: number;
  trades: number;
  costsPaid: number;
}): HoldComparison | null {
  if (input.agent.length < 2) return null;
  const from = input.agent[0].time;
  const to = input.agent[input.agent.length - 1].time;
  const hold = buyAndHold(input.series, input.startingCash, from, to);
  if (!hold) return null;
  const agentEnd = input.agent[input.agent.length - 1].equity;
  const agentReturnPct = (agentEnd / input.startingCash - 1) * 100;
  const holdReturnPct = (hold.end / input.startingCash - 1) * 100;
  const beat = agentReturnPct - holdReturnPct;
  return {
    start: hold.start,
    end: hold.endTime,
    startingCash: input.startingCash,
    agentEnd,
    holdEnd: hold.end,
    agentReturnPct,
    holdReturnPct,
    agentMinusHoldPct: beat,
    agentTrades: input.trades,
    costsPaid: input.costsPaid,
    holdCostsPaid: hold.costs,
    note: beat > 0
      ? 'paper agent ahead of equal-weight hold after costs'
      : 'paper agent trails hold after costs — not an edge yet',
  };
}
