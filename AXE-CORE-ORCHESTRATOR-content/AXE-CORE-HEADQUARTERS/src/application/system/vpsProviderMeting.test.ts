import { describe, expect, it, vi } from 'vitest';

vi.mock('@/application/system/systemService', () => ({ vpsAgentStatus: vi.fn() }));
vi.mock('@/infrastructure/config/ollamaSleutel', () => ({ ollamaHeaders: () => ({}), ollamaUrl: (u: string) => u }));

import { meetAxon } from './vpsProviderMeting';

// 1 dec: AXON in Models & Tests werd alleen groen na een handmatige Test op
// Instellingen. Nu meet de rij zelf -- maar alleen met een sleutel.
describe('meetAxon', () => {
  it('zonder sleutel geen aanroep en geen rood: idle ("No key")', async () => {
    const test = vi.fn(async () => ({ ok: true }));
    expect(await meetAxon('  ', test)).toBe('idle');
    expect(test).not.toHaveBeenCalled();
  });

  it('een geaccepteerde sleutel is groen, een geweigerde rood', async () => {
    expect(await meetAxon('axon_live_goed1234', async () => ({ ok: true }), 1_000)).toBe('ok');
    expect(await meetAxon('axon_live_fout1234', async () => ({ ok: false }), 2_000)).toBe('fail');
  });

  it('meet dezelfde sleutel niet elke minuut opnieuw', async () => {
    const test = vi.fn(async () => ({ ok: true }));
    await meetAxon('axon_live_cache123', test, 10_000_000);
    await meetAxon('axon_live_cache123', test, 10_060_000);
    expect(test).toHaveBeenCalledTimes(1);
    await meetAxon('axon_live_cache123', test, 10_000_000 + 11 * 60_000);
    expect(test).toHaveBeenCalledTimes(2);
  });

  it('een gegooide fout telt als rood, niet als crash', async () => {
    expect(await meetAxon('axon_live_gooi1234', async () => { throw new Error('x'); }, 50_000_000)).toBe('fail');
  });
});
