/**
 * Eén bureaubladwidget: de schil (kop, sleepbalk, knoppen) en de inhoud per id.
 *
 * Elke widget leest zelf zijn bron, met een eigen ritme. Geen gedeelde store:
 * elk venster is een eigen pagina, en een widget die stilvalt mag de andere
 * niet meetrekken. Een fout staat in de widget zelf, in rood, met de reden --
 * nooit een leeg vak dat eruitziet als "alles rustig".
 */
import { useCallback, useEffect, useRef, useState, type ReactNode } from 'react';
import {
  accountZonderBron, axonFoutUitleg, geld, lastKleur, metTeken, ouderdom, plKleur, positieSamenvatting, widgetDef, type Betekenis,
} from '@/domain/bureaubladWidgets';
import { verbruikStand, resetTekst, type AbonnementVerbruik } from '@/domain/abonnementVerbruik';
import {
  abonnementVerbruik, lockscreenSnapshot, type LockscreenSnapshot,
} from '@/infrastructure/gateways/axeCoreApiService';
import { axonContextPack, axonRemember } from '@/infrastructure/gateways/axonMemoryService';
import { leesProviderOpslag } from '@/domain/providers';
import { getAccounts } from '@/infrastructure/persistence/tradingAccountsService';
import { metaApiAccountInfoFor, metaApiPositionsFor } from '@/infrastructure/gateways/metaApiService';
import { toonHoofdvenster, widgetBovenop, widgetHoogte, widgetSleept, widgetWeg } from '@/infrastructure/gateways/bureaubladWidgetsBrug';
import { isTauriRuntime } from '@/infrastructure/config/apiUrl';

const kleur = (b: Betekenis) => `var(--m-${b})`;

// ── Ophalen met een ritme ─────────────────────────────────────────────────────

interface Lees<T> { data: T | null; fout: string | null; sinds: number | null; laadt: boolean; ververs: () => void }

function useLees<T>(haal: () => Promise<T>, elkeMs: number): Lees<T> {
  const [data, setData] = useState<T | null>(null);
  const [fout, setFout] = useState<string | null>(null);
  const [sinds, setSinds] = useState<number | null>(null);
  const [laadt, setLaadt] = useState(true);
  const haalRef = useRef(haal);
  haalRef.current = haal;
  const ververs = useCallback(() => {
    setLaadt(true);
    haalRef.current()
      .then((d) => { setData(d); setFout(null); setSinds(Date.now()); })
      // De vorige data blijft staan; de fout komt erbij, met wanneer het nog goed was.
      .catch((e: unknown) => setFout(e instanceof Error ? e.message : String(e)))
      .finally(() => setLaadt(false));
  }, []);
  useEffect(() => {
    ververs();
    const t = window.setInterval(ververs, elkeMs);
    return () => window.clearInterval(t);
  }, [ververs, elkeMs]);
  return { data, fout, sinds, laadt, ververs };
}

function useNu(ms = 15_000): number {
  const [nu, setNu] = useState(Date.now());
  useEffect(() => { const t = window.setInterval(() => setNu(Date.now()), ms); return () => window.clearInterval(t); }, [ms]);
  return nu;
}

// ── Schil ─────────────────────────────────────────────────────────────────────

