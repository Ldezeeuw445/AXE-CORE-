/**
 * Promotieregister: research → validated → paper → promoted.
 *
 * Niets gaat vanzelf naar live. Een automatische actor mag tot paper
 * (na een PASS + sealed look). Daarna is een named human verplicht, en
 * zelfs die human-knop in AXE Core promoveert alleen de paper-regelkaart —
 * geen orderrouting naar een live/funded account.
 *
 * Rollback verlaagt risico, dus een monitor mag hem trekken.
 */

import type { RuleCard, PromotionStage, RegistryEntry } from './types';
import { cardsEqual, validateRuleCard } from './ruleCard';

const AGENT_ACTORS = [
  'research', 'evaluation', 'critic', 'orchestrator', 'monitor',
  'risk_engine', 'system', 'axe-algo', 'autopilot', 'loop',
  'builder', 'optimizer', 'verifier', 'quant', 'analyst', 'scout', 'designer',
  'portfolio-manager', 'head-of-desk',
] as const;

export class PromotionRefused extends Error {
  constructor(why: string) {
    super(why);
    this.name = 'PromotionRefused';
  }
}

export interface RegistryState {
  entries: RegistryEntry[];
  halted: boolean;
  haltWhy: string | null;
}

export function emptyRegistry(): RegistryState {
  return { entries: [], halted: false, haltWhy: null };
}

export function stageOf(reg: RegistryState, version: string): PromotionStage | null {
  const hit = reg.entries.find(e => e.version === version);
  return hit?.toStage ?? null;
}

export function paramsOf(reg: RegistryState, version: string): RuleCard | null {
  const first = [...reg.entries].reverse().find(e => e.version === version);
  return first?.params ?? null;
}

export function currentAt(reg: RegistryState, stage: PromotionStage): string | null {
  const seen = new Set<string>();
  for (const e of reg.entries) {
    if (seen.has(e.version)) continue;
    seen.add(e.version);
    if (e.toStage === stage) return e.version;
  }
  return null;
}

function isAgent(actor: string): boolean {
  return (AGENT_ACTORS as readonly string[]).includes(actor.trim().toLowerCase());
}

function move(
  reg: RegistryState,
  version: string,
  to: PromotionStage,
  actor: string,
  params: RuleCard,
  note: string,
  at: string,
): RegistryState {
  const entry: RegistryEntry = {
    version, params, fromStage: stageOf(reg, version), toStage: to, actor, note, at,
  };
  return { ...reg, entries: [entry, ...reg.entries] };
}

export function registerCandidate(
  reg: RegistryState,
  version: string,
  params: RuleCard,
  actor = 'system',
  at = new Date().toISOString(),
): RegistryState {
  if (stageOf(reg, version)) return reg;
  return move(reg, version, 'research', actor, validateRuleCard(params), 'candidate', at);
}

export function promoteValidated(
  reg: RegistryState,
  version: string,
  actor: string,
  gatesPassed: boolean,
  at = new Date().toISOString(),
): RegistryState {
  const cur = stageOf(reg, version);
  const params = paramsOf(reg, version);
  if (cur !== 'research' || !params) throw new PromotionRefused(`ILLEGAL_MOVE ${cur}->validated`);
  if (!gatesPassed) throw new PromotionRefused('GATES_NOT_PASSED');
  return move(reg, version, 'validated', actor, params, 'all nine gates passed', at);
}

export function promoteToPaper(
  reg: RegistryState,
  version: string,
  actor: string,
  sealedOk: boolean,
  at = new Date().toISOString(),
): RegistryState {
  const cur = stageOf(reg, version);
  const params = paramsOf(reg, version);
  if (cur !== 'validated' || !params) throw new PromotionRefused(`ILLEGAL_MOVE ${cur}->paper`);
  if (!sealedOk) throw new PromotionRefused('SEALED_TEST_FAILED');
  return move(reg, version, 'paper', actor, params, 'sealed look passed', at);
}

/**
 * paper → promoted. Alleen een named human, nooit een agent, nooit live.
 * Promoted betekent: dit is de paper/demo-regelkaart in AXE Core.
 */
export function approvePromoted(
  reg: RegistryState,
  version: string,
  actor: string,
  approver: string,
  at = new Date().toISOString(),
): RegistryState {
  const cur = stageOf(reg, version);
  const params = paramsOf(reg, version);
  if (cur !== 'paper' || !params) throw new PromotionRefused(`ILLEGAL_MOVE ${cur}->promoted`);
  if (isAgent(actor) || isAgent(approver) || !approver.trim()) {
    throw new PromotionRefused('NO_NAMED_HUMAN_APPROVER');
  }
  if (reg.halted) throw new PromotionRefused('SYSTEM_HALTED');
  const prev = currentAt(reg, 'promoted');
  let next = reg;
  if (prev && prev !== version) {
    const old = paramsOf(reg, prev);
    if (old) next = move(next, prev, 'paper', actor, old, `replaced by ${version}`, at);
  }
  return move(next, version, 'promoted', actor, params, `approver=${approver.trim()}`, at);
}

/** Live is geen stage. Elke aanroep weigert, met een reden die Luka kan lezen. */
export function refuseLive(approver?: string): never {
  void approver;
  throw new PromotionRefused(
    'LIVE_DISABLED: nothing in AXE Core auto-promotes to live. Paper/demo only — the two Upcomers live accounts are out of scope.',
  );
}

function previousPromoted(reg: RegistryState): string | null {
  const cur = currentAt(reg, 'promoted');
  for (const e of reg.entries) {
    if (e.version !== cur && e.note.startsWith('replaced by')) return e.version;
  }
  return null;
}

export function rollback(
  reg: RegistryState,
  actor: string,
  why: string,
  at = new Date().toISOString(),
): { registry: RegistryState; restored: string | null } {
  const cur = currentAt(reg, 'promoted') ?? currentAt(reg, 'paper');
  const prev = previousPromoted(reg);
  if (!cur || !prev) return { registry: reg, restored: null };
  const curParams = paramsOf(reg, cur);
  const prevParams = paramsOf(reg, prev);
  if (!curParams || !prevParams) return { registry: reg, restored: null };
  let next = move(reg, cur, 'research', actor, curParams, `faulty: ${why}`, at);
  next = move(next, prev, 'promoted', actor, prevParams, `rollback from ${cur}`, at);
  return { registry: next, restored: prev };
}

export function halt(reg: RegistryState, actor: string, why: string): RegistryState {
  return { ...reg, halted: true, haltWhy: `${actor}: ${why}` };
}

export function resume(reg: RegistryState, actor: string, approver: string): RegistryState {
  if (isAgent(actor) || isAgent(approver) || !approver.trim()) {
    throw new PromotionRefused('RESUME_NEEDS_NAMED_HUMAN');
  }
  return { ...reg, halted: false, haltWhy: null };
}

export function runningMatchesLivePaper(
  reg: RegistryState,
  running: RuleCard,
): boolean {
  const v = currentAt(reg, 'promoted') ?? currentAt(reg, 'paper');
  if (!v) return true;
  const p = paramsOf(reg, v);
  return p != null && cardsEqual(p, running);
}
