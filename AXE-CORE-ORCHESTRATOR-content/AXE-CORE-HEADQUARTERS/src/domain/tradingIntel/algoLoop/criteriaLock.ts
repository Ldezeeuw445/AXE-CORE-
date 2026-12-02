/**
 * Criteria staan op de kaart vóór er een run is. Een verdict wordt nooit
 * herbepaald na het zien van het resultaat — ATH Quant Desk, charter van
 * de validatieladder.
 *
 * De lock is een hash van de drempels. Wie na de run andere drempels
 * aanbiedt, krijgt de oude lock terug, niet een nieuwe uitspraak.
 */

import { fingerprint } from './hash';
import { DESK_SETTINGS } from './deskSettings';

export interface CriteriaLock {
  writtenAt: string;
  passBar: {
    minProfitFactor: number;
    minTrades: number;
  };
  deflatedSharpeFail: number;
  hash: string;
}

export interface ObservedMetrics {
  profitFactor: number;
  trades: number;
  deflatedSharpe: number;
  /** ISO-tijd van de run. Mag niet vóór writtenAt liggen. */
  observedAt: string;
}

export type LockVerdict = 'PASS' | 'REJECT' | 'LOCK_TAMPERED' | 'CRITERIA_AFTER_RESULT';

export function writeCriteria(
  at = new Date().toISOString(),
  overrides: Partial<CriteriaLock['passBar']> = {},
): CriteriaLock {
  const passBar = {
    minProfitFactor: overrides.minProfitFactor ?? DESK_SETTINGS.passBar.minProfitFactor,
    minTrades: overrides.minTrades ?? DESK_SETTINGS.passBar.minTradesPerWindow,
  };
  const deflatedSharpeFail = DESK_SETTINGS.validation.deflatedSharpeFail;
  return {
    writtenAt: at,
    passBar,
    deflatedSharpeFail,
    hash: fingerprint({ passBar, deflatedSharpeFail }),
  };
}

export function lockIntact(lock: CriteriaLock): boolean {
  return lock.hash === fingerprint({
    passBar: lock.passBar,
    deflatedSharpeFail: lock.deflatedSharpeFail,
  });
}

/**
 * Oordeel tegen de lock die vóór de run is geschreven. Een lock die na
 * `observedAt` is gedateerd, of waarvan de hash niet klopt, is geen PASS.
 */
export function decideAgainstLock(lock: CriteriaLock, observed: ObservedMetrics): {
  verdict: LockVerdict;
  reasons: string[];
} {
  if (!lockIntact(lock)) {
    return { verdict: 'LOCK_TAMPERED', reasons: ['criteria hash does not match the written thresholds'] };
  }
  const writtenMs = Date.parse(lock.writtenAt);
  const observedMs = Date.parse(observed.observedAt);
  if (!Number.isFinite(writtenMs) || !Number.isFinite(observedMs) || writtenMs > observedMs) {
    return { verdict: 'CRITERIA_AFTER_RESULT', reasons: ['criteria were written after the result was known'] };
  }
  const reasons: string[] = [];
  if (!(observed.profitFactor >= lock.passBar.minProfitFactor)) {
    reasons.push(`profit factor ${observed.profitFactor} < ${lock.passBar.minProfitFactor}`);
  }
  if (!(observed.trades >= lock.passBar.minTrades)) {
    reasons.push(`trades ${observed.trades} < ${lock.passBar.minTrades}`);
  }
  if (!(observed.deflatedSharpe >= lock.deflatedSharpeFail)) {
    reasons.push(`deflated Sharpe ${observed.deflatedSharpe} < ${lock.deflatedSharpeFail}`);
  }
  return { verdict: reasons.length ? 'REJECT' : 'PASS', reasons };
}
