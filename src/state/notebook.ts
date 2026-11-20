/**
 * The learner's Markdown notebook (S-58).
 *
 * One file per day under the active profile's notes folder. An entry keeps the
 * text verbatim; the notebook belongs to the learner, so it is never
 * pedagogical state and never part of a model request.
 *
 * No Pi imports: the command layer and the tests use this directly.
 */
import { appendFileSync, existsSync, mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";

export interface NoteEntry {
  at: Date;
  text: string;
  targetId?: string;
  phase?: string;
}

/** `<notesDir>/<YYYY-MM-DD>.md`, using the local date of `at`. */
export function notebookFile(notesDir: string, at: Date): string {
  return join(notesDir, `${localDate(at)}.md`);
}

/**
 * Appends one entry to the day's file, creating it with a
 * `# Caderno — <date>` header first. Returns the file path.
 */
export function appendNote(notesDir: string, entry: NoteEntry): string {
  const file = notebookFile(notesDir, entry.at);
  mkdirSync(notesDir, { recursive: true });
  if (!existsSync(file)) {
    writeFileSync(file, `# Caderno — ${localDate(entry.at)}\n\n`, "utf8");
  }
  appendFileSync(file, formatEntry(entry), "utf8");
  return file;
}

/** `## HH:MM — <targetId or "sem alvo"> (<phase>)`, blank line, text, blank line. */
function formatEntry(entry: NoteEntry): string {
  const target = entry.targetId && entry.targetId.length > 0 ? entry.targetId : "sem alvo";
  const phase = entry.phase && entry.phase.length > 0 ? ` (${entry.phase})` : "";
  return `## ${localTime(entry.at)} — ${target}${phase}\n\n${entry.text}\n\n`;
}

function localDate(at: Date): string {
  return `${at.getFullYear()}-${two(at.getMonth() + 1)}-${two(at.getDate())}`;
}

function localTime(at: Date): string {
  return `${two(at.getHours())}:${two(at.getMinutes())}`;
}

function two(value: number): string {
  return value.toString().padStart(2, "0");
}
