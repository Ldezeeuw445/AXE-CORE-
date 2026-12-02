import { useRef, useEffect, useState, useCallback, lazy, Suspense } from 'react';
import { useNavigate, useSearchParams } from 'react-router';
import gsap from 'gsap';
import {
  ArrowLeft, BookmarkPlus, Home, Zap, MousePointerClick, Menu, Palette
} from 'lucide-react';
import { TopbalkSlot } from '@/presentation/components/layout/TopbalkSlot';
import TabBar from '@/presentation/components/browser/TabBar';
import AddressBar from '@/presentation/components/browser/AddressBar';
import WebView from '@/presentation/components/browser/WebView';
import type { LiveBrowserNav } from '@/presentation/components/browser/LiveBrowserView';
import { BrowserStartPage } from '@/presentation/components/browser/BrowserStartPage';
import { useBrowserSurfaceTheme } from '@/presentation/hooks/useBrowserSurfaceTheme';
import { BrowserUnifiedSidebar } from '@/presentation/components/browser/BrowserUnifiedSidebar';
import AISettingsModal from '@/presentation/components/ai/AISettingsModal';
import { useBrowserStore } from '@/presentation/hooks/useBrowserStore';
import { useAIConfig } from '@/presentation/hooks/useAIConfig';
import { useIsMobile } from '@/presentation/hooks/use-mobile';
import { metGeheugen, openLeerbeurt, sluitLeerbeurt } from '@/application/agents/abonnementLeerlus';
import {
  sendBrowserAIMessage,
  type BrowserAIResponse,
} from '@/application/browser/browserAIService';
import type { BrowserAIProviderId } from '@/domain/browser/browserAIProviders';
import { StandaloneBrowserShell, OpenStandaloneBrowserButton } from '@/presentation/components/browser/StandaloneBrowserShell';

const BrowserAgentPanel = lazy(() =>
  import('@/presentation/components/browser/BrowserAgentPanel').then((m) => ({ default: m.BrowserAgentPanel })),
);

interface BrowserAppProps {
  /** When true, renders in Arc-style glass shell for standalone desktop window. */
  standalone?: boolean;
  /** Lightweight demo — mock AI, hide app chrome links. */
  demo?: boolean;
}

