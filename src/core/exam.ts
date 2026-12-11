/**
 * S-104 — exam simulations, pure side.
 *
 * A simulation draws its questions from an imported bank (S-103) and is scored
 * only after submission: during the exam the learner sees no key, no hint and no
 * diagnosis. The draw is deterministic for a seed, so a restart with the same
 * target parameters reconstructs exactly the same questions. This module has no
 * I/O and imports nothing outside `src/core/` (AGENTS.md).
 */
import { DIAGNOSES, type Diagnosis, type ExerciseState } from "./types.ts";

/** S-154 — a result comes from a simulation or from the diagnostic training. */
export type ExamMode = "simulation" | "diagnostic";

/** One section of an exam profile: its kind, its size and an optional skill filter. */
export interface ExamProfileSection {
  id: string;
  label: string;
  kind: "multiple_choice" | "discursive";
  count: number;
  skills?: string[];
}

/** One knowledge object the edital names, with the label the learner sees. */
export interface ExamProfileKnowledge {
  skill: string;
  label: string;
  description?: string;
  /** S-166 — the verbatim edital line the object was read from, when imported. */
  quote?: string;
  /** S-166 — the page that quote comes from. */
  page?: number;
}

/**
 * S-125 — an edital's rules for one exam: sections, time, options and the
 * knowledge objects. The profile is data; the draw is `drawProfileExam`.
 */
export interface ExamProfile {
  profileId: string;
  title: string;
  board: string;
  year: number;
  examDate?: string;
  durationMinutes: number;
  optionsPerQuestion: 4 | 5;
  sections: ExamProfileSection[];
  knowledge: ExamProfileKnowledge[];
  scoringNotes?: string;
}

/** What a draw needs from a question; `src/state`'s `QuestionMeta` is structurally assignable. */
export interface QuestionMeta {
  questionId: string;
  origin: "official" | "ai_generated";
  kind: "multiple_choice" | "short_answer" | "discursive";
  statement: string;
  options?: string[];
  skills?: string[];
}

/** One scored answer; `ok: null` is a discursive answer waiting for S-105. */
export interface ExamAnswer {
  questionId: string;
  ok: boolean | null;
}

export interface ExamScore {
  correct: number;
  total: number;
  pending: number;
}

/**
 * S-154 — one gap found by the diagnostic training: the missed question, the
 * skill it exercises, the diagnosis the learner confirmed and the retest that
 * followed (null when no other question of the skill existed or the training
 * stopped before it).
 */
export interface ExamGap {
  questionId: string;
  skill: string;
  diagnosis: Diagnosis;
  retestQuestionId: string | null;
  retestOk: boolean | null;
}

/** S-152 — the question kinds a rule may allow. */
export type ExamQuestionKind = "multiple_choice" | "true_false" | "short_answer" | "discursive";

/** S-152 — where a confirmed rule came from. */
export type RuleOrigin =
  | { kind: "edital"; ref: string }
  | { kind: "past_exam"; ref: string }
  | { kind: "learner"; ref: string };

/** S-152 — one eliminatory minimum, per section or for the whole exam. */
export interface ExamRuleMinimum {
  sectionId: string | "total";
  minFraction: number;
}

/**
 * S-152 — the exam rules a profile may carry beyond "4 or 5 options". Only
 * confirmed rules reach scoring; `rulesFrom` fills every missing rule with
 * today's behaviour (no penalty, equal weights, no minimum). `allowNegative` is
 * the one exception to clamping a section at zero and is only honoured when a
 * confirmed `edital` rule names it.
 */
export interface ExamRules {
  kinds: ExamQuestionKind[];
  optionsPerQuestion: 2 | 3 | 4 | 5;
  wrongPenalty: number;
  blankScoresZero: boolean;
  sectionWeights: Record<string, number>;
  minimums: ExamRuleMinimum[];
  allowNegative: boolean;
}

/** Every rule key; the store and the helper validate against this list. */
export const EXAM_RULE_KEYS = [
  "kinds",
  "optionsPerQuestion",
  "wrongPenalty",
  "blankScoresZero",
  "sectionWeights",
  "minimums",
  "allowNegative",
] as const;

export type ExamRuleKey = (typeof EXAM_RULE_KEYS)[number];

export function isExamRuleKey(value: string): value is ExamRuleKey {
  return (EXAM_RULE_KEYS as readonly string[]).includes(value);
}

/** The score with rules; always formative, never an official grade. */
export interface RuledScore {
  raw: number;
  weighted: number;
  max: number;
  eliminated: { sectionId: string | "total"; got: number; min: number }[];
  formative: true;
}

/** One question as the pure result builder needs it: the learner's answer, verdict and time. */
export interface ExamItemInput {
  questionId: string;
  kind: "multiple_choice" | "short_answer" | "discursive";
  skills?: string[] | undefined;
  /** Null or absent when the learner left the question unanswered. */
  answer?: string | null;
  /** Objective verdict; ignored for a discursive item. */
  ok?: boolean | null;
  /** When the attempt was recorded; deltas become the item's `seconds`. */
  answeredAt?: string | null;
  /** Discursive only: the rubric total and its maximum, when the item was graded. */
  rubricScore?: number | null;
  rubricMax?: number | null;
  /** Multiple-choice only: how many options the learner saw. */
  optionCount?: number;
  /** S-125: the profile section this item belongs to, when the exam has one. */
  section?: string | null;
}

