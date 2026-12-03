/**
 * The learner's Markdown notebook (S-58), read back by the Caderno area (S-150)
 * and editable since S-170.
 *
 * One file per day under the active profile's notes folder. An entry keeps the
 * text verbatim; the notebook belongs to the learner, so it is never
 * pedagogical state and never part of a model request.
 *
 * S-170 gives every entry a stable id, written as an HTML comment after its
 * text: `<!-- note:<id> -->`. New entries receive one when appended; an entry
 * written before this spec receives a deterministic one when read, and the
 * first rewrite (edit or delete) writes it into the daily file. Every change
 * goes through a temporary file and a rename, so a crash never leaves half a
 * daily file.
 *
 * No Pi imports: the command layer and the tests use this directly.
 */
import { createHash, randomBytes } from "node:crypto";
import { existsSync, mkdirSync, readdirSync, readFileSync, renameSync, unlinkSync, writeFileSync } from "node:fs";
import { basename, dirname, join } from "node:path";

export interface NoteEntry {
  at: Date;
  text: string;
  targetId?: string;
  phase?: string;
}

/** S-150 — one entry read back from the daily Markdown files. */
export interface StoredNote {
  /** S-170 — stable id, the one written in `<!-- note:<id> -->`. */
  id: string;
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
const TRASH_FILE = /^(\d{4}-\d{2}-\d{2})\.md$/;
const ENTRY_HEADING = /^## (\d{2}):(\d{2}) — (.+?)(?: \(([^)]+)\))?[ \t]*$/gm;
/** The id marker at the end of one entry; the capture is the id. */
const NOTE_ID_AT_END = /<!--[ \t]*note:([^\s>]+)[ \t]*-->[ \t]*(?:\r?\n)*$/;
const TRASH_DIR = ".trash";

/** One entry parsed from a daily file, with the byte range of its block. */
interface ParsedNote {
  id: string;
  hadId: boolean;
  at: string;
  text: string;
  targetId: string;
  phase: string;
  headingLine: string;
  blockStart: number;
  blockEnd: number;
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
  const existing = existsSync(file) ? readFileSync(file, "utf8") : "";
  const header = existing.length === 0 ? `# Caderno — ${localDate(entry.at)}\n\n` : existing;
  writeFileAtomic(file, `${header}${formatEntry(entry, newNoteId())}`);
  return file;
}

/**
 * S-170 — replaces one entry's text, leaving every other byte of the day
 * untouched. Entries that still had no id receive one during the rewrite.
 *
 * The id is stable: the rewritten entry keeps the id it was read with, so a
 * later edit or delete finds the same entry.
 */
export function editNote(notesDir: string, id: string, text: string): StoredNote {
  const located = findEntry(notesDir, id);
  if (located === null) throw new Error(`nota não encontrada: ${id}`);

  const target = located.entries[located.index];
  if (target === undefined) throw new Error(`nota não encontrada: ${id}`);

  const header = located.content.slice(0, located.entries[0]?.blockStart ?? located.content.length);
  const blocks = located.entries.map((entry, index) => {
    if (index === located.index) return formatBlock(entry.headingLine, text, entry.id);
    const block = located.content.slice(entry.blockStart, entry.blockEnd);
    return entry.hadId ? block : appendIdComment(block, entry.id);
  });
  writeFileAtomic(located.file, `${header}${blocks.join("")}`);

  return {
    id: target.id,
    at: target.at,
    text,
    ...(target.targetId.length === 0 || target.targetId === "sem alvo" ? {} : { targetId: target.targetId }),
    ...(target.phase.length === 0 ? {} : { phase: target.phase }),
    file: located.file,
  };
}

/**
 * S-170 — removes one entry from its daily file and appends a copy to
 * `notes/.trash/<deletion date>.md`, so deleting is reversible for 30 days.
 */
export function deleteNote(notesDir: string, id: string, now: Date): { trashedTo: string } {
  const located = findEntry(notesDir, id);
  if (located === null) throw new Error(`nota não encontrada: ${id}`);

  const target = located.entries[located.index];
  if (target === undefined) throw new Error(`nota não encontrada: ${id}`);

  const targetBlock = located.content.slice(target.blockStart, target.blockEnd);
  const copy = target.hadId ? targetBlock : appendIdComment(targetBlock, target.id);

  const header = located.content.slice(0, located.entries[0]?.blockStart ?? located.content.length);
  const blocks = located.entries.flatMap((entry, index) => {
    if (index === located.index) return [];
    const block = located.content.slice(entry.blockStart, entry.blockEnd);
    return [entry.hadId ? block : appendIdComment(block, entry.id)];
  });
  writeFileAtomic(located.file, `${header}${blocks.join("")}`);

  const trashDir = join(notesDir, TRASH_DIR);
  mkdirSync(trashDir, { recursive: true });
  const trashedTo = join(trashDir, `${localDate(now)}.md`);
  const trashHeader = existsSync(trashedTo) ? readFileSync(trashedTo, "utf8") : `# Lixeira — ${localDate(now)}\n\n`;
  writeFileAtomic(trashedTo, `${trashHeader}${copy}`);

  return { trashedTo };
}

/**
 * S-170 — removes trash files older than `days` (default 30) and returns their
 * paths. A missing or unreadable trash folder removes nothing.
 */
export function purgeTrash(notesDir: string, now: Date, days = 30): string[] {
  const trashDir = join(notesDir, TRASH_DIR);
  let names: string[];
  try {
    names = readdirSync(trashDir).sort();
  } catch {
    return [];
  }
  const span = Math.max(0, Math.trunc(days));
  const cutoff = localDate(new Date(now.getTime() - span * 24 * 60 * 60 * 1000));
  const removed: string[] = [];
  for (const name of names) {
    const date = TRASH_FILE.exec(name)?.[1];
    if (date === undefined || date >= cutoff) continue;
    const file = join(trashDir, name);
    try {
      unlinkSync(file);
      removed.push(file);
    } catch {
      // A file removed by someone else is already gone; keep purging the rest.
    }
  }
  return removed;
}

/**
 * S-150 — reads the daily files back, newest entry first.
 *
 * The file format is the one `appendNote` writes: one `## HH:MM — target
 * (phase)` heading per entry, then a blank line and the learner's text verbatim,
 * then the optional `<!-- note:<id> -->` marker. A heading inside the text is
 * only a boundary when it matches the entry shape, so Markdown written by the
 * learner is never cut in two. A missing folder, an unreadable file or a
 * malformed heading yields no entries; reading never throws.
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
  return parseEntries(content, name).map((entry) => ({
    id: entry.id,
    at: entry.at,
    text: entry.text,
    ...(entry.targetId.length === 0 || entry.targetId === "sem alvo" ? {} : { targetId: entry.targetId }),
    ...(entry.phase.length === 0 ? {} : { phase: entry.phase }),
    file,
  }));
}

function parseEntries(content: string, name: string): ParsedNote[] {
  const date = DAILY_FILE.exec(name)?.[1] ?? "";
  const headings = [...content.matchAll(ENTRY_HEADING)];
  const seen = new Map<string, number>();
  const entries: ParsedNote[] = [];

  headings.forEach((heading, index) => {
    const blockStart = heading.index ?? 0;
    const blockEnd = headings[index + 1]?.index ?? content.length;
    const headingEnd = blockStart + heading[0].length;
    const raw = content.slice(headingEnd, blockEnd);
    let body = raw.replace(/^\r?\n\r?\n/, "");
    let id = "";
    const marker = NOTE_ID_AT_END.exec(body);
    if (marker !== null) {
      id = marker[1] ?? "";
      body = body.slice(0, marker.index).replace(/\r?\n\r?\n$/, "");
    } else {
      // `appendNote` separates the heading, the text and the next heading with
      // one blank line each; removing exactly those keeps the learner's text.
      body = body.replace(/\r?\n\r?\n$/, "");
    }

    const targetId = heading[3] ?? "";
    const phase = heading[4]?.trim() ?? "";
    const at = `${date}T${heading[1]}:${heading[2]}`;
    const base = [name, at, targetId, phase, body].join("\u0000");
    const occurrence = seen.get(base) ?? 0;
    seen.set(base, occurrence + 1);
    const hadId = id.length > 0;
    if (!hadId) id = migrationId(base, occurrence);

    entries.push({
      id,
      hadId,
      at,
      text: body,
      targetId,
      phase,
      headingLine: content.slice(blockStart, headingEnd),
      blockStart,
      blockEnd,
    });
  });

  return entries;
}

function findEntry(
  notesDir: string,
  id: string,
): { file: string; content: string; entries: ParsedNote[]; index: number } | null {
  let names: string[];
  try {
    names = readdirSync(notesDir).filter((name) => DAILY_FILE.test(name));
  } catch {
    return null;
  }
  for (const name of names) {
    const file = join(notesDir, name);
    let content: string;
    try {
      content = readFileSync(file, "utf8");
    } catch {
      continue;
    }
    const entries = parseEntries(content, name);
    const index = entries.findIndex((entry) => entry.id === id);
    if (index !== -1) return { file, content, entries, index };
  }
  return null;
}

/** `## HH:MM — <targetId or "sem alvo"> (<phase>)`, blank line, text, id, blank. */
function formatEntry(entry: NoteEntry, id: string): string {
  const target = entry.targetId && entry.targetId.length > 0 ? entry.targetId : "sem alvo";
  const phase = entry.phase && entry.phase.length > 0 ? ` (${entry.phase})` : "";
  return `## ${localTime(entry.at)} — ${target}${phase}\n\n${entry.text}\n\n<!-- note:${id} -->\n\n`;
}

function formatBlock(headingLine: string, text: string, id: string): string {
  return `${headingLine}\n\n${text}\n\n<!-- note:${id} -->\n\n`;
}

/** Appends the id marker to a block that predates S-170, keeping its bytes. */
function appendIdComment(block: string, id: string): string {
  const separator = block.endsWith("\r\n\r\n") || block.endsWith("\n\n") ? "" : block.endsWith("\n") ? "\n" : "\n\n";
  return `${block}${separator}<!-- note:${id} -->\n\n`;
}

/** Deterministic id for an entry read before it had one; the rewrite persists it. */
function migrationId(base: string, occurrence: number): string {
  return createHash("sha256").update(`${base}\u0000${occurrence}`).digest("hex").slice(0, 16);
}

function newNoteId(): string {
  return randomBytes(8).toString("hex");
}

/** Writes beside the target and renames, so a crash never leaves a partial file. */
function writeFileAtomic(file: string, content: string): void {
  const dir = dirname(file);
  mkdirSync(dir, { recursive: true });
  const temp = join(dir, `.${basename(file)}.${process.pid}.${randomBytes(6).toString("hex")}.tmp`);
  try {
    writeFileSync(temp, content, "utf8");
    renameSync(temp, file);
  } catch (error) {
    try {
      unlinkSync(temp);
    } catch {
      // The temporary file may never have been created.
    }
    throw error;
  }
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
