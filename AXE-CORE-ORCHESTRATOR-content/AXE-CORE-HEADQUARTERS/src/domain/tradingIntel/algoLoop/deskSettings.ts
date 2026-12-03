/**
 * Elke drempel van de desk op één plek.
 *
 * ATH Quant Desk houdt settings.yaml buiten de code zodat een agent de
 * poorten niet "even" kan bijstellen na een rode run. Hier is het een
 * bevroren object: de verbeterlus importeert het, herschrijft het niet.
 * De negen evaluator-poorten blijven hun eigen constanten houden — die
 * lus is al bevroren; dit bestand is voor de ATH-ladder, de pipeline,
 * correlatie en de Champ-Mack-cadans.
 */

export const DESK_SETTINGS = {
  windows: {
    /** Recente fractie, verzegeld tot V6. Zelfde idee als ATH 80/20. */
    holdoutShare: 0.25,
  },
  passBar: {
    minProfitFactor: 1.15,
    minTradesPerWindow: 15,
  },
  costs: {
    stressedSlippageFactor: 3,
  },
  robustness: {
    minProfitFactorStressed: 1.0,
    monteCarloMaxRuinedShare: 0,
    monteCarloMaxDdP95Percent: 50,
    blocks: 4,
    minProfitableBlocks: 3,
  },
  walkForward: {
    /** ATH: V4 is een waarschuwing, nooit een fail van de ladder. */
    warningOnly: true,
    minEfficiency: 0.5,
    minProfitableFoldsShare: 0.6,
  },
  validation: {
    deflatedSharpeFail: 0.5,
    deflatedSharpeWarn: 0.95,
  },
  incubation: {
    minTrades: 20,
    minWeeks: 4,
    maxMonths: 3,
  },
  portfolio: {
    maxPairCorrelation: 0.6,
  },
  research: {
    minEdgeToCost: 3,
  },
  wip: {
    research: 10,
    build: 5,
    verify: 3,
    validate: 3,
    holdout: 2,
    incubation: 2,
  },
  cadence: {
    nightlyMs: 24 * 60 * 60 * 1000,
    weeklyMs: 7 * 24 * 60 * 60 * 1000,
    monthlyMs: 30 * 24 * 60 * 60 * 1000,
  },
} as const;

export type DeskSettings = typeof DESK_SETTINGS;
