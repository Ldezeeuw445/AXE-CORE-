/**
 * De core-scène uit Spline als achtergrond van het podium in rust (27 nov).
 * Wanneer hij er staat beslist `rustScene` (domain/sphere/scene3d.ts).
 *
 * Een my.spline.design-pagina in een frame met eigen origin: Spline's viewer heeft
 * IndexedDB nodig, en zonder allow-same-origin bleef hij zwart (zie Scene3dProjection).
 * Het frame vangt geen muis: de tegels erboven moeten klikbaar blijven. Pas na het
 * laden plus een korte marge zichtbaar, anders zie je eerst Spline's eigen laadbeeld.
 */
import { useEffect, useState } from 'react';

export function RustScene({ url, zichtbaar, onKlaar }: { url: string; zichtbaar: boolean; onKlaar: (klaar: boolean) => void }) {
  const [geladen, setGeladen] = useState(false);
  useEffect(() => {
    if (!geladen) return;
    const t = window.setTimeout(() => onKlaar(true), 1200);
    return () => { window.clearTimeout(t); onKlaar(false); };
  }, [geladen, onKlaar]);
  const toon = geladen && zichtbaar;
  return (
    <iframe
      title="AXE core"
      src={url}
      sandbox="allow-scripts allow-same-origin"
      onLoad={() => setGeladen(true)}
      className="axe-podium-rustscene"
      data-axe-rustscene={toon ? 'zichtbaar' : 'verborgen'}
      tabIndex={-1}
      aria-hidden
      style={{ opacity: toon ? 1 : 0 }}
    />
  );
}
