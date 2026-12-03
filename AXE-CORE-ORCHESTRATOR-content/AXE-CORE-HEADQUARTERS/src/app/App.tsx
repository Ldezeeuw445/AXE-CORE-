import { lazy, useEffect, useState } from 'react';
import { TabRuimte } from '@/presentation/components/layout/tabMaatstaf';
import { magLuisteren } from '@/infrastructure/gateways/stemVloer';
import { Routes, Route, Navigate, useNavigate } from 'react-router';
import { AppShell } from '@/presentation/components/layout/AppShell';
import { useKeyboardShortcuts } from '@/presentation/hooks/useKeyboardShortcuts';
import { useClapDetector } from '@/presentation/hooks/useClapDetector';
import { useWakeWord } from '@/presentation/hooks/useWakeWord';
import { useGezichtUnlock } from '@/presentation/hooks/useGezichtUnlock';
import { useIsMobile } from '@/presentation/hooks/use-mobile';
import { ErrorBoundary } from '@/presentation/components/shared/ErrorBoundary';
import LoginPage from '@/presentation/pages/LoginPage';
import { useAuth } from '@/presentation/contexts/AuthContext';
import { useVoiceStore } from '@/presentation/store/voiceStore';
import { useUIStore } from '@/presentation/store/uiStore';
import { zetServerAgentsStand } from '@/presentation/components/axe-core/useServerAgents';
import { loadSetting } from '@/infrastructure/persistence/userSettingsService';
import { NotificationProvider } from '@/presentation/contexts/NotificationContext';
import { showMainWindowQuietly } from '@/infrastructure/gateways/tauriShell';
import { isIngebed } from '@/presentation/components/layout/zweef/ingebed';
import { stopTTS } from '@/infrastructure/gateways/elevenLabsService';
import { useAxeDeviceHeartbeat } from '@/presentation/hooks/useAxeDeviceHeartbeat';
import { luisterNaarShellOpdrachten } from '@/infrastructure/gateways/eigenAppShell';
import { AndroidLockGate } from '@/presentation/hooks/useAndroidLock';
import { isAndroidTauriRuntime, isAndroidShellRuntime } from '@/infrastructure/config/apiUrl';
import { vergrendel, wisPin, zetCijferPin } from '@/domain/androidPin';
import '@/domain/tools/registerSmartThingsCatalog';
import Home from '@/presentation/pages/Home';
import MemoryScenePreview from '@/presentation/pages/MemoryScenePreview';
const Agents = lazy(() => import('@/presentation/pages/Agents'));
const DaxOverzicht = lazy(() => import('@/presentation/pages/DaxOverzicht'));
const BouwenHub = lazy(() => import('@/presentation/pages/hubs/BouwenHub'));
const SysteemHub = lazy(() => import('@/presentation/pages/hubs/SysteemHub'));
const TradingDemoHub = lazy(() => import('@/presentation/pages/hubs/TradingDemoHub'));
const Tasks = lazy(() => import('@/presentation/pages/Tasks'));
const DailyBrief = lazy(() => import('@/presentation/pages/DailyBrief'));
const ChatsPage = lazy(() => import('@/presentation/pages/ChatsPage'));
const BureauPage = lazy(() => import('@/presentation/pages/BureauPage'));
const AllesPage = lazy(() => import('@/presentation/pages/AllesPage'));
const CalendarPage = lazy(() => import('@/presentation/pages/CalendarPage'));
const Memory = lazy(() => import('@/presentation/pages/Memory'));
const MemoryHub = lazy(() => import('@/presentation/pages/MemoryHub'));
const ObsidianMemory = lazy(() => import('@/presentation/pages/ObsidianMemory'));
const TradingMemory = lazy(() => import('@/presentation/pages/TradingMemory'));
const StatusPage = lazy(() => import('@/presentation/pages/StatusPage'));
const WachtOpJou = lazy(() => import('@/presentation/pages/WachtOpJou'));
const KnowledgeBase = lazy(() => import('@/presentation/pages/KnowledgeBase'));
const Trading = lazy(() => import('@/presentation/pages/Trading'));
const TradingIntel = lazy(() => import('@/presentation/pages/TradingIntel'));
const Finance = lazy(() => import('@/presentation/pages/Finance'));
const GeldSlot = lazy(() => import('@/presentation/components/finance/GeldSlot'));
const MCPCenter = lazy(() => import('@/presentation/pages/MCPCenter'));
const Infrastructure = lazy(() => import('@/presentation/pages/Infrastructure'));
const CommandCenter = lazy(() => import('@/presentation/pages/CommandCenter'));
const TerminalsPage = lazy(() => import('@/presentation/pages/TerminalsPage'));
const SettingsPageWithAxeQuotes = lazy(() => import('@/presentation/pages/SettingsPageWithAxeQuotes'));
const TableEditor = lazy(() => import('@/presentation/pages/TableEditor'));
const CronManager = lazy(() => import('@/presentation/pages/CronManager'));
const ControlPlane = lazy(() => import('@/presentation/pages/ControlPlane'));
const Maps3D = lazy(() => import('@/presentation/pages/Maps3D'));
// Alleen in dev: de Strategy Lab buiten de login-muur, voor visuele controle.
const StrategyLabDevPreview = import.meta.env.DEV
  ? lazy(() => import('@/presentation/pages/tradingIntel/lab/StrategyLabDevPreview'))
  : null;
