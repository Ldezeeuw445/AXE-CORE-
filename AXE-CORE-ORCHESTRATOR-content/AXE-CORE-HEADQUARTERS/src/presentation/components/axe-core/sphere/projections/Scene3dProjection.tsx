/**
 * Een vaste 3D-scène groot in het vak (26 nov). Sinds 2 dec tekent AXE Core
 * de scène zelf met Three.js (eigenScene/); er komt geen Spline-frame, geen
 * extern script en geen "Built with Spline" meer in het vak.
 */
import { useState } from 'react';
import type { ProjectionPayload } from '@/domain/sphere/projectionTypes';
import { scene3dVanPayload } from '@/domain/sphere/scene3d';
import { AxeScene } from '@/presentation/components/axe-core/sphere/eigenScene/AxeScene';
import { PRODUCT_KLEUR } from '@/presentation/components/axe-core/sphere/eigenScene/bouwGlobe';

function Leeg({ tekst }: { tekst: string }) {
  return (
    <div className="h-full flex items-center justify-center text-[12px] px-6" style={{ color: 'var(--text-muted)' }}>
      {tekst}
    </div>
  );
}

export function Scene3dProjection({ payload }: { payload: ProjectionPayload }) {
  const scene = scene3dVanPayload(payload);
  const [fout, setFout] = useState(false);
  if (!scene) return <Leeg tekst="This 3D scene does not exist." />;
  if (fout) return <Leeg tekst="This window cannot draw 3D (no WebGL)." />;
  return (
    <div className="absolute inset-0" style={{ background: '#0a0a0b' }} data-axe-scene3d={scene}>
      <AxeScene id={scene} onFout={() => setFout(true)} />
      {scene === 'northsea-globe' && (
        <div className="absolute left-4 bottom-3 text-[11px] flex gap-3" style={{ color: 'var(--text-muted)' }}>
          <span style={{ color: PRODUCT_KLEUR.rijst }}>Rice</span>
          <span style={{ color: PRODUCT_KLEUR.koper }}>Copper</span>
          <span>Deals as of 26 Nov</span>
        </div>
      )}
    </div>
  );
}
