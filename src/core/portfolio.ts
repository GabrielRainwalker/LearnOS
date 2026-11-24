/**
 * S-108 — portfolio and reasoning profile.
 *
 * The portfolio is made of records the harness already wrote: closed
 * investigations, the evidence of completed targets, and counts of observed
 * events. The reasoning profile adds no adjective about the person: each count
 * names an event and carries the ids of the rows that back it. A count may be
 * contested; while the contest is pending, and forever after it is upheld, the
 * count is hidden. Its evidence rows are never deleted.
 *
 * Pure: no Pi, no SQLite, no I/O. The extension reads the stores and passes
 * plain records in; the store keeps every row this module only counts.
 */
import type { InvestigationAuthor, InvestigationEntryKind, InvestigationOutcome } from "./investigation.ts";
import { DIAGNOSES, type Diagnosis } from "./types.ts";

/** One habit count and the recorded ids that back it. */
export interface HabitCount {
  countId: string;
  /** Neutral: an observed event, never a trait of the learner. */
  label: string;
  value: number;
  /** Ids of the recorded rows the count stands on. */
  evidence: string[];
}

/** One entry of a stored investigation, as the portfolio reads it. */
export interface PortfolioEntry {
  kind: InvestigationEntryKind;
  author: InvestigationAuthor;
  text: string;
  at: string;
}

/** One investigation, closed or not; `/portfolio` lists only the closed ones. */
export interface PortfolioInvestigation {
  investigationId: string;
  question: string;
  outcome: InvestigationOutcome | null;
  createdAt: string;
  closedAt: string | null;
  entries: readonly PortfolioEntry[];
}

/** One attempt with its recorded diagnosis, if any. */
export interface PortfolioAttempt {
  attemptId: string;
  diagnosis: Diagnosis | null;
}

/** One session contest of a judgment (not a count contest). */
export interface PortfolioReviewContest {
  contestId: string;
  outcome: "pending" | "upheld" | "rejected";
}

/** Everything `habitCounts` reads; all of it is recorded, none of it inferred. */
export interface PortfolioInput {
  investigations: readonly PortfolioInvestigation[];
  attempts: readonly PortfolioAttempt[];
  contests: readonly PortfolioReviewContest[];
}

/**
 * A contest of a count is stored apart from the session contests: it has no
 * attempt and no exercise. The constant scope keeps those rows together and
 * out of the recurrence and gap computations.
 */
export const PORTFOLIO_CONTEST_SCOPE = "portfolio";

const PORTFOLIO_CONTEST_PREFIX = `${PORTFOLIO_CONTEST_SCOPE}:`;

/** The `attempt_id` under which a count contest is stored. */
export function portfolioContestAttemptId(countId: string): string {
  return `${PORTFOLIO_CONTEST_PREFIX}${countId}`;
}

/** The count id of a stored portfolio contest, or null for any other row. */
export function portfolioCountIdFromContest(contest: { attemptId: string }): string | null {
  return contest.attemptId.startsWith(PORTFOLIO_CONTEST_PREFIX)
    ? contest.attemptId.slice(PORTFOLIO_CONTEST_PREFIX.length)
    : null;
}

export type PortfolioContestOutcome = "pending" | "upheld" | "rejected";

/** The part of a stored contest the portfolio needs to hide a count. */
export interface PortfolioContest {
  contestId: string;
  countId: string;
  outcome: PortfolioContestOutcome;
}

/**
 * The fixed blocklist: phrases that judge the person instead of recording an
 * event. The test pins the list, so changing it is a deliberate decision.
 */
export const NEUTRALITY_BLOCKLIST: readonly string[] = [
  "você é",
  "tu és",
  "tem dificuldade",
  "dificuldade em aprender",
  "preguiçoso",
  "preguiçosa",
  "preguiça",
  "inteligente",
  "burro",
  "burra",
  "incapaz",
  "desatento",
  "desatenta",
  "desorganizado",
  "desorganizada",
  "ansioso",
  "ansiosa",
  "fraco",
  "fraca",
  "não consegue",
  "sem jeito",
  "pouco esforçado",
  "pouco esforçada",
  "esforçado",
  "esforçada",
  "personalidade",
  "perfil psicológico",
  "trauma",
  "medo de",
];

/** Case- and accent-insensitive form used by the neutrality check. */
function normalized(text: string): string {
  return text
    .normalize("NFD")
    .replace(/\p{Diacritic}/gu, "")
    .toLowerCase();
}

/**
 * Refuses a label that judges the learner. A neutral label names an event the
 * harness recorded ("first solutions revised after critique"), never a trait
 * ("you are careless"). Throws on an empty label too: it says nothing.
 */
export function assertNeutral(label: string): void {
  const text = normalized(label);
  if (text.trim().length === 0) {
    throw new Error("a portfolio label must describe recorded events, not leave a blank");
  }
  for (const blocked of NEUTRALITY_BLOCKLIST) {
    if (text.includes(normalized(blocked))) {
      throw new Error(`a portfolio label must describe recorded events, not judge the person: '${label}'`);
    }
  }
}

/** True when a revision follows both the learner's first solution and a critique. */
function revisedAfterCritique(entries: readonly PortfolioEntry[]): boolean {
  let firstSolution = false;
  let critique = false;
  for (const entry of entries) {
    if (entry.kind === "first_solution") firstSolution = true;
    else if (entry.kind === "critique") critique = true;
    else if (entry.kind === "revision" && firstSolution && critique) return true;
  }
  return false;
}

function count(countId: string, label: string, evidence: readonly string[]): HabitCount {
  assertNeutral(label);
  return { countId, label, value: evidence.length, evidence: [...evidence] };
}

/**
 * The reasoning profile: counts of events the harness recorded, each with its
 * evidence ids. Nothing is scored, ranked or inferred.
 */
export function habitCounts(input: PortfolioInput): HabitCount[] {
  const revised = input.investigations
    .filter((investigation) => revisedAfterCritique(investigation.entries))
    .map((investigation) => investigation.investigationId);
  const inconclusive = input.investigations
    .filter((investigation) => investigation.outcome === "inconclusiva")
    .map((investigation) => investigation.investigationId);
  const upheld = input.contests.filter((contest) => contest.outcome === "upheld").map((contest) => contest.contestId);

  const counts: HabitCount[] = [
    count("revised-after-critique", "primeiras soluções revisadas após crítica", revised),
    count("inconclusive-investigations", "investigações encerradas como inconclusivas", inconclusive),
  ];

  for (const diagnosis of DIAGNOSES) {
    const evidence = input.attempts
      .filter((attempt) => attempt.diagnosis === diagnosis)
      .map((attempt) => attempt.attemptId);
    counts.push(count(`diagnosis:${diagnosis}`, `diagnósticos registrados: ${diagnosis}`, evidence));
  }

  counts.push(count("upheld-contests", "contestações acolhidas", upheld));
  return counts;
}

/**
 * The counts a pending or upheld contest hides. A rejected contest reveals the
 * count again; an upheld one hides it permanently. The evidence rows stay.
 */
export function hiddenCountIds(contests: readonly PortfolioContest[]): ReadonlySet<string> {
  const hidden = new Set<string>();
  for (const contest of contests) {
    if (contest.outcome === "pending" || contest.outcome === "upheld") hidden.add(contest.countId);
  }
  return hidden;
}
