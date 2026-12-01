import { describe, expect, it } from 'vitest';
import { classificeer, proefAlles, samengevoegdeEnv, sleutelLijst, PROVIDERS } from './proef';

const GEHEIM = 'geheim-abcdef-1234567890';

describe('classificeer: http-codes', () => {
  it('401 is geweigerd', () => expect(classificeer(401, '{"error":"Invalid API key."}')).toBe('refused'));
  it('429 is limiet', () => expect(classificeer(429, 'Too Many Requests')).toBe('rate_limited'));
  it('403 met plan-tekst is plan (FMP gratis, Polygon not entitled)', () => {
    expect(classificeer(403, '{"Error Message":"Exclusive Endpoint : This endpoint is not available under your current subscription"}')).toBe('plan');
    expect(classificeer(403, '{"status":"NOT_AUTHORIZED","message":"You are not entitled to this data. Please upgrade your plan"}')).toBe('plan');
  });
  it('kale 403 is geweigerd', () => expect(classificeer(403, '{"error":"Forbidden"}')).toBe('refused'));
  it('400 met api_key als reden is geweigerd (FRED)', () => {
    expect(classificeer(400, '{"error_code":400,"error_message":"Bad Request.  The value for variable api_key is not registered."}')).toBe('refused');
  });
  it('400 zonder sleutelreden is geen sleutelprobleem', () => {
    expect(classificeer(400, '{"error_message":"Bad Request. Variable series_id is not set."}')).toBe('unreachable');
  });
  it('5xx is onbereikbaar', () => expect(classificeer(502, '<html>bad gateway</html>')).toBe('unreachable'));
});

describe('classificeer: foutcodes in een 200-body', () => {
  it('Twelve Data {"code":401} is geweigerd', () => {
    expect(classificeer(200, '{"code":401,"message":"**apikey** parameter is incorrect or not specified.","status":"error"}')).toBe('refused');
  });
  it('Twelve Data {"code":429} is limiet', () => {
    expect(classificeer(200, '{"code":429,"message":"You have run out of API credits for the current minute.","status":"error"}')).toBe('rate_limited');
  });
  it('Twelve Data {"code":403} met plan is plan', () => {
    expect(classificeer(200, '{"code":403,"message":"This endpoint is available exclusively with pro plan. Consider upgrading","status":"error"}')).toBe('plan');
  });
  it('FMP 200 + Error Message ongeldige sleutel is geweigerd', () => {
    expect(classificeer(200, '{"Error Message":"Invalid API KEY. Feel free to create a Free API Key"}')).toBe('refused');
  });
  it('FMP 200 + Limit Reach is limiet', () => {
    expect(classificeer(200, '{"Error Message":"Limit Reach . Please upgrade your plan or visit our documentation"}')).toBe('rate_limited');
  });
  it('NewsData status error + Unauthorized is geweigerd', () => {
    expect(classificeer(200, '{"status":"error","results":{"message":"API key is invalid","code":"Unauthorized"}}')).toBe('refused');
  });
  it('een gewone 200 werkt', () => {
    expect(classificeer(200, '{"timestamp":"2026-12-01 10:00:00","current_usage":3,"plan_limit":8}')).toBe('works');
    expect(classificeer(200, '[{"symbol":"AAPL","price":231.2}]')).toBe('works');
    expect(classificeer(200, '{"status":"OK","results":[{"c":1}]}')).toBe('works');
  });
});

describe('sleutelnamen zoals engine-proxy', () => {
  it('lijst, genummerd en enkel; ontdubbeld op waarde', () => {
    const env = { FMP_API_KEYS: 'a, b', FMP_API_KEY_2: 'c', FMP_API_KEY_1: 'b', FMP_API_KEY: 'd' };
    const namen = sleutelLijst(env, { listName: 'FMP_API_KEYS', singleName: 'FMP_API_KEY', numberedPrefix: 'FMP_API_KEY_' }).map((g) => g.name);
    expect(namen).toEqual(['FMP_API_KEYS#1', 'FMP_API_KEYS#2', 'FMP_API_KEY_2', 'FMP_API_KEY']);
  });
  it('X_KEY alleen als X_API_KEY leeg is; Massive vóór Polygon', () => {
    const fmp = PROVIDERS.find((p) => p.id === 'fmp')!;
    expect(fmp.sleutels({ FMP_KEY: 'x' }).map((g) => g.name)).toEqual(['FMP_KEY']);
    expect(fmp.sleutels({ FMP_KEY: 'x', FMP_API_KEY: 'y' }).map((g) => g.name)).toEqual(['FMP_API_KEY']);
    const poly = PROVIDERS.find((p) => p.id === 'polygon')!;
    expect(poly.sleutels({ POLYGON_API_KEY: 'p', MASSIVE_API_KEY: 'm' }).map((g) => g.name)).toEqual(['MASSIVE_API_KEY', 'POLYGON_API_KEY']);
  });
  it('JSON-blob vult een leeg geheim en zegt dat', () => {
    const { env, via } = samengevoegdeEnv({ EDGE_PROVIDER_KEYS_JSON: '{"FRED_API_KEY":"f","FMP_API_KEY":"z"}', FMP_API_KEY: 'eigen' });
    expect(env.FRED_API_KEY).toBe('f');
    expect(env.FMP_API_KEY).toBe('eigen');
    expect(via).toEqual({ FRED_API_KEY: 'EDGE_PROVIDER_KEYS_JSON' });
  });
});

describe('proefAlles lekt niets', () => {
  it('geen waarde, URL of responstekst in de uitslag; fetch-fout is unreachable', async () => {
    const env = { TWELVEDATA_API_KEY: GEHEIM, FRED_API_KEY: `${GEHEIM}-fred` };
    const uit = await proefAlles(env, async (url) => {
      if (url.includes('stlouisfed')) throw new Error(`connect failed ${url}`);
      return { status: 200, text: async () => `{"code":401,"message":"bad key ${GEHEIM}","status":"error"}` };
    });
    const tekst = JSON.stringify(uit);
    expect(tekst).not.toContain(GEHEIM);
    expect(tekst).not.toContain('https://');
    expect(uit).toEqual(expect.arrayContaining([
      { name: 'TWELVEDATA_API_KEY', provider: 'twelvedata', status: 'refused', http: 200 },
      { name: 'FRED_API_KEY', provider: 'fred', status: 'unreachable', http: null },
    ]));
  });
});
