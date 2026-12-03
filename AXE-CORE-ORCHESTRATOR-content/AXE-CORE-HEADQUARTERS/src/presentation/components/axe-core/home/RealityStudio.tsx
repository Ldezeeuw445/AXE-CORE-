/**
 * Reality Studio: het tweede 3D-vak op Home (3 dec 2026).
 *
 * Luka: "daarin moet alles echt te zien zijn, geen mock: Google Maps 3D en wat
 * je verder kunt bedenken, en AXE Core moet erin kunnen maken."
 *
 * Kanalen, allemaal echt getekend:
 *  - Earth: een 3D-stad met echte gebouwhoogtes (OpenFreeMap / OpenStreetMap,
 *    geen sleutel) op echt terrein (AWS Terrain Tiles). Draait altijd.
 *  - Google 3D: Photorealistic 3D Tiles via gmp-map-3d, alleen als de sleutel
 *    het toestaat. Werkt het niet, dan zegt het vak dat en waarom; het blijft
 *    nooit een zwart vlak.
 *  - Corridors, Fleet, Studio: de Three.js-scènes die AXE Core zelf tekent
 *    (eigenScene), dezelfde die het podium gebruikt.
 *
 * AXE maakt erin: een projectie van AXE (`map` met lat/lng, of `scene3d` met
 * een scène-id) springt hier naar het juiste kanaal en vliegt naar de plek.
 * Onderin staat een regel waarmee je AXE vraagt iets in de studio te zetten;
 * dat gaat als gewoon bericht naar AXE, met de studio als context.
 */
import { useEffect, useRef, useState } from 'react';
import maplibregl from 'maplibre-gl';
import 'maplibre-gl/dist/maplibre-gl.css';
import { Send } from 'lucide-react';
import { AxeScene } from '@/presentation/components/axe-core/sphere/eigenScene/AxeScene';
import { useSphereProjectionStore } from '@/presentation/store/sphereProjectionStore';
import { useVoiceStore } from '@/presentation/store/voiceStore';
import { scene3dVanPayload, type Scene3dId } from '@/domain/sphere/scene3d';
import { plaatsenUitData } from '@/presentation/components/axe-core/sphere/projections/PlacesPanel';
import { webglBeschikbaar } from '@/domain/sphere/podiumKracht';

type Kanaal = 'aarde' | 'google' | Exclude<Scene3dId, 'core'>;

const KANALEN: ReadonlyArray<{ id: Kanaal; label: string; uitleg: string }> = [
  { id: 'aarde', label: 'Earth', uitleg: '3D city on real terrain · OpenStreetMap buildings' },
  { id: 'google', label: 'Google 3D', uitleg: 'Photorealistic 3D Tiles (needs Map Tiles API on the key)' },
  { id: 'northsea-globe', label: 'Corridors', uitleg: 'NorthSea trade corridors on a globe' },
  { id: 'fleet', label: 'Fleet', uitleg: 'Your Macs and servers in 3D' },
  { id: 'studio', label: 'Studio', uitleg: 'Empty studio for product shots' },
];

type Plek = { lat: number; lng: number; label: string };
const START: Plek = { lat: 52.3731, lng: 4.8926, label: 'Amsterdam' };

const GOOGLE_KEY = (import.meta.env.VITE_GOOGLE_MAPS_API_KEY as string | undefined)?.trim() ?? '';
const KAART_STIJL = 'https://tiles.openfreemap.org/styles/dark';
const TERREIN = 'https://s3.amazonaws.com/elevation-tiles-prod/terrarium/{z}/{x}/{y}.png';

/* ── Earth: MapLibre met 3D-gebouwen en terrein ─────────────────────────── */

