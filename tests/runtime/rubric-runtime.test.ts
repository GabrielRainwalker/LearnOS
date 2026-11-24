/**
 * S-99 runtime — `/rubric` with a stub rubric helper.
 *
 * The Pi host is the small fake used by the other runtime tests; the harness,
 * SQLite stores and the adaptive command are real. The helper is scripted, so
 * the test can assert the exact request it received and that no slot, attempt
 * or diagnosis changed.
 */
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { describe, it } from "node:test";

import { Harness } from "../../src/core/controller.ts";
import type { Target } from "../../src/core/types.ts";
import { languageEnPack } from "../../src/packs/language-en/index.ts";
import type { SqliteEvidenceStore } from "../../src/state/evidence-store.ts";
import type { SqliteLearnerStore } from "../../src/state/learner-store.ts";

const ANSWER = "Plants use sunlight to make sugar, I think.";
const TARGET: Target = {
  targetId: "en-vocab-science",
  statement: "Dizer em inglês o termo que cada definição descreve, com a fonte fechada.",
  domainId: languageEnPack.id,
  domainVersion: languageEnPack.version,
  retention: "fluente",
  requiredSlots: ["closed_production", "new_item_execution", "later_retrieval"],
  hiddenCues: ["photosynthesis"],
  publicParameters: {
    kind: "vocabulary",
    prompt: "Processo pelo qual as plantas transformam luz em energia química.",
    lang: "pt",
  },
};

const SCORES = {
  rubricId: "writing-basic",
  scores: [
    { criterionId: "task", score: 2, justification: "Responde à proposta, mesmo com imprecisão." },
    { criterionId: "organization", score: 1, justification: "Ordem parcial; falta um fecho." },
    { criterionId: "language", score: 2, justification: "Poucos desvios para o nível." },
  ],
};

interface Paths {
  dataDir: string;
  profile: string;
  dir: string;
  learnerDb: string;
  evidenceDb: string;
  sourcesDir: string;
  figuresDir: string;
  notesDir: string;
  backupsDir: string;
  catalogDir: string;
  profileLocked: boolean;
}

interface CommandDefinition {
  description?: string;
  handler(args: string | undefined, ctx: unknown): Promise<void>;
}

interface FakeRuntime {
  pi: {
    registerCommand(name: string, definition: CommandDefinition): void;
    on(event: string, handler: (event: unknown, ctx: unknown) => unknown): void;
    sendUserMessage(text: string): void;
  };
  paths: Paths;
  store: SqliteLearnerStore;
  evidence: SqliteEvidenceStore;
  session: { harness: Harness; target: Target } | null;
  refreshUi(ctx: unknown): void;
}

interface StoresModule {
  resolveDataPaths(env: Record<string, string | undefined>): Paths;
  openStores(paths: Paths): { store: SqliteLearnerStore; evidence: SqliteEvidenceStore };
}

interface AdaptiveModule {
  registerAdaptiveCommands(rt: FakeRuntime): void;
}

interface StubHelper {
  readonly calls: number;
  readonly requests: unknown[];
  readonly ctx: unknown;
  readonly notifications: string[];
}

async function loadModule<T>(path: string): Promise<T> {
  const url = new URL(`../../extensions/learning-os/${path}`, import.meta.url).href;
  return (await import(url)) as T;
}

