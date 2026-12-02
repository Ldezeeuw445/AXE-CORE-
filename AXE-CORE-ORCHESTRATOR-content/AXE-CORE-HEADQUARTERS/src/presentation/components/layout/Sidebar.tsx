import {
  Globe, Code, FileCode, Wrench, Braces, ChevronLeft, ChevronRight, X,
  Activity, Cpu, Mic, Zap, Server, Lightbulb,
} from 'lucide-react';
import { mt5BridgeRegel, type Mt5BridgeMeting } from '@/domain/mt5BridgeStand';
import { useEffect, useState } from 'react';
import { useUIStore } from '@/presentation/store/uiStore';
import { useIsMobile } from '@/presentation/hooks/use-mobile';
import { useIsTablet } from '@/presentation/hooks/use-tablet';
import { useVoiceStore } from '@/presentation/store/voiceStore';
import { getSupabase } from '@/infrastructure/supabase/supabaseClient';
import {
  Sheet,
  SheetContent,
  SheetDescription,
  SheetHeader,
  SheetTitle,
} from '@/presentation/components/ui/sheet';
import { WidgetCard } from '@/presentation/components/widgets/WidgetCard';
import { ThinkThanksWidget } from '@/presentation/components/widgets/ThinkThanksWidget';
import { BrowserPanel } from '@/presentation/components/axe-core/BrowserPanel';
import { LadeKaart } from '@/presentation/components/layout/tabMaatstaf';
import { CodeAgentPanel } from '@/presentation/components/axe-core/CodeAgentPanel';
import { KimiToolsPanel } from '@/presentation/components/axe-core/KimiToolsPanel';
import { AICoreLogs } from '@/presentation/components/axe-core/AICoreLogs';
import { VPS_API_ORIGIN, axeCoreApiUrl } from '@/infrastructure/config/apiUrl';
import { webProxyStand } from '@/domain/webProxyStand';
import { useLocation } from 'react-router';
import { ollamaHeaders, ollamaUrl } from '@/infrastructure/config/ollamaSleutel';
import { modelboxUitHealth, ZONDER_SLEUTEL } from '@/domain/modelboxStand';
import { STEM_UI, stemStandVanHealth, type StemStand } from '@/domain/stemIdentiteit';
import { axeVoiceHealth } from '@/infrastructure/gateways/axeCoreApiService';
import { useCoreOnline } from '@/presentation/store/coreStatusStore';
import { LadeSlot } from '@/presentation/components/layout/LadeSlot';

/** Compact system status — lives on the left so routing/logs sit underneath. */
function AICoreSystemLeft() {
  const [supaOk, setSupaOk] = useState<boolean | null>(null);
  // De backendstand komt uit de gedeelde store (installCoreStatus), niet uit
  // de ping hieronder: die vroeg hetzelfde als Home, op een eigen klok, en dan
  // kan dit paneel "Offline" zeggen terwijl Home al "Online" staat.
  const coreOnline = useCoreOnline();
  const [stem, setStem] = useState<StemStand | null>(null);
  const voice = useVoiceStore();

  useEffect(() => {
    let live = true;
    const ping = async () => {
      try {
        const sb = getSupabase();
        if (!sb) { if (live) setSupaOk(false); }
        else {
          const { error } = await sb.auth.getSession();
          if (live) setSupaOk(!error);
        }
      } catch { if (live) setSupaOk(false); }

      try {
        // Eén omzetter, gedeeld met Settings -- inclusief de controle dat de
        // server dezelfde stem noemt als de app.
        const vh = await axeVoiceHealth();
        if (live) setStem(stemStandVanHealth(vh));
      } catch (e) {
        if (live) setStem(stemStandVanHealth(null, e instanceof Error ? e.message : String(e)));
      }
    };
    void ping();
    const timer = window.setInterval(() => void ping(), 60_000);
    return () => { live = false; window.clearInterval(timer); };
  }, []);

  const provider = voice.activeProvider || voice.primarySlot?.provider || '—';
  const stemVal = stem == null ? '…' : stem.ok ? STEM_UI.kortLive : STEM_UI.kortDood;
  const stemFout = stem?.ok === false;

  return (
    <div className="space-y-1.5">
      {[
        { icon: Activity, label: 'Status', val: coreOnline === null ? 'Checking' : coreOnline ? 'Online' : 'Offline', ok: coreOnline === true, fout: coreOnline === false },
        { icon: Cpu, label: 'Primary', val: String(provider), ok: !!voice.activeProvider || !!voice.primarySlot },
        { icon: Mic, label: 'Voice', val: stemVal, ok: stem?.ok === true, fout: stemFout },
        { icon: Zap, label: 'Memory', val: supaOk ? `OK · ${voice.conversation.length} msgs` : supaOk === null ? '…' : 'offline', ok: supaOk === true },
      ].map(({ icon: Icon, label, val, ok, fout }) => (
        <div key={label} className="flex items-center justify-between gap-1">
          <div className="flex items-center gap-1.5 min-w-0">
            <Icon size={11} style={{ color: fout ? 'var(--error)' : ok ? 'var(--accent-cyan)' : 'var(--text-muted)' }} />
            <span className="text-[10px]" style={{ color: 'var(--text-secondary)' }}>{label}</span>
          </div>
          <span className="text-[10px] font-mono truncate max-w-[100px]" style={{ color: fout ? 'var(--error)' : ok ? 'var(--text-primary)' : 'var(--text-muted)' }}>
            {val}
          </span>
        </div>
      ))}
      <div className="text-[9px] font-mono pt-0.5" style={{ color: 'var(--text-muted)' }}>
        mode: {voice.voiceStatus}
      </div>
    </div>
  );
}