function Schil({ id, lees, kopRechts, children }: {
  id: string;
  lees: Pick<Lees<unknown>, 'fout' | 'sinds' | 'laadt' | 'ververs'>;
  kopRechts?: ReactNode;
  children: ReactNode;
}) {
  const def = widgetDef(id);
  const nu = useNu();
  const [bovenop, setBovenop] = useState(false);
  const leeftijd = lees.sinds ? ouderdom(Math.max(0, nu - lees.sinds) / 1000) : null;
  // De hoogte volgt de inhoud: meten en doorgeven, het venster schuift mee.
  const schilRef = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const el = schilRef.current;
    if (!el || !isTauriRuntime()) return;
    let laatst = 0;
    let t = 0;
    const meld = () => {
      const h = Math.ceil(el.getBoundingClientRect().height);
      if (Math.abs(h - laatst) < 1) return;
      laatst = h;
      window.clearTimeout(t);
      t = window.setTimeout(() => void widgetHoogte(id, h).catch(() => {}), 60);
    };
    const ro = new ResizeObserver(meld);
    ro.observe(el);
    meld();
    return () => { ro.disconnect(); window.clearTimeout(t); };
  }, [id]);
  return (
    <div className="axw" data-axe-widget={id} ref={schilRef}>
      <header className="axw-kop" data-tauri-drag-region=""
        onMouseDown={(e) => { if (!(e.target as HTMLElement).closest('button')) void widgetSleept(id).catch(() => {}); }}>
        <div className="axw-titel" data-tauri-drag-region="">
          <button type="button" className="axw-naam" title="Open AXE CORE" onClick={() => void toonHoofdvenster().catch(() => {})}>
            {def?.titel ?? id}
          </button>
          <span className="axw-app" data-tauri-drag-region="">{def?.app}</span>
        </div>
        <div className="axw-knoppen">
          {kopRechts}
          <button type="button" className="axw-tijd" title={lees.fout ? `Last error: ${lees.fout}` : 'Refresh'} onClick={lees.ververs}
            style={{ color: lees.fout ? kleur('broken') : undefined }}>
            {lees.laadt && !leeftijd ? '…' : leeftijd ?? '↻'}
          </button>
          <button type="button" className={`axw-knop${bovenop ? ' aan' : ''}`} aria-label="Keep on top" title={bovenop ? 'On top — click for desktop level' : 'Desktop level — click to keep on top'}
            onClick={() => { const n = !bovenop; setBovenop(n); void widgetBovenop(id, n).catch(() => setBovenop(!n)); }}>
            <svg viewBox="0 0 12 12" width="11" height="11" aria-hidden="true"><path d="M3 7.5 6 4.5l3 3" fill="none" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" strokeLinejoin="round" /></svg>
          </button>
          <button type="button" className="axw-knop" aria-label="Remove from desktop" title="Remove from desktop" onClick={() => void widgetWeg(id)}>
            <svg viewBox="0 0 12 12" width="11" height="11" aria-hidden="true"><path d="M3.5 3.5l5 5M8.5 3.5l-5 5" fill="none" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" /></svg>
          </button>
        </div>
      </header>
      {lees.fout && (
        <p className="axw-fout" title={lees.fout}>
          {lees.sinds ? `Stale · ${lees.fout}` : lees.fout}
        </p>
      )}
      <div className="axw-inhoud">{children}</div>
    </div>
  );
}

function Leeg({ children }: { children: ReactNode }) {
  return <p className="axw-leeg">{children}</p>;
}

function Balk({ pct }: { pct: number | null | undefined }) {
  const p = pct == null || !Number.isFinite(pct) ? 0 : Math.max(0, Math.min(100, pct));
  return (
    <span className="axw-balk" aria-hidden="true">
      <span style={{ width: `${p}%`, background: kleur(lastKleur(pct)) }} />
    </span>
  );
}

// ── AXE Core: systeem ─────────────────────────────────────────────────────────

function StatusWidget() {
  const lees = useLees(lockscreenSnapshot, 30_000);
  const s = lees.data;
  return (
    <Schil id="status" lees={lees}>
      {!s ? <Leeg>{lees.fout ? 'No snapshot yet.' : 'Reading…'}</Leeg> : (
        <>
          <table className="axw-tabel">
            <thead><tr><th /><th>CPU</th><th>MEM</th><th>DISK</th></tr></thead>
            <tbody>
              {s.systems.map((m) => (
                <tr key={m.id} title={m.measured_at ? `measured ${m.measured_at}` : undefined}>
                  <td>
                    <span className="axw-stip" style={{ background: kleur(!m.online ? 'broken' : m.stale ? 'budget' : 'happened') }} />
                    {m.name}
                    {m.stale && <span className="axw-zacht"> · {ouderdom(m.age_seconds)}</span>}
                  </td>
                  {(['cpu', 'mem', 'disk'] as const).map((k) => (
                    <td key={k} className="axw-getal" style={{ color: m.online ? kleur(lastKleur(m[k])) : kleur('idle') }}>
                      {m.online && m[k] != null ? `${Math.round(m[k] as number)}%` : '—'}
                    </td>
                  ))}
                </tr>
              ))}
            </tbody>
          </table>
          <div className="axw-lampen">
            {s.services.map((d) => (
              <span key={d.id} className="axw-lamp" title={d.detail ?? ''}
                style={{ color: kleur(d.ok == null ? 'idle' : d.ok ? 'happened' : 'broken') }}>
                ● <span>{d.name}</span>
              </span>
            ))}
          </div>
        </>
      )}
    </Schil>
  );
}

