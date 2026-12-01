/**
 * S-156 — the study plan of one edital: its knowledge objects in the order the
 * learner should study them.
 *
 * The order is pure and local: the weakest accuracy first, then the object that
 * falls most often in the imported past exams, then the label. An object that
 * was never tried has no accuracy; it comes after every tried object, even a
 * weak one, because the learner already has evidence about the tried objects.
 */

/** One knowledge object as the Concursos → Estudar screen needs it. */
export interface ObjectStanding {
  skill: string;
  label: string;
  /** Questions with this skill in the profile's imported past exams. */
  pastQuestions: number;
  /** Fraction of answered questions that were right; null when never tried. */
  accuracy: number | null;
  /** Approved sources that cover the object. */
  sources: number;
  /** Candidates waiting for the learner's approval. */
  pendingCandidates: number;
}

/**
 * Orders the objects without mutating the input:
 * accuracy ascending (never-tried after every tried one), then pastQuestions
 * descending, then label. `skill` breaks the last tie so the order is stable.
 */
export function concursoPlan<T extends ObjectStanding>(objects: readonly T[]): T[] {
  return [...objects].sort(compareStanding);
}

function compareStanding(left: ObjectStanding, right: ObjectStanding): number {
  const leftUnknown = left.accuracy === null;
  const rightUnknown = right.accuracy === null;
  if (leftUnknown !== rightUnknown) return leftUnknown ? 1 : -1;

  if (left.accuracy !== null && right.accuracy !== null && left.accuracy !== right.accuracy) {
    return left.accuracy - right.accuracy;
  }
  if (left.pastQuestions !== right.pastQuestions) return right.pastQuestions - left.pastQuestions;

  return compareText(left.label, right.label) || compareText(left.skill, right.skill);
}

function compareText(left: string, right: string): number {
  if (left < right) return -1;
  if (left > right) return 1;
  return 0;
}
