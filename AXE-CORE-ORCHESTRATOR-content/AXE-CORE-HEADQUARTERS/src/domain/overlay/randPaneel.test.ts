/**
 * Het rand-paneel (2 dec): de parse van `git diff --stat` + `git status
 * --porcelain` is hier echt te toetsen. De bedrading (Rust-opdracht, route,
 * dok-knop, venster-gateway) bewijzen we door de bron te lezen — de suite
 * draait zonder DOM, dus renderen bewijst niets (zelfde patroon als
 * AxeOverlayNotch.leven.test.ts).
 */
import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { gitStandTekst, leesGitStand, paneelHoogte, PANEEL_H_MAX } from './randPaneel';

const ROOT = join(__dirname, '..', '..', '..');
const lees = (p: string) => readFileSync(join(ROOT, p), 'utf8');

describe('leesGitStand', () => {
  it('leest bestanden, plus en min uit de samenvatting', () => {
    const ruw = ' src/a.ts | 10 +++--\n 7 files changed, 120 insertions(+), 30 deletions(-)\n-- ongetrackt --\n';
    expect(leesGitStand(ruw)).toEqual({ bestanden: 7, plus: 120, min: 30, ongetrackt: 0, leeg: false });
  });

  it('verkort insertions en deletions ook (git schrijft "1 insertion(+)" enkelvoud)', () => {
    const ruw = ' 1 file changed, 1 insertion(+)\n-- ongetrackt --\n';
    expect(leesGitStand(ruw)).toMatchObject({ bestanden: 1, plus: 1, min: 0, leeg: false });
  });

  it('telt ongetrackte bestanden uit de porcelain-regels', () => {
    const ruw = '\n-- ongetrackt --\n?? src/nieuw.ts\n?? docs/notitie.md\n M src/oud.ts\n';
    const g = leesGitStand(ruw);
    expect(g.ongetrackt).toBe(2);
    expect(g.leeg).toBe(false);
  });

  it('een schone werkboom is leeg', () => {
    expect(leesGitStand('\n-- ongetrackt --\n').leeg).toBe(true);
  });

  it('elke onbekende vorm telt als leeg, nooit als oude cijfers', () => {
    const g = leesGitStand('fatal: not a git repository');
    expect(g).toEqual({ bestanden: 0, plus: 0, min: 0, ongetrackt: 0, leeg: true });
  });
});

describe('gitStandTekst', () => {
  it('zet de cijfers in één regel', () => {
    expect(gitStandTekst({ bestanden: 7, plus: 120, min: 30, ongetrackt: 2, leeg: false }))
      .toBe('7 files · +120 −30 · 2 new');
  });
  it('enkelvoud zonder s', () => {
    expect(gitStandTekst({ bestanden: 1, plus: 3, min: 0, ongetrackt: 0, leeg: false })).toBe('1 file · +3 −0');
  });
  it('leeg is een eerlijk "No changes"', () => {
    expect(gitStandTekst({ bestanden: 0, plus: 0, min: 0, ongetrackt: 0, leeg: true })).toBe('No changes');
  });
});

describe('paneelHoogte', () => {
  it('neemt zestig procent van het scherm, met een bovengrens', () => {
    expect(paneelHoogte(1000)).toBe(600);
    expect(paneelHoogte(2000)).toBe(PANEEL_H_MAX);
  });
});

describe('bedrading', () => {
  it('de hook schrijft de projectmap mee, anders kan de git-stand nooit bij Claude\'s map', () => {
    expect(lees('scripts/claude-notch-hook.py')).toContain('s["cwd"]');
  });
  it('de Tauri-opdracht git_wijzigingen bestaat én is geregistreerd', () => {
    const lib = lees('src-tauri/src/lib.rs');
    expect(lib).toContain('fn git_wijzigingen');
    expect(lib).toContain('git_wijzigingen,');
  });
  it('de gateway kent het paneel en zet het rechts op het scherm', () => {
    const g = lees('src/infrastructure/gateways/zwevendeVensters.ts');
    expect(g).toContain("'axe-float-paneel'");
    expect(g).toContain("route: '/float/paneel'");
    expect(g).toContain("type === 'paneel'");
  });
  it('de route en de pagina bestaan en lezen dezelfde bronnen als de notch', () => {
    expect(lees('src/app/App.tsx')).toContain('"/float/paneel"');
    const pagina = lees('src/presentation/pages/FloatPaneel.tsx');
    expect(pagina).toContain("'lees_claude_live'");
    expect(pagina).toContain("'git_wijzigingen'");
    expect(pagina).toContain("'claude_antwoord'");
    expect(pagina).toContain("import './FloatPaneel.css'");
  });
  it('de dok heeft een knop die het paneel wisselt', () => {
    expect(lees('src/presentation/components/layout/RadiaalDok.tsx')).toContain("wisselZwevend('paneel')");
  });
  it('claudeLive geeft de projectmap door', () => {
    expect(lees('src/domain/overlay/claudeLive.ts')).toContain('cwd:');
  });
});
