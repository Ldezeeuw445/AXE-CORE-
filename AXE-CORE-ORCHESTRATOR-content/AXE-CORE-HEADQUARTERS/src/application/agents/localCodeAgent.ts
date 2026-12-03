/**
 * localCodeAgent.ts
 * ─────────────────────────────────────────────────────────────────────────
 * Agentic code editor that operates on the real workspace files (via the
 * VPS file API) instead of GitHub.
 *
 * Two modes, both real, no mock in either:
 *  - runLocalAgent(): single round — read context, propose patches, return.
 *    This is the original, unchanged behavior (Agent Mode OFF): the user
 *    reviews and accepts/rejects every patch by hand, nothing is applied
 *    automatically, nothing runs.
 *  - runAgentLoop(): the "Agent Mode ON" path — the same per-turn reasoning,
 *    but iterated: the model can also request a real shell command (run in
 *    the actual workspace repo via the existing /internal/exec endpoint),
 *    see its real stdout/stderr/exit code on the next turn, and keep fixing
 *    until it reports done or an iteration cap is hit. Patches are applied
 *    for real to disk as they're produced (the user opted into that by
 *    turning Agent Mode on), but every turn — every patch, every command,
 *    every output — is returned so the UI can show a full, honest
 *    transcript. Nothing here fabricates a result: a command's output is
 *    always the real output of execCommand(), never invented.
 */
import { latestOpenTurnId, noteTurnOutcome } from '@/infrastructure/persistence/memoryFeedbackService';
import { callProvider } from '@/infrastructure/gateways/llmGateway';
import type { KeySlot } from '@/domain/providers';
import { searchWorkspace, readWorkspaceFile, writeWorkspaceFile } from '@/infrastructure/persistence/workspaceFilesService';
import { noteerSchrijf, type RunSnapshot } from '@/domain/codeStudio/terugdraaien';
import { execCommand } from '@/infrastructure/gateways/axeCoreApiService';
import { buildGlobalMemoryContext } from '@/infrastructure/persistence/globalMemoryService';
import {
  importKandidaten,
  kiesVerwanteBestanden,
  zoektermenUit,
  type Trefferregel,
} from '@/domain/codeStudio/contextKeuze';
import { writeReflection } from '@/infrastructure/persistence/reflectionService';
import { AXE_USER_ID } from '@/infrastructure/persistence/chatPersistence';
import { ECOSYSTEM_CONTEXT } from '@/domain/prompts';

/* ─── Public types ──────────────────────────────────────────────────────── */
export interface FilePatch {
  /** Workspace-relative file path, e.g. "my-repo/src/App.tsx" */
  file: string;
  /** Exact substring to find in the file (must exist verbatim). */
  search: string;
  /** Replacement string. */
  replace: string;
  /** One-sentence description of what this patch does. */
  description: string;
}

export interface AgentResponse {
  /** Human-readable summary of the plan. */
  message: string;
  /** Ordered list of file patches to apply. */
  patches: FilePatch[];
  /** Files the agent read for context. */
  filesRead: string[];
  /** A shell command the agent wants to run to verify/iterate, or null. */
  run: string | null;
  /** True when the agent considers the task complete (no more steps needed). */
  done: boolean;
}

/** One iteration of the agent loop, as actually executed — for the UI's
 *  transcript. `appliedPatches` is the subset of `patches` actually written
 *  to disk (only non-empty in autoApply/Agent-Mode-on runs). */
export interface AgentTurn {
  message: string;
  patches: FilePatch[];
  appliedPatches: FilePatch[];
  filesRead: string[];
  ranCommand: { command: string; output: string; exitCode: number | null; timedOut: boolean } | null;
  done: boolean;
  iteration: number;
  /**
   * Patches die NIET zijn toegepast, met de reden erbij.
   *
   * Optioneel omdat `CodeEditorPage` (CLAUDE-SESSIE 3) beurten rendert en niet
   * hoort te breken op een veld dat hij nog niet kent. Tot die pagina het
   * toont is het transcript hier de bron: `patches` zonder `appliedPatches`
   * betekende eerst alleen "er ging iets mis", nooit wát.
   */
  overgeslagenPatches?: Array<{ patch: FilePatch; reden: string }>;
}

