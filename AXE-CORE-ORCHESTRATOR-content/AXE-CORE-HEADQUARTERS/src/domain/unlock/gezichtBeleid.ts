/**
 * Wanneer is dit gezicht Luka's gezicht?
 *
 * Luka, 1 dec 2026: face unlock voor de iMac, met de instellingen zoals Glance
 * ze heeft -- match confidence, detection distance, liveness light/heavy, face
 * detection duration, auto retry.
 *
 * De herkenning draait in de webview met `@vladmandic/human` (MIT). Dat levert
 * per gezicht een `embedding` (128 getallen), een `real` (anti-spoof), een
 * `live` (liveness) en een `rotation.angle`. Wat die getallen betekenen staat
 * hieronder; wat ze mogen betekenen staat hier, en nergens anders.
 *
 * ## Waarom dit niet de standaarddrempel van de bibliotheek gebruikt
 *
 * `human.match.similarity()` geeft 0..1 en de documentatie zegt: "similarity
 * above 0.5 can be considered a match". Dat is een redelijke grens om foto's
 * in een album te groeperen. Het is geen grens om een computer mee te openen.
 *
 * De twee fouten zijn hier namelijk niet gelijk. Een vals-negatief kost Luka
 * één keer zijn wachtwoord typen. Een vals-positief laat iemand anders binnen
 * op de machine met zijn Supabase-sleutels, zijn VPS-toegang en zijn
 * handelsaccounts. Daarom begint de laagste stand hier bij 0,60 en niet bij
 * 0,50, en staat "default" op 0,70.
 *
 * ## Waarom er meer dan één monster wordt opgeslagen
 *
 * Eén embedding is één moment: dat licht, die bril, die hoek. Vergelijken met
 * één monster betekent dat de drempel laag moet om 's avonds nog te werken, en
 * een lage drempel is precies wat je niet wilt. Met meerdere monsters mag de
 * drempel hoog blijven: we nemen de BESTE overeenkomst over alle monsters.
 *
 * Geen DOM, geen camera, geen bibliotheek: puur rekenen, zodat elk geval te
 * toetsen is zonder een gezicht voor de lens.
 */

/* ── De instellingen, op één plek ────────────────────────────────────────── */

/**
 * De sleutels waaronder de keuzes bewaard worden.
 *
 * Dit zijn gewone instellingen (getallen en een woord), dus ze mogen via
 * `saveSetting` en synchroniseren naar Supabase. De inschrijving zelf niet:
 * die is biometrie en gaat naar de Keychain. Zie `ontgrendelen.rs`.
 */
export const GEZICHT_AAN_SLEUTEL = 'axe_gezicht_unlock_aan';
export const GEZICHT_GELIJKENIS_SLEUTEL = 'axe_gezicht_gelijkenis';
export const GEZICHT_AFSTAND_SLEUTEL = 'axe_gezicht_afstand';
export const GEZICHT_LEVENDHEID_SLEUTEL = 'axe_gezicht_levendheid';
export const GEZICHT_DUUR_SLEUTEL = 'axe_gezicht_duur';

/* ── Hoe streng ──────────────────────────────────────────────────────────── */

/**
 * De schuif uit Glance ("Less strict / Default / More strict"), 0..100.
 *
 * 0,60 is de bodem met opzet: lager dan dat is de bibliotheek haar eigen
 * "kan als match gelden", en dat is te soepel voor een slot.
 */
export const GELIJKENIS_MIN = 0.6;
export const GELIJKENIS_MAX = 0.85;
export const GELIJKENIS_STANDAARD = 50;

/** De schuifstand naar een echte drempel. */
export function gelijkenisDrempel(schuif: number): number {
  const s = Math.max(0, Math.min(100, Number.isFinite(schuif) ? schuif : GELIJKENIS_STANDAARD));
  return GELIJKENIS_MIN + (GELIJKENIS_MAX - GELIJKENIS_MIN) * (s / 100);
}

/* ── Hoe ver ─────────────────────────────────────────────────────────────── */

/**
 * De schuif "Detection distance" (Close / Default / Far), 0..100.
 *
 * Vertaald naar de kleinste breedte die een gezicht in beeld moet hebben, als
 * deel van de beeldbreedte. Dichtbij = groot gezicht = hoge eis; ver = kleiner
 * gezicht toegestaan.
 *
 * Dit is geen cosmetische instelling. Een gezicht dat klein in beeld staat
 * levert een embedding uit weinig pixels, en die lijkt op véél gezichten. De
 * ondergrens van 6% is daarom hard: daaronder wordt niet vergeleken maar
 * gegokt.
 */
