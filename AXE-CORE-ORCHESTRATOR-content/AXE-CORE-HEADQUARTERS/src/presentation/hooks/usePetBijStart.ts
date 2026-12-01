/**
 * Stond de pet aan toen AXE Core sloot, dan komt hij bij deze start vanzelf
 * terug. Eén keer per app-start, alleen in Tauri; de vlag zelf beheert
 * wisselPet (knop in het radiale dok) en FloatPet (sluiten via het venster).
 *
 * Anders dan de notch is dit géén gedrag dat vanzelf aangaat: de pet komt
 * alleen terug als Luka hem zelf aan had laten staan.
 */
import { useEffect } from 'react';
import { isTauriRuntime } from '@/infrastructure/config/apiUrl';
import { leesPetAan } from '@/domain/overlay/petVenster';
import { openZwevend } from '@/infrastructure/gateways/zwevendeVensters';

export function usePetBijStart(): void {
  useEffect(() => {
    if (!isTauriRuntime() || !leesPetAan()) return;
    void openZwevend('pet').catch(() => { /* dan blijft hij deze start weg */ });
  }, []);
}
