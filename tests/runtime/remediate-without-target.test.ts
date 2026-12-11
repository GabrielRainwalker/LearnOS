/**
 * S-190 runtime — a diagnostic gap whose skill has no catalog target is
 * remediated on the missed question itself.
 *
 * `/remediate <skill>` normally derives an item from the catalog target that
 * carries the skill. When there is none (a "Formação Geral" skill, for one), the
 * remediation runs on the question the learner missed in the diagnostic
 * training: the tutor walks through the bank's `padrão de resposta` when it has
 * one, or through its own explanation, labelled as such. This remediation never
 * fills a slot and closes with "entendi" from the learner.
 */
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, it } from "node:test";

import type { Harness } from "../../src/core/controller.ts";
import { readExamParameters } from "../../src/core/exam.ts";
import type { Target } from "../../src/core/types.ts";
import type { QuestionBankInput, SqliteEvidenceStore } from "../../src/state/evidence-store.ts";
import type { SqliteLearnerStore } from "../../src/state/learner-store.ts";

/** A skill the repository catalogs do not carry, like the ENADE "Formação Geral". */
const SKILL = "fg_formacao_geral";
const RUBRIC_ID = "padrao-fg-2019";

const DISCURSIVE_BANK: QuestionBankInput = {
  bankId: "treino-fg-2019",
  origin: "official",
  board: "INEP/ENADE",
  year: 2019,
  rubrics: [
    {
      rubricId: RUBRIC_ID,
      official: false,
      criteria: [
        {
          id: "c1",
          title: "Chave primária",
          levels: [
            { score: 0, descriptor: "não menciona unicidade" },
            { score: 2, descriptor: "explica que a chave primária identifica cada linha" },
          ],
        },
      ],
    },
  ],
  questions: [
    {
      questionId: "q-fg-d1",
      statement: "Explique o papel da chave primária em uma tabela relacional.",
      kind: "discursive",
      rubricId: RUBRIC_ID,
      skills: [SKILL],
    },
    {
      questionId: "q-fg-d2",
      statement: "Explique o que uma chave estrangeira referencia.",
      kind: "discursive",
      rubricId: RUBRIC_ID,
      skills: [SKILL],
    },
  ],
};

