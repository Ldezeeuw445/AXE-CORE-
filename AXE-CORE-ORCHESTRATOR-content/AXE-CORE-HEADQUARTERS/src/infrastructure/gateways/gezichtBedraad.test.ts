import { existsSync, readFileSync, statSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import { MODEL_PAD } from '@/infrastructure/gateways/gezichtHerkenning';

/**
 * Het gezichtsdeel is aangesloten, draait lokaal, en lekt niets.
 */

const HQ = resolve(__dirname, '../../..');
const lees = (p: string) => readFileSync(resolve(HQ, 'src', p), 'utf8');

describe('de modellen staan in de app en niet op een CDN', () => {
  it('alle vijf liggen in public/human-models', () => {
    // Dit moet werken op het inlogvenster. Daar wil je niet ontdekken dat je
    // wifi nog aan het verbinden is.
    for (const m of ['blazeface', 'facemesh', 'faceres', 'antispoof', 'liveness']) {
      for (const ext of ['json', 'bin']) {
        const pad = resolve(HQ, 'public/human-models', `${m}.${ext}`);
        expect(existsSync(pad), `${m}.${ext} ontbreekt`).toBe(true);
        expect(statSync(pad).size).toBeGreaterThan(1000);
      }
    }
  });

  it('en de code wijst daar ook naartoe', () => {
    expect(MODEL_PAD).toBe('/human-models/');
    const motor = lees('infrastructure/gateways/gezichtHerkenning.ts');
    expect(motor).toContain('modelBasePath: MODEL_PAD');
    // Geen CDN-terugval: die zou stil intreden precies wanneer het niet mag.
    expect(motor).not.toMatch(/https?:\/\/.*(cdn|jsdelivr|unpkg|googleapis)/);
  });

  it('iris, emotion en de rest staan uit', () => {
    // Elk model dat aanstaat kost rekentijd op een vergrendelde Mac en MB's
    // in de bundel, voor antwoorden waar niemand om vroeg.
    const motor = lees('infrastructure/gateways/gezichtHerkenning.ts');
    for (const uit of ['iris', 'emotion', 'body', 'hand', 'object', 'gesture', 'segmentation']) {
      expect(motor, `${uit} hoort uit te staan`).toMatch(new RegExp(`${uit}:\\s*\\{?\\s*enabled:\\s*false`));
    }
    for (const aan of ['description', 'antispoof', 'liveness', 'mesh']) {
      expect(motor, `${aan} hoort aan te staan`).toMatch(new RegExp(`${aan}:\\s*\\{\\s*enabled:\\s*true`));
    }
  });
});

describe('de inschrijving staat in de Keychain, nergens anders', () => {
  it('niet in een instelling en niet in localStorage', () => {
    // Instellingen synchroniseren naar Supabase. Dan zou Luka's biometrie in
    // een database staan waar hij hem nooit heeft neergezet.
    const sectie = lees('presentation/components/settings/GezichtInschrijvenSection.tsx');
    expect(sectie).toContain('gezichtBewaren');
    // Deze regel stond eerst op "geen localStorage in dit bestand". Dat was te
    // grof: het dagboek van de laatste poging gebruikt localStorage, en dat
    // hoort ook zo -- het zijn tellingen en een reden, en die horen op deze
    // machine te blijven. Wat niet mag is biometrie. Dus toetsen we dát, net
    // als bij saveSetting hieronder, in plaats van het woord te verbieden.
    const regelsMetOpslag = sectie.split('\n').filter((r) => r.includes('localStorage'));
    for (const r of regelsMetOpslag) {
      expect(r, `gezichtsdata in localStorage: ${r.trim()}`).not.toMatch(/monsters|embedding|inschrijving/i);
    }
    // De schuifjes mogen wel: dat zijn getallen, geen gezicht.
    const regelsMetSave = sectie.split('\n').filter((r) => r.includes('saveSetting'));
    expect(regelsMetSave.length).toBeGreaterThan(0);
    for (const r of regelsMetSave) {
      expect(r, `instelling met gezichtsdata: ${r.trim()}`).not.toMatch(/monsters|embedding|inschrijving/i);
    }
  });

  it('en de Rust-kant bewaart hem onder een eigen rekening', () => {
    const rust = readFileSync(resolve(HQ, 'src-tauri/src/ontgrendelen.rs'), 'utf8');
    expect(rust).toContain('GEZICHT_REKENING');
    expect(rust).toContain('pub fn gezicht_bewaren');
    expect(rust).toContain('pub fn gezicht_lezen');
    expect(rust).toContain('pub fn gezicht_wissen');
  });
});

describe('de lus doet alleen iets als het hoort', () => {
  const hook = lees('presentation/hooks/useGezichtUnlock.ts');

  it('hij hangt aan de slotmeting en niet aan een eigen timer', () => {
    expect(hook).toContain('opSchermStand(');
    expect(hook).toContain("=== 'op-slot'");
  });

  it('de camera gaat dicht als het scherm opengaat én in de opruiming', () => {
    // Een groen cameralampje dat uren brandt terwijl er niemand is, is precies
    // het soort ding waarvan je denkt dat er iets meekijkt.
    const sluiten = hook.split('sluitCamera()').length - 1;
    expect(sluiten, 'sluitCamera moet op meerdere paden staan').toBeGreaterThanOrEqual(3);
    expect(hook).toContain('finally');
  });

  it('en de goedkope controles staan vóór de camera', () => {
    // Het lampje aanzetten om daarna te ontdekken dat er geen wachtwoord
    // staat, is de verkeerde volgorde.
    const body = hook.slice(hook.indexOf('const ronde'));
    const check = body.indexOf('magProberen(stand)');
    const camera = body.indexOf('openCamera(');
    expect(check).toBeGreaterThan(-1);
    expect(camera).toBeGreaterThan(-1);
    expect(check, 'magProberen moet vóór openCamera staan').toBeLessThan(camera);
  });

  it('het staat achter een eigen keuze die standaard uit staat', () => {
    expect(hook).toContain('GEZICHT_AAN_SLEUTEL');
    expect(hook).toContain('loadSetting(GEZICHT_AAN_SLEUTEL, false)');
  });

  it('en hij draait alleen in het hoofdvenster', () => {
    // Twee vensters is twee camera's, en dan werkt er geen van beide.
    expect(hook).toContain('isHoofdvenster()');
  });
});

describe('aangesloten in de app', () => {
  it('de hook draait', () => {
    expect(lees('app/App.tsx')).toContain('useGezichtUnlock();');
  });

  it('en het inschrijfscherm staat in Settings', () => {
    expect(lees('presentation/pages/SettingsPage.tsx')).toContain('<GezichtInschrijvenSection />');
  });
});

describe('het video-element hangt in de pagina', () => {
  const hook = lees('presentation/hooks/useGezichtUnlock.ts');

  it('hij wordt toegevoegd aan de DOM', () => {
    // Dit was de fout die het geheel brak (3 dec). `createElement('video')`
    // zonder `appendChild`: de camera ging wel aan -- groen lampje -- maar een
    // losgekoppeld element staat niet in de renderboom, dus WebKit levert er
    // geen frames aan. `videoWidth` blijft 0, `human.detect()` krijgt een leeg
    // beeld, en vijf seconden later gaat de camera uit zonder iets gezien te
    // hebben. Het inschrijven werkte wél, want daar is de video een echt
    // element in de kaart. Dat verschil was alles.
    expect(hook).toContain('document.body.appendChild(video)');
  });

  it('en wordt verborgen zonder uit de renderboom te vallen', () => {
    // `display: none` of `visibility: hidden` halen hem er net zo goed uit.
    const stijl = hook.match(/video\.style\.cssText\s*=\s*\n?\s*'([^']*)'/);
    expect(stijl, 'de stijlregel voor het verborgen videovenster staat er niet meer').not.toBeNull();
    expect(stijl![1]).not.toMatch(/display\s*:\s*none/);
    expect(stijl![1]).not.toMatch(/visibility\s*:\s*hidden/);
    expect(stijl![1]).toMatch(/width:\s*\d+px/);
  });

  it('en er wordt gewacht tot er echt beeld is', () => {
    // `play()` komt terug voordat de eerste frame binnen is. Meten op 0x0
    // levert geen gezicht op -- dezelfde fout, maar dan een tik lang.
    expect(hook).toContain('video.videoWidth === 0');
  });

  it('en hij wordt weer opgeruimd', () => {
    expect(hook).toContain('video.remove()');
  });
});

describe('een mislukte poging laat een spoor na', () => {
  const hook = lees('presentation/hooks/useGezichtUnlock.ts');

  it('elke uitkomst gaat het dagboek in, ook een fout', () => {
    // Stil opvangen achter een vergrendeld scherm betekende dat er niets te
    // onderzoeken was toen het niet werkte. Een fout die je niet kunt zien is
    // geen opgevangen fout; het is een fout die je kwijt bent.
    expect(hook).toContain('bewaarPoging(');
    const staart = hook.slice(hook.indexOf('} finally {'));
    expect(staart, 'bewaarPoging hoort in finally, zodat ook een worp geteld wordt')
      .toContain('bewaarPoging(');
  });

  it('en Luka kan het teruglezen in Settings', () => {
    const sectie = lees('presentation/components/settings/GezichtInschrijvenSection.tsx');
    expect(sectie).toContain('pogingTekst(');
  });
});
