import { CompactStatusRow } from '@/presentation/components/widgets/ModelStatusWidget';
/**
 * Settings → Subscriptions: één kaart per codeer-stoel.
 *
 * Status uit core_coding_seats (vers < 5 min). Stale last-run "Login expired"
 * overschrijft een verse logged_in=true nooit — die fout is geschiedenis.
 * Ontbrekende dirs (codex3 / ~/.codex-derde) blijven weg. Eén kaart per
 * account-e-mail+provider; machines waar hij écht inlogt staan erbij.
 * Default ~/.claude uitgelogd is een kleine 'not used'-kaart.
 */
import { useEffect, useState } from 'react';
import { Link } from 'react-router';
import './settingsDashboard.css';
import { PaginaKop, geleden } from '@/presentation/components/settings/StatusKaart';
import {
  abonnementKaartStand,
  accountMachines,
  accountVolgorde,
  machineLabel,
  groepeerAbonnementen,
  kaartMelding,
  loginPad,
  metGedeeldeQuota,
  resetTekst,
  somGebruik,
  stoelSleutel,
  toonStoelEmail,
  verspildeStoelen,
  watMoetLukaDoen,
  moetAccountVerifieren,
  kimiZonderPlan,
  type AbonnementGroep,
  type CodingSeat,
} from '@/domain/codingSeats';
import { MOTOR_LABEL, HOOFD_AGENTS, AGENT_LABEL } from '@/domain/agentMotoren';
import { leesToewijzing } from '@/infrastructure/persistence/agentMotorenOpslag';
import { motorNaam } from '@/domain/motorNaam';
import { abonnementVerbruik, codingSeatsHeartbeat, claudeRepos, type AgentSubscriptionUsage } from '@/infrastructure/gateways/axeCoreApiService';
import {
  resetTekst as vensterReset,
  verbruikBalken,
  type AbonnementVerbruik,
} from '@/domain/abonnementVerbruik';

interface WorkerSeatRow {
  seat_id?: string;
  id?: string;
  provider?: string;
  machine?: string;
  host?: string;
  email?: string | null;
  org_id?: string | null;
  logged_in?: boolean | null;
  login_command?: string;
  current_task?: string | null;
  rate_limited?: boolean;
  rate_limit_until?: string | null;
  last_limit_message?: string | null;
  remaining_note?: string | null;
  last_seen_at?: string;
  config_exists?: boolean;
  actie?: string | null;
  used_session?: number | null;
  used_week?: number | null;
  runs_7d?: number | null;
}

function totMs(waarde: number | string | null | undefined): number | null {
  if (waarde == null || waarde === '') return null;
  if (typeof waarde === 'number') return waarde < 1e12 ? waarde * 1000 : waarde;
  const n = Date.parse(waarde);
  return Number.isNaN(n) ? null : n;
}

function vanWorker(row: WorkerSeatRow): CodingSeat {
  const loggedIn = typeof row.logged_in === 'boolean' ? row.logged_in : null;
  const sid = stoelSleutel({ id: row.id, seat_id: row.seat_id });
  return {
    id: sid,
    seat_id: sid,
    provider: (row.provider as CodingSeat['provider']) || 'claude',
    label: sid,
    // Restant-login in ~/.claude houdt het e-mailadres, ook als logged_in=false:
    // anders wordt het een vierde Pro-kaart in plaats van samen te vallen.
    email: row.email ?? null,
    org_id: row.org_id ?? null,
    machine: row.machine || row.host || 'unknown',
    logged_in: loggedIn,
    login_command: row.login_command || '',
    current_task: row.current_task ?? null,
    rate_limited: Boolean(row.rate_limited),
    rate_limit_until: totMs(row.rate_limit_until),
    last_limit_message: row.last_limit_message ?? null,
    remaining_note: row.remaining_note || 'CLI does not expose remaining quota.',
    shared_quota_with: [],
    last_seen_at: row.last_seen_at ?? null,
    config_exists: row.config_exists,
    actie: row.actie ?? null,
    used_session: row.used_session ?? null,
    used_week: row.used_week ?? null,
    runs_7d: row.runs_7d ?? null,
  };
}

