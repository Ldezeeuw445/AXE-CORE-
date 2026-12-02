/**
 * De desktop-pet: het AXE-driehoekje, los op het bureaublad.
 *
 * Eigen randloos transparant venster (zwevendeVensters.ts, type 'pet'), zodat
 * hij óver andere apps heen kan en op elke Space zichtbaar is.
 *
 * Gedrag:
 *  - zijn gezicht volgt wat AXE doet: hij pollt dezelfde twee bronnen als de
 *    notch (open taken en pending approvals) en zet die om via
 *    beoordeelNotch — dus "werkt", "wacht op jou" en "geen verbinding" zie je
 *    zonder de app te openen;
 *  - een klik opent de notch om te praten — wacht er iets óp je, dan meteen
 *    op die vraag (petKlikDoel);
 *  - dubbelklik haalt het hoofdvenster naar voren;
 *  - rechtsklik geeft een klein menu (praten / openen / verbergen);
 *  - slepen verplaatst hem (OS-sleep vanaf 6 px); zijn plek en aan/uit-worden
 *    onthouden.
 */
import { useEffect, useRef, useState } from 'react';
import { AxeGezicht, type Stemming } from '@/presentation/components/axe-core/AxeGezicht';
import { isTauriRuntime, vpsAuthHeaders, VPS_API_ORIGIN } from '@/infrastructure/config/apiUrl';
import { listPendingApprovals } from '@/infrastructure/gateways/axeCoreApiService';
import { beoordeelNotch, type NotchToestand } from '@/domain/overlay/notchLeven';
import {
  PET_ACTIE_MS,
  PET_BALLON_MS,
  PET_BLIJ_MS,
  PET_STATUS_MS,
  PET_VENSTER_B,
  PET_VENSTER_H,
  bewaarPetAan,
  idleWachtMs,
  isSleep,
  kiesIdleActie,
  petBallon,
  petKlikDoel,
  petStemming,
  type PetIdleActie,
} from '@/domain/overlay/petVenster';
import { bewaarFrame, openZwevend } from '@/infrastructure/gateways/zwevendeVensters';
import './FloatPet.css';

/** Aantal lopende taken, mét of de VPS antwoordde — een lege lijst en een
 *  dode server mogen er niet hetzelfde uitzien (dezelfde les als bij de
 *  notch: "niets te doen" naast een uur oude data is de ergste melding). */
async function telOpenTaken(): Promise<{ ok: boolean; n: number }> {
  try {
    const url = `${VPS_API_ORIGIN}/tasks?limit=12`;
    const r = await fetch(url, { headers: { ...vpsAuthHeaders(url) } });
    if (!r.ok) return { ok: false, n: 0 };
    const data = (await r.json()) as { tasks?: Array<{ status?: string }> };
    const n = (data.tasks || []).filter((t) => /running|queued|active|in_progress|waiting/i.test(String(t.status || ''))).length;
    return { ok: true, n };
  } catch {
    return { ok: false, n: 0 };
  }
}

/** Ook approvals: ok=false betekent "weet het niet", niet "niets open". */
async function telApprovals(): Promise<{ ok: boolean; n: number }> {
  try {
    return { ok: true, n: (await listPendingApprovals(12)).length };
  } catch {
    return { ok: false, n: 0 };
  }
}

