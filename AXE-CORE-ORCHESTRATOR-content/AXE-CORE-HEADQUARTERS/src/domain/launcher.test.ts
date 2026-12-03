import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { filterItems, groepeer, linksNaarItems, SOORT_TITEL, SOORT_VOLGORDE, type LauncherItem } from './launcher';

/**
 * De Alles-launcher (3 dec, Luka): "alle platformen, websites, apps en AI bij
 * elkaar, netjes en terug te vinden".
 *
 * Twee helften. De domeinregels (zoeken, groeperen) zijn echt getoetst; de
 * bedrading (bestaat de pagina, kent de route hem, zijn de Tauri-commands
 * aangemeld) is bewezen door de bron te lezen, zoals notchVastgezet.test.ts
 * doet -- deze suite draait zonder DOM en zonder Tauri.
 */

const hier = dirname(fileURLToPath(import.meta.url));
const lees = (p: string) => readFileSync(resolve(hier, p), 'utf8');

const item = (soort: LauncherItem['soort'], naam: string, extra: Partial<LauncherItem> = {}): LauncherItem =>
  ({ id: `${soort}-${naam}`, naam, soort, ...extra });

describe('de launcher zoekt en groepeert', () => {
  const items: LauncherItem[] = [
    item('platform', 'Trading OS', { url: 'https://tradingosapp.com' }),
    item('platform', 'AXE Companion', { url: 'https://www.axecompanion.com' }),
    item('mac-app', 'Safari', { pad: '/Applications/Safari.app' }),
    item('mac-app', 'Xcode', { pad: '/Applications/Xcode.app' }),
    item('link', 'Kimi', { url: 'https://kimi.com', waarom: 'AI-assistent' }),
  ];

  it('zoekt hoofdletterongevoelig over naam, waarom en url', () => {
    expect(filterItems(items, 'safari').map((i) => i.naam)).toEqual(['Safari']);
    expect(filterItems(items, 'AI-ASSISTENT').map((i) => i.naam)).toEqual(['Kimi']);
    expect(filterItems(items, 'tradingosapp').map((i) => i.naam)).toEqual(['Trading OS']);
    expect(filterItems(items, '')).toHaveLength(5);
    expect(filterItems(items, '   ')).toHaveLength(5);
    expect(filterItems(items, 'bestaat-niet')).toEqual([]);
  });

  it('groepeert in de vaste volgorde en laat lege secties weg', () => {
    const groepen = groepeer(items);
    expect(groepen.map((g) => g.soort)).toEqual([...SOORT_VOLGORDE]);
    expect(groepen[0].items.map((i) => i.naam)).toEqual(['Trading OS', 'AXE Companion']);

    const zonderMac = groepeer(items.filter((i) => i.soort !== 'mac-app'));
    expect(zonderMac.map((g) => g.soort)).toEqual(['platform', 'link']);
    expect(SOORT_TITEL.platform).toBe('My platforms');
  });

  it('zet bureau-links om met titel, url en waarom', () => {
    const uit = linksNaarItems([
      { id: 'a1', url: 'https://claude.ai', titel: 'Claude', map: 'AI', waarom: 'tweede brein' },
      { id: 'b2', url: 'https://resend.com', titel: 'Resend', map: 'Tools', waarom: '' },
    ]);
    expect(uit[0]).toMatchObject({ soort: 'link', naam: 'Claude', url: 'https://claude.ai', waarom: 'tweede brein' });
    expect(uit[1].waarom).toBe('Tools'); /* geen waarom: de map is de context */
    expect(uit[0].id).toBe('link-a1');
  });
});

describe('de launcher is aangesloten, niet alleen gebouwd', () => {
  const rust = lees('../../src-tauri/src/lib.rs');
  const module = lees('../../src-tauri/src/launcher.rs');
  const app = lees('../app/App.tsx');
  const nav = lees('./navRegistry.ts');
  const pagina = lees('../presentation/pages/AllesPage.tsx');

  it('de Rust-kant kent de drie commands en meldt ze aan', () => {
    expect(rust).toContain('mod launcher;');
    for (const naam of ['mac_apps', 'app_icoon', 'open_app']) {
      expect(rust).toContain(`async fn ${naam}`);
      expect(rust).toMatch(new RegExp(`generate_handler!\\[[\\s\\S]*?${naam},`));
    }
  });

  it('de module accepteert alleen apps uit Applications', () => {
    expect(module).toContain('/Applications');
    expect(module).toContain('fn toegestaan');
  });

  it('de pagina staat op een route en in de navigatie', () => {
    expect(app).toContain('AllesPage');
    expect(app).toMatch(/path="alles"/);
    expect(nav).toContain("'/alles'");
  });

  it('de pagina roept de commands aan en toont de drie bronnen', () => {
    expect(pagina).toContain("'mac_apps'");
    expect(pagina).toContain("'app_icoon'");
    expect(pagina).toContain("'open_app'");
    expect(pagina).toContain('EIGEN_APPS');
    expect(pagina).toContain('haalBureau');
    expect(pagina).toContain('groepeer');
    expect(pagina).toContain('filterItems');
  });
});
