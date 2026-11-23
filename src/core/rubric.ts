/**
 * S-99 — the writing rubric, pure.
 *
 * A rubric is harness-owned data: criteria, levels and descriptors. The model
 * only proposes one score per criterion with a short justification; this module
 * refuses any proposal the rubric does not authorize. A grade is never a
 * verification, so it carries the label `formativa` unless the rubric itself is
 * official (S-105 imports official notice rubrics).
 */

/** One level of a criterion: the score it grants and what that score means. */
export interface RubricLevel {
  score: number;
  descriptor: string;
}

/** A criterion and its ordered levels. */
export interface RubricCriterion {
  id: string;
  title: string;
  levels: RubricLevel[];
}

/** A rubric as the pack ships it. */
export interface Rubric {
  rubricId: string;
  official: boolean;
  criteria: RubricCriterion[];
}

/** One graded criterion. */
export interface RubricScore {
  criterionId: string;
  score: number;
  justification: string;
}

export type RubricLabel = "formativa" | "oficial";

/** What the helper's proposal becomes after validation. */
export interface RubricResult {
  rubricId: string;
  scores: RubricScore[];
  total: number;
  max: number;
  label: RubricLabel;
}

/**
 * One append-only feedback row: the harness's record that a helper graded an
 * answer. It is evidence of feedback, never an attempt or a mastery slot.
 */
export interface RubricFeedback {
  feedbackId: string;
  sessionId: string;
  targetId: string;
  attemptId: string | null;
  rubricId: string;
  label: RubricLabel;
  scores: RubricScore[];
  total: number;
  max: number;
  /** The exact text the helper judged. */
  answer: string;
  model: string;
  createdAt: string;
}

/** The store methods `/rubric` and S-105 use. */
export interface RubricFeedbackStore {
  addRubricFeedback(feedback: RubricFeedback): void;
  /** All feedback, oldest first; `sessionId` narrows it to one exercise. */
  listRubricFeedback(sessionId?: string): RubricFeedback[];
}

/** A justification longer than this is refused: feedback is short, not an essay. */
export const MAX_JUSTIFICATION_CHARS = 400;

function asRecord(value: unknown, where: string): Record<string, unknown> {
  if (typeof value !== "object" || value === null || Array.isArray(value)) {
    throw new Error(`${where}: esperado um objeto`);
  }
  return value as Record<string, unknown>;
}

function requireText(record: Record<string, unknown>, key: string, where: string): string {
  const value = record[key];
  if (typeof value !== "string" || value.trim() === "") {
    throw new Error(`${where}: '${key}' deve ser um texto não vazio`);
  }
  return value.trim();
}

function requireScore(value: unknown, where: string): number {
  if (typeof value !== "number" || !Number.isFinite(value)) {
    throw new Error(`${where}: 'score' deve ser um número finito`);
  }
  return value;
}

/**
 * Validates a rubric file and returns the typed value. Duplicate criterion ids
 * or level scores are refused because they would make a grade ambiguous.
 */
export function parseRubric(raw: unknown): Rubric {
  const root = asRecord(raw, "rubrica");
  const rubricId = requireText(root, "rubricId", "rubrica");
  const official = root["official"];
  if (typeof official !== "boolean") throw new Error(`rubrica '${rubricId}': 'official' deve ser booleano`);

  const rawCriteria = root["criteria"];
  if (!Array.isArray(rawCriteria) || rawCriteria.length === 0) {
    throw new Error(`rubrica '${rubricId}': 'criteria' deve ser uma lista não vazia`);
  }

  const criteria: RubricCriterion[] = [];
  const criterionIds = new Set<string>();
  for (const [criterionIndex, rawCriterion] of rawCriteria.entries()) {
    const where = `rubrica '${rubricId}'.criteria[${criterionIndex}]`;
    const criterion = asRecord(rawCriterion, where);
    const id = requireText(criterion, "id", where);
    if (criterionIds.has(id)) throw new Error(`${where}: critério '${id}' repetido`);
    criterionIds.add(id);

    const title = requireText(criterion, "title", where);
    const rawLevels = criterion["levels"];
    if (!Array.isArray(rawLevels) || rawLevels.length === 0) {
      throw new Error(`${where}: 'levels' deve ser uma lista não vazia`);
    }

    const levels: RubricLevel[] = [];
    const scores = new Set<number>();
    for (const [levelIndex, rawLevel] of rawLevels.entries()) {
      const levelWhere = `${where}.levels[${levelIndex}]`;
      const level = asRecord(rawLevel, levelWhere);
      const score = requireScore(level["score"], levelWhere);
      if (scores.has(score)) throw new Error(`${levelWhere}: nota ${score} repetida no critério '${id}'`);
      scores.add(score);
      levels.push({ score, descriptor: requireText(level, "descriptor", levelWhere) });
    }
    criteria.push({ id, title, levels });
  }

  return { rubricId, official, criteria };
}

