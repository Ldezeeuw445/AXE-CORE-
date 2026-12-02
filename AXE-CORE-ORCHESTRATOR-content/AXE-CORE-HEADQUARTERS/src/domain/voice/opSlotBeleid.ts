/**
 * Wat AXE mag terwijl het scherm op slot zit.
 *
 * ## Waarom dit bestaat
 *
 * Luka, 1 dec 2026: op de Mac mini zit geen camera, dus gezichtsontgrendeling
 * lost daar niets op. Wat hij daar wil is tegen AXE kunnen praten terwijl het
 * scherm op slot zit. Gekozen grens: "antwoorden en status" -- niets dat iets
 * verandert.
 *
 * ## De aanname die niet klopt
 *
 * Er staat al een poort in `toolCatalog.ts`: `gate: 'auto' | 'approval'`,
 * waarbij auto "read-only, or produces only a reviewable artifact" heet. Het
 * ligt voor de hand die te hergebruiken. Dat is fout, en het is gemeten:
 * van de 22 tools staan er 15 op `auto`, en daar zitten `obsidian_write`
 * (schrijft in zijn notities), `git_branch` en `git_pr` (maken takken en
 * pull requests) en `crew` (start CrewAI-crews) tussen. "Produceert alleen
 * iets wat je kunt nalezen" is een redelijke grens voor Luka zelf aan een
 * open scherm. Het is geen grens voor een onbekende die bij zijn bureau
 * staat.
 *
 * `approval` is nog erger dan het lijkt: de goedkeuringskaart verschijnt
 * ín de app, en die zit achter het inlogscherm. Een gevraagde goedkeuring
 * zou dus blijven hangen tot Luka ontgrendelt, terwijl AXE klinkt alsof hij
 * ermee bezig is. Op slot is dat geen "wachten", dat is stil niets doen.
 *
 * ## Daarom: dicht, tenzij
 *
 * Deze lijst valt dicht. Niet "alles behalve wat gevaarlijk klinkt" -- een
 * tool met een naam die niemand voorzag glipt er dan doorheen, en de fout
 * ontdek je pas als het al gebeurd is. Dus: op slot staat het hele
 * gereedschapsregister uit, en blijft er een korte lijst statusvragen over
 * die AXE hardop mag beantwoorden.
 *
 * Dat is geen beperking die ik erbij verzin. Het is precies wat Luka koos,
 * uitgeschreven zodat een nieuwe tool er niet stilletjes bij komt.
 *
 * Geen DOM, geen I/O: puur, zodat elk geval te toetsen is.
 */

import type { LuisterBron } from './luisterBeleid';

/**
 * `onbekend` is niet hetzelfde als `op-slot`, en dat verschil is het hele
 * veiligheidsmodel.
 *
 * `op-slot` betekent: macOS heeft gemeld dat het scherm vergrendeld is. Dan
 * gelden de beperkingen, en dan mag het wekwoord meeluisteren.
 *
 * `onbekend` betekent: er is nog niets gemeld. Dat is de stand bij het
 * opstarten, en op een machine waar de meting niet draait. Daar mag niets van
 * tweeën gebeuren: geen beperkingen (anders weigert AXE zijn gereedschap
 * terwijl Luka er gewoon achter zit) en geen meeluisteren (anders gaat de
 * microfoon open op een machine waarvan we de stand niet kennen).
 *
 * Zet je die twee op één hoop, dan kiest je code één van die twee fouten --
 * en allebei zijn ze stil.
 */
export type SchermStand = 'open' | 'op-slot' | 'onbekend';

/** Voordat macOS iets gemeld heeft. */
export const BEGINSTAND: SchermStand = 'onbekend';

/**
 * Gelden de beperkingen van deze module?
 *
 * Alleen bij een gemeten vergrendeling. Niet bij `onbekend`: een machine
 * zonder meting hoort zich te gedragen zoals hij zich altijd gedroeg.
 */
export function opSlotGeldt(stand: SchermStand): boolean {
  return stand === 'op-slot';
}

/**
 * Opt-in, en standaard uit.
 *
 * Een microfoon die uit zichzelf meeluistert op een vergrendelde machine is
 * niets dat je iemand aanzet zonder dat hij erom vroeg.
 */
export const OP_SLOT_SLEUTEL = 'axe_praten_op_slot';

export function opSlotAanVan(waarde: unknown): boolean {
  return waarde === true || waarde === 'true' || waarde === 1 || waarde === '1';
}

