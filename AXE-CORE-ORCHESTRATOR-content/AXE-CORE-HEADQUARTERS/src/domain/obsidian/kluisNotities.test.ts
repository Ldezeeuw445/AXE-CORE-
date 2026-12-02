import { describe, expect, it } from 'vitest';
import { voegKluisNotitiesSamen } from './kluisNotities';

describe('voegKluisNotitiesSamen', () => {
  it('slaat een rij zonder path over in plaats van de pagina te laten vallen (2 dec: Obsidian crashte)', () => {
    const uit = voegKluisNotitiesSamen([{ path: 'AXE/a.md' }, {} as { path: string }, { path: '' }]);
    expect(uit.map((n) => n.path)).toEqual(['AXE/a.md']);
  });

  it('houdt per pad de nieuwste', () => {
    const uit = voegKluisNotitiesSamen(
      [{ path: 'a', updated_at: '2026-01-01' }],
      [{ path: 'a', updated_at: '2026-02-01' }],
    );
    expect(uit).toEqual([{ path: 'a', updated_at: '2026-02-01' }]);
  });
});
