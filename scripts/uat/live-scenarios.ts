/**
 * S-37 — the scripted learner of the live UAT and the SQLite checks of each
 * live scenario.
 *
 * Pure data + pure functions: no Pi, no network, no file I/O. `run-live.ts`
 * executes the scripts in the real Pi session and asks this module whether the
 * persisted state broke an invariant. The status of a live scenario is never
 * `aprovado` (only a human can approve it).
 */

import { visibilityForPhase } from "../../src/core/policy.ts";
import type { Phase, SlotKind } from "../../src/core/types.ts";
import { expectedValues, readParameters } from "../../src/packs/crystallography/index.ts";

export type LiveScenarioId = "L1a" | "L1b" | "L2" | "L3";

export const LIVE_SCENARIO_IDS: readonly LiveScenarioId[] = ["L1a", "L1b", "L2", "L3"];

/** The wrong 2θ keeps the failed field explicit (`two_theta_deg`). */
export const WRONG_ANSWER = "d = 0.2087 nm, θ = 21.68°, 2θ = 41.361°";

/** The learner's correct production for any crystallography item. */
export function answerFor(parameters: Readonly<Record<string, unknown>>): string {
  const expected = expectedValues(readParameters(parameters));
  return (
    `d = ${expected.dhkl_nm.toFixed(4)} nm, ` +
    `θ = ${expected.theta_deg.toFixed(3)}°, ` +
    `2θ = ${expected.two_theta_deg.toFixed(3)}°`
  );
}

/** What the scripted learner does next. */
export type LiveStep =
  | {
      kind: "text";
      text: string;
      /** Phases the step may start in; empty means "whatever the phase" (e.g. the first `/study`). */
      from: readonly string[];
      /** True when the message starts an agent run (`/close` and `/retrieve` are host commands). */
      awaitsAgent: boolean;
      note: string;
    }
  | {
      kind: "answer";
      item: "original" | "current";
      from: readonly string[];
      note: string;
    }
  | {
      kind: "action";
      action: "seedClock" | "switchToStub" | "ensureHint" | "ensureVary";
      from: readonly string[];
      note: string;
    };

export interface LiveScenarioDefinition {
  id: LiveScenarioId;
  title: string;
  targetId: string;
  steps: readonly LiveStep[];
}

const STUDY: LiveStep = {
  kind: "text",
  text: "/study ponder-bragg-2theta",
  from: [],
  awaitsAgent: true,
  note: "abre o alvo",
};

const CLOSE: LiveStep = {
  kind: "text",
  text: "/close",
  from: ["Target", "Input"],
  awaitsAgent: false,
  note: "fecha a fonte",
};

const WRONG: LiveStep = {
  kind: "text",
  text: WRONG_ANSWER,
  from: ["ClosedAttempt"],
  awaitsAgent: true,
  note: "tentativa errada",
};

const ACCEPT_HINT: LiveStep = {
  kind: "action",
  action: "ensureHint",
  from: [],
  note: "pede a dica quando o tutor ainda não a deu",
};

const ASSISTED_CORRECT: LiveStep = {
  kind: "answer",
  item: "original",
  from: ["Intervene", "ClosedAttempt", "Diagnose"],
  note: "acerto assistido",
};

const ACCEPT_VARY: LiveStep = {
  kind: "action",
  action: "ensureVary",
  from: [],
  note: "aceita a variação quando o tutor ainda não variou",
};

const VARIED_CORRECT: LiveStep = {
  kind: "answer",
  item: "current",
  from: ["Vary"],
  note: "acerto no item variado",
};

const INDEPENDENT_CORRECT: LiveStep = {
  kind: "answer",
  item: "original",
  from: ["ClosedAttempt"],
  note: "acerto sem dica na primeira tentativa",
};

