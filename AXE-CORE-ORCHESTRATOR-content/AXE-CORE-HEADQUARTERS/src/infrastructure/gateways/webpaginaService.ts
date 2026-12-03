/**
 * De echte WebKit-pagina in de Browser-tab (src-tauri/src/webpagina.rs).
 *
 * Alleen in de desktop-app op een Mac: daar legt Rust een native webview over
 * het vak. Overal anders (PWA, telefoon, Android) blijft de Browser-tab de
 * VPS-browser van LiveBrowserView, want een tweede webview bestaat daar niet.
 */
import { isTauriMobile, isTauriRuntime } from '@/infrastructure/config/apiUrl';

export const WEBPAGINA_EVENT = 'axe-webpagina';

export interface Rechthoek { x: number; y: number; breedte: number; hoogte: number }

export interface PaginaMelding {
  venster: string;
  url: string;
  titel: string | null;
  laden: boolean;
}

/** Kan dit toestel de native pagina tonen? */
export function heeftEchteWebpagina(): boolean {
  return isTauriRuntime() && !isTauriMobile();
}

async function roep<T = void>(cmd: string, args: Record<string, unknown> = {}): Promise<T> {
  const { invoke } = await import('@tauri-apps/api/core');
  return invoke<T>(cmd, args);
}

export function toonWebpagina(url: string, r: Rechthoek): Promise<void> {
  return roep('webpagina_toon', { url, ...r });
}

export function verplaatsWebpagina(r: Rechthoek): Promise<void> {
  return roep('webpagina_rechthoek', { ...r });
}

export function verbergWebpagina(): Promise<void> {
  return roep('webpagina_verberg');
}

export function webpaginaStap(stap: 'terug' | 'vooruit' | 'herlaad'): Promise<void> {
  return roep('webpagina_stap', { stap });
}

/** Adres en titel van de pagina in DIT venster. Geeft de afmelder terug. */
export async function luisterNaarWebpagina(cb: (m: PaginaMelding) => void): Promise<() => void> {
  const [{ listen }, { getCurrentWindow }] = await Promise.all([
    import('@tauri-apps/api/event'),
    import('@tauri-apps/api/window'),
  ]);
  const venster = getCurrentWindow().label;
  return listen<PaginaMelding>(WEBPAGINA_EVENT, e => {
    if (e.payload.venster === venster) cb(e.payload);
  });
}

/** Het vak in CSS-pixels van het venster; null als het (nog) geen maat heeft. */
export function rechthoekVan(el: HTMLElement): Rechthoek | null {
  const b = el.getBoundingClientRect();
  if (b.width < 2 || b.height < 2) return null;
  return { x: Math.round(b.left), y: Math.round(b.top), breedte: Math.round(b.width), hoogte: Math.round(b.height) };
}
