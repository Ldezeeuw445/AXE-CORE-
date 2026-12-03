import { describe, it, expect } from 'vitest';
import {
  ALPACA_BLOCKER, ALPACA_LIVE_BLOCKER, DEFAULT_TARGET, classifyAccount, paperVenueBlocker,
  alpacaVenue, internalPaperVenue, candidateToTarget, targetKey,
} from './venue';

describe('algo loop venue seam', () => {
  it('laat intern paper en demo MT5 toe, weigert live/Upcomers/unknown', () => {
    expect(internalPaperVenue().allowed).toBe(true);
    expect(classifyAccount({ id: 'd1', label: 'MT5 DEMO 500K', environment: 'demo' }).allowed).toBe(true);
    expect(classifyAccount({ id: 'u1', label: 'Upcomers 50k', environment: 'live' }).allowed).toBe(false);
    expect(classifyAccount({ id: 'u2', label: 'Upcomers 100k', environment: 'demo' }).allowed).toBe(false);
    expect(classifyAccount({ id: 'x', label: 'Mystery', environment: null }).allowed).toBe(false);
  });

  it('laat een Alpaca paper-account toe, weigert Alpaca live', () => {
    const p = classifyAccount({ id: 'a1', label: 'Alpaca paper', provider: 'alpaca', paper: true, stockUniverse: ['SPY', 'AAPL'] });
    expect(p.venueKind).toBe('alpaca-paper');
    expect(p.allowed).toBe(true);
    expect(p.environment).toBe('paper');
    expect(p.symbols).toEqual(['SPY', 'AAPL']);
    const t = candidateToTarget(p, { symbol: 'SPY', timeframe: 'h1', strategy: 'mean-reversion' });
    expect(paperVenueBlocker(t)).toBeNull();
    expect(targetKey(t)).toBe('a1|SPY|h1');

    const ontbreekt = classifyAccount({ id: 'a0', label: 'Alpaca', provider: 'alpaca' });
    expect(ontbreekt.allowed).toBe(true);

    const live = classifyAccount({ id: 'a2', label: 'Alpaca live', provider: 'alpaca', paper: false });
    expect(live.allowed).toBe(false);
    expect(live.reason).toBe(ALPACA_LIVE_BLOCKER);
    expect(paperVenueBlocker(candidateToTarget(live, { symbol: 'SPY', timeframe: 'h1', strategy: 'x' }))).toBe(ALPACA_LIVE_BLOCKER);
    // Ook als iemand de target met de hand op paper zet: Upcomers blijft dicht.
    expect(paperVenueBlocker({ ...candidateToTarget(p, { symbol: 'SPY', timeframe: 'h1', strategy: 'x' }), label: 'Upcomers via Alpaca' })).toBe(ALPACA_LIVE_BLOCKER);
  });

  it('zonder Alpaca-account: geblokkeerde plek met uitleg', () => {
    const a = alpacaVenue();
    expect(a.allowed).toBe(false);
    expect(a.reason).toBe(ALPACA_BLOCKER);
    expect(paperVenueBlocker(candidateToTarget(a, {
      symbol: 'XAUUSD', timeframe: 'h1', strategy: 'mean-reversion',
    }))).toBe(ALPACA_BLOCKER);
  });

  it('weigerd een live-target ook als iemand bars zou injecteren', () => {
    const live = candidateToTarget(
      classifyAccount({ id: 'live', label: 'Funded', environment: 'live' }),
      { symbol: 'EURUSD', timeframe: 'h1', strategy: 'trend-follow' },
    );
    expect(paperVenueBlocker(live)).toMatch(/live\/funded/);
    expect(paperVenueBlocker(DEFAULT_TARGET)).toBeNull();
    expect(targetKey(DEFAULT_TARGET)).toBe('internal-paper|XAUUSD|h1');
  });
});