/* ─── System prompt ─────────────────────────────────────────────────────── */
const SYSTEM_PROMPT = `You are AXE Code Agent — a surgical, iterative code editor for a real project workspace.

You receive a task description plus file context (and, on later turns, the
REAL output of any command you asked to run). Respond with ONLY a JSON object:
{
  "message": "Brief natural-language explanation of what you are doing this turn",
  "patches": [
    {
      "file": "workspace-relative/path/to/file.ts",
      "search": "exact multiline string to find (must exist verbatim in file)",
      "replace": "replacement string",
      "description": "one-sentence description"
    }
  ],
  "run": "shell command to run next (e.g. to build/test/typecheck), or null",
  "done": false
}

STRICT RULES:
1. The "search" field MUST be copied verbatim from the file content shown — including whitespace and indentation.
2. Make the SMALLEST change that fulfils the task.
3. Never produce broken or incomplete code.
4. Preserve existing style (quotes, indentation, naming).
5. You may produce patches for multiple files in one turn.
6. If the task is ambiguous or cannot be done safely, set "patches": [], explain in "message", and set "done": true.
7. Use "run" to verify your own work (typecheck, build, run tests) — you will
   see the REAL stdout/stderr/exit code on the next turn and can fix real
   errors. Don't guess whether something works; run it and look.
8. Set "done": true only when the task is actually finished (a requested
   command succeeded, or no verification is needed). There is a hard cap on
   how many turns you get — if you're not done by then you'll be stopped, so
   don't pad turns.
9. Respond ONLY with the JSON — no markdown fences, no text before or after.`;

/* ─── Context gathering (shared by both modes) ──────────────────────────── */
async function gatherContext(
  instruction: string,
  activeFile: { path: string; content: string } | null,
): Promise<{ contextParts: string[]; filesRead: string[] }> {
  const contextParts: string[] = [];
  const filesRead: string[] = [];

  if (activeFile) {
    contextParts.push(`ACTIVE FILE: ${activeFile.path}\n\`\`\`\n${activeFile.content.slice(0, 10_000)}\n\`\`\``);
    filesRead.push(activeFile.path);
  }

  /* Verwante bestanden, uit twee bronnen van aflopende zekerheid. De keuze
     zelf staat in `domain/codeStudio/contextKeuze` — zuivere functies, zodat
     hij te toetsen is tegen echte instructies in plaats van tegen een
     screenshot. Wat hier stond: één zoekopdracht uit een regex op
     CamelCase-namen, en als die niets vond uit de eerste VIER WOORDEN van de
     instructie. "maak de knop in de statusbalk smaller" zocht dus letterlijk
     op `maak de knop in`. */

  // 1. De imports van het open bestand. Geen zoekopdracht nodig: wie
  //    `notchMaten` binnenhaalt, heeft dat bestand vrijwel zeker nodig.
  const alGelezen = new Set<string>(activeFile ? [activeFile.path] : []);
  if (activeFile) {
    let meegenomen = 0;
    for (const kandidaat of importKandidaten(activeFile.path, activeFile.content)) {
      if (meegenomen >= MAX_IMPORT_BESTANDEN) break;
      if (alGelezen.has(kandidaat)) continue;
      try {
        const content = await readWorkspaceFile(kandidaat);
        contextParts.push(`IMPORTED BY ACTIVE FILE: ${kandidaat}\n\`\`\`\n${content.slice(0, 3_000)}\n\`\`\``);
        filesRead.push(kandidaat);
        alGelezen.add(kandidaat);
        meegenomen += 1;
      } catch {
        // Bestaat niet met deze extensie — dat is de normale uitkomst, want
        // per import proberen we er meerdere.
        alGelezen.add(kandidaat);
      }
    }
  }

  // 2. Zoeken op termen die ergens op lijken, en kiezen wie door de meeste
  //    termen geraakt wordt.
  try {
    const termen = zoektermenUit(instruction);
    const treffers: Trefferregel[] = [];
    for (const { term } of termen) {
      const resultaten = await searchWorkspace(term, { maxResults: 20, glob: '*.{ts,tsx,js,jsx,css}' });
      for (const r of resultaten) treffers.push({ file: r.file, term });
    }

    const verwant = kiesVerwanteBestanden(treffers, {
      uitsluiten: [...alGelezen],
      max: MAX_VERWANTE_BESTANDEN,
    });
    for (const filePath of verwant) {
      try {
        const content = await readWorkspaceFile(filePath);
        contextParts.push(`RELATED FILE: ${filePath}\n\`\`\`\n${content.slice(0, 3_000)}\n\`\`\``);
        filesRead.push(filePath);
      } catch { /* skip unreadable */ }
    }
  } catch { /* search failure is non-fatal */ }

  return { contextParts, filesRead };
}

