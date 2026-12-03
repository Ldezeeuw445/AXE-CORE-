/* ══════════════════════════════════════════════════════════════════════════
   NAV REGISTRY — single source of truth for tab/app names & routes.
   Used by BottomNav (rendering) and chatActionService (chat-driven navigation)
   so both always agree on what a tab is called and where it lives.

   Scope note: the Runtime workspace (RuntimeCanvas.tsx, fed by
   systemRegistryService.loadAxeOrganization) renders a different concept —
   the AXE ecosystem's org tree, including sibling *products* like
   "AXE Companion" and "AXE Intel" that are separate apps/repos, not tabs
   inside this HQ app. Those nodes intentionally have no entry here. Where a
   Runtime node *does* correspond to an in-app tab (e.g. "Trading OS" ->
   /trading-intel), its Runtime label is listed as a keyword alias below so chat
   still resolves it. Don't merge the two registries — they answer different
   questions ("what tab is this" vs "what does the AXE org look like") and
   collapsing them would force product-identity nodes to fake a route, or
   in-app-only tabs (Terminal, Cron Manager, etc.) to fake an org node.
   ══════════════════════════════════════════════════════════════════════════ */

export interface NavItem {
  path: string;
  label: string;
  /** Extra words/phrases (lowercase) that identify this tab in natural language. */
  keywords: string[];
  /**
   * When set, this tab hosts individual records that chat can deep-link
   * into (e.g. "open task X", "open document Y", "open cron job Z")
   * instead of just opening the tab. See `resolveRecordDeepLink` in
   * chatActionService.ts for the lookup logic per record type.
   */
  recordType?: 'task' | 'agent' | 'memory' | 'document' | 'cron';
}

