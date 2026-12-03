/**
 * Welke deal de Deals-tab toont (3 dec). Een deal-link (`?deal=<id>`) wees
 * vroeger stil naar de eerste deal van de lijst als de gelinkte deal niet in de
 * actieve lijst stond (bv. stage 'lost'): je zag dan een andere deal dan je
 * aanklikte. Nu haalt de tab hem los op, en zegt hij het als hij niet bestaat.
 */
export type GekozenStatus = 'eerste' | 'lijst' | 'extern' | 'laden' | 'niet-gevonden';

/** extern: undefined = nog niet opgehaald, null = bestaat niet, anders de deal. */
export function kiesDeal<D extends { id: string }>(
  gekozen: string | null,
  alle: D[],
  rijen: D[],
  extern: D | null | undefined,
): { deal: D | null; status: GekozenStatus } {
  if (!gekozen) return { deal: rijen[0] ?? null, status: 'eerste' };
  const inLijst = alle.find(d => d.id === gekozen);
  if (inLijst) return { deal: inLijst, status: 'lijst' };
  if (extern === undefined) return { deal: null, status: 'laden' };
  if (extern === null || extern.id !== gekozen) return { deal: null, status: 'niet-gevonden' };
  return { deal: extern, status: 'extern' };
}

/** Alleen los ophalen als de lijst er is en de gekozen deal er niet in staat. */
export function moetLosOphalen(gekozen: string | null, lijstGeladen: boolean, alle: { id: string }[]): boolean {
  return !!gekozen && lijstGeladen && !alle.some(d => d.id === gekozen);
}
