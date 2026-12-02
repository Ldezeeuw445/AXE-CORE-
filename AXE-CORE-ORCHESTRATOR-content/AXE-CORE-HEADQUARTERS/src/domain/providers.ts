/**
 * Provider domain model — the canonical registry of LLM/agent providers and
 * the pure routing policy that decides which provider handles which query.
 * No I/O here: HTTP dispatch lives in @/infrastructure/gateways/llmGateway,
 * UI state in @/presentation/store/voiceStore.
 *
 * Identity cascade (normal conversation):
 *   1. ★ Primair (default preference: Google Gemini)
 *   2. Fallback 1 / multi-capable cloud
 *   3. Fallback 2 or one Ollama model only as last resort
 * LangGraph / specialist ordering is for code/analysis/privacy — not every greeting.
 */
import { sortOllamaModelsForCapability } from '@/domain/catalogs/ollamaModelCatalog';

import { STANDAARD_MOTOR } from '@/domain/abonnementChat';

export type ProviderId =
  | 'anthropic' | 'openai' | 'google' | 'xai' | 'groq' | 'openrouter' | 'openrouter2' | 'cerebras'
  /** Kimi (Moonshot AI), OpenAI-compatibel, 1 dec 2026. */
  | 'moonshot'
  | 'ollama' | 'openhands' | 'openjarvis' | 'openclaw' | 'kilocode' | 'crewai' | 'hermes'
  /** De codeer-CLI's op je eigen abonnement. Zie domain/abonnementChat.ts. */
  | 'abonnement';

export interface ProviderCfg {
  id: ProviderId; name: string; baseUrl: string; defaultModel: string;
  format: 'openai' | 'anthropic' | 'google'; needsKey?: boolean;
}

export const NO_KEY_PROVIDER_IDS = new Set<ProviderId>([
  'ollama','openhands','openjarvis','openclaw','kilocode','crewai','hermes',
  // Geen sleutel omdat er geen sleutel IS: deze draait op de sessie waarmee je
  // `claude auth login` of `codex login` deed. Een sleutelveld tonen zou
  // suggereren dat je er een moet invullen, en wie dat doet betaalt vanaf dat
  // moment de gemeterde API terwijl hij denkt zijn abonnement te gebruiken.
  'abonnement',
]);
/**
 * De providers die AXE's eigen brein nooit mag zijn.
 *
 * Het abonnement is van een tier-1 manager (agentMotoren.ts deelt ze uit, één
 * per manager) en Ollama is lokaal -- allebei prima voor ander werk, geen van
 * beide AXE's stem. Dat is de regel die roster.ts als `dropdownScope:
 * 'fast-smart'` op AXE zet.
 *
 * Woont hier omdat provideridentiteit hier woont, en omdat zowel
 * `chatModelKeuzes.ts` (wat je mag kiezen) als `agents/motorScope.ts` (wat er
 * werkelijk antwoordt) hem moet lezen. Stond hij in een van die twee, dan was
 * de import rond. Hij stond tot 30 sep in alle drie los opgeschreven.
 */
export const NOOIT_AXE_BREIN: readonly ProviderId[] = ['abonnement', 'ollama'] as const;

/**
 * Providers die NIET over http praten maar via een agent-dienst op de VPS.
 *
 * Hermes stond hier en hoorde er niet: de opmerking bij zijn regel in PROVIDERS
 * hieronder legt uit dat hij géén dienst is maar een Ollama-model (hermes3:8b),
 * en dat de "Hermes Agent"-provider die naar een niet-bestaande poort wees al
 * verwijderd is. Die conclusie is alleen nooit in deze set doorgevoerd.
 *
 * Gevolg: llmGateway nam de brug-tak (die staat vóór de http-tak), POSTte naar
 * /internal/hermes/execute, en kreeg van de dode HERMES_URL een
 * "405 method not allowed" terug. Precies de fout die op Luka's scherm stond.
 *
 * Een half doorgevoerde conclusie is erger dan geen: het bestand zegt het
 * goede, de code doet het oude, en de foutmelding wijst naar geen van beide.
 */
export const VPS_BRIDGE_PROVIDER_IDS = new Set<ProviderId>([
  'openhands','openjarvis','openclaw','kilocode','crewai'
]);

