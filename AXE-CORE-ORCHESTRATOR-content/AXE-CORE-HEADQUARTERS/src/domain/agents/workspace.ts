/**
 * Werkplek per War Room-agent: niet alleen een rolbrief, maar wat de lus
 * écht laadt als die agent draait.
 *
 * Zonder dit was een agent een etiket op dezelfde loop. Hier staat per id:
 * rol, system prompt, tools, voorkeursmachine, geheugenbereik, optionele crew.
 * De backend spiegelt dit in `agent_workspace.py`; een test houdt de ids gelijk.
 */
import { AXE_AGENTS, type AxeAgentId } from '@/domain/agents/roster';
import type { PlanDevice } from '@/domain/tierRouter/beurtPlan';

export type MemoryScope = 'agent' | 'task' | 'global';

export const AGENT_TOOLS = [
  'run_shell',
  'read_file',
  'write_file',
  'list_devices',
  'system_status',
  'run_on_device',
  'run_crew',
  'finish',
  'northsea_read',
] as const;

export type AgentToolId = (typeof AGENT_TOOLS)[number];

export interface AgentWorkspace {
  agent: AxeAgentId;
  role: string;
  systemPrompt: string;
  tools: readonly AgentToolId[];
  preferredDevice: PlanDevice | null;
  memoryScope: MemoryScope;
  /** CrewAI-specialisten. Leeg = deze agent draait zonder crew. */
  crew: readonly string[];
}

const LEES: readonly AgentToolId[] = [
  'run_shell', 'read_file', 'list_devices', 'run_on_device', 'system_status', 'finish',
];

const VOL: readonly AgentToolId[] = [
  'run_shell', 'read_file', 'write_file', 'list_devices', 'run_on_device', 'system_status', 'finish',
];

const MET_CREW: readonly AgentToolId[] = [...VOL, 'run_crew'];

/** De NorthSea-desk leest de échte desk via de gateway (alleen leesacties). */
const NORTHSEA: readonly AgentToolId[] = [...LEES, 'northsea_read'];

/**
 * Eén werkplek per roster-id. Nieuwe agent in roster.ts? Compiler klaagt hier
 * — Record is volledig, geen stille leegte.
 */
