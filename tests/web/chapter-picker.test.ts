/**
 * S-198 — the chapter picker.
 *
 * `--auto` asks with `ctx.ui.editor`, one `n|título|a-b` line per proposed
 * chapter; front and back matter starts commented (`# `). Saving keeps only
 * the uncommented lines, renumbered from 1. The web draws that same prefill as
 * the S-194 checkbox list and answers the rebuilt text.
 */
import assert from "node:assert/strict";
import { describe, it } from "node:test";

import type { Chapter } from "../../src/ingestion/chapters.ts";
import { createDom, installDom, type ShimElement } from "./dom-shim.ts";

const UI_URL = new URL("../../web/public/ui.js", import.meta.url).href;
const DIALOG_URL = new URL("../../web/public/ui-dialog.js", import.meta.url).href;
const LIBRARY_URL = new URL("../../extensions/learning-os/commands/sources/library.ts", import.meta.url).href;

interface ChapterEditorParse {
  chapters: Omit<Chapter, "origin">[];
  invalid: string[];
}

interface LibraryModule {
  askChapterEditor(ctx: unknown, chapters: readonly Chapter[]): Promise<Chapter[] | null>;
  chapterEditorText(chapters: readonly Chapter[]): string;
  parseChapterEditor(text: string): ChapterEditorParse;
}

let cached: Promise<LibraryModule> | null = null;

function loadLibrary(): Promise<LibraryModule> {
  cached = cached ?? (import(LIBRARY_URL) as Promise<LibraryModule>);
  return cached;
}

/** The 23-entry outline of "An Introduction to Mechanics". */
const CHAPTERS: Chapter[] = [
  { ord: 1, title: "CONTENTS", startPage: 1, endPage: 8, origin: "outline" },
  { ord: 2, title: "PREFACE", startPage: 9, endPage: 12, origin: "outline" },
  { ord: 3, title: "TO THE TEACHER", startPage: 13, endPage: 14, origin: "outline" },
  { ord: 4, title: "LIST OF EXAMPLES", startPage: 15, endPage: 18, origin: "outline" },
  { ord: 5, title: "1 · Statics", startPage: 19, endPage: 42, origin: "outline" },
  { ord: 6, title: "2 · Kinematics", startPage: 43, endPage: 70, origin: "outline" },
  { ord: 7, title: "3 · Newton's Laws", startPage: 71, endPage: 102, origin: "outline" },
  { ord: 8, title: "4 · Momentum", startPage: 103, endPage: 130, origin: "outline" },
  { ord: 9, title: "5 · Work and Energy", startPage: 131, endPage: 162, origin: "outline" },
  { ord: 10, title: "6 · Rigid Bodies", startPage: 163, endPage: 198, origin: "outline" },
  { ord: 11, title: "7 · Oscillations", startPage: 199, endPage: 228, origin: "outline" },
  { ord: 12, title: "8 · Waves", startPage: 229, endPage: 260, origin: "outline" },
  { ord: 13, title: "9 · Gravitation", startPage: 261, endPage: 288, origin: "outline" },
  { ord: 14, title: "10 · Fluids", startPage: 289, endPage: 318, origin: "outline" },
  { ord: 15, title: "11 · Thermodynamics", startPage: 319, endPage: 350, origin: "outline" },
  { ord: 16, title: "12 · Kinetic Theory", startPage: 351, endPage: 380, origin: "outline" },
  { ord: 17, title: "13 · Relativity", startPage: 381, endPage: 410, origin: "outline" },
  { ord: 18, title: "14 · Quantum Physics", startPage: 411, endPage: 440, origin: "outline" },
  { ord: 19, title: "HINTS TO SELECTED PROBLEMS", startPage: 441, endPage: 452, origin: "outline" },
  { ord: 20, title: "MISCELLANEOUS PROBLEMS", startPage: 453, endPage: 470, origin: "outline" },
  { ord: 21, title: "GREEK ALPHABET", startPage: 471, endPage: 471, origin: "outline" },
  { ord: 22, title: "SI PREFIXES", startPage: 472, endPage: 472, origin: "outline" },
  { ord: 23, title: "INDEX", startPage: 473, endPage: 480, origin: "outline" },
];

const FRONT_BACK = new Set([
  "CONTENTS",
  "PREFACE",
  "TO THE TEACHER",
  "LIST OF EXAMPLES",
  "HINTS TO SELECTED PROBLEMS",
  "MISCELLANEOUS PROBLEMS",
  "GREEK ALPHABET",
  "SI PREFIXES",
  "INDEX",
]);

interface EditorUi {
  editor?(title: string, text: string): Promise<string | null> | string | null;
  input?(title: string, prefill?: string): Promise<string | null> | string | null;
  notify(message: string): void;
}

interface UiDialogModule {
  createDialogQueue(options: {
    document: unknown;
    ui: unknown;
    container: ShimElement;
    respond(id: string, payload: Record<string, unknown>): void;
  }): { enqueue(request: Record<string, unknown>): boolean };
}

function fakeContext(ui: EditorUi): unknown {
  return { hasUI: true, ui };
}