/** Cloud providers suitable as AXE identity backups (multi-capable, not local-only). */
export const CLOUD_IDENTITY_PROVIDERS = new Set<ProviderId>([
  'google', 'openai', 'anthropic', 'groq', 'openrouter', 'openrouter2', 'cerebras',
]);

const OPENHANDS_BASE_URL = import.meta.env.VITE_OPENHANDS_URL ?? '/proxy/openhands';
// The openjarvis / openclaw / kilocode / crewai / hermes base URLs lived here
// too. All five pointed at ports with nothing on them; see the note at the end
// of PROVIDERS for what replaced them and why.
const GROQ_BASE_URL = import.meta.env.VITE_GROQ_URL ?? 'https://api.groq.com/openai/v1';
const OLLAMA_BASE_URL = import.meta.env.VITE_OLLAMA_URL
  ?? (import.meta.env.DEV ? '/proxy/ollama' : 'https://ollama.axecompanion.com');

export const PROVIDERS: ProviderCfg[] = [
  { id:'anthropic', name:'Anthropic', baseUrl:'https://api.anthropic.com', defaultModel:'claude-sonnet-5', format:'anthropic', needsKey:true },
  { id:'openai', name:'OpenAI', baseUrl:'https://api.openai.com', defaultModel:'gpt-4o-mini', format:'openai', needsKey:true },
  { id:'google', name:'Google', baseUrl:'https://generativelanguage.googleapis.com', defaultModel:'gemini-3.5-flash', format:'google', needsKey:true },
  { id:'xai', name:'Grok', baseUrl:'https://api.x.ai', defaultModel:'grok-4.5', format:'openai', needsKey:true },
  // qwen/qwen3-32b and llama-3.3-70b-versatile were both shut down by Groq
  // on 2026-08-16 — see migrateModel()'s groq entries below for existing
  // saved configs. openai/gpt-oss-120b is Groq's own recommended replacement.
  { id:'groq', name:'Groq', baseUrl:GROQ_BASE_URL, defaultModel:'openai/gpt-oss-120b', format:'openai', needsKey:true },
  // OpenRouter's free-tier model roster rotates constantly (providers add/pull
  // free models every few weeks) — any specific ":free" slug goes stale in
  // months. "openrouter/free" is their own auto-router: it always resolves
  // to *a* currently-free model matching the request, so this default can't
  // go stale the way a hardcoded slug did.
  { id:'openrouter', name:'OpenRouter', baseUrl:'https://openrouter.ai/api', defaultModel:'openrouter/free', format:'openai', needsKey:true },
  // A second OpenRouter slot, from the Mac Mini's trading branch. Not a
  // duplicate by accident: OpenRouter rate-limits per key, and the trading
  // desk burns through one on its own, so a second key keeps the desk from
  // starving the chat.
  { id:'openrouter2', name:'OpenRouter 2', baseUrl:'https://openrouter.ai/api', defaultModel:'openrouter/auto', format:'openai', needsKey:true },
  // Replaced Krater (2026-08-18 — unreliable, dropped in favor of this).
  // Free trial tier, no card required — same class as Groq/OpenRouter.
  // gpt-oss-120b runs here too (even faster, ~3000 tok/s), and this is also
  // the only place a real Gemma 4 (31B, hosted on their hardware) actually
  // works for this setup — the VPS's 7.7GB RAM OOM-kills any 8B+ local
  // Ollama pull, confirmed live 2026-08-18 (see ollamaModelCatalog.ts).
  { id:'cerebras', name:'Cerebras', baseUrl:'https://api.cerebras.ai', defaultModel:'gpt-oss-120b', format:'openai', needsKey:true },
  // Kimi (Moonshot AI): OpenAI-compatibel op api.moonshot.ai/v1. De gateway en de VPS-proxy
  // zetten zelf /v1/chat/completions achter de basis. kimi-k2.6 is wat platform.kimi.ai
  // aanraadt (1 dec 2026); de oude K2-namen zijn uitgezet.
  { id:'moonshot', name:'Kimi (Moonshot)', baseUrl:'https://api.moonshot.ai', defaultModel:'kimi-k2.6', format:'openai', needsKey:true },
  // Default is the small, fast local model that fits an 8GB Mac Mini
  // (gemma4 8B needs ~9.6GB and gemma4:e2b ~6GB free — neither fits reliably
  // on 8GB alongside AXE + browser). qwen3.5:2b (~2.7GB) loads, stays warm,
  // and answers accurately. See localOllama.ts for the local-first routing.
  { id:'ollama', name:'Ollama', baseUrl:OLLAMA_BASE_URL, defaultModel:'qwen3.5:2b', format:'openai', needsKey:false },
  { id:'openhands', name:'OpenHands', baseUrl:OPENHANDS_BASE_URL, defaultModel:'claude-sonnet-4-5', format:'openai', needsKey:false },
  // Hermes runs, and never had a route. It is not a service on :3010 — that
  // port has nothing on it and never did. It is an Ollama model, hermes3:8b,
  // pulled onto the exposed Ollama box on 2-9-2026 and verified answering in
  // Dutch over https. So it is reached the way every Ollama model is, and the
  // "Hermes Agent" provider that pointed at a service which does not exist is
  // gone. Luka had tried to add Hermes before and it never worked; this is
  // why — the thing was there, the address was not.
  { id:'hermes', name:'Hermes 3 (Ollama)', baseUrl:OLLAMA_BASE_URL, defaultModel:'hermes3:8b', format:'openai', needsKey:false },
  // Abonnement: geen HTTP-API maar een CLI in een checkout, via /claude/run.
  // baseUrl en format worden voor deze provider niet gebruikt -- de weg loopt
  // niet door de fetch hieronder maar door de tak in llmGateway. Ze staan er
  // omdat ProviderCfg ze verplicht stelt; dat is een vormgebrek van dit type en
  // niet iets wat je hier moet proberen te repareren.
  //
  // defaultModel draagt de MOTORNAAM: claude, codex of cursor. Zie
  // domain/abonnementChat.ts voor waarom het modelveld die rol krijgt.
  { id:'abonnement', name:'Abonnement (CLI)', baseUrl:'', defaultModel:STANDAARD_MOTOR, format:'openai', needsKey:false },
];