function parseAgentJson(raw: string): Partial<AgentResponse> | null {
  const cleaned = raw.replace(/^```(?:json)?\s*/im, '').replace(/\s*```\s*$/m, '').trim();
  try {
    const parsed = JSON.parse(cleaned) as Partial<AgentResponse>;
    if (typeof parsed.message === 'string' && Array.isArray(parsed.patches)) return parsed;
  } catch { /* fall through */ }
  return null;
}

async function callAgent(
  messages: Array<{ role: 'system' | 'user' | 'assistant'; content: string }>,
  slots: KeySlot[],
): Promise<AgentResponse | null> {
  for (const slot of slots) {
    for (let attempt = 0; attempt < 2; attempt++) {
      try {
        const raw = await callProvider(slot, messages);
        const parsed = parseAgentJson(raw);
        if (parsed) {
          return {
            message: parsed.message!,
            patches: parsed.patches as FilePatch[],
            filesRead: [],
            run: typeof parsed.run === 'string' && parsed.run.trim() ? parsed.run.trim() : null,
            done: parsed.done !== false,
          };
        }
        messages.push({ role: 'assistant', content: raw });
        messages.push({ role: 'user', content: 'Your response was not valid JSON with "message" and "patches" fields. Reply with ONLY the JSON object.' });
      } catch { /* try next attempt / slot */ }
    }
  }
  return null;
}

/** Same memory + ecosystem context the main chat gets, prepended to the
 *  agent's own protocol prompt — without this, the code agent ran with zero
 *  knowledge of anything AXE has ever done or controls, every single time. */
async function buildAgentSystemPrompt(instruction: string): Promise<string> {
  const memoryContext = await buildGlobalMemoryContext(AXE_USER_ID, instruction, 800, 'local-code').catch(() => '');
  return `${SYSTEM_PROMPT}\n\n${ECOSYSTEM_CONTEXT}${memoryContext ? `\n\n${memoryContext}` : ''}`;
}

/* ─── Mode 1: single round, manual review (original, unchanged) ────────── */
export async function runLocalAgent(
  instruction: string,
  activeFile: { path: string; content: string } | null,
  slots: KeySlot[],
  onStatus?: (msg: string) => void,
): Promise<AgentResponse> {
  if (slots.length === 0) {
    return { message: 'No AI provider is configured. Please set up a provider in Settings first.', patches: [], filesRead: [], run: null, done: true };
  }
  onStatus?.('🔍 Gathering context…');
  const { contextParts, filesRead } = await gatherContext(instruction, activeFile);

  onStatus?.('🤖 Generating patches…');
  const messages: Array<{ role: 'system' | 'user' | 'assistant'; content: string }> = [
    { role: 'system', content: await buildAgentSystemPrompt(instruction) },
    { role: 'user', content: `TASK: ${instruction}\n\n${contextParts.join('\n\n---\n\n')}\n\nRespond with ONLY the JSON object.` },
  ];

  const result = await callAgent(messages, slots);
  if (!result) {
    void writeReflection({ title: `Code agent: ${instruction.slice(0, 60)}`, whatHappened: 'No valid patch response from any provider.', outcome: 'failed', category: 'code_agent' });
    return { message: 'The AI could not generate a valid patch response. Please try rephrasing your request.', patches: [], filesRead, run: null, done: true };
  }
  void writeReflection({
    title: `Code agent: ${instruction.slice(0, 60)}`,
    whatHappened: `${result.message} (${result.patches.length} patch(es) proposed)`,
    outcome: 'completed',
    category: 'code_agent',
  });
  return { ...result, filesRead };
}

