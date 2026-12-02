/**
 * ⌃⌥Y, overal: vanuit Mail, Chrome of een terminal meteen bij de
 * goedkeuringen. De toets zelf vangt Rust af (lib.rs); dit is wat er dan
 * gebeurt.
 *
 * De listener zit in het hoofdvenster (AppShell) en niet in de notch zelf:
 * het hoofdvenster leeft altijd (sluiten = verbergen), terwijl de notch er
 * niet hoeft te zijn. Daarom opent deze hook de notch eerst zelf via
 * openZwevend, en pas daarna — met de vertraging die een net gemaakt venster
 * geeft om zijn listener te hangen — het verzoek om op approvals open te
 * gaan. Hetzelfde kanaal als een klik op de pet ('axe-notch:open'), zodat er
 * maar één plek is die de notch zo opent (FloatAxe).
 */
import { useEffect } from 'react';
import { isTauriRuntime } from '@/infrastructure/config/apiUrl';
import { openZwevend } from '@/infrastructure/gateways/zwevendeVensters';
import { GOEDKEUR_SNELTOETS_EVENT } from '@/domain/overlay/goedkeurSneltoets';

export function useGoedkeurSneltoets(): void {
  useEffect(() => {
    if (!isTauriRuntime()) return;
    let un: (() => void) | undefined;
    let timer = 0;
    void import('@tauri-apps/api/event')
      .then(({ listen, emit }) =>
        listen(GOEDKEUR_SNELTOETS_EVENT, () => {
          window.clearTimeout(timer);
          void openZwevend('axe')
            .then(() => {
              timer = window.setTimeout(() => { void emit('axe-notch:open', 'approvals'); }, 600);
            })
            .catch(() => { /* geen vensterlaag: dan blijft de toets deze keer zonder gevolg */ });
        }).then((u) => { un = u; }),
      )
      .catch(() => {
        /* Web of een oudere host zonder events: de approvals-tab zelf werkt gewoon. */
      });
    return () => { un?.(); window.clearTimeout(timer); };
  }, []);
}
