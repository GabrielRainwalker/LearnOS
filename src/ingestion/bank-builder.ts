/**
 * S-127 — assembling a bank from a draft, the official keys, rubrics and skills.
 *
 * This module is pure: it receives what the orchestration read and returns the
 * bank file object plus the problem report. The origin is decided here, not by
 * a model: a bank is official only when every non-annulled objective question
 * has a key from the gabarito. A discursive rubric is built from the padrão de
 * resposta, one criterion per item, always formative (`official: false`).
 *
 * `src/ingestion` may import `src/core` and `src/state` only (AGENTS.md).
 */
import type { ExamProfile } from "../core/exam.ts";
import type { Rubric, RubricCriterion } from "../core/rubric.ts";
import type { AnswerKey } from "./answer-key.ts";
import type { DraftItem, DraftQuestion } from "./exam-pdf.ts";
import type { BankFile, BankOrigin, BankQuestion } from "./question-bank.ts";

/** The bank file shape `/bank import` reads (S-103). */
export type QuestionBankFile = BankFile;

export interface BuildProblem {
  question: string;
  problem: string;
}

/** Everything the pure assembly needs; the orchestration adds `costUsd` to the report. */
export interface BuildInput {
  bankId: string;
  board: string;
  year: number | null;
  profile: ExamProfile | null;
  drafts: DraftQuestion[];
  keys: Map<number, AnswerKey> | null;
  rubrics: Map<number, Rubric>;
  /** Keyed by `bankQuestionId`: the helper's 1–2 skill ids (or free text without a profile). */
  skills: Map<string, string[]>;
}

export interface BuildReport {
  imported: number;
  skippedAnnulled: number[];
  withoutKey: number[];
  problems: BuildProblem[];
  costUsd: number;
}

/** The stable id of one draft question inside its bank; objective and discursive numbers are separate. */
export function bankQuestionId(bankId: string, draft: Pick<DraftQuestion, "number" | "discursive">): string {
  return `${bankId}-${draft.discursive ? "d" : "q"}${draft.number}`;
}

/**
 * Builds the bank object and the report. An annulled question is skipped and
 * listed; an objective question without a key is imported as practice and
 * listed in `withoutKey`; skills outside the profile's knowledge list are
 * dropped with a problem line. Without a profile, skills stay free text and the
 * report says so.
 */
export function assembleBank(input: BuildInput): { bank: QuestionBankFile; report: BuildReport } {
  const problems: BuildProblem[] = [];
  const skippedAnnulled: number[] = [];
  const withoutKey: number[] = [];
  const questions: BankQuestion[] = [];
  const usedRubrics: Rubric[] = [];

  if (input.profile === null) {
    problems.push({
      question: "habilidades",
      problem: "sem perfil: as habilidades ficaram em texto livre e não foram conferidas contra um edital",
    });
  }

  for (const draft of input.drafts) {
    const key = input.drafts.length > 0 ? input.keys?.get(draft.number) : undefined;
    if (!draft.discursive && key === "ANULADA") {
      skippedAnnulled.push(draft.number);
      continue;
    }

    const questionId = bankQuestionId(input.bankId, draft);
    if (draft.discursive) {
      const rubric = input.rubrics.get(draft.number);
      if (rubric === undefined) {
        problems.push({ question: questionId, problem: "questão discursiva sem rubrica do padrão de resposta" });
        continue;
      }
      if (!usedRubrics.some((candidate) => candidate.rubricId === rubric.rubricId)) usedRubrics.push(rubric);
      const question: BankQuestion = {
        questionId,
        statement: draft.statement,
        kind: "discursive",
        rubricId: rubric.rubricId,
      };
      addSkills(question, input, questionId, problems);
      questions.push(question);
      continue;
    }

    if (key === undefined) withoutKey.push(draft.number);
    const kind = draft.options.length >= 2 ? "multiple_choice" : "short_answer";
    const question: BankQuestion = { questionId, statement: draft.statement, kind };
    if (draft.options.length > 0) question.options = [...draft.options];
    if (typeof key === "string" && key !== "ANULADA") question.key = key;
    addSkills(question, input, questionId, problems);
    questions.push(question);
  }

  const objective = input.drafts.filter((draft) => !draft.discursive);
  const annulled = new Set(skippedAnnulled);
  const official =
    input.keys !== null &&
    objective.every((draft) => annulled.has(draft.number) || typeof input.keys?.get(draft.number) === "string");

  const origin: BankOrigin = official ? "official" : "ai_generated";
  if (!official) {
    const reason = input.keys === null ? "sem gabarito" : "gabarito incompleto";
    problems.push({
      question: "origem",
      problem:
        `${reason}: ${withoutKey.length} questão(ões) objetiva(s) sem chave; ` +
        "o banco foi importado como prática e /exam não pontua essas questões",
    });
  }

  const bank: QuestionBankFile = { bankId: input.bankId, origin, questions };
  if (input.board.trim() !== "") bank.board = input.board;
  if (input.year !== null) bank.year = input.year;
  if (input.profile !== null) bank.profileId = input.profile.profileId;
  if (usedRubrics.length > 0) bank.rubrics = usedRubrics;

  return {
    bank,
    report: {
      imported: questions.length,
      skippedAnnulled,
      withoutKey,
      problems,
      costUsd: 0,
    },
  };
}

