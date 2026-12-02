import { useEffect, useState, Suspense } from 'react';
import { ChevronDown, Triangle } from 'lucide-react';
import { useHeeftPlaat } from '@/presentation/components/axe-core/sceneBackdrop';
import { AxeAtmosphere } from '@/presentation/components/layout/AxeAtmosphere';
import { MobileGlass, LookToggle } from '@/presentation/components/layout/MobileGlass';
import { AxeShellChrome } from '@/presentation/components/layout/AxeShellChrome';
import { PlaatViewSwitch } from '@/presentation/components/layout/PlaatViewSwitch';
import { PlaatSlotHosts, SLOT_ID } from '@/presentation/components/layout/PlaatSlots';
import { useLadeSloten } from '@/presentation/components/layout/ladeSloten';
import { PlaatChat } from '@/presentation/components/layout/PlaatChat';
import { TaskCompletionToasts } from '@/presentation/components/layout/TaskCompletionToasts';
import { RadiaalDok } from '@/presentation/components/layout/RadiaalDok';
import { useOpenPagina } from '@/presentation/hooks/useOpenPagina';
import { useCompacteStandPerPagina } from '@/presentation/components/layout/useDashModus';
import { useNotchBijMinimaliseren } from '@/presentation/hooks/useNotchBijMinimaliseren';
import { usePetBijStart } from '@/presentation/hooks/usePetBijStart';
import { useGoedkeurSneltoets } from '@/presentation/hooks/useGoedkeurSneltoets';
import { Outlet, useLocation, useNavigate } from 'react-router';
import { TopNav } from '@/presentation/components/layout/TopNav';
import { Sidebar } from '@/presentation/components/layout/Sidebar';
import { RightPanel } from '@/presentation/components/layout/RightPanel';
import { BottomBar } from '@/presentation/components/layout/BottomBar';
import { isAndroidShellRuntime } from '@/infrastructure/config/apiUrl';
import { useIsMobile } from '@/presentation/hooks/use-mobile';
import { useIsTablet } from '@/presentation/hooks/use-tablet';
import { isIngebed, schilZonderChroom } from '@/presentation/components/layout/zweef/ingebed';
import { BottomNav } from '@/presentation/components/layout/BottomNav';
import { MobileNav } from '@/presentation/components/layout/MobileNav';
import { MobileFab } from '@/presentation/components/layout/MobileFab';
import { MobileComposer } from '@/presentation/components/layout/MobileComposer';
import { GlobalCommandPalette } from '@/presentation/components/layout/GlobalCommandPalette';
import { ErrorBoundary } from '@/presentation/components/shared/ErrorBoundary';
import { describeFailure } from '@/domain/globalFailure';
import { magHerstelHerladen, meldGoedeLading } from '@/domain/staleBuildRecovery';
import { useKeyboardInset } from '@/presentation/hooks/useKeyboardInset';
import { SplitWorkspace } from '@/presentation/components/layout/SplitWorkspace';
import { AxeAlgoFloatingChat } from '@/presentation/components/global/AxeAlgoFloatingChat';
import { useCoreViewStore } from '@/presentation/store/coreViewStore';
import { ZweefLaag } from '@/presentation/components/layout/zweef/ZweefLaag';
import { ZwevendeTelefoon } from '@/presentation/components/devices/ZwevendeTelefoon';
import { AxePresenceDock } from '@/presentation/components/layout/AxePresenceDock';
import { QuickNoteDock } from '@/presentation/components/layout/QuickNoteDock';
import { openPersonalComputerUse } from '@/infrastructure/gateways/windowManagerService';
import { GoedkeuringBlok } from '@/presentation/components/shared/GoedkeuringBlok';
import { PhoneAppBar, PhoneBel } from '@/presentation/components/layout/PhoneChrome';
import { MobieleTabSchil } from '@/presentation/components/layout/MobieleTabSchil';
import { isLockPad, phoneZonderComposer } from '@/domain/phone/phoneChrome';
import { phoneHeeftAppBar } from '@/domain/phone/phoneMenu';
import { useManagersDeskStore } from '@/presentation/store/managersDeskStore';
import { isManagersTabPad } from '@/domain/agents/managersComposerDoel';
import { FocusPil } from '@/presentation/components/layout/FocusPil';

/** Contained page-crash fallback: keeps the nav/sidebars usable so a single
 *  bad page (e.g. Maps without a Google key) no longer forces a full reload. */
