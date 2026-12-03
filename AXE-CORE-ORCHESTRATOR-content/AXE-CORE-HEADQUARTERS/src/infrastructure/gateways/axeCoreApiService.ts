/**
 * axeCoreApiService.ts
 * Frontend client for the AXE Core API (VPS micro-service).
 * Gives AXE CORE privileged access to Supabase, n8n, and GitHub.
 *
 * The browser never talks to api.axecompanion.com directly and never sees
 * the API key. Both dev (/proxy/axecore, Vite) and prod (/api/proxy/axecore,
 * this repo's Vercel function) are same-origin server-side proxies that
 * attach `Authorization: Bearer ${AXE_CORE_API_KEY}` themselves, from a
 * server-only env var. Configure on the server (Vercel project env vars /
 * .env for `vite dev`), never as a VITE_-prefixed variable:
 *   AXE_CORE_API_URL = https://api.axecompanion.com
 *   AXE_CORE_API_KEY = <your secret key>
 */

import type { AbonnementVerbruik } from '@/domain/abonnementVerbruik';
import type { UsageCreditsSnapshot } from '@/domain/usageCredits';
import type { NorthseaOverzicht } from '@/domain/northsea/chase';
import type { LockscreenMarket } from '@/domain/lockMarkets';
import type { TabData, TabNaam } from '@/domain/northsea/tabs/typen';
import type { KeystoreEntry, OpsCronJob, OpsCronRun } from '@/domain/controlPlane';
import { axeCoreApiUrl, axeCoreApiExtraHeaders, axeApiAuthHeaders } from '@/infrastructure/config/apiUrl';
import { agentBasis, markeerLokaalOnbereikbaar } from '@/infrastructure/config/agentHost';
import { editorRepoHeaders } from '@/infrastructure/config/editorRepo';

// axeCoreApiUrl() only rewrites this to a direct api.axecompanion.com call
// inside a PACKAGED Tauri app that was built with VITE_AXE_CORE_API_KEY set;
// otherwise (Vercel prod, `npm run dev` / `tauri:dev`) it's the same
// same-origin proxy path as before, which attaches the key server-side.
const BASE_URL = axeCoreApiUrl('/proxy/axecore', '/api/proxy/axecore').replace(/\/$/, '');
import { browserBasis } from '@/infrastructure/persistence/browserHostService';
import type { ServerAgent } from '@/domain/agents/serverStatus';
import type { AgentTierKaart } from '@/domain/agents/agentTiers';
import type { SindsSamenvatting } from '@/domain/chat/hoofdgesprek';

// The proxy path always exists in this app; whether the *server* actually
// has AXE_CORE_API_KEY configured is a runtime fact, not something the
// client can know statically. Call checkAxeApi() for a live answer.
export const isAxeApiConfigured = true;

/**
 * De basis voor DIT pad.
 *
 * Bijna alles gaat naar de VPS-API. De browser-agent is de uitzondering: die
 * mag ook op een van Luka's Macs draaien, en dan gaan alleen zijn eigen
 * routes daarheen. Zie domain/browserHosts.ts voor waarom dat een keuze is.
 *
 * De omleiding zit HIER en niet bij de twaalf browserfuncties, om een reden
 * die deze codebase al vaker heeft gekost: een dertiende functie die er later
 * bij komt zou de omleiding vergeten, en dan praat één stap van een sessie met
 * een andere machine dan de rest. Op één plek kan dat niet.
 */
async function basisVoor(path: string): Promise<string> {
  // De codeeragent bewerkt bestanden op de machine waar hij draait, dus die
  // machine is een keuze — zie config/agentHost.ts. Al het andere (marktdata,
  // geheugen, proxies) blijft waar de sleutels staan.
  // De preview draait in de repo van de editor, dus op dezelfde machine.
  // De preview draait in de repo van de editor, en de planner draait waar de
  // abonnementen staan: allebei op de agent-host, niet op de VPS.
  // De MCP-hub ook: die gebruikt de sleutels en de gh-login van de agent-host.
  if (path.startsWith('/claude/') || path.startsWith('/preview/') || path.startsWith('/planner/') || path.startsWith('/mcp/hub') || path.startsWith('/northsea/')) {
    return await agentBasis(BASE_URL).catch(() => BASE_URL);
  }
  if (!path.startsWith('/browser/agent')) return BASE_URL;
  return (await browserBasis().catch(() => '')) || BASE_URL;
}

/**
 * Een fetch die geen antwoord kreeg, met de bestemming erbij.
 *
 * WebKit zegt dan alleen "Load failed" (Chromium "Failed to fetch") -- geen
 * host, geen reden. In de Browser-tab stond precies dat in een rode balk,
 * terwijl de oorzaak een gekozen browser-host was die niet eens in DNS
 * bestond. Wie leest welke machine niet antwoordt, weet waar hij moet kijken.
 */
function onbereikbaar(url: string, e: unknown): Error {
  const ruw = e instanceof Error ? e.message : String(e);
  let host = url;
  try { host = new URL(url).host || url; } catch { /* relatief pad: laat staan */ }
  return new Error(`Cannot reach ${host} (${ruw}). The service is down, the address is wrong, or the network blocks it.`);
}

async function call<T = unknown>(
  method: string,
  path: string,
  body?: unknown,
): Promise<T> {
  // Ontwerpmodus (?ontwerp=1, alleen npm run dev): verzonnen antwoorden zodat
  // Settings → Accounts te zien is zonder login. In een build is DEV hard false
  // en verdwijnt deze tak met de import erin.
  if (import.meta.env.DEV) {
    const { ontwerpModus } = await import('@/infrastructure/supabase/ontwerpModus');
    if (ontwerpModus()) {
      const { ontwerpApi } = await import('@/infrastructure/supabase/ontwerpApi');
      const nep = ontwerpApi(method, path);
      if (nep !== undefined) return nep as T;
    }
  }
  const basis = await basisVoor(path);
  const url = `${basis}${path}`;
  const opties = (u: string): RequestInit => ({
    method,
    headers: {
      'Content-Type': 'application/json',
      ...axeCoreApiExtraHeaders(),
      ...axeApiAuthHeaders(u),
      ...(path.startsWith('/preview/') ? editorRepoHeaders() : {}),
    },
    body: body !== undefined ? JSON.stringify(body) : undefined,
  });
  let res: Response;
  try {
    res = await fetch(url, opties(url));
  } catch (e) {
    // NorthSea-gegevens zijn op de VPS dezelfde (gemeten 24 nov: zelfde velden).
    // Is de Mac mini even weg, dan de VPS -- niet stil: agentHostStand() zegt 'vps'.
    // Nooit voor /claude/*: dan zou de agent in de deploy-kopie werken.
    if (basis === BASE_URL || !path.startsWith('/northsea/') || !markeerLokaalOnbereikbaar()) {
      throw onbereikbaar(url, e);
    }
    const vpsUrl = `${BASE_URL}${path}`;
    try {
      res = await fetch(vpsUrl, opties(vpsUrl));
    } catch {
      throw onbereikbaar(url, e);
    }
  }
  if (!res.ok) {
    const err = await res.json().catch(() => ({ detail: res.statusText }));
    throw new Error(`AXE API ${res.status}: ${err.detail ?? res.statusText}`);
  }
  return res.json();
}

// ── Health ────────────────────────────────────────────────────────────────────
export async function checkAxeApi(): Promise<{
  status: string;
  supabase: boolean;
  n8n: boolean;
  github: boolean;
}> {
  return call('GET', '/health');
}

export interface AxeCoreRuntimeStatus {
  online: boolean;
  provider: string | null;
  source: 'axe-core';
  providers: Record<string, { configured: boolean; reachable: boolean; detail?: string }>;
}

export function axeCoreRuntimeStatus(): Promise<AxeCoreRuntimeStatus> {
  return call('GET', '/status/axe-core');
}

export interface AxeVoiceHealth {
  online: boolean;
  voice: string;
  reason?: string | null;
  source: 'axe-core';
}

export function axeVoiceHealth(): Promise<AxeVoiceHealth> {
  return call('GET', '/voice/health');
}

export async function axeVoiceTts(text: string): Promise<Blob> {
  const res = await fetch(`${BASE_URL}/voice/tts`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', ...axeCoreApiExtraHeaders() },
    body: JSON.stringify({ text }),
  });
  if (!res.ok) {
    const err = await res.json().catch(() => ({ detail: res.statusText }));
    throw new Error(`AXE voice ${res.status}: ${err.detail ?? res.statusText}`);
  }
  return res.blob();
}

// ══════════════════════════════════════════════════════════════════════════════
// DURABLE TASK KERNEL
// ══════════════════════════════════════════════════════════════════════════════

export type TaskRunStatus =
  | 'pending' | 'queued' | 'planning' | 'running' | 'in_progress'
  | 'blocked' | 'waiting_approval' | 'verifying' | 'retrying'
  | 'completed' | 'done' | 'failed' | 'cancelled' | 'rejected';

export interface DurableTaskRun {
  id: string;
  title: string;
  goal: string;
  description?: string | null;
  status: TaskRunStatus;
  priority: 'low' | 'medium' | 'high' | 'critical';
  assignee?: string | null;
  metadata: Record<string, unknown>;
  requested_by?: string;
  capability?: string;
  checkpoint: Record<string, unknown>;
  result?: Record<string, unknown> | null;
  error?: Record<string, unknown> | null;
  worker_id?: string | null;
  lease_token?: string | null;
  lease_expires_at?: string | null;
  attempt: number;
  max_attempts: number;
  revision: number;
  created_at: string;
  updated_at: string;
}

export interface DurableTaskStep {
  id: string;
  task_id: string;
  step_order: number;
  step_key?: string | null;
  title: string;
  status: string;
  kind: string;
  input: Record<string, unknown>;
  output?: Record<string, unknown> | null;
  error?: Record<string, unknown> | null;
  checkpoint: Record<string, unknown>;
}

export interface DurableTaskApproval {
  id: string;
  task_id: string;
  status: 'pending' | 'approved' | 'rejected' | 'expired' | 'cancelled' | 'superseded';
  wat?: string | null;
  waarom?: string | null;
  kind: string;
  title: string;
  detail: string;
  /** The backend stores the exact command/reason here. Voice approval must
   * inspect this instead of guessing from the human title. */
  metadata?: ({ command?: string | null; reason?: string | null } & Record<string, unknown>) | null;
  decided_by?: string | null;
  decision_reason?: string | null;
  created_at: string;
  /** Fase 2: zelfde record vanuit een manager-thread of reactie. */
  thread_id?: string | null;
  message_id?: string | null;
}

export interface DurableTaskEvent {
  sequence: number;
  task_id: string;
  step_id?: string | null;
  event_type: string;
  actor_type: 'user' | 'axe' | 'worker' | 'tool' | 'system';
  actor_id?: string | null;
  message?: string | null;
  data: Record<string, unknown>;
  created_at: string;
}

export interface DurableTaskSnapshot {
  task: DurableTaskRun;
  steps: DurableTaskStep[];
  approvals: DurableTaskApproval[];
  events: DurableTaskEvent[];
}

export async function createDurableTask(input: {
  title: string;
  goal: string;
  description?: string;
  priority?: DurableTaskRun['priority'];
  assignee?: string;
  requested_by?: string;
  capability?: string;
  execution_mode?: 'read' | 'patch' | 'execute';
  idempotency_key?: string;
  parent_task_id?: string;
  payload?: Record<string, unknown>;
  metadata?: Record<string, unknown>;
}): Promise<{ task: DurableTaskRun; created: boolean }> {
  return call('POST', '/tasks', input);
}