// ── AXE Core: wacht op jou ────────────────────────────────────────────────────

const ERNST: Record<string, Betekenis> = { critical: 'broken', high: 'broken', error: 'broken', warning: 'budget', warn: 'budget', medium: 'budget', info: 'idle', low: 'idle' };

function AandachtWidget() {
  const lees = useLees(lockscreenSnapshot, 30_000);
  const s: LockscreenSnapshot | null = lees.data;
  return (
    <Schil id="aandacht" lees={lees}
      kopRechts={s ? <span className="axw-teller" style={{ color: kleur(s.attention_total ? 'budget' : 'happened') }}>{s.attention_total}</span> : null}>
      {!s ? <Leeg>{lees.fout ? 'No snapshot yet.' : 'Reading…'}</Leeg>
        : s.attention.length === 0 ? <Leeg>Nothing waits on you.</Leeg> : (
          <ul className="axw-lijst">
            {s.attention.slice(0, 8).map((a, i) => (
              <li key={`${a.title}-${i}`}>
                <span className="axw-getal" style={{ color: kleur(ERNST[a.severity] ?? 'budget') }}>{a.count}</span>
                <span className="axw-rij-tekst">{a.title}</span>
                <span className="axw-zacht">{a.ago_s != null ? ouderdom(a.ago_s) : ''}</span>
              </li>
            ))}
            {s.attention.length > 8 && <li className="axw-meer">+{s.attention.length - 8} more in AXE CORE</li>}
          </ul>
        )}
    </Schil>
  );
}

// ── AXE Core: abonnementen ────────────────────────────────────────────────────

const TOON: Record<string, Betekenis> = { ok: 'happened', bad: 'broken', warn: 'budget', info: 'idle', muted: 'idle' };

function AbonnementenWidget() {
  const lees = useLees(() => abonnementVerbruik(), 120_000);
  const rijen: AbonnementVerbruik[] = lees.data?.accounts ?? [];
  return (
    <Schil id="abonnementen" lees={lees}>
      {!lees.data ? <Leeg>{lees.fout ? 'The agent host did not answer.' : 'Reading…'}</Leeg>
        : rijen.length === 0 ? <Leeg>No subscriptions registered.</Leeg> : (
          <ul className="axw-abo">
            {rijen.map((v) => {
              const stand = verbruikStand(v);
              return (
                <li key={`${v.motor}-${v.label}`}>
                  <div className="axw-abo-kop">
                    <span className="axw-rij-tekst">{v.label}</span>
                    <span style={{ color: kleur(TOON[stand.toon] ?? 'idle') }}>{stand.tekst}</span>
                  </div>
                  {v.status === 'ok' && (
                    <div className="axw-abo-balken">
                      {v.sessie && <span title={resetTekst(v.sessie.reset)}>5h <Balk pct={v.sessie.procent} /> <b style={{ color: kleur(lastKleur(v.sessie.procent)) }}>{Math.round(v.sessie.procent)}%</b></span>}
                      {v.week && <span title={resetTekst(v.week.reset)}>wk <Balk pct={v.week.procent} /> <b style={{ color: kleur(lastKleur(v.week.procent)) }}>{Math.round(v.week.procent)}%</b></span>}
                    </div>
                  )}
                </li>
              );
            })}
          </ul>
        )}
    </Schil>
  );
}

// ── AXE Companion: trading accounts ───────────────────────────────────────────

interface AccountRij {
  label: string;
  fout?: string;
  balance?: number | null;
  equity?: number | null;
  valuta?: string | null;
  posities?: ReturnType<typeof positieSamenvatting>;
}

/**
 * Alleen Luka's eigen accounts: de AXE Core-lijst (cfg:trading_accounts).
 *
 * Tot 3 dec las deze widget ook GET /home/trading-accounts. Die leest
 * user_broker_accounts zonder filter op gebruiker, dus de gedeelde database gaf
 * de broker-koppelingen van álle Companion-klanten terug: Vantage, Goat Funded,
 * Funded Elite, ~39× AXE Alpaca Paper, en Luka's eigen twee nog een keer. Niets
 * daarvan was van hem, behalve die dubbele. Die bron is dus weg uit de widget.
 */
