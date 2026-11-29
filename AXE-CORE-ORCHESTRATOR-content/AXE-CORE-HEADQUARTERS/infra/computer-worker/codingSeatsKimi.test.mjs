import { describe, expect, it } from 'vitest';
import { mkdtempSync, mkdirSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { KIMI_GEEN_PLAN, kimiBaseUrl, kimiQuotum, probeKimi } from './codingSeats.mjs';

function login(home, verlooptOverS) {
  const thuis = join(home, '.kimi-code');
  mkdirSync(join(thuis, 'credentials'), { recursive: true });
  writeFileSync(join(thuis, 'credentials', 'kimi-code-env-x.json'), JSON.stringify({
    access_token: 'a.eyJ1c2VyX2lkIjoidTEifQ.c', refresh_token: 'r', expires_at: Date.now() / 1000 + verlooptOverS,
  }));
  writeFileSync(join(thuis, 'config.toml'), '[providers."managed:kimi-code"]\nbase_url = "https://api.kimi.ai/coding/v1"\n');
}

describe('Kimi-stoel in de hartslag', () => {
  it('base_url uit config.toml, anders de CLI-standaard', () => {
    expect(kimiBaseUrl('default_model = "x"\n[providers."managed:kimi-code"]\nbase_url = "https://api.kimi.ai/coding/v1/"\n')).toBe('https://api.kimi.ai/coding/v1');
    expect(kimiBaseUrl('')).toBe('https://api.kimi.com/coding/v1');
  });

  it('quotum: week uit usage, sessie uit het 5-uursvenster; {} = geen quotum', () => {
    expect(kimiQuotum({ usage: { used: 40, limit: 1000 }, limits: [{ detail: { used: 30, limit: 100 }, window: { duration: 300, timeUnit: 'TIME_UNIT_MINUTE' } }] }))
      .toEqual({ used_week: 4, used_session: 30 });
    expect(kimiQuotum({})).toBeNull();
  });

  it('ingelogd zonder plan: logged_in false, met de zin die de kaart herkent', async () => {
    const home = mkdtempSync(join(tmpdir(), 'kimi-'));
    login(home, 600);
    let url = '';
    const haal = async (u, opts) => {
      url = u;
      expect(opts.headers.Authorization).toMatch(/^Bearer /);
      return { ok: true, status: 200, json: async () => ({}) };
    };
    const r = await probeKimi(home, {}, haal);
    expect(url).toBe('https://api.kimi.ai/coding/v1/usages');
    expect(r).toMatchObject({ loggedIn: false, geenPlan: true, orgId: 'u1' });
    expect(KIMI_GEEN_PLAN).toMatch(/has no kimi code plan/i);
    // Token verlopen: geen netwerk, de bewaarde meting blijft gelden.
    const r2 = await probeKimi(home, {}, async () => { throw new Error('geen netwerk verwacht'); }, Date.now() + 3600_000);
    expect(r2.geenPlan).toBe(true);
  });

  it('met plan: ingelogd en het quotum gaat mee in de rij', async () => {
    const home = mkdtempSync(join(tmpdir(), 'kimi-'));
    login(home, 600);
    const r = await probeKimi(home, {}, async () => ({ ok: true, status: 200, json: async () => ({ usage: { used: 10, limit: 100 } }) }));
    expect(r).toMatchObject({ loggedIn: true, quotum: { used_week: 10, used_session: null } });
  });

  it('geen login-bestand: niet ingelogd', async () => {
    const r = await probeKimi(mkdtempSync(join(tmpdir(), 'kimi-')), {}, async () => { throw new Error('nee'); });
    expect(r.loggedIn).toBe(false);
  });
});
