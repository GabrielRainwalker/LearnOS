/**
 * S-129 — the style profile `/bank generate` imitates.
 *
 * The reference questions cover the three formats the product recognizes: a
 * direct question, the "avalie as afirmações" family and the assertion-reason
 * pair. The profile must count each one and never confuse them.
 */
import assert from "node:assert/strict";
import { describe, it } from "node:test";

import { ASSERTION_REASON_OPTIONS, analyzeStyle } from "../../src/ingestion/style-profile.ts";

const ASSERTION_REASON =
  "Considere as asserções I e II a seguir e a relação proposta entre elas. " +
  "I. A difração de raios X depende do espaçamento entre os planos atômicos. " +
  "PORQUE II. A lei de Bragg relaciona o ângulo de incidência ao espaçamento da rede cristalina.";

const STATEMENTS =
  "Avalie as afirmações a seguir. " +
  "I. A lei de Bragg relaciona o ângulo de difração e o espaçamento entre planos. " +
  "II. O índice de Miller (111) tem três índices inteiros. " +
  "III. O fator de estrutura depende dos átomos presentes na célula unitária.";

const DIRECT = "Qual é a lei de Bragg para um cristal cúbico?";

const OPTIONS = [
  "Primeira alternativa.",
  "Segunda alternativa.",
  "Terceira alternativa.",
  "Quarta alternativa.",
  "Quinta alternativa.",
];

describe("S-129 style profile", () => {
  it("analyzeStyle detects the assertion-reason and statements formats", () => {
    const style = analyzeStyle([
      { statement: ASSERTION_REASON, options: [...ASSERTION_REASON_OPTIONS], skills: ["difracao"] },
      { statement: STATEMENTS, options: OPTIONS, skills: ["bragg", "difracao"] },
      { statement: DIRECT, options: OPTIONS, skills: ["bragg"] },
    ]);

    assert.equal(style.formats.assertion_reason, 1, "the assertion-reason format is recognized");
    assert.equal(style.formats.statements, 1, "the avalie-as-afirmações format is recognized");
    assert.equal(style.formats.direct, 1, "the direct question is the fallback");
    assert.equal(style.optionsPerQuestion, 5);
    assert.deepEqual(style.skills, { bragg: 2, difracao: 2 });
  });
});
