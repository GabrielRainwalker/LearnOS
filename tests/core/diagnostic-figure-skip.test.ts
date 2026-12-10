/**
 * S-194 — a diagnostic question that depends on a figure the bank does not
 * carry is not put in front of the learner.
 *
 * Legacy ENADE banks extracted a concrete poem as a run of single letters, and
 * the statement ends with the marker "ver prova original, p. N". The selection
 * keeps the question when the bank has a figure asset (S-128) or a known source
 * PDF page; otherwise it skips it and the start notice says how many were
 * skipped. The displayed statement drops the meaningless single-letter run.
 */
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, it } from "node:test";

import type { Harness } from "../../src/core/controller.ts";
import { readExamParameters, selectDiagnosticQuestions } from "../../src/core/exam.ts";
import { type QuestionBankInput, SqliteEvidenceStore } from "../../src/state/evidence-store.ts";
import { SqliteLearnerStore } from "../../src/state/learner-store.ts";

const MARKER = "[… figuras/tabelas: ver prova original, p. 12]";

function statementBefore(run: string): string {
  return `${run} ${MARKER}`;
}

describe("S-194 — diagnostic questions that depend on a figure", () => {
  it("a figure question with an asset is kept and exposes the asset", () => {
    const selection = selectDiagnosticQuestions([
      {
        questionId: "q-enade-2019-02",
        statement: statementBefore("Qual é a interpretação do poema visual acima?"),
        figureIds: ["enade-2019-q02-f1"],
        sourceAvailable: false,
      },
    ]);

    assert.equal(selection.skipped.length, 0);
    assert.equal(selection.notice, null);
    assert.equal(selection.kept.length, 1);
    assert.equal(selection.kept[0]?.questionId, "q-enade-2019-02");
    assert.deepEqual(selection.kept[0]?.figureIds, ["enade-2019-q02-f1"]);
    assert.equal(selection.kept[0]?.page, 12);
  });

  it("a figure question with only the page marker exposes the page number", () => {
    const selection = selectDiagnosticQuestions([
      {
        questionId: "q-enade-2019-02",
        statement: statementBefore("A figura mostra um circuito."),
        figureIds: [],
        sourceAvailable: true,
      },
    ]);

    assert.equal(selection.skipped.length, 0);
    assert.equal(selection.notice, null);
    assert.deepEqual(selection.kept[0]?.figureIds, []);
    assert.equal(selection.kept[0]?.page, 12, "the marker names the page to render");
  });

  it("a figure question with neither is skipped and counted in the start notice", () => {
    const selection = selectDiagnosticQuestions([
      {
        questionId: "q-enade-2019-02",
        statement: statementBefore("A figura mostra um circuito."),
        figureIds: [],
        sourceAvailable: false,
      },
      {
        questionId: "q-normal",
        statement: "Em um banco relacional, o que a chave primária garante?",
        figureIds: [],
        sourceAvailable: false,
      },
    ]);

    assert.deepEqual(
      selection.kept.map((question) => question.questionId),
      ["q-normal"],
    );
    assert.deepEqual(selection.skipped, ["q-enade-2019-02"]);
    assert.equal(selection.notice, "1 questão pulada: depende de figura que o banco não tem");
  });

  it("single-letter runs before the marker are dropped from the displayed statement", () => {
    const run = "b a p b o a a w m u n d o q r s t";
    const selection = selectDiagnosticQuestions([
      {
        questionId: "q-enade-2019-02",
        statement: statementBefore(run),
        figureIds: ["enade-2019-q02-f1"],
      },
    ]);

    const displayed = selection.kept[0]?.statement ?? "";
    assert.doesNotMatch(displayed, /\bb a p b o a a w\b/, "the concrete poem is not printed");
    assert.doesNotMatch(displayed, /^(?:\S\s){11,}\S/, "no run of twelve or more single letters survives");
    assert.match(displayed, /ver prova original, p\. 12/, "the marker still names the original page");
  });
});