export const GEZICHTSDEEL_DICHTBIJ = 0.28;
export const GEZICHTSDEEL_VER = 0.06;

export function gezichtsdeelMin(schuif: number): number {
  const s = Math.max(0, Math.min(100, Number.isFinite(schuif) ? schuif : 50));
  return GEZICHTSDEEL_DICHTBIJ + (GEZICHTSDEEL_VER - GEZICHTSDEEL_DICHTBIJ) * (s / 100);
}

/* ── Echt of een foto ────────────────────────────────────────────────────── */

export type Levendheid = 'uit' | 'licht' | 'zwaar';

export const LEVENDHEDEN: readonly Levendheid[] = ['uit', 'licht', 'zwaar'] as const;

/** Een bewaarde waarde terug naar een stand. Onbekend wordt het strengste. */
export function levendheidVan(waarde: unknown): Levendheid {
  return LEVENDHEDEN.includes(waarde as Levendheid) ? (waarde as Levendheid) : 'zwaar';
}

/**
 * De drempels per stand.
 *
 * `real` komt van het anti-spoofmodel (is dit een scherm of papier?), `live`
 * van het liveness-model (beweegt dit als een mens?). Bij 'zwaar' moet er
 * bovendien echte beweging zijn: Glance vraagt daar "blink or slightly move
 * your head".
 */
export const LEVEND_DREMPELS: Record<Levendheid, { real: number; live: number; beweging: boolean }> = {
  uit: { real: 0, live: 0, beweging: false },
  licht: { real: 0.5, live: 0.5, beweging: false },
  zwaar: { real: 0.7, live: 0.7, beweging: true },
};

/** Zoveel graden verschil telt als "hij bewoog zijn hoofd". */
export const BEWEGING_GRADEN = 6;

/**
 * Bewoog het hoofd genoeg tussen twee metingen?
 *
 * Over drie assen samen, want een knikje is pitch, een draai is yaw en
 * schuin houden is roll -- en welke van de drie iemand doet weet je niet.
 */
export function bewoog(
  a: { roll: number; yaw: number; pitch: number } | null,
  b: { roll: number; yaw: number; pitch: number } | null,
  graden = BEWEGING_GRADEN,
): boolean {
  if (!a || !b) return false;
  const rad = (graden * Math.PI) / 180;
  return (
    Math.abs(a.roll - b.roll) >= rad ||
    Math.abs(a.yaw - b.yaw) >= rad ||
    Math.abs(a.pitch - b.pitch) >= rad
  );
}

/* ── Hoe lang ────────────────────────────────────────────────────────────── */

/** "Face detection duration" uit Glance; bij hem 5 s. */
export const DUUR_MIN_S = 2;
export const DUUR_MAX_S = 15;
export const DUUR_STANDAARD_S = 5;

export function duurKlopt(s: number): number {
  if (!Number.isFinite(s)) return DUUR_STANDAARD_S;
  return Math.max(DUUR_MIN_S, Math.min(DUUR_MAX_S, Math.round(s)));
}

/* ── Inschrijving ────────────────────────────────────────────────────────── */

/** Zoveel monsters neemt de inschrijving op. */
export const MONSTERS = 5;

/**
 * Een monster telt alleen mee als het gezicht groot en scherp genoeg in beeld
 * stond. Een slecht monster maakt de inschrijving niet beter maar slechter:
 * het verbreedt waar "Luka" op lijkt, en dan lijkt iemand anders daar ook op.
 */
export const MONSTER_SCORE_MIN = 0.6;
export const MONSTER_DEEL_MIN = 0.15;

export interface Inschrijving {
  /** Eén embedding per monster. */
  monsters: number[][];
  /** Wanneer opgenomen, ms sinds epoch. */
  op: number;
}

export function monsterDeugt(
  score: number,
  deelVanBeeld: number,
): boolean {
  return score >= MONSTER_SCORE_MIN && deelVanBeeld >= MONSTER_DEEL_MIN;
}

