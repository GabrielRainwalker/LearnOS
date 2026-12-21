/**
 * S-231 runtime — an exercise idle for more than 12 h is suspended.
 *
 * The hooks, the commands, SQLite and `Harness.resume` are real; Pi is a small
 * fake. A simulation is never suspended (S-104 deadline rules stay), a
 * diagnostic training resumes at the same question and marks its next attempt
 * `resumedAfterPause`, and a v18 learner database migrates to 19 without losing
 * its exercises.
 */
import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { describe, it } from "node:test";

import { Harness } from "../../src/core/controller.ts";
import { readExamParameters } from "../../src/core/exam.ts";
import type { Target } from "../../src/core/types.ts";
import { crystallographyPack } from "../../src/packs/crystallography/index.ts";
import { loadMigrations } from "../../src/state/db.ts";
import { type QuestionBankInput, SqliteEvidenceStore } from "../../src/state/evidence-store.ts";
import { SqliteLearnerStore } from "../../src/state/learner-store.ts";

const BANK: QuestionBankInput = {
  bankId: "concurso-2024",
  origin: "official",
  board: "CEBRASPE",
  year: 2024,
  questions: [
    {
      questionId: "q-a",
      statement: "Qual é o ângulo de Bragg para a reflexão (111)?",
      kind: "multiple_choice",
      options: ["21,68°", "31,00°"],
      key: "A",
      skills: ["bragg-law"],
    },
    {
      questionId: "q-b",
      statement: "Calcule 2θ para a reflexão (200).",
      kind: "multiple_choice",
      options: ["25,30°", "50,60°"],
      key: "A",
      skills: ["bragg-law"],
    },
  ],
};

const STUDY_TARGET: Target = {
  targetId: "s-231-study",
  statement: "Sessão de teste S-231",
  domainId: crystallographyPack.id,
  domainVersion: crystallographyPack.version,
  retention: "fluente",
  requiredSlots: ["closed_production", "new_item_execution", "later_retrieval"],
  hiddenCues: [],
  publicParameters: { a_nm: 0.3615, hkl: [1, 1, 1], wavelength_nm: 0.1542, order: 1 },
};

