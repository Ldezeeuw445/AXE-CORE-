import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';

/**
 * Het ontgrendelen is aangesloten, en het wachtwoord blijft waar het hoort.
 *
 * Dit is een andere soort wacht dan de meeste hier. Bij de meeste functies is
 * "bestaat wel, wordt niet aangeroepen" zonde. Bij deze is het ergste geval
 * andersom: dat het wachtwoord op een plek terechtkomt waar niemand het zocht.
 * Daarom staan er twee soorten controles in: of het werkt, én of het niet
 * lekt.
 */

const APP = resolve(__dirname, '../../..', 'src');
const TAURI = resolve(__dirname, '../../..', 'src-tauri');
const lees = (p: string) => readFileSync(resolve(APP, p), 'utf8');
const rust = (p: string) => readFileSync(resolve(TAURI, p), 'utf8');

describe('de commando\'s bestaan en zijn aangemeld', () => {
  const lib = rust('src/lib.rs');

  it('de module is er', () => {
    expect(lib).toContain('mod ontgrendelen;');
  });

  it('en alle vijf commando\'s staan in de desktop-lijst', () => {
    for (const c of ['toegankelijkheid_toegestaan', 'wachtwoord_bewaren', 'wachtwoord_aanwezig', 'wachtwoord_wissen', 'ontgrendel_nu']) {
      expect(lib, `${c} is niet aangemeld`).toContain(`ontgrendelen::${c},`);
    }
  });
});

describe('de drie grenzen staan in Rust, niet in de webview', () => {
  const mod = rust('src/ontgrendelen.rs');

  it('alleen typen als het scherm écht op slot zit', () => {
    // Dit is de belangrijkste regel van de hele functie. Zonder deze zou een
    // fout in de webview het wachtwoord kunnen laten typen in een document,
    // een chatvenster of een terminal -- in platte tekst, op het scherm.
    expect(mod).toContain('crate::scherm_slot::op_slot()');
    const body = mod.slice(mod.indexOf('pub fn ontgrendel_nu'));
    const slot = body.indexOf('op_slot()');
    const typen = body.indexOf('set_string');
    expect(slot).toBeGreaterThan(-1);
    expect(typen).toBeGreaterThan(-1);
    expect(slot, 'de slotcontrole moet vóór het typen staan').toBeLessThan(typen);
  });

  it('en alleen met Accessibility', () => {
    expect(mod).toContain('AXIsProcessTrusted()');
  });

  it('en niet in een lus', () => {
    expect(mod).toContain('RUST_MS');
    expect(mod).toContain('LAATSTE_POGING');
  });

  it('het geheim wordt overschreven na gebruik', () => {
    // Geen garantie in Rust, maar wel: niet nodeloos een kopie laten staan.
    expect(mod).toContain('geheim.fill(0)');
  });
});

describe('het wachtwoord komt nooit terug naar de webview', () => {
  const brug = lees('infrastructure/gateways/ontgrendelen.ts');
  const mod = rust('src/ontgrendelen.rs');

  it('er is geen commando dat het wachtwoord teruggeeft', () => {
    // `wachtwoord_aanwezig` geeft een boolean. Zou er ooit een lezer bij
    // komen, dan valt deze regel om -- en dat hoort hij te doen.
    expect(mod).toContain('pub fn wachtwoord_aanwezig() -> bool');
    expect(mod).not.toMatch(/pub fn wachtwoord_lezen|pub fn wachtwoord_tonen/);
  });

  it('en de brug vraagt er ook niet om', () => {
    expect(brug).not.toMatch(/invoke<string>\(\s*'wachtwoord/);
  });

  it('het staat niet in localStorage of een instelling', () => {
    // De Keychain of niets. Een instelling synchroniseert naar Supabase, en
    // dan staat je inlogwachtwoord in een database.
    const sectie = lees('presentation/components/settings/GezichtUnlockSection.tsx');
    expect(sectie).not.toContain('localStorage');
    expect(sectie).not.toContain('saveSetting');
    expect(sectie).toContain('wachtwoordBewaren');
  });

  it('en het invoerveld is een wachtwoordveld zonder autocomplete', () => {
    const sectie = lees('presentation/components/settings/GezichtUnlockSection.tsx');
    expect(sectie).toContain('type="password"');
    expect(sectie).toContain('autoComplete="off"');
  });
});

describe('Luka kan het zelf instellen en uitproberen', () => {
  it('de sectie staat in Settings', () => {
    expect(lees('presentation/pages/SettingsPage.tsx')).toContain('<GezichtUnlockSection />');
  });

  it('en de proef wacht op een echte vergrendeling in plaats van te doen alsof', () => {
    // Een knop die "ontgrendelt" terwijl het scherm open staat bewijst niets:
    // de Rust-kant weigert dat, en terecht. De proef moet dus wachten tot
    // Luka zelf vergrendelt.
    const sectie = lees('presentation/components/settings/GezichtUnlockSection.tsx');
    expect(sectie).toContain('opSchermStand(');
    expect(sectie).toContain('ontgrendelNu()');
  });
});
