/**
 * NativeWebView — de Browser-tab als echte WebKit, zoals Safari.
 *
 * Dit div is alleen de plek. Rust legt er een native webview overheen
 * (webpagina.rs) en dit component houdt die op zijn plaats: bij elke
 * maatverandering, bij een zijbalk die het vak opschuift, en weg zodra de tab
 * niet meer zichtbaar is. Een native webview ligt BOVEN alle HTML; daarom moet
 * hij verborgen worden zodra er een paneel over het vak hoort (`verborgen`).
 *
 * Adres en titel komen terug via een event, zodat de adresbalk en de
 * geschiedenis meelopen met wat je in de pagina zelf aanklikt.
 */
import { useEffect, useRef, useState, type MutableRefObject } from 'react';
import { AlertTriangle } from 'lucide-react';
import type { LiveBrowserNav } from '@/presentation/components/browser/LiveBrowserView';
import {
  luisterNaarWebpagina, rechthoekVan, toonWebpagina, verbergWebpagina,
  verplaatsWebpagina, webpaginaStap, type Rechthoek,
} from '@/infrastructure/gateways/webpaginaService';

interface Props {
  url: string;
  /** Een paneel of venster ligt over het vak: de native pagina moet weg. */
  verborgen?: boolean;
  onTitleChange?: (title: string) => void;
  onPageChange?: (url: string, title: string) => void;
  navRef?: MutableRefObject<LiveBrowserNav | null>;
}

/** Een vak dat schuift zonder van maat te veranderen ziet een ResizeObserver
 *  niet (zijbalk open, venster naar een ander scherm). Twee keer per seconde
 *  meten is goedkoop en vangt dat. */
const MEET_MS = 500;

function zelfde(a: Rechthoek | null, b: Rechthoek | null): boolean {
  return !!a && !!b && a.x === b.x && a.y === b.y && a.breedte === b.breedte && a.hoogte === b.hoogte;
}

export default function NativeWebView({ url, verborgen = false, onTitleChange, onPageChange, navRef }: Props) {
  const vakRef = useRef<HTMLDivElement>(null);
  const urlRef = useRef(url);
  const laatsteRef = useRef<Rechthoek | null>(null);
  const cbRef = useRef({ onTitleChange, onPageChange });
  const [fout, setFout] = useState<string | null>(null);
  const [laden, setLaden] = useState(true);

  useEffect(() => {
    cbRef.current = { onTitleChange, onPageChange };
  }, [onTitleChange, onPageChange]);

  useEffect(() => {
    urlRef.current = url;
  }, [url]);

  // Terug/vooruit/herladen van de kopbalk gaan naar de pagina zelf.
  useEffect(() => {
    if (!navRef) return;
    navRef.current = {
      back: async () => { await webpaginaStap('terug'); return true; },
      forward: async () => { await webpaginaStap('vooruit'); return true; },
      reload: async () => { await webpaginaStap('herlaad'); },
    };
    return () => { navRef.current = null; };
  }, [navRef]);

  // Tonen en naar het adres gaan. Rust laadt niet opnieuw als de pagina er al is.
  useEffect(() => {
    if (verborgen) {
      void verbergWebpagina().catch(() => undefined);
      return;
    }
    let weg = false;
    let frame = 0;
    const probeer = () => {
      if (weg) return;
      const el = vakRef.current;
      const r = el ? rechthoekVan(el) : null;
      if (!r) { frame = requestAnimationFrame(probeer); return; }
      laatsteRef.current = r;
      toonWebpagina(url, r)
        .then(() => { if (!weg) setFout(null); })
        .catch(e => { if (!weg) setFout(e instanceof Error ? e.message : String(e)); });
    };
    probeer();
    return () => { weg = true; cancelAnimationFrame(frame); };
  }, [url, verborgen]);

  // Meelopen met het vak.
  useEffect(() => {
    if (verborgen) return;
    const el = vakRef.current;
    if (!el) return;
    const meet = () => {
      const r = rechthoekVan(el);
      if (!r || zelfde(r, laatsteRef.current)) return;
      laatsteRef.current = r;
      void verplaatsWebpagina(r).catch(() => undefined);
    };
    const ro = new ResizeObserver(meet);
    ro.observe(el);
    window.addEventListener('resize', meet);
    const klok = window.setInterval(meet, MEET_MS);
    return () => { ro.disconnect(); window.removeEventListener('resize', meet); window.clearInterval(klok); };
  }, [verborgen]);

  // Weg uit de tab = weg uit beeld. De pagina blijft geladen voor als je terugkomt.
  useEffect(() => () => { void verbergWebpagina().catch(() => undefined); }, []);

  // Wat de pagina zelf doet: een link, terug, een titel die verandert.
  useEffect(() => {
    let afmelden: (() => void) | null = null;
    let weg = false;
    void luisterNaarWebpagina(m => {
      setLaden(m.laden);
      if (m.laden) return;
      if (m.url !== urlRef.current) {
        urlRef.current = m.url;
        cbRef.current.onPageChange?.(m.url, m.titel || m.url);
      } else if (m.titel) {
        cbRef.current.onTitleChange?.(m.titel);
      }
    }).then(f => { if (weg) f(); else afmelden = f; });
    return () => { weg = true; afmelden?.(); };
  }, []);

  return (
    <div ref={vakRef} className="relative h-full w-full" data-native-webview>
      {fout ? (
        <div className="absolute inset-0 flex flex-col items-center justify-center gap-2 p-6 text-center text-sm text-white/70">
          <AlertTriangle className="h-5 w-5 text-amber-300" />
          <p>This page could not open: {fout}</p>
        </div>
      ) : laden ? (
        <div className="absolute inset-x-0 top-0 h-0.5 animate-pulse bg-cyan-400/60" />
      ) : null}
    </div>
  );
}
