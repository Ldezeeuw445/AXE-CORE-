/**
 * De zijbalk (rand-paneel). Begon op 2 dec als Pulsar's diff-paneel in
 * AXE-vorm: een strook van 46 px aan de rechterrand die bij hover uitklapt
 * tot Claude live + git-stand + een veld om AXE bij te sturen.
 *
 * 3 dec (Luka: "dat ik uiteindelijk alles op de computer eigenlijk met AXE
 * Core zou kunnen doen") is het een zijbalk geworden:
 *  - een zoekveld dat over alles zoekt: Mac-acties, apps, tabs, managers,
 *    klembord, recente bestanden — en bestanden op de Mac via de worker;
 *  - secties die je zelf inricht: volgorde, verbergen, inklappen, vastzetten;
 *  - snelle acties op de Mac, allemaal langs de risicoladder.
 *
 * Wat NIET veranderde: de Claude-stand komt uit dezelfde bron als de notch
 * (lees_claude_live), de git-stand uit git_wijzigingen, toestemming via
 * claude_antwoord, en bijsturen praat met het echte AXE-gesprek. Geen tweede
 * waarheid.
 *
 * De regel voor alles wat iets verandert: een sectie vraagt (Verzoek), deze
 * pagina zoekt de tool-id erbij, en `moetBevestigen` (de ladder) beslist of
 * er eerst een kaart komt. Een vrije terminal-opdracht vraagt dus altijd.
 */
import { useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import {
  ArrowDown, ArrowUp, Bot, ChevronDown, Clipboard, Eye, EyeOff, LayoutGrid, Laptop, Pin,
  Search, Send, SlidersHorizontal, Users,
  type LucideIcon,
} from 'lucide-react';
import { claudeLive, klok, leesStand, type ClaudeLive } from '@/domain/overlay/claudeLive';
import { PANEEL_B, PANEEL_STRIP_B, leesGitStand, paneelHoogte, type GitStand } from '@/domain/overlay/randPaneel';
import {
  MAC_ACTIES, OPEN_ITEMS, SECTIE_NAAM, macActie, SNELLE_APPS, STANDAARD_INDELING, klembordRegel, leesRecenteBestanden,
  moetBevestigen, normaliseerIndeling, trede, verplaats, voegToeAanKlembord, wisselIngeklapt, wisselVerborgen,
  zichtbareSecties, zoek, leesDraaiendeApps, leesJobOpslag, managerStand, notitieTekst, gmailZoekUrl,
  type Aanleiding, type DraaiendeApp, type Indeling, type ManagerStand, type RecentBestand, type SectieId, type ZoekItem,
} from '@/domain/overlay/zijbalk';
import { NAV_ITEMS } from '@/domain/navRegistry';
import type { AxeJob } from '@/domain/tierRouter/axeJobRegels';
import { grokManagers } from '@/domain/agents/grokManagers';
import { isTauriRuntime } from '@/infrastructure/config/apiUrl';
import { ontwerpModus } from '@/infrastructure/supabase/ontwerpModus';
import { bewaarManagerChat, laadManagerChat, nieuwMsg } from '@/domain/agents/managerChatOpslag';
import { startManagerJob } from '@/presentation/store/managerJob';
import { syncManagerDraad } from '@/infrastructure/persistence/managerDraadSync';
import { AxeGezicht, CLAUDE_KORAAL } from '@/presentation/components/axe-core/AxeGezicht';
import {
  doeLokaal, doeViaWorker, kopieer, leesGeluid, leesKlembord, leesRecent, leesSchakelaars, openLink, openRoute,
  openVenster, toonInFinder, zetVolume, leesNotities, zoekGeheugen,
  type Geluid, type LokaleActie, type NotitieKort, type Schakelaars,
} from '@/infrastructure/gateways/zijbalkMac';
import { ClaudeSectie, KlembordSectie, MacSectie, ManagersSectie, OpenSectie, type Verzoek } from './zijbalk/ZijbalkSecties';
import './FloatPaneel.css';

const INDELING_KEY = 'axe_zijbalk_indeling';
const KLEMBORD_KEY = 'axe_zijbalk_klembord';
/** De job-store van de tier-router (axeJobStore, zustand persist). Alleen lezen. */
const JOBS_KEY = 'axe_jobs_v1';

/** De UI is Engels (zoals de rest van AXE CORE); de code-namen blijven Nederlands. */
const SOORT_LABEL: Record<ZoekItem['soort'], string> = {
  actie: 'action', app: 'app', tab: 'tab', manager: 'manager', klembord: 'clipboard', bestand: 'file', open: 'open', notitie: 'note',
};

/** Een lijst uitkomsten onder de zoekresultaten (bestanden, geheugen). */
interface Uitslag { titel: string; tekst?: boolean; regels: { id: string; tekst: string; doe?: () => void }[] }

const SECTIE_ICOON: Record<SectieId, LucideIcon> = {
  claude: Bot, mac: Laptop, open: LayoutGrid, agents: Users, klembord: Clipboard,
};

function laadJson<T>(key: string, terug: T): T {
  try { const r = localStorage.getItem(key); return r ? (JSON.parse(r) as T) : terug; } catch { return terug; }
}
function bewaarJson(key: string, v: unknown): void {
  try { localStorage.setItem(key, JSON.stringify(v)); } catch { /* alleen niet onthouden */ }
}

/** Voorbeeld voor ontwerpmodus — alleen `npm run dev` + ?ontwerp=1. */
function ontwerpLive(): ClaudeLive | null {
  if (!ontwerpModus()) return null;
  return {
    sessieId: 'ontwerp', project: 'AXE-CORE-', cwd: '/Users/luka/AXE-CORE-', vraag: 'Make the sidebar do everything on the Mac',
    nu: 'Writing the sidebar sections', vorige: 'Read FloatPaneel.tsx', soort: 'bewerken', toestand: 'bezig', seconden: 312,
    stappen: [
      { t: 3, wat: 'Writing ZijbalkSecties.tsx', staat: 'bezig' },
      { t: 2, wat: 'Checked riskTiers.ts', staat: 'klaar' },
      { t: 1, wat: 'Found the panel component', staat: 'klaar' },
    ],
    aantalSessies: 1, toestemming: null,
  } as unknown as ClaudeLive;
}

/** Een bevestigingskaart: wat er gebeurt, op welke trede, en hoe het uitgevoerd wordt. */
interface Bevestig { titel: string; regel: string; trede: string; tier: string; doe: () => Promise<string> }

export default function FloatPaneel() {
  const [open, setOpen] = useState(() => ontwerpModus() && new URLSearchParams(window.location.search).get('open') === '1');
  const [indeling, setIndelingRuw] = useState<Indeling>(() => normaliseerIndeling(laadJson(INDELING_KEY, STANDAARD_INDELING)));
  const [inrichten, setInrichten] = useState(false);
  const [live, setLive] = useState<ClaudeLive | null>(ontwerpLive);
  const [gitRuw, setGit] = useState<GitStand | null>(null);
  const [tekst, setTekst] = useState('');
  const [note, setNote] = useState('');
  const [q, setQ] = useState('');
  const [sel, setSel] = useState(0);
  const [schakelaars, setSchakelaars] = useState<Schakelaars | null>(null);
  const [geluid, setGeluid] = useState<Geluid | null>(null);
  const [klembord, setKlembord] = useState<string[]>(() => laadJson<string[]>(KLEMBORD_KEY, []));
  const [recent, setRecent] = useState<RecentBestand[]>([]);
  const [uitslag, setUitslag] = useState<Uitslag | null>(null);
  const [apps, setApps] = useState<DraaiendeApp[] | null>(null);
  const [jobs, setJobs] = useState<AxeJob[]>([]);
  const [notities, setNotities] = useState<NotitieKort[]>([]);
  const [uitvoer, setUitvoer] = useState<string | null>(null);
  const [bevestig, setBevestig] = useState<Bevestig | null>(null);
  const [managerVersie, setManagerVersie] = useState(0);
  const vorigeSessie = useRef<string | null>(null);
  const bezig = useRef(false);
  const zoekRef = useRef<HTMLInputElement>(null);
  const rompRef = useRef<HTMLDivElement>(null);
  const sectieRefs = useRef<Partial<Record<SectieId, HTMLElement | null>>>({});

  const setIndeling = (f: (i: Indeling) => Indeling) => setIndelingRuw((i) => { const n = f(i); bewaarJson(INDELING_KEY, n); return n; });
  const secties = zichtbareSecties(indeling);

  /* Het venster zelf uit- en inklappen: hover groeit de strook naar een
   * paneel, met de rechterrand als anker (die blijft dus stilstaan). */
  useEffect(() => {
    if (!isTauriRuntime()) return;
    void (async () => {
      try {
        const { getCurrentWindow, LogicalSize, currentMonitor, primaryMonitor } = await import('@tauri-apps/api/window');
        const win = getCurrentWindow();
        const mon = (await currentMonitor()) || (await primaryMonitor());
        if (!mon) return;
        const scale = mon.scaleFactor || 1;
        const schermB = mon.size.width / scale;
        const schermX = mon.position.x / scale;
        const pos = await win.outerPosition();
        const h = paneelHoogte(mon.size.height / scale);
        const y = pos.y / scale;
        await win.setSize(new LogicalSize(open ? PANEEL_B : PANEEL_STRIP_B, h));
        await win.setPosition(
          new (await import('@tauri-apps/api/window')).LogicalPosition(
            schermX + schermB - (open ? PANEEL_B : PANEEL_STRIP_B),
            y,
          ),
        );
        if (open) await win.setFocus().catch(() => undefined);
      } catch { /* preview zonder Tauri: de CSS-fallback in de pagina volstaat */ }
    })();
  }, [open]);

  /* Claude live: dezelfde bron en beslissing als de notch. */
  useEffect(() => {
    if (!isTauriRuntime()) return;
    let weg = false;
    const tik = async () => {
      try {
        const { invoke } = await import('@tauri-apps/api/core');
        const ruw = await invoke<string | null>('lees_claude_live');
        if (weg) return;
        const l = claudeLive(leesStand(ruw), Date.now() / 1000, vorigeSessie.current);
        vorigeSessie.current = l?.sessieId ?? null;
        setLive(l);
      } catch { /* oudere build zonder de opdracht */ }
    };
    void tik();
    const id = window.setInterval(() => { void tik(); }, 1000);
    return () => { weg = true; window.clearInterval(id); };
  }, []);

  /* Zonder map (of buiten Tauri) geen git-stand; afgeleid, niet in het effect leeggezet. */
  const git = isTauriRuntime() && live?.cwd ? gitRuw : null;

  /* De git-stand van de map waar Claude werkt; 5 s is genoeg voor cijfers. */
  useEffect(() => {
    const cwd = live?.cwd;
    if (!isTauriRuntime() || !cwd) return;
    let weg = false;
    const tik = async () => {
      if (bezig.current) return;
      bezig.current = true;
      try {
        const { invoke } = await import('@tauri-apps/api/core');
        const ruw = await invoke<string>('git_wijzigingen', { pad: cwd });
        if (!weg) setGit(leesGitStand(ruw));
      } catch {
        if (!weg) setGit(null);
      } finally {
        bezig.current = false;
      }
    };
    void tik();
    const id = window.setInterval(() => { void tik(); }, 5000);
    return () => { weg = true; window.clearInterval(id); };
  }, [live?.cwd]);

  /* Klembord: elke 2 s kijken, ook ingeklapt — anders mis je wat je kopieerde
   * terwijl het paneel dicht was. Sleutels komen er nooit in (magInGeschiedenis). */
  useEffect(() => {
    let weg = false;
    const tik = async () => {
      const t = await leesKlembord();
      if (weg || t == null) return;
      setKlembord((l) => {
        const n = voegToeAanKlembord(l, t);
        if (n !== l) bewaarJson(KLEMBORD_KEY, n);
        return n;
      });
    };
    void tik();
    const id = window.setInterval(() => { void tik(); }, 2000);
    return () => { weg = true; window.clearInterval(id); };
  }, []);

  /* Stand van de Mac en recente bestanden: alleen als het paneel open is. */
  useEffect(() => {
    if (!open) return;
    let weg = false;
    const tik = async () => {
      const [s, g, r] = await Promise.all([leesSchakelaars(), leesGeluid(), leesRecent()]);
      if (weg) return;
      setSchakelaars(s); setGeluid(g); setRecent(leesRecenteBestanden(r));
    };
    void tik();
    const id = window.setInterval(() => { void tik(); }, 8000);
    return () => { weg = true; window.clearInterval(id); };
  }, [open]);

  /* Draaiende apps: via de worker (app.list, observe). Trager dan een lokale
   * opdracht, dus elke 15 s en alleen open. Geen worker = null = geen rij. */
  useEffect(() => {
    if (!open) return;
    let weg = false;
    const tik = async () => {
      if (ontwerpModus()) {
        setApps(leesDraaiendeApps(JSON.stringify([
          { name: 'Safari', active: true }, { name: 'Finder' }, { name: 'Mail' }, { name: 'Spotify' }, { name: 'Terminal' }, { name: 'AXE CORE' },
        ])));
        return;
      }
      const r = await doeViaWorker('app.list', {}, true).catch(() => null);
      if (!weg) setApps(r?.ok ? leesDraaiendeApps(r.text) : null);
    };
    void tik();
    const id = window.setInterval(() => { void tik(); }, 15000);
    return () => { weg = true; window.clearInterval(id); };
  }, [open]);

  /* Notities: één keer per openklappen; ze veranderen niet terwijl je hier kijkt. */
  useEffect(() => {
    if (!open) return;
    let weg = false;
    void leesNotities().then((n) => { if (!weg) setNotities(n); });
    return () => { weg = true; };
  }, [open]);

  /* De jobs van de managers: dezelfde opslag als de jobbalk in het
   * hoofdvenster. localStorage is gedeeld tussen de vensters, de store zelf
   * niet — dus lezen we de bewaarde vorm, elke 3 s en bij elke wijziging. */
  useEffect(() => {
    const lees = () => {
      if (ontwerpModus()) {
        const nu = Date.now();
        setJobs([
          { id: 'o1', title: 'Fix Home spacing', agent: 'axemanager', chat: 'axemanager', state: 'running', startedAt: nu - 60000, sourceText: '', stappen: ['Running tests'] },
          { id: 'o2', title: 'Send NorthSea follow-up', agent: 'northseamgr', chat: 'northseamgr', state: 'waiting', startedAt: nu - 90000, sourceText: '', approvalVraag: 'Send the follow-up to Jan?' },
          { id: 'o3', title: 'Intel sweep', agent: 'intelmgr', chat: 'intelmgr', state: 'done', startedAt: nu - 3600000, finishedAt: nu - 3000000, sourceText: '', summary: '14 feeds fresh, 2 stale' },
        ] as AxeJob[]);
        return;
      }
      try { setJobs(leesJobOpslag(localStorage.getItem(JOBS_KEY))); } catch { /* geen opslag */ }
    };
    lees();
    const id = window.setInterval(lees, 3000);
    const opOpslag = (e: StorageEvent) => { if (e.key === JOBS_KEY) lees(); };
    window.addEventListener('storage', opOpslag);
    return () => { window.clearInterval(id); window.removeEventListener('storage', opOpslag); };
  }, [managerVersie]);

  const standen = useMemo<Record<string, ManagerStand>>(() => {
    const nu = Date.now();
    const uit: Record<string, ManagerStand> = {};
    for (const m of grokManagers()) {
      const chat = laadManagerChat(m.id).filter((x) => x.role !== 'system');
      const laatste = chat[chat.length - 1];
      uit[m.id] = managerStand(jobs, m.id, nu, laatste ? klembordRegel(laatste.text, 64) : null);
    }
    return uit;
  }, [jobs, managerVersie]); // eslint-disable-line react-hooks/exhaustive-deps

  const beantwoord = async (besluit: 'toestaan' | 'altijd' | 'weigeren') => {
    const id = live?.toestemming?.id;
    if (!id) return;
    try {
      const { invoke } = await import('@tauri-apps/api/core');
      await invoke('claude_antwoord', { id, besluit });
    } catch (e) {
      setNote(`That did not work: ${(e as Error).message}`);
    }
  };

  /* Bijsturen = een bericht aan het echte AXE-gesprek; het antwoord lees je
   * in de notch of op de Managers-tab. Geen tweede chat hier. */
  const naarAxe = (t: string) => {
    bewaarManagerChat('axe', [...laadManagerChat('axe'), nieuwMsg('user', t)]);
    startManagerJob('axe', t);
    void syncManagerDraad(['axe']);
  };
  const stuur = () => {
    const t = tekst.trim();
    if (!t) return;
    setTekst('');
    naarAxe(t);
    setNote('Sent to AXE — the reply lands in the notch chat');
  };

  /** Voert uit en zegt eerlijk wat er gebeurde. */
  const voer = async (doe: () => Promise<string>) => {
    setNote('Working…');
    try { setNote(await doe()); } catch (e) { setNote(`That did not work: ${(e as Error).message}`); }
  };

  const verfris = async () => {
    const [s, g] = await Promise.all([leesSchakelaars(), leesGeluid()]);
    setSchakelaars(s); setGeluid(g);
  };

  const worker = async (tool: string, args: Record<string, unknown>, device: boolean, klaar: string) => {
    const r = await doeViaWorker(tool, args, device);
    if (!r.ok) throw new Error(r.text);
    return klaar;
  };

  /**
   * Het ene punt waar een verzoek een uitvoering wordt. Hier staat welke
   * tool-id erbij hoort; `moetBevestigen` (de ladder) beslist over de kaart.
   */
  const vraag = (v: Verzoek, aanleiding: Aanleiding = 'knop') => {
    let tool: string | null = null;
    let titel = '';
    let regel = '';
    let doe: () => Promise<string>;
    switch (v.soort) {
      case 'actie': {
        const a = v.actie;
        tool = a.tool; titel = a.label; regel = a.uitleg;
        if (a.uitvoering === 'lokaal') {
          doe = async () => { const r = await doeLokaal(a.id as LokaleActie, schakelaars); void verfris(); return r; };
        } else if (a.uitvoering === 'axe') {
          doe = async () => { naarAxe('Look at my screen right now and tell me briefly what you see.'); return 'Asked AXE — the answer lands in the notch chat'; };
        } else {
          doe = () => worker('app.open', { app: 'System Settings' }, true, 'System Settings opened');
        }
        break;
      }
      case 'app':
        tool = 'app.open'; titel = `Open ${v.app}`; regel = `Opens or switches to ${v.app} on this Mac`;
        aanleiding = v.aanleiding;
        doe = () => worker('app.open', { app: v.app }, true, `${v.app} opened`);
        break;
      case 'wissel':
        tool = 'app.focus'; titel = `Switch to ${v.app}`; regel = `Brings ${v.app} to the front`;
        doe = () => worker('app.focus', { app: v.app }, true, `Switched to ${v.app}`);
        break;
      case 'terminal':
        tool = 'terminal.free'; titel = 'Run in Terminal'; regel = v.opdracht;
        doe = async () => {
          setUitvoer('…');
          const r = await doeViaWorker('terminal.free', { command: v.opdracht }, false);
          setUitvoer(r.text.slice(0, 4000) || '(no output)');
          if (!r.ok) throw new Error('the command failed — see the output');
          return 'Command ran';
        };
        break;
      case 'open': {
        const d = v.item.doel;
        doe = async () => {
          if (d.soort === 'route') await openRoute(d.route);
          else if (d.soort === 'venster') await openVenster(d.venster);
          else await openLink(d.url);
          return `${v.item.label} opened`;
        };
        break;
      }
      case 'manager': {
        const naam = grokManagers().find((m) => m.id === v.id)?.name ?? v.id;
        doe = async () => {
          bewaarManagerChat(v.id, [...laadManagerChat(v.id), nieuwMsg('user', v.tekst)]);
          startManagerJob(v.id, v.tekst);
          void syncManagerDraad([v.id]);
          setManagerVersie((x) => x + 1);
          return `Sent to ${naam}`;
        };
        break;
      }
    }
    if (tool && moetBevestigen(tool, aanleiding)) {
      const t = trede(tool);
      setBevestig({ titel, regel, trede: t.label, tier: t.tier, doe: doe! });
      return;
    }
    void voer(doe!);
  };

  /* ── zoeken ── */
  const items = useMemo<ZoekItem[]>(() => [
    ...MAC_ACTIES.map((a) => ({ soort: 'actie' as const, id: a.id, titel: a.label, sub: a.uitleg, woorden: a.woorden })),
    ...(apps ?? []).map((a) => ({ soort: 'app' as const, id: `wissel:${a.naam}`, titel: `Switch to ${a.naam}`, sub: a.actief ? 'In front now' : 'Running', woorden: [a.naam] })),
    ...SNELLE_APPS.map((a) => ({ soort: 'app' as const, id: a, titel: `Open ${a}`, sub: 'App on this Mac', woorden: [a] })),
    ...notities.map((n) => {
      const tekst = notitieTekst(n.inhoud);
      return { soort: 'notitie' as const, id: n.id, titel: n.titel || klembordRegel(tekst, 40) || 'Untitled note', sub: klembordRegel(tekst, 60), woorden: [tekst] };
    }),
    ...OPEN_ITEMS.map((o) => ({ soort: 'open' as const, id: o.id, titel: o.label, sub: 'Open', woorden: o.woorden })),
    ...NAV_ITEMS.map((n) => ({ soort: 'tab' as const, id: n.path, titel: n.label, sub: `AXE tab ${n.path}`, woorden: n.keywords })),
    ...grokManagers().map((m) => ({ soort: 'manager' as const, id: m.id, titel: m.name, sub: m.handles, woorden: [m.kort ?? '', m.role] })),
    ...klembord.map((t) => ({ soort: 'klembord' as const, id: t, titel: klembordRegel(t, 60), sub: 'Clipboard — click to copy' })),
    ...recent.map((b) => ({ soort: 'bestand' as const, id: b.pad, titel: b.naam, sub: b.map })),
  ], [klembord, recent, apps, notities]);

  const terminalModus = q.trimStart().startsWith('>');
  const treffers = useMemo(() => (q.trim() && !terminalModus ? zoek(items, q, 9) : []), [items, q, terminalModus]);
  /** Vaste regels onder de treffers: dit kan altijd, wat je ook typt. */
  const extra = useMemo(() => {
    const t = q.trim();
    if (!t) return [] as { id: string; titel: string; sub: string }[];
    if (terminalModus) {
      const c = t.replace(/^>\s*/, '');
      return c ? [{ id: 'terminal', titel: `Run “${c}”`, sub: 'Terminal · always asks first' }] : [];
    }
    return [
      { id: 'vind', titel: `Find files named “${t}”`, sub: 'Spotlight on this Mac' },
      { id: 'geheugen', titel: `Search memory “${t}”`, sub: 'What AXE remembers' },
      { id: 'mail', titel: `Search mail “${t}”`, sub: 'Opens Gmail search in your browser' },
      { id: 'app', titel: `Open app “${t}”`, sub: 'Asks first — typed, not clicked' },
      { id: 'axe', titel: `Ask AXE “${t}”`, sub: 'Lands in the AXE chat' },
    ];
  }, [q, terminalModus]);
  const totaal = treffers.length + extra.length;

  /* Nieuwe zoektekst = bovenaan beginnen; anders staat de beste treffer
     buiten beeld omdat de romp nog naar beneden gescrold stond. */
  useEffect(() => { if (rompRef.current) rompRef.current.scrollTop = 0; }, [q]);
  useEffect(() => {
    rompRef.current?.querySelector('[aria-selected="true"]')?.scrollIntoView({ block: 'nearest' });
  }, [sel]);
  /* Uitkomsten (bestanden, geheugen) staan onder de treffers: in beeld halen. */
  useEffect(() => {
    if (uitslag) rompRef.current?.querySelector('.axe-rp__gevonden')?.scrollIntoView({ block: 'start' });
  }, [uitslag]);

  const kiesTreffer = (it: ZoekItem, aanleiding: Aanleiding) => {
    switch (it.soort) {
      case 'actie': { const a = macActie(it.id); if (a) vraag({ soort: 'actie', actie: a }, aanleiding); break; }
      case 'app':
        if (it.id.startsWith('wissel:')) vraag({ soort: 'wissel', app: it.id.slice(7) });
        else vraag({ soort: 'app', app: it.id, aanleiding });
        break;
      case 'notitie': void voer(async () => { await openVenster('notes'); return `Opened Notes — “${it.titel}”`; }); break;
      case 'open': { const o = OPEN_ITEMS.find((x) => x.id === it.id); if (o) vraag({ soort: 'open', item: o }); break; }
      case 'tab': void voer(async () => { await openRoute(it.id); return `${it.titel} opened in AXE`; }); break;
      case 'manager': void voer(async () => { await openRoute('/managers'); return `${it.titel} — opened Managers`; }); break;
      case 'klembord': void voer(async () => { await kopieer(it.id); return 'Copied'; }); break;
      case 'bestand': void voer(async () => { await toonInFinder(it.id); return 'Shown in Finder'; }); break;
    }
    if (it.soort !== 'actie' && it.soort !== 'app') setQ('');
  };

  const kiesExtra = (id: string) => {
    const t = q.trim();
    if (id === 'terminal') { vraag({ soort: 'terminal', opdracht: t.replace(/^>\s*/, '') }); setQ(''); return; }
    if (id === 'app') { vraag({ soort: 'app', app: t, aanleiding: 'getypt' }); return; }
    if (id === 'axe') { naarAxe(t); setQ(''); setNote('Asked AXE — the answer lands in the notch chat'); return; }
    if (id === 'mail') { void voer(async () => { await openLink(gmailZoekUrl(t)); return 'Gmail search opened'; }); return; }
    if (id === 'geheugen') {
      setUitslag(null);
      void voer(async () => {
        const hits = await zoekGeheugen(t);
        setUitslag({ titel: `Memory · ${t}`, tekst: true, regels: hits.map((h, i) => ({ id: `m${i}`, tekst: h, doe: () => void voer(async () => { await kopieer(h); return 'Copied'; }) })) });
        return hits.length ? `${hits.length} memories` : 'Nothing in memory';
      });
      return;
    }
    if (id === 'vind') {
      setUitslag(null);
      void voer(async () => {
        const paden = ontwerpModus()
          ? ['/Users/luka/Documents/' + t + '.pdf']
          : await doeViaWorker('files.search', { query: t, path: '~' }, false).then((r) => {
            if (!r.ok) throw new Error(r.text);
            return r.text.split('\n').filter((p) => p.startsWith('/')).slice(0, 20);
          });
        setUitslag({ titel: `Files · ${t}`, regels: paden.map((p) => ({ id: p, tekst: p.replace(/^\/Users\/[^/]+/, '~'), doe: () => void voer(async () => { await toonInFinder(p); return 'Shown in Finder'; }) })) });
        return paden.length ? `${paden.length} found` : 'Nothing found';
      });
    }
  };

  const kies = (i: number, aanleiding: Aanleiding) => {
    if (i < treffers.length) kiesTreffer(treffers[i], aanleiding);
    else if (extra[i - treffers.length]) kiesExtra(extra[i - treffers.length].id);
  };

  const opZoekToets = (e: React.KeyboardEvent<HTMLInputElement>) => {
    if (e.key === 'ArrowDown') { e.preventDefault(); setSel((s) => Math.min(totaal - 1, s + 1)); }
    else if (e.key === 'ArrowUp') { e.preventDefault(); setSel((s) => Math.max(0, s - 1)); }
    else if (e.key === 'Enter') { e.preventDefault(); if (totaal) kies(sel, 'getypt'); }
    else if (e.key === 'Escape') { setQ(''); setUitslag(null); }
  };

  /* Een icoon in de strook: open het paneel en spring naar die sectie. */
  const naarSectie = (s: SectieId | 'zoek') => {
    setOpen(true);
    window.setTimeout(() => {
      if (s === 'zoek') { zoekRef.current?.focus(); return; }
      if (indeling.ingeklapt.includes(s)) setIndeling((i) => wisselIngeklapt(i, s));
      sectieRefs.current[s]?.scrollIntoView({ block: 'start', behavior: 'smooth' });
    }, 60);
  };

  /* Niet inklappen als je bezig bent: vastgezet, een kaart open, of een veld met tekst. */
  const magDicht = () => {
    if (indeling.vast || bevestig || q) return false;
    const a = document.activeElement;
    return !(a instanceof HTMLInputElement && a.type !== 'range' && a.value);
  };

  const kleur = live ? (live.toestand === 'wacht' ? '#fbbf24' : live.toestand === 'klaar' ? '#4ade80' : CLAUDE_KORAAL) : 'rgba(255,255,255,0.35)';

  const inhoud = (s: SectieId): ReactNode => {
    switch (s) {
      case 'claude': return <ClaudeSectie live={live} git={git} beantwoord={(b) => void beantwoord(b)} />;
      case 'mac': return <MacSectie schakelaars={schakelaars} geluid={geluid} zetVolume={(v) => void voer(async () => { await zetVolume(v); void verfris(); return `Volume ${v}%`; })} vraag={vraag} uitvoer={uitvoer} apps={apps} />;
      case 'open': return <OpenSectie vraag={vraag} />;
      case 'agents': return <ManagersSectie vraag={vraag} standen={standen} />;
      case 'klembord': return (
        <KlembordSectie
          klembord={klembord} recent={recent}
          kopieer={(t) => void voer(async () => { await kopieer(t); return 'Copied'; })}
          wis={() => { setKlembord([]); bewaarJson(KLEMBORD_KEY, []); }}
          toon={(p) => void voer(async () => { await toonInFinder(p); return 'Shown in Finder'; })}
        />
      );
    }
  };

  return (
    <div
      className={`axe-rp ${open ? 'axe-rp--open' : ''}`}
      style={{ ['--rp-b' as string]: `${PANEEL_B}px` }}
      onPointerEnter={() => setOpen(true)}
      onPointerLeave={() => { if (magDicht()) setOpen(false); }}
    >
      {!open ? (
        <div className="axe-rp__strip">
          <button type="button" aria-label="Search" onClick={() => naarSectie('zoek')}><Search size={16} /></button>
          {secties.map((s) => {
            const Icoon = SECTIE_ICOON[s];
            return (
              <button key={s} type="button" aria-label={SECTIE_NAAM[s]} onClick={() => naarSectie(s)}>
                <Icoon size={16} style={s === 'claude' ? { color: kleur } : undefined} />
              </button>
            );
          })}
        </div>
      ) : (
        <div className="axe-rp__paneel">
          <div className="axe-rp__kop">
            <AxeGezicht kleur={CLAUDE_KORAAL} stemming={live ? (live.toestand === 'wacht' ? 'wacht' : live.toestand === 'klaar' ? 'klaar' : 'werkt') : 'rust'} size={22} label="AXE" levend={Boolean(live)} />
            <b>AXE</b>
            <span className="axe-rp__kopknoppen">
              <button type="button" aria-pressed={inrichten} title="Arrange sections" onClick={() => setInrichten(!inrichten)}><SlidersHorizontal size={14} /></button>
              <button type="button" aria-pressed={indeling.vast} title={indeling.vast ? 'Unpin (closes when the mouse leaves)' : 'Pin open'} onClick={() => setIndeling((i) => ({ ...i, vast: !i.vast }))}>
                <Pin size={14} />
              </button>
            </span>
          </div>

          <label className="axe-rp__zoek">
            <Search size={14} aria-hidden />
            <input
              ref={zoekRef}
              value={q}
              onChange={(e) => { setQ(e.target.value); setSel(0); setUitslag(null); }}
              onKeyDown={opZoekToets}
              placeholder="Search or do anything…  (> for Terminal)"
              aria-label="Search everything"
            />
          </label>

          <div className="axe-rp__romp" ref={rompRef}>
            {q.trim() ? (
              <ul className="axe-rp__treffers" role="listbox" aria-label="Results">
                {treffers.map((it, i) => (
                  <li key={`${it.soort}-${it.id}`} role="option" aria-selected={sel === i}>
                    <button type="button" onMouseEnter={() => setSel(i)} onClick={() => kies(i, 'knop')}>
                      <span className="axe-rp__soort">{SOORT_LABEL[it.soort]}</span>
                      <b>{it.titel}</b>
                      {it.sub && <em>{it.sub}</em>}
                    </button>
                  </li>
                ))}
                {extra.map((x, j) => {
                  const i = treffers.length + j;
                  return (
                    <li key={x.id} role="option" aria-selected={sel === i} className="axe-rp__extra">
                      <button type="button" onMouseEnter={() => setSel(i)} onClick={() => kies(i, 'knop')}>
                        <b>{x.titel}</b>
                        <em>{x.sub}</em>
                      </button>
                    </li>
                  );
                })}
                {uitslag && (
                  <li className={`axe-rp__gevonden${uitslag.tekst ? ' axe-rp__gevonden--tekst' : ''}`}>
                    <span>{uitslag.titel}</span>
                    {uitslag.regels.length === 0 && <em>Nothing found</em>}
                    {uitslag.regels.map((r) => (
                      <button key={r.id} type="button" title={r.tekst} onClick={r.doe}>{r.tekst}</button>
                    ))}
                  </li>
                )}
              </ul>
            ) : (
              secties.map((s, idx) => {
                const dicht = indeling.ingeklapt.includes(s);
                const Icoon = SECTIE_ICOON[s];
                return (
                  <section key={s} className="axe-rp__sectie" ref={(el) => { sectieRefs.current[s] = el; }} data-dicht={dicht || undefined}>
                    <header>
                      <button type="button" className="axe-rp__sectiekop" aria-expanded={!dicht} onClick={() => setIndeling((i) => wisselIngeklapt(i, s))}>
                        <Icoon size={13} aria-hidden style={s === 'claude' ? { color: kleur } : undefined} />
                        <span>{SECTIE_NAAM[s]}{s === 'claude' && live ? ` · ${live.project}` : ''}</span>
                        {s === 'claude' && live && <em className="axe-rp__klok">{klok(live.seconden)}</em>}
                        <ChevronDown size={13} aria-hidden className="axe-rp__chevron" />
                      </button>
                      {inrichten && (
                        <span className="axe-rp__inricht">
                          <button type="button" aria-label={`Move ${SECTIE_NAAM[s]} up`} disabled={idx === 0} onClick={() => setIndeling((i) => verplaats(i, s, -1))}><ArrowUp size={12} /></button>
                          <button type="button" aria-label={`Move ${SECTIE_NAAM[s]} down`} disabled={idx === secties.length - 1} onClick={() => setIndeling((i) => verplaats(i, s, 1))}><ArrowDown size={12} /></button>
                          <button type="button" aria-label={`Hide ${SECTIE_NAAM[s]}`} onClick={() => setIndeling((i) => wisselVerborgen(i, s))}><EyeOff size={12} /></button>
                        </span>
                      )}
                    </header>
                    {!dicht && <div className="axe-rp__sectieromp">{inhoud(s)}</div>}
                  </section>
                );
              })
            )}
            {inrichten && !q.trim() && indeling.verborgen.length > 0 && (
              <div className="axe-rp__verborgen">
                <span>Hidden:</span>
                {indeling.verborgen.map((s) => (
                  <button key={s} type="button" onClick={() => setIndeling((i) => wisselVerborgen(i, s))}><Eye size={12} /> {SECTIE_NAAM[s]}</button>
                ))}
              </div>
            )}
          </div>

          {bevestig && (
            <div className="axe-rp__toestemming axe-rp__bevestig" role="alertdialog" aria-label="Confirm">
              <b>{bevestig.titel} <span data-tier={bevestig.tier}>{bevestig.trede}</span></b>
              <pre>{bevestig.regel}</pre>
              <div className="axe-rp__knoppen">
                <button type="button" onClick={() => setBevestig(null)}>Cancel</button>
                <button type="button" className="axe-rp__ja" onClick={() => { const d = bevestig.doe; setBevestig(null); void voer(d); }}>Run</button>
              </div>
            </div>
          )}

          <form className="axe-rp__stuur" onSubmit={(e) => { e.preventDefault(); stuur(); }}>
            <input
              value={tekst}
              onChange={(e) => setTekst(e.target.value)}
              placeholder="Steer AXE while it works…"
              aria-label="Steer AXE"
            />
            <button type="submit" aria-label="Send" disabled={!tekst.trim()}><Send size={13} /></button>
          </form>
          {note && <p className="axe-rp__note" role="status">{note}</p>}
        </div>
      )}
    </div>
  );
}
