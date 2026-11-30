/**
 * S-127 — the gabarito is parsed deterministically.
 *
 * The official key comes from the answer-key file, never from a model. A
 * single-column list and a two-column table carry the same pairs; a missing
 * number is reported and the keys after it keep their printed numbers.
 */
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { describe, it } from "node:test";

import { parseAnswerKey } from "../../src/ingestion/answer-key.ts";

function fixture(name: string): string {
  return readFileSync(new URL(`../fixtures/exam-pdf/${name}`, import.meta.url), "utf8");
}

describe("S-127 answer key", () => {
  it("parses a single-column gabarito with ANULADA", () => {
    const { keys, problems } = parseAnswerKey(fixture("gabarito-single.txt"), 5);

    assert.deepEqual(problems, []);
    assert.deepEqual(
      [...keys.entries()],
      [
        [1, "A"],
        [2, "B"],
        [3, "ANULADA"],
        [4, "D"],
        [5, "E"],
      ],
    );
  });

  it("parses a two-column gabarito table in the right order", () => {
    const { keys, problems } = parseAnswerKey(fixture("gabarito-table.txt"), 10);

    assert.deepEqual(problems, []);
    assert.equal(keys.size, 10);
    assert.deepEqual(
      [...keys.entries()],
      [
        [1, "C"],
        [2, "A"],
        [3, "B"],
        [4, "E"],
        [5, "D"],
        [6, "A"],
        [7, "B"],
        [8, "ANULADA"],
        [9, "D"],
        [10, "C"],
      ],
    );
  });

  it("reports a missing number instead of shifting the keys", () => {
    const text = ["1 A", "2 B", "4 D", "5 E"].join("\n");
    const { keys, problems } = parseAnswerKey(text, 5);

    assert.equal(keys.get(2), "B");
    assert.equal(keys.get(4), "D", "question 4 keeps its printed answer, not question 3's");
    assert.equal(keys.get(5), "E");
    assert.equal(keys.has(3), false);
    assert.ok(
      problems.some((problem) => problem.includes("questão 3")),
      "the missing number is named in the report",
    );
  });
});