export async function listDurableTasks(opts?: {
  status?: TaskRunStatus;
  limit?: number;
}): Promise<{ tasks: DurableTaskRun[] }> {
  const params = new URLSearchParams();
  if (opts?.status) params.set('status', opts.status);
  if (opts?.limit) params.set('limit', String(opts.limit));
  const qs = params.toString();
  return call('GET', `/tasks${qs ? `?${qs}` : ''}`);
}

export async function updateDurableTask(
  taskId: string,
  fields: {
    title?: string;
    description?: string;
    priority?: DurableTaskRun['priority'];
    assignee?: string;
    metadata?: Record<string, unknown>;
  },
): Promise<{ task: DurableTaskRun }> {
  return call('PATCH', `/tasks/${encodeURIComponent(taskId)}`, fields);
}

export async function deleteDurableTask(taskId: string): Promise<{ ok: true }> {
  return call('DELETE', `/tasks/${encodeURIComponent(taskId)}`);
}

export async function getDurableTask(
  taskId: string,
  afterSequence = 0,
): Promise<DurableTaskSnapshot> {
  const qs = afterSequence > 0 ? `?after_sequence=${afterSequence}` : '';
  return call('GET', `/tasks/${encodeURIComponent(taskId)}${qs}`);
}

export async function claimDurableTask(
  workerId: string,
  leaseSeconds = 60,
): Promise<{ task: DurableTaskRun | null }> {
  return call('POST', '/tasks/claim', { worker_id: workerId, lease_seconds: leaseSeconds });
}

export async function heartbeatDurableTask(
  taskId: string,
  lease: { workerId: string; leaseToken: string; leaseSeconds?: number },
  checkpoint?: Record<string, unknown>,
): Promise<{ task: DurableTaskRun }> {
  return call('POST', `/tasks/${encodeURIComponent(taskId)}/heartbeat`, {
    worker_id: lease.workerId,
    lease_token: lease.leaseToken,
    lease_seconds: lease.leaseSeconds ?? 60,
    checkpoint,
  });
}

export async function transitionDurableTask(
  taskId: string,
  status: TaskRunStatus,
  input: {
    workerId?: string;
    leaseToken?: string;
    checkpoint?: Record<string, unknown>;
    result?: Record<string, unknown>;
    error?: Record<string, unknown>;
  } = {},
): Promise<{ task: DurableTaskRun }> {
  return call('POST', `/tasks/${encodeURIComponent(taskId)}/transition`, {
    status,
    worker_id: input.workerId,
    lease_token: input.leaseToken,
    checkpoint: input.checkpoint,
    result: input.result,
    error: input.error,
  });
}

export async function requestDurableTaskApproval(
  taskId: string,
  input: {
    kind: string;
    title: string;
    detail: string;
    target_type?: string;
    target_id?: string;
    expires_at?: string;
    metadata?: Record<string, unknown>;
  },
): Promise<{ approval: DurableTaskApproval }> {
  return call('POST', `/tasks/${encodeURIComponent(taskId)}/approvals`, input);
}

/**
 * Stop a running/waiting task. A status change, not a delete — the row,
 * steps and events stay readable afterwards (backend: task_worker's
 * TaskRepository.cancel, POST /tasks/{id}/cancel, added in 73950a5). Works
 * without a lease, unlike /transition, so the app can override a task even
 * while a worker still holds it.
 */
export async function cancelDurableTask(
  taskId: string,
  reason?: string,
  by: string = 'luka',
): Promise<{ task: DurableTaskRun }> {
  return call('POST', `/tasks/${encodeURIComponent(taskId)}/cancel`, { by, reason });
}

/** Nieuwe queued-kopie van een mislukte taak. Geen send, geen order. */
export async function retryDurableTask(
  taskId: string,
  by: string = 'luka',
): Promise<{ task: DurableTaskRun }> {
  return call('POST', `/tasks/${encodeURIComponent(taskId)}/retry`, { by });
}

/** Reparatietaak voor lint/project-check. Geen send, geen order. */
export async function fixDurableTask(
  taskId: string,
  by: string = 'luka',
): Promise<{ task: DurableTaskRun }> {
  return call('POST', `/tasks/${encodeURIComponent(taskId)}/fix`, { by });
}

export async function decideDurableTaskApproval(
  taskId: string,
  approvalId: string,
  approved: boolean,
  reason?: string,
  /** "Altijd": de VPS zet dit commando vast (nooit push/verwijderen/geld). */
  altijd?: boolean,
): Promise<{ approval: DurableTaskApproval; vast?: { ok: boolean; reden?: string } }> {
  return call(
    'POST',
    `/tasks/${encodeURIComponent(taskId)}/approvals/${encodeURIComponent(approvalId)}/decision`,
    { approved, decided_by: 'luka', reason, ...(altijd ? { altijd: true } : {}) },
  );
}

// ══════════════════════════════════════════════════════════════════════════════
// SUPABASE
// ══════════════════════════════════════════════════════════════════════════════

export interface TableRow extends Record<string, unknown> {
  id?: string;
}

export async function sbListTables(): Promise<Array<{ table_name: string; row_count: number }>> {
  return call('GET', '/supabase/tables');
}

// ══════════════════════════════════════════════════════════════════════════════
// MEMORY
// ══════════════════════════════════════════════════════════════════════════════
// Dedicated endpoints rather than sbRunSql: the `exec_sql` RPC behind
// /supabase/sql is read-only (an INSERT comes back as `syntax error at or near
// "into"`), so every memory write through it failed. These go through
// PostgREST with the service_role key instead, and take values as JSON so
// nothing has to be escaped into a SQL string.

export interface MemoryRow extends Record<string, unknown> {
  id?: string;
  user_id: string;
  category: string;
  key: string;
  value: string;
  confidence: number;
  metadata?: Record<string, unknown> | null;
  created_at?: string;
  updated_at?: string;
}

export async function memUpsert(entries: Array<{
  user_id: string;
  category: string;
  key: string;
  value: string;
  confidence?: number;
  metadata?: Record<string, unknown>;
}>): Promise<MemoryRow[]> {
  if (!entries.length) return [];
  return call('POST', '/memory/upsert', entries);
}

export async function memList(params: {
  user_id: string;
  category?: string;
  key_prefix?: string;
  limit?: number;
}): Promise<MemoryRow[]> {
  const qs = new URLSearchParams({ user_id: params.user_id });
  if (params.category) qs.set('category', params.category);
  if (params.key_prefix) qs.set('key_prefix', params.key_prefix);
  if (params.limit != null) qs.set('limit', String(params.limit));
  return call('GET', `/memory?${qs.toString()}`);
}

export async function memStats(userId: string): Promise<{
  total: number;
  by_category: Record<string, number>;
  last_updated: string | null;
}> {
  return call('GET', `/memory/stats?user_id=${encodeURIComponent(userId)}`);
}

export async function sbRunSql(sql: string): Promise<unknown[]> {
  return call('POST', '/supabase/sql', { sql });
}

export async function sbGetRows<T = TableRow>(
  table: string,
  opts: { limit?: number; offset?: number; orderBy?: string; orderDir?: 'asc' | 'desc'; filterCol?: string; filterVal?: string } = {},
): Promise<T[]> {
  const params = new URLSearchParams();
  if (opts.limit)     params.set('limit', String(opts.limit));
  if (opts.offset)    params.set('offset', String(opts.offset));
  if (opts.orderBy)   params.set('order_by', opts.orderBy);
  if (opts.orderDir)  params.set('order_dir', opts.orderDir);
  if (opts.filterCol) params.set('filter_col', opts.filterCol);
  if (opts.filterVal) params.set('filter_val', opts.filterVal);
  const qs = params.toString();
  return call<T[]>('GET', `/supabase/table/${table}${qs ? `?${qs}` : ''}`);
}

export async function sbInsertRow(table: string, data: Record<string, unknown>): Promise<TableRow[]> {
  return call('POST', `/supabase/table/${table}`, { data });
}

export async function sbUpdateRow(table: string, id: string, data: Record<string, unknown>): Promise<TableRow[]> {
  return call('PATCH', `/supabase/table/${table}/${id}`, { data });
}

export async function sbDeleteRow(table: string, id: string): Promise<{ deleted: boolean }> {
  return call('DELETE', `/supabase/table/${table}/${id}`);
}

// ══════════════════════════════════════════════════════════════════════════════
// N8N
// ══════════════════════════════════════════════════════════════════════════════

export interface N8nWorkflow {
  id: string;
  name: string;
  active: boolean;
  createdAt: string;
  updatedAt: string;
  nodes?: unknown[];
  tags?: Array<{ id: string; name: string }>;
}

export async function n8nListWorkflows(): Promise<N8nWorkflow[]> {
  return call('GET', '/n8n/workflows');
}

export async function n8nGetWorkflow(id: string): Promise<N8nWorkflow> {
  return call('GET', `/n8n/workflows/${id}`);
}

export async function n8nUpdateWorkflow(id: string, payload: Partial<N8nWorkflow>): Promise<N8nWorkflow> {
  return call('PUT', `/n8n/workflows/${id}`, payload);
}

export async function n8nActivate(id: string): Promise<unknown> {
  return call('POST', `/n8n/workflows/${id}/activate`);
}

export async function n8nDeactivate(id: string): Promise<unknown> {
  return call('POST', `/n8n/workflows/${id}/deactivate`);
}

export async function n8nExecute(id: string): Promise<unknown> {
  return call('POST', `/n8n/workflows/${id}/execute`);
}

export async function n8nListExecutions(wfId?: string): Promise<unknown[]> {
  const qs = wfId ? `?wf_id=${wfId}` : '';
  return call('GET', `/n8n/executions${qs}`);
}

// ══════════════════════════════════════════════════════════════════════════════
// SELF-HOSTED SCHEDULER (core_schedules) — replaces n8n for cron. AXE owns the
// whole loop: schedules in Postgres, a CRON_KEY-secured tick on the VPS runs them.
// ══════════════════════════════════════════════════════════════════════════════
export type CronActionType = 'prompt' | 'exec' | 'webhook' | 'crew' | 'flow' | 'observed' | 'planner' | 'northsea';
/** Waar een job draait: de VPS, de Mac (agent-host) of Supabase zelf (pg_cron). */
export type CronExecutor = 'vps' | 'mac' | 'supabase';

export interface CronSchedule {
  id: string;
  name: string;
  cron_expr: string;
  timezone: string;
  action_type: CronActionType;
  action_payload: Record<string, unknown>;
  enabled: boolean;
  next_run_at: string | null;
  last_run_at: string | null;
  last_status: 'ok' | 'fail' | 'timeout' | 'skipped' | 'no_output' | null;
  last_result: string | null;
  metadata: Record<string, unknown>;
  created_at: string;
  /** Sinds 16 sep 2026 kolommen (planning.py); oudere API's sturen ze niet. */
  app?: string;
  executor?: CronExecutor;
  job_key?: string | null;
  description?: string | null;
  consecutive_failures?: number;
  max_runtime_s?: number;
}

export interface CronScheduleInput {
  name: string;
  cron_expr: string;
  timezone?: string;
  action_type: CronActionType;
  action_payload: Record<string, unknown>;
  enabled?: boolean;
  metadata?: Record<string, unknown>;
}

export async function cronListSchedules(): Promise<CronSchedule[]> {
  const { schedules } = await call<{ schedules: CronSchedule[] }>('GET', '/cron/schedules');
  return schedules ?? [];
}

