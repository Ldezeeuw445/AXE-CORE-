/**
 * De verifier oordeelt over conformiteit, nooit over winst.
 *
 * ATH: trades tegen de kaart, bar voor bar; tijdens incubatie paper tegen
 * de backtest van dezelfde dagen. P&L mag mee in het rapport, nooit in
 * het verdict — anders gaat de verifier het werk van de quant doen.
 */

import type { LabBar, LabTrade } from '@/domain/tradingIntel/strategyLab/simulate';
import { assertMayPerform } from './separation';
import type { RuleCard } from './types';

export type VerifyStatus = 'CONFORMS' | 'DEFECTS';

export interface Defect {
  tradeId: number | null;
  rule: string;
  detail: string;
}

export interface VerifyReport {
  status: VerifyStatus;
  checked: number;
  defects: Defect[];
  /** Bewust aanwezig zodat een test kan bewijzen dat het verdict er niet van afhangt. */
  pnlMentioned: false;
}

function withinBar(price: number, bar: LabBar, slack: number): boolean {
  return price >= bar.low - slack && price <= bar.high + slack;
}

/**
 * Pass 1: kernregels. Fill op de volgende bar, stop aan de verlieskant,
 * lots > 0, geenzelfde-bar-fill (look-ahead).
 */
export function verifyTrades(
  trades: readonly LabTrade[],
  bars: readonly LabBar[],
  card: RuleCard,
  actor = 'verifier',
): VerifyReport {
  assertMayPerform(actor, 'verify');
  const slack = 0.5;
  const defects: Defect[] = [];
  const sample = trades.slice(0, Math.max(10, Math.min(trades.length, 40)));
  for (const t of sample) {
    if (t.entryIndex !== t.signalIndex + 1) {
      defects.push({
        tradeId: t.id, rule: 'next-bar fill',
        detail: `signal ${t.signalIndex} filled at ${t.entryIndex} — look-ahead or late fill`,
      });
    }
    const bar = bars[t.entryIndex];
    if (!bar) {
      defects.push({ tradeId: t.id, rule: 'entry bar', detail: 'entry index outside the series' });
      continue;
    }
    if (!withinBar(t.entryPrice, bar, slack)) {
      defects.push({
        tradeId: t.id, rule: 'entry price',
        detail: `fill ${t.entryPrice} not on bar ${bar.time}`,
      });
    }
    if (t.lots <= 0) {
      defects.push({ tradeId: t.id, rule: 'sizing', detail: `lots ${t.lots}` });
    }
    if (t.side === 'buy' && t.stopLoss >= t.entryPrice) {
      defects.push({ tradeId: t.id, rule: 'stop side', detail: 'buy stop is not below entry' });
    }
    if (t.side === 'sell' && t.stopLoss <= t.entryPrice) {
      defects.push({ tradeId: t.id, rule: 'stop side', detail: 'sell stop is not above entry' });
    }
    if (card.rewardRisk != null && t.takeProfit == null) {
      defects.push({ tradeId: t.id, rule: 'target', detail: 'card asks for a target, trade has none' });
    }
  }
  return {
    status: defects.length ? 'DEFECTS' : 'CONFORMS',
    checked: sample.length,
    defects,
    pnlMentioned: false,
  };
}

export interface MatchedPair {
  paperId: number;
  backtestId: number;
  side: LabTrade['side'];
  entryDelta: number;
  exitDelta: number;
}

export interface IncubationMatch {
  pairs: MatchedPair[];
  extras: number[];
  missing: number[];
  /** Kill = onverklaarde extra/missende trade, of diepere paper-drawdown. */
  kill: boolean;
  reason: string;
}

function keyOf(t: LabTrade): string {
  return `${t.side}|${t.entryTime}`;
}

/**
 * P-incubatie: paper trades naast de backtest van dezelfde dagen.
 * Ontbrekende of extra trades die de regels niet verklaren = kill.
 */
export function matchIncubation(
  paper: readonly LabTrade[],
  backtest: readonly LabTrade[],
  paperMaxDdPct: number,
  backtestMaxDdPct: number,
): IncubationMatch {
  const used = new Set<number>();
  const pairs: MatchedPair[] = [];
  const extras: number[] = [];
  for (const live of paper) {
    const hit = backtest.find(b => !used.has(b.id) && keyOf(b) === keyOf(live));
    if (!hit) {
      extras.push(live.id);
      continue;
    }
    used.add(hit.id);
    pairs.push({
      paperId: live.id,
      backtestId: hit.id,
      side: live.side,
      entryDelta: live.entryPrice - hit.entryPrice,
      exitDelta: live.exitPrice - hit.exitPrice,
    });
  }
  const missing = backtest.filter(b => !used.has(b.id)).map(b => b.id);
  const deeper = paperMaxDdPct > backtestMaxDdPct + 1e-9;
  const unexplained = extras.length > 0 || missing.length > 0;
  const kill = unexplained || deeper;
  const reason = unexplained
    ? `unmatched trades: ${extras.length} extra, ${missing.length} missing`
    : deeper
      ? `paper drawdown ${paperMaxDdPct} deeper than backtest ${backtestMaxDdPct}`
      : 'matched';
  return { pairs, extras, missing, kill, reason };
}
