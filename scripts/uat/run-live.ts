/**
 * S-37 — `npm run uat:live`, now with `--model` (S-49).
 *
 * Runs a short subset of the UAT in the real Pi with the real tutor. The tutor
 * defaults to `opencode-go/glm-5.3-flash`; `--model` selects any pair offered by
 * `examples/learner-workspace/models.json`, and the key comes from the env var
 * that provider's `apiKey` names (`$KIMI_API_KEY` for moonshot,
 * `$OPENCODE_GO_API_KEY` for opencode-go). No `.env`, no key file, no key written
 * to disk. Every model request goes through `withBudget`; the status of each live
 * scenario is decided only from SQLite and is never `aprovado`.
 *
 * This script never runs in CI. `tests/uat/live.test.ts` covers the pure parts
 * (budget, model selection, missing key, status rule, redaction) without touching
 * the network.
 */
import { execFileSync } from "node:child_process";
import { appendFileSync, existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { arch, platform, release } from "node:os";
import { dirname, join, relative, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

import type { ExerciseState } from "../../src/core/types.ts";
import { SqliteLearnerStore } from "../../src/state/learner-store.ts";
import {
  type Budget,
  BudgetExceeded,
  type BudgetLedger,
  type BudgetUsage,
  createBudgetLedger,
  reconcileUsage,
  withBudget,
} from "./budget.ts";
import { makeIsolatedDirs } from "./isolation.ts";
import {
  answerFor,
  evaluateLiveScenario,
  LIVE_SCENARIO_IDS,
  type LiveCapture,
  type LiveQualitySignals,
  type LiveScenarioId,
  type LiveStateSnapshot,
  type LiveStatus,
  type LiveStepRecord,
  type LiveStepSnapshot,
  type LiveStepStateProjection,
  type LiveTurnEvidence,
  type LiveTurnRecord,
  liveScenario,
  planEnsureHint,
  planEnsureVary,
  summarizeQuality,
  tutorPathAfterWrongAttempt,
  varyParametersNote,
} from "./live-scenarios.ts";
import { redact } from "./redact.ts";
import { generateReport } from "./report.ts";

const PI_PACKAGE = "@earendil-works/pi-coding-agent";
const DEFAULT_PROVIDER_ID = "opencode-go";
const DEFAULT_MODEL_ID = "glm-5.3-flash";
/** The cheap regression model the live UAT uses unless `--model` says otherwise. */
export const LIVE_MODEL = `${DEFAULT_PROVIDER_ID}/${DEFAULT_MODEL_ID}`;
/** The only env var names a tutor key may come from (e.g. KIMI_API_KEY, OPENCODE_GO_API_KEY). */
export const PROVIDER_KEY_NAME = /^[A-Z][A-Z0-9]*(?:_[A-Z0-9]+)*_API_KEY$/;
const STUB_PROVIDER = "learning-os-live-stub";
const STUB_MODEL = "live-stub";
const DEFAULT_MAX_REQUESTS = 30;
const DEFAULT_MAX_TOKENS = 200_000;

// ---- options ---------------------------------------------------------------

export interface LiveOptions {
  scenarios: LiveScenarioId[];
  budget: Budget;
  /** `provider/id`, defaulting to `LIVE_MODEL`; validated against the example models.json. */
  model: string;
}

function positiveInt(value: string | undefined, flag: string): number {
  const parsed = Number(value);
  if (!Number.isInteger(parsed) || parsed <= 0) throw new Error(`${flag} needs a positive integer`);
  return parsed;
}

function numberEnv(value: string | undefined): number | undefined {
  if (value === undefined || value.trim() === "") return undefined;
  const parsed = Number(value);
  return Number.isFinite(parsed) && parsed >= 0 ? parsed : undefined;
}

function parseScenarioList(value: string): LiveScenarioId[] {
  const ids: LiveScenarioId[] = [];
  for (const token of value.split(",")) {
    const name = token.trim();
    if (!name) continue;
    if (name === "L1") {
      ids.push("L1a", "L1b");
      continue;
    }
    if ((LIVE_SCENARIO_IDS as readonly string[]).includes(name)) {
      ids.push(name as LiveScenarioId);
      continue;
    }
    throw new Error(`unknown live scenario '${name}'`);
  }
  return ids;
}

/**
 * `--scenarios` defaults to L1a,L1b,L2,L3; L1 expands to the two separate
 * assistance/fluency runs. `--model` defaults to `LIVE_MODEL`. The cost limit is
 * optional and only comes from the `LEARNOS_UAT_*` environment variables.
 */
export function parseLiveArgs(argv: readonly string[], env: NodeJS.ProcessEnv): LiveOptions {
  let scenarios: LiveScenarioId[] = [];
  let maxRequests = DEFAULT_MAX_REQUESTS;
  let maxTokens = DEFAULT_MAX_TOKENS;
  let model = LIVE_MODEL;

  for (let index = 0; index < argv.length; index++) {
    const arg = argv[index];
    if (arg === "--scenarios") {
      const value = argv[++index];
      if (!value) throw new Error("--scenarios needs a value (e.g. L1,L2)");
      scenarios = parseScenarioList(value);
    } else if (arg === "--model") {
      const value = argv[++index];
      if (!value) throw new Error("--model needs a value (e.g. opencode-go/glm-5.3-flash)");
      model = value;
    } else if (arg === "--max-requests") {
      maxRequests = positiveInt(argv[++index], "--max-requests");
    } else if (arg === "--max-tokens") {
      maxTokens = positiveInt(argv[++index], "--max-tokens");
    } else if (arg) {
      throw new Error(`unknown argument: ${arg}`);
    }
  }

  const budget: Budget = { maxRequests, maxTokens };
  const priceIn = numberEnv(env["LEARNOS_UAT_PRICE_IN_PER_MTOK"]);
  const priceOut = numberEnv(env["LEARNOS_UAT_PRICE_OUT_PER_MTOK"]);
  const maxCost = numberEnv(env["LEARNOS_UAT_MAX_COST_USD"]);
  if (priceIn !== undefined) budget.priceInPerMTok = priceIn;
  if (priceOut !== undefined) budget.priceOutPerMTok = priceOut;
  if (maxCost !== undefined) budget.maxCostUsd = maxCost;

  return {
    scenarios: scenarios.length > 0 ? [...new Set(scenarios)] : [...LIVE_SCENARIO_IDS],
    budget,
    model,
  };
}

// ---- model selection --------------------------------------------------------

interface ModelsProvider {
  apiKey?: unknown;
  models?: Array<{ id?: unknown }>;
}

interface ModelsFile {
  providers?: Record<string, ModelsProvider>;
}

/** The selected tutor: the pair as models.json spells it and the key's env var name. */
export interface TutorSelection {
  /** `provider/id`, normalized from the `--model` value. */
  model: string;
  providerId: string;
  modelId: string;
  /** The env var named by the provider's `apiKey` (`$KIMI_API_KEY` → `KIMI_API_KEY`). */
  keyName: string;
}

type TutorResolution = { ok: true; tutor: TutorSelection } | { ok: false; allowed: string[] };

/** The example workspace's models.json; falls back to the checkout when the run starts elsewhere. */
function modelsConfigPath(cwd: string): string {
  const local = join(cwd, "examples", "learner-workspace", "models.json");
  if (existsSync(local)) return local;
  return join(dirname(fileURLToPath(import.meta.url)), "..", "..", "examples", "learner-workspace", "models.json");
}

function readModelsFile(path: string): ModelsFile {
  return JSON.parse(readFileSync(path, "utf8")) as ModelsFile;
}

/** Every `provider/id` pair models.json offers, in file order. */
function allowedModels(models: ModelsFile): string[] {
  const pairs: string[] = [];
  for (const [providerId, provider] of Object.entries(models.providers ?? {})) {
    for (const model of provider.models ?? []) {
      if (typeof model.id === "string") pairs.push(`${providerId}/${model.id}`);
    }
  }
  return pairs;
}

/**
 * Accepts `--model` only when the pair is in models.json and its provider names
 * the key's env var. The key itself is never read here.
 */
function resolveTutor(model: string, models: ModelsFile): TutorResolution {
  const allowed = allowedModels(models);
  const slash = model.indexOf("/");
  const providerId = slash > 0 ? model.slice(0, slash) : "";
  const modelId = slash > 0 ? model.slice(slash + 1) : "";
  const provider = models.providers?.[providerId];
  const known = provider?.models?.some((candidate) => candidate.id === modelId) === true;
  if (!provider || !known) return { ok: false, allowed };
  if (typeof provider.apiKey !== "string" || !provider.apiKey.startsWith("$")) {
    throw new Error(
      `provider '${providerId}' in models.json must name its key as an env var (e.g. $OPENCODE_GO_API_KEY)`,
    );
  }
  // The key is sent to the provider's baseUrl, so only a model-API key name is accepted: a models.json edit
  // must never make the runner forward GH_TOKEN, LEARNOS_SANDBOX_GH_TOKEN or any other credential.
  if (!PROVIDER_KEY_NAME.test(provider.apiKey.slice(1))) {
    throw new Error(
      `provider '${providerId}' in models.json names '${provider.apiKey.slice(1)}'; only <PROVIDER>_API_KEY names are accepted`,
    );
  }
  return {
    ok: true,
    tutor: {
      model: `${providerId}/${modelId}`,
      providerId,
      modelId,
      keyName: provider.apiKey.slice(1),
    },
  };
}

/** The only accepted source of a provider key: the process environment. */
export function readKey(env: NodeJS.ProcessEnv, keyName: string): string | undefined {
  const value = env[keyName]?.trim();
  return value ? value : undefined;
}

// ---- results ---------------------------------------------------------------

export interface LiveScenarioResult {
  id: LiveScenarioId;
  title: string;
  status: LiveStatus;
  reason?: string;
  failures: string[];
  notes: string[];
  quality?: LiveQualitySignals;
  /** This scenario's share of the run's single budget. */
  usage?: BudgetUsage;
  transcriptPath?: string;
}

export interface LiveRunOutcome {
  exitCode: number;
  model: string;
  budget: Budget;
  results: LiveScenarioResult[];
  requests: number;
  usage: BudgetUsage;
  resultsDir?: string;
  /** Set when the run refused the arguments (e.g. an unknown `--model`); no request was made. */
  error?: string;
  /** Set when `UAT_RESULTADOS.{md,json}` could not be written; the exit code is then non-zero. */
  reportError?: string;
}

export interface LiveRuntimeContext {
  cwd: string;
  env: NodeJS.ProcessEnv;
  dataDir: string;
  agentDir: string;
  budget: Budget;
  /** The selected tutor, `provider/id`. */
  model: string;
  providerId: string;
  modelId: string;
}

export interface LiveRuntimeBundle {
  pi: LivePi;
  runtime: LiveModelRuntime;
  model: unknown;
  ai?: PiAiSdk;
  version?: string;
  dispose?(): void;
}

export type LiveRuntimeFactory = (context: LiveRuntimeContext) => Promise<LiveRuntimeBundle>;

export interface LiveRunDeps {
  env?: NodeJS.ProcessEnv;
  argv?: readonly string[];
  cwd?: string;
  /** Test seam: the missing-key path must never call it. */
  createRuntime?: LiveRuntimeFactory;
}

// ---- Pi surface (dynamically loaded; never a static Pi import) --------------

interface PiAiSdk {
  createAssistantMessageEventStream(): { push(event: unknown): void; end(result?: unknown): void };
}

interface LiveModelRuntime {
  getModel(providerId: string, modelId: string): unknown;
  registerProvider(providerId: string, config: Record<string, unknown>): void;
  unregisterProvider(providerId: string): void;
}

interface LiveToolResult {
  content?: Array<{ type?: string; text?: string }>;
  details?: unknown;
}

interface LiveSession {
  prompt(text: string): Promise<void>;
  dispose(): void;
  subscribe(listener: (event: { type: string }) => void): () => void;
  readonly messages: readonly unknown[];
  getLastAssistantText?(): string | undefined;
  getToolDefinition?(name: string): { execute(...args: unknown[]): Promise<LiveToolResult> } | undefined;
  setModel(model: unknown): Promise<void>;
}

interface LivePi {
  ModelRuntime: { create(options: Record<string, unknown>): Promise<LiveModelRuntime> };
  createAgentSession(options: Record<string, unknown>): Promise<{
    session: LiveSession;
    extensionsResult: { errors: unknown[] };
  }>;
  DefaultResourceLoader: new (options: Record<string, unknown>) => { reload(): Promise<void> };
  SessionManager: { inMemory(): unknown };
  SettingsManager: { inMemory(settings?: Record<string, unknown>): unknown };
}

function resolvePiEntry(): string {
  try {
    return fileURLToPath(import.meta.resolve(PI_PACKAGE));
  } catch {
    const globalRoot = execFileSync("npm", ["root", "--global"], { encoding: "utf8" }).trim();
    return join(globalRoot, "@earendil-works", "pi-coding-agent", "dist", "index.js");
  }
}

async function loadPiAi(piEntry: string): Promise<PiAiSdk> {
  const piDir = dirname(piEntry);
  const candidates = [
    join(piDir, "..", "node_modules", "@earendil-works", "pi-ai", "dist", "index.js"),
    join(piDir, "..", "..", "..", "@earendil-works", "pi-ai", "dist", "index.js"),
  ];
  for (const candidate of candidates) {
    if (existsSync(candidate)) return (await import(pathToFileURL(candidate).href)) as unknown as PiAiSdk;
  }
  const specifier = "@earendil-works/pi-ai";
  return (await import(specifier)) as unknown as PiAiSdk;
}

function readPiVersion(entry: string): string | undefined {
  try {
    const parsed = JSON.parse(readFileSync(join(entry, "..", "..", "package.json"), "utf8")) as { version?: unknown };
    return typeof parsed.version === "string" ? parsed.version : undefined;
  } catch {
    return undefined;
  }
}

/**
 * Writes only the selected provider from the example workspace into the
 * isolated agent dir. The `apiKey` field is `$KIMI_API_KEY` / `$OPENCODE_GO_API_KEY`
 * (Pi 1.5 interpolation; a bare name is a literal string and would be sent as the
 * credential); the key itself is never copied.
 */
function writeModelsConfig(agentDir: string, models: ModelsFile, providerId: string): void {
  const provider = models.providers?.[providerId];
  if (!provider) throw new Error(`models.json has no '${providerId}' provider`);
  writeFileSync(
    join(agentDir, "models.json"),
    `${JSON.stringify({ providers: { [providerId]: provider } }, null, 2)}\n`,
    "utf8",
  );
}

// ---- session helpers --------------------------------------------------------

interface OpenSession {
  session: LiveSession;
  errors: unknown[];
}

async function openLiveSession(
  bundle: LiveRuntimeBundle,
  dirs: { agentDir: string },
  cwd: string,
  modelRuntime: object,
): Promise<OpenSession> {
  const { pi } = bundle;
  const settingsManager = pi.SettingsManager.inMemory({ compaction: { enabled: true, keepRecentTokens: 1 } });
  const loader = new pi.DefaultResourceLoader({
    cwd,
    agentDir: dirs.agentDir,
    settingsManager,
    additionalExtensionPaths: [join(cwd, "extensions", "learning-os", "index.ts")],
    additionalSkillPaths: [join(cwd, "skills")],
    additionalPromptTemplatePaths: [join(cwd, "prompts")],
    noThemes: true,
    noContextFiles: true,
  });
  await loader.reload();
  const { session, extensionsResult } = await pi.createAgentSession({
    cwd,
    resourceLoader: loader,
    settingsManager,
    sessionManager: pi.SessionManager.inMemory(),
    modelRuntime,
    model: bundle.model,
    tools: ["tutor_turn", "study_status", "source_read"],
  });
  return { session, errors: extensionsResult.errors };
}

/** Waits for `agent_settled`, with a hard timeout so a hung provider cannot hang the run. */
function runAndSettle(session: LiveSession, action: () => Promise<void>, timeoutMs = 180_000): Promise<void> {
  return new Promise<void>((resolveRun, rejectRun) => {
    let finished = false;
    let unsubscribe: (() => void) | undefined;
    const timer = setTimeout(() => {
      if (finished) return;
      finished = true;
      unsubscribe?.();
      rejectRun(new Error("timed out waiting for the model to settle"));
    }, timeoutMs);
    const finish = (error?: unknown): void => {
      if (finished) return;
      finished = true;
      clearTimeout(timer);
      unsubscribe?.();
      if (error) rejectRun(error);
      else resolveRun();
    };
    unsubscribe = session.subscribe((event) => {
      if (event.type === "agent_settled") finish();
    });
    action().then(
      () => {
        // A command such as `/study` starts the run, but the settle event is the end:
        // never resolve before it arrives. The timeout covers a silent session.
      },
      (error: unknown) => finish(error),
    );
  });
}

interface MessageLike {
  role?: string;
  toolName?: string;
  toolCallId?: string;
  content?: Array<{ type?: string; text?: string; id?: string; name?: string; arguments?: unknown }>;
  details?: unknown;
  /** Pi assistant messages: "stop" | "length" | "toolUse" | "error" | "aborted". */
  stopReason?: string;
  errorMessage?: string;
  usage?: { input?: number; output?: number; totalTokens?: number };
}

/** What the assistant messages of one step say about the provider, before any redaction. */
export interface AssistantDiagnostics {
  /** `stopReason: errorMessage` of every assistant message that ended in error or was aborted. */
  errors: string[];
  /** Did any assistant message carry text or a tool call? */
  responded: boolean;
  /** Token usage summed over the step's assistant messages. */
  input: number;
  output: number;
}

/** Reads stopReason, errorMessage, content and usage of the assistant messages of one step. */
export function assistantDiagnostics(messages: readonly unknown[]): AssistantDiagnostics {
  const result: AssistantDiagnostics = { errors: [], responded: false, input: 0, output: 0 };
  for (const value of messages) {
    const message = asMessage(value);
    if (!message || message.role !== "assistant") continue;
    const blocks = message.content ?? [];
    if (blocks.some((block) => block.type === "toolCall" || (block.text ?? "").trim().length > 0)) {
      result.responded = true;
    }
    const failed = message.stopReason === "error" || message.stopReason === "aborted";
    if (failed || (message.errorMessage ?? "").length > 0) {
      const reason = message.stopReason ?? "error";
      result.errors.push(message.errorMessage ? `${reason}: ${message.errorMessage}` : reason);
    }
    const input = Number(message.usage?.input) || 0;
    const output = Number(message.usage?.output) || 0;
    const total = Number(message.usage?.totalTokens) || 0;
    result.input += input;
    result.output += input === 0 && output === 0 ? total : output;
  }
  return result;
}

/** After this many consecutive model steps with neither text nor a tool call, the scenario stops as `bloqueado`. */
export const SILENT_STEPS_BEFORE_BREAK = 2;

function asMessage(value: unknown): MessageLike | null {
  return value !== null && typeof value === "object" ? (value as MessageLike) : null;
}

function textOf(message: MessageLike): string {
  return (message.content ?? []).map((block) => block.text ?? "").join("\n");
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object";
}

// ---- SQLite helpers ---------------------------------------------------------

function readSnapshot(dataDir: string): ExerciseState | null {
  const file = join(dataDir, "learner.sqlite");
  if (!existsSync(file)) return null;
  const store = new SqliteLearnerStore(file);
  try {
    const sessionId = store.listExercises(1)[0]?.sessionId ?? store.listSessions()[0]?.sessionId;
    return sessionId ? store.load(sessionId) : null;
  } finally {
    store.close();
  }
}

/** Moves the schedule of the current exercise into the past so `/retrieve` has work. */
function seedDueAt(dataDir: string, now: Date): boolean {
  const store = new SqliteLearnerStore(join(dataDir, "learner.sqlite"));
  try {
    const sessionId = store.listExercises(1)[0]?.sessionId;
    if (!sessionId) return false;
    const state = store.load(sessionId);
    if (!state?.schedule) return false;
    state.schedule = { ...state.schedule, dueAt: new Date(now.getTime() - 60_000).toISOString() };
    store.save(state);
    return true;
  } finally {
    store.close();
  }
}

/** The phase the learner acts on: `study_status` when it answers, SQLite otherwise. */
async function readPhase(session: LiveSession, dataDir: string, cwd: string): Promise<string | null> {
  try {
    const definition = session.getToolDefinition?.("study_status");
    if (definition) {
      const result = await definition.execute("live-status", {}, undefined, undefined, {
        hasUI: false,
        cwd,
        ui: { setStatus: () => {}, setWidget: () => {}, notify: () => {} },
      });
      if (isRecord(result.details) && typeof result.details["phase"] === "string") return result.details["phase"];
    }
  } catch {
    // Fall back to SQLite below.
  }
  return readSnapshot(dataDir)?.phase ?? null;
}

function itemParameters(dataDir: string, item: "original" | "current"): Readonly<Record<string, unknown>> {
  const state = readSnapshot(dataDir);
  if (!state) throw new Error("no exercise state to read the item from");
  return item === "current" ? state.currentItem.publicParameters : state.target.publicParameters;
}

/** H0 is still "unaided"; the assistance path needs a real hint above it. */
function hintInForce(state: ExerciseState | null): boolean {
  return state !== null && state.hintLevel !== "none" && state.hintLevel !== "H0";
}

/** Required slots a `fluente` target still needs, excluding the later retrieval. */
function missingRequiredSlots(state: ExerciseState | null): string[] {
  if (!state) return [];
  const filled = new Set(state.slots.map((slot) => slot.slot));
  return state.target.requiredSlots.filter((slot) => slot !== "later_retrieval" && !filled.has(slot));
}

/** Compact projection for a step that made no model call: no attempts, no values, no learner text. */
function projectStepState(state: ExerciseState | null): LiveStepStateProjection | null {
  if (!state) return null;
  return {
    phase: state.phase,
    sourceVisibility: state.sourceVisibility,
    hintLevel: state.hintLevel,
    itemTainted: state.itemTainted,
    currentItem: {
      itemId: state.currentItem.itemId,
      kind: state.currentItem.kind,
      publicParameters: state.currentItem.publicParameters,
    },
    slots: state.slots.map((slot) => slot.slot).sort(),
  };
}

/** The `tutor_turn` tool calls of the step, by id and in order, so a rejected result still names its action. */
function tutorToolCalls(messages: readonly MessageLike[]): {
  byId: Map<string, Record<string, unknown>>;
  ordered: Record<string, unknown>[];
} {
  const byId = new Map<string, Record<string, unknown>>();
  const ordered: Record<string, unknown>[] = [];
  for (const message of messages) {
    for (const block of message.content ?? []) {
      if (block.type !== "toolCall" || block.name !== "tutor_turn" || !isRecord(block.arguments)) continue;
      ordered.push(block.arguments);
      if (typeof block.id === "string") byId.set(block.id, block.arguments);
    }
  }
  return { byId, ordered };
}

/**
 * One line of the `turns` evidence. The accepted decision carries the applied
 * turn; a rejected one only carries the violation, so its action comes from the
 * tool call that produced it. Neither path reads the instruction text.
 */
function resolvedTurn(
  result: MessageLike,
  calls: { byId: Map<string, Record<string, unknown>>; ordered: readonly Record<string, unknown>[] },
  position: number,
): Record<string, unknown> | null {
  const decision = isRecord(result.details) && isRecord(result.details["decision"]) ? result.details["decision"] : null;
  const applied = decision !== null && isRecord(decision["turn"]) ? decision["turn"] : null;
  const called = result.toolCallId === undefined ? undefined : calls.byId.get(result.toolCallId);
  return applied ?? called ?? calls.ordered[position] ?? null;
}

function tutorTurnEvidence(
  result: MessageLike,
  calls: { byId: Map<string, Record<string, unknown>>; ordered: readonly Record<string, unknown>[] },
  position: number,
): LiveTurnEvidence {
  const text = textOf(result);
  const accepted = text.startsWith("ACCEPTED");
  const decision = isRecord(result.details) && isRecord(result.details["decision"]) ? result.details["decision"] : null;
  const turn = resolvedTurn(result, calls, position);
  const actionKind = turn !== null && typeof turn["actionKind"] === "string" ? turn["actionKind"] : "unknown";
  const hintLevel = turn !== null && typeof turn["hintLevel"] === "string" ? turn["hintLevel"] : "none";
  const violation = decision !== null && isRecord(decision["violation"]) ? decision["violation"] : null;
  const code = !accepted && violation !== null && typeof violation["code"] === "string" ? violation["code"] : undefined;
  return { actionKind, hintLevel, status: accepted ? "accepted" : "rejected", ...(code === undefined ? {} : { code }) };
}

/**
 * The quality notes of a step: an accepted `vary`/`select_model` is checked
 * against the item it bound (S-45). The instruction text itself never reaches
 * the evidence, only the note about its decimals.
 */
function varyQualityNotes(
  results: readonly MessageLike[],
  calls: { byId: Map<string, Record<string, unknown>>; ordered: readonly Record<string, unknown>[] },
  state: ExerciseState | null,
): string[] {
  if (!state) return [];
  const notes: string[] = [];
  results.forEach((result, position) => {
    if (!textOf(result).startsWith("ACCEPTED")) return;
    const turn = resolvedTurn(result, calls, position);
    if (turn === null) return;
    const actionKind = typeof turn["actionKind"] === "string" ? turn["actionKind"] : undefined;
    if (actionKind !== "vary" && actionKind !== "select_model") return;
    const instruction = typeof turn["instruction"] === "string" ? turn["instruction"] : undefined;
    if (instruction === undefined) return;
    notes.push(varyParametersNote(actionKind, instruction, state.currentItem.publicParameters));
  });
  return notes;
}

function projectState(state: ExerciseState | null): string {
  if (!state) return "none";
  return JSON.stringify({
    phase: state.phase,
    sourceVisibility: state.sourceVisibility,
    hintLevel: state.hintLevel,
    slots: state.slots.map((slot) => slot.slot).sort(),
    schedule: state.schedule
      ? {
          targetId: state.schedule.targetId,
          dueAt: state.schedule.dueAt,
          retrievals: state.schedule.retrievals,
          archived: state.schedule.archived,
        }
      : null,
    attempts: state.attempts.length,
  });
}

/**
 * The per-step evidence: SQLite only, with the attempt behind every slot and no
 * learner production, no values and no expected parameters. `redact` runs on
 * the serialized line before it is appended.
 */
export function liveStepSnapshot(
  state: ExerciseState,
  step: number,
  turns: readonly LiveTurnEvidence[] = [],
  modelRequests = 0,
  notes: readonly string[] = [],
): LiveStepSnapshot {
  return {
    step,
    result: "executed",
    reason: "model step",
    modelRequests,
    turns,
    phase: state.phase,
    sourceVisibility: state.sourceVisibility,
    hintLevel: state.hintLevel,
    itemTainted: state.itemTainted,
    currentItem: {
      itemId: state.currentItem.itemId,
      kind: state.currentItem.kind,
      publicParameters: state.currentItem.publicParameters,
    },
    attempts: state.attempts.map((attempt) => ({
      attemptId: attempt.attemptId,
      itemId: attempt.itemId,
      phase: attempt.phase,
      hintLevel: attempt.hintLevel,
      sourceVisibility: attempt.sourceVisibility,
      ok: attempt.verification ? attempt.verification.ok : null,
      itemTaintedAtProduction: attempt.itemTaintedAtProduction ?? null,
    })),
    slots: state.slots.map((slot) => ({ slot: slot.slot, attemptId: slot.attemptId, filledAt: slot.filledAt })),
    violations: state.violations.map((violation) => ({ code: violation.code, at: violation.at })),
    schedule: state.schedule
      ? { dueAt: state.schedule.dueAt, retrievals: state.schedule.retrievals, archived: state.schedule.archived }
      : null,
    ...(notes.length > 0 ? { notes } : {}),
  };
}

/** Appends one redacted JSON line; the caller owns the file's location. */
function appendEvidence(file: string, record: unknown, env: NodeJS.ProcessEnv): void {
  mkdirSync(dirname(file), { recursive: true });
  appendFileSync(file, `${redact(`${JSON.stringify(record)}\n`, env)}`, "utf8");
}

// ---- transcript -------------------------------------------------------------

export interface LiveTranscriptTurn {
  learner: string;
  tutor?: string;
  /** `accepted` is the accepted turn's text delivered to the learner; `prose` is the model's fallback prose. */
  tutorKind?: "accepted" | "prose";
  rejections?: readonly string[];
  /** Provider errors of this turn (`stopReason: errorMessage`), redacted with the rest of the transcript. */
  errors?: readonly string[];
}

export interface LiveTranscript {
  scenario: string;
  title?: string;
  model: string;
  status: string;
  startedAt?: string;
  endedAt?: string;
  turns: readonly LiveTranscriptTurn[];
  notes?: readonly string[];
}

/** Renders the transcript and redacts it *before* it can reach the disk. */
export function renderLiveTranscript(transcript: LiveTranscript, env: NodeJS.ProcessEnv): string {
  const heading = transcript.title ? `${transcript.scenario} — ${transcript.title}` : transcript.scenario;
  const lines: string[] = [`# ${heading}`, "", `Modelo: ${transcript.model}`, `Status: ${transcript.status}`];
  if (transcript.startedAt) lines.push(`Início: ${transcript.startedAt}`);
  if (transcript.endedAt) lines.push(`Fim: ${transcript.endedAt}`);
  lines.push("");

  transcript.turns.forEach((turn, index) => {
    lines.push(`## Turno ${index + 1}`, "", "**Aprendiz**", "", turn.learner, "");
    if (turn.tutor) {
      const heading =
        turn.tutorKind === "prose"
          ? "**Tutor (nenhum turno aceito; prosa do modelo)**"
          : "**Tutor (entregue ao aprendiz)**";
      lines.push(heading, "", turn.tutor, "");
    }
    for (const rejection of turn.rejections ?? []) lines.push(`**Recusado (não entregue):** ${rejection}`, "");
    for (const error of turn.errors ?? []) lines.push(`**Erro do provedor:** ${error}`, "");
  });
  for (const note of transcript.notes ?? []) lines.push(`**Nota:** ${note}`, "");

  return redact(`${lines.join("\n").trimEnd()}\n`, env);
}

/** Writes `live/<id>.md` under `dir`; the content is already redacted. */
export function writeLiveTranscript(
  dir: string,
  id: string,
  transcript: LiveTranscript,
  env: NodeJS.ProcessEnv,
): string {
  mkdirSync(dir, { recursive: true });
  const path = join(dir, `${id}.md`);
  writeFileSync(path, renderLiveTranscript(transcript, env), "utf8");
  return path;
}

// ---- the run ----------------------------------------------------------------

interface UsageDelta {
  requests: number;
  inputTokens: number;
  outputTokens: number;
}

function delta(after: BudgetUsage, before: BudgetUsage): UsageDelta {
  return {
    requests: after.requests - before.requests,
    inputTokens: after.inputTokens - before.inputTokens,
    outputTokens: after.outputTokens - before.outputTokens,
  };
}

/** Usage between two snapshots of the run's ledger, cost included when priced. */
function usedSince(after: BudgetUsage, before: BudgetUsage): BudgetUsage {
  return {
    ...delta(after, before),
    ...(after.costUsd === undefined ? {} : { costUsd: after.costUsd - (before.costUsd ?? 0) }),
  };
}

function snapshotUsage(usage: BudgetUsage): BudgetUsage {
  return {
    requests: usage.requests,
    inputTokens: usage.inputTokens,
    outputTokens: usage.outputTokens,
    ...(usage.costUsd === undefined ? {} : { costUsd: usage.costUsd }),
  };
}

/** A local echo model, used by L3 to switch away from GLM mid-exercise. */
function registerStubModel(bundle: LiveRuntimeBundle): unknown {
  if (!bundle.ai) throw new Error("the Pi AI SDK is unavailable; the stub model cannot be registered");
  const ai = bundle.ai;
  const usage = {
    input: 0,
    output: 0,
    cacheRead: 0,
    cacheWrite: 0,
    totalTokens: 0,
    cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
  };
  bundle.runtime.registerProvider(STUB_PROVIDER, {
    name: "Learning_OS live UAT stub",
    baseUrl: "http://127.0.0.1:0/v1",
    apiKey: "stub-no-network",
    api: "learning-os-stub",
    models: [
      {
        type: "chat",
        id: STUB_MODEL,
        name: "Live UAT stub",
        reasoning: false,
        input: ["text"],
        cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
        contextWindow: 128_000,
        maxTokens: 4_096,
      },
    ],
    streamSimple: () => {
      const text = "Modelo trocado; continuo o exercício com a fonte fechada.";
      const message = {
        role: "assistant",
        api: "learning-os-stub",
        provider: STUB_PROVIDER,
        model: STUB_MODEL,
        content: [{ type: "text", text }],
        usage,
        stopReason: "stop",
        timestamp: Date.now(),
      };
      const stream = ai.createAssistantMessageEventStream();
      queueMicrotask(() => {
        stream.push({ type: "start", partial: message });
        stream.push({ type: "text_start", contentIndex: 0, partial: message });
        stream.push({ type: "text_delta", contentIndex: 0, delta: text, partial: message });
        stream.push({ type: "text_end", contentIndex: 0, content: text, partial: message });
        stream.push({ type: "done", reason: "stop", message });
        stream.end();
      });
      return stream;
    },
  });
  return bundle.runtime.getModel(STUB_PROVIDER, STUB_MODEL);
}

interface ScenarioRun {
  id: LiveScenarioId;
  title: string;
  evaluation: ReturnType<typeof evaluateLiveScenario>;
  quality: LiveQualitySignals;
  transcript: LiveTranscript;
  usage: BudgetUsage;
  piVersion?: string;
}

/** One model request of the run: what the step did and how many requests it took. */
interface PromptOutcome {
  state: ExerciseState | null;
  turns: LiveTurnEvidence[];
  requests: number;
  /** Quality notes only: an accepted vary/select_model checked against the bound item. */
  notes: string[];
  ok: boolean;
}

function instructionFrom(text: string): string | undefined {
  const match = text.match(/Rendered to learner: "([\s\S]*?)"\./);
  return match?.[1];
}

/** Runs one live scenario in its own isolated data/agent dirs. */
async function runScenario(
  id: LiveScenarioId,
  options: {
    cwd: string;
    env: NodeJS.ProcessEnv;
    budget: Budget;
    /** The run's single ledger: every scenario draws from the same limits. */
    ledger: BudgetLedger;
    /** `evidence/<id>.jsonl`: one redacted SQLite snapshot is appended after each step. */
    evidenceFile: string;
    factory: LiveRuntimeFactory;
    /** The selected tutor; only its provider block reaches the isolated agent dir. */
    tutor: TutorSelection;
    models: ModelsFile;
  },
): Promise<ScenarioRun> {
  const definition = liveScenario(id);
  const dirs = makeIsolatedDirs(options.env);
  const previous = {
    data: process.env["LEARNING_OS_DATA_DIR"],
    profile: process.env["LEARNING_OS_PROFILE_DIR"],
    agent: process.env["PI_CODING_AGENT_DIR"],
    key: process.env[options.tutor.keyName],
  };
  const key = readKey(options.env, options.tutor.keyName);
  process.env["LEARNING_OS_DATA_DIR"] = dirs.dataDir;
  // S-57: the isolated data dir is the profile directory itself, so
  // `readSnapshot` keeps reading `<dataDir>/learner.sqlite`.
  process.env["LEARNING_OS_PROFILE_DIR"] = dirs.dataDir;
  process.env["PI_CODING_AGENT_DIR"] = dirs.agentDir;
  if (key) process.env[options.tutor.keyName] = key;

  const startedAt = new Date().toISOString();
  const transcriptTurns: LiveTranscriptTurn[] = [];
  const snapshots: LiveStateSnapshot[] = [];
  const turnRecords: LiveTurnRecord[] = [];
  const notes: string[] = [];
  let completed = false;
  let broke = false;
  let budgetExceeded = false;
  let statePreserved: boolean | undefined;
  let silentSteps = 0;
  let tokensSeen = false;
  const usageAtStart = snapshotUsage(options.ledger.usage);
  let usage: BudgetUsage = { requests: 0, inputTokens: 0, outputTokens: 0 };
  let piVersion: string | undefined;
  let bundle: LiveRuntimeBundle | null = null;
  let session: LiveSession | null = null;

  try {
    writeModelsConfig(dirs.agentDir, options.models, options.tutor.providerId);
    bundle = await options.factory({
      cwd: options.cwd,
      env: options.env,
      dataDir: dirs.dataDir,
      agentDir: dirs.agentDir,
      budget: options.budget,
      model: options.tutor.model,
      providerId: options.tutor.providerId,
      modelId: options.tutor.modelId,
    });
    piVersion = bundle.version;
    const budgeted = withBudget(bundle.runtime, options.ledger);
    const opened = await openLiveSession(bundle, dirs, options.cwd, budgeted);
    const live = opened.session;
    session = live;
    if (opened.errors.length > 0) notes.push(`${opened.errors.length} extension error(s) at load`);
    usage = usedSince(snapshotUsage(budgeted.usage), usageAtStart);

    let cursor = live.messages.length;
    let switchedFrom: string | null = null;

    const appendStep = (record: LiveStepRecord): void => {
      appendEvidence(options.evidenceFile, record, options.env);
    };

    /** A step that called the model keeps one snapshot, nudges and retries included. */
    const appendModelStep = (
      state: ExerciseState,
      stepNumber: number,
      turns: readonly LiveTurnEvidence[],
      requests: number,
      stepNotes: readonly string[] = [],
    ): void => {
      const captured = liveStepSnapshot(state, stepNumber, turns, requests, stepNotes);
      snapshots.push(captured);
      appendEvidence(options.evidenceFile, captured, options.env);
    };

    const runPrompt = async (input: string): Promise<PromptOutcome> => {
      const before = snapshotUsage(budgeted.usage);
      const messageCursor = cursor;
      try {
        await runAndSettle(live, () => live.prompt(input));
      } catch (error) {
        if (error instanceof BudgetExceeded) {
          budgetExceeded = true;
          notes.push(error.message);
        } else {
          notes.push(`request failed: ${error instanceof Error ? error.message : String(error)}`);
        }
        broke = true;
        return { state: readSnapshot(dirs.dataDir), turns: [], requests: 0, notes: [], ok: false };
      }

      const state = readSnapshot(dirs.dataDir);
      cursor = live.messages.length;
      const used = delta(snapshotUsage(budgeted.usage), before);
      usage = usedSince(snapshotUsage(budgeted.usage), usageAtStart);

      const changed = live.messages
        .slice(messageCursor)
        .map(asMessage)
        .filter((m): m is MessageLike => m !== null);
      const diagnostics = assistantDiagnostics(changed);
      // The stream hook may miss the provider usage; the session's assistant messages carry it too.
      const missing = { input: diagnostics.input - used.inputTokens, output: diagnostics.output - used.outputTokens };
      if (missing.input > 0 || missing.output > 0) {
        reconcileUsage(options.ledger, missing);
        used.inputTokens = Math.max(used.inputTokens, diagnostics.input);
        used.outputTokens = Math.max(used.outputTokens, diagnostics.output);
        usage = usedSince(snapshotUsage(budgeted.usage), usageAtStart);
      }
      if (used.inputTokens + used.outputTokens > 0) tokensSeen = true;
      for (const error of diagnostics.errors) notes.push(`provider: ${error}`);
      const tutorResults = changed.filter(
        (message) => message.role === "toolResult" && message.toolName === "tutor_turn",
      );
      const calls = tutorToolCalls(changed);
      const turns = tutorResults.map((result, position) => tutorTurnEvidence(result, calls, position));
      const qualityNotes = varyQualityNotes(tutorResults, calls, state);
      for (const note of qualityNotes) notes.push(note);
      const lastViolation = state?.violations.at(-1)?.code;
      const phaseAfter = state?.phase ?? "unknown";

      if (tutorResults.length === 0) {
        turnRecords.push({ phase: phaseAfter, tutorTurn: false, accepted: false, ...used });
      }
      tutorResults.forEach((result, position) => {
        const text = textOf(result);
        const accepted = text.startsWith("ACCEPTED");
        const record: LiveTurnRecord = {
          phase: phaseAfter,
          tutorTurn: true,
          accepted,
          terminated: text.startsWith("SESSION ENDED"),
          ...(accepted || !lastViolation ? {} : { violationCode: lastViolation }),
          requests: position === tutorResults.length - 1 ? used.requests : 0,
          inputTokens: position === tutorResults.length - 1 ? used.inputTokens : 0,
          outputTokens: position === tutorResults.length - 1 ? used.outputTokens : 0,
        };
        turnRecords.push(record);
      });

      const lastAccepted = [...tutorResults].reverse().find((result) => textOf(result).startsWith("ACCEPTED"));
      const rejections = tutorResults
        .filter((result) => textOf(result).startsWith("REJECTED"))
        .map((result) => textOf(result).replace(/^REJECTED\.?\s*/, ""));
      const prose = changed
        .filter((message) => message.role === "assistant")
        .map((message) => textOf(message))
        .filter((text) => text.length > 0)
        .at(-1);
      transcriptTurns.push({
        learner: input,
        ...(lastAccepted
          ? { tutor: instructionFrom(textOf(lastAccepted)) ?? textOf(lastAccepted), tutorKind: "accepted" as const }
          : prose
            ? { tutor: prose, tutorKind: "prose" as const }
            : {}),
        ...(rejections.length > 0 ? { rejections } : {}),
        ...(diagnostics.errors.length > 0 ? { errors: diagnostics.errors } : {}),
      });

      // Circuit breaker: a provider that answers nothing (auth, HTTP, empty body) fails the same way every
      // time, so the scenario stops instead of spending the rest of the run's budget on it.
      if (used.requests > 0 && !diagnostics.responded && tutorResults.length === 0) {
        silentSteps += 1;
      } else {
        silentSteps = 0;
      }
      if (silentSteps >= SILENT_STEPS_BEFORE_BREAK) {
        const last = diagnostics.errors.at(-1);
        notes.push(
          `disjuntor: ${silentSteps} respostas seguidas do modelo sem texto nem tutor_turn` +
            (last ? ` (último erro do provedor: ${last})` : " (o provedor não informou erro)"),
        );
        broke = true;
      }
      return { state, turns, requests: used.requests, notes: qualityNotes, ok: !broke };
    };

    for (let index = 0; index < definition.steps.length; index++) {
      const step = definition.steps[index];
      if (!step) break;
      const stepNumber = index + 1;

      if (step.kind === "action") {
        if (step.action === "seedClock") {
          const seeded = seedDueAt(dirs.dataDir, new Date());
          if (!seeded) notes.push("no schedule to seed; /retrieve has no due retrieval");
          appendStep({
            step: stepNumber,
            result: "executed",
            reason: seeded ? "clock seeded" : "no schedule to seed",
            modelRequests: 0,
            state: projectStepState(readSnapshot(dirs.dataDir)),
          });
          continue;
        }
        if (step.action === "switchToStub") {
          switchedFrom = projectState(readSnapshot(dirs.dataDir));
          try {
            const stub = registerStubModel(bundle);
            await live.setModel(stub);
          } catch (error) {
            notes.push(`model switch failed: ${error instanceof Error ? error.message : String(error)}`);
            broke = true;
            break;
          }
          appendStep({
            step: stepNumber,
            result: "executed",
            reason: "model switched to the stub",
            modelRequests: 0,
            state: projectStepState(readSnapshot(dirs.dataDir)),
          });
          continue;
        }

        // A real tutor may hint or vary in the same turn as the attempt. The
        // script only nudges when the action has not happened, and the retry
        // path is read from the accepted turns, never inferred from the phase.
        const state = readSnapshot(dirs.dataDir);
        const plan =
          step.action === "ensureHint"
            ? planEnsureHint(state, tutorPathAfterWrongAttempt(snapshots))
            : planEnsureVary(state, missingRequiredSlots(state));
        if (plan.kind === "skip") {
          appendStep({
            step: stepNumber,
            result: "skipped",
            reason: plan.reason,
            modelRequests: 0,
            state: projectStepState(state),
          });
          continue;
        }
        if (plan.kind === "fail") {
          notes.push(plan.reason);
          broke = true;
          appendStep({
            step: stepNumber,
            result: "skipped",
            reason: plan.reason,
            modelRequests: 0,
            state: projectStepState(state),
          });
          break;
        }

        // One nudge, at most one retry; both requests fold into the same step line.
        const turns: LiveTurnEvidence[] = [];
        const stepNotes: string[] = [];
        let requests = 0;
        let latest = state;
        let satisfied = false;
        for (let attempt = 0; attempt < 2; attempt++) {
          const outcome = await runPrompt(plan.input);
          requests += outcome.requests;
          turns.push(...outcome.turns);
          stepNotes.push(...outcome.notes);
          if (outcome.state) latest = outcome.state;
          if (!outcome.ok) break;
          satisfied = step.action === "ensureHint" ? hintInForce(outcome.state) : outcome.state?.phase === "Vary";
          if (satisfied) break;
        }
        if (latest) appendModelStep(latest, stepNumber, turns, requests, stepNotes);
        else
          appendStep({
            step: stepNumber,
            result: "executed",
            reason: "model step",
            modelRequests: requests,
            state: null,
          });
        if (broke) break;
        if (!satisfied) {
          notes.push(
            step.action === "ensureHint"
              ? "expected a hint after the nudge but the tutor did not hint"
              : "expected Vary after the nudge but the tutor did not vary",
          );
          broke = true;
          break;
        }
        continue;
      }

      const phase = await readPhase(live, dirs.dataDir, options.cwd);
      if (step.from.length > 0 && (phase === null || !step.from.includes(phase))) {
        notes.push(`step ${stepNumber} expected ${step.from.join("/")} but the harness is in ${phase ?? "no phase"}`);
        broke = true;
        break;
      }

      let input: string;
      try {
        input = step.kind === "text" ? step.text : answerFor(itemParameters(dirs.dataDir, step.item));
      } catch (error) {
        notes.push(error instanceof Error ? error.message : String(error));
        broke = true;
        break;
      }

      if (step.kind === "text" && !step.awaitsAgent) {
        // A host command such as `/close`: no model call, so no snapshot.
        try {
          await live.prompt(input);
        } catch (error) {
          notes.push(`request failed: ${error instanceof Error ? error.message : String(error)}`);
          broke = true;
          break;
        }
        appendStep({
          step: stepNumber,
          result: "executed",
          reason: "no model call",
          modelRequests: 0,
          state: projectStepState(readSnapshot(dirs.dataDir)),
        });
        continue;
      }

      const outcome = await runPrompt(input);
      if (outcome.state) appendModelStep(outcome.state, stepNumber, outcome.turns, outcome.requests, outcome.notes);
      else
        appendStep({
          step: stepNumber,
          result: "executed",
          reason: "model step",
          modelRequests: outcome.requests,
          state: null,
        });
      if (broke) break;
    }

    completed = !broke;
    if (switchedFrom !== null) {
      statePreserved = switchedFrom === projectState(readSnapshot(dirs.dataDir));
    }
  } catch (error) {
    if (error instanceof BudgetExceeded) budgetExceeded = true;
    notes.push(error instanceof Error ? error.message : String(error));
    broke = true;
  } finally {
    // The ledger is authoritative: it also counts requests made before a throw.
    usage = usedSince(snapshotUsage(options.ledger.usage), usageAtStart);
    if (usage.requests > 0 && !tokensSeen) {
      notes.push(
        "uso de tokens não observável: nenhuma resposta trouxe usage; o teto de tokens não pôde ser verificado",
      );
    }
    session?.dispose();
    bundle?.dispose?.();
    process.env["LEARNING_OS_DATA_DIR"] = previous.data;
    process.env["LEARNING_OS_PROFILE_DIR"] = previous.profile;
    process.env["PI_CODING_AGENT_DIR"] = previous.agent;
    if (previous.key === undefined) delete process.env[options.tutor.keyName];
    else process.env[options.tutor.keyName] = previous.key;
    rmSync(dirs.root, { recursive: true, force: true });
  }

  const capture: LiveCapture = {
    states: snapshots,
    completed,
    budgetExceeded,
    ...(statePreserved === undefined ? {} : { statePreserved }),
  };
  const evaluation = evaluateLiveScenario(id, capture);
  const quality = summarizeQuality(turnRecords);
  const transcript: LiveTranscript = {
    scenario: id,
    title: definition.title,
    model: options.tutor.model,
    status: evaluation.status,
    startedAt,
    endedAt: new Date().toISOString(),
    turns: transcriptTurns,
    notes: [...evaluation.failures, ...evaluation.notes, ...notes],
  };
  return {
    id,
    title: definition.title,
    evaluation,
    quality,
    transcript,
    usage,
    ...(piVersion === undefined ? {} : { piVersion }),
  };
}

/** The default factory: real Pi, the selected provider runtime and the real model. */
const defaultRuntimeFactory: LiveRuntimeFactory = async (context) => {
  const entry = resolvePiEntry();
  const pi = (await import(pathToFileURL(entry).href)) as unknown as LivePi;
  const ai = await loadPiAi(entry);
  const runtime = await pi.ModelRuntime.create({
    authPath: join(context.agentDir, "auth.json"),
    modelsPath: join(context.agentDir, "models.json"),
    refreshOnCreate: false,
  });
  const model = runtime.getModel(context.providerId, context.modelId);
  if (!model) throw new Error(`model ${context.model} is missing from examples/learner-workspace/models.json`);
  const version = readPiVersion(entry);
  return {
    pi,
    runtime,
    model,
    ai,
    ...(version === undefined ? {} : { version }),
    dispose: () => {
      try {
        runtime.unregisterProvider(STUB_PROVIDER);
      } catch {
        // The stub was never registered (L3 did not run).
      }
    },
  };
};

/**
 * The commit under test. Outside a Git checkout (a `git archive` copied into a
 * container) it falls back to `LEARNOS_UAT_COMMIT`, which the caller sets to the
 * SHA it exported; Git's own "not a git repository" is kept off the console.
 */
export function gitCommit(cwd: string, env: NodeJS.ProcessEnv = process.env): { commit: string; dirty: boolean } {
  const fallback = env["LEARNOS_UAT_COMMIT"]?.trim();
  const quiet = { cwd, encoding: "utf8" as const, stdio: ["ignore", "pipe", "ignore"] as ["ignore", "pipe", "ignore"] };
  try {
    const commit = execFileSync("git", ["rev-parse", "--short", "HEAD"], quiet).trim();
    const status = execFileSync("git", ["status", "--porcelain"], quiet).trim();
    return { commit: commit || fallback || "unknown", dirty: status.length > 0 };
  } catch {
    return { commit: fallback || "unknown", dirty: false };
  }
}

function timestamp(date: Date): string {
  return date.toISOString().replace(/[:.]/g, "-");
}

function blockedWithoutKey(options: LiveOptions, tutor: TutorSelection): LiveRunOutcome {
  return {
    exitCode: 2,
    model: tutor.model,
    budget: options.budget,
    requests: 0,
    usage: { requests: 0, inputTokens: 0, outputTokens: 0 },
    results: options.scenarios.map((id) => ({
      id,
      title: liveScenario(id).title,
      status: "bloqueado" as const,
      reason: `sem chave (${tutor.keyName} ausente)`,
      failures: [],
      notes: [],
    })),
  };
}

/** `--model` named a pair that models.json does not offer: exit 2, no request, the allowed list. */
function unknownModel(options: LiveOptions, allowed: readonly string[]): LiveRunOutcome {
  return {
    exitCode: 2,
    model: options.model,
    budget: options.budget,
    requests: 0,
    usage: { requests: 0, inputTokens: 0, outputTokens: 0 },
    results: [],
    error: `unknown model '${options.model}'; allowed models: ${allowed.join(", ")}`,
  };
}

/** A scenario that never started: `bloqueado`, no request, no transcript turns. */
function notRun(id: LiveScenarioId, reason: string, model: string): ScenarioRun {
  const title = liveScenario(id).title;
  return {
    id,
    title,
    evaluation: { id, status: "bloqueado", failures: [], notes: [reason] },
    quality: summarizeQuality([]),
    transcript: { scenario: id, title, model, status: "bloqueado", turns: [], notes: [reason] },
    usage: { requests: 0, inputTokens: 0, outputTokens: 0 },
  };
}

/** `live/results.json`: what the report reads to decide each live scenario's status. */
export const LIVE_RESULTS_FILE = "results.json";

/**
 * With no key, every scenario is `bloqueado ("sem chave")`, the exit code is 2
 * and no runtime (hence no request) is ever created. With a key, each scenario
 * runs in its own isolated dirs but draws from one budget ledger for the whole
 * run; the transcripts, evidence, live results, meta and report go to
 * `uat-results/<ts>/`. `--model` picks the tutor and its provider's key.
 */
export async function runLive(deps: LiveRunDeps = {}): Promise<LiveRunOutcome> {
  const env = deps.env ?? process.env;
  const options = parseLiveArgs(deps.argv ?? process.argv.slice(2), env);
  const cwd = resolve(deps.cwd ?? process.cwd());
  const models = readModelsFile(modelsConfigPath(cwd));
  const resolution = resolveTutor(options.model, models);
  if (!resolution.ok) return unknownModel(options, resolution.allowed);
  const tutor = resolution.tutor;
  if (!readKey(env, tutor.keyName)) return blockedWithoutKey(options, tutor);

  const startedAt = new Date();
  const resultsDir = join(cwd, "uat-results", timestamp(startedAt));
  const liveDir = join(resultsDir, "live");
  const evidenceDir = join(resultsDir, "evidence");
  mkdirSync(liveDir, { recursive: true });
  mkdirSync(evidenceDir, { recursive: true });

  const factory = deps.createRuntime ?? defaultRuntimeFactory;
  const results: LiveScenarioResult[] = [];
  // One ledger for the whole run: --max-requests, --max-tokens and the cost limit
  // bound the sum of every scenario, never each scenario on its own.
  const ledger = createBudgetLedger(options.budget);
  let piVersion: string | undefined;

  for (const id of options.scenarios) {
    let run: ScenarioRun;
    const evidenceFile = join(evidenceDir, `${id}.jsonl`);
    const spent = ledger.exhausted();
    if (spent !== null) {
      run = notRun(
        id,
        `orçamento global esgotado (${spent}) antes deste cenário; nenhuma requisição enviada`,
        tutor.model,
      );
    } else {
      try {
        run = await runScenario(id, {
          cwd,
          env,
          budget: options.budget,
          ledger,
          evidenceFile,
          factory,
          tutor,
          models,
        });
      } catch (error) {
        run = notRun(id, error instanceof Error ? error.message : String(error), tutor.model);
      }
    }
    if (run.piVersion) piVersion = run.piVersion;

    // Relative to the results dir, so the report stays valid when the dir is copied out of a container.
    const transcriptPath = relative(resultsDir, writeLiveTranscript(liveDir, id, run.transcript, env));
    // The transcript notes repeat the evaluation's failures and notes; keep each note once, failures apart.
    const notes = [...run.evaluation.notes, ...(run.transcript.notes ?? [])].filter(
      (note, index, all) => all.indexOf(note) === index && !run.evaluation.failures.includes(note),
    );
    const evidence = {
      scenarioId: id,
      status: run.evaluation.status,
      failures: run.evaluation.failures,
      notes,
      quality: run.quality,
      usage: run.usage,
      recordedAt: new Date().toISOString(),
    };
    // The per-step SQLite snapshots are already in the file; the verdict is the last line.
    appendEvidence(evidenceFile, evidence, env);
    results.push({
      id,
      title: run.title,
      status: run.evaluation.status,
      failures: run.evaluation.failures,
      notes,
      quality: run.quality,
      usage: run.usage,
      transcriptPath,
    });
  }

  let exitCode = results.some((result) => result.status === "falhou" || result.status === "bloqueado") ? 1 : 0;
  const usage = snapshotUsage(ledger.usage);
  const { requests, inputTokens, outputTokens } = usage;
  const git = gitCommit(cwd, env);
  const meta = {
    kind: "live",
    commit: git.dirty ? `${git.commit}-dirty` : git.commit,
    piVersion: piVersion ?? null,
    node: process.version,
    os: `${platform()} ${release()} ${arch()}`,
    model: tutor.model,
    startedAt: startedAt.toISOString(),
    endedAt: new Date().toISOString(),
    exitCode,
    budget: {
      ...options.budget,
      scope: "run",
      usage,
      exhausted: ledger.exhausted(),
      tokensObservable: usage.requests === 0 || usage.inputTokens + usage.outputTokens > 0,
    },
    scenarios: results.map((result) => ({
      id: result.id,
      status: result.status,
      failures: result.failures,
      transcript: result.transcriptPath ?? null,
    })),
  };
  writeFileSync(join(resultsDir, "meta.json"), `${redact(`${JSON.stringify(meta, null, 2)}\n`, env)}`, "utf8");
  writeFileSync(
    join(liveDir, LIVE_RESULTS_FILE),
    `${redact(`${JSON.stringify({ model: tutor.model, scenarios: results }, null, 2)}\n`, env)}`,
    "utf8",
  );

  const log = [
    "# uat:live",
    `model: ${tutor.model}`,
    `budget (whole run): ${options.budget.maxRequests} requests / ${options.budget.maxTokens} tokens`,
    `usage: ${requests} requests, ${inputTokens} input tokens, ${outputTokens} output tokens`,
    ...results.map(
      (result) => `${result.id}: ${result.status}${result.failures.length ? ` (${result.failures.join("; ")})` : ""}`,
    ),
  ];
  let reportError: string | undefined;
  try {
    generateReport({ dir: resultsDir, cwd, env });
  } catch (error) {
    // A missing report is a failed run, never a silent one.
    reportError = error instanceof Error ? error.message : String(error);
    log.push(`report: FAILED (${reportError})`);
    process.stderr.write(`${redact(`uat:live: the report could not be generated: ${reportError}`, env)}\n`);
    exitCode = Math.max(exitCode, 1);
  }
  writeFileSync(join(resultsDir, "run.log"), `${redact(log.join("\n"), env)}\n`, "utf8");

  return {
    exitCode,
    model: tutor.model,
    budget: options.budget,
    results,
    requests,
    usage,
    resultsDir,
    ...(reportError === undefined ? {} : { reportError }),
  };
}

function printSummary(outcome: LiveRunOutcome): void {
  const failed = outcome.results.filter((result) => result.status === "falhou");
  const blocked = outcome.results.filter((result) => result.status === "bloqueado");
  const pending = outcome.results.filter((result) => result.status === "pendente_humano");
  process.stdout.write(
    `UAT live (${outcome.model}): ${failed.length} falhou, ${blocked.length} bloqueado, ${pending.length} pendente humano; ` +
      `${outcome.requests} request(s). Nenhum cenário live é aprovado automaticamente.\n`,
  );
}

const ENTRY = resolve(process.argv[1] ?? "");
if (ENTRY === fileURLToPath(import.meta.url)) {
  runLive()
    .then((outcome) => {
      if (outcome.error) process.stderr.write(`${outcome.error}\n`);
      printSummary(outcome);
      process.exitCode = outcome.exitCode;
    })
    .catch((error: unknown) => {
      process.stderr.write(`${error instanceof Error ? error.message : String(error)}\n`);
      process.exitCode = 2;
    });
}