/** The snapshot pieces, scored answers and feedback the builder folds into one result. */
export interface ExamResultInput {
  examId: string;
  bankId: string;
  profileId?: string | null;
  startedAt: string;
  submittedAt: string;
  minutes: number;
  skills?: string[] | null;
  questions: readonly ExamItemInput[];
  /** The exact text the learner saw; the store keeps it verbatim. */
  reportText?: string;
  /** S-154 — absent means a simulation. */
  mode?: ExamMode;
  /** S-154 — the gaps a diagnostic training found. */
  gaps?: readonly ExamGap[];
}

/** One scored question, as persisted. It never carries the expected answer. */
export interface ExamItemResult {
  questionId: string;
  kind: "multiple_choice" | "discursive";
  skills: string[];
  answer: string; // what the learner typed (normalized letter for MC when available)
  outcome: "correct" | "wrong" | "unanswered" | "pending" | "graded";
  rubricScore: number | null;
  rubricMax: number | null; // discursive only
  seconds: number; // time spent on the question
  /** S-125: the profile section this item belongs to; null outside a profile exam. */
  section: string | null;
}

/** A submitted simulation, durable in the LearnerStore (invariant 6). */
export interface ExamResult {
  examId: string; // = the exam session id
  bankId: string;
  profileId: string | null;
  startedAt: string;
  submittedAt: string;
  minutes: number;
  n: number;
  skillsFilter: string[] | null;
  correct: number;
  total: number;
  pending: number;
  items: ExamItemResult[];
  reportText: string; // the exact report shown at submission
  /** S-154 — `diagnostic` results stay out of the simulation averages. */
  mode?: ExamMode;
  /** S-154 — the gaps found by a diagnostic training. */
  gaps?: ExamGap[];
}

/** The listing shape of `/exam history`; it never parses the per-question items. */
export interface ExamResultSummary {
  examId: string;
  bankId: string;
  profileId: string | null;
  startedAt: string;
  submittedAt: string;
  minutes: number;
  n: number;
  correct: number;
  total: number;
  pending: number;
  /** S-154 — a diagnostic training is listed apart from the simulations. */
  mode?: ExamMode;
  /** S-154 — its gaps, when the summary carries them. */
  gaps?: ExamGap[];
}

/**
 * Folds a submitted simulation into its durable result. Pure: it only counts,
 * normalizes the stored answer and derives per-question time from the attempt
 * timestamps (the first question counts from the exam start). A discursive
 * answer is `graded` only when a rubric score exists; otherwise it is
 * `pending`, never wrong. No key crosses this boundary.
 */
export function buildExamResult(input: ExamResultInput): ExamResult {
  let correct = 0;
  let total = 0;
  let pending = 0;
  let previousAt = input.startedAt;

  const items = input.questions.map((question): ExamItemResult => {
    const raw = (question.answer ?? "").trim();
    const answered = raw !== "";
    const at = answered && question.answeredAt ? Date.parse(question.answeredAt) : Number.NaN;
    let seconds = 0;
    if (answered && Number.isFinite(at)) {
      const previous = Date.parse(previousAt);
      if (Number.isFinite(previous)) seconds = Math.max(0, Math.round((at - previous) / 1000));
      previousAt = question.answeredAt ?? previousAt;
    }

    let outcome: ExamItemResult["outcome"];
    if (!answered) {
      outcome = "unanswered";
    } else if (question.kind === "discursive") {
      outcome =
        question.rubricScore !== null &&
        question.rubricScore !== undefined &&
        question.rubricMax !== null &&
        question.rubricMax !== undefined
          ? "graded"
          : "pending";
    } else {
      outcome = question.ok === true ? "correct" : "wrong";
    }

    if (outcome === "correct") correct += 1;
    if (outcome === "pending") pending += 1;
    if (outcome !== "unanswered") total += 1;

    return {
      questionId: question.questionId,
      kind: question.kind === "discursive" ? "discursive" : "multiple_choice",
      skills: [...(question.skills ?? [])],
      answer:
        question.kind === "multiple_choice" && answered
          ? (normalizeChoice(raw, question.optionCount ?? 26) ?? raw)
          : raw,
      outcome,
      rubricScore: question.kind === "discursive" ? (question.rubricScore ?? null) : null,
      rubricMax: question.kind === "discursive" ? (question.rubricMax ?? null) : null,
      seconds,
      section: question.section ?? null,
    };
  });

  return {
    examId: input.examId,
    bankId: input.bankId,
    profileId: input.profileId ?? null,
    startedAt: input.startedAt,
    submittedAt: input.submittedAt,
    minutes: input.minutes,
    n: input.questions.length,
    skillsFilter: input.skills === undefined || input.skills === null ? null : [...input.skills],
    correct,
    total,
    pending,
    items,
    reportText: input.reportText ?? "",
    mode: input.mode === "diagnostic" ? "diagnostic" : "simulation",
    gaps: (input.gaps ?? []).map((gap) => ({ ...gap })),
  };
}