export async function cronCreateSchedule(input: CronScheduleInput): Promise<CronSchedule> {
  const { schedule } = await call<{ schedule: CronSchedule }>('POST', '/cron/schedules', input);
  return schedule;
}

export async function cronUpdateSchedule(id: string, patch: Partial<CronScheduleInput>): Promise<CronSchedule> {
  const { schedule } = await call<{ schedule: CronSchedule }>('PUT', `/cron/schedules/${id}`, patch);
  return schedule;
}

export async function cronDeleteSchedule(id: string): Promise<void> {
  await call('DELETE', `/cron/schedules/${id}`);
}

export async function cronRunNow(id: string): Promise<{ result: { status: string; output: string } }> {
  return call('POST', `/cron/schedules/${id}/run`);
}

// ── Grootboek en agenda: alle jobs en taken van alle apps ─────────────────────

export type LedgerSource = 'schedule' | 'planner' | 'launchd' | 'northsea' | 'manual' | 'pg_cron' | 'task';

export interface LedgerEntry {
  at: string;
  app: string;
  source: LedgerSource;
  /** 'run' voor een job, anders de capability van de taak. */
  kind: string;
  name: string;
  status: string;
  duration_ms: number | null;
  detail: string;
  ref_id: string;
  /** vps, mac of supabase; leeg bij taken. */
  executor?: string | null;
}

export async function ledgerList(opts: { app?: string; source?: LedgerSource; hours?: number; limit?: number } = {}): Promise<LedgerEntry[]> {
  const q = new URLSearchParams();
  if (opts.app) q.set('app_id', opts.app);
  if (opts.source) q.set('source', opts.source);
  q.set('hours', String(opts.hours ?? 168));
  q.set('limit', String(opts.limit ?? 500));
  const { entries } = await call<{ entries: LedgerEntry[] }>('GET', `/ledger?${q.toString()}`);
  return entries ?? [];
}

export interface LedgerTotal {
  app: string;
  source: string;
  status: string;
  n: number;
  laatste_at: string | null;
  laatste_fout_naam: string | null;
  laatste_fout_at: string | null;
}

/** Grootboek dat klopt: tellers over het hele venster + regels zonder gelukte routine-crons. */
export async function ledgerOverview(opts: { hours?: number; limit?: number; failsOnly?: boolean; source?: LedgerSource } = {}): Promise<{ entries: LedgerEntry[]; totals: LedgerTotal[] }> {
  const q = new URLSearchParams();
  if (opts.source) q.set('source', opts.source);
  q.set('hours', String(opts.hours ?? 168));
  q.set('limit', String(opts.limit ?? 500));
  if (opts.failsOnly) q.set('fails_only', 'true');
  const r = await call<{ entries: LedgerEntry[]; totals: LedgerTotal[] }>('GET', `/ledger/overview?${q.toString()}`);
  return { entries: r.entries ?? [], totals: r.totals ?? [] };
}

export interface CalendarJobItem {
  key: string;
  job_key: string;
  bron: 'schedule' | 'pg_cron';
  app: string;
  naam: string;
  executor: CronExecutor;
  soort: string;
  at: string;
  tot: string | null;
  aantal: number;
  herhaling: string | null;
  cron: string;
}

export interface CalendarJob {
  job_key: string;
  id: string | null;
  bron: 'schedule' | 'pg_cron';
  naam: string;
  app: string;
  executor: CronExecutor;
  soort: string;
  cron: string;
  enabled: boolean;
  next_run_at: string | null;
  last_run_at: string | null;
  last_status: string | null;
  consecutive_failures: number | null;
  description: string | null;
}

export async function calendarJobs(van: Date, tot: Date): Promise<{ items: CalendarJobItem[]; jobs: CalendarJob[] }> {
  const q = new URLSearchParams({ van: van.toISOString(), tot: tot.toISOString() });
  return call('GET', `/calendar/jobs?${q.toString()}`);
}

// ── Ops-register (axe_ops): cronjobs per app en de sleutelkluis ──────────────
// De VPS-API is de brug: de browser ziet de service_role-sleutel nooit. Zie
// "Keystore & cron control plane" in backend/axe_api/main.py.

export async function opsCronJobs(app: string): Promise<OpsCronJob[]> {
  const { jobs } = await call<{ jobs: OpsCronJob[] }>('GET', `/cron/jobs?app_name=${encodeURIComponent(app)}`);
  return jobs ?? [];
}

export async function opsCronRuns(app: string, name?: string, limit = 20): Promise<OpsCronRun[]> {
  const q = new URLSearchParams({ app_name: app, limit: String(limit) });
  if (name) q.set('name', name);
  const { runs } = await call<{ runs: OpsCronRun[] }>('GET', `/cron/runs?${q.toString()}`);
  return runs ?? [];
}

/** 202: pg_net vuurt asynchroon; de uitkomst staat binnen een minuut in /cron/runs. */
export async function opsCronRunNow(app: string, name: string): Promise<{ ok: boolean; request_id: number | null; note?: string }> {
  return call('POST', `/cron/jobs/${encodeURIComponent(app)}/${encodeURIComponent(name)}/run`);
}

/** Namen en of ze gevuld zijn -- nooit waarden. */
export async function keystoreList(app: string): Promise<KeystoreEntry[]> {
  const { keys } = await call<{ keys: KeystoreEntry[] }>('GET', `/keystore/${encodeURIComponent(app)}`);
  return keys ?? [];
}

/** Open vragen van de takenkernel (core_approvals is alleen service_role). */
export async function listPendingApprovals(limit = 50): Promise<DurableTaskApproval[]> {
  const { approvals } = await call<{ approvals: DurableTaskApproval[] }>('GET', `/approvals?status=pending&limit=${limit}`);
  return approvals ?? [];
}

/** Wat er open staat en wiens beurt het is (GET /stappen, gedeeld_log.py). */
export interface GedeeldeStap { id?: string | null; titel?: string | null; wie?: string | null; status?: string | null; sinds?: string | null; waarom?: string | null; is_stap?: boolean }
export async function gedeeldeStappen(): Promise<{ jouw_beurt: GedeeldeStap[]; ai_beurt: GedeeldeStap[]; samen: GedeeldeStap[] }> {
  const r = await call<{ jouw_beurt?: GedeeldeStap[]; ai_beurt?: GedeeldeStap[]; samen?: GedeeldeStap[] }>('GET', '/stappen');
  return { jouw_beurt: r.jouw_beurt ?? [], ai_beurt: r.ai_beurt ?? [], samen: r.samen ?? [] };
}

export type RitmeDag = { dag: string; aantal: number };

/** Ritme (22 nov): logregels per dag van alle AI's, laatste 30 dagen, oudste eerst. */
export async function logRitme(): Promise<{ dagen: RitmeDag[]; totaal: number }> {
  const r = await call<{ dagen?: RitmeDag[]; totaal?: number }>('GET', '/log/ritme');
  return { dagen: r.dagen ?? [], totaal: r.totaal ?? 0 };
}

/** `axe stap-af` vanuit de app: een stap dicht met de uitkomst. */
export async function stapAf(id: string, uitkomst: string, actor = 'luka'): Promise<void> {
  await call('POST', `/stappen/${encodeURIComponent(id)}/af`, { uitkomst, actor });
}

/** 'Do it for me' (rij.doe_zelf): AXE werkt één stap zelf af. Gooit met de reden als het niet mag. */
export async function stapZelf(id: string, actor = 'luka'): Promise<{ ok: boolean; titel?: string }> {
  return call('POST', `/stappen/${encodeURIComponent(id)}/zelf`, { actor });
}

/** 'Doe de rij' (backend/axe_api/rij.py): de open AI-stappen één voor één. */
export async function rijActieApi(actie: 'begin' | 'stop', actor = 'luka'): Promise<import('@/domain/chat/rijOpdracht').RijUitslag> {
  return call('POST', '/stappen/rij', { actie, actor });
}

export async function rijStand(): Promise<import('@/domain/chat/rijOpdracht').RijUitslag> {
  return call('GET', '/stappen/rij');
}

/** De echte routekaart van de draaiende API (FastAPI's eigen /openapi.json). */
export async function apiOpenApi(): Promise<unknown> {
  return call('GET', '/openapi.json');
}

// ══════════════════════════════════════════════════════════════════════════════
// GITHUB
// ══════════════════════════════════════════════════════════════════════════════

export async function ghListRepos(): Promise<Array<{ name: string; full_name: string; default_branch: string; updated_at: string }>> {
  return call('GET', '/github/repos');
}

export async function ghGetFile(repo: string, path: string, branch = 'orchestrator'): Promise<{ path: string; content: string; sha: string }> {
  return call('GET', `/github/file?repo=${encodeURIComponent(repo)}&path=${encodeURIComponent(path)}&branch=${branch}`);
}

export async function ghUpdateFile(repo: string, path: string, content: string, message: string, branch = 'orchestrator'): Promise<{ committed: boolean; sha: string }> {
  return call('PUT', '/github/file', { repo, path, content, message, branch });
}

export async function ghGetTree(repo: string, branch = 'orchestrator'): Promise<string[]> {
  return call('GET', `/github/tree?repo=${encodeURIComponent(repo)}&branch=${branch}`);
}

export async function ghCreatePr(repo: string, title: string, body: string, head: string, base = 'main'): Promise<{ pr_url: string; number: number }> {
  return call('POST', '/github/pr', { repo, title, body, head, base });
}

export async function ghCreateBranch(repo: string, branch: string, fromBranch = 'orchestrator'): Promise<{ created: boolean; branch: string; from: string; sha: string }> {
  return call('POST', '/github/branch', { repo, branch, from_branch: fromBranch });
}

export interface PrStatus {
  number: number; state: string; merged: boolean;
  mergeable: boolean | null; mergeable_state: string | null;
  title: string; head: string; base: string; html_url: string;
}

export async function ghGetPr(repo: string, number: number): Promise<PrStatus> {
  return call('GET', `/github/pr/${number}?repo=${encodeURIComponent(repo)}`);
}

export async function ghMergePr(repo: string, number: number, mergeMethod: 'merge' | 'squash' | 'rebase' = 'merge'): Promise<{ merged: boolean; sha: string | null; message: string | null }> {
  return call('POST', `/github/pr/${number}/merge`, { repo, merge_method: mergeMethod });
}

// ══════════════════════════════════════════════════════════════════════════════
// Control Plane
// ══════════════════════════════════════════════════════════════════════════════

export interface ControlPlaneRoute {
  id: string;
  kind: 'public' | 'internal' | 'hook' | 'integration';
  method: string;
  path: string;
  display_name: string;
  description?: string | null;
  target?: string | null;
  execution_mode: 'read' | 'patch' | 'execute';
  auth_required: boolean;
  enabled: boolean;
  metadata?: Record<string, unknown>;
}

export async function apiListRoutes(kind?: ControlPlaneRoute['kind']): Promise<ControlPlaneRoute[]> {
  const qs = kind ? `?kind=${encodeURIComponent(kind)}` : '';
  return call('GET', `/api/routes${qs}`);
}

export interface ControlPlaneTaskStep {
  title: string;
  status?: string;
  notes?: string | null;
  tool_name?: string | null;
  metadata?: Record<string, unknown>;
}

export interface ControlPlaneTaskCreate {
  title: string;
  description?: string | null;
  priority?: 'low' | 'medium' | 'high' | 'critical';
  source_app?: string;
  requested_by?: string | null;
  assignee?: string | null;
  capability?: string | null;
  execution_mode?: 'read' | 'patch' | 'execute';
  route_path?: string | null;
  payload?: Record<string, unknown>;
  metadata?: Record<string, unknown>;
  steps?: ControlPlaneTaskStep[];
}