export const NAV_ITEMS: NavItem[] = [
  { path: '/', label: 'Home', keywords: ['home', 'dashboard', 'main screen', 'main view'] },
  { path: '/managers', label: 'Managers', keywords: ['managers', 'manager', 'grok managers', 'workforce', 'war room'] },
  { path: '/northsea', label: 'NorthSea', keywords: ['northsea', 'northsea desk', 'north sea', 'northsea deals', 'deals', 'deal desk', 'commodity', 'commodity desk', '3d maps', 'maps', 'map'] },
  { path: '/bouwen', label: 'Build', keywords: ['bouwen', 'build', 'builder', 'code hub'] },
  { path: '/systeem', label: 'System', keywords: ['systeem', 'system', 'systems hub'] },
  { path: '/thinkthanks', label: 'THINKTHANKS', keywords: ['thinkthanks', 'think thanks', 'drop zone', 'inbox', 'build from drop', 'inspiration', 'reel'] },
  { path: '/ai-core', label: 'AI Core', keywords: ['ai core', 'core'] },
  { path: '/memory', label: 'Memory', keywords: ['memory', 'memories'], recordType: 'memory' },
  { path: '/memory/trading', label: 'Trading Memory', recordType: 'memory',
    keywords: ['trading memory', 'trading geheugen', 'lessons', 'lessen', 'decisions',
               'beslissingen', 'mistakes', 'fouten', 'intel', 'cycles', 'axe_trading_agent'] },
  { path: '/obsidian', label: 'Obsidian', keywords: ['obsidian', 'notes', 'vault', 'co-founder memory', 'reflections', 'durable memory'] },
  { path: '/knowledge', label: 'Knowledge Base', keywords: ['knowledge base', 'knowledge', 'kb', 'docs', 'document', 'documents'], recordType: 'document' },
  { path: '/mcp', label: 'MCP', keywords: ['mcp', 'mcp center'] },
  { path: '/infrastructure', label: 'Infrastructure', keywords: ['infrastructure', 'infra', 'servers'] },
  { path: '/control-plane', label: 'Control Plane', keywords: ['control plane'] },
  { path: '/table-editor', label: 'Table Editor', keywords: ['table editor', 'tables', 'database editor'] },
  { path: '/cron-manager', label: 'Cron Manager', keywords: ['cron manager', 'cron', 'scheduler', 'cron jobs', 'workflow', 'workflows'], recordType: 'cron' },
  { path: '/agents', label: 'Agents', keywords: ['agents', 'agent', 'full roster'], recordType: 'agent' },
  { path: '/crewai', label: 'CrewAI', keywords: ['crewai', 'crew ai', 'crew'] },
  { path: '/calendar', label: 'Calendar', keywords: ['calendar', 'agenda'] },
  { path: '/ledger', label: 'Ledger', keywords: ['ledger', 'grootboek', 'runs', 'job runs', 'logboek', 'alle taken', 'wat draaide er'] },
  { path: '/wacht', label: 'Waiting on you', keywords: ['wacht op jou', 'goedkeuringen', 'approvals', 'approval', 'waiting for me', 'wat wacht op mij', 'ja nodig', 'yes needed'] },
  { path: '/tasks', label: 'Tasks', keywords: ['tasks', 'todo', 'to-do', 'task'], recordType: 'task' },
  { path: '/bureau', label: 'Bureau', keywords: ['bureau', 'mijn links', 'my links', 'bladwijzers', 'bookmarks', 'linkjes'] },
  { path: '/alles', label: 'Everything', keywords: ['alles', 'everything', 'launcher', 'all apps', 'alle apps', 'apps', 'start', 'launchpad', 'open app'] },
  { path: '/chats', label: 'Chats', keywords: ['chats', 'gesprekken', 'conversations', 'zoek in chats', 'search chats', 'wat zei', 'what did i say'] },
  { path: '/brief', label: 'Daily Brief', keywords: ['daily brief', 'dagbrief', 'brief', 'briefing', 'wat is er gebeurd', 'what happened'] },
  { path: '/finance', label: 'Finance', keywords: ['finance', 'financien', 'budget', 'money'] },
  { path: '/trading', label: 'Trading', keywords: ['trading', 'trade', 'trades', 'markets', 'trading os', 'trading desk'] },
  { path: '/companion', label: 'AXE Companion', keywords: ['companion', 'axe companion', 'pocket trading'] },
  { path: '/notifications', label: 'Notifications', keywords: ['notifications', 'alerts', 'bell'] },
  {
    path: '/trading-intel',
    label: 'Trading Intel',
    keywords: [
      'trading intel',
      'trading research',
      'research desk',
      'market intel',
      'intel',
      'tradingagents',
      'trading agents',
      'research tab',
      'trading agent',
    ],
  },
  /* Legacy path kept for kluis/opgeslagen links; chat keywords live on /northsea.
     App redirects /maps-3d → /northsea. */
  { path: '/maps-3d', label: 'Northsea Desk', keywords: ['maps-3d'] },
  { path: '/code-editor', label: 'Code Editor', keywords: ['code editor', 'code', 'editor'] },
  { path: '/eve', label: 'EVE', keywords: ['eve'] },
  { path: '/browser', label: 'Browser', keywords: ['browser', 'axe browser', 'web browser', 'browser use', 'navigate', 'surf'] },
  { path: '/computer-use', label: 'Computer Use', keywords: ['computer use', 'personal computer use', 'my computer', 'mijn computer', 'mac control', 'control my mac'] },
  { path: '/portal', label: 'Portal', keywords: ['portal', 'gooi', 'naar mac', 'stuur naar mac', 'throw', 'send to mac', 'klembord', 'clipboard', 'airdrop'] },
  { path: '/device', label: 'Device Manager', keywords: ['device manager', 'device', 'phone', 'samsung', 'a17', 'toestel', 'telefoon', 'adb', 'mobile device'] },
  { path: '/devices', label: 'Devices', keywords: ['devices', 'device inventory', 'installations', 'presence', 'samsung', 'mac mini'] },
  { path: '/lock', label: 'Lock Screen', keywords: ['lock screen', 'lockscreen', 'vergrendelscherm', 'glance', 'lock', 'slot', 'startscherm'] },
  { path: '/lock/pin', label: 'Android PIN', keywords: ['android pin', 'numeric pin', 'keypad', 'slot'] },
  { path: '/organization', label: 'Organization', keywords: ['organization', 'org', 'team', 'org chart'] },
  { path: '/terminal', label: 'Terminal', keywords: ['terminal', 'console', 'shell', 'command line'] },
  { path: '/terminals', label: 'Terminals', keywords: ['terminals', 'machines', 'mac mini', 'imac', 'vps', 'ssh', 'hosts', 'worker starten'] },
  { path: '/developer', label: 'Command Center', keywords: ['command center', 'developer', 'dev tools', 'developer tools'] },
  { path: '/dax', label: 'DAX bots', keywords: ['dax', 'dax bots', 'computers', 'heartbeats', 'always on', 'always-on', '24/7'] },
  { path: '/settings', label: 'Settings', keywords: ['settings', 'preferences', 'configuration'] },
];

