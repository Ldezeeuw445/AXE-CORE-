/**
 * Alpaca achter de MetaAPI-laag: vertaalt het goed, en komt elke rem mee?
 *
 * Echt: alpacaService, de dispatch in metaApiService, positionSizing,
 * metaApiDealsToJournalTrades, countBrokerOpeningsToday, accountConfig.
 * Vervangen: alleen fetch — er gaat niets naar Alpaca.
 */
import { describe, it, expect, beforeEach, vi } from 'vitest';

const mem = new Map<string, string>();
vi.stubGlobal('localStorage', {
  getItem: (k: string) => mem.get(k) ?? null,
  setItem: (k: string, v: string) => { mem.set(k, v); },
  removeItem: (k: string) => { mem.delete(k); },
});

import {
  __setAlpacaFetch,
  alpacaOrderBody,
  alpacaMarketOrder,
  alpacaPositions,
  alpacaClosePosition,
  alpacaHistoryDeals,
  alpacaInstrumentSpec,
  alpacaPrice,
  commentFromClientOrderId,
  fillsToDeals,
  ownedByAlpaca,
  toAlpacaSymbol,
  ALPACA_TRADING_HOST,
} from '@/infrastructure/gateways/alpacaService';
import {
  metaApiPositionsFor,
  metaApiMarketOrder,
  metaApiInstrumentSpecFor,
  metaApiClosePositionFor,
  accountSupportsSymbol,
  type MetaApiConfig,
} from '@/infrastructure/gateways/metaApiService';
import { sizeLotsForRisk } from '@/domain/tradingIntel/positionSizing';
import { metaApiDealsToJournalTrades } from '@/application/tradingIntel/csvJournalAnalytics';
import { countBrokerOpeningsToday } from '@/infrastructure/gateways/brokerConnector';
import { accountConfig, selectTradeable, type TradingAccount } from '@/infrastructure/persistence/tradingAccountsService';
import { toInstrumentSpec } from '@/infrastructure/gateways/accountRiskSnapshot';

const REF = { accountId: 'PKTEST', token: 'secret', paper: true };
const CFG: MetaApiConfig = {
  token: 'secret', accountId: 'PKTEST', region: 'new-york', enabled: true, updatedAt: '', provider: 'alpaca', paper: true,
};

type Call = { url: string; method: string; body?: unknown; headers: Record<string, string> };
let calls: Call[] = [];

/** Een nep-Alpaca: routes op methode + pad-begin, in volgorde van opgave. */
function fakeAlpaca(routes: Array<[string, string, unknown, number?]>) {
  calls = [];
  __setAlpacaFetch((async (url: string, init?: RequestInit) => {
    const method = (init?.method ?? 'GET').toUpperCase();
    calls.push({ url, method, body: init?.body ? JSON.parse(String(init.body)) : undefined, headers: (init?.headers ?? {}) as Record<string, string> });
    const path = url.replace(/^https:\/\/[^/]+/, '');
    const hit = routes.find(([m, p]) => m === method && path.startsWith(p));
    if (!hit) return new Response(JSON.stringify({ message: `no route ${method} ${path}` }), { status: 404 });
    return new Response(JSON.stringify(hit[2]), { status: hit[3] ?? 200 });
  }) as typeof fetch);
}

const OPEN_ACCOUNT = { status: 'ACTIVE', equity: '25000', currency: 'USD', buying_power: '50000' };
const OPEN_CLOCK = { is_open: true };

beforeEach(() => { __setAlpacaFetch(null); calls = []; });

describe('orderbody', () => {
  it('stop én doel worden een bracket, prijzen op de cent, hele aandelen', () => {
    const b = alpacaOrderBody({ symbol: 'TSLA', side: 'buy', volume: 8.9, stopLoss: 358.3249, takeProfit: 370.041, comment: 'AXE orb m5' }, 0);
    expect(b).toMatchObject({
      symbol: 'TSLA', qty: '8', side: 'buy', type: 'market', time_in_force: 'day', order_class: 'bracket',
      stop_loss: { stop_price: '358.32' }, take_profit: { limit_price: '370.04' },
    });
    expect(commentFromClientOrderId((b as { client_order_id: string }).client_order_id)).toBe('AXE orb m5');
  });

  it('alleen een stop wordt oto; niets erbij gaat kaal', () => {
    expect(alpacaOrderBody({ symbol: 'AAPL', side: 'sell', volume: 3, stopLoss: 200 })).toMatchObject({ order_class: 'oto', stop_loss: { stop_price: '200.00' } });
    expect(alpacaOrderBody({ symbol: 'AAPL', side: 'buy', volume: 3 })).not.toHaveProperty('order_class');
  });

  it('minder dan één aandeel is een weigering, geen afronding naar boven', () => {
    expect(alpacaOrderBody({ symbol: 'NVDA', side: 'buy', volume: 0.6 })).toHaveProperty('error');
  });

  it('prijzen onder $1 krijgen vier decimalen, symbolen verliezen CFD-staarten', () => {
    expect(alpacaPrice(0.123456)).toBe('0.1235');
    expect(toAlpacaSymbol('aapl_cfd.us')).toBe('AAPL');
    expect(toAlpacaSymbol('BRK.B')).toBe('BRK.B');
  });
});

