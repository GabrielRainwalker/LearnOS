/**
 * S-168 — pace in a simulation, pure side.
 *
 * The terminal clock and the web card read `paceNow` to show the live pace and
 * to warn when the projection for the remaining questions no longer fits the
 * remaining time. After submission, `paceReport` folds the `seconds` S-119
 * already stores on every item into time per section, the slowest questions,
 * accuracy per speed bucket and the costliest section.
 *
 * Nothing here calls a model or reads a store: the report is deterministic and
 * comes only from the durable `ExamResult`.
 */
import type { ExamItemResult, ExamResult } from "./exam.ts";

/** How much over the remaining time the projection may land before warning. */
const WARN_SLACK = 0.1;

/** S-168 — the live pace of an unsubmitted simulation. */
export interface PaceNow {
  /** Minutes per answered question so far; zero before the first answer. */
  perQuestionMin: number;
  /** The budget: total minutes divided by the question count. */
  idealMin: number;
  /** How much the projection overshoots the remaining time; zero when it fits. */
  projectedOverrunMin: number;
  /** True when the projection passes the remaining time by more than 10%. */
  warn: boolean;
}

/**
 * S-168 — the live pace. `weights` carries the confirmed S-152 section weights
 * for callers that show a per-section ideal; it never changes the overall ideal,
 * which the spec fixes as total minutes divided by the question count. The
 * per-section proportion lives in `paceReport`'s `weightShare`.
 */
export function paceNow(input: {
  minutes: number;
  elapsedMin: number;
  answered: number;
  total: number;
  weights?: Record<string, number>;
}): PaceNow {
  const minutes = nonNegative(input.minutes);
  const total = Math.floor(nonNegative(input.total));
  const answered = Math.min(Math.floor(nonNegative(input.answered)), total);
  const elapsedMin = nonNegative(input.elapsedMin);
  const remaining = Math.max(0, total - answered);
  const remainingMin = Math.max(0, minutes - elapsedMin);

  const idealMin = total > 0 ? minutes / total : 0;
  const perQuestionMin = answered > 0 ? elapsedMin / answered : 0;
  const projectedRemaining = perQuestionMin * remaining;
  const overrun = projectedRemaining - remainingMin;

  return {
    perQuestionMin,
    idealMin,
    projectedOverrunMin: Math.max(0, overrun),
    warn: answered > 0 && remaining > 0 && overrun > remainingMin * WARN_SLACK + 1e-9,
  };
}

/** S-168 — one section's time in a submitted simulation. */
export interface PaceSection {
  section: string | null;
  seconds: number;
  /** Actual share of the total time, 0–1. */
  share: number;
  /** The S-152 ideal share of the time, proportional to the section weight. */
  weightShare: number;
}

/** S-168 — one of the slowest questions, with what the learner did on it. */
export interface PaceSlowest {
  questionId: string;
  seconds: number;
  outcome: string;
  skills: string[];
}

/** S-168 — accuracy per speed bucket, relative to the median question time. */
export interface PaceBucket {
  kind: "fast" | "normal" | "slow";
  n: number;
  accuracy: number | null;
}

/** S-168 — where the time went in a submitted simulation. */
export interface PaceReport {
  bySection: PaceSection[];
  slowest: PaceSlowest[];
  buckets: PaceBucket[];
  costliest: string | null;
}

const SLOWEST_LIMIT = 5;

/** S-168 — the key a caller stores in its `shown` set for a section. */
export function paceWarningKey(section: string | null): string {
  return sectionKey(section);
}

/**
 * S-168 — whether a pace warning is due for `section`. The clock keeps the
 * sections it already warned in a set, so the warning fires once per section and
 * never again while the remaining questions belong to it.
 */
export function paceWarningDue(shown: ReadonlySet<string>, section: string | null, warn: boolean): boolean {
  return warn && !shown.has(sectionKey(section));
}

/**
 * S-168 — folds a submitted simulation into its time report. Sections keep the
 * order they first appear in; the five slowest are ordered by stored seconds
 * (ties by question id, so the report is stable); the three buckets split on
 * the median time of the answered questions. A confirmed weight cuts the ideal
 * share by the section weight; without one every section weighs the same.
 */
export function paceReport(result: ExamResult, sectionWeights?: Record<string, number>): PaceReport {
  const items = result.items;
  const order: (string | null)[] = [];
  const secondsBySection = new Map<string, number>();
  let totalSeconds = 0;

  for (const item of items) {
    const key = sectionKey(item.section);
    if (!secondsBySection.has(key)) {
      order.push(item.section);
      secondsBySection.set(key, 0);
    }
    const seconds = nonNegative(item.seconds);
    secondsBySection.set(key, (secondsBySection.get(key) ?? 0) + seconds);
    totalSeconds += seconds;
  }

  const weightOf = (section: string | null): number => {
    const configured = section === null ? undefined : sectionWeights?.[section];
    return configured !== undefined && Number.isFinite(configured) && configured >= 0 ? configured : 1;
  };
  const weightTotal = order.reduce((sum, section) => sum + weightOf(section), 0);

  const bySection = order.map((section): PaceSection => {
    const seconds = secondsBySection.get(sectionKey(section)) ?? 0;
    const distinctWeight = weightTotal > 0 ? weightOf(section) / weightTotal : 0;
    return {
      section,
      seconds,
      share: totalSeconds > 0 ? seconds / totalSeconds : 0,
      weightShare: order.length === 0 ? 0 : distinctWeight,
    };
  });

  const slowest = [...items]
    .sort(
      (left, right) =>
        nonNegative(right.seconds) - nonNegative(left.seconds) || compareText(left.questionId, right.questionId),
    )
    .slice(0, SLOWEST_LIMIT)
    .map(
      (item): PaceSlowest => ({
        questionId: item.questionId,
        seconds: nonNegative(item.seconds),
        outcome: item.outcome,
        skills: [...item.skills],
      }),
    );

  return {
    bySection,
    slowest,
    buckets: bucketsOf(items),
    costliest: costliestSection(bySection),
  };
}

