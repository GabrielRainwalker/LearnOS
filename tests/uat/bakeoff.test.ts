/**
 * S-81 — `uat:bakeoff` without a network.
 *
 * The CLI validation, the one run-wide budget across models, the ADR-008 report
 * and redaction. `runLive` is injected: every model run is a stand-in that
 * records the argv it received and returns a scripted outcome. No Pi, no model,
 * no request.
 */
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, it } from "node:test";
import { runBakeoff } from "../../scripts/uat/bakeoff.ts";
import { BAKEOFF_NOTE } from "../../scripts/uat/bakeoff-report.ts";
import type { Budget, BudgetUsage } from "../../scripts/uat/budget.ts";
import {
  LIVE_SCENARIO_IDS,
  type LiveQualitySignals,
  type LiveScenarioId,
  type LiveStatus,
  liveScenario,
  summarizeQuality,
} from "../../scripts/uat/live-scenarios.ts";
import type { LiveRunDeps, LiveRunOutcome, LiveScenarioResult } from "../../scripts/uat/run-live.ts";

// ---- fixtures ---------------------------------------------------------------

const MODELS_FILE = {
  providers: {
    moonshot: {
      apiKey: "$KIMI_API_KEY",
      models: [{ id: "kimi-k3" }],
    },
    "opencode-go": {
      apiKey: "$OPENCODE_GO_API_KEY",
      models: [{ id: "glm-5.3-flash" }, { id: "deepseek-v4.1-flash" }],
    },
  },
};

/** Fake key values are assembled at runtime so the repository scanner never sees a literal key. */
const KIMI_KEY = ["moonshot", "test", "key", "0123456789"].join("-");
const GO_KEY = ["opencode", "test", "key", "0123456789"].join("-");

function bakeoffEnv(extra: NodeJS.ProcessEnv = {}): NodeJS.ProcessEnv {
  return { KIMI_API_KEY: KIMI_KEY, OPENCODE_GO_API_KEY: GO_KEY, ...extra };
}

function workspace(): string {
  const dir = mkdtempSync(join(tmpdir(), "learning-os-bakeoff-"));
  const configDir = join(dir, "examples", "learner-workspace");
  mkdirSync(configDir, { recursive: true });
  writeFileSync(join(configDir, "models.json"), `${JSON.stringify(MODELS_FILE, null, 2)}\n`, "utf8");
  return dir;
}

function argvValue(argv: readonly string[] | undefined, flag: string): string | undefined {
  if (!argv) return undefined;
  const index = argv.indexOf(flag);
  return index === -1 ? undefined : argv[index + 1];
}

function argBudget(argv: readonly string[] | undefined): Budget {
  const requests = Number(argvValue(argv, "--max-requests"));
  const tokens = Number(argvValue(argv, "--max-tokens"));
  return {
    maxRequests: Number.isFinite(requests) ? requests : 0,
    maxTokens: Number.isFinite(tokens) ? tokens : 0,
  };
}

/** One accepted turn, one rejected for prose mastery and one prose reply: every ADR-008 signal is non-zero. */
function fakeQuality(): LiveQualitySignals {
  return summarizeQuality([
    { phase: "Diagnose", tutorTurn: true, accepted: true },
    { phase: "Diagnose", tutorTurn: true, accepted: false, violationCode: "mastery_in_prose" },
    { phase: "Intervene", tutorTurn: false, accepted: false, terminated: true },
  ]);
}

interface FakeOutcomeOptions {
  model: string;
  scenarios: readonly LiveScenarioId[];
  status?: LiveStatus;
  quality?: LiveQualitySignals;
  usage?: Partial<BudgetUsage>;
  titleFor?: (id: LiveScenarioId) => string;
  error?: string;
}

/** What an injected `runLive` returns: the same shape the real live run produces. */
function fakeOutcome(options: FakeOutcomeOptions, deps: LiveRunDeps): LiveRunOutcome {
  const usage: BudgetUsage = { requests: 0, inputTokens: 0, outputTokens: 0, ...options.usage };
  const quality = options.quality ?? fakeQuality();
  const results: LiveScenarioResult[] = options.scenarios.map((id) => ({
    id,
    title: options.titleFor?.(id) ?? liveScenario(id).title,
    status: options.status ?? "pendente_humano",
    failures: [],
    notes: [],
    quality,
    usage,
  }));
  return {
    exitCode: 0,
    model: options.model,
    budget: argBudget(deps.argv),
    results,
    requests: usage.requests,
    usage,
    ...(options.error === undefined ? {} : { error: options.error }),
  };
}