describe('order plaatsen', () => {
  it('stuurt naar de paper-host met Alpaca-headers en geeft de order-id terug', async () => {
    fakeAlpaca([
      ['GET', '/v2/account', OPEN_ACCOUNT],
      ['GET', '/v2/clock', OPEN_CLOCK],
      ['POST', '/v2/orders', { id: 'ord-1', status: 'accepted' }],
    ]);
    const r = await alpacaMarketOrder(REF, { symbol: 'TSLA', side: 'buy', volume: 8, stopLoss: 358.32, takeProfit: 370.04 });
    expect(r).toEqual({ ok: true, orderId: 'ord-1', raw: { id: 'ord-1', status: 'accepted' } });
    const post = calls.find(c => c.method === 'POST')!;
    expect(post.url.startsWith(ALPACA_TRADING_HOST.paper)).toBe(true);
    expect(post.headers['APCA-API-KEY-ID']).toBe('PKTEST');
    expect(post.headers['APCA-API-SECRET-KEY']).toBe('secret');
  });

  it('live alleen als paper expliciet false is', async () => {
    fakeAlpaca([['GET', '/v2/account', OPEN_ACCOUNT], ['GET', '/v2/clock', OPEN_CLOCK], ['POST', '/v2/orders', { id: 'x', status: 'new' }]]);
    await alpacaMarketOrder({ accountId: 'K', token: 'S' }, { symbol: 'SPY', side: 'buy', volume: 1 });
    expect(calls.every(c => c.url.startsWith(ALPACA_TRADING_HOST.paper))).toBe(true);
    fakeAlpaca([['GET', '/v2/account', OPEN_ACCOUNT], ['GET', '/v2/clock', OPEN_CLOCK], ['POST', '/v2/orders', { id: 'x', status: 'new' }]]);
    await alpacaMarketOrder({ accountId: 'K', token: 'S', paper: false }, { symbol: 'SPY', side: 'buy', volume: 1 });
    expect(calls.every(c => c.url.startsWith(ALPACA_TRADING_HOST.live))).toBe(true);
  });

  it('beurs dicht = geen order (niet in de wachtrij tot morgen)', async () => {
    fakeAlpaca([['GET', '/v2/account', OPEN_ACCOUNT], ['GET', '/v2/clock', { is_open: false, next_open: '2026-12-02T14:30:00Z' }]]);
    const r = await alpacaMarketOrder(REF, { symbol: 'TSLA', side: 'buy', volume: 1 });
    expect(r.ok).toBe(false);
    expect(calls.some(c => c.method === 'POST')).toBe(false);
  });

  it('HTTP 200 met status rejected is geen vulling', async () => {
    fakeAlpaca([['GET', '/v2/account', OPEN_ACCOUNT], ['GET', '/v2/clock', OPEN_CLOCK], ['POST', '/v2/orders', { id: 'r1', status: 'rejected' }]]);
    expect((await alpacaMarketOrder(REF, { symbol: 'TSLA', side: 'buy', volume: 1 })).ok).toBe(false);
  });

  it('een geblokkeerd account krijgt niets', async () => {
    fakeAlpaca([['GET', '/v2/account', { ...OPEN_ACCOUNT, trading_blocked: true }]]);
    expect((await alpacaMarketOrder(REF, { symbol: 'TSLA', side: 'buy', volume: 1 })).ok).toBe(false);
    expect(calls.some(c => c.method === 'POST')).toBe(false);
  });
});

