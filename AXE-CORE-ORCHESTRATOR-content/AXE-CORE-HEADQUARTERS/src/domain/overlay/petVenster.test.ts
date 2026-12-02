import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  petKlikDoel,
  petStemming,
  PET_BLIJ_MS,
  PET_RAND_X,
  PET_RAND_Y,
  PET_SLEEP_DREMPEL,
  PET_VENSTER_B,
  PET_VENSTER_H,
  bewaarPetAan,
  isSleep,
  leesPetAan,
  petPlek,
} from './petVenster';

/**
 * De desktop-pet bestaat uit vier bestanden die elkaar moeten vinden: het
 * domein (dit bestand), de gateway (het venster), de pagina (het gezicht) en
 * de schil (de knop en de terugkeer bij start). De suite draait zonder DOM,
 * dus de bedrading wordt bewezen door de bron te lezen — hetzelfde patroon
 * als vensterSchaduw.test.ts. Staat de bedrading er niet, dan telt de pet
 * als dood code.
 */

const SRC = resolve(__dirname, '../..');

describe('petVenster-domein', () => {
  it('houdt de sleepdrempel op de macOS-grens van 6 px', () => {
    expect(PET_SLEEP_DREMPEL).toBe(6);
    expect(isSleep(3, 3)).toBe(false);
    expect(isSleep(6, 0)).toBe(true);
    expect(isSleep(0, -7)).toBe(true);
  });

  it('zet de eerste plek rechtsonder, met ruimte voor het Dock', () => {
    const plek = petPlek({ x: 0, y: 0, b: 2560, h: 1440 });
    expect(plek).toEqual({ x: 2560 - PET_VENSTER_B - PET_RAND_X, y: 1440 - PET_VENSTER_H - PET_RAND_Y });
    /* Op een tweede scherm met eigen oorsprong moet hij dáár landen. */
    expect(petPlek({ x: -1920, y: 200, b: 1920, h: 1080 })).toEqual({
      x: -1920 + 1920 - PET_VENSTER_B - PET_RAND_X,
      y: 200 + 1080 - PET_VENSTER_H - PET_RAND_Y,
    });
  });

  it('leest de aan-vlag veilig ook zonder localStorage (node, geen DOM)', () => {
    expect(leesPetAan()).toBe(false);
    expect(() => bewaarPetAan(true)).not.toThrow();
    expect(leesPetAan()).toBe(false);
  });

  it('houdt de blije klik kort genoeg om geen stemming te lijken', () => {
    expect(PET_BLIJ_MS).toBeGreaterThanOrEqual(800);
    expect(PET_BLIJ_MS).toBeLessThanOrEqual(3000);
  });
});

describe('petVenster-bedrading', () => {
  it('heeft een eigen zwevend venster in de gateway', () => {
    const bron = readFileSync(resolve(SRC, 'infrastructure/gateways/zwevendeVensters.ts'), 'utf8');
    expect(bron).toContain("route: '/float/pet'");
    expect(bron).toContain("'pet'");
    expect(bron).toContain('export async function wisselPet');
  });

  it('is bereikbaar als route', () => {
    const bron = readFileSync(resolve(SRC, 'app/App.tsx'), 'utf8');
    expect(bron).toContain('path="/float/pet"');
    expect(bron).toContain('FloatPet');
  });

  it('heeft een knop in het radiale dok', () => {
    const bron = readFileSync(resolve(SRC, 'presentation/components/layout/RadiaalDok.tsx'), 'utf8');
    expect(bron).toContain('wisselPet');
  });

  it('komt bij een herstart alleen terug via de schil', () => {
    const schil = readFileSync(resolve(SRC, 'presentation/components/layout/AppShell.tsx'), 'utf8');
    expect(schil).toContain('usePetBijStart');
    const hook = readFileSync(resolve(SRC, 'presentation/hooks/usePetBijStart.ts'), 'utf8');
    expect(hook).toContain('leesPetAan');
    expect(hook).toContain("openZwevend('pet')");
  });

  it('gebruikt het echte AXE-gezicht, geen eigen tekening', () => {
    const pagina = readFileSync(resolve(SRC, 'presentation/pages/FloatPet.tsx'), 'utf8');
    expect(pagina).toContain('AxeGezicht');
    expect(pagina).toContain('levend');
  });
});

describe('pet-status en praten', () => {
  it('vertaalt de toestand zoals de notch dat doet', () => {
    expect(petStemming('rust')).toBe('rust');
    expect(petStemming('luistert')).toBe('rust');
    expect(petStemming('denkt')).toBe('werkt');
    expect(petStemming('werkt')).toBe('werkt');
    expect(petStemming('wacht')).toBe('wacht');
    expect(petStemming('onbereikbaar')).toBe('fout');
  });

  it('stuurt een klik naar approvals als er iets op Luka wacht, anders naar de chat', () => {
    expect(petKlikDoel('wacht')).toBe('approvals');
    expect(petKlikDoel('werkt')).toBe('chat');
    expect(petKlikDoel('rust')).toBe('chat');
  });

  it('deelt de statusbeslissing met de notch (geen eigen oordeel)', () => {
    const pagina = readFileSync(resolve(SRC, 'presentation/pages/FloatPet.tsx'), 'utf8');
    expect(pagina).toContain('beoordeelNotch');
    expect(pagina).toContain("emit('axe-notch:open'");
  });

  it('de notch luistert naar het open-verzoek en opent het gesprek', () => {
    const notch = readFileSync(resolve(SRC, 'presentation/pages/FloatAxe.tsx'), 'utf8');
    expect(notch).toContain("'axe-notch:open'");
    expect(notch).toContain("dockTop(true)");
  });
});
