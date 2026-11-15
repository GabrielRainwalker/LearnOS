/**
 * S-36 — pure tests of the UAT manifest, status rule, redaction, isolation and
 * report. No Pi, no model, no SQLite: this file is part of `npm test`.
 */
import assert from "node:assert/strict";
import { readdirSync, readFileSync, rmSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { join } from "node:path";
import { describe, it } from "node:test";
import { fileURLToPath } from "node:url";
import { makeIsolatedDirs } from "../../scripts/uat/isolation.ts";
import { redact } from "../../scripts/uat/redact.ts";
import {
  buildReport,
  type HumanAnswers,
  humanItemsReport,
  overallHumanStatus,
  parseTap,
  renderMarkdown,
  scenarioHumanAnswered,
  statusForScenario,
  type TestStatus,
} from "../../scripts/uat/report.ts";
import { buildChildEnv } from "../../scripts/uat/run-auto.ts";
import { HUMAN_ITEMS, SCENARIOS, type UatScenario } from "../../scripts/uat/scenarios.ts";
import { resolveDataDir } from "../../src/state/data-dir.ts";

function declaredTestNames(): Set<string> {
  const names = new Set<string>();
  const files: string[] = [];
  const collect = (dir: string): void => {
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      const path = join(dir, entry.name);
      if (entry.isDirectory()) collect(path);
      else if (entry.isFile() && entry.name.endsWith(".test.ts")) files.push(path);
    }
  };
  collect(fileURLToPath(new URL("../runtime", import.meta.url)));
  collect(fileURLToPath(new URL(".", import.meta.url)));

  for (const file of files) {
    const source = readFileSync(file, "utf8");
    for (const match of source.matchAll(/\bit\(\s*"((?:[^"\\]|\\.)*)"/g)) {
      const name = match[1]?.replace(/\\"/g, '"');
      if (name) names.add(name);
    }
  }
  return names;
}

function allPassed(scenario: UatScenario): Map<string, TestStatus> {
  return new Map(scenario.tests.map((name) => [name, "passed"]));
}

function answers(values: Readonly<Record<string, number>>): HumanAnswers {
  return Object.fromEntries(Object.entries(values).map(([id, nota]) => [id, { nota, obs: "ok" }]));
}

