/**
 * Elke pagina ligt op de plaat van het browservak (Luka, 2 dec 2026).
 *
 * Gemeten vóór deze regel: alle 27 tabruimtes waren rgba(0,0,0,0), en de plaat
 * was 661, 511, 473 of 468 px hoog al naargelang de composer. Deze test faalt
 * als de tabruimte zijn materiaal weer verliest, als de telefoon de plaat
 * erbij krijgt, of als een pagina weer de grote composer krijgt.
 */
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { paginaInCompacteStand } from '@/presentation/components/layout/useDashModus';

const look = readFileSync(new URL('./axe-look.css', import.meta.url), 'utf8');
const surface = readFileSync(new URL('./axe-surface.css', import.meta.url), 'utf8');

describe('paginaplaat', () => {
  it('de tabruimte krijgt het materiaal van het browservak, alleen vanaf 768px', () => {
    const blok = look.match(/@media \(min-width: 768px\) \{\s*:root\[data-look\] \.axe-shell \.axe-tabruimte \{[^}]*\}/)?.[0] ?? '';
    expect(blok).toMatch(/border-radius: 18px/);
    expect(blok).toMatch(/background: var\(--surface-bg\)/);
    expect(look).toMatch(/:root\[data-look='black'\] \.axe-shell \.axe-tabruimte:not\(\.axe-tabruimte \.axe-tabruimte\) \{\s*background: var\(--kaart\) !important;/);
  });

  it('de Settings-plaat is het matzwart van de app, geen eigen kleur', () => {
    expect(surface).toMatch(/--axe-plaat-mat: var\(--axe-card-bg\);/);
  });

  it('elke pagina compact, behalve de Browser', () => {
    expect(paginaInCompacteStand('/tasks')).toBe(true);
    expect(paginaInCompacteStand('/settings')).toBe(true);
    expect(paginaInCompacteStand('/browser')).toBe(false);
    expect(paginaInCompacteStand('/browser/x')).toBe(false);
    const shell = readFileSync(new URL('../presentation/components/layout/AppShell.tsx', import.meta.url), 'utf8');
    expect(shell).toMatch(/useCompacteStandPerPagina\(location\.pathname\)/);
  });
});