/**
 * S-168 — the plain-text report block shared by `/exam submit` and `/progress`.
 * Kept pure and here so the terminal and the web show the same words.
 */
export function formatPaceReport(report: PaceReport): string[] {
  const lines: string[] = [];

  if (report.bySection.length > 0) {
    lines.push("Tempo por seção:");
    for (const section of report.bySection) {
      lines.push(
        `  ${sectionLabel(section.section)} · ${clock(section.seconds)} (${percent(section.share)}) · ` +
          `ideal ${percent(section.weightShare)}`,
      );
    }
  }

  if (report.slowest.length > 0) {
    lines.push("Mais lentas:");
    report.slowest.forEach((item, index) => {
      const skills = item.skills.length === 0 ? "sem habilidade" : item.skills.join(", ");
      lines.push(
        `  ${index + 1}. ${item.questionId} · ${clock(item.seconds)} · ${outcomeLabel(item.outcome)} · ${skills}`,
      );
    });
  }

  const buckets = report.buckets
    .map(
      (bucket) =>
        `${bucketLabel(bucket.kind)}: ${bucket.accuracy === null ? "—" : percent(bucket.accuracy)} (${bucket.n})`,
    )
    .join(" · ");
  lines.push(`Ritmo: ${buckets}`);

  if (report.costliest !== null) lines.push(`Custo: ${report.costliest}`);
  return lines;
}

function bucketsOf(items: readonly ExamItemResult[]): PaceBucket[] {
  const answered = items.filter((item) => item.outcome !== "unanswered");
  const times = answered.map((item) => nonNegative(item.seconds)).sort((left, right) => left - right);
  const median = medianOf(times);

  const groups: Record<PaceBucket["kind"], ExamItemResult[]> = { fast: [], normal: [], slow: [] };
  for (const item of answered) {
    const seconds = nonNegative(item.seconds);
    const kind: PaceBucket["kind"] = seconds < median ? "fast" : seconds > median ? "slow" : "normal";
    groups[kind].push(item);
  }

  return (["fast", "normal", "slow"] as const).map((kind) => {
    const group = groups[kind];
    const decided = group.filter((item) => item.outcome === "correct" || item.outcome === "wrong");
    const correct = decided.filter((item) => item.outcome === "correct").length;
    return {
      kind,
      n: group.length,
      accuracy: decided.length > 0 ? correct / decided.length : null,
    };
  });
}

function medianOf(sorted: readonly number[]): number {
  if (sorted.length === 0) return 0;
  const middle = Math.floor(sorted.length / 2);
  if (sorted.length % 2 === 1) return sorted[middle] ?? 0;
  const left = sorted[middle - 1] ?? 0;
  const right = sorted[middle] ?? 0;
  return (left + right) / 2;
}

/** The section whose actual share most exceeds its ideal share, or null when none does. */
function costliestSection(sections: readonly PaceSection[]): string | null {
  let best: { section: string | null; excess: number } | null = null;
  for (const section of sections) {
    const excess = section.share - section.weightShare;
    if (excess <= 1e-9) continue;
    if (
      best === null ||
      excess > best.excess + 1e-9 ||
      (Math.abs(excess - best.excess) <= 1e-9 && compareText(sectionKey(section.section), sectionKey(best.section)) < 0)
    ) {
      best = { section: section.section, excess };
    }
  }
  if (best === null) return null;
  const picked = sections.find((section) => section.section === best.section);
  if (picked === undefined) return null;

  const subject = subjectOf(picked.section);
  const verb = subject.plural ? "levaram" : "levou";
  const worth = subject.plural ? "valem" : "vale";
  return `${subject.text} ${verb} ${percent(picked.share)} do tempo e ${worth} ${percent(picked.weightShare)}`;
}

function subjectOf(section: string | null): { text: string; plural: boolean } {
  if (section === null) return { text: "as questões sem seção", plural: true };
  const key = section.toLowerCase();
  if (key.includes("discursiv")) return { text: "as discursivas", plural: true };
  if (key.includes("objetiv")) return { text: "as objetivas", plural: true };
  return { text: `a seção ${section}`, plural: false };
}

function sectionLabel(section: string | null): string {
  return section === null ? "sem seção" : section;
}

function bucketLabel(kind: PaceBucket["kind"]): string {
  if (kind === "fast") return "rápidas";
  if (kind === "slow") return "lentas";
  return "normais";
}

function outcomeLabel(outcome: string): string {
  if (outcome === "correct") return "acerto";
  if (outcome === "wrong") return "erro";
  if (outcome === "unanswered") return "não respondida";
  if (outcome === "graded") return "avaliada";
  return "pendente";
}

function clock(seconds: number): string {
  const total = Math.max(0, Math.floor(nonNegative(seconds)));
  const minutes = Math.floor(total / 60);
  const rest = total % 60;
  return `${String(minutes).padStart(2, "0")}:${String(rest).padStart(2, "0")}`;
}

function percent(value: number): string {
  return `${Math.round(Math.max(0, Math.min(1, value)) * 100)}%`;
}

function sectionKey(section: string | null): string {
  return section === null ? "\u0000" : `s:${section}`;
}

function compareText(left: string, right: string): number {
  if (left < right) return -1;
  if (left > right) return 1;
  return 0;
}

function nonNegative(value: number): number {
  return Number.isFinite(value) ? Math.max(0, value) : 0;
}
