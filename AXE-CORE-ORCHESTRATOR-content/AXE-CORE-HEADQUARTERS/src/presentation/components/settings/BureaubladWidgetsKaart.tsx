/**
 * Settings › System › Desktop widgets: plaatsen en weghalen.
 *
 * Een widget is een eigen venster op bureaubladniveau (src-tauri/src/widgets.rs).
 * Hij blijft staan als het hoofdvenster dicht gaat, en komt terug op dezelfde
 * plek na een herstart. Buiten de Mac-app is er geen bureaublad: dan zegt de
 * kaart dat, in plaats van knoppen die niets doen.
 *
 * Onderaan staat wat gevraagd is maar geen bron heeft. Liever een eerlijke regel
 * dan een widget met verzonnen cijfers.
 */
import { useCallback, useEffect, useState } from 'react';
import { WIDGETS, ZONDER_BRON } from '@/domain/bureaubladWidgets';
import {
  widgetBovenop, widgetPlaats, widgetsStand, widgetsUitlijnen, widgetWeg, type WidgetStand,
} from '@/infrastructure/gateways/bureaubladWidgetsBrug';
import './bureaubladWidgetsKaart.css';

export function BureaubladWidgetsKaart() {
  const [stand, setStand] = useState<WidgetStand[] | null | undefined>(undefined);
  const [bezig, setBezig] = useState<string | null>(null);
  const [fout, setFout] = useState<string | null>(null);

  const lees = useCallback(() => {
    widgetsStand().then(setStand).catch((e: unknown) => { setStand([]); setFout(e instanceof Error ? e.message : String(e)); });
  }, []);
  useEffect(() => {
    lees();
    // Een widget kan zichzelf weghalen (× in de widget); dan klopt deze lijst
    // pas weer na een nieuwe lezing.
    const t = window.setInterval(lees, 5_000);
    return () => window.clearInterval(t);
  }, [lees]);

  const doe = async (id: string, actie: () => Promise<void>) => {
    setBezig(id);
    setFout(null);
    try { await actie(); } catch (e) { setFout(e instanceof Error ? e.message : String(e)); }
    setBezig(null);
    lees();
  };

  const geplaatst = stand?.filter((s) => s.geplaatst).length ?? 0;

  return (
    <section className="axe-kaart axe-sys-kaart" data-axe-sys="widgets">
      <header className="axe-sys-kaart-kop">
        <h3>Desktop widgets</h3>
        <span style={{ display: 'flex', gap: 10, alignItems: 'center' }}>
          {stand === null ? 'Mac app only' : `${geplaatst} of ${WIDGETS.length} on the desktop · stay when the window is closed`}
          {!!stand?.some((x) => x.versleept) && (
            <button type="button" className="axe-sys-knop" onClick={() => void doe('uitlijnen', widgetsUitlijnen)} title="Put every widget back in one column, top right">Line up</button>
          )}
        </span>
      </header>
      {fout && <p className="axe-bw-fout">{fout}</p>}
      {stand === null ? (
        <p className="axe-dash-leeg">Desktop widgets live in the AXE CORE Mac app. In the browser or on the phone there is no desktop to place them on.</p>
      ) : (
        <div className="axe-bw-raster">
          {WIDGETS.map((w) => {
            const s = stand?.find((x) => x.id === w.id);
            const aan = !!s?.geplaatst;
            return (
              <div key={w.id} className="axe-bw-tegel" data-aan={aan ? '' : undefined} data-axe-widget-keuze={w.id}>
                <div className="axe-bw-kop">
                  <span className="axe-bw-app">{w.app}</span>
                  {aan && <span className="axe-bw-staat" style={{ color: s?.open ? 'var(--m-happened)' : 'var(--m-broken)' }}>{!s?.open ? 'Placed, window missing' : s.versleept ? 'On desktop · moved' : 'On desktop'}</span>}
                </div>
                <b>{w.titel}</b>
                <p>{w.wat}</p>
                <small title="Where the numbers come from">{w.bron}</small>
                <div className="axe-bw-knoppen">
                  <button type="button" className="axe-sys-knop" disabled={bezig === w.id || stand === undefined}
                    onClick={() => void doe(w.id, () => (aan ? widgetWeg(w.id) : widgetPlaats(w.id)))}>
                    {aan ? 'Remove' : 'Place on desktop'}
                  </button>
                  {aan && (
                    <label className="axe-bw-bovenop">
                      <input type="checkbox" checked={!!s?.bovenop} disabled={bezig === w.id}
                        onChange={(e) => void doe(w.id, () => widgetBovenop(w.id, e.target.checked))} />
                      Keep on top
                    </label>
                  )}
                </div>
              </div>
            );
          })}
        </div>
      )}
      <details className="axe-bw-zonder">
        <summary>Asked for, but no real source yet ({ZONDER_BRON.length})</summary>
        <ul>
          {ZONDER_BRON.map((z) => <li key={z.titel}><b>{z.titel}</b> — {z.waarom}</li>)}
        </ul>
      </details>
    </section>
  );
}