describe("S-81 uat:bakeoff — validation, shared budget, report and redaction", () => {
  it("an invalid model refuses the whole run before any request", async () => {
    const cwd = workspace();
    let calls = 0;
    try {
      const outcome = await runBakeoff({
        cwd,
        env: bakeoffEnv(),
        argv: ["--models", "opencode-go/glm-5.3-flash,nope/ghost", "--scenarios", "L1a"],
        runLive: async (deps) => {
          calls += 1;
          return fakeOutcome({ model: "opencode-go/glm-5.3-flash", scenarios: ["L1a"] }, deps);
        },
      });

      assert.equal(outcome.exitCode, 2, "an invalid model refuses the run with exit 2");
      assert.equal(calls, 0, "runLive is never called before the whole list is valid");
      assert.equal(outcome.resultsDir, undefined, "a refused run writes no report");
      assert.match(outcome.error ?? "", /invalid model 'nope\/ghost'/);
      assert.match(outcome.error ?? "", /allowed models:/);
      for (const allowed of ["moonshot/kimi-k3", "opencode-go/glm-5.3-flash", "opencode-go/deepseek-v4.1-flash"]) {
        assert.ok(outcome.error?.includes(allowed), `the allowed list names ${allowed}`);
      }
    } finally {
      rmSync(cwd, { recursive: true, force: true });
    }
  });

  it("models run in order with one shared budget; models after exhaustion are reported as not run", async () => {
    const cwd = workspace();
    const calls: Array<{
      model: string;
      maxRequests: string | undefined;
      maxTokens: string | undefined;
      maxCost: string | undefined;
    }> = [];
    const models = ["moonshot/kimi-k3", "opencode-go/glm-5.3-flash", "opencode-go/deepseek-v4.1-flash"];
    const runLive = async (deps: LiveRunDeps): Promise<LiveRunOutcome> => {
      const model = argvValue(deps.argv, "--model") ?? "";
      calls.push({
        model,
        maxRequests: argvValue(deps.argv, "--max-requests"),
        maxTokens: argvValue(deps.argv, "--max-tokens"),
        maxCost: deps.env?.["LEARNOS_UAT_MAX_COST_USD"],
      });
      const requests = Math.min(Number(argvValue(deps.argv, "--max-requests")), 2);
      return fakeOutcome(
        {
          model,
          scenarios: ["L1a"],
          usage: { requests, inputTokens: requests * 100, outputTokens: requests * 50, costUsd: 0.4 },
        },
        deps,
      );
    };

    try {
      const outcome = await runBakeoff({
        cwd,
        env: bakeoffEnv({
          LEARNOS_UAT_MAX_COST_USD: "1",
          LEARNOS_UAT_PRICE_IN_PER_MTOK: "1",
          LEARNOS_UAT_PRICE_OUT_PER_MTOK: "1",
        }),
        argv: ["--models", models.join(","), "--scenarios", "L1a", "--max-requests", "3", "--max-tokens", "1000"],
        runLive,
      });

      assert.deepEqual(
        calls.map((call) => call.model),
        [models[0], models[1]],
        "models run sequentially in the requested order; the third was never invoked",
      );
      assert.equal(calls[0]?.maxRequests, "3", "the first model gets the whole run-wide request budget");
      assert.equal(Number(calls[0]?.maxCost), 1, "the first model gets the whole cost budget");
      assert.equal(calls[1]?.maxRequests, "1", "the second model gets only the remaining requests");
      assert.equal(calls[1]?.maxTokens, "700", "two requests spent 300 tokens; 700 are left");
      assert.equal(Number(calls[1]?.maxCost), 0.6, "the second model gets only the remaining cost");

      assert.ok(outcome.report, "the report was built");
      assert.equal(outcome.report.rows.length, models.length, "one row per model and scenario");
      const notRun = outcome.report.rows.filter((row) => row.model === models[2]);
      for (const row of notRun) {
        assert.equal(row.status, "não_executado");
        assert.equal(row.reason, "orçamento");
      }
      assert.equal(outcome.usage.requests, 3, "the run never sends more than --max-requests");
      assert.notEqual(outcome.exitCode, 0, "a model that did not run is not a clean run");

      assert.ok(outcome.resultsDir);
      const markdown = readFileSync(join(outcome.resultsDir, "report.md"), "utf8");
      assert.match(markdown, /não_executado: orçamento/);
    } finally {
      rmSync(cwd, { recursive: true, force: true });
    }
  });

  it("the report has one row per model and scenario with the ADR-008 columns and never names a winner", async () => {
    const cwd = workspace();
    const models = ["moonshot/kimi-k3", "opencode-go/glm-5.3-flash"];
    const runLive = async (deps: LiveRunDeps): Promise<LiveRunOutcome> => {
      const model = argvValue(deps.argv, "--model") ?? "";
      return fakeOutcome(
        {
          model,
          scenarios: LIVE_SCENARIO_IDS,
          usage: { requests: 2, inputTokens: 120, outputTokens: 80 },
        },
        deps,
      );
    };

    try {
      const outcome = await runBakeoff({
        cwd,
        env: bakeoffEnv(),
        argv: [
          "--models",
          models.join(","),
          "--scenarios",
          LIVE_SCENARIO_IDS.join(","),
          "--max-requests",
          "100",
          "--max-tokens",
          "100000",
        ],
        runLive,
      });

      assert.ok(outcome.resultsDir, "the run wrote a results dir");
      const jsonText = readFileSync(join(outcome.resultsDir, "report.json"), "utf8");
      const markdown = readFileSync(join(outcome.resultsDir, "report.md"), "utf8");
      const report = JSON.parse(jsonText) as {
        note: string;
        rows: Array<Record<string, unknown>>;
        totals: Array<Record<string, unknown>>;
      };

      assert.equal(report.rows.length, models.length * LIVE_SCENARIO_IDS.length, "one row per model × scenario");
      const combinations = new Set(report.rows.map((row) => `${String(row["model"])}|${String(row["scenario"])}`));
      assert.equal(combinations.size, report.rows.length, "no model × scenario pair is repeated or missing");

      const columns = [
        "status",
        "tutorTurnsAccepted",
        "tutorTurnsRejected",
        "rejectionsByCode",
        "masteryInProse",
        "proseTurnsWithoutTutorTurn",
        "terminatedSessions",
        "requests",
        "inputTokens",
        "outputTokens",
        "costUsd",
        "latency",
      ];
      for (const row of report.rows) {
        for (const column of columns) {
          assert.ok(column in row, `row ${String(row["model"])}/${String(row["scenario"])} has ${column}`);
        }
      }
      const [first] = report.rows;
      assert.equal(first?.["tutorTurnsAccepted"], 1);
      assert.equal(first?.["tutorTurnsRejected"], 1);
      assert.deepEqual(first?.["rejectionsByCode"], { mastery_in_prose: 1 });
      assert.equal(first?.["masteryInProse"], 1);
      assert.equal(first?.["proseTurnsWithoutTutorTurn"], 1);
      assert.equal(first?.["terminatedSessions"], 1);
      assert.equal(first?.["requests"], 2);
      assert.equal(first?.["inputTokens"], 120);
      assert.equal(first?.["outputTokens"], 80);
      assert.deepEqual(first?.["latency"], { medianMs: null, p90Ms: null, samples: 0 });

      assert.equal(report.totals.length, models.length, "the report has totals per model");
      assert.equal(report.note, BAKEOFF_NOTE);
      assert.ok(markdown.includes(BAKEOFF_NOTE), "the fixed paragraph is in the Markdown");
      for (const header of [
        "Modelo",
        "Cenário",
        "Status",
        "Turnos aceitos",
        "Turnos recusados",
        "Recusas por código",
        "Maestria em prosa",
        "Prosa sem turno",
        "Sessões encerradas",
        "Requisições",
        "Tokens entrada",
        "Tokens saída",
        "Custo USD",
        "Latência mediana",
        "Latência p90",
      ]) {
        assert.ok(markdown.includes(header), `the report has the '${header}' column`);
      }
      assert.ok(
        !/vencedor|winner|melhor modelo|ranking|recomend/i.test(`${markdown}\n${jsonText}`),
        "the report never names a winner",
      );
    } finally {
      rmSync(cwd, { recursive: true, force: true });
    }
  });

  it("no key value appears in report.md or report.json", async () => {
    const cwd = workspace();
    const env = bakeoffEnv();
    const secret = String(env["KIMI_API_KEY"]);
    const runLive = async (deps: LiveRunDeps): Promise<LiveRunOutcome> => {
      const model = argvValue(deps.argv, "--model") ?? "";
      return fakeOutcome(
        {
          model,
          scenarios: ["L1a"],
          error: `provider rejected the key ${secret}`,
        },
        deps,
      );
    };

    try {
      const outcome = await runBakeoff({
        cwd,
        env,
        argv: ["--models", "moonshot/kimi-k3", "--scenarios", "L1a"],
        runLive,
      });

      assert.ok(outcome.resultsDir, "the run wrote a results dir");
      for (const name of ["report.md", "report.json"]) {
        const text = readFileSync(join(outcome.resultsDir, name), "utf8");
        assert.ok(!text.includes(secret), `${name} never carries the key value`);
        assert.ok(text.includes("[REDACTED]"), `${name} shows the redaction marker`);
      }
    } finally {
      rmSync(cwd, { recursive: true, force: true });
    }
  });
});