/**
 * "c", "C", "c)", "(c)", "letra c", "C." → "C"; anything else → null (kept
 * verbatim as the answer). Letters are limited to the item's option count.
 * S-152: a `true_false` item also accepts C/E (certo/errado).
 */
export function normalizeChoice(
  raw: string,
  optionCount: number,
  kind: "multiple_choice" | "true_false" = "multiple_choice",
): string | null {
  const withoutPrefix = raw
    .trim()
    .replace(/^letra\s+/i, "")
    .trim();

  if (kind === "true_false") {
    const word = withoutPrefix.toLowerCase();
    if (word === "certo" || word === "verdadeiro" || word === "v") return "C";
    if (word === "errado" || word === "falso" || word === "f") return "E";
    const truth = /^\(?\s*([A-Za-z])\s*[).]?$/.exec(withoutPrefix);
    const letter = truth?.[1]?.toUpperCase();
    return letter === "C" || letter === "E" ? letter : null;
  }

  const match = /^\(?\s*([A-Za-z])\s*[).]?$/.exec(withoutPrefix);
  if (!match) return null;
  const letter = match[1]?.toUpperCase();
  if (letter === undefined) return null;
  const index = letter.charCodeAt(0) - 65;
  if (!Number.isInteger(optionCount) || index < 0 || index >= optionCount) return null;
  return letter;
}

/** S-194 — one question as the diagnostic selection sees it. */
export interface DiagnosticFigureQuestion {
  questionId: string;
  statement: string;
  /** S-128 figure assets the bank already holds for this question. */
  figureIds?: readonly string[];
  /** True when the bank's source PDF is known, so the marker's page can be rendered. */
  sourceAvailable?: boolean;
}

/** S-194 — one kept question with the figure or the page the card may show. */
export interface DiagnosticQuestionChoice {
  questionId: string;
  /** The statement without the meaningless single-letter extraction run. */
  statement: string;
  figureIds: string[];
  /** The page named by "ver prova original, p. N"; null when there is no marker. */
  page: number | null;
}

/** S-194 — what the diagnostic draw keeps and what the start notice reports. */
export interface DiagnosticFigureSelection {
  kept: DiagnosticQuestionChoice[];
  /** Question ids removed because they need a figure the bank cannot show. */
  skipped: string[];
  /** One line for the session-start notice; null when nothing was skipped. */
  notice: string | null;
}

/** The legacy extraction marker: "[… figuras/tabelas: ver prova original, p. N]". */
const ORIGINAL_PAGE_MARKER = /ver prova original,\s*p\.\s*(\d+)/i;

/**
 * S-194 — chooses the diagnostic questions the card can actually present.
 *
 * A question with a figure asset is kept and exposes the asset. Without one, a
 * "ver prova original, p. N" marker is kept only when the bank's source PDF is
 * known, exposing the page to render. A question with neither is skipped and
 * counted, so the learner reads why the training is shorter instead of a
 * garbled statement. Single-letter extraction runs (≥ 12 tokens of length 1,
 * such as the concrete poem of ENADE 2019 Q02) are dropped from the display.
 */
export function selectDiagnosticQuestions(questions: readonly DiagnosticFigureQuestion[]): DiagnosticFigureSelection {
  const kept: DiagnosticQuestionChoice[] = [];
  const skipped: string[] = [];

  for (const question of questions) {
    const marker = ORIGINAL_PAGE_MARKER.exec(question.statement);
    const page = marker === null ? null : Number(marker[1]);
    const figureIds = [...(question.figureIds ?? [])];
    const statement = dropSingleLetterRuns(question.statement).trim();

    if (figureIds.length > 0) {
      kept.push({ questionId: question.questionId, statement, figureIds, page });
      continue;
    }
    if (page !== null) {
      if (question.sourceAvailable === true) {
        kept.push({ questionId: question.questionId, statement, figureIds: [], page });
      } else {
        skipped.push(question.questionId);
      }
      continue;
    }
    kept.push({ questionId: question.questionId, statement, figureIds: [], page: null });
  }

  return { kept, skipped, notice: skippedNotice(skipped.length) };
}

/** The one-line start notice; singular and plural both read naturally. */
function skippedNotice(count: number): string | null {
  if (count <= 0) return null;
  const questions = count === 1 ? "questão pulada" : "questões puladas";
  return `${count} ${questions}: depende de figura que o banco não tem`;
}

/**
 * S-194 — removes every run of at least twelve tokens whose length is one.
 * Extraction of a concrete poem (or a broken column) leaves such a run; it is
 * display noise, never a question. Text without such a run is returned exactly
 * as it came, keeping its line breaks.
 */