export interface ControlPlaneTaskAction {
  decided_by?: string | null;
  notes?: string | null;
  metadata?: Record<string, unknown>;
}

export interface ControlPlaneHookPayload {
  task_id?: string | null;
  event_type?: string;
  source?: string | null;
  message?: string | null;
  payload?: Record<string, unknown>;
}

export interface ControlPlaneDispatchPayload {
  task_id?: string | null;
  route_path?: string | null;
  payload?: Record<string, unknown>;
  metadata?: Record<string, unknown>;
}

/** Direct agent execution payload — the shape the VPS agent endpoints consume
 *  when the LLM gateway dispatches a chat task (as opposed to a control-plane
 *  dispatch, which uses ControlPlaneDispatchPayload). */
export interface AgentExecutePayload {
  task: string;
  context?: string;
  conversation?: Array<{ role: string; content: string }>;
}

export async function apiListTasks(limit = 50, status?: string): Promise<unknown[]> {
  const qs = new URLSearchParams();
  qs.set('limit', String(limit));
  if (status) qs.set('status', status);
  return call('GET', `/api/tasks?${qs.toString()}`);
}

export async function apiCreateTask(payload: ControlPlaneTaskCreate): Promise<unknown> {
  return call('POST', '/api/tasks', payload);
}

export async function apiGetTask(id: string): Promise<unknown> {
  return call('GET', `/api/tasks/${id}`);
}

export async function apiApproveTask(id: string, payload: ControlPlaneTaskAction = {}): Promise<unknown> {
  return call('POST', `/api/tasks/${id}/approve`, payload);
}

export async function apiRejectTask(id: string, payload: ControlPlaneTaskAction = {}): Promise<unknown> {
  return call('POST', `/api/tasks/${id}/reject`, payload);
}

export async function apiGetPatch(id: string): Promise<unknown> {
  return call('GET', `/api/patches/${id}`);
}

export async function apiHookN8n(payload: ControlPlaneHookPayload): Promise<unknown> {
  return call('POST', '/api/hooks/n8n', payload);
}

export async function apiHookLangGraph(payload: ControlPlaneHookPayload): Promise<unknown> {
  return call('POST', '/api/hooks/langgraph', payload);
}

export async function apiRunLangGraph(payload: ControlPlaneDispatchPayload): Promise<unknown> {
  return call('POST', '/internal/langgraph/run', payload);
}

export async function apiExecuteOpenHands(payload: ControlPlaneDispatchPayload | AgentExecutePayload): Promise<unknown> {
  return call('POST', '/internal/openhands/execute', payload);
}

export async function apiExecuteOpenJarvis(payload: ControlPlaneDispatchPayload | AgentExecutePayload): Promise<unknown> {
  return call('POST', '/internal/openjarvis/execute', payload);
}

export async function apiExecuteOpenClaw(payload: ControlPlaneDispatchPayload | AgentExecutePayload): Promise<unknown> {
  return call('POST', '/internal/openclaw/execute', payload);
}

export async function apiExecuteKiloCode(payload: ControlPlaneDispatchPayload | AgentExecutePayload): Promise<unknown> {
  return call('POST', '/internal/kilocode/execute', payload);
}

export async function apiExecuteCrewAI(payload: ControlPlaneDispatchPayload): Promise<unknown> {
  return call('POST', '/internal/crewai/execute', payload);
}

export async function apiExecuteHermes(payload: ControlPlaneDispatchPayload | AgentExecutePayload): Promise<unknown> {
  return call('POST', '/internal/hermes/execute', payload);
}

/** Which local agent bridges (OpenHands/OpenJarvis/OpenClaw/KiloCode/Hermes)
 *  are actually wired on the VPS — i.e. have their {TOOL}_URL env var set.
 *  Honest status for the UI, no fabrication. */
export async function apiAgentsStatus(): Promise<Record<string, { configured: boolean }>> {
  return call('GET', '/internal/agents/status');
}

export async function apiTriggerN8n(payload: ControlPlaneDispatchPayload): Promise<unknown> {
  return call('POST', '/internal/n8n/trigger', payload);
}

// ══════════════════════════════════════════════════════════════════════════════
// EXEC — arbitrary shell execution on the VPS (deliberately unrestricted —
// see backend/axe_api/main.py's /internal/exec docstring for the tradeoff)
// ══════════════════════════════════════════════════════════════════════════════

export interface ExecResult {
  command: string;
  exit_code: number | null;
  timed_out: boolean;
  stdout: string;
  stderr: string;
}

export async function execCommand(command: string, timeout = 30): Promise<ExecResult> {
  return call('POST', '/internal/exec', { command, timeout });
}

// ══════════════════════════════════════════════════════════════════════════════
// CREWAI — Branch A: run the 9 specialist agents on the VPS
// ══════════════════════════════════════════════════════════════════════════════

export interface CrewRunRequest {
  task: string;
  context?: string;
  conversation?: Array<{ role: string; content: string }>;
  specialists?: string[];
  /** Extra env vars (Exa/Firecrawl/E2B/Qdrant keys, ...) injected into the
   *  crew's isolated venv subprocess for this run — see runCrewWithTools.ts. */
  tool_env?: Record<string, string>;
}

export async function crewRun(req: CrewRunRequest): Promise<{ status: string; result?: string; error?: string }> {
  return call('POST', '/crew/run', req);
}

// ══════════════════════════════════════════════════════════════════════════════
// CLAUDE CODE — Branch C: the real CLI in a whitelisted checkout on the host
// running axe_api. Not a model behind an API key: it reads and writes files,
// runs commands and uses git. See backend/axe_api/CLAUDE_CODE_SETUP.md.
//
// The host refuses the call before starting anything when the repo is not
// whitelisted, when the checkout sits on main/master, or when permission_mode
// is outside its allowed set. Those refusals arrive as HTTP 200 with
// status:'error' (same convention as /crew/run), so callers must read `status`
// and never treat a 200 as a completed run.
// ══════════════════════════════════════════════════════════════════════════════

/** Modes the host allows. bypassPermissions is deliberately not one of them. */
export type ClaudePermissionMode = 'default' | 'acceptEdits' | 'plan';

/**
 * Welke CLI de host aanroept. Beide draaien lokaal in een checkout op het
 * abonnement waarmee de host is ingelogd — geen gemeterde API-sleutel — en
 * beide gaan door dezelfde bewakingen in agent_runner.py: whitelist,
 * branchbescherming, sleutels uit de omgeving gestript.
 */
// Komt uit domain/: welke motoren bestaan is een regel, geen draaddetail.
// Geïmporteerd én heruitgevoerd, want dit bestand gebruikt hem zelf ook en de
// rest van de app haalde hem hier al -- één definitie, twee ingangen.
import type { AgentEngine } from '@/domain/abonnementChat';
export type { AgentEngine };

export interface ClaudeRunRequest {
  /** A name from the host's AGENT_REPOS whitelist — never a path. */
  repo: string;
  prompt: string;
  permission_mode?: ClaudePermissionMode;
  /** Seconds. The host caps this with its own AGENT_TIMEOUT default (900). */
  timeout?: number;
  /** Weggelaten is 'claude', zodat oudere aanroepers niets merken. */
  engine?: AgentEngine;
  /** Het model voor deze motor. Leeg = de CLI kiest zelf. */
  model?: string;
}

export interface ClaudeRunResult {
  status: 'ok' | 'error';
  result?: string;
  error?: string;
  repo?: string;
  /** The branch the run actually happened on, read from git at call time. */
  branch?: string;
  permission_mode?: string;
  exit_code?: number;
  meta?: Record<string, unknown> | null;
}

export interface ClaudeRepoInfo {
  path: string;
  exists: boolean;
  branch: string | null;
  /** False when the checkout is missing, or sitting on a protected branch. */
  runnable: boolean;
}

/** Can run long — a real code session, not a chat turn. No client timeout. */
export async function claudeRun(req: ClaudeRunRequest): Promise<ClaudeRunResult> {
  return call('POST', '/claude/run', req);
}

export interface WerkboomBestand {
  /** De twee tekens van `git status --porcelain`: M, A, D, ?? enzovoort. */
  staat: string;
  pad: string;
}

export interface WerkboomStatus {
  status: 'ok' | 'error';
  error?: string;
  repo?: string;
  branch?: string;
  bestanden?: WerkboomBestand[];
  aantal?: number;
  diffstat?: string;
  /** Commits die origin heeft en deze checkout niet, en andersom. Null zolang
   *  de branch nog niet op origin staat — dat is onbekend, niet nul. */
  achter?: number | null;
  vooruit?: number | null;
  schoon?: boolean;
}

export interface AgentCommitResult {
  status: 'ok' | 'error';
  error?: string;
  repo?: string;
  branch?: string;
  sha?: string;
  gepusht?: boolean;
  /** Waar bij een mislukte push op te letten: de commit staat dan wél lokaal. */
  gecommit?: boolean;
  bericht?: string;
}

/**
 * Wat er in de checkout gewijzigd is, vóór je het vastlegt.
 *
 * Apart van commit en met opzet eerst: zodra er gepusht is staat het op GitHub.
 * Een knop die commit zonder dat er iets te lezen viel, is een knop die je op
 * een dag indrukt terwijl er iets in staat dat je niet bedoelde.
 */
export async function agentWijzigingen(repo: string): Promise<WerkboomStatus> {
  return call('GET', `/claude/changes?repo=${encodeURIComponent(repo)}`);
}

/**
 * Leg vast wat de agent veranderde, en zet het op de werkbranch.
 *
 * Dezelfde bewakingen als een run: whitelist, git-checkout, nooit main of
 * master. Geen force, geen rebase, geen amend — dit duwt vooruit of het faalt.
 */
export async function agentCommit(
  repo: string, bericht: string, push = true,
): Promise<AgentCommitResult> {
  return call('POST', '/claude/commit', { repo, bericht, push });
}

export interface AgentSubscriptionUsage {
  label: string;
  runs_24h: number;
  runs_7d: number;
  ok_7d: number;
  failed_7d: number;
  input_tokens_7d: number;
  output_tokens_7d: number;
  last_run_at: number | null;
  last_status: string | null;
  last_limit_at: number | null;
  last_limit_message: string | null;
  rate_limited?: boolean;
  rate_limit_until?: number | null;
  current_task?: string | null;
  exact_remaining_available: boolean;
  remaining_note: string;
}

/** Wat elk abonnement nog kan, gemeten bij de aanbieder (zie domain/abonnementVerbruik.ts). */
export async function abonnementVerbruik(vers = false): Promise<{ accounts: AbonnementVerbruik[] }> {
  return call('GET', `/claude/subscriptions/usage${vers ? '?fresh=1' : ''}`);
}

export interface CodingSeatStatus {
  id: string;
  provider: string;
  label: string;
  email: string | null;
  org_id?: string | null;
  machine: string;
  logged_in: boolean | null;
  login_command: string;
  current_task: string | null;
  rate_limited: boolean;
  rate_limit_until: number | null;
  last_limit_message: string | null;
  remaining_note: string;
  shared_quota_with: string[];
  last_seen_at?: string | null;
  config_exists?: boolean;
  seat_id?: string;
  host?: string;
}

/** Mac mini heartbeat in core_coding_seats (service_role via de VPS). */
export async function codingSeatsHeartbeat(): Promise<{ seats: CodingSeatStatus[] }> {
  return call('GET', '/coding-seats');
}

