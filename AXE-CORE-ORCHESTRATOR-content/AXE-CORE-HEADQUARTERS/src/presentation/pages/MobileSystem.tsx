/**
 * Canonical phone Home for AXE CORE.
 *
 * Desktop/Tauri keeps its own Home layout. This route owns the phone layout:
 * three Tauri world controls, six real AXE agents around the Core, one chat
 * timeline and the real AXE composer fixed at the bottom.
 */
import { useLayoutEffect, useRef, useState, type RefObject } from 'react';
import { BrainCircuit, ChevronDown, ChevronUp, Mountain, Network, Orbit, X } from 'lucide-react';
import { ProjectionBody } from '@/presentation/components/axe-core/sphere/ProjectionBody';
import { useSphereProjectionStore } from '@/presentation/store/sphereProjectionStore';
import { TelefoonSphere } from '@/presentation/components/axe-core/sphere/TelefoonSphere';
import NeuralBrain from '@/presentation/components/axe-core/NeuralBrain';
import { NeuralMemorySystem } from '@/presentation/components/axe-core/NeuralMemorySystem';
import { RuntimeWorkspace } from '@/presentation/components/axe-core/RuntimeCanvas';
import { ManagerAvatar } from '@/presentation/components/axe-core/ManagerAvatar';
import { MobileComposer } from '@/presentation/components/layout/MobileComposer';
import { MobileChat } from '@/presentation/components/layout/MobileChat';
import { PlaatSlot, SLOT_ID } from '@/presentation/components/layout/PlaatSlots';
import { AXE_AGENTS, agentById, type AxeAgent, type AxeAgentId } from '@/domain/agents/roster';
import { jobLoopt } from '@/domain/tierRouter/axeJobRegels';
import { agentRegel, goedkeuringVanJob } from '@/domain/agentBewustzijn';
import { managerVan } from '@/domain/tierRouter/agentVenster';
import { useAxeJobStore } from '@/presentation/store/axeJobStore';
import { useServerAgents, verversServerAgents } from '@/presentation/components/axe-core/useServerAgents';
import { beslisAgentOk } from '@/application/approvals/beslisAgentOk';
import { GoedkeuringActie } from '@/presentation/components/axe-core/GoedkeuringActie';
import { rijenVoorAgent } from '@/domain/agents/pendingApproval';
import { useCoreViewStore, type CoreView } from '@/presentation/store/coreViewStore';
import { useCoreOnline } from '@/presentation/store/coreStatusStore';
import { useVoiceStore } from '@/presentation/store/voiceStore';

const LEFT: readonly AxeAgentId[] = ['trading', 'developer', 'thinktank'];
// These are actual roster agents — no fake Analyst/Creative/Operator cards.
const RIGHT: readonly AxeAgentId[] = ['northsea', 'wingman', 'companion'];

const WORLDS: ReadonlyArray<{
  id: CoreView;
  label: string;
  icon: typeof BrainCircuit;
}> = [
  { id: 'axe', label: 'AXE Core sphere', icon: Orbit },
  { id: 'neural', label: 'Neural', icon: BrainCircuit },
  { id: 'terrain', label: 'Terrain', icon: Mountain },
  { id: 'runtime', label: 'Architecture', icon: Network },
];

function MobileWorldBar() {
  const coreView = useCoreViewStore(s => s.coreView);
  const setCoreView = useCoreViewStore(s => s.setCoreView);

  return (
    <div
      className="axe-mobile-worldbar mx-auto flex h-9 w-full items-center justify-center gap-1 rounded-[14px] px-1"
      style={{
        background: 'linear-gradient(180deg, rgba(20,20,24,.98), rgba(8,8,10,.99))',
        border: '1px solid rgba(255,255,255,.09)',
        boxShadow: 'inset 0 1px 0 rgba(255,255,255,.05), 0 10px 24px rgba(0,0,0,.30)',
        maxWidth: 176,
      }}
      role="tablist"
      aria-label="AXE worlds"
    >
      {WORLDS.map(({ id, label, icon: Icon }) => {
        const active = coreView === id;
        return (
          <button
            key={id}
            type="button"
            role="tab"
            aria-selected={active}
            title={label}
            onClick={() => setCoreView(active ? 'axe' : id)}
            className="flex size-9 flex-1 items-center justify-center rounded-[10px] transition-transform active:scale-95"
            style={{
              color: active ? 'var(--accent-cyan)' : 'var(--text-secondary)',
              background: active ? 'rgba(34,211,238,.09)' : 'rgba(255,255,255,.025)',
              border: active ? '1px solid rgba(34,211,238,.24)' : '1px solid transparent',
            }}
          >
            <Icon size={15} />
            <span className="sr-only">{label}</span>
          </button>
        );
      })}
    </div>
  );
}

