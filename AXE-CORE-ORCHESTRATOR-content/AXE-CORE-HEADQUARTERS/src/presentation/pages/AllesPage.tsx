/**
 * Everything (3 dec, Luka): "een hele stijl voor mijn desktop ... alle
 * platformen, websites, apps en AI bij elkaar, netjes en terug te vinden."
 *
 * Drie bronnen die apart stonden, op één pagina met één zoekbalk:
 *   - My platforms  → zijn eigen apps (EIGEN_APPS), met hun echte logo's,
 *     openend in hun eigen shell via openEigenApp;
 *   - Mac apps      → /Applications op deze Mac, met het ECHTE icoon van elke
 *     app (de Rust-kant leest de icns en cached de png in ~/.axe/iconen);
 *     bestaat alleen in de app zelf, niet in een browser;
 *   - Web & AI      → zijn Bureau-links, met de "waarom" die hij er zelf
 *     bij zette.
 *
 * Zoeken staat bovenaan en filtert alle drie de bronnen tegelijk: "waar stond
 * die link ook alweer" en "open Xcode even" zijn dezelfde handeling hier.
 */
import { useEffect, useMemo, useState } from 'react';
import { Globe, MonitorDown, RefreshCw, Search } from 'lucide-react';
import { Page } from '@/presentation/components/surface/Page';
import { TabRuimte } from '@/presentation/components/layout/tabMaatstaf';
import AppLogo from '@/presentation/components/apps/AppLogo';
import { isTauriRuntime } from '@/infrastructure/config/apiUrl';
import { haalBureau } from '@/application/axe/bureau';
import { openEigenApp } from '@/infrastructure/gateways/eigenAppShell';
import { EIGEN_APPS } from '@/domain/eigenApps';
import { filterItems, groepeer, linksNaarItems, SOORT_TITEL, type LauncherItem } from '@/domain/launcher';

async function roep<T>(cmd: string, args?: Record<string, unknown>): Promise<T> {
  const { invoke } = await import('@tauri-apps/api/core');
  return invoke<T>(cmd, args);
}

interface MacApp {
  naam: string;
  pad: string;
}

const vak = { background: 'var(--surface-bg)', border: '1px solid var(--border-subtle)' };

/* Het echte icoon uit de .app zelf; zonder icoon een kalme letter. De png
   komt uit de schijfcache, dus alleen de eerste keer kost hij een sips-run. */
function MacAppIcoon({ app }: { app: MacApp }) {
  const [bron, setBron] = useState<string | null>(null);
  useEffect(() => {
    let actief = true;
    roep<string | null>('app_icoon', { pad: app.pad })
      .then((data) => { if (actief) setBron(data); })
      .catch(() => undefined);
    return () => { actief = false; };
  }, [app.pad]);
  return (
    <div className="flex h-9 w-9 flex-none items-center justify-center overflow-hidden rounded-[10px]"
      style={{ background: 'var(--tint)', border: '1px solid var(--tint-line)' }}>
      {bron
        ? <img src={bron} alt="" width={36} height={36} className="h-full w-full object-contain" loading="lazy" />
        : <span className="text-[13px] font-semibold" style={{ color: 'var(--accent-cyan)' }}>{app.naam.charAt(0).toUpperCase()}</span>}
    </div>
  );
}

function openLink(url: string) {
  if (isTauriRuntime()) {
    void roep('open_link', { url }).catch(() => window.open(url, '_blank', 'noopener'));
  } else {
    window.open(url, '_blank', 'noopener');
  }
}

