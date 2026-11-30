/**
 * S-103 — question bank files, pure side.
 *
 * A bank file is JSON: the bank's origin (official or AI-generated), the board,
 * the year, the notice (edital) and the questions. Each question is either
 * multiple choice, short answer or discursive. The answer key is validated here
 * and stored apart by `src/state/evidence-store.ts`; `parseBankFile` never
 * prints it back inside a problem message.
 *
 * S-105 adds the rubrics a bank may carry for its discursive questions. The
 * S-99 schema applies; an official rubric is accepted only when the bank is
 * official and the notice names it.
 *
 * `src/ingestion` may import `src/core` and `src/state` only (AGENTS.md).
 */
import { parseRubric, type Rubric } from "../core/rubric.ts";

export type BankOrigin = "official" | "ai_generated";

export type QuestionKind = "multiple_choice" | "short_answer" | "discursive";

export const BANK_ORIGINS: readonly BankOrigin[] = ["official", "ai_generated"];
export const QUESTION_KINDS: readonly QuestionKind[] = ["multiple_choice", "short_answer", "discursive"];

export interface BankNotice {
  title: string;
  sourceId?: string;
  rubricIds?: string[];
}

export interface BankQuestionFigure {
  /** Path to the image, relative to the bank file's directory; `..` is refused. */
  file: string;
  /** Statement text; it may not repeat the key or a hidden cue (invariant 4). */
  caption?: string;
  /** Page of the exam the figure was printed on, when the bank file knows it. */
  page?: number;
}

export interface BankQuestion {
  questionId: string;
  statement: string;
  kind: QuestionKind;
  options?: string[];
  /** Required for `multiple_choice` and `short_answer`; stored apart. */
  key?: string;
  /** Required for `discursive`. */
  rubricId?: string;
  skills?: string[];
  /**
   * Optional per-question marker. It must agree with the bank's origin: an
   * official bank cannot contain a generated question (S-103).
   */
  origin?: BankOrigin;
  /** S-124: images the statement needs, resolved relative to the bank file. */
  figures?: BankQuestionFigure[];
}

export interface BankFile {
  bankId: string;
  origin: BankOrigin;
  board?: string;
  year?: number;
  notice?: BankNotice;
  questions: BankQuestion[];
  /** Rubrics the discursive questions name (S-105), in S-99's schema. */
  rubrics?: Rubric[];
  /** S-125: optional exam profile this bank belongs to; linked on import. */
  profileId?: string;
}

/**
 * Reads one bank file. Every rule violation becomes a string in `problems` and
 * the whole bank stays unimportable; nothing throws on malformed JSON. The
 * returned bank keeps the fields that could be read, so a caller can report how
 * many questions were found next to the problems.
 */
export function parseBankFile(json: string): { bank: BankFile; problems: string[] } {
  const problems: string[] = [];
  let raw: unknown;
  try {
    raw = JSON.parse(json);
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    return { bank: emptyBank(), problems: [`invalid JSON: ${message}`] };
  }
  if (!isRecord(raw)) return { bank: emptyBank(), problems: ["the bank file must be a JSON object"] };

  const bankId = nonEmptyString(raw["bankId"]);
  if (bankId === null) problems.push("bankId must be a non-empty string");

  const origin = readOrigin(raw["origin"], "origin", problems);
  const bankOrigin = origin ?? "official";

  const board = optionalString(raw["board"], "board", problems);
  const year = readYear(raw["year"], problems);
  const notice = readNotice(raw["notice"], problems);
  const rubrics = readRubrics(raw["rubrics"], bankOrigin, notice, problems);
  const profileId = optionalString(raw["profileId"], "profileId", problems);

  const questions: BankQuestion[] = [];
  const seen = new Set<string>();
  const rawQuestions = raw["questions"];
  if (!Array.isArray(rawQuestions) || rawQuestions.length === 0) {
    problems.push("questions must be a non-empty array");
  } else {
    rawQuestions.forEach((rawQuestion, index) => {
      const question = readQuestion(rawQuestion, index, bankOrigin, seen, problems);
      if (question !== null) questions.push(question);
    });
  }

  const bank: BankFile = { bankId: bankId ?? "", origin: bankOrigin, questions };
  if (board !== undefined) bank.board = board;
  if (year !== undefined) bank.year = year;
  if (notice !== undefined) bank.notice = notice;
  if (rubrics !== undefined) bank.rubrics = rubrics;
  if (profileId !== undefined) bank.profileId = profileId;
  return { bank, problems };
}

function emptyBank(): BankFile {
  return { bankId: "", origin: "official", questions: [] };
}