function dropSingleLetterRuns(text: string): string {
  const tokens = text.split(/\s+/).filter((token) => token.length > 0);
  if (tokens.length === 0) return text;
  const dropped = new Set<number>();
  for (let index = 0; index < tokens.length; index++) {
    if (letterCount(tokens[index] ?? "") !== 1) continue;
    let end = index;
    while (end < tokens.length && letterCount(tokens[end] ?? "") === 1) end++;
    if (end - index >= 12) {
      for (let position = index; position < end; position++) dropped.add(position);
    }
    index = end - 1;
  }
  if (dropped.size === 0) return text;
  return tokens
    .filter((_, index) => !dropped.has(index))
    .join(" ")
    .trim();
}

function letterCount(token: string): number {
  return [...token].length;
}

/**
 * Deterministic draw. Only an official simulation is guaranteed to be free of
 * generated questions: `allowGenerated` is true only when the learner named an
 * `ai_generated` bank explicitly. `skills`, when given, keeps the questions that
 * exercise at least one of them; `kind`, when given, keeps only that format.
 */
export function drawQuestions(
  questions: readonly QuestionMeta[],
  n: number,
  seed: number,
  opts: { skills?: string[]; allowGenerated: boolean; kind?: "multiple_choice" | "discursive" },
): string[] {
  const skills = (opts.skills ?? []).filter((skill) => skill.trim() !== "");
  const seen = new Set<string>();
  const pool = questions.filter((question) => {
    if (!opts.allowGenerated && question.origin !== "official") return false;
    if (opts.kind !== undefined && question.kind !== opts.kind) return false;
    if (seen.has(question.questionId)) return false;
    seen.add(question.questionId);
    if (skills.length === 0) return true;
    return (question.skills ?? []).some((skill) => skills.includes(skill));
  });

  const random = seeded(seed);
  for (let index = pool.length - 1; index > 0; index--) {
    const swap = Math.floor(random() * (index + 1));
    const held = pool[index];
    const other = pool[swap];
    if (held === undefined || other === undefined) continue;
    pool[index] = other;
    pool[swap] = held;
  }

  const count = Math.max(0, Math.min(Math.floor(Number.isFinite(n) ? n : 0), pool.length));
  return pool.slice(0, count).map((question) => question.questionId);
}

/**
 * S-125 — draws one simulation in the profile's official format.
 *
 * Each section takes `count` questions of its `kind` from the pool of linked
 * banks. A section with `skills` keeps only those skills; a section without
 * them draws from any skill not claimed by another section of the same kind.
 * Official questions come before generated ones, and a section that cannot be
 * filled reports its `missing` count instead of failing the whole draw. One
 * question never appears twice. The result is deterministic for `seed`.
 */
export function drawProfileExam(
  profile: ExamProfile,
  questions: readonly QuestionMeta[],
  seed: number,
  opts: { allowGenerated: boolean },
): { questionIds: string[]; shortfalls: { sectionId: string; missing: number }[] } {
  const random = seeded(seed);
  const unique: QuestionMeta[] = [];
  const ids = new Set<string>();
  for (const question of questions) {
    if (ids.has(question.questionId)) continue;
    ids.add(question.questionId);
    if (opts.allowGenerated || question.origin === "official") unique.push(question);
  }

  const used = new Set<string>();
  const questionIds: string[] = [];
  const shortfalls: { sectionId: string; missing: number }[] = [];

  for (const section of profile.sections) {
    const claimedSkills = skillsClaimedByOtherSections(profile, section);
    const pool = unique.filter((question) => {
      if (used.has(question.questionId)) return false;
      if (question.kind !== section.kind) return false;
      const skills = question.skills ?? [];
      const filter = section.skills ?? [];
      if (filter.length > 0) return skills.some((skill) => filter.includes(skill));
      return !skills.some((skill) => claimedSkills.has(skill));
    });

    const shuffled = [...pool];
    for (let index = shuffled.length - 1; index > 0; index--) {
      const swap = Math.floor(random() * (index + 1));
      const held = shuffled[index];
      const other = shuffled[swap];
      if (held === undefined || other === undefined) continue;
      shuffled[index] = other;
      shuffled[swap] = held;
    }

    const preferred = [
      ...shuffled.filter((question) => question.origin === "official"),
      ...shuffled.filter((question) => question.origin !== "official"),
    ];
    const count = Math.max(0, Math.floor(Number.isFinite(section.count) ? section.count : 0));
    const drawn = preferred.slice(0, count);
    for (const question of drawn) {
      used.add(question.questionId);
      questionIds.push(question.questionId);
    }
    if (drawn.length < count) shortfalls.push({ sectionId: section.id, missing: count - drawn.length });
  }

  return { questionIds, shortfalls };
}

/** Skills an unfiltered section may not take because another same-kind section owns them. */
function skillsClaimedByOtherSections(profile: ExamProfile, section: ExamProfileSection): Set<string> {
  const claimed = new Set<string>();
  if ((section.skills ?? []).length > 0) return claimed;
  for (const other of profile.sections) {
    if (other.id === section.id || other.kind !== section.kind) continue;
    for (const skill of other.skills ?? []) claimed.add(skill);
  }
  return claimed;
}

