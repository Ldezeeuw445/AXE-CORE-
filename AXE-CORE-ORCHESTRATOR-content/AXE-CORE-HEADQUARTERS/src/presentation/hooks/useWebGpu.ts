/**
 * Eén keer per sessie vragen of de webview WebGPU heeft. De Spline-scènes eisen
 * het; zonder blijft de canvas-bol staan (zie webgpuStandVan in podiumKracht.ts).
 */
import { useEffect, useState } from 'react';
import { webgpuStandVan, type WebGpuStand } from '@/domain/sphere/podiumKracht';

let gevraagd: Promise<Exclude<WebGpuStand, 'onbekend'>> | null = null;
let uitkomst: WebGpuStand = 'onbekend';

export function useWebGpu(): WebGpuStand {
  const [stand, setStand] = useState<WebGpuStand>(uitkomst);
  useEffect(() => {
    if (uitkomst !== 'onbekend') return;
    const gpu = typeof navigator === 'undefined'
      ? undefined
      : (navigator as Navigator & { gpu?: { requestAdapter: () => Promise<unknown> } }).gpu;
    gevraagd ??= webgpuStandVan(gpu).then((s) => { uitkomst = s; return s; });
    let levend = true;
    gevraagd.then((s) => { if (levend) setStand(s); });
    return () => { levend = false; };
  }, []);
  return stand;
}