/* ─── Apply a single patch to file content ──────────────────────────────── */
export type PatchUitkomst =
  | { ok: true; inhoud: string }
  | { ok: false; reden: 'niet-gevonden' | 'meerdere-treffers'; treffers: number };

/**
 * Een patch toepassen, of eerlijk zeggen waarom niet.
 *
 * ## Waarom dit niet gewoon `content.replace(...)` is
 *
 * Dat stond er, en het is een stille bug. `String.prototype.replace` met een
 * string als eerste argument vervangt **alleen de eerste treffer**, en er was
 * geen enkele controle of de zoektekst vaker voorkwam. Stond hij twee keer,
 * dan werd de bovenste gepatcht en meldde de lus succes.
 *
 * In déze codebase is dat geen theorie. Val 3 in `AGENTS.md`: `axe-look.css`
 * is 2300 regels en dezelfde token staat er soms drie keer, honderden regels
 * uit elkaar — precies het geval waarin "de eerste" bijna nooit de bedoelde
 * is. Je ziet dan geen verschil in de app, terwijl het transcript zegt dat de
 * wijziging is doorgevoerd.
 *
 * Twee treffers betekent dus niet "kies er een" maar "de vraag is niet
 * eenduidig": het model moet meer context in `search` zetten. Daarom een
 * uitkomst met een reden, en geen gok.
 */
export function pasPatchToe(content: string, patch: Pick<FilePatch, 'search' | 'replace'>): PatchUitkomst {
  if (patch.search === '') return { ok: false, reden: 'niet-gevonden', treffers: 0 };

  let treffers = 0;
  let vanaf = content.indexOf(patch.search);
  const eerste = vanaf;
  while (vanaf !== -1) {
    treffers += 1;
    if (treffers > 1) break; // meer dan één is al genoeg om te weigeren
    vanaf = content.indexOf(patch.search, vanaf + patch.search.length);
  }

  if (treffers === 0) return { ok: false, reden: 'niet-gevonden', treffers: 0 };
  if (treffers > 1) return { ok: false, reden: 'meerdere-treffers', treffers };
  return {
    ok: true,
    inhoud: content.slice(0, eerste) + patch.replace + content.slice(eerste + patch.search.length),
  };
}

/**
 * De oude vorm, voor wie alleen "gelukt of niet" wil weten.
 *
 * `CodeEditorPage` gebruikt deze op drie plekken en vangt `null` netjes af
 * ("Patch no longer matches", een toast). Die blijven dus werken, en krijgen
 * er gratis bij dat een dubbelzinnige patch nu óók wordt geweigerd in plaats
 * van de verkeerde regel te raken. Hun melding zegt wel "not found" waar het
 * nu ook "staat er twee keer" kan zijn; dat bestand is van CLAUDE-SESSIE 3.
 */
export function applyPatch(content: string, patch: Pick<FilePatch, 'search' | 'replace'>): string | null {
  const uitkomst = pasPatchToe(content, patch);
  return uitkomst.ok ? uitkomst.inhoud : null;
}

/** Waarom een patch niet is toegepast, in een regel die het model begrijpt. */
export function patchRedenTekst(uitkomst: Extract<PatchUitkomst, { ok: false }>): string {
  return uitkomst.reden === 'niet-gevonden'
    ? 'de zoektekst staat niet in het bestand'
    : `de zoektekst staat ${uitkomst.treffers}x in het bestand, dus het is niet eenduidig welke bedoeld is — zet er meer omliggende regels bij`;
}