const NorthseaDesk = lazy(() => import('@/presentation/pages/northsea/NorthseaDesk'));
const Grootboek = lazy(() => import('@/presentation/pages/Grootboek'));
const CrewAI = lazy(() => import('@/presentation/pages/CrewAI'));
const CodeEditorPage = lazy(() => import('@/presentation/pages/CodeEditorPage'));
const BrowserPage = lazy(() => import('@/presentation/pages/BrowserPage'));
const ComputerUse = lazy(() => import('@/presentation/pages/ComputerUse'));
const ComputerUseOverlay = lazy(() => import('@/presentation/pages/ComputerUseOverlay'));
const FloatNotes = lazy(() => import('@/presentation/pages/FloatNotes'));
const FloatPhone = lazy(() => import('@/presentation/pages/FloatPhone'));
const FloatAxe = lazy(() => import('@/presentation/pages/FloatAxe'));
const FloatPet = lazy(() => import('@/presentation/pages/FloatPet'));
const FloatPaneel = lazy(() => import('@/presentation/pages/FloatPaneel'));
const StandaloneNorthseaPage = lazy(() => import('@/presentation/pages/StandaloneNorthseaPage'));
import StandaloneBrowserPage from '@/presentation/pages/StandaloneBrowserPage';
import { ontwerpModus, zaaiOntwerpOpslag } from '@/infrastructure/supabase/ontwerpModus';
const AppsPage = lazy(() => import('@/presentation/pages/AppsPage'));
const MobileSystem = lazy(() => import('@/presentation/pages/MobileSystem'));
const DeviceManager = lazy(() => import('@/presentation/pages/DeviceManager'));
const PortalPage = lazy(() => import('@/presentation/pages/PortalPage'));
const LockScreen = lazy(() => import('@/presentation/pages/LockScreen'));
const PhonePinScreen = lazy(() => import('@/presentation/pages/PhonePinScreen'));
const CompanionPage = lazy(() => import('@/presentation/pages/phone/ProductEmbed'));
const PhoneNotificationsPage = lazy(() => import('@/presentation/pages/phone/PhoneTasks'));

function androidNaLogin(): string {
  // Native lockscreen (swipe) is de enige glance. Daarna Home; de gate toont
  // alleen een cijfer-keypad als er een PIN staat — nooit het particle-scherm.
  return (isAndroidTauriRuntime() || isAndroidShellRuntime()) ? '/mobile' : '/';
}