/** The report's score: only answers present; `null` is pending, never wrong. */
export function scoreExam(answers: readonly ExamAnswer[]): ExamScore {
  let correct = 0;
  let pending = 0;
  for (const answer of answers) {
    if (answer.ok === null) pending += 1;
    else if (answer.ok) correct += 1;
  }
  return { correct, total: answers.length, pending };
}

/**
 * S-152 — today's defaults, used for every rule a profile did not confirm.
 * `kinds` mirrors the S-125 profile sections; scoring itself does not depend on
 * it. Without any confirmed rule the result is exactly `scoreExam`.
 */
export function defaultExamRules(): ExamRules {
  return {
    kinds: ["multiple_choice", "discursive"],
    optionsPerQuestion: 4,
    wrongPenalty: 0,
    blankScoresZero: true,
    sectionWeights: {},
    minimums: [],
    allowNegative: false,
  };
}

/**
 * S-152 — turns the confirmed rows into the rules scoring uses. Invalid values
 * are ignored, so a malformed row can never widen a rule; a missing one keeps
 * the default.
 */
export function rulesFrom(confirmed: readonly { key: keyof ExamRules; value: unknown }[]): ExamRules {
  const rules = defaultExamRules();
  for (const rule of confirmed) {
    const value = readExamRuleValue(rule.key, rule.value);
    if (value === null) continue;
    switch (rule.key) {
      case "kinds":
        rules.kinds = value as ExamQuestionKind[];
        break;
      case "optionsPerQuestion":
        rules.optionsPerQuestion = value as 2 | 3 | 4 | 5;
        break;
      case "wrongPenalty":
        rules.wrongPenalty = value as number;
        break;
      case "blankScoresZero":
        rules.blankScoresZero = value as boolean;
        break;
      case "sectionWeights":
        rules.sectionWeights = value as Record<string, number>;
        break;
      case "minimums":
        rules.minimums = value as ExamRuleMinimum[];
        break;
      case "allowNegative":
        rules.allowNegative = value as boolean;
        break;
    }
  }
  return rules;
}

/**
 * S-152 — validates one rule value and returns its normalized form, or null
 * when it is not that rule's shape. Shared by `rulesFrom` and the proposal
 * helper, so a stored row and a proposed row are read the same way.
 */
export function readExamRuleValue(key: keyof ExamRules, value: unknown): unknown | null {
  switch (key) {
    case "kinds": {
      if (!Array.isArray(value) || value.length === 0) return null;
      const kinds: ExamQuestionKind[] = [];
      for (const item of value) {
        if (typeof item !== "string" || !EXAM_QUESTION_KINDS.includes(item as ExamQuestionKind)) return null;
        const kind = item as ExamQuestionKind;
        if (!kinds.includes(kind)) kinds.push(kind);
      }
      return kinds;
    }
    case "optionsPerQuestion":
      return typeof value === "number" && Number.isInteger(value) && value >= 2 && value <= 5 ? value : null;
    case "wrongPenalty":
      return typeof value === "number" && Number.isFinite(value) && value >= 0 ? value : null;
    case "blankScoresZero":
      return typeof value === "boolean" ? value : null;
    case "sectionWeights": {
      if (typeof value !== "object" || value === null || Array.isArray(value)) return null;
      const weights: Record<string, number> = {};
      for (const [sectionId, weight] of Object.entries(value as Record<string, unknown>)) {
        if (sectionId.trim() === "" || typeof weight !== "number" || !Number.isFinite(weight) || weight < 0) {
          return null;
        }
        weights[sectionId] = weight;
      }
      return weights;
    }
    case "minimums": {
      if (!Array.isArray(value)) return null;
      const minimums: ExamRuleMinimum[] = [];
      for (const item of value) {
        if (typeof item !== "object" || item === null || Array.isArray(item)) return null;
        const entry = item as Record<string, unknown>;
        const sectionId = entry["sectionId"];
        const minFraction = entry["minFraction"];
        if (typeof sectionId !== "string" || sectionId.trim() === "") return null;
        if (typeof minFraction !== "number" || !Number.isFinite(minFraction) || minFraction < 0 || minFraction > 1) {
          return null;
        }
        minimums.push({ sectionId, minFraction });
      }
      return minimums;
    }
    case "allowNegative":
      return typeof value === "boolean" ? value : null;
  }
}

const EXAM_QUESTION_KINDS: readonly ExamQuestionKind[] = [
  "multiple_choice",
  "true_false",
  "short_answer",
  "discursive",
];

/**
 * S-152 — deterministic scoring under the confirmed rules. The raw count is
 * what `scoreExam` counts; the weighted score applies the wrong-answer penalty
 * and the section weights. A section never goes below zero unless a confirmed
 * rule allows it. An eliminatory minimum is reported as the fraction reached
 * (`got`) against the fraction required (`min`). Always formative.
 */
