/**
 * S-196 — question regions on a real bbox layout.
 *
 * The fixture is the `pdftotext -bbox-layout` text of two ENADE pages, saved as
 * XML: no PDF enters Git. Page 1 carries questions 01 and 02; question 02 is a
 * concrete poem that continues on page 2 before question 03.
 */
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { describe, it } from "node:test";
import { parseBboxLayout } from "../../src/ingestion/pdf-layout.ts";
import { findQuestionRegions, questionRegionsFromBbox } from "../../src/ingestion/question-regions.ts";

const FIXTURE = new URL("../fixtures/enade-2019-bbox.xml", import.meta.url);

function fixture(): string {
  return readFileSync(FIXTURE, "utf8");
}

describe("S-196 — question regions", () => {
  it("finds each question region from header to next header", () => {
    const entries = questionRegionsFromBbox(fixture());

    assert.deepEqual(
      entries.map((entry) => entry.number),
      [1, 2, 3],
    );
    assert.deepEqual(entries[0]?.regions, [{ page: 1, y0: 90, y1: 300 }]);
    assert.deepEqual(entries[2]?.regions, [{ page: 2, y0: 200, y1: 800 }]);
  });

  it("a question that continues on the next page gets two regions", () => {
    const entries = findQuestionRegions(parseBboxLayout(fixture()));
    const question = entries.find((entry) => entry.number === 2);

    assert.ok(question !== undefined);
    assert.deepEqual(question.regions, [
      { page: 1, y0: 300, y1: 800 },
      { page: 2, y0: 60, y1: 200 },
    ]);
  });
});