function addSkills(question: BankQuestion, input: BuildInput, questionId: string, problems: BuildProblem[]): void {
  const raw = input.skills.get(questionId) ?? [];
  const unique = [...new Set(raw.map((skill) => skill.trim()).filter((skill) => skill !== ""))].slice(0, 2);
  if (input.profile === null) {
    if (unique.length > 0) question.skills = unique;
    return;
  }

  const allowed = new Set(input.profile.knowledge.map((item) => item.skill));
  const kept: string[] = [];
  for (const skill of unique) {
    if (allowed.has(skill)) kept.push(skill);
    else
      problems.push({
        question: questionId,
        problem: `habilidade '${skill}' não está na lista do perfil e foi descartada`,
      });
  }
  if (kept.length > 0) question.skills = kept;
}

/**
 * Builds one formative rubric from the padrão de resposta. The padrão is split
 * by the question header and by the item letters; each item of the statement
 * becomes one criterion with levels 0, half and full, where full is the item's
 * own padrão text. Item points come from the statement, never from the model.
 */
export function buildDiscursiveRubric(
  bankId: string,
  draft: DraftQuestion,
  standardText: string,
): { rubric: Rubric; problems: BuildProblem[] } {
  const problems: BuildProblem[] = [];
  const questionId = bankQuestionId(bankId, draft);
  const section = sectionFor(standardText, draft.number);
  if (section.trim() === "") {
    problems.push({ question: questionId, problem: "padrão de resposta sem texto para esta questão" });
  }
  const itemTexts = readItemTexts(section);

  const criteria: RubricCriterion[] = [];
  const items = draft.items.length > 0 ? draft.items : [wholeQuestionItem(section)];
  for (const item of items) {
    const fullText = itemTexts.get(item.letter.toLowerCase()) ?? section.trim();
    if (fullText === "") {
      problems.push({ question: questionId, problem: `item '${item.letter}' sem texto no padrão de resposta` });
    }
    const points = item.points !== null && item.points > 0 ? item.points : 1;
    if (item.points === null) {
      problems.push({ question: questionId, problem: `item '${item.letter}' sem pontuação no enunciado; usando 1` });
    }
    criteria.push({
      id: `item-${item.letter.toLowerCase()}`,
      title: draft.items.length > 0 ? `Item ${item.letter.toUpperCase()}` : "Resposta",
      levels: [
        { score: 0, descriptor: "Não atende ao item." },
        { score: points / 2, descriptor: "Atende parcialmente ao item." },
        { score: points, descriptor: fullText === "" ? item.text : fullText },
      ],
    });
  }

  return {
    rubric: {
      rubricId: `rub-${bankId}-d${draft.number}`,
      official: false,
      criteria,
    },
    problems,
  };
}

function wholeQuestionItem(section: string): DraftItem {
  return { letter: "a", text: section.trim(), points: null };
}

/** The lines of one question in the padrão, or the whole text when it has no headers. */
function sectionFor(text: string, number: number): string {
  const header = /^\s*QUEST[ÃA]O(?:\s+DISCURSIVA)?\s*(?:N[º°O]?\s*)?(\d{1,3})\b.*$/gimu;
  const starts: { number: number; end: number; start: number }[] = [];
  for (const match of text.matchAll(header)) {
    const digits = match[1];
    if (digits === undefined || match.index === undefined) continue;
    starts.push({ number: Number(digits), start: match.index, end: match.index + match[0].length });
  }
  if (starts.length === 0) return text;
  const index = starts.findIndex((start) => start.number === number);
  if (index === -1) return text;
  const current = starts[index];
  const next = starts[index + 1];
  if (current === undefined) return text;
  return text.slice(current.end, next === undefined ? undefined : next.start);
}

/** Item letters and their text; lines after an item belong to it until the next letter. */
function readItemTexts(section: string): Map<string, string> {
  const items = new Map<string, string>();
  let letter: string | null = null;
  let buffer: string[] = [];
  const flush = (): void => {
    if (letter !== null) items.set(letter, buffer.join("\n").trim());
  };

  for (const line of section.split(/\r?\n/u)) {
    const match = /^\s*([a-z])\)\s*(.*)$/iu.exec(line);
    if (match !== null) {
      flush();
      letter = (match[1] ?? "a").toLowerCase();
      buffer = [match[2] ?? ""];
      continue;
    }
    if (letter !== null) buffer.push(line);
  }
  flush();
  return items;
}