/** Usage & Credits: sessies per stoel + app-budgetten. Config voor de load balancer zit in `config`. */
export async function usageCreditsSnapshot(): Promise<UsageCreditsSnapshot> {
  return call('GET', '/usage-credits');
}

/** Keys per app (GET /keys/overview): naam, doel, plek en status. Nooit een waarde. */
export type KeyStatus = 'works' | 'present' | 'missing' | 'broken' | 'unseen' | 'optional' | 'unused';

export interface KeyRow {
  name: string;
  purpose: string;
  where: string;
  status: KeyStatus;
  detail: string;
  feeds: string[];
  need?: 'required' | 'optional' | 'unused';
  /** Id in Models & Tests; de app vult de status daaruit aan. */
  provider?: string | null;
  warning?: string;
  /** Verbruik uit core_key_usage (sleutel_teller.py); ontbreekt tot de eerste aanroep. */
  usage?: KeyUsage;
}

export interface KeyUsage {
  calls_today: number;
  ok_today: number;
  failed_today: number;
  limited_today: number;
  tokens_today: number;
  calls_yesterday: number;
  calls_7d: number;
  last_status: number | null;
  last_at: string | null;
}

export interface KeysPerApp {
  app: string;
  manager: string;
  counts: Record<KeyStatus, number>;
  keys: KeyRow[];
}

export function testServerProviderKey(key: string): Promise<{ status: string }> {
  return call('POST', `/keys/provider-test/${encodeURIComponent(key)}`);
}

export async function keysOverview(): Promise<{ generated_at: string; apps: KeysPerApp[] }> {
  return call('GET', '/keys/overview');
}

/** Read-only tierkaart van de VPS (PR #214): agent → tier → model → stoel. */
export async function listAgentTiers(): Promise<AgentTierKaart> {
  return call('GET', '/agent-tiers');
}

/** Which repos this host will let Claude Code touch, and their live branches. */
export async function claudeRepos(): Promise<{
  repos: Record<string, ClaudeRepoInfo>;
  permission_modes: ClaudePermissionMode[];
  /** Welke CLI's op de host staan. Aanwezigheid, niet of je ingelogd bent. */
  engines?: Record<string, { label: string; aanwezig: boolean; login: string; alleen_lezen?: boolean; ingelogd?: boolean | null; account?: string | null }>;
  usage?: Record<string, AgentSubscriptionUsage>;
  seats?: CodingSeatStatus[];
}> {
  return call('GET', '/claude/repos');
}

// ══════════════════════════════════════════════════════════════════════════════
// CREWAI FLOWS — declarative crewai.flow/v1 pipelines (see flow_runner.py's
// FLOWS registry on the VPS for what's deployed, e.g. "trading_intelligence").
// Can run long (many sequential agent/crew stages) — no client-side timeout.
// ══════════════════════════════════════════════════════════════════════════════

export async function flowRun(
  flow: string,
  inputs: Record<string, unknown>,
): Promise<{ status: string; result?: string; state?: Record<string, unknown>; error?: string }> {
  return call('POST', '/flow/run', { flow, inputs });
}

// ══════════════════════════════════════════════════════════════════════════════
// SMARTTHINGS — server-side token (SMARTTHINGS_TOKEN on the VPS). See
// smartThingsService.ts, which prefers this path and falls back to a
// browser-stored token (direct-to-api.smartthings.com) when the VPS
// hasn't been configured yet.
// ══════════════════════════════════════════════════════════════════════════════

export async function stListDevicesVps(): Promise<{ items?: Array<{ deviceId: string; name: string; label?: string }> }> {
  return call('GET', '/smartthings/devices');
}

export async function stDeviceStatusVps(deviceId: string): Promise<unknown> {
  return call('GET', `/smartthings/devices/${encodeURIComponent(deviceId)}/status`);
}

export async function stDeviceCommandVps(
  deviceId: string,
  capability: string,
  command: string,
  args: unknown[] = [],
  component = 'main',
): Promise<unknown> {
  return call('POST', `/smartthings/devices/${encodeURIComponent(deviceId)}/commands`, { capability, command, arguments: args, component });
}

// ══════════════════════════════════════════════════════════════════════════════
// OSINT — real map data (axe_api /osint/*, adapters ported from the
// Intelligence Terminal prototype)
// ══════════════════════════════════════════════════════════════════════════════

export interface OsintLayerResult {
  status: 'ok' | 'error' | 'stale';
  fetched_at: string;
  count: number;
  items: Array<Record<string, unknown>>;
  error?: string;
  [key: string]: unknown;
}

export async function osintAll(): Promise<Record<string, OsintLayerResult>> {
  return call('GET', '/osint/all');
}

export async function osintLayer(name: string): Promise<OsintLayerResult> {
  return call('GET', `/osint/${encodeURIComponent(name)}`);
}

// ══════════════════════════════════════════════════════════════════════════════
// TTS — VPS Piper (offline, free, local)
// ══════════════════════════════════════════════════════════════════════════════

export async function tts(text: string, voice?: string): Promise<Blob> {
  const res = await fetch(`${BASE_URL}/tts`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ text, voice }),
  });
  if (!res.ok) {
    const err = await res.json().catch(() => ({ detail: res.statusText }));
    throw new Error(`TTS ${res.status}: ${err.detail ?? res.statusText}`);
  }
  return res.blob();
}

// ══════════════════════════════════════════════════════════════════════════════
// MCP — Model Context Protocol
// ══════════════════════════════════════════════════════════════════════════════

export async function mcpListServers(): Promise<Array<Record<string, unknown>>> {
  return call('GET', '/mcp/servers');
}

export async function mcpSaveServers(servers: Array<Record<string, unknown>>): Promise<{ saved: boolean; count: number }> {
  return call('POST', '/mcp/servers', servers);
}

// MCP-hub op de agent-host (backend/axe_api/mcp_hub.py): echte MCP over
// Streamable HTTP. De oude /mcp/servers-routes spraken geen MCP.
export interface McpHubServer {
  id: string;
  /** Het soort server; een verbinding is één exemplaar ervan. */
  sjabloon: string;
  naam: string;
  transport: 'http' | 'stdio';
  velden: Record<string, string>;
  /** Zelf toegevoegd (een tweede project of account), dus ook te verwijderen. */
  extra: boolean;
  categorie: 'ai' | 'infra' | 'storage' | 'comms' | 'dev';
  docs: string;
  uitleg: string;
  sleutelnaam: string | null;
  /** Waar de sleutel vandaan komt, of 'ontbreekt'. Nooit de waarde. */
  sleutel: string;
  klaar: boolean;
  per_dag: number | null;
}
export interface McpHubTest {
  status: 'online' | 'offline' | 'sleutel_ontbreekt';
  latency?: number;
  fout?: string;
  sleutelnaam?: string;
  tools?: { name: string; description: string }[];
}
/** Dagkoers voor de NorthSea-desk (koper, Brent, DXY) via de VPS, bron Yahoo.
 *  ok=false = geen prijs; er wordt nooit een koers verzonnen (backend/axe_api/markt_dag.py). */
export interface DeskDagkoers {
  ok: boolean;
  symbol: string;
  label?: string;
  source?: string;
  last?: number;
  changePct?: number | null;
  bars?: Array<{ t: number; c: number }>;
  error?: string;
}

export function deskDagkoers(symbol: 'XCUUSD' | 'BCOUSD' | 'DXY'): Promise<DeskDagkoers> {
  return call('GET', `/market/daily?symbol=${encodeURIComponent(symbol)}`);
}

// NorthSea: de commodity desk leest AXE Commodities alleen-lezen via de
// MCP-hub op de agent-host (backend/axe_api/northsea.py).
/** Home (26 nov): trading-accounts van de andere apps, zonder login of sleutel. Alleen lezen. */
export interface CompanionAccount { id: string; label: string; provider: string | null; status: string | null; verbonden: boolean; provider_status: string | null; modus: string | null; login: string | null; laatste_sync: string | null; aantal?: number }
export interface AccountsPerApp {
  companion: { accounts?: CompanionAccount[]; demo_testrijen?: number; fout?: string };
  trading_os: { bereikbaar: boolean; reden?: string; gedeeld_met_companion?: boolean; mt5?: { naam: string; server: string | null; valuta?: string | null; bijgewerkt: string | null }[]; fout?: string };
}
export function tradingAccountsPerApp(): Promise<AccountsPerApp> { return call('GET', '/home/trading-accounts'); }

export function northseaOverzicht(vers = false): Promise<NorthseaOverzicht> {
  return call('GET', `/northsea/overzicht${vers ? '?vers=true' : ''}`);
}

// De tabbladen naast Live Map: één vaste query per tabblad (northsea.TAB_SQL).
// Een lokale API van vóór deze tabbladen geeft 404; het tabblad zegt dat dan zelf.
/** Kan deze Mac versturen? De desk vraagt dit voordat hij een knop toont. */
export async function northseaVerstuurStatus(): Promise<{ kan_versturen: boolean; reden: string }> {
  return call('GET', '/northsea/verstuur/status');
}

/**
 * Eén goedgekeurd concept versturen.
 *
 * Gooit met de weigering van de edge function eráán vast
 * (`human_approval_provenance_missing`, `contact_policy_blocked`,
 * `draft_not_approved`). Die drie vragen om drie verschillende handelingen, dus
 * het scherm toont ze onveranderd.
 */
export async function northseaVerstuurConcept(
  draftId: string,
  requestedBy = 'axe-core-desk',
): Promise<{ ok: boolean; resend_email_id?: string; duplicate?: boolean }> {
  return call('POST', `/northsea/concept/${encodeURIComponent(draftId)}/verstuur`, { requested_by: requestedBy });
}

export function northseaTab<T extends TabNaam>(naam: T, vers = false): Promise<TabData[T]> {
  return call('GET', `/northsea/tab/${naam}${vers ? '?vers=true' : ''}`);
}

/** Eén deal op id, ook als hij niet in de actieve lijst staat (bv. 'lost'). */
export function northseaDeal(id: string): Promise<{ deal: TabData['deals']['deals'][number] | null }> {
  return call('GET', `/northsea/deal/${encodeURIComponent(id)}`);
}

/**
 * Eén governed NorthSea-actie (backend/axe_api/northsea_gateway.py): AXE CORE
 * als MCP-client van de NorthSea MCP, dezelfde grens als ChatGPT/Claude al
 * gebruiken. Geen eigen crew, geen eigen research -- de NorthSea MCP-tool
 * doet het werk en dit geeft zijn structured result ongewijzigd terug,
 * inclusief het `crew`-blok (route/backend/actual_crew/fallback_used) als de
 * tool CrewAI gebruikte. Alleen lees-/onderzoeksacties: zie ACTIONS in
 * northsea_gateway.py -- versturen/goedkeuren/schrijven staan hier niet in.
 */
export type NorthseaActie =
  | 'get_next_actions' | 'review_deal' | 'qualify_opportunity' | 'investigate_blockers'
  | 'assess_match' | 'process_reply' | 'research_counterparty' | 'prepare_outreach'
  | 'get_live_operations' | 'list_pending_approvals' | 'get_approval';

/**
 * Luka keurt NorthSea-mails goed en verstuurt ze, vanuit "Wacht op jou" (17 nov).
 * Stuurt zijn EIGEN sessietoken mee; de NorthSea-server controleert dat zelf
 * bij Supabase. Zonder inlog: een fout, nooit stil de service-sleutel.
 */
