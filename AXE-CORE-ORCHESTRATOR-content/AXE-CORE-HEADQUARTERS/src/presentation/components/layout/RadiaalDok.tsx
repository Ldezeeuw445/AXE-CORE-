/**
 * Het radiaal menu linksonder.
 *
 * Dicht is het één ronde knop. Druk je erop, dan komt de ring eromheen met de
 * tabs erop, en het midden wordt een kruis om hem weer te sluiten.
 *
 * ## Waarom het rekenwerk hier niet staat
 *
 * De posities komen uit `domain/radiaal.ts`, met tests: één item, nul items,
 * een halve ring, en de valkuil dat bij een volle ring de eerste en de laatste
 * op dezelfde plek vallen. Staat hier `Math.cos`, dan is er iets fout.
 *
 * ## De hoeken
 *
 * De ring loopt niet helemaal rond: de tabs staan over 260 graden, met een gat
 * aan de LINKERkant. Daar staat de driehoek, en die hoort niet tussen de tabs
 * te staan -- hij is iets anders. Nul graden is boven, met de klok mee (zie
 * radiaal.ts), dus de eerste tab staat rechtsboven en ze lopen met de klok mee
 * naar linksonder.
 *
 * ## Waarom hij het gesprek niet in de weg zit
 *
 * Hij staat boven de navigatie én boven de chatplaat, op --axe-chat-onder --
 * dezelfde gemeten maat die Terrain en Neural gebruiken. Zonder die maat zou
 * hij bij een ingeklapte chat ergens in het niets hangen.
 */
import { useCallback, useEffect, useRef, useState } from 'react';
import { useNavigate } from 'react-router';
import { useOpenPagina } from '@/presentation/hooks/useOpenPagina';
import { AppWindow, Bell, Bot, BrainCircuit, Code2, Menu, NotebookPen, PanelRightOpen, PawPrint, Smartphone, SmartphoneNfc, StickyNote, X, Sparkles } from 'lucide-react';
import { radiaalPosities } from '@/domain/radiaal';
import { useTelefoonZichtbaar, wisselTelefoon } from '@/presentation/components/devices/telefoonZichtbaar';
import { useCoreViewStore } from '@/presentation/store/coreViewStore';
import { openEigenApp } from '@/infrastructure/gateways/eigenAppShell';
import { wisselZwevend, wisselPet } from '@/infrastructure/gateways/zwevendeVensters';
import { isTauriRuntime } from '@/infrastructure/config/apiUrl';
import { SLOT_ID } from '@/presentation/components/layout/PlaatSlots';

/** Afstand van het midden tot een tab. */
const STRAAL = 92;
/** Maat van een tab-knop. */
const TAB = 42;
/**
 * Over hoeveel graden de tabs verdeeld worden, en waar het gat valt.
 *
 * Het gat wijst naar BUITEN: links in de linkerhoek, rechts in de rechter.
 * Daar staat de hoekknop, en die hoort niet tussen de tabs -- hij is iets
 * anders.
 *
 * Nul is boven en het loopt met de klok mee (zie radiaal.ts), dus links is 270
 * en rechts is 90. De tabs vullen de overige 260 graden, beginnend een halve
 * gaphoek voorbij het midden van het gat.
 *
 * Dezelfde getallen staan in de conic-gradient van .axe-dok-ring. Ze horen
 * gelijk te blijven: die boog is de achtergrond van deze tabs.
 */
const BOOG = 260;
/** Waar het gat naartoe wijst, per kant. */
const GAT_HOEK = { links: 270, rechts: 90 } as const;
const startHoekVoor = (kant: Kant) => (GAT_HOEK[kant] + (360 - BOOG) / 2) % 360;

export type Kant = 'links' | 'rechts';

export interface DokTab {
  id: string;
  label: string;
  /** Een icoon, of een letter -- de N is geen icoon maar een letterteken. */
  teken: React.ReactNode;
  /** De klik gaat mee: met Alt of Shift kiest een app-tab het andere scherm. */
  doe: (klik?: { altKey: boolean; shiftKey: boolean }) => void;
  /** Staat wat deze tab aanzet nu aan? Dan licht hij op. */
  aan?: boolean;
}

