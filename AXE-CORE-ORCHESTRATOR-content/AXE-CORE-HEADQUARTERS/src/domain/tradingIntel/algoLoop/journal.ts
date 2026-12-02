/**
 * Experimentjournaal + lessen die verouderen.
 *
 * Elke poging telt, ook een REJECT — anders verdwijnt precies wat de lus
 * niet mag herhalen. De trial-teller komt hier vandaan, zodat een voorsteller
 * de geluksbar niet kan resetten. Lessen zonder vers bewijs zakken weg
 * (AutoResearchClaw: decaying lessons).
 */

import { chainHash, fingerprint } from './hash';
import { HARNESS_ID, type ExperimentRecord, type FailureLabel, type Lesson } from './types';
import type { EvalRecord } from './types';

const HALF_LIFE_DAYS = 14;
const DROP_WEIGHT = 0.08;

export interface JournalState {
  nextId: number;
  experiments: ExperimentRecord[];
  lessons: Lesson[];
}

export function emptyJournal(): JournalState {
  return { nextId: 1, experiments: [], lessons: [] };
}

export function trialsFor(journal: JournalState, dataset: string): number {
  return journal.experiments.filter(e => e.dataset === dataset).length;
}

export function appendExperiment(
  journal: JournalState,
  input: {
    version: string;
    parent: string | null;
    hypothesis: string;
    record: EvalRecord;
    at?: string;
  },
): { journal: JournalState; entry: ExperimentRecord } {
  const prev = journal.experiments[0] ?? null;
  const at = input.at ?? new Date().toISOString();
  const trialNo = trialsFor(journal, input.record.dataset) + 1;
  const entry: ExperimentRecord = {
    id: journal.nextId,
    version: input.version,
    parent: input.parent,
    dataset: input.record.dataset,
    trialNo,
    harness: HARNESS_ID,
    params: input.record.params,
    hypothesis: input.hypothesis.slice(0, 240),
    verdict: input.record.verdict,
    reasons: input.record.reasons,
    failureLabels: input.record.failureLabels,
    valSharpe: input.record.val.sharpe,
    valNet: input.record.val.netReturn,
    trades: input.record.val.trades,
    luckBar: input.record.luckBar,
    checks: { ...input.record.checks },
    record: input.record,
    prevHash: prev?.hash ?? null,
    hash: '',
    at,
  };
  entry.hash = chainHash(entry.prevHash, {
    id: entry.id, version: entry.version, dataset: entry.dataset, verdict: entry.verdict, reasons: entry.reasons,
  });
  return {
    journal: { nextId: journal.nextId + 1, experiments: [entry, ...journal.experiments], lessons: journal.lessons },
    entry,
  };
}

export function appendSealed(
  journal: JournalState,
  input: { version: string; dataset: string; ok: boolean; at?: string },
): JournalState {
  const prev = journal.experiments[0] ?? null;
  const at = input.at ?? new Date().toISOString();
  const entry: ExperimentRecord = {
    id: journal.nextId,
    version: input.version,
    parent: null,
    dataset: input.dataset,
    trialNo: 0,
    harness: HARNESS_ID,
    params: { atrMultiple: 1.5, rewardRisk: 1.5, volMax: null },
    hypothesis: 'sealed test',
    verdict: input.ok ? 'SEALED_OK' : 'SEALED_FAIL',
    reasons: [],
    failureLabels: input.ok ? [] : ['SEALED_FAIL'],
    valSharpe: 0, valNet: 0, trades: 0, luckBar: 0, checks: {}, record: null,
    prevHash: prev?.hash ?? null,
    hash: '',
    at,
  };
  entry.hash = chainHash(entry.prevHash, { id: entry.id, verdict: entry.verdict, version: entry.version });
  return { nextId: journal.nextId + 1, experiments: [entry, ...journal.experiments], lessons: journal.lessons };
}

export function rememberFailure(
  journal: JournalState,
  labels: readonly FailureLabel[],
  evidence: string,
  at = new Date().toISOString(),
): JournalState {
  let lessons = [...journal.lessons];
  for (const label of labels) {
    const existing = lessons.find(l => l.label === label);
    if (existing) {
      lessons = lessons.map(l => l.label === label
        ? { ...l, lastSeenAt: at, weight: 1, evidence: evidence.slice(0, 240) }
        : l);
    } else {
      lessons = [{
        id: fingerprint({ label, at }),
        label, text: label.replace(/_/g, ' ').toLowerCase(),
        evidence: evidence.slice(0, 240), createdAt: at, lastSeenAt: at, weight: 1,
      }, ...lessons];
    }
  }
  return { ...journal, lessons };
}

export function decayLessons(lessons: readonly Lesson[], nowIso: string): Lesson[] {
  const now = Date.parse(nowIso);
  return lessons.map(l => {
    const ageDays = Math.max(0, (now - Date.parse(l.lastSeenAt)) / 86_400_000);
    const weight = l.weight * Math.pow(0.5, ageDays / HALF_LIFE_DAYS);
    return { ...l, weight };
  }).filter(l => l.weight >= DROP_WEIGHT);
}

export function journalFingerprint(journal: JournalState): string {
  return fingerprint(journal.experiments.map(e => [e.id, e.version, e.verdict, e.hash]));
}
