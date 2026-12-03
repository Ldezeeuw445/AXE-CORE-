/**
 * Het rand-paneel (2 dec, Luka — Pulsar's diff-paneel in AXE-vorm).
 *
 * Een strook van 46 px aan de rechterrand van het scherm met drie icoontjes;
 * hover klapte hem uit tot een paneel: wat Claude nu doet (met de stappen en
 * zijn toestemmingsvragen), de git-stand van de projectmap waarin hij werkt
 * (+N −M en ongetrackte bestanden), en een veld om AXE bij te sturen terwijl
 * het werk loopt.
 *
 * De strip leest elke seconde dezelfde live-stand als de notch
 * (lees_claude_live) — geen eigen waarheid. Het bijstuur-veld praat met het
 * echte managergesprek van AXE (dezelfde weg als de notch-chat), dus het
 * antwoord landt in dat gesprek en hoeft hier niet nagemaakt te worden.
 */
import { useEffect, useRef, useState } from 'react';
import { Bot, GitBranch, MessageSquare, Send } from 'lucide-react';
import { claudeLive, klok, leesStand, type ClaudeLive } from '@/domain/overlay/claudeLive';
import { PANEEL_B, PANEEL_STRIP_B, gitStandTekst, leesGitStand, paneelHoogte, type GitStand } from '@/domain/overlay/randPaneel';
import { isTauriRuntime } from '@/infrastructure/config/apiUrl';
import { bewaarManagerChat, laadManagerChat, nieuwMsg } from '@/domain/agents/managerChatOpslag';
import { startManagerJob } from '@/presentation/store/managerJob';
import { syncManagerDraad } from '@/infrastructure/persistence/managerDraadSync';
import { AxeGezicht, CLAUDE_KORAAL } from '@/presentation/components/axe-core/AxeGezicht';
import './FloatPaneel.css';

export default function FloatPaneel() {
  const [open, setOpen] = useState(false);
  const [live, setLive] = useState<ClaudeLive | null>(null);
  const [gitRuw, setGit] = useState<GitStand | null>(null);
  const [tekst, setTekst] = useState('');
  const [note, setNote] = useState('');
  const vorigeSessie = useRef<string | null>(null);
  const bezig = useRef(false);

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
   * in de notch of op de Managers-tab. Geen tweede chat hier — dat zou een
   * tweede waarheid worden (dezelfde les als bij de pet). */
  const stuur = async () => {
    const t = tekst.trim();
    if (!t) return;
    setTekst('');
    bewaarManagerChat('axe', [...laadManagerChat('axe'), nieuwMsg('user', t)]);
    startManagerJob('axe', t);
    void syncManagerDraad(['axe']);
    setNote('Sent to AXE — the reply lands in the notch chat');
  };

  const kleur = live ? (live.toestand === 'wacht' ? '#fbbf24' : live.toestand === 'klaar' ? '#4ade80' : CLAUDE_KORAAL) : 'rgba(255,255,255,0.35)';

  return (
    <div
      className={`axe-rp ${open ? 'axe-rp--open' : ''}`}
      onPointerEnter={() => setOpen(true)}
      onPointerLeave={() => setOpen(false)}
    >
      {!open ? (
        <div className="axe-rp__strip" aria-hidden>
          <Bot size={17} style={{ color: kleur }} />
          <GitBranch size={16} style={{ color: git && !git.leeg ? '#4ade80' : 'rgba(255,255,255,0.35)' }} />
          <MessageSquare size={16} style={{ color: 'rgba(255,255,255,0.35)' }} />
        </div>
      ) : (
        <div className="axe-rp__paneel">
          <div className="axe-rp__kop">
            <AxeGezicht kleur={CLAUDE_KORAAL} stemming={live ? (live.toestand === 'wacht' ? 'wacht' : live.toestand === 'klaar' ? 'klaar' : 'werkt') : 'rust'} size={22} label="Claude" levend={Boolean(live)} />
            <b>Claude{live?.project ? ` · ${live.project}` : ''}</b>
            {live && <span className="axe-rp__klok">{klok(live.seconden)}</span>}
          </div>

          {!live ? (
            <p className="axe-rp__leeg">Claude is not working right now. Start a session and it shows up here live.</p>
          ) : (
            <>
              {live.vraag && <p className="axe-rp__vraag"><b>You asked</b> {live.vraag}</p>}
              <p className="axe-rp__nu">{live.nu}</p>

              {live.toestemming && (
                <div className="axe-rp__toestemming">
                  <b>Claude asks permission · {live.toestemming.tool}</b>
                  <pre>{live.toestemming.opdracht}</pre>
                  <div className="axe-rp__knoppen">
                    <button type="button" onClick={() => void beantwoord('weigeren')}>Deny</button>
                    {live.toestemming.altijdKan && <button type="button" onClick={() => void beantwoord('altijd')}>Always</button>}
                    <button type="button" className="axe-rp__ja" onClick={() => void beantwoord('toestaan')}>Allow</button>
                  </div>
                </div>
              )}

              <ul className="axe-rp__stappen" aria-label="Steps">
                {live.stappen.slice(0, 8).map((st, i) => (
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
          )}

          <form
            className="axe-rp__stuur"
            onSubmit={(e) => { e.preventDefault(); void stuur(); }}
          >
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
