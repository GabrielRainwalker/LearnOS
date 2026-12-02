/**
 * S-150 — reading the S-58 notebook back for the Caderno area.
 *
 * The daily files are real files under a temporary folder. The reader keeps the
 * learner's text verbatim, orders entries across days newest first, and filters
 * by text and by target without touching a byte of the notebook.
 */
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, it } from "node:test";

import { appendNote, readNotes } from "../../src/state/notebook.ts";

function withNotes(run: (notesDir: string) => void): void {
  const dir = mkdtempSync(join(tmpdir(), "learnos-notebook-read-"));
  try {
    run(join(dir, "notes"));
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

/** Three entries on two days; the middle one belongs to another target. */
function seed(notesDir: string): void {
  appendNote(notesDir, {
    at: new Date(2026, 2, 4, 9, 5),
    text: "Demonstração da Lei de Bragg com $d_{hkl}$.",
    targetId: "ponder-bragg-2theta",
    phase: "Vary",
  });
  appendNote(notesDir, {
    at: new Date(2026, 2, 4, 10, 30),
    text: "nota sem alvo",
  });
  appendNote(notesDir, {
    at: new Date(2026, 2, 5, 8, 0),
    text: "Quicksort: por que o pior caso é n²?",
    targetId: "algoritmos-quicksort",
    phase: "ClosedAttempt",
  });
}

describe("S-150 notebook read", () => {
  it("readNotes parses entries across days newest first", () => {
    withNotes((notesDir) => {
      seed(notesDir);

      const notes = readNotes(notesDir, { limit: 10 });
      assert.deepEqual(
        notes.map((note) => note.at),
        ["2026-03-05T08:00", "2026-03-04T10:30", "2026-03-04T09:05"],
        "the newest entry comes first, even across daily files",
      );

      assert.equal(notes[0]?.text, "Quicksort: por que o pior caso é n²?");
      assert.equal(notes[0]?.targetId, "algoritmos-quicksort");
      assert.equal(notes[0]?.phase, "ClosedAttempt");
      assert.match(notes[0]?.file ?? "", /2026-03-05\.md$/);

      assert.equal(notes[1]?.text, "nota sem alvo");
      assert.equal("targetId" in (notes[1] ?? {}), false, "a note without a target has no targetId");
      assert.equal("phase" in (notes[1] ?? {}), false, "a note without a phase has no phase");

      assert.equal(notes[2]?.text, "Demonstração da Lei de Bragg com $d_{hkl}$.");
      assert.equal(notes[2]?.targetId, "ponder-bragg-2theta");
      assert.equal(notes[2]?.phase, "Vary");

      assert.equal(readNotes(notesDir, { limit: 2 }).length, 2, "the limit is applied after ordering");
      assert.equal(readNotes(notesDir, { limit: 0 }).length, 0);
      assert.deepEqual(readNotes(join(notesDir, "missing"), { limit: 5 }), []);
    });
  });

  it("readNotes filters by text and by target", () => {
    withNotes((notesDir) => {
      seed(notesDir);

      const byText = readNotes(notesDir, { query: "BRAGG", limit: 10 });
      assert.equal(byText.length, 1);
      assert.equal(byText[0]?.targetId, "ponder-bragg-2theta");

      const byTarget = readNotes(notesDir, { targetId: "ponder-bragg-2theta", limit: 10 });
      assert.equal(byTarget.length, 1);
      assert.equal(byTarget[0]?.at, "2026-03-04T09:05");

      const both = readNotes(notesDir, { query: "bragg", targetId: "algoritmos-quicksort", limit: 10 });
      assert.deepEqual(both, [], "text and target both have to match");

      assert.equal(readNotes(notesDir, { query: "sem alvo", limit: 10 }).length, 1);
      assert.equal(readNotes(notesDir, { query: "nada disso", limit: 10 }).length, 0);
    });
  });
});