interface DataPaths {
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

type HookHandler = (event: unknown, ctx: unknown) => Promise<unknown> | unknown;

interface FakeRuntime {
  pi: {
    registerCommand(name: string, definition: CommandDefinition): void;
    on(event: string, handler: HookHandler): void;
    sendUserMessage(text: string): void;
    sendMessage(message: unknown, options?: unknown): void;
  };
  paths: DataPaths;
  store: SqliteLearnerStore;
  evidence: SqliteEvidenceStore;
  session: { harness: Harness; target: Target } | null;
  exploring?: { since: string; topic?: string } | null;
  refreshUi(ctx: unknown): void;
}

interface RegisterModule {
  register(rt: FakeRuntime): void;
}

interface AdaptiveModule {
  registerAdaptiveCommands(rt: FakeRuntime): void;
}

interface CapturedUi {
  ctx: unknown;
  notifications: string[];
}

interface RuntimeHandles {
  rt: FakeRuntime;
  commands: Map<string, CommandDefinition>;
  handlers: Map<string, HookHandler[]>;
  ui: CapturedUi;
  close(): void;
}

function pathsFor(dir: string): DataPaths {
  return {
    dataDir: dir,
    profile: "default",
    dir,
    learnerDb: join(dir, "learner.sqlite"),
    evidenceDb: join(dir, "evidence.sqlite"),
    sourcesDir: join(dir, "sources"),
    figuresDir: join(dir, "figures"),
    notesDir: join(dir, "notes"),
    backupsDir: join(dir, "backups"),
    catalogDir: join(dir, "catalog"),
    profileLocked: true,
  };
}

function captureUi(): CapturedUi {
  const notifications: string[] = [];
  return {
    notifications,
    ctx: {
      hasUI: false,
      cwd: process.cwd(),
      ui: {
        setStatus: () => {},
        setWidget: () => {},
        notify: (message: string) => {
          notifications.push(message);
        },
      },
    },
  };
}

async function loadModule<T>(path: string): Promise<T> {
  const url = new URL(`../../extensions/learning-os/${path}`, import.meta.url).href;
  return (await import(url)) as T;
}

async function openRuntime(dir: string, path = join(dir, "learner.sqlite")): Promise<RuntimeHandles> {
  const store = new SqliteLearnerStore(path);
  const evidence = new SqliteEvidenceStore(":memory:");
  evidence.addBank(BANK);
  const commands = new Map<string, CommandDefinition>();
  const handlers = new Map<string, HookHandler[]>();
  const widget = await loadModule<{ refreshUi(rt: FakeRuntime, ctx: unknown): void }>("widget.ts");
  const rt: FakeRuntime = {
    pi: {
      registerCommand(name, definition) {
        commands.set(name, definition);
      },
      on(event, handler) {
        const list = handlers.get(event) ?? [];
        list.push(handler);
        handlers.set(event, list);
      },
      sendUserMessage: () => {},
      sendMessage: () => {},
    },
    paths: pathsFor(dir),
    store,
    evidence,
    session: null,
    exploring: null,
    refreshUi: (ctx) => widget.refreshUi(rt, ctx),
  };
  (await loadModule<RegisterModule>("hooks.ts")).register(rt);
  (await loadModule<RegisterModule>("commands/study.ts")).register(rt);
  (await loadModule<RegisterModule>("commands/study-resume.ts")).register(rt);
  (await loadModule<AdaptiveModule>("commands/adaptive/index.ts")).registerAdaptiveCommands(rt);
  return {
    rt,
    commands,
    handlers,
    ui: captureUi(),
    close() {
      store.close();
      evidence.close();
    },
  };
}

function command(commands: Map<string, CommandDefinition>, name: string): CommandDefinition {
  const definition = commands.get(name);
  assert.ok(definition, `/${name} is registered`);
  return definition;
}

async function runSessionStart(handlers: Map<string, HookHandler[]>, ctx: unknown): Promise<void> {
  for (const handler of handlers.get("session_start") ?? []) await handler({}, ctx);
}

async function submitText(handlers: Map<string, HookHandler[]>, text: string, ctx: unknown): Promise<string | null> {
  let current = text;
  for (const handler of handlers.get("input") ?? []) {
    const result = (await handler({ text: current }, ctx)) as { action?: string; text?: string } | undefined;
    if (result?.action === "handled") return null;
    if (result?.action === "transform") current = result.text ?? current;
  }
  return current;
}

function ageExercise(path: string, sessionId: string, updatedAt: string): void {
  const db = new DatabaseSync(path);
  try {
    db.prepare("UPDATE exercises SET updated_at = ? WHERE session_id = ?").run(updatedAt, sessionId);
  } finally {
    db.close();
  }
}

function suspendedAtOf(store: SqliteLearnerStore, sessionId: string): string | undefined {
  const state = store.load(sessionId) as { suspendedAt?: string } | null;
  return state?.suspendedAt;
}

function attachedSession(rt: FakeRuntime): { harness: Harness; target: Target } {
  const session = rt.session as { harness: Harness; target: Target } | null;
  assert.ok(session, "an exercise is attached");
  return session;
}

function withTempDir(prefix: string, run: (dir: string) => Promise<void>): Promise<void> {
  const dir = mkdtempSync(join(tmpdir(), prefix));
  return run(dir).finally(() => rmSync(dir, { recursive: true, force: true }));
}

describe("S-231 runtime — suspension", () => {
  it("an exercise idle for more than 12 h is suspended at session start and the source becomes visible", async () => {
    await withTempDir("learnos-s231-idle-", async (dir) => {
      const path = join(dir, "learner.sqlite");
      const first = await openRuntime(dir, path);
      let sessionId: string;
      try {
        const harness = Harness.begin(crystallographyPack, first.rt.store, "s-idle-closed", STUDY_TARGET);
        assert.equal(
          harness.acceptTurn({
            phase: "Target",
            actionKind: "attempt",
            instruction: "Apresente a conta com a fonte fechada.",
            sourceVisibility: "visible",
            hintLevel: "none",
            diagnosis: null,
          }).status,
          "accepted",
        );
        sessionId = harness.snapshot().sessionId;
        ageExercise(path, sessionId, new Date(Date.now() - 13 * 60 * 60 * 1000).toISOString());
      } finally {
        first.close();
      }

      const second = await openRuntime(dir, path);
      try {
        await runSessionStart(second.handlers, second.ui.ctx);
        assert.equal(second.rt.session, null, "the idle exercise is detached like /explore");
        assert.ok(suspendedAtOf(second.rt.store, sessionId), "suspended_at is recorded on the exercise row");
        assert.match(
          second.ui.notifications.join("\n"),
          /a sessão de .* estava parada há mais de 12 h e foi suspensa; retome quando quiser/,
        );

        const webState = JSON.parse(readFileSync(join(dir, ".web-state.json"), "utf8")) as {
          sessionId: unknown;
          phase: unknown;
        };
        assert.equal(webState.sessionId, null, "the web state has no active exercise");
        assert.equal(webState.phase, null);

        // With no active exercise the source is no longer closed by the harness.
        const toolCall = second.handlers.get("tool_call")?.[0];
        assert.ok(toolCall);
        const decision = (await toolCall({ toolName: "source_read" }, second.ui.ctx)) as
          | { block?: boolean }
          | undefined;
        assert.equal(decision, undefined, "source reading is available again");
      } finally {
        second.close();
      }
    });
  });

  it("a simulation is never suspended", async () => {
    await withTempDir("learnos-s231-sim-", async (dir) => {
      const path = join(dir, "learner.sqlite");
      const first = await openRuntime(dir, path);
      let sessionId: string;
      try {
        await command(first.commands, "exam").handler("concurso-2024 --n 1 --min 3000", first.ui.ctx);
        assert.ok(first.rt.session);
        sessionId = first.rt.session.harness.snapshot().sessionId;
        assert.equal(first.rt.session.harness.snapshot().mode, "exam_simulation");
        ageExercise(path, sessionId, new Date(Date.now() - 13 * 60 * 60 * 1000).toISOString());
      } finally {
        first.close();
      }

      const second = await openRuntime(dir, path);
      try {
        await runSessionStart(second.handlers, second.ui.ctx);
        assert.equal(suspendedAtOf(second.rt.store, sessionId), undefined, "a simulation is never suspended");
        assert.ok(second.rt.session, "the simulation is restored by the existing S-104 path");
        assert.equal(second.rt.session?.harness.snapshot().sessionId, sessionId);
        assert.equal(second.rt.session?.harness.snapshot().mode, "exam_simulation");
        assert.doesNotMatch(second.ui.notifications.join("\n"), /suspensa/);
      } finally {
        second.close();
      }
    });
  });

  it("a diagnostic training resumes at the same question with resumedAfterPause", async () => {
    await withTempDir("learnos-s231-diag-", async (dir) => {
      const path = join(dir, "learner.sqlite");
      const first = await openRuntime(dir, path);
      let sessionId: string;
      let current: string | null;
      try {
        await command(first.commands, "exam").handler("concurso-2024 --n 2 --diagnostic", first.ui.ctx);
        const session = first.rt.session;
        assert.ok(session, "the diagnostic training started");
        sessionId = session.harness.snapshot().sessionId;
        const parameters = readExamParameters(session.target.publicParameters);
        assert.ok(parameters?.diagnostic);
        current = parameters.diagnostic.current;
        assert.ok(current, "the diagnostic has a current question");
        ageExercise(path, sessionId, new Date(Date.now() - 13 * 60 * 60 * 1000).toISOString());
      } finally {
        first.close();
      }

      const second = await openRuntime(dir, path);
      try {
        await runSessionStart(second.handlers, second.ui.ctx);
        assert.equal(second.rt.session, null, "the idle training is suspended, not auto-restored");
        assert.ok(suspendedAtOf(second.rt.store, sessionId));

        await command(second.commands, "study-resume").handler("", second.ui.ctx);
        const resumed = attachedSession(second.rt);
        assert.ok(resumed, "the suspended diagnostic resumes");
        assert.equal(resumed.harness.snapshot().mode, "diagnostic_training");
        assert.equal(resumed.harness.snapshot().sessionId, sessionId);
        assert.equal(suspendedAtOf(second.rt.store, sessionId), undefined, "the suspension mark is cleared");
        const parameters = readExamParameters(resumed.target.publicParameters);
        assert.equal(parameters?.diagnostic?.current, current, "the same question is still in front of the learner");

        assert.equal(await submitText(second.handlers, "A", second.ui.ctx), null, "the diagnostic answer is recorded");
        const stored = second.rt.store.load(sessionId) as { attempts: Array<{ resumedAfterPause?: boolean }> } | null;
        assert.ok(stored);
        assert.equal(stored.attempts.at(-1)?.resumedAfterPause, true, "the post-pause attempt carries the mark");
      } finally {
        second.close();
      }
    });
  });

  it("a learner database at version 18 migrates to 19 and keeps every exercise", async () => {
    await withTempDir("learnos-s231-migration-", async (dir) => {
      const path = join(dir, "learner.sqlite");
      const legacy = new DatabaseSync(path);
      try {
        legacy.exec("CREATE TABLE migrations (version INTEGER PRIMARY KEY)");
        for (const migration of loadMigrations("learner").filter((entry) => entry.version <= 18)) {
          legacy.exec(migration.sql);
          legacy.prepare("INSERT INTO migrations (version) VALUES (?)").run(migration.version);
        }
        legacy
          .prepare(
            `INSERT INTO exercises
               (session_id, target_json, phase, source_visibility, hint_level, last_diagnosis,
                rejection_streak, current_item_json, item_tainted, retrieval_session_id, mode,
                deadline_at, submitted_at, updated_at)
             VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
          )
          .run(
            "s-v18",
            JSON.stringify(STUDY_TARGET),
            "ClosedAttempt",
            "hidden",
            "none",
            null,
            0,
            JSON.stringify({
              itemId: STUDY_TARGET.targetId,
              publicParameters: STUDY_TARGET.publicParameters,
              kind: "original",
            }),
            0,
            null,
            "study",
            null,
            null,
            "2026-11-01T12:00:00.000Z",
          );
      } finally {
        legacy.close();
      }

      const store = new SqliteLearnerStore(path);
      try {
        const loaded = store.load("s-v18");
        assert.ok(loaded, "the exercise survives the migration");
        assert.equal(loaded.target.targetId, STUDY_TARGET.targetId);
        assert.equal(loaded.phase, "ClosedAttempt");
        assert.equal(loaded.sourceVisibility, "hidden");
      } finally {
        store.close();
      }

      const check = new DatabaseSync(path);
      try {
        const versions = check
          .prepare("SELECT version FROM migrations ORDER BY version")
          .all()
          .map((row) => Number(row.version));
        assert.deepEqual(versions, [1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15, 16, 17, 18, 19, 20, 21]);
        const columns = check
          .prepare("PRAGMA table_info(exercises)")
          .all()
          .map((row) => String(row.name));
        assert.ok(columns.includes("suspended_at"), "exercises.suspended_at exists after migration 19");
        const triggers = check
          .prepare("SELECT name FROM sqlite_master WHERE type = 'trigger'")
          .all()
          .map((row) => String(row.name));
        for (const trigger of ["clock_exercises_ins", "clock_exercises_upd", "clock_exercises_del"]) {
          assert.ok(triggers.includes(trigger), `${trigger} is preserved`);
        }
      } finally {
        check.close();
      }
    });
  });
});
