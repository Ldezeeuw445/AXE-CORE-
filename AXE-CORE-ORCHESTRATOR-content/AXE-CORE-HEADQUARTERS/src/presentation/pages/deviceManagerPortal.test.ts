/**
 * Device Manager (2 dec, Luka: "Portal erin en sneller laden"). De suite draait
 * zonder DOM, dus de bron lezen: de lus-logica zelf staat getoetst in
 * domain/phone/schermLus.test.ts.
 */
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';

const bron = readFileSync(resolve(__dirname, 'DeviceManager.tsx'), 'utf8');
const portal = readFileSync(resolve(__dirname, 'PortalPage.tsx'), 'utf8');

describe('Device Manager', () => {
  it('heeft het Portal erin -- hetzelfde paneel als /portal, geen kopie', () => {
    expect(bron).toContain('<PortalPaneel ingebed />');
    // Smal (de Samsung zelf) boven het toestelbeeld, niet eronder.
    expect(bron.indexOf('{!naastElkaar && portal}')).toBeLessThan(bron.indexOf('{/* Toestelframe */}'));
    expect(portal).toMatch(/export default function PortalPage\(\) \{\s*return <PortalPaneel \/>;/);
  });

  it('ververst met de lus die wacht, niet met een setInterval die rondes opstapelt', () => {
    expect(bron).toContain('startSchermLus(');
    expect(bron).not.toMatch(/setInterval\(/);
  });

  it('wacht niet op de schermmaat voor het eerste scherm', () => {
    expect(bron).not.toMatch(/await phoneLook\('screen_size'/);
  });
});