async function leesAccounts(): Promise<{ desk: AccountRij[]; zonderBron: string[] }> {
  const state = await getAccounts().catch((e: unknown) => { throw new Error(`Accounts list: ${e instanceof Error ? e.message : String(e)}`); });
  const gezien = new Set<string>();
  const desk = await Promise.all(state.accounts
    .filter((a) => a.token && a.accountId && !gezien.has(a.accountId) && gezien.add(a.accountId))
    .map(async (a): Promise<AccountRij> => {
      const cfg = { token: a.token, accountId: a.accountId, region: a.region, enabled: true, updatedAt: a.addedAt };
      const [info, pos] = await Promise.all([metaApiAccountInfoFor(cfg), metaApiPositionsFor(cfg)]);
      if (!info.ok) return { label: a.label, fout: info.error };
      return {
        label: a.label,
        balance: info.info.balance,
        equity: info.info.equity,
        valuta: info.info.currency,
        posities: pos.ok ? positieSamenvatting(pos.positions as { symbol?: string; profit?: number; type?: string }[]) : undefined,
      };
    }));
  return { desk, zonderBron: accountZonderBron(state.accounts.map((a) => a.label)) };
}

function TradingWidget() {
  const lees = useLees(leesAccounts, 60_000);
  const d = lees.data;
  const totaal = d?.desk.reduce((s, a) => s + (a.equity != null && a.balance != null ? a.equity - a.balance : 0), 0) ?? null;
  return (
    <Schil id="trading" lees={lees}
      kopRechts={d && totaal != null ? <span className="axw-teller" style={{ color: kleur(plKleur(totaal)) }}>{metTeken(totaal)}</span> : null}>
      {!d ? <Leeg>{lees.fout ? 'Accounts unreadable.' : 'Reading…'}</Leeg> : (
        <>
          {d.desk.length === 0 && <Leeg>No MetaApi accounts in AXE Core.</Leeg>}
          <ul className="axw-accounts">
            {d.desk.map((a) => {
              const fl = a.equity != null && a.balance != null ? a.equity - a.balance : null;
              return (
                <li key={a.label}>
                  <div className="axw-abo-kop">
                    <span className="axw-rij-tekst">{a.label}</span>
                    {a.fout ? <span style={{ color: kleur('broken') }} title={a.fout}>unreachable</span>
                      : <span className="axw-getal" style={{ color: kleur(plKleur(fl)) }}>{metTeken(fl)}</span>}
                  </div>
                  {!a.fout && (
                    <div className="axw-zacht axw-klein">
                      eq {geld(a.equity, a.valuta)} · bal {geld(a.balance)} · {a.posities ? `${a.posities.aantal} open` : 'positions ?'}
                    </div>
                  )}
                  {a.posities?.slechtste.filter((p) => p.profit < 0).slice(0, 2).map((p) => (
                    <div key={p.symbol} className="axw-klein">
                      <span className="axw-zacht">{p.symbol} {p.richting}</span>{' '}
                      <span style={{ color: kleur('broken') }}>{metTeken(p.profit)}</span>
                    </div>
                  ))}
                </li>
              );
            })}
          </ul>
          {d.zonderBron.length > 0 && (
            <ul className="axw-accounts">
              {d.zonderBron.map((naam) => (
                <li key={naam} title="Not in the AXE Core account list, the broker hub or an MT5 snapshot">
                  <div className="axw-abo-kop">
                    <span className="axw-rij-tekst axw-zacht">{naam}</span>
                    <span className="axw-klein" style={{ color: kleur('idle') }}>no source</span>
                  </div>
                </li>
              ))}
            </ul>
          )}
        </>
      )}
    </Schil>
  );
}

// ── AXE Companion: markten ────────────────────────────────────────────────────

function MarktenWidget() {
  const lees = useLees(lockscreenSnapshot, 60_000);
  const m = lees.data?.markets ?? [];
  return (
    <Schil id="markten" lees={lees}>
      {!lees.data ? <Leeg>{lees.fout ? 'No prices yet.' : 'Reading…'}</Leeg> : (
        <ul className="axw-lijst">
          {m.map((k) => {
            // lockscreen.py WINDOWS: 1H, 4H, 1D. Alleen de dag; geen ander venster als stille vervanger.
            const dag = k.chg?.['1D'];
            return (
              <li key={k.symbol} title={k.last_updated_label ?? ''}>
                <span className="axw-rij-tekst">{k.label}</span>
                <span className="axw-getal" style={{ color: kleur(k.stale ? 'budget' : 'idle') }}>
                  {k.price != null ? k.price.toLocaleString('en-US', { maximumFractionDigits: 2 }) : (k.last_updated_label ?? '—')}
                </span>
                <span className="axw-getal axw-dag" style={{ color: kleur(plKleur(dag?.pct)) }} title="change over 1 day">{dag ? `${metTeken(dag.pct)}%` : '—'}</span>
              </li>
            );
          })}
        </ul>
      )}
    </Schil>
  );
}

