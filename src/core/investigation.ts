/**
 * S-106 — the investigation (PBL) state machine.
 *
 * A new kind of session: `formulate` → `first_solution` → `critique` →
 * `revision` → `evaluation` → `closed`. The learner's first solution is
 * recorded, and frozen, before the tutor may critique anything — the same
 * principle as the closed attempt. The evaluation has exactly four outcomes;
 * `inconclusiva` is a legitimate result, not a failure.
 *
 * Pure: no Pi, no SQLite, no I/O. The store persists the decisions this module
 * returns; the tutor_turn tool asks it what is allowed. Investigations fill no
 * mastery slot.
 */

export type InvestigationPhase = "formulate" | "first_solution" | "critique" | "revision" | "evaluation" | "closed";

export type InvestigationOutcome = "sustentada" | "promissora" | "refutada" | "inconclusiva";

export type InvestigationAction = "ask_question" | "critique" | "request_revision" | "evaluate" | "close";

export type InvestigationEntryKind = "question" | "first_solution" | "critique" | "revision" | "evaluation";

export type InvestigationAuthor = "learner" | "tutor";

export const INVESTIGATION_PHASES: readonly InvestigationPhase[] = [
  "formulate",
  "first_solution",
  "critique",
  "revision",
  "evaluation",
  "closed",
];

export const INVESTIGATION_OUTCOMES: readonly InvestigationOutcome[] = [
  "sustentada",
  "promissora",
  "refutada",
  "inconclusiva",
];

/** One append-only entry. Position is assigned by the store, never rewritten. */
export interface InvestigationEntry {
  kind: InvestigationEntryKind;
  author: InvestigationAuthor;
  text: string;
  at: string;
}

/** What the state machine needs to know: the phase, the outcome and every entry so far. */
export interface InvestigationSnapshot {
  phase: InvestigationPhase;
  outcome: InvestigationOutcome | null;
  entries: readonly InvestigationEntry[];
}

/**
 * A transition: on success the store writes `phase`/`outcome` and, when
 * `entry` is not null, appends it at the next position.
 */
export type InvestigationDecision =
  | { ok: true; phase: InvestigationPhase; outcome: InvestigationOutcome | null; entry: InvestigationEntry | null }
  | { ok: false; errors: readonly string[] };

/** What the tutor_turn tool passes for one investigation action. */
export interface InvestigationActionInput {
  action: InvestigationAction;
  /** The one order shown to the learner; required for every action but a refusal path. */
  text?: string;
  /** Required by `evaluate`; one of the four outcomes. */
  outcome?: InvestigationOutcome;
  /** The learner explicitly lets the evaluation skip a revision. */
  skipRevision?: boolean;
  at: string;
}

/** True once the learner's first solution is stored; it is never recorded twice. */
export function hasFirstSolution(entries: readonly InvestigationEntry[]): boolean {
  return entries.some((entry) => entry.kind === "first_solution");
}

/**
 * The actions the tutor may take in `phase`. `hasFirstSolution` is an explicit
 * input because `critique` is refused until the learner's first solution exists;
 * it is never inferred from the transcript.
 */
export function allowedInvestigationActions(phase: InvestigationPhase, firstSolution: boolean): InvestigationAction[] {
  switch (phase) {
    case "formulate":
      // The learner writes the question; the tutor may only ask clarifying
      // questions. Closing is always possible: the learner may abandon it.
      return ["ask_question", "close"];
    case "first_solution":
      // The learner's turn: the next message is the first solution.
      return ["close"];
    case "critique":
    case "revision":
      return firstSolution ? ["critique", "request_revision", "evaluate", "close"] : [];
    case "evaluation":
      // The outcome is recorded; only closing the investigation remains.
      return ["close"];
    case "closed":
      return [];
  }
}

/** Exactly the four accepted outcomes; `inconclusiva` included. */
export function isInvestigationOutcome(value: unknown): value is InvestigationOutcome {
  return typeof value === "string" && (INVESTIGATION_OUTCOMES as readonly string[]).includes(value);
}

/**
 * The learner's text is either the first solution or a revision. Both are new
 * entries: earlier solutions and critiques are never edited.
 */
export function recordLearnerText(snapshot: InvestigationSnapshot, text: string, at: string): InvestigationDecision {
  const production = text.trim();
  if (production.length === 0) return refuse("the learner's entry must not be empty");

  switch (snapshot.phase) {
    case "formulate":
    case "first_solution": {
      if (hasFirstSolution(snapshot.entries)) {
        return refuse("the first solution is already recorded and never changes");
      }
      return accept(snapshot, "critique", {
        kind: "first_solution",
        author: "learner",
        text: production,
        at,
      });
    }
    case "critique":
    case "revision": {
      if (!hasFirstSolution(snapshot.entries)) {
        return refuse("a revision needs the learner's first solution recorded first");
      }
      return accept(snapshot, "revision", { kind: "revision", author: "learner", text: production, at });
    }
    case "evaluation":
      return refuse("the evaluation is the tutor's turn; a revision must be requested before it");
    case "closed":
      return refuse("the investigation is closed");
  }
}

/**
 * One action from the tutor. It is refused when the phase does not authorize
 * it, when a critique comes before the first solution, or when `evaluate`
 * lacks a critique, a revision (unless skipped) or one of the four outcomes.
 */
export function takeInvestigationAction(
  snapshot: InvestigationSnapshot,
  input: InvestigationActionInput,
): InvestigationDecision {
  const allowed = allowedInvestigationActions(snapshot.phase, hasFirstSolution(snapshot.entries));
  if (!allowed.includes(input.action)) {
    if (input.action === "critique" && !hasFirstSolution(snapshot.entries)) {
      return refuse("a critique needs the learner's first solution recorded before it");
    }
    return refuse(
      `action '${input.action}' is not allowed in phase '${snapshot.phase}' (allowed: ${allowed.join(", ") || "none"})`,
    );
  }

  const text = (input.text ?? "").trim();
  if (input.action !== "close" && text.length === 0) return refuse("the instruction must not be empty");

  switch (input.action) {
    case "ask_question":
      return accept(snapshot, "first_solution", null);
    case "critique":
      return accept(snapshot, "critique", { kind: "critique", author: "tutor", text, at: input.at });
    case "request_revision":
      return accept(snapshot, "revision", null);
    case "evaluate": {
      if (!isInvestigationOutcome(input.outcome)) {
        return refuse(`the outcome must be one of ${INVESTIGATION_OUTCOMES.join(", ")}`);
      }
      if (!snapshot.entries.some((entry) => entry.kind === "critique")) {
        return refuse("an evaluation needs at least one critique");
      }
      if (!input.skipRevision && !snapshot.entries.some((entry) => entry.kind === "revision")) {
        return refuse("an evaluation needs a revision or an explicit --skip-revision");
      }
      return accept(snapshot, "evaluation", { kind: "evaluation", author: "tutor", text, at: input.at }, input.outcome);
    }
    case "close":
      return accept(snapshot, "closed", null);
  }
}

function accept(
  snapshot: InvestigationSnapshot,
  phase: InvestigationPhase,
  entry: InvestigationEntry | null,
  outcome: InvestigationOutcome | null = snapshot.outcome,
): InvestigationDecision {
  return { ok: true, phase, outcome, entry };
}

function refuse(...errors: string[]): InvestigationDecision {
  return { ok: false, errors };
}
