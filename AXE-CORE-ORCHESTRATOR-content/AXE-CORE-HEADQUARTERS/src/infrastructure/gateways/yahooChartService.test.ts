import { describe, it, expect, afterEach } from 'vitest';
import { yahooSymbol, parseYahooChart, groupBars, yahooCandles, __setYahooFetch } from './yahooChartService';

const T0 = Date.parse('2026-12-01T00:00:00Z') / 1000;
const fixture = {
  chart: {
    result: [{
      timestamp: [T0, T0 + 3600, T0 + 7200, T0 + 10800, T0 + 14400],
      indicators: { quote: [{
        open: [10, 11, null, 13, 14],
        high: [11, 12, 13, 14, 15],
        low: [9, 10, 11, 12, 13],
        close: [11, 12, 13, 14, 15],
        volume: [100, 200, 300, 400, 500],
      }] },
    }],
    error: null,
  },
};

afterEach(() => __setYahooFetch(null));

describe('yahooChartService', () => {
  it('vertaalt AXE-paren naar Yahoo, en gokt niet', () => {
    expect(yahooSymbol('XAUUSD')).toBe('GC=F');
    expect(yahooSymbol('EURUSD')).toBe('EURUSD=X');
    expect(yahooSymbol('BTCUSD')).toBe('BTC-USD');
    expect(yahooSymbol('NAS100')).toBe('^NDX');
    expect(yahooSymbol('AAPL')).toBe('AAPL');
    expect(yahooSymbol('BRK.B')).toBe('BRK-B');
    expect(yahooSymbol('FOOBARBAZ')).toBeNull();
  });

  it('leest de kolommen en laat gaten weg', () => {
    const c = parseYahooChart(fixture);
    expect(c).toHaveLength(4);
    expect(c[0]).toEqual({ time: '2026-12-01T00:00:00.000Z', open: 10, high: 11, low: 9, close: 11, volume: 100 });
    expect(parseYahooChart({})).toEqual([]);
  });

  it('maakt h4 uit uurbars', () => {
    const g = groupBars(parseYahooChart(fixture), 4);
    expect(g).toHaveLength(2);
    expect(g[0]).toMatchObject({ time: '2026-12-01T00:00:00.000Z', open: 10, high: 14, low: 9, close: 14, volume: 700 });
    expect(g[1]).toMatchObject({ time: '2026-12-01T04:00:00.000Z', open: 14, close: 15 });
  });

  it('haalt, en zegt waarom niet', async () => {
    let gevraagd = '';
    __setYahooFetch(async (url) => { gevraagd = url; return { ok: true, status: 200, json: async () => fixture }; });
    const r = await yahooCandles('XAUUSD', 'h1');
    expect(r.ok && r.candles.length).toBe(4);
    expect(gevraagd).toContain('/chart/GC%3DF?interval=60m');

    __setYahooFetch(async () => ({ ok: false, status: 429, json: async () => ({}) }));
    expect(await yahooCandles('EURUSD', 'h1')).toEqual({ ok: false, error: 'Yahoo HTTP 429 for EURUSD=X' });
    expect((await yahooCandles('FOOBARBAZ', 'h1')).ok).toBe(false);
    expect((await yahooCandles('EURUSD', 'h7')).ok).toBe(false);
  });
});