export function scoreWithRules(
  answers: readonly ExamAnswer[],
  sectionOf: Record<string, string>,
  rules: ExamRules,
): RuledScore {
  const sections = new Map<string, { correct: number; wrong: number; blank: number; count: number }>();
  let raw = 0;
  for (const answer of answers) {
    const sectionId = sectionOf[answer.questionId] ?? "";
    const current = sections.get(sectionId) ?? { correct: 0, wrong: 0, blank: 0, count: 0 };
    current.count += 1;
    if (answer.ok === true) {
      raw += 1;
      current.correct += 1;
    } else if (answer.ok === false) {
      current.wrong += 1;
    } else {
      current.blank += 1;
    }
    sections.set(sectionId, current);
  }

  const penalty = Number.isFinite(rules.wrongPenalty) && rules.wrongPenalty > 0 ? rules.wrongPenalty : 0;
  const scores = new Map<string, { weighted: number; max: number }>();
  let weighted = 0;
  let max = 0;

  for (const [sectionId, stat] of sections) {
    const configured = rules.sectionWeights[sectionId];
    const weight = configured !== undefined && Number.isFinite(configured) && configured >= 0 ? configured : 1;
    const counted = rules.blankScoresZero ? stat.count : stat.count - stat.blank;
    const sectionMax = weight * counted;
    let sectionWeighted = weight * (stat.correct - stat.wrong * penalty);
    if (!rules.allowNegative) sectionWeighted = Math.max(0, sectionWeighted);
    scores.set(sectionId, { weighted: sectionWeighted, max: sectionMax });
    weighted += sectionWeighted;
    max += sectionMax;
  }

  const eliminated: RuledScore["eliminated"] = [];
  for (const minimum of rules.minimums) {
    const section = scores.get(minimum.sectionId);
    const got =
      minimum.sectionId === "total" ? fraction(weighted, max) : fraction(section?.weighted ?? 0, section?.max ?? 0);
    if (got < minimum.minFraction - 1e-9) {
      eliminated.push({ sectionId: minimum.sectionId, got, min: minimum.minFraction });
    }
  }

  return { raw, weighted, max, eliminated, formative: true };
}

function fraction(got: number, max: number): number {
  return max > 0 ? got / max : 0;
}

/** S-154 — the phase of a diagnostic training, never a second harness. */
export type DiagnosticPhase = "ask" | "diagnose" | "remediate" | "retest";

/** S-154 — the pure state `nextDiagnosticStep` reads. It lives in the target parameters. */
export interface DiagnosticStepState {
  drawn: string[];
  answered: Record<string, boolean | null>;
  phase: DiagnosticPhase;
  current: string | null;
  /** S-186 — the gaps recorded for this training, so a retest can match its skill. */
  gaps?: ExamGap[];
}

/** S-154 — the full diagnostic state stored in the target parameters (invariant 6). */
export interface DiagnosticParameters extends DiagnosticStepState {
  /** Questions already answered, in order, retests included. */
  asked: string[];
  gaps: ExamGap[];
  /** The diagnosis the tutor proposed and the learner has not confirmed yet. */
  proposed?: Diagnosis;
  /** True once the result was stored; the training is over. */
  done?: boolean;
}

/**
 * S-154 — the next step of a diagnostic training.
 *
 * Before a wrong answer it is one question at a time, with no clock. A wrong
 * answer stops on its question: diagnose, remediate, retest with another bank
 * question of the same skill — or skip the retest with a note when the bank has
 * none. A retest question is never the one just corrected.
 */
export type DiagnosticStep =
  | { kind: "ask"; questionId: string }
  | { kind: "diagnose"; questionId: string; skill: string }
  | { kind: "remediate"; skill: string }
  | { kind: "retest"; questionId: string; skill: string }
  | { kind: "done" };

/**
 * S-154 — deterministic transition of the diagnostic training. `answered` maps
 * a question to its verdict; questions absent from it are still waiting. The
 * retest is drawn from the bank in its own order, never from a question the
 * training already set out to ask.
 */
export function nextDiagnosticStep(state: DiagnosticStepState, bank: readonly QuestionMeta[]): DiagnosticStep {
  const byId = new Map(bank.map((question) => [question.questionId, question]));
  const skillOf = (questionId: string): string => byId.get(questionId)?.skills?.[0] ?? "";

  switch (state.phase) {
    case "diagnose":
      return state.current === null ? nextAskOrDone(state) : { kind: "remediate", skill: skillOf(state.current) };
    case "remediate": {
      if (state.current === null) return nextAskOrDone(state);
      const skill = gapSkillOf(state, state.current) ?? skillOf(state.current);
      const retest = pickRetest(state, bank, state.current, skill);
      return retest === null ? nextAskOrDone(state) : { kind: "retest", questionId: retest, skill };
    }
    case "retest": {
      const current = state.current;
      if (current !== null && state.answered[current] === undefined) {
        const gap = state.gaps?.find((candidate) => candidate.retestQuestionId === current);
        const skill = gap?.skill ?? gapSkillOf(state, current) ?? skillOf(current);
        // S-186 — a question that does not carry the gap's skill is never the
        // retest, even if it was stored as one by an older training.
        if (gap !== undefined && !(byId.get(current)?.skills ?? []).includes(gap.skill)) {
          return nextAskOrDone(state);
        }
        return { kind: "retest", questionId: current, skill };
      }
      return nextAskOrDone(state);
    }
    case "ask": {
      const current = state.current;
      if (current !== null) {
        const answer = state.answered[current];
        if (answer === undefined) return { kind: "ask", questionId: current };
        if (answer === false) return { kind: "diagnose", questionId: current, skill: skillOf(current) };
      }
      return nextAskOrDone(state);
    }
  }
}