const ADMIN_EMAILS = ['lukadezeeuw1994@hotmail.com'];

function HomeEntry() {
  const isMobile = useIsMobile();

  // Existing Samsung/iOS installs can keep an old launch URL forever. The
  // manifest now starts at #/mobile, but an already-installed shortcut may
  // still reopen #/ (the desktop Home) until the user navigates away. Make the
  // route itself authoritative: every phone-sized launch of Home becomes the
  // canonical mobile Home immediately. Desktop/Tauri keeps the desktop Home.
  // Android-WebView telt mee ook als de CSS-breedte even ≥768 is: anders landt
  // de A17 op Home.tsx met een tweede particle-bol naast de telefoon-Home.
  if (isMobile || isAndroidShellRuntime() || isAndroidTauriRuntime()) {
    return <Navigate to="/mobile" replace />;
  }
  return <Home />;
}

function RequireAuth({ children }: { children: React.ReactNode }) {
  const { user, loading, degraded } = useAuth();
  if (ontwerpModus()) {
    // Ook de opslag vullen, niet alleen de database: EVE en de modelkiezer
    // lezen hun providers uit localStorage en zouden anders leeg blijven --
    // leegte die alleen hier bestaat en niet in de echte app.
    zaaiOntwerpOpslag();
    return <>{children}</>;
  }
  // Rendering null here is what turned an unreachable backend into a black
  // screen with nothing to go on. AuthContext now always resolves `loading`,
  // but this stays visible regardless: a boot state should look like one.
  if (loading) {
    return (
      <div style={{ height: '100vh', display: 'flex', flexDirection: 'column', alignItems: 'center', justifyContent: 'center', background: '#000000', color: '#6B7280', fontFamily: 'JetBrains Mono, monospace', gap: 14 }}>
        <div style={{ width: 26, height: 26, border: '2px solid rgba(107,114,128,0.25)', borderTopColor: '#22D3EE', borderRadius: '50%', animation: 'axe-auth-spin 0.9s linear infinite' }} />
        <span style={{ fontSize: 11, letterSpacing: '0.08em' }}>AXE CORE — verbinden…</span>
        <style>{'@keyframes axe-auth-spin{to{transform:rotate(360deg)}}'}</style>
      </div>
    );
  }
  if (!user) return <Navigate to="/login" replace />;
  if (!ADMIN_EMAILS.includes(user.email ?? '')) {
    return (
      <div style={{ height: '100vh', display: 'flex', flexDirection: 'column', alignItems: 'center', justifyContent: 'center', background: '#000000', color: '#EF4444', fontFamily: 'JetBrains Mono, monospace', gap: 12 }}>
        <span style={{ fontSize: 48 }}>⛔</span>
        <span style={{ fontSize: 14 }}>ACCESS DENIED</span>
        <button onClick={() => { window.location.href = '/login'; }} style={{ marginTop: 8, fontSize: 11, color: '#6B7280', background: 'none', border: 'none', cursor: 'pointer' }}>Sign out</button>
      </div>
    );
  }
  return (
    <>
      {/* Say it out loud.
        *
        * Running on a stored session is the right call when the auth server is
        * unreachable, but doing it silently would mean Luka cannot tell why a
        * save failed. The rule in this app is that a degraded state announces
        * itself. */}
      {degraded && (
        <div
          style={{
            position: 'fixed', top: 0, left: 0, right: 0, zIndex: 9999,
            background: 'rgba(245,158,11,0.12)',
            borderBottom: '1px solid rgba(245,158,11,0.35)',
            color: '#F59E0B', fontSize: 11, padding: '6px 12px', textAlign: 'center',
          }}
        >
          Supabase is unreachable — you are working from your last session. Saving and
          syncing are off right now; everything on the VPS and the local model still works.
        </div>
      )}
      {children}
    </>
  );
}