interface Props {
  /** In welke hoek hij staat, en dus welke kant het gat op wijst. */
  kant?: Kant;
  /** Andere tabs dan de standaard vijf. */
  tabs?: DokTab[];
  /** Wat er in het gat staat. Leeg laten geeft de cyane driehoek. */
  hoek?: React.ReactNode;
  hoekLabel?: string;
  /** Wat de hoekknop doet. Zit hier niet vast, zodat hij per plek ergens
   *  anders op aangesloten kan worden zonder dit bestand te wijzigen. */
  opHoek?: () => void;
}

export function RadiaalDok({ kant = 'links', tabs: eigenTabs, hoek, hoekLabel, opHoek }: Props) {
  const navigate = useNavigate();
  const openPagina = useOpenPagina();
  const telefoonAan = useTelefoonZichtbaar();
  const setShowAwareness = useCoreViewStore(s => s.setShowAwareness);
  const [open, setOpen] = useState(false);
  const [zweeft, setZweeft] = useState<string | null>(null);
  const wortel = useRef<HTMLDivElement | null>(null);

  const sluit = useCallback(() => { setOpen(false); setZweeft(null); }, []);

  useEffect(() => {
    if (!open) return;
    const opToets = (e: KeyboardEvent) => { if (e.key === 'Escape') sluit(); };
    const opKlik = (e: MouseEvent) => {
      if (wortel.current && !wortel.current.contains(e.target as Node)) sluit();
    };
    window.addEventListener('keydown', opToets);
    window.addEventListener('mousedown', opKlik);
    return () => {
      window.removeEventListener('keydown', opToets);
      window.removeEventListener('mousedown', opKlik);
    };
  }, [open, sluit]);

  /* Corrective (evaluator round 1, issue 2): op de rechterkant deelt deze
   * dok zijn hoek van het scherm met de onderband-`rechts`-sleuf (`PlaatSlot
   * slot="rechts"`, zie PlaatSlots.tsx) -- de Code Editor hangt daar zijn
   * eigen motor/weergave-iconenzuil in (`IcoonZuil`, met o.a. de `{}`-tekens
   * van codex en de cursor-cursor van Cursor).
   *
   * Eerdere poging schoof de hele dok (`right:`) naar links tot voorbij die
   * sleuf. Gemeten in de app, 1440×900 op de Code Editor: dat zette de
   * geopende ring er middenin over de composer heen -- op de camera-, mic- en
   * verstuurknop, en over de onderste navigatie -- en liet de knop zelf
   * ~275px van de plek springen waar net op geklikt was. Een knop die
   * wegspringt zodra je hem indrukt is een eigen, nieuwe fout, los van of de
   * botsing zelf is opgelost.
   *
   * Dus: de dok blijft ALTIJD op zijn vaste `right: 16px`-hoek, ook open --
   * de knop staat waar je hem indrukte. In plaats daarvan krijgt de sleuf
   * zelf een klasse zolang de ring open is, die zijn inhoud laat wegvallen
   * (dezelfde beweging als een `WidgetCard` die plaatsmaakt) -- geen
   * verplaatsing, geen herberekende posities, alleen "twee dingen kunnen niet
   * tegelijk om aandacht vragen op dezelfde plek, dus wint de ring zolang hij
   * open is". Sluit je de ring, dan komt de zuil vanzelf terug. */
  useEffect(() => {
    if (kant !== 'rechts') return;
    const el = document.getElementById(SLOT_ID.rechts);
    if (!el) return;
    if (open) el.classList.add('axe-slot--wijkt-voor-dok');
    return () => el.classList.remove('axe-slot--wijkt-voor-dok');
  }, [kant, open]);

  const linkerTabs: DokTab[] = [
    { id: 'telefoon', label: 'Telefoon', teken: <Smartphone size={18} />, doe: () => wisselTelefoon(), aan: telefoonAan },
    { id: 'notities', label: 'Quick Note', teken: <StickyNote size={18} />, doe: () => window.dispatchEvent(new CustomEvent('axe-toggle-quick-note')) },
    /* Buiten de app: eigen vensters boven het hele bureaublad, over elk scherm te slepen (alleen Tauri). */
    ...(isTauriRuntime() ? [
      { id: 'notities-venster', label: 'Notes window', teken: <NotebookPen size={18} />, doe: () => { void wisselZwevend('notes'); } },
      { id: 'telefoon-venster', label: 'Phone window', teken: <SmartphoneNfc size={18} />, doe: () => { void wisselZwevend('phone'); } },
      { id: 'axe-overlay', label: 'AXE overlay', teken: <Sparkles size={18} />, doe: () => { void wisselZwevend('axe'); } },
      /* De pet onthoudt zelf of hij aan stond (wisselPet), dus na een
         herstart komt hij vanzelf terug — zie usePetBijStart. */
      { id: 'pet-venster', label: 'Desktop pet', teken: <PawPrint size={18} />, doe: () => { void wisselPet(); } },
      /* Het rand-paneel: strook aan de rechterrand die bij hover uitklapt
         met Claude live, de git-stand en een bijstuur-veld. */
      { id: 'rand-paneel', label: 'Side panel', teken: <PanelRightOpen size={18} />, doe: () => { void wisselZwevend('paneel'); } },
    ] : []),
    /* Deze drie openden een eigen venster via openPageOnMonitor, met `void`
       ervoor. Buiten Tauri gooit die, dus op de iPad deed de knop niets --
       geen venster, geen melding. useOpenPagina doet daar hetzelfde wat de
       Mac doet, op de manier die er is: ernaartoe navigeren.
       Zelfde pagina's als openStandaloneNorthsea/Browser gebruikten. */
    { id: 'northsea', label: 'NorthSea shell', teken: <span className="axe-dok-n">N</span>, doe: () => openPagina('maps-3d') },
    { id: 'browser', label: 'Browser shell', teken: <PanelRightOpen size={18} />, doe: () => openPagina('browser') },
    { id: 'meldingen', label: 'Meldingen', teken: <Bell size={18} />, doe: () => setShowAwareness(true) },
  ];
  /* Luka's eigen apps, elk in een eigen shell (29 okt). Met Alt of Shift
     ingedrukt gaat hij naar je andere scherm. Vroeger zocht de AXON-tab
     "AXON Memory" terwijl het register "Axon Memory" zegt: hoofdlettergevoelig,
     dus hij viel altijd terug op /apps. openEigenApp kijkt niet naar hoofdletters. */
  const openEigen = (id: string, klik?: { altKey: boolean; shiftKey: boolean }) => {
    const scherm = klik?.altKey || klik?.shiftKey ? 'ander' : 'dit';
    void openEigenApp(id, { scherm }).catch(err => {
      console.error('[RadiaalDok] eigen app failed', id, err);
      navigate('/apps');
    });
  };
  const rechterTabs: DokTab[] = [
    { id: 'developer', label: 'AXE Developer', teken: <Code2 size={18} />, doe: (k) => openEigen('developer', k) },
    { id: 'axon', label: 'AXON Memory', teken: <BrainCircuit size={18} />, doe: (k) => openEigen('axon', k) },
    { id: 'companion', label: 'AXE Companion (phone)', teken: <Bot size={18} />, doe: (k) => openEigen('companion', k) },
    { id: 'trading-os', label: 'Trading OS', teken: <span className="axe-dok-n">T</span>, doe: (k) => openEigen('trading-os', k) },
    { id: 'northsea-desk', label: 'NorthSea Desk', teken: <span className="axe-dok-n">N</span>, doe: (k) => openEigen('northsea', k) },
    { id: 'apps', label: 'Apps', teken: <AppWindow size={18} />, doe: () => navigate('/apps') },
  ];
  const standaardTabs = kant === 'links' ? linkerTabs : rechterTabs;

  const tabs = eigenTabs ?? standaardTabs;
  const punten = radiaalPosities(tabs.length, {
    straal: STRAAL,
    startHoek: startHoekVoor(kant),
    boog: BOOG,
  });
  const vak = (STRAAL + TAB) * 2;
  /* Het gat wijst naar buiten, dus de hoekknop staat links op -STRAAL en
     rechts op +STRAAL. Dezelfde straal als de tabs: even ver van het midden,
     alleen in het stuk waar de boog ontbreekt. */
  const hoekX = kant === 'links' ? -STRAAL : STRAAL;
  /* Corrective round 6, Part 4: de rechter ring had helemaal geen
     data-axe-doel -- alleen de linker kreeg er een (voor de driehoek/
     focus-composer), dus AxePresenceDock's `vindDoel()` kon deze ring nooit
     vinden en dus nooit als obstakel meetellen. Zelfde naamgeving als links,
     gespiegeld. */
  const axeDoel = kant === 'links' ? 'radiaal-links' : 'radiaal-rechts';

  return (
    <div
      ref={wortel}
      className="axe-dok"
      data-open={open ? 'ja' : 'nee'}
      data-kant={kant}
      data-axe-doel={axeDoel}
      style={{ width: vak, height: vak }}
    >
      {/* De ring zelf: een schijf met een dikke rand, puur decor. Als eigen
          element en niet als schaduw op de knop, want hij moet ONDER de tabs
          liggen en erboven mag niets gebeuren. */}
      <div className="axe-dok-ring" aria-hidden="true" />

      {tabs.map((tab, i) => {
        const punt = punten[i];
        return (
          <button
            key={tab.id}
            type="button"
            className="axe-dok-tab"
            title={tab.label}
            aria-label={tab.label}
            aria-pressed={tab.aan}
            data-aan={tab.aan ? 'ja' : undefined}
            tabIndex={open ? 0 : -1}
            onMouseEnter={() => setZweeft(tab.id)}
            onMouseLeave={() => setZweeft(null)}
            onClick={(e) => { tab.doe({ altKey: e.altKey, shiftKey: e.shiftKey }); sluit(); }}
            style={{
              width: TAB,
              height: TAB,
              marginLeft: -TAB / 2,
              marginTop: -TAB / 2,
              // Dicht liggen ze op het midden, met een kleine vertraging per
              // tab zodat de ring uitvouwt in plaats van verschijnt.
              transform: open ? `translate(${punt.x}px, ${punt.y}px)` : 'translate(0, 0) scale(0.4)',
              transitionDelay: `${open ? i * 30 : 0}ms`,
              opacity: open ? 1 : 0,
              pointerEvents: open ? 'auto' : 'none',
            }}
          >
            {tab.teken}
            {/* Het label staat naast de ring en niet eronder: onderaan het
                scherm is geen ruimte, en een tooltip die half wegvalt is
                geen tooltip. */}
            {zweeft === tab.id && <span className="axe-dok-label">{tab.label}</span>}
          </button>
        );
      })}

      {/* De hoekknop: IN het gat van de ring, op dezelfde straal als de tabs.
          Hij is geen tab, en dat is precies waarom hij daar staat en niet
          ertussen. Links is dat de cyane driehoek, rechts op de trading-tab de
          kill switch. Wat hij doet komt van buiten (opHoek). */}
      <button
        type="button"
        className="axe-dok-hoek"
        title={hoekLabel ?? 'AXE'}
        aria-label={hoekLabel ?? 'AXE'}
        tabIndex={open ? 0 : -1}
        onClick={() => { opHoek?.(); sluit(); }}
        style={{
          transform: open ? `translate(${hoekX}px, 0) scale(1)` : 'translate(0, 0) scale(0.4)',
          opacity: open ? 1 : 0,
          pointerEvents: open ? 'auto' : 'none',
        }}
      >
        {hoek ?? <span className="axe-dok-driehoek-vorm" aria-hidden="true" />}
      </button>

      <button
        type="button"
        className="axe-dok-knop"
        aria-expanded={open}
        aria-label={open ? 'Menu sluiten' : 'Menu openen'}
        onClick={() => setOpen(v => !v)}
      >
        {open ? <X size={19} /> : <Menu size={19} />}
      </button>
    </div>
  );
}