function useAgentJob(agent: AxeAgent) {
  const jobs = useAxeJobStore(s => s.jobs);
  return [...jobs].reverse().find(job => {
    if (!jobLoopt(job.state)) return false;
    if (job.agent === agent.id) return true;
    return agent.tier === 'tier1' && managerVan(job.agent) === agent.id;
  }) ?? null;
}

function AgentTile({ id, onOpenOk }: { id: AxeAgentId; onOpenOk: () => void }) {
  const agent = agentById(id);
  const job = useAgentJob(agent);
  const server = useServerAgents().agents[id];
  const vraag = job?.state === 'waiting' ? goedkeuringVanJob(job) : null;
  const serverWacht = server?.status === 'WAITING_APPROVAL';
  const wacht = !!vraag || serverWacht;
  const state = wacht
    ? 'WAITING'
    : job
      ? 'WORKING'
      : 'IDLE';
  const detail = vraag?.wat
    || (serverWacht ? (server.pendingApproval?.title || server.task?.title || server.reason) : null)
    || (job ? agentRegel(job) : agent.handles);
  const compactLabel = TEGEL_NAAM[agent.id] ?? (agent.kort ?? agent.name);

  return (
    <button
      type="button"
      onClick={wacht ? onOpenOk : undefined}
      className="flex min-h-0 w-full flex-col items-center justify-center overflow-hidden rounded-[11px] px-0.5 py-1 text-center active:scale-[.98]"
      style={{
        background: 'var(--axe-kaart-vlak)',
        border: '1px solid var(--axe-kaart-lijn)',
        borderTopColor: 'var(--axe-kaart-lijn-boven)',
        boxShadow: 'var(--axe-kaart-schaduw)',
      }}
      title={wacht ? (vraag?.tekst || String(detail)) : detail}
      aria-label={`${agent.name}: ${state}${detail ? ` · ${detail}` : ''}`}
    >
      <ManagerAvatar agent={agent} size={20} />
      <span
        className="mt-0.5 max-w-full truncate text-[7px] font-semibold uppercase tracking-[0.02em]"
        style={{ color: 'var(--text-primary)' }}
      >
        {compactLabel}
      </span>
      {(job || serverWacht) && (
        <span
          className="mt-0.5 max-w-full truncate px-0.5 text-[7px] leading-tight"
          style={{ color: wacht ? 'var(--warning)' : 'var(--text-secondary)' }}
        >
          {detail}
        </span>
      )}
    </button>
  );
}

/** Drie tegels van vaste hoogte, boven en onder tegen de rand van het vak, de bol in het midden. */
const AGENT_KOLOM = { gridTemplateRows: 'repeat(3, minmax(0, 58px))', alignContent: 'space-between' } as const;

/** The tiles are ~50px wide; these three names do not fit at 8px and used to end in "…". */
const TEGEL_NAAM: Partial<Record<AxeAgentId, string>> = { developer: 'Dev', thinktank: 'Think', companion: 'Comp' };

const CHAT_KEY = 'axe_mobile_chat_open';

/** Staat het gesprek open? Onthouden per apparaat; standaard open. */
function useChatOpen(): [boolean, (open: boolean) => void] {
  const [open, setOpen] = useState(() => {
    try { return localStorage.getItem(CHAT_KEY) !== '0'; } catch { return true; }
  });
  const zet = (v: boolean) => {
    setOpen(v);
    try { localStorage.setItem(CHAT_KEY, v ? '1' : '0'); } catch { /* alleen niet onthouden */ }
  };
  return [open, zet];
}