/* ─── Plan — a short upfront outline before any turn executes, so the user
 *  can redirect before AXE touches a single file, not just react after. ── */
async function planTask(
  instruction: string,
  activeFile: { path: string; content: string } | null,
  slots: KeySlot[],
): Promise<string[] | null> {
  const { contextParts } = await gatherContext(instruction, activeFile);
  const messages: Array<{ role: 'system' | 'user' | 'assistant'; content: string }> = [
    { role: 'system', content: 'You are AXE Code Agent. Before making any change, state your plan as JSON: {"steps": ["short step 1", "short step 2", ...]}. 2-5 steps, each one short sentence, describing what you intend to do — not the final code. Respond ONLY with the JSON object, no markdown fences, no other text.' },
    { role: 'user', content: `TASK: ${instruction}\n\n${contextParts.join('\n\n---\n\n')}\n\nRespond with ONLY the JSON plan.` },
  ];
  for (const slot of slots) {
    try {
      const raw = await callProvider(slot, messages);
      const cleaned = raw.replace(/^```(?:json)?\s*/im, '').replace(/\s*```\s*$/m, '').trim();
      const parsed = JSON.parse(cleaned) as { steps?: unknown };
      if (Array.isArray(parsed.steps) && parsed.steps.length > 0 && parsed.steps.every(s => typeof s === 'string')) {
        return parsed.steps as string[];
      }
    } catch { /* try next slot */ }
  }
  return null;
}

/* ─── Mode 2: iterative agent loop (Agent Mode ON) ──────────────────────── */
/**
 * Hoe lang een commando van de agent mag duren, in seconden.
 *
 * Stond hard op 60. De lus draagt het model op zijn eigen werk te
 * verifiëren met een typecheck, build of testrun — en op déze repo duurt
 * `npx vitest run` ongeveer 90 seconden (gemeten 8 nov 2026: 89,8 s voor
 * 3266 tests in 432 bestanden). De verificatiestap liep dus per definitie af
 * op het project waarin hij woont, en een afgelopen commando leest voor het
 * model als een kapotte build.
 *
 * 300 is geen gok: het is ruim drie keer de eigen suite, zodat een trage
 * machine of een koude cache er ook binnen valt. Een echt hangend commando
 * kost nu dus maximaal vijf minuten; de Stop-knop (`opts.signal`) blijft de
 * weg eruit.
 */
/** Hoeveel van de imports van het open bestand meegaan. */
const MAX_IMPORT_BESTANDEN = 3;

/** Hoeveel gezochte bestanden daarnaast meegaan. */
const MAX_VERWANTE_BESTANDEN = 3;

export const COMMANDO_LIMIET_S = 300;

/** Hoeveel tekens uitvoer het model terugkrijgt. */
const UITVOER_MAX = 4000;

/**
 * Het EINDE van de uitvoer, niet het begin.
 *
 * Hier stond `.slice(0, 4000)`. Bij precies de commando's waarvoor dit
 * bedoeld is — een testrun, een typecheck — staan de eerste 4000 tekens vol
 * met banner en voortgang, en staan de fouten onderaan. Het model kreeg dus
 * de ruis en niet het probleem.
 */
export function laatsteUitvoer(ruw: string, max = UITVOER_MAX): string {
  const tekst = ruw.trim();
  if (tekst.length <= max) return tekst;
  const staart = tekst.slice(tekst.length - max);
  // Op een regelgrens afknippen leest beter dan midden in een stacktrace.
  const na = staart.indexOf('\n');
  const net = na > 0 && na < 200 ? staart.slice(na + 1) : staart;
  return `[… ${tekst.length - net.length} tekens eerder weggelaten …]\n${net}`;
}