function AardeKanaal({ plek, plaatsen, actief }: { plek: Plek; plaatsen: Plek[]; actief: boolean }) {
  const vak = useRef<HTMLDivElement | null>(null);
  const kaart = useRef<maplibregl.Map | null>(null);
  const markers = useRef<maplibregl.Marker[]>([]);
  const [fout, setFout] = useState<string | null>(null);

  useEffect(() => {
    if (!vak.current) return;
    let map: maplibregl.Map;
    try {
      map = new maplibregl.Map({
        container: vak.current,
        style: KAART_STIJL,
        center: [plek.lng, plek.lat],
        zoom: 15.6,
        pitch: 62,
        bearing: -24,
        maxPitch: 80,
        attributionControl: false,
      });
      map.addControl(new maplibregl.AttributionControl({ compact: true }), 'top-right');
    } catch (e) {
      setFout(e instanceof Error ? e.message : 'WebGL is not available here.');
      return;
    }
    kaart.current = map;
    map.on('error', (e) => {
      const m = (e as { error?: Error }).error?.message ?? '';
      if (/style|Failed to fetch/i.test(m)) setFout('The map tiles did not load (no network to OpenFreeMap).');
    });
    map.on('load', () => {
      map.addSource('terrein', { type: 'raster-dem', tiles: [TERREIN], encoding: 'terrarium', tileSize: 256, maxzoom: 14 });
      map.setTerrain({ source: 'terrein', exaggeration: 1.2 });
      map.addLayer({
        id: 'axe-gebouwen-3d',
        type: 'fill-extrusion',
        source: 'openmaptiles',
        'source-layer': 'building',
        minzoom: 13,
        paint: {
          'fill-extrusion-color': ['interpolate', ['linear'], ['coalesce', ['get', 'render_height'], 8], 0, '#1b2430', 40, '#24425a', 120, '#2a7d96'],
          'fill-extrusion-height': ['coalesce', ['get', 'render_height'], 8],
          'fill-extrusion-base': ['coalesce', ['get', 'render_min_height'], 0],
          'fill-extrusion-opacity': 0.92,
        },
      });
      map.setSky?.({ 'sky-color': '#05070a', 'horizon-color': '#0f2a36', 'fog-color': '#05070a', 'sky-horizon-blend': 0.6, 'horizon-fog-blend': 0.6, 'fog-ground-blend': 0.4 });
    });
    const ro = new ResizeObserver(() => map.resize());
    ro.observe(vak.current);
    return () => { ro.disconnect(); map.remove(); kaart.current = null; };
    // eslint-disable-next-line react-hooks/exhaustive-deps -- één kaart per mount; vliegen gebeurt hieronder
  }, []);

  /* Een nieuwe plek van AXE: erheen vliegen en de plaatsen markeren. */
  useEffect(() => {
    const map = kaart.current;
    if (!map) return;
    map.flyTo({ center: [plek.lng, plek.lat], zoom: 15.6, pitch: 62, bearing: -24, duration: 2400, essential: true });
    markers.current.forEach((m) => m.remove());
    markers.current = (plaatsen.length ? plaatsen : [plek]).map((p) => {
      const el = document.createElement('div');
      el.className = 'axe-reality-pin';
      el.title = p.label;
      el.textContent = p.label;
      return new maplibregl.Marker({ element: el, anchor: 'bottom' }).setLngLat([p.lng, p.lat]).addTo(map);
    });
  }, [plek.lat, plek.lng, plek.label, plaatsen]);

  /* Draait alleen als je kijkt: een verborgen kanaal tekent niet. */
  useEffect(() => {
    const map = kaart.current;
    if (!map) return;
    if (actief) map.resize();
  }, [actief]);

  return (
    <div className="axe-reality-kanaal">
      <div ref={vak} className="axe-reality-kaart" />
      {fout && <p className="axe-reality-melding">{fout}</p>}
    </div>
  );
}

/* ── Google Photorealistic 3D ───────────────────────────────────────────── */

type Map3DElementCtor = new (opts: Record<string, unknown>) => HTMLElement;

async function laadGoogle3D(): Promise<Map3DElementCtor> {
  if (!GOOGLE_KEY || GOOGLE_KEY === 'your_api_key_here') throw new Error('No Google Maps key in this build (VITE_GOOGLE_MAPS_API_KEY).');
  const g = window as unknown as { google?: { maps?: { importLibrary?: (n: string) => Promise<Record<string, unknown>> } } };
  if (!g.google?.maps?.importLibrary) {
    await new Promise<void>((klaar, faal) => {
      const s = document.createElement('script');
      s.src = `https://maps.googleapis.com/maps/api/js?key=${encodeURIComponent(GOOGLE_KEY)}&v=alpha&loading=async&libraries=maps3d`;
      s.async = true;
      s.onload = () => klaar();
      s.onerror = () => faal(new Error('The Google Maps script did not load.'));
      document.head.appendChild(s);
    });
    for (let i = 0; i < 40 && !g.google?.maps?.importLibrary; i++) await new Promise((r) => setTimeout(r, 100));
  }
  const lib = await g.google!.maps!.importLibrary!('maps3d');
  const ctor = lib.Map3DElement as Map3DElementCtor | undefined;
  if (!ctor) throw new Error('This key has no access to Photorealistic 3D (Map Tiles API off, or not offered for EEA billing).');
  return ctor;
}

function GoogleKanaal({ plek }: { plek: Plek }) {
  const vak = useRef<HTMLDivElement | null>(null);
  const [stand, setStand] = useState<'laden' | 'klaar' | string>('laden');
  useEffect(() => {
    let levend = true;
    let el: HTMLElement | null = null;
    laadGoogle3D().then((Map3D) => {
      if (!levend || !vak.current) return;
      el = new Map3D({ center: { lat: plek.lat, lng: plek.lng, altitude: 120 }, range: 900, tilt: 67, heading: 330, mode: 'SATELLITE' });
      el.style.width = '100%';
      el.style.height = '100%';
      vak.current.appendChild(el);
      setStand('klaar');
    }, (e: unknown) => { if (levend) setStand(e instanceof Error ? e.message : String(e)); });
    return () => { levend = false; el?.remove(); };
  }, [plek.lat, plek.lng]);
  return (
    <div className="axe-reality-kanaal">
      <div ref={vak} className="axe-reality-kaart" />
      {stand === 'laden' && <p className="axe-reality-melding">Loading Google 3D…</p>}
      {stand !== 'laden' && stand !== 'klaar' && <p className="axe-reality-melding" data-fout>Google 3D is not available: {stand} Earth shows the same place in 3D.</p>}
    </div>
  );
}

