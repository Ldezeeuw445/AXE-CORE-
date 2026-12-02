/**
 * De brug naar `src-tauri/src/ontgrendelen.rs`.
 *
 * Alles wat met het inlogwachtwoord te maken heeft gaat hier langs, en niets
 * ervan blijft aan deze kant hangen: het wachtwoord gaat één keer naar de
 * Keychain en komt daarna nooit meer terug naar de webview. `wachtwoordStaat()`
 * geeft een ja of nee, geen tekst -- een scherm dat je wachtwoord kan tonen is
 * een scherm waar het uit kan lekken.
 *
 * Buiten Tauri (browser, ontwerpmodus) doet alles niets en zegt dat ook. Niet
 * stil falen: wie hier "opgeslagen" leest terwijl er niets gebeurde, ontdekt
 * dat pas als het ontgrendelen niet werkt.
 */
import { isTauriRuntime } from '@/infrastructure/config/apiUrl';

async function roep<T>(naam: string, args?: Record<string, unknown>): Promise<T> {
  if (!isTauriRuntime()) throw new Error('Alleen in de AXE CORE-app');
  const { invoke } = await import('@tauri-apps/api/core');
  return invoke<T>(naam, args);
}

/** Mag AXE toetsaanslagen sturen? Zonder dit bereikt niets het inlogvenster. */
export async function toegankelijkheidStaat(): Promise<boolean> {
  try {
    return await roep<boolean>('toegankelijkheid_toegestaan');
  } catch {
    return false;
  }
}

/** Staat er een wachtwoord in de Keychain? Nooit het wachtwoord zelf. */
export async function wachtwoordStaat(): Promise<boolean> {
  try {
    return await roep<boolean>('wachtwoord_aanwezig');
  } catch {
    return false;
  }
}

/** Het inlogwachtwoord opslaan in de Keychain. */
export async function wachtwoordBewaren(wachtwoord: string): Promise<void> {
  await roep<void>('wachtwoord_bewaren', { wachtwoord });
}

/** Weggooien. Daarna kan AXE niets meer ontgrendelen. */
export async function wachtwoordWissen(): Promise<void> {
  await roep<void>('wachtwoord_wissen');
}

/**
 * Nu proberen te ontgrendelen.
 *
 * De Rust-kant weigert dit tenzij het scherm écht op slot zit, AXE
 * Accessibility heeft en de vorige poging lang genoeg geleden is. Die drie
 * staan daar en niet hier, zodat ze niet afhangen van wie belt.
 */
export async function ontgrendelNu(): Promise<void> {
  await roep<void>('ontgrendel_nu');
}