/** The next drawn question without a verdict, or `done` when the draw is over. */
function nextAskOrDone(state: DiagnosticStepState): DiagnosticStep {
  const questionId = state.drawn.find((id) => state.answered[id] === undefined);
  return questionId === undefined ? { kind: "done" } : { kind: "ask", questionId };
}

/** The skill of the gap recorded for a question, when the training has one. */
function gapSkillOf(state: DiagnosticStepState, questionId: string): string | null {
  const gap = state.gaps?.find(
    (candidate) => candidate.questionId === questionId || candidate.retestQuestionId === questionId,
  );
  return gap !== undefined && gap.skill.trim() !== "" ? gap.skill : null;
}

/**
 * Another bank question of the same skill, never the missed one and never one
 * the draw already set out to ask. Bank order keeps the choice deterministic.
 */
function pickRetest(
  state: DiagnosticStepState,
  bank: readonly QuestionMeta[],
  missed: string,
  skill: string,
): string | null {
  if (skill.trim() === "") return null;
  const drawn = new Set(state.drawn);
  const candidate = bank.find(
    (question) =>
      question.questionId !== missed && !drawn.has(question.questionId) && (question.skills ?? []).includes(skill),
  );
  return candidate?.questionId ?? null;
}

/**
 * The target parameters an `/exam` session carries. They live in the target so
 * `Harness.resume` restores the exam (invariant 6): the bank, the seed, the
 * filters and when the clock started.
 */
export interface ExamParameters {
  bankId: string;
  seed: number;
  n: number;
  allowGenerated: boolean;
  startedAt: string;
  skills?: string[];
  kind?: "multiple_choice" | "discursive";
  /** S-125: the profile this simulation follows, when it is a profile exam. */
  profileId?: string;
  /** S-125: the exact draw of a profile exam, in presentation order. */
  questionIds?: string[];
  /** S-125: the profile section of each drawn question. */
  sections?: Record<string, string>;
  /** S-154: simulation or diagnostic training; simulation when absent. */
  mode: ExamMode;
  /** S-154: the diagnostic state, present only for a diagnostic training. */
  diagnostic?: DiagnosticParameters;
}

/** Reads and validates exam parameters; null when the target is not an exam. */
export function readExamParameters(parameters: Readonly<Record<string, unknown>>): ExamParameters | null {
  const bankId = parameters.bankId;
  const seed = parameters.seed;
  const n = parameters.n;
  const allowGenerated = parameters.allowGenerated;
  const startedAt = parameters.startedAt;
  if (typeof bankId !== "string" || bankId.trim() === "") return null;
  if (typeof seed !== "number" || !Number.isFinite(seed)) return null;
  if (typeof n !== "number" || !Number.isInteger(n) || n <= 0) return null;
  if (typeof allowGenerated !== "boolean") return null;
  if (typeof startedAt !== "string" || startedAt.trim() === "") return null;

  const result: ExamParameters = { bankId, seed, n, allowGenerated, startedAt, mode: "simulation" };
  const mode = parameters.mode;
  if (mode !== undefined) {
    if (mode !== "simulation" && mode !== "diagnostic") return null;
    result.mode = mode;
  }
  const skills = parameters.skills;
  if (skills !== undefined) {
    if (!Array.isArray(skills) || skills.some((skill) => typeof skill !== "string" || skill.trim() === "")) {
      return null;
    }
    result.skills = [...skills];
  }
  const kind = parameters.kind;
  if (kind !== undefined) {
    if (kind !== "multiple_choice" && kind !== "discursive") return null;
    result.kind = kind;
  }

  const profileId = parameters.profileId;
  if (profileId !== undefined) {
    if (typeof profileId !== "string" || profileId.trim() === "") return null;
    result.profileId = profileId;
  }

  const questionIds = parameters.questionIds;
  if (questionIds !== undefined) {
    if (
      !Array.isArray(questionIds) ||
      questionIds.length === 0 ||
      questionIds.some((questionId) => typeof questionId !== "string" || questionId.trim() === "")
    ) {
      return null;
    }
    result.questionIds = [...questionIds];
  }

  const sections = parameters.sections;
  if (sections !== undefined) {
    if (typeof sections !== "object" || sections === null || Array.isArray(sections)) return null;
    const entries = Object.entries(sections as Record<string, unknown>);
    if (entries.some(([, section]) => typeof section !== "string" || section.trim() === "")) return null;
    result.sections = Object.fromEntries(entries) as Record<string, string>;
  }

  if (result.mode === "diagnostic") {
    const diagnostic = readDiagnosticParameters(parameters.diagnostic);
    if (diagnostic === null) return null;
    result.diagnostic = diagnostic;
  }

  return result;
}