/** Wat er staat terwijl een pagina binnenkomt. Bewust bijna niets: een
 *  spinner die 80 ms zichtbaar is, is onrustiger dan een lege plaat. */
function PageLoading() {
  return <div className="flex-1" aria-busy="true" />;
}

/**
 * @param fout de melding die de ErrorBoundary opving.
 *
 * Die stond hier eerst niet. Het scherm zei "This page crashed" en verder
 * niets, terwijl de melding gewoon beschikbaar was — en AXE Core schrijft geen
 * clientfouten weg en heeft geen devtools in de release-build, dus er was
 * nergens anders om te kijken. Nu staat hij er, met de pagina erbij en een knop
 * om hem te kopiëren: dan is een crash iets om op te lossen in plaats van iets
 * om over te vertellen.
 */
function PageError({ fout }: { fout: string }) {
  const navigate = useNavigate();
  const location = useLocation();
  const { kind, message } = describeFailure(fout);
  const verouderd = kind === 'verouderd';
  const regel = `${location.pathname} — ${fout}`;

  // Bij een verwisselde build is herladen niet één van de opties maar de
  // enige; opnieuw proberen levert exact dezelfde fout. Eén poging per sessie,
  // want een ongeremde versie knippert eindeloos zonder ooit iets te tonen.
  useEffect(() => {
    if (verouderd && magHerstelHerladen(globalThis.sessionStorage)) window.location.reload();
  }, [verouderd]);

  return (
    <div className="flex-1 flex items-center justify-center p-8">
      <div className="text-center max-w-lg">
        <div className="text-3xl mb-3" style={{ color: 'var(--accent-cyan)' }}>◆</div>
        <h2 className="text-lg font-semibold mb-2" style={{ color: 'var(--text-primary)' }}>
          {verouderd ? 'AXE is bijgewerkt' : 'This page crashed'}
        </h2>
        <p className="text-sm mb-3" style={{ color: 'var(--text-secondary)' }}>
          {verouderd
            ? message
            : 'The rest of AXE keeps working — switch to another tab or go back to Home.'}
        </p>
        <pre
          className="text-[11px] text-left mb-3 max-h-40 overflow-auto rounded-lg px-3 py-2 whitespace-pre-wrap"
          style={{ color: 'rgba(248,113,113,0.9)', border: '1px solid rgba(248,113,113,0.2)', background: 'rgba(255,255,255,0.04)' }}
        >
          {regel}
        </pre>
        <button
          onClick={() => { void navigator.clipboard?.writeText(regel); }}
          className="mb-4 text-[11px] underline"
          style={{ color: 'var(--text-secondary)' }}
        >
          kopieer foutmelding
        </button>
        <div />
        <button
          onClick={() => { if (verouderd) window.location.reload(); else navigate('/'); }}
          className="px-4 py-2 rounded-lg text-sm font-medium"
          style={{ backgroundColor: 'var(--bg-active)', border: '1px solid var(--border-active)', color: 'var(--accent-cyan)' }}
        >
          {verouderd ? 'Herlaad AXE' : 'Go to Home'}
        </button>
      </div>
    </div>
  );
}

