/**
 * tradingAccountsService — more than one broker account, without breaking the
 * one that already trades.
 *
 * THE CONSTRAINT THAT SHAPES THIS
 *
 * Every MetaAPI call in the app resolves its account inside
 * `getMetaApiConfig()` — eighteen functions, none of which take an account
 * argument. Rewriting all of them to be account-aware in one go, against a
 * setup that currently has exactly ONE account to test with, would mean
 * shipping untested order placement. So the model here is deliberately
 * additive:
 *
 *   * the LIST is the new source of truth, and it is persisted durably so the
 *     browser and the packaged Tauri app agree — same reason metaapi_config is;
 *   * exactly one account is `active`, and activating one WRITES the existing
 *     metaapi_config. Every existing call site keeps working untouched and
 *     immediately points at the newly chosen account;
 *   * `enabled` is recorded per account but nothing trades on more than the
 *     active one yet. It is the flag simultaneous execution will read, and
 *     until that exists the Accounts tab says so on the card rather than
 *     implying otherwise.
 *
 * The migration matters as much as the model: a user who has been trading a
 * single account for weeks must not open this tab and find nothing. The first
 * read folds the existing metaapi_config into a one-element list, marked
 * active, keeping its token, id, region and its live track record.
 */
import { saveDurableConfig } from '@/infrastructure/persistence/durableConfigService';
import { memList } from '@/infrastructure/gateways/axeCoreApiService';
import { AXE_USER_ID } from '@/infrastructure/persistence/chatPersistence';
import type { FrameworkId } from '@/domain/tradingIntel/strategyColors';
import {
  environmentFromBrokerTradeMode,
  type AccountEnvironment,
} from '@/domain/tradingIntel/evidence';
import {
  metaApiAccountInfoFor,
  getMetaApiConfig,
  saveMetaApiConfig,
  type MetaApiConfig,
  type MetaApiRegion,
} from '@/infrastructure/gateways/metaApiService';

export interface TradingAccount {
  /** Stable local id — not the broker's. Survives an accountId being corrected. */
  id: string;
  /** What Luka calls it: "Live 50k", "Prop challenge", "Demo". */
  label: string;
  token: string;
  accountId: string;
  region: MetaApiRegion;
  /** Companion `user_broker_accounts.id` when this MetaAPI account is linked there. */
  companionBrokerAccountId?: string | null;
  /** Broker server / provider label, e.g. MetaQuotes-Demo. */
  serverOrProvider?: string | null;
  /** Marked for trading. Every enabled account gets its own full decision. */
  enabled: boolean;
  /**
   * Which experiment round this account belongs to.
   *
   * The ledger is keyed by round, so this decides which track record the
   * account ranks its strategies against. Accounts in run-1 are the control:
   * they keep trading exactly as they did, on everything learned so far. A new
   * round gets a fresh, empty ledger namespace and only the improvements —
   * which is the only way to tell whether a change actually helped.
   *
   * Absent means run-1, so every account that exists today stays the control
   * without being touched.
   */
  run?: string;
  /**
   * Wat dit account is voor het leren: 'demo' of 'live' (echt geld of funded).
   * Weggelaten = wat de broker zegt (account-information `type`). Een funded
   * challenge draait bij veel propfirms op een demoserver — zet hem dan zelf
   * op 'live', anders telt hij als demo.
   */
  environment?: AccountEnvironment;
  /**
   * Welke frameworks live mogen meedingen op dit account. Weggelaten = AXE en
   * vectorbt, precies wat altijd al kon. Nautilus, Kronos of TradingAgents
   * komen er alleen bij als je ze hier aanzet — en dan nog alleen als
   * frameworkEligibility ze geschikt vindt.
   */
  liveFrameworks?: FrameworkId[];
  /** Mag een framework meedingen op een instrument dat het maar gedeeltelijk dekt (TradingAgents buiten aandelen)? */
  allowPartialCoverage?: boolean;
  /**
   * Welke broker. Ontbreekt = MetaAPI (MT4/MT5), zoals elk account van vóór dit
   * veld. 'alpaca' = Amerikaanse aandelen; dan is `accountId` de API key id en
   * `token` de secret.
   */
  provider?: 'metaapi' | 'alpaca';
  /** Alleen Alpaca: false = live geld. Ontbreekt = paper. */
  paper?: boolean;
  /** Alleen Alpaca: de aandelen die de scan bekijkt. Ontbreekt = de standaardlijst. */
  stockUniverse?: string[];
  addedAt: string;
}

