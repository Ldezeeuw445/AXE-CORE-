/**
 * De secties van de zijbalk (rand-paneel). Elke sectie toont iets dat al
 * bestond en roept iets aan dat al bestond — zie zijbalkMac.ts. Wat iets
 * verandert gaat via `vraag` (de bevestigingskaart in FloatPaneel), dat zelf
 * de ladder raadpleegt; een sectie beslist nooit zelf of hij mag.
 */
import { useEffect, useState } from 'react';
import {
  AppWindow, Brain, Calendar, Camera, Coffee, Copy, FolderOpen, GitBranch, Hourglass, ListTodo,
  Mail, Monitor, Moon, ScanEye, Send, Settings, Smartphone, StickyNote, Terminal, Trash2, Volume2,
  VolumeX, Wallet, type LucideIcon,
} from 'lucide-react';
import type { ClaudeLive } from '@/domain/overlay/claudeLive';
import { gitStandTekst, type GitStand } from '@/domain/overlay/randPaneel';
import {
  MAC_ACTIES, OPEN_ITEMS, SNELLE_APPS, klembordRegel, type MacActie, type OpenItem, type RecentBestand,
} from '@/domain/overlay/zijbalk';
import type { Geluid, Schakelaars } from '@/infrastructure/gateways/zijbalkMac';
import { grokManagers } from '@/domain/agents/grokManagers';
import { laadManagerChat } from '@/domain/agents/managerChatOpslag';
import type { AxeAgentId } from '@/domain/agents/roster';

/** Wat een sectie vraagt; FloatPaneel beslist (ladder) en voert uit. */
export type Verzoek =
  | { soort: 'actie'; actie: MacActie }
  | { soort: 'app'; app: string; aanleiding: 'knop' | 'getypt' }
  | { soort: 'terminal'; opdracht: string }
  | { soort: 'open'; item: OpenItem }
  | { soort: 'manager'; id: AxeAgentId; tekst: string };

/* ── Claude live ─────────────────────────────────────────────────────── */

export function ClaudeSectie({
  live, git, beantwoord,
}: {
  live: ClaudeLive | null;
  git: GitStand | null;
  beantwoord: (b: 'toestaan' | 'altijd' | 'weigeren') => void;
}) {
  if (!live) return <p className="axe-rp__leeg">Claude is not working right now. Start a session and it shows up here live.</p>;
  return (
    <>
      {live.vraag && <p className="axe-rp__vraag"><b>You asked</b> {live.vraag}</p>}
      <p className="axe-rp__nu">{live.nu}</p>
      {live.toestemming && (
        <div className="axe-rp__toestemming">
          <b>Claude asks permission · {live.toestemming.tool}</b>
          <pre>{live.toestemming.opdracht}</pre>
          <div className="axe-rp__knoppen">
            <button type="button" onClick={() => beantwoord('weigeren')}>Deny</button>
            {live.toestemming.altijdKan && <button type="button" onClick={() => beantwoord('altijd')}>Always</button>}
            <button type="button" className="axe-rp__ja" onClick={() => beantwoord('toestaan')}>Allow</button>
          </div>
        </div>
      )}
      <ul className="axe-rp__stappen" aria-label="Steps">
        {live.stappen.slice(0, 6).map((st, i) => (
          <li key={`${st.t}-${i}`} data-staat={st.staat}>
            <i aria-hidden />
            <span>{st.wat}</span>
          </li>
        ))}
      </ul>
      {git && (
        <div className="axe-rp__git">
          <GitBranch size={13} aria-hidden />
          <span>{gitStandTekst(git)}</span>
        </div>
      )}
    </>
  );
}

/* ── Mac ─────────────────────────────────────────────────────────────── */

const ACTIE_ICOON: Record<string, LucideIcon> = {
  mute: VolumeX, 'scherm-uit': Monitor, donker: Moon, iconen: AppWindow, wakker: Coffee,
  schermafbeelding: Camera, 'wat-zie-ik': ScanEye, instellingen: Settings,
};

