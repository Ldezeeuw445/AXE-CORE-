/**
 * goedkeurSneltoets.ts — ⌃⌥Y brengt je vanuit élke app naar wat op je wacht.
 *
 * De kaart en de knoppen voor goedkeuringen staan al in de notch
 * (AxeOverlayNotch, tab 'approvals'); wat ontbrak was een manier om daar te
 * komen terwijl een andere app voorop staat. Dat kan alleen het
 * besturingssysteem, dus de toets zelf wordt in Rust geregistreerd
 * (src-tauri/src/lib.rs, naast de mic-sneltoets) en stuurt één event. De
 * frontend (useGoedkeurSneltoets, in het hoofdvenster) opent dan de notch op
 * de approvals-tab.
 *
 * Wat de toets bewust NIET doet: goedkeuren. Een blinde "ja" op een toets die
 * je per ongeluk raakt is precies de fout die een goedkeuring moet vangen. De
 * toets brengt je erheen; de beslissing blijft een klik op Approve.
 */

/** De accelerator zoals Rust hem registreert. Control+Alt: beide modifier-rijen
 *  tegelijk, dus geen botsing met ⌃⌘- of ⌥-gewoontes van andere apps. */
export const GOEDKEUR_SNELTOETS = 'Control+Alt+KeyY';

/**
 * De naam van het Tauri-event dat Rust stuurt zodra de toets indrukt.
 * Staat ook in src-tauri/src/lib.rs — verandert hier één letter, dan moet die
 * daar mee, anders doet de toets stil niets meer (net als SNELTOETS_EVENT in
 * domain/voice/sneltoets.ts).
 */
export const GOEDKEUR_SNELTOETS_EVENT = 'axe://sneltoets-goedkeuring';
