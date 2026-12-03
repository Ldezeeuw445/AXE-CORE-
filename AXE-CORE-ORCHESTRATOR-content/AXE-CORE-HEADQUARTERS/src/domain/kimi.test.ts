/**
 * Kimi (Moonshot AI) overal in AXE Core, 1 dec 2026: terminalknoppen, stoel,
 * quota-regel, provider, en dat de chat hem niet kiest (geen alleen-lezen stand).
 */
import { describe, expect, it } from 'vitest';
import { snelactiesVoor } from '@/domain/terminalSnelacties';
import { accountSleutel, groepeerAbonnementen, type CodingSeat } from '@/domain/codingSeats';
import { ABONNEMENT_MOTOREN, ALLE_MOTOREN } from '@/domain/abonnementChat';
import { MOTOR_LABEL } from '@/domain/agentMotoren';
import { MODEL_SUGGESTIES, MODEL_VLAG } from '@/domain/motorModellen';
import { limietRegels } from '@/domain/homeCommandCenter';
import { PROVIDERS } from '@/domain/providers';
import { PROVIDER_KEY_CATALOGUE } from '@/domain/providerCatalogue';

describe('Kimi in de terminal', () => {
  it('de VPS heeft Install Kimi en Kimi login', () => {
    const vps = snelactiesVoor('vps-api');
    expect(vps.find((a) => a.label === 'Kimi login')?.cmd).toBe('kimi login');
    expect(vps.find((a) => a.label === 'Install Kimi')?.cmd).toContain('@moonshot-ai/kimi-code');
  });

  it('elke DAX-bot op Strato kan Kimi inloggen, en de logincheck noemt kimi', () => {
    const strato = snelactiesVoor('vps-hetzner');
    const knoppen = strato.filter((a) => a.label.endsWith('· Kimi'));
    expect(knoppen.length).toBeGreaterThan(0);
    for (const k of knoppen) expect(k.cmd).toMatch(/^docker exec -it dax-[a-z]+-01 kimi login$/);
    expect(strato.find((a) => a.label === 'DAX-logins')?.cmd).toContain('kimi:');
  });
});

describe('Kimi als stoel', () => {
  const stoel: CodingSeat = {
    id: 'vps:kimi', seat_id: 'kimi', provider: 'kimi', label: 'kimi', email: null, machine: 'vps',
    logged_in: true, login_command: 'kimi login', current_task: null, rate_limited: false,
    rate_limit_until: null, last_limit_message: null, remaining_note: '', shared_quota_with: [],
    last_seen_at: new Date().toISOString(),
  };

  it('is een eigen provider, niet "claude"', () => {
    expect(accountSleutel({ ...stoel, provider: undefined as unknown as CodingSeat['provider'], email: 'a@b.nl' })).toBe('kimi:a@b.nl');
  });

  it('krijgt een eigen kaart', () => {
    const { kaarten } = groepeerAbonnementen([stoel]);
    expect(kaarten.map((k) => k.provider)).toEqual(['kimi']);
  });

  it('heeft een label, een modelvlag en een suggestie', () => {
    expect(ALLE_MOTOREN).toContain('kimi');
    expect(MOTOR_LABEL.kimi).toMatch(/Kimi/);
    expect(MODEL_VLAG.kimi).toBe('-m');
    expect(MODEL_SUGGESTIES.kimi.length).toBeGreaterThan(0);
  });

  it('de chat kiest hem niet: kimi -p kent geen alleen-lezen stand', () => {
    expect(ABONNEMENT_MOTOREN).not.toContain('kimi');
  });
});

describe('Kimi in AI limits', () => {
  it('toont sessie en week als Kimi ze geeft', () => {
    const regels = limietRegels([{ motor: 'kimi', label: 'Kimi Code', status: 'ok', sessie: { procent: 88, reset: null }, week: { procent: 29, reset: null } }], []);
    expect(regels[0]).toMatchObject({ id: 'kimi', pct: 88 });
  });

  it('zegt eerlijk "not measured" als er geen cijfers zijn', () => {
    const regels = limietRegels([{ motor: 'kimi', label: 'Kimi Code', status: 'ok' }], []);
    expect(regels).toEqual([expect.objectContaining({ id: 'kimi', pct: null, regel: 'not measured' })]);
  });
});

describe('Kimi als provider', () => {
  it('Moonshot staat in de catalogus, OpenAI-compatibel', () => {
    const p = PROVIDERS.find((x) => x.id === 'moonshot');
    expect(p).toMatchObject({ format: 'openai', needsKey: true, baseUrl: 'https://api.moonshot.ai' });
    expect(PROVIDER_KEY_CATALOGUE.find((x) => x.id === 'moonshot')?.needsKey).toBe(true);
  });
});

describe('Cursor account 2 zonder sleutel', () => {
  it('de iMac heeft een gewone CLI-login voor Cursor 2', () => {
    const k = snelactiesVoor('imac').find((a) => a.label === 'Cursor login 2');
    expect(k?.cmd).toContain('cursor-agent login');
    expect(k?.cmd).not.toMatch(/API_KEY|sleutel/);
  });
});
