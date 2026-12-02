/**
 * Niemand beoordeelt zijn eigen werk.
 *
 * ATH: de builder verifieert niet, de optimizer oordeelt niet. Champ Mack:
 * niets geeft geld uit of bereikt een klant zonder de eigenaar. Live-orders
 * en spending zijn hier dezelfde lijn — alleen een named human, en live
 * blijft sowieso geweigerd.
 */

export const DESK_ACTIONS = [
  'build', 'verify', 'optimize', 'judge', 'promote-live', 'spend',
] as const;
export type DeskAction = (typeof DESK_ACTIONS)[number];

const AGENT = new Set([
  'builder', 'optimizer', 'verifier', 'quant', 'analyst', 'scout', 'designer',
  'research', 'evaluation', 'critic', 'orchestrator', 'monitor', 'risk_engine',
  'system', 'axe-algo', 'autopilot', 'loop', 'portfolio-manager', 'head-of-desk',
]);

const FORBIDDEN: Record<string, ReadonlySet<DeskAction>> = {
  builder: new Set(['verify', 'judge', 'promote-live', 'spend']),
  optimizer: new Set(['judge', 'verify', 'promote-live', 'spend']),
  verifier: new Set(['build', 'optimize', 'promote-live', 'spend']),
  quant: new Set(['build', 'verify', 'promote-live', 'spend']),
};

export function isAgentActor(actor: string): boolean {
  return AGENT.has(actor.trim().toLowerCase());
}

export function mayPerform(actor: string, action: DeskAction): boolean {
  const who = actor.trim().toLowerCase();
  if (action === 'promote-live' || action === 'spend') return false;
  if (!who) return false;
  const blocked = FORBIDDEN[who];
  if (blocked?.has(action)) return false;
  return true;
}

export function assertMayPerform(actor: string, action: DeskAction): void {
  if (!mayPerform(actor, action)) {
    throw new Error(`SEPARATION: ${actor || '(empty)'} may not ${action}`);
  }
}
