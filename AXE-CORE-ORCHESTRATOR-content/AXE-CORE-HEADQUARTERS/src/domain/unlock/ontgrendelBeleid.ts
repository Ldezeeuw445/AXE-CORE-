/**
 * Wanneer AXE een ontgrendelpoging mag doen.
 *
 * Luka, 1 dec 2026: face unlock op de iMac, zoals Glance. Wat daar gebeurt is
 * geen Face ID -- macOS geeft geen enkele app je gezicht als sleutel. Glance
 * bewaart je wachtwoord en typt het in; hun eigen instellingenscherm noemt
 * Accessibility "the same permission glance uses to type your password".
 * AXE doet nu hetzelfde, met Luka's uitdrukkelijke keuze.
 *
 * ## Waarom de regels hier staan en niet in de Rust-kant
 *
 * `ontgrendelen.rs` bewaakt zelf drie harde grenzen (scherm echt op slot,
 * Accessibility aanwezig, niet vaker dan eens per 3 s) en dat blijft zo: een
 * grens die afhangt van wie belt is geen grens. Maar die drie zeggen alleen
 * of een poging *mag*. Ze zeggen niets over of het *verstandig* is om er nog
 * een te doen, en dat is waar het hier over gaat.
 *
 * ## Het geval dat dit bestand bestaat
 *
 * Een gezicht dat nét niet matcht levert geen fout op maar een herhaling. Zou
 * AXE blijven proberen, dan typt hij je wachtwoord elke paar seconden in het
 * inlogvenster. macOS telt die mislukte pogingen: na een stuk of vijf komt er
 * vertraging, en op een Mac met FileVault en bepaalde beleidsinstellingen kan
 * het account op slot. Een functie die bedoeld is om je sneller binnen te
 * laten, sluit je dan buiten.
 *
 * Daarom: een eindig aantal pogingen per keer dat het scherm op slot gaat.
 * Op is op, tot het scherm opnieuw vergrendelt -- dat is een gebeurtenis die
 * alleen een mens kan veroorzaken, dus het telt als "iemand probeert het
 * opnieuw" en niet als een lus die zichzelf voedt.
 *
 * Geen DOM, geen Tauri: puur, zodat elk geval te toetsen is.
 */

/** Zoveel pogingen per vergrendeling. Daarna wacht AXE op de volgende. */
export const MAX_POGINGEN = 3;

/**
 * Minimale tijd tussen twee pogingen, aan deze kant.
 *
 * De Rust-kant houdt 3000 ms aan als harde ondergrens. Hier staat hij hoger:
 * een poging duurt ook iets, en terugkomen vóór het inlogvenster klaar is met
 * de vorige levert een halve regel getypte tekst op.
 */
export const POGING_RUST_MS = 4000;

export interface OntgrendelStand {
  /** Het scherm zit op slot (gemeten, niet geraden). */
  opSlot: boolean;
  /** Er staat een wachtwoord in de Keychain. */
  wachtwoord: boolean;
  /** AXE mag toetsaanslagen sturen. */
  toegankelijkheid: boolean;
  /** Pogingen sinds deze vergrendeling. */
  pogingen: number;
  /** Wanneer de laatste poging was, in ms sinds epoch. 0 = nog geen. */
  laatstePoging: number;
}

export type Weigering =
  | 'scherm-open'
  | 'geen-wachtwoord'
  | 'geen-toegankelijkheid'
  | 'pogingen-op'
  | 'te-snel';

/**
 * Mag er nu een poging? `null` betekent ja; anders staat er waarom niet.
 *
 * De volgorde is de volgorde waarin je het wilt horen: eerst wat je zelf moet
 * instellen (wachtwoord, recht), dan de stand van het moment. Een gebruiker
 * die "te snel" hoort terwijl hij nog helemaal geen wachtwoord heeft
 * ingesteld, gaat de verkeerde kant op zoeken.
 */
export function magProberen(s: OntgrendelStand, nu = Date.now()): Weigering | null {
  if (!s.wachtwoord) return 'geen-wachtwoord';
  if (!s.toegankelijkheid) return 'geen-toegankelijkheid';
  if (!s.opSlot) return 'scherm-open';
  if (s.pogingen >= MAX_POGINGEN) return 'pogingen-op';
  if (s.laatstePoging > 0 && nu - s.laatstePoging < POGING_RUST_MS) return 'te-snel';
  return null;
}

/** Wat Luka te lezen krijgt. Elke reden zegt wat hij eraan kan doen. */
export function weigerTekst(w: Weigering): string {
  switch (w) {
    case 'geen-wachtwoord':
      return 'No password saved yet — add it in Settings before face unlock can work.';
    case 'geen-toegankelijkheid':
      return 'AXE may not send keystrokes. Turn AXE CORE on under Privacy & Security → Accessibility.';
    case 'scherm-open':
      return 'Your screen is not locked, so there is nothing to unlock.';
    case 'pogingen-op':
      return `Tried ${MAX_POGINGEN} times without getting in. Type your password this once; AXE will try again next time you lock.`;
    case 'te-snel':
      return 'Just tried — waiting a moment so the login window keeps up.';
  }
}

/**
 * De teller na een poging.
 *
 * Een geslaagde poging zet hem terug op nul: het scherm is dan open, en de
 * volgende vergrendeling begint schoon. Zou hij blijven staan, dan telt een
 * geslaagde ontgrendeling mee tegen de volgende keer.
 */
export function naPoging(s: OntgrendelStand, gelukt: boolean, nu = Date.now()): OntgrendelStand {
  return gelukt
    ? { ...s, pogingen: 0, laatstePoging: nu }
    : { ...s, pogingen: s.pogingen + 1, laatstePoging: nu };
}

/** Het scherm ging (opnieuw) op slot: de pogingen beginnen weer. */
export function bijVergrendelen(s: OntgrendelStand): OntgrendelStand {
  return { ...s, opSlot: true, pogingen: 0, laatstePoging: 0 };
}
