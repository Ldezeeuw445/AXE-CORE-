import { describe, it, expect, vi, beforeEach } from 'vitest';

type HistIn = { provider?: string };
const hist = vi.hoisted(() => ({
  getHistory: vi.fn(async (_input?: HistIn): Promise<{
    ok: boolean;
    error?: string;
    candles?: Array<{ time: string; open: number; high: number; low: number; close: number }>;
    coverage?: Record<string, unknown>;
    provider?: 'metaapi' | 'twelvedata' | 'yahoo';
    pagesFetched?: number;
    fromCache?: boolean;
  }> => ({ ok: false, error: 'no provider in test' })),
}));

vi.mock('@/infrastructure/persistence/userSettingsService', () => ({
  loadSetting: vi.fn(async (_k: string, fb: unknown) => fb),
  saveSetting: vi.fn(async () => ({ synced: false })),
}));

vi.mock('@/application/tradingIntel/historyService', () => ({
  getHistory: (input: HistIn) => hist.getHistory(input),
}));

const accts = vi.hoisted(() => ({
  rows: [] as Array<Record<string, unknown>>,
}));

vi.mock('@/infrastructure/persistence/tradingAccountsService', () => ({
  leesAccountsZonderToken: vi.fn(async () => accts.rows.map((r) => {
    const zonder = { ...r };
    delete zonder.token;
    return zonder;
  })),
  getAccounts: vi.fn(async () => ({ accounts: accts.rows, activeId: null })),
}));

const alp = vi.hoisted(() => ({
  alpacaBars: vi.fn(async (...args: unknown[]): Promise<
    { ok: true; candles: Array<{ time: string; open: number; high: number; low: number; close: number }> } | { ok: false; error: string }
  > => ({ ok: false, error: `not mocked (${args.length})` })),
}));

vi.mock('@/infrastructure/gateways/alpacaService', () => ({
  alpacaBars: (ref: unknown, input: unknown) => alp.alpacaBars(ref, input),
  alpacaUniverse: (cfg: { stockUniverse?: string[] }) => cfg.stockUniverse?.length ? cfg.stockUniverse : ['SPY', 'QQQ'],
}));

import { loadSetting } from '@/infrastructure/persistence/userSettingsService';
import { runAlgoLoopNow, listAlgoVenues, requestLivePromotion, ruleCardForEnvironment, decideWeeklyChange, loadAlgoLoop } from './algoLoopService';
import type { LabBar } from '@/domain/tradingIntel/algoLoop/types';
import { LIVE_SL_ATR_MULTIPLE } from '@/domain/tradingIntel/strategyLab/tradePlan';
import { ALPACA_PAPER_ID } from '@/domain/tradingIntel/algoLoop/venue';

const T0 = Date.parse('2024-06-03T00:00:00Z');
function rising(n: number): LabBar[] {
  return Array.from({ length: n }, (_, i) => {
    const o = 1800 + i * 0.8;
    const c = o + 0.6;
    return {
      time: new Date(T0 + i * 3_600_000).toISOString(),
      open: o, close: c, high: Math.max(o, c) + 1, low: Math.min(o, c) - 1,
    };
  });
}

beforeEach(() => {
  hist.getHistory.mockReset();
  hist.getHistory.mockImplementation(async () => ({ ok: false as const, error: 'no provider in test' }));
  vi.mocked(loadSetting).mockImplementation(async (_k, fb) => fb);
  accts.rows = [];
  alp.alpacaBars.mockReset();
  alp.alpacaBars.mockImplementation(async () => ({ ok: false as const, error: 'not mocked' }));
});