// Removed 2-9-2026: openjarvis, openclaw, kilocode and the crewai PROVIDER.
//
// Measured on the box: no service, no container, nothing listening on 2025,
// 5001, 5002 or 5003. Luka does not use them. They sat in the cascade as
// silent dead ends -- every fallback attempt spent a timeout on a port that
// has never answered.
//
// CrewAI the FEATURE is untouched: the CrewAI page goes through axe_api
// /crew/run, not through this provider. Only the dead LLM route is gone.

export function isKeyOptional(id:string){ return NO_KEY_PROVIDER_IDS.has(id as ProviderId); }

export interface KeySlot { provider:ProviderId; key:string; model?:string; baseUrl?:string; }

export type QueryCapability = 'fast'|'code'|'analysis'|'reasoning'|'privacy'|'creative';

/** True when this turn should use the short identity cascade (no LangGraph race). */
export function isSimpleChatCapability(cap: string | QueryCapability): boolean {
  return cap === 'fast' || cap === 'creative';
}

export function classifyQuery(text:string):QueryCapability {
  const t=text.toLowerCase(), words=t.trim().split(/\s+/).length;
  if (/password|wachtwoord|private|prive|secret|geheim|bankrekening|bsn|credentials|adres\b|pincode/.test(t)) return 'privacy';
  if (/\bcode\b|debug|function|class|typescript|javascript|python|react|bug|syntax|implement|refactor|component|endpoint|sql|query|script/.test(t)) return 'code';
  if (/analys|research|strateg|vergelijk|compare|architect|plan\b|roadmap|design\b|explain|hoe werkt|waarom|how does|trade-off/.test(t)||words>60) return 'analysis';
  if (/why does|what if|calculate|bereken|redeneer|pro\b|cons\b|voor- en nadelen|als .* dan/.test(t)) return 'reasoning';
  if (/schrijf|write|brainstorm|idee|creative|campaign|copywriting|beschrijf|stel je voor/.test(t)) return 'creative';
  return 'fast';
}

/** Uitgezette aanbieders: nooit in een keten, ook niet als er nog een sleutel staat (26 nov: Grok). */
export const UITGEZET = new Set<string>(['xai']);