/**
 * Wat AXE op Home zet (een kaart met plaatsen, een document, een grafiek) neemt op de telefoon de plek van
 * het gesprek in, met een kruisje terug. De bol en de agents blijven staan. Tot 9 okt rendeerde de
 * telefoon-Home geen projecties: AXE zei "ik laat het zien" en er verscheen niets.
 */
function MobileProjection() {
  const payload = useSphereProjectionStore(s => s.payload);
  const dismissAll = useSphereProjectionStore(s => s.dismissAll);
  if (!payload) return null;
  return (
    <div
      className="axe-mobile-edge axe-mobile-projectie my-1.5 flex w-full min-h-0 flex-1 flex-col overflow-hidden rounded-[20px]"
      style={{ background: 'rgba(5,8,13,.92)', border: '1px solid rgba(255,255,255,.1)' }}
      role="region"
      aria-label={`On Home: ${payload.title}`}
    >
      <div className="flex h-11 flex-none items-center gap-2 px-3">
        <div className="min-w-0 flex-1">
          <div className="truncate text-[13px] font-semibold" style={{ color: 'var(--text-primary)' }}>{payload.title}</div>
          {payload.subtitle && <div className="truncate text-[11px]" style={{ color: 'var(--text-secondary)' }}>{payload.subtitle}</div>}
        </div>
        <button
          type="button"
          onClick={() => dismissAll()}
          aria-label="Close and go back to the chat"
          className="flex size-9 flex-none items-center justify-center rounded-full active:opacity-60"
          style={{ border: '1px solid rgba(255,255,255,.14)', color: 'var(--text-primary)' }}
        >
          <X size={16} />
        </button>
      </div>
      <div className="relative min-h-0 flex-1">
        <ProjectionBody payload={payload} />
      </div>
    </div>
  );
}

function MobileOkKaart({ id, onSluit }: { id: AxeAgentId; onSluit: () => void }) {
  const agent = agentById(id);
  const job = useAgentJob(agent);
  const server = useServerAgents().agents[id];
  const vraag = job?.state === 'waiting' ? goedkeuringVanJob(job) : null;
  const wat = vraag?.wat || server?.pendingApproval?.wat || server?.pendingApproval?.title || server?.task?.title || 'Needs your OK';
  const waarom = vraag?.waarom || server?.pendingApproval?.waarom || server?.pendingApproval?.detail || '';
  const rijen = rijenVoorAgent(server);
  const fallback = [{
    id: server?.pendingApproval?.id || job?.approvalId || `phone-ok-${id}`,
    taskId: job?.taskId || server?.task?.id || '',
    wat,
    waarom,
  }];
  return (
    <div
      className="axe-mobile-edge mb-1.5 rounded-[14px] px-3 py-2"
      style={{ background: 'var(--axe-kaart-vlak)', border: '1px solid var(--axe-kaart-lijn)' }}
      data-axe-mobile-ok
    >
      <p className="text-[11px] font-semibold" style={{ color: agent.accent }}>{agent.name}</p>
      <GoedkeuringActie
        touch
        rijen={rijen.length ? rijen : fallback}
        onBeslis={(rij, akkoord) => {
          void beslisAgentOk({
            akkoord,
            agent: server,
            job,
            rij: rij.taskId ? rij : null,
            reden: akkoord ? 'Approved on phone.' : 'Declined on phone.',
          }).then((ok) => {
            if (ok && job) useAxeJobStore.getState().patch(job.id, { state: akkoord ? 'running' : 'failed' });
            verversServerAgents();
          });
          onSluit();
        }}
      />
      <button type="button" onClick={onSluit} className="mt-1 rounded-lg px-2 py-1 text-[10px]" style={{ color: 'var(--text-muted)' }}>Close</button>
    </div>
  );
}

