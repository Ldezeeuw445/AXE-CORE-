/**
 * Aanwezigheid zonder camera (2 dec, Luka: "zoals Glance").
 *
 * Glance kijkt met de webcam of er iemand zit; dat kan alleen op de iMac en
 * vraagt native Vision-code. Maar de vraag "zit Luka er weer?" kan macOS óók
 * beantwoorden: de systeem-idletijd zakt van minuten naar seconden op het
 * moment dat hij gaat zitten. Geen camera, geen wachtwoord-truc, werkt op
 * beide Macs — en het antwoord is eerlijk: het meet beweging, geen gezicht.
 *
 * Puur, geen I/O. De pagina pollt `systeem_idle_s` en geeft de stand door.
 */

/** Langer stil dan dit = echt weg. Korter is koffie halen, geen begroeting waard. */
export const WEG_S = 5 * 60;
/** Onder deze idle-tijd tel je als terug (je raakt net muis of toetsen aan). */
export const TERUG_S = 30;
/** Hoe vaak de pagina kijkt. */
export const AANWEZIG_POLL_MS = 30_000;

export interface AanwezigUitkomst {
  weg: boolean;
  /** Precies één overgang: van weg naar terug. Alleen dáárop mag gereageerd
   *  worden; elke poll "terug" vieren zou elke 30 seconden groeten. */
  kwamTerug: boolean;
}

export function beoordeelAanwezigheid(vorigeWeg: boolean | null, idleS: number): AanwezigUitkomst {
  const weg = idleS >= WEG_S;
  return {
    weg,
    // null = eerste meting na app-start: nooit groeten voor het opstarten zelf.
    kwamTerug: vorigeWeg === true && idleS < TERUG_S,
  };
}
