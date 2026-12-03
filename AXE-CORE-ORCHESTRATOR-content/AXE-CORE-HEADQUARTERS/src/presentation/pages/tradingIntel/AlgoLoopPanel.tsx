/**
 * De verbeterlus als leesbaar record, op de Funnel-tab.
 *
 * Per cyclus: diagnose, voorstel + waarom, poortverdicten, uitkomst,
 * actieve versie, lessen met gewicht, databron en bar-count. Wekelijkse
 * goedkeuring tilt de volgende voorstellen (één knop, poorten blijven baas)
 * — dat stond eerst alleen als status. Paper/demo only; Request live weigert.
 */
import { useCallback, useEffect, useState, type CSSProperties } from 'react';
import { RefreshCw, FlaskConical } from 'lucide-react';
import { Kaart, KaartRaster } from '@/presentation/components/layout/tabMaatstaf';
import { meaningVar } from '@/domain/meaning';
import { EVAL_GATES, ROLE_LABELS, type EvalGate, type RoleStatus } from '@/domain/tradingIntel/algoLoop/types';
import { currentAt, stageOf } from '@/domain/tradingIntel/algoLoop/promotion';
import {
  loadAlgoLoop, runAlgoLoopNow, approvePaperCard, rollbackPaper, requestLivePromotion,
  decideWeeklyChange, tickCadence, selectAlgoLoopTarget, listAlgoVenues,
  type AlgoLoopSnapshot,
} from '@/application/tradingIntel/algoLoopService';
import { PIPELINE_STAGES } from '@/domain/tradingIntel/algoLoop/ideaCard';
import { TIMEFRAMES } from '@/domain/tradingIntel/timeframes';
import { allPairIds } from '@/domain/tradingIntel/pairRegistry';
import { DISTINCT_STRATEGIES } from '@/application/tradingIntel/strategySignals';
import type { VenueCandidate } from '@/domain/tradingIntel/algoLoop/venue';

const MUTED = 'rgba(255,255,255,0.45)';
const DIM = 'rgba(255,255,255,0.35)';
const LINE = '1px solid rgba(255,255,255,0.12)';

const STATUS_MEANING: Record<RoleStatus | 'PASS' | 'REJECT' | 'KEEP' | 'NO_HYPOTHESIS' | 'SEALED_REFUSED' | 'HOLD_OUT_RETIRED', 'happened' | 'broken' | 'budget' | 'idle'> = {
  PASS: 'happened',
  KEEP: 'happened',
  REJECT: 'broken',
  SKIP: 'idle',
  UNKNOWN: 'budget',
  NO_HYPOTHESIS: 'idle',
  SEALED_REFUSED: 'budget',
  HOLD_OUT_RETIRED: 'broken',
};

function tone(status: string): string {
  return meaningVar(STATUS_MEANING[status as keyof typeof STATUS_MEANING] ?? 'idle');
}

function GateRow({ id, ok }: { id: EvalGate; ok: boolean | undefined }) {
  const label = ok === true ? 'PASS' : ok === false ? 'REJECT' : 'NOT RUN';
  return (
    <div className="flex items-center gap-2 text-[10px]">
      <span className="w-28 font-mono-data" style={{ color: MUTED }}>{id}</span>
      <span style={{ color: tone(ok === true ? 'PASS' : ok === false ? 'REJECT' : 'UNKNOWN') }}>{label}</span>
    </div>
  );
}

const selectStyle: CSSProperties = {
  background: 'transparent',
  color: 'var(--text-primary)',
  border: LINE,
  borderRadius: 4,
  padding: '4px 6px',
  fontSize: 11,
};

