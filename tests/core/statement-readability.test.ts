/**
 * S-196 — a question is visual when its extracted text cannot be read.
 *
 * The ENADE 2019 Q02 concrete poem arrives from the legacy fixture as a run of
 * single letters. An ordinary statement with a formula must stay readable, so
 * the check never turns prose into a picture just because it mentions symbols.
 */
import assert from "node:assert/strict";
import { describe, it } from "node:test";

import {
  isUnreadableStatement,
  isVisualStatement,
  statementReadability,
} from "../../src/core/statement-readability.ts";

const CONCRETE_POEM =
  "b a p b o a a w m u n d o q r s t Qual é a leitura do poema visual? " +
  "[… figuras/tabelas: ver prova original, p. 12]";

describe("S-196 — statement readability", () => {
  it("the concrete-poem statement of ENADE 2019 Q02 is unreadable", () => {
    assert.equal(isUnreadableStatement(CONCRETE_POEM), true);
    assert.equal(isVisualStatement(CONCRETE_POEM), true);

    const readability = statementReadability(CONCRETE_POEM);
    assert.ok(readability.oneLetterTokens >= 12);
    assert.ok(readability.dictionaryShare < 0.6);
    assert.equal(readability.hasOriginalPageMarker, true);
    assert.equal(readability.visual, true);
  });

  it("an ordinary statement with formulas is readable", () => {
    const statement =
      "A força resultante é F = m · a, em que m é a massa e a a aceleração do corpo. " +
      "Calcule o valor de F quando m = 2 kg e a = 3 m/s².";

    assert.equal(isUnreadableStatement(statement), false);
    assert.equal(isVisualStatement(statement), false);

    const readability = statementReadability(statement);
    assert.ok(readability.oneLetterRun < 12);
    assert.ok(readability.dictionaryShare >= 0.6);
    assert.equal(readability.readable, true);
    assert.equal(readability.visual, false);
  });

  it("the extractor's needsFigure flag makes the question visual", () => {
    assert.equal(isVisualStatement("A figura mostra um circuito.", true), true);
    assert.equal(statementReadability("A figura mostra um circuito.", { needsFigure: true }).needsFigure, true);
  });
});