const DYNAMIC_NAV_KEY = 'axe_dynamic_nav_v1';

export function loadDynamicNavItems(): NavItem[] {
  try {
    const raw = localStorage.getItem(DYNAMIC_NAV_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw) as NavItem[];
    return Array.isArray(parsed) ? parsed : [];
  } catch {
    return [];
  }
}

export function registerDynamicNavItem(item: NavItem): void {
  try {
    const list = loadDynamicNavItems().filter(i => i.path !== item.path);
    list.unshift(item);
    localStorage.setItem(DYNAMIC_NAV_KEY, JSON.stringify(list.slice(0, 40)));
    try { window.dispatchEvent(new CustomEvent('axe-nav-changed', { detail: item })); } catch { /* */ }
  } catch (e) {
    console.warn('[navRegistry] registerDynamicNavItem failed', e);
  }
}

/**
 * De route die bij een paginanaam hoort.
 *
 * `windowManagerService.OPENABLE_PAGES` noemt pagina's zonder schuine streep
 * ("ai-core", "home"), omdat een los venster een label en een URL nodig heeft.
 * Die afbeelding stond maar op één plek: in de URL die `openPageOnMonitor` zelf
 * bouwt. Zodra iets anders ook moest weten waar `code-editor` heen gaat -- een
 * knop die buiten Tauri gewoon naar die pagina navigeert in plaats van niets te
 * doen -- werd het een tweede kopie van dezelfde regel.
 *
 * Dus hier, één keer, en `openPageOnMonitor` gebruikt hem ook voor zijn URL.
 */
export function routeVanPagina(pagina: string): string {
  return pagina === 'home' ? '/' : `/${pagina}`;
}

/** Static + THINKTHANKS/runtime-registered nav entries. */
export function getAllNavItems(): NavItem[] {
  const dyn = loadDynamicNavItems();
  if (!dyn.length) return NAV_ITEMS;
  const seen = new Set(NAV_ITEMS.map(i => i.path));
  return [...NAV_ITEMS, ...dyn.filter(i => i.path && !seen.has(i.path))];
}

/* ── Runtime org-tree node -> in-app tab route ──────────────────────────────
   A small, explicit lookup for the handful of Runtime workspace nodes
   (systemRegistryService.OrganizationNode.id) that correspond to a real tab
   in this app. Most Runtime nodes (providers, models, tools, MCP servers,
   AXE Companion, AXE Intel, ...) have no in-app route and intentionally have
   no entry here — the Runtime inspector only shows "Open tab" when a match
   exists. Keep this separate from NAV_ITEMS: it maps org-tree ids, not nav
   labels/keywords, and only needs entries where the mapping is real. */
const RUNTIME_NODE_ROUTES: Record<string, string> = {
  'applications:trading-os': '/trading-intel',
  'trading-os': '/trading-intel',
  'trading-os:agent': '/trading-intel',
  'trading-os:intel': '/trading-intel',
  'trading-os:chart': '/trading-intel',
  'trading-os:metaapi': '/trading-intel',
  'applications:trading-os:agent': '/trading-intel',
  'applications:trading-os:intel': '/trading-intel',
  'applications:trading-os:chart': '/trading-intel',
  'applications:trading-os:metaapi': '/trading-intel',
};

export function findRouteForRuntimeNodeId(nodeId: string): string | undefined {
  return RUNTIME_NODE_ROUTES[nodeId];
}

/** Desktop primary shell (BottomNav left|orb|right). Meer opens the rest. */
export const PRIMARY_NAV_PATHS = [
  '/', '/northsea', '/trading', '/managers',
  '/tasks', '/code-editor', '/calendar', '/settings',
] as const;