export interface AccountsState {
  accounts: TradingAccount[];
  /** id of the account every existing MetaAPI call currently resolves to. */
  activeId: string | null;
}

const KEY = 'trading_accounts';
const EMPTY: AccountsState = { accounts: [], activeId: null };

function uid(): string {
  return `acct_${Date.now().toString(36)}${Math.random().toString(36).slice(2, 7)}`;
}

/** Never render a token. Enough to recognise which key is which, no more. */
export function maskToken(token: string): string {
  const t = (token ?? '').trim();
  if (t.length <= 8) return '••••';
  return `${t.slice(0, 4)}…${t.slice(-4)}`;
}

/**
 * Read the stored list, and say WHETHER IT COULD BE READ.
 *
 * loadDurableConfig() catches its own errors and returns the fallback, which
 * makes "the API is down" indistinguishable from "nothing is stored". That
 * distinction is the difference between showing a list and destroying one:
 * on a failed read the caller would see an empty list, run the migration, and
 * PERSIST a one-element list over the real accounts. Luka added an account and
 * it vanished; the stored row still said one account, written hours earlier.
 *
 * So this talks to memList directly and lets a failure throw.
 */
async function readStored(): Promise<AccountsState | null> {
  const rows = await memList({ user_id: AXE_USER_ID, key_prefix: `cfg:${KEY}`, limit: 5 });
  const row = rows.find(r => r.key === `cfg:${KEY}`);
  if (!row) return null;
  try {
    return JSON.parse(row.value) as AccountsState;
  } catch {
    // Unparseable is NOT "absent". Migrating over it would delete accounts.
    throw new Error('stored accounts list is corrupt — refusing to overwrite it');
  }
}

/**
 * Home's statuskaart: de opgeslagen lijst, alleen lezen. Geen migratie of
 * adoptie (dat schrijft; dat doet de Trading-tab), en de token gaat er hier
 * al af, zodat hij nooit in Home's state belandt.
 */
export async function leesAccountsZonderToken(): Promise<Omit<TradingAccount, 'token'>[]> {
  const stored = await readStored();
  return (stored?.accounts ?? []).map((a) => {
    const zonder: Partial<TradingAccount> = { ...a };
    delete zonder.token;
    return zonder as Omit<TradingAccount, 'token'>;
  });
}

/**
 * The list, folding in the single account that already exists.
 *
 * Idempotent: once migrated, the stored list wins and metaapi_config is only
 * consulted to keep `activeId` honest if it was changed elsewhere (the Agent
 * tab still has its own MetaAPI form, and this must not fight it).
 *
 * Throws when the store is unreachable, rather than pretending it is empty.
 */
export async function getAccounts(): Promise<AccountsState> {
  const stored = await readStored();
  const legacy = await getMetaApiConfig().catch(() => null);

  let state: AccountsState = stored?.accounts?.length ? stored : EMPTY;

  // Migrate ONLY when the store was genuinely readable and genuinely empty.
  if (stored === null && !state.accounts.length && legacy?.token && legacy?.accountId) {
    const migrated: TradingAccount = {
      id: uid(),
      label: 'Account 1',
      token: legacy.token,
      accountId: legacy.accountId,
      region: legacy.region,
      enabled: legacy.enabled,
      addedAt: legacy.updatedAt || new Date().toISOString(),
    };
    state = { accounts: [migrated], activeId: migrated.id };
    await saveDurableConfig(KEY, state);
    return state;
  }

  // Someone changed the MetaAPI config outside this tab — believe the config,
  // because that is what the trading code actually uses. Saying otherwise here
  // would make this tab the lying one.
  //
  // And it did. Measured 2026-08-20: Luka registered an MT5 100K DEMO through
  // the Agent tab's own MetaAPI form, which set metaapi_config to it, while the
  // stored list still held only the OANDA account. The tab would have drawn
  // OANDA as ACTIVE while every order went to the other account — the worst
  // possible thing for this screen to be wrong about.
  //
  // So an account that is being traded but is not in the list gets ADOPTED into
  // it rather than ignored. The Agent tab, a future flow, or a hand edit can
  // all point the config somewhere; this tab has to describe reality, not the
  // subset of it that came through here.
  if (legacy?.accountId) {
    const match = state.accounts.find(a => a.accountId === legacy.accountId);
    if (match) {
      if (state.activeId !== match.id) state = { ...state, activeId: match.id };
    } else if (legacy.token) {
      const adopted: TradingAccount = {
        id: uid(),
        label: 'Active account',
        token: legacy.token,
        accountId: legacy.accountId,
        region: legacy.region,
        enabled: true,
        addedAt: legacy.updatedAt || new Date().toISOString(),
      };
      state = { accounts: [...state.accounts, adopted], activeId: adopted.id };
      // Persisted so the adoption is not re-done on every read, and so the
      // label can be renamed and stick.
      await saveDurableConfig(KEY, state).catch(() => { /* shown by the caller */ });
    }
  }
  return state;
}

