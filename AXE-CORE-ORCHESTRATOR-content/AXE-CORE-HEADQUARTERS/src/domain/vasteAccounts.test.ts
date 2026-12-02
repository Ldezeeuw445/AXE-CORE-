/**
 * Elk abonnement van Luka is zichtbaar, en elk heeft een loginknop (1 dec 2026).
 *
 * Home toonde 3x Claude en 2x ChatGPT: de VPS-stoelen kwamen nooit langs, claude4
 * was "Not used" en cursor2 viel samen met cursor. Een vast account zonder eigen
 * login is nu een rode kaart die zegt waar de knop staat.
 */
import { describe, expect, it } from 'vitest';
import { accountMachines, accountVolgorde, groepeerAbonnementen, loginPad, ontbrekendeAccounts, VASTE_ACCOUNTS, type CodingSeat } from './codingSeats';
import { snelactiesVoor } from './terminalSnelacties';

const vers = () => new Date(Date.now() - 30_000).toISOString();

function rij(machine: string, seat: string, deels: Partial<CodingSeat> = {}): CodingSeat {
  return {
    id: `${machine}:${seat}`, seat_id: seat, provider: seat.replace(/\d+$/, '') as CodingSeat['provider'],
    label: seat, email: null, machine, logged_in: true, login_command: '', current_task: null,
    rate_limited: false, rate_limit_until: null, last_limit_message: null, remaining_note: '',
    shared_quota_with: [], last_seen_at: vers(), config_exists: true, ...deels,
  };
}

/** Alles ingelogd zoals de verdeling bedoelt, elk op een eigen adres. */
function allesGoed(): CodingSeat[] {
  return [
    rij('vps', 'claude', { email: 'c1@x.nl' }),
    rij('mini-van-luka-6', 'claude2', { email: 'c2@x.nl' }),
    rij('imac-3', 'claude3', { email: 'c3@x.nl' }),
    rij('vps', 'claude4', { email: 'c4@x.nl' }),
    rij('vps', 'codex', { email: 'g1@x.nl' }),
    rij('imac-3', 'codex', { email: 'g2@x.nl' }),
    rij('vps', 'cursor', { email: 'k1@x.nl' }),
    rij('mini-van-luka-6', 'cursor2', { email: 'k2@x.nl' }),
    rij('vps', 'kimi', { email: 'm@x.nl' }),
  ];
}

describe('vaste accounts', () => {
  it('heeft voor elk account een knop in het vak van zijn machine', () => {
    expect(VASTE_ACCOUNTS.map((a) => a.naam)).toEqual([
      'Claude 1', 'Claude 2', 'Claude 3', 'Claude 4', 'ChatGPT 1', 'ChatGPT 2', 'Cursor 1', 'Cursor 2', 'Kimi',
    ]);
    for (const a of VASTE_ACCOUNTS) {
      const knoppen = snelactiesVoor(a.hostId).map((x) => x.label);
      expect(knoppen, `${a.naam} → ${a.hostId}`).toContain(a.knop);
    }
    expect(loginPad(VASTE_ACCOUNTS[3])).toBe('Terminals → VPS API → Claude login 4');
  });

  it('niets rood als elk account op zijn eigen machine ingelogd is', () => {
    expect(ontbrekendeAccounts(allesGoed())).toEqual([]);
    expect(groepeerAbonnementen(allesGoed()).uitgelogd).toEqual([]);
  });

  it('een nooit ingelogde claude4 is een rode kaart met knop, niet "Not used"', () => {
    const rijen = allesGoed().filter((s) => s.seat_id !== 'claude4');
    rijen.push(rij('mini-van-luka-6', 'claude4', { logged_in: false }), rij('vps', 'claude4', { logged_in: false }));
    const { kaarten, ongebruikt, uitgelogd } = groepeerAbonnementen(rijen);
    expect(uitgelogd.map((g) => g.stoel.label)).toEqual(['Claude 4']);
    expect(uitgelogd[0].stoel.logged_in).toBe(false);
    expect(uitgelogd[0].stoel.actie).toBe('Terminals → VPS API → Claude login 4');
    expect(uitgelogd[0].nietGebruikt).toBe(false);
    expect(ongebruikt.some((g) => g.seatIds.includes('claude4'))).toBe(false);
    expect(kaarten.some((g) => g.seatIds.includes('claude4'))).toBe(false);
  });

  it('een vast account zonder enige rij (machine meldt niets) is ook rood', () => {
    const rijen = allesGoed().filter((s) => s.seat_id !== 'kimi');
    expect(groepeerAbonnementen(rijen).uitgelogd.map((g) => g.stoel.label)).toEqual(['Kimi']);
  });

  it('cursor2 op hetzelfde account als Cursor 1 is rood: geen eigen quotum', () => {
    const rijen = allesGoed().map((s) => (s.seat_id === 'cursor2' ? { ...s, email: 'k1@x.nl' } : s));
    const uit = ontbrekendeAccounts(rijen);
    expect(uit.map((u) => u.account.naam)).toEqual(['Cursor 2']);
    expect(uit[0].reden).toMatch(/same account as Cursor 1/);
  });

  it('Codex op de Mac mini telt niet voor ChatGPT 1 als de VPS zelf meldt', () => {
    const rijen = allesGoed().map((s) => (s.id === 'vps:codex' ? { ...s, logged_in: false } : s));
    rijen.push(rij('mini-van-luka-6', 'codex', { email: 'g9@x.nl' }));
    expect(ontbrekendeAccounts(rijen).map((u) => u.account.naam)).toEqual(['ChatGPT 1']);
  });

  it('meldt de VPS niets (oude backend), dan telt dezelfde stoel op een Mac', () => {
    const rijen = allesGoed().filter((s) => s.machine !== 'vps');
    rijen.push(rij('mini-van-luka-6', 'claude', { email: 'c1@x.nl' }));
    const namen = ontbrekendeAccounts(rijen).map((u) => u.account.naam);
    expect(namen).not.toContain('Claude 1');
    expect(namen).toEqual(['Claude 4', 'ChatGPT 1', 'Cursor 1', 'Kimi']);
  });

  it('een verlopen login met e-mail staat één keer rood, niet ook als accountkaart', () => {
    const rijen = allesGoed().map((s) => (s.id === 'vps:claude' ? { ...s, logged_in: false } : s));
    const { kaarten, uitgelogd } = groepeerAbonnementen(rijen);
    expect(uitgelogd.map((g) => g.stoel.label)).toEqual(['Claude 1']);
    expect(kaarten.some((g) => g.email === 'c1@x.nl')).toBe(false);
  });
});

