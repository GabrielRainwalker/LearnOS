/**
 * S-129 — the copy check behind `/bank generate`.
 *
 * A reworded copy keeps almost every five-word sequence and a long literal run,
 * so it is rejected. A new question about the same topic shares vocabulary but
 * neither the sequences nor a long run, so it is accepted.
 */
import assert from "node:assert/strict";
import { describe, it } from "node:test";

import { tooSimilar } from "../../src/ingestion/similarity.ts";

const REFERENCE =
  "A difração de raios X por um cristal segue a lei de Bragg e permite determinar " +
  "o espaçamento entre os planos atômicos da rede cristalina.";

const REWORDED =
  "A difração de raios X por um cristal obedece à lei de Bragg e permite determinar " +
  "o espaçamento entre os planos atômicos da rede cristalina.";

const ORIGINAL = "Explique como o tamanho do cristalito altera a largura dos picos medidos por difração de raios X.";

describe("S-129 similarity", () => {
  it("a reworded copy of a reference statement is too similar", () => {
    assert.equal(tooSimilar(REWORDED, [REFERENCE]), true);
  });

  it("an original statement on the same topic is not too similar", () => {
    assert.equal(tooSimilar(ORIGINAL, [REFERENCE]), false);
  });
});