export function selectByCapability(cap:QueryCapability,alles:KeySlot[]):KeySlot[]{
  const all=alles.filter(s=>!UITGEZET.has(s.provider));
  if(all.length===0) return[];
  const bp=(ids:string[])=>all.filter(s=>ids.includes(s.provider));
  const rest=(ids:string[])=>all.filter(s=>!ids.includes(s.provider));
  switch(cap){
    case 'privacy': return[...bp(['ollama']),...rest(['ollama'])];
    // Prefer real configured models (google/anthropic/xai) over openrouter/free —
    // free auto-router was winning chat and made ★ Primair look broken.
    case 'code': case 'analysis': case 'reasoning': return[...bp(['google']),...bp(['anthropic']),...bp(['openai']),...bp(['openrouter']),...rest(['google','anthropic','openai','openrouter'])];
    case 'creative': return[...bp(['google']),...bp(['anthropic']),...bp(['openai']),...bp(['openrouter']),...rest(['google','anthropic','openai','openrouter'])];
    // fast: Gemini first among capability prefs; ★ Primair still forced later.
    // Ollama is never preferred here — only last-resort via prioritizeOllamaSlots.
    case 'fast': default: return[...bp(['google']),...bp(['openai']),...bp(['anthropic']),...bp(['groq']),...bp(['cerebras']),...bp(['openrouter']),...rest(['google','openai','anthropic','groq','cerebras','openrouter','ollama']),...bp(['ollama'])];
  }
}

/** Read Luka's ★ Primair choice from localStorage (same key as voiceStore.setPrimarySlot). */
function loadPrimarySlot(): KeySlot | null {
  try {
    const raw = localStorage.getItem('axe_slot_primary');
    if (!raw) return null;
    const p = JSON.parse(raw) as KeySlot;
    return p?.provider ? p : null;
  } catch {
    return null;
  }
}

function loadFallbackSlot(name: string): KeySlot | null {
  try {
    const raw = localStorage.getItem(name);
    if (!raw) return null;
    const p = JSON.parse(raw) as KeySlot;
    return p?.provider ? p : null;
  } catch {
    return null;
  }
}

/** Waar Settings de ingetypte providersleutels neerzet. */
export const VERBINDINGEN_SLEUTEL = 'axe_llm_connections';

export interface ProviderVerbinding {
  key?: string;
  model?: string;
  models?: string[];
  baseUrl?: string;
  /** Wat de laatste "Test"-knop opleverde. */
  lastTest?: string;
  lastTestAt?: string;
}

/**
 * De kale lezer van `axe_llm_connections`. Kapotte opslag telt als leeg.
 *
 * Hier in domain/ en niet in de infrastructure-laag ernaast, want dit bestand
 * heeft hem zelf op drie plekken nodig en domain/ mag niet uit infrastructure
 * lezen. `chatModelKeuzes.leesVerbindingen()` en
 * `infrastructure/config/providerSleutels.leesProviderVerbindingen()`
 * delegeren allebei hierheen, zodat er één parse is in plaats van drie.
 *
 * Dit is alleen LEZEN. Wat een sleutel betekent -- ENV-terugval, de
 * proxy-bediende providers, base-URL en modelmigratie -- staat in
 * providerSleutels.ts, want dat heeft infrastructure nodig.
 */
export function leesProviderOpslag(): Record<string, ProviderVerbinding | undefined> {
  try {
    return JSON.parse(localStorage.getItem(VERBINDINGEN_SLEUTEL) ?? '{}') as Record<string, ProviderVerbinding | undefined>;
  } catch {
    return {};
  }
}

/** Live model/key/baseUrl from the Settings card (axe_llm_connections). */
export function loadConnectionOverrides(provider: string): Partial<KeySlot> {
  try {
    const c = leesProviderOpslag()[provider];
    if (!c) return {};
    return {
      ...(c.key ? { key: c.key } : {}),
      ...(c.model ? { model: c.model } : {}),
      ...(c.baseUrl ? { baseUrl: c.baseUrl } : {}),
    };
  } catch {
    return {};
  }
}