async function northseaMensToken(): Promise<string> {
  const { sessieClient } = await import('@/infrastructure/supabase/supabaseClient');
  const sb = await sessieClient();
  const token = sb ? (await sb.auth.getSession()).data.session?.access_token : undefined;
  if (!token) throw new Error('You are not signed in to AXE; sign in again and retry.');
  return token;
}

export async function northseaMensGoedkeuren(draftIds: string[]): Promise<{
  results: { draft_id: string; ok: boolean; sent?: boolean; code?: string; message?: string }[];
  sent: number;
}> {
  return call('POST', '/northsea/mens/goedkeuren', { draft_ids: draftIds, user_token: await northseaMensToken() });
}

/** Taken en ingekomen mails uit Wacht op jou, met Luka's eigen inlog (20 nov). */
export async function northseaMensItems(
  items: { kind: string; id: string }[],
  action: 'approve' | 'reject',
): Promise<{ results: { id: string; ok: boolean; code?: string; message?: string; status?: string }[]; ok: number }> {
  return call('POST', '/northsea/mens/items', { items, action, user_token: await northseaMensToken() });
}

export async function northseaMensBeslis(
  draftIds: string[],
  action: 'approve' | 'reject' | 'send',
): Promise<{
  results: { draft_id: string; ok: boolean; action?: string; sent?: boolean; code?: string; message?: string }[];
  ok: number;
  sent: number;
}> {
  return call('POST', '/northsea/mens/beslis', { draft_ids: draftIds, action, user_token: await northseaMensToken() });
}

/** Correcties als geheugen (backend/axe_api/gedeeld_log.py, 18 nov). */
export async function schrijfLes(regel: string, waarom = '', toepassen = ''): Promise<{ ok: boolean; les: string }> {
  return call('POST', '/lessen', { regel, waarom, toepassen, actor: 'luka' });
}

/** Eén managercontext (audit 19 nov): wat deze manager nu moet weten, compact. */
export async function leesManagerContext(agent: string): Promise<{ agent: string; context: string; bronnen?: Record<string, number> }> {
  return call('GET', `/managers/${encodeURIComponent(agent)}/context`);
}

export async function leesLessen(limit = 25): Promise<{ lessen: { wie: string; les: string; wanneer: string }[] }> {
  return call('GET', `/lessen?limit=${limit}`);
}

export async function northseaActie(actie: NorthseaActie, params: Record<string, unknown>): Promise<{
  action: string; tool: string; result: Record<string, unknown>;
}> {
  return call('POST', `/northsea/action/${actie}`, { params });
}

/**
 * northsea_get_live_operations, ongewijzigd doorgegeven (backend/northsea_mcp/
 * northsea_mcp/readtools.py::live_operations). Veldnamen blijven Engels/snake_case,
 * exact zoals de tool ze teruggeeft -- dit is geen SQL-aliascontract zoals TabData,
 * maar een passthrough van één bestaande MCP-tool.
 */
export interface NorthseaApprovalRow {
  approval_id: string;
  kind: string;
  deal_id?: string | null;
  deal?: string | null;
  subject?: string | null;
  gate?: string | null;
  status?: string | null;
  approval_type?: string | null;
  sensitive_action?: boolean;
  communication_id?: string | null;
  created_at?: string | null;
  updated_at?: string | null;
}

export interface NorthseaLiveOperations {
  generated_at: string;
  now_running: { note: string };
  recently_completed: Array<{ actor: string; action: string; at: string | null; summary: unknown }>;
  waiting: {
    followups_scheduled: number;
    chase_waiting_reply: number;
    items: Array<{ deal_id: string | null; due_at: string | null; reason: string | null }>;
  };
  approval_required: { count: number; items: NorthseaApprovalRow[] };
  failed: {
    last_failed_tick_at: string | null;
    research_failed_permanently: Array<{ action_queue_id: string; deal_id: string | null; blocker: string | null }>;
    crew_reviews_skipped_recent: Array<{ at: string | null; reason: string | null }>;
  };
  next_scheduled: {
    next_run_at?: string | null; last_run_at?: string | null; last_status?: string | null;
    enabled?: boolean; consecutive_failures?: number; source?: string; note?: string;
  };
  definition: string;
  source: string[];
}

export async function northseaLiveOperations(): Promise<NorthseaLiveOperations> {
  const { result } = await northseaActie('get_live_operations', {});
  return result as unknown as NorthseaLiveOperations;
}

// ── NorthSea Commodity — App Manager summary (pipeline / health / comms) ───
// Three more read-only NorthSea MCP tools, each behind its own GET endpoint
// (backend/axe_api/main.py's /northsea/pipeline-summary, /northsea/system-health,
// /northsea/communications-metrics) rather than northseaActie() above — App
// Manager (AppsPage.tsx) wants these on load, same as vpsStatus()/buildStatus().
// Field names mirror the tools' real return shape (backend/northsea_mcp/
// northsea_mcp/readtools.py::pipeline_summary/system_health/communications_metrics)
// exactly; nothing here invents a field the tool doesn't return.

export interface NorthseaPipelineMetric {
  name: string;
  value: number;
  definition: string;
  source: string[];
  ids?: string[];
}

export interface NorthseaPipelineSummary {
  generated_at: string;
  metrics: NorthseaPipelineMetric[];
  by_stage: Record<string, number>;
  by_execution_state_excluding_lost: Record<string, number>;
  by_qualification_status: Record<string, number>;
  readiness_buckets: Record<string, number>;
  map_state_counts: Record<string, number>;
  notes: string[];
  by_gate_passed: Record<string, number>;
  source: string[];
}

/** Deal-pipeline counts (open/active/blocked/awaiting-approval/won) plus the
 *  stage and gate funnel — northsea_get_pipeline_summary, unchanged. */
export async function northseaPipelineSummary(): Promise<NorthseaPipelineSummary> {
  return call('GET', '/northsea/pipeline-summary');
}

export interface NorthseaSystemHealth {
  generated_at: string;
  mcp_version: string;
  database: {
    reachable: boolean; tables_loaded: number; load_ms?: number;
    table_errors: Record<string, string>; truncated_tables: string[];
  };
  scheduler: {
    next_run_at?: string | null; last_run_at?: string | null; last_status?: string | null;
    enabled?: boolean; consecutive_failures?: number; source?: string; note?: string;
  };
  crewai: { available: boolean | null; note: string; routes?: unknown; fallback?: unknown; studio_optional?: unknown };
  research: Record<string, unknown>;
  not_covered: string[];
  source: string[];
}

/** Scheduler/database/CrewAI-availability status — northsea_get_system_health,
 *  unchanged. `not_covered` lists what this check deliberately does not see
 *  (the AXE CORE desktop runtime, Resend delivery, edge function health). */
export async function northseaSystemHealth(): Promise<NorthseaSystemHealth> {
  return call('GET', '/northsea/system-health');
}

export interface NorthseaCommunicationsMetrics {
  generated_at: string;
  window_weeks: number;
  by_week: Record<string, Record<string, number>>;
  by_channel: Record<string, number>;
  outbound_email_delivery: Record<string, number>;
  bounced_total: number;
  inbound_with_analysis: number;
  inbound_total: number;
  drafts_by_status: Record<string, number>;
  definition: string;
  source: string[];
}

/** Weekly inbound/outbound communication volume — northsea_get_communications_metrics,
 *  unchanged. `weeks` defaults to 12, matching the tool's own default. */
export async function northseaCommunicationsMetrics(weeks = 12): Promise<NorthseaCommunicationsMetrics> {
  return call('GET', `/northsea/communications-metrics?weeks=${weeks}`);
}

/** Plaatsen in de buurt: Overpass en Nominatim via de VPS (die zetten de User-Agent die ze eisen). */
export function placesOverpass(query: string): Promise<unknown> { return call('POST', '/places/overpass', { query }); }
/** Zaken van een soort rond een punt via Nominatim (snel, met uren en telefoon): Overpass-vormig antwoord. */
export function placesNearby(filters: readonly string[], lat: number, lng: number, straalM: number): Promise<unknown> {
  return call('GET', `/places/nearby?filters=${encodeURIComponent(filters.join(','))}&lat=${lat}&lng=${lng}&r=${Math.round(straalM)}`);
}
export function placesGeocode(q: string): Promise<Array<{ lat: string; lon: string; display_name?: string }>> {
  return call('GET', `/places/geocode?q=${encodeURIComponent(q)}`);
}

/** Het slotscherm-overzicht van de VPS: koersen, machines, diensten en wat aandacht vraagt. Ook voor de stem. */
export type { LockscreenMarket } from '@/domain/lockMarkets';
export interface LockscreenSnapshot {
  markets: LockscreenMarket[];
  systems: { id: string; name: string; online: boolean; cpu: number | null; mem: number | null; disk: number | null; source?: string | null; measured_at?: string | null; age_seconds?: number | null; stale?: boolean }[];
  services: { id: string; name: string; ok: boolean | null; detail?: string }[];
  attention: { severity: string; title: string; count: number; ago_s: number | null; route: string }[];
  attention_total: number;
}
export function lockscreenSnapshot(): Promise<LockscreenSnapshot> { return call('GET', '/lockscreen/snapshot'); }

export interface McpHubSjabloon { id: string; naam: string; velden: { id: string; label: string; standaard?: string }[] }
export function mcpHubLijst(): Promise<{ servers: McpHubServer[]; sjablonen: McpHubSjabloon[] }> { return call('GET', '/mcp/hub'); }
export function mcpHubVoegToe(sjabloon: string, label: string, velden: Record<string, string>): Promise<McpHubServer> {
  return call('POST', '/mcp/hub/verbinding', { sjabloon, label, velden });
}
export function mcpHubVerwijder(id: string): Promise<{ verwijderd: string }> {
  return call('DELETE', `/mcp/hub/verbinding/${encodeURIComponent(id)}`);
}
export function mcpHubTest(id: string): Promise<McpHubTest> { return call('POST', `/mcp/hub/${encodeURIComponent(id)}/test`, {}); }
export function mcpHubRoep(id: string, tool: string, args: Record<string, unknown>): Promise<{ status: string; result?: unknown; error?: string }> {
  return call('POST', `/mcp/hub/${encodeURIComponent(id)}/call`, { tool, arguments: args });
}
export function mcpHubSleutel(id: string, waarde: string): Promise<McpHubTest & { opgeslagen: string }> {
  return call('PUT', `/mcp/hub/${encodeURIComponent(id)}/sleutel`, { waarde });
}

// ══════════════════════════════════════════════════════════════════════════════
// LIVE PREVIEW — a real dev-server process on the VPS for the Code Editor's
// Preview tab, proxied at /preview by nginx (backend/axe_api/nginx_api.conf).
// ══════════════════════════════════════════════════════════════════════════════

export interface PreviewStatus {
  running: boolean;
  command: string;
  port: number;
  url: string | null;
  log: string[];
  configured: boolean;
}

export async function previewStart(command?: string): Promise<{ started: boolean; command: string; port: number; url: string | null }> {
  return call('POST', '/preview/start', command ? { command } : {});
}

export async function previewStop(): Promise<{ stopped: boolean; was_running: boolean }> {
  return call('POST', '/preview/stop');
}

export async function previewStatus(): Promise<PreviewStatus> {
  return call('GET', '/preview/status');
}

// ══════════════════════════════════════════════════════════════════════════════
// BROWSER AGENT — real Playwright-driven navigate/click/type/read/screenshot.
// Backed by backend/axe_api/browser_agent.py; returns an honest 503 if
// Playwright/Chromium isn't installed on the VPS yet.
// ══════════════════════════════════════════════════════════════════════════════