/**
 * Turns the helper's proposal into a `RubricResult`, refusing a missing or
 * unknown criterion, a score outside that criterion's levels, a repeated
 * criterion, and a justification over 400 characters. The total is the sum of
 * the scores; the maximum is the sum of each criterion's highest level.
 *
 * The label is `oficial` only when the rubric itself is official; a model can
 * never make its own judgment official.
 */
export function validateRubricResult(rubric: Rubric, raw: unknown): RubricResult {
  const root = asRecord(raw, "resultado da rubrica");
  const declared = root["rubricId"];
  if (declared !== undefined && declared !== rubric.rubricId) {
    throw new Error(`resultado da rubrica: rubricId '${String(declared)}' não é '${rubric.rubricId}'`);
  }

  const rawScores = root["scores"];
  if (!Array.isArray(rawScores)) throw new Error("resultado da rubrica: 'scores' deve ser uma lista");

  const criteria = new Map(rubric.criteria.map((criterion) => [criterion.id, criterion]));
  const scores = new Map<string, RubricScore>();
  for (const [index, rawScore] of rawScores.entries()) {
    const where = `resultado da rubrica.scores[${index}]`;
    const entry = asRecord(rawScore, where);
    const criterionId = requireText(entry, "criterionId", where);
    const criterion = criteria.get(criterionId);
    if (criterion === undefined) {
      throw new Error(`resultado da rubrica: critério '${criterionId}' não pertence à rubrica '${rubric.rubricId}'`);
    }
    if (scores.has(criterionId)) throw new Error(`resultado da rubrica: critério '${criterionId}' repetido`);

    const score = requireScore(entry["score"], where);
    if (!criterion.levels.some((level) => level.score === score)) {
      throw new Error(`resultado da rubrica: nota ${score} fora dos níveis do critério '${criterionId}'`);
    }

    const justification = requireText(entry, "justification", where);
    if (justification.length > MAX_JUSTIFICATION_CHARS) {
      throw new Error(
        `resultado da rubrica: justificativa do critério '${criterionId}' passa de ${MAX_JUSTIFICATION_CHARS} caracteres`,
      );
    }
    scores.set(criterionId, { criterionId, score, justification });
  }

  const missing = rubric.criteria.filter((criterion) => !scores.has(criterion.id)).map((criterion) => criterion.id);
  if (missing.length > 0) {
    throw new Error(`resultado da rubrica: faltam critérios: ${missing.join(", ")}`);
  }

  const ordered = rubric.criteria.map((criterion) => {
    const score = scores.get(criterion.id);
    if (score === undefined) throw new Error(`resultado da rubrica: faltam critérios: ${criterion.id}`);
    return score;
  });
  const total = ordered.reduce((sum, score) => sum + score.score, 0);
  const max = rubric.criteria.reduce(
    (sum, criterion) => sum + Math.max(...criterion.levels.map((level) => level.score)),
    0,
  );

  return {
    rubricId: rubric.rubricId,
    scores: ordered,
    total,
    max,
    label: rubric.official ? "oficial" : "formativa",
  };
}