/** Welke actie een schakelaar is, en of hij nu aan staat (kleur zit in de letter). */
function aan(id: string, s: Schakelaars | null, g: Geluid | null): boolean {
  if (id === 'mute') return Boolean(g?.stil);
  if (id === 'donker') return Boolean(s?.donker);
  if (id === 'iconen') return Boolean(s && !s.iconen);
  if (id === 'wakker') return Boolean(s?.wakker);
  return false;
}

export function MacSectie({
  schakelaars, geluid, zetVolume, vraag, uitvoer,
}: {
  schakelaars: Schakelaars | null;
  geluid: Geluid | null;
  zetVolume: (v: number) => void;
  vraag: (v: Verzoek) => void;
  uitvoer: string | null;
}) {
  const [opdracht, setOpdracht] = useState('');
  const [vol, setVol] = useState<number | null>(null);
  const getoond = vol ?? geluid?.volume ?? 0;
  return (
    <>
      <label className="axe-rp__volume">
        {geluid?.stil ? <VolumeX size={14} aria-hidden /> : <Volume2 size={14} aria-hidden />}
        <input
          type="range" min={0} max={100} value={getoond} aria-label="Volume"
          disabled={!geluid}
          onChange={(e) => setVol(Number(e.target.value))}
          onPointerUp={() => { if (vol != null) { zetVolume(vol); setVol(null); } }}
          onKeyUp={() => { if (vol != null) { zetVolume(vol); setVol(null); } }}
        />
        <span>{geluid ? `${getoond}%` : '—'}</span>
      </label>

      <div className="axe-rp__raster">
        {MAC_ACTIES.map((a) => {
          const Icoon = ACTIE_ICOON[a.id] ?? Settings;
          return (
            <button
              key={a.id} type="button" className="axe-rp__tegel" title={a.uitleg}
              data-aan={aan(a.id, schakelaars, geluid) || undefined}
              onClick={() => vraag({ soort: 'actie', actie: a })}
            >
              <Icoon size={16} aria-hidden />
              <span>{a.label}</span>
            </button>
          );
        })}
      </div>

      <div className="axe-rp__chips" aria-label="Open an app">
        {SNELLE_APPS.map((app) => (
          <button key={app} type="button" onClick={() => vraag({ soort: 'app', app, aanleiding: 'knop' })}>{app}</button>
        ))}
      </div>

      <form
        className="axe-rp__regel"
        onSubmit={(e) => { e.preventDefault(); const t = opdracht.trim(); if (t) { vraag({ soort: 'terminal', opdracht: t }); setOpdracht(''); } }}
      >
        <Terminal size={14} aria-hidden />
        <input value={opdracht} onChange={(e) => setOpdracht(e.target.value)} placeholder="Run a terminal command… (always asks)" aria-label="Terminal command" />
      </form>
      {uitvoer && <pre className="axe-rp__uitvoer">{uitvoer}</pre>}
    </>
  );
}

/* ── Open in één klik ────────────────────────────────────────────────── */

const OPEN_ICOON: Record<string, LucideIcon> = {
  notes: StickyNote, calendar: Calendar, mail: Mail, tasks: ListTodo, wacht: Hourglass,
  finance: Wallet, memory: Brain, phone: Smartphone,
};

export function OpenSectie({ vraag }: { vraag: (v: Verzoek) => void }) {
  return (
    <div className="axe-rp__raster axe-rp__raster--4">
      {OPEN_ITEMS.map((it) => {
        const Icoon = OPEN_ICOON[it.id] ?? FolderOpen;
        return (
          <button key={it.id} type="button" className="axe-rp__tegel" onClick={() => vraag({ soort: 'open', item: it })}>
            <Icoon size={16} aria-hidden />
            <span>{it.label}</span>
          </button>
        );
      })}
    </div>
  );
}

/* ── Managers ────────────────────────────────────────────────────────── */

/**
 * Status uit het gesprek zelf: staat jouw bericht onderaan, dan is de manager
 * ermee bezig; staat zijn antwoord onderaan, dan is hij klaar. Geen tweede
 * statusbron — de VPS schrijft voortgang al in datzelfde gesprek.
 */
