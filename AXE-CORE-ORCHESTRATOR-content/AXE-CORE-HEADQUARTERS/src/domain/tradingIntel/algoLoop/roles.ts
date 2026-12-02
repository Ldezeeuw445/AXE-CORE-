/**
 * Vier deterministische rollen per cyclus, in vaste volgorde.
 *
 * Claude 250 had er zeven (crypto: valuation, unlocks, revenue). AXE Algo
 * handelt FX/metals/index via de bestaande motor, dus de vier die hier
 * iets beslissen: universum/data, signaal, risico/sizing, paper-executor.
 * Elke rol geeft PASS / REJECT / SKIP / UNKNOWN met een reden. Ontbrekend
 * of oud is SKIP of REJECT, nooit een stilzwijgende doorgang.
 */

import { isSubstituteFeed } from '@/domain/tradingIntel/brokerPricedCycle';
import { type DataQuality, type RoleId, type RoleStatus, type RoleVerdict } from './types';

export const STALE_MS = 6 * 60 * 60_000;
const FRESH_MS = 2 * 60 * 60_000;

export function classifyFreshness(input: {
  eventTime: string | null;
  receivedAt: string | null;
  source: string;
  nowMs: number;
  pricesOk: boolean;
}): DataQuality {
  if (!input.eventTime || !input.pricesOk) {
    return {
      flag: input.eventTime ? 'INVALID' : 'MISSING',
      eventTime: input.eventTime, receivedAt: input.receivedAt,
      ageMs: null, source: input.source,
      detail: input.eventTime ? 'price series failed sanity' : 'no timestamped price',
    };
  }
  const eventMs = Date.parse(input.eventTime);
  const recvMs = input.receivedAt ? Date.parse(input.receivedAt) : input.nowMs;
  if (!Number.isFinite(eventMs)) {
    return {
      flag: 'INVALID', eventTime: input.eventTime, receivedAt: input.receivedAt,
      ageMs: null, source: input.source, detail: 'unparseable event time',
    };
  }
  const ageMs = input.nowMs - eventMs;
  const delayMs = recvMs - eventMs;
  if (ageMs > STALE_MS) {
    return { flag: 'STALE', eventTime: input.eventTime, receivedAt: input.receivedAt, ageMs, source: input.source, detail: `age ${(ageMs / 3600_000).toFixed(1)}h` };
  }
  if (delayMs > FRESH_MS) {
    return { flag: 'DELAYED', eventTime: input.eventTime, receivedAt: input.receivedAt, ageMs, source: input.source, detail: `received ${(delayMs / 60_000).toFixed(0)}m after event` };
  }
  if (ageMs > FRESH_MS) {
    return { flag: 'STALE', eventTime: input.eventTime, receivedAt: input.receivedAt, ageMs, source: input.source, detail: `age ${(ageMs / 3600_000).toFixed(1)}h` };
  }
  return { flag: 'FRESH', eventTime: input.eventTime, receivedAt: input.receivedAt, ageMs, source: input.source, detail: 'within two hours' };
}

function v(id: RoleId, status: RoleStatus, reason: string): RoleVerdict {
  return { id, status, reason };
}

export interface RoleInputs {
  nowMs: number;
  symbol: string;
  /** Broker snapshot source (metaapi) of een plaatsvervanger (lse/binance/synthetic). */
  priceSource: string | null;
  lastBarTime: string | null;
  receivedAt: string | null;
  lastClose: number | null;
  barsOrdered: boolean;
  accountEnv: 'paper' | 'demo' | 'live' | 'unknown' | null;
  signal: 'buy' | 'sell' | 'hold' | null;
  signalBarTime: string | null;
  usedClosedBarOnly: boolean | null;
  stopDefined: boolean | null;
  riskIncludesCosts: boolean | null;
  dailyLossBreached: boolean | null;
  /** Fill mag alleen op een later waargenomen prijs. */
  fillTime: string | null;
  fillPrice: number | null;
  liveOrderAttempted: boolean;
}

