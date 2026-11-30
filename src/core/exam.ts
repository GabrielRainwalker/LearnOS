/**
 * S-104 — exam simulations, pure side.
 *
 * A simulation draws its questions from an imported bank (S-103) and is scored
 * only after submission: during the exam the learner sees no key, no hint and no
 * diagnosis. The draw is deterministic for a seed, so a restart with the same
 * target parameters reconstructs exactly the same questions. This module has no
 * I/O and imports nothing outside `src/core/` (AGENTS.md).
 */
import type { ExerciseState } from "./types.ts";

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
  };
}

/**
 * "c", "C", "c)", "(c)", "letra c", "C." → "C"; anything else → null (kept
 * verbatim as the answer). Letters are limited to the item's option count.
 */
export function normalizeChoice(raw: string, optionCount: number): string | null {
  const withoutPrefix = raw
    .trim()
    .replace(/^letra\s+/i, "")
    .trim();
  const match = /^\(?\s*([A-Za-z])\s*[).]?$/.exec(withoutPrefix);
  if (!match) return null;
  const letter = match[1]?.toUpperCase();
  if (letter === undefined) return null;
  const index = letter.charCodeAt(0) - 65;
  if (!Number.isInteger(optionCount) || index < 0 || index >= optionCount) return null;
  return letter;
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

  const result: ExamParameters = { bankId, seed, n, allowGenerated, startedAt };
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

  return result;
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