export default function FloatPet() {
  const [blij, zetBlij] = useState(false);
  const [toestand, zetToestand] = useState<NotchToestand>('rust');
  const [uitleg, zetUitleg] = useState('AXE');
  const [menu, zetMenu] = useState<{ x: number; y: number } | null>(null);
  const [actie, zetActie] = useState<PetIdleActie | null>(null);
  const [ballon, zetBallon] = useState<string | null>(null);
  const [hover, zetHover] = useState(false);
  const blijTimer = useRef<number | null>(null);
  const ballonTimer = useRef<number | null>(null);
  const vorigeToestand = useRef<NotchToestand>('rust');
  const vorigeActie = useRef<PetIdleActie | null>(null);
  /* Waar de aanwijzer neerkwam, en of het inmiddels een sleep is. Start de
   * OS-sleep eenmaal, dan neemt macOS het over tot de knop losgaat. */
  const neer = useRef<{ x: number; y: number } | null>(null);
  const aanHetSlepen = useRef(false);

  const toonBallon = (tekst: string) => {
    zetBallon(tekst);
    if (ballonTimer.current !== null) window.clearTimeout(ballonTimer.current);
    ballonTimer.current = window.setTimeout(() => {
      ballonTimer.current = null;
      zetBallon(null);
    }, PET_BALLON_MS);
  };

  /* De statuspoll. Bewust dezelfde beslissing (beoordeelNotch) als de notch,
   * zodat pet en notch nooit twee verschillende verhalen vertellen. */
  useEffect(() => {
    let stop = false;
    const tick = async () => {
      const [taken, approvals] = await Promise.all([telOpenTaken(), telApprovals()]);
      if (stop) return;
      const leven = beoordeelNotch({
        luistert: false,
        denkt: false,
        bereikbaar: taken.ok && approvals.ok,
        approvals: approvals.n,
        taken: taken.n,
      });
      /* Alleen bij een verandering die Luka moet weten (petBallon beslist):
       * een ballon die er altijd staat, lees je nooit meer. */
      const tekst = petBallon(vorigeToestand.current, leven.toestand, leven.uitleg);
      vorigeToestand.current = leven.toestand;
      if (tekst) toonBallon(tekst);
      zetToestand(leven.toestand);
      zetUitleg(leven.uitleg);
    };
    void tick();
    const id = window.setInterval(() => { void tick(); }, PET_STATUS_MS);
    return () => { stop = true; window.clearInterval(id); };
  }, []);

  /* Eigen initiatief in rust (2 dec, zoals de Kimi-pet): elke 18–40 s een
   * korte one-shot — draaien, wiebelen, springen of kijken — en dan weer
   * stil. Alleen in rust en zonder open menu: een pet die aandacht vraagt
   * terwijl er iets mis is of terwijl je hem bedient, is geen pet maar een
   * reclamebord. */
  useEffect(() => {
    if (toestand !== 'rust' || menu) return;
    let stop = false;
    let planTimer = 0;
    let eindeTimer = 0;
    const plan = () => {
      planTimer = window.setTimeout(() => {
        if (stop) return;
        const a = kiesIdleActie(vorigeActie.current);
        vorigeActie.current = a;
        zetActie(a);
        eindeTimer = window.setTimeout(() => {
          zetActie(null);
          if (!stop) plan();
        }, PET_ACTIE_MS[a]);
      }, idleWachtMs());
    };
    plan();
    return () => {
      stop = true;
      window.clearTimeout(planTimer);
      window.clearTimeout(eindeTimer);
    };
  }, [toestand, menu]);

  useEffect(() => {
    document.documentElement.style.background = 'transparent';
    document.body.style.background = 'transparent';
    document.body.style.margin = '0';
    if (!isTauriRuntime()) return;
    let stop: (() => void) | undefined;
    void (async () => {
      try {
        const { getCurrentWindow } = await import('@tauri-apps/api/window');
        const win = getCurrentWindow();
        /* Sluiten via het venster zelf (Cmd+W of sluitZwevend) telt als
         * "pet uit" — anders kwam hij bij elke app-start weer terug terwijl
         * Luka hem net weghaalde. */
        await win.onCloseRequested(() => bewaarPetAan(false));
        /* De plek onthouden na het slepen, zodat hij bij de volgende keer
         * openen terugkomt waar hij stond — ook op een tweede scherm. */
        stop = await win.onMoved(({ payload }) => {
          void (async () => {
            try {
              const scale = await win.scaleFactor();
              bewaarFrame('pet', {
                x: payload.x / scale,
                y: payload.y / scale,
                b: PET_VENSTER_B,
                h: PET_VENSTER_H,
              });
            } catch { /* alleen niet onthouden */ }
          })();
        });
      } catch { /* preview zonder Tauri: dan is er niets te bewaren */ }
    })();
    return () => { stop?.(); };
  }, []);

  const klikBlij = () => {
    zetBlij(true);
    if (blijTimer.current !== null) window.clearTimeout(blijTimer.current);
    blijTimer.current = window.setTimeout(() => {
      blijTimer.current = null;
      zetBlij(false);
    }, PET_BLIJ_MS);
  };

  /* Zit Luka er weer (de notch meet de systeem-idletijd), dan wordt de pet
   * even blij -- het Glance-gevoel zonder camera. */
  useEffect(() => {
    if (!isTauriRuntime()) return;
    let af: (() => void) | undefined;
    let weg = false;
    void import('@tauri-apps/api/event')
      .then(({ listen }) => listen('axe-pet:terug', () => klikBlij()))
      .then((stop) => { if (weg) stop(); else af = stop; })
      .catch(() => undefined);
    return () => { weg = true; af?.(); };
  }, []);

  const sleepStart = async () => {
    if (!isTauriRuntime()) return;
    try {
      const { getCurrentWindow } = await import('@tauri-apps/api/window');
      await getCurrentWindow().startDragging();
    } catch { /* oudere build zonder het recht: dan sleept hij niet */ }
  };

  const openHoofdvenster = async () => {
    if (!isTauriRuntime()) return;
    try {
      const { WebviewWindow } = await import('@tauri-apps/api/webviewWindow');
      const hoofd = await WebviewWindow.getByLabel('main');
      if (hoofd) {
        await hoofd.show();
        await hoofd.unminimize();
        await hoofd.setFocus();
      }
    } catch { /* hoofdvenster is er niet of weigert: dan niet */ }
  };

  /**
   * Praten via de notch — die heeft het gesprek, de stem en de approvals al;
   * een tweede chat in de pet zou een tweede waarheid worden. De pet stuurt
   * een event, FloatAxe klapte open op de juiste tab. De vertraging dekt het
   * geval dat het notch-venster net pas gemaakt is en zijn listener nog moet
   * aanzetten.
   */
  const praatMetAxe = async () => {
    if (!isTauriRuntime()) return;
    /* Gewoon de state lezen, geen ref: elke aanroeper is een klikhandler, dus
     * de sluiting is bij elke render vers. Een ref hier trok de react-hooks-
     * refs-regel over zich heen (en was overbodig). */
    const doel = petKlikDoel(toestand);
    try {
      await openZwevend('axe');
      const { emit } = await import('@tauri-apps/api/event');
      window.setTimeout(() => { void emit('axe-notch:open', doel); }, 600);
    } catch { /* dan blijft het bij het blije gezichtje */ }
  };

  const verstop = async () => {
    zetMenu(null);
    bewaarPetAan(false);
    if (!isTauriRuntime()) return;
    try {
      const { getCurrentWindow } = await import('@tauri-apps/api/window');
      await getCurrentWindow().close();
    } catch { /* dan blijft hij staan */ }
  };

  const stemming: Stemming = blij ? 'klaar' : petStemming(toestand);
  /* Hover toont de huidige uitleg; een echte melding (ballon) gaat voor. */
  const ballonTekst = ballon ?? (hover ? uitleg : null);

  return (
    <div
      role="img"
      aria-label={`AXE desktop pet — ${uitleg}`}
      title={`${uitleg} · Click to talk · double-click to open AXE`}
      className="axe-pet"
      data-toestand={toestand}
      style={{
        width: '100vw',
        height: '100vh',
        display: 'flex',
        alignItems: 'center',
        justifyContent: 'center',
        background: 'transparent',
        cursor: 'grab',
        userSelect: 'none',
        WebkitUserSelect: 'none',
        touchAction: 'none',
        position: 'relative',
      }}
      onPointerDown={(e) => {
        if (e.button !== 0) return;
        zetMenu(null);
        neer.current = { x: e.clientX, y: e.clientY };
        aanHetSlepen.current = false;
      }}
      onPointerMove={(e) => {
        if (!neer.current || aanHetSlepen.current) return;
        if (isSleep(e.clientX - neer.current.x, e.clientY - neer.current.y)) {
          aanHetSlepen.current = true;
          void sleepStart();
        }
      }}
      onPointerUp={() => {
        const wasSleep = aanHetSlepen.current;
        neer.current = null;
        aanHetSlepen.current = false;
        if (wasSleep) return;
        klikBlij();
        void praatMetAxe();
      }}
      onPointerCancel={() => { neer.current = null; aanHetSlepen.current = false; }}
      onDoubleClick={() => { void openHoofdvenster(); }}
      onPointerEnter={() => zetHover(true)}
      onPointerLeave={() => zetHover(false)}
      onContextMenu={(e) => {
        e.preventDefault();
        zetMenu({ x: e.clientX, y: e.clientY });
      }}
    >
      {ballonTekst && (
        <div className="axe-pet__ballon" role="status">{ballonTekst}</div>
      )}
      {/* De one-shot-klasse zit op deze wrapper en niet op het gezicht zelf:
       *  het ademen en knipperen van AxeGezicht lopen binnenin door. */}
      <div className={`axe-pet__gezicht${actie ? ` axe-pet--${actie}` : ''}`}>
        <AxeGezicht stemming={stemming} size={150} label="AXE" levend fase={0.7} />
      </div>
      {menu && (
        <div
          role="menu"
          aria-label="Pet menu"
          style={{
            position: 'fixed',
            left: Math.min(menu.x, PET_VENSTER_B - 150),
            top: Math.min(menu.y, PET_VENSTER_H - 110),
            background: 'rgba(16,19,25,0.96)',
            border: '1px solid rgba(255,255,255,0.14)',
            borderRadius: 10,
            padding: 4,
            display: 'flex',
            flexDirection: 'column',
            gap: 2,
            zIndex: 10,
          }}
        >
          {[
            { id: 'praat', label: 'Talk to AXE', doe: () => { zetMenu(null); void praatMetAxe(); } },
            { id: 'open', label: 'Open AXE Core', doe: () => { zetMenu(null); void openHoofdvenster(); } },
            { id: 'weg', label: 'Hide pet', doe: () => { void verstop(); } },
          ].map((item) => (
            <button
              key={item.id}
              type="button"
              role="menuitem"
              onClick={item.doe}
              style={{
                background: 'transparent',
                border: 'none',
                color: 'rgba(255,255,255,0.88)',
                fontSize: 12,
                textAlign: 'left',
                padding: '6px 10px',
                borderRadius: 7,
                cursor: 'pointer',
                whiteSpace: 'nowrap',
              }}
            >
              {item.label}
            </button>
          ))}
        </div>
      )}
    </div>
  );
}
