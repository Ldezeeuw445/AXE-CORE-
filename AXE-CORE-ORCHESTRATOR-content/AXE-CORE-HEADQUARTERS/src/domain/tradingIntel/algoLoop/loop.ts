/**
 * Eén verbetercyclus: stel één begrensde wijziging voor, evalueer hem met
 * de bevroren poorten, hou hem alleen als élke poort PASS is, schrijf ook
 * de mislukkingen op.
 *
 * Bereikt hoogstens paper. Promoted vraagt een mens. Live bestaat niet.
 */

import type { LabBar } from '@/domain/tradingIntel/strategyLab/simulate';
import { evaluate, SealedTest, SealedTestBurned, datasetId, type EvaluateInput } from './evaluator';
import { appendExperiment, appendSealed, rememberFailure, trialsFor, type JournalState } from './journal';
import {
  PromotionRefused, promoteToPaper, promoteValidated, registerCandidate,
  type RegistryState,
} from './promotion';
import { diagnose, proposeOne } from './proposal';
import { cardKey } from './ruleCard';
import type { FailureLabel, RuleCard, SignalFn } from './types';

export interface LoopState {
  journal: JournalState;
  registry: RegistryState;
  sealed: SealedTest;
  current: RuleCard;
  currentVersion: string;
  nextVersion: number;
}

export interface CycleResult {
  diagnosis: ReturnType<typeof diagnose>;
  proposed: RuleCard | null;
  why: string | null;
  verdict: 'KEEP' | 'REJECT' | 'NO_HYPOTHESIS' | 'SEALED_REFUSED';
  experimentId: number | null;
  reasons: string[];
  promotedToPaper: string | null;
  refused: string | null;
  pinnedUsed: FailureLabel[];
  journal: JournalState;
  registry: RegistryState;
  current: RuleCard;
  currentVersion: string;
}

function nextVer(state: LoopState): string {
  const v = `v${state.nextVersion}`;
  state.nextVersion += 1;
  return v;
}

export function runImprovementCycle(
  state: LoopState,
  bars: readonly LabBar[],
  signal: SignalFn,
  survivorshipFree: boolean,
  pinned: readonly FailureLabel[] = [],
): CycleResult {
  const dataset = datasetId(bars);
  const tried = new Set(state.journal.experiments.map(e => `${e.params.atrMultiple}|${e.params.rewardRisk}|${e.params.volMax}`));
  const diagnosis = diagnose(bars, signal, state.current);
  const proposals = proposeOne(state.current, diagnosis, tried, 1, pinned);
  const base = {
    diagnosis, proposed: null as RuleCard | null, why: null as string | null,
    experimentId: null as number | null, reasons: [] as string[],
    promotedToPaper: null as string | null, refused: null as string | null,
    pinnedUsed: [] as FailureLabel[],
    journal: state.journal, registry: state.registry,
    current: state.current, currentVersion: state.currentVersion,
  };
  if (!proposals.length) {
    return { ...base, verdict: 'NO_HYPOTHESIS', reasons: ['nothing bounded left to try for this diagnosis'] };
  }
  const { card, why, pinned: pinnedUsed } = proposals[0];
  const version = nextVer(state);
  state.registry = registerCandidate(state.registry, version, card, 'loop');
  const nTrials = trialsFor(state.journal, dataset) + 1;
  const rec = evaluate({
    bars, signal, card, nTrials, baseline: state.current, survivorshipFree, full: true,
  } satisfies EvaluateInput);
  const appended = appendExperiment(state.journal, {
    version, parent: state.currentVersion, hypothesis: why, record: rec,
  });
  state.journal = rememberFailure(appended.journal, rec.failureLabels, why);

  if (rec.verdict !== 'PASS') {
    return {
      ...base, proposed: card, why, verdict: 'REJECT', experimentId: appended.entry.id,
      reasons: rec.reasons, pinnedUsed, journal: state.journal, registry: state.registry,
    };
  }

  try {
    state.registry = promoteValidated(state.registry, version, 'loop', true);
    const sealed = state.sealed.look(bars, signal, card);
    state.journal = appendSealed(state.journal, { version, dataset, ok: sealed.ok });
    if (!sealed.ok) {
      return {
        ...base, proposed: card, why, verdict: 'REJECT', experimentId: appended.entry.id,
        reasons: ['sealed test failed'], refused: 'SEALED_TEST_FAILED',
        pinnedUsed, journal: state.journal, registry: state.registry,
      };
    }
    state.registry = promoteToPaper(state.registry, version, 'loop', true);
    state.current = card;
    state.currentVersion = version;
    return {
      ...base, proposed: card, why, verdict: 'KEEP', experimentId: appended.entry.id,
      reasons: [], promotedToPaper: version, pinnedUsed,
      journal: state.journal, registry: state.registry,
      current: card, currentVersion: version,
    };
  } catch (e) {
    const name = e instanceof SealedTestBurned ? 'SealedTestBurned'
      : e instanceof PromotionRefused ? e.message
        : e instanceof Error ? e.message : String(e);
    return {
      ...base, proposed: card, why, verdict: 'SEALED_REFUSED', experimentId: appended.entry.id,
      reasons: [name], refused: name, pinnedUsed, journal: state.journal, registry: state.registry,
    };
  }
}

export function cardFingerprint(card: RuleCard): string {
  return cardKey(card);
}
