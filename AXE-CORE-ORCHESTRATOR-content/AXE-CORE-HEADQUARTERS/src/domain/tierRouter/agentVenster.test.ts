import { describe, it, expect } from 'vitest';
import {
  gewoneTaal, stappenUit, zichtbareVensters, managerRijen, managerVan, werkerRijen, regelVan,
  railRijen,
  railKolommen,
  VENSTER_NAGLOEI_MS, MAX_VENSTERS, MAX_WERKERS,
} from './agentVenster';
import type { AxeJob } from './axeJobRegels';
import type { AxeAgentId } from '@/domain/agents/roster';
import { agentById } from '@/domain/agents/roster';

describe('gewoneTaal', () => {
  it('maakt van de echte agent-lus-regels (25 sep) iets leesbaars', () => {
    expect(gewoneTaal('AXE started working directly, with a budget of 40 steps.')).toBe('On it.');
    expect(gewoneTaal('Step 1: $ df -h /')).toBe('Running df -h /');
    expect(gewoneTaal('Step 4: reading /opt/northsea/log.txt')).toBe('Reading /opt/northsea/log.txt');
    expect(gewoneTaal("Step 3: agent claims completion, verifying with `df -h /`.")).toBe('Checking my work.');
    expect(gewoneTaal('AXE finished in 3 steps and proved the result.')).toBe('Done, and checked.');
  });
  it('laat ruis weg', () => {
    expect(gewoneTaal('Step 2: no action taken, prompting to continue.')).toBeNull();
    expect(gewoneTaal('Proof command ran and produced the expected result.')).toBeNull();
    expect(gewoneTaal('')).toBeNull();
  });
});

describe('stappenUit', () => {
  it('houdt de laatste regels en geen dubbele achter elkaar', () => {
    const uit = stappenUit([
      'AXE started working directly, with a budget of 40 steps.',
      'Step 1: $ uptime',
      'Step 2: no action taken, prompting to continue.',
      'Step 3: $ uptime',
      'Step 4: $ df -h /',
    ], 4);
    expect(uit).toEqual(['On it.', 'Running uptime', 'Running df -h /']);
  });
});

describe('zichtbareVensters', () => {
  const job = (id: string, over: Partial<AxeJob> = {}): AxeJob => ({
    id, title: id, agent: 'northsea', state: 'running', startedAt: 0, sourceText: id, ...over,
  });
  it('lopend en net klaar blijven staan, oud klaar gaat weg', () => {
    const nu = 100_000;
    const jobs = [
      job('oud', { state: 'done', finishedAt: nu - VENSTER_NAGLOEI_MS - 1 }),
      job('net', { state: 'done', finishedAt: nu - 1_000 }),
      job('wacht', { state: 'waiting' }),
      job('loopt'),
    ];
    expect(zichtbareVensters(jobs, nu).map((j) => j.id)).toEqual(['net', 'wacht', 'loopt']);
  });
  it('nooit meer dan vier rond de core', () => {
    const jobs = Array.from({ length: 7 }, (_, i) => job(`j${i}`));
    expect(zichtbareVensters(jobs, 0)).toHaveLength(MAX_VENSTERS);
  });
});