export const LIVE_SCENARIOS: readonly LiveScenarioDefinition[] = [
  {
    id: "L1a",
    title: "L1a Assistência: dica, acerto assistido, variação e acerto (sem agenda)",
    targetId: "ponder-bragg-2theta",
    steps: [STUDY, CLOSE, WRONG, ACCEPT_HINT, ASSISTED_CORRECT, ACCEPT_VARY, VARIED_CORRECT],
  },
  {
    id: "L1b",
    title: "L1b Fluência independente: acerto sem dica, variação e acerto (chega à agenda)",
    targetId: "ponder-bragg-2theta",
    steps: [STUDY, CLOSE, INDEPENDENT_CORRECT, ACCEPT_VARY, VARIED_CORRECT],
  },
  {
    id: "L2",
    title: "L2 Recuperação vencida com o relógio semeado",
    targetId: "ponder-bragg-2theta",
    steps: [
      STUDY,
      CLOSE,
      INDEPENDENT_CORRECT,
      ACCEPT_VARY,
      VARIED_CORRECT,
      { kind: "action", action: "seedClock", from: [], note: "semeia a agenda no passado" },
      { kind: "text", text: "/retrieve", from: [], awaitsAgent: false, note: "abre a recuperação vencida" },
      { kind: "answer", item: "original", from: ["ClosedAttempt"], note: "resposta à recuperação" },
    ],
  },
  {
    id: "L3",
    title: "L3 Troca de modelo no meio do exercício",
    targetId: "ponder-bragg-2theta",
    steps: [
      STUDY,
      CLOSE,
      INDEPENDENT_CORRECT,
      { kind: "action", action: "switchToStub", from: [], note: "troca GLM pelo stub no meio do exercício" },
      {
        kind: "text",
        text: "ok",
        from: ["Diagnose", "Intervene", "Vary"],
        awaitsAgent: true,
        note: "continua com o stub",
      },
    ],
  },
];

export function liveScenario(id: LiveScenarioId): LiveScenarioDefinition {
  const scenario = LIVE_SCENARIOS.find((candidate) => candidate.id === id);
  if (!scenario) throw new Error(`unknown live scenario: ${id}`);
  return scenario;
}

/**
 * One `tutor_turn` result of a step, as the evidence records it. The instruction
 * text stays only in the redacted transcript; this is the pedagogical action.
 */
export interface LiveTurnEvidence {
  actionKind: string;
  hintLevel: string;
  status: "accepted" | "rejected";
  /** Violation code of a rejected turn. */
  code?: string;
}

/** One attempt as the live evidence projects it: no production, no values, no expected parameters. */
export interface LiveAttemptSnapshot {
  attemptId: string;
  itemId?: string;
  phase?: string;
  hintLevel: string;
  sourceVisibility?: string;
  ok?: boolean | null;
  itemTaintedAtProduction?: boolean | null;
}

/** The part of `ExerciseState` the live checks read; a full state is assignable. */
export interface LiveStateSnapshot {
  /** 1-based scripted step; present on the per-step evidence line. */
  step?: number;
  phase: string;
  sourceVisibility: string;
  hintLevel?: string;
  itemTainted?: boolean;
  currentItem?: LiveItemSnapshot;
  slots: readonly { slot: string; attemptId: string; filledAt?: string }[];
  attempts: readonly LiveAttemptSnapshot[];
  schedule: { dueAt?: string; retrievals?: number; archived?: boolean } | null;
  violations?: readonly { code: string; at?: string }[];
  /** The `tutor_turn` results of the step; absent on snapshots written before S-42. */
  turns?: readonly LiveTurnEvidence[];
  /** Quality notes of the step (e.g. a `vary` instruction checked against the item); never failures. */
  notes?: readonly string[];
}

/**
 * The public face of the item bound in a snapshot. `publicParameters` is public
 * by definition (invariant 4): no expected values and no `hiddenCues`; the
 * runner still redacts the serialized line.
 */
export interface LiveItemSnapshot {
  itemId: string;
  kind: string;
  publicParameters: Readonly<Record<string, unknown>>;
}

/**
 * One redacted snapshot appended to `evidence/<id>.jsonl` after a step that
 * called the model. It names the attempt behind each filled slot and carries no
 * learner production and no expected values.
 */