function hydrateSlot(slot: KeySlot, fromList?: KeySlot): KeySlot {
  const live = typeof localStorage !== 'undefined' ? loadConnectionOverrides(slot.provider) : {};
  return {
    provider: slot.provider,
    key: live.key || fromList?.key || slot.key || '',
    model: live.model || fromList?.model || slot.model,
    baseUrl: live.baseUrl || fromList?.baseUrl || slot.baseUrl,
  };
}

/**
 * Force ★ Primair to the front of the slot order with its exact model.
 * Capability routing and Ollama prioritization used to ignore / demote it,
 * so the Settings star looked like a no-op and openrouter/free answered instead.
 *
 * Model priority (most recent wins):
 *  1. Live Settings card (axe_llm_connections) — what Test OK just verified
 *  2. Slot already in the list (also from connections via getProviderKeySlot)
 *  3. Cached ★ Primair snapshot (axe_slot_primary) — can be stale after a
 *     model rename without re-clicking Primair
 */
export function applyPrimarySlot(slots: KeySlot[], primary?: KeySlot | null): KeySlot[] {
  const p = primary ?? (typeof localStorage !== 'undefined' ? loadPrimarySlot() : null);
  if (!p?.provider) return slots;
  const fromList = slots.find(s => s.provider === p.provider);
  const forced = hydrateSlot(p, fromList);
  // Need a usable key (or optional-key provider) or we'd just fail first every turn
  if (!forced.key && !isKeyOptional(forced.provider)) {
    if (!fromList) return slots;
  }
  const rest = slots.filter(s => s.provider !== forced.provider);
  return [forced, ...rest];
}

/** "Local model first when home" (Settings toggle, default ON). When on and
 *  the local Ollama server is reachable, simple/fast chat prefers the local
 *  model — the gateway then local-firsts it and falls back to VPS/cloud. */
export function loadLocalFirstEnabled(): boolean {
  try { return localStorage.getItem('axe_local_first') !== '0'; } catch { return true; }
}
export function setLocalFirstEnabled(on: boolean): void {
  try { localStorage.setItem('axe_local_first', on ? '1' : '0'); } catch { /* ignore */ }
}

/** The Ollama model to use locally — the user's configured choice if any,
 *  else the provider default (qwen3.5:2b, sized for the 8GB Mac Mini). */
export function resolveOllamaModel(): string {
  const fallback = PROVIDERS.find(p => p.id === 'ollama')?.defaultModel ?? 'qwen3.5:2b';
  return leesProviderOpslag().ollama?.model || fallback;
}

/** A ready-to-dispatch local Ollama slot (no key needed). */
export function defaultOllamaSlot(): KeySlot {
  const cfg = PROVIDERS.find(p => p.id === 'ollama');
  return { provider: 'ollama', key: '', model: resolveOllamaModel(), baseUrl: cfg?.baseUrl };
}

/** Put the local Ollama model at the front of a simple-chat cascade when the
 *  local server is up and "local first" is enabled — synthesizing the slot if
 *  the user never added an Ollama connection (it needs no key). No-op
 *  otherwise, so away-from-home / toggle-off keep the existing cloud order. */
export function preferLocalOllamaFirst(
  cascade: KeySlot[],
  localUp: boolean,
  /** Where the reachable Ollama actually is. Without it the slot points at
   *  localhost even when the server that answered was the VPS — which is every
   *  time Luka is away from his desk, i.e. exactly when free models matter. */
  baseUrl?: string,
): KeySlot[] {
  if (!localUp || !loadLocalFirstEnabled()) return cascade;
  const existing = cascade.find(s => s.provider === 'ollama');
  const ollama = existing ?? defaultOllamaSlot();
  const pointed = baseUrl ? { ...ollama, baseUrl } : ollama;
  return [pointed, ...cascade.filter(s => s.provider !== 'ollama')];
}

/**
 * Stable identity cascade for normal chat:
 *   primary → fallback1 → fallback2 → one ollama (last resort only).
 * Not a beauty contest across every configured API key.
 */