function managerStand(id: string): { tekst: string; staat: 'leeg' | 'bezig' | 'klaar' | 'fout' } {
  const chat = laadManagerChat(id).filter((m) => m.role !== 'system');
  const laatste = chat[chat.length - 1];
  if (!laatste) return { tekst: 'No conversation yet', staat: 'leeg' };
  return {
    tekst: klembordRegel(laatste.text, 64),
    staat: laatste.error ? 'fout' : laatste.role === 'user' ? 'bezig' : 'klaar',
  };
}

export function ManagersSectie({ vraag, versie }: { vraag: (v: Verzoek) => void; versie: number }) {
  const managers = grokManagers();
  const [gekozen, kies] = useState<AxeAgentId | null>(null);
  const [tekst, setTekst] = useState('');
  void versie; // herteken als een bericht verstuurd is
  const naam = managers.find((m) => m.id === gekozen);
  return (
    <>
      <ul className="axe-rp__lijst">
        {managers.map((m) => {
          const st = managerStand(m.id);
          return (
            <li key={m.id}>
              <button type="button" data-gekozen={gekozen === m.id || undefined} onClick={() => kies(gekozen === m.id ? null : m.id)}>
                <i data-staat={st.staat} aria-hidden />
                <b>{m.kort ?? m.name}</b>
                <span>{st.tekst}</span>
              </button>
            </li>
          );
        })}
      </ul>
      {naam && (
        <form
          className="axe-rp__regel"
          onSubmit={(e) => { e.preventDefault(); const t = tekst.trim(); if (t) { vraag({ soort: 'manager', id: naam.id, tekst: t }); setTekst(''); } }}
        >
          <Send size={13} aria-hidden />
          <input value={tekst} onChange={(e) => setTekst(e.target.value)} placeholder={`Message ${naam.kort ?? naam.name}…`} aria-label={`Message ${naam.name}`} autoFocus />
        </form>
      )}
    </>
  );
}

/* ── Klembord en recente bestanden ───────────────────────────────────── */

export function KlembordSectie({
  klembord, recent, kopieer, wis, toon,
}: {
  klembord: string[];
  recent: RecentBestand[];
  kopieer: (t: string) => void;
  wis: () => void;
  toon: (pad: string) => void;
}) {
  const [alles, setAlles] = useState(false);
  useEffect(() => { if (!klembord.length) setAlles(false); }, [klembord.length]);
  const lijst = alles ? klembord : klembord.slice(0, 5);
  return (
    <>
      <div className="axe-rp__subkop">
        <span>Clipboard</span>
        {klembord.length > 0 && <button type="button" onClick={wis} aria-label="Clear clipboard history"><Trash2 size={12} /></button>}
      </div>
      {klembord.length === 0 ? (
        <p className="axe-rp__leeg">Copy something and it shows up here. Keys and tokens are never kept.</p>
      ) : (
        <ul className="axe-rp__lijst axe-rp__lijst--plat">
          {lijst.map((t) => (
            <li key={t}>
              <button type="button" title="Copy again" onClick={() => kopieer(t)}>
                <Copy size={12} aria-hidden />
                <span>{klembordRegel(t)}</span>
              </button>
            </li>
          ))}
          {klembord.length > 5 && (
            <li><button type="button" className="axe-rp__meer" onClick={() => setAlles(!alles)}>{alles ? 'Less' : `All ${klembord.length}`}</button></li>
          )}
        </ul>
      )}

      <div className="axe-rp__subkop"><span>Recent files</span></div>
      {recent.length === 0 ? (
        <p className="axe-rp__leeg">Nothing opened in the last three days.</p>
      ) : (
        <ul className="axe-rp__lijst axe-rp__lijst--plat">
          {recent.slice(0, 6).map((b) => (
            <li key={b.pad}>
              <button type="button" title={b.pad} onClick={() => toon(b.pad)}>
                <FolderOpen size={12} aria-hidden />
                <span><b>{b.naam}</b> <em>{b.map}</em></span>
              </button>
            </li>
          ))}
        </ul>
      )}
    </>
  );
}
