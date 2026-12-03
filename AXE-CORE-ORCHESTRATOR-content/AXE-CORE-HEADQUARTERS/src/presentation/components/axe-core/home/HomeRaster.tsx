/**
 * Het inrichtbare raster van Home (3 dec 2026). Zelfde gedrag als de desk van
 * Trading OS: in de stand "Arrange" sleep je een vak aan zijn kop en schaal je
 * het aan de hoek; de andere vakken maken plaats door te zakken, nooit door te
 * springen. Buiten die stand is het een gewoon, stil raster.
 *
 * De indeling wordt per toestel bewaard (localStorage), met opzet: de Mac mini
 * en de iMac hebben andere schermen, en een indeling die op de één klopt hoeft
 * dat op de ander niet te doen.
 */
import { useCallback, useEffect, useLayoutEffect, useRef, useState, type ReactNode, type PointerEvent as RPointerEvent } from 'react';
import { X } from 'lucide-react';
import {
  HOME_KOLOMMEN, HOME_SMAL_PX, leesIndeling, moduleTitel, rasterRijen, rijHoogte, schaalNaar, standaardIndeling, toon, verberg, zetVak,
  type HomeIndeling, type HomeModuleId, type HomeTegel,
} from '@/domain/home/homeIndeling';
import './homeRaster.css';

const OPSLAG = 'axe.home.indeling.v1';

function laad(): HomeIndeling {
  try {
    const ruw = localStorage.getItem(OPSLAG);
    return ruw ? leesIndeling(JSON.parse(ruw)) : standaardIndeling();
  } catch {
    return standaardIndeling();
  }
}

/** De indeling van dit toestel, met bewaren, verbergen, terugzetten en herstellen. */
export function useHomeIndeling() {
  const [indeling, zet] = useState<HomeIndeling>(laad);
  const bewaar = useCallback((i: HomeIndeling) => {
    zet(i);
    try { localStorage.setItem(OPSLAG, JSON.stringify(i)); } catch { /* privémodus: dan alleen deze sessie */ }
  }, []);
  return {
    indeling,
    bewaar,
    verberg: (id: HomeModuleId) => bewaar(verberg(indeling, id)),
    toon: (id: HomeModuleId) => bewaar(toon(indeling, id)),
    herstel: () => { try { localStorage.removeItem(OPSLAG); } catch { /* */ } zet(standaardIndeling()); },
  };
}

type Greep = 'verplaats' | 'schaal';
type Sleep = { id: HomeModuleId; greep: Greep; start: { x: number; y: number }; vak: HomeTegel; nu: HomeTegel };

