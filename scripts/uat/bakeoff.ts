/**
 * S-81 — `npm run uat:bakeoff`.
 *
 * Runs the live scenarios (`uat:live`, S-37) once per requested model, models in
 * order, each through its own `runLive` call. Every model draws from the same
 * run-wide request/token/cost budget: each run is given only what is left, and
 * once the budget is spent the remaining models are reported as
 * `não_executado: orçamento`. The output is one comparison report on the ADR-008
 * criteria; it never names a winner.
 *
 * Latency: `run-live.ts` records no per-request timestamps, so the runtime
 * factory it accepts is wrapped here and every request is timed from its start
 * to the end of the assistant-message stream. `run-live.ts` itself is untouched.
 *
 * This script never runs in CI. `tests/uat/bakeoff.test.ts` covers the CLI, the
 * shared budget, the report and redaction with `runLive` injected; no request
 * leaves the process.
 */
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

import {
  BAKEOFF_NOTE,
  type BakeoffModelInput,
  type BakeoffReport,
  type BakeoffRowInput,
  buildBakeoffReport,
  renderBakeoffMarkdown,
} from "./bakeoff-report.ts";
import type { Budget, BudgetUsage } from "./budget.ts";
import { LIVE_SCENARIO_IDS, type LiveScenarioId, liveScenario } from "./live-scenarios.ts";
import { redact } from "./redact.ts";
import {
  type LiveRunDeps,
  type LiveRunOutcome,
  type LiveRuntimeBundle,
  type LiveRuntimeContext,
  type LiveRuntimeFactory,
  PROVIDER_KEY_NAME,
  runLive,
} from "./run-live.ts";

const PI_PACKAGE = "@earendil-works/pi-coding-agent";
const STUB_PROVIDER = "learning-os-live-stub";
const DEFAULT_MAX_REQUESTS = 30;
const DEFAULT_MAX_TOKENS = 200_000;

// ---- options ---------------------------------------------------------------

