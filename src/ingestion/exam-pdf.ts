/**
 * S-126 — exam PDF pages, pure side.
 *
 * `pageQuality` decides whether Poppler's text layer is usable. A page with a
 * broken font encoding goes to the vision helper; a page with no text at all is
 * empty. `chunkQuestions` then splits the usable pages by question headers,
 * keeping one chunk per question so the model only has to structure it.
 *
 * Nothing here calls Poppler, the filesystem or a model. `src/ingestion` may
 * import `src/core` and `src/state` only (AGENTS.md).
 */

export type PageQuality = "ok" | "garbled" | "empty";

/** Latin-1 Supplement plus Latin Extended-A: the letters Portuguese needs. */
const ALLOWED_LETTER_MAX = 0x017f;

/** A run of private-use glyphs is the signature of a broken embedded font. */
const PRIVATE_USE_GLYPHS = /[\uE000-\uF8FF]/gu;
const REPLACEMENT_GLYPHS = /\uFFFD/gu;

/**
 * `garbled`: more than 15 % of the letters are outside Latin-1 + Latin Extended-A,
 * or the page carries the private-use glyphs broken embedded fonts produce.
 * `empty`: no letters at all, as on an image-only page.
 */
export function pageQuality(text: string): PageQuality {
  if (text.trim() === "") return "empty";

  const letters = Array.from(text).filter((character) => /\p{L}/u.test(character));
  if (letters.length === 0) return "empty";

  const outside = letters.filter((letter) => (letter.codePointAt(0) ?? 0) > ALLOWED_LETTER_MAX).length;
  const privateGlyphs = text.match(PRIVATE_USE_GLYPHS)?.length ?? 0;
  const replacements = text.match(REPLACEMENT_GLYPHS)?.length ?? 0;

  if (privateGlyphs >= 2 || replacements >= 2) return "garbled";
  return outside / letters.length > 0.15 ? "garbled" : "ok";
}

export interface QuestionChunk {
  number: number;
  discursive: boolean;
  page: number;
  text: string;
}

export interface DraftItem {
  letter: string;
  text: string;
  points: number | null;
}

export interface DraftQuestion {
  number: number;
  discursive: boolean;
  page: number;
  statement: string;
  /** `[]` for a discursive question. */
  options: string[];
  /** Discursive sub-items a), b)…; `[]` for an objective question. */
  items: DraftItem[];
  /** The statement depends on a figure, table, graph or code block that text cannot carry. */
  needsFigure: boolean;
  /** Filled by `validateDraft`. */
  problems: string[];
}

/**
 * The header patterns tried in order; the first that matches a line wins. Group 1
 * (or the named group `number`) is the question number. The discursive pattern
 * comes before the ordinary one so "QUESTÃO DISCURSIVA 3" is not read as question
 * 3 of the objective sequence.
 */
export const DEFAULT_HEADER_PATTERNS: readonly RegExp[] = [
  /^\s*QUEST[ÃA]O\s+DISCURSIVA\s+(?:N[º°O]?\s*)?(\d{1,3})\b/iu,
  /^\s*QUEST[ÃA]O\s+(?:N[º°O]?\s*)?(\d{1,3})\b/iu,
  /^\s*(\d{1,3})\s*[.)]\s*/u,
];

/**
 * Splits pages by question headers and strips running headers/footers repeated
 * on at least half of the pages. The header line is not part of the chunk; a
 * remainder on the same line (as in "12. A partir de…") is. The first question
 * starts the draft; text before it is ignored. `QUESTIONÁRIO DE PERCEPÇÃO` ends
 * the draft, but only after at least one question — a questionnaire on a cover
 * page is not the end of the exam.
 */
export function chunkQuestions(
  pages: readonly { page: number; text: string }[],
  opts?: { headerPatterns?: RegExp[] },
): QuestionChunk[] {
  const patterns = opts?.headerPatterns ?? DEFAULT_HEADER_PATTERNS;
  const cleaned = stripRunningLines(pages, patterns);
  const chunks: QuestionChunk[] = [];
  const counters = { objective: 0, discursive: 0 };
  let current: QuestionChunk | null = null;

  outer: for (const page of cleaned) {
    for (const line of page.text.split("\n")) {
      if (isPerceptionSurvey(line)) {
        if (chunks.length > 0 || current !== null) break outer;
        continue;
      }

      const header = matchHeader(line, patterns);
      if (header !== null) {
        if (current !== null) chunks.push(finish(current));
        const kind = header.discursive ? "discursive" : "objective";
        const number = header.number > 0 ? header.number : counters[kind] + 1;
        counters[kind] = Math.max(counters[kind], number);
        current = {
          number,
          discursive: header.discursive,
          page: page.page,
          text: header.rest,
        };
        continue;
      }

      if (current !== null) {
        current.text = current.text === "" ? line : `${current.text}\n${line}`;
      }
    }
  }

  if (current !== null) chunks.push(finish(current));
  return chunks;
}

