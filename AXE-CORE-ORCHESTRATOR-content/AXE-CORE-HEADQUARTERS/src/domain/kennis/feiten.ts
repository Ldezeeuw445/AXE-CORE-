/**
 * Wat AXE mag zeggen: alleen bevestigde regels uit facts.md.
 *
 * Een regel telt als feit als hij een bron heeft en geen [FILL IN] is.
 * "Nothing confirmed yet." is geen feit. De never-lijst is een ban, geen claim.
 */

export const LEEG_FEIT = '[needs fact]';
export const VUL_IN = '[FILL IN]';

export interface Feit {
  veld: string;
  waarde: string;
  bron: string;
}

export interface FeitenStand {
  feiten: Feit[];
  nooit: string[];
}

const BRON = /\(source:\s*([^)]+)\)/i;
const PRIJS = /(?:\$|€|£|usd|eur|gbp)\s*[\d,.]+|[\d,.]+\s*(?:usd|eur|gbp|us\$|mt|\/\s*mt|per\s*mt)/gi;

function koppen(tekst: string): Array<{ kop: string; lijf: string }> {
  const delen = tekst.split(/^## /m).slice(1);
  return delen.map((blok) => {
    const nl = blok.indexOf('\n');
    return { kop: (nl < 0 ? blok : blok.slice(0, nl)).trim(), lijf: nl < 0 ? '' : blok.slice(nl + 1) };
  });
}

function kogelRegels(lijf: string): string[] {
  return lijf.split('\n').map((r) => r.trim()).filter((r) => r.startsWith('- ')).map((r) => r.slice(2).trim());
}

export function isLegePlek(regel: string): boolean {
  const t = regel.trim();
  if (!t) return true;
  if (/^nothing (confirmed|given) yet\.?$/i.test(t)) return true;
  if (t.includes(VUL_IN)) return true;
  return false;
}

export function leesFeiten(tekst: string): FeitenStand {
  const feiten: Feit[] = [];
  const nooit: string[] = [];
  for (const { kop, lijf } of koppen(tekst)) {
    if (/what we never claim/i.test(kop)) {
      for (const r of kogelRegels(lijf)) {
        if (isLegePlek(r)) continue;
        nooit.push(r.replace(/\s*\(enforced:[^)]+\)\s*$/i, '').trim());
      }
      continue;
    }
    if (/^history$/i.test(kop)) continue;
    for (const r of kogelRegels(lijf)) {
      if (isLegePlek(r)) continue;
      const bron = BRON.exec(r)?.[1]?.trim() ?? '';
      if (!bron) continue;
      feiten.push({ veld: kop, waarde: r.replace(BRON, '').trim(), bron });
    }
  }
  return { feiten, nooit };
}

/** Getallen/prijzen die in bevestigde feiten staan — die mogen in een concept blijven. */
function bekendeWaarden(stand: FeitenStand, extra: readonly string[] = []): string[] {
  const uit: string[] = [];
  for (const f of stand.feiten) {
    const m = f.waarde.match(PRIJS);
    if (m) uit.push(...m.map((x) => x.replace(/\s+/g, ' ').trim().toLowerCase()));
    uit.push(f.waarde.toLowerCase());
  }
  for (const e of extra) {
    if (e.trim()) uit.push(e.replace(/\s+/g, ' ').trim().toLowerCase());
  }
  return uit;
}

/**
 * Een prijs, bedrag of tonnage dat niet in de feiten staat, wordt [needs fact].
 * Extra bronnen (dealvelden die de desk al heeft) blijven staan.
 */
export function blancoNietBevestigd(tekst: string, stand: FeitenStand, extra: readonly string[] = []): string {
  const bekend = bekendeWaarden(stand, extra);
  return tekst.replace(PRIJS, (stuk) => {
    const sleutel = stuk.replace(/\s+/g, ' ').trim().toLowerCase();
    if (bekend.some((b) => b.includes(sleutel) || sleutel.includes(b))) return stuk;
    return LEEG_FEIT;
  });
}

export function heeftLegeFeiten(tekst: string): boolean {
  return tekst.includes(LEEG_FEIT) || tekst.includes(VUL_IN);
}