export function HomeRaster({ indeling, vakken, bewerk, onWijzig, onVerberg }: {
  indeling: HomeIndeling;
  vakken: Partial<Record<HomeModuleId, ReactNode>>;
  bewerk: boolean;
  onWijzig: (i: HomeIndeling) => void;
  onVerberg: (id: HomeModuleId) => void;
}) {
  const ref = useRef<HTMLDivElement | null>(null);
  const [breedte, setBreedte] = useState(0);
  /* De hoogte die het raster mag vullen: de scrollbak min zijn opvulling (de chatplaat). */
  const [hoogte, setHoogte] = useState(0);
  const [gat, setGat] = useState(10);
  const [sleep, setSleep] = useState<Sleep | null>(null);
  /* De laatste stand buiten de updater: loslaten bewaart één keer, ook in StrictMode. */
  const sleepRef = useRef<Sleep | null>(null);
  sleepRef.current = sleep;

  useLayoutEffect(() => {
    const el = ref.current;
    if (!el) return;
    const bak = el.parentElement;
    const meet = () => {
      setBreedte(el.clientWidth);
      setGat(parseFloat(getComputedStyle(el).rowGap) || 0);
      if (bak) {
        const cs = getComputedStyle(bak);
        setHoogte(bak.clientHeight - (parseFloat(cs.paddingTop) || 0) - (parseFloat(cs.paddingBottom) || 0));
      }
    };
    const ro = new ResizeObserver(meet);
    ro.observe(el);
    if (bak) ro.observe(bak);
    meet();
    return () => ro.disconnect();
  }, []);

  const kolommen = breedte && breedte < HOME_SMAL_PX ? HOME_KOLOMMEN / 2 : HOME_KOLOMMEN;
  const kanBewerken = bewerk && kolommen === HOME_KOLOMMEN;
  /* Tijdens het slepen schuiven de andere vakken al mee, zodat je ziet waar alles landt. */
  const werk = sleep ? zetVak(indeling, sleep.id, sleep.nu) : indeling;
  const tegels = schaalNaar(werk.tegels, kolommen);
  /* Rijen delen de hoogte: het raster vult het scherm precies (UI-MAATSTAF:
     de pagina schuift nooit). Tijdens het slepen telt de indeling vóór de
     sleep, anders krimpt alles mee terwijl je trekt. */
  const rijen = Math.max(rasterRijen(schaalNaar(indeling.tegels, kolommen)), 1);
  const maat = rijHoogte(hoogte, rijen, gat);

  /** Pixels per cel, gemeten aan het raster zelf (kolombreedte + gat, rijhoogte + gat). */
  const celMaat = () => {
    const el = ref.current;
    if (!el) return { kx: 1, ry: 1 };
    const cs = getComputedStyle(el);
    const gat = parseFloat(cs.columnGap) || 0;
    const rij = parseFloat(cs.gridAutoRows) || 30;
    return { kx: (el.clientWidth + gat) / kolommen, ry: rij + (parseFloat(cs.rowGap) || 0) };
  };

  const begin = (e: RPointerEvent, t: HomeTegel, greep: Greep) => {
    if (!kanBewerken || e.button !== 0) return;
    e.preventDefault();
    e.stopPropagation();
    const vak = indeling.tegels.find((x) => x.id === t.id) ?? t;
    setSleep({ id: t.id, greep, start: { x: e.clientX, y: e.clientY }, vak, nu: vak });
  };

  useEffect(() => {
    if (!sleep) return;
    const { kx, ry } = celMaat();
    const beweeg = (e: PointerEvent) => {
      const dx = Math.round((e.clientX - sleep.start.x) / kx);
      const dy = Math.round((e.clientY - sleep.start.y) / ry);
      const v = sleep.vak;
      const nu = sleep.greep === 'verplaats'
        ? { ...v, x: v.x + dx, y: Math.max(0, v.y + dy) }
        : { ...v, w: v.w + dx, h: v.h + dy };
      setSleep((s) => (s && (s.nu.x !== nu.x || s.nu.y !== nu.y || s.nu.w !== nu.w || s.nu.h !== nu.h) ? { ...s, nu } : s));
    };
    const los = () => {
      const s = sleepRef.current;
      if (s) onWijzig(zetVak(indeling, s.id, s.nu));
      setSleep(null);
    };
    window.addEventListener('pointermove', beweeg);
    window.addEventListener('pointerup', los);
    window.addEventListener('pointercancel', los);
    return () => {
      window.removeEventListener('pointermove', beweeg);
      window.removeEventListener('pointerup', los);
      window.removeEventListener('pointercancel', los);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps -- alleen bij begin/eind van een sleep
  }, [sleep?.id, sleep?.greep]);

  return (
    <div
      ref={ref}
      className="axe-home-raster"
      data-axe-home-raster
      data-bewerk={kanBewerken || undefined}
      data-sleept={sleep ? sleep.greep : undefined}
      data-past={maat.past || undefined}
      style={{ ['--kol' as string]: kolommen, ['--home-rij' as string]: `${maat.rij}px` }}
    >
      {tegels.map((t) => (
        <section
          key={t.id}
          className="axe-home-vak"
          data-axe-home-vak={t.id}
          data-actief={sleep?.id === t.id || undefined}
          style={{ gridColumn: `${t.x + 1} / span ${t.w}`, gridRow: `${t.y + 1} / span ${t.h}` }}
        >
          {vakken[t.id] ?? null}
          {kanBewerken && (
            <div className="axe-home-vak-greep" onPointerDown={(e) => begin(e, t, 'verplaats')}>
              <span className="axe-home-vak-greep-titel">{moduleTitel(t.id)}</span>
              <span className="axe-home-vak-greep-maat font-mono-data">{t.w}×{t.h}</span>
              <button type="button" className="axe-home-vak-weg" aria-label={`Hide ${moduleTitel(t.id)}`}
                onPointerDown={(e) => e.stopPropagation()} onClick={() => onVerberg(t.id)}>
                <X size={13} />
              </button>
              <span className="axe-home-vak-hoek" onPointerDown={(e) => begin(e, t, 'schaal')} title="Drag to resize" />
            </div>
          )}
        </section>
      ))}
    </div>
  );
}