/**
 * Fills `problems` deterministically and returns the same list. When the chunk
 * text is given, a statement, option or item whose words do not all occur in
 * that text is flagged `texto não encontrado na página`.
 */
export function validateDraft(q: DraftQuestion, optionsPerQuestion: 4 | 5, sourceText?: string): string[] {
  const problems: string[] = [];

  if (q.statement.trim() === "") problems.push("empty statement");

  if (!q.discursive) {
    if (q.options.length !== optionsPerQuestion) {
      problems.push(`${q.options.length} options, expected ${optionsPerQuestion}`);
    }
    if (hasDuplicateOptions(q.options)) problems.push("duplicate options");
  }

  if (sourceText !== undefined && !draftAppearsInSource(q, sourceText)) {
    problems.push("texto não encontrado na página");
  }

  q.problems = problems;
  return problems;
}

interface HeaderMatch {
  number: number;
  discursive: boolean;
  rest: string;
}

function matchHeader(line: string, patterns: readonly RegExp[]): HeaderMatch | null {
  for (const pattern of patterns) {
    pattern.lastIndex = 0;
    const match = pattern.exec(line);
    pattern.lastIndex = 0;
    if (match === null) continue;

    const captured = match.groups?.number ?? match[1];
    const parsed = captured === undefined ? Number.NaN : Number(captured);
    const number = Number.isInteger(parsed) && parsed > 0 ? parsed : 0;
    return {
      number,
      discursive: /DISCURSIVA/iu.test(match[0]),
      rest: line.slice(match[0].length).trim(),
    };
  }
  return null;
}

function isHeaderLine(line: string, patterns: readonly RegExp[]): boolean {
  return patterns.some((pattern) => {
    pattern.lastIndex = 0;
    const matched = pattern.test(line);
    pattern.lastIndex = 0;
    return matched;
  });
}

function isPerceptionSurvey(line: string): boolean {
  return /^questionario de percepcao\b/u.test(stripAccents(line.trim()));
}

/** Removes lines repeated in the top or bottom edge of at least half of the pages. */
function stripRunningLines(
  pages: readonly { page: number; text: string }[],
  patterns: readonly RegExp[],
): { page: number; text: string }[] {
  if (pages.length === 0) return [];

  const linesByPage = pages.map((page) => normalizeNewlines(page.text).split("\n"));
  const edgeLines = linesByPage.map(edgeLineSet);
  const occurrences = new Map<string, number>();
  for (const lines of edgeLines) {
    for (const line of lines) occurrences.set(line, (occurrences.get(line) ?? 0) + 1);
  }

  const threshold = Math.max(2, Math.ceil(pages.length / 2));
  const removable = new Set<string>();
  for (const [line, count] of occurrences) {
    if (line === "" || count < threshold) continue;
    if (isHeaderLine(line, patterns)) continue;
    removable.add(line);
  }

  return pages.map((page, index) => ({
    page: page.page,
    text: (linesByPage[index] ?? []).filter((line) => !removable.has(normalizeLine(line))).join("\n"),
  }));
}

/** The first and last two non-empty lines; the places a running header/footer lives. */
function edgeLineSet(lines: readonly string[]): Set<string> {
  const nonEmpty = lines.map(normalizeLine).filter((line) => line !== "");
  return new Set([...nonEmpty.slice(0, 2), ...nonEmpty.slice(-2)]);
}

function normalizeLine(line: string): string {
  return line.normalize("NFKC").replace(/\s+/gu, " ").trim();
}

function normalizeNewlines(text: string): string {
  return text.replace(/\r\n?/gu, "\n");
}

function stripAccents(text: string): string {
  return text
    .normalize("NFD")
    .replace(/\p{M}+/gu, "")
    .toLowerCase();
}

function finish(chunk: QuestionChunk): QuestionChunk {
  return { ...chunk, text: chunk.text.replace(/[ \t]+$/gmu, "").trim() };
}

function hasDuplicateOptions(options: readonly string[]): boolean {
  const seen = new Set<string>();
  for (const option of options) {
    const normalized = option.normalize("NFKC").replace(/\s+/gu, " ").trim().toLowerCase();
    if (normalized === "") continue;
    if (seen.has(normalized)) return true;
    seen.add(normalized);
  }
  return false;
}

function draftAppearsInSource(q: DraftQuestion, sourceText: string): boolean {
  const sourceWords = wordSet(sourceText);
  const candidates = [q.statement, ...q.options, ...q.items.map((item) => item.text)];
  return candidates.every((candidate) => {
    const words = wordTokens(candidate);
    return words.every((word) => sourceWords.has(word));
  });
}

function wordSet(text: string): Set<string> {
  return new Set(wordTokens(text));
}

function wordTokens(text: string): string[] {
  return (
    text
      .normalize("NFKD")
      .replace(/\p{M}+/gu, "")
      .toLowerCase()
      .match(/[\p{L}\p{N}]+/gu) ?? []
  );
}