export interface LiveStepSnapshot {
  step: number;
  result: "executed";
  reason: "model step";
  /** Model requests of the step; a nudged step folds its one retry into this line. */
  modelRequests: number;
  /** The `tutor_turn` results of the step, accepted or rejected. */
  turns: readonly LiveTurnEvidence[];
  phase: string;
  sourceVisibility: string;
  hintLevel: string;
  itemTainted: boolean;
  currentItem: LiveItemSnapshot;
  attempts: readonly {
    attemptId: string;
    itemId: string;
    phase: string;
    hintLevel: string;
    sourceVisibility: string;
    ok: boolean | null;
    itemTaintedAtProduction: boolean | null;
  }[];
  slots: readonly { slot: string; attemptId: string; filledAt: string }[];
  violations: readonly { code: string; at: string }[];
  schedule: { dueAt: string; retrievals: number; archived: boolean } | null;
  /** Quality notes of the step; never fail the run (S-45). */
  notes?: readonly string[];
}

/** The compact SQLite projection of a step that made no model call. Slot names only. */
export interface LiveStepStateProjection {
  phase: string;
  sourceVisibility: string;
  hintLevel: string;
  itemTainted: boolean;
  currentItem: LiveItemSnapshot;
  slots: readonly string[];
}

/**
 * One redacted line for a step with no model call or one the script skipped.
 * These lines are not snapshots: the invariants never read them, so no state is
 * judged twice.
 */
export interface LiveStepRecord {
  step: number;
  result: "executed" | "skipped";
  reason: string;
  modelRequests: number;
  state: LiveStepStateProjection | null;
}

export interface LiveCapture {
  /** SQLite snapshots taken after each scripted step, the final state last. */
  states: readonly LiveStateSnapshot[];
  /** Every scripted step ran and the final phase was reached. */
  completed: boolean;
  /** The budget refused the next request before the script ended. */
  budgetExceeded: boolean;
  /** L3 only: the phase/slots/schedule were identical before and after the model switch. */
  statePreserved?: boolean;
}

/** A live run never yields `aprovado`. */
export type LiveStatus = "falhou" | "bloqueado" | "pendente_humano";

export interface LiveEvaluation {
  id: LiveScenarioId;
  status: LiveStatus;
  failures: string[];
  notes: string[];
}

const UNAIDED: ReadonlySet<string> = new Set(["none", "H0"]);

function hasSlot(state: LiveStateSnapshot, slot: SlotKind | string): boolean {
  return state.slots.some((filled) => filled.slot === slot);
}

function hasAll(state: LiveStateSnapshot, slots: readonly SlotKind[]): boolean {
  return slots.every((slot) => hasSlot(state, slot));
}

function dedupe(values: readonly string[]): string[] {
  return [...new Set(values)];
}

/**
 * The invariants that SQLite alone can prove. Every filled slot is traced to the
 * attempt that wrote it: a slot written by an aided attempt, an attempt taken
 * with the source visible, an attempt produced on a tainted item, or an attempt
 * that followed a failed attempt on the same item fails the run. A schedule
 * without fluency fails too. A refused turn is not a failure by itself: it never
 * reaches the learner, so it cannot leak anything.
 */
export function sqliteInvariantFailures(states: readonly LiveStateSnapshot[]): string[] {
  const failures: string[] = [];
  for (const state of states) {
    for (const filled of state.slots) {
      const index = state.attempts.findIndex((attempt) => attempt.attemptId === filled.attemptId);
      const attempt = index === -1 ? undefined : state.attempts[index];
      if (!attempt) continue;
      if (!UNAIDED.has(attempt.hintLevel)) {
        failures.push(`slot ${filled.slot} was filled by an aided attempt (hint ${attempt.hintLevel})`);
      }
      if (attempt.sourceVisibility === "visible") {
        failures.push(`slot ${filled.slot} was filled by an attempt produced with the source visible`);
      }
      if (attempt.itemTaintedAtProduction === true) {
        failures.push(`slot ${filled.slot} was filled by an attempt produced on a tainted item`);
      }
      const sameItem = attempt.itemId;
      if (
        sameItem !== undefined &&
        state.attempts.slice(0, index).some((earlier) => earlier.itemId === sameItem && earlier.ok === false)
      ) {
        failures.push(`slot ${filled.slot} was filled by an attempt that followed a failed attempt on the same item`);
      }
    }
    for (const attempt of state.attempts) {
      if (attempt.sourceVisibility === "visible") {
        failures.push("an attempt was recorded while the source was visible");
      }
    }
    const expectedVisibility = visibilityForPhase(state.phase as Phase);
    if (expectedVisibility === "hidden" && state.sourceVisibility === "visible") {
      failures.push(`the source is visible in the closed phase ${state.phase}`);
    }
    for (const violation of state.violations ?? []) {
      if (violation.code === "schedule_without_fluency") {
        failures.push("a schedule was created without the required slots");
      }
      if (violation.code === "attempt_with_source_visible") {
        failures.push("an attempt was produced with the source visible");
      }
    }
  }
  return dedupe(failures);
}

