import { describe, expect, it } from 'vitest';
import { startSchermLus } from './schermLus';

/** Een klok die alleen loopt als de test hem een tik geeft. */
function handKlok() {
  const wachtend: Array<() => void> = [];
  return {
    wacht: () => new Promise<void>((r) => { wachtend.push(r); }),
    async tik() { wachtend.shift()?.(); await new Promise((r) => setTimeout(r, 0)); },
  };
}

describe('startSchermLus', () => {
  // De oude setInterval startte elke 1,5 s een ronde, ook als de vorige nog liep.
  it('start nooit een tweede ronde zolang de eerste nog loopt', async () => {
    const klok = handKlok();
    let lopend = 0; let maxTegelijk = 0; let klaar: () => void = () => {};
    const stop = startSchermLus({
      rustMs: 1500, wacht: klok.wacht,
      stap: () => { lopend++; maxTegelijk = Math.max(maxTegelijk, lopend); return new Promise<void>((r) => { klaar = () => { lopend--; r(); }; }); },
    });
    await klok.tik();          // ronde 1 start en blijft hangen
    await klok.tik(); await klok.tik();  // tijd verstrijkt; geen nieuwe ronde
    expect(maxTegelijk).toBe(1);
    klaar(); await new Promise((r) => setTimeout(r, 0));
    await klok.tik();          // pas nu ronde 2
    expect(maxTegelijk).toBe(1);
    stop();
  });

  it('leest niet als het venster verborgen is', async () => {
    const klok = handKlok();
    let rondes = 0; let zichtbaar = false;
    const stop = startSchermLus({ rustMs: 1500, wacht: klok.wacht, zichtbaar: () => zichtbaar, stap: async () => { rondes++; } });
    await klok.tik(); await klok.tik();
    expect(rondes).toBe(0);
    zichtbaar = true;
    await klok.tik();
    expect(rondes).toBe(1);
    stop();
  });

  it('een mislukte ronde stopt de lus niet, stop() wel', async () => {
    const klok = handKlok();
    let rondes = 0;
    const stop = startSchermLus({ rustMs: 10, wacht: klok.wacht, stap: async () => { rondes++; throw new Error('brug weg'); } });
    await klok.tik(); await klok.tik();
    expect(rondes).toBe(2);
    stop();
    await klok.tik(); await klok.tik();
    expect(rondes).toBe(2);
  });
});