export interface AgentLoopOptions {
  /** Workspace-relative folder to run commands in, e.g. "my-repo". Empty
   *  string runs at the workspace root. */
  workspaceRoot: string;
  /** Max round-trips before the loop force-stops (safety net against a
   *  model that never says done). */
  maxIterations?: number;
  /** Called after each turn completes, so the UI can render a live
   *  transcript instead of waiting for the whole loop to finish. */
  onTurn?: (turn: AgentTurn) => void;
  /** Called ONCE, before the first turn executes, with a short plan the
   *  model states up front — real (a real model call, not scripted), best
   *  effort (a plan that fails to parse just means turns start immediately,
   *  same as before this existed). */
  onPlan?: (steps: string[]) => void;
  /** Abort the loop early (e.g. a user-pressed Stop button). */
  signal?: AbortSignal;
  /** Tijdslimiet per commando in seconden; standaard `COMMANDO_LIMIET_S`. */
  commandoLimietSeconden?: number;
  /** Vult de lus met de inhoud vóór/na elke schrijfactie, zodat de run terug
   *  te draaien is (BOUWLIJST 4.3g). */
  snapshot?: RunSnapshot;
}

export async function runAgentLoop(
  instruction: string,
  activeFile: { path: string; content: string } | null,
  slots: KeySlot[],
  opts: AgentLoopOptions,
): Promise<AgentTurn[]> {
  const maxIterations = opts.maxIterations ?? 5;
  const turns: AgentTurn[] = [];

  if (slots.length === 0) {
    const turn: AgentTurn = { message: 'No AI provider is configured. Please set up a provider in Settings first.', patches: [], appliedPatches: [], filesRead: [], ranCommand: null, done: true, iteration: 1 };
    opts.onTurn?.(turn);
    return [turn];
  }

  if (opts.onPlan && !opts.signal?.aborted) {
    const steps = await planTask(instruction, activeFile, slots);
    if (steps) opts.onPlan(steps);
  }

  const { contextParts, filesRead } = await gatherContext(instruction, activeFile);
  const messages: Array<{ role: 'system' | 'user' | 'assistant'; content: string }> = [
    { role: 'system', content: await buildAgentSystemPrompt(instruction) },
    { role: 'user', content: `TASK: ${instruction}\n\n${contextParts.join('\n\n---\n\n')}\n\nRespond with ONLY the JSON object.` },
  ];

  const reflectLoop = (outcome: 'completed' | 'failed', summary: string) => {
    void writeReflection({ title: `Code agent (loop): ${instruction.slice(0, 60)}`, whatHappened: summary, outcome, category: 'code_agent' });
  };

  for (let iteration = 1; iteration <= maxIterations; iteration++) {
    if (opts.signal?.aborted) break;

    const result = await callAgent(messages, slots);
    if (!result) {
      const turn: AgentTurn = { message: 'The AI could not generate a valid response. Stopping.', patches: [], appliedPatches: [], filesRead: iteration === 1 ? filesRead : [], ranCommand: null, done: true, iteration };
      turns.push(turn); opts.onTurn?.(turn);
      break;
    }
    messages.push({ role: 'assistant', content: JSON.stringify(result) });

    // Apply patches for real — the user already opted into this by turning
    // Agent Mode on. Every attempt (success or failure) is recorded so the
    // transcript never silently drops a change.
    const appliedPatches: FilePatch[] = [];
    const overgeslagenPatches: Array<{ patch: FilePatch; reden: string }> = [];
    for (const patch of result.patches) {
      try {
        const current = await readWorkspaceFile(patch.file);
        const uitkomst = pasPatchToe(current, patch);
        if (!uitkomst.ok) {
          // Hier stond een kale `continue`. Een overgeslagen patch verdween
          // daarmee geruisloos: het model dacht dat zijn wijziging stond en
          // bouwde erop verder, en in het transcript was alleen te zien dat
          // hij ontbrak — niet waaróm.
          overgeslagenPatches.push({ patch, reden: patchRedenTekst(uitkomst) });
          continue;
        }
        await writeWorkspaceFile(patch.file, uitkomst.inhoud);
        if (opts.snapshot) noteerSchrijf(opts.snapshot, patch.file, current, uitkomst.inhoud);
        appliedPatches.push(patch);
      } catch (e) {
        overgeslagenPatches.push({
          patch,
          reden: `het bestand kon niet gelezen of geschreven worden (${e instanceof Error ? e.message : String(e)})`,
        });
      }
    }

    let ranCommand: AgentTurn['ranCommand'] = null;
    if (result.run && !opts.signal?.aborted) {
      const cwd = opts.workspaceRoot ? `cd ${JSON.stringify(opts.workspaceRoot)} && ` : '';
      try {
        const execResult = await execCommand(`${cwd}${result.run}`, opts.commandoLimietSeconden ?? COMMANDO_LIMIET_S);
        ranCommand = {
          command: result.run,
          output: laatsteUitvoer(`${execResult.stdout}${execResult.stderr}`),
          exitCode: execResult.exit_code,
          timedOut: execResult.timed_out,
        };
      } catch (e) {
        ranCommand = { command: result.run, output: e instanceof Error ? e.message : String(e), exitCode: null, timedOut: false };
      }
    }

    const turn: AgentTurn = {
      message: result.message,
      patches: result.patches,
      appliedPatches,
      filesRead: iteration === 1 ? filesRead : [],
      ranCommand,
      // Een beurt waarin een patch is overgeslagen is niet af, ook niet als
      // het model dat zelf denkt: er staat dan iets anders in het bestand dan
      // waar de volgende stap van uitgaat.
      done: result.done && !result.run && overgeslagenPatches.length === 0,
      iteration,
      overgeslagenPatches,
    };
    turns.push(turn);
    opts.onTurn?.(turn);

    if (turn.done) break;
    // Niets om op te reageren EN niets overgeslagen: dan heeft doorgaan geen
    // zin. Zijn er patches overgeslagen, dan is er juist wél iets te melden,
    // en dat was precies wat hier verdween.
    if (!ranCommand && overgeslagenPatches.length === 0) break;

    const terugkoppeling: string[] = [];
    if (overgeslagenPatches.length > 0) {
      terugkoppeling.push(
        `These patches were NOT applied:\n${overgeslagenPatches
          .map(({ patch, reden }) => `- ${patch.file}: ${reden}`)
          .join('\n')}\nThe file on disk is unchanged for those. Re-read the file if you need to and send a patch whose "search" appears exactly once.`,
      );
    }
    if (ranCommand) {
      terugkoppeling.push(
        `Command result for \`${ranCommand.command}\` (exit code ${ranCommand.exitCode ?? 'null'}${ranCommand.timedOut ? ', TIMED OUT' : ''}):\n\`\`\`\n${ranCommand.output || '(no output)'}\n\`\`\``,
      );
    }
    messages.push({
      role: 'user',
      content: `${terugkoppeling.join('\n\n')}\n\nRespond with ONLY the next JSON object — fix any real problem shown above, or set "done": true if this confirms the task is complete.`,
    });
  }

  const lastTurn = turns[turns.length - 1];
  const totalApplied = turns.reduce((n, t) => n + t.appliedPatches.length, 0);

  // De leerlus sluiten. Het ophalen in runLocalAgent liep al via de duurzame
  // brain, die noteert welke herinneringen eruit kwamen -- er kwam alleen
  // nooit een oordeel terug, dus er werd nooit iets versterkt.
  //
  // 'done' alleen is niet genoeg: een agent die netjes afsluit zonder één
  // patch toe te passen heeft niets gedaan, en dat als succes tellen zou het
  // geheugen belonen voor een taak die niet af is.
  noteTurnOutcome(
    latestOpenTurnId('local-code'),
    lastTurn?.done && totalApplied > 0 ? 'good' : 'poor',
  );

  reflectLoop(
    lastTurn?.done ? 'completed' : 'failed',
    `${lastTurn?.message ?? 'No turns completed'} (${totalApplied} patch(es) applied across ${turns.length} turn(s))`,
  );

  return turns;
}
