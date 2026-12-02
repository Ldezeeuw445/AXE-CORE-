import { describe, it, expect } from 'vitest';
import { Cusum, RollingZ, referenceStats, scanDrift, withLiveGap } from './drift';

describe('drift monitors', () => {
  it('CUSUM latcht op een daling van het gemiddelde, niet op ruis rondom nul', () => {
    const quiet = new Cusum(0, 1);
    for (const x of [0.1, -0.1, 0.05, -0.05, 0.2]) expect(quiet.update(x)).toBe(false);
    const drop = new Cusum(1, 1, 0.25, 3);
    let latched = false;
    for (let i = 0; i < 20; i++) latched = drop.update(-1);
    expect(latched).toBe(true);
    expect(drop.alarmAt).toBeGreaterThan(0);
  });

  it('rolling-z latcht als het recente venster ver onder de referentie zit', () => {
    const z = new RollingZ(1, 0.5, 8, 2);
    for (let i = 0; i < 8; i++) z.update(-1);
    expect(z.alarmAt).not.toBeNull();
  });

  it('scanDrift + live-vs-backtest vlag blijven verzoeken, geen orders', () => {
    const ref = referenceStats([1, 1.1, 0.9, 1.2, 0.8]);
    const alarms = scanDrift([-2, -2, -2, -2, -2, -2, -2, -2, -2, -2, -2, -2], ref);
    const all = withLiveGap(alarms, { flagged: true, note: 'live expectancy far below backtest', liveTrades: 12 });
    expect(all.some(a => a.kind === 'live-vs-backtest')).toBe(true);
    expect(all.every(a => typeof a.detail === 'string')).toBe(true);
  });
});