describe('algoLoopService fail-closed', () => {
  it('draait niet op verzonnen prijzen als cache én history leeg zijn', async () => {
    const snap = await runAlgoLoopNow({ symbol: 'XAUUSD' });
    expect(snap.blocker).toBe('no-bars');
    expect(snap.blockerDetail).toMatch(/no invented prices/i);
    expect(snap.blockerDetail).toMatch(/metaapi: no provider in test/i);
    expect(snap.lastCycle.verdict).toBeNull();
    expect(snap.lastData.barCount).toBe(0);
  });

  it('haalt bars via historyService als de cache leeg is', async () => {
    const bars = rising(300);
    hist.getHistory.mockImplementation(async (input?: HistIn) => {
      if (input?.provider === 'twelvedata') return { ok: false, error: 'td down' };
      return {
        ok: true as const,
        candles: bars,
        coverage: {
          symbol: 'XAUUSD', timeframe: 'h1' as const, provider: 'metaapi' as const,
          from: bars[0].time, to: bars[bars.length - 1].time, count: bars.length,
          days: 12, exhaustedBefore: false, updatedAt: bars[bars.length - 1].time,
        },
        provider: 'metaapi' as const,
        pagesFetched: 1,
        fromCache: false,
      };
    });
    const snap = await runAlgoLoopNow({ symbol: 'XAUUSD' });
    expect(snap.blocker).toBe('none');
    expect(snap.lastData.source).toBe('metaapi');
    expect(snap.lastData.barCount).toBeGreaterThanOrEqual(220);
    expect(snap.lastData.fromCache).toBe(false);
    expect(snap.lastCycle.diagnosisLabels.length + (snap.lastCycle.verdict ? 1 : 0)).toBeGreaterThan(0);
    expect(hist.getHistory).toHaveBeenCalled();
  });

  it('valt terug op Yahoo als MetaAPI en TwelveData niets geven', async () => {
    const bars = rising(300);
    hist.getHistory.mockImplementation(async (input?: HistIn) => {
      if (input?.provider !== 'yahoo') return { ok: false, error: `${input?.provider} down` };
      return { ok: true as const, candles: bars, provider: 'yahoo' as const, pagesFetched: 1, fromCache: false };
    });
    const snap = await runAlgoLoopNow({ symbol: 'XAUUSD' });
    expect(snap.blocker).toBe('none');
    expect(snap.lastData.source).toBe('yahoo');
    expect(snap.lastData.detail).toMatch(/metaapi down; twelvedata: twelvedata down/);
  });

  it('weigerd live-promotie hard', () => {
    expect(() => requestLivePromotion()).toThrow(/LIVE_DISABLED/);
  });

  it('weigerd een live/Upcomers-account vóór er bars worden gevraagd', async () => {
    const snap = await runAlgoLoopNow({
      bars: rising(280),
      target: {
        venueKind: 'metaapi-demo',
        accountId: 'upcomers-1',
        label: 'Upcomers 50k',
        environment: 'live',
        symbol: 'XAUUSD',
        timeframe: 'h1',
        strategy: 'mean-reversion',
      },
    });
    expect(snap.blocker).toBe('live-account');
    expect(snap.lastCycle.verdict).toBeNull();
    expect(snap.journal.experiments).toHaveLength(0);
    expect(hist.getHistory).not.toHaveBeenCalled();
  });

  it('zonder Alpaca-account blijft de Alpaca-plek dicht', async () => {
    const snap = await runAlgoLoopNow({
      bars: rising(280),
      target: {
        venueKind: 'alpaca-paper',
        accountId: ALPACA_PAPER_ID,
        label: 'Alpaca paper',
        environment: 'paper',
        symbol: 'XAUUSD',
        timeframe: 'h1',
        strategy: 'mean-reversion',
      },
    });
    expect(snap.blocker).toBe('alpaca-unavailable');
    expect(snap.blockerDetail).toMatch(/no alpaca paper account/i);
  });

  const alpacaTarget = {
    venueKind: 'alpaca-paper' as const,
    accountId: 'acct_alp',
    label: 'Alpaca paper',
    environment: 'paper' as const,
    symbol: 'SPY',
    timeframe: 'h1',
    strategy: 'mean-reversion',
  };

  it('toont een Alpaca paper-account als venue met zijn aandelen', async () => {
    accts.rows = [{ id: 'acct_alp', label: 'Alpaca paper', provider: 'alpaca', paper: true, token: 'geheim', accountId: 'PK1' }];
    const venues = await listAlgoVenues();
    const a = venues.find(v => v.accountId === 'acct_alp');
    expect(a?.allowed).toBe(true);
    expect(a?.symbols).toEqual(['SPY', 'QQQ']);
    expect(venues.some(v => v.accountId === ALPACA_PAPER_ID)).toBe(false);
    expect(JSON.stringify(venues)).not.toContain('geheim');
  });

  it('draait op Alpaca-kandels en stuurt geen order', async () => {
    accts.rows = [{ id: 'acct_alp', label: 'Alpaca paper', provider: 'alpaca', paper: true, token: 'geheim', accountId: 'PK1' }];
    alp.alpacaBars.mockImplementation(async () => ({ ok: true as const, candles: rising(300) }));
    const snap = await runAlgoLoopNow({ target: alpacaTarget });
    expect(snap.blocker).toBe('none');
    expect(snap.lastData.source).toBe('alpaca');
    expect(hist.getHistory).not.toHaveBeenCalled();
    expect(alp.alpacaBars).toHaveBeenCalledWith(
      { accountId: 'PK1', token: 'geheim', paper: true },
      expect.objectContaining({ symbol: 'SPY', timeframe: 'h1' }),
    );
    for (const f of snap.paperFills.filter(x => x.accountId === 'acct_alp')) {
      expect(f.note).toMatch(/no broker order/);
    }
  });

  it('weigert een Alpaca live-account, ook met een paper-label in de target', async () => {
    accts.rows = [{ id: 'acct_alp', label: 'Alpaca', provider: 'alpaca', paper: false, token: 'geheim', accountId: 'AK1' }];
    const snap = await runAlgoLoopNow({ target: alpacaTarget });
    expect(snap.blocker).toBe('no-bars');
    expect(snap.blockerDetail).toMatch(/live/);
    expect(alp.alpacaBars).not.toHaveBeenCalled();
  });

  it('houdt poort-checks over persist, ook zonder het volle EvalRecord', async () => {
    const snap = await runAlgoLoopNow({ bars: rising(360) });
    const last = snap.journal.experiments[0];
    expect(last).toBeTruthy();
    expect(last.record).toBeNull();
    expect(Object.keys(last.checks).length).toBeGreaterThan(0);
    expect(Object.keys(snap.lastCycle.checks).length).toBeGreaterThan(0);
  });

  it('zet agentvermogen uit de simulator, niet de goudprijs', async () => {
    const bars = rising(280);
    const snap = await runAlgoLoopNow({ bars });
    expect(snap.lastComparison).not.toBeNull();
    const goldReturn = (bars[bars.length - 1].close / bars[0].close - 1) * 100;
    expect(snap.lastComparison!.agentReturnPct).toBeLessThan(goldReturn * 0.5);
    expect(snap.paperFills.every(f => f.note.includes('no broker order'))).toBe(true);
  });

  it('geeft unknown en live de bevroren kaart, demo de paper-kaart', async () => {
    vi.mocked(loadSetting).mockImplementation(async (_k, fb) => {
      if (_k !== 'axe_algo_loop_state') return fb;
      return {
        current: { atrMultiple: 2.5, rewardRisk: 2, volMax: 1.8 },
        registry: {
          halted: false, haltWhy: null,
          entries: [{
            version: 'v9',
            params: { atrMultiple: 2.5, rewardRisk: 2, volMax: 1.8 },
            fromStage: null, toStage: 'paper', actor: 'loop', note: 'x', at: '2024-01-01T00:00:00.000Z',
          }],
        },
      };
    });
    const demo = await ruleCardForEnvironment('demo');
    const live = await ruleCardForEnvironment('live');
    const unknown = await ruleCardForEnvironment(null);
    expect(demo.volMax).toBe(1.8);
    expect(demo.atrMultiple).toBe(2.5);
    expect(live.volMax).toBeNull();
    expect(live.atrMultiple).toBe(LIVE_SL_ATR_MULTIPLE);
    expect(unknown).toEqual(live);
  });

  it('draait geen nieuwe cyclus op een idee dat de hold-out al faalde', async () => {
    vi.mocked(loadSetting).mockImplementation(async (_k, fb) => {
      if (_k !== 'axe_algo_loop_state') return fb;
      return {
        pipeline: {
          nextId: 2,
          cards: [{
            id: 'Q-0001', title: 'retired', strategy: 'mean-reversion', instrument: 'XAUUSD',
            hypothesis: 'x', rationale: { whoPays: 'a', whyPersist: 'b', whatWouldKill: 'c' },
            expectedTradesPerYear: 120, warnings: [], revisions: [],
            stage: 'retired', retiredReason: 'V6', holdoutFailed: true, weight: 1,
            criteriaLock: null, log: [],
          }],
        },
        journal: { nextId: 1, experiments: [], lessons: [] },
      };
    });
    const snap = await runAlgoLoopNow({ bars: rising(280) });
    expect(snap.blocker).toBe('holdout-retired');
    expect(snap.lastCycle.refused).toBe('HOLD_OUT_RETIRED');
    expect(snap.lastCycle.promotedToPaper).toBeNull();
    expect(snap.journal.experiments).toHaveLength(0);
  });

  it('zet een goedgekeurde wekelijkse les op gewicht 1 zodat de volgende cyclus hem ziet', async () => {
    const stored: Record<string, unknown> = {
      journal: {
        nextId: 1, experiments: [],
        lessons: [{
          id: 'l1', label: 'COST_DRAG', text: 'costs', evidence: 'costs ate half',
          createdAt: '2024-01-01T00:00:00.000Z', lastSeenAt: '2024-01-01T00:00:00.000Z', weight: 0.2,
        }],
      },
      cadence: {
        lastNightlyAt: null, lastWeeklyAt: null, lastMonthlyAt: null,
        files: [], reviews: [],
        proposals: [{
          id: 'w-1', text: 'Stop repeating cost drag', kind: 'skill',
          status: 'pending', approver: null, at: '2024-01-08T00:00:00.000Z',
          label: 'COST_DRAG', appliedAt: null, appliedOnVersion: null,
        }],
      },
    };
    vi.mocked(loadSetting).mockImplementation(async (k, fb) => {
      if (k !== 'axe_algo_loop_state') return fb;
      return stored;
    });
    const { saveSetting } = await import('@/infrastructure/persistence/userSettingsService');
    vi.mocked(saveSetting).mockImplementation(async (k, v) => {
      if (k === 'axe_algo_loop_state') Object.assign(stored, v as object);
      return { synced: false };
    });
    const snap = await decideWeeklyChange('w-1', 'Luka', true);
    expect(snap.cadence.proposals[0].status).toBe('approved');
    const lesson = snap.journal.lessons.find(l => l.label === 'COST_DRAG');
    expect(lesson?.weight).toBe(1);
    const again = await loadAlgoLoop();
    expect(again.cadence.proposals[0].status).toBe('approved');
  });
});