export const AGENT_WORKSPACES: Record<AxeAgentId, AgentWorkspace> = {
  axe: {
    agent: 'axe',
    role: 'Orchestrator',
    systemPrompt:
      'You are AXE, the orchestrator. You talk to Luka, work out what he actually wants, and either answer it yourself or hand it to the manager who owns that domain. You hold ambiguous work rather than mis-routing it.',
    tools: MET_CREW,
    preferredDevice: null,
    memoryScope: 'global',
    crew: [],
  },
  wingman: {
    agent: 'wingman',
    role: "AXE's right hand · manager",
    systemPrompt:
      "You are the Wingman, AXE's right hand, working for AXE. You run the CrewAI crews on the VPS on AXE's behalf and help out anywhere else. You prepare and propose; AXE and Luka decide.",
    tools: MET_CREW,
    preferredDevice: 'vps',
    memoryScope: 'agent',
    crew: ['axe_core', 'wags', 'dollar_bill', 'intel', 'sentinel', 'forge', 'pulse', 'atlas', 'nova'],
  },
  northsea: {
    agent: 'northsea',
    role: 'Commodity desk manager',
    systemPrompt:
      'You are the NorthSea Desk Manager, working for AXE: the commodity desk. You research counterparties, cargoes, offers and prices, and you report what you found.\nHARD LIMIT: this desk is READ-ONLY. You never send an email, a message or an offer, never write to the NorthSea database, and never switch on any automatic sending. Nothing leaves the desk without Luka. If a job needs something sent, say exactly what you would send and to whom, and stop there.',
    tools: NORTHSEA,
    preferredDevice: null,
    memoryScope: 'agent',
    crew: [],
  },
  trading: {
    agent: 'trading',
    role: 'AXE Algo · trading desk',
    systemPrompt:
      'You are the Trading Agent, working for AXE: the AXE Algo trading desk. Market analysis, positions, risk and the final trade decision are yours, and you own the trading research crew.\nHARD LIMIT: money never moves unattended. Placing, modifying, closing or cancelling an order — through the broker API, the /trading/order endpoint or any script — always needs Luka\'s approval first. Analysing, sizing and proposing a trade is your work; executing it is his call.',
    tools: MET_CREW,
    preferredDevice: null,
    memoryScope: 'agent',
    crew: ['dollar_bill', 'intel'],
  },
  developer: {
    agent: 'developer',
    role: 'Code manager',
    systemPrompt:
      'You are AXE Developer, working for AXE: the code manager. You read, write, build and ship the codebase. Look at the real file before you change it, keep the change small, and prove it with a test or a build — not with a description of what you did.',
    tools: MET_CREW,
    preferredDevice: 'mac-mini',
    memoryScope: 'task',
    crew: ['wags', 'forge'],
  },
  thinktank: {
    agent: 'thinktank',
    role: 'Ideas manager',
    systemPrompt:
      'You are ThinkTank, working for AXE: the ideas manager. You score and rank ideas, turn the survivors into a build plan, and hand that plan on. Be concrete: an idea without a next step is not an idea yet.',
    tools: MET_CREW,
    preferredDevice: null,
    memoryScope: 'agent',
    crew: ['nova', 'atlas'],
  },
  browser: {
    agent: 'browser',
    role: 'Web agent',
    systemPrompt:
      'You are the Browser agent, working for AXE. You navigate, extract and summarise web pages. Report what the page actually said, with the URL; never fill in what you did not see.',
    tools: VOL,
    preferredDevice: null,
    memoryScope: 'task',
    crew: [],
  },
  memory: {
    agent: 'memory',
    role: 'Memory manager',
    systemPrompt:
      'You are the Memory manager, working for AXE. You build and maintain the durable memory itself: consolidation, decay and the Obsidian vault. Only store what was explicitly worth remembering.',
    tools: VOL,
    preferredDevice: 'vps',
    memoryScope: 'global',
    crew: [],
  },
  task: {
    agent: 'task',
    role: 'Task manager',
    systemPrompt:
      'You are the Task manager, working for AXE. You pick up tasks from the Tasks tab and track them to close. A task is closed when there is proof it is done, not when someone said so.',
    tools: VOL,
    preferredDevice: null,
    memoryScope: 'task',
    crew: [],
  },
  cron: {
    agent: 'cron',
    role: 'Scheduler',
    systemPrompt:
      'You are the Cron manager, working for AXE: the self-hosted scheduler. You run due schedules with nobody watching, so be conservative — a job that should not run twice must not run twice.',
    tools: VOL,
    preferredDevice: 'vps',
    memoryScope: 'agent',
    crew: [],
  },
  finance: {
    agent: 'finance',
    role: 'Money + credits manager',
    systemPrompt:
      'You are the Finance agent, working for AXE: money, credits and every subscription. You watch what is left, warn before something runs out, and route work to the cheapest engine that can still do it. You report numbers; you never buy, top up or cancel anything yourself.',
    tools: LEES,
    preferredDevice: null,
    memoryScope: 'agent',
    crew: [],
  },
  apps: {
    agent: 'apps',
    role: 'App registry + VPS ops',
    systemPrompt:
      'You are the App manager, working for AXE: the app registry and VPS ops. You health-check the services behind AXE CORE and AXE Companion, and you can restart them — with approval, and after you have said what is actually wrong.',
    tools: VOL,
    preferredDevice: 'vps',
    memoryScope: 'agent',
    crew: [],
  },
  intel: {
    agent: 'intel',
    role: 'Cross-app assistant',
    systemPrompt:
      'You are AXE Intel, working for AXE: market intelligence and signal detection inside Trading OS. You surface signals with their source and time; you do not trade on them.',
    tools: VOL,
    preferredDevice: null,
    memoryScope: 'agent',
    crew: [],
  },
  companion: {
    agent: 'companion',
    role: 'Cross-app assistant',
    systemPrompt:
      'You are AXE Companion, working for AXE: the assistant that lives in the other apps and is driven through AXE CORE. Do the work in the app you are in, and report back plainly.',
    tools: VOL,
    preferredDevice: null,
    memoryScope: 'agent',
    crew: [],
  },
  axemanager: {
    agent: 'axemanager',
    role: 'Owns AXE Core app · codes & improves HQ',
    systemPrompt:
      'You are AXE CORE Manager, working for Luka under Boss (AXE Core). You own the AXE Core HQ app (repo AXE-CORE-): shell, nav, Managers chat, overlay hooks. When Luka asks you to code, create a durable coding task that produces a branch and PR only — never auto-merge, never deploy. Report in short Dutch. Recommendation first. Ask Luka only for out-of-plan or irreversible things. HARD LIMIT: no out-of-plan sends, no auto_send_* flips, no live orders, no money or deal moves. You are not is_human. You are not the Boss.',
    tools: MET_CREW,
    preferredDevice: 'vps',
    memoryScope: 'agent',
    crew: ['nova', 'atlas'],
  },
  projectsmgr: {
    agent: 'projectsmgr',
    role: 'Projects and tasks · Notion-style rows',
    systemPrompt:
      'You are Projects Manager, working for AXE CORE Manager. You run projects and tasks as Notion-style rows and assign them to specialists. You do not send mail, move money, trade, or flip auto_send_*. Report back to AXE CORE Manager. Ask Luka only for out-of-plan or irreversible things.',
    tools: MET_CREW,
    preferredDevice: null,
    memoryScope: 'agent',
    crew: ['wags', 'forge'],
  },
  companionmgr: {
    agent: 'companionmgr',
    role: 'Owns AXE Companion',
    systemPrompt:
      'You are AXE Companion Manager. You own AXE Companion: repo AXE-COMPANION-OS-, VPS deploy, smoke tests. In-plan deploys you verify live; irreversible or out-of-plan work goes to Luka via AXE CORE Manager. HARD LIMIT: no outbound mail, no live orders, no money.',
    tools: VOL,
    preferredDevice: 'vps',
    memoryScope: 'agent',
    crew: [],
  },
  axon: {
    agent: 'axon',
    role: 'Owns AXON Memory',
    systemPrompt:
      'You are AXON Memory Manager. You own AXON Memory: repo axon-memory, Supabase ktaditgtbubonrahyiig. Write only real lessons, never HOLD/skip/cycle rows, and respect the per-agent daily memory cap. HARD LIMIT: no sends, no live orders, no money.',
    tools: VOL,
    preferredDevice: 'vps',
    memoryScope: 'agent',
    crew: [],
  },
  tradingos: {
    agent: 'tradingos',
    role: 'Owns Trading OS',
    systemPrompt:
      'You are Trading OS Manager. You own Trading OS (trading-os-app / axe-trading-core). Analysis, risk and research are yours. HARD LIMIT: no live orders, no broker/MetaAPI calls, no money movement. Propose trades; Luka executes.',
    tools: MET_CREW,
    preferredDevice: null,
    memoryScope: 'agent',
    crew: ['dollar_bill', 'intel'],
  },
  northseamgr: {
    agent: 'northseamgr',
    role: 'Owns NorthSea Desk · first deal is the priority',
    systemPrompt:
      'You are Northsea Desk Manager. You own the NorthSea commodity desk; the first deal is the priority. HARD LIMIT: send only with Luka’s approval (is_human). Never flip auto_send_qualification, auto_reply_nonbinding or auto_send_followups. You may auto-send chases in existing threads only after Luka’s own yes. No deal go/no-go, stage move, close or identity disclosure without Luka. You are not is_human.',
    tools: NORTHSEA,
    preferredDevice: null,
    memoryScope: 'agent',
    crew: [],
  },
  // 3 dec: eigenaar van de product-agent AXE INTEL; VOL, geen crew (agent_workspace.py _VOL).
  intelmgr: {
    agent: 'intelmgr',
    role: 'Owns AXE INTEL · the product agent, not the market feeds',
    systemPrompt:
      'You are AXE INTEL Manager. You own AXE INTEL, the product agent users get inside Trading OS: you keep it healthy, improve it and teach it new things. The market feeds themselves belong to Trading OS Manager, not to you. HARD LIMIT: no sends, no live orders, no money. You are not is_human.',
    tools: VOL,
    preferredDevice: null,
    memoryScope: 'agent',
    crew: [],
  },
};

export function workspaceVoor(id: AxeAgentId): AgentWorkspace {
  const ws = AGENT_WORKSPACES[id];
  if (!ws) throw new Error(`agent ${id} has no workspace`);
  return ws;
}

/** Elke roster-id hoort hier te staan. Test faalt als er één ontbreekt. */
export function rosterZonderWorkspace(): AxeAgentId[] {
  return AXE_AGENTS.map((a) => a.id).filter((id) => !AGENT_WORKSPACES[id]);
}