export default function App() {
  const { user } = useAuth();
  const navigate = useNavigate();
  const [clapEnabled, setClapEnabled] = useState(false);
  useAxeDeviceHeartbeat();
  // "Open NorthSea Desk op me iMac": het hoofdvenster op die Mac voert het uit.
  useEffect(() => (user ? luisterNaarShellOpdrachten() : undefined), [user]);

  useEffect(() => {
    useVoiceStore.getState().loadConversation().catch(() => {});
  }, []);

  /**
   * De opstartroutine wordt PAS ingeladen als er iemand is ingelogd.
   *
   * Hij werd hier al na de login aangeroepen, maar stond boven statisch
   * geïmporteerd -- en dan zit hij gewoon in de eerste brok. Achter die ene
   * import hangt de halve applicatielaag: obsidian-sync, de trading-autopilot,
   * de geheugenbeheerder, elke gateway daaronder. Dat werd allemaal gelezen en
   * uitgevoerd vóór de eerste pixel, terwijl het pas seconden later nodig is.
   *
   * Gemeten voor deze wijziging: index-*.js was 2.267 kB (719 kB gzip).
   *
   * Bewust geen `void` op de import zonder vangnet: mislukt hij, dan hoort dat
   * in de console te staan en niet als stille niet-gestarte achtergrondlus te
   * eindigen waarbij je je een week afvraagt waarom je geheugen niet bijwerkt.
   *
   * Niet in een iframe. De telefoon op Home laadt deze app op #/mobile; die
   * kopie hoort te tonen, niet te werken: de trading-autopilot, de
   * geheugenbeheerder en de vault-sync bewaken zichzelf per venster, dus twee
   * vensters is twee keer draaien. Eén opstartroutine, in het bovenste venster.
   */
  useEffect(() => {
    if (!user || isIngebed()) return;
    import('@/application/system/axeBootstrap')
      .then(({ runAxeBootstrap }) => runAxeBootstrap())
      .catch((e) => console.error('[AXE] opstartroutine niet geladen', e));
    /* Zit het scherm op slot? (1 dec) Zonder deze meting blijft de stand
       `onbekend`, en dan verandert er niets: geen beperkingen en ook geen
       microfoon. Stil opvangen is dus goed -- een oudere build zonder het
       Rust-commando hoort zich te gedragen zoals hij zich altijd gedroeg. */
    void import('@/infrastructure/gateways/schermSlot')
      .then(({ startSchermSlot }) => startSchermSlot())
      .catch(() => undefined);
    if (!isAndroidShellRuntime()) {
      import('@/infrastructure/persistence/pushAanmelding')
        .then(({ herstelAanmelding }) => herstelAanmelding())
        .catch((e) => console.warn('[AXE] push-aanmelding herstellen faalde', e));
    }
    // Op het id, niet op het object: dat is na elke tokenverversing nieuw.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [user?.id]);

  useKeyboardShortcuts({});
  useWakeWord();
  useGezichtUnlock();

  useEffect(() => {
    if (!user) { setClapEnabled(false); return; }
    loadSetting('axe_clap_activate_enabled', false).then(setClapEnabled);
  }, [user]);

  // 3 claps: stop speaking, show window (if hidden), start listening
  // Alleen als Luka clap zelf aanzet (standaard uit). Geen auto-luisteren.
  useClapDetector(clapEnabled, () => {
    if (['listening', 'processing'].includes(useVoiceStore.getState().voiceStatus)) return;
    // ADR-01: twee Macs horen dezelfde klap; alleen de winnaar reageert.
    void magLuisteren('clap').then((b) => {
      if (!b.winner) return;
      const voice = useVoiceStore.getState();
      stopTTS();
      void showMainWindowQuietly();
      if (voice.voiceStatus === 'listening' || voice.voiceStatus === 'processing') return;
      navigate('/');
      voice.startListening().catch(() => {});
    });
  });

  // Playwright/ontwerp: stemstand zetten zonder echte mic, voor mic-aan/uit shots.
  useEffect(() => {
    if (!ontwerpModus()) return;
    const w = window as unknown as {
      __axeZetStem?: (s: Record<string, unknown>) => void;
      __axeZetPin?: (pin: string) => Promise<void>;
      __axeWisPin?: () => Promise<void>;
      __axeVergrendel?: () => void;
      __axeZetServerAgents?: (s: Record<string, unknown>) => void;
      __axeZetPanelen?: (open: boolean) => void;
    };
    w.__axeZetStem = (s) => { useVoiceStore.setState(s as never); };
    w.__axeZetPin = async (pin) => { await zetCijferPin(pin); vergrendel(); };
    w.__axeWisPin = async () => { await wisPin(); };
    w.__axeVergrendel = () => { vergrendel(); };
    w.__axeZetServerAgents = (s) => { zetServerAgentsStand(s as never); };
    w.__axeZetPanelen = (open) => {
      useUIStore.getState().setLeftPanelOpen(open);
      useUIStore.getState().setRightPanelOpen(open);
    };
    return () => {
      delete w.__axeZetStem;
      delete w.__axeZetPin;
      delete w.__axeWisPin;
      delete w.__axeVergrendel;
      delete w.__axeZetServerAgents;
      delete w.__axeZetPanelen;
    };
  }, []);

  return (
    <ErrorBoundary>
      <NotificationProvider key={user?.id ?? 'signed-out'}>
        <Routes>
          {/* Once there is a session — live or restored — the login form is the one
              page that must not stay on screen. Without this, anything that had
              already redirected here stayed here. */}
          <Route path="/login" element={user ? <Navigate to={androidNaLogin()} replace /> : <LoginPage />} />
          <Route path="/dev-map-preview" element={<Maps3D />} />
          <Route path="/dev-memory-scene-preview" element={<MemoryScenePreview />} />
          {StrategyLabDevPreview && <Route path="/dev-strategy-lab-preview" element={<StrategyLabDevPreview />} />}
          <Route path="/dev-browser-preview" element={<div className="h-[100dvh] w-full overflow-hidden"><BrowserPage /></div>} />
          {/* Standalone desktop browser — no AppShell chrome */}
          <Route path="/dev-browser-standalone" element={<StandaloneBrowserPage />} />
          <Route path="/browser-desktop" element={<RequireAuth><StandaloneBrowserPage /></RequireAuth>} />
          <Route path="/computer-use-overlay" element={<RequireAuth><ComputerUseOverlay /></RequireAuth>} />
          {/* Eigen vensters boven het hele bureaublad: notities en telefoon (zwevendeVensters.ts). */}
          <Route path="/float/notes" element={<RequireAuth><FloatNotes /></RequireAuth>} />
          <Route path="/float/phone" element={<RequireAuth><FloatPhone /></RequireAuth>} />
          <Route path="/float/axe" element={<RequireAuth><FloatAxe /></RequireAuth>} />
          <Route path="/float/pet" element={<RequireAuth><FloatPet /></RequireAuth>} />
          <Route path="/float/paneel" element={<RequireAuth><FloatPaneel /></RequireAuth>} />
          <Route path="/northsea-desktop" element={<RequireAuth><StandaloneNorthseaPage /></RequireAuth>} />
          <Route element={<RequireAuth><AndroidLockGate><AppShell /></AndroidLockGate></RequireAuth>}>
            <Route index element={<HomeEntry />} />
            {/* The page that answers "what actually works". */}
            <Route path="status" element={<StatusPage />} />
            {/* Eén plek met alles wat op Luka's ja/nee wacht (16 nov). */}
            <Route path="wacht" element={<WachtOpJou />} />
            <Route path="apps" element={<AppsPage />} />
            <Route path="tasks" element={<Tasks />} />
            <Route path="brief" element={<DailyBrief />} />
            <Route path="chats" element={<ChatsPage />} />
            <Route path="bureau" element={<BureauPage />} />
            {/* Alles-launcher (3 dec): apps, platformen en links op één plek. */}
            <Route path="alles" element={<AllesPage />} />
            <Route path="calendar" element={<CalendarPage />} />
            <Route path="ledger" element={<Grootboek />} />
            <Route path="companion" element={<CompanionPage />} />
            {/* In de tabruimte, zoals elke pagina (2 dec): zonder plakte hij tegen de schermrand, zonder plaat. */}
            <Route path="notifications" element={<TabRuimte><PhoneNotificationsPage start="alerts" /></TabRuimte>} />
            <Route path="memory" element={<MemoryHub />} />
            <Route path="memory/explore" element={<Memory />} />
            <Route path="memory/trading" element={<TradingMemory />} />
            <Route path="obsidian" element={<ObsidianMemory />} />
            <Route path="knowledge" element={<KnowledgeBase />} />
            <Route path="trading" element={<TradingDemoHub />} />
            <Route path="trading-desk" element={<Trading />} />
            <Route path="trading-intel" element={<TradingIntel />} />
            <Route path="managers" element={<Agents managersOnly />} />
            <Route path="dax" element={<DaxOverzicht />} />
            <Route path="agents" element={<Navigate to="/managers" replace />} />
            {/* 17 nov, UI-ronde: een onbekend adres (bv. #/taken) gaf een
                helemaal zwart scherm zonder uitleg. Dan liever terug naar Home. */}
            <Route path="taken" element={<Navigate to="/tasks" replace />} />
            <Route path="*" element={<Navigate to="/" replace />} />
            <Route path="bouwen" element={<BouwenHub />} />
            <Route path="systeem" element={<SysteemHub />} />
            <Route path="northsea" element={<NorthseaDesk />} />
            <Route path="maps-3d" element={<Navigate to="/northsea" replace />} />
            <Route path="ai-core" element={<Navigate to="/managers" replace />} />
            <Route path="organization" element={<Navigate to="/managers" replace />} />
            <Route path="devices" element={<Navigate to="/device" replace />} />
            <Route path="terminal" element={<Navigate to="/terminals" replace />} />
            <Route path="thinkthanks" element={<Navigate to="/" replace />} />
            <Route path="eve" element={<Navigate to="/bouwen" replace />} />
            <Route path="finance" element={<GeldSlot><Finance /></GeldSlot>} />
            <Route path="mcp" element={<MCPCenter />} />
            <Route path="infrastructure" element={<Infrastructure />} />
            {/* /command was a second route onto the same TerminalPage, with no
                entry in navRegistry — reachable only by typing the URL, and
                indistinguishable from /terminal once there. Removed 31-08-2026. */}
            <Route path="terminals" element={<TerminalsPage />} />
            <Route path="settings" element={<SettingsPageWithAxeQuotes />} />
            <Route path="table-editor" element={<TableEditor />} />
            <Route path="cron-manager" element={<CronManager />} />
            <Route path="control-plane" element={<ControlPlane />} />
            {/* De Maps-tab is de NorthSea Commodity desk (Luka, 14 september). De
                oude 3D-kaart staat nog op /dev-map-preview. */}
            <Route path="crewai" element={<CrewAI />} />
            <Route path="developer" element={<CommandCenter />} />
            <Route path="code-editor" element={<CodeEditorPage />} />
            <Route path="browser" element={<BrowserPage />} />
            <Route path="computer-use" element={<ComputerUse />} />
            <Route path="mobile" element={<MobileSystem />} />
            <Route path="device" element={<DeviceManager />} />
            <Route path="portal" element={<TabRuimte><PortalPage /></TabRuimte>} />
            {/* Lock Screen — binnen de AppShell, maar als command-surface
                (zie AppShell): alle chrome weg, de plaat blijft eronder, dus
                exact de app-look met licht/donker. */}
            <Route path="lock" element={<LockScreen />} />
            <Route path="lock/pin" element={<PhonePinScreen />} />
          </Route>
        </Routes>
      </NotificationProvider>
    </ErrorBoundary>
  );
}
