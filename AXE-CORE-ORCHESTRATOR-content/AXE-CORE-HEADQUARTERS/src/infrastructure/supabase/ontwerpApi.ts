/**
 * Ontwerpmodus voor de lokale AXE-API: verzonnen antwoorden voor de paden die
 * Settings → Accounts leest. Zonder dit toont die pagina in `?ontwerp=1` alleen
 * "No heartbeat", en kan niemand het abonnementen-overzicht zien zonder in te loggen.
 *
 * Alleen bereikbaar via een dynamische import achter `import.meta.env.DEV`
 * (axeCoreApiService.call); zie ontwerpModus.ts voor waarom dat genoeg is en hoe
 * je het meet. Adressen zijn @example.com: niets hiervan is een echt account.
 */

const nu = () => new Date().toISOString();
const over = (uren: number) => new Date(Date.now() + uren * 3_600_000).toISOString();

function stoelen() {
  const rij = (seat_id: string, provider: string, machine: string, email: string | null, extra: Record<string, unknown> = {}) => ({
    seat_id, provider, machine, email,
    logged_in: email != null,
    login_command: `${provider} login`,
    current_task: null,
    rate_limited: false,
    rate_limit_until: null,
    last_limit_message: null,
    last_seen_at: nu(),
    config_exists: true,
    runs_7d: 0,
    ...extra,
  });
  return [
    rij('claude', 'claude', 'mac-mini', 'werk@example.com', { runs_7d: 41, current_task: 'NorthSea: lead-lijst opschonen' }),
    rij('claude', 'claude', 'vps', 'werk@example.com', { runs_7d: 12 }),
    rij('claude2', 'claude', 'mac-mini', 'prive@example.com', { runs_7d: 18 }),
    rij('claude3', 'claude', 'mac-mini', null, { logged_in: false }),
    rij('codex', 'codex', 'mac-mini', 'werk@example.com', { runs_7d: 27 }),
    rij('codex2', 'codex', 'vps', 'prive@example.com', { runs_7d: 4, rate_limited: true, rate_limit_until: over(2), last_limit_message: 'usage limit reached, try again at 5 PM' }),
    rij('cursor', 'cursor', 'mac-mini', 'werk@example.com', { runs_7d: 6 }),
    rij('kimi', 'kimi', 'mac-mini', null, {
      logged_in: true,
      rate_limited: true,
      last_limit_message: 'Logged in, but this Kimi account has no Kimi Code plan (kimi.com/code). Every run returns 403.',
    }),
    rij('opencode', 'opencode', 'mac-mini', null, { logged_in: null }),
  ];
}

function verbruik() {
  const v = (procent: number, uren: number) => ({ procent, reset: over(uren) });
  return {
    accounts: [
      { motor: 'claude', label: 'Claude', account: 'werk@example.com', status: 'ok', plan: 'Max', sessie: v(34, 3), week: v(61, 70) },
      { motor: 'claude2', label: 'Claude 2', account: 'prive@example.com', status: 'ok', plan: 'Pro', sessie: v(8, 4), week: v(22, 100) },
      { motor: 'claude3', label: 'Claude 3', account: null, status: 'not_logged_in', reden: 'Not signed in.' },
      { motor: 'codex', label: 'Codex', account: 'werk@example.com', status: 'ok', plan: 'Plus', sessie: v(12, 2), week: v(40, 90) },
      { motor: 'codex2', label: 'Codex 2', account: 'prive@example.com', status: 'ok', plan: 'Plus', sessie: v(100, 2), week: v(77, 30), limiet_bereikt: true },
      { motor: 'kimi', label: 'Kimi Code', account: null, status: 'blocked', reden: 'Logged in, but this Kimi account has no Kimi Code plan (kimi.com/code). Every run returns 403.' },
    ],
  };
}

/** Een verzonnen antwoord voor dit pad, of undefined: dan gaat de aanroep gewoon door. */
export function ontwerpApi(method: string, path: string): unknown {
  if (method !== 'GET') return undefined;
  const p = path.split('?')[0];
  if (p === '/coding-seats') return { seats: stoelen() };
  if (p === '/claude/subscriptions/usage') return verbruik();
  if (p === '/claude/repos') return { repos: {}, permission_modes: [], usage: {} };
  return undefined;
}