function CoreHome() {
  const [chatOpen, setChatOpen] = useChatOpen();
  const [okAgent, setOkAgent] = useState<AxeAgentId | null>(null);
  const projecteert = useSphereProjectionStore(s => s.payload !== null);
  const laatste = useVoiceStore(s => s.conversation[s.conversation.length - 1]);
  // Zelfde bron als de desktop-Home: installCoreStatus. Zie coreStatusStore.
  const coreOnline = useCoreOnline();

  return (
    <>
      <section
        className="axe-mobile-edge grid w-full flex-none gap-2"
        style={{
          height: 'clamp(188px, 26dvh, 238px)',
          gridTemplateColumns: 'clamp(46px, 13.6vw, 52px) minmax(0, 1fr) clamp(46px, 13.6vw, 52px)',
        }}
        aria-label="AXE Core en agents"
      >
        <div className="grid min-h-0 justify-items-start gap-2 py-1" style={AGENT_KOLOM}>
          {LEFT.map(id => <AgentTile key={id} id={id} onOpenOk={() => setOkAgent(id)} />)}
        </div>

        <button
          type="button"
          onClick={() => useCoreViewStore.getState().setCoreView('axe')}
          className="relative min-h-0 overflow-hidden rounded-[22px]"
          aria-label="AXE Core Home"
        >
          {/* Alleen in de lichte stand zichtbaar (axe-look.css): een zachte donkere lens, zodat de
              AXE-sphere niet in een lichte wallpaper wegvalt. */}
          <div className="axe-bol-lens absolute inset-x-0 top-0 bottom-8" aria-hidden="true" />
          <div className="absolute inset-x-0 top-0 bottom-8">
            {/* WebGL, op de schermpixels en in het midden van dit vak (Luka, 2 okt).
                Zonder WebGL tekent hij AxeCoreSphere telefoon. */}
            <TelefoonSphere />
          </div>
          {/* Eén regel: bolletje + AXE CORE, op de plek en in de maat waar
              READY stond. De grote AXE CORE-kop eronder is weg (Luka, 27 sep). */}
          <div className="absolute inset-x-0 bottom-0 flex flex-col items-center">
            <span className="flex items-center gap-1.5 text-[9px] tracking-[0.12em]" style={{ color: 'var(--text-secondary)' }}>
              <span
                className="size-2 rounded-full"
                style={{
                  background: coreOnline === null ? 'var(--text-muted)' : coreOnline ? 'var(--success)' : 'var(--error)',
                  boxShadow: coreOnline === null ? 'none' : `0 0 10px ${coreOnline ? 'var(--success)' : 'var(--error)'}`,
                }}
              />
              AXE CORE · {coreOnline === null ? 'CHECKING' : coreOnline ? 'ONLINE' : 'OFFLINE'}
            </span>
          </div>
        </button>

        <div className="grid min-h-0 justify-items-end gap-2 py-1" style={AGENT_KOLOM}>
          {RIGHT.map(id => <AgentTile key={id} id={id} onOpenOk={() => setOkAgent(id)} />)}
        </div>
      </section>
      {okAgent && <MobileOkKaart id={okAgent} onSluit={() => setOkAgent(null)} />}

      {/* De bol en de agents staan vast bovenin (de sectie hierboven heeft een eigen hoogte); alleen dit
          vak gaat open of dicht. Dicht blijft er een smalle balk boven de composer, met de laatste
          regel, en de ruimte erboven blijft leeg voor de wallpaper. */}
      {projecteert ? (
        <MobileProjection />
      ) : chatOpen ? (
        <div
          className="axe-mobile-edge my-1.5 flex w-full min-h-0 flex-1 flex-col overflow-hidden rounded-[20px]"
          style={{
            background: 'rgba(5,8,13,.30)',
            border: '1px solid rgba(255,255,255,.045)',
            backdropFilter: 'blur(8px)',
          }}
        >
          <button
            type="button"
            onClick={() => setChatOpen(false)}
            aria-label="Collapse chat"
            className="flex h-6 w-full flex-none items-center justify-center active:opacity-60"
            style={{ color: 'var(--text-muted)' }}
          >
            <ChevronDown size={16} />
          </button>
          <MobileChat />
        </div>
      ) : (
        <>
          <div className="min-h-0 flex-1" aria-hidden="true" />
          <button
            type="button"
            onClick={() => setChatOpen(true)}
            aria-label="Expand chat"
            className="axe-mobile-edge my-1.5 flex h-9 w-full flex-none items-center gap-2 rounded-[16px] px-3 text-left active:opacity-70"
            style={{
              background: 'rgba(5,8,13,.30)',
              border: '1px solid rgba(255,255,255,.045)',
              backdropFilter: 'blur(8px)',
              color: 'var(--text-secondary)',
            }}
          >
            <span className="text-[10px] font-semibold uppercase tracking-[0.08em]" style={{ color: 'var(--text-muted)' }}>Chat</span>
            <span className="min-w-0 flex-1 truncate text-[12px]">{laatste?.text?.replace(/\s+/g, ' ').trim() ?? ''}</span>
            <ChevronUp size={16} className="flex-none" style={{ color: 'var(--text-muted)' }} />
          </button>
        </>
      )}
    </>
  );
}