// ── AXON Memory ───────────────────────────────────────────────────────────────

function axonSleutel(): string {
  return String((leesProviderOpslag() as Record<string, { key?: string } | undefined>).axon?.key ?? '').trim();
}

/** Wat context-pack teruggeeft is AXON's eigen vorm; we lezen er de tekstregels uit. */
function packRegels(data: unknown): string[] {
  if (!data) return [];
  if (typeof data === 'string') return data.split('\n').map((r) => r.trim()).filter(Boolean);
  const o = data as Record<string, unknown>;
  const lijst = (o.memories ?? o.items ?? o.results) as unknown;
  if (Array.isArray(lijst)) {
    return lijst.map((x) => {
      if (typeof x === 'string') return x;
      const r = x as Record<string, unknown>;
      return String(r.content ?? r.text ?? r.summary ?? r.title ?? '');
    }).filter(Boolean);
  }
  const tekst = o.pack ?? o.context ?? o.text ?? o.content;
  return typeof tekst === 'string' ? packRegels(tekst) : [];
}

function AxonWidget() {
  const sleutel = axonSleutel();
  const lees = useLees(async () => {
    if (!sleutel) throw new Error('No AXON key saved. Settings → Providers → AXON Memory.');
    const r = await axonContextPack({ key: sleutel, limitTokens: 600 });
    if (!r.ok) throw new Error(axonFoutUitleg(r.error));
    return packRegels(r.data);
  }, 300_000);
  const [tekst, setTekst] = useState('');
  const [bezig, setBezig] = useState(false);
  const [gemeld, setGemeld] = useState<{ ok: boolean; tekst: string } | null>(null);
  const bewaar = async () => {
    const t = tekst.trim();
    if (!t || !sleutel) return;
    setBezig(true);
    const r = await axonRemember({ key: sleutel, content: t, title: t.slice(0, 60) });
    setBezig(false);
    setGemeld(r.ok ? { ok: true, tekst: 'Saved to AXON.' } : { ok: false, tekst: axonFoutUitleg(r.error) });
    if (r.ok) { setTekst(''); lees.ververs(); }
  };
  return (
    <Schil id="axon" lees={lees}>
      <form className="axw-vastleggen" onSubmit={(e) => { e.preventDefault(); void bewaar(); }}>
        <input value={tekst} onChange={(e) => { setTekst(e.target.value); setGemeld(null); }} placeholder={sleutel ? 'Remember…' : 'Save an AXON key first'} disabled={!sleutel || bezig} />
        <button type="submit" disabled={!sleutel || bezig || !tekst.trim()}>{bezig ? '…' : 'Save'}</button>
      </form>
      {gemeld && <p className="axw-klein" style={{ color: kleur(gemeld.ok ? 'happened' : 'broken') }}>{gemeld.tekst}</p>}
      {!lees.data ? (lees.fout ? null : <Leeg>Reading…</Leeg>)
        : lees.data.length === 0 ? <Leeg>AXON returned an empty pack.</Leeg> : (
          <ul className="axw-herinneringen">
            {lees.data.slice(0, 8).map((r, i) => <li key={i}>{r}</li>)}
          </ul>
        )}
    </Schil>
  );
}

// ── Kiezen ────────────────────────────────────────────────────────────────────

export function BureaubladWidget({ id }: { id: string }) {
  switch (id) {
    case 'status': return <StatusWidget />;
    case 'aandacht': return <AandachtWidget />;
    case 'abonnementen': return <AbonnementenWidget />;
    case 'trading': return <TradingWidget />;
    case 'markten': return <MarktenWidget />;
    case 'axon': return <AxonWidget />;
    default: return <div className="axw"><Leeg>Unknown widget: {id}</Leeg></div>;
  }
}
