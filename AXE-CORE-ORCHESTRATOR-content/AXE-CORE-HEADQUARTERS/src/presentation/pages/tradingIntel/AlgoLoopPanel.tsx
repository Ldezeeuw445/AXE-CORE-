/**
 * De verbeterlus, het journaal, de poorten en de promotiestage — op de
 * Funnel-tab, naast het cyclusjournaal, omdat dat al "wat deed de cyclus"
 * is. Geen nieuwe tab: de desk heeft er dertien.
 *
 * Paper/demo only. De Approve-knop promoveert de regelkaart voor AXE Core,
 * niet naar de twee Upcomers live-accounts.
 */
import { useCallback, useEffect, useState } from 'react';
import { RefreshCw, FlaskConical } from 'lucide-react';
import { WidgetCard } from '@/presentation/components/widgets/WidgetCard';
import { meaningVar } from '@/domain/meaning';
import { EVAL_GATES, ROLE_LABELS, type EvalGate, type RoleStatus } from '@/domain/tradingIntel/algoLoop/types';
import { currentAt, stageOf } from '@/domain/tradingIntel/algoLoop/promotion';
import {
  loadAlgoLoop, runAlgoLoopNow, approvePaperCard, rollbackPaper, requestLivePromotion,
  decideWeeklyChange, tickCadence,
  type AlgoLoopSnapshot,
} from '@/application/tradingIntel/algoLoopService';
import { PIPELINE_STAGES } from '@/domain/tradingIntel/algoLoop/ideaCard';

const STATUS_MEANING: Record<RoleStatus | 'PASS' | 'REJECT' | 'KEEP' | 'NO_HYPOTHESIS' | 'SEALED_REFUSED', 'happened' | 'broken' | 'budget' | 'idle'> = {
  PASS: 'happened',
  KEEP: 'happened',
  REJECT: 'broken',
  SKIP: 'idle',
  UNKNOWN: 'budget',
  NO_HYPOTHESIS: 'idle',
  SEALED_REFUSED: 'budget',
};

function tone(status: string): string {
  return meaningVar(STATUS_MEANING[status as keyof typeof STATUS_MEANING] ?? 'idle');
}

function GateRow({ id, ok }: { id: EvalGate; ok: boolean | undefined }) {
  const label = ok === true ? 'PASS' : ok === false ? 'REJECT' : 'NOT RUN';
  return (
    <div className="flex items-center gap-2 text-[10px]">
      <span className="w-28 font-mono-data" style={{ color: 'rgba(255,255,255,0.45)' }}>{id}</span>
      <span style={{ color: tone(ok === true ? 'PASS' : ok === false ? 'REJECT' : 'UNKNOWN') }}>{label}</span>
    </div>
  );
}

