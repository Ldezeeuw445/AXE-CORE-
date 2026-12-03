/**
 * Stem uit voice-me.md / voice-brand.md. Fill-in-regels zijn geen verboden zin.
 * Geciteerde zinnen onder Never wel — die mogen een concept niet uit.
 */
import { isLegePlek } from './feiten';

export interface Stem {
  openers: string[];
  sloten: string[];
  nooit: string[];
}

function koppen(tekst: string): Array<{ kop: string; lijf: string }> {
  const delen = tekst.split(/^## /m).slice(1);
  return delen.map((blok) => {
    const nl = blok.indexOf('\n');
    return { kop: (nl < 0 ? blok : blok.slice(0, nl)).trim(), lijf: nl < 0 ? '' : blok.slice(nl + 1) };
  });
}

function kogels(lijf: string): string[] {
  return lijf.split('\n').map((r) => r.trim()).filter((r) => r.startsWith('- ')).map((r) => r.slice(2).trim());
}

function citeer(regel: string): string | null {
  // FILL IN eerst: een voorbeeldzin als then "Why:" is geen verbod.
  if (isLegePlek(regel)) return null;
  const q = /[“"]([^”"]+)[”"]/.exec(regel);
  if (q) return q[1].trim();
  const schoon = regel.replace(/\s*\(enforced:[^)]+\)\s*$/i, '').trim();
  if (isLegePlek(schoon)) return null;
  if (/^opens with:|^signs off with:/i.test(schoon)) return null;
  return schoon;
}

export function leesStem(tekst: string): Stem {
  const openers: string[] = [];
  const sloten: string[] = [];
  const nooit: string[] = [];
  for (const { kop, lijf } of koppen(tekst)) {
    if (/openers and sign-offs/i.test(kop)) {
      for (const r of kogels(lijf)) {
        if (isLegePlek(r)) continue;
        if (/^opens with:/i.test(r)) {
          const v = r.replace(/^opens with:\s*/i, '').replace(/…/g, '').trim();
          if (v && !isLegePlek(v)) openers.push(v);
        } else if (/^signs off with:/i.test(r)) {
          const v = r.replace(/^signs off with:\s*/i, '').replace(/…/g, '').trim();
          if (v && !isLegePlek(v)) sloten.push(v);
        }
      }
    }
    if (/^never$/i.test(kop) || /words you never use/i.test(kop)) {
      for (const r of kogels(lijf)) {
        const zin = citeer(r);
        if (zin) nooit.push(zin);
      }
    }
  }
  return { openers, sloten, nooit };
}

export function nooitZinnen(...teksten: string[]): string[] {
  const gezien = new Set<string>();
  const uit: string[] = [];
  for (const t of teksten) {
    for (const z of leesStem(t).nooit) {
      const k = z.toLowerCase();
      if (gezien.has(k)) continue;
      gezien.add(k);
      uit.push(z);
    }
  }
  return uit;
}