describe("S-36 UAT report — manifest, status, redaction, isolation", () => {
  it("every checklist step from 0 to 6 has at least one scenario in SCENARIOS", () => {
    for (const step of ["0", "1", "2", "3", "4", "5", "6"]) {
      assert.ok(
        SCENARIOS.some((scenario) => scenario.id === step || scenario.id.startsWith(`${step}.`)),
        `checklist step ${step} has a scenario`,
      );
    }
  });

  it("every test name in SCENARIOS is declared in tests/runtime or tests/uat", () => {
    const declared = declaredTestNames();
    for (const scenario of SCENARIOS) {
      for (const name of scenario.tests) {
        assert.ok(declared.has(name), `${scenario.id}: '${name}' is declared in tests/runtime or tests/uat`);
      }
    }
  });

  it("a skipped or missing mapped test makes the scenario bloqueado, never aprovado", () => {
    const scenario: UatScenario = { id: "x", title: "x", tests: ["passes", "optional"] };

    const skipped = new Map<string, TestStatus>([
      ["passes", "passed"],
      ["optional", "skipped"],
    ]);
    assert.equal(statusForScenario(scenario, skipped, true), "bloqueado");

    const missing = new Map<string, TestStatus>([["passes", "passed"]]);
    assert.equal(statusForScenario(scenario, missing, true), "bloqueado");

    const todo = new Map<string, TestStatus>([
      ["passes", "passed"],
      ["optional", "todo"],
    ]);
    assert.equal(statusForScenario(scenario, todo, true), "bloqueado");

    const cancelled = new Map<string, TestStatus>([
      ["passes", "passed"],
      ["optional", "cancelled"],
    ]);
    assert.equal(statusForScenario(scenario, cancelled, true), "bloqueado");

    const failed = new Map<string, TestStatus>([
      ["passes", "passed"],
      ["optional", "failed"],
    ]);
    assert.equal(statusForScenario(scenario, failed, true), "falhou");

    assert.equal(
      statusForScenario(
        scenario,
        new Map([
          ["passes", "passed"],
          ["optional", "passed"],
        ]),
        true,
      ),
      "aprovado",
    );

    // The TAP syntax is where "skipped" and "cancelled" come from.
    const tap = parseTap(
      ["ok 1 - passes", "ok 2 - optional # SKIP runtime disabled", "not ok 3 - cancelled # CANCELLED"].join("\n"),
    );
    assert.equal(tap.get("optional"), "skipped");
    assert.equal(tap.get("cancelled"), "cancelled");
  });

  it("a scenario with a human item is pendente_humano until human.json answers it", () => {
    const scenario = SCENARIOS.find((candidate) => candidate.human !== undefined);
    assert.ok(scenario, "the manifest has at least one human item");
    assert.ok(scenario.human, "the human item is named");

    const tap = allPassed(scenario);
    assert.equal(statusForScenario(scenario, tap, scenarioHumanAnswered(scenario, {}, false)), "pendente_humano");

    const answeredByScenario: HumanAnswers = { [scenario.id]: { nota: 4, obs: "ok" } };
    assert.equal(
      statusForScenario(scenario, tap, scenarioHumanAnswered(scenario, answeredByScenario, false)),
      "aprovado",
    );

    const answeredByItem: HumanAnswers = { [scenario.human]: { nota: 5 } };
    assert.equal(statusForScenario(scenario, tap, scenarioHumanAnswered(scenario, answeredByItem, false)), "aprovado");
  });

  it("the overall human UAT line stays pendente while any human item is unanswered", () => {
    const allButLast = answers({ H1: 4, H2: 5, H3: 4 });
    assert.equal(overallHumanStatus(allButLast, true), "pendente");

    const all = answers({ H1: 4, H2: 5, H3: 4, H4: 5 });
    assert.equal(overallHumanStatus(all, true), "aprovado");

    // H1–H3 need the live transcripts of S-37, even when human.json has notes.
    assert.equal(overallHumanStatus(all, false), "pendente");
    assert.equal(humanItemsReport(all, false).find((item) => item.id === "H1")?.note, "rode `npm run uat:live`");

    const report = buildReport({ tap: new Map(), answers: allButLast, liveAvailable: true });
    assert.match(renderMarkdown(report), /UAT humana: pendente/);

    assert.deepEqual(
      HUMAN_ITEMS.map((item) => item.id),
      ["H1", "H2", "H3", "H4"],
      "the human block holds the four items",
    );
  });

  it("redact removes env secrets and bearer tokens from logs and evidence", () => {
    // Fake secrets are assembled at runtime so the repository scanner never sees a literal key.
    const fakeKey = ["sk", "live", "abcdef1234567890"].join("-");
    const fakeToken = ["token", "value", "123456"].join("-");
    const fakePassword = ["hunter2", "hunter2"].join("");
    const env = {
      OPENAI_API_KEY: fakeKey,
      PROVIDER_TOKEN: fakeToken,
      LEARNOS_PASSWORD: fakePassword,
      PUBLIC_SETTING: "not-a-secret",
    };
    const text =
      `key=${fakeKey} bearer=Bearer ${["abc", "def", "ghi"].join(".")} provider=${fakeToken} ` +
      `password=${fakePassword} public=not-a-secret`;

    const redacted = redact(text, env);
    assert.ok(!redacted.includes(fakeKey), "the sk- key is gone");
    assert.ok(!redacted.includes(fakeToken), "the env token is gone");
    assert.ok(!redacted.includes(fakePassword), "the password is gone");
    assert.ok(!redacted.includes(`Bearer ${["abc", "def", "ghi"].join(".")}`), "the bearer token is gone");
    assert.ok(redacted.includes("[REDACTED]"), "the replacement marker is present");
    assert.ok(redacted.includes("not-a-secret"), "public values are untouched");
  });

  it("the subprocess env drops credentials and NODE_OPTIONS and keeps what the runtime tests need", () => {
    // Fake credentials are assembled at runtime so the repository scanner never sees a literal.
    const fake = (name: string): string => [name, "fake", "value", "0123456789"].join("-");
    const parent: NodeJS.ProcessEnv = {
      GH_TOKEN: fake("gh"),
      GITHUB_TOKEN: fake("github"),
      ANTHROPIC_API_KEY: fake("anthropic"),
      OPENAI_API_KEY: fake("openai"),
      OPENCODE_API_KEY: fake("opencode"),
      AWS_SECRET_ACCESS_KEY: fake("aws"),
      DB_PASSWORD: fake("db"),
      NODE_OPTIONS: "--require ./preload.js",
      LEARNING_OS_DATA_DIR: "/real/learner/data",
      PI_CODING_AGENT_DIR: "/real/home/.pi/agent",
      Path: "/usr/bin",
      SystemRoot: "C:/Windows",
      TEMP: "/tmp",
      HOME: "/home/learner",
      UNRELATED_SETTING: "dropped-too",
    };
    const child = buildChildEnv(parent, {
      dataDir: "/tmp/uat/data",
      agentDir: "/tmp/uat/agent",
      evidenceDir: "/tmp/uat/ev",
    });

    for (const name of [
      "GH_TOKEN",
      "GITHUB_TOKEN",
      "ANTHROPIC_API_KEY",
      "OPENAI_API_KEY",
      "OPENCODE_API_KEY",
      "AWS_SECRET_ACCESS_KEY",
      "DB_PASSWORD",
      "NODE_OPTIONS",
      "UNRELATED_SETTING",
    ]) {
      assert.equal(child[name], undefined, `${name} must not reach the subprocess`);
    }
    const serialised = JSON.stringify(child);
    for (const [name, value] of Object.entries(parent)) {
      if (/KEY|TOKEN|SECRET|PASSWORD/i.test(name)) assert.ok(!serialised.includes(value ?? ""), `${name} value leaked`);
    }

    assert.equal(child["Path"], "/usr/bin", "PATH keeps the parent's own spelling");
    assert.equal(child["SystemRoot"], "C:/Windows");
    assert.equal(child["TEMP"], "/tmp");
    assert.equal(child["HOME"], "/home/learner");
    assert.equal(child["LEARNING_OS_RUNTIME_TESTS"], "1");
    assert.equal(child["LEARNING_OS_DATA_DIR"], "/tmp/uat/data", "the isolated dir overrides the parent's");
    assert.equal(child["PI_CODING_AGENT_DIR"], "/tmp/uat/agent");
    assert.equal(child["LEARNING_OS_UAT_EVIDENCE"], "/tmp/uat/ev");
  });

  it("makeIsolatedDirs refuses the learner's real data dir and ~/.pi/agent", () => {
    assert.throws(
      () => makeIsolatedDirs({ ...process.env, LEARNING_OS_DATA_DIR: resolveDataDir({}) }),
      /learner data|outside/i,
    );
    assert.throws(
      () => makeIsolatedDirs({ ...process.env, PI_CODING_AGENT_DIR: join(homedir(), ".pi", "agent") }),
      /learner data|outside/i,
    );
    assert.throws(
      () => makeIsolatedDirs({ ...process.env, LEARNING_OS_DATA_DIR: join(homedir(), "learner-notes") }),
      /learner data|outside/i,
    );

    const clean = { ...process.env };
    delete clean.LEARNING_OS_DATA_DIR;
    delete clean.PI_CODING_AGENT_DIR;
    const dirs = makeIsolatedDirs(clean);
    try {
      const root = dirs.root;
      assert.ok(dirs.dataDir.startsWith(root), "the data dir is inside the temp root");
      assert.ok(dirs.agentDir.startsWith(root), "the agent dir is inside the temp root");
      assert.ok(root.startsWith(tmpdir()), "the temp root is under os.tmpdir()");
    } finally {
      rmSync(dirs.root, { recursive: true, force: true });
    }
  });
});
