/**
 * De core-scène als achtergrond van het podium in rust (27 nov; sinds 2 dec
 * door AXE Core zelf getekend met Three.js i.p.v. een Spline-frame).
 * Wanneer hij er staat beslist `rustScene` (domain/sphere/scene3d.ts).
 *
 * Vangt geen muis: de tegels erboven moeten klikbaar blijven. Verborgen tekent
 * hij niet (tijdens een spraakbeurt staat de canvas-bol er, die de microfoon volgt).
 */
import { useCallback, useEffect, useState } from 'react';
import { AxeScene } from './eigenScene/AxeScene';

export function RustScene({ zichtbaar, onKlaar }: { zichtbaar: boolean; onKlaar: (klaar: boolean) => void }) {
  const [getekend, setGetekend] = useState(false);
  const klaar = useCallback(() => setGetekend(true), []);
  const fout = useCallback(() => setGetekend(false), []);
  useEffect(() => {
    onKlaar(getekend);
    return () => onKlaar(false);
  }, [getekend, onKlaar]);
  const toon = getekend && zichtbaar;
  return (
    <div
      className="axe-podium-rustscene"
      data-axe-rustscene={toon ? 'zichtbaar' : 'verborgen'}
      aria-hidden
      style={{ opacity: toon ? 1 : 0 }}
    >
      <AxeScene id="core" transparant actief={zichtbaar} onKlaar={klaar} onFout={fout} />
    </div>
  );
}
