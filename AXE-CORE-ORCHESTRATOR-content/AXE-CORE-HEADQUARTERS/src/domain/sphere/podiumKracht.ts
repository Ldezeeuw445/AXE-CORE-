/**
 * Hoe zwaar het Home-podium mag zijn.
 *
 * De 3D-vloer en perspective-transforms zijn goedkoop t.o.v. de canvas-bol,
 * maar op een zwakke GPU of met reduced-motion is plat beter dan een toneel
 * dat hapt. Deze file kent geen DOM: de UI meet, hier wordt gekozen.
 */
export type PodiumKracht = 'vol' | 'licht' | 'plat';

export function podiumKrachtVan(env: {
  reducedMotion: boolean;
  webgl: boolean;
  cores?: number;
  geheugenGb?: number;
}): PodiumKracht {
  if (env.reducedMotion) return 'plat';
  if (!env.webgl) return 'plat';
  if ((env.geheugenGb != null && env.geheugenGb > 0 && env.geheugenGb <= 2)
    || (env.cores != null && env.cores > 0 && env.cores <= 2)) {
    return 'licht';
  }
  return 'vol';
}

/** Zonder canvas: false. Met een stub die webgl teruggeeft: true. */
export function webglBeschikbaar(
  getContext?: (type: string, attrs?: unknown) => unknown,
): boolean {
  if (!getContext) return false;
  try {
    return !!(getContext('webgl2') || getContext('webgl'));
  } catch {
    return false;
  }
}

/**
 * Kan deze webview WebGPU? 'onbekend' zolang de vraag loopt.
 *
 * 1 dec: de gepubliceerde Spline-scènes (my.spline.design) eisen WebGPU. Zonder
 * WebGPU laden ze gewoon (onLoad vuurt) en tonen dan alleen "This scene requires
 * a WebGPU-capable browser." op zwart -- en het podium liet de bol al wegvallen
 * omdat het frame "geladen" was. WebGL zegt hier niets over: een oudere macOS-
 * webview heeft WebGL maar geen WebGPU. Een adapter vragen is de enige echte toets.
 */
export type WebGpuStand = 'ja' | 'nee' | 'onbekend';

export async function webgpuStandVan(
  gpu: { requestAdapter: () => Promise<unknown> } | undefined | null,
  wachtMs = 3000,
): Promise<Exclude<WebGpuStand, 'onbekend'>> {
  if (!gpu || typeof gpu.requestAdapter !== 'function') return 'nee';
  try {
    const adapter = await Promise.race([
      gpu.requestAdapter(),
      new Promise<null>((klaar) => setTimeout(() => klaar(null), wachtMs)),
    ]);
    return adapter ? 'ja' : 'nee';
  } catch {
    return 'nee';
  }
}