function stubRubric(text = JSON.stringify(SCORES), provider = "stub", modelId = "rubric"): StubHelper {
  const requests: unknown[] = [];
  const notifications: string[] = [];
  let calls = 0;
  const model = {
    provider,
    id: modelId,
    api: "stub-rubric",
    name: "Stub rubric helper",
    cost: { input: 1, output: 2, cacheRead: 0, cacheWrite: 0 },
  };

  const ctx = {
    hasUI: false,
    cwd: process.cwd(),
    ui: {
      setStatus: () => {},
      setWidget: () => {},
      notify: (message: string) => {
        notifications.push(message);
      },
    },
    modelRegistry: {
      find(candidateProvider: string, candidateModel: string) {
        return candidateProvider === provider && candidateModel === modelId ? model : undefined;
      },
      async complete(_model: unknown, context: unknown) {
        calls += 1;
        requests.push(structuredClone(context));
        return {
          role: "assistant",
          api: model.api,
          provider,
          model: modelId,
          content: [{ type: "text", text }],
          usage: {
            input: 100,
            output: 50,
            cacheRead: 0,
            cacheWrite: 0,
            totalTokens: 150,
            cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0.25 },
          },
          stopReason: "stop",
          timestamp: Date.now(),
        };
      },
    },
  };

  return {
    get calls() {
      return calls;
    },
    requests,
    ctx,
    notifications,
  };
}

/** An exercise with one recorded attempt; after submission the closed attempt is over. */
function attachedRecordedAttempt(rt: FakeRuntime, sessionId: string, production = ANSWER): Harness {
  const harness = Harness.begin(languageEnPack, rt.store, sessionId, TARGET);
  harness.closeSource();
  harness.submitAttempt(production);
  rt.session = { harness, target: TARGET };
  return harness;
}

function command(commands: Map<string, CommandDefinition>, name: string): CommandDefinition {
  const definition = commands.get(name);
  assert.ok(definition, `/${name} is registered`);
  return definition;
}

async function withRuntime(
  run: (context: { rt: FakeRuntime; commands: Map<string, CommandDefinition> }) => Promise<void>,
): Promise<void> {
  const dir = mkdtempSync(join(tmpdir(), "learnos-rubric-runtime-"));
  const stores = await loadModule<StoresModule>("stores.ts");
  const paths = stores.resolveDataPaths({
    LEARNING_OS_DATA_DIR: dir,
    LEARNING_OS_PROFILE_DIR: dir,
  });
  const handles = stores.openStores(paths);

  const commands = new Map<string, CommandDefinition>();
  const rt: FakeRuntime = {
    pi: {
      registerCommand(name, definition) {
        commands.set(name, definition);
      },
      on() {},
      sendUserMessage() {},
    },
    paths,
    store: handles.store,
    evidence: handles.evidence,
    session: null,
    refreshUi: () => {},
  };

  (await loadModule<AdaptiveModule>("commands/adaptive/index.ts")).registerAdaptiveCommands(rt);

  try {
    await run({ rt, commands });
  } finally {
    handles.store.close();
    handles.evidence.close();
    rmSync(dir, { recursive: true, force: true });
  }
}

function usageRows(learnerDb: string): Array<Record<string, unknown>> {
  const db = new DatabaseSync(learnerDb);
  try {
    return db.prepare("SELECT task, provider, model, cost_usd FROM model_usage ORDER BY id").all();
  } finally {
    db.close();
  }
}

function updateRefused(learnerDb: string): boolean {
  const db = new DatabaseSync(learnerDb);
  try {
    db.prepare("UPDATE rubric_feedback SET label = 'oficial'").run();
    return false;
  } catch (error) {
    return error instanceof Error && /append-only/.test(error.message);
  } finally {
    db.close();
  }
}

