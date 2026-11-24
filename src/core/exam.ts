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
 * Deterministic draw. Only an official simulation is guaranteed to be free of
 * generated questions: `allowGenerated` is true only when the learner named an
 * `ai_generated` bank explicitly. `skills`, when given, keeps the questions that
 * exercise at least one of them.
 */
export function drawQuestions(
  questions: readonly QuestionMeta[],
  n: number,
  seed: number,
  opts: { skills?: string[]; allowGenerated: boolean },
): string[] {
  const skills = (opts.skills ?? []).filter((skill) => skill.trim() !== "");
  const seen = new Set<string>();
  const pool = questions.filter((question) => {
    if (!opts.allowGenerated && question.origin !== "official") return false;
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