/**
 * Mag de microfoon open terwijl het scherm op slot zit?
 *
 * Alleen `wake` en `clap`. De andere bronnen (`mic-tik`, `sneltoets`) vragen
 * om een scherm dat je kunt zien en een toetsenbord dat de app bereikt; op
 * het inlogscherm bestaan die niet. `auto` mag nergens, net als in
 * `luisterBeleid`.
 */
export function magLuisterenOpSlot(
  bron: LuisterBron,
  opties: { aan: boolean; wakeAan: boolean; stand: SchermStand },
): boolean {
  // `onbekend` valt hier dus ook af: geen microfoon op een machine waarvan we
  // de stand niet kennen.
  if (opties.stand !== 'op-slot') return false;
  if (!opties.aan) return false;
  if (bron === 'wake') return opties.wakeAan;
  return bron === 'clap';
}

/**
 * Wat AXE op slot wél mag opzoeken: hoe het ervoor staat.
 *
 * Dit zijn geen tools uit `TOOL_CATALOG` maar statusvragen die AXE zelf al
 * kan beantwoorden. Ze staan hier bij naam zodat er één plek is waar je ziet
 * wat er door de deur past.
 *
 * Wat er met opzet NIET in staat, ook al is het "lezen": zijn bestanden,
 * zijn notities, zijn database, zijn berichten en zijn rekeningnummers.
 * Luka zei "antwoorden en status", en zijn inbox voorlezen aan wie er
 * toevallig staat is geen status.
 */
export const OP_SLOT_STATUS = [
  /** Draaien de machines, doet de VPS het, staan de diensten aan. */
  'systeem',
  /** Wat de autopilot en de managers nu aan het doen zijn. */
  'taken',
  /** Hoeveel er op Luka wachten -- het aantal, niet waar ze over gaan. */
  'wacht-aantal',
  /** De markt: koersen, open posities in aantal, geen bedragen. */
  'markt',
  /** Tijd, datum, en wat er vandaag nog op de agenda staat. */
  'agenda',
] as const;

export type OpSlotStatus = (typeof OP_SLOT_STATUS)[number];

export function isStatusOpSlot(naam: string): naam is OpSlotStatus {
  return (OP_SLOT_STATUS as readonly string[]).includes(naam);
}

/**
 * De tools die op slot wél mogen draaien. Nu leeg, en dat is de keuze.
 *
 * Een lege toelatingslijst en `return false` doen vandaag hetzelfde, maar ze
 * verouderen anders. Bij `return false` is verruimen een functie herschrijven;
 * hier is het één naam toevoegen, naast de uitleg waarom de lijst leeg begon.
 * En het verschil is te toetsen: `opSlotBeleid.test.ts` legt vast dat hij leeg
 * is, zodat een naam erbij een bewuste daad is en geen schuiver.
 */
export const OP_SLOT_TOEGESTAAN: ReadonlySet<string> = new Set<string>();

/**
 * Mag deze tool uit het register draaien terwijl het scherm op slot zit?
 *
 * Dicht tenzij, en niet open tenzij. Een verbodslijst laat door wat niemand
 * voorzag -- en die fout ontdek je pas als het al gebeurd is.
 */
export function magToolOpSlot(id: string): boolean {
  return OP_SLOT_TOEGESTAAN.has(id);
}

/**
 * Wat AXE zegt in plaats van het te doen.
 *
 * Niet "dat kan ik niet": dat is onwaar en het laat Luka denken dat er iets
 * stuk is. Hij moet horen dát het kan en waaróm het nu niet gebeurt.
 */
export function opSlotWeigering(id: string): string {
  return `I can't run ${id} while your screen is locked — anyone here could be asking. Unlock and say it again.`;
}

/**
 * De stand uit een MELDING van de Rust-kant.
 *
 * Alleen voor een bericht dat er echt was. Een melding die we niet kunnen
 * lezen telt als op slot -- er is iets gemeten, we snappen het alleen niet,
 * en dan is dicht de veilige kant. Geen melding gehad is `BEGINSTAND`, en
 * daar gaat deze functie niet over.
 *
 * `false` betekent hier "niet op slot": de Rust-kant geeft een boolean door
 * (`CGSSessionScreenIsLocked`), geen woord.
 */
export function standVan(waarde: unknown): SchermStand {
  if (waarde === false || waarde === 'open' || waarde === 'unlocked') return 'open';
  return 'op-slot';
}