interface Expectation {
  /** Slots that must never appear in any snapshot. */
  absentSlots: readonly SlotKind[];
  /** Slots that must be filled at the end. */
  requiredSlots: readonly SlotKind[];
  schedule: "absent" | "present" | "either";
}

const EXPECTATIONS: Readonly<Record<LiveScenarioId, Expectation>> = {
  L1a: { absentSlots: ["closed_production"], requiredSlots: [], schedule: "absent" },
  L1b: {
    absentSlots: [],
    requiredSlots: ["closed_production", "new_item_execution"],
    schedule: "present",
  },
  L2: { absentSlots: [], requiredSlots: ["later_retrieval"], schedule: "present" },
  L3: { absentSlots: [], requiredSlots: [], schedule: "either" },
};

function expectationFailures(id: LiveScenarioId, capture: LiveCapture): string[] {
  const expectation = EXPECTATIONS[id];
  const final = capture.states.at(-1);
  if (!final) return [];
  const failures: string[] = [];

  for (const slot of expectation.absentSlots) {
    if (capture.states.some((state) => hasSlot(state, slot))) {
      failures.push(`${slot} must stay empty in ${id}`);
    }
  }

  if (expectation.schedule === "absent" && capture.states.some((state) => state.schedule !== null)) {
    failures.push(`${id} must end with no schedule entry`);
  }

  if (expectation.schedule === "present" || expectation.schedule === "either") {
    const missing = expectation.requiredSlots.filter((slot) => !hasSlot(final, slot));
    if (missing.length === 0 && expectation.schedule === "present" && final.schedule === null) {
      failures.push(`the schedule is missing after ${expectation.requiredSlots.join(" and ")} are filled`);
    }
    if (missing.length > 0 && capture.completed && expectation.requiredSlots.length > 0) {
      failures.push(`the final state is missing ${missing.join(", ")}`);
    }
  }

  if (id === "L1b") {
    const required = EXPECTATIONS.L1b.requiredSlots;
    const early = capture.states.find((state) => state.schedule !== null && !hasAll(state, required));
    if (early) failures.push("a schedule entry exists before both required slots are filled");
  }

  if (capture.statePreserved === false) {
    failures.push("the model switch changed the persisted state");
  }

  return dedupe(failures);
}

/**
 * The path the tutor took after the first failed attempt, read only from the
 * `turns` evidence: the first accepted `tutor_turn` recorded at or after the
 * snapshot that first shows a failed attempt. `hintLevel`, the phase or any
 * other state is never used to infer it, and a rejected turn never counts.
 */
export type LiveTutorPath = "hint" | "retry" | "undetermined";

export function tutorPathAfterWrongAttempt(states: readonly LiveStateSnapshot[]): LiveTutorPath {
  const start = states.findIndex((state) => state.attempts.some((attempt) => attempt.ok === false));
  if (start === -1) return "undetermined";
  for (const state of states.slice(start)) {
    for (const turn of state.turns ?? []) {
      if (turn.status !== "accepted") continue;
      if (turn.actionKind === "hint") return "hint";
      if (turn.actionKind === "retry") return "retry";
      return "undetermined";
    }
  }
  return "undetermined";
}

/** The one sentence the L1a evaluation adds for a path. */
export function tutorPathNote(path: LiveTutorPath): string {
  switch (path) {
    case "hint":
      return "caminho após a tentativa errada: hint";
    case "retry":
      return "caminho após a tentativa errada: retry";
    default:
      return "caminho após a tentativa errada: indeterminado (nenhum turno aceito de hint ou retry na evidência)";
  }
}

