/**
 * The learner's Markdown notebook (S-58).
 *
 * One file per day under the active profile's notes folder. An entry keeps the
 * text verbatim; the notebook belongs to the learner, so it is never
 * pedagogical state and never part of a model request.
 *
 * No Pi imports: the command layer and the tests use this directly.
 */
import { appendFileSync, existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";

export interface NoteEntry {
  at: Date;
  text: string;
  targetId?: string;
  phase?: string;
}

/** S-150 — one entry read back from the daily Markdown files. */
export interface StoredNote {
  /** Local date and time as written in the file: `YYYY-MM-DDTHH:MM`. */
  at: string;
  text: string;
  targetId?: string;
  phase?: string;
  /** Full path of the daily file the entry lives in. */
  file: string;
}

/** `YYYY-MM-DD.md`; only these files are notes, never a backup or a stray file. */
const DAILY_FILE = /^(\d{4}-\d{2}-\d{2})\.md$/;
const ENTRY_HEADING = /^## (\d{2}):(\d{2}) — (.+?)(?: \(([^)]+)\))?[ \t]*$/gm;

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

/**
 * S-150 — reads the daily files back, newest entry first.
 *
 * The file format is the one `appendNote` writes: one `## HH:MM — target
 * (phase)` heading per entry, then a blank line and the learner's text verbatim.
 * A heading inside the text is only a boundary when it matches the entry shape,
 * so Markdown written by the learner is never cut in two. A missing folder, an
 * unreadable file or a malformed heading yields no entries; reading never throws.
 */
export function readNotes(notesDir: string, opts: { query?: string; targetId?: string; limit: number }): StoredNote[] {
  let names: string[];
  try {
    names = readdirSync(notesDir)
      .filter((name) => DAILY_FILE.test(name))
      .sort()
      .reverse();
  } catch {
    return [];
  }

  const notes: StoredNote[] = [];
  for (const name of names) {
    const file = join(notesDir, name);
    let content: string;
    try {
      content = readFileSync(file, "utf8");
    } catch {
      continue;
    }
    notes.push(...parseDay(content, name, file));
  }

  // The file name carries the local date; the heading carries the local time.
  notes.sort((left, right) => right.at.localeCompare(left.at) || right.file.localeCompare(left.file));

  const query = typeof opts.query === "string" ? opts.query.trim().toLocaleLowerCase() : "";
  const targetId = typeof opts.targetId === "string" ? opts.targetId : "";
  const filtered = notes.filter(
    (note) =>
      (query.length === 0 || note.text.toLocaleLowerCase().includes(query)) &&
      (targetId.length === 0 || note.targetId === targetId),
  );

  const limit = Number.isFinite(opts.limit) ? Math.max(0, Math.trunc(opts.limit)) : filtered.length;
  return filtered.slice(0, limit);
}

function parseDay(content: string, name: string, file: string): StoredNote[] {
  const date = DAILY_FILE.exec(name)?.[1] ?? "";
  const headings = [...content.matchAll(ENTRY_HEADING)];
  const notes: StoredNote[] = [];

  headings.forEach((heading, index) => {
    const start = (heading.index ?? 0) + heading[0].length;
    const end = headings[index + 1]?.index ?? content.length;
    const raw = content.slice(start, end);
    // `appendNote` separates the heading, the text and the next heading with
    // one blank line each; removing exactly those keeps the learner's text.
    const text = raw.replace(/^\r?\n\r?\n/, "").replace(/\r?\n\r?\n$/, "");
    const targetId = heading[3] ?? "";
    const phase = heading[4]?.trim() ?? "";
    notes.push({
      at: `${date}T${heading[1]}:${heading[2]}`,
      text,
      ...(targetId.length === 0 || targetId === "sem alvo" ? {} : { targetId }),
      ...(phase.length === 0 ? {} : { phase }),
      file,
    });
  });

  return notes;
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