/**
 * Write, then READ IT BACK.
 *
 * saveDurableConfig goes through the VPS API, which is exactly what was
 * failing when Luka added an account ("Sync mislukt — The quota has been
 * exceeded"). The add resolved, the tab re-rendered, and the account was gone
 * on the next load, because nothing had checked that the write landed.
 *
 * This is the same rule saveMetaApiConfig already states in its own comment: a
 * config that only LOOKS saved is the bug. Reading back costs one request and
 * turns a silent loss into an error the UI can show.
 */
async function persist(state: AccountsState): Promise<AccountsState> {
  await saveDurableConfig(KEY, state);
  const back = await readStored().catch(() => null);
  if (!back || back.accounts.length !== state.accounts.length) {
    throw new Error(
      'the accounts list did not save — the AXE API rejected the write, so nothing was changed',
    );
  }
  return state;
}

export async function addAccount(input: {
  label: string;
  token: string;
  accountId: string;
  region: MetaApiRegion;
}): Promise<AccountsState> {
  const state = await getAccounts();
  const account: TradingAccount = {
    id: uid(),
    label: input.label.trim() || `Account ${state.accounts.length + 1}`,
    token: input.token.trim(),
    accountId: input.accountId.trim(),
    region: input.region,
    enabled: true,
    addedAt: new Date().toISOString(),
  };
  const next: AccountsState = {
    accounts: [...state.accounts, account],
    // First account added becomes active; a second does not steal the desk out
    // from under a running autopilot.
    activeId: state.activeId ?? account.id,
  };
  if (!state.activeId) await pointMetaApiAt(account);
  return persist(next);
}

/**
 * Een Alpaca-account erbij. Het wordt NOOIT het actieve account: "actief"
 * schrijft metaapi_config, en dat lezen de grafiek, de handmatige order en
 * twintig andere plekken als MetaAPI-sleutel. Een Alpaca-sleutel daarin zou
 * elke MetaAPI-aanroep laten falen. Handelen doet het via `enabled`, zoals
 * elk tweede account: de autopilot geeft elk ingeschakeld account zijn eigen
 * beslissing.
 *
 * Paper tenzij `paper: false` expliciet gezegd wordt.
 */
export async function addAlpacaAccount(input: {
  label: string;
  keyId: string;
  secret: string;
  paper?: boolean;
  stockUniverse?: string[];
}): Promise<AccountsState> {
  const keyId = input.keyId.trim();
  const secret = input.secret.trim();
  if (!keyId || !secret) throw new Error('Alpaca needs both the API key id and the secret');
  const state = await getAccounts();
  if (state.accounts.some(a => a.accountId === keyId)) {
    throw new Error('this Alpaca key is already in the list');
  }
  const universe = (input.stockUniverse ?? []).map(s => s.trim().toUpperCase()).filter(Boolean);
  const account: TradingAccount = {
    id: uid(),
    label: input.label.trim() || (input.paper === false ? 'Alpaca live' : 'Alpaca paper'),
    token: secret,
    accountId: keyId,
    region: 'new-york',
    provider: 'alpaca',
    paper: input.paper !== false,
    ...(universe.length ? { stockUniverse: universe } : {}),
    enabled: true,
    addedAt: new Date().toISOString(),
  };
  return persist({ ...state, accounts: [...state.accounts, account] });
}

export function isAlpacaAccount(a: Pick<TradingAccount, 'provider'>): boolean {
  return a.provider === 'alpaca';
}

export async function removeAccount(id: string): Promise<AccountsState> {
  const state = await getAccounts();
  const remaining = state.accounts.filter(a => a.id !== id);
  const wasActive = state.activeId === id;
  // Alleen een MetaAPI-account kan actief worden — zie addAlpacaAccount.
  const opvolger = remaining.find(a => !isAlpacaAccount(a));
  const next: AccountsState = {
    accounts: remaining,
    activeId: wasActive ? opvolger?.id ?? null : state.activeId,
  };
  if (wasActive && opvolger) await pointMetaApiAt(opvolger);
  return persist(next);
}

export async function setAccountEnabled(id: string, enabled: boolean): Promise<AccountsState> {
  const state = await getAccounts();
  return persist({
    ...state,
    accounts: state.accounts.map(a => (a.id === id ? { ...a, enabled } : a)),
  });
}

