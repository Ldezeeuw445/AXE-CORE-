import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';

const bron = (rel: string) => readFileSync(join(__dirname, rel), 'utf8');

describe('Home command center is aangesloten (25 nov v2)', () => {
  it('desktop Home toont het command center, mobiel de rails rond de core', () => {
    const home = bron('../../pages/Home.tsx');
    expect(home).toContain('HomeLiveDashboard');
    expect(home).toMatch(/!isMobile && <HomeLiveDashboard/);
    expect(home).toMatch(/\{isMobile && <AgentVensters \/>\}/);
    expect(home).not.toContain('ArchitectureWorkspace');
    expect(home).toMatch(/--axe-chat-onder/);
    expect(home).toMatch(/axe-home-bolvak/);
    expect(home).toMatch(/data-axe-home-view=\{coreView\}/);
    expect(home).toMatch(/\{isMobile && <div className="axe-home-status/);
  });

  it('3 dec: één inrichtbaar raster dat precies het scherm vult; de pagina schuift niet', () => {
    const dash = bron('HomeLiveDashboard.tsx');
    const raster = bron('home/HomeRaster.tsx');
    const css = bron('home/homeRaster.css');
    expect(dash).toContain('className="axe-hcc axe-hcc--raster"');
    expect(dash).toMatch(/<HomeRaster indeling=\{inricht\.indeling\}/);
    // Rijen delen de beschikbare hoogte; alleen een te klein venster schuift.
    expect(raster).toContain('rijHoogte(hoogte, rijen, gat)');
    expect(raster).toMatch(/'--home-rij' as string\]: `\$\{maat\.rij\}px`/);
    expect(css).toMatch(/\.axe-hcc-scroll \{[^}]*overflow-y: hidden/);
    expect(css).toMatch(/\.axe-hcc-scroll:has\(> \.axe-home-raster:not\(\[data-past\]\)\) \{ overflow-y: auto; \}/);
    expect(css).toMatch(/grid-template-columns: repeat\(var\(--kol, 24\), minmax\(0, 1fr\)\)/);
    // Boven de composer: de chatplaat krijgt zijn ruimte als opvulling.
    expect(css).toMatch(/padding-bottom: calc\(var\(--hcc-onder\)/);
    // Inrichten zoals Trading OS: bewaren per toestel, verbergen, terugzetten, herstellen.
    expect(raster).toContain("const OPSLAG = 'axe.home.indeling.v1'");
    expect(dash).toContain('inricht.herstel');
    expect(dash).toContain('inricht.toon(');
  });

  it('3 dec: de echte sphere en Reality Studio staan samen groot in het midden', () => {
    const home = bron('../../pages/Home.tsx');
    const dash = bron('HomeLiveDashboard.tsx');
    expect(home).toMatch(/sphere=\{\(\s*<SphereStage[\s\S]*?echteBol/);
    expect(dash).toContain('reality: <RealityStudio />');
    expect(dash).toMatch(/sphere: \(\s*<div className="axe-home-3d axe-home-3d--core"/);
  });

  it('alle kaarten uit het referentiedashboard staan erin', () => {
    const dash = bron('HomeLiveDashboard.tsx');
    // v4: elke kaarttitel is een link naar de detailpagina.
    for (const titel of ['Core overview', 'Services & devices', 'Live feed', 'Needs you', 'Apps health', 'Agents', 'Today', 'AI limits', 'System monitor', 'LLM providers']) {
      expect(dash).toContain(`<Kop tekst="${titel}" onKlik={() => navigate(`);
    }
    // Snelle commando's staan nu in de kopstrook.
    expect(dash).toContain('aria-label="Quick commands"');
    for (const kern of ['AI core', 'Memory', 'Voice', 'Agents', 'LLMs', 'System']) {
      expect(dash).toContain(`<KernTegel label="${kern}"`);
    }
    expect(dash).toContain('Executive briefing');
    expect(dash).toMatch(/setPalette\(true\)/);
    expect(dash).toMatch(/navigate\('\/notifications'\)/);
  });

  it('leest echte polls; eerlijke lege staten, niets verzonnen', () => {
    const dash = bron('HomeLiveDashboard.tsx');
    expect(dash).toContain('homeLiveStand');
    expect(dash).toContain('codingSeatsHeartbeat');
    expect(dash).toContain('lockscreenSnapshot');
    expect(dash).toContain('ledgerOverview');
    expect(dash).toContain('calendarJobs');
    expect(dash).toContain('laadDevices');
    expect(dash).toContain('useNotifications');
    expect(dash).toMatch(/useCoreStatusStore\(\(s\) => s\.status\?\.providers/);
    // De probe kent alleen de eerste die antwoordt; de volle lijst komt uit de sleutels.
    expect(dash).toContain('keysOverview');
    expect(dash).toMatch(/providerTegels\(providers, sleutels\.data/);
    expect(dash).toContain('recenteToestellen(');
    expect(dash).toContain('tijdlijnVandaag(');
    // KPI's en limieten komen uit bestaande bronnen, niet uit verzonnen getallen.
    for (const bron of ['usageCreditsSnapshot', 'abonnementVerbruik', 'listTrades', "from('core_tasks').select('status, updated_at')"]) expect(dash).toContain(bron);
    for (const kpi of ['Tasks · 24h', 'Failures · 24h', 'AI sessions today', 'App budgets', 'Tightest AI limit', 'Trading P&L']) expect(dash).toContain(`label="${kpi}"`);
    expect(dash).toContain('No closed trades yet, so no curve');
    expect(dash).toContain('No live metrics: the VPS snapshot did not answer.');
    expect(dash).toContain('No provider check yet.');
    expect(dash).not.toMatch(/Math\.random/);
    expect(dash).not.toContain('useLayoutEffect');
  });

  it('Needs you: Approve/Decline en Ask agent, Luka tikt zelf', () => {
    const dash = bron('HomeLiveDashboard.tsx');
    expect(dash).toContain('GoedkeuringActie');
    expect(dash).toMatch(/rijen=\{stand\.goedkeuringen\}/);
    expect(dash).toMatch(/onVraag=/);
    expect(dash).toMatch(/onBeslis=\{\(rij, akkoord\) => \{ void beslisAgentOk\(\{ akkoord, rij \}\)/);
    // Nergens een automatische beslissing.
    expect(dash).not.toMatch(/beslisAgentOk\(\{ akkoord: true/);
    expect(dash).toContain('Nothing is waiting on you.');
  });

  it('mislukte taken in de feed bieden Fix, niet alleen Retry', () => {
    const dash = bron('HomeLiveDashboard.tsx');
    expect(dash).toMatch(/fixDurableTask/);
    expect(dash).toMatch(/actie === 'fix'/);
    expect(dash).toMatch(/taakActieLabel/);
  });
});

describe('Home v4 (25 nov, t70u): KPI-tegels, Apps health, veilige Fix', () => {
  it('Apps health leest echte cron-runs, schema\'s en de VPS-diensten', () => {
    const dash = bron('HomeLiveDashboard.tsx');
    expect(dash).toContain("from('core_job_runs').select('app, status, created_at')");
    expect(dash).toContain("from('core_schedules')");
    expect(dash).toContain('appsGezondheid({');
    expect(dash).toMatch(/runs: runs\?\.rijen \?\? null, schemas: schemas\.data, diensten/);
    // v5: de runs komen per app per uur van de server; ruwe rijen alleen als terugval, gekapt en gemeld.
    expect(dash).toContain("sb.rpc('core_job_runs_per_uur', { p_uren: 24 })");
    expect(dash).toContain("afgekapt: rijen.length >= 1000");
    expect(dash).not.toContain('.limit(6000)');
    expect(dash).toContain('<AppRij key={a.id}');
  });

  it('Fix doet alleen veilige, bestaande acties; wat een OK nodig heeft gaat naar Waiting on you', () => {
    const dash = bron('HomeLiveDashboard.tsx');
    const fix = dash.slice(dash.indexOf('function FixKnop'), dash.indexOf('function Kop('));
    expect(fix).toContain('retryDurableTask(actie.taskId)');
    expect(fix).toContain('nav(actie.route)');
    expect(fix).not.toMatch(/fetch\(|call\(|vpsServiceRestart|cronRunNow|order|deploy|send|pay/i);
    expect(dash).not.toMatch(/vpsServiceRestart|cronRunNow|placeOrder|sendEmail|createDurableTask/);
    expect(dash).toContain("soort: 'wacht', route: '/wacht'");
    // De knop staat er alleen bij let-op of fout.
    expect(dash).toContain('fixAlsNodig(toon, fix ?? null)');
  });

  it('feedregels zijn één zin: ruwe JSON wordt leesbaar', () => {
    const dash = bron('HomeLiveDashboard.tsx');
    expect(dash).toMatch(/titel: eenRegel\(r\.titel\), sub: eenRegel\(r\.sub\)/);
  });
});

describe('Home v5: migratie voor de servertelling', () => {
  it('staat in de HQ-migraties, security invoker, niet voor anon', () => {
    const sql = readFileSync(join(__dirname, '../../../../supabase/migrations/20261125230000_job_runs_per_uur.sql'), 'utf8');
    expect(sql).toMatch(/create or replace function public\.core_job_runs_per_uur\(p_uren integer default 24\)/);
    expect(sql).toMatch(/security invoker/);
    expect(sql).toMatch(/revoke all on function public\.core_job_runs_per_uur\(integer\) from public, anon/);
    expect(sql).toMatch(/grant execute on function public\.core_job_runs_per_uur\(integer\) to authenticated, service_role/);
    expect(sql).toMatch(/NIET automatisch toegepast/);
  });
});

describe('Home v6: statuskaarten en groot scherm', () => {
  const dash = bron('HomeLiveDashboard.tsx');
  it('vier statuskaarten, alleen lezen; een test alleen na een klik', () => {
    for (const t of ['"Connectors"', '"Trading accounts"', '"Mail"', '"System status"']) expect(dash).toContain(`<Kop tekst=${t}`);
    // Accounts: de alleen-lezen lijst zonder token, nooit getAccounts (dat kan schrijven).
    expect(dash).toContain('leesAccountsZonderToken()');
    expect(dash).not.toMatch(/getAccounts\(/);
    expect(dash).not.toMatch(/\.token\b/);
    // mcpHubTest staat alleen in testMcp, en testMcp alleen in een onClick.
    expect(dash.match(/mcpHubTest\(/g)).toHaveLength(1);
    expect(dash).toMatch(/onClick=\{\(\) => \{ void testMcp\(\); \}\}/);
    // Geen inbox in AXE Core: dat staat er eerlijk bij.
    expect(dash).toContain('No inbox is connected to AXE Core');
  });
});

describe('Home v7: ochtendbrief uit bestaande polls', () => {
  it('bouwt de brief uit dezelfde polls, demo-handel, geen tweede fetch', () => {
    const dash = bron('HomeLiveDashboard.tsx');
    expect(dash).toContain('ochtendBrief({');
    expect(dash).toContain('wachtLijsten(wachtItems)');
    expect(dash).toContain('zetVak(vakTegels, vakStrook, vakBrief)');
    expect(dash).toContain('/demo/i.test');
    expect(dash).not.toMatch(/Math\.random/);
  });
});