describe("S-198 — chapter picker", () => {
  it("--auto asks with the editor, front and back matter commented", async () => {
    const library = await loadLibrary();
    const calls: { title: string; text: string }[] = [];
    const ctx = fakeContext({
      editor: async (title: string, text: string) => {
        calls.push({ title, text });
        return text;
      },
      notify: () => {},
    });

    const saved = await library.askChapterEditor(ctx as never, CHAPTERS);

    assert.equal(calls.length, 1, "the editor is the one question");
    assert.equal(calls[0]?.title, "Capítulos desta fonte");
    const lines = (calls[0]?.text ?? "").split("\n");
    assert.equal(lines.length, 23, "one line per proposed chapter");
    assert.equal(lines[0], "# 1|CONTENTS|1-8", "front matter is commented");
    assert.equal(lines[4], "5|1 · Statics|19-42", "a real chapter starts checked");
    assert.equal(lines[22], "# 23|INDEX|473-480", "back matter is commented");
    const commented = lines.filter((line) => line.startsWith("# "));
    assert.deepEqual(
      commented.map((line) => line.slice(2).split("|")[1]),
      [...FRONT_BACK],
      "the S-194 front/back matter list is the one commented",
    );

    assert.ok(saved, "saving the unchanged text keeps the checked chapters");
    assert.equal(saved.length, 14);
    assert.deepEqual(
      saved.map((chapter) => chapter.ord),
      Array.from({ length: 14 }, (_, index) => index + 1),
      "the saved list is renumbered from 1",
    );
    assert.equal(saved[0]?.title, "1 · Statics");
    assert.ok(
      saved.every((chapter) => chapter.origin === "outline"),
      "the proposal origin is kept",
    );
  });

  it("saving keeps only uncommented lines, renumbered from 1", async () => {
    const library = await loadLibrary();
    const parsed = library.parseChapterEditor(
      [
        "# 1|CONTENTS|1-8",
        "# 2|PREFACE|9-12",
        "5|1 · Statics|19-42",
        "",
        "7|3 · Newton's Laws|71-102",
        "# 23|INDEX|473-480",
      ].join("\n"),
    );

    assert.deepEqual(parsed.invalid, []);
    assert.deepEqual(parsed.chapters, [
      { ord: 1, title: "1 · Statics", startPage: 19, endPage: 42 },
      { ord: 2, title: "3 · Newton's Laws", startPage: 71, endPage: 102 },
    ]);

    const malformed = library.parseChapterEditor("1|Introdução|1-4\nlinha sem separadores");
    assert.deepEqual(malformed.invalid, ["linha sem separadores"]);
    assert.equal(malformed.chapters.length, 1, "a malformed line never silently drops the list");
  });

  it("the web draws a chapter editor as checkboxes and answers the rebuilt text", async () => {
    const library = await loadLibrary();
    const dom = createDom({ href: "http://127.0.0.1:9/?t=s198-token", hash: "#/biblioteca" });
    installDom(dom);
    const ui = (await import(UI_URL)) as unknown;
    const dialogs = (await import(DIALOG_URL)) as UiDialogModule;

    const container = dom.document.createElement("section");
    const responses: { id: string; payload: Record<string, unknown> }[] = [];
    const queue = dialogs.createDialogQueue({
      document: dom.document,
      ui,
      container,
      respond: (id, payload) => responses.push({ id, payload }),
    });

    const prefill = (await loadLibrary()).chapterEditorText(CHAPTERS);
    queue.enqueue({
      type: "extension_ui_request",
      id: "ui-chapters",
      method: "editor",
      title: "Capítulos desta fonte",
      prefill,
    });

    const boxes = container.querySelectorAll(".ui-dialog__checkbox");
    assert.equal(boxes.length, 23, "the editor prefill is drawn as a checkbox list");
    assert.equal(boxes.filter((box) => box.checked).length, 14, "front and back matter start unchecked");

    const confirm = container.querySelectorAll("button").find((button) => button.textContent === "Confirmar");
    assert.ok(confirm !== undefined, "the chapter editor offers Confirmar");
    confirm.dispatchEvent({ type: "click" });

    assert.equal(responses.length, 1);
    const value = responses[0]?.payload["value"];
    assert.equal(typeof value, "string");
    const expected = prefill
      .split("\n")
      .filter((line) => !line.startsWith("# "))
      .join("\n");
    assert.equal(value, expected, "the answer is the rebuilt --set text");
    assert.equal(library.parseChapterEditor(String(value)).chapters.length, 14);
  });

  it("a cancelled editor saves nothing", async () => {
    const library = await loadLibrary();
    const ctx = fakeContext({ editor: async () => null, notify: () => {} });
    assert.equal(await library.askChapterEditor(ctx as never, CHAPTERS), null);

    const emptied = fakeContext({ editor: async () => "# 1|CONTENTS|1-8\n# 2|PREFACE|9-12", notify: () => {} });
    assert.equal(await library.askChapterEditor(emptied as never, CHAPTERS), null);
  });
});