export function buildStableChatCascade(
  allSlots: KeySlot[],
  opts?: {
    primary?: KeySlot | null;
    fallback1?: KeySlot | null;
    fallback2?: KeySlot | null;
  },
): KeySlot[] {
  const primary =
    opts?.primary ??
    (typeof localStorage !== 'undefined' ? loadPrimarySlot() : null);
  const fb1 =
    opts?.fallback1 ??
    (typeof localStorage !== 'undefined' ? loadFallbackSlot('axe_slot_fallback1') : null);
  const fb2 =
    opts?.fallback2 ??
    (typeof localStorage !== 'undefined' ? loadFallbackSlot('axe_slot_fallback2') : null);

  const resolve = (s: KeySlot | null | undefined): KeySlot | null => {
    if (!s?.provider) return null;
    const fromList = allSlots.find(x => x.provider === s.provider);
    const hydrated = hydrateSlot(s, fromList);
    if (!hydrated.key && !isKeyOptional(hydrated.provider)) {
      return fromList ?? null;
    }
    return hydrated;
  };

  const out: KeySlot[] = [];
  const seen = new Set<string>();
  const push = (s: KeySlot | null) => {
    if (!s?.provider || seen.has(s.provider)) return;
    seen.add(s.provider);
    out.push(s);
  };

  // 1) Explicit identity slots
  push(resolve(primary));
  push(resolve(fb1));
  push(resolve(fb2));

  // 2) Top up the cascade from a priority list of fast, reliable chat models,
  //    so behind whatever the user pinned there are always real working engines
  //    to fall through to. This runs even WITH a pinned primary: a pin that is
  //    out of credits (Gemini's free key) must fall through to a live model, not
  //    die on empty fallbacks. `push` dedups by provider, so the pinned primary
  //    stays first (the ★ / one source of truth) and is simply not repeated.
  //    Order: fast+free first (Groq/Cerebras), then smart (Anthropic/OpenAI),
  //    then Gemini (great but its free key runs out), then the rest.
  const AXE_PREF = ['groq', 'cerebras', 'anthropic', 'openai', 'google', 'openrouter'];
  for (const id of AXE_PREF) {
    if (out.length >= 3) break;
    const s = allSlots.find(x => x.provider === id);
    if (s) push(s);
  }

  // 4) Ollama only as third/last resort — never ahead of cloud identity
  if (out.length < 3) {
    const ollama = allSlots.find(s => s.provider === 'ollama');
    if (ollama) push(ollama);
  }

  // Absolute fallback: whatever we have
  if (out.length === 0 && allSlots.length > 0) {
    return metReserve(allSlots.slice(0, 3), allSlots);
  }

  return metReserve(out.slice(0, 3), allSlots);
}

/**
 * De vaste reserve achter de drie (Luka, 19 nov 2026: "OpenAI als reserve").
 *
 * Gemeten die avond: de chat probeerde Groq (gratis, op zijn limiet omdat de
 * VPS-agents dezelfde Groq gebruiken), Ollama (401) en OpenRouter (geen
 * tegoed) -- en gaf op met "temporarily unavailable", terwijl OpenAI gewoon
 * werkte maar nooit aan de beurt kwam door de grens van drie. Nu komt OpenAI
 * altijd als laatste, als hij een sleutel heeft (of de VPS hem bedient) en er
 * nog niet in zit. Hij kost per vraag, dus hij komt pas als de rest faalt.
 */
export const CHAT_RESERVE: ProviderId = 'openai';

function metReserve(cascade: KeySlot[], allSlots: KeySlot[]): KeySlot[] {
  if (cascade.some(s => s.provider === CHAT_RESERVE)) return cascade;
  const reserve = allSlots.find(s => s.provider === CHAT_RESERVE);
  return reserve ? [...cascade, reserve] : cascade;
}

/**
 * After capability order + primary force: for normal conversation keep the
 * cascade short so AXE feels like one stable voice instead of racing 12 APIs.
 * Code/analysis/privacy keep the fuller list (specialist work).
 */
export function limitChatIdentityCascade(capability: QueryCapability, slots: KeySlot[]): KeySlot[] {
  if (capability !== 'fast' && capability !== 'creative') return slots;
  if (slots.length <= 3) return slots;
  // Primary (index 0 after applyPrimarySlot) + up to 2 backups, plus the fixed
  // reserve (metReserve) so a dead pair of backups never ends the conversation.
  return metReserve(slots.slice(0, 3), slots);
}

