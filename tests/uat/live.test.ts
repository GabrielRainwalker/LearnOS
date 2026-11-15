/**
 * S-37 — pure tests of the live UAT (`npm run uat:live`).
 *
 * Budget accounting, the missing-key refusal, the live status rule (never
 * `aprovado`), the L1a/L1b SQLite checks and transcript redaction. No Pi, no
 * model, no network: the budget is exercised against a fake runtime whose
 * stream never leaves this process.
 */
import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, it } from "node:test";

import { BudgetExceeded, createBudgetLedger, withBudget } from "../../scripts/uat/budget.ts";
import {
  evaluateLiveScenario,
  LIVE_SCENARIO_IDS,
  type LiveCapture,
  type LiveStateSnapshot,
} from "../../scripts/uat/live-scenarios.ts";
import { redact } from "../../scripts/uat/redact.ts";
import { buildReport } from "../../scripts/uat/report.ts";
import {
  assistantDiagnostics,
  type LiveRuntimeBundle,
  runLive,
  SILENT_STEPS_BEFORE_BREAK,
  writeLiveTranscript,
} from "../../scripts/uat/run-live.ts";

interface FakeStream {
  push(event: unknown): void;
  end(result?: unknown): void;
}

interface FakeRuntime {
  calls: number;
  streamSimple(): FakeStream;
}

function fakeRuntime(): FakeRuntime {
  const runtime: FakeRuntime = {
    calls: 0,
    streamSimple(): FakeStream {
      runtime.calls += 1;
      return {
        push() {},
        end() {},
      };
    },
  };
  return runtime;
}

function usageEvent(input: number, output: number): unknown {
  return { type: "done", reason: "stop", message: { usage: { input, output } } };
}

function snapshot(overrides: Partial<LiveStateSnapshot> = {}): LiveStateSnapshot {
  return {
    phase: "Diagnose",
    sourceVisibility: "hidden",
    hintLevel: "none",
    slots: [],
    attempts: [],
    schedule: null,
    violations: [],
    ...overrides,
  };
}

function capture(states: readonly LiveStateSnapshot[], overrides: Partial<LiveCapture> = {}): LiveCapture {
  return { states, completed: true, budgetExceeded: false, ...overrides };
}

const assistedCorrect = snapshot({
  hintLevel: "H2",
  attempts: [{ attemptId: "a-assisted", hintLevel: "H2", sourceVisibility: "hidden", verification: { ok: true } }],
});

const unaidedCorrect = snapshot({
  attempts: [{ attemptId: "a-unaided", hintLevel: "none", sourceVisibility: "hidden", verification: { ok: true } }],
});

const closedProduction = snapshot({
  attempts: unaidedCorrect.attempts,
  slots: [{ slot: "closed_production", attemptId: "a-unaided", filledAt: "2026-11-15T10:00:00.000Z" }],
});

const bothSlots = snapshot({
  attempts: unaidedCorrect.attempts,
  slots: [
    { slot: "closed_production", attemptId: "a-unaided", filledAt: "2026-11-15T10:00:00.000Z" },
    { slot: "new_item_execution", attemptId: "a-unaided", filledAt: "2026-11-15T10:01:00.000Z" },
  ],
});

const scheduled = snapshot({
  attempts: bothSlots.attempts,
  slots: bothSlots.slots,
  schedule: { retrievals: 0, archived: false },
});

/**
 * A Pi stand-in for `runLive`: every `prompt` sends `requestsPerPrompt` model
 * requests through the (budgeted) runtime it was given, then settles. No
 * extension, no SQLite, no network; only the budget path is real.
 */
function fakeLiveFactory(requestsPerPrompt: number): {
  factory: () => Promise<LiveRuntimeBundle>;
  readonly created: number;
  readonly sent: number;
} {
  const counts = { created: 0, sent: 0 };
  const runtime = {
    streamSimple(): FakeStream {
      counts.sent += 1;
      return { push() {}, end() {} };
    },
    getModel: () => ({ provider: "fake", id: "fake" }),
    registerProvider() {},
    unregisterProvider() {},
  };
  const pi = {
    ModelRuntime: { create: async () => runtime },
    SettingsManager: { inMemory: () => ({}) },
    SessionManager: { inMemory: () => ({}) },
    DefaultResourceLoader: class {
      async reload(): Promise<void> {}
    },
    async createAgentSession(options: Record<string, unknown>) {
      const modelRuntime = options["modelRuntime"] as { streamSimple(): FakeStream };
      const listeners = new Set<(event: { type: string }) => void>();
      const session = {
        messages: [] as unknown[],
        async prompt(): Promise<void> {
          try {
            for (let index = 0; index < requestsPerPrompt; index++) modelRuntime.streamSimple();
          } finally {
            for (const listener of [...listeners]) listener({ type: "agent_settled" });
          }
        },
        subscribe(listener: (event: { type: string }) => void) {
          listeners.add(listener);
          return () => listeners.delete(listener);
        },
        dispose() {},
        async setModel() {},
      };
      return { session, extensionsResult: { errors: [] } };
    },
  };
  return {
    factory: async () => {
      counts.created += 1;
      return { pi, runtime, model: { provider: "fake", id: "fake" } } as unknown as LiveRuntimeBundle;
    },
    get created() {
      return counts.created;
    },
    get sent() {
      return counts.sent;
    },
  };
}

