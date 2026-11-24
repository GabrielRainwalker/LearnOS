/**
 * S-105 — rubrics carried by a question bank file.
 *
 * A bank may ship the rubrics its discursive questions name. The S-99 schema
 * applies, and an official rubric is accepted only when the bank itself is
 * official and the notice names that rubric id; every other rubric is
 * formative, however the bank was imported.
 */
import assert from "node:assert/strict";
import { describe, it } from "node:test";

import { parseBankFile } from "../../src/ingestion/question-bank.ts";

const RUBRIC = {
  rubricId: "rub-discursiva",
  official: true,
  criteria: [
    {
      id: "conteudo",
      title: "Conteúdo",
      levels: [
        { score: 0, descriptor: "Não aborda o tema." },
        { score: 2, descriptor: "Aborda o tema com precisão." },
      ],
    },
  ],
};

function bankWith(rubric: Record<string, unknown>, origin: "official" | "ai_generated", rubricIds: string[]) {
  return {
    bankId: "concurso-105",
    origin,
    board: "CEBRASPE",
    year: 2026,
    notice: { title: "Edital 105/2026", rubricIds },
    rubrics: [rubric],
    questions: [
      {
        questionId: "q-disc",
        statement: "Explique o alargamento do pico pelo tamanho de cristalito.",
        kind: "discursive",
        rubricId: "rub-discursiva",
      },
    ],
  };
}

describe("S-105 — bank rubrics", () => {
  it("official is accepted only for a rubric named by an official notice", () => {
    const accepted = parseBankFile(JSON.stringify(bankWith(RUBRIC, "official", ["rub-discursiva"])));
    assert.deepEqual(accepted.problems, [], "an official notice naming the rubric accepts it");
    assert.equal(accepted.bank.rubrics?.length, 1);
    assert.equal(accepted.bank.rubrics?.[0]?.official, true);

    const unnamed = parseBankFile(JSON.stringify(bankWith(RUBRIC, "official", [])));
    assert.equal(
      unnamed.problems.some((problem) => problem.includes("rub-discursiva") && problem.includes("notice")),
      true,
      "official is refused when the notice does not name the rubric",
    );
    assert.equal(unnamed.bank.rubrics?.length ?? 0, 0, "the refused official rubric is not returned");

    const generatedBank = parseBankFile(JSON.stringify(bankWith(RUBRIC, "ai_generated", ["rub-discursiva"])));
    assert.equal(
      generatedBank.problems.some((problem) => problem.includes("rub-discursiva") && problem.includes("official")),
      true,
      "official is refused inside a bank that is not official",
    );
    assert.equal(generatedBank.bank.rubrics?.length ?? 0, 0);

    const formative = { ...RUBRIC, official: false };
    const generatedFormative = parseBankFile(JSON.stringify(bankWith(formative, "ai_generated", ["rub-discursiva"])));
    assert.deepEqual(generatedFormative.problems, [], "a formative rubric needs no official notice");
    assert.equal(generatedFormative.bank.rubrics?.[0]?.official, false);
  });
});
