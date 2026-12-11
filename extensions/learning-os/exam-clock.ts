/**
 * S-141 — the simulation clock ticks once per second in the terminal.
 *
 * `examProgressText` used to be rendered only by `refreshUi`, which runs after
 * a command, an attempt or the session start; the clock froze between answers.
 * This module owns a one-second timer that repaints only the exam line (status
 * bar and the first panel line), warns at 15 and 5 minutes, and never touches a
 * store or a model. The web keeps its own clock (S-134).
 *
 * S-168 adds the live pace line to the panel and a warning, once per section,
 * when the projection for the remaining questions no longer fits the remaining
 * time. Both come from `paceNow`, pure and model-free.
 */
import type { ExtensionContext } from "@earendil-works/pi-coding-agent";

import { type ExamParameters, examProgressText, examRemainingMs, readExamParameters } from "../../src/core/exam.ts";
import { paceNow, paceWarningDue, paceWarningKey } from "../../src/core/pace.ts";
import type { ExerciseState } from "../../src/core/types.ts";
import type { LearningOsRuntime } from "./runtime.ts";

/** The Pi UI keys the extension already uses for the status and the panel. */
const STATUS_KEY = "learning-os";
const WIDGET_KEY = "learning-os";
/** `examProgressText` always starts with this, so the panel's first line is the clock. */
const EXAM_LINE_PREFIX = "simulado: ";

const FIFTEEN_MINUTES_MS = 15 * 60_000;
const FIVE_MINUTES_MS = 5 * 60_000;

export interface ExamClockOptions {
  /** Tick period; the default is one second. */
  intervalMs?: number;
  /** Injectable clock for the tests; the tick uses it exactly once. */
  now?: () => Date;
}

let timer: ReturnType<typeof setInterval> | null = null;
/** Warnings already shown; kept across a restart of the same simulation. */
let shownWarnings = new Set<15 | 5>();
/** S-168 — sections whose pace warning already fired in this simulation. */
let shownPace = new Set<string>();
let shownSessionId: string | null = null;
/**
 * The panel `refreshUi` rendered last and the simulation it belongs to. A tick
 * re-sends it with a fresh first line: Pi's `setWidget` replaces the whole
 * widget for a key, so the clock has to keep the NOW/GAP/NEXT/LATER lines, the
 * budget and the gap warnings it does not own. Recomputing them would either
 * duplicate the widget or re-run `refreshUi`'s side effects (web state, gap log,
 * pending scan), which a tick must not do.
 */
let panelLines: readonly string[] | null = null;
let panelSessionId: string | null = null;

/**
 * Pure: the warnings due at `remainingMs` that were not shown yet. A warning is
 * due once its threshold is reached (`<=`), so a restart that lands past the
 * threshold does not repeat it.
 */
export function dueWarnings(remainingMs: number, shown: ReadonlySet<15 | 5>): (15 | 5)[] {
  if (!Number.isFinite(remainingMs) || remainingMs <= 0) return [];
  const due: (15 | 5)[] = [];
  if (remainingMs <= FIFTEEN_MINUTES_MS && !shown.has(15)) due.push(15);
  if (remainingMs <= FIVE_MINUTES_MS && !shown.has(5)) due.push(5);
  return due;
}

/**
 * Hands `refreshUi` a context whose `setWidget` records the panel it renders,
 * so the ticker can replace the exam line without dropping the rest. Everything
 * else passes through untouched; no store, model or refresh is involved.
 */
export function captureExamPanel(rt: LearningOsRuntime, ctx: ExtensionContext): ExtensionContext {
  let ui: ExtensionContext["ui"] | null = null;
  return new Proxy(ctx as object, {
    get(target, property) {
      if (property !== "ui") return Reflect.get(target as object, property);
      ui ??= recordingUi(rt, (target as { ui: ExtensionContext["ui"] }).ui);
      return ui;
    },
  }) as ExtensionContext;
}

function recordingUi(rt: LearningOsRuntime, ui: ExtensionContext["ui"]): ExtensionContext["ui"] {
  return new Proxy(ui as object, {
    get(target, property) {
      const value = Reflect.get(target as object, property);
      if (property !== "setWidget") return typeof value === "function" ? value.bind(target) : value;
      const setWidget = (value as (...args: unknown[]) => unknown).bind(target);
      return (key: string, lines: unknown, ...rest: unknown[]) => {
        if (key === WIDGET_KEY && Array.isArray(lines)) rememberPanel(rt, lines);
        return setWidget(key, lines, ...rest);
      };
    },
  }) as ExtensionContext["ui"];
}

/** Keeps the strings of the panel `refreshUi` just rendered for this simulation. */
function rememberPanel(rt: LearningOsRuntime, lines: readonly unknown[]): void {
  panelLines = lines.filter((line): line is string => typeof line === "string");
  panelSessionId = rt.session?.harness.snapshot().sessionId ?? null;
}

/**
 * Starts (or restarts) the ticker; idempotent. Each tick repaints the exam line
 * and nothing else: it never calls `refreshUi`, never writes to a store and
 * never calls a model. Without a UI (RPC and print modes) it does not start.
 */
