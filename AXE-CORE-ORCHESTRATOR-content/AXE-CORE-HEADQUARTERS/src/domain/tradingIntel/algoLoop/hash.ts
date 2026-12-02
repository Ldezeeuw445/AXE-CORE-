/**
 * Een korte, synchrone fingerprint.
 *
 * De lus draait in de Tauri-app, niet in Node, dus `node:crypto` is hier geen
 * optie. Dit is geen geheimhouding: het is de keten waarmee een journaalregel
 * de vorige citeert, zodat een stille herschrijving van een oude REJECT
 * zichtbaar wordt. FNV-1a, dezelfde familie als seedFrom in timeMachine.
 */

export function fingerprint(value: unknown): string {
  const s = typeof value === 'string' ? value : stable(value);
  let h = 2166136261;
  for (let i = 0; i < s.length; i++) {
    h ^= s.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return (h >>> 0).toString(16).padStart(8, '0');
}

/** JSON met gesorteerde keys, zodat dezelfde kaart dezelfde hash krijgt. */
function stable(value: unknown): string {
  return JSON.stringify(value, (_k, v) => {
    if (v && typeof v === 'object' && !Array.isArray(v)) {
      return Object.fromEntries(Object.keys(v as object).sort().map(k => [k, (v as Record<string, unknown>)[k]]));
    }
    return v;
  }) ?? '';
}

export function chainHash(prev: string | null, payload: unknown): string {
  return fingerprint({ prev: prev ?? 'genesis', payload });
}