/** Validates the diagnostic state stored in the target; null when it is not that shape. */
function readDiagnosticParameters(value: unknown): DiagnosticParameters | null {
  if (typeof value !== "object" || value === null || Array.isArray(value)) return null;
  const source = value as Record<string, unknown>;

  const drawn = source.drawn;
  if (
    !Array.isArray(drawn) ||
    drawn.length === 0 ||
    drawn.some((questionId) => typeof questionId !== "string" || questionId.trim() === "")
  ) {
    return null;
  }

  const answered = source.answered;
  if (typeof answered !== "object" || answered === null || Array.isArray(answered)) return null;
  const verdicts: Record<string, boolean | null> = {};
  for (const [questionId, verdict] of Object.entries(answered as Record<string, unknown>)) {
    if (verdict !== null && typeof verdict !== "boolean") return null;
    verdicts[questionId] = verdict;
  }

  const phase = source.phase;
  if (phase !== "ask" && phase !== "diagnose" && phase !== "remediate" && phase !== "retest") return null;

  const current = source.current;
  if (current !== null && (typeof current !== "string" || current.trim() === "")) return null;

  const asked = source.asked;
  if (!Array.isArray(asked) || asked.some((questionId) => typeof questionId !== "string" || questionId.trim() === "")) {
    return null;
  }

  const gaps = source.gaps;
  if (!Array.isArray(gaps)) return null;
  const parsedGaps: ExamGap[] = [];
  for (const gap of gaps) {
    if (typeof gap !== "object" || gap === null || Array.isArray(gap)) return null;
    const entry = gap as Record<string, unknown>;
    const questionId = entry.questionId;
    const skill = entry.skill;
    const diagnosis = entry.diagnosis;
    const retestQuestionId = entry.retestQuestionId;
    const retestOk = entry.retestOk;
    if (typeof questionId !== "string" || typeof skill !== "string") return null;
    if (typeof diagnosis !== "string" || !DIAGNOSES.includes(diagnosis as Diagnosis)) return null;
    if (retestQuestionId !== null && typeof retestQuestionId !== "string") return null;
    if (retestOk !== null && typeof retestOk !== "boolean") return null;
    parsedGaps.push({
      questionId,
      skill,
      diagnosis: diagnosis as Diagnosis,
      retestQuestionId,
      retestOk,
    });
  }

  const diagnostic: DiagnosticParameters = {
    drawn: [...drawn],
    answered: verdicts,
    phase,
    current,
    asked: [...asked],
    gaps: parsedGaps,
  };
  const proposed = source.proposed;
  if (proposed !== undefined) {
    if (typeof proposed !== "string" || !DIAGNOSES.includes(proposed as Diagnosis)) return null;
    diagnostic.proposed = proposed as Diagnosis;
  }
  const done = source.done;
  if (done !== undefined) {
    if (typeof done !== "boolean") return null;
    diagnostic.done = done;
  }
  return diagnostic;
}

/** Milliseconds until the deadline; zero when there is none or it has passed. */
export function examRemainingMs(deadlineAt: string | null | undefined, now: Date = new Date()): number {
  if (deadlineAt === null || deadlineAt === undefined) return 0;
  const deadline = Date.parse(deadlineAt);
  if (!Number.isFinite(deadline)) return 0;
  return Math.max(0, deadline - now.getTime());
}

/** `mm:ss`, the widget's only clock format. Invalid or negative values become 00:00. */
export function formatExamClock(milliseconds: number): string {
  const totalSeconds = Math.max(0, Math.floor((Number.isFinite(milliseconds) ? milliseconds : 0) / 1000));
  const minutes = Math.floor(totalSeconds / 60);
  const seconds = totalSeconds % 60;
  return `${String(minutes).padStart(2, "0")}:${String(seconds).padStart(2, "0")}`;
}

/**
 * The widget line while the simulation runs: `simulado: q <i>/<n> · <mm:ss>
 * restantes`. Null outside an exam and after submission, when the usual review
 * state takes over.
 */
export function examProgressText(state: ExerciseState, now: Date = new Date()): string | null {
  if ((state.mode ?? "study") !== "exam_simulation" || state.submittedAt !== null) return null;
  const parameters = readExamParameters(state.target.publicParameters);
  if (parameters === null) return null;
  const answered = state.attempts.length;
  const index = Math.min(answered + 1, parameters.n);
  return `simulado: q ${index}/${parameters.n} · ${formatExamClock(examRemainingMs(state.deadlineAt, now))} restantes`;
}

/** Deterministic PRNG (mulberry32), copied from the packs so the draw needs no runtime. */
function seeded(seed: number): () => number {
  let state = (Number.isFinite(seed) ? Math.floor(seed) : 0) >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = state;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}