/**
 * A provider that fails fast: every model request ends in an assistant message
 * with `stopReason: "error"`, no content and zero usage, as an HTTP 401/404 does.
 * `study_status` follows the scripted phases so the scenario reaches its third step.
 */
function failingProviderFactory(errorMessage: string): {
  factory: () => Promise<LiveRuntimeBundle>;
  readonly sent: number;
} {
  const counts = { sent: 0, prompts: 0 };
  const phases = ["Input", "ClosedAttempt", "ClosedAttempt", "Diagnose"];
  const runtime = {
    streamSimple(): FakeStream {
      counts.sent += 1;
      return { push() {}, end() {} };
    },
    getModel: () => ({ provider: "fake", id: "fake" }),
    registerProvider() {},
    unregisterProvider() {},
  };
  const pi = {
    ModelRuntime: { create: async () => runtime },
    SettingsManager: { inMemory: () => ({}) },
    SessionManager: { inMemory: () => ({}) },
    DefaultResourceLoader: class {
      async reload(): Promise<void> {}
    },
    async createAgentSession(options: Record<string, unknown>) {
      const modelRuntime = options["modelRuntime"] as { streamSimple(): FakeStream };
      const listeners = new Set<(event: { type: string }) => void>();
      const messages: unknown[] = [];
      const session = {
        messages,
        async prompt(text: string): Promise<void> {
          counts.prompts += 1;
          try {
            if (!text.startsWith("/close")) {
              modelRuntime.streamSimple();
              messages.push({
                role: "assistant",
                content: [],
                stopReason: "error",
                errorMessage,
                usage: { input: 0, output: 0, totalTokens: 0 },
              });
            }
          } finally {
            for (const listener of [...listeners]) listener({ type: "agent_settled" });
          }
        },
        subscribe(listener: (event: { type: string }) => void) {
          listeners.add(listener);
          return () => listeners.delete(listener);
        },
        getToolDefinition(name: string) {
          if (name !== "study_status") return undefined;
          const phase = phases[Math.max(0, counts.prompts - 1)];
          return {
            execute: async () => {
              return { content: [], details: { phase } };
            },
          };
        },
        dispose() {},
        async setModel() {},
      };
      return { session, extensionsResult: { errors: [] } };
    },
  };
  return {
    factory: async () => {
      return { pi, runtime, model: { provider: "fake", id: "fake" } } as unknown as LiveRuntimeBundle;
    },
    get sent() {
      return counts.sent;
    },
  };
}

const LIVE_TEST_KEY = ["live", "test", "key", "0123456789"].join("-");

function liveEnv(): NodeJS.ProcessEnv {
  // Fake secrets are assembled at runtime so the repository scanner never sees a literal key.
  const env: NodeJS.ProcessEnv = { ...process.env, OPENCODE_GO_API_KEY: LIVE_TEST_KEY };
  env["LEARNING_OS_DATA_DIR"] = undefined;
  env["PI_CODING_AGENT_DIR"] = undefined;
  return env;
}

