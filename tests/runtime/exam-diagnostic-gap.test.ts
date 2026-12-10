/**
 * S-186 runtime — the diagnosis reaches remediation, the retest names its own
 * skill, and the answer notice drops the bracket.
 *
 * A confirmed or contested diagnosis in a diagnostic training appends an S-72
 * gap event for the missed skill (`reason: "exam_diagnostic"`), so the very next
 * `/remediate <skill>` opens it. A retest is skipped when the drawn question no
 * longer carries the gap's skill. The learner-facing notice reads
 * "resposta registrada: B", never "[resposta registrada: B] registrada.".
 */
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, it } from "node:test";

import type { Harness } from "../../src/core/controller.ts";
import {
  type DiagnosticStepState,
  nextDiagnosticStep,
  type QuestionMeta,
  readExamParameters,
} from "../../src/core/exam.ts";
import type { Diagnosis, Target } from "../../src/core/types.ts";
import type { QuestionBankInput, SqliteEvidenceStore } from "../../src/state/evidence-store.ts";
import type { SqliteLearnerStore } from "../../src/state/learner-store.ts";

const BANK_ID = "treino-ecomp-2019";
const SKILL = "dhkl-cubic";

const BANK: QuestionBankInput = {
  bankId: BANK_ID,
  origin: "official",
  board: "INEP/ENADE",
  year: 2019,
  questions: [
    {
      questionId: "q-1",
      statement: "O que a chave primária garante em uma tabela?",
      kind: "multiple_choice",
      options: ["unicidade da linha", "ordem física"],
      key: "A",
      skills: [SKILL],
    },
    {
      questionId: "q-2",
      statement: "Qual restrição impede valores nulos?",
      kind: "multiple_choice",
      options: ["NOT NULL", "ORDER BY"],
      key: "A",
      skills: [SKILL],
    },
    {
      questionId: "q-3",
      statement: "O que uma chave estrangeira referencia?",
      kind: "multiple_choice",
      options: ["outra tabela", "um índice invertido"],
      key: "A",
      skills: [SKILL],
    },
    {
      questionId: "q-4",
      statement: "Para que serve um índice?",
      kind: "multiple_choice",
      options: ["acelerar buscas", "apagar tuplas"],
      key: "A",
      skills: [SKILL],
    },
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

type HookHandler = (event: unknown, ctx: unknown) => Promise<unknown> | unknown;

interface FakeRuntime {
  pi: {
    registerCommand(name: string, definition: CommandDefinition): void;
    on(event: string, handler: HookHandler): void;
    sendUserMessage(text: string): void;
    sendMessage(message: Record<string, unknown>, options?: Record<string, unknown>): void;
  };
  paths: Paths;
  store: SqliteLearnerStore;
  evidence: SqliteEvidenceStore;
  session: { harness: Harness; target: Target } | null;
  exploring: { since: string; topic?: string } | null;
  refreshUi(ctx: unknown): void;
}

interface StoresModule {
  resolveDataPaths(env: Record<string, string | undefined>): Paths;
  openStores(paths: Paths): { store: SqliteLearnerStore; evidence: SqliteEvidenceStore };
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

async function openRuntime(): Promise<RuntimeHandles> {
  const dir = mkdtempSync(join(tmpdir(), "learning-os-s186-runtime-"));
  const stores = await loadModule<StoresModule>("stores.ts");
  const paths = stores.resolveDataPaths({
    LEARNING_OS_DATA_DIR: dir,
    LEARNING_OS_PROFILE_DIR: dir,
  });
  const handles = stores.openStores(paths);
  handles.evidence.addBank(BANK);

  const commands = new Map<string, CommandDefinition>();
  const handlers = new Map<string, HookHandler[]>();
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
    paths,
    store: handles.store,
    evidence: handles.evidence,
    session: null,
    exploring: null,
    refreshUi: () => {},
  };

  (await loadModule<RegisterModule>("commands/study.ts")).register(rt);
  (await loadModule<AdaptiveModule>("commands/adaptive/index.ts")).registerAdaptiveCommands(rt);

  return {
    rt,
    commands,
    handlers,
    ui: captureUi(),
    close() {
      handles.store.close();
      handles.evidence.close();
      rmSync(dir, { recursive: true, force: true });
    },
  };
}

function command(commands: Map<string, CommandDefinition>, name: string): CommandDefinition {
  const definition = commands.get(name);
  assert.ok(definition, `/${name} is registered`);
  return definition;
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

function attached(rt: FakeRuntime): { harness: Harness; target: Target } {
  const session = rt.session;
  assert.ok(session, "a session is attached");
  return session;
}

function diagnosticState(rt: FakeRuntime) {
  const parameters = readExamParameters(attached(rt).target.publicParameters);
  assert.ok(parameters, "the target carries the exam parameters");
  assert.equal(parameters.mode, "diagnostic");
  assert.ok(parameters.diagnostic, "the diagnostic state is persisted");
  return { parameters, diagnostic: parameters.diagnostic };
}

describe("S-186 runtime — diagnostic gap and retest", () => {
  it("a contested diagnosis records a gap that /remediate opens", async () => {
    const handle = await openRuntime();
    try {
      const { rt, commands, handlers, ui } = handle;
      await command(commands, "exam").handler(`${BANK_ID} --n 2 --diagnostic`, ui.ctx);

      const started = diagnosticState(rt);
      const missed = started.diagnostic.drawn[0];
      assert.ok(missed);

      assert.equal(await submitText(handlers, "B", ui.ctx), null);
      assert.equal(diagnosticState(rt).diagnostic.phase, "diagnose");

      await command(commands, "exam").handler("contest sem_modelo", ui.ctx);
      const contested = diagnosticState(rt).diagnostic;
      assert.equal(contested.phase, "remediate");
      assert.equal(contested.gaps[0]?.skill, SKILL);
      assert.equal(contested.gaps[0]?.diagnosis, "sem_modelo");

      const events = rt.store.listGapEvents();
      const opened = events.filter((event) => event.kind === "opened");
      assert.equal(opened.length, 1, "the contested diagnosis records one gap event");
      assert.equal(opened[0]?.skill, SKILL);
      assert.equal(opened[0]?.diagnosis, "sem_modelo");
      assert.equal(opened[0]?.reason, "exam_diagnostic", "the diagnostic training is the origin");
      assert.equal(opened[0]?.attemptIds.length, 1, "the missed attempt supports the gap");

      await command(commands, "remediate").handler(SKILL, ui.ctx);
      const remediation = rt.store.listRemediations()[0];
      assert.ok(remediation, "the remediation opened from the diagnostic gap");
      assert.equal(remediation.skill, SKILL);
      assert.equal(remediation.diagnosis, "sem_modelo");
      assert.deepEqual(remediation.gapAttemptIds, opened[0]?.attemptIds);
      assert.ok(rt.session?.target.targetId.includes("-rem-"), "a derived closed retest is attached");
      assert.equal(rt.session?.harness.snapshot().hintLevel, "none");
    } finally {
      handle.close();
    }
  });

  it("a retest never draws a question without the gap's skill", () => {
    const bank: QuestionMeta[] = [
      { questionId: "q-missed", origin: "official", kind: "multiple_choice", statement: "a", skills: [SKILL] },
      {
        questionId: "q-retest",
        origin: "official",
        kind: "multiple_choice",
        statement: "b",
        skills: [SKILL],
      },
      { questionId: "q-demux", origin: "official", kind: "multiple_choice", statement: "c", skills: ["ce_circuitos"] },
    ];
    const state: DiagnosticStepState & {
      asked: string[];
      gaps: {
        questionId: string;
        skill: string;
        diagnosis: Diagnosis;
        retestQuestionId: string | null;
        retestOk: boolean | null;
      }[];
    } = {
      drawn: ["q-missed"],
      answered: { "q-missed": false },
      phase: "retest",
      current: "q-demux",
      asked: ["q-missed"],
      gaps: [
        {
          questionId: "q-missed",
          skill: SKILL,
          diagnosis: "sem_modelo",
          retestQuestionId: "q-demux",
          retestOk: null,
        },
      ],
    };

    const step = nextDiagnosticStep(state, bank);
    assert.notEqual(step.kind, "retest", "a mismatched question is never a retest");
    if (step.kind === "retest") assert.equal(step.questionId, "q-demux");
    assert.ok(step.kind === "done" || step.kind === "ask", "the training moves on instead");

    const matching: typeof state = {
      ...state,
      current: "q-retest",
      gaps: [
        {
          questionId: "q-missed",
          skill: SKILL,
          diagnosis: "sem_modelo",
          retestQuestionId: "q-retest",
          retestOk: null,
        },
      ],
    };
    const allowed = nextDiagnosticStep(matching, bank);
    assert.equal(allowed.kind, "retest");
    if (allowed.kind === "retest") {
      assert.equal(allowed.questionId, "q-retest", "the current question carries the gap's skill");
      assert.equal(allowed.skill, SKILL);
    }
  });

  it("the answer notice reads resposta registrada: A", async () => {
    const handle = await openRuntime();
    try {
      const { commands, handlers, ui } = handle;
      await command(commands, "exam").handler(`${BANK_ID} --n 2 --diagnostic`, ui.ctx);
      assert.equal(await submitText(handlers, "B", ui.ctx), null);

      const answerNotices = ui.notifications.filter((message) => message.includes("resposta registrada"));
      assert.ok(answerNotices.length > 0, "the learner sees the recorded answer");
      assert.ok(
        answerNotices.some((message) => message.includes("resposta registrada: B")),
        "the notice names the recorded letter",
      );
      assert.ok(
        answerNotices.every((message) => !message.includes("[resposta registrada")),
        "the bracket form is gone",
      );
    } finally {
      handle.close();
    }
  });
});
