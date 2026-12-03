import { describe, expect, it } from 'vitest';
import { APP_PEEK_MAX, appPeeks } from './notchPeeks';

/** App open/dicht-peeks (BOUWLIJST notch, 3 dec). */
describe('appPeeks', () => {
  it('eerste meting zegt niets: bij opstarten is alles "nieuw"', () => {
    expect(appPeeks(null, ['Safari', 'Mail'])).toEqual([]);
  });

  it('een app die erbij komt wordt "Opened", een die weggaat "Closed"', () => {
    const p = appPeeks(['Safari', 'Mail'], ['Safari', 'Xcode'], 1);
    expect(p.map((x) => `${x.titel} ${x.tekst}`)).toEqual(['Opened Xcode', 'Closed Mail']);
    expect(p.every((x) => x.soort === 'app' && x.tab === 'home')).toBe(true);
  });

  it('niets veranderd: geen peek', () => {
    expect(appPeeks(['Safari'], ['Safari'])).toEqual([]);
  });

  it('AXE zelf en Finder tellen niet', () => {
    expect(appPeeks(['Safari'], ['Safari', 'AXE CORE', 'Finder'])).toEqual([]);
  });

  it('een golf (inloggen, alles stoppen) is geen nieuws', () => {
    const veel = Array.from({ length: APP_PEEK_MAX + 1 }, (_, i) => `App ${i}`);
    expect(appPeeks([], veel)).toEqual([]);
    expect(appPeeks(veel, [])).toEqual([]);
  });

  it('opnieuw openen geeft een nieuwe id, dus de rij slikt hem niet in', () => {
    const a = appPeeks([], ['Zoom'], 1)[0];
    const b = appPeeks([], ['Zoom'], 2)[0];
    expect(a.id).not.toBe(b.id);
  });
});