export interface BakeoffOptions {
  /** `provider/id` pairs, in the order they will run. */
  models: string[];
  scenarios: LiveScenarioId[];
  /** One budget for the whole run, never per model. */
  budget: Budget;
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

function parseModelList(value: string): string[] {
  const models = value
    .split(",")
    .map((token) => token.trim())
    .filter((token) => token.length > 0);
  if (models.length === 0) throw new Error("--models needs at least one provider/model pair");
  return [...new Set(models)];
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
 * `--models` is required; `--scenarios` defaults to every live scenario and
 * `L1` expands to L1a+L1b. The budget defaults keep `uat:live`'s allowance per
 * model while remaining a single run-wide cap. The cost limit comes only from
 * the `LEARNOS_UAT_*` environment variables, as in `uat:live`.
 */
export function parseBakeoffArgs(argv: readonly string[], env: NodeJS.ProcessEnv): BakeoffOptions {
  let models: string[] = [];
  let scenarios: LiveScenarioId[] = [];
  let maxRequests: number | undefined;
  let maxTokens: number | undefined;

  for (let index = 0; index < argv.length; index++) {
    const arg = argv[index];
    if (arg === "--models") {
      const value = argv[++index];
      if (!value) throw new Error("--models needs a value (e.g. moonshot/kimi-k3,opencode-go/glm-5.3-flash)");
      models = parseModelList(value);
    } else if (arg === "--scenarios") {
      const value = argv[++index];
      if (!value) throw new Error("--scenarios needs a value (e.g. L1,L2)");
      scenarios = parseScenarioList(value);
    } else if (arg === "--max-requests") {
      maxRequests = positiveInt(argv[++index], "--max-requests");
    } else if (arg === "--max-tokens") {
      maxTokens = positiveInt(argv[++index], "--max-tokens");
    } else if (arg) {
      throw new Error(`unknown argument: ${arg}`);
    }
  }

  if (models.length === 0) {
    throw new Error("--models is required (e.g. --models moonshot/kimi-k3,opencode-go/glm-5.3-flash)");
  }

  const budget: Budget = {
    maxRequests: maxRequests ?? DEFAULT_MAX_REQUESTS * models.length,
    maxTokens: maxTokens ?? DEFAULT_MAX_TOKENS * models.length,
  };
  const priceIn = numberEnv(env["LEARNOS_UAT_PRICE_IN_PER_MTOK"]);
  const priceOut = numberEnv(env["LEARNOS_UAT_PRICE_OUT_PER_MTOK"]);
  const maxCost = numberEnv(env["LEARNOS_UAT_MAX_COST_USD"]);
  if (priceIn !== undefined) budget.priceInPerMTok = priceIn;
  if (priceOut !== undefined) budget.priceOutPerMTok = priceOut;
  if (maxCost !== undefined) {
    if (priceIn === undefined || priceOut === undefined) {
      throw new Error(
        "LEARNOS_UAT_MAX_COST_USD needs LEARNOS_UAT_PRICE_IN_PER_MTOK and LEARNOS_UAT_PRICE_OUT_PER_MTOK",
      );
    }
    budget.maxCostUsd = maxCost;
  }

  return {
    models,
    scenarios: scenarios.length > 0 ? [...new Set(scenarios)] : [...LIVE_SCENARIO_IDS],
    budget,
  };
}

// ---- model validation -------------------------------------------------------

interface ModelsProvider {
  apiKey?: unknown;
  models?: Array<{ id?: unknown }>;
}

interface ModelsFile {
  providers?: Record<string, ModelsProvider>;
}

/** The same example workspace file `uat:live` validates against. */
function modelsConfigPath(cwd: string): string {
  const local = join(cwd, "examples", "learner-workspace", "models.json");
  if (existsSync(local)) return local;
  return join(dirname(fileURLToPath(import.meta.url)), "..", "..", "examples", "learner-workspace", "models.json");
}

function readModelsFile(path: string): ModelsFile {
  return JSON.parse(readFileSync(path, "utf8")) as ModelsFile;
}

function allowedModels(models: ModelsFile): string[] {
  const pairs: string[] = [];
  for (const [providerId, provider] of Object.entries(models.providers ?? {})) {
    for (const model of provider.models ?? []) {
      if (typeof model.id === "string") pairs.push(`${providerId}/${model.id}`);
    }
  }
  return pairs;
}

/** A model that passed `uat:live`'s validation: a models.json pair with an allowed key name. */
export interface BakeoffModelSelection {
  model: string;
  providerId: string;
  modelId: string;
  keyName: string;
}

type ModelResolution = { ok: true; selection: BakeoffModelSelection } | { ok: false; reason: string };

/** `uat:live`'s rules, collected as a reason instead of a throw so the whole list can be refused. */
function resolveModel(model: string, models: ModelsFile): ModelResolution {
  const slash = model.indexOf("/");
  const providerId = slash > 0 ? model.slice(0, slash) : "";
  const modelId = slash > 0 ? model.slice(slash + 1) : "";
  const provider = models.providers?.[providerId];
  const known = provider?.models?.some((candidate) => candidate.id === modelId) === true;
  if (!provider || modelId.length === 0 || !known) return { ok: false, reason: "not offered by models.json" };
  if (typeof provider.apiKey !== "string" || !provider.apiKey.startsWith("$")) {
    return {
      ok: false,
      reason: `provider '${providerId}' in models.json must name its key as an env var (e.g. $OPENCODE_GO_API_KEY)`,
    };
  }
  const keyName = provider.apiKey.slice(1);
  if (!PROVIDER_KEY_NAME.test(keyName)) {
    return {
      ok: false,
      reason: `provider '${providerId}' names '${keyName}'; only <PROVIDER>_API_KEY names are accepted`,
    };
  }
  return {
    ok: true,
    selection: { model: `${providerId}/${modelId}`, providerId, modelId, keyName },
  };
}

// ---- outcome ----------------------------------------------------------------

export interface BakeoffOutcome {
  exitCode: number;
  models: string[];
  resultsDir?: string;
  usage: BudgetUsage;
  report?: BakeoffReport;
  /** The run refused the arguments (invalid model, bad flag); no request was made. */
  error?: string;
  /** `report.md`/`report.json` could not be written; the exit code is then non-zero. */
  reportError?: string;
}

export interface BakeoffDeps {
  env?: NodeJS.ProcessEnv;
  argv?: readonly string[];
  cwd?: string;
  /** Test seam: the `uat:live` runner, never the network in tests. */
  runLive?: (deps: LiveRunDeps) => Promise<LiveRunOutcome>;
  /** Test seam: the base runtime factory; defaults to the real Pi runtime. */
  createRuntime?: LiveRuntimeFactory;
  now?: () => number;
}

interface Spent {
  requests: number;
  inputTokens: number;
  outputTokens: number;
  costUsd: number;
}

interface RemainingBudget {
  maxRequests: number;
  maxTokens: number;
  maxCostUsd?: number;
}

function zeroUsage(): BudgetUsage {
  return { requests: 0, inputTokens: 0, outputTokens: 0 };
}

function addUsage(spent: Spent, usage: BudgetUsage): void {
  spent.requests += usage.requests;
  spent.inputTokens += usage.inputTokens;
  spent.outputTokens += usage.outputTokens;
  if (usage.costUsd !== undefined) spent.costUsd += usage.costUsd;
}

/** What a model may still send: the run-wide cap minus everything already spent. */
function remainingBudget(budget: Budget, spent: Spent): RemainingBudget | null {
  const requests = budget.maxRequests - spent.requests;
  const tokens = budget.maxTokens - spent.inputTokens - spent.outputTokens;
  const costUsd = budget.maxCostUsd === undefined ? undefined : budget.maxCostUsd - spent.costUsd;
  if (requests <= 0 || tokens <= 0 || (costUsd !== undefined && costUsd <= 0)) return null;
  return { maxRequests: requests, maxTokens: tokens, ...(costUsd === undefined ? {} : { maxCostUsd: costUsd }) };
}

function notRunRow(id: LiveScenarioId, reason: string): BakeoffRowInput {
  return { scenario: id, title: liveScenario(id).title, status: "não_executado", reason };
}

function rowsFor(
  scenarios: readonly LiveScenarioId[],
  outcome: LiveRunOutcome,
  latency: ReadonlyMap<number, readonly number[]>,
): BakeoffRowInput[] {
  return scenarios.map((id, index) => {
    const result = outcome.results.find((candidate) => candidate.id === id);
    if (!result) return notRunRow(id, outcome.error === undefined ? "sem resultado" : "erro");
    return {
      scenario: id,
      title: result.title,
      status: result.status,
      ...(result.quality === undefined ? {} : { quality: result.quality }),
      ...(result.usage === undefined ? {} : { usage: result.usage }),
      latencyMs: latency.get(index) ?? [],
    };
  });
}

// ---- latency ----------------------------------------------------------------

/** The runtime methods that start one model request; the same set `withBudget` counts. */
const REQUEST_METHODS: ReadonlySet<string> = new Set([
  "stream",
  "streamSimple",
  "complete",
  "completeSimple",
  "streamDeferred",
  "fetchDeferred",
]);

function isPromiseLike(value: unknown): value is PromiseLike<unknown> {
  return value !== null && typeof value === "object" && typeof (value as { then?: unknown }).then === "function";
}

function isStreamEnd(event: unknown): boolean {
  if (event === null || typeof event !== "object") return false;
  const type = (event as { type?: unknown }).type;
  return type === "done" || type === "error";
}

/** Times a stream from the request start to its `done`/`error` event or `end()`. */
function timedStream(
  stream: unknown,
  startedAt: number,
  record: (durationMs: number) => void,
  now: () => number,
): unknown {
  if (stream === null || typeof stream !== "object") {
    record(Math.max(0, now() - startedAt));
    return stream;
  }
  const target = stream as { push?: unknown; end?: unknown };
  let finished = false;
  let patched = false;
  const finish = (): void => {
    if (finished) return;
    finished = true;
    record(Math.max(0, now() - startedAt));
  };
  if (typeof target.push === "function") {
    const original = (target.push as (event: unknown) => void).bind(stream);
    try {
      target.push = (event: unknown) => {
        if (isStreamEnd(event)) finish();
        original(event);
      };
      patched = true;
    } catch {
      // A frozen stream stays as it is; the request is still forwarded untouched.
    }
  }
  if (typeof target.end === "function") {
    const original = (target.end as (result?: unknown) => void).bind(stream);
    try {
      target.end = (result?: unknown) => {
        finish();
        original(result);
      };
      patched = true;
    } catch {
      // Same as above.
    }
  }
  if (!patched) finish();
  return stream;
}

/**
 * Wraps a runtime so every request is timed. The wrapper is transparent: it
 * returns the provider's value unchanged and only observes when it ends.
 */
export function timedRuntime<R extends object>(
  runtime: R,
  record: (durationMs: number) => void,
  now: () => number = () => performance.now(),
): R {
  const observe = (result: unknown, startedAt: number): unknown => {
    if (isPromiseLike(result)) {
      return Promise.resolve(result).then(
        (value) => {
          record(Math.max(0, now() - startedAt));
          return value;
        },
        (error: unknown) => {
          record(Math.max(0, now() - startedAt));
          throw error;
        },
      );
    }
    if (result !== null && typeof result === "object") return timedStream(result, startedAt, record, now);
    record(Math.max(0, now() - startedAt));
    return result;
  };

  return new Proxy(runtime, {
    get(target, property) {
      const value = Reflect.get(target, property, target);
      if (typeof value !== "function") return value;
      if (typeof property === "string" && REQUEST_METHODS.has(property)) {
        return (...args: unknown[]) => {
          const startedAt = now();
          return observe(value.apply(target, args), startedAt);
        };
      }
      return value.bind(target);
    },
  }) as R;
}

// ---- the real runtime (same provider wiring as uat:live) --------------------

interface BakeoffPiAiSdk {
  createAssistantMessageEventStream(): { push(event: unknown): void; end(result?: unknown): void };
}

interface BakeoffModelRuntime {
  getModel(providerId: string, modelId: string): unknown;
  registerProvider(providerId: string, config: Record<string, unknown>): void;
  unregisterProvider(providerId: string): void;
}

interface BakeoffPi {
  ModelRuntime: { create(options: Record<string, unknown>): Promise<BakeoffModelRuntime> };
}

function resolvePiEntry(): string {
  try {
    return fileURLToPath(import.meta.resolve(PI_PACKAGE));
  } catch {
    const globalRoot = execFileSync("npm", ["root", "--global"], { encoding: "utf8" }).trim();
    return join(globalRoot, "@earendil-works", "pi-coding-agent", "dist", "index.js");
  }
}

async function loadPiAi(piEntry: string): Promise<BakeoffPiAiSdk> {
  const piDir = dirname(piEntry);
  const candidates = [
    join(piDir, "..", "node_modules", "@earendil-works", "pi-ai", "dist", "index.js"),
    join(piDir, "..", "..", "..", "@earendil-works", "pi-ai", "dist", "index.js"),
  ];
  for (const candidate of candidates) {
    if (existsSync(candidate)) return (await import(pathToFileURL(candidate).href)) as unknown as BakeoffPiAiSdk;
  }
  const specifier = "@earendil-works/pi-ai";
  return (await import(specifier)) as unknown as BakeoffPiAiSdk;
}

/**
 * Mirrors `run-live.ts`'s default factory (`defaultRuntimeFactory` is private and
 * S-81 may not change `run-live.ts`). The bundle is only wrapped around its
 * runtime; the model, the stub and the dispose path stay exactly as live runs.
 */
const realRuntimeFactory: LiveRuntimeFactory = async (context: LiveRuntimeContext) => {
  const entry = resolvePiEntry();
  const pi = (await import(pathToFileURL(entry).href)) as unknown as BakeoffPi;
  const ai = await loadPiAi(entry);
  const runtime = await pi.ModelRuntime.create({
    authPath: join(context.agentDir, "auth.json"),
    modelsPath: join(context.agentDir, "models.json"),
    refreshOnCreate: false,
  });
  const model = runtime.getModel(context.providerId, context.modelId);
  if (!model) throw new Error(`model ${context.model} is missing from examples/learner-workspace/models.json`);
  return {
    pi,
    runtime,
    model,
    ai,
    dispose: () => {
      try {
        runtime.unregisterProvider(STUB_PROVIDER);
      } catch {
        // The stub was never registered (L3 did not run).
      }
    },
  } as unknown as LiveRuntimeBundle;
};

// ---- results ----------------------------------------------------------------

function timestamp(date: Date): string {
  return date.toISOString().replace(/[:.]/g, "-");
}

function zeroSpent(): Spent {
  return { requests: 0, inputTokens: 0, outputTokens: 0, costUsd: 0 };
}

function refusal(models: readonly string[], message: string): BakeoffOutcome {
  return { exitCode: 2, models: [...models], usage: zeroUsage(), error: message };
}

function exitCodeFor(report: BakeoffReport): number {
  const incomplete = report.rows.some(
    (row) => row.status === "falhou" || row.status === "bloqueado" || row.status === "não_executado",
  );
  return incomplete || report.totals.some((total) => total.error !== null) ? 1 : 0;
}

/**
 * Validates every model before the first request, then runs them in order with
 * one shared budget, writes `report.md`/`report.json` under
 * `uat-results/bakeoff-<UTC>/` and returns the outcome. A model after an
 * exhausted budget is never invoked and its rows read `não_executado: orçamento`.
 */
export async function runBakeoff(deps: BakeoffDeps = {}): Promise<BakeoffOutcome> {
  const env = deps.env ?? process.env;
  let options: BakeoffOptions;
  try {
    options = parseBakeoffArgs(deps.argv ?? process.argv.slice(2), env);
  } catch (error) {
    return refusal([], error instanceof Error ? error.message : String(error));
  }

  const cwd = resolve(deps.cwd ?? process.cwd());
  let modelsFile: ModelsFile;
  try {
    modelsFile = readModelsFile(modelsConfigPath(cwd));
  } catch (error) {
    return refusal(
      options.models,
      `cannot read models.json: ${error instanceof Error ? error.message : String(error)}`,
    );
  }
  const allowed = allowedModels(modelsFile);
  const selections: BakeoffModelSelection[] = [];
  for (const model of options.models) {
    const resolution = resolveModel(model, modelsFile);
    if (!resolution.ok) {
      return refusal(
        options.models,
        `invalid model '${model}': ${resolution.reason}; allowed models: ${allowed.join(", ")}`,
      );
    }
    selections.push(resolution.selection);
  }

  const run = deps.runLive ?? runLive;
  const baseFactory = deps.createRuntime ?? realRuntimeFactory;
  const now = deps.now ?? (() => performance.now());
  const startedAt = new Date();
  const spent = zeroSpent();
  const models: BakeoffModelInput[] = [];

  for (const selection of selections) {
    const remaining = remainingBudget(options.budget, spent);
    if (remaining === null) {
      models.push({
        model: selection.model,
        rows: options.scenarios.map((id) => notRunRow(id, "orçamento")),
      });
      continue;
    }

    // The factory is invoked once per scenario, in scenario order; the i-th
    // invocation is the i-th scenario that actually ran, so its samples belong
    // to that scenario's row.
    const latency = new Map<number, number[]>();
    let scenarioIndex = 0;
    const meteredFactory: LiveRuntimeFactory = async (context) => {
      const index = scenarioIndex;
      scenarioIndex += 1;
      const bundle = await baseFactory(context);
      const samples: number[] = [];
      latency.set(index, samples);
      return { ...bundle, runtime: timedRuntime(bundle.runtime, (duration) => samples.push(duration), now) };
    };

    const modelEnv: NodeJS.ProcessEnv = { ...env };
    if (remaining.maxCostUsd !== undefined) {
      modelEnv["LEARNOS_UAT_MAX_COST_USD"] = String(Math.max(0, remaining.maxCostUsd));
    }
    const argv = [
      "--model",
      selection.model,
      "--scenarios",
      options.scenarios.join(","),
      "--max-requests",
      String(remaining.maxRequests),
      "--max-tokens",
      String(remaining.maxTokens),
    ];

    let outcome: LiveRunOutcome;
    try {
      outcome = await run({ env: modelEnv, argv, cwd, createRuntime: meteredFactory });
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      models.push({
        model: selection.model,
        error: message,
        rows: options.scenarios.map((id) => notRunRow(id, "erro")),
      });
      continue;
    }

    addUsage(spent, outcome.usage);
    models.push({
      model: selection.model,
      ...(outcome.error === undefined ? {} : { error: outcome.error }),
      rows: rowsFor(options.scenarios, outcome, latency),
    });
  }

  const usage: BudgetUsage = {
    requests: spent.requests,
    inputTokens: spent.inputTokens,
    outputTokens: spent.outputTokens,
    ...(options.budget.maxCostUsd === undefined ? {} : { costUsd: spent.costUsd }),
  };
  const report = buildBakeoffReport({ budget: options.budget, usage, models });

  const resultsDir = join(cwd, "uat-results", `bakeoff-${timestamp(startedAt)}`);
  let reportError: string | undefined;
  try {
    mkdirSync(resultsDir, { recursive: true });
    writeFileSync(join(resultsDir, "report.json"), redact(`${JSON.stringify(report, null, 2)}\n`, env), "utf8");
    writeFileSync(join(resultsDir, "report.md"), redact(renderBakeoffMarkdown(report), env), "utf8");
  } catch (error) {
    reportError = error instanceof Error ? error.message : String(error);
  }

  return {
    exitCode: reportError === undefined ? exitCodeFor(report) : 1,
    models: options.models,
    resultsDir,
    usage,
    report,
    ...(reportError === undefined ? {} : { reportError }),
  };
}

// ---- CLI --------------------------------------------------------------------

function printSummary(outcome: BakeoffOutcome, env: NodeJS.ProcessEnv): void {
  // A refused run (invalid model, bad flag) made no request and wrote no report;
  // the error on stderr is the whole summary.
  if (outcome.report === undefined) return;
  const notRun = new Set(outcome.report.rows.filter((row) => row.status === "não_executado").map((row) => row.model))
    .size;
  const ran = outcome.models.length - notRun;
  process.stdout.write(
    redact(
      `Bakeoff: ${ran} modelo(s) executado(s), ${notRun} não executado(s); ` +
        `${outcome.usage.requests} requisição(ões); relatório em ${outcome.resultsDir ?? "—"}. ` +
        `${BAKEOFF_NOTE}\n`,
      env,
    ),
  );
}

const ENTRY = resolve(process.argv[1] ?? "");
if (ENTRY === fileURLToPath(import.meta.url)) {
  runBakeoff()
    .then((outcome) => {
      if (outcome.error) process.stderr.write(`${redact(outcome.error, process.env)}\n`);
      if (outcome.reportError) {
        process.stderr.write(
          `${redact(`bakeoff: the report could not be written: ${outcome.reportError}`, process.env)}\n`,
        );
      }
      printSummary(outcome, process.env);
      process.exitCode = outcome.exitCode;
    })
    .catch((error: unknown) => {
      process.stderr.write(`${error instanceof Error ? error.message : String(error)}\n`);
      process.exitCode = 2;
    });
}