describe('managerRijen', () => {
  const job = (id: string, over: Partial<AxeJob> = {}): AxeJob => ({
    id, title: id, agent: 'northsea', state: 'running', startedAt: 0, sourceText: id, ...over,
  });

  it('railRijen toont elke roster-agent behalve de core', () => {
    const ids = railRijen([], 0).map((r) => r.agent.id);
    expect(ids[0]).toBe('wingman');
    expect(ids).toContain('cron');
    expect(ids).toContain('memory');
    expect(ids).toContain('companion');
    expect(ids).not.toContain('axe');
    expect(ids).not.toContain('axemanager');
    expect(ids).not.toContain('northseamgr');
    expect(ids.length).toBeGreaterThan(5);
  });

  it('railKolommen splitst roster-volgorde: hoofdagents links, rest rechts', () => {
    const { links, rechts } = railKolommen(railRijen([], 0));
    // 26 nov: NorthSea/Trading/Developer/ThinkTank zijn nu managers en Browser is een gedeelde computer.
    expect(links.map((r) => r.agent.id)).toEqual(['wingman', 'memory', 'task', 'cron']);
    expect(rechts.map((r) => r.agent.id)).toEqual(['finance', 'apps', 'intel', 'companion']);
  });

  it('geeft altijd alle vijf de managers, in de volgorde van de roster', () => {
    const rijen = managerRijen([], 0);
    expect(rijen.map((r) => r.agent.id)).toEqual([
      'wingman', 'northsea', 'trading', 'developer', 'thinktank',
    ]);
    expect(rijen.every((r) => r.job === null && r.regel === '')).toBe(true);
  });

  it('kapt niet af op vier: vijf lopende managers houden alle vijf hun rij', () => {
    const jobs: AxeJob[] = [
      job('a', { agent: 'wingman' }),
      job('b', { agent: 'northsea' }),
      job('c', { agent: 'trading' }),
      job('d', { agent: 'developer' }),
      job('e', { agent: 'thinktank' }),
    ];
    const rijen = managerRijen(jobs, 0);
    expect(rijen.filter((r) => r.job != null)).toHaveLength(5);
  });

  // OS3, W3c: dit was het gat. Een job van Browser/Intel/Task/... draaide wél,
  // maar viel uit de kolom en was daarmee nergens rond de core te zien.
  it('hangt werk van een tier-2-werker onder zijn manager in plaats van het te laten verdwijnen', () => {
    const rijen = managerRijen([job('x', { agent: 'browser', title: 'Open the docs' })], 0);
    const wingman = rijen.find((r) => r.agent.id === 'wingman');
    expect(wingman?.job?.id).toBe('x');
    // Wie het doet staat erbij: anders lijkt het alsof Wingman zelf browst.
    expect(wingman?.regel).toBe('Browser · Open the docs');
  });

  it('elke tier-2/tier-3-agent en AXE zelf krijgt een zichtbare rij', () => {
    const werkers: AxeAgentId[] = [
      'browser', 'memory', 'task', 'cron', 'finance', 'apps', 'intel', 'companion', 'axe',
    ];
    for (const id of werkers) {
      const rijen = managerRijen([job('x', { agent: id, title: 'Doing the thing' })], 0);
      const bezet = rijen.filter((r) => r.job != null);
      expect(bezet, `geen rij voor ${id}`).toHaveLength(1);
      expect(bezet[0].agent.tier, `${id} hangt niet onder een tier-1 manager`).toBe('tier1');
      expect(bezet[0].regel, id).toBe(`${agentById(id).kort ?? agentById(id).name} · Doing the thing`);
    }
  });

  it('managerVan volgt de roster: app-machinerie naar Developer, dakloos werk naar Wingman', () => {
    expect(['memory', 'task', 'cron', 'finance', 'apps'].map((id) => managerVan(id as AxeAgentId)))
      .toEqual(['developer', 'developer', 'developer', 'developer', 'developer']);
    expect(['browser', 'intel', 'companion', 'axe'].map((id) => managerVan(id as AxeAgentId)))
      .toEqual(['wingman', 'wingman', 'wingman', 'wingman']);
    // Een manager houdt zijn eigen werk.
    expect(managerVan('trading')).toBe('trading');
    expect(managerVan('northsea')).toBe('northsea');
    expect(managerVan('axemanager')).toBe('axemanager');
    expect(managerVan('northseamgr')).toBe('northseamgr');
  });

  it('een manager die zelf werkt krijgt geen naam voor zijn zin geplakt', () => {
    const rijen = managerRijen([job('x', { agent: 'trading', title: 'Check my risk' })], 0);
    expect(rijen.find((r) => r.agent.id === 'trading')?.regel).toBe('Check my risk');
  });

  it('eigen werk en doorgeschoven werk delen één rij: de nieuwste wint', () => {
    const jobs = [
      job('eigen', { agent: 'wingman', startedAt: 10, title: 'Brief the crew' }),
      job('door', { agent: 'browser', startedAt: 20, title: 'Open the docs' }),
    ];
    const wingman = managerRijen(jobs, 0).find((r) => r.agent.id === 'wingman');
    expect(wingman?.job?.id).toBe('door');
  });

  it('een job die lang klaar is telt niet meer mee', () => {
    const nu = 100_000;
    const oud = job('oud', { agent: 'trading', state: 'done', finishedAt: nu - VENSTER_NAGLOEI_MS - 1 });
    const trading = managerRijen([oud], nu).find((r) => r.agent.id === 'trading');
    expect(trading?.job).toBeNull();
  });

  it('bij twee jobs op dezelfde manager wint de nieuwste', () => {
    const jobs = [
      job('oud', { agent: 'trading', startedAt: 10 }),
      job('nieuw', { agent: 'trading', startedAt: 20 }),
    ];
    const trading = managerRijen(jobs, 0).find((r) => r.agent.id === 'trading');
    expect(trading?.job?.id).toBe('nieuw');
  });
});

