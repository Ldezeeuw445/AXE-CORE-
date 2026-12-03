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
});
