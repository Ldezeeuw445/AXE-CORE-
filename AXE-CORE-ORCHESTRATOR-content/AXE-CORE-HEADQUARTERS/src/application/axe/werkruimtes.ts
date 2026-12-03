/**
 * Werkruimtes -- de I/O rond domain/werkruimtes (3 dec, Luka).
 *
 * Opgeslagen in user_settings (sleutel axe_werkruimtes_v1): daardoor delen de
 * iMac en de Mac mini dezelfde werkruimtes, zoals de notch-widgets dat doen.
 *
 * "Bewaar dit" legt vast wat er NU staat: de AXE-pagina (uit de hash), de
 * open zwevende vensters en de open eigen-app-shells -- alledrie te vragen
 * aan de vensterlabels, dus zonder te gokken. "Zet klaar" zet precies dat
 * terug: navigeren, vensters openen, apps openen. Wat niet open hoorde te
 * zijn laten we met rust -- een werkruimte zet klaar, hij ruimt niet op.
 */
import { isTauriRuntime } from '@/infrastructure/config/apiUrl';
import { loadSetting, saveSetting } from '@/infrastructure/persistence/userSettingsService';
import { openZwevend, ZWEVENDE_VENSTERS, type ZwevendType } from '@/infrastructure/gateways/zwevendeVensters';
import { openEigenApp } from '@/infrastructure/gateways/eigenAppShell';
import { EIGEN_APPS } from '@/domain/eigenApps';
import {
  bewaardAntwoordW, klaarAntwoordW, lijstAntwoordW, onbekendAntwoord, slugVan, wegAntwoordW,
  werkruimteOpdracht, type Werkruimte,
} from '@/domain/werkruimtes';

const SLEUTEL = 'axe_werkruimtes_v1';

export async function haalWerkruimtes(): Promise<Werkruimte[]> {
  const lijst = await loadSetting<Werkruimte[]>(SLEUTEL, []);
  return Array.isArray(lijst) ? lijst : [];
}

async function schrijf(lijst: Werkruimte[]): Promise<void> {
  await saveSetting(SLEUTEL, lijst);
}

export async function bewaarWerkruimte(w: Werkruimte): Promise<Werkruimte> {
  const lijst = await haalWerkruimtes();
  const zonder = lijst.filter((x) => x.id !== w.id);
  await schrijf([...zonder, w]);
  return w;
}

export async function verwijderWerkruimte(id: string): Promise<void> {
  await schrijf((await haalWerkruimtes()).filter((x) => x.id !== id));
}

/** Wat staat er nu open? Alleen de app zelf weet dat -- via de vensterlabels. */
export async function huidigeStaat(): Promise<Pick<Werkruimte, 'pagina' | 'vensters' | 'apps'>> {
  const hash = window.location.hash.replace(/^#/, '');
  const pagina = hash.startsWith('/') && hash !== '/' ? hash.split('?')[0] : undefined;
  if (!isTauriRuntime()) return { ...(pagina ? { pagina } : {}), vensters: [], apps: [] };

  const { WebviewWindow } = await import('@tauri-apps/api/webviewWindow');
  const vensters: ZwevendType[] = [];
  for (const [type, o] of Object.entries(ZWEVENDE_VENSTERS)) {
    if (await WebviewWindow.getByLabel(o.label)) vensters.push(type as ZwevendType);
  }
  const apps: { id: string }[] = [];
  for (const app of EIGEN_APPS) {
    if (await WebviewWindow.getByLabel(`axe-app-${app.id}`)) apps.push({ id: app.id });
  }
  return { ...(pagina ? { pagina } : {}), vensters, apps };
}

/** Een werkruimte terugzetten: pagina navigeren, vensters en apps openen. */
export async function zetKlaar(w: Werkruimte): Promise<void> {
  if (w.pagina) window.location.hash = `#${w.pagina}`;
  for (const v of w.vensters) await openZwevend(v).catch(() => undefined);
  for (const a of w.apps) {
    await openEigenApp(a.id, {
      ...(a.scherm ? { scherm: a.scherm } : {}),
      ...(a.vorm ? { vorm: a.vorm } : {}),
    }).catch(() => undefined);
  }
}

/**
 * De chat-beurt: "bewaar dit als werkruimte Focus", "zet mijn focus-werkruimte
 * klaar", "welke werkruimtes zijn er", "vergeet werkruimte Focus".
 * Null = geen werkruimte-zin, laat de rest van de router het doen.
 */
export async function werkruimteBeurt(tekst: string): Promise<string | null> {
  const o = werkruimteOpdracht(tekst);
  if (!o) return null;
  try {
    if (o.soort === 'lijst') return lijstAntwoordW(await haalWerkruimtes());
    if (o.soort === 'bewaar') {
      const staat = await huidigeStaat();
      const w = await bewaarWerkruimte({ id: slugVan(o.naam), naam: o.naam, ...staat, op: Date.now() });
      return bewaardAntwoordW(w);
    }
    if (o.soort === 'weg') {
      const lijst = await haalWerkruimtes();
      const bestaat = lijst.find((w) => w.id === slugVan(o.naam));
      if (!bestaat) return onbekendAntwoord(o.naam, lijst);
      await verwijderWerkruimte(bestaat.id);
      return wegAntwoordW(bestaat.naam);
    }
    /* klaar */
    const lijst = await haalWerkruimtes();
    const w = lijst.find((x) => x.id === slugVan(o.naam));
    if (!w) return onbekendAntwoord(o.naam, lijst);
    await zetKlaar(w);
    return klaarAntwoordW(w);
  } catch (e) {
    return `Dat lukte niet: ${e instanceof Error ? e.message : String(e)}`.slice(0, 200);
  }
}