describe("S-99 runtime — /rubric", () => {
  it("/rubric stores formative feedback and fills no slot", async () => {
    await withRuntime(async ({ rt, commands }) => {
      const helper = stubRubric();
      const harness = attachedRecordedAttempt(rt, "s-rubric-formative");
      const before = harness.snapshot();

      await command(commands, "rubric").handler("--model stub/rubric", helper.ctx);
      await command(commands, "rubric").handler("writing-basic", helper.ctx);

      assert.equal(helper.calls, 1, "one completion");
      const after = harness.snapshot();
      assert.deepEqual(after.slots, before.slots, "a model's grade never fills a slot");
      assert.equal(after.attempts.length, before.attempts.length, "feedback is not an attempt");
      assert.equal(after.attempts[0]?.verification?.ok, false, "the recorded attempt still fails its verifier");
      assert.equal(after.lastDiagnosis, before.lastDiagnosis, "feedback changes no diagnosis");
      assert.equal(after.phase, before.phase, "feedback changes no phase");

      const feedback = rt.store.listRubricFeedback();
      assert.equal(feedback.length, 1, "the grade is stored");
      assert.equal(feedback[0]?.label, "formativa");
      assert.equal(feedback[0]?.rubricId, "writing-basic");
      assert.equal(feedback[0]?.total, 5);
      assert.equal(feedback[0]?.max, 6);
      assert.equal(feedback[0]?.attemptId, before.attempts[0]?.attemptId);
      assert.equal(feedback[0]?.answer, ANSWER);
      assert.equal(updateRefused(rt.paths.learnerDb), true, "rubric feedback is append-only");

      const message = helper.notifications.at(-1) ?? "";
      assert.match(message, /Tarefa: 2\/2/);
      assert.match(message, /Organização: 1\/2/);
      assert.match(message, /Responde à proposta/);
      assert.match(message, /nota: 5\/6 \(formativa — não oficial\)/);
    });
  });

  it("/rubric is refused during a closed attempt", async () => {
    await withRuntime(async ({ rt, commands }) => {
      const helper = stubRubric();
      const harness = Harness.begin(languageEnPack, rt.store, "s-rubric-closed", TARGET);
      harness.closeSource();
      rt.session = { harness, target: TARGET };

      await command(commands, "rubric").handler("--model stub/rubric", helper.ctx);
      await command(commands, "rubric").handler("writing-basic", helper.ctx);

      assert.equal(helper.calls, 0, "feedback before production would be a hint, so no call is made");
      assert.equal(harness.snapshot().attempts.length, 0, "no attempt is recorded");
      assert.deepEqual(rt.store.listRubricFeedback(), [], "no feedback is stored");
      assert.equal(usageRows(rt.paths.learnerDb).length, 0, "no paid call reached the ledger");
      assert.match(helper.notifications.at(-1) ?? "", /tentativa fechada/);
    });
  });

  it("the helper request contains the rubric and the learner text only", async () => {
    await withRuntime(async ({ rt, commands }) => {
      const helper = stubRubric();
      attachedRecordedAttempt(rt, "s-rubric-request");

      await command(commands, "rubric").handler("--model stub/rubric", helper.ctx);
      await command(commands, "rubric").handler("writing-basic", helper.ctx);

      assert.equal(helper.requests.length, 1, "one request");
      const request = helper.requests[0] as {
        messages?: Array<{ role?: string; content?: string }>;
      };
      assert.deepEqual(Object.keys(request), ["messages"], "nothing but the messages is sent");
      assert.equal(request.messages?.length, 1, "one user message");
      const message = request.messages?.[0];
      assert.equal(message?.role, "user");
      assert.equal(typeof message?.content, "string", "the prompt is text");
      const prompt = message?.content ?? "";

      assert.ok(prompt.includes(ANSWER), "the learner's written answer is graded");
      assert.ok(prompt.includes("writing-basic"), "the rubric is part of the prompt");
      assert.ok(prompt.includes("Tarefa") && prompt.includes("Organização") && prompt.includes("Língua"));
      assert.ok(!prompt.includes(TARGET.statement), "the target statement never reaches the helper");
      assert.ok(!prompt.includes("photosynthesis"), "the expected answer and hidden cue stay out");
      assert.ok(!prompt.includes("Processo pelo qual"), "the source text stays out");

      const rows = usageRows(rt.paths.learnerDb);
      assert.equal(rows.length, 1, "the helper call is in the ledger");
      assert.equal(rows[0]?.task, "other");
      assert.equal(rows[0]?.provider, "stub");
      assert.equal(rows[0]?.model, "rubric");
    });
  });
});
