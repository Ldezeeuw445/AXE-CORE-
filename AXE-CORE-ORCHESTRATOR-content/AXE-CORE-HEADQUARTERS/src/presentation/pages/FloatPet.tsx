/**
 * De desktop-pet: het AXE-driehoekje, los op het bureaublad.
 *
 * Eigen randloos transparant venster (zwevendeVensters.ts, type 'pet'), zodat
 * hij óver andere apps heen kan en op elke Space zichtbaar is — iets in de
 * DOM van het hoofdvenster kan dat niet, zoals de notities en de telefoon
 * al eerder bewezen.
 *
 * Gedrag:
 *  - slepen verplaatst hem (OS-sleep, vanaf 6 px — minder is een klik);
 *  - een klik maakt hem even blij;
 *  - dubbelklik haalt het hoofdvenster naar voren;
 *  - zijn plek wordt onthouden (localStorage is gedeeld tussen de vensters).
 *
 * Het gezicht is AxeGezicht met `levend` — hetzelfde ademen, knipperen en
 * rondkijken als de notch, want twee gezichten van AXE die verschillen zou
 * meteen opvallen.
 */
import { useEffect, useRef, useState } from 'react';
import { AxeGezicht, type Stemming } from '@/presentation/components/axe-core/AxeGezicht';
import { isTauriRuntime } from '@/infrastructure/config/apiUrl';
import {
  PET_BLIJ_MS,
  PET_VENSTER_B,
  PET_VENSTER_H,
  bewaarPetAan,
  isSleep,
} from '@/domain/overlay/petVenster';
import { bewaarFrame } from '@/infrastructure/gateways/zwevendeVensters';

export default function FloatPet() {
  const [stemming, zetStemming] = useState<Stemming>('rust');
  const blijTimer = useRef<number | null>(null);
  /* Waar de aanwijzer neerkwam, en of het inmiddels een sleep is. Start de
   * OS-sleep eenmaal, dan neemt macOS het over tot de knop losgaat. */
  const neer = useRef<{ x: number; y: number } | null>(null);
  const aanHetSlepen = useRef(false);

  useEffect(() => {
    document.documentElement.style.background = 'transparent';
    document.body.style.background = 'transparent';
    document.body.style.margin = '0';
    if (!isTauriRuntime()) return;
    let stop: (() => void) | undefined;
    void (async () => {
      try {
        const { getCurrentWindow } = await import('@tauri-apps/api/window');
        const win = getCurrentWindow();
        /* Sluiten via het venster zelf (Cmd+W of sluitZwevend) telt als
         * "pet uit" — anders kwam hij bij elke app-start weer terug terwijl
         * Luka hem net weghaalde. */
        await win.onCloseRequested(() => bewaarPetAan(false));
        /* De plek onthouden na het slepen, zodat hij bij de volgende keer
         * openen terugkomt waar hij stond — ook op een tweede scherm. */
        stop = await win.onMoved(({ payload }) => {
          void (async () => {
            try {
              const scale = await win.scaleFactor();
              bewaarFrame('pet', {
                x: payload.x / scale,
                y: payload.y / scale,
                b: PET_VENSTER_B,
                h: PET_VENSTER_H,
              });
            } catch { /* alleen niet onthouden */ }
          })();
        });
      } catch { /* preview zonder Tauri: dan is er niets te bewaren */ }
    })();
    return () => { stop?.(); };
  }, []);

  const klikBlij = () => {
    zetStemming('klaar');
    if (blijTimer.current !== null) window.clearTimeout(blijTimer.current);
    blijTimer.current = window.setTimeout(() => {
      blijTimer.current = null;
      zetStemming('rust');
    }, PET_BLIJ_MS);
  };

  const sleepStart = async () => {
    if (!isTauriRuntime()) return;
    try {
      const { getCurrentWindow } = await import('@tauri-apps/api/window');
      await getCurrentWindow().startDragging();
    } catch { /* oudere build zonder het recht: dan sleept hij niet */ }
  };

  const openHoofdvenster = async () => {
    if (!isTauriRuntime()) return;
    try {
      const { WebviewWindow } = await import('@tauri-apps/api/webviewWindow');
      const hoofd = await WebviewWindow.getByLabel('main');
      if (hoofd) {
        await hoofd.show();
        await hoofd.unminimize();
        await hoofd.setFocus();
      }
    } catch { /* hoofdvenster is er niet of weigert: dan niet */ }
  };

  return (
    <div
      role="img"
      aria-label="AXE desktop pet"
      title="Drag to move · double-click to open AXE"
      style={{
        width: '100vw',
        height: '100vh',
        display: 'flex',
        alignItems: 'center',
        justifyContent: 'center',
        background: 'transparent',
        cursor: aanHetSlepen.current ? 'grabbing' : 'grab',
        userSelect: 'none',
        WebkitUserSelect: 'none',
        touchAction: 'none',
      }}
      onPointerDown={(e) => {
        neer.current = { x: e.clientX, y: e.clientY };
        aanHetSlepen.current = false;
      }}
      onPointerMove={(e) => {
        if (!neer.current || aanHetSlepen.current) return;
        if (isSleep(e.clientX - neer.current.x, e.clientY - neer.current.y)) {
          aanHetSlepen.current = true;
          void sleepStart();
        }
      }}
      onPointerUp={() => {
        const wasSleep = aanHetSlepen.current;
        neer.current = null;
        aanHetSlepen.current = false;
        if (!wasSleep) klikBlij();
      }}
      onPointerCancel={() => { neer.current = null; aanHetSlepen.current = false; }}
      onDoubleClick={() => { void openHoofdvenster(); }}
    >
      <AxeGezicht stemming={stemming} size={150} label="AXE" levend fase={0.7} />
    </div>
  );
}
