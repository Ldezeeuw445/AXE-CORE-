/**
 * Terugdraaien wat de agent in één run deed (BOUWLIJST 4.3g, 3 dec).
 *
 * Agent Mode schrijft patches meteen weg. Faalde beurt 3, dan stond de boom
 * half bewerkt zonder weg terug. Nu onthoudt de lus per bestand de inhoud vóór
 * zijn eerste schrijfactie en ná zijn laatste. Terugdraaien zet een bestand
 * alleen terug als het nog precies is wat de agent achterliet: wie er daarna
 * zelf in typte, raakt dat werk niet kwijt -- dat bestand wordt gemeld.
 */
export interface RunSnapshot {
  /** Inhoud vóór de eerste schrijfactie van deze run, per bestand. */
  origineel: Map<string, string>;
  /** Inhoud na de laatste schrijfactie van deze run, per bestand. */
  na: Map<string, string>;
}

export function nieuweSnapshot(): RunSnapshot {
  return { origineel: new Map(), na: new Map() };
}

export function noteerSchrijf(s: RunSnapshot, bestand: string, voor: string, na: string): void {
  if (!s.origineel.has(bestand)) s.origineel.set(bestand, voor);
  s.na.set(bestand, na);
}

/** Bestanden die na de run echt anders zijn dan ervoor. */
export function gewijzigdeBestanden(s: RunSnapshot): string[] {
  return [...s.origineel.keys()].filter(f => s.origineel.get(f) !== s.na.get(f));
}

export interface TerugdraaiPlan {
  herstel: Array<{ bestand: string; inhoud: string }>;
  /** Na de run nog door iemand anders gewijzigd: niet aangeraakt. */
  conflict: string[];
  /** Staat al zoals vóór de run (of de run veranderde netto niets). */
  alTerug: string[];
}

/** huidig: inhoud nu op schijf; null = niet te lezen (weg of onbereikbaar). */
export function terugdraaiPlan(s: RunSnapshot, huidig: Map<string, string | null>): TerugdraaiPlan {
  const plan: TerugdraaiPlan = { herstel: [], conflict: [], alTerug: [] };
  for (const [bestand, voor] of s.origineel) {
    const na = s.na.get(bestand);
    const nu = huidig.get(bestand);
    if (nu === voor) plan.alTerug.push(bestand);
    else if (nu === na) plan.herstel.push({ bestand, inhoud: voor });
    else plan.conflict.push(bestand);
  }
  return plan;
}
