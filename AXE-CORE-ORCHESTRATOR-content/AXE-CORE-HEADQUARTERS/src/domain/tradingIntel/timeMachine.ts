/**
 * Time Machine — speel een trade duizenden keren na vóór hij de markt in gaat.
 *
 * Overgenomen uit de day-trader-skill (trader-timemachine): bouw de komende
 * candles opnieuw op uit de eigen recente candles van het instrument, en tel
 * hoe vaak het doel eerst raakt, hoe vaak de stop, en hoe vaak geen van beide.
 *
 * WAT HIJ TOEVOEGT AAN WAT ER AL WAS
 *
 * Het ledger kiest een strategie op zijn backtests: over maanden, over alle
 * soorten markt. Dit kijkt naar DEZE order in DEZE markt: met deze stop en dit
 * doel, gegeven hoe het instrument de laatste candles echt bewoog. Een stop die
 * in een kalme week ruim was, ligt in een wilde week binnen één candle.
 *
 * HOE
 *
 * Elke recente candle wordt een "stap": de gap vanaf de vorige slot, en de
 * high, low en slot als fractie van zijn open. Een pad trekt willekeurige
 * stappen (met teruglegging) en legt ze achter elkaar vanaf de instap. Raken
 * stop en doel in één candle, dan telt de stop (pessimistisch, dezelfde regel
 * als @axe/algo-engine). Een gap voorbij de stop vult op de open.
 *
 * Seeded (mulberry32): dezelfde invoer geeft dezelfde uitkomst, zodat een
 * beslissing in het journaal na te rekenen is.
 *
 * WAT HIJ NIET IS
 *
 * Een voorspelling. De stappen komen uit het recente verleden; een
 * cijferpublicatie of een gap die daar niet in zat, zit ook niet in de paden.
 */

export interface TmBar { o: number; h: number; l: number; c: number }

export interface TimeMachineInput {
  bars: readonly TmBar[];
  side: 'buy' | 'sell';
  entry: number;
  stop: number;
  /** Null = geen doel: dan telt alleen stop of slot aan het eind. */
  target: number | null;
  /** Hoeveel candles vooruit. */
  horizon?: number;
  paths?: number;
  seed?: number;
}

export interface TimeMachineResult {
  paths: number;
  horizon: number;
  /** Hoeveel candles er als bron dienden. */
  sample: number;
  pTarget: number;
  pStop: number;
  pNeither: number;
  /** Gemiddelde uitkomst in R (1R = afstand instap→stop), slot telt bij "geen van beide". */
  expectedR: number;
  /** Doel in R. */
  targetR: number | null;
}

export const TM_DEFAULT_HORIZON = 48;
export const TM_DEFAULT_PATHS = 2000;
/** Minder bron-candles dan dit en de uitkomst zegt meer over het toeval dan over de markt. */
export const TM_MIN_SAMPLE = 60;

function rng(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** Een stabiele seed uit tekst (symbool + tijd), zodat een journaalregel na te rekenen is. */
export function seedFrom(text: string): number {
  let h = 2166136261;
  for (let i = 0; i < text.length; i++) { h ^= text.charCodeAt(i); h = Math.imul(h, 16777619); }
  return h >>> 0;
}

interface Step { gap: number; up: number; down: number; close: number }

function stepsOf(bars: readonly TmBar[]): Step[] {
  const out: Step[] = [];
  for (let i = 1; i < bars.length; i++) {
    const prev = bars[i - 1].c;
    const b = bars[i];
    if (!(prev > 0 && b.o > 0) || ![b.h, b.l, b.c].every(Number.isFinite)) continue;
    out.push({ gap: b.o / prev - 1, up: b.h / b.o - 1, down: 1 - b.l / b.o, close: b.c / b.o - 1 });
  }
  return out;
}

export function runTimeMachine(input: TimeMachineInput): TimeMachineResult | null {
  const { side, entry, stop, target } = input;
  const dir = side === 'buy' ? 1 : -1;
  const risk = (entry - stop) * dir;
  if (!(risk > 0) || !(entry > 0)) return null;
  if (target != null && !((target - entry) * dir > 0)) return null;
  const steps = stepsOf(input.bars);
  if (steps.length < 2) return null;
  const horizon = Math.max(1, Math.floor(input.horizon ?? TM_DEFAULT_HORIZON));
  const paths = Math.max(1, Math.floor(input.paths ?? TM_DEFAULT_PATHS));
  const rand = rng(input.seed ?? 1);
  let hitT = 0, hitS = 0, sumR = 0;

  for (let p = 0; p < paths; p++) {
    let price = entry;
    let outcomeR: number | null = null;
    for (let k = 0; k < horizon; k++) {
      const st = steps[Math.floor(rand() * steps.length)];
      const open = price * (1 + st.gap);
      const high = open * (1 + st.up);
      const low = open * (1 - st.down);
      const close = open * (1 + st.close);
      // Gap voorbij de stop: vult op de open, slechter dan de stop.
      if ((open - stop) * dir <= 0) { outcomeR = ((open - entry) * dir) / risk; hitS += 1; break; }
      if (target != null && (open - target) * dir >= 0) { outcomeR = ((open - entry) * dir) / risk; hitT += 1; break; }
      const stopHit = dir === 1 ? low <= stop : high >= stop;
      const targetHit = target != null && (dir === 1 ? high >= target : low <= target);
      if (stopHit) { outcomeR = -1; hitS += 1; break; }       // stop eerst bij beide
      if (targetHit) { outcomeR = ((target! - entry) * dir) / risk; hitT += 1; break; }
      price = close;
    }
    sumR += outcomeR ?? ((price - entry) * dir) / risk;
  }

  return {
    paths,
    horizon,
    sample: steps.length,
    pTarget: hitT / paths,
    pStop: hitS / paths,
    pNeither: (paths - hitT - hitS) / paths,
    expectedR: sumR / paths,
    targetR: target == null ? null : ((target - entry) * dir) / risk,
  };
}

/** Onder deze verwachte R blokkeert de check een opening. Iets onder nul: een munt­worp met kosten gaat niet door, ruis rond nul wel. */
export const TM_BLOCK_BELOW_R = -0.05;

export interface TimeMachineVerdict {
  allow: boolean;
  /** Eén regel voor het beslisspoor. */
  detail: string;
  result: TimeMachineResult | null;
}

/**
 * Het oordeel. Te weinig bron-candles is GEEN blokkade: niet kunnen kijken is
 * geen nee, dezelfde regel als elders in de motor (deployment, symboollijst).
 */
export function timeMachineVerdict(input: TimeMachineInput): TimeMachineVerdict {
  const r = runTimeMachine(input);
  if (!r) return { allow: true, detail: 'not run — no valid stop/target or too few bars', result: null };
  const pct = (x: number) => `${(x * 100).toFixed(1)}%`;
  const line = `${r.paths} paths × ${r.horizon} bars from ${r.sample} recent bars: target first ${pct(r.pTarget)}, stop first ${pct(r.pStop)}, neither ${pct(r.pNeither)} · expected ${r.expectedR >= 0 ? '+' : ''}${r.expectedR.toFixed(2)}R`;
  if (r.sample < TM_MIN_SAMPLE) return { allow: true, detail: `${line} · only ${r.sample} bars, not enough to block on`, result: r };
  if (r.expectedR < TM_BLOCK_BELOW_R) return { allow: false, detail: `${line} · below ${TM_BLOCK_BELOW_R}R, not opening`, result: r };
  return { allow: true, detail: line, result: r };
}