describe('Strato-vak', () => {
  it('heeft voor elke DAX-computer een loginknop, ook companion en axon (1 dec)', async () => {
    const { DAX_APP_EIGENAAR } = await import('./agents/daxOverzicht');
    const { DAX_BOTS } = await import('./terminalSnelacties');
    const computers = Object.keys(DAX_APP_EIGENAAR).map((c) => c.replace(/^dax-|-01$/g, '')).sort();
    expect([...DAX_BOTS].sort()).toEqual(computers);
    const labels = snelactiesVoor('vps-hetzner').map((a) => a.label);
    for (const b of ['companion', 'axon']) {
      for (const cli of ['Claude', 'Codex', 'Kimi']) expect(labels).toContain(`${b} · ${cli}`);
    }
  });
});

describe('Accounts-overzicht (Luka 2 dec: waar staat hij, werkt hij, welke mail)', () => {
  it('elke kaart heet naar zijn account en staat op een vaste plek, ook als hij rood is', () => {
    const rijen = allesGoed().map((s) => (s.id === 'vps:claude4' ? { ...s, logged_in: false, email: null } : s));
    rijen.push(rij('mini-van-luka-6', 'kilo', { provider: 'kilo', logged_in: null }));
    const lijst = accountVolgorde(groepeerAbonnementen(rijen));
    expect(lijst.map((g) => g.vast?.naam ?? g.stoel.id)).toEqual([
      'Claude 1', 'Claude 2', 'Claude 3', 'Claude 4', 'ChatGPT 1', 'ChatGPT 2', 'Cursor 1', 'Cursor 2', 'Kimi', 'kilo',
    ]);
    expect(lijst[3].loginOp?.naam).toBe('Claude 4');
    expect(lijst[0].email).toBe('c1@x.nl');
  });

  it('toont per machine of het account er ingelogd is', () => {
    const rijen = [
      rij('vps', 'claude', { email: 'c1@x.nl' }),
      rij('mini-van-luka-6', 'claude', { email: 'c1@x.nl', logged_in: false }),
      rij('imac-3', 'claude', { email: 'c1@x.nl', last_seen_at: '2026-01-01T00:00:00Z' }),
    ];
    const g = accountVolgorde(groepeerAbonnementen(rijen)).find((x) => x.vast?.naam === 'Claude 1')!;
    expect(accountMachines(g).map((m) => `${m.machine}:${m.tekst}`)).toEqual([
      'VPS:signed in', 'Mac mini:signed out', 'iMac:offline',
    ]);
  });

  it('een vast account zonder rijen noemt toch zijn thuismachine', () => {
    const g = groepeerAbonnementen(allesGoed().filter((s) => s.seat_id !== 'kimi')).uitgelogd[0];
    expect(accountMachines(g)).toEqual([{ machine: 'VPS', tekst: 'not signed in', toon: 'bad' }]);
  });
});
