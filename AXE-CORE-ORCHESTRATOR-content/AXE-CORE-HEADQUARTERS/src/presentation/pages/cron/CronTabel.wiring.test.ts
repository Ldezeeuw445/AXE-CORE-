import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';

const bron = readFileSync(join(__dirname, 'CronTabel.tsx'), 'utf8');

describe('CronTabel toont bewijs, geen output is geen OK', () => {
  it('No output is een eigen stand, met last_result als bewijs', () => {
    expect(bron).toContain('isGeenOutput');
    expect(bron).toContain("'No output'");
    expect(bron).toContain('data-axe-cron-bewijs');
    expect(bron).not.toMatch(/auto_send_/);
  });
});
