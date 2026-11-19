/**
 * S-58 — the learner's Markdown notebook.
 *
 * Real files under a temporary directory. The notebook is one file per day and
 * every entry keeps the learner's text verbatim.
 */
import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, it } from "node:test";

import { appendNote, notebookFile } from "../../src/state/notebook.ts";

function withTempDir(run: (dir: string) => void): void {
  const dir = mkdtempSync(join(tmpdir(), "learnos-notebook-"));
  try {
    run(dir);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

describe("S-58 notebook", () => {
  it("appendNote creates the day's file with a header and appends entries in order", () => {
    withTempDir((dir) => {
      const notesDir = join(dir, "notes");
      const first = new Date(2026, 2, 4, 9, 5);
      const second = new Date(2026, 2, 4, 10, 30);

      const path = appendNote(notesDir, { at: first, text: "primeira nota" });
      assert.equal(path, notebookFile(notesDir, first));
      assert.equal(path, join(notesDir, "2026-03-04.md"));
      assert.deepEqual(appendNote(notesDir, { at: second, text: "segunda nota" }), path);

      const content = readFileSync(path, "utf8");
      assert.ok(content.startsWith("# Caderno — 2026-03-04\n"), "the file opens with the day's header");
      assert.equal(content.match(/# Caderno/g)?.length, 1, "the header is written only once");

      const firstEntry = content.indexOf("## 09:05 — sem alvo\n\nprimeira nota\n\n");
      const secondEntry = content.indexOf("## 10:30 — sem alvo\n\nsegunda nota\n\n");
      assert.notEqual(firstEntry, -1, "the first entry is in the file");
      assert.notEqual(secondEntry, -1, "the second entry is in the file");
      assert.ok(firstEntry < secondEntry, "entries keep the order they were appended in");

      // A different day is a different file, with its own header.
      const nextDay = new Date(2026, 2, 5, 8, 0);
      const other = appendNote(notesDir, { at: nextDay, text: "outro dia" });
      assert.notEqual(other, path);
      assert.match(readFileSync(other, "utf8"), /^# Caderno — 2026-03-05\n/);
    });
  });

  it("the text is written verbatim, including Markdown and line breaks", () => {
    withTempDir((dir) => {
      const notesDir = join(dir, "notes");
      const at = new Date(2026, 10, 19, 14, 7);
      const text = "**linha um**\n\n- item A\n  continuação\n\n`código` e uma linha longa sem quebra";

      const path = appendNote(notesDir, {
        at,
        text,
        targetId: "ponder-bragg-2theta",
        phase: "Vary",
      });

      const content = readFileSync(path, "utf8");
      assert.ok(
        content.includes(`## 14:07 — ponder-bragg-2theta (Vary)\n\n${text}\n\n`),
        "the text reaches the file unmodified, after the entry heading",
      );
      assert.equal(content.indexOf(text), content.lastIndexOf(text), "the text appears exactly once");
      assert.doesNotMatch(content, /sem alvo/, "a target id replaces the placeholder");
    });
  });
});