/* ── Het vak ─────────────────────────────────────────────────────────────── */

export function RealityStudio() {
  const [kanaal, setKanaal] = useState<Kanaal>('aarde');
  const [plek, setPlek] = useState<Plek>(START);
  const [plaatsen, setPlaatsen] = useState<Plek[]>([]);
  const [opdracht, setOpdracht] = useState('');
  const [herkomst, setHerkomst] = useState<string | null>(null);
  const payload = useSphereProjectionStore((s) => s.payload);
  const sendMessage = useVoiceStore((s) => s.sendMessage);
  const [gl] = useState(() => {
    try {
      const c = document.createElement('canvas');
      return webglBeschikbaar(c.getContext.bind(c) as (type: string) => unknown);
    } catch { return false; }
  });

  /* AXE projecteert: een kaart of een scène komt in de studio. */
  useEffect(() => {
    if (!payload) return;
    if (payload.mode === 'map') {
      const lat = Number(payload.data?.lat);
      const lng = Number(payload.data?.lng);
      const lijst = plaatsenUitData(payload.data).map((p) => ({ lat: p.lat, lng: p.lng, label: p.naam }));
      if (Number.isFinite(lat) && Number.isFinite(lng)) {
        setPlek({ lat, lng, label: String(payload.data?.label ?? payload.title ?? 'Location') });
      } else if (lijst[0]) {
        setPlek(lijst[0]);
      } else return;
      setPlaatsen(lijst);
      setKanaal((k) => (k === 'google' ? 'google' : 'aarde'));
      setHerkomst(`AXE: ${payload.title ?? 'map'}`);
    } else if (payload.mode === 'scene3d') {
      const s = scene3dVanPayload(payload);
      if (s && s !== 'core') { setKanaal(s); setHerkomst(`AXE: ${payload.title ?? s}`); }
    }
  }, [payload?.id]); // eslint-disable-line react-hooks/exhaustive-deps

  const k = KANALEN.find((x) => x.id === kanaal)!;
  const stuur = () => {
    const t = opdracht.trim();
    if (!t) return;
    setOpdracht('');
    void sendMessage(`In Reality Studio (the 3D panel on Home): ${t}. Show it as a 3D map projection with lat/lng, or as a scene3d projection (northsea-globe, fleet or studio).`);
  };

  return (
    <div className="axe-home-3d axe-reality" data-axe-reality data-kanaal={kanaal}>
      <div className="axe-home-3d-lijf">
        {!gl && <p className="axe-reality-melding" data-fout>This machine has no WebGL, so 3D cannot be drawn here.</p>}
        {gl && kanaal === 'aarde' && <AardeKanaal plek={plek} plaatsen={plaatsen} actief />}
        {gl && kanaal === 'google' && <GoogleKanaal plek={plek} />}
        {gl && kanaal !== 'aarde' && kanaal !== 'google' && (
          <div className="axe-reality-kanaal"><AxeScene id={kanaal} className="axe-reality-scene" /></div>
        )}
      </div>
      <header className="axe-home-3d-kop">
        <span className="axe-home-3d-titel">Reality Studio</span>
        <span className="axe-home-3d-sub" title={k.uitleg}>
          {herkomst ?? (kanaal === 'aarde' || kanaal === 'google' ? plek.label : k.uitleg)}
        </span>
        <span className="axe-home-3d-vul" />
      </header>
      <footer className="axe-reality-voet">
        <nav className="axe-reality-kanalen" aria-label="Reality Studio channels">
          {KANALEN.map((x) => (
            <button key={x.id} type="button" className="axe-reality-kanaalknop" aria-pressed={x.id === kanaal} title={x.uitleg}
              onClick={() => { setKanaal(x.id); setHerkomst(null); }}>
              {x.label}
            </button>
          ))}
        </nav>
        <form className="axe-reality-opdracht" onSubmit={(e) => { e.preventDefault(); stuur(); }}>
          <input value={opdracht} onChange={(e) => setOpdracht(e.target.value)} placeholder="Ask AXE to build or show something in 3D…" aria-label="Ask AXE to build in Reality Studio" />
          <button type="submit" aria-label="Send to AXE" disabled={!opdracht.trim()}><Send size={13} /></button>
        </form>
      </footer>
    </div>
  );
}