export default function AllesPage() {
  const echt = isTauriRuntime();
  const [zoek, setZoek] = useState('');
  const [apps, setApps] = useState<MacApp[] | null>(null);
  const [links, setLinks] = useState<LauncherItem[]>([]);
  const [ververst, setVerverst] = useState(0);
  const [geladenVoor, setGeladenVoor] = useState(0);
  const bezig = geladenVoor !== ververst;

  useEffect(() => {
    let actief = true;
    const n = ververst;
    /* Apps en links laden tegelijk; de platforms staan al in de bundel. */
    const appLijst: Promise<MacApp[]> = echt
      ? roep<MacApp[]>('mac_apps').catch(() => [] as MacApp[])
      : Promise.resolve([] as MacApp[]);
    Promise.all([appLijst, haalBureau(true).catch(() => [])])
      .then(([as, ls]) => {
        if (!actief) return;
        setApps(as);
        setLinks(linksNaarItems(ls.filter((l) => !l.weg)));
      })
      .finally(() => { if (actief) setGeladenVoor(n); });
    return () => { actief = false; };
  }, [ververst, echt]);

  const items = useMemo<LauncherItem[]>(() => {
    const platformen: LauncherItem[] = EIGEN_APPS.map((a) => ({
      id: `platform-${a.id}`,
      naam: a.naam,
      soort: 'platform',
      url: a.url,
      waarom: a.vorm === 'bureaublad' ? 'Own window' : a.vorm === 'telefoon' ? 'Phone window' : 'Tablet window',
      eigenAppId: a.id,
    }));
    const macApps: LauncherItem[] = (apps ?? []).map((a) => ({
      id: `mac-${a.pad}`,
      naam: a.naam,
      soort: 'mac-app',
      pad: a.pad,
    }));
    return [...platformen, ...macApps, ...links];
  }, [apps, links]);

  const groepen = useMemo(() => groepeer(filterItems(items, zoek)), [items, zoek]);

  const kies = (i: LauncherItem) => {
    if (i.soort === 'platform' && i.eigenAppId) void openEigenApp(i.eigenAppId).catch(() => undefined);
    else if (i.soort === 'mac-app' && i.pad) void roep('open_app', { pad: i.pad }).catch(() => undefined);
    else if (i.url) openLink(i.url);
  };

  const platformItem = (i: LauncherItem) => EIGEN_APPS.find((a) => a.id === i.eigenAppId);

  return (
    <div className="flex min-h-0 flex-1 flex-col" data-axe-alles="v1">
      <TabRuimte vullen>
        <Page
          title="Everything"
          subtitle={apps === null ? 'Every app, platform and link in one place' : `${items.length} things, one search away`}
          actions={
            <button type="button" onClick={() => setVerverst((n) => n + 1)} disabled={bezig} aria-label="Refresh"
              className="flex items-center gap-1.5 rounded-button px-2.5 py-1 text-[12px] font-medium"
              style={{ background: 'var(--tint)', border: '1px solid var(--tint-line)', color: 'var(--accent-cyan)', opacity: bezig ? 0.6 : 1 }}>
              <RefreshCw size={12} className={bezig ? 'animate-spin' : undefined} />
            </button>
          }
        >
          <div className="mb-3 flex items-center gap-2 rounded-card px-3 py-2" style={vak}>
            <Search size={14} style={{ color: 'var(--text-muted)' }} />
            <input
              value={zoek}
              onChange={(e) => setZoek(e.target.value)}
              placeholder="Search apps, platforms, links…"
              aria-label="Search everything"
              className="min-w-0 flex-1 bg-transparent text-[13px] outline-none"
              style={{ color: 'var(--text-primary)' }}
            />
          </div>

          {groepen.map((g) => (
            <section key={g.soort} className="mb-4">
              <h2 className="mb-2 px-1 text-[11px] font-semibold uppercase tracking-wider" style={{ color: 'var(--text-muted)' }}>
                {SOORT_TITEL[g.soort]} <span className="font-normal">({g.items.length})</span>
              </h2>
              <div className="grid grid-cols-2 gap-2 md:grid-cols-3 xl:grid-cols-4">
                {g.items.map((i) => (
                  <button
                    key={i.id}
                    type="button"
                    onClick={() => kies(i)}
                    className="flex min-w-0 items-center gap-2.5 rounded-card px-3 py-2.5 text-left transition-transform hover:scale-[1.015]"
                    style={vak}
                  >
                    {i.soort === 'platform' ? (
                      <AppLogo name={platformItem(i)?.registerNaam ?? i.naam} size={36} />
                    ) : i.soort === 'mac-app' ? (
                      <MacAppIcoon app={{ naam: i.naam, pad: i.pad ?? '' }} />
                    ) : (
                      <div className="flex h-9 w-9 flex-none items-center justify-center rounded-[10px]"
                        style={{ background: 'var(--tint)', border: '1px solid var(--tint-line)' }}>
                        <Globe size={15} style={{ color: 'var(--accent-cyan)' }} />
                      </div>
                    )}
                    <div className="min-w-0">
                      <div className="truncate text-[13px] font-medium" style={{ color: 'var(--text-primary)' }}>{i.naam}</div>
                      {i.waarom && (
                        <div className="truncate text-[11px]" style={{ color: 'var(--text-muted)' }}>{i.waarom}</div>
                      )}
                    </div>
                  </button>
                ))}
              </div>
            </section>
          ))}

          {apps !== null && apps.length === 0 && !echt && (
            <p className="mt-2 flex items-center gap-2 px-1 text-[12px]" style={{ color: 'var(--text-muted)' }}>
              <MonitorDown size={13} />
              Mac apps show up in the AXE app on your Mac — this is the browser.
            </p>
          )}
          {zoek && groepen.length === 0 && (
            <p className="mt-4 px-1 text-[13px]" style={{ color: 'var(--text-muted)' }}>
              Nothing matches "{zoek}" — try a shorter word.
            </p>
          )}
        </Page>
      </TabRuimte>
    </div>
  );
}
