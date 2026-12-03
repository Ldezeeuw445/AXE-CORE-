/**
 * De Alles-launcher (3 dec, Luka): "alle platformen, websites, apps en AI
 * bij elkaar, netjes en terug te vinden" -- één pagina die drie bronnen
 * samenbrengt die nu over drie plekken verspreid staan:
 *
 *   - zijn Mac-apps, uit /Applications (de Tauri-kant scant en levert de
 *     echte iconen; dit bestand weet daar niets van),
 *   - zijn eigen platformen (EIGEN_APPS: Trading OS, Companion, AXON, ...),
 *   - zijn web- en AI-links (het Bureau: mappen met waarom ze ertoe doen).
 *
 * Geen I/O hier: zoeken, groeperen en sorteren staan hier, het ophalen in de
 * pagina. Zo is alles te testen zonder DOM en zonder Tauri.
 */

export type LauncherSoort = 'mac-app' | 'platform' | 'link';

export interface LauncherItem {
  id: string;
  naam: string;
  soort: LauncherSoort;
  /** Mac-app: het pad onder Applications. */
  pad?: string;
  /** Platform/link: waar hij naartoe gaat. */
  url?: string;
  /** Kleine uitleg (link: de "waarom"; platform: het AXE-doel). */
  waarom?: string;
  /** Alleen platforms: welke AXE-app achter de kaart zit. */
  eigenAppId?: string;
}

export const SOORT_TITEL: Record<LauncherSoort, string> = {
  platform: 'My platforms',
  'mac-app': 'Mac apps',
  link: 'Web & AI',
};

/** De volgorde van de secties op de pagina: eigen werk eerst, dan de Mac, dan de rest. */
export const SOORT_VOLGORDE: readonly LauncherSoort[] = ['platform', 'mac-app', 'link'];

/** Zoeken gaat over naam, waarom én url -- "waar stond die link ook alweer" is de helft van de gevallen. */
export function filterItems(items: readonly LauncherItem[], zoek: string): LauncherItem[] {
  const z = zoek.trim().toLowerCase();
  if (!z) return [...items];
  return items.filter((i) =>
    `${i.naam} ${i.waarom ?? ''} ${i.url ?? ''}`.toLowerCase().includes(z));
}

/** Per soort gegroepeerd, in de vaste sectievolgorde; lege secties vallen weg. */
export function groepeer(items: readonly LauncherItem[]): { soort: LauncherSoort; items: LauncherItem[] }[] {
  return SOORT_VOLGORDE
    .map((soort) => ({ soort, items: items.filter((i) => i.soort === soort) }))
    .filter((g) => g.items.length > 0);
}

/**
 * Bureau-links naar launcher-items. De map blijft zichtbaar in de naam van de
 * groep op de pagina, dus hier staat hij als prefix in `waarom` -- één lijst,
 * geen tweede groeperingslaag die Luka niet om vroeg.
 */
export function linksNaarItems(links: readonly { id: string; url: string; titel: string; map: string; waarom: string }[]): LauncherItem[] {
  return links.map((l) => ({
    id: `link-${l.id}`,
    naam: l.titel,
    soort: 'link',
    url: l.url,
    waarom: l.waarom || l.map,
  }));
}