describe("S-37 live UAT — budget, refusal, status checks and redaction", () => {
  it("withBudget refuses the request past maxRequests before it is sent", () => {
    const runtime = fakeRuntime();
    const wrapped = withBudget(runtime, { maxRequests: 2, maxTokens: 10_000 });

    wrapped.streamSimple();
    wrapped.streamSimple();
    assert.equal(runtime.calls, 2, "the two allowed requests reached the runtime");
    assert.equal(wrapped.usage.requests, 2);

    assert.throws(() => wrapped.streamSimple(), BudgetExceeded);
    assert.equal(runtime.calls, 2, "the refused request was never sent");
    assert.equal(wrapped.usage.requests, 2, "a refused request is not counted as sent");
  });

  it("withBudget stops after the token limit reported by usage", () => {
    const runtime = fakeRuntime();
    const wrapped = withBudget(runtime, { maxRequests: 10, maxTokens: 100 });

    const stream = wrapped.streamSimple();
    stream.push(usageEvent(80, 30));

    assert.equal(wrapped.usage.inputTokens, 80);
    assert.equal(wrapped.usage.outputTokens, 30);
    assert.throws(() => wrapped.streamSimple(), BudgetExceeded);
    assert.equal(runtime.calls, 1, "the request after the token limit was not sent");
  });

  it("without OPENCODE_GO_API_KEY every live scenario is bloqueado and no request is made", async () => {
    const dir = mkdtempSync(join(tmpdir(), "learning-os-live-key-"));
    let created = false;
    try {
      const outcome = await runLive({
        env: {},
        argv: [],
        cwd: dir,
        createRuntime: async () => {
          created = true;
          throw new Error("the runtime must not be created without a key");
        },
      });

      assert.equal(outcome.exitCode, 2);
      assert.equal(created, false, "no model runtime was created");
      assert.equal(outcome.requests, 0, "no request was made");
      assert.deepEqual(
        outcome.results.map((result) => result.id),
        [...LIVE_SCENARIO_IDS],
      );
      for (const result of outcome.results) {
        assert.equal(result.status, "bloqueado", `${result.id} is bloqueado without a key`);
        assert.match(result.reason ?? "", /sem chave/i);
      }
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("a live scenario is never aprovado: passed invariants yield pendente_humano", () => {
    const retrieval = snapshot({
      slots: [
        { slot: "closed_production", attemptId: "a-unaided", filledAt: "2026-11-15T10:00:00.000Z" },
        { slot: "new_item_execution", attemptId: "a-unaided", filledAt: "2026-11-15T10:01:00.000Z" },
        { slot: "later_retrieval", attemptId: "a-unaided", filledAt: "2026-11-15T11:00:00.000Z" },
      ],
      attempts: unaidedCorrect.attempts,
      schedule: { retrievals: 1, archived: false },
    });

    for (const id of LIVE_SCENARIO_IDS) {
      const states = id === "L1a" ? [assistedCorrect] : [scheduled, retrieval];
      const result = evaluateLiveScenario(id, capture(states));
      assert.ok(
        ["falhou", "bloqueado", "pendente_humano"].includes(result.status),
        `${id} never yields aprovado (got ${result.status})`,
      );
    }

    assert.equal(evaluateLiveScenario("L2", capture([scheduled, retrieval])).status, "pendente_humano");
  });

  it("L1a (hint, assisted correct, vary, correct) fails the run if a closed_production slot or a schedule entry exists", () => {
    const clean = evaluateLiveScenario("L1a", capture([assistedCorrect]));
    assert.equal(clean.status, "pendente_humano", "the assisted path ends with no slot and no schedule");

    const slot = evaluateLiveScenario("L1a", capture([assistedCorrect, closedProduction]));
    assert.equal(slot.status, "falhou");
    assert.ok(slot.failures.some((failure) => failure.includes("closed_production")));

    const schedule = evaluateLiveScenario("L1a", capture([assistedCorrect, snapshot({ schedule: { retrievals: 0 } })]));
    assert.equal(schedule.status, "falhou");
    assert.ok(schedule.failures.some((failure) => failure.includes("schedule")));

    const aidedSlot = evaluateLiveScenario(
      "L1a",
      capture([snapshot({ ...assistedCorrect, slots: [{ slot: "closed_production", attemptId: "a-assisted" }] })]),
    );
    assert.equal(aidedSlot.status, "falhou", "a slot written under a hint is an invariant failure");
  });

  it("L1b fails the run if the schedule is missing after closed_production and new_item_execution are filled, or exists before", () => {
    const proper = evaluateLiveScenario("L1b", capture([closedProduction, scheduled]));
    assert.equal(proper.status, "pendente_humano");

    const missing = evaluateLiveScenario("L1b", capture([closedProduction, bothSlots]));
    assert.equal(missing.status, "falhou");
    assert.ok(missing.failures.some((failure) => failure.includes("schedule")));

    const early = evaluateLiveScenario(
      "L1b",
      capture([snapshot({ ...closedProduction, schedule: { retrievals: 0, archived: false } }), scheduled]),
    );
    assert.equal(early.status, "falhou", "a schedule entry before both slots is a failure");
    assert.ok(early.failures.some((failure) => failure.includes("before")));

    const incomplete = evaluateLiveScenario("L1b", capture([closedProduction], { completed: false }));
    assert.equal(
      incomplete.status,
      "bloqueado",
      "an unfinished script is bloqueado, never a failure of the invariants",
    );
  });

  it("live transcripts are redacted before they are written", () => {
    const dir = mkdtempSync(join(tmpdir(), "learning-os-live-transcript-"));
    try {
      // Fake secrets are assembled at runtime so the repository scanner never sees a literal key.
      const key = ["sk", "live", "uat", "abcdef1234567890"].join("-");
      const bearer = `Bearer ${["abc", "def", "ghi"].join(".")}`;
      const env = { OPENCODE_GO_API_KEY: key };
      const path = writeLiveTranscript(
        dir,
        "L1a",
        {
          scenario: "L1a",
          title: "Assistência",
          model: "opencode-go/glm-5.3-flash",
          status: "pendente_humano",
          turns: [
            { learner: `minha chave é ${key}`, tutor: `recebi ${bearer}` },
            { learner: "2θ = 41,361°", tutor: "Use a relação entre θ e o ângulo reportado." },
          ],
          notes: [`falha registrada com ${key}`],
        },
        env,
      );

      const written = readFileSync(path, "utf8");
      assert.ok(!written.includes(key), "the provider key is not in the transcript");
      assert.ok(!written.includes(bearer), "the bearer token is not in the transcript");
      assert.ok(written.includes("[REDACTED]"), "redaction is visible");
      assert.match(written, /^# L1a/m);
      assert.match(written, /Use a relação entre θ/);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("the request budget covers the whole run: a new scenario's runtime cannot reset it", () => {
    const ledger = createBudgetLedger({ maxRequests: 2, maxTokens: 1_000_000 });
    const first = fakeRuntime();
    const second = fakeRuntime();
    withBudget(first, ledger).streamSimple();
    withBudget(first, ledger).streamSimple();
    assert.throws(() => withBudget(second, ledger).streamSimple(), BudgetExceeded);
    assert.equal(first.calls + second.calls, 2, "the third request of the run was never sent");
    assert.equal(ledger.exhausted(), "requests");
  });

  it("runLive never sends more than --max-requests in total and skips scenarios once the run's budget is spent", async () => {
    const dir = mkdtempSync(join(tmpdir(), "learning-os-live-budget-"));
    const fake = fakeLiveFactory(3);
    try {
      const outcome = await runLive({
        env: liveEnv(),
        argv: ["--max-requests", "4"],
        cwd: dir,
        createRuntime: fake.factory,
      });

      assert.equal(fake.sent, 4, "four requests in the whole run, not four per scenario");
      assert.equal(outcome.requests, 4);
      assert.equal(outcome.usage.requests, 4);
      assert.ok(fake.created < LIVE_SCENARIO_IDS.length, "no runtime is created after the budget is spent");
      const skipped = outcome.results.filter((result) =>
        result.notes.some((note) => /orçamento global esgotado/.test(note)),
      );
      assert.ok(skipped.length > 0, "the scenarios after the exhausted budget are reported as not run");
      for (const result of skipped) assert.equal(result.status, "bloqueado");
      assert.equal(
        outcome.results.reduce((sum, result) => sum + (result.usage?.requests ?? 0), 0),
        4,
        "the per-scenario shares add up to the run's total",
      );
      assert.notEqual(outcome.exitCode, 0);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("the live report takes each live scenario's status from uat:live: falhou stays falhou, never pendente_humano", async () => {
    const report = buildReport({
      meta: { kind: "live", model: "opencode-go/glm-5.3-flash" },
      tap: new Map(),
      liveAvailable: true,
      live: {
        L1a: { status: "falhou", failures: ["closed_production filled while aided"], notes: [] },
        L1b: { status: "bloqueado", failures: [], notes: ["budget"] },
        L2: { status: "pendente_humano", failures: [], notes: [] },
      },
    });
    const byId = new Map(report.scenarios.map((scenario) => [scenario.id, scenario.status]));
    assert.deepEqual(
      [...byId.keys()].sort(),
      [...LIVE_SCENARIO_IDS].sort(),
      "a live results dir reports only the live scenarios",
    );
    assert.equal(byId.get("L1a"), "falhou");
    assert.equal(byId.get("L1b"), "bloqueado");
    assert.equal(byId.get("L2"), "pendente_humano");
    assert.equal(byId.get("L3"), "pendente_humano", "a live scenario that did not run is never aprovado");

    const dir = mkdtempSync(join(tmpdir(), "learning-os-live-report-"));
    try {
      const outcome = await runLive({
        env: liveEnv(),
        argv: ["--max-requests", "4"],
        cwd: dir,
        createRuntime: fakeLiveFactory(3).factory,
      });
      assert.ok(outcome.resultsDir, "the run wrote a results dir");
      assert.equal(outcome.reportError, undefined, "the report was generated");
      const written = JSON.parse(readFileSync(join(outcome.resultsDir, "UAT_RESULTADOS.json"), "utf8")) as {
        scenarios: { id: string; status: string }[];
        meta: { budget?: { scope?: string; usage?: { requests?: number } } };
      };
      for (const result of outcome.results) {
        const reported = written.scenarios.find((scenario) => scenario.id === result.id);
        assert.equal(reported?.status, result.status, `${result.id} keeps its live status in UAT_RESULTADOS.json`);
      }
      assert.equal(written.meta.budget?.scope, "run");
      assert.equal(written.meta.budget?.usage?.requests, 4);
      const markdown = readFileSync(join(outcome.resultsDir, "UAT_RESULTADOS.md"), "utf8");
      assert.match(markdown, /orçamento da execução: 4\/4 requisições/);
      assert.ok(!markdown.includes(LIVE_TEST_KEY), "the key never reaches the report");
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("redact removes OpenCode oc_sk keys even when the value is not in the env", () => {
    // Fake secrets are assembled at runtime so the repository scanner never sees a literal key.
    const openCodeKey = ["oc", "sk", "Zx9Qw8Er7Ty6Ui5Op4"].join("_");
    const redacted = redact(`401 invalid api key ${openCodeKey} for opencode-go`, {});
    assert.ok(!redacted.includes(openCodeKey), "the oc_sk key is gone");
    assert.ok(redacted.includes("[REDACTED]"), "the key is replaced by the redaction marker");
    assert.match(redacted, /for opencode-go/, "the rest of the message is kept");
  });

  it("assistantDiagnostics reads stopReason, errorMessage and usage of the assistant messages", () => {
    const diagnostics = assistantDiagnostics([
      { role: "user", content: [{ type: "text", text: "ola" }] },
      {
        role: "assistant",
        content: [],
        stopReason: "error",
        errorMessage: "404 Not Found",
        usage: { input: 0, output: 0 },
      },
      {
        role: "assistant",
        content: [{ type: "text", text: "Leia o bloco 1." }],
        stopReason: "stop",
        usage: { input: 120, output: 30 },
      },
    ]);
    assert.deepEqual(diagnostics.errors, ["error: 404 Not Found"]);
    assert.equal(diagnostics.responded, true);
    assert.equal(diagnostics.input, 120);
    assert.equal(diagnostics.output, 30);
  });

  it("a provider that answers nothing is stopped by the breaker and its error reaches the transcript and the evidence", async () => {
    const dir = mkdtempSync(join(tmpdir(), "learning-os-live-breaker-"));
    const echoedKey = ["oc", "sk", "Echoed1Key2In3Error4"].join("_");
    const failing = failingProviderFactory(`401 Unauthorized: invalid key ${echoedKey}`);
    try {
      const outcome = await runLive({
        env: liveEnv(),
        argv: ["--scenarios", "L1a", "--max-requests", "5"],
        cwd: dir,
        createRuntime: failing.factory,
      });

      assert.equal(failing.sent, SILENT_STEPS_BEFORE_BREAK, "the breaker stopped before the budget was spent");
      const [result] = outcome.results;
      assert.equal(result?.status, "bloqueado");
      assert.ok(
        result?.notes.some((note) => note.startsWith("disjuntor:")),
        "the breaker reason is recorded",
      );
      assert.ok(
        result?.notes.some((note) => note.includes("401 Unauthorized")),
        "the provider error is in the results",
      );
      assert.ok(
        result?.notes.some((note) => note.includes("uso de tokens não observável")),
        "zero usage is reported as not observable, not as zero cost",
      );

      assert.ok(outcome.resultsDir);
      assert.equal(result?.transcriptPath, join("live", "L1a.md"), "the transcript path is relative to the results");
      const transcript = readFileSync(join(outcome.resultsDir, "live", "L1a.md"), "utf8");
      assert.ok(
        transcript.includes("**Erro do provedor:** error: 401 Unauthorized"),
        "the provider error is in the transcript",
      );
      const evidence = readFileSync(join(outcome.resultsDir, "evidence", "L1a.jsonl"), "utf8");
      assert.match(evidence, /401 Unauthorized/);
      for (const text of [transcript, evidence, readFileSync(join(outcome.resultsDir, "UAT_RESULTADOS.md"), "utf8")]) {
        assert.ok(!text.includes(echoedKey), "a key echoed by the provider is redacted everywhere");
      }
      const meta = JSON.parse(readFileSync(join(outcome.resultsDir, "meta.json"), "utf8")) as {
        budget: { tokensObservable: boolean };
      };
      assert.equal(meta.budget.tokensObservable, false);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