export function AppShell() {
  /* Hier stond `openZwevend('axe')` bij het laden van de schil: de notch kwam
     dus altijd op, bovenop een app die je net geopend had. Luka op 5 nov wil
     twee wegen en geen derde — zelf openklikken in het radiale dok, of hij
     komt als AXE Core geminimaliseerd wordt. Die tweede zit hierin. */
  useNotchBijMinimaliseren();
  /* Anders dan de notch komt de pet niet vanzelf op — alleen terug als hij
     aan stond toen de app sloot (vlag in domain/overlay/petVenster). */
  usePetBijStart();
  /* ⌃⌥Y vanuit elke app: de goedkeuringen openen in de notch. De listener
     zit hier omdat het hoofdvenster altijd leeft (sluiten = verbergen). */
  useGoedkeurSneltoets();

  const openPagina = useOpenPagina();
  const location = useLocation();
  useCompacteStandPerPagina(location.pathname);

  /**
   * De chatplaat hoort bij Home, niet bij elke tab.
   *
   * Gemeten in een venster van 1000px: topbalk 66, PAGINA 288, chatplaat 424,
   * composer 100, onderbalk 76. De chat was dus groter dan de pagina zelf --
   * elke tab kreeg 29 procent van het scherm en propte zijn inhoud daarin,
   * terwijl het eronder leeg oogde. Dat is de "vier dingen in tien procent van
   * de pagina" die hier al vijf keer gemeld is.
   *
   * Home is de plek waar de chat het onderwerp is; daar blijft hij open. Op
   * elke andere tab begint hij dicht en is hij één klik weg. Terrain en Neural
   * deden dit al voor zichzelf -- dit trekt de rest gelijk in plaats van het
   * per pagina opnieuw te regelen.
   *
   * Bewust bij navigatie en niet één keer bij het opstarten: ga je van een tab
   * naar Home en terug, dan hoort het weer te kloppen.
   */
  const setChatDicht = useCoreViewStore(s => s.setChatDicht);
  const setChatUserSet = useCoreViewStore(s => s.setChatUserSet);
  useEffect(() => {
    setChatDicht(location.pathname !== '/');
    // Elke navigatie begint schoon: op de telefoon is de home dan weer clean
    // (chat dicht, sphere + cijfers), tot je 'm daar zelf weer opent. De chat
    // leidt zijn zichtbare stand hiervan af — zie useChatCollapsed.
    setChatUserSet(false);
  }, [location.pathname, setChatDicht, setChatUserSet]);

  // Een pagina die opkomt bewijst dat de brokken kloppen. De herstelpoging mag
  // dan weer op scherp: zonder dit is de eerste update van een sessie de enige
  // die zichzelf oplost, en zit je bij de tweede weer met de hand te herladen.
  useEffect(() => { meldGoedeLading(globalThis.sessionStorage); }, [location.pathname]);
  const opSlot = isLockPad(location.pathname);
  useEffect(() => {
    if (opSlot) document.documentElement.dataset.axeLockPad = 'ja';
    else delete document.documentElement.dataset.axeLockPad;
    return () => { delete document.documentElement.dataset.axeLockPad; };
  }, [opSlot]);
  const opPlaat = useHeeftPlaat();
  // The Android shell draws its own top bar, tab bar and composer natively, so
  // the web chrome would be a second copy of all three stacked on a 384px-wide
  // screen. Treat "inside the shell" exactly like the /mobile surface: hide
  // TopNav, Sidebar, RightPanel, BottomBar and BottomNav, and let the page
  // itself have the whole viewport.
  const isMobile = useIsMobile();
  // Op een telefoon is ELKE route een command-surface: de desktop-chrome
  // (TopNav, Sidebar, RightPanel, PlaatChat, plaat-slots) gaat weg en de pagina
  // krijgt het hele scherm, met de lade als navigatie. Zo is er nergens een
  // desktop-balk of -composer in het klein, en ziet de telefoon eruit zoals de
  // Android-shell (waar isAndroidShellRuntime dit hoe dan ook aanzet). `/mobile`
  // en `/lock` blijven het ook op een breed scherm, voor preview/dev.
  // Samsung's eigen voorwaarde blijft leidend: op een telefoon is ELKE route
  // een command-surface. schilZonderChroom() komt er met OR bij, niet in de
  // plaats van — die helper kent `isMobile` niet, en alleen hem nemen zou een
  // echte telefoon weer desktop-chroom geven. Wat hij wél toevoegt is de
  // ingebedde stand: in het iframe van de zwevende telefoon vreet desktop-
  // chroom 80% van 393px, en daar had deze tak nog geen antwoord op.
  const mobileCommandSurface =
    isMobile || isAndroidShellRuntime()
    || location.pathname === '/mobile' || opSlot
    || schilZonderChroom(location.pathname, {
      android: isAndroidShellRuntime(),
      ingebed: isIngebed(),
    });
  // De hamburger is de enige telefoon-navigatie. PhoneVoet blijft in de
  // module voor de wiring-test, maar de onderbalk wordt niet meer getoond.
  const mobileNav = mobileCommandSurface;
  /**
   * iPad: wél de laden, verder de volle schil.
   *
   * `use-mobile.ts` stuurt de iPad met opzet naar het desktop-pad -- dat staat
   * er met zoveel woorden bij -- en dat blijft zo: `isMobile` aanzetten voor de
   * iPad zou hem door het hele telefoonpad sturen (composer, bottom-nav,
   * plaatgeometrie), en dat is niet wat er gevraagd is.
   *
   * Gevraagd is dit: de geheugenkolommen links en rechts gaan de uitschuiflade
   * in, zodat Neural en Terrain het hele beeld krijgen. Daar is `useIsTablet`
   * voor: géén Tauri (dubbel afgeschermd -- `__TAURI_INTERNALS__` én
   * `pointer: fine` op macOS) en ≥768px met een grove aanwijzer.
   *
   * Eén vlag voor twee dingen die ALTIJD samen moeten omklappen: wie de
   * slot-hosts neerzet. `PlaatSlotHosts` en `useLadeSloten` vechten anders om
   * dezelfde id's (`#axe-slot-links`/`-rechts`), en `ladeSloten.ts` slaat bij
   * botsing alleen maar over -- dan krijg je stil geen lade.
   */
  const isTablet = useIsTablet();
  const ladeOppervlak = mobileCommandSurface || isTablet;
  // De telefoon-home is de échte Tauri-glasplaat: een paneel dat op de
  // achtergrond zweeft met een kleine kier eromheen (zie de "AXE Glass Plate"-
  // mockup). Dat is de schil zelf — vaste inset, ronde hoeken, een randje en een
  // subtiele glasvulling, met overflow:hidden zodat de sphere en de composer
  // netjes ín de plaat vallen. De zwevende knoppen (wereldschakelaar, licht/
  // donker, FAB) blijven eroverheen zweven. Alleen op de home, zodat de andere
  // tabs (nog) ongemoeid blijven.
  // Alleen de 3D-kaart vult nog het hele scherm. De browser ligt in de randloze
  // tab-schil (zelfde composer), zonder zwevende plaat eromheen.
  // NorthSea is a phone app (composer + balk), not a full-bleed map.
  const volScherm = false;
  // Alleen de telefoon-Home blijft de zwevende glasplaat (zoals vóór 31eaa88e).
  // Elke andere tab is randloos, van safe-area tot safe-area — geen kader.
  const telefoonHome = mobileNav && !opSlot && location.pathname === '/mobile';
  const opPlaatMobiel = telefoonHome;
  const mobielTab = mobileNav && !opSlot && !telefoonHome && !volScherm;
  // On an installed iOS PWA the keyboard overlays the fixed 100dvh layout,
  // hiding the composer + bottom nav. Pad the shell by the measured keyboard
  // height so the bottom chrome rises above it while typing.
  const keyboardInset = useKeyboardInset();
  // Telefoon: de zijsloten van een tab wonen in de laden, niet naast de plaat
  // (ladeSloten.ts). Op de desktop zet PlaatSlotHosts ze neer; die twee sluiten
  // elkaar uit via mobileCommandSurface.
  useLadeSloten(ladeOppervlak && !opSlot);
  // Telefoon-Home met Neural, Terrain of Architecture: de wereld vult de hele
  // plaat (slot 'wereld'), en het midden laat aanraking door naar die wereld --
  // alleen de wereldknoppen en de composer vangen nog tikken (MobileSystem).
  const coreView = useCoreViewStore(s => s.coreView);
  const mobielWereld = telefoonHome && coreView !== 'axe';

  // One phone composer belongs to the shell, just like Tauri. Mobile Home
  // already renders that same component inside MobileSystem, so every other
  // tab gets it here exactly once.
  const toonMobieleTabComposer = mobielTab && !phoneZonderComposer(location.pathname);
  /* De Managers-desk heeft zijn eigen composer (ManagerChat). Blijft PlaatChat
     hangen, dan zit hij onder een 100dvh-hoge kamer en wint: Luka ziet alleen
     AXE Core, en elke send gaat naar wingman. Verberg de schil-composer (en
     de Core-chatwolk die eraan dockt) op de Managers-tab, meteen vanaf het
     pad zodat hij niet flitst voordat de desk-store bij is. */
  const managersDeskActief = useManagersDeskStore((s) => s.deskActief)
    || isManagersTabPad(location.pathname);
  /* Smal als dock (Luka, 2 okt). Blijft staan als je van tab wisselt: smal is
     een keuze voor rust, en spraak en bestanden zitten er nog gewoon in. Tot
     2 okt klapte hij helemaal weg en kwam hij op elke nieuwe tab terug. */
  const [mobieleDock, setMobieleDock] = useState(false);
  useEffect(() => {
    if (location.pathname === '/browser') setMobieleDock(true);
  }, [location.pathname]);

  // Fixed to the dynamic viewport height (not min-h) so the shell never grows
  // past the visible area and pushes the BottomNav below the fold — the reason
  // the nav "fell away" in the installed PWA. Pages scroll inside the flex-1
  // content area, not the shell.
  return (
    <>
      {/* De galaxy en de gloed, achter de plaat. De backdrop-filter van de
          schil vervaagt ze tot glas. */}
      <AxeAtmosphere />
      {/* De geschilderde plaat (wallpaper + licht/donker-sluier) voor elke
          telefoon/web-weergave — op de macOS-desktop doet het native glas dit,
          dus daar rendert MobileGlass niets. Achter de hele schil, op elke tab,
          zodat het niet zwart is zoals de Tauri-app op de Mac ook nooit zwart is. */}
      <MobileGlass />
      {/* De rails aan de rand en de hoogtes die de rest eraan ophangt.
          Doet niets zonder data-look. */}
      <AxeShellChrome />
      {/* Zichtbare terugkoppeling in de app zelf zodra een achtergrondtaak
          klaar is -- zie TaskCompletionToasts.tsx voor waarom dit ernaast
          bestaat en niet in plaats van de al bestaande Mission
          Timeline/Active Tasks. Op elke tab, ook mobiel: dit is precies het
          moment dat je niet wil missen omdat het paneel toevallig dicht was. */}
      <TaskCompletionToasts />
      {/* De wereldschakelaar hoort op Home, niet op Obsidian: die tab is de
          kluis als dashboard, geen radar. Desktop-Home blijft ongewijzigd. */}
      {!mobileCommandSurface && opPlaat && !volScherm && location.pathname !== '/obsidian' && <PlaatViewSwitch />}

      {/* Bel + licht/donker rechtsboven op de telefoon. BUITEN de schil, want de
          schil krijgt in de lichte stand een backdrop-filter (frosted glas) en
          dat maakt een vast-gepositioneerd kind t.o.v. de schil i.p.v. het scherm
          — dan verschuift de knop mee met de plaat. Hierbuiten blijft hij vast
          aan de schermhoek. Desktop-Home houdt PlaatViewSwitch voor Awareness. */}
      {mobileNav && !opSlot && !phoneHeeftAppBar(location.pathname) && (
        <div
          className="axe-mobile-look-toggle fixed z-[70] flex items-center gap-1.5"
          style={{
            // Home / embeds: 10px binnen de plaatrand. App-balk tabs dragen bel+look zelf.
            top: opPlaatMobiel
              ? 'calc(var(--axe-sat) + var(--axe-plaat-boven, 2px) + 10px)'
              : 'calc(var(--axe-sat) + 10px)',
            right: opPlaatMobiel ? 18 : 12,
          }}
        >
          <PhoneBel />
          <LookToggle />
        </div>
      )}

    <div
      className={`axe-shell h-[100dvh] flex flex-col bg-black overflow-hidden${opPlaatMobiel ? ' axe-plaat-mobiel' : ''}${mobielTab ? ' axe-mobiel-randloos' : ''}${volScherm ? ' axe-mobiel-desk' : ''}${opSlot ? ' axe-lock-pad' : ''}`}
      data-axe-plaat={opPlaatMobiel ? 'ja' : undefined}
      data-axe-randloos={mobielTab ? 'ja' : undefined}
      /* 18 nov, UI-ronde: na "Meer" stond de hele schil 388px opzij
         (scrollLeft op een overflow-hidden doos; de browser scrolt die toch
         als iets erbuiten de focus krijgt). De schil scrolt nooit zelf. */
      onScroll={(e) => {
        const el = e.currentTarget;
        if (el.scrollLeft || el.scrollTop) { el.scrollLeft = 0; el.scrollTop = 0; }
      }}
      style={
        opPlaatMobiel
          ? {
              // De glasplaat: vast paneel met een kier eromheen. Boven onder de
              // statusbalk, onder boven de systeembalk, links/rechts een smalle
              // marge — zo zweeft hij op de achtergrond zoals in de Tauri-app.
              position: 'fixed',
              // --axe-plaat-boven: 2px, op de lichte telefoon 8px (axe-look.css).
              top: 'calc(var(--axe-sat) + var(--axe-plaat-boven, 2px))',
              left: 12,
              right: 12,
              // De plaat loopt door tot vlak boven de home-indicator. Die
              // streep staat 8-13pt boven de schermrand, midden in de 34pt
              // safe-area; 34 - 12 = 22pt laat 9pt lucht tot de streep.
              // Zonder home-indicator (inset 0, ook de zwevende telefoon in
              // Tauri) blijft het de 14px van voorheen. Werkt alleen omdat
              // index.html de statusbalk op `black` zet -- met
              // black-translucent tekent iOS 26 de onderste 62pt niet.
              bottom: 'max(14px, calc(var(--axe-sab) - 12px))',
              // Geen vaste hoogte: top en bottom bepalen hem, de composer
              // volgt via flex.
              height: 'auto',
              zIndex: 1,
              borderRadius: 28,
              // Diepe slagschaduw (zweeft) + een lichte binnenrand bovenaan, zodat
              // de plaat een glasachtige lichtvang aan de bovenkant krijgt.
              boxShadow: '0 24px 64px rgba(0,0,0,0.45), inset 0 1px 0 rgba(255,255,255,0.10), inset 0 0 0 1px rgba(255,255,255,0.02)',
              // Content van de plaatrand af: de composer en de sphere raken zo
              // de ronde hoeken niet. Onder bewust krap gehouden: zo staat de hele
              // composer + chips lager en wint de sphere ruimte bovenin.
              paddingLeft: 12,
              paddingRight: 12,
              paddingTop: 10,
              paddingBottom: keyboardInset || 10,
              transition: 'padding-bottom 0.18s ease-out',
            }
          : mobielTab
            ? {
                position: 'fixed',
                inset: 0,
                height: '100dvh',
                zIndex: 1,
                borderRadius: 0,
                boxShadow: 'none',
                paddingLeft: 0,
                paddingRight: 0,
                paddingTop: 0,
                paddingBottom: keyboardInset || 0,
                background: 'transparent',
                transition: 'padding-bottom 0.18s ease-out',
              }
          : { background: 'var(--bg-base)', paddingBottom: keyboardInset || undefined, transition: 'padding-bottom 0.18s ease-out' }
      }
    >
      {/* De sloten: lege plekken die de schil vrijhoudt voor wat de huidige tab
          nodig heeft. Een pagina levert er inhoud aan (PlaatPanel / PlaatDock)
          en bepaalt zelf niets over de plaatsing.

          BINNEN de schil, en dat is geen detail. De schil heeft een
          backdrop-filter en dus een eigen stapelcontext. Stonden de sloten
          ernaast, dan werd hun z-index vergeleken met die van de schil als
          geheel -- niet met de rails erin. Een rail op 40 verloor het dan van
          een slot op 30, en de standaardwidgets verdwenen achter de panelen van
          de tab. Binnen dezelfde context doen die getallen weer wat ze zeggen. */}
      {/* De wereld van de telefoon-Home, over de hele plaat en áchter alles
          wat erna komt: eerste kind, z-index 0, de ronding van de plaat. */}
      {telefoonHome && (
        <div
          id={SLOT_ID.wereld}
          className="axe-mobiel-wereld"
          style={{ position: 'absolute', inset: 0, zIndex: 0, borderRadius: 'inherit', overflow: 'hidden' }}
        />
      )}
      {!ladeOppervlak && opPlaat && <PlaatSlotHosts />}
      {/* Top Navigation */}
      {!mobileCommandSurface && <TopNav />}

      {/* Main layout area — fills remaining space */}
      <div
        className="flex-1 flex overflow-hidden relative"
        style={{ background: 'var(--bg-base)', pointerEvents: mobielWereld ? 'none' : undefined }}
      >
        {/* Sidebar renders as a zero-width Sheet on phone and as the rail on
            desktop. Keep it mounted on mobile so the left edge swipe/chevron
            can open the real Tools drawer; only the lock screen suppresses it. */}
        {(!mobileCommandSurface || !opSlot) && <Sidebar />}

        {/* Main Content */}
        <main
          className="flex-1 flex flex-col overflow-hidden relative bg-black"
          style={{ background: 'var(--bg-base)' }}
        >
          {/* Per-route boundary: a crash in one page is contained here (and
              resets on navigation via the key) instead of taking down the
              whole app and forcing a reload. */}
          {/* Suspense hoort hier en niet per route: de pagina's worden lui
              geladen (zie App.tsx), en zonder vangnet valt de hele boom om
              tijdens het ophalen. Eén plek, want elke route komt hier langs. */}
          {/* Elke tab zet zelf `.axe-tabruimte` / `TabRuimte`: dezelfde marges
              als de Browser-plaat. De band (`.axe-bandbreed`) is alleen voor
              composer, chatplaat, nav en de Browser-startpagina. Home en de
              mobiele Home blijven volle breedte — die horen niet in de plaat. */}
          <ErrorBoundary key={location.pathname} fallback={(fout) => <PageError fout={fout} />}>
            <Suspense fallback={<PageLoading />}>
              {/* Op de telefoon zweeft de hamburger van de lade linksboven. De
                  mobiele home en het lock screen houden daar zelf rekening mee;
                  de overige pagina's krijgen hier bovenruimte zodat de knop hun
                  kop (titel/Refresh) niet afdekt. */}
              <div className="flex-1 min-h-0 flex flex-col">
                {mobileNav && !opSlot && phoneHeeftAppBar(location.pathname) && <PhoneAppBar />}
                {mobielTab ? (
                  <MobieleTabSchil>
                    <Outlet />
                  </MobieleTabSchil>
                ) : (
                  <Outlet />
                )}
              </div>
            </Suspense>
          </ErrorBoundary>
        </main>

        {/* Same contract on the right: on phone this is the Status Sheet,
            opened by the right edge swipe/chevron; desktop keeps its rail. */}
        {(!mobileCommandSurface || !opSlot) && <RightPanel />}
      </div>

      {/* Mobile tabs use the exact same AXE composer as Mobile Home. Outside
          Home the arrow turns it into the dock: an island with files, camera,
          voice and the keyboard. Sending stays on the current tab, like Tauri. */}
      {toonMobieleTabComposer && (
        <div
          className="axe-mobile-tab-composer relative z-[55] mt-auto w-full flex-none"
          style={{
            marginBottom: 0,
            paddingBottom: keyboardInset ? 0 : 'env(safe-area-inset-bottom, 0px)',
          }}
        >
          {/* De goedkeuringsvraag staat BUITEN de dock-tak van de composer: als
              AXE op toestemming wacht is dat belangrijker dan of je de composer
              net smal gemaakt hebt. Op de telefoon-home zit hij in MobileChat;
              `toonMobieleTabComposer` sluit /mobile uit, dus hij staat nooit
              dubbel. Tot 2 okt 2026 stond hij op de telefoon helemaal nergens. */}
          <GoedkeuringBlok />
          <div className="relative">
            {!mobieleDock && (
              <button
                type="button"
                onClick={() => setMobieleDock(true)}
                aria-label="Composer smal maken"
                title="Smal maken"
                /* Op de bovenRAND, niet erin. Op `top-1 right-1` lag deze knop
                   van 28px over de schuifknop rechtsboven in de composer -- 20
                   bij 22 pixels overlap, want `.axe-kop-rechts` staat op
                   space-between en die knop is dus altijd het meest rechtse
                   ding. Alleen omhoog was niet genoeg -- gemeten bleef er 4px
                   overlap, want die knop begint 10px onder de rand. Dus ook
                   naar het MIDDEN: de kop heeft een linker- en een
                   rechtergroep en daartussen is niets, dus daar kan hij nooit
                   botsen. -14px is de helft van 28, dus hij hangt precies
                   midden op de rand. Niets knipt hem af: de omhullende div en
                   `.axe-mobile-tab-composer` hebben geen overflow.
                   Gecentreerd met inset-x-0 + mx-auto, NIET met
                   -translate-x-1/2 (2 okt): Tailwind 3 zet die in `transform`,
                   en de :active-indruk (scale) overschreef hem. Bij elke druk
                   sprong de knop 14px naar rechts, onder je vinger vandaan --
                   tik op de linkerhelft en iOS vond er de composer onder. */
                className="axe-mobile-composer-collapse absolute inset-x-0 mx-auto -top-[14px] z-[6] flex size-7 items-center justify-center rounded-full"
              >
                <ChevronDown size={14} />
              </button>
            )}
            <MobileComposer navigateAfterSend={false} dock={mobieleDock} opDock={setMobieleDock} />
          </div>
        </div>
      )}

      {/* De chat met AXE: de plaat en de composer, op ELKE pagina.
          Dit stond in Home en bestond dus alleen daar; op elke andere tab viel
          je terug op de app-brede onderbalk. Nu hoort het bij de schil, en is
          elke pagina Home met de dingen van die tab erbij. */}
      {/* De volledige composer (met alles erop) hoort óók op de telefoon-home,
          net als in de Tauri-app — niet mijn afgeslankte mobiele composer. */}
      {!mobileCommandSurface && opPlaat && !volScherm && !managersDeskActief && <PlaatChat />}
      {/* The chat between Luka and AXE lives in AxePresenceDock's invisible
          cloud right of the composer (23 sep 2026) -- not in a per-tab card. */}
      {/* Luka, 21 sep 2026: on every page including Home now -- the idle particle
          anchors to the bottom nav's own AXE label (see AxePresenceDock.tsx), which
          Home already has, and Home's own big Core Sphere is a separate element
          entirely, so the two never compete. */}
      {!mobileCommandSurface && opPlaat && !managersDeskActief && <AxePresenceDock />}

      {/* Het radiaal menu linksonder. Naast de chat en niet erin: het zijn
          sprongen naar ergens anders, en die horen niet tussen de knoppen
          waarmee je iets tégen AXE zegt.

          De driehoek klapt de chat open en zet de cursor in het veld -- de
          snelste weg naar "ik wil iets vragen" vanaf welke tab dan ook. Dat
          zit hier en niet in RadiaalDok, zodat hij ergens anders op aan te
          sluiten is zonder dat bestand te wijzigen. */}
      {/* Ook rechts, op ELKE tab.
        *
        * Hij hing alleen op de trading-desk, in TradingRail. Een dok die op één
        * tab bestaat is geen dok maar een knop van die pagina -- en je kwam hem
        * pas tegen als je daar toevallig was. Nu staat hij overal, net als de
        * linker.
        *
        * De tabs en de hoekknop zijn nog de standaard; klopt dat ergens niet
        * (de code-editor bijvoorbeeld), dan krijgt die tab later zijn eigen
        * inhoud mee -- de component neemt ze al als prop. */}
      {!mobileCommandSurface && opPlaat && (
        <RadiaalDok
          kant="rechts"
          hoek={<Triangle size={28} fill="none" strokeWidth={1.7} style={{ color: 'var(--accent-cyan)' }} />}
          hoekLabel="Trading — open in separate window"
          /* Was `void openPageOnMonitor(...)`: buiten Tauri gooide dat en
             gebeurde er niets, ook op de iPad waar dit dok wél staat. */
          opHoek={() => openPagina('trading')}
        />
      )}

      {/* De telefoon blijft een vrije tool. AXE zelf is geen losse grote
          zweefbol meer: de compacte presence hierboven is shell-owned. Home
          behoudt zijn eigen grote Core Sphere in Home.tsx. */}
      {!mobileCommandSurface && opPlaat && (
        <ZweefLaag>
          <ZwevendeTelefoon />
        </ZweefLaag>
      )}

      {!mobileCommandSurface && opPlaat && <QuickNoteDock />}

      {!mobileCommandSurface && opPlaat && (
        <RadiaalDok
          opHoek={() => { void openPersonalComputerUse(); }}
          hoekLabel="Personal Computer Use"
        />
      )}

      {/* De oude onderbalk alleen nog zonder plaat. Met plaat levert PlaatChat
          de composer, en twee invoerbalken onder elkaar is voor niemand te
          raden. */}
      {!mobileCommandSurface && !opPlaat && <BottomBar />}

      {/* Navigatie. Desktop houdt BottomNav. Op de telefoon is de hamburger
          de enige navigatie — geen Home/Trading/AXE/Memory/More-balk. */}
      {!mobileNav && keyboardInset === 0 && <BottomNav />}
      {mobileNav && !opSlot && <MobileNav />}
      {/* Slimme hoekknop (mobiel): snelacties binnen duim-bereik, de mobiel-eigen
          vervanging van de radiale hoekmenu's van de desktop. Op de glasplaat-
          home weg: de composer heeft z'n eigen knoppen en de FAB botste ertegen —
          de Tauri-home heeft daar ook geen zwevende hoekknop. */}
      {mobileNav && !opPlaatMobiel && !mobielTab && !volScherm && !opSlot && <MobileFab />}
      {/* De drie kerncijfers stonden hier los boven de composer; Luka wil ze
          weg — de composer (met kop + tip-chips) is nu de basis onder de sphere,
          zoals de echte AXE CORE-home. MobileStatsRow blijft bestaan voor als we
          de cijfers later ergens anders willen tonen. */}

      {/* Command palette — opened via the TopNav search icon or Cmd/Ctrl+K */}
      {!opSlot && <GlobalCommandPalette />}
      {!opSlot && <FocusPil />}
      <SplitWorkspace />

      {/* AXE ALGO's floating chat — survives navigation, same pattern as RightPanel */}
      {!mobileCommandSurface && <AxeAlgoFloatingChat />}
    </div>
    </>
  );
}
