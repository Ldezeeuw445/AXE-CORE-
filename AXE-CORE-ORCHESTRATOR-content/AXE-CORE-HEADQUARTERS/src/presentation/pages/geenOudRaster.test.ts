/** UI-MAATSTAF regel 2 (1.0d, 3 dec): geen tab bouwt nog op LIST_GRID of STAT_ROW. */
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';

function bestanden(dir: string): string[] {
  return readdirSync(dir).flatMap(n => {
    const p = join(dir, n);
    return statSync(p).isDirectory() ? bestanden(p) : /\.tsx$/.test(n) && !/\.test\./.test(n) ? [p] : [];
  });
}

describe('geen oud raster in tabs', () => {
  it('pagina\'s gebruiken KaartRaster/StatRij, niet LIST_GRID of STAT_ROW', () => {
    const fout = bestanden('src/presentation/pages').filter(f => /\b(LIST_GRID|STAT_ROW)\b/.test(readFileSync(f, 'utf8')));
    expect(fout).toEqual([]);
  });

  // Regel 1 (3 dec, Maps): een pagina schildert geen eigen vlak. Maps had een
  // zwarte HUD-plaat met bg-[#030406] op kop, strook en voet.
  it('geen tabpagina schildert een eigen kleurvlak (bg-[#...])', () => {
    const fout = readdirSync('src/presentation/pages')
      .filter(n => /\.tsx$/.test(n))
      .filter(n => /bg-\[#/.test(readFileSync(join('src/presentation/pages', n), 'utf8')));
    expect(fout).toEqual([]);
  });

  it('Maps houdt vaste kolommen: kaart 9/12, paneel 3/12, vier paneelknoppen naast elkaar', () => {
    const s = readFileSync('src/presentation/pages/Maps3D.tsx', 'utf8');
    expect(s).not.toMatch(/auto-fill|HUD_BASE_BG/);
    expect(s).toMatch(/lg:grid-cols-12/);
    expect(s).toMatch(/grid grid-cols-4/);
  });
});