describe('posities en sluiten', () => {
  it('posities in MT5-vorm, met de stop uit de bracket-poot', async () => {
    fakeAlpaca([
      ['GET', '/v2/positions', [{ symbol: 'TSLA', side: 'long', qty: '8', avg_entry_price: '364.18', current_price: '366', unrealized_pl: '14.56' }]],
      ['GET', '/v2/orders', [{ id: 'p', symbol: 'TSLA', side: 'buy', type: 'market', status: 'filled', legs: [
        { id: 'tp', symbol: 'TSLA', side: 'sell', type: 'limit', limit_price: '370.04' },
        { id: 'sl', symbol: 'TSLA', side: 'sell', type: 'stop', stop_price: '358.32' },
      ] }]],
    ]);
    const r = await alpacaPositions(REF);
    expect(r.ok && r.positions[0]).toMatchObject({
      id: 'TSLA', symbol: 'TSLA', type: 'POSITION_TYPE_BUY', volume: 8, openPrice: 364.18, stopLoss: 358.32, takeProfit: 370.04,
    });
  });

  it('sluiten haalt eerst de bracket-orders weg, dan de positie', async () => {
    fakeAlpaca([
      ['GET', '/v2/orders', [{ id: 'sl', symbol: 'TSLA', side: 'sell' }, { id: 'tp', symbol: 'TSLA', side: 'sell' }]],
      ['DELETE', '/v2/orders/', {}],
      ['DELETE', '/v2/positions/TSLA', { id: 'close' }],
    ]);
    expect(await alpacaClosePosition(REF, 'TSLA')).toEqual({ ok: true });
    const order = calls.filter(c => c.method === 'DELETE').map(c => c.url.replace(/^https:\/\/[^/]+/, ''));
    expect(order).toEqual(['/v2/orders/sl', '/v2/orders/tp', '/v2/positions/TSLA']);
  });
});

describe('deals', () => {
  const fills = [
    { id: 'a', symbol: 'TSLA', side: 'buy' as const, qty: 8, price: 364.18, time: '2026-10-19T14:15:05Z', comment: 'AXE orb m5' },
    { id: 'b', symbol: 'TSLA', side: 'sell' as const, qty: 8, price: 370.04, time: '2026-10-19T16:40:00Z' },
    { id: 'c', symbol: 'AAPL', side: 'buy' as const, qty: 2, price: 100, time: '2026-10-19T15:00:00Z', comment: 'AXE ema h1' },
    { id: 'd', symbol: 'AAPL', side: 'sell' as const, qty: 5, price: 98, time: '2026-10-19T15:30:00Z' },
  ];

  it('in/uit, winst op gemiddelde kostprijs, en een doorslag opent een nieuwe positie', () => {
    const deals = fillsToDeals(fills);
    const tsla = deals.filter(d => d.symbol === 'TSLA');
    expect(tsla.map(d => d.entryType)).toEqual(['DEAL_ENTRY_IN', 'DEAL_ENTRY_OUT']);
    expect(tsla[1].profit).toBeCloseTo(46.88, 2);
    expect(tsla[0].positionId).toBe(tsla[1].positionId);
    const aapl = deals.filter(d => d.symbol === 'AAPL');
    expect(aapl.map(d => [d.entryType, d.volume, d.profit])).toEqual([
      ['DEAL_ENTRY_IN', 2, 0], ['DEAL_ENTRY_OUT', 2, -4], ['DEAL_ENTRY_IN', 3, 0],
    ]);
    expect(aapl[2].positionId).not.toBe(aapl[0].positionId);
  });

  it('de bestaande journaal- en daglimietcode leest ze zonder aanpassing', () => {
    const deals = fillsToDeals(fills);
    const trades = metaApiDealsToJournalTrades(deals);
    const tsla = trades.find(t => t.symbol === 'TSLA')!;
    expect(tsla).toMatchObject({ side: 'buy', profit: 46.88, comment: 'orb m5', volume: 8 });
    // TSLA in, AAPL in, AAPL doorslag-in: drie openingen.
    expect(countBrokerOpeningsToday(deals, '2026-10-19')).toBe(3);
  });

  it('historie: poten tellen mee, een instap van vóór het venster is bekend, alleen het venster komt terug', async () => {
    fakeAlpaca([['GET', '/v2/orders', [
      { id: 'o1', client_order_id: 'AXE orb m5|x1', symbol: 'TSLA', side: 'buy', filled_qty: '8', filled_avg_price: '364.18', filled_at: '2026-10-18T14:15:00Z', submitted_at: '2026-10-18T14:15:00Z', legs: [
        { id: 'o1-sl', symbol: 'TSLA', side: 'sell', filled_qty: '8', filled_avg_price: '358.30', filled_at: '2026-10-19T15:00:00Z' },
        { id: 'o1-tp', symbol: 'TSLA', side: 'sell', filled_qty: '0', filled_avg_price: null, filled_at: null },
      ] },
    ]]]);
    const r = await alpacaHistoryDeals(REF, '2026-10-19T00:00:00Z', '2026-10-19T23:59:59Z');
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(r.deals).toHaveLength(1);
    expect(r.deals[0]).toMatchObject({ entryType: 'DEAL_ENTRY_OUT', profit: -47.04 });
  });
});