/**
 * De wereld over de hele plaat (Luka, 28 sep): geen vak tussen de knoppen en de
 * composer meer, maar Neural, Terrain of Architecture als de plaat zelf, met de
 * wereldknoppen erboven en de composer eronder. De schil zet het slot 'wereld'
 * neer (AppShell); de zijwidgets van de wereld staan in de laden (ladeSloten).
 */
const ARCHITECTUUR_VRIJ = {
  position: 'absolute',
  inset: 'var(--wereld-vrij-boven, 0px) 0 var(--wereld-vrij-onder, 0px) 0',
  height: 'auto',
} as const;

function WorldSurface({ view }: { view: Exclude<CoreView, 'axe'> }) {
  // `relative isolate` is geen opmaak maar de rand: Terrain (.axe-neural-embed)
  // staat absolute en hoort binnen deze laag te blijven. Zonder rand lag zijn
  // canvas over de wereldknoppen (28 sep, 13..787 over de balk).
  return (
    <PlaatSlot slot="wereld">
      {/* Architecture is plat en heeft geen draaiende camera: die ligt precies in
          de vrije ruimte, dus in het midden, met zijn cijferstrook boven de
          composer. Neural en Terrain vullen de plaat en leggen hun midden zelf
          goed (wereldBeeld.ts). */}
      <div className="relative isolate h-full w-full" style={view === 'runtime' ? ARCHITECTUUR_VRIJ : undefined}>
        {view === 'neural' && <NeuralBrain />}
        {view === 'terrain' && <NeuralMemorySystem />}
        {view === 'runtime' && <RuntimeWorkspace />}
      </div>
    </PlaatSlot>
  );
}

/**
 * Zet op het wereldslot hoeveel pixels de wereldknoppen boven en de composer
 * onder innemen. Een 3D-wereld legt zijn midden dan in wat vrij is en kiest
 * een afstand waarop hij past (wereldBeeld.ts). Verandert het, dan krijgt het
 * slot een 'wereldvrij'-seintje -- zijn eigen maat verandert daarbij niet.
 */
