/**
 * S-125 — exam profile files (the edital), pure side.
 *
 * A profile is JSON: the id and title of the exam, the board and year, the
 * total time, the number of options per question, the sections — each with its
 * kind, its size and an optional skill filter — the knowledge objects with the
 * labels the learner sees, and the scoring notes.
 *
 * Problems are reported, never thrown, so `/concurso add` can show every
 * violation at once. The returned profile keeps the fields that could be read.
 * `src/ingestion` may import `src/core` and `src/state` only (AGENTS.md).
 */
import type { ExamProfile, ExamProfileKnowledge, ExamProfileSection } from "../core/exam.ts";

export type { ExamProfile, ExamProfileKnowledge, ExamProfileSection } from "../core/exam.ts";

const SECTION_KINDS: readonly ExamProfileSection["kind"][] = ["multiple_choice", "discursive"];

/**
 * Reads one profile file. It never throws: invalid JSON, an invalid field or a
 * repeated section id becomes a string in `problems` and the caller refuses the
 * profile while still being able to report what was read.
 */
export function parseProfileFile(raw: string): { profile: ExamProfile; problems: string[] } {
  const problems: string[] = [];
  let value: unknown;
  try {
    value = JSON.parse(raw);
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    return { profile: emptyProfile(), problems: [`invalid JSON: ${message}`] };
  }
  if (!isRecord(value)) return { profile: emptyProfile(), problems: ["the profile file must be a JSON object"] };

  const profileId = nonEmptyString(value["profileId"]);
  if (profileId === null) problems.push("profileId must be a non-empty string");

  const title = nonEmptyString(value["title"]);
  if (title === null) problems.push("title must be a non-empty string");

  const board = nonEmptyString(value["board"]);
  if (board === null) problems.push("board must be a non-empty string");

  const year = readYear(value["year"], problems);
  const examDate = readOptionalString(value["examDate"], "examDate", problems);
  const durationMinutes = readPositiveInteger(value["durationMinutes"], "durationMinutes", problems);
  const optionsPerQuestion = readOptions(value["optionsPerQuestion"], problems);
  const sections = readSections(value["sections"], problems);
  const knowledge = readKnowledge(value["knowledge"], problems);
  const scoringNotes = readOptionalString(value["scoringNotes"], "scoringNotes", problems);

  const profile: ExamProfile = {
    profileId: profileId ?? "",
    title: title ?? "",
    board: board ?? "",
    year: year ?? 0,
    durationMinutes: durationMinutes ?? 0,
    optionsPerQuestion: optionsPerQuestion ?? 5,
    sections,
    knowledge,
  };
  if (examDate !== undefined) profile.examDate = examDate;
  if (scoringNotes !== undefined) profile.scoringNotes = scoringNotes;
  return { profile, problems };
}

function emptyProfile(): ExamProfile {
  return {
    profileId: "",
    title: "",
    board: "",
    year: 0,
    durationMinutes: 0,
    optionsPerQuestion: 5,
    sections: [],
    knowledge: [],
  };
}

function readSections(value: unknown, problems: string[]): ExamProfileSection[] {
  if (!Array.isArray(value) || value.length === 0) {
    problems.push("sections must be a non-empty array");
    return [];
  }

  const sections: ExamProfileSection[] = [];
  const seen = new Set<string>();
  value.forEach((raw, index) => {
    const where = `sections[${index}]`;
    if (!isRecord(raw)) {
      problems.push(`${where} must be an object`);
      return;
    }

    const id = nonEmptyString(raw["id"]);
    if (id === null) {
      problems.push(`${where}.id must be a non-empty string`);
    } else if (seen.has(id)) {
      problems.push(`${where} repeats the duplicate section id '${id}'`);
    }
    const label = nonEmptyString(raw["label"]);
    if (label === null) problems.push(`${where}.label must be a non-empty string`);

    const kind = readSectionKind(raw["kind"], `${where}.kind`, problems);
    const count = readPositiveInteger(raw["count"], `${where}.count`, problems);
    const skills = readStringArray(raw["skills"], `${where}.skills`, problems);

    if (id === null || seen.has(id) || label === null || kind === null || count === null) return;
    seen.add(id);
    const section: ExamProfileSection = { id, label, kind, count };
    if (skills !== undefined) section.skills = skills;
    sections.push(section);
  });
  return sections;
}

function readKnowledge(value: unknown, problems: string[]): ExamProfileKnowledge[] {
  if (!Array.isArray(value)) {
    problems.push("knowledge must be an array");
    return [];
  }

  const knowledge: ExamProfileKnowledge[] = [];
  const seen = new Set<string>();
  value.forEach((raw, index) => {
    const where = `knowledge[${index}]`;
    if (!isRecord(raw)) {
      problems.push(`${where} must be an object`);
      return;
    }
    const skill = nonEmptyString(raw["skill"]);
    if (skill === null) {
      problems.push(`${where}.skill must be a non-empty string`);
    } else if (seen.has(skill)) {
      problems.push(`${where} repeats the duplicate knowledge skill '${skill}'`);
    }
    const label = nonEmptyString(raw["label"]);
    if (label === null) problems.push(`${where}.label must be a non-empty string`);
    const description = readOptionalString(raw["description"], `${where}.description`, problems);

    if (skill === null || seen.has(skill) || label === null) return;
    seen.add(skill);
    const item: ExamProfileKnowledge = { skill, label };
    if (description !== undefined) item.description = description;
    knowledge.push(item);
  });
  return knowledge;
}

function readSectionKind(value: unknown, field: string, problems: string[]): ExamProfileSection["kind"] | null {
  if (value === "multiple_choice" || value === "discursive") return value;
  problems.push(`${field} must be one of: ${SECTION_KINDS.join(", ")}`);
  return null;
}

function readOptions(value: unknown, problems: string[]): 4 | 5 | null {
  if (value === 4 || value === 5) return value;
  problems.push("optionsPerQuestion must be 4 or 5");
  return null;
}

function readYear(value: unknown, problems: string[]): number | undefined {
  if (value === undefined) {
    problems.push("year must be a positive integer");
    return undefined;
  }
  if (typeof value === "number" && Number.isInteger(value) && value > 0 && value <= 9999) return value;
  problems.push("year must be a positive integer");
  return undefined;
}

function readPositiveInteger(value: unknown, field: string, problems: string[]): number | null {
  if (typeof value === "number" && Number.isInteger(value) && value > 0) return value;
  problems.push(`${field} must be a positive integer`);
  return null;
}

function readStringArray(value: unknown, field: string, problems: string[]): string[] | undefined {
  if (value === undefined) return undefined;
  if (!Array.isArray(value) || value.length === 0) {
    problems.push(`${field} must be a non-empty array of non-empty strings`);
    return undefined;
  }
  const items: string[] = [];
  for (const item of value) {
    const text = nonEmptyString(item);
    if (text === null) {
      problems.push(`${field} must be a non-empty array of non-empty strings`);
      return undefined;
    }
    items.push(text);
  }
  return items;
}

function readOptionalString(value: unknown, field: string, problems: string[]): string | undefined {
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
