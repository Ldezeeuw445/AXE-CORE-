/**
 * Het scherm van de A17 bijhouden zonder dat verzoeken zich opstapelen.
 *
 * 2 dec (Luka: "Device Manager sneller laden"): de pagina ververste met
 * setInterval elke 1,5 s, ongeacht of de vorige ronde klaar was. Een
 * ui_dump + screenshot over de brug duurt op een drukke pagina al snel langer
 * dan 1,5 s, dus liepen er rondes over elkaar heen, elk met een time-out van
 * 90 s -- de brug kreeg steeds meer werk en alles werd trager, ook de eerste
 * tik. Deze lus wacht tot een ronde klaar is en pauzeert als het venster niet
 * zichtbaar is (telefoon in je zak, ander tabblad).
 */
export interface SchermLusOpties {
  /** Eén ronde: scherm lezen. Mag falen; de lus gaat door. */
  stap: () => Promise<unknown>;
  /** Pauze ná een ronde, niet tussen starts. */
  rustMs: number;
  /** Is het venster zichtbaar? Zo niet: niet lezen, wel blijven kijken. */
  zichtbaar?: () => boolean;
  /** Voor tests: eigen klok. */
  wacht?: (ms: number) => Promise<void>;
}

const standaardWacht = (ms: number) => new Promise<void>((klaar) => setTimeout(klaar, ms));

/** Start de lus; geeft een stopfunctie terug. Nooit twee rondes tegelijk. */
export function startSchermLus(o: SchermLusOpties): () => void {
  let gestopt = false;
  const wacht = o.wacht ?? standaardWacht;
  void (async () => {
    while (!gestopt) {
      await wacht(o.rustMs);
      if (gestopt) break;
      if (o.zichtbaar && !o.zichtbaar()) continue;
      try { await o.stap(); } catch { /* volgende ronde opnieuw */ }
    }
  })();
  return () => { gestopt = true; };
}
