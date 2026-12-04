import { describe, it, expect, vi, beforeEach } from 'vitest';

const acc = vi.hoisted(() => ({
  stored: [] as Array<{ id: string; label: string; enabled: boolean }>,
  tradeable: [] as Array<{ accountId: string }>,
  labels: {} as Record<string, string>,
}));

const h = vi.hoisted(() => ({
  settings: new Map<string, unknown>(),
  claim: vi.fn(),
  release: vi.fn(),
}));

// Alles buiten de planning wordt automatisch leeg gemockt: de cyclus zelf mag
// vroeg stoppen, het gaat hier om due → lease → cyclus → vrijgeven.
vi.mock('@/application/tradingIntel/backtestEngine');
vi.mock('@/application/tradingIntel/cycleJournalService');
vi.mock('@/application/tradingIntel/deskAgentModels');
vi.mock('@/application/tradingIntel/deskAgents');
vi.mock('@/application/tradingIntel/liveTradeReconciler');
vi.mock('@/application/tradingIntel/positionManager');
vi.mock('@/application/tradingIntel/runDecisionFunnel');
vi.mock('@/application/tradingIntel/runTradingResearch');
vi.mock('@/application/tradingIntel/strategySignals');
vi.mock('@/application/tradingIntel/tradingAgentChat');
vi.mock('@/application/tradingIntel/tradingAgentEngine', () => ({
  runTradingAgent: vi.fn(),
  buildStrategySeries: vi.fn(),
  recordUnconfirmedDecision: vi.fn(async ({ symbol, reason }: { symbol: string; reason: string }) => ({
    decision: { action: 'hold', confidence: 0 },
    trace: { steps: [] },
    blockedByRisk: reason,
    message: `HOLD ${symbol} — ${reason}`,
  })),
}));
vi.mock('@/application/obsidian/agentLes', () => ({
  schrijfAlgoVolgendeDag: vi.fn(async () => undefined),
  schrijfInAgentWerkplek: vi.fn(async () => undefined),
}));
vi.mock('@/infrastructure/gateways/axeCoreApiService');
vi.mock('@/infrastructure/gateways/llmGateway');
vi.mock('@/infrastructure/gateways/marketDataService');
vi.mock('@/infrastructure/gateways/metaApiService');
vi.mock('@/infrastructure/gateways/metaApiSymbolResolver');
vi.mock('@/infrastructure/persistence/agentMotorenOpslag');
vi.mock('@/infrastructure/persistence/deskFeitenService');
vi.mock('@/infrastructure/persistence/tradingAccountsService', () => ({
  getAccounts: vi.fn(async () => ({ accounts: acc.stored, activeId: 'acct_upc50k_apex' })),
  tradeableAccounts: vi.fn(async () => acc.tradeable),
  accountLabel: vi.fn(async (id: string) => acc.labels[id] ?? id),
  accountConfig: vi.fn(),
  accountRun: vi.fn(async () => 'run-1'),
  accountEnvironment: vi.fn(async () => null),
  accountFrameworkSettings: vi.fn(async () => ({})),
}));
vi.mock('@/infrastructure/persistence/tradingIntelService');
vi.mock('@/infrastructure/persistence/tradingLedgerService');
vi.mock('@/infrastructure/persistence/tradingObsidianMemory');
vi.mock('@/shared/axeActiviteit');

vi.mock('@/infrastructure/persistence/userSettingsService', () => ({
  loadSetting: async (k: string, d: unknown) => (h.settings.has(k) ? h.settings.get(k) : d),
  saveSetting: async (k: string, v: unknown) => { h.settings.set(k, v); },
}));
vi.mock('@/infrastructure/persistence/autopilotLeaseStore', () => ({
  myHolderId: () => 'desktop:test',
  tryAcquireAutopilotLease: (...a: unknown[]) => h.claim(...a),
  releaseAutopilotLease: (...a: unknown[]) => h.release(...a),
  readAutopilotLease: async () => null,
  readDeskRunnerHealth: async () => null,
}));

const ap = await import('@/application/tradingIntel/agentAutopilot');
const engine = await import('@/application/tradingIntel/tradingAgentEngine');
const research = await import('@/application/tradingIntel/runTradingResearch');

beforeEach(() => {
  h.settings.clear();
  h.claim.mockReset().mockResolvedValue({ kind: 'acquired' });
  h.release.mockReset().mockResolvedValue(undefined);
  h.settings.set('axe_trading_autopilot_enabled', true);
  h.settings.set('axe_trading_autopilot_interval_min', 15);
  h.settings.set('axe_trading_autopilot_last_run', new Date(Date.now() - 20 * 60_000).toISOString());
  vi.mocked(engine.runTradingAgent).mockReset();
  acc.labels = {};
});

describe('autopilot zonder handelbaar account', () => {
  it('alles uit: geen onderzoek, geen besluit, en dat staat in de status', async () => {
    acc.stored = [
      { id: 'acct_upc50k_apex', label: 'Upcomers 50K Instant (Apex 4%)', enabled: false },
      { id: 'acct_upc5k_apex', label: 'Upcomers 5K Instant (Apex 3%)', enabled: false },
    ];
    acc.tradeable = [];
    await ap.maybeRunTradingAutopilot();
    expect(String(h.settings.get('axe_trading_autopilot_last_result'))).toMatch(/no trading account is switched on/);
    expect(engine.runTradingAgent).not.toHaveBeenCalled();
    for (const fn of Object.values(research)) {
      if (vi.isMockFunction(fn)) expect(fn).not.toHaveBeenCalled();
    }
  });

  it('alleen Upcomers Instant aan: ook niets', async () => {
    acc.stored = [{ id: 'acct_upc50k_apex', label: 'Upcomers 50K Instant (Apex 4%)', enabled: true }];
    acc.tradeable = [{ accountId: 'mt5-upc' }];
    acc.labels = { 'mt5-upc': 'Upcomers 50K Instant (Apex 4%)' };
    await ap.maybeRunTradingAutopilot();
    expect(String(h.settings.get('axe_trading_autopilot_last_result'))).toMatch(/Upcomers Instant stays off/);
    expect(engine.runTradingAgent).not.toHaveBeenCalled();
  });
});