/** Objective questions carry a key but no commented resolution. */
const OBJECTIVE_BANK: QuestionBankInput = {
  bankId: "treino-fg-objetiva",
  origin: "official",
  board: "INEP/ENADE",
  year: 2019,
  questions: [
    {
      questionId: "q-fg-o1",
      statement: "O que a chave primária garante em uma tabela?",
      kind: "multiple_choice",
      options: ["unicidade da linha", "ordem física"],
      key: "A",
      skills: [SKILL],
    },
    {
      questionId: "q-fg-o2",
      statement: "Qual restrição impede valores nulos?",
      kind: "multiple_choice",
      options: ["NOT NULL", "ORDER BY"],
      key: "A",
      skills: [SKILL],
    },
    {
      questionId: "q-fg-o3",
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
  /** Every text handed to the tutor through `pi.sendUserMessage`. */
  sent: string[];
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

async function openRuntime(bank: QuestionBankInput): Promise<RuntimeHandles> {
  const dir = mkdtempSync(join(tmpdir(), "learning-os-s190-runtime-"));
  const stores = await loadModule<StoresModule>("stores.ts");
  const paths = stores.resolveDataPaths({
    LEARNING_OS_DATA_DIR: dir,
    LEARNING_OS_PROFILE_DIR: dir,
  });
  const handles = stores.openStores(paths);
  handles.evidence.addBank(bank);

  const commands = new Map<string, CommandDefinition>();
  const handlers = new Map<string, HookHandler[]>();
  const sent: string[] = [];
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
      sendUserMessage: (text: string) => {
        sent.push(text);
      },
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
    sent,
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

/**
 * Runs a diagnostic training up to the confirmed gap of a skill without a
 * catalog target and opens `/remediate <skill>`.
 */
async function remediateMissedQuestion(
  bank: QuestionBankInput,
): Promise<{ handle: RuntimeHandles; missed: string; skill: string }> {
  const handle = await openRuntime(bank);
  const { rt, commands, handlers, ui } = handle;
  await command(commands, "exam").handler(`${bank.bankId} --n 2 --diagnostic`, ui.ctx);

  const started = diagnosticState(rt);
  const missed = started.diagnostic.drawn[0];
  assert.ok(missed, "the training drew its first question");
  assert.equal(await submitText(handlers, "B", ui.ctx), null);
  assert.equal(diagnosticState(rt).diagnostic.phase, "diagnose");

  await command(commands, "exam").handler("confirm", ui.ctx);
  const missedSkill = diagnosticState(rt).diagnostic.gaps[0]?.skill;
  assert.equal(missedSkill, SKILL);

  await command(commands, "remediate").handler(SKILL, ui.ctx);
  return { handle, missed, skill: SKILL };
}

describe("S-190 runtime — remediation without a catalog target", () => {
  it("a skill without catalog targets is remediated on the missed question", async () => {
    const { handle, missed } = await remediateMissedQuestion(DISCURSIVE_BANK);
    try {
      const { rt, ui, sent } = handle;
      assert.ok(
        !ui.notifications.some((message) => message.includes("nenhum alvo do catálogo exercita")),
        "the dead end is gone",
      );

      const question = rt.evidence.getQuestion(missed);
      assert.ok(question, "the missed question is in the bank");
      const session = attached(rt);
      assert.equal(session.harness.snapshot().mode, "diagnostic_training", "the retest stays one command away");
      assert.equal(diagnosticState(rt).diagnostic.phase, "remediate");

      const remediation = rt.store.listRemediations()[0];
      assert.ok(remediation, "the remediation is recorded");
      assert.equal(remediation.skill, SKILL);
      assert.equal(remediation.fromTargetId, missed, "its lineage is the missed question");
      assert.equal(remediation.sessionId, session.harness.snapshot().sessionId);
      assert.equal(remediation.status, "open");
      assert.deepEqual([...remediation.derived.requiredSlots], [], "the remediation requires no slot");

      const notice = ui.notifications.find((message) => message.includes("remediação da questão")) ?? "";
      assert.ok(notice.includes(question.statement), "the guidance names the missed question");
      assert.match(notice, /padrão de resposta/i, "the official resolution is used when the bank has one");
      assert.match(notice, /identifica cada linha/, "the bank's own descriptor reaches the learner");

      const tutor = sent.at(-1) ?? "";
      assert.ok(tutor.includes(question.statement), "the tutor receives the missed question");
      assert.match(tutor, /padrão de resposta/i);
      assert.match(tutor, /entendi/, "the remediation closes on the learner's word");
    } finally {
      handle.close();
    }
  });

  it("question-based remediation fills no slot", async () => {
    const { handle } = await remediateMissedQuestion(DISCURSIVE_BANK);
    try {
      const { rt, handlers, ui } = handle;
      const remediation = rt.store.listRemediations()[0];
      assert.ok(remediation, "the remediation is recorded");
      assert.deepEqual([...remediation.derived.requiredSlots], [], "a question remediation requires no slot");
      assert.ok(!remediation.derived.requiredSlots.includes("closed_production"));

      const before = attached(rt).harness.snapshot();
      assert.deepEqual(before.slots, []);

      // The learner closes the walkthrough; nothing becomes a new attempt or a slot.
      assert.equal(await submitText(handlers, "entendi", ui.ctx), "entendi", "the message is not captured");
      const after = attached(rt).harness.snapshot();
      assert.deepEqual(after.slots, [], "the remediation never fills a slot");
      assert.equal(after.attempts.length, before.attempts.length, "saying entendi is closure, not an attempt");

      const stored = rt.store.load(after.sessionId);
      assert.ok(stored);
      assert.deepEqual(stored.slots, []);
    } finally {
      handle.close();
    }
  });

  it("without an official resolution the tutor explanation is labelled as such", async () => {
    const { handle } = await remediateMissedQuestion(OBJECTIVE_BANK);
    try {
      const { ui, sent } = handle;
      const notice = ui.notifications.at(-1) ?? "";
      assert.match(notice, /explicação do tutor, sem gabarito comentado oficial/);
      assert.doesNotMatch(notice, /padrão de resposta/i);

      const tutor = sent.at(-1) ?? "";
      assert.match(
        tutor,
        /explicação do tutor, sem gabarito comentado oficial/,
        "the tutor is told to label its own explanation",
      );
      assert.doesNotMatch(tutor, /padrão de resposta/i, "there is no official resolution to claim");
    } finally {
      handle.close();
    }
  });
});