describe('regelVan', () => {
  const basis: AxeJob = {
    id: 'j', title: 'Check my risk', agent: 'trading', state: 'running',
    startedAt: 0, sourceText: 'check my risk',
  };

  it('neemt de slotzin zodra die er is', () => {
    expect(regelVan({ ...basis, state: 'done', summary: 'Risk back to 1.4%.' }))
      .toBe('Risk back to 1.4%.');
  });

  it('anders de laatste stap, in gewone taal', () => {
    expect(regelVan({ ...basis, stappen: ['Step 1: $ uptime', 'Step 2: $ df -h /'] }))
      .toBe('Running df -h /');
  });

  it('en zonder stappen gewoon waar AXE hem op zette', () => {
    expect(regelVan(basis)).toBe('Check my risk');
  });
});

describe('werkerRijen', () => {
  const job = (id: string, over: Partial<AxeJob> = {}): AxeJob => ({
    id, title: id, agent: 'browser', state: 'running', startedAt: 0, sourceText: id, ...over,
  });

  it('toont alleen tier 2 en 3, en alleen wie iets doet', () => {
    const rijen = werkerRijen([
      job('a', { agent: 'browser' }),
      job('b', { agent: 'intel' }),
      job('c', { agent: 'trading' }),   // manager: hoort links, niet hier
    ], 0);
    expect(rijen.map((r) => r.agent.id).sort()).toEqual(['browser', 'intel']);
  });

  it('is leeg als er niemand werkt', () => {
    expect(werkerRijen([], 0)).toEqual([]);
  });

  it('zet wie op je wacht bovenaan, daarna de nieuwste', () => {
    const rijen = werkerRijen([
      job('oud',   { agent: 'memory', startedAt: 10 }),
      job('nieuw', { agent: 'cron',   startedAt: 90 }),
      job('wacht', { agent: 'finance', startedAt: 20, state: 'waiting' }),
    ], 0);
    expect(rijen.map((r) => r.agent.id)).toEqual(['finance', 'cron', 'memory']);
  });

  it('kapt af op vijf, ook al lopen alle acht', () => {
    const alle = ['browser','memory','task','cron','finance','apps','intel','companion'];
    const rijen = werkerRijen(alle.map((a, i) => job(a, { agent: a as never, startedAt: i })), 0);
    expect(rijen).toHaveLength(MAX_WERKERS);
  });
});

describe('links en rechts tonen niet twee keer hetzelfde', () => {
  const job = (id: string, over: Partial<AxeJob> = {}): AxeJob => ({
    id, title: id, agent: 'browser', state: 'running', startedAt: 0, sourceText: id, ...over,
  });

  it('een werker die rechts staat, rolt niet ook op naar zijn manager', () => {
    const jobs = [job('a', { agent: 'browser' })];          // browser hoort bij wingman
    const rechts = werkerRijen(jobs, 0);
    const links = managerRijen(jobs, 0, new Set(rechts.map((r) => r.agent.id)));
    expect(rechts.map((r) => r.agent.id)).toEqual(['browser']);
    expect(links.find((r) => r.agent.id === 'wingman')?.job).toBeNull();
  });

  it('maar wat rechts niet past, rolt w\u00e9l op -- niets verdwijnt', () => {
    const alle = ['browser','memory','task','cron','finance','apps'];
    const jobs = alle.map((a, i) => job(a, { agent: a as never, startedAt: i }));
    const rechts = werkerRijen(jobs, 0);
    const links = managerRijen(jobs, 0, new Set(rechts.map((r) => r.agent.id)));
    const overgebleven = alle.filter((a) => !rechts.some((r) => r.agent.id === a));
    expect(overgebleven).toHaveLength(1);
    // De overgebleven werker is via zijn manager nog steeds te zien.
    expect(links.some((r) => r.job != null)).toBe(true);
  });
});

describe('26 nov: de managers zijn de DAX-bots', () => {
  it('zeven managers, en werk op een oude botnaam telt voor zijn manager', async () => {
    const { appManagerRijen, managerVoor } = await import('./agentVenster');
    expect(managerVoor('northsea')).toBe('northseamgr');
    expect(managerVoor('axemanager')).toBe('axemanager');
    const nu = Date.now();
    const job = { id: 'j', agent: 'northsea', state: 'running', title: 'Zoek kopers', sourceText: 'x', startedAt: nu - 1000 } as never;
    const rijen = appManagerRijen([job], nu);
    expect(rijen.map((r) => r.agent.id)).toEqual(['axemanager', 'projectsmgr', 'companionmgr', 'axon', 'tradingos', 'northseamgr', 'intelmgr']);
    expect(rijen.find((r) => r.agent.id === 'northseamgr')?.job).not.toBeNull();
  });
});
