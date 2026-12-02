/**
 * Het randlicht op het notch-eiland (2 dec). De eerste versie was een stille
 * 1px-lijn die op een donker bureaublad wegviel; Luka: "edge glow en luxe
 * uitstraling". Deze test bewaakt de vorm, niet de schoonheid: de stromende
 * haarlijn bestaat, kleurt mee met elke toestand, en zwijgt bij verminderde
 * beweging. Bron lezen, geen render — de suite draait zonder DOM.
 */
import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

const CSS = readFileSync(join(__dirname, 'AxeOverlayNotch.css'), 'utf8');

describe('de stromende haarlijn op het eiland', () => {
  it('bestaat als ::before met een gradient in het accent van de toestand', () => {
    expect(CSS).toContain('.axe-ov::before');
    expect(CSS).toContain('rgba(var(--rand-accent), var(--rand-piek))');
    expect(CSS).toContain('animation: axe-rand-stroom var(--rand-tempo) linear infinite');
  });
  it('stroomt over de rand (background-position keyframes)', () => {
    expect(CSS).toContain('@keyframes axe-rand-stroom');
  });
  it('kleurt en versnelt mee per toestand', () => {
    for (const toestand of ['rust', 'denkt', 'luistert', 'wacht', 'onbereikbaar']) {
      const blok = CSS.match(new RegExp(`\\.axe-ov\\[data-toestand='${toestand}'\\][^}]*\\{[^}]*\\}`, 's'));
      expect(blok, toestand).toBeTruthy();
      expect(blok![0], toestand).toContain('--rand-accent:');
      expect(blok![0], toestand).toContain('--rand-piek:');
      expect(blok![0], toestand).toContain('--rand-tempo:');
    }
  });
  it('de kijk-hier-flits mag de lijn wit maken', () => {
    expect(CSS).toContain('.axe-ov.axe-ov--blik { --rand-lijn: rgba(255, 255, 255, 0.45); --rand-accent: 255, 255, 255;');
  });
  it('bij verminderde beweging staat de haarlijn stil maar blijft hij zichtbaar', () => {
    const media = CSS.match(/@media \(prefers-reduced-motion: reduce\) \{[^}]*\}[^}]*\}/s);
    expect(media).toBeTruthy();
    expect(media![0]).toContain('.axe-ov::before');
    expect(media![0]).toContain('animation: none');
  });
  it('het is een lijn, geen vulling: geen eigen achtergrondvlak op de schil', () => {
    /* De schil achtergrond blijft het kaartmateriaal; de rand bestaat uit
       box-shadow-lijnen en de 2px haarlijn. */
    expect(CSS).toContain('background: var(--axe-notch-shell);');
    expect(CSS).toContain('height: 2px;');
  });
});