function readQuestion(
  raw: unknown,
  index: number,
  bankOrigin: BankOrigin,
  seen: Set<string>,
  problems: string[],
): BankQuestion | null {
  const where = `questions[${index}]`;
  if (!isRecord(raw)) {
    problems.push(`${where} must be an object`);
    return null;
  }

  const questionId = nonEmptyString(raw["questionId"]);
  if (questionId === null) {
    problems.push(`${where}.questionId must be a non-empty string`);
    return null;
  }
  const label = `${where} ('${questionId}')`;
  if (seen.has(questionId)) {
    problems.push(`${label} repeats questionId '${questionId}'`);
    return null;
  }
  seen.add(questionId);

  const statement = nonEmptyString(raw["statement"]);
  if (statement === null) problems.push(`${label}.statement must be a non-empty string`);

  const kind = readKind(raw["kind"], `${label}.kind`, problems);
  if (statement === null || kind === null) return null;

  const question: BankQuestion = { questionId, statement, kind };

  const options = readStringArray(raw["options"], `${label}.options`, problems);
  if (kind === "multiple_choice" && options === undefined) {
    problems.push(`${label} is multiple_choice and needs options`);
  }
  if (options !== undefined) question.options = options;

  const key = raw["key"];
  if (key !== undefined) {
    if (typeof key === "string" && key.trim() !== "") question.key = key;
    else problems.push(`${label}.key must be a non-empty string`);
  }

  const rubricId = optionalString(raw["rubricId"], `${label}.rubricId`, problems);
  if (rubricId !== undefined) question.rubricId = rubricId;

  const skills = readStringArray(raw["skills"], `${label}.skills`, problems);
  if (skills !== undefined) question.skills = skills;

  const figures = readFigures(raw["figures"], `${label}.figures`, question.key, problems);
  if (figures !== undefined) question.figures = figures;

  const origin = raw["origin"] === undefined ? undefined : readOrigin(raw["origin"], `${label}.origin`, problems);
  if (origin !== undefined && origin !== null) {
    question.origin = origin;
    if (origin !== bankOrigin) {
      problems.push(
        bankOrigin === "official"
          ? `${label} is marked '${origin}' inside an official bank; generated questions live in their own bank`
          : `${label} is marked '${origin}' inside an '${bankOrigin}' bank`,
      );
    }
  }

  if ((kind === "multiple_choice" || kind === "short_answer") && question.key === undefined) {
    problems.push(`${label} is ${kind} and needs a key`);
  }
  if (kind === "discursive" && question.rubricId === undefined) {
    problems.push(`${label} is discursive and needs a rubricId`);
  }

  return question;
}

function readOrigin(value: unknown, field: string, problems: string[]): BankOrigin | null {
  if (value === "official" || value === "ai_generated") return value;
  problems.push(`${field} must be one of: ${BANK_ORIGINS.join(", ")}`);
  return null;
}

function readKind(value: unknown, field: string, problems: string[]): QuestionKind | null {
  if (value === "multiple_choice" || value === "short_answer" || value === "discursive") return value;
  problems.push(`${field} must be one of: ${QUESTION_KINDS.join(", ")}`);
  return null;
}

function readYear(value: unknown, problems: string[]): number | undefined {
  if (value === undefined) return undefined;
  if (typeof value === "number" && Number.isInteger(value) && value > 0 && value <= 9999) return value;
  problems.push("year must be a positive integer when present");
  return undefined;
}

/**
 * S-124 — the figures a question needs. `file` must stay inside the bank
 * file's directory: an absolute path or a `..` segment is refused here, before
 * any file is read. A caption is statement text, so it may not equal (or, for a
 * key long enough to be meaningful, contain) the question's key nor any hidden
 * cue passed by the caller (invariant 4).
 */
function readFigures(
  value: unknown,
  field: string,
  key: string | undefined,
  problems: string[],
): BankQuestionFigure[] | undefined {
  if (value === undefined) return undefined;
  if (!Array.isArray(value)) {
    problems.push(`${field} must be an array when present`);
    return undefined;
  }

  const figures: BankQuestionFigure[] = [];
  value.forEach((raw, index) => {
    const where = `${field}[${index}]`;
    if (!isRecord(raw)) {
      problems.push(`${where} must be an object`);
      return;
    }

    const file = nonEmptyString(raw["file"]);
    if (file === null) {
      problems.push(`${where}.file must be a non-empty string`);
    } else if (escapesBankDirectory(file)) {
      problems.push(`${where}.file '${file}' must stay inside the bank file's directory`);
    }

    const caption = optionalString(raw["caption"], `${where}.caption`, problems);
    if (caption !== undefined) {
      const problem = captionProblem(caption, key);
      if (problem !== null) problems.push(`${where}.caption ${problem}`);
    }

    const page = readPage(raw["page"], `${where}.page`, problems);
    if (file === null || escapesBankDirectory(file)) return;

    const figure: BankQuestionFigure = { file };
    if (caption !== undefined) figure.caption = caption;
    if (page !== undefined) figure.page = page;
    figures.push(figure);
  });
  return figures;
}

