import { describe, expect, it } from 'vitest';
import { ochtendBrief } from './ochtendBrief';

const LEEG = {
  agenda: [], verschuldigd: [], wacht: 0, wachtTitels: [], concepten: [],
  positiesDemo: [], dienstenDown: [], toestellenOffline: [], vpsWeg: false,
};

describe('ochtendbrief', () => {
  it('leeg is leeg, geen mock', () => {
    expect(ochtendBrief(LEEG)).toBeNull();
    expect(ochtendBrief({ ...LEEG, concepten: null })).toBeNull();
  });

  it('zet echte bronnen op één brief; demo-posities, geen live handel', () => {
    const b = ochtendBrief({
      ...LEEG,
      agenda: [{ tijd: '09:30', titel: 'Call' }],
      verschuldigd: ['Inbound from Chanda'],
      wacht: 2,
      wachtTitels: ['Copper draft'],
      concepten: ['Term sheet'],
      positiesDemo: ['EURUSD long · Demo 1'],
      vpsWeg: true,
    });
    expect(b?.titel).toBe('Morning brief');
    expect(b?.regels.map((r) => r.id)).toEqual(['storing', 'agenda', 'verschuldigd', 'wacht', 'northsea', 'posities']);
    expect(b?.regels.find((r) => r.id === 'posities')?.regel).toMatch(/Demo/);
  });
});