export function AlgoLoopPanel() {
  const [snap, setSnap] = useState<AlgoLoopSnapshot | null>(null);
  const [venues, setVenues] = useState<VenueCandidate[]>([]);
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);
  const [approver, setApprover] = useState('');
  const [error, setError] = useState<string | null>(null);

  const load = useCallback(async () => {
    setLoading(true);
    try {
      const [s, v] = await Promise.all([loadAlgoLoop(), listAlgoVenues()]);
      setSnap(s);
      setVenues(v);
      setError(null);
    } catch (e) { setError(e instanceof Error ? e.message : String(e)); }
    finally { setLoading(false); }
  }, []);

  useEffect(() => {
    const t = setTimeout(() => void load(), 0);
    return () => clearTimeout(t);
  }, [load]);

  const run = async () => {
    setBusy(true);
    try { setSnap(await runAlgoLoopNow()); setError(null); }
    catch (e) { setError(e instanceof Error ? e.message : String(e)); }
    finally { setBusy(false); }
  };

  const approve = async () => {
    setBusy(true);
    try { setSnap(await approvePaperCard(approver)); setError(null); setApprover(''); }
    catch (e) { setError(e instanceof Error ? e.message : String(e)); }
    finally { setBusy(false); }
  };

  const roll = async () => {
    setBusy(true);
    try { setSnap(await rollbackPaper('manual rollback from Funnel tab')); setError(null); }
    catch (e) { setError(e instanceof Error ? e.message : String(e)); }
    finally { setBusy(false); }
  };

  const pickVenue = async (accountId: string) => {
    const v = venues.find(x => x.accountId === accountId);
    if (!v) return;
    if (!v.allowed) {
      setError(v.reason);
      return;
    }
    setBusy(true);
    try {
      // Alpaca kent aandelen, MT5 kent AXE-paren: een symbool dat het nieuwe
      // account niet heeft, gaat naar zijn eerste.
      const lijst = v.symbols ?? allPairIds();
      const huidig = snap?.selection.symbol;
      setSnap(await selectAlgoLoopTarget({
        venueKind: v.venueKind, accountId: v.accountId, label: v.label, environment: v.environment,
        ...(huidig && lijst.includes(huidig) ? {} : { symbol: lijst[0] }),
      }));
      setError(null);
    } catch (e) { setError(e instanceof Error ? e.message : String(e)); }
    finally { setBusy(false); }
  };

  const gekozenVenue = venues.find(v => v.accountId === snap?.selection.accountId);
  const symbolOptions: readonly string[] = gekozenVenue?.symbols ?? allPairIds();
  const paper = snap ? currentAt(snap.registry, 'paper') : null;
  const promoted = snap ? currentAt(snap.registry, 'promoted') : null;
  const last = snap?.journal.experiments[0];
  const checks = snap?.lastCycle.checks ?? last?.checks ?? last?.record?.checks ?? {};
  const fills = (snap?.paperFills ?? []).filter(f => f.accountId === snap?.selection.accountId);
  const pendingWeekly = snap?.cadence.proposals.filter(p => p.status === 'pending') ?? [];
  const decidedWeekly = snap?.cadence.proposals.filter(p => p.status !== 'pending').slice(0, 4) ?? [];

  return (
    <div className="space-y-3">
      <Kaart
        titel="AXE Algo loop"
        actie={
          <button type="button" onClick={() => void load()} className="flex items-center gap-1 text-[10px]" style={{ color: MUTED }}>
            <RefreshCw size={10} className={loading ? 'animate-spin' : ''} />
            {snap ? `${snap.journal.experiments.length} experiments` : 'load'}
          </button>
        }
      >
        <p className="text-[10px] mb-2" style={{ color: DIM }}>
          One bounded change, nine frozen gates, paper only. Criteria are locked before a run.
          The builder does not verify. Nothing here places a live order or touches the
          Upcomers accounts. Weekly approval biases the next proposal — it does not skip gates
          or send an order.
        </p>

        <div className="flex flex-wrap items-center gap-2 mb-2">
          <label className="text-[10px]" style={{ color: MUTED }}>Account
            <select
              className="ml-1"
              style={selectStyle}
              value={snap?.selection.accountId ?? 'internal-paper'}
              onChange={e => void pickVenue(e.target.value)}
              disabled={busy}
            >
              {venues.length === 0 && snap && (
                <option value={snap.selection.accountId}>{snap.selection.label}</option>
              )}
              {venues.map(v => (
                <option key={v.accountId} value={v.accountId} disabled={!v.allowed}>
                  {v.label}{v.allowed ? '' : ' — blocked'}
                </option>
              ))}
            </select>
          </label>
          <label className="text-[10px]" style={{ color: MUTED }}>Symbol
            <select
              className="ml-1"
              style={selectStyle}
              value={snap?.selection.symbol ?? 'XAUUSD'}
              onChange={e => void selectAlgoLoopTarget({ symbol: e.target.value }).then(setSnap)}
              disabled={busy}
            >
              {symbolOptions.map(id => <option key={id} value={id}>{id}</option>)}
            </select>
          </label>
          <label className="text-[10px]" style={{ color: MUTED }}>Timeframe
            <select
              className="ml-1"
              style={selectStyle}
              value={snap?.selection.timeframe ?? 'h1'}
              onChange={e => void selectAlgoLoopTarget({ timeframe: e.target.value }).then(setSnap)}
              disabled={busy}
            >
              {TIMEFRAMES.map(tf => <option key={tf} value={tf}>{tf}</option>)}
            </select>
          </label>
          <label className="text-[10px]" style={{ color: MUTED }}>Strategy
            <select
              className="ml-1"
              style={selectStyle}
              value={snap?.selection.strategy ?? 'mean-reversion'}
              onChange={e => void selectAlgoLoopTarget({ strategy: e.target.value }).then(setSnap)}
              disabled={busy}
            >
              {[...DISTINCT_STRATEGIES].map(id => <option key={id} value={id}>{id}</option>)}
            </select>
          </label>
        </div>

        {snap?.lastData && (
          <p className="text-[10px] mb-2 font-mono-data" style={{ color: MUTED }}>
            Data {snap.lastData.source ?? 'none'} · {snap.lastData.barCount} bars · {snap.lastData.symbol} {snap.lastData.timeframe}
            {snap.lastData.fromCache ? ' · cache' : ` · fetched ${snap.lastData.pagesFetched} page(s)`}
            {snap.lastData.detail ? ` · ${snap.lastData.detail}` : ''}
          </p>
        )}

        {snap?.blocker !== 'none' && snap?.blockerDetail && (
          <p className="text-[11px] mb-2" style={{ color: meaningVar('budget') }}>
            {snap.blockerDetail}
          </p>
        )}

        {error && <p className="text-[11px] mb-2" style={{ color: meaningVar('broken') }}>{error}</p>}

        <div className="flex flex-wrap items-center gap-2 mt-1">
          <button
            type="button"
            onClick={() => void run()}
            disabled={busy}
            className="flex items-center gap-1 text-[11px] px-2 py-1 rounded"
            style={{ color: 'var(--text-primary)', border: LINE }}
          >
            <FlaskConical size={11} />
            {busy ? 'Running…' : 'Run one improvement cycle'}
          </button>
          <button
            type="button"
            onClick={() => void (async () => {
              setBusy(true);
              try { setSnap(await tickCadence()); setError(null); }
              catch (e) { setError(e instanceof Error ? e.message : String(e)); }
              finally { setBusy(false); }
            })()}
            disabled={busy}
            className="text-[11px] px-2 py-1 rounded"
            style={{ color: 'rgba(255,255,255,0.7)', border: LINE }}
          >
            File last night
          </button>
          {(paper && !promoted) || pendingWeekly.length ? (
            <input
              value={approver}
              onChange={e => setApprover(e.target.value)}
              placeholder="Your name (not an agent)"
              className="text-[11px] bg-transparent px-2 py-1 rounded"
              style={{ border: LINE, color: 'var(--text-primary)' }}
            />
          ) : null}
          {paper && !promoted && (
            <button
              type="button"
              onClick={() => void approve()}
              disabled={busy || !approver.trim()}
              className="text-[11px] px-2 py-1 rounded"
              style={{ color: meaningVar('happened'), border: LINE }}
            >
              Approve paper card
            </button>
          )}
          <button
            type="button"
            onClick={() => void roll()}
            disabled={busy}
            className="text-[11px] px-2 py-1 rounded"
            style={{ color: MUTED, border: '1px solid rgba(255,255,255,0.08)' }}
          >
            Rollback
          </button>
          <button
            type="button"
            onClick={() => { try { requestLivePromotion(); } catch (e) { setError(e instanceof Error ? e.message : String(e)); } }}
            className="text-[11px] px-2 py-1 rounded"
            style={{ color: meaningVar('broken'), border: '1px solid rgba(255,255,255,0.08)' }}
          >
            Request live
          </button>
        </div>
      </Kaart>

      <KaartRaster>
        <Kaart titel="This cycle">
          {snap?.lastCycle.verdict || snap?.lastCycle.refused ? (
            <>
              <p className="text-[11px] mb-1" style={{ color: tone(snap.lastCycle.verdict ?? 'REJECT') }}>
                {snap.lastCycle.verdict ?? snap.lastCycle.refused}
                {snap.lastCycle.promotedToPaper ? ` → paper ${snap.lastCycle.promotedToPaper}` : ''}
              </p>
              {snap.lastCycle.diagnosisLabels.length > 0 && (
                <p className="text-[10px] mb-1" style={{ color: MUTED }}>
                  Diagnosed {snap.lastCycle.diagnosisLabels.join(', ')}
                  {snap.lastCycle.diagnosisEvidence ? ` — ${snap.lastCycle.diagnosisEvidence}` : ''}
                </p>
              )}
              {snap.lastCycle.proposed && (
                <p className="text-[10px] font-mono-data mb-1" style={{ color: 'var(--text-primary)' }}>
                  Proposed {snap.lastCycle.proposed.atrMultiple}×ATR / {snap.lastCycle.proposed.rewardRisk ?? '—'}R
                  {snap.lastCycle.proposed.volMax != null ? ` / vol ${snap.lastCycle.proposed.volMax}` : ''}
                </p>
              )}
              {snap.lastCycle.why && (
                <p className="text-[10px] mb-1" style={{ color: MUTED }}>{snap.lastCycle.why}</p>
              )}
              {snap.lastCycle.failureLabels.length > 0 && (
                <p className="text-[10px]" style={{ color: meaningVar('broken') }}>
                  Failures {snap.lastCycle.failureLabels.join(', ')}
                </p>
              )}
              {snap.lastCycle.pinnedUsed.length > 0 && (
                <p className="text-[10px]" style={{ color: meaningVar('happened') }}>
                  Weekly pin used: {snap.lastCycle.pinnedUsed.join(', ')}
                </p>
              )}
              {snap.lastCycle.reasons.length > 0 && (
                <p className="text-[10px]" style={{ color: DIM }}>({snap.lastCycle.reasons.join(', ')})</p>
              )}
            </>
          ) : (
            <p className="text-[10px]" style={{ color: DIM }}>No cycle yet — run one, or the next scheduled pass.</p>
          )}
        </Kaart>

        <Kaart titel="Nine gates">
          {EVAL_GATES.map(g => <GateRow key={g} id={g} ok={checks[g]} />)}
        </Kaart>
      </KaartRaster>

      <KaartRaster>
        <Kaart titel="Active version">
          {snap ? (
            <>
              <p className="text-[11px]" style={{ color: 'var(--text-primary)' }}>
                {snap.currentVersion} · {promoted ? 'promoted' : paper ? 'paper' : stageOf(snap.registry, snap.currentVersion) ?? 'research'}
              </p>
              <p className="text-[10px] font-mono-data mt-1" style={{ color: MUTED }}>
                {snap.current.atrMultiple}×ATR / {snap.current.rewardRisk ?? '—'}R
                {snap.current.volMax != null ? ` / vol ${snap.current.volMax}` : ' / no vol filter'}
              </p>
              {snap.lastComparison && (
                <p className="text-[10px] mt-2" style={{ color: MUTED }}>
                  Paper vs hold: agent {snap.lastComparison.agentReturnPct.toFixed(2)}% · hold {snap.lastComparison.holdReturnPct.toFixed(2)}%
                  {' '}({snap.lastComparison.note})
                </p>
              )}
              {snap.lastAlarms.length ? (
                <p className="text-[10px] mt-1" style={{ color: meaningVar('broken') }}>
                  Drift: {snap.lastAlarms.map(a => a.detail).join(' · ')}
                </p>
              ) : null}
              {(snap.lastRoles ?? []).map(r => (
                <div key={r.id} className="flex gap-2 text-[10px] mt-0.5">
                  <span className="w-28" style={{ color: MUTED }}>{ROLE_LABELS[r.id]}</span>
                  <span style={{ color: tone(r.status) }}>{r.status}</span>
                </div>
              ))}
            </>
          ) : (
            <p className="text-[10px]" style={{ color: DIM }}>Loading…</p>
          )}
        </Kaart>

        <Kaart titel="Lessons">
          {(snap?.journal.lessons ?? []).length === 0 && (
            <p className="text-[10px]" style={{ color: DIM }}>No lessons yet — they appear after a cycle names a failure.</p>
          )}
          {(snap?.journal.lessons ?? []).map(l => (
            <p key={l.id} className="text-[10px] mb-1" style={{ color: MUTED }}>
              <span style={{ color: 'var(--text-primary)' }}>{l.label}</span>
              {' '}w{l.weight.toFixed(2)} · half-life 14d
              <span className="block" style={{ color: DIM }}>{l.evidence}</span>
            </p>
          ))}
        </Kaart>
      </KaartRaster>

      <KaartRaster>
        <Kaart titel="Paper book">
          <p className="text-[10px] mb-1" style={{ color: DIM }}>
            Simulator fills for {snap?.selection.label ?? 'this account'} — no broker order sent.
          </p>
          {fills.length === 0 && (
            <p className="text-[10px]" style={{ color: DIM }}>Empty until a cycle produces simulated trades.</p>
          )}
          {fills.slice(0, 8).map((f, i) => (
            <p key={`${f.entryTime}-${i}`} className="text-[10px] font-mono-data" style={{ color: f.pnl >= 0 ? meaningVar('happened') : meaningVar('broken') }}>
              {f.side} {f.symbol} {f.entryPrice.toFixed(2)}→{f.exitPrice.toFixed(2)} · {f.pnl >= 0 ? '+' : ''}{f.pnl.toFixed(2)}
            </p>
          ))}
        </Kaart>

        <Kaart titel="Weekly proposals">
          <p className="text-[10px] mb-2" style={{ color: DIM }}>
            Approve one by one. Approval resets that lesson to weight 1 and tilts the next
            bounded proposal toward it. Gates still have to PASS. It does not change the
            live card or place an order.
          </p>
          {pendingWeekly.slice(0, 4).map(p => (
            <div key={p.id} className="flex flex-wrap items-center gap-2 text-[10px] mb-1">
              <span style={{ color: MUTED }}>{p.text}</span>
              <button
                type="button"
                disabled={busy || !approver.trim()}
                onClick={() => void (async () => {
                  setBusy(true);
                  try { setSnap(await decideWeeklyChange(p.id, approver, true)); setError(null); }
                  catch (e) { setError(e instanceof Error ? e.message : String(e)); }
                  finally { setBusy(false); }
                })()}
                className="text-[10px] px-1 rounded"
                style={{ color: meaningVar('happened'), border: LINE }}
              >
                Approve
              </button>
            </div>
          ))}
          {pendingWeekly.length === 0 && (
            <p className="text-[10px] mb-1" style={{ color: DIM }}>None pending — File last night when a week has passed.</p>
          )}
          {decidedWeekly.map(p => (
            <p key={p.id} className="text-[10px]" style={{ color: DIM }}>
              {p.status} {p.label ?? ''} {p.approver ? `by ${p.approver}` : ''}
              {p.appliedOnVersion ? ` · applied on ${p.appliedOnVersion}` : p.status === 'approved' ? ' · waiting for next cycle' : ''}
            </p>
          ))}
        </Kaart>
      </KaartRaster>

      {snap?.pipeline.cards.length ? (
        <Kaart titel="Idea pipeline">
          <div className="flex flex-wrap gap-x-3 gap-y-1 text-[10px] mb-1">
            {PIPELINE_STAGES.map(stage => {
              const n = snap.pipeline.cards.filter(c => c.stage === stage).length;
              if (!n) return null;
              return <span key={stage}>{stage} {n}</span>;
            })}
          </div>
          {snap.pipeline.cards.slice(0, 4).map(c => (
            <p key={c.id} className="text-[10px] mt-1" style={{ color: MUTED }}>
              {c.id} · {c.stage} · w{c.weight}
              {c.holdoutFailed ? ' · hold-out retired' : ''}
              {c.warnings.length ? ` · ${c.warnings.length} warning${c.warnings.length > 1 ? 's' : ''}` : ''}
              {c.warnings[0] ? ` — ${c.warnings[0].text}` : ''}
            </p>
          ))}
          {snap.lastLadder && snap.lastLadder.rows.map(r => (
            <div key={r.stage} className="flex gap-2 text-[10px]">
              <span className="w-8 font-mono-data" style={{ color: MUTED }}>{r.stage}</span>
              <span style={{ color: tone(r.mark === 'PASS' ? 'PASS' : r.mark === 'FAIL' ? 'REJECT' : r.mark === 'WARN' ? 'UNKNOWN' : 'SKIP') }}>{r.mark}</span>
              <span style={{ color: DIM }}>{r.detail}</span>
            </div>
          ))}
        </Kaart>
      ) : null}

      <Kaart titel="Experiment journal">
        {(snap?.journal.experiments ?? []).length === 0 && (
          <p className="text-[10px]" style={{ color: DIM }}>Empty — every KEEP and REJECT lands here, including sealed fails.</p>
        )}
        <div className="max-h-[220px] overflow-y-auto">
          {(snap?.journal.experiments ?? []).slice(0, 16).map(e => (
            <p key={e.id} className="text-[10px] font-mono-data" style={{ color: tone(e.verdict === 'PASS' || e.verdict === 'SEALED_OK' ? 'PASS' : 'REJECT') }}>
              #{e.id} {e.version} {e.verdict}
              {e.failureLabels.length ? ` · ${e.failureLabels.join(',')}` : ''}
              {e.reasons.length ? ` · ${e.reasons.join(',')}` : ''} — {e.hypothesis}
            </p>
          ))}
        </div>
        {snap?.cadence.reviews[0] && (
          <p className="text-[10px] mt-2" style={{ color: MUTED }}>
            Monthly: double {snap.cadence.reviews[0].doubleId ?? '—'}
            {snap.cadence.reviews[0].retireId ? ` · retire ${snap.cadence.reviews[0].retireId}` : ''}
            {snap.cadence.reviews[0].skipped ? ` · ${snap.cadence.reviews[0].skipped}` : ''}
          </p>
        )}
        {snap?.cadence.lastNightlyAt && (
          <p className="text-[10px] mt-1" style={{ color: DIM }}>
            Nightly file {snap.cadence.lastNightlyAt.slice(0, 16).replace('T', ' ')}
            {snap.cadence.files[0]?.catchupDates.length
              ? ` · caught up ${snap.cadence.files[0].catchupDates.length} missed night(s)`
              : ''}
          </p>
        )}
      </Kaart>
    </div>
  );
}