/**
 * The caption rule of invariant 4: statement text never repeats the expected
 * value or a hidden cue. A one-character multiple-choice key is only compared
 * for equality, so an option letter does not reject every caption.
 */
export function captionProblem(
  caption: string,
  key: string | undefined,
  hiddenCues: readonly string[] = [],
): string | null {
  const text = normalizeCaption(caption);
  if (key !== undefined) {
    const expected = normalizeCaption(key);
    if (expected !== "" && (text === expected || (expected.length >= 3 && text.includes(expected)))) {
      return "repeats the question's key";
    }
  }
  for (const cue of hiddenCues) {
    const hidden = normalizeCaption(cue);
    if (hidden !== "" && text.includes(hidden)) return "repeats a hidden cue";
  }
  return null;
}

function normalizeCaption(value: string): string {
  return value.trim().replace(/\s+/g, " ").toLowerCase();
}

/** Absolute paths, drive letters and `..` segments never leave the bank directory. */
function escapesBankDirectory(file: string): boolean {
  const normalized = file.replaceAll("\\", "/");
  if (normalized.startsWith("/") || /^[A-Za-z]:/.test(normalized)) return true;
  return normalized.split("/").includes("..");
}

function readPage(value: unknown, field: string, problems: string[]): number | undefined {
  if (value === undefined) return undefined;
  if (typeof value === "number" && Number.isInteger(value) && value > 0) return value;
  problems.push(`${field} must be a positive integer when present`);
  return undefined;
}

function readNotice(value: unknown, problems: string[]): BankNotice | undefined {
  if (value === undefined) return undefined;
  if (!isRecord(value)) {
    problems.push("notice must be an object when present");
    return undefined;
  }

  const title = nonEmptyString(value["title"]);
  if (title === null) problems.push("notice.title must be a non-empty string");

  const sourceId = optionalString(value["sourceId"], "notice.sourceId", problems);
  const rubricIds = readStringArray(value["rubricIds"], "notice.rubricIds", problems);

  const notice: BankNotice = { title: title ?? "" };
  if (sourceId !== undefined) notice.sourceId = sourceId;
  if (rubricIds !== undefined) notice.rubricIds = rubricIds;
  return notice;
}

function readRubrics(
  value: unknown,
  bankOrigin: BankOrigin,
  notice: BankNotice | undefined,
  problems: string[],
): Rubric[] | undefined {
  if (value === undefined) return undefined;
  if (!Array.isArray(value)) {
    problems.push("rubrics must be an array when present");
    return undefined;
  }

  const rubrics: Rubric[] = [];
  const seen = new Set<string>();
  value.forEach((raw, index) => {
    const where = `rubrics[${index}]`;
    let rubric: Rubric;
    try {
      rubric = parseRubric(raw);
    } catch (error) {
      problems.push(`${where}: ${messageOf(error)}`);
      return;
    }
    if (seen.has(rubric.rubricId)) {
      problems.push(`${where} repeats rubricId '${rubric.rubricId}'`);
      return;
    }
    seen.add(rubric.rubricId);

    if (!rubric.official) {
      rubrics.push(rubric);
      return;
    }
    // An official grade needs an official notice that names the rubric; any
    // other combination is refused here, never downgraded silently.
    if (bankOrigin !== "official") {
      problems.push(
        `${where} ('${rubric.rubricId}') is official inside an '${bankOrigin}' bank; an official rubric needs an official notice`,
      );
      return;
    }
    if (!(notice?.rubricIds ?? []).includes(rubric.rubricId)) {
      problems.push(`${where} ('${rubric.rubricId}') is official but notice.rubricIds does not name it`);
      return;
    }
    rubrics.push(rubric);
  });
  return rubrics;
}

function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function readStringArray(value: unknown, field: string, problems: string[]): string[] | undefined {
  if (value === undefined) return undefined;
  if (!Array.isArray(value) || value.some((item) => nonEmptyString(item) === null)) {
    problems.push(`${field} must be an array of non-empty strings`);
    return undefined;
  }
  return [...value];
}

function optionalString(value: unknown, field: string, problems: string[]): string | undefined {
  if (value === undefined) return undefined;
  const text = nonEmptyString(value);
  if (text === null) problems.push(`${field} must be a non-empty string when present`);
  return text ?? undefined;
}

function nonEmptyString(value: unknown): string | null {
  return typeof value === "string" && value.trim() !== "" ? value : null;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}
