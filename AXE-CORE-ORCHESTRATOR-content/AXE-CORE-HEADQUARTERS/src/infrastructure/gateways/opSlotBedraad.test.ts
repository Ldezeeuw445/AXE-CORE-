import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import { SCHERM_EVENT } from '@/infrastructure/gateways/schermSlot';

/**
 * De grens is aangesloten, en niet alleen gebouwd.
 *
 * Core's duurste ziekte is code die bestaat, getest is en door niemand wordt
 * aangeroepen (`dodeCode.test.ts` hield er in september 295 bij). Bij een
 * veiligheidsgrens is dat erger dan gewoon zonde: `opSlotBeleid` kan groen
 * staan terwijl het hele register gewoon open is, en dan bewijzen de achttien
 * tests ernaast niets.
 */

const APP = resolve(__dirname, '../../..', 'src');
const lees = (p: string) => readFileSync(resolve(APP, p), 'utf8');

describe('het scherm wordt echt gemeten', () => {
  it('de app start de meting bij het opstarten', () => {
    expect(lees('app/App.tsx')).toContain('startSchermSlot()');
  });

  it('en de Rust-kant stuurt op dezelfde naam als de webview luistert', () => {
    // Twee letterlijke strings in twee talen. Hernoemen aan één kant maakt de
    // meting stil kapot: geen fout, geen melding, alleen een stand die nooit
    // meer verandert.
    const rust = readFileSync(resolve(APP, '..', 'src-tauri/src/scherm_slot.rs'), 'utf8');
    expect(rust).toContain(`pub const SCHERM_EVENT: &str = "${SCHERM_EVENT}";`);
  });

  it('het commando staat in de desktop-lijst van Tauri', () => {
    // Zonder deze regel bestaat `scherm_op_slot` wel in Rust maar kan de
    // webview hem niet aanroepen, en blijft de stand bij het opstarten
    // onbekend tot de eerste verandering.
    const lib = readFileSync(resolve(APP, '..', 'src-tauri/src/lib.rs'), 'utf8');
    expect(lib).toContain('mod scherm_slot;');
    expect(lib).toContain('scherm_slot::scherm_op_slot,');
    expect(lib).toContain('scherm_slot::start(app.handle().clone());');
  });
});

describe('de grens zit op het pad dat hij moet afsluiten', () => {
  const stemtools = lees('presentation/store/realtimePartnerTools.ts');

  it('op slot krijgt het model de lijst met tools niet', () => {
    expect(stemtools).toContain('if (opSlotGeldt(schermStand())) return [];');
  });

  it('én een aanroep wordt alsnog geweigerd', () => {
    // Twee sloten, met opzet. Een stemsessie die al liep vóór het scherm op
    // slot ging heeft de tools nog in zijn geheugen en kan ze gewoon
    // aanroepen -- precies het geval dat telt: Luka praat, loopt weg, het
    // scherm gaat op slot, en er staat iemand anders bij het bureau.
    expect(stemtools).toContain('if (opSlotGeldt(schermStand()) && !magToolOpSlot(naam))');
    expect(stemtools).toContain('opSlotWeigering(naam)');
  });

  it('en dat tweede slot staat vóór de uitvoerder, niet erna', () => {
    const body = stemtools.slice(stemtools.indexOf('export async function runRegisterTool'));
    const slot = body.indexOf('opSlotGeldt');
    const uitvoeren = body.indexOf('runToolCall');
    expect(slot).toBeGreaterThan(-1);
    expect(uitvoeren).toBeGreaterThan(-1);
    expect(slot, 'de weigering moet vóór runToolCall staan').toBeLessThan(uitvoeren);
  });
});

describe('het wekwoord overleeft het vergrendelen', () => {
  const wake = lees('presentation/hooks/useWakeWord.ts');

  it('de focusregel geldt niet meer als het scherm op slot zit', () => {
    // Dit was de val. De herkenner stopt bij focusverlies (18 nov, om te
    // voorkomen dat AXE het toetsenbord wegtrok). Vergrendelt het scherm, dan
    // verliest AXE de focus aan het inlogvenster -- en dan zou hij juist in
    // het geval waarvoor Luka erom vroeg niets meer horen.
    expect(wake).toContain('magLuisterenOpSlot');
    expect(wake).toContain('heeftFocus || magLuisterenOpSlot');
  });

  it('en hij reageert ook op het vergrendelen zelf, niet alleen op focus', () => {
    // Gaat het scherm op slot terwijl de herkenner net gestopt is, dan komt
    // er geen focusgebeurtenis meer om hem weer aan te zetten.
    expect(wake).toContain('opSchermStand(');
  });

  it('en het blijft achter een eigen keuze die standaard uit staat', () => {
    expect(wake).toContain('OP_SLOT_SLEUTEL');
    expect(wake).toContain('loadSetting(OP_SLOT_SLEUTEL, false)');
  });
});

describe('en Luka kan hem zelf aanzetten', () => {
  const settings = lees('presentation/pages/SettingsPage.tsx');

  it('er staat een schakelaar in Settings', () => {
    // Zonder deze knop bestaat de hele grens wel, maar is er geen manier om
    // de functie aan te zetten behalve de instelling met de hand schrijven.
    // Dat is "gebouwd maar niet aangesloten" in zijn zuiverste vorm.
    expect(settings).toContain('OP_SLOT_SLEUTEL');
    expect(settings).toContain('saveSetting(OP_SLOT_SLEUTEL, next)');
    expect(settings).toContain('Talk while locked');
  });

  it('en hij staat standaard uit', () => {
    expect(settings).toContain('loadSetting(OP_SLOT_SLEUTEL, false)');
  });
});