/**
 * Move an account into an experiment round.
 *
 * The round decides which ledger the account ranks its strategies against, so
 * this is the switch that starts or ends a comparison. Changing it does not
 * move any history: the old round keeps its record and the new one begins
 * empty, which is exactly what makes the two comparable.
 */
export async function setAccountRun(id: string, run: string): Promise<AccountsState> {
  const clean = run.trim().toLowerCase().replace(/\s+/g, '-') || 'run-1';
  const state = await getAccounts();
  return persist({
    ...state,
    accounts: state.accounts.map(a => (a.id === id ? { ...a, run: clean } : a)),
  });
}

export async function renameAccount(id: string, label: string): Promise<AccountsState> {
  const state = await getAccounts();
  return persist({
    ...state,
    accounts: state.accounts.map(a => (a.id === id ? { ...a, label: label.trim() || a.label } : a)),
  });
}

/**
 * Make this the account the whole app trades.
 *
 * This is the only function here with teeth: it rewrites metaapi_config, which
 * is what all eighteen MetaAPI call sites read. Awaited rather than
 * fire-and-forget for the reason saveMetaApiConfig documents — a config that
 * only looks saved is the bug that already cost this project a day.
 */
export async function activateAccount(id: string): Promise<AccountsState> {
  const state = await getAccounts();
  const account = state.accounts.find(a => a.id === id);
  if (!account) return state;
  if (isAlpacaAccount(account)) {
    throw new Error('an Alpaca account trades when enabled; it cannot be the active MetaAPI account');
  }
  await pointMetaApiAt(account);
  return persist({ ...state, activeId: id });
}

async function pointMetaApiAt(account: TradingAccount): Promise<MetaApiConfig> {
  // Laatste slot op de deur: een Alpaca-sleutel in metaapi_config breekt elke
  // MetaAPI-aanroep in de app, ook als een nieuwe aanroeper de check vergeet.
  if (isAlpacaAccount(account)) throw new Error('refusing to write an Alpaca key into metaapi_config');
  return saveMetaApiConfig({
    token: account.token,
    accountId: account.accountId,
    region: account.region,
    enabled: true,
  });
}

/**
 * Every account marked for trading, as MetaAPI configs.
 *
 * `enabled` finally means something: an account marked for trading gets its own
 * full decision — its own equity for sizing, its own circuit breaker, its own
 * refusal if it is near a limit. It is NOT a mirror of the active account's
 * order, because mirroring skips exactly the checks that matter most on a prop
 * account, where one more trade is the difference between a challenge passed
 * and a challenge lost.
 *
 * ## There used to be a threshold here, and it was the bug
 *
 * This returned [] below two enabled accounts, so that callers would "keep
 * their original single-account path". Three things went wrong with that, all
 * silent:
 *
 *   - Enabling exactly one account did NOT trade that account. The caller fell
 *     back to the *active* account, which is a different setting — so trading
 *     one account on its own was impossible, which is the whole point of the
 *     per-account switches.
 *   - `emergencyFlattenAndStop` closed no MetaAPI position at all with one
 *     account enabled. It iterates this list; an empty list is an empty loop,
 *     and the kill switch still reported success.
 *   - `positionManager` trailed and protected nothing, for the same reason.
 *
 * A threshold that changes which account is traded, whether the stop button
 * works, and whether open positions are managed cannot live inside a list
 * getter. Callers that need to know "is this a fan-out?" can ask `.length`.
 */
export async function tradeableAccounts(): Promise<MetaApiConfig[]> {
  const state = await getAccounts().catch(() => null);
  if (!state) return [];
  return selectTradeable(state.accounts);
}

/**
 * The filter itself, without the storage read — so the rule can be tested.
 *
 * Pure on purpose: the threshold that used to live here changed which account
 * was traded and whether the kill switch closed anything, and neither of those
 * is something to discover from a live account.
 *
 * Deduplicated by broker accountId. addAccount() appends without checking
 * whether the same MT5 accountId is already stored — two rows with different
 * internal ids can point at ONE broker account. runOnEveryAccount iterates this
 * list and places an order per entry, so a duplicate meant two real orders on
 * the same account every cycle: a per-account risk gate that each copy passes
 * independently, and a fan-out that silently doubles up. The first row wins; a
 * second view of the same account is dropped before it can trade twice.
 */