export function AlgoLoopPanel() {
  const [snap, setSnap] = useState<AlgoLoopSnapshot | null>(null);
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);
  const [approver, setApprover] = useState('');
  const [error, setError] = useState<string | null>(null);

  const load = useCallback(async () => {
    setLoading(true);
    try { setSnap(await loadAlgoLoop()); setError(null); }
    catch (e) { setError(e instanceof Error ? e.message : String(e)); }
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

  const paper = snap ? currentAt(snap.registry, 'paper') : null;
  const promoted = snap ? currentAt(snap.registry, 'promoted') : null;
  const last = snap?.journal.experiments[0];
  const checks = last?.checks ?? last?.record?.checks ?? {};

  return (
    <WidgetCard
      title="AXE Algo loop"
      headerAction={
        <button type="button" onClick={() => void load()} className="flex items-center gap-1 text-[10px]" style={{ color: 'rgba(255,255,255,0.45)' }}>
          <RefreshCw size={10} className={loading ? 'animate-spin' : ''} />
          {snap ? `${snap.journal.experiments.length} experiments` : 'load'}
        </button>
      }
    >
      <p className="text-[10px] mb-2" style={{ color: 'rgba(255,255,255,0.35)' }}>
        One bounded change, nine frozen gates, paper only. Criteria are locked before a run.
        The builder does not verify; nothing here can place a live order or touch the
        Upcomers accounts. Promotion past paper, weekly skill changes, and anything that
        spends money need your name.
      </p>

      {snap && (
        <div className="flex flex-wrap gap-x-4 gap-y-1 text-[10px] mb-2">
          <span>stage <span style={{ color: 'var(--text-primary)' }}>{promoted ? 'promoted' : paper ? 'paper' : stageOf(snap.registry, snap.currentVersion) ?? 'research'}</span></span>
          <span>card <span className="font-mono-data" style={{ color: 'var(--text-primary)' }}>{snap.current.atrMultiple}×ATR / {snap.current.rewardRisk ?? '—'}R{snap.current.volMax != null ? ` / vol ${snap.current.volMax}` : ''}</span></span>
          <span>version <span className="font-mono-data">{snap.currentVersion}</span></span>
        </div>
      )}

      {snap?.blocker !== 'none' && snap?.blockerDetail && (
        <p className="text-[11px] mb-2" style={{ color: meaningVar('budget') }}>
          {snap.blockerDetail}
        </p>
      )}

      {snap?.lastCycle.verdict && (
        <p className="text-[11px] mb-2" style={{ color: tone(snap.lastCycle.verdict) }}>
          Last cycle: {snap.lastCycle.verdict}
          {snap.lastCycle.why ? ` — ${snap.lastCycle.why}` : ''}
          {snap.lastCycle.reasons.length ? ` (${snap.lastCycle.reasons.join(', ')})` : ''}
        </p>
      )}

      <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
        <div>
          <p className="text-[9px] uppercase tracking-wider mb-1" style={{ color: 'rgba(255,255,255,0.3)' }}>Gates</p>
          {EVAL_GATES.map(g => <GateRow key={g} id={g} ok={checks[g]} />)}
        </div>
        <div>
          <p className="text-[9px] uppercase tracking-wider mb-1" style={{ color: 'rgba(255,255,255,0.3)' }}>Roles this cycle</p>
          {(snap?.lastRoles ?? []).map(r => (
            <div key={r.id} className="flex gap-2 text-[10px]">
              <span className="w-28" style={{ color: 'rgba(255,255,255,0.45)' }}>{ROLE_LABELS[r.id]}</span>
              <span style={{ color: tone(r.status) }}>{r.status}</span>
              <span style={{ color: 'rgba(255,255,255,0.4)' }}>{r.reason}</span>
            </div>
          ))}
          {!snap?.lastRoles.length && (
            <p className="text-[10px]" style={{ color: 'rgba(255,255,255,0.35)' }}>No cycle roles yet — they appear as the autopilot runs.</p>
          )}
        </div>
      </div>

      {snap?.lastComparison && (
        <p className="text-[10px] mt-2" style={{ color: 'rgba(255,255,255,0.5)' }}>
          Paper vs hold: agent {snap.lastComparison.agentReturnPct.toFixed(2)}% · hold {snap.lastComparison.holdReturnPct.toFixed(2)}%
          {' '}({snap.lastComparison.note})
        </p>
      )}

      {snap?.lastAlarms.length ? (
        <p className="text-[10px] mt-1" style={{ color: meaningVar('broken') }}>
          Drift: {snap.lastAlarms.map(a => a.detail).join(' · ')}
        </p>
      ) : null}

      {snap?.pipeline.cards.length ? (
        <div className="mt-3">
          <p className="text-[9px] uppercase tracking-wider mb-1" style={{ color: 'rgba(255,255,255,0.3)' }}>Idea pipeline</p>
          <div className="flex flex-wrap gap-x-3 gap-y-1 text-[10px]">
            {PIPELINE_STAGES.map(stage => {
              const n = snap.pipeline.cards.filter(c => c.stage === stage).length;
              if (!n) return null;
              return <span key={stage}>{stage} {n}</span>;
            })}
          </div>
          {snap.pipeline.cards.slice(0, 4).map(c => (
            <p key={c.id} className="text-[10px] mt-1" style={{ color: 'rgba(255,255,255,0.5)' }}>
              {c.id} · {c.stage} · w{c.weight}
              {c.holdoutFailed ? ' · hold-out retired' : ''}
              {c.warnings.length ? ` · ${c.warnings.length} warning${c.warnings.length > 1 ? 's' : ''}` : ''}
              {c.warnings[0] ? ` — ${c.warnings[0].text}` : ''}
            </p>
          ))}
        </div>
      ) : null}

      {snap?.lastLadder && (
        <div className="mt-2">
          <p className="text-[9px] uppercase tracking-wider mb-1" style={{ color: 'rgba(255,255,255,0.3)' }}>V1–V6 + P</p>
          {snap.lastLadder.rows.map(r => (
            <div key={r.stage} className="flex gap-2 text-[10px]">
              <span className="w-8 font-mono-data" style={{ color: 'rgba(255,255,255,0.45)' }}>{r.stage}</span>
              <span style={{ color: tone(r.mark === 'PASS' ? 'PASS' : r.mark === 'FAIL' ? 'REJECT' : r.mark === 'WARN' ? 'UNKNOWN' : 'SKIP') }}>{r.mark}</span>
              <span style={{ color: 'rgba(255,255,255,0.4)' }}>{r.detail}</span>
            </div>
          ))}
        </div>
      )}

      {snap?.cadence.proposals.some(p => p.status === 'pending') && (
        <div className="mt-2">
          <p className="text-[9px] uppercase tracking-wider mb-1" style={{ color: 'rgba(255,255,255,0.3)' }}>Weekly proposals — approve one by one</p>
          {snap.cadence.proposals.filter(p => p.status === 'pending').slice(0, 4).map(p => (
            <div key={p.id} className="flex flex-wrap items-center gap-2 text-[10px] mb-1">
              <span style={{ color: 'rgba(255,255,255,0.55)' }}>{p.text}</span>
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
                style={{ color: meaningVar('happened'), border: '1px solid rgba(255,255,255,0.12)' }}
              >
                Approve
              </button>
            </div>
          ))}
        </div>
      )}

      {snap?.cadence.reviews[0] && (
        <p className="text-[10px] mt-2" style={{ color: 'rgba(255,255,255,0.45)' }}>
          Monthly: double {snap.cadence.reviews[0].doubleId ?? '—'}
          {snap.cadence.reviews[0].retireId ? ` · retire ${snap.cadence.reviews[0].retireId}` : ''}
          {snap.cadence.reviews[0].skipped ? ` · ${snap.cadence.reviews[0].skipped}` : ''}
        </p>
      )}

      {snap?.cadence.lastNightlyAt && (
        <p className="text-[10px] mt-1" style={{ color: 'rgba(255,255,255,0.35)' }}>
          Nightly file {snap.cadence.lastNightlyAt.slice(0, 16).replace('T', ' ')}
          {snap.cadence.files[0]?.catchupDates.length
            ? ` · caught up ${snap.cadence.files[0].catchupDates.length} missed night(s)`
            : ''}
        </p>
      )}

      <div className="mt-2 max-h-[200px] overflow-y-auto">
        {(snap?.journal.experiments ?? []).slice(0, 12).map(e => (
          <p key={e.id} className="text-[10px] font-mono-data" style={{ color: tone(e.verdict === 'PASS' || e.verdict === 'SEALED_OK' ? 'PASS' : 'REJECT') }}>
            #{e.id} {e.version} {e.verdict}{e.reasons.length ? ` · ${e.reasons.join(',')}` : ''} — {e.hypothesis}
          </p>
        ))}
      </div>

      {error && <p className="text-[11px] mt-2" style={{ color: meaningVar('broken') }}>{error}</p>}

      <div className="flex flex-wrap items-center gap-2 mt-3">
        <button
          type="button"
          onClick={() => void run()}
          disabled={busy}
          className="flex items-center gap-1 text-[11px] px-2 py-1 rounded"
          style={{ color: 'var(--text-primary)', border: '1px solid rgba(255,255,255,0.12)' }}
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
          style={{ color: 'rgba(255,255,255,0.7)', border: '1px solid rgba(255,255,255,0.12)' }}
        >
          File last night
        </button>
        {(paper && !promoted) || snap?.cadence.proposals.some(p => p.status === 'pending') ? (
          <input
            value={approver}
            onChange={e => setApprover(e.target.value)}
            placeholder="Your name (not an agent)"
            className="text-[11px] bg-transparent px-2 py-1 rounded"
            style={{ border: '1px solid rgba(255,255,255,0.12)', color: 'var(--text-primary)' }}
          />
        ) : null}
        {paper && !promoted && (
          <button
            type="button"
            onClick={() => void approve()}
            disabled={busy || !approver.trim()}
            className="text-[11px] px-2 py-1 rounded"
            style={{ color: meaningVar('happened'), border: '1px solid rgba(255,255,255,0.12)' }}
          >
            Approve paper card
          </button>
        )}
        <button
          type="button"
          onClick={() => void roll()}
          disabled={busy}
          className="text-[11px] px-2 py-1 rounded"
          style={{ color: 'rgba(255,255,255,0.45)', border: '1px solid rgba(255,255,255,0.08)' }}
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
    </WidgetCard>
  );
}