/**
 * Order slots for a capability. Ollama is **first** only for privacy.
 * For normal chat and cloud work, Ollama is last resort — never a beauty race
 * that puts local models ahead of ★ Primair / Gemini.
 */
export function prioritizeOllamaSlots(capability:QueryCapability, slots:KeySlot[]):KeySlot[] {
  const ollama = slots.filter(s=>s.provider==='ollama');
  const nonOllama = slots.filter(s=>s.provider!=='ollama');
  let result: KeySlot[];

  if (ollama.length === 0) {
    result = slots;
  } else if (capability === 'privacy') {
    const ordered = sortOllamaModelsForCapability(ollama.map(s=>s.model??''), capability);
    const mapped = ordered.map(name=>ollama.find(s=>s.model===name)).filter((s):s is KeySlot=>!!s);
    result = [...mapped, ...nonOllama];
  } else {
    // Cloud / primary first; at most one Ollama model as last resort
    const ordered = sortOllamaModelsForCapability(ollama.map(s=>s.model??''), capability);
    const mapped = ordered
      .map(name => ollama.find(s => s.model === name))
      .filter((s): s is KeySlot => !!s)
      .slice(0, 1);
    result = [...nonOllama, ...mapped];
  }

  // ★ Primair always wins over capability order
  result = applyPrimarySlot(result);

  // Simple chat: pin to identity cascade (primary → backups → ollama last)
  if (isSimpleChatCapability(capability)) {
    return buildStableChatCascade(result);
  }

  return limitChatIdentityCascade(capability, result);
}

export function capabilityToSpecialists(cap:string):string[]{
  switch(cap){
    case'code':return['wags','forge'];case'analysis':return['intel','nova'];case'strategy':return['nova'];
    case'creative':return['nova'];case'finance':return['dollar_bill'];case'trading':return['dollar_bill'];
    case'automation':return['sentinel'];case'infra':return['forge'];case'monitoring':return['pulse'];
    case'research':return['intel'];case'memory':return['atlas'];case'privacy':return['atlas'];
    default:return['axe_core'];
  }
}

/** Migrate a stored model name to the current canonical name for a provider.
 *  Called by SettingsPage on startup to update stale localStorage values. */