const OLLAMA_HEALTH_URL = (import.meta.env.VITE_OLLAMA_URL as string | undefined)
  ?? (import.meta.env.DEV ? '/proxy/ollama' : 'https://ollama.axecompanion.com');

type VpsPingState = { status: 'checking' | 'online' | 'degraded' | 'offline'; latencyMs: number | null; detail: string };

function VpsRow({ label, origin, state }: { label: string; origin: string; state: VpsPingState }) {
  const color =
    state.status === 'online' ? 'var(--success)'
      : state.status === 'degraded' ? 'var(--warning)'
        : state.status === 'checking' ? 'var(--text-muted)'
          : 'var(--error)';

  return (
    <div className="space-y-1">
      <div className="flex items-center justify-between">
        <div className="flex items-center gap-1.5">
          <span
            className="inline-block rounded-full"
            style={{
              width: 7,
              height: 7,
              background: color,
              boxShadow: state.status === 'online' ? `0 0 8px ${color}` : 'none',
            }}
          />
          <span className="text-[10px] font-mono" style={{ color }}>
            {label} · {state.status.toUpperCase()}
          </span>
        </div>
        {state.latencyMs != null && (
          <span className="text-[9px] font-mono" style={{ color: 'var(--text-muted)' }}>
            {state.latencyMs} ms
          </span>
        )}
      </div>
      <div className="text-[10px]" style={{ color: 'var(--text-secondary)' }}>
        {state.detail}
      </div>
      <div className="text-[9px] font-mono pt-0.5" style={{ color: 'var(--text-muted)' }}>
        {origin.replace(/^https?:\/\//, '')}
      </div>
    </div>
  );
}

/* De web-app praat niet rechtstreeks met de VPS maar via een proxy (sinds
   28 sep axe-core-proxy op Supabase); de ingepakte Tauri-app wel rechtstreeks.
   Stond dat samen in één "Strato"-regel, dan leek een kapotte proxy op een dode
   VPS -- precies wat er op 28 sep gebeurde. */
const AXE_API_BASIS = axeCoreApiUrl('/proxy/axecore', '/api/proxy/axecore').replace(/\/$/, '');
const VIA_PROXY = AXE_API_BASIS !== VPS_API_ORIGIN;
/** Host + pad van de proxy, of hij nu relatief (dev) of absoluut (Supabase) is. */
function proxyAdres(basis: string): string {
  try {
    const u = new URL(basis, window.location.href);
    return `${u.host}${u.pathname}`;
  } catch {
    return basis;
  }
}

function VpsHealthWidget() {
  const [strato, setStrato] = useState<VpsPingState>({ status: 'checking', latencyMs: null, detail: 'probing…' });
  const [proxy, setProxy] = useState<VpsPingState>({ status: 'checking', latencyMs: null, detail: 'probing…' });
  // Heette `hetzner`, naar de hoster. Die is 1 okt 2026 vervangen door een
  // tweede Strato op hetzelfde adres: de rol bleef, de hoster niet. Het label
  // noemt daarom de rol -- dan hoeft dit nooit meer mee te verhuizen.
  const [modelbox, setModelbox] = useState<VpsPingState>({ status: 'checking', latencyMs: null, detail: 'probing…' });
  const [gcp, setGcp] = useState<VpsPingState>({ status: 'checking', latencyMs: null, detail: 'probing…' });
  const [gcpConfigured, setGcpConfigured] = useState(false);
  const [mt5, setMt5] = useState<VpsPingState>({ status: 'checking', latencyMs: null, detail: 'probing…' });

  useEffect(() => {
    let cancelled = false;
    // Meet de VPS de modelbox (checks.ollama_box), dan geldt dat; zie domain/modelboxStand.ts.
    let modelboxViaVps = false;
    /* 29 nov: één gemiste meting (6 s time-out, bv. een overbelaste Mac) zette
       de API-box en de MT5-bridge 30 s op OFFLINE terwijl de VPS gewoon
       antwoordde. Nu: eerste misser = stand houden en na 5 s opnieuw meten;
       pas bij twee missers op rij is het offline. */
    let stratoMis = 0;
    let agentsMis = 0;
    const herhalingen: number[] = [];
    const opnieuw = (fn: () => Promise<void>) => { herhalingen.push(window.setTimeout(() => { if (!cancelled) void fn(); }, 5_000)); };

    // Rechtstreeks: /health is openbaar en de VPS staat CORS toe vanaf
    // axeheadquarters.com. Zo meet deze regel de VPS en niets anders.
    const tickStrato = async () => {
      const t0 = performance.now();
      try {
        const res = await fetch(`${VPS_API_ORIGIN}/health`, { signal: AbortSignal.timeout(6000) });
        if (!res.ok) throw new Error(`HTTP ${res.status}`);
        const health = await res.json() as {
          status?: string; supabase?: boolean; n8n?: boolean; github?: boolean; checks?: Record<string, unknown>;
        };

        if (cancelled) return;
        stratoMis = 0;
        const ms = Math.round(performance.now() - t0);
        const box = modelboxUitHealth(health.checks?.ollama_box);
        modelboxViaVps = box !== null;
        if (box) setModelbox({ ...box, latencyMs: null });

        const bits: string[] = [];
        if (health.supabase) bits.push('supabase');
        if (health.n8n) bits.push('n8n');
        if (health.github) bits.push('github');

        if (health.status === 'ok' || health.status === 'healthy' || bits.length > 0) {
          setStrato({ status: 'online', latencyMs: ms, detail: bits.length ? bits.join(' · ') : 'API healthy' });
        } else {
          setStrato({ status: 'degraded', latencyMs: ms, detail: health.status || 'partial' });
        }
      } catch {
        if (cancelled) return;
        if (++stratoMis < 2) { opnieuw(tickStrato); return; }
        setStrato({ status: 'offline', latencyMs: null, detail: 'unreachable' });
      }
    };

    const tickModelbox = async () => {
      if (modelboxViaVps) return;
      const t0 = performance.now();
      const doel = ollamaUrl(OLLAMA_HEALTH_URL);
      const heeftSleutel = Object.keys(ollamaHeaders(doel)).length > 0;
      try {
        const res = await fetch(`${doel}/api/tags`, { headers: ollamaHeaders(doel), signal: AbortSignal.timeout(6000) });
        if (cancelled) return;
        const ms = Math.round(performance.now() - t0);
        if (!res.ok) {
          setModelbox({ status: 'degraded', latencyMs: ms, detail: `HTTP ${res.status}` });
          return;
        }
        const data = await res.json().catch(() => null);
        const modelCount = Array.isArray(data?.models) ? data.models.length : null;
        setModelbox({
          status: 'online',
          latencyMs: ms,
          detail: modelCount != null ? `ollama · ${modelCount} models` : 'ollama healthy',
        });
      } catch {
        if (cancelled) return;
        setModelbox(heeftSleutel || !OLLAMA_HEALTH_URL.includes('ollama.axecompanion.com')
          ? { status: 'offline', latencyMs: null, detail: 'unreachable' }
          : { ...ZONDER_SLEUTEL, latencyMs: null });
      }
    };

    const tickGcp = async () => {
      const t0 = performance.now();
      try {
        const res = await fetch(`${VPS_API_ORIGIN}/status/vps-agents`, { signal: AbortSignal.timeout(6000) });
        if (cancelled) return;
        agentsMis = 0;
        const ms = Math.round(performance.now() - t0);
        if (!res.ok) {
          setGcp({ status: 'degraded', latencyMs: ms, detail: `HTTP ${res.status}` });
          setMt5({ status: 'degraded', latencyMs: null, detail: `not measured (API box HTTP ${res.status})` });
          return;
        }
        const data = await res.json().catch(() => null);
        // MT5-bridge-server (24 nov): zelfde meting, één aanroep.
        const regel = mt5BridgeRegel(data?.mt5_bridge as Mt5BridgeMeting | undefined);
        setMt5({ status: regel.status, latencyMs: regel.latencyMs, detail: regel.label });
        const entry = data?.gcp_ollama as { configured?: boolean; reachable?: boolean; models?: number; latency_ms?: number } | undefined;
        if (!entry?.configured) {
          setGcpConfigured(false);
          setGcp({ status: 'offline', latencyMs: null, detail: 'not configured' });
        } else if (entry.reachable) {
          setGcpConfigured(true);
          setGcp({
            status: 'online',
            latencyMs: entry.latency_ms ?? ms,
            detail: entry.models != null ? `ollama · ${entry.models} models` : 'ollama healthy',
          });
        } else {
          setGcp({ status: 'offline', latencyMs: null, detail: 'unreachable' });
        }
      } catch {
        if (cancelled) return;
        if (++agentsMis < 2) { opnieuw(tickGcp); return; }
        setGcp({ status: 'offline', latencyMs: null, detail: 'unreachable' });
        setMt5({ status: 'offline', latencyMs: null, detail: 'API box unreachable — not measured' });
      }
    };

    const tickProxy = async () => {
      if (!VIA_PROXY) return;
      const t0 = performance.now();
      try {
        const res = await fetch(`${AXE_API_BASIS}/health`, { signal: AbortSignal.timeout(6000) });
        const contentType = res.headers.get('content-type') ?? '';
        const body = contentType.includes('json') ? await res.json().catch(() => null) : null;
        if (cancelled) return;
        const stand = webProxyStand({ status: res.status, contentType, body });
        setProxy({ ...stand, latencyMs: stand.status === 'online' ? Math.round(performance.now() - t0) : null });
      } catch {
        if (cancelled) return;
        setProxy({ status: 'offline', latencyMs: null, detail: 'unreachable' });
      }
    };

    const tick = () => { void tickStrato().then(tickModelbox); void tickProxy(); void tickGcp(); };
    tick();
    const id = window.setInterval(tick, 30_000);
    return () => {
      cancelled = true;
      window.clearInterval(id);
      herhalingen.forEach((t) => window.clearTimeout(t));
    };
  }, []);

  return (
    <div className="space-y-3">
      <VpsRow label="API box" origin={VPS_API_ORIGIN} state={strato} />
      {VIA_PROXY && (
        <>
          <div style={{ height: 1, background: 'var(--border-subtle)' }} />
          <VpsRow label="Web proxy" origin={proxyAdres(AXE_API_BASIS)} state={proxy} />
        </>
      )}
      <div style={{ height: 1, background: 'var(--border-subtle)' }} />
      <VpsRow label="Ollama box" origin={OLLAMA_HEALTH_URL} state={modelbox} />
      <div style={{ height: 1, background: 'var(--border-subtle)' }} />
      <VpsRow label="MT5 bridge" origin="Strato · 31.70.196.19" state={mt5} />
      {gcpConfigured && (
        <>
          <div style={{ height: 1, background: 'var(--border-subtle)' }} />
          <VpsRow label="GCP" origin="trading-crew ollama" state={gcp} />
        </>
      )}
      <div className="text-[8px] font-mono" style={{ color: 'var(--text-muted)' }}>poll 30s</div>
    </div>
  );
}

const TOOL_CARD_STYLE = { minHeight: 160 } as const;

export function Sidebar() {
  const { leftDrawerOpen, setLeftDrawerOpen, leftPanelOpen, toggleLeftPanel } = useUIStore();
  const isMobile = useIsMobile();
  /* iPad krijgt de lade, Tauri niet.
   *
   * Hier stond `const isCompact = isMobile;` met de opmerking dat de iPad de
   * volle Tauri-schil houdt. Luka, 1 okt 2026: op de iPad vielen de
   * geheugenkolommen buiten beeld en aten ze het canvas van Neural en Terrain
   * op -- die moeten de lade in, net als op de telefoon.
   *
   * `useIsTablet` en niet `isMobile`: dat laatste zou de iPad door het hele
   * telefoonpad sturen (composer, bottom-nav, plaatgeometrie). Deze sluit
   * Tauri dubbel uit: geen `__TAURI_INTERNALS__`, en macOS meldt
   * `pointer: fine`. Dezelfde vlag stuurt `ladeOppervlak` in AppShell, zodat
   * de lade-hosts en PlaatSlotHosts samen omklappen. */
  const isTablet = useIsTablet();
  const isCompact = isMobile || isTablet;
  const opHome = useLocation().pathname === '/';

  const sluitPaneel = () => {
    if (typeof document !== 'undefined' && document.documentElement.dataset.look) {
      delete document.documentElement.dataset.railPinL;
      document.documentElement.dataset.railL = 'dicht';
      return;
    }
    toggleLeftPanel();
  };

  const content = (
    <div className="h-full w-full min-w-0 flex flex-col overflow-hidden">
      {/* axe-railhead: op één plaat is deze onderlijn weer een kolomscheiding.
          De klasse bestaat omdat de regel in axe-look.css een Tailwind-utility
          per element moet verslaan — zelfde patroon als axe-bottomnav. */}
      <div className="axe-railhead px-3 pt-3 pb-2 border-b border-white/5 flex-shrink-0 flex items-center justify-between">
        <div className="flex items-center gap-2">
          <Wrench size={14} style={{ color: 'var(--accent-cyan)' }} />
          <span className="text-[11px] font-semibold tracking-[0.12em] uppercase" style={{ color: 'var(--text-primary)' }}>
            Tools
          </span>
        </div>
        {isCompact ? (
          <button onClick={() => setLeftDrawerOpen(false)} className="p-1 rounded-md hover:bg-white/5" title="Close">
            <X size={16} style={{ color: 'var(--text-muted)' }} />
          </button>
        ) : (
          <button onClick={sluitPaneel} className="p-1 rounded-md hover:bg-white/5" title="Collapse">
            {leftPanelOpen ? <ChevronLeft size={14} style={{ color: 'var(--text-muted)' }} /> : <ChevronRight size={14} style={{ color: 'var(--text-muted)' }} />}
          </button>
        )}
      </div>

      <div className="axe-mobile-drawer-body flex-1 overflow-y-auto overflow-x-hidden px-2.5 pb-3 pt-2 space-y-2">
        {/* Phone TabRail host: the exact same per-tab rail content as Tauri,
            only presented inside the operational Sheet. */}
        {isCompact && <div id="axe-rail-links" className="axe-rail-host" />}
        {/* Telefoon: de linker widgets van de tab die open staat (Neural,
            Terrain), bovenaan deze lade -- zie ladeSloten.ts. */}
        {isCompact && <LadeSlot naam="links" />}
        <div className="axe-mobile-drawer-standard space-y-2">
        <WidgetCard title="THINKTHANKS" icon={<Lightbulb size={12} style={{ color: 'var(--accent-cyan)' }} />}>
          <ThinkThanksWidget />
        </WidgetCard>

        <WidgetCard title="AI CORE SYSTEM" icon={<Activity size={12} style={{ color: 'var(--accent-cyan)' }} />}>
          <AICoreSystemLeft />
        </WidgetCard>

        <WidgetCard title="AI CORE LOGS" icon={<FileCode size={12} style={{ color: 'var(--accent-cyan)' }} />}>
          <div style={TOOL_CARD_STYLE}>
            <AICoreLogs />
          </div>
        </WidgetCard>

        <WidgetCard title="VPS HEALTH" icon={<Server size={12} style={{ color: 'var(--accent-cyan)' }} />}>
          <div style={TOOL_CARD_STYLE}>
            <VpsHealthWidget />
          </div>
        </WidgetCard>

        <WidgetCard title="CODE AGENT" icon={<Code size={12} style={{ color: 'var(--accent-cyan)' }} />}>
          <div style={TOOL_CARD_STYLE}>
            <CodeAgentPanel />
          </div>
        </WidgetCard>

        <WidgetCard title="BROWSER" icon={<Globe size={12} style={{ color: 'var(--accent-cyan)' }} />}>
          <div style={TOOL_CARD_STYLE}>
            <BrowserPanel />
          </div>
        </WidgetCard>

        <WidgetCard title="KIMI TOOLS" icon={<Braces size={12} style={{ color: 'var(--accent-cyan)' }} />}>
          <div style={TOOL_CARD_STYLE}>
            <KimiToolsPanel />
          </div>
        </WidgetCard>
        </div>
      </div>
    </div>
  );

  if (isCompact) {
    return (
      <Sheet open={leftDrawerOpen} onOpenChange={setLeftDrawerOpen}>
        <SheetContent
          side="left"
          className="text-white border-r border-white/5 w-[300px] max-w-[86vw] p-0"
          style={{
            background: 'linear-gradient(180deg, rgba(20,20,24,0.985) 0%, rgba(12,12,15,0.995) 100%)',
            top: isMobile ? 'var(--axe-sat)' : undefined,
            height: isMobile ? 'calc(100dvh - var(--axe-sat))' : undefined,
          }}
        >
          <SheetHeader className="sr-only">
            <SheetTitle>Tools</SheetTitle>
            <SheetDescription>THINKTHANKS, AI Core, logs, VPS Health, Code Agent, Browser, Kimi</SheetDescription>
          </SheetHeader>
          {content}
        </SheetContent>
      </Sheet>
    );
  }

  if (!leftPanelOpen) {
    return (
      <aside className="flex-shrink-0 flex flex-col items-center py-3" style={{ width: '36px' }}>
        <button onClick={toggleLeftPanel} className="p-1.5 rounded-md hover:bg-white/5 mb-2" title="Expand">
          <ChevronRight size={14} style={{ color: 'var(--accent-cyan)' }} />
        </button>
        <div className="w-px h-4 bg-white/10 mb-2" />
        <div className="flex flex-col items-center gap-3">
          <Lightbulb size={14} style={{ color: 'var(--text-muted)' }} />
          <Activity size={14} style={{ color: 'var(--text-muted)' }} />
          <FileCode size={14} style={{ color: 'var(--text-muted)' }} />
          <Server size={14} style={{ color: 'var(--text-muted)' }} />
          <Code size={14} style={{ color: 'var(--text-muted)' }} />
          <Globe size={14} style={{ color: 'var(--text-muted)' }} />
        </div>
        {/* De host bestaat OOK ingeklapt.
            Hij stond alleen in de uitgeklapte tak, en ingeklapt is de normale
            stand -- de balk schuift pas uit als je met de muis naar de rand
            gaat. Daardoor was er meestal geen doel om in te portalen, en
            verdween alles wat een tab hier neerzet: de widgets van Neural,
            Terrain en Architecture kwamen nergens terecht.
            Verborgen, niet weggelaten: een portaal heeft een knoop nodig, geen
            zichtbaarheid. Zodra je de balk uitschuift staat de inhoud er al. */}
        <div id="axe-rail-links" className="axe-rail-host" hidden />
      </aside>
    );
  }

  return (
    // Een kwart breder dan de 240px waar hij op stond. Namen werden afgekapt en
    // widgets stonden op elkaar gepropt; de tab-rail ging al naar 378px en deze
    // bleef achter, waardoor 28 van de 37 tabs de oude smalle balk hielden.
    <aside className="flex-shrink-0 flex flex-col overflow-hidden" style={{ width: 'var(--axe-rail-breedte)' }}>
      {/* Een tab kan hier zijn eigen inhoud in renderen (zie useTabRail).
          Doet hij dat, dan verbergt de CSS de standaardinhoud hieronder --
          met :has() op een leeg vakje, dus zonder staat die uit de pas kan lopen. */}
      <div id="axe-rail-links" className="axe-rail-host" />
      {/* De standaardinhoud hoort bij Home en nergens anders.
        *
        * Deze balk bevat THINKTHANKS, AI CORE SYSTEM, AI CORE LOGS, VPS HEALTH,
        * CODE AGENT, BROWSER en KIMI TOOLS -- en elk van die zeven heeft zijn
        * EIGEN tab. Op alle 27 tabs tonen was dus geen zijbalk maar een kopie
        * van zeven tabs, op elke pagina opnieuw. Vandaar dat elke tab er
        * hetzelfde uitzag en niets zich onderscheidde.
        *
        * Een tab die zelf iets in de rail zet (TabRail) toont dat; een tab die
        * dat niet doet, heeft hier niets te zoeken. Zie de CSS-regel die de
        * lege balk inklapt. */}
      {opHome && (
        <div className="axe-rail-standaard flex-1 min-h-0 flex flex-col overflow-hidden">
          <LadeKaart kant="links">{content}</LadeKaart>
        </div>
      )}
    </aside>
  );
}
