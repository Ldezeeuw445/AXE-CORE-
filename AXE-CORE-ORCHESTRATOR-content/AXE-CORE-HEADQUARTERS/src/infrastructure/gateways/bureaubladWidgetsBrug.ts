/**
 * De brug naar `src-tauri/src/widgets.rs`: widgets op het bureaublad zetten,
 * weghalen, en "altijd bovenop" aan of uit.
 *
 * Buiten de Mac-app (browser, ontwerpmodus, telefoon) bestaat er geen
 * bureaublad om op te plaatsen; dan zegt `widgetsStand` dat met `null`, zodat
 * Settings dat kan tonen in plaats van knoppen die niets doen.
 */
import { hasNativeGlass, isTauriRuntime } from '@/infrastructure/config/apiUrl';

export interface WidgetStand {
  id: string;
  geplaatst: boolean;
  open: boolean;
  bovenop: boolean;
  /** Zelf versleept: staat buiten de kolom tot 'Line up'. */
  versleept?: boolean;
}

async function roep<T>(naam: string, args?: Record<string, unknown>): Promise<T> {
  if (!isTauriRuntime()) throw new Error('Only in the AXE CORE Mac app');
  const { invoke } = await import('@tauri-apps/api/core');
  return invoke<T>(naam, args);
}

/** `null` = hier zijn geen bureaubladwidgets (geen Mac-app). */
export async function widgetsStand(): Promise<WidgetStand[] | null> {
  // Ontwerpmodus (?ontwerp=1, alleen npm run dev): een verzonnen stand zodat
  // de kaart in Settings te zien is zonder Mac-app. In een build is DEV false.
  if (import.meta.env.DEV) {
    const { ontwerpModus } = await import('@/infrastructure/supabase/ontwerpModus');
    if (ontwerpModus()) {
      return ['status', 'aandacht', 'abonnementen', 'trading', 'markten', 'axon'].map((id, i) => ({
        id, geplaatst: i < 4, open: i < 4, bovenop: id === 'trading',
      }));
    }
  }
  if (!isTauriRuntime() || !hasNativeGlass()) return null;
  return roep<WidgetStand[]>('widgets_stand');
}

export function widgetPlaats(id: string): Promise<void> {
  return roep('widget_plaats', { id });
}

export function widgetWeg(id: string): Promise<void> {
  return roep('widget_weg', { id });
}

export function widgetBovenop(id: string, aan: boolean): Promise<void> {
  return roep('widget_bovenop', { id, aan });
}

/** De pagina meldt zijn echte hoogte; het venster en de kolom volgen. */
export function widgetHoogte(id: string, hoogte: number): Promise<void> {
  return roep('widget_hoogte', { id, hoogte });
}

/** Muisknop in de kop: wat nu beweegt, sleept Luka zelf. */
export function widgetSleept(id: string): Promise<void> {
  return roep('widget_sleept', { id });
}

/** Alles terug in de ene kolom rechtsboven. */
export function widgetsUitlijnen(): Promise<void> {
  return roep('widgets_uitlijnen');
}

/** Het hoofdvenster tonen vanuit een widget (klik op de titel). */
export function toonHoofdvenster(): Promise<void> {
  return roep('show_main_window');
}