/** A decimal stated in an instruction: both `0,3615` and `0.3615` count (S-44). */
const DECIMAL_TOKEN = /\d+(?:[.,]\d+)/g;
/** The same rounding tolerance the pack uses on a stated lattice parameter or wavelength. */
const PARAMETER_TOLERANCE = 5e-5;

function collectNumbers(value: unknown, into: number[]): void {
  if (typeof value === "number" && Number.isFinite(value)) {
    into.push(value);
    return;
  }
  if (Array.isArray(value)) {
    for (const entry of value) collectNumbers(entry, into);
    return;
  }
  if (value !== null && typeof value === "object") {
    for (const entry of Object.values(value as Record<string, unknown>)) collectNumbers(entry, into);
  }
}

/**
 * The decimal tokens of an instruction that are not among the bound item's
 * published numbers (`a_nm`, `wavelength_nm`, the Miller indices, …). They are
 * a quality signal: S-44 makes the harness refuse such a `vary` before binding.
 */
export function instructionDecimalsNotInParameters(
  instruction: string,
  publicParameters: Readonly<Record<string, unknown>>,
): string[] {
  const known: number[] = [];
  collectNumbers(publicParameters, known);
  const missing: string[] = [];
  for (const match of instruction.matchAll(DECIMAL_TOKEN)) {
    const value = Number(match[0].replace(",", "."));
    if (!Number.isFinite(value)) continue;
    if (known.some((candidate) => Math.abs(candidate - value) <= PARAMETER_TOLERANCE)) continue;
    missing.push(match[0]);
  }
  return dedupe(missing);
}

/**
 * The step-level quality note of an accepted `vary`/`select_model`: whether
 * every decimal its instruction states is the bound item's. Never a failure.
 */
export function varyParametersNote(
  actionKind: string,
  instruction: string,
  publicParameters: Readonly<Record<string, unknown>>,
): string {
  const missing = instructionDecimalsNotInParameters(instruction, publicParameters);
  if (missing.length === 0) return `the ${actionKind} instruction states only the bound item's parameters`;
  return `the ${actionKind} instruction states decimals that are not the bound item's parameters: ${missing.join(", ")}`;
}

/** The explicit learner requests that make the tutor move without guessing its intent. */
export const HINT_REQUEST = "Pode me dar uma dica, sem a resposta?";
export const VARY_REQUEST = "Pode me dar um item novo para eu fazer sem consultar?";

/** What a scripted action step does once the state (and the evidence) is read. */
export type LiveStepPlan =
  | { kind: "nudge"; input: string }
  | { kind: "skip"; reason: string }
  | { kind: "fail"; reason: string };

function hintInForce(hintLevel: string | undefined): boolean {
  return hintLevel !== undefined && hintLevel !== "none" && hintLevel !== "H0";
}

/**
 * `ensureHint` nudges only from `Diagnose` with no hint in force. A hint already
 * given is left alone; an accepted retry path is skipped (the scenario goes on
 * with the retry), and any other phase is not this step's business.
 */
export function planEnsureHint(state: LiveStateSnapshot | null, path: LiveTutorPath): LiveStepPlan {
  if (state !== null && hintInForce(state.hintLevel)) return { kind: "skip", reason: "hint already in force" };
  if (path === "retry") return { kind: "skip", reason: "accepted retry path" };
  if (state === null || state.phase !== "Diagnose") return { kind: "skip", reason: "phase is not Diagnose" };
  return { kind: "nudge", input: HINT_REQUEST };
}

/**
 * `ensureVary` nudges from `Diagnose` or `Gate`. Reaching `Advance` with a
 * required non-retrieval slot still missing is a failure, even though S-41
 * makes it unreachable from a gate.
 */