const _MODEL_MIGRATIONS: Record<string, Record<string,string>> = {
  google: {
    'gemini-1.5-flash':        'gemini-3.5-flash',
    'gemini-1.5-flash-latest': 'gemini-3.5-flash',
    'gemini-1.5-pro':          'gemini-3.5-flash',
    'gemini-1.0-pro':          'gemini-3.5-flash',
    'gemini-2.0-flash':        'gemini-3.5-flash', // Gemini 2.0 Flash EOL'd June 1 2026
    'gemini-2.0-flash-lite':   'gemini-3.5-flash',
    'gemini-flash-lite-latest':'gemini-3.5-flash', // this repo's own former (invalid) default
    // gemini-2.5-flash: blocked for new API keys ("no longer available to new
    // users") as of July 2026, shuts down for everyone Oct 16 2026.
    'gemini-2.5-flash':        'gemini-3.5-flash',
    'gemini-2.5-flash-lite':   'gemini-3.5-flash',
    // Keep gemini-3.5-flash-lite / gemini-3.6-flash as-is — valid distinct SKUs.
  },
  anthropic: {
    'claude-3-5-sonnet-20241022': 'claude-sonnet-5',
    'claude-3-5-haiku-20241022':  'claude-sonnet-5',
  },
  openrouter: {
    // Any hardcoded ":free" slug is a ticking time bomb — OpenRouter's free
    // roster turns over every few weeks. Route everything through their own
    // auto-router instead of chasing the next dead slug.
    'google/gemma-3-4b-it:free':                 'openrouter/free',
    'meta-llama/llama-3.1-8b-instruct:free':     'openrouter/free',
    'meta-llama/llama-3.1-8b-instruct':          'openrouter/free',
    // Added to the catalog on the strength of its own documentation, then
    // measured against openrouter.ai/api/v1/models: absent from all 417
    // entries. Anyone whose slot was saved while it was on offer is pinned to
    // a model that cannot answer.
    'stealth/ox-alpha':                          'openrouter/auto',
  },
  xai: {
    'grok-4.3': 'grok-4.5', // grok-4.5 is current flagship as of July 2026; 4.3 still works but isn't the default anymore
  },
  openai: {
    'gpt-4o': 'gpt-4o-mini',
  },
  ollama: {
    // gemma4 8B (~9.6GB) and gemma4:e2b (~6GB free needed) don't fit an 8GB
    // Mac Mini alongside AXE + browser — they swap or fail to load. qwen3.5:2b
    // (~2.7GB) is the reliable fast local default. Existing saved configs get
    // bumped here so a stale gemma4 choice stops silently failing to load.
    'gemma4:latest':  'qwen3.5:2b',
    'gemma4:e2b-mlx': 'qwen3.5:2b',
    'gemma4:e2b':     'qwen3.5:2b',
  },
  cerebras: {
    // Cerebras no longer serves gemma-4-31b on the shared Inference API.
    // A stale saved Settings card must not override the verified provider default
    // and turn an otherwise usable Cerebras key into a permanently failing slot.
    'gemma-4-31b': 'gpt-oss-120b',
  },
  groq: {
    // Groq shut both of these down on 2026-08-16 (llama-3.3-70b-versatile —
    // this app's old default) and qwen/qwen3-32b, which was already gone
    // too — every existing saved Groq config was pinned to a dead model.
    // openai/gpt-oss-120b is Groq's own recommended replacement.
    'llama-3.3-70b-versatile': 'openai/gpt-oss-120b',
    'qwen/qwen3-32b':          'openai/gpt-oss-120b',
    // 19 nov 2026: ook weg bij Groq (model_not_found). De snelle vervanger.
    'llama-3.1-8b-instant':    'openai/gpt-oss-120b',
  },
  // `stealth/ox-alpha` was added to the catalog on the strength of its own
  // documentation and then measured against openrouter.ai/api/v1/models: absent
  // from all 417 entries. Anyone whose slot was saved while it was on offer is
  // pinned to a model that cannot answer, and a picker that lists a model which
  // does not exist turns a working key into a failing card.
  // The second OpenRouter seat needs the same rescues as the first: a slot is
  // saved per provider id, so a model pinned on openrouter2 is not reached by
  // openrouter's entry above.
  openrouter2: {
    'google/gemma-3-4b-it:free':             'openrouter/free',
    'meta-llama/llama-3.1-8b-instruct:free': 'openrouter/free',
    'meta-llama/llama-3.1-8b-instruct':      'openrouter/free',
    'stealth/ox-alpha':                      'openrouter/auto',
  },
};
export function migrateModel(providerId: string, model: string | undefined): string | undefined {
  if (!model) return model;
  return _MODEL_MIGRATIONS[providerId]?.[model] ?? model;
}

/**
 * Every provider that has a usable configuration, best-first.
 *
 * Exists so a caller holding ONE slot can still fall back. Before this, a dozen
 * call sites did `callProvider(slot, ...)` against a single provider and had
 * nowhere to go when it failed — which is how a dead Google key took down
 * features that had nothing to do with Google.
 *
 * `preferred` goes first when given (the caller's own choice is still the
 * caller's own choice); the rest follow in the same order buildStableChatCascade
 * would pick, so behaviour stays recognisable.
 */
export function cascadeAround(preferred?: KeySlot | null): KeySlot[] {
  const configured: KeySlot[] = [];
  const push = (s: KeySlot | null | undefined) => {
    if (s?.provider && !configured.some(x => x.provider === s.provider)) configured.push(s);
  };

  push(preferred);
  push(loadPrimarySlot());
  push(loadFallbackSlot('axe_slot_fallback1'));
  push(loadFallbackSlot('axe_slot_fallback2'));

  for (const [id, c] of Object.entries(leesProviderOpslag())) {
    // A blank key is a provider that was added and never finished, or one
    // whose key was cleared because it died — either way it cannot answer.
    if (!c?.key || c.key.length < 4) continue;
    push({ provider: id as KeySlot['provider'], key: c.key, model: c.model, baseUrl: c.baseUrl });
  }

  // Ollama last but always present: it needs no key, so it is the one provider
  // that cannot be revoked out from under the app.
  if (!configured.some(s => s.provider === 'ollama')) configured.push(defaultOllamaSlot());

  return configured;
}
