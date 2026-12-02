/**
 * Champ Mack Loop, vertaald naar AXE Algo.
 *
 * Nachtelijk: file wat er binnenkwam (trades + beslissingen), haalt een
 * gemiste nacht in. Wekelijks: stel wijzigingen voor uit de notities;
 * Luka keurt ze één voor één goed. Maandelijks: rangschik, retireer de
 * slechtste paper-strategie, verdubbel het gewicht van de beste. Niets
 * hiervan raakt live of geeft geld uit.
 */

import { DESK_SETTINGS } from './deskSettings';
import { isAgentActor } from './separation';
import type { Lesson } from './types';

export type CadenceKind = 'nightly' | 'weekly' | 'monthly';

export interface DaySlice {
  date: string;
  decisions: { id: string; headline: string; status: string }[];
  trades: { id: string; symbol: string; pnl: number | null }[];
}

export interface NightlyFile {
  date: string;
  filed: DaySlice;
  catchupDates: string[];
}

export interface WeeklyProposal {
  id: string;
  text: string;
  kind: 'rule' | 'skill';
  status: 'pending' | 'approved' | 'rejected';
  approver: string | null;
  at: string;
}

export interface MonthlyReview {
  at: string;
  ranking: { id: string; score: number; weight: number }[];
  retireId: string | null;
  doubleId: string | null;
  skipped: string | null;
}

export interface CadenceState {
  lastNightlyAt: string | null;
  lastWeeklyAt: string | null;
  lastMonthlyAt: string | null;
  files: NightlyFile[];
  proposals: WeeklyProposal[];
  reviews: MonthlyReview[];
}

export function emptyCadence(): CadenceState {
  return {
    lastNightlyAt: null, lastWeeklyAt: null, lastMonthlyAt: null,
    files: [], proposals: [], reviews: [],
  };
}

export function due(kind: CadenceKind, lastAt: string | null, nowMs: number): boolean {
  if (!lastAt) return true;
  const t = Date.parse(lastAt);
  if (!Number.isFinite(t)) return true;
  const span = kind === 'nightly'
    ? DESK_SETTINGS.cadence.nightlyMs
    : kind === 'weekly'
      ? DESK_SETTINGS.cadence.weeklyMs
      : DESK_SETTINGS.cadence.monthlyMs;
  return nowMs - t >= span;
}

function ymd(ms: number): string {
  return new Date(ms).toISOString().slice(0, 10);
}

function datesBetween(fromIso: string | null, toIso: string): string[] {
  const end = Date.parse(toIso);
  if (!Number.isFinite(end)) return [];
  const start = fromIso ? Date.parse(fromIso) : end;
  if (!Number.isFinite(start) || end <= start) return [];
  const out: string[] = [];
  for (let t = start + DESK_SETTINGS.cadence.nightlyMs; t < end; t += DESK_SETTINGS.cadence.nightlyMs) {
    out.push(ymd(t));
  }
  return out;
}

export function fileNightly(
  state: CadenceState,
  slice: DaySlice,
  at: string,
): CadenceState {
  const catchupDates = datesBetween(state.lastNightlyAt, at);
  const filed: NightlyFile = { date: slice.date, filed: slice, catchupDates };
  return {
    ...state,
    lastNightlyAt: at,
    files: [filed, ...state.files].slice(0, 40),
  };
}

export function proposeWeekly(
  state: CadenceState,
  lessons: readonly Lesson[],
  at: string,
): CadenceState {
  const pending = lessons
    .filter(l => l.weight >= 0.3)
    .slice(0, 5)
    .map((l, i) => ({
      id: `w-${at.slice(0, 10)}-${i + 1}`,
      text: `Stop repeating ${l.label.toLowerCase().replace(/_/g, ' ')}: ${l.evidence}`.slice(0, 240),
      kind: 'skill' as const,
      status: 'pending' as const,
      approver: null,
      at,
    }));
  return {
    ...state,
    lastWeeklyAt: at,
    proposals: [...pending, ...state.proposals].slice(0, 40),
  };
}

export function decideWeekly(
  state: CadenceState,
  id: string,
  approver: string,
  accept: boolean,
): CadenceState {
  if (!approver.trim() || isAgentActor(approver)) {
    throw new Error('WEEKLY_NEEDS_NAMED_HUMAN');
  }
  const hit = state.proposals.find(p => p.id === id);
  if (!hit || hit.status !== 'pending') throw new Error(`unknown pending proposal ${id}`);
  return {
    ...state,
    proposals: state.proposals.map(p => p.id === id
      ? { ...p, status: accept ? 'approved' : 'rejected', approver: approver.trim() }
      : p),
  };
}

export interface RankedStrategy {
  id: string;
  score: number;
  weight: number;
  /** Alleen paper/demo-kaarten. Live bestaat hier niet. */
  paper: boolean;
}

/**
 * Rangschik paper-strategieën. Retireer de slechtste (als er minstens twee
 * zijn), verdubbel het gewicht van de beste. Eén overblijver wordt niet
 * gekilled — anders staat de desk leeg.
 */
export function monthlyRank(
  state: CadenceState,
  strategies: readonly RankedStrategy[],
  at: string,
): { state: CadenceState; review: MonthlyReview } {
  const paper = strategies.filter(s => s.paper);
  const ranking = [...paper].sort((a, b) => b.score - a.score).map(s => ({
    id: s.id, score: s.score, weight: s.weight,
  }));
  let retireId: string | null = null;
  let doubleId: string | null = null;
  let skipped: string | null = null;
  if (ranking.length === 0) {
    skipped = 'no paper strategies to rank';
  } else if (ranking.length === 1) {
    doubleId = ranking[0].id;
    skipped = 'only one paper strategy — not retired';
  } else {
    doubleId = ranking[0].id;
    retireId = ranking[ranking.length - 1].id;
  }
  const review: MonthlyReview = { at, ranking, retireId, doubleId, skipped };
  return {
    state: { ...state, lastMonthlyAt: at, reviews: [review, ...state.reviews].slice(0, 24) },
    review,
  };
}
