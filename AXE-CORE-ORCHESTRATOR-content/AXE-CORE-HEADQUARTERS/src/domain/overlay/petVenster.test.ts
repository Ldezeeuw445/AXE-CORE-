import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  petKlikDoel,
  petStemming,
  PET_ACTIE_MS,
  PET_BALLON_MS,
  PET_BLIJ_MS,
  PET_IDLE_ACTIES,
  PET_IDLE_MAX_MS,
  PET_IDLE_MIN_MS,
  PET_RAND_X,
  PET_RAND_Y,
  PET_SLEEP_DREMPEL,
  PET_VENSTER_B,
  PET_VENSTER_H,
  bewaarPetAan,
  idleWachtMs,
  isSleep,
  kiesIdleActie,
  leesPetAan,
  petBallon,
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

/**
 * Het leven van 2 dec (Luka: "zoals de Kimi-pet"): one-shot-acties in rust,
 * een hupje als hij op je wacht, en een ballon bij iets dat je moet weten.
 */
describe('pet-leven', () => {
  it('wacht tussen eigen initiatieven lang genoeg om geen afleiding te zijn', () => {
    expect(PET_IDLE_MIN_MS).toBeGreaterThanOrEqual(10_000);
    expect(PET_IDLE_MAX_MS).toBeLessThanOrEqual(60_000);
    expect(idleWachtMs(() => 0)).toBe(PET_IDLE_MIN_MS);
    expect(idleWachtMs(() => 0.999)).toBeLessThan(PET_IDLE_MAX_MS);
  });

  it('kiest nooit twee keer dezelfde actie achter elkaar', () => {
    for (const vorige of PET_IDLE_ACTIES) {
      for (const w of [0, 0.33, 0.66, 0.999]) {
        const a = kiesIdleActie(vorige, () => w);
        expect(PET_IDLE_ACTIES).toContain(a);
        expect(a).not.toBe(vorige);
      }
    }
  });

  it('heeft voor elke actie een duur die met de CSS klopt', () => {
    for (const a of PET_IDLE_ACTIES) {
      expect(PET_ACTIE_MS[a]).toBeGreaterThan(0);
    }
    const css = readFileSync(resolve(SRC, 'presentation/pages/FloatPet.css'), 'utf8');
    for (const a of PET_IDLE_ACTIES) {
      // De animatieduur in de CSS (bijv. 0.9s) is de domeinduur in seconden.
      expect(css).toContain(`axe-pet--${a}`);
      expect(css).toContain(`${(PET_ACTIE_MS[a] / 1000).toFixed(2).replace(/0$/, '')}s`);
    }
  });

  it('toont een ballon alleen bij een verandering die Luka moet weten', () => {
    expect(petBallon('rust', 'rust', 'alles rustig')).toBeNull();
    expect(petBallon('werkt', 'rust', 'alles rustig')).toBeNull();
    expect(petBallon('rust', 'wacht', '1 vraag wacht op jou')).toBe('1 vraag wacht op jou');
    expect(petBallon('werkt', 'onbereikbaar', 'geen verbinding')).toBe('geen verbinding');
    expect(PET_BALLON_MS).toBeGreaterThanOrEqual(2500);
    expect(PET_BALLON_MS).toBeLessThanOrEqual(8000);
  });

  it('is bedraad: de pagina gebruikt het leven en de CSS tekent het', () => {
    const pagina = readFileSync(resolve(SRC, 'presentation/pages/FloatPet.tsx'), 'utf8');
    expect(pagina).toContain("import './FloatPet.css'");
    expect(pagina).toContain('kiesIdleActie');
    expect(pagina).toContain('petBallon');
    expect(pagina).toContain('axe-pet__ballon');
    expect(pagina).toContain('data-toestand={toestand}');
    const css = readFileSync(resolve(SRC, 'presentation/pages/FloatPet.css'), 'utf8');
    for (const a of PET_IDLE_ACTIES) expect(css).toContain(`@keyframes axe-pet-${a}`);
    expect(css).toContain(".axe-pet[data-toestand='wacht']");
    expect(css).toMatch(/@media \(prefers-reduced-motion: reduce\)[\s\S]*animation:\s*none/);
  });
});
