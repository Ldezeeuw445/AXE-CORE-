import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import { PIL_VEER_MS } from '@/domain/overlay/notchStand';
import { PIL_BREEDTE, PIL_HOOGTE } from '@/domain/overlay/notchMaten';

/**
 * De veer staat in twee talen en moet één getal blijven.
 *
 * De CSS laat de schil van de pil naar de strook schuiven; de JS-kant wacht
 * dat af voordat hij het venster verkleint (zie `dockTop`). Staan die twee
 * niet gelijk, dan zie je óf een frame met een pil-groot venster en een
 * strook-brede schil erin, óf een schil die halverwege zijn beweging wordt
 * afgekapt. Beide zien eruit als haperende animatie en niet als twee getallen
 * die uit elkaar zijn gelopen — precies de val die `--axe-notch-h` op drie
 * plekken liet staan (zie `notchHoogteKlopt.test.ts`).
 */

const HIER = resolve(__dirname);
const CSS = resolve(HIER, '../../presentation/components/overlay/AxeOverlayNotch.css');
const FLOAT = resolve(HIER, '../../presentation/pages/FloatAxe.tsx');

function cssVeerMs(): number {
  const css = readFileSync(CSS, 'utf8');
  const m = css.match(/--axe-notch-veer:\s*(\d+)ms/);
  if (!m) throw new Error('--axe-notch-veer staat niet meer in AxeOverlayNotch.css');
  return Number(m[1]);
}

describe('de veer is één getal', () => {
  it('de CSS-overgang duurt precies zo lang als de JS-kant afwacht', () => {
    expect(cssVeerMs()).toBe(PIL_VEER_MS);
  });

  it('en de schil gebruikt die overgang ook echt op zijn breedte', () => {
    // Zonder dit kon het token kloppen terwijl er niets mee animeert, en dan
    // wacht de JS-kant 260 ms op een beweging die niet bestaat.
    const css = readFileSync(CSS, 'utf8');
    expect(css).toMatch(/transition:\s*\n?\s*width var\(--axe-notch-veer\)/);
  });
});

describe('de pil-maten komen uit notchMaten', () => {
  const bron = readFileSync(FLOAT, 'utf8');

  it('FloatAxe schrijft de pil-breedte en -hoogte uit de berekende maten', () => {
    // Niet als getal in de bron: dan is er een tweede plek die de waarheid
    // kan tegenspreken. Dit is dezelfde val die `--axe-notch-h` opleverde.
    expect(bron).toContain("'--axe-notch-pil-b', `${m.pilB}px`");
    expect(bron).toContain("'--axe-notch-pil-h', `${m.pilH}px`");
  });

  it('en de CSS heeft een terugval die gelijk is aan die maten', () => {
    // De terugval draagt de notch in een browser zonder die variabelen
    // (ontwerpmodus, Playwright). Loopt hij uit de pas met het domein, dan
    // meet je daar een andere pil dan Luka op zijn Mac ziet.
    const css = readFileSync(CSS, 'utf8');
    expect(css).toContain(`var(--axe-notch-pil-b, ${PIL_BREEDTE}px)`);
    expect(css).toContain(`var(--axe-notch-pil-h, ${PIL_HOOGTE}px)`);
  });
});

describe('de twee vallen in de pil-CSS', () => {
  const css = readFileSync(CSS, 'utf8');

  it('de pil centreert met flex, niet met het raster van drie kolommen', () => {
    // Het raster is `1fr auto 1fr` en centreert alleen zolang er links en
    // rechts iets staat. In de pil staan de icoongroepen op `display: none`,
    // en een item dat niet getoond wordt doet niet mee aan de plaatsing in
    // een grid: het hart schoof dan naar kolom 1 en de bol stond 40px links
    // van het midden (gemeten 1 dec: bolmidden 55, venstermidden 95).
    const regel = css.match(/html\[data-axe-notch-stand='pil'\] \.axe-ov__top \{[^}]*\}/s);
    expect(regel, "de pil-regel voor .axe-ov__top staat er niet meer").not.toBeNull();
    expect(regel![0]).toContain('display: flex');
    expect(regel![0]).toContain('justify-content: center');
  });

  it('het gezicht wordt kleiner via zijn maat, niet via transform', () => {
    // De bol ademt (`axe-ov-adem` en vier andere per toestand) en die
    // keyframes zetten `transform`. Een lopende animatie wint van een gewone
    // declaratie, dus `transform: scale()` op .axe-ov__blob wordt elk frame
    // overschreven — het lijkt te werken tot je het meet (gezicht bleef 35px
    // in een pil van 34). Daarom op de svg, en daarom deze wacht.
    const blok = css.match(/html\[data-axe-notch-stand='pil'\] \.axe-ov__blob[^{]*\{[^}]*\}/s);
    expect(blok, 'er is geen pil-regel voor het gezicht meer').not.toBeNull();
    expect(blok![0]).toContain('svg');
    expect(blok![0]).not.toMatch(/transform:\s*scale/);
  });

  it('en de schil rekent de schouders mee', () => {
    // De schouders staan bínnen het venster (20 nov). Een pil die de volle
    // 190px pakt, steekt er rechts precies een schouderbreedte buiten:
    // gemeten left 10, right 200 in een venster van 190.
    expect(css).toMatch(/width: calc\(var\(--axe-notch-pil-b[^)]*\)[^;]*- 2 \* var\(--axe-notch-schouder\)\)/);
  });
});
