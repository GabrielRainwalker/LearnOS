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
import { describe, it } from "node:test";

import { selectDiagnosticQuestions } from "../../src/core/exam.ts";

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
