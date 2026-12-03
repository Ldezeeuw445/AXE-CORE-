import { useEffect } from 'react';
import { AxeStatusOrb } from '@/presentation/components/layout/AxeStatusOrb';
import { motion, AnimatePresence } from 'framer-motion';
import { useCoreViewStore } from '@/presentation/store/coreViewStore';
import type { CoreStatus } from '@/presentation/components/axe-core/HolographicSphere';
import { SphereStage } from '@/presentation/components/axe-core/sphere/SphereStage';
import { AxeCoreSphere } from '@/presentation/components/axe-core/sphere/AxeCoreSphere';
import { AgentVensters } from '@/presentation/components/axe-core/AgentVensters';
import { HomeLiveDashboard } from '@/presentation/components/axe-core/HomeLiveDashboard';
import { useHeeftPlaat } from '@/presentation/components/axe-core/sceneBackdrop';
import { RuntimeWorkspace } from '@/presentation/components/axe-core/RuntimeCanvas';
import NeuralBrain from '@/presentation/components/axe-core/NeuralBrain';
import { NeuralMemorySystem } from '@/presentation/components/axe-core/NeuralMemorySystem';
import { LiveIndicator } from '@/presentation/components/shared/LiveIndicator';
import { useVoiceStore } from '@/presentation/store/voiceStore';
import { useIsMobile } from '@/presentation/hooks/use-mobile';
import { useSphereProjectionStore } from '@/presentation/store/sphereProjectionStore';
import { buildStamp, buildStampLine, buildLooksStale } from '@/domain/buildStamp';
import { BezigVlag } from '@/presentation/components/layout/zweef/BezigVlag';
import { useCoreOnline } from '@/presentation/store/coreStatusStore';
import { useAxeJobStore } from '@/presentation/store/axeJobStore';
import { homeLiveStand } from '@/domain/homeLive';
import { useServerAgents } from '@/presentation/components/axe-core/useServerAgents';
import { coreStandVan } from '@/presentation/pages/coreStand';

const cv = { hidden: { opacity: 0 }, visible: { opacity: 1, transition: { staggerChildren: 0.04, delayChildren: 0.15 } } };
const iv = { hidden: { opacity: 0, y: 14 }, visible: { opacity: 1, y: 0, transition: { duration: 0.3, ease: [0.16, 1, 0.3, 1] as never } } };



/* Twaalf uur. Niet als "hier hoort een nieuwe bouw te staan" -- een bouw van
   vorige week is volkomen normaal als er niets veranderd is. Dit is voor de
   sessie waarin je WEL aan het bouwen bent en het scherm niet meebeweegt: dan
   is een bouw van gisteren het antwoord. */
const BOUW_OUD_NA = 12 * 60 * 60 * 1000;

