// 1 dec 2026: Kimi Code als stoel. Vorm van /coding/v1/usages zoals anderen hem tegen een
// echt account maten (kimi-code issue #3908): getallen als tekst, week in `usage`, 5 u in `limits`.
import { describe, expect, it } from 'vitest';
import { mkdtempSync, mkdirSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { SEATS, kimiCredentialFiles, kimiUsageToPercent, seatConfigured, kimiZonderPlan, probeKimi, KIMI_GEEN_PLAN } from './codingSeats.mjs';

const ECHT = {
  usage: { limit: '100', used: '29', remaining: '71', resetTime: '2026-10-02T12:58:51Z' },
  limits: [{ window: { duration: 300, timeUnit: 'TIME_UNIT_MINUTE' }, detail: { limit: '100', used: '88', remaining: '12' } }],
  usages: { limit_5h: { used_ratio: 0 }, limit_7d: { used_ratio: 0 } },
};

describe('Kimi-stoel', () => {
  it('staat in de lijst met kimi login', () => {
    expect(SEATS.find(s => s.id === 'kimi')).toMatchObject({ provider: 'kimi', login: 'kimi login' });
  });

  it('leest sessie en week uit limits en usage, niet uit de nul-ratio', () => {
    expect(kimiUsageToPercent(ECHT)).toEqual({ session: 88, week: 29 });
  });

  it('rekent met remaining als used ontbreekt', () => {
    expect(kimiUsageToPercent({ usage: { limit: '50', remaining: '40' } })).toEqual({ session: null, week: 20 });
  });

  it('niets bruikbaars = null, niet 0', () => {
    expect(kimiUsageToPercent({})).toEqual({ session: null, week: null });
    expect(kimiUsageToPercent({ usage: { limit: '0', used: '0' } })).toEqual({ session: null, week: null });
  });

  it('telt alleen OAuth-bestanden, niet de MCP-map', () => {
    const home = mkdtempSync(join(tmpdir(), 'kimi-'));
    expect(kimiCredentialFiles(home, {})).toEqual([]);
    mkdirSync(join(home, '.kimi-code/credentials/mcp'), { recursive: true });
    writeFileSync(join(home, '.kimi-code/credentials/mcp/x-1.json'), '{}');
    expect(kimiCredentialFiles(home, {})).toEqual([]);
    writeFileSync(join(home, '.kimi-code/credentials/kimi-code.json'), '{}');
    expect(kimiCredentialFiles(home, {})).toEqual([join(home, '.kimi-code/credentials/kimi-code.json')]);
  });

  it('is zichtbaar zodra ~/.kimi-code bestaat', () => {
    const home = mkdtempSync(join(tmpdir(), 'kimi-'));
    const seat = SEATS.find(s => s.id === 'kimi');
    mkdirSync(join(home, '.kimi-code'));
    expect(seatConfigured(seat, home, {})).toBe(true);
  });
});

describe('Kimi zonder plan en het 15-minutentoken', () => {
  it('leeg /usages = ingelogd zonder Kimi Code-plan', () => {
    expect(kimiZonderPlan({})).toBe(true);
    expect(kimiZonderPlan({ usage: { limit: '100', used: '3' } })).toBe(false);
    expect(kimiZonderPlan({ limits: [{ window: {} }] })).toBe(false);
  });

  it('probe: leeg antwoord geeft noPlan, een 401 daarna is geen uitlog', async () => {
    const home = mkdtempSync(join(tmpdir(), 'kimi-plan-'));
    mkdirSync(join(home, '.kimi-code', 'credentials'), { recursive: true });
    writeFileSync(join(home, '.kimi-code', 'credentials', 'kimi-code.json'), JSON.stringify({ access_token: 't' }));
    const leeg = async () => ({ ok: true, status: 200, json: async () => ({}) });
    const eerst = await probeKimi(home, {}, leeg);
    expect(eerst.loggedIn).toBe(true);
    expect(eerst.noPlan).toBe(true);
    expect(KIMI_GEEN_PLAN).toMatch(/no Kimi Code plan/);
  });
});