export default function BrowserApp({ standalone = false, demo = false }: BrowserAppProps) {
  const navigate = useNavigate();
  const {
    tabs, activeTab, activeTabId, showAIPanel, aiMessages, quickLinks, isHome,
    bookmarks, history, downloads, activePanel,
    setShowAIPanel, setActivePanel,
    addTab, closeTab, switchTab, navigateTo, sendAIMessage, appendAIMessage,
    addBookmark, removeBookmark, addDownload, clearHistory, clearDownloads,
  } = useBrowserStore();

  const { config, isSettingsOpen, setIsSettingsOpen, updateConfig, clearConfig } = useAIConfig();

  const isMobile = useIsMobile();
  const { theme: surfaceTheme, toggleTheme, isGlass } = useBrowserSurfaceTheme();
  // Measured, not assumed: the dock clamps its drag against the real content
  // height, which differs between the browser, the installed PWA and the
  // Android shell (each has its own chrome above and below).
  const contentRef = useRef<HTMLDivElement>(null);
  const [contentHeight, setContentHeight] = useState(0);
  useEffect(() => {
    const el = contentRef.current;
    if (!el || !isMobile) return;
    const ro = new ResizeObserver(([entry]) => setContentHeight(entry.contentRect.height));
    ro.observe(el);
    return () => ro.disconnect();
  }, [isMobile]);

  /** Mobile only — the rail and its panel slide in together. */
  const [drawerOpen, setDrawerOpen] = useState(false);

  const [showBrowserAgent, setShowBrowserAgent] = useState(false);
  const [agentSeed, setAgentSeed] = useState<string | undefined>(undefined);
  const [loadingProvider, setLoadingProvider] = useState<BrowserAIProviderId | null>(null);
  const [providerFeedback, setProviderFeedback] = useState<
    Partial<Record<BrowserAIProviderId, { status: BrowserAIResponse['status']; message: string }>>
  >({});
  const [isLoading, setIsLoading] = useState(false);
  const [canGoBack, setCanGoBack] = useState(false);
  const [canGoForward, setCanGoForward] = useState(false);
  const [liveForward, setLiveForward] = useState(false);
  const [liveSession, setLiveSession] = useState<string | null>(null);
  const homeRef = useRef(null);
  const mainRef = useRef(null);

  useEffect(() => {
    if (homeRef.current) {
      gsap.from(homeRef.current, { opacity: 0, duration: 0.5, ease: 'power2.out' });
    }
  }, []);

  useEffect(() => {
    if (mainRef.current) {
      gsap.from(mainRef.current, { opacity: 0, x: 20, duration: 0.4, ease: 'power2.out' });
    }
  }, [activeTabId]);

  const isOnHome = !activeTab.url;

  useEffect(() => {
    const timer = setTimeout(() => setIsLoading(false), 300);
    return () => clearTimeout(timer);
  }, [activeTab.url]);

  useEffect(() => {
    setCanGoBack(history.length > 0 || !!activeTab.url);
  }, [history, activeTab.url]);

  useEffect(() => {
    setCanGoForward(!!activeTab.url && liveForward);
  }, [activeTab.url, liveForward]);

  // WebView blocked-sites CTA → open Playwright Browser Agent panel
  useEffect(() => {
    const onOpen = (e: Event) => {
      const detail = (e as CustomEvent<{ url?: string; instruction?: string }>).detail;
      if (detail?.instruction) setAgentSeed(detail.instruction);
      else if (detail?.url) setAgentSeed(`Open ${detail.url} and show me the page.`);
      setShowBrowserAgent(true);
    };
    window.addEventListener('axe-open-browser-agent', onOpen);
    return () => window.removeEventListener('axe-open-browser-agent', onOpen);
  }, []);

  const handleNavigate = useCallback(
    (url: string, title?: string) => {
      setLiveForward(false);
      navigateTo(url, title);
    },
    [navigateTo]
  );

  // TERUG/VOORUIT VAN DE ECHTE PAGINA. Deze knoppen sprongen naar de vorige
  // regel in de app-geschiedenis, die alleen getypte adressen kende: een klik
  // op een zoekresultaat zat er niet in, dus "terug" sloeg pagina's over en
  // "vooruit" deed niets. Staat er een site open, dan vraagt de knop het de
  // browser zelf; de oude sprong blijft alleen als terugval.
  const liveNav = useRef<LiveBrowserNav | null>(null);

  const handleBack = useCallback(async () => {
    if (activeTab.url && liveNav.current) {
      try {
        const moved = await liveNav.current.back();
        if (moved) setLiveForward(true);
        else navigateTo('', 'New Tab');
        return;
      } catch { /* oudere browser-agent zonder /back: de oude sprong */ }
    }
    if (history.length > 1) {
      const prev = history[1];
      navigateTo(prev.url, prev.title);
    }
  }, [activeTab.url, history, navigateTo]);

  const handleForward = useCallback(async () => {
    if (!liveNav.current) return;
    try {
      const moved = await liveNav.current.forward();
      if (!moved) setLiveForward(false);
    } catch {
      setLiveForward(false);
    }
  }, []);

  /* "OPEN X" VAN AXE (2 dec). De chat en [BROWSER_OPEN:] sturen naar
   * /browser?open=<adres>. Hier gaat het adres de actieve tab in, en daarna
   * gaat ?open= weg, zodat terug/vernieuwen hem niet nog eens opent. */
  const [zoekParams, setZoekParams] = useSearchParams();
  const teOpenen = zoekParams.get('open');
  useEffect(() => {
    if (!teOpenen) return;
    // Na de render, niet erin: openen zet state in de store en in de router.
    const t = window.setTimeout(() => {
      handleNavigate(teOpenen);
      setZoekParams(p => { p.delete('open'); return p; }, { replace: true });
    }, 0);
    return () => window.clearTimeout(t);
  }, [teOpenen, handleNavigate, setZoekParams]);

  /** De pagina ging zelf ergens anders heen: adresbalk en geschiedenis mee. */
  const handlePageChange = useCallback((url: string, title: string) => {
    navigateTo(url, title);
  }, [navigateTo]);

  const handleRefresh = useCallback(() => {
    if (activeTab.url && liveNav.current?.reload) {
      void liveNav.current.reload().catch(() => undefined);
      return;
    }
    if (activeTab.url) {
      navigateTo(activeTab.url, activeTab.title);
    }
  }, [activeTab, navigateTo]);

  const handleHome = useCallback(() => {
    navigateTo('', 'New Tab');
  }, [navigateTo]);

  const handleAIProviderSubmit = useCallback(async (provider: BrowserAIProviderId, message: string, mode?: string) => {
    setLoadingProvider(provider);
    setProviderFeedback(prev => ({
      ...prev,
      [provider]: { status: 'running', message: 'Opdracht verstuurd — wachten op de provider…' },
    }));
    appendAIMessage('user', `[${provider}] ${message}`);

    const leer = await openLeerbeurt(message, provider);
    try {
      // Alleen een sleutel meesturen die echt van DeepSeek is. De algemene
      // AI-config is meestal OpenAI; die naar DeepSeek sturen geeft een 401
      // in plaats van de duidelijke melding dat de VPS-sleutel ontbreekt.
      const deepseekKey = provider === 'deepseek' && /deepseek/i.test(config.apiEndpoint)
        ? config.apiKey || undefined
        : undefined;
      const result = await sendBrowserAIMessage(provider, metGeheugen(message, leer), {
        mode,
        apiKey: deepseekKey,
      });
      sluitLeerbeurt(leer, result.status === 'ok' || result.status === 'agent_started', {
        wie: provider,
        opdracht: message,
        uitkomst: result.message,
      });

      appendAIMessage('assistant', result.message);
      setProviderFeedback(prev => ({
        ...prev,
        [provider]: { status: result.status, message: result.message },
      }));

      /* Do NOT open BrowserAgentPanel with the same prompt here.
         Browser Use/Camofox already received this task through their own API.
         Seeding the generic Playwright panel afterwards executed the request a
         second time in a different browser session, while the actual provider
         result remained invisible on the card. The manual Browser Agent button
         still opens that separate tool explicitly. */
    } catch (err) {
      const messageText = err instanceof Error ? err.message : String(err);
      sluitLeerbeurt(leer, false, { wie: provider, opdracht: message, uitkomst: messageText });
      appendAIMessage('assistant', `Error: ${messageText}`);
      setProviderFeedback(prev => ({
        ...prev,
        [provider]: { status: 'error', message: messageText },
      }));
    } finally {
      setLoadingProvider(null);
    }
  }, [appendAIMessage, config.apiKey]);

  const handleAddBookmark = useCallback(() => {
    if (activeTab.url) {
      addBookmark(activeTab.title || activeTab.url, activeTab.url, 'Default');
    }
  }, [activeTab, addBookmark]);

  const toggleAIPanel = useCallback(() => {
    setShowAIPanel(!showAIPanel);
  }, [showAIPanel, setShowAIPanel]);

  const togglePanel = useCallback(
    (panel: 'bookmarks' | 'history' | 'downloads' | 'none') => {
      setActivePanel(activePanel === panel ? 'none' : panel);
    },
    [activePanel, setActivePanel]
  );

  const handleNewTab = useCallback(() => {
    addTab();
  }, [addTab]);

  const handleCloseTab = useCallback(
    (id: string) => {
      closeTab(id);
    },
    [closeTab]
  );

  const handleSwitchTab = useCallback(
    (id: string) => {
      switchTab(id);
    },
    [switchTab]
  );

  const handleAddFavorite = useCallback(() => {
    if (activeTab.url) {
      addBookmark(activeTab.title || activeTab.url, activeTab.url, 'Favorites');
    }
  }, [activeTab, addBookmark]);

  /**
   * The sidebar's bookmark tool is (title?, folder?) -- it has no URL to give,
   * because it means "bookmark the page I am looking at".
   *
   * addBookmark is (title, url, folder). Passing it straight through, which is
   * what this did, silently shifted the arguments by one: the FOLDER landed in
   * the url slot. Ask AXE to bookmark a page into "Favorites" and you got a
   * bookmark whose address was the word Favorites.
   */
  const handleAIBookmark = useCallback(
    (title?: string, folder?: string) => {
      if (!activeTab.url) return;
      addBookmark(title || activeTab.title || activeTab.url, activeTab.url, folder || 'Default');
    },
    [activeTab, addBookmark],
  );

  const browserChrome = (
    <div className={`h-full w-full flex flex-col overflow-hidden relative ${standalone ? '' : 'bg-transparent'}`}>
      {/* Binnen de schil brengt de browser GEEN eigen achtergrond mee.
          Hij legde een dekkend paars verloop over de plaat, waardoor deze ene
          tab er anders uitzag dan alle andere -- en het glas eronder verdween.
          Elke andere pagina ligt gewoon op de plaat; deze nu ook.

          Het losse browservenster (StandaloneBrowserShell) houdt hem wel: daar
          is geen plaat achter, dus daar is het het enige wat er is. */}
      {/* ── De werkbalk ────────────────────────────────────────────────────
       *
       * Binnen de schil bestaat deze balk niet meer. Hij was een tweede
       * kopregel onder de echte: een zwarte strook met border en eigen
       * achtergrond, die een hele rij scherm at en de plaat afdekte.
       *
       * De knoppen zijn niet weg -- ze staan in de balk die er al is, aan de
       * kant waar ze stonden. Links na CORE ACTIVE, rechts vlak voor de klok.
       *
       * Het losse venster (standalone) houdt de balk wél: daar is geen
       * kopbalk van de schil om ze in te hangen. */}
      {standalone ? (
        <div className="flex items-center gap-2 px-3 py-1.5 border-b border-axe-line bg-black/40 backdrop-blur-panel z-20 flex-shrink-0">
        <div className="flex items-center gap-1">
          {isMobile && (
            <button onClick={() => setDrawerOpen(o => !o)}
              className="p-1.5 rounded-lg hover:bg-white/10 transition-colors cursor-pointer"
              title="Menu"
              aria-label="Menu"
            >
              <Menu className="w-4 h-4 text-white/60" />
            </button>
          )}
          {!standalone && !demo && (
          <button onClick={() => navigate('/')}
            className="p-1.5 rounded-lg hover:bg-white/10 transition-colors cursor-pointer"
            title="Exit Browser"
          >
            <ArrowLeft className="w-4 h-4 text-white/60" />
          </button>
          )}
          <button onClick={handleBack} disabled={!canGoBack}
            className="p-1.5 rounded-lg hover:bg-white/10 disabled:opacity-20 transition-colors cursor-pointer"
          >
            <svg className="w-4 h-4 text-white/60" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={2} strokeLinecap="round" strokeLinejoin="round">
              <polyline points="15 18 9 12 15 6" />
            </svg>
          </button>
          {/* Forward is the least-pressed control in a browser and the address
              bar is the most-needed. On a phone the width goes to the latter. */}
          {!isMobile && (
            <button onClick={handleForward} disabled={!canGoForward}
              className="p-1.5 rounded-lg hover:bg-white/10 disabled:opacity-20 transition-colors cursor-pointer"
            >
              <svg className="w-4 h-4 text-white/60" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={2} strokeLinecap="round" strokeLinejoin="round">
                <polyline points="9 18 15 12 9 6" />
              </svg>
            </button>
          )}
          <button onClick={handleRefresh}
            className="p-1.5 rounded-lg hover:bg-white/10 transition-colors cursor-pointer"
          >
            <svg className="w-4 h-4 text-white/60" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={2} strokeLinecap="round" strokeLinejoin="round">
              <polyline points="23 4 23 10 17 10" />
              <polyline points="1 20 1 14 7 14" />
              <path d="M3.51 9a9 9 0 0 1 14.85-3.36L23 10M1 14l4.64 4.36A9 9 0 0 0 20.49 15" />
            </svg>
          </button>
          {!isMobile && (
            <button onClick={handleHome}
              className="p-1.5 rounded-lg hover:bg-white/10 transition-colors cursor-pointer"
            >
              <Home className="w-4 h-4 text-white/60" />
            </button>
          )}
        </div>

          {!isMobile && <div className="flex-1" />}
        <div className={isMobile ? 'flex-1 min-w-0' : ''}>
          <AddressBar url={activeTab.url} onNavigate={handleNavigate} />
        </div>

          {!isMobile && <div className="flex-1" />}
        <div className="flex items-center gap-1">
          {!isMobile && (
            <button onClick={handleAddBookmark}
              className="p-1.5 rounded-lg hover:bg-white/10 transition-colors cursor-pointer"
              title="Bookmark this page"
            >
              <BookmarkPlus className="w-4 h-4 text-white/60" />
            </button>
          )}
          {/* Alleen in het losse venster. Binnen de schil bepaalt de
              licht/donker-schakelaar van de app het uiterlijk, en een tweede
              knop die alleen deze tab anders maakt werkt dat tegen. */}
          {standalone && (
            <button
              onClick={toggleTheme}
              className={`p-1.5 rounded-lg transition-colors cursor-pointer ${
                isGlass ? 'bg-axe-tint text-axe-accent-ice' : 'hover:bg-white/10 text-white/60'
              }`}
              title={isGlass ? 'Switch to AXE black surface' : 'Switch to glassmorphism background'}
            >
              <Palette className="w-4 h-4" />
            </button>
          )}
          <button onClick={toggleAIPanel}
            className={`p-1.5 rounded-lg transition-colors cursor-pointer ${
              showAIPanel ? 'bg-cyan-400/20 text-cyan-400' : 'hover:bg-white/10 text-white/60'
            }`}
            title="Toggle AI Panel"
          >
            <Zap className="w-4 h-4" />
          </button>
          {!demo && (
          <button onClick={() => { setAgentSeed(undefined); setShowBrowserAgent(true); }}
            className="p-1.5 rounded-lg hover:bg-white/10 text-white/60 transition-colors cursor-pointer"
            title="Browser Agent — AXE navigeert/klikt/typt écht"
          >
            <MousePointerClick className="w-4 h-4" />
          </button>
          )}
          {!standalone && !demo && <OpenStandaloneBrowserButton />}
        </div>
        </div>
      ) : (
        <>
          <TopbalkSlot kant="links"><div className="flex items-center gap-1">
          {isMobile && (
            <button onClick={() => setDrawerOpen(o => !o)}
              className="p-1.5 rounded-lg hover:bg-white/10 transition-colors cursor-pointer"
              title="Menu"
              aria-label="Menu"
            >
              <Menu className="w-4 h-4 text-white/60" />
            </button>
          )}
          {!standalone && !demo && (
          <button onClick={() => navigate('/')}
            className="p-1.5 rounded-lg hover:bg-white/10 transition-colors cursor-pointer"
            title="Exit Browser"
          >
            <ArrowLeft className="w-4 h-4 text-white/60" />
          </button>
          )}
          <button onClick={handleBack} disabled={!canGoBack}
            className="p-1.5 rounded-lg hover:bg-white/10 disabled:opacity-20 transition-colors cursor-pointer"
          >
            <svg className="w-4 h-4 text-white/60" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={2} strokeLinecap="round" strokeLinejoin="round">
              <polyline points="15 18 9 12 15 6" />
            </svg>
          </button>
          {/* Forward is the least-pressed control in a browser and the address
              bar is the most-needed. On a phone the width goes to the latter. */}
          {!isMobile && (
            <button onClick={handleForward} disabled={!canGoForward}
              className="p-1.5 rounded-lg hover:bg-white/10 disabled:opacity-20 transition-colors cursor-pointer"
            >
              <svg className="w-4 h-4 text-white/60" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={2} strokeLinecap="round" strokeLinejoin="round">
                <polyline points="9 18 15 12 9 6" />
              </svg>
            </button>
          )}
          <button onClick={handleRefresh}
            className="p-1.5 rounded-lg hover:bg-white/10 transition-colors cursor-pointer"
          >
            <svg className="w-4 h-4 text-white/60" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={2} strokeLinecap="round" strokeLinejoin="round">
              <polyline points="23 4 23 10 17 10" />
              <polyline points="1 20 1 14 7 14" />
              <path d="M3.51 9a9 9 0 0 1 14.85-3.36L23 10M1 14l4.64 4.36A9 9 0 0 0 20.49 15" />
            </svg>
          </button>
          {!isMobile && (
            <button onClick={handleHome}
              className="p-1.5 rounded-lg hover:bg-white/10 transition-colors cursor-pointer"
            >
              <Home className="w-4 h-4 text-white/60" />
            </button>
          )}
          {/* De tabbalk hoort hier, naast home -- niet als losse rij in de
              pagina. Daar zweefde hij boven de inhoud zonder duidelijke plek:
              je zag "New Tab" staan en wist niet waar hij bij hoorde. */}
          {!isMobile && (
            <TabBar
              tabs={tabs}
              activeTabId={activeTabId}
              onSwitchTab={handleSwitchTab}
              onCloseTab={handleCloseTab}
              onAddTab={handleNewTab}
            />
          )}
        </div></TopbalkSlot>
          <TopbalkSlot kant="rechts"><div className="flex items-center gap-1">
          {!isMobile && (
            <button onClick={handleAddBookmark}
              className="p-1.5 rounded-lg hover:bg-white/10 transition-colors cursor-pointer"
              title="Bookmark this page"
            >
              <BookmarkPlus className="w-4 h-4 text-white/60" />
            </button>
          )}
          {/* Alleen in het losse venster. Binnen de schil bepaalt de
              licht/donker-schakelaar van de app het uiterlijk, en een tweede
              knop die alleen deze tab anders maakt werkt dat tegen. */}
          {standalone && (
            <button
              onClick={toggleTheme}
              className={`p-1.5 rounded-lg transition-colors cursor-pointer ${
                isGlass ? 'bg-axe-tint text-axe-accent-ice' : 'hover:bg-white/10 text-white/60'
              }`}
              title={isGlass ? 'Switch to AXE black surface' : 'Switch to glassmorphism background'}
            >
              <Palette className="w-4 h-4" />
            </button>
          )}
          <button onClick={toggleAIPanel}
            className={`p-1.5 rounded-lg transition-colors cursor-pointer ${
              showAIPanel ? 'bg-cyan-400/20 text-cyan-400' : 'hover:bg-white/10 text-white/60'
            }`}
            title="Toggle AI Panel"
          >
            <Zap className="w-4 h-4" />
          </button>
          {!demo && (
          <button onClick={() => { setAgentSeed(undefined); setShowBrowserAgent(true); }}
            className="p-1.5 rounded-lg hover:bg-white/10 text-white/60 transition-colors cursor-pointer"
            title="Browser Agent — AXE navigeert/klikt/typt écht"
          >
            <MousePointerClick className="w-4 h-4" />
          </button>
          )}
          {!standalone && !demo && <OpenStandaloneBrowserButton />}
        </div></TopbalkSlot>
          {/* Het adresveld blijft waar het stond en even groot, alleen zonder
              de zwarte strook eromheen. */}
          {/* Hier stond `w-screen` met een halve verschuiving om het veld op
              het midden van het SCHERM te krijgen. Dat werkte, maar maakte de
              pagina breder dan het venster: de kaarten eronder liepen aan
              beide kanten buiten beeld. Een element breder dan zijn ouder
              maken om het te centreren kost altijd ergens anders ruimte. */}
          <div className="w-full flex items-center justify-center px-3 py-2 z-20 flex-shrink-0">
            <div className={isMobile ? 'flex-1 min-w-0' : 'w-full max-w-2xl'}>
              <AddressBar url={activeTab.url} onNavigate={handleNavigate} />
            </div>
          </div>
        </>
      )}

      {/* Tab Bar — a second chrome row costs 8% of a 384px-tall-ish phone
          viewport for something rarely used there. Binnen de schil staat hij
          in de kopbalk naast home; hier alleen nog voor het losse venster. */}
      {!isMobile && standalone && (
        <TabBar
          tabs={tabs}
          activeTabId={activeTabId}
          onSwitchTab={handleSwitchTab}
          onCloseTab={handleCloseTab}
          onAddTab={handleNewTab}
        />
      )}

      {/* Main Content Area */}
      <div className="flex-1 flex overflow-hidden relative">
        {/* Desktop: the rail is always there, and its panel opens beside it.
            Phone: the same two slide in together as a drawer. The rail is 60
            of 384 CSS px and its panel another 280 — parked on screen that is
            most of the width spent on bookmarks you open once a day. */}
        {!isMobile && !standalone ? (
          <BrowserUnifiedSidebar
            onNavigate={handleNavigate}
            currentUrl={activeTab.url}
            activePanel={activePanel}
            onTogglePanel={togglePanel}
            bookmarks={bookmarks}
            history={history}
            downloads={downloads}
            onRemoveBookmark={removeBookmark}
            onClearHistory={clearHistory}
            onClearDownloads={clearDownloads}
          />
        ) : isMobile ? (
          <>
            {/* Backdrop first, so a tap anywhere on the page closes the
                drawer — the gesture people already expect. */}
            {drawerOpen && (
              <div
                className="absolute inset-0 z-30 bg-black/60"
                onClick={() => { setDrawerOpen(false); setActivePanel('none'); }}
              />
            )}
            <div
              className="absolute left-0 top-0 h-full z-40 flex transition-transform duration-200 ease-out"
              style={{ transform: drawerOpen ? 'translateX(0)' : 'translateX(-100%)' }}
            >
              <BrowserUnifiedSidebar
                onNavigate={(url, title) => { handleNavigate(url, title); setDrawerOpen(false); }}
                currentUrl={activeTab.url}
                activePanel={activePanel}
                onTogglePanel={togglePanel}
                bookmarks={bookmarks}
                history={history}
                downloads={downloads}
                onRemoveBookmark={removeBookmark}
                onClearHistory={clearHistory}
                onClearDownloads={clearDownloads}
              />
            </div>
          </>
        ) : null}

        {/* On a phone the page and the chat split the height; the dock below
            is the composer. On desktop this is just the page, and the chat
            stays in AISidebar where there is width to spare. */}
        {/* Het vak is er alleen als er een SITE openstaat.
         *
         * Een geladen pagina heeft een rand nodig: hij is niet van ons, hij
         * moet niet tegen de chatplaat botsen en de schuifbalken moeten er
         * niet overheen vallen. De startpagina is wel van ons -- die hoort
         * gewoon op de plaat te liggen, net als elke andere tab, en een vak
         * eromheen maakt er een venster-in-een-venster van. */}
        <div
          ref={contentRef}
          className={`flex-1 relative flex flex-col min-h-0 ${isOnHome ? '' : 'axe-plaat axe-browser-vak'}`}
        >
          <div className="flex-1 relative overflow-hidden min-h-0 flex">
            <div className="flex-1 min-w-0 relative overflow-hidden">
            {isOnHome ? (
              <div ref={homeRef} className="h-full w-full">
                <BrowserStartPage
                  quickLinks={quickLinks}
                  onNavigate={handleNavigate}
                  onAddFavorite={handleAddFavorite}
                  onAIProviderSubmit={handleAIProviderSubmit}
                  loadingProvider={loadingProvider}
                  providerFeedback={providerFeedback}
                />
              </div>
            ) : (
              /* AXE presence is shell-owned now; the website gets the full browser workspace. */
              <div ref={mainRef} className="h-full w-full">
                <WebView
                  url={activeTab.url}
                  mobile={isMobile}
                  onPageChange={handlePageChange}
                  onSession={setLiveSession}
                  navRef={liveNav}
                  verborgen={showBrowserAgent || isSettingsOpen}
                />
              </div>
            )}
            </div>

          </div>

        </div>
      </div>

      {/* AI Settings Modal */}
      <AISettingsModal
        isOpen={isSettingsOpen}
        onClose={() => setIsSettingsOpen(false)}
        config={config}
        onUpdate={updateConfig}
        onClear={clearConfig}
      />

      {/* Browser Agent — real Playwright session */}
      {!demo && showBrowserAgent && (
        <Suspense fallback={null}>
          <BrowserAgentPanel
            onClose={() => { setShowBrowserAgent(false); setAgentSeed(undefined); }}
            initialInstruction={agentSeed}
            sharedSessionId={activeTab.url ? liveSession : null}
          />
        </Suspense>
      )}
    </div>
  );

  if (standalone) {
    return (
      <StandaloneBrowserShell
        onOpenInApp={demo ? undefined : () => navigate('/browser')}
        surfaceTheme={surfaceTheme}
        currentUrl={activeTab.url}
        onNavigate={handleNavigate}
        demo={demo}
      >
        {browserChrome}
      </StandaloneBrowserShell>
    );
  }

  return browserChrome;
}