/** Paths shown in the primary bar (same as PRIMARY_NAV_PATHS). */
export const PRIMARY_NAV_SET = new Set<string>(PRIMARY_NAV_PATHS);

/**
 * Paden die alleen doorverwijzen (App.tsx `<Navigate>`). Ze blijven in NAV_ITEMS
 * zodat chat en oude links ze kennen, maar Meer toont ze niet: Luka (22 nov) --
 * "tabs die naar Home of Managers sturen moeten weg of gemaakt worden".
 */
export const DOORVERWIJZINGEN = new Set<string>([
  '/thinkthanks', '/ai-core', '/agents', '/organization', '/maps-3d', '/eve', '/devices', '/terminal',
]);

/** Meer in groepen, met per tab één regel wat je er vindt (23 nov, referentiemap). */
export const MEER_GROEPEN: { titel: string; paden: Record<string, string> }[] = [
  { titel: 'Work', paden: {
    '/wacht': 'Everything waiting on your yes or no',
    '/brief': 'What happened while you were away',
    '/chats': 'Search every conversation with AXE and the managers',
    '/bureau': 'Your links, sites and tools, with why they matter',
    '/alles': 'Every app, platform and link in one place',
    '/ledger': 'Every run, per app, with failures',
    '/notifications': 'Alerts from every app',
    '/memory': 'Memories, lessons, session notes',
    '/memory/trading': 'Trading lessons and decisions',
    '/obsidian': 'The durable vault',
    '/knowledge': 'Documents and knowledge base',
  } },
  { titel: 'Build & control', paden: {
    '/bouwen': 'Build hub: projects and agents',
    '/developer': 'Command center for developers',
    '/browser': 'AXE browser',
    '/computer-use': 'Let AXE use your Mac',
    '/portal': 'Photo, file or clipboard to your Mac',
    '/terminals': 'Mac mini · iMac · VPS shells',
  } },
  { titel: 'System', paden: {
    '/systeem': 'System hub',
    '/dax': 'DAX bots, always on',
    '/mcp': 'MCP servers and tools',
    '/cron-manager': 'Schedules and cron jobs',
    '/infrastructure': 'Servers and stack status',
    '/control-plane': 'Control plane',
    '/table-editor': 'Database tables',
    '/crewai': 'Old CrewAI page — the managers do this now',
  } },
  { titel: 'Apps & business', paden: {
    '/companion': 'AXE Companion',
    '/trading-intel': 'Trading research desk',
    '/finance': 'Subscriptions and costs',
    '/device': 'Phone and installs',
    '/lock': 'Lock screen',
    '/lock/pin': 'Android PIN',
  } },
];

/** Meer als groepen: alleen tabs die er echt zijn; wat nergens past komt onder "Other". */
export function meerGroepen(items: NavItem[] = meerNavItems()): { titel: string; items: (NavItem & { uitleg?: string })[] }[] {
  const per = new Map(items.map((i) => [i.path, i]));
  const gebruikt = new Set<string>();
  const uit: { titel: string; items: (NavItem & { uitleg?: string })[] }[] = MEER_GROEPEN.map((g) => ({
    titel: g.titel,
    items: Object.entries(g.paden).flatMap(([pad, uitleg]) => {
      const i = per.get(pad);
      if (!i) return [];
      gebruikt.add(pad);
      return [{ ...i, uitleg }];
    }),
  }));
  const rest = items.filter((i) => !gebruikt.has(i.path));
  if (rest.length) uit.push({ titel: 'Other', items: rest });
  return uit.filter((g) => g.items.length);
}

/** Apps launcher (Meer): everything not on the primary bar, plus DAX. Geen doorverwijzingen. */
export function meerNavItems(): NavItem[] {
  const primary = PRIMARY_NAV_SET;
  const extras = getAllNavItems().filter((i) => !primary.has(i.path) && !DOORVERWIJZINGEN.has(i.path));
  // Prefer DAX near the top of Meer.
  extras.sort((a, b) => {
    if (a.path === '/dax') return -1;
    if (b.path === '/dax') return 1;
    return a.label.localeCompare(b.label);
  });
  return extras;
}