export function startExamClock(rt: LearningOsRuntime, ctx: ExtensionContext, opts?: ExamClockOptions): void {
  // Restarting keeps the panel `refreshUi` rendered just before the start; only
  // the timer is replaced.
  halt();
  if (!ctx.hasUI) return;
  const state = activeExam(rt);
  if (state === null) return;

  const now = opts?.now ?? (() => new Date());
  const remaining = examRemainingMs(state.deadlineAt, now());
  if (state.sessionId !== shownSessionId) {
    shownSessionId = state.sessionId;
    shownWarnings = new Set<15 | 5>();
    shownPace = new Set<string>();
  }
  // A start or restart that lands past a threshold never replays it: a
  // ten-minute simulation begins with "faltam 15" behind it.
  if (remaining <= FIFTEEN_MINUTES_MS) shownWarnings.add(15);
  if (remaining <= FIVE_MINUTES_MS) shownWarnings.add(5);

  const intervalMs = Math.max(1, Math.floor(opts?.intervalMs ?? 1_000));
  timer = setInterval(() => tick(rt, ctx, now), intervalMs);
  if (typeof timer.unref === "function") timer.unref();
  tick(rt, ctx, now);
}

/** Stops the ticker; safe to call when it is not running. */
export function stopExamClock(): void {
  halt();
}

function halt(): void {
  if (timer === null) return;
  clearInterval(timer);
  timer = null;
}

function tick(rt: LearningOsRuntime, ctx: ExtensionContext, now: () => Date): void {
  const state = activeExam(rt);
  if (state === null) {
    stopExamClock();
    return;
  }
  const at = now();
  const line = examProgressText(state, at);
  if (line === null) {
    stopExamClock();
    return;
  }
  const pace = livePace(state, at);

  ctx.ui.setStatus(STATUS_KEY, line);
  ctx.ui.setWidget(WIDGET_KEY, panelWithClock(state, line, pace?.line ?? null));

  const remaining = examRemainingMs(state.deadlineAt, at);
  if (remaining <= 0) {
    // The deadline timer submits the simulation; the ticker only stops.
    stopExamClock();
    return;
  }
  for (const minutes of dueWarnings(remaining, shownWarnings)) {
    shownWarnings.add(minutes);
    ctx.ui.notify(`faltam ${minutes} minutos`, "warning");
  }
  if (pace !== null && paceWarningDue(shownPace, pace.section, pace.warn)) {
    shownPace.add(paceWarningKey(pace.section));
    ctx.ui.notify(`No ritmo atual faltam ~${Math.max(1, Math.round(pace.projectedMin))} min para terminar`, "warning");
  }
}

/** S-168 — the pace line and warning data of the running simulation. */
interface LivePace {
  line: string;
  section: string | null;
  projectedMin: number;
  warn: boolean;
}

/**
 * Pure: the live pace of an exam that has a clock. The duration comes from the
 * target's start and the deadline, so a restart counts the real elapsed time.
 */
function livePace(state: ExerciseState, at: Date): LivePace | null {
  const parameters = readExamParameters(state.target.publicParameters);
  if (parameters === null) return null;
  const started = Date.parse(parameters.startedAt);
  const deadline =
    state.deadlineAt === null || state.deadlineAt === undefined ? Number.NaN : Date.parse(state.deadlineAt);
  if (!Number.isFinite(started) || !Number.isFinite(deadline)) return null;
  const minutes = (deadline - started) / 60_000;
  if (!(minutes > 0)) return null;

  const elapsedMin = Math.max(0, (at.getTime() - started) / 60_000);
  const answered = state.attempts.length;
  const total = parameters.questionIds?.length ?? parameters.n;
  const pace = paceNow({ minutes, elapsedMin, answered, total });
  const remainingMin = Math.max(0, minutes - elapsedMin);
  return {
    line: `ritmo: ${decimal(pace.perQuestionMin)} min/questão · ideal ${decimal(pace.idealMin)}`,
    section: currentSection(parameters, answered),
    projectedMin: remainingMin + pace.projectedOverrunMin,
    warn: pace.warn,
  };
}

/** The section the current question belongs to, when the simulation is a profile exam. */
function currentSection(parameters: ExamParameters, answered: number): string | null {
  const questionId = parameters.questionIds?.[answered];
  if (questionId === undefined) return null;
  return parameters.sections?.[questionId] ?? null;
}

function decimal(value: number): string {
  return (Number.isFinite(value) ? Math.max(0, value) : 0).toFixed(1).replace(".", ",");
}

/** The panel with only its first line replaced: the ticker owns the clock, not the rest. */
function panelWithClock(state: ExerciseState, line: string, paceLine: string | null): string[] {
  const panel = panelLines;
  const base =
    panel === null || panelSessionId !== state.sessionId
      ? [line]
      : panel.length > 0 && (panel[0] ?? "").startsWith(EXAM_LINE_PREFIX)
        ? [line, ...panel.slice(1)]
        : [line];
  // Anything else is not the panel this simulation rendered; never drop it.
  if (paceLine === null) return base;
  // The pace line sits under the clock and never replaces the lines `refreshUi`
  // rendered (GAP, budget, warnings).
  return [base[0] ?? line, paceLine, ...base.slice(1)];
}

/** The attached, unsubmitted simulation; null outside one or after submission. */
function activeExam(rt: LearningOsRuntime): ExerciseState | null {
  const state = rt.session?.harness.snapshot();
  if (state === undefined || state === null) return null;
  if ((state.mode ?? "study") !== "exam_simulation" || state.submittedAt !== null) return null;
  return state;
}