/** Is de inschrijving bruikbaar? */
export function inschrijvingKlopt(i: Inschrijving | null): boolean {
  if (!i || !Array.isArray(i.monsters) || i.monsters.length === 0) return false;
  const lengte = i.monsters[0]?.length ?? 0;
  if (lengte < 32) return false;
  // Alle monsters even lang: anders komt er een uit een ander model en is de
  // vergelijking betekenisloos in plaats van streng.
  return i.monsters.every((m) => Array.isArray(m) && m.length === lengte);
}

/* ── Het oordeel ─────────────────────────────────────────────────────────── */

export interface Waarneming {
  /** `human`'s embedding van het gezicht in beeld. */
  embedding: number[] | null;
  /** Overall score van de detectie. */
  score: number;
  /** Breedte van het gezicht als deel van de beeldbreedte. */
  deelVanBeeld: number;
  /** Anti-spoof (0..1), of null als het model uit staat. */
  real: number | null;
  /** Liveness (0..1), of null. */
  live: number | null;
  /** Hoekstand nu. */
  hoek: { roll: number; yaw: number; pitch: number } | null;
  /** Hoekstand bij de eerste waarneming van deze poging. */
  eersteHoek: { roll: number; yaw: number; pitch: number } | null;
}

export interface Instellingen {
  gelijkenis: number;
  afstand: number;
  levendheid: Levendheid;
}

export type GeenMatch =
  | 'geen-gezicht'
  | 'te-ver'
  | 'niet-ingeschreven'
  | 'geen-match'
  | 'lijkt-een-foto'
  | 'beweeg-even';

export interface Oordeel {
  /** Dit is Luka. */
  match: boolean;
  /** De beste gelijkenis over alle monsters, of null. */
  gelijkenis: number | null;
  /** Waarom niet, als het geen match is. */
  reden: GeenMatch | null;
}

/**
 * Het oordeel over één beeld.
 *
 * De volgorde is niet willekeurig: eerst of er iets te beoordelen valt (gezicht,
 * groot genoeg, inschrijving), dan wie het is, en pas als laatste of het echt
 * is. Andersom zou "beweeg even" verschijnen voor een wildvreemde, en dat
 * vertelt een onbekende precies wat hij moet doen om verder te komen.
 *
 * @param vergelijk  `human.match.similarity`, apart meegegeven zodat dit
 *                   bestand zonder de bibliotheek te toetsen is.
 */
export function beoordeelGezicht(
  w: Waarneming,
  i: Inschrijving | null,
  s: Instellingen,
  vergelijk: (a: number[], b: number[]) => number,
): Oordeel {
  if (!w.embedding || w.embedding.length === 0) {
    return { match: false, gelijkenis: null, reden: 'geen-gezicht' };
  }
  if (w.deelVanBeeld < gezichtsdeelMin(s.afstand)) {
    return { match: false, gelijkenis: null, reden: 'te-ver' };
  }
  if (!inschrijvingKlopt(i)) {
    return { match: false, gelijkenis: null, reden: 'niet-ingeschreven' };
  }

  // De beste over alle monsters: één monster is één moment, en daar hoort de
  // drempel niet voor omlaag.
  let beste = 0;
  for (const m of i!.monsters) {
    if (m.length !== w.embedding.length) continue;
    const g = vergelijk(w.embedding, m);
    if (Number.isFinite(g) && g > beste) beste = g;
  }
  if (beste < gelijkenisDrempel(s.gelijkenis)) {
    return { match: false, gelijkenis: beste, reden: 'geen-match' };
  }

  const eis = LEVEND_DREMPELS[s.levendheid];
  if (w.real !== null && w.real < eis.real) {
    return { match: false, gelijkenis: beste, reden: 'lijkt-een-foto' };
  }
  if (w.live !== null && w.live < eis.live) {
    return { match: false, gelijkenis: beste, reden: 'lijkt-een-foto' };
  }
  if (eis.beweging && !bewoog(w.eersteHoek, w.hoek)) {
    return { match: false, gelijkenis: beste, reden: 'beweeg-even' };
  }

  return { match: true, gelijkenis: beste, reden: null };
}

/** Wat Luka te zien krijgt. Kort, want het staat in een notch. */
export function redenTekst(r: GeenMatch): string {
  switch (r) {
    case 'geen-gezicht': return 'Looking for you…';
    case 'te-ver': return 'Come a bit closer';
    case 'niet-ingeschreven': return 'No face enrolled yet';
    case 'geen-match': return "That's not you";
    case 'lijkt-een-foto': return 'That looks like a photo or a screen';
    case 'beweeg-even': return 'Blink or move your head';
  }
}