function useVrijeRuimteOpWereld(balk: RefObject<HTMLElement | null>, composer: RefObject<HTMLElement | null>) {
  useLayoutEffect(() => {
    let vorige = '';
    const meet = () => {
      const slot = document.getElementById(SLOT_ID.wereld);
      const b = balk.current, c = composer.current;
      if (!slot || !b || !c) return;
      const s = slot.getBoundingClientRect();
      const boven = Math.max(0, Math.round(b.getBoundingClientRect().bottom - s.top));
      const onder = Math.max(0, Math.round(s.bottom - c.getBoundingClientRect().top));
      // De wereldbalk zelf, zodat een zoekbalk eronder (Neural) even groot is.
      const wb = b.querySelector('.axe-mobile-worldbar')?.getBoundingClientRect();
      const nu = `${boven}/${onder}/${wb ? `${Math.round(wb.width)}x${Math.round(wb.height)}` : ''}`;
      if (nu === vorige) return;
      vorige = nu;
      slot.style.setProperty('--wereld-vrij-boven', `${boven}px`);
      slot.style.setProperty('--wereld-vrij-onder', `${onder}px`);
      if (wb && wb.width > 0) {
        slot.style.setProperty('--wereld-balk-breedte', `${Math.round(wb.width)}px`);
        slot.style.setProperty('--wereld-balk-hoogte', `${Math.round(wb.height)}px`);
      }
      slot.dispatchEvent(new Event('wereldvrij'));
    };
    meet();
    const ro = new ResizeObserver(meet);
    if (balk.current) ro.observe(balk.current);
    if (composer.current) ro.observe(composer.current);
    window.addEventListener('resize', meet);
    return () => { ro.disconnect(); window.removeEventListener('resize', meet); };
  }, [balk, composer]);
}

export default function MobileSystem() {
  const coreView = useCoreViewStore(s => s.coreView);
  const wereld = coreView !== 'axe';
  const balkRef = useRef<HTMLDivElement | null>(null);
  const composerRef = useRef<HTMLDivElement | null>(null);
  useVrijeRuimteOpWereld(balkRef, composerRef);

  // Keep this explicit so a roster edit cannot silently turn the six phone
  // tiles into made-up placeholders.
  const missing = [...LEFT, ...RIGHT].filter(id => !AXE_AGENTS.some(a => a.id === id));
  if (missing.length) {
    console.warn('[AXE mobile] missing roster agents:', missing);
  }

  return (
    <div
      className="axe-mobile-home axe-mobile-v3 relative z-[1] mx-auto flex h-full min-h-0 w-full max-w-md flex-col overflow-y-auto overflow-x-hidden pb-[2px]"
      data-axe-mobile="v3"
      style={{
        paddingTop: 0,
        paddingBottom: 0,
        touchAction: 'manipulation',
        // Met een wereld open is het midden van de wereld: slepen en knijpen
        // gaan erdoorheen. Alleen de balk en de composer vangen nog tikken.
        pointerEvents: wereld ? 'none' : undefined,
      }}
    >
      {/* AppShell owns the hamburger + light/dark buttons. Keeping them there
          prevents the duplicate controls/composers that caused the two
          different mobile renders. */}
      {/* overflow-y-auto i.p.v. overflow-hidden (4 dec, Luka's screenshot):
          in een klein los venstertje (~190pt hoog) is balk 48px + tegelvak
          min 188px + composer meer dan het venster, en met overflow-hidden
          viel de composer onder de rand af -- onbereikbaar. Op de telefoon
          past de inhoud in 100dvh, dus daar verschijnt nooit een balk; alleen
          een te klein venster kan nu scrollen tot de composer. */}
      {/* Boven elke wereld: de weg terug mag nooit onder een canvas liggen. */}
      {/* mb-3 (12px) i.p.v. mb-2: de zwevende hamburger en bel+look van
          AppShell hangen op top+10 met hoogte 36 -- hun onderrand is 46px
          onder de plaatrand. Met mb-2 begon de eerste tegelrij op 44px en
          lag de chrome er 2-4px overheen, ook op de telefoon zelf. Nu
          begint de rij op 48px: vrij van de chrome bij elke hoogte. */}
      <div
        ref={balkRef}
        className="relative z-[5] mb-3 grid w-full flex-none items-center"
        style={{ gridTemplateColumns: '58px minmax(0, 1fr) 88px', pointerEvents: 'auto' }}
      >
        <span aria-hidden="true" />
        <MobileWorldBar />
        <span aria-hidden="true" />
      </div>

      {wereld
        ? (
          <>
            <div className="min-h-0 flex-1" aria-hidden="true" />
            <WorldSurface view={coreView} />
          </>
        )
        : <CoreHome />}

      <div ref={composerRef} className="axe-mobile-edge mt-auto w-full flex-none" style={{ pointerEvents: 'auto' }}>
        <MobileComposer />
      </div>
    </div>
  );
}
