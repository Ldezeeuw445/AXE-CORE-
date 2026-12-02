/**
 * Account- en databron-naad van de verbeterlus.
 *
 * De lus plaatst nergens een brokerorder. Drie venues, expres naast elkaar
 * zodat Luka hetzelfde scherm voor elk account kan gebruiken zonder dat een
 * live-pad per ongeluk ontstaat:
 *
 *   internal-paper  — altijd beschikbaar; simulatorfills in een paperboek
 *   metaapi-demo    — demo MT5 via MetaAPI; prijzen via historyService,
 *                     fills blijven in het paperboek van dát account
 *   alpaca-paper    — gereserveerd. AXE Core heeft geen Alpaca-gateway
 *                     (orders en prijzen lopen via MetaAPI/MT5). Niet faken.
 *
 * Live/funded — inclusief de twee Upcomers-accounts — wordt geweigerd vóór
 * er een cyclus start. Unknown telt als live, dezelfde fail-closed regel
 * als ruleCardForEnvironment.
 */

export const INTERNAL_PAPER_ID = 'internal-paper';
export const ALPACA_PAPER_ID = 'alpaca-paper';

export const VENUE_KINDS = ['internal-paper', 'metaapi-demo', 'alpaca-paper'] as const;
export type VenueKind = (typeof VENUE_KINDS)[number];

export type VenueEnvironment = 'paper' | 'demo' | 'live' | null;

export interface AlgoLoopTarget {
  venueKind: VenueKind;
  accountId: string;
  label: string;
  symbol: string;
  timeframe: string;
  strategy: string;
  environment: VenueEnvironment;
}

export const DEFAULT_TARGET: AlgoLoopTarget = {
  venueKind: 'internal-paper',
  accountId: INTERNAL_PAPER_ID,
  label: 'Internal paper',
  symbol: 'XAUUSD',
  timeframe: 'h1',
  strategy: 'mean-reversion',
  environment: 'paper',
};

/** Evaluator warmup + drie tijdssplits: onder de 220 bars is de poort MISSING_DATA. */
export const LOOP_MIN_BARS = 220;
/** Wat we de history-service vragen, zodat 220 overblijft na sanity-filters. */
export const LOOP_FETCH_BARS = 300;

export function targetKey(t: Pick<AlgoLoopTarget, 'accountId' | 'symbol' | 'timeframe'>): string {
  return `${t.accountId}|${t.symbol}|${t.timeframe}`;
}

export const ALPACA_BLOCKER =
  'Alpaca paper has no gateway in AXE Core. Broker prices and orders go through MetaAPI (MT5). Linking Alpaca would need an Alpaca API client, a paper-only order path, and a mapping from AXE pair ids to Alpaca symbols — none of that exists here.';

export interface VenueCandidate {
  venueKind: VenueKind;
  accountId: string;
  label: string;
  environment: VenueEnvironment;
  allowed: boolean;
  reason: string;
}

export interface AlgoPaperFill {
  accountId: string;
  symbol: string;
  timeframe: string;
  side: 'buy' | 'sell';
  entryTime: string;
  exitTime: string;
  entryPrice: number;
  exitPrice: number;
  pnl: number;
  lots: number;
  venueKind: VenueKind;
  /** Altijd simulator: deze lus stuurt geen MT5/Alpaca-order. */
  note: string;
}

const UPCOMERS_RE = /\bupcomers\b/i;

export function classifyAccount(input: {
  id: string;
  label: string;
  environment?: 'demo' | 'live' | null;
  serverOrProvider?: string | null;
}): VenueCandidate {
  const blob = `${input.label} ${input.serverOrProvider ?? ''}`;
  if (UPCOMERS_RE.test(blob) || input.environment === 'live') {
    return {
      venueKind: 'metaapi-demo',
      accountId: input.id,
      label: input.label,
      environment: 'live',
      allowed: false,
      reason: 'live/funded — the loop never routes here (Upcomers included)',
    };
  }
  if (input.environment === 'demo') {
    return {
      venueKind: 'metaapi-demo',
      accountId: input.id,
      label: input.label,
      environment: 'demo',
      allowed: true,
      reason: 'demo MT5 — prices from MetaAPI/TwelveData, fills stay in this account\'s paper book',
    };
  }
  return {
    venueKind: 'metaapi-demo',
    accountId: input.id,
    label: input.label,
    environment: null,
    allowed: false,
    reason: 'account environment unknown — treated as live, loop will not run on it',
  };
}

export function alpacaVenue(): VenueCandidate {
  return {
    venueKind: 'alpaca-paper',
    accountId: ALPACA_PAPER_ID,
    label: 'Alpaca paper',
    environment: 'paper',
    allowed: false,
    reason: ALPACA_BLOCKER,
  };
}

export function internalPaperVenue(): VenueCandidate {
  return {
    venueKind: 'internal-paper',
    accountId: INTERNAL_PAPER_ID,
    label: 'Internal paper',
    environment: 'paper',
    allowed: true,
    reason: 'simulator paper book — no broker order',
  };
}

/**
 * Weigering vóór de cyclus. Zelfs als iemand bars injecteert, gaat een
 * live-target niet door: de naad is de poort, niet de databron.
 */
export function paperVenueBlocker(target: AlgoLoopTarget): string | null {
  if (target.venueKind === 'alpaca-paper') return ALPACA_BLOCKER;
  if (target.venueKind === 'internal-paper') return null;
  if (target.environment === 'live' || UPCOMERS_RE.test(target.label)) {
    return `refused: ${target.label} is live/funded — the loop never sends orders there`;
  }
  if (target.environment !== 'demo') {
    return `refused: ${target.label} environment is ${target.environment ?? 'unknown'} — treated as live`;
  }
  return null;
}

export function candidateToTarget(
  c: VenueCandidate,
  rest: Pick<AlgoLoopTarget, 'symbol' | 'timeframe' | 'strategy'>,
): AlgoLoopTarget {
  return {
    venueKind: c.venueKind,
    accountId: c.accountId,
    label: c.label,
    environment: c.environment,
    ...rest,
  };
}

export const SIMULATOR_FILL_NOTE = 'simulator fill — no broker order sent';
