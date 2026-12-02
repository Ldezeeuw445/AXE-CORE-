import { describe, it, expect } from 'vitest';
import {
  ALPACA_BLOCKER, DEFAULT_TARGET, classifyAccount, paperVenueBlocker,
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

  it('faked Alpaca niet: venue bestaat, gateway niet', () => {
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
