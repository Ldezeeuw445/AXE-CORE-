/**
 * De achtstaps bedrijfslus uit de Grok 24/7-gids, als labels op wat AXE
 * al doet — niet als tweede motor.
 *
 * LISTEN / SCAN = universe-rol (data freshness).
 * ANALYZE = signal-rol.
 * RISK = risk-rol.
 * DECIDE = keten tot en met risk.
 * ALERT/EXECUTE = paper-executor (nooit live).
 * MONITOR = paper-vs-hold + drift.
 * LEARN = één verbetercyclus.
 *
 * AI mag interpreteren; deze stappen beslissen. Een ontbrekende stap is
 * SKIP, geen stille doorgang.
 */

import type { DriftAlarm } from './drift';
import type { HoldComparison } from './paperMonitor';
import { mayPaperFill } from './roles';
import type { RoleVerdict } from './types';
import type { CycleResult } from './loop';

export const OPERATING_STEPS = [
  'listen', 'scan', 'analyze', 'risk', 'decide', 'execute', 'monitor', 'learn',
] as const;

export type OperatingStep = (typeof OPERATING_STEPS)[number];

export interface StepVerdict {
  step: OperatingStep;
  status: 'PASS' | 'SKIP' | 'REJECT' | 'UNKNOWN';
  reason: string;
}

export function mapRolesToSteps(roles: readonly RoleVerdict[]): StepVerdict[] {
  const u = roles.find(r => r.id === 'universe');
  const s = roles.find(r => r.id === 'signal');
  const k = roles.find(r => r.id === 'risk');
  const x = roles.find(r => r.id === 'executor');
  const decideStatus = k?.status === 'PASS' ? 'PASS' : (k?.status ?? 'SKIP');
  return [
    { step: 'listen', status: u?.status ?? 'SKIP', reason: u?.reason ?? 'universe role missing' },
    { step: 'scan', status: u?.status ?? 'SKIP', reason: u?.reason ?? 'universe role missing' },
    { step: 'analyze', status: s?.status ?? 'SKIP', reason: s?.reason ?? 'signal role missing' },
    { step: 'risk', status: k?.status ?? 'SKIP', reason: k?.reason ?? 'risk role missing' },
    { step: 'decide', status: decideStatus, reason: k?.reason ?? 'no risk verdict' },
    { step: 'execute', status: x?.status ?? 'SKIP', reason: x?.reason ?? 'executor role missing' },
  ];
}

export function withMonitorAndLearn(
  prefix: readonly StepVerdict[],
  monitor: { comparison: HoldComparison | null; alarms: readonly DriftAlarm[] },
  learn: CycleResult | null,
): StepVerdict[] {
  const mon: StepVerdict = !monitor.comparison && monitor.alarms.length === 0
    ? { step: 'monitor', status: 'SKIP', reason: 'no paper equity yet to compare with hold' }
    : monitor.alarms.length
      ? { step: 'monitor', status: 'REJECT', reason: monitor.alarms.map(a => a.detail).join('; ') }
      : { step: 'monitor', status: 'PASS', reason: monitor.comparison?.note ?? 'no drift alarm' };
  const ln: StepVerdict = !learn
    ? { step: 'learn', status: 'SKIP', reason: 'improvement cycle not run this tick' }
    : learn.verdict === 'KEEP'
      ? { step: 'learn', status: 'PASS', reason: `kept ${learn.promotedToPaper}: ${learn.why}` }
      : learn.verdict === 'NO_HYPOTHESIS'
        ? { step: 'learn', status: 'SKIP', reason: learn.reasons[0] ?? 'no hypothesis' }
        : { step: 'learn', status: 'REJECT', reason: learn.reasons.join(', ') || learn.verdict };
  return [...prefix, mon, ln];
}

export function executeAllowed(steps: readonly StepVerdict[]): boolean {
  const exec = steps.find(s => s.step === 'execute');
  return exec?.status === 'PASS';
}

export { mayPaperFill };