export default function Home() {
  const isMobile = useIsMobile();
  /* Eén keer lezen, niet elke render: het is een constante die bij de bouw is
     ingebakken. De leeftijd wordt dus niet live bijgewerkt -- dat hoeft ook
     niet, want hij verandert alleen als je herstart, en dan is dit een nieuwe
     mount met een nieuwe waarde. */
  const bouw = buildStamp();
  const bouwRegel = buildStampLine(bouw);
  const bouwOud = buildLooksStale(bouw, BOUW_OUD_NA);
  const voice = useVoiceStore();
  const spherePhase = useSphereProjectionStore(s => s.phase);
  const spherePayload = useSphereProjectionStore(s => s.payload);
  const coreView = useCoreViewStore(s => s.coreView);
  const setCoreView = useCoreViewStore(s => s.setCoreView);
  const opPlaat = useHeeftPlaat();
  /* De knop staat in de schil, dus de stand ook. Twee plekken die allebei
     bijhouden of het paneel open is, lopen gegarandeerd uit elkaar. */
  // Eén bron voor "draait de backend": installCoreStatus pollt, iedereen leest.
  // Hier stond een eigen useEffect met een eigen interval van 60 s, net als in
  // de zijbalk, de telefoon-Home en Settings -- vier klokken die niet gelijk
  // liepen, dus vier antwoorden.
  const coreOnline = useCoreOnline();

  // Any living-display project → force Core view so SphereStage is visible
  useEffect(() => {
    if (spherePhase === 'opening' || spherePhase === 'projecting') {
      setCoreView('axe');
    }
  }, [spherePhase, spherePayload?.id]);

  useEffect(() => {
    const onLiving = () => setCoreView('axe');
    window.addEventListener('axe-living-display', onLiving);
    return () => window.removeEventListener('axe-living-display', onLiving);
  }, []);

  /* De chatplaat blijft staan, ook op Neural en Terrain.
   *
   * Hier stond het omgekeerde: die twee klapten de plaat dicht, met als reden
   * dat ze "full memory explorers (sidebars, composer, depth control)" zijn en
   * anders geen ruimte hebben. Die reden is vervallen -- hun eigen zijpanelen
   * staan nu uit, want de shell heeft links en rechts al widgets. Wat overblijft
   * is de scene met een composer bovenin en een depth-regelaar onderin, en dat
   * past prima boven een open plaat.
   *
   * De depth-regelaar houdt afstand via --axe-chat-onder, de maat die
   * AxeShellChrome meet. Dus de plaat mag open of dicht staan zonder dat er
   * iets overheen valt.
   *
   * Het effect zelf is weg in plaats van omgedraaid: de plaat dwingend OPEN
   * zetten zou net zo fout zijn. Of de chat open staat is jouw keuze, niet iets
   * dat een tab voor je omzet. */





  // Any living-display project → force Core view so SphereStage is visible


  // Twee losse selectors, nooit een object: zustand 5 ziet een vers object als
  // een nieuwe waarde en dan hertekent dit scherm zichzelf eindeloos.
  const jobs = useAxeJobStore((s) => s.jobs);
  const server = useServerAgents();
  const live = homeLiveStand({ agents: server.agents, jobs, extraGoedkeuringen: server.approvals.map((a) => ({
    id: a.id, task_id: a.task_id, wat: a.wat, waarom: a.waarom, title: a.title, detail: a.detail,
  })) });
  const coreStatus: CoreStatus = coreStandVan(voice.voiceStatus, !!voice.pendingExec, {
    lopend: live.werkend, wacht: live.goedkeuringen.length,
  });






  /* 58px, de maat uit de demo. Dit stond op 34 -- en omdat de plaat h-full is,
     bepaalt deze wrapper de hoogte, niet de CSS erbinnen. Een balk van 34px met
     tekst erin is geen balk meer maar een streepje. */
  /* 72px. De demo staat op 58, maar op die hoogte is er met de padding weg
     nauwelijks plaat over: je ziet de tekst en niet het gerookte glas eronder.
     Hoger is hier niet "anders dan de demo" maar het punt van de demo -- dat je
     het materiaal ziet. */

  /* 25 nov: de core-stand als tegel in de kopstrook van Home (desktop). Zelfde
     afleiding als het hoekbadge, dat op de telefoon blijft staan. */
  const kern = (() => {
    const lastMsg = voice.conversation[voice.conversation.length - 1];
    const hasError = lastMsg?.role === 'axe' && lastMsg?.provider === 'error';
    const druk: Partial<Record<CoreStatus, string>> = {
      'awaiting-approval': 'Approval', listening: 'Listening', thinking: 'Thinking', speaking: 'Speaking',
    };
    const label = druk[coreStatus]
      ?? (hasError || coreOnline === false ? 'Offline' : coreOnline === true ? 'Online' : 'Checking');
    const kleur = hasError || coreOnline === false ? 'var(--error)' : 'var(--text-primary)';
    return { label, kleur };
  })();

  return (
    /* Volle breedte, niet de tabruimte.
       Elke andere pagina staat ingesprongen zoals het browservak. Home niet:
       de 3D-scene loopt door tot het glas, en zodra hij inspringt zie je de
       afgeronde rand van .axe-scene als een lijn dwars over de plaat. Die was
       er nooit, en hij hoort er ook niet. */
    <>
    <motion.div className="flex flex-col h-full overflow-hidden" variants={cv} initial="hidden" animate="visible">
      <motion.div variants={iv} className="flex-1 min-h-0">
        <div
          className="axe-scene axe-home-v3 h-full relative rounded-2xl overflow-hidden"
          data-axe-home="v3"
          data-axe-home-view={coreView}
          style={{ backgroundColor: 'var(--bg-base)' }}
        >

          {/* 25 nov: op desktop staan core-stand en bouw als tegels in de
              kopstrook (HomeLiveDashboard); dit hoekbadge alleen nog op mobiel. */}
          {isMobile && <div className="axe-home-status absolute top-4 left-4 flex items-center gap-2 z-20 over-canvas-group">
            {(() => {
              const lastMsg = voice.conversation[voice.conversation.length - 1];
              const hasError = lastMsg?.role === 'axe' && lastMsg?.provider === 'error';
              // "Is there anything that can answer?" — not "is a Primary set?".
              //
              // This read !!primarySlot || routingLog.length, so switching the
              // Primary slot off (which is now allowed on purpose) made the
              // badge say NO AI on a machine where Ollama answered in 184ms and
              // OpenRouter in 180ms. The whole point of the fallback chain is
              // that no single slot decides whether AXE works, so the badge must
              // not be tied to one either.
              const hasProvider = !!voice.primarySlot
                || !!voice.fallback1Slot || !!voice.fallback2Slot || !!voice.fallback3Slot
                || voice.routingLog.length > 0;
              const statusLabel: Partial<Record<CoreStatus, string>> = {
                'awaiting-approval': 'AWAITING APPROVAL', listening: 'LISTENING', thinking: 'THINKING', speaking: 'SPEAKING',
              };
              const statusColor: Partial<Record<CoreStatus, string>> = {
                'awaiting-approval': 'rgb(251,146,60)', listening: 'var(--accent-cyan)', thinking: '#a78bfa', speaking: 'var(--accent-cyan)',
              };
              const label = statusLabel[coreStatus]
                ?? (hasError || coreOnline === false ? 'CORE OFFLINE' : coreOnline === true ? 'CORE ONLINE' : 'CHECKING');
              const color = statusColor[coreStatus]
                ?? (hasError || coreOnline === false ? 'var(--error)' : coreOnline === true ? 'var(--accent-cyan)' : 'var(--text-muted)');
              const dotColor = statusColor[coreStatus]
                ?? (hasError || coreOnline === false ? 'var(--error)' : coreOnline === true ? 'var(--success)' : 'var(--text-muted)');
              /* Het stipje zei alleen DAT er iets was; de orb zegt WAT. Zelfde
                 teken als het midden van de onderbalk, hier op 20px. */
              const orbStatus = coreStatus === 'listening' ? 'listening'
                : coreStatus === 'speaking' ? 'speaking'
                  : coreStatus === 'thinking' || coreStatus === 'awaiting-approval' ? 'processing'
                    : 'idle';
              return (<>
                <AxeStatusOrb size={20} status={orbStatus} werk={{ schrijft: coreStatus === 'thinking', fout: hasError }} />
                <span className="text-xs-custom font-mono-data" style={{ color }}>{label}</span>
              </>);
            })()}
          </div>}

          {/* Hier stond een debug-pil ("map · New York") op top-12, achter de
              kopbalk: het blauwe knopje dat Luka zag maar niet kon lezen (9 okt).
              Wat er op Home staat zegt het onderschrift onder de projectie. */}


          {/* Welke bouw hier draait.
       *
       * Hier stond `v5.0`, met de hand ingetypt, en dat antwoordde niets: het
       * getal veranderde nooit. De vraag die je hier echt stelt is "is mijn
       * rebuild binnengekomen" -- en die is vandaag drie keer gesteld zonder
       * dat de app hem kon beantwoorden.
       *
       * domain/buildStamp bestond al, met tests, en werd door geen enkel
       * scherm gelezen. Het stond zelfs niet op de dode-code-lijst, want die
       * kijkt of een naam ELDERS voorkomt en dat deed hij: in zijn eigen test.
       *
       * Wel leesbaar, niet opdringerig: het watermerk stond op alpha 0.12 en
       * dat is precies te zwak om een commit uit te lezen. Wordt de bouw oud
       * terwijl je aan het bouwen bent, dan kleurt de TEKST (wet 10: kleur zit
       * in de letters, nooit in een vlak). */}
          {/* 25 nov: de bouwregel staat nu als tegel "Build" in de kopstrook. */}

          {/* SphereStage ALWAYS mounted on Home — never unmount on view switch
              De hoogte is --axe-bol-vak: de afstand tot de chatplaat zoals die
              was toen de plaat OPEN stond. Met `inset-0` vulde dit vak de hele
              pagina, dus zakte de bol mee zodra je de chat inklapte. Hij hoort
              op zijn plek te blijven; alleen de plaat eronder beweegt.
              Terugval op 100% voor het eerste frame, vóór de eerste meting. */}
          <div
            className="axe-home-bolvak absolute top-0 left-0 right-0"
            style={{ height: 'var(--axe-bol-vak, calc(100% - var(--axe-chat-onder, 280px)))' }}
          >
            <div
              className="absolute inset-0"
              style={{
                opacity: coreView === 'axe' ? 1 : 0,
                pointerEvents: coreView === 'axe' ? 'auto' : 'none',
                zIndex: coreView === 'axe' ? 10 : 0,
              }}
            >
              {/* Op de plaat onze canvas-sphere, daarbuiten de Three-versie.
                  Die stapelt bloom en additief gemengde halo's: dat werkt op
                  zwart, maar slaat dicht op een lichte plaat en dan verdwijnt
                  de vorm in de gloed. Beide blijven bestaan. */}
              {/* Altijd het podium, zodat alles wat AXE laat zien (kaart, web,
                  bestand, grafiek) ook op de plaat verschijnt; alleen de bol
                  eronder verschilt. */}
              {/* Telefoon: het podium over de hele pagina, zoals altijd.
                  Desktop (3 dec): het podium staat in het AXE Core-vak van het
                  raster, met de echte sphere in rust; Reality Studio ernaast. */}
              {isMobile && (
                <SphereStage
                  status={coreStatus}
                  bol={opPlaat ? <AxeCoreSphere midden /> : undefined}
                  agenten={live.werkend}
                  goedkeuringen={live.goedkeuringen.length}
                />
              )}
              {/* Telefoon: wie AXE aan het werk heeft, rond de core. */}
              {isMobile && <AgentVensters />}
              {!isMobile && <HomeLiveDashboard
                  kern={kern}
                  bouw={{ commit: bouw?.commit ?? null, regel: bouwRegel, oud: bouwOud }}
                  sphere={(
                    <SphereStage
                      status={coreStatus}
                      bol={opPlaat ? <AxeCoreSphere midden /> : undefined}
                      agenten={live.werkend}
                      goedkeuringen={live.goedkeuringen.length}
                      echteBol
                    />
                  )}
                />}
            </div>
          {/* De drie weergaven vullen het HELE vak, niet alleen het stuk boven
              de chatplaat.

              Ze stonden in het bol-vak (`--axe-bol-vak`), dat met opzet stopt
              waar de chat begint -- die maat bestaat zodat de bol niet meezakt
              als je de plaat inklapt. Voor een terrein is dat precies verkeerd:
              dan krijgt de scene een onzichtbaar kader, en bij inzoomen loopt
              hij tegen een rand aan in plaats van gewoon door.

              Vol dus, en onder de composer door. De panelen erin houden zelf
              afstand tot de chatplaat via --axe-chat-onder; de SCENE hoeft dat
              niet, want daar kijk je doorheen. */}
            <AnimatePresence>
              {coreView === 'runtime' && (
                <motion.div key="arch" initial={{ opacity: 0 }} animate={{ opacity: 1 }} exit={{ opacity: 0 }} transition={{ duration: 0.25 }} className="absolute inset-0 z-10">
                  <RuntimeWorkspace />
                </motion.div>
              )}
              {coreView === 'neural' && (
                <motion.div key="neural" initial={{ opacity: 0 }} animate={{ opacity: 1 }} exit={{ opacity: 0 }} transition={{ duration: 0.25 }} className="absolute inset-0 z-10">
                  <NeuralBrain />
                </motion.div>
              )}
              {coreView === 'terrain' && (
                <motion.div key="terrain" initial={{ opacity: 0 }} animate={{ opacity: 1 }} exit={{ opacity: 0 }} transition={{ duration: 0.25 }} className="absolute inset-0 z-10">
                  <NeuralMemorySystem />
                </motion.div>
              )}
            </AnimatePresence>

          </div>
        </div>
      </motion.div>


    </motion.div>
    {/* Buiten de motion.div: framer zet er een transform op en dat zou de
        laag aan de scene binden in plaats van aan het venster. */}
    <BezigVlag />
    </>
  );
}