/** S-194 — a bank whose legacy question depends on a figure the bank does not hold. */
const FIGURE_BANK: QuestionBankInput = {
  bankId: "enade-2019",
  origin: "official",
  board: "INEP",
  year: 2019,
  questions: [
    {
      questionId: "q-figure",
      statement: `b a p b o a a w m u n d o q r s t Qual é a leitura do poema visual? ${MARKER}`,
      kind: "multiple_choice",
      options: ["A", "B", "C", "D", "E"],
      key: "A",
      skills: ["interpretacao"],
    },
    {
      questionId: "q-normal",
      statement: "Em um banco relacional, o que a chave primária garante?",
      kind: "multiple_choice",
      options: ["unicidade", "ausência de índices", "nada", "tudo", "depende"],
      key: "A",
      skills: ["banco-de-dados"],
    },
  ],
};

interface CommandDefinition {
  handler(args: string | undefined, ctx: unknown): Promise<void>;
}

interface ExamRuntime {
  pi: {
    registerCommand(name: string, definition: CommandDefinition): void;
    on(event: string, handler: (event: unknown, ctx: unknown) => unknown): void;
    sendUserMessage(text: string): void;
    sendMessage(message: unknown, options?: unknown): void;
  };
  paths: { figuresDir: string };
  store: SqliteLearnerStore;
  evidence: SqliteEvidenceStore;
  session: { harness: Harness; target: { publicParameters: Record<string, unknown> } } | null;
  exploring: null;
  refreshUi(ctx: unknown): void;
}

/**
 * The pure function alone would let the skip rule rot: this drives the real
 * `/exam --diagnostic` command, so the draw the learner actually gets is the
 * one asserted here.
 */
describe("S-194 — the diagnostic draw skips figure-dependent questions", () => {
  it("the real /exam --diagnostic draw skips the question and reports it", async () => {
    const figuresDir = mkdtempSync(join(tmpdir(), "learning-os-s194-figures-"));
    const store = new SqliteLearnerStore(":memory:");
    const evidence = new SqliteEvidenceStore(":memory:");
    const notifications: string[] = [];
    try {
      evidence.addBank(FIGURE_BANK);
      const commands = new Map<string, CommandDefinition>();
      const rt: ExamRuntime = {
        pi: {
          registerCommand(name, definition) {
            commands.set(name, definition);
          },
          on: () => {},
          sendUserMessage: () => {},
          sendMessage: () => {},
        },
        paths: { figuresDir },
        store,
        evidence,
        session: null,
        exploring: null,
        refreshUi: () => {},
      };
      const adaptive = (await import(
        new URL("../../extensions/learning-os/commands/adaptive/index.ts", import.meta.url).href
      )) as {
        registerAdaptiveCommands(runtime: ExamRuntime): void;
      };
      adaptive.registerAdaptiveCommands(rt);

      const exam = commands.get("exam");
      assert.ok(exam, "/exam is registered");
      const ctx = {
        hasUI: false,
        cwd: process.cwd(),
        ui: {
          setStatus: () => {},
          setWidget: () => {},
          notify: (message: string) => notifications.push(message),
        },
      };
      await exam.handler("enade-2019 --n 2 --diagnostic", ctx);

      const parameters = readExamParameters(rt.session?.target.publicParameters ?? {});
      assert.ok(parameters, "the diagnostic session started");
      assert.equal(parameters.mode, "diagnostic");
      assert.deepEqual(parameters.diagnostic?.drawn, ["q-normal"], "the figure question never enters the training");
      assert.ok(
        notifications.some((message) => message.includes("1 questão pulada: depende de figura que o banco não tem")),
        "the session-start notice reports the skip",
      );
      assert.ok(
        notifications.some((message) => message.includes("q-normal") || message.includes("chave primária")),
        "the first kept question is the one put in front of the learner",
      );
    } finally {
      store.close();
      evidence.close();
      rmSync(figuresDir, { recursive: true, force: true });
    }
  });
});
