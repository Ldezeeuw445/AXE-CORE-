import { describe, it, expect, vi } from 'vitest';

vi.mock('@/infrastructure/persistence/userSettingsService', () => ({
  loadSetting: vi.fn(async (_k: string, fb: unknown) => fb),
  saveSetting: vi.fn(async () => ({ synced: false })),
}));

import { runAlgoLoopNow, requestLivePromotion } from './algoLoopService';
import { __setCandleStore } from '@/infrastructure/persistence/candleStore';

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
});