export interface BrowserAgentPageState {
  url: string;
  title: string;
}

export async function browserAgentStart(): Promise<{ session_id: string }> {
  return call('POST', '/browser/agent/session');
}

export async function browserAgentNavigate(sessionId: string, url: string): Promise<BrowserAgentPageState> {
  return call('POST', `/browser/agent/${encodeURIComponent(sessionId)}/navigate`, { url });
}

/**
 * Click a selector, or a POINT.
 *
 * A person clicks what they can see. The agent is handed a screenshot, so the
 * thing it can actually name is a coordinate — a selector would have to be
 * guessed from how sites are usually built, which is how a browser agent ends
 * up clicking the wrong element with complete confidence.
 */
export async function browserAgentClick(
  sessionId: string,
  target: string | { x: number; y: number },
): Promise<BrowserAgentPageState> {
  const body = typeof target === 'string' ? { selector: target } : { x: target.x, y: target.y };
  return call('POST', `/browser/agent/${encodeURIComponent(sessionId)}/click`, body);
}

/** Enter, Escape, Tab, ArrowDown — the half of a keyboard `type` cannot express. */
export async function browserAgentPress(sessionId: string, key: string): Promise<BrowserAgentPageState> {
  return call('POST', `/browser/agent/${encodeURIComponent(sessionId)}/press`, { key });
}

/** Terug/vooruit in de geschiedenis van de pagina zelf; `moved` false = er was geen stap. */
export async function browserAgentHistory(
  sessionId: string,
  richting: 'back' | 'forward',
): Promise<BrowserAgentPageState & { moved: boolean }> {
  return call('POST', `/browser/agent/${encodeURIComponent(sessionId)}/${richting}`);
}

/** Waar de pagina nu staat, zonder screenshot. */
export async function browserAgentState(sessionId: string): Promise<BrowserAgentPageState> {
  return call('GET', `/browser/agent/${encodeURIComponent(sessionId)}/state`);
}

export async function browserAgentScroll(sessionId: string, dy = 600, dx = 0): Promise<BrowserAgentPageState> {
  return call('POST', `/browser/agent/${encodeURIComponent(sessionId)}/scroll`, { dy, dx });
}

/** Mobile is a different PAGE, not a narrower one — sites serve different
 *  markup at 390px, so the phone layout has to be asked for. */
export async function browserAgentViewport(sessionId: string, width: number, height: number): Promise<unknown> {
  return call('POST', `/browser/agent/${encodeURIComponent(sessionId)}/viewport`, { width, height });
}

export interface BrowserElement {
  i: number;
  tag: string;
  type: string | null;
  name: string | null;
  label: string;
  href: string | null;
  x: number; y: number; w: number; h: number;
}

/** Everything a person could click or type into, with the coordinates to do
 *  it. This is what turns a screenshot into something actionable. */
export async function browserAgentElements(sessionId: string): Promise<{ url: string; count: number; elements: BrowserElement[] }> {
  return call('GET', `/browser/agent/${encodeURIComponent(sessionId)}/elements`);
}

/** With no selector the text goes wherever focus already is — the same thing
 *  that happens when a person clicks a field and starts typing. */
export async function browserAgentType(
  sessionId: string,
  text: string,
  opts: { selector?: string; submit?: boolean } = {},
): Promise<BrowserAgentPageState> {
  return call('POST', `/browser/agent/${encodeURIComponent(sessionId)}/type`, {
    selector: opts.selector, text, submit: opts.submit ?? false,
  });
}

export async function browserAgentRead(sessionId: string): Promise<BrowserAgentPageState & { text: string }> {
  return call('GET', `/browser/agent/${encodeURIComponent(sessionId)}/read`);
}

export async function browserAgentScreenshot(sessionId: string): Promise<Blob> {
  // The auth header was missing here while every other call carried it, so
  // this one 401'd on a box that answers everything else — the screenshot is
  // the whole point of a visible browser, and it was the one call that could
  // not succeed.
  const pad = `/browser/agent/${encodeURIComponent(sessionId)}/screenshot`;
  const url = `${await basisVoor(pad)}${pad}`;
  let res: Response;
  try {
    res = await fetch(url, { headers: { ...axeCoreApiExtraHeaders(), ...axeApiAuthHeaders(url) } });
  } catch (e) {
    throw onbereikbaar(url, e);
  }
  if (!res.ok) {
    const err = await res.json().catch(() => ({ detail: res.statusText }));
    throw new Error(`Browser agent screenshot ${res.status}: ${err.detail ?? res.statusText}`);
  }
  return res.blob();
}

export async function browserAgentClose(sessionId: string): Promise<{ closed: boolean }> {
  return call('POST', `/browser/agent/${encodeURIComponent(sessionId)}/close`);
}

// ── Trading data plane ──────────────────────────────────────────────────────
// One shared implementation on the VPS, called by the crew, this app, and the
// trading agent. Keys live only on the server — never shipped to the client.

export interface MarketTool {
  name: string;
  args: Record<string, string>;
  description: string;
  /** false = the provider's API key isn't set on the VPS yet. */
  configured: boolean;
}

export interface MarketToolResult<T = unknown> {
  tool: string;
  ok: boolean;
  source: string;
  data: T | null;
  error: string | null;
}

export async function marketToolCatalog(): Promise<{
  tools: MarketTool[];
  configured_count: number;
  total: number;
}> {
  return call('GET', '/marketdata/tools');
}

export async function marketToolCall<T = unknown>(
  tool: string,
  args: Record<string, unknown> = {},
): Promise<MarketToolResult<T>> {
  return call('POST', '/marketdata/call', { tool, args });
}

export interface MacroBrief {
  symbol: string;
  as_of: string;
  macro: Record<string, MarketToolResult>;
  calendar: MarketToolResult;
  news: MarketToolResult;
  crowd_bias: MarketToolResult;
}

/** Standing decision context: macro → calendar → news → crowd bias. */
/**
 * London Strategic Edge, via the VPS backend's /market/lse proxy.
 *
 * Not called directly: LSE answers the CORS preflight without an
 * allow-origin header (measured 2026-09-09), and the packaged Tauri shell has
 * no HTTP plugin, so its webview is bound by CORS exactly like a browser. A
 * direct fetch fails as "Load failed", which reads as a broken key.
 */
export async function lseVault<T = unknown>(
  path: 'candles' | 'series' | 'catalog' | 'reference',
  params: Record<string, string | number | undefined> = {},
): Promise<{ ok: boolean; data?: T; raw?: string; error?: string; detail?: string }> {
  const qs = new URLSearchParams({ path });
  for (const [k, v] of Object.entries(params)) {
    if (v !== undefined && v !== '') qs.set(k, String(v));
  }
  return call('GET', `/market/lse?${qs}`);
}

export async function marketBrief(symbol: string): Promise<MacroBrief> {
  return call('GET', `/marketdata/brief/${encodeURIComponent(symbol)}`);
}

export interface HistoricalCandle {
  time: string;
  open: number;
  high: number;
  low: number;
  close: number;
  volume: number;
}

export interface VectorbtStrategyResult {
  netReturnPct: number;
  winRate: number;
  profitFactor: number;
  trades: number;
  maxDrawdownPct: number;
  sharpe: number;
  error?: string;
}
export interface VectorbtBacktestResult {
  ok: boolean;
  symbol: string;
  interval: string;
  bars: number;
  strategies: Record<string, VectorbtStrategyResult>;
  error?: string;
}

/** vectorbt self-test engine (isolated venv on the VPS) — runs the clean
 *  vbt:* strategies over real candles and returns per-strategy metrics that
 *  feed the per-pair×strategy ledger as backtest priors. See main.py's
 *  /backtest/vectorbt. */
export async function backtestVectorbt(symbol: string, interval = '1h', outputsize = 1000): Promise<VectorbtBacktestResult> {
  return call('GET', `/backtest/vectorbt?symbol=${encodeURIComponent(symbol)}&interval=${encodeURIComponent(interval)}&outputsize=${outputsize}`);
}

export interface VectorbtSignalResult {
  ok: boolean;
  symbol: string;
  interval: string;
  bars: number;
  signals: Record<string, 'buy' | 'sell' | 'hold'>;
  error?: string;
}

/** Current buy/sell/hold per vbt:* strategy on the latest bar — lets AXE Algo
 *  actually trade a vectorbt strategy the ledger selected. See /signal/vectorbt. */
export async function vectorbtSignal(symbol: string, interval = '1h'): Promise<VectorbtSignalResult> {
  return call('GET', `/signal/vectorbt?symbol=${encodeURIComponent(symbol)}&interval=${encodeURIComponent(interval)}`);
}

/**
 * NautilusTrader — the second framework engine.
 *
 * Same two calls and the same result shapes as vectorbt, because the ledger
 * stores rows from both in the identical format and must not be able to tell
 * them apart. What differs is upstream: nt:* strategies are backtested through
 * a matching engine with a real stop and target on every position, so their
 * priors describe the trade AXE would actually have held.
 *
 * Reuses the vectorbt result types deliberately — the moment these drift into
 * two shapes, the ledger has two meanings for one column.
 */
export async function backtestNautilus(symbol: string, interval = '1h', outputsize = 1000): Promise<VectorbtBacktestResult> {
  return call('GET', `/backtest/nautilus?symbol=${encodeURIComponent(symbol)}&interval=${encodeURIComponent(interval)}&outputsize=${outputsize}`);
}

/** Current buy/sell/hold per nt:* strategy on the latest bar. */
export async function nautilusSignal(symbol: string, interval = '1h'): Promise<VectorbtSignalResult> {
  return call('GET', `/signal/nautilus?symbol=${encodeURIComponent(symbol)}&interval=${encodeURIComponent(interval)}`);
}

/**
 * Kronos — the forecasting framework, and the only one that predicts rather
 * than reacts. Same result shapes again, so the ledger cannot tell it apart.
 *
 * SLOWER THAN THE OTHERS, BY NATURE. Every call is a sampled transformer
 * forecast running on CPU: measured 2026-08-21 on the VPS, ~12s per signal.
 * The self-test is a walk-forward and costs that per step, which is why the
 * engine bounds it rather than sweeping every bar — a backtest that cannot
 * finish leaves the ledger with no row at all.
 */
export async function backtestKronos(symbol: string, interval = '1h', outputsize = 512): Promise<VectorbtBacktestResult> {
  return call('GET', `/backtest/kronos?symbol=${encodeURIComponent(symbol)}&interval=${encodeURIComponent(interval)}&outputsize=${outputsize}`);
}

/** Kronos's current side for the latest bar, derived from its price forecast. */
export async function kronosSignal(symbol: string, interval = '1h'): Promise<VectorbtSignalResult> {
  return call('GET', `/signal/kronos?symbol=${encodeURIComponent(symbol)}&interval=${encodeURIComponent(interval)}`);
}

/**
 * TradingAgents — the firm. Same shapes again, on purpose.
 *
 * The one difference the caller must respect is TIME: a signal here is a full
 * multi-agent debate and can take minutes where vectorbt answers instantly.
 * The server caps it at 240s and a timeout arrives as a rejected promise, which
 * every caller already treats as "no signal, hold".
 */
export async function backtestTradingAgents(symbol: string, interval = '1h'): Promise<VectorbtBacktestResult> {
  return call('GET', `/backtest/tradingagents?symbol=${encodeURIComponent(symbol)}&interval=${encodeURIComponent(interval)}`);
}