describe('door de bestaande MetaAPI-laag', () => {
  it('posities, order en sluiten van een Alpaca-account gaan naar Alpaca, niet naar MetaAPI', async () => {
    fakeAlpaca([
      ['GET', '/v2/positions', []],
      ['GET', '/v2/orders', []],
      ['GET', '/v2/account', OPEN_ACCOUNT],
      ['GET', '/v2/clock', OPEN_CLOCK],
      ['POST', '/v2/orders', { id: 'ord-9', status: 'new' }],
      ['DELETE', '/v2/positions/SPY', {}],
    ]);
    const globalFetch = vi.fn();
    vi.stubGlobal('fetch', globalFetch);
    expect((await metaApiPositionsFor(CFG)).ok).toBe(true);
    // 12 aandelen blijft 12 — niet afgerond op MT5-lots of afgekapt op 1 lot.
    const placed = await metaApiMarketOrder({ account: CFG, symbol: 'SPY', side: 'buy', volume: 12, stopLoss: 590, takeProfit: 610 });
    expect(placed).toMatchObject({ ok: true, orderId: 'ord-9' });
    expect(calls.find(c => c.method === 'POST')?.body).toMatchObject({ qty: '12', order_class: 'bracket' });
    expect(await metaApiClosePositionFor(CFG, 'SPY')).toEqual({ ok: true });
    expect(globalFetch).not.toHaveBeenCalled();
    vi.unstubAllGlobals();
    vi.stubGlobal('localStorage', { getItem: (k: string) => mem.get(k) ?? null, setItem: (k: string, v: string) => { mem.set(k, v); }, removeItem: (k: string) => { mem.delete(k); } });
  });

  it('sizing op een aandelenspecificatie geeft aandelen: risico / stopafstand', async () => {
    const r = await metaApiInstrumentSpecFor(CFG, 'TSLA');
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    const sized = sizeLotsForRisk({ riskBudget: 50, entry: 364.18, stop: 358.32, spec: toInstrumentSpec(r.spec, 'USD') });
    expect(sized.lots).toBe(8);
    expect(sized.riskAtStop).toBeCloseTo(46.88, 2);
    expect(alpacaInstrumentSpec('TSLA').volumeStep).toBe(1);
  });

  it('een Alpaca-account voert alleen zijn eigen aandelenlijst', async () => {
    fakeAlpaca([['GET', '/v2/assets/', { tradable: true, shortable: true, easy_to_borrow: true }]]);
    expect(await accountSupportsSymbol(CFG, 'TSLA')).toBe(true);
    expect(await accountSupportsSymbol(CFG, 'XAUUSD')).toBe(false);
    expect(await accountSupportsSymbol({ ...CFG, stockUniverse: ['PLTR'] }, 'TSLA')).toBe(false);
  });
});

describe('accounts', () => {
  const base: TradingAccount = {
    id: 'a1', label: 'Alpaca paper', token: 'secret', accountId: 'PKTEST', region: 'new-york',
    enabled: true, addedAt: '2026-12-01T00:00:00Z', provider: 'alpaca', stockUniverse: ['TSLA'],
  };

  it('de provider valt er nergens af onderweg naar de brokerlaag', () => {
    expect(accountConfig(base)).toMatchObject({ provider: 'alpaca', paper: true, stockUniverse: ['TSLA'] });
    expect(selectTradeable([base])[0]).toMatchObject({ provider: 'alpaca', paper: true });
    expect(accountConfig({ ...base, paper: false })).toMatchObject({ paper: false });
  });

  it('een MetaAPI-account blijft precies wat het was', () => {
    const mt5: TradingAccount = { id: 'm', label: 'MT5', token: 't', accountId: 'm1', region: 'london', enabled: true, addedAt: 'x' };
    expect(accountConfig(mt5)).toEqual({ token: 't', accountId: 'm1', region: 'london', enabled: true, updatedAt: 'x' });
  });

  it('aandelen van Alpaca blijven van MT5-accounts af, FX en goud niet', () => {
    const inRegistry = (s: string) => ['XAUUSD', 'EURUSD'].includes(s);
    const accounts = [{ provider: 'alpaca', stockUniverse: ['TSLA', 'XAUUSD'] }, {}];
    expect(ownedByAlpaca('TSLA', accounts, inRegistry)).toBe(true);
    expect(ownedByAlpaca('XAUUSD', accounts, inRegistry)).toBe(false);
    expect(ownedByAlpaca('AAPL', accounts, inRegistry)).toBe(false);
    expect(ownedByAlpaca('TSLA', [{}], inRegistry)).toBe(false);
  });
});