const ACCENT: Record<string, string> = {
  claude: '#f59e0b',
  codex: '#34d399',
  cursor: '#60a5fa',
  openhands: '#fb923c',
  xai: '#1DA1F2',
  opencode: '#a78bfa',
  kilo: '#facc15',
  agy: '#60a5fa',
  kimi: '#e5e7eb',
};

// Kleur zit in letters (UI-MAATSTAF): status, machines en actie zijn gekleurde tekst, geen vlakken.
const TOON: Record<'ok' | 'bad' | 'warn' | 'info' | 'muted', string> = {
  ok: 'var(--success)', bad: 'var(--error)', warn: 'var(--warning)', info: 'var(--accent-cyan)', muted: 'var(--text-muted)',
};

export function CodingSeatsSection({ compact = false }: { compact?: boolean } = {}) {
  const [stoelen, setStoelen] = useState<CodingSeat[] | null>(null);
  const [heartbeatOk, setHeartbeatOk] = useState(false);
  const [verbruik, setVerbruik] = useState<Record<string, AbonnementVerbruik>>({});
  const [gebruik, setGebruik] = useState<Record<string, AgentSubscriptionUsage>>({});
  const [fout, setFout] = useState<string | null>(null);
  const toewijzing = leesToewijzing();

  useEffect(() => {
    let alive = true;
    const laad = () => {
      void Promise.all([
        codingSeatsHeartbeat().then((hb) => ({ ok: true as const, hb })).catch(() => ({ ok: false as const, hb: { seats: [] as WorkerSeatRow[] } })),
        abonnementVerbruik().catch(() => ({ accounts: [] as AbonnementVerbruik[] })),
        claudeRepos().catch(() => ({ usage: {} as Record<string, AgentSubscriptionUsage> })),
      ]).then(([hb, gebruikR, repos]) => {
        if (!alive) return;
        setHeartbeatOk(hb.ok);
        const rijen = Array.isArray(hb.hb.seats) ? hb.hb.seats.map((s) => vanWorker(s as WorkerSeatRow)) : [];
        setStoelen(metGedeeldeQuota(rijen.filter((s) => s.id)));
        setVerbruik(Object.fromEntries((gebruikR.accounts ?? []).map((a) => [a.motor, a])));
        setGebruik(repos.usage ?? {});
        setFout(hb.ok ? null : 'No fresh coding-seat heartbeat from the Mac mini.');
      }).catch((e: unknown) => {
        if (alive) setFout(e instanceof Error ? e.message : String(e));
      });
    };
    laad();
    const timer = window.setInterval(laad, 30_000);
    return () => { alive = false; window.clearInterval(timer); };
  }, []);

  const groepen = groepeerAbonnementen(stoelen ?? []);
  const verspild = verspildeStoelen(stoelen ?? []);
  const gebruiktDoor = (ids: string[]) => HOOFD_AGENTS.filter((a) => ids.includes(toewijzing[a])).map((a) => AGENT_LABEL[a]);

  /** Wat een kaart zegt: hetzelfde voor de grote kaart en de compacte rij. */
  const model = (groep: AbonnementGroep) => {
    const stoel = groep.stoel;
    const v = groep.seatIds.map((id) => verbruik[id]).find(Boolean);
    const g = somGebruik(groep.seatIds, gebruik);
    const gratis = ['opencode', 'kilo', 'agy'].includes(stoel.id);
    const getoond: CodingSeat = {
      ...stoel,
      email: toonStoelEmail(stoel),
      rate_limited: stoel.rate_limited || Boolean(v?.limiet_bereikt),
    };
    const kaart = abonnementKaartStand({
      stoel: getoond,
      heartbeatOk,
      verbruikStatus: v?.status,
      lastRunFout: v?.status === 'ok' || v?.status === 'idle' ? (g?.last_limit_message ?? null) : (v?.reden ?? g?.last_limit_message ?? null),
    });
    const verifieer = !groep.loginOp && moetAccountVerifieren(getoond);
    const geenPlan = kimiZonderPlan(stoel);
    const label = groep.vast?.naam
      || MOTOR_LABEL[stoel.id as keyof typeof MOTOR_LABEL]
      || ({ agy: 'Google Antigravity', kilo: 'Kilo Auto Free', opencode: 'OpenCode Free' } as Record<string, string>)[stoel.id]
      || stoel.label;
    // Zonder hartslag weten we niets: dan is een account niet "uitgelogd" maar
    // onbekend. Anders stond bij een haperende API alles rood op Needs login.
    const stand: { toon: 'ok' | 'bad' | 'warn' | 'info' | 'muted'; tekst: string } = stoelen == null
      ? { toon: 'muted', tekst: 'Checking' }
      : !heartbeatOk ? { toon: 'muted', tekst: 'No heartbeat' }
      : groep.loginOp ? { toon: 'bad', tekst: /same account/i.test(groep.reden || '') ? 'Same account' : 'Needs login' }
        : geenPlan ? { toon: 'warn', tekst: 'Needs plan' }
        : verifieer ? { toon: 'warn', tekst: 'Verify account' }
          : kaart.stand.tekst === 'Logged out' ? { toon: 'bad', tekst: 'Logged out' }
            : kaart.stand;
    // Een vast account dat "Same account" is laat het adres zien waar hij op meelift.
    const email = groep.loginOp ? (groep.rijen?.[0]?.email ?? null) : (groep.email ?? getoond.email);
    const reset = vensterReset(v?.sessie?.reset || v?.week?.reset) || resetTekst(getoond);
    const actie = !heartbeatOk ? null
      : groep.loginOp ? loginPad(groep.loginOp)
      : geenPlan ? 'Turn on a Kimi Code plan (Plus or higher) at kimi.com/code; until then Kimi gets no work.'
      : verifieer ? 'Open the provider app and confirm the account.'
        : !groep.bruikbaarOp.length ? watMoetLukaDoen(getoond) : null;
    const geschiedenis = kaartMelding(kaart.geschiedenis ?? g?.last_limit_message);
    return { stoel, v, g, gratis, label, stand, email, reset, actie, geschiedenis, verifieer };
  };

  const kaartVoor = (groep: AbonnementGroep) => {
    const m = model(groep);
    if (compact) {
      return <CompactStatusRow key={groep.key} icon="Terminal" accent={ACCENT[groep.provider]}
        label={groep.vast ? `${m.label}${m.email ? ` · ${m.email}` : ''}` : motorNaam(m.label, { account: groep.email, ingelogd: m.stoel.logged_in, moetVerifieren: m.verifieer })}
        status={m.stand.tekst === 'Online' ? 'Connected' : m.stand.tekst}
        tone={m.stand.toon === 'ok' ? 'ok' : m.stand.toon === 'bad' ? 'fail' : 'idle'} />;
    }
    const balken = verbruikBalken(m.v).slice(0, 2);
    const door = gebruiktDoor(groep.seatIds);
    const sub = [m.gratis ? 'Free CLI' : m.v?.plan ? `${m.v.plan} plan` : null, door.length ? `used by ${door.join(', ')}` : null].filter(Boolean).join(' · ');
    const nu = m.stoel.current_task
      ? { tekst: m.stoel.current_task, kleur: 'var(--accent-cyan)' }
      : m.stand.tekst === 'Needs plan' ? { tekst: 'No work: this account has no Kimi Code plan', kleur: 'var(--warning)' }
      : m.stoel.rate_limited ? { tekst: `Limit${m.reset ? ` · ${m.reset}` : ''}`, kleur: 'var(--error)' }
        : { tekst: m.stand.toon === 'ok' ? 'Idle, ready for work' : '—', kleur: 'var(--text-secondary)' };
    return (
      <article key={groep.key} className="axe-kaart axe-acc-kaart" data-toon={m.stand.toon}>
        <header className="axe-acc-kop">
          <span className="axe-acc-stip" style={{ background: ACCENT[groep.provider] || 'var(--text-secondary)' }} />
          <b>{m.label}</b>
          <span className="axe-acc-stand" style={{ color: TOON[m.stand.toon] }}>{m.stand.tekst}</span>
        </header>
        <p className="axe-acc-mail" title={m.email || undefined}>{m.email
          || (m.gratis ? 'Free, no account needed'
            : m.stoel.logged_in === true && !groep.loginOp ? 'Signed in (the CLI does not report the mail)'
              : 'No account linked yet')}</p>
        <p className="axe-acc-sub">{sub || ' '}</p>
        <dl className="axe-acc-feiten">
          <div>
            <dt>Where</dt>
            <dd className="axe-acc-machines">
              {accountMachines(groep).map((x) => (heartbeatOk ? x : { ...x, tekst: 'unknown', toon: 'muted' as const })).map((x) => (
                <span key={x.machine} style={{ color: TOON[x.toon] }}>{x.machine} <em>{x.tekst}</em></span>
              ))}
            </dd>
          </div>
          <div><dt>Now</dt><dd style={{ color: nu.kleur }} title={nu.tekst}>{nu.tekst}</dd></div>
          {[0, 1].map((i) => {
            const b = balken[i];
            return (
              <div key={i}>
                <dt>{b ? (b.label.startsWith('Week') ? 'Week' : 'Session') : i === 0 ? 'Session' : 'Week'}</dt>
                <dd className="axe-acc-balk">
                  {b ? <><i><em style={{ width: `${Math.min(100, Math.max(0, b.pct))}%`, background: b.pct >= 90 ? 'var(--error)' : b.pct >= 70 ? 'var(--warning)' : 'var(--success)' }} /></i><small>{b.waarde}</small></>
                    : <small>not measured</small>}
                </dd>
              </div>
            );
          })}
          <div>
            <dt>Runs</dt>
            <dd>{m.g ? `${m.g.runs_24h} today · ${m.g.runs_7d} this week` : `${m.stoel.runs_7d ?? 0} this week`}{m.g?.last_run_at ? ` · last ${geleden(m.g.last_run_at * 1000)}` : ''}</dd>
          </div>
        </dl>
        <footer className="axe-acc-actie">
          {groep.loginOp && m.actie ? (
            <Link
              to="/terminals"
              // Op de telefoon toont Terminals één vak; zet het vak met de knop vooraan.
              onClick={() => { try { localStorage.setItem('axe_terminal_gekozen', JSON.stringify(groep.loginOp!.hostId)); } catch { /* privémodus */ } }}
              title={groep.reden}
              style={{ color: 'var(--error)' }}
            >Log in → {m.actie}</Link>
          ) : m.actie ? (
            <span style={{ color: m.verifieer || m.stand.tekst === 'Needs plan' ? 'var(--warning)' : 'var(--error)' }} title={m.actie}>{m.actie}</span>
          ) : m.geschiedenis && !(groep.bruikbaarOp.length && /login|logged out|not logged/i.test(m.geschiedenis)) ? (
            <span style={{ color: 'var(--text-muted)' }} title={m.geschiedenis}>{m.geschiedenis}</span>
          ) : (
            <span style={{ color: 'var(--text-muted)' }}>Nothing to do</span>
          )}
        </footer>
      </article>
    );
  };

  const lijst = accountVolgorde(groepen);
  const isGratis = (x: AbonnementGroep) => !x.vast && ['opencode', 'kilo', 'agy'].includes(x.stoel.id);
  const abonnementen = lijst.filter((x) => !isGratis(x));
  const gratisLijst = lijst.filter(isGratis);
  const werkend = abonnementen.filter((x) => !x.loginOp && x.bruikbaarOp.length > 0).length;
  const nodig = lijst.filter((x) => model(x).actie).length;

  if (compact) return <>{lijst.length
    ? lijst.map(kaartVoor)
    : <CompactStatusRow label="Coding seats" status={fout ? 'Unavailable' : 'Not checked'} tone="idle" />}</>;

  return (
    <div className="axe-motoren">
      <div className="axe-acc-plaat">
        <PaginaKop
          titel="Accounts"
          uitleg="Which subscription runs on which account (mail), on which machine it is signed in, and which agents use it. Details per account in the cards below."
          pillen={stoelen == null ? [] : [
            { tekst: `${werkend} work`, toon: 'ok' },
            ...(nodig ? [{ tekst: `${nodig} need${nodig === 1 ? 's' : ''} you`, toon: 'bad' as const }] : []),
          ]}
        />
        {fout && <p className="axe-acc-fout">{fout}</p>}
        {heartbeatOk && stoelen?.length === 0 && <p className="axe-acc-leeg">No seats reported yet — the Mac mini and the VPS have not sent a heartbeat.</p>}
        {abonnementen.length > 0 && (
          <table className="axe-acc-overzicht" data-axe-seats-overzicht>
            <caption>At a glance: one line per subscription</caption>
            <thead>
              <tr><th>Subscription</th><th>Account</th><th>Signed in on</th><th>Runs</th><th>Status</th></tr>
            </thead>
            <tbody>
              {abonnementen.map((groep) => {
                const m = model(groep);
                const door = gebruiktDoor(groep.seatIds);
                const machines = accountMachines(groep).map((x) => (heartbeatOk ? x : { ...x, tekst: 'unknown', toon: 'muted' as const }));
                return (
                  <tr key={groep.key}>
                    <th scope="row">
                      <span className="axe-acc-stip" style={{ background: ACCENT[groep.provider] || 'var(--text-secondary)' }} />
                      {m.label}{m.v?.plan ? <small>{m.v.plan}</small> : null}
                    </th>
                    <td className="axe-acc-overzicht-mail" title={m.email || undefined}>
                      {m.email || <span style={{ color: 'var(--text-muted)' }}>{m.stoel.logged_in === true && !groep.loginOp ? 'signed in, mail unknown' : 'no account'}</span>}
                    </td>
                    <td>
                      {machines.map((x) => (
                        <span key={x.machine} className="axe-acc-overzicht-machine" style={{ color: TOON[x.toon] }}>
                          {x.toon === 'ok' ? '✓' : x.toon === 'bad' ? '✕' : '·'} {x.machine}
                        </span>
                      ))}
                    </td>
                    <td>{door.length ? door.join(', ') : <span style={{ color: 'var(--text-muted)' }}>shared pool</span>}</td>
                    <td style={{ color: TOON[m.stand.toon] }} title={m.actie || undefined}>{m.stand.tekst}</td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        )}
        <div className="axe-acc-raster" data-axe-seats-raster>
          {abonnementen.map(kaartVoor)}
        </div>
        {gratisLijst.length > 0 && (
          <>
            <h3 className="axe-acc-tussenkop">Free tools</h3>
            <div className="axe-acc-raster">{gratisLijst.map(kaartVoor)}</div>
          </>
        )}
        {(groepen.ongebruikt.length > 0 || verspild.length > 0) && (
          <div className="axe-acc-voet">
            {groepen.ongebruikt.length > 0 && (
              <p>Not used (empty CLI folders, nothing to do): {groepen.ongebruikt.map((x) => `${x.stoel.id} on ${[...new Set((x.rijen ?? []).map((r) => machineLabel(r.machine)))].join(' + ') || '—'}`).join(' · ')}</p>
            )}
            {verspild.map((x) => (
              <p key={x.email}>{x.email} is signed in to two CLI folders on {x.machines.join(' and ')}; they share one quota.</p>
            ))}
          </div>
        )}
      </div>
    </div>
  );
}