export async function tradingAgentsSignal(symbol: string, interval = '1h'): Promise<VectorbtSignalResult> {
  return call('GET', `/signal/tradingagents?symbol=${encodeURIComponent(symbol)}&interval=${encodeURIComponent(interval)}`);
}

/**
 * Make TradingAgents actually hold its debate for a symbol.
 *
 * Its /signal endpoint only ever reads a cache; with nothing cached it answers
 * `stale: "no decision cached yet — /refresh/tradingagents has not run for
 * this symbol"` and a flat hold. Nothing in the app called this, so the cache
 * was never filled and the Frameworks tab read "No entries yet" for an engine
 * that was installed and reachable the whole time.
 *
 * Slow by nature — a full multi-agent debate. The server caps it; callers must
 * never await it on a path that trades.
 */
export async function refreshTradingAgents(
  symbol: string, interval = '1h',
): Promise<{ ok: boolean; error?: string }> {
  return call('GET', `/refresh/tradingagents?symbol=${encodeURIComponent(symbol)}&interval=${encodeURIComponent(interval)}`);
}

export interface FrameworksStatus {
  ok: boolean;
  frameworks: Record<string, { installed: boolean }>;
}

/** Which engines are installed on the VPS right now. The Frameworks tab shows
 *  this rather than deciding from a constant in the bundle — see
 *  main.py's /frameworks/status. */
export async function frameworksStatus(): Promise<FrameworksStatus> {
  return call('GET', '/frameworks/status');
}

// ── App Manager — real VPS status, build freshness, service restart ────────
// The App Manager tab used to guess a service's health from a no-cors fetch
// against its public URL (opaque: reachable-or-not, nothing about the
// process behind it). These three mirror the `axe_vps_status`/`axe_build`/
// `axe_vps_service` MCP tools' equivalent HTTP surface — see main.py's
// /vps/status, /build/status, /vps/service/restart — following exactly the
// same call() proxy pattern as frameworksStatus() above.

export interface VpsServiceState {
  active: boolean | null;
  state?: string | null;
  error?: string;
}

export interface VpsStatus {
  ok: boolean;
  host: string;
  services: Record<string, VpsServiceState>;
  load: number[] | null;
  disk: { total_gb?: number; used_gb?: number; free_gb?: number; used_pct?: number | null; error?: string };
  memory: { available: boolean; total_mb?: number; used_mb?: number; used_pct?: number | null; reason?: string; error?: string };
  timestamp: string;
}

/** Which of the six known VPS systemd services are up, plus load/disk/
 *  memory — the App Manager tab's real "Check health" data. */
export async function vpsStatus(): Promise<VpsStatus> {
  return call('GET', '/vps/status');
}

export interface BuildStatusCommit {
  sha: string;
  short_sha: string;
  message: string;
  date: string;
}

export interface BuildStatus {
  ok: boolean;
  applicable: boolean;
  reason?: string;
  running_file: string;
  repo_root?: string;
  branch?: string | null;
  commit?: BuildStatusCommit | null;
  uncommitted_files?: number | null;
  stale_vs_latest_commit?: boolean | null;
}

/** Git branch/commit/uncommitted-count for the checkout the VPS API is
 *  actually running from — `applicable: false` (not fabricated) when this
 *  host isn't running out of a git checkout at all. */
export async function buildStatus(): Promise<BuildStatus> {
  return call('GET', '/build/status');
}

/** Restart one of the six known VPS systemd services. Destructive — the
 *  server rejects anything outside that allowlist with a 400. Callers must
 *  confirm with the user first (see AppsPage.tsx); this function itself does
 *  not ask. */
export async function vpsServiceRestart(service: string): Promise<{ ok: boolean; service: string; action: string; note: string }> {
  return call('POST', '/vps/service/restart', { service });
}

/** Real historical OHLC (TwelveData, server-side key) — fallback/supplement
 *  to MetaAPI's own broker history for backtesting and cold-start decisions
 *  when no MT5 account is connected yet or the broker doesn't carry the
 *  symbol. */
export async function fetchHistoricalCandles(
  symbol: string,
  interval = '1h',
  outputsize = 300,
): Promise<{ symbol: string; source: string; candles: HistoricalCandle[] }> {
  return call('GET', `/market/history?symbol=${encodeURIComponent(symbol)}&interval=${encodeURIComponent(interval)}&outputsize=${outputsize}`);
}

export interface MarketNewsItem {
  id: string;
  headline: string;
  summary: string;
  url: string;
  source: string;
  datetime: number;
  image?: string;
}

/** Real market headlines (Finnhub, server-side key) — grounds research in
 *  actual current events instead of only the LLM's own dated knowledge. */
export async function fetchMarketNews(category = 'forex', limit = 20): Promise<{ category: string; source: string; news: MarketNewsItem[] }> {
  return call('GET', `/market/news?category=${encodeURIComponent(category)}&limit=${limit}`);
}


// ══════════════════════════════════════════════════════════════════════════════
// PLANNER — de drie hoofdagents plannen zelf (backend/axe_api/planner.py)
// ══════════════════════════════════════════════════════════════════════════════
export interface PlannerAgentVerslag {
  motor: string;
  /** Motor used to THINK of proposals; execution still uses `motor`. */
  plan_motor?: string;
  /** Explicit fallback when the cheap planning route could not produce valid JSON. */
  plan_terugval?: { van: string; naar: string; reden: string };
  voorstellen?: string[];
  fout?: string;
  uitgevoerd?: { taak: string; ok?: boolean; fout?: string | null; overgeslagen?: string };
  goedgekeurd_uitgevoerd?: { taak: string; ok?: boolean; fout?: string | null; overgeslagen?: string };
}
export interface PlannerStatus {
  host_kan: boolean;
  aan: boolean;
  bezig: boolean;
  interval_s: number;
  dagbudget: number;
  gebruik_vandaag: Record<string, number>;
  koeling: Record<string, string>;
  motoren: Record<string, string>;
  laatste_ronde: { begon: string; klaar?: string; agents: Record<string, PlannerAgentVerslag> } | null;
}
export interface PlannerTaak {
  id: string;
  title: string;
  goal: string | null;
  description: string | null;
  status: string;
  priority: string;
  assignee: string | null;
  metadata: {
    agent?: string;
    motor?: string;
    risico?: 'lezen' | 'schrijven';
    goedkeuring?: 'niet_nodig' | 'nodig' | 'ja' | 'afgewezen';
    pogingen?: number;
    uiStatus?: string;
    app?: string;
  } | null;
  result: { output?: string } | null;
  error: { message?: string } | null;
  created_at: string;
  completed_at: string | null;
}

export function plannerStatus(): Promise<PlannerStatus> { return call('GET', '/planner/status'); }
export function plannerTaken(limit = 40): Promise<{ taken: PlannerTaak[] }> { return call('GET', `/planner/taken?limit=${limit}`); }
export function plannerZetMotoren(motoren: Record<string, string>): Promise<{ motoren: Record<string, string> }> {
  return call('PUT', '/planner/motoren', { motoren });
}
export function plannerZetAan(aan: boolean): Promise<{ aan: boolean; host_kan: boolean }> { return call('PUT', '/planner/aan', { aan }); }
export function plannerRonde(): Promise<{ gestart: boolean; reden?: string }> { return call('POST', '/planner/ronde'); }
export function plannerBesluit(id: string, goedkeuren: boolean): Promise<{ id: string; goedkeuring: string }> {
  return call('POST', `/planner/taken/${encodeURIComponent(id)}/besluit`, { goedkeuren });
}

// ── Missies, agent-activiteit, DAX (missie_api.py op de VPS) ─────────────────
// Alles hier komt uit de server-kant: wat de worker en de missielus echt doen,
// ook als deze app dicht was. Zie backend/axe_api/missie_api.py. Missies
// aanmaken en /observability lezen gaat (nog) via de API zelf of de axe-CLI;
// hier staat alleen wat de app echt aanroept.

export function getAgentActivity(events = 8): Promise<{ agents: ServerAgent[]; at: string }> {
  return call('GET', `/agents/activity?events=${events}`);
}

export function getAxeSince(sinceIso: string): Promise<SindsSamenvatting & { since: string }> {
  return call('GET', `/axe/since?since=${encodeURIComponent(sinceIso)}`);
}

export function pauseMission(id: string, reason?: string): Promise<{ mission: Record<string, unknown> }> {
  return call('POST', `/missions/${encodeURIComponent(id)}/pause`, { by: 'luka', reason });
}

export function resumeMission(id: string, note?: string): Promise<{ mission: Record<string, unknown> }> {
  return call('POST', `/missions/${encodeURIComponent(id)}/resume`, { by: 'luka', note });
}

/** ADR-01: claim van dit apparaat; de VPS kiest wie luistert (stem_vloer.py). */
export interface StemVloerBesluit {
  winner: boolean;
  winner_device?: string;
  winner_name?: string | null;
  reden?: string;
}

export async function claimStemVloer(body: {
  device_id: string;
  device_name?: string | null;
  trigger: 'wake' | 'clap' | 'button';
  idle_s?: number | null;
}): Promise<StemVloerBesluit> {
  return call('POST', '/voice/claim', body);
}

/** De gedeelde draad tussen Luka en de managers (backend/axe_api/manager_draad.py). */
export async function managersDraad(since?: string): Promise<{
  messages: { id: string; agent: string; role: 'user' | 'assistant'; text: string; at: string; read?: boolean }[];
}> {
  return call('GET', `/managers/thread${since ? `?since=${encodeURIComponent(since)}` : ''}`);
}

export async function schrijfManagerBericht(body: {
  agent: string;
  role: 'user' | 'assistant';
  text: string;
}): Promise<{ id: string; at: string }> {
  return call('POST', '/managers/thread', body);
}

export async function markeerManagerGelezen(agent: string): Promise<{ ok: boolean }> {
  return call('POST', '/managers/thread/read', { agent });
}

/** "ok V1" bij de NorthSea Manager: dat opruimvoorstel uitvoeren (backend/axe_api/northsea_opruimen.py). */
export async function northseaOpruimenOk(tekst: string): Promise<{ herkend: boolean; uitgevoerd?: string[]; tekst?: string }> {
  return call('POST', '/northsea/opruimen', { tekst });
}

/** Chats-pagina: treffers uit het AXE-gesprek en de managergesprekken (VPS /chats/search). */
export async function searchChats(q: string): Promise<{ q: string; treffers: import('@/domain/chats').ChatTreffer[] }> {
  return call('GET', `/chats/search?q=${encodeURIComponent(q)}`);
}

/** Chats-pagina: per gesprek laatst, aantal deze week, laatste drie regels (VPS /chats/overview). */
export async function chatsOverview(): Promise<{ gesprekken: import('@/domain/chats').ChatGesprek[] }> {
  return call('GET', '/chats/overview');
}

/** Chats-pagina: een vraag aan alle gesprekken; antwoord met [n]-bronnen (VPS /chats/ask). */
export async function askChats(vraag: string): Promise<{
  vraag: string; antwoord: string | null; fout?: string | null; model: string | null;
  bronnen: (import('@/domain/chats').ChatTreffer & { n: number })[];
}> {
  return call('POST', '/chats/ask', { vraag });
}

/** Chats-pagina: één gesprek in drie regels (VPS /chats/summary). */
export async function chatSummary(gesprek: string): Promise<{
  gesprek: string; samenvatting: string | null; fout?: string | null; model?: string | null; berichten?: number;
}> {
  return call('GET', `/chats/summary?gesprek=${encodeURIComponent(gesprek)}`);
}
