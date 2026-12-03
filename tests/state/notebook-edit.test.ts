/**
 * S-170 — editable notebook: stable ids, edit, delete and the 30-day trash.
 *
 * Real daily Markdown files under a temporary folder. An entry written before
 * this spec has no id; reading it yields one, and the first rewrite writes it
 * into the file. Editing touches only the chosen entry, deleting moves a copy
 * to `notes/.trash/<date>.md`, and the trash expires.
 */
import assert from "node:assert/strict";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, it } from "node:test";

import { appendNote, deleteNote, editNote, purgeTrash, readNotes } from "../../src/state/notebook.ts";

const NOTE_MODULE = new URL("../../extensions/learning-os/commands/data/note.ts", import.meta.url).href;

function withNotes(run: (notesDir: string) => void | Promise<void>): () => Promise<void> {
  return async () => {
    const dir = mkdtempSync(join(tmpdir(), "learnos-notebook-edit-"));
    try {
      await run(join(dir, "notes"));
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  };
}

/** The S-58 file shape, without any id comment. */
const OLD_DAY = `# Caderno — 2026-03-04

## 09:05 — sem alvo

primeira nota

## 10:30 — ponder-bragg-2theta (Vary)

segunda nota sobre Bragg

`;

interface CommandDefinition {
  handler(args: string | undefined, ctx: unknown): Promise<void>;
}

interface NoteModule {
  register(runtime: unknown): void;
}

describe("S-170 notebook edit", () => {
  it(
    "entries get stable ids and old entries are migrated on rewrite",
    withNotes((notesDir) => {
      mkdirSync(notesDir, { recursive: true });
      writeFileSync(join(notesDir, "2026-03-04.md"), OLD_DAY, "utf8");

      const firstRead = readNotes(notesDir, { limit: 10 });
      assert.equal(firstRead.length, 2);
      const byText = new Map(firstRead.map((note) => [note.text, note]));
      const first = byText.get("primeira nota");
      const second = byText.get("segunda nota sobre Bragg");
      assert.ok(first, "the oldest entry is read");
      assert.ok(second, "the newest entry is read");
      assert.match(first.id, /^[A-Za-z0-9_-]+$/, "an entry without an id gets one when read");
      assert.notEqual(first.id, second.id, "ids are distinct inside the day");

      const secondRead = readNotes(notesDir, { limit: 10 });
      assert.deepEqual(
        secondRead.map((note) => note.id),
        firstRead.map((note) => note.id),
        "reading twice yields the same ids",
      );

      editNote(notesDir, first.id, "primeira nota editada");
      const rewritten = readFileSync(join(notesDir, "2026-03-04.md"), "utf8");
      assert.ok(rewritten.includes(`<!-- note:${first.id} -->`), "the edited entry's id reaches the file");
      assert.ok(rewritten.includes(`<!-- note:${second.id} -->`), "the untouched old entry is migrated on rewrite");
      assert.ok(rewritten.includes("primeira nota editada"));
      assert.doesNotMatch(rewritten, /^primeira nota$/m);

      const after = readNotes(notesDir, { limit: 10 });
      const edited = after.find((note) => note.id === first.id);
      assert.ok(edited, "the id survives the edit");
      assert.equal(edited.text, "primeira nota editada");
      assert.equal(after.find((note) => note.id === second.id)?.text, "segunda nota sobre Bragg");

      appendNote(notesDir, { at: new Date(2026, 2, 4, 11, 0), text: "nota nova" });
      const withNew = readNotes(notesDir, { limit: 10 }).find((note) => note.text === "nota nova");
      assert.ok(withNew, "a new entry is read");
      assert.ok(
        readFileSync(join(notesDir, "2026-03-04.md"), "utf8").includes(`<!-- note:${withNew.id} -->`),
        "a new entry is written with its id",
      );
    }),
  );

  it(
    "editing keeps the other entries of the day byte for byte",
    withNotes((notesDir) => {
      appendNote(notesDir, { at: new Date(2026, 2, 4, 9, 5), text: "um" });
      appendNote(notesDir, { at: new Date(2026, 2, 4, 10, 30), text: "dois" });
      appendNote(notesDir, { at: new Date(2026, 2, 4, 11, 45), text: "três" });

      const file = join(notesDir, "2026-03-04.md");
      const before = readFileSync(file, "utf8");
      const middle = readNotes(notesDir, { limit: 10 }).find((note) => note.text === "dois");
      assert.ok(middle);

      editNote(notesDir, middle.id, "dois editado");
      const after = readFileSync(file, "utf8");

      const middleHeading = "## 10:30 — sem alvo\n\n";
      const lastHeading = "## 11:45 — sem alvo";
      const beforeMiddle = before.slice(0, before.indexOf(middleHeading));
      const afterMiddle = after.slice(0, after.indexOf(middleHeading));
      assert.equal(beforeMiddle, afterMiddle, "the header and the entry before it are unchanged");
      assert.equal(
        before.slice(before.indexOf(lastHeading)),
        after.slice(after.indexOf(lastHeading)),
        "the entry after the edited one is unchanged",
      );
      assert.match(after, /## 10:30 — sem alvo\n\ndois editado\n\n<!-- note:/);
      assert.equal(readNotes(notesDir, { limit: 10 }).length, 3, "no entry is lost");
      assert.deepEqual(
        readNotes(notesDir, { limit: 10 })
          .map((note) => note.text)
          .sort(),
        ["dois editado", "três", "um"],
      );
    }),
  );

  it(
    "deleting moves the entry to the trash and purge removes it after 30 days",
    withNotes((notesDir) => {
      appendNote(notesDir, { at: new Date(2026, 2, 10, 9, 5), text: "manter" });
      appendNote(notesDir, { at: new Date(2026, 2, 10, 10, 30), text: "apagar" });
      const notes = readNotes(notesDir, { limit: 10 });
      const doomed = notes.find((note) => note.text === "apagar");
      assert.ok(doomed);

      const now = new Date(2026, 2, 10, 12, 0);
      const { trashedTo } = deleteNote(notesDir, doomed.id, now);
      assert.equal(trashedTo, join(notesDir, ".trash", "2026-03-10.md"));
      assert.equal(existsSync(trashedTo), true, "the deleted entry is copied to the trash");
      const trash = readFileSync(trashedTo, "utf8");
      assert.ok(trash.includes("apagar"), "the text survives in the trash");
      assert.ok(trash.includes(`<!-- note:${doomed.id} -->`), "the id survives in the trash");

      const daily = readFileSync(join(notesDir, "2026-03-10.md"), "utf8");
      assert.ok(daily.includes("manter"), "the other entry stays");
      assert.doesNotMatch(daily, /apagar/, "the deleted entry leaves the daily file");
      assert.deepEqual(
        readNotes(notesDir, { limit: 10 }).map((note) => note.text),
        ["manter"],
        "the trash is not read back as a note",
      );

      assert.deepEqual(purgeTrash(notesDir, new Date(2026, 3, 9, 12, 0), 30), [], "30 days is still the trash");
      assert.equal(existsSync(trashedTo), true);
      assert.deepEqual(
        purgeTrash(notesDir, new Date(2026, 3, 10, 12, 0), 30),
        [trashedTo],
        "once older than 30 days the trash is removed",
      );
      assert.equal(existsSync(trashedTo), false);
    }),
  );

  it(
    "edit is refused while the source is hidden",
    withNotes(async (notesDir) => {
      appendNote(notesDir, { at: new Date(2026, 2, 4, 9, 5), text: "texto original" });
      const note = readNotes(notesDir, { limit: 1 })[0];
      assert.ok(note);

      const commands = new Map<string, CommandDefinition>();
      const notifications: { message: string; kind: string }[] = [];
      const runtime = {
        pi: {
          registerCommand(name: string, definition: CommandDefinition): void {
            commands.set(name, definition);
          },
        },
        paths: { notesDir },
        store: {},
        evidence: {},
        session: {
          harness: {
            phase: "ClosedAttempt",
            snapshot: () => ({ sourceVisibility: "hidden", mode: "study" }),
          },
          target: {},
        },
        refreshUi: () => {},
      };

      const noteModule = (await import(NOTE_MODULE)) as NoteModule;
      noteModule.register(runtime);
      const command = commands.get("note");
      assert.ok(command, "/note is registered");

      const ctx = {
        ui: {
          notify(message: string, kind: string): void {
            notifications.push({ message, kind });
          },
        },
      };

      await command.handler(`edit ${note.id} texto novo`, ctx);
      assert.equal(notifications.at(-1)?.kind, "error");
      assert.match(notifications.at(-1)?.message ?? "", /o caderno fecha junto com a fonte/);
      assert.match(notifications.at(-1)?.message ?? "", /423/);

      const afterEdit = readFileSync(join(notesDir, "2026-03-04.md"), "utf8");
      assert.ok(afterEdit.includes("texto original"), "the file is untouched while closed");
      assert.doesNotMatch(afterEdit, /texto novo/);

      await command.handler(`delete ${note.id}`, ctx);
      assert.match(notifications.at(-1)?.message ?? "", /o caderno fecha junto com a fonte/);
      assert.equal(existsSync(join(notesDir, ".trash")), false, "a refused delete writes no trash");
      assert.ok(readFileSync(join(notesDir, "2026-03-04.md"), "utf8").includes("texto original"));
    }),
  );
});