export function selectTradeable(accounts: TradingAccount[]): MetaApiConfig[] {
  const seen = new Set<string>();
  const out: MetaApiConfig[] = [];
  for (const a of accounts) {
    if (!(a.enabled && a.token && a.accountId)) continue;
    if (seen.has(a.accountId)) continue;
    seen.add(a.accountId);
    out.push(accountConfig(a));
  }
  return out;
}

/**
 * Eén account als de config die de brokerlaag leest.
 *
 * Dit stond op zes plekken met de hand uitgeschreven (token, accountId,
 * region). Toen Alpaca erbij kwam viel `provider` op elk van die plekken weg,
 * en dan stuurt de scorekaart een Alpaca-sleutel naar MetaAPI — een 404 die
 * MetaAPI meetelt voor de throttle die de echte accounts platlegt. Eén functie,
 * zodat een volgend veld niet weer zes keer vergeten kan worden.
 */
export function accountConfig(
  a: Pick<TradingAccount, 'token' | 'accountId' | 'region' | 'addedAt' | 'provider' | 'paper' | 'stockUniverse'>,
  updatedAt: string = a.addedAt,
): MetaApiConfig {
  return {
    token: a.token,
    accountId: a.accountId,
    region: a.region,
    enabled: true,
    updatedAt,
    ...(a.provider ? { provider: a.provider } : {}),
    ...(a.provider === 'alpaca' ? { paper: a.paper !== false } : {}),
    ...(a.stockUniverse?.length ? { stockUniverse: a.stockUniverse } : {}),
  };
}

/** Which experiment round an account belongs to. Unset means run-1. */
export async function accountRun(accountId: string): Promise<string> {
  const state = await getAccounts().catch(() => null);
  const found = state?.accounts.find(a => a.accountId === accountId);
  return (found?.run || 'run-1').trim().toLowerCase();
}

/** Label for an account id, for summaries and traces. */
export async function accountLabel(accountId: string): Promise<string> {
  const state = await getAccounts().catch(() => null);
  return state?.accounts.find(a => a.accountId === accountId)?.label ?? accountId.slice(0, 8);
}

export async function setAccountEnvironment(id: string, environment: AccountEnvironment | null): Promise<AccountsState> {
  const state = await getAccounts();
  return persist({
    ...state,
    accounts: state.accounts.map(a => {
      if (a.id !== id) return a;
      const next = { ...a };
      if (environment) next.environment = environment; else delete next.environment;
      return next;
    }),
  });
}

const brokerEnvCache = new Map<string, { at: number; env: AccountEnvironment | null }>();
const BROKER_ENV_TTL_MS = 60 * 60_000;

/**
 * Welke omgeving een account is, en wie dat zegt.
 *
 * Ingesteld wint; anders de broker; anders onbekend. Onbekend wordt nooit
 * 'live' — een live/funded account moet dat aantoonbaar zijn, anders zou het
 * op bewijs van elders strategieën kiezen.
 */
export async function accountEnvironment(accountId: string): Promise<{
  env: AccountEnvironment | null;
  source: 'configured' | 'broker' | 'unknown';
}> {
  const state = await getAccounts().catch(() => null);
  const row = state?.accounts.find(a => a.accountId === accountId);
  if (row?.environment) return { env: row.environment, source: 'configured' };
  const hit = brokerEnvCache.get(accountId);
  if (hit && Date.now() - hit.at < BROKER_ENV_TTL_MS) {
    return { env: hit.env, source: hit.env ? 'broker' : 'unknown' };
  }
  if (!row) return { env: null, source: 'unknown' };
  const info = await metaApiAccountInfoFor(accountConfig(row)).catch(() => null);
  const env = info?.ok ? environmentFromBrokerTradeMode(info.info.tradeMode) : null;
  if (info?.ok) brokerEnvCache.set(accountId, { at: Date.now(), env });
  return { env, source: env ? 'broker' : 'unknown' };
}

export async function setAccountLiveFrameworks(
  id: string,
  patch: { liveFrameworks?: FrameworkId[]; allowPartialCoverage?: boolean },
): Promise<AccountsState> {
  const state = await getAccounts();
  return persist({
    ...state,
    accounts: state.accounts.map(a => a.id === id ? { ...a, ...patch } : a),
  });
}

/** De live-framework-instellingen van een account, of de standaard als het onbekend is. */
export async function accountFrameworkSettings(accountId: string): Promise<{
  liveFrameworks?: FrameworkId[]; allowPartialCoverage?: boolean;
}> {
  const state = await getAccounts().catch(() => null);
  const row = state?.accounts.find(a => a.accountId === accountId);
  return { liveFrameworks: row?.liveFrameworks, allowPartialCoverage: row?.allowPartialCoverage };
}
