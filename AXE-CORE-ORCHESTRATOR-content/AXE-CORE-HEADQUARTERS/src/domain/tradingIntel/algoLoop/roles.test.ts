import { describe, it, expect } from 'vitest';
import { ROLE_IDS } from './types';
import { classifyFreshness, mayPaperFill, runRoles, STALE_MS } from './roles';
import { executeAllowed, mapRolesToSteps, withMonitorAndLearn, OPERATING_STEPS } from './operatingLoop';

const now = Date.parse('2026-12-02T12:00:00Z');
const fresh = new Date(now - 20 * 60_000).toISOString();
const old = new Date(now - STALE_MS - 1).toISOString();

const base = {
  nowMs: now,
  symbol: 'XAUUSD',
  priceSource: 'metaapi',
  lastBarTime: fresh,
  receivedAt: fresh,
  lastClose: 2650,
  barsOrdered: true,
  accountEnv: 'paper' as const,
  signal: 'buy' as const,
  signalBarTime: fresh,
  usedClosedBarOnly: true,
  stopDefined: true,
  riskIncludesCosts: true,
  dailyLossBreached: false,
  fillTime: new Date(now - 5 * 60_000).toISOString(),
  fillPrice: 2651,
  liveOrderAttempted: false,
};

describe('data freshness', () => {
  it('MISSING als er geen event-tijd is — niet FRESH verzinnen', () => {
    const q = classifyFreshness({
      eventTime: null, receivedAt: null, source: 'none', nowMs: now, pricesOk: false,
    });
    expect(q.flag).toBe('MISSING');
  });

  it('STALE voorbij de houdbaarheid', () => {
    const q = classifyFreshness({
      eventTime: old, receivedAt: old, source: 'metaapi', nowMs: now, pricesOk: true,
    });
    expect(q.flag).toBe('STALE');
  });
});

describe('fail-closed roles', () => {
  it('SKIP op een plaatsvervangende feed, geen fill', () => {
    const roles = runRoles({ ...base, priceSource: 'lse' });
    expect(roles[0]).toMatchObject({ id: 'universe', status: 'SKIP' });
    expect(mayPaperFill(roles)).toBe(false);
    expect(roles[1].status).toBe('SKIP');
  });

  it('SKIP zonder prijsbron in plaats van verzonnen ticks', () => {
    const roles = runRoles({ ...base, priceSource: null, lastBarTime: null, lastClose: null });
    expect(roles[0].status).toBe('SKIP');
    expect(roles[0].reason).toMatch(/no invented ticks/i);
  });

  it('REJECT als het signaal een toekomstige bar gebruikte', () => {
    const roles = runRoles({ ...base, usedClosedBarOnly: false });
    expect(roles.find(r => r.id === 'signal')?.status).toBe('REJECT');
    expect(mayPaperFill(roles)).toBe(false);
  });

  it('SKIP op een live account — de paper-executor routed daar niet heen', () => {
    const roles = runRoles({ ...base, accountEnv: 'live' });
    expect(roles.find(r => r.id === 'executor')?.status).toBe('SKIP');
    expect(roles.find(r => r.id === 'executor')?.reason).toMatch(/live\/funded/);
    expect(mayPaperFill(roles)).toBe(false);
  });

  it('REJECT als er een live-order is geprobeerd', () => {
    const roles = runRoles({ ...base, liveOrderAttempted: true });
    expect(roles.find(r => r.id === 'executor')?.status).toBe('REJECT');
  });

  it('REJECT als de fill niet later is dan het signaal', () => {
    const roles = runRoles({ ...base, fillTime: fresh, signalBarTime: fresh });
    expect(roles.find(r => r.id === 'executor')?.status).toBe('REJECT');
  });

  it('PASS over de hele keten op verse brokerdata en een latere paper-fill', () => {
    const later = new Date(Date.parse(fresh) + 60_000).toISOString();
    const roles = runRoles({ ...base, fillTime: later });
    expect(roles.every(r => r.status === 'PASS')).toBe(true);
    expect(roles.map(r => r.id)).toEqual([...ROLE_IDS]);
    expect(mayPaperFill(roles)).toBe(true);
  });

  it('legt de acht stappen op de vier rollen zonder een tweede motor', () => {
    const later = new Date(Date.parse(fresh) + 60_000).toISOString();
    const steps = mapRolesToSteps(runRoles({ ...base, fillTime: later }));
    expect(steps.map(s => s.step)).toEqual(['listen', 'scan', 'analyze', 'risk', 'decide', 'execute']);
    expect(steps.every(s => s.status === 'PASS')).toBe(true);
    const full = withMonitorAndLearn(steps, { comparison: null, alarms: [] }, null);
    expect(full.map(s => s.step)).toEqual([...OPERATING_STEPS]);
    expect(executeAllowed(full)).toBe(true);
  });
});