/**
 * Fail-closed: een live-account, een plaatsvervangende feed of ontbrekende
 * data stopt de keten. SKIP is "niet gehandeld, en dat is het oordeel".
 */
export function runRoles(input: RoleInputs): RoleVerdict[] {
  const pricesOk = input.lastClose != null && input.lastClose > 0 && input.barsOrdered;
  const q = classifyFreshness({
    eventTime: input.lastBarTime,
    receivedAt: input.receivedAt,
    source: input.priceSource ?? 'none',
    nowMs: input.nowMs,
    pricesOk,
  });

  const universe: RoleVerdict = (() => {
    if (!input.priceSource) return v('universe', 'SKIP', 'no price source — fail closed, no invented ticks');
    if (isSubstituteFeed(input.priceSource)) {
      return v('universe', 'SKIP', `substitute feed "${input.priceSource}" cannot price a fill`);
    }
    if (q.flag === 'MISSING' || q.flag === 'INVALID') return v('universe', 'SKIP', q.detail);
    if (q.flag === 'STALE' || q.flag === 'DELAYED') return v('universe', 'SKIP', `${q.flag}: ${q.detail}`);
    return v('universe', 'PASS', `${input.symbol} ${q.flag} via ${input.priceSource}`);
  })();

  const signal: RoleVerdict = (() => {
    if (universe.status !== 'PASS') return v('signal', 'SKIP', 'universe did not pass');
    if (!input.signal) return v('signal', 'UNKNOWN', 'no signal this cycle');
    if (input.usedClosedBarOnly === false) return v('signal', 'REJECT', 'signal used an unclosed or future bar');
    if (input.signal === 'hold') return v('signal', 'SKIP', 'no setup on the last closed bar');
    return v('signal', 'PASS', `${input.signal} on closed bar ${input.signalBarTime ?? q.eventTime}`);
  })();

  const risk: RoleVerdict = (() => {
    if (signal.status !== 'PASS') return v('risk', 'SKIP', 'no passing signal to size');
    if (input.dailyLossBreached) return v('risk', 'REJECT', 'daily loss stop is latched');
    if (input.stopDefined === false) return v('risk', 'REJECT', 'no stop defined before sizing');
    if (input.riskIncludesCosts === false) return v('risk', 'REJECT', 'planned risk omitted costs');
    if (input.stopDefined !== true) return v('risk', 'UNKNOWN', 'stop presence not confirmed');
    return v('risk', 'PASS', 'stop, costs and daily cap checked');
  })();

  const executor: RoleVerdict = (() => {
    if (input.liveOrderAttempted) {
      return v('executor', 'REJECT', 'live order path is disabled for this loop — paper/demo only');
    }
    if (input.accountEnv === 'live') {
      return v('executor', 'SKIP', 'account is live/funded — paper executor will not route to it');
    }
    if (risk.status !== 'PASS') return v('executor', 'SKIP', 'risk did not pass — nothing to fill');
    if (!input.fillTime || input.fillPrice == null) {
      return v('executor', 'SKIP', 'no later observed price to fill on — left UNFILLED');
    }
    const sigMs = input.signalBarTime ? Date.parse(input.signalBarTime) : NaN;
    const fillMs = Date.parse(input.fillTime);
    if (!Number.isFinite(fillMs) || (Number.isFinite(sigMs) && fillMs <= sigMs)) {
      return v('executor', 'REJECT', 'fill is not a later observed price than the signal');
    }
    const book = input.accountEnv === 'demo' ? 'demo' : 'paper';
    return v('executor', 'PASS', `${book} fill at ${input.fillPrice} after signal`);
  })();

  return [universe, signal, risk, executor];
}

/** Mag de paper-executor een fill schrijven? Alleen bij keten-PASS. */
export function mayPaperFill(roles: readonly RoleVerdict[]): boolean {
  return roles.every(r => r.status === 'PASS');
}
