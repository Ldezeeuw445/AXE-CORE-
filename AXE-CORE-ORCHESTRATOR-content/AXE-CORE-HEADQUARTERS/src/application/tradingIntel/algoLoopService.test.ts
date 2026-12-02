import { describe, it, expect, vi } from 'vitest';

vi.mock('@/infrastructure/persistence/userSettingsService', () => ({
  loadSetting: vi.fn(async (_k: string, fb: unknown) => fb),
  saveSetting: vi.fn(async () => ({ synced: false })),
}));

import { loadSetting } from '@/infrastructure/persistence/userSettingsService';
import { runAlgoLoopNow, requestLivePromotion, ruleCardForEnvironment } from './algoLoopService';
import { __setCandleStore } from '@/infrastructure/persistence/candleStore';
import type { LabBar } from '@/domain/tradingIntel/algoLoop/types';
import { LIVE_SL_ATR_MULTIPLE } from '@/domain/tradingIntel/strategyLab/tradePlan';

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

describe('algoLoopService fail-closed', () => {
  it('draait niet op verzonnen prijzen als de cache leeg is', async () => {
    __setCandleStore({
      get: async () => null,
      put: async () => undefined,
      keys: async () => [],
      remove: async () => undefined,
    });
    const snap = await runAlgoLoopNow({ symbol: 'XAUUSD' });
    expect(snap.blocker).toBe('no-bars');
    expect(snap.blockerDetail).toMatch(/no invented prices/i);
    expect(snap.lastCycle.verdict).toBeNull();
    __setCandleStore(null);
  });

  it('weigerd live-promotie hard', () => {
    expect(() => requestLivePromotion()).toThrow(/LIVE_DISABLED/);
  });

  it('houdt poort-checks over persist, ook zonder het volle EvalRecord', async () => {
    const snap = await runAlgoLoopNow({ bars: rising(360) });
    const last = snap.journal.experiments[0];
    expect(last).toBeTruthy();
    expect(last.record).toBeNull();
    expect(Object.keys(last.checks).length).toBeGreaterThan(0);
  });

  it('zet agentvermogen uit de simulator, niet de goudprijs', async () => {
    const bars = rising(280);
    const snap = await runAlgoLoopNow({ bars });
    expect(snap.lastComparison).not.toBeNull();
    const goldReturn = (bars[bars.length - 1].close / bars[0].close - 1) * 100;
    expect(snap.lastComparison!.agentReturnPct).toBeLessThan(goldReturn * 0.5);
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
    vi.mocked(loadSetting).mockImplementation(async (_k, fb) => fb);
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
    vi.mocked(loadSetting).mockImplementation(async (_k, fb) => fb);
  });
});
