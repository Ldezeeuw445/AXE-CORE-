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
import { FixKaart, PaginaKop, StatusKaart, geleden, kort } from '@/presentation/components/settings/StatusKaart';
import {
  abonnementKaartStand,
  groepeerAbonnementen,
  kaartMelding,
  loginPad,
  metGedeeldeQuota,
  resetTekst,
  somGebruik,
  stoelHeeftActie,
  stoelNietGebruikt,
  stoelSleutel,
  toonStoelEmail,
  verspildeStoelen,
  watMoetLukaDoen,
  moetAccountVerifieren,
  type AbonnementGroep,
  type CodingSeat,
} from '@/domain/codingSeats';
import { MOTOR_LABEL, HOOFD_AGENTS, AGENT_LABEL } from '@/domain/agentMotoren';
import { leesToewijzing } from '@/infrastructure/persistence/agentMotorenOpslag';
import { motorNaam } from '@/domain/motorNaam';
import { abonnementVerbruik, codingSeatsHeartbeat, claudeRepos, plannerStatus, type AgentSubscriptionUsage, type PlannerStatus } from '@/infrastructure/gateways/axeCoreApiService';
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

export function CodingSeatsSection({ compact = false }: { compact?: boolean } = {}) {
  const [stoelen, setStoelen] = useState<CodingSeat[] | null>(null);
  const [heartbeatOk, setHeartbeatOk] = useState(false);
  const [verbruik, setVerbruik] = useState<Record<string, AbonnementVerbruik>>({});
  const [gebruik, setGebruik] = useState<Record<string, AgentSubscriptionUsage>>({});
  const [planner, setPlanner] = useState<PlannerStatus | null>(null);
  const [fout, setFout] = useState<string | null>(null);
  const toewijzing = leesToewijzing();

  useEffect(() => {
    let alive = true;
    const laad = () => {
      void Promise.all([
        codingSeatsHeartbeat().then((hb) => ({ ok: true as const, hb })).catch(() => ({ ok: false as const, hb: { seats: [] as WorkerSeatRow[] } })),
        abonnementVerbruik().catch(() => ({ accounts: [] as AbonnementVerbruik[] })),
        claudeRepos().catch(() => ({ usage: {} as Record<string, AgentSubscriptionUsage> })),
        plannerStatus().catch(() => null),
      ]).then(([hb, gebruikR, repos, plan]) => {
        if (!alive) return;
        setHeartbeatOk(hb.ok);
        const rijen = Array.isArray(hb.hb.seats) ? hb.hb.seats.map((s) => vanWorker(s as WorkerSeatRow)) : [];
        setStoelen(metGedeeldeQuota(rijen.filter((s) => s.id)));
        setVerbruik(Object.fromEntries((gebruikR.accounts ?? []).map((a) => [a.motor, a])));
        setGebruik(repos.usage ?? {});
        setPlanner(plan);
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

  // Vast account zonder eigen login (1 dec): rood, met de knop die Luka moet
  // drukken. Geen verbruikscijfers -- er is geen account om ze van te tellen.
  const loginKaart = (groep: AbonnementGroep) => {
    const a = groep.loginOp!;
    const dubbel = /same account/i.test(groep.reden || '');
    const tekst = dubbel ? 'Same account' : 'Needs login';
    if (compact) {
      return <CompactStatusRow key={groep.key} icon="Terminal" accent={ACCENT[groep.provider]} label={a.naam} status={tekst} tone="fail" />;
    }
    return (
      <StatusKaart
        key={groep.key}
        naam={a.naam}
        accent={ACCENT[groep.provider] || 'var(--text-secondary)'}
        rol={`${a.machine} · ${groep.reden ?? ''}`}
        stand={{ toon: 'bad', tekst }}
        keuze={(
          <Link
            to="/terminals"
            // Op de telefoon toont Terminals één vak; zet het vak met de knop vooraan.
            onClick={() => { try { localStorage.setItem('axe_terminal_gekozen', JSON.stringify(a.hostId)); } catch { /* privémodus */ } }}
            title={loginPad(a)}
            style={{ display: 'block', fontSize: 11, color: 'var(--error)', whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' }}
          >Log in: {loginPad(a)}</Link>
        )}
      />
    );
  };

  const kaartVoor = (groep: AbonnementGroep) => {
    if (groep.loginOp) return loginKaart(groep);
    const stoel = groep.stoel;
    const v = groep.seatIds.map((id) => verbruik[id]).find(Boolean);
    const g = somGebruik(groep.seatIds, gebruik);
    const gratis = ['opencode', 'kilo', 'agy'].includes(stoel.id);
    const tokens = g ? g.input_tokens_7d + g.output_tokens_7d : 0;
    const vandaag = groep.seatIds.reduce((n, id) => n + (planner?.gebruik_vandaag[id] ?? 0), 0);
    const door = gebruiktDoor(groep.seatIds);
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
    const actie = watMoetLukaDoen(getoond);
    const verifieer = moetAccountVerifieren(getoond);
    const rood = stoelHeeftActie(getoond) && !stoelNietGebruikt(getoond) && kaart.stand.tekst !== 'Online' && kaart.stand.tekst !== 'Running' && kaart.stand.tekst !== 'Not used';
    const reset = vensterReset(v?.sessie?.reset || v?.week?.reset) || resetTekst(getoond);
    const label = MOTOR_LABEL[stoel.id as keyof typeof MOTOR_LABEL] || ({ agy: 'Google Antigravity', kilo: 'Kilo Auto Free', opencode: 'OpenCode Free' } as Record<string, string>)[stoel.id] || stoel.label;
    const machines = groep.bruikbaarOp.length
      ? `Runs on ${groep.bruikbaarOp.join(' and ')}`
      : gratis ? 'Availability unconfirmed' : 'No recent login confirmation';
    const geschiedenis = kaartMelding(kaart.geschiedenis ?? g?.last_limit_message);
    if (compact) {
      const { tekst, toon } = kaart.stand;
      return <CompactStatusRow key={groep.key} icon="Terminal" accent={ACCENT[groep.provider]} label={motorNaam(label, { account: groep.email, ingelogd: stoel.logged_in, moetVerifieren: verifieer })}
        status={verifieer ? 'Verify account' : tekst === 'Online' ? 'Connected' : tekst} tone={toon === 'ok' ? 'ok' : toon === 'bad' ? 'fail' : 'idle'} />;
    }
    return (
      <StatusKaart
        key={groep.key}
        klein={groep.nietGebruikt}
        naam={motorNaam(label, {
          account: verifieer ? (getoond.email ?? groep.email) : groep.email,
          ingelogd: stoel.logged_in,
          nietGebruikt: groep.nietGebruikt,
          moetVerifieren: verifieer,
        })}
        accent={ACCENT[groep.provider] || 'var(--text-secondary)'}
        rol={`${gratis ? 'Free CLI · ' : ''}${v?.plan ? `${v.plan} plan · ` : ''}${machines}${door.length ? ` · ${door.join(', ')}` : ''}`}
        stand={stoelen == null ? { toon: 'muted', tekst: 'Checking' } : (groep.nietGebruikt ? { toon: 'muted', tekst: 'Not used' } : verifieer ? { toon: 'warn', tekst: 'Verify account' } : kaart.stand)}
        keuze={(rood || actie) && !groep.nietGebruikt && !groep.bruikbaarOp.length ? (
          <code
            title={actie || stoel.login_command}
            style={{ display: 'block', fontSize: 10, color: 'var(--error)', overflow: 'auto', whiteSpace: 'nowrap' }}
          >{actie || stoel.login_command}</code>
        ) : undefined}
        stats={[
          { label: 'Runs 24h', waarde: g ? String(g.runs_24h) : '—' },
          { label: 'Runs 7d', waarde: g ? String(g.runs_7d) : String(stoel.runs_7d ?? '—') },
          { label: 'Tokens 7d', waarde: tokens ? kort(tokens) : '—' },
          ...(gratis ? [{ label: 'Provider quota left', waarde: 'Unavailable' }] : []),
          { label: 'Last run', waarde: g?.last_run_at ? geleden(g.last_run_at * 1000) : (reset || '—') },
        ]}
        balken={[
          ...verbruikBalken(v),
          ...(planner?.dagbudget ? [{ label: 'Planner today', waarde: `${vandaag}/${planner.dagbudget}`, pct: (vandaag / planner.dagbudget) * 100 }] : []),
          ...(g && g.ok_7d + g.failed_7d > 0 ? [{ label: 'Success 7d', waarde: `${g.ok_7d}/${g.ok_7d + g.failed_7d}`, pct: (g.ok_7d / (g.ok_7d + g.failed_7d)) * 100, goed: true }] : []),
        ]}
        melding={stoel.current_task
          // Een oude login-fout op een kaart die nu gewoon werkt spreekt zichzelf tegen.
          || (groep.bruikbaarOp.length && geschiedenis && /login|logged out|not logged/i.test(geschiedenis) ? undefined : geschiedenis)
          || undefined}
      />
    );
  };

  const labelVan = (id: string, fallback: string) => MOTOR_LABEL[id as keyof typeof MOTOR_LABEL]
    || ({ agy: 'Google Antigravity', kilo: 'Kilo Auto Free', opencode: 'OpenCode Free' } as Record<string, string>)[id] || fallback;
  const fixRegels = groepen.kaarten.flatMap((groep) => {
    if (groep.nietGebruikt) return [];
    const getoond = { ...groep.stoel, email: toonStoelEmail(groep.stoel) };
    const verifieer = moetAccountVerifieren(getoond);
    const actie = watMoetLukaDoen(getoond);
    if (!verifieer && (groep.bruikbaarOp.length || !actie)) return [];
    const naam = labelVan(groep.stoel.id, groep.stoel.label);
    return [{
      id: groep.key,
      wat: naam,
      waarom: verifieer ? `${groep.provider === 'agy' ? 'Google' : 'The provider'} wants you to verify the account${getoond.email || groep.email ? ` (${getoond.email || groep.email})` : ''}.`
        : 'Not logged in on either Mac. Run this once on the Mac mini:',
      actie: verifieer ? undefined : <code title={actie || ''}>{actie}</code>,
    }];
  });
  for (const groep of groepen.uitgelogd) {
    fixRegels.push({
      id: groep.key,
      wat: groep.loginOp!.naam,
      waarom: groep.reden ?? '',
      actie: <code title={loginPad(groep.loginOp!)}>{loginPad(groep.loginOp!)}</code>,
    });
  }
  const werkend = groepen.kaarten.filter((g) => !g.nietGebruikt && g.bruikbaarOp.length > 0).length;

  if (compact) return <>{groepen.kaarten.length || groepen.uitgelogd.length
    ? [...groepen.kaarten, ...groepen.uitgelogd].map(kaartVoor)
    : <CompactStatusRow label="Coding seats" status={fout ? 'Unavailable' : 'Not checked'} tone="idle" />}</>;

  return (
    <div className="axe-motoren">
      <PaginaKop
        titel="Accounts"
        uitleg="One card per subscription. If it works on one of your Macs, it works in AXE — each card says where it runs."
        pillen={stoelen == null ? [] : [
          { tekst: `${werkend} work`, toon: 'ok' },
          ...(fixRegels.length ? [{ tekst: `${fixRegels.length} need${fixRegels.length === 1 ? 's' : ''} you`, toon: 'bad' as const }] : []),
          ...(groepen.ongebruikt.length ? [{ tekst: `${groepen.ongebruikt.length} not used`, toon: 'muted' as const }] : []),
        ]}
      />
      <FixKaart regels={fixRegels} />
      {fout && <p className="axe-agentkaart-melding">{fout}</p>}
      <div className="axe-agent-raster axe-agent-raster--ruim" data-axe-seats-raster data-axe-gelijk="seats">
        {groepen.kaarten.map(kaartVoor)}
        {groepen.uitgelogd.map(kaartVoor)}
        {stoelen?.length === 0 && (
          <StatusKaart
            naam="No seats reported"
            accent="var(--text-muted)"
            rol="The Mac mini worker has not heartbeated seats yet."
            stand={{ toon: 'muted', tekst: 'Waiting' }}
            stats={[{ label: 'Last check', waarde: '—' }]}
          />
        )}
      </div>
      {groepen.ongebruikt.length > 0 && (
        <>
          <p className="axe-set-stil">Not used — no login needed while the accounts above work.</p>
          <div className="axe-agent-raster" style={{ marginTop: 8, justifyContent: 'start' }}>
            {groepen.ongebruikt.map(kaartVoor)}
          </div>
        </>
      )}
      {verspild.map((v) => (
        <p key={v.email} className="axe-set-stil">
          {v.email} is logged into two CLI folders on {v.machines.join(' and ')}; they share one quota.
        </p>
      ))}
    </div>
  );
}