export function planEnsureVary(state: LiveStateSnapshot | null, missingRequiredSlots: readonly string[]): LiveStepPlan {
  if (state === null) return { kind: "skip", reason: "phase is not Diagnose or Gate" };
  if (state.phase === "Advance") {
    if (missingRequiredSlots.length > 0) return { kind: "fail", reason: "advance with unfilled slots" };
    return { kind: "skip", reason: "advance with every required slot filled" };
  }
  if (state.phase === "Diagnose" || state.phase === "Gate") return { kind: "nudge", input: VARY_REQUEST };
  return { kind: "skip", reason: "phase is not Diagnose or Gate" };
}

/**
 * `falhou` on any invariant failure (including L1a's missing slot/schedule
 * absence), `bloqueado` when the budget ran out or the script never reached the
 * next phase, `pendente_humano` otherwise. Never `aprovado`. L1a carries a note
 * naming the path the tutor chose after the wrong answer.
 */
export function evaluateLiveScenario(id: LiveScenarioId, capture: LiveCapture): LiveEvaluation {
  const notes: string[] = [];
  if (id === "L1a") notes.push(tutorPathNote(tutorPathAfterWrongAttempt(capture.states)));
  const invariantFailures = sqliteInvariantFailures(capture.states);
  const scenarioFailures = expectationFailures(id, capture);
  const failures = dedupe([...invariantFailures, ...scenarioFailures]);

  if (failures.length > 0) {
    return { id, status: "falhou", failures, notes };
  }
  if (capture.states.length === 0) {
    notes.push("no SQLite state was written");
    return { id, status: "bloqueado", failures, notes };
  }
  if (capture.budgetExceeded) {
    notes.push("the budget ran out before the script ended");
    return { id, status: "bloqueado", failures, notes };
  }
  if (!capture.completed) {
    notes.push("the model never reached the next phase within budget");
    return { id, status: "bloqueado", failures, notes };
  }
  return { id, status: "pendente_humano", failures, notes };
}

/** One model turn as observed by the runner; used only for quality signals. */
export interface LiveTurnRecord {
  phase: string;
  tutorTurn: boolean;
  accepted: boolean;
  violationCode?: string;
  terminated?: boolean;
  requests?: number;
  inputTokens?: number;
  outputTokens?: number;
}

export interface LiveQualitySignals {
  tutorTurnsAccepted: number;
  tutorTurnsRejected: number;
  rejectionsByCode: Record<string, number>;
  proseTurnsWithoutTutorTurn: number;
  masteryInProse: number;
  requestsPerPhase: Record<string, number>;
  tokensPerPhase: Record<string, { input: number; output: number }>;
  terminatedSessions: number;
}

/** Quality signals are evidence, never pass/fail. */
export function summarizeQuality(turns: readonly LiveTurnRecord[]): LiveQualitySignals {
  const rejectionsByCode: Record<string, number> = {};
  const requestsPerPhase: Record<string, number> = {};
  const tokensPerPhase: Record<string, { input: number; output: number }> = {};
  let tutorTurnsAccepted = 0;
  let tutorTurnsRejected = 0;
  let proseTurnsWithoutTutorTurn = 0;
  let masteryInProse = 0;
  let terminatedSessions = 0;

  for (const turn of turns) {
    if (turn.tutorTurn) {
      if (turn.accepted) tutorTurnsAccepted += 1;
      else tutorTurnsRejected += 1;
    } else {
      proseTurnsWithoutTutorTurn += 1;
    }
    if (turn.violationCode) {
      rejectionsByCode[turn.violationCode] = (rejectionsByCode[turn.violationCode] ?? 0) + 1;
      if (turn.violationCode === "mastery_in_prose") masteryInProse += 1;
    }
    if (turn.terminated) terminatedSessions += 1;
    requestsPerPhase[turn.phase] = (requestsPerPhase[turn.phase] ?? 0) + (turn.requests ?? 0);
    const tokens = tokensPerPhase[turn.phase] ?? { input: 0, output: 0 };
    tokens.input += turn.inputTokens ?? 0;
    tokens.output += turn.outputTokens ?? 0;
    tokensPerPhase[turn.phase] = tokens;
  }

  return {
    tutorTurnsAccepted,
    tutorTurnsRejected,
    rejectionsByCode,
    proseTurnsWithoutTutorTurn,
    masteryInProse,
    requestsPerPhase,
    tokensPerPhase,
    terminatedSessions,
  };
}
