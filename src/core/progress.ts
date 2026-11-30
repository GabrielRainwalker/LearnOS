/**
 * S-120 — simulation performance for `/progress`.
 *
 * Pure aggregation over the durable `ExamResult` rows (S-119) and the S-70
 * recurring hypotheses. It never invents mastery: an exam score is a record of
 * performance, and only unaided study attempts reach the mastery slots.
 *
 * Counting follows the spec: objective items count as answered when the outcome
 * is `correct` or `wrong`, an unanswered objective item counts as wrong, and a
 * discursive item counts only once graded with weight `rubricScore/rubricMax`.
 * An item with several skills counts once for each of them.
 */
import type { ExamItemResult, ExamResult } from "./exam.ts";
import type { Recurrence } from "./recurrence.ts";

/** The S-70 hypothesis shape; the name used by the public `/progress` interface. */
export type RecurrenceEntry = Recurrence;

export interface SkillPerformance {
  skill: string;
  /** Sum of credit; a graded discursive item contributes a fraction. */
  correct: number;
  answered: number;
  accuracy: number;
  /** Accuracy per exam that exercised the skill, oldest → newest, up to three. */
  lastThree: number[];
}

export interface BankPerformance {
  bankId: string;
  exams: number;
  last: { correct: number; total: number; at: string };
  best: { correct: number; total: number };
}

export interface ProgressSummary {
  skills: SkillPerformance[];
  banks: BankPerformance[];
  recurring: RecurrenceEntry[];
  examCount: number;
}

interface SkillTotals {
  correct: number;
  answered: number;
  lastThree: number[];
}

interface BankTotals {
  exams: number;
  last: { correct: number; total: number; at: string };
  best: { correct: number; total: number };
  bestAccuracy: number;
}

/** Folds stored simulations into the three `/progress` sections. */
export function summarizeProgress(
  results: readonly ExamResult[],
  recurring: readonly RecurrenceEntry[],
): ProgressSummary {
  const ordered = [...results].sort(compareResults);
  const skillTotals = new Map<string, SkillTotals>();
  const bankTotals = new Map<string, BankTotals>();

  for (const result of ordered) {
    const perExam = new Map<string, { correct: number; answered: number }>();
    for (const item of result.items) {
      const credit = itemCredit(item);
      if (credit === null) continue;
      for (const skill of new Set(item.skills)) {
        if (skill.trim() === "") continue;
        const counts = perExam.get(skill) ?? { correct: 0, answered: 0 };
        counts.correct += credit;
        counts.answered += 1;
        perExam.set(skill, counts);
      }
    }

    for (const [skill, counts] of perExam) {
      const totals = skillTotals.get(skill) ?? { correct: 0, answered: 0, lastThree: [] };
      totals.correct += counts.correct;
      totals.answered += counts.answered;
      if (counts.answered > 0) totals.lastThree.push(counts.correct / counts.answered);
      skillTotals.set(skill, totals);
    }

    const accuracy = result.total > 0 ? result.correct / result.total : 0;
    const last = { correct: result.correct, total: result.total, at: result.submittedAt };
    const best = { correct: result.correct, total: result.total };
    const bank = bankTotals.get(result.bankId);
    if (bank === undefined) {
      bankTotals.set(result.bankId, { exams: 1, last, best, bestAccuracy: accuracy });
      continue;
    }
    bank.exams += 1;
    bank.last = last;
    if (accuracy > bank.bestAccuracy) {
      bank.bestAccuracy = accuracy;
      bank.best = best;
    }
  }

  const skills = [...skillTotals.entries()]
    .map(
      ([skill, totals]): SkillPerformance => ({
        skill,
        correct: totals.correct,
        answered: totals.answered,
        accuracy: totals.answered > 0 ? totals.correct / totals.answered : 0,
        lastThree: totals.lastThree.slice(-3),
      }),
    )
    .sort((left, right) => left.accuracy - right.accuracy || compareText(left.skill, right.skill));

  const banks = [...bankTotals.entries()]
    .map(
      ([bankId, totals]): BankPerformance => ({
        bankId,
        exams: totals.exams,
        last: totals.last,
        best: totals.best,
      }),
    )
    .sort((left, right) => compareText(left.bankId, right.bankId));

  return { skills, banks, recurring: [...recurring], examCount: results.length };
}

/**
 * `credit` is the item's contribution to the numerator; null means the item is
 * not evidence yet (a pending discursive answer). Unanswered objective items
 * are evidence of a miss, exactly as the spec says.
 */
function itemCredit(item: ExamItemResult): number | null {
  if (item.kind === "discursive") {
    if (item.outcome !== "graded") return null;
    if (item.rubricScore === null || item.rubricMax === null || item.rubricMax <= 0) return null;
    return item.rubricScore / item.rubricMax;
  }
  if (item.outcome === "correct") return 1;
  if (item.outcome === "wrong" || item.outcome === "unanswered") return 0;
  return null;
}

function compareResults(left: ExamResult, right: ExamResult): number {
  return compareText(left.submittedAt, right.submittedAt) || compareText(left.examId, right.examId);
}

function compareText(left: string, right: string): number {
  if (left < right) return -1;
  if (left > right) return 1;
  return 0;
}

/** The plain-text TUI view; S-133 reuses it for the web performance tab. */
export function formatProgress(summary: ProgressSummary): string {
  const lines: string[] = ["Desempenho em simulados por habilidade"];
  if (summary.skills.length === 0) {
    lines.push("sem questões de simulado respondidas");
  } else {
    for (const skill of summary.skills) {
      const trend = skill.lastThree.map((value) => percent(value)).join(" · ");
      const nouns = skill.answered === 1 ? "questão" : "questões";
      lines.push(`${skill.skill} · ${percent(skill.accuracy)} · ${skill.answered} ${nouns} · últimos: ${trend || "—"}`);
    }
  }

  lines.push("Por banco");
  if (summary.banks.length === 0) {
    lines.push("sem simulados registrados");
  } else {
    for (const bank of summary.banks) {
      const nouns = bank.exams === 1 ? "simulado" : "simulados";
      lines.push(
        `${bank.bankId} · ${bank.exams} ${nouns} · último ${bank.last.correct}/${bank.last.total} ` +
          `(${bank.last.at.slice(0, 10)}) · melhor ${bank.best.correct}/${bank.best.total}`,
      );
    }
  }

  lines.push("Padrões recorrentes");
  if (summary.recurring.length === 0) {
    lines.push("sem padrões recorrentes de estudo");
  } else {
    for (const entry of summary.recurring) {
      lines.push(
        `${entry.skill} · ${entry.diagnosis} · ${entry.attempts.length} tentativas em ${entry.sessions} sessões (hipótese)`,
      );
    }
  }
  return lines.join("\n");
}

function percent(value: number): string {
  const bounded = Number.isFinite(value) ? Math.max(0, Math.min(1, value)) : 0;
  return `${Math.round(bounded * 100)}%`;
}
