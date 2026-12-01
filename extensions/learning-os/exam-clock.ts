/**
 * S-141 — the simulation clock ticks once per second in the terminal.
 *
 * `examProgressText` used to be rendered only by `refreshUi`, which runs after
 * a command, an attempt or the session start; the clock froze between answers.
 * This module owns a one-second timer that repaints only the exam line (status
 * bar and the first panel line), warns at 15 and 5 minutes, and never touches a
 * store or a model. The web keeps its own clock (S-134).
 */
import type { ExtensionContext } from "@earendil-works/pi-coding-agent";

import { examProgressText, examRemainingMs } from "../../src/core/exam.ts";
import type { ExerciseState } from "../../src/core/types.ts";
import type { LearningOsRuntime } from "./runtime.ts";

/** The Pi UI keys the extension already uses for the status and the panel. */
const STATUS_KEY = "learning-os";
const WIDGET_KEY = "learning-os";

/** `examProgressText` always starts with this, so a captured panel drops it. */
const EXAM_PREFIX = "simulado: ";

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
let shownSessionId: string | null = null;
/**
 * The panel lines besides the exam line. `refreshUi` owns the panel; this
 * mirror is re-captured after every full repaint so a tick never freezes a
 * stale tail (budget, gaps, route, next session) between answers.
 */
let panelTail: string[] = [];
/** Runtimes whose `refreshUi` already re-captures the panel tail. */
const tailWired = new WeakSet<LearningOsRuntime>();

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
 * Starts (or restarts) the ticker; idempotent. Each tick repaints the exam line
 * and nothing else: it never calls `refreshUi`, never writes to a store and
 * never calls a model. Without a UI (RPC and print modes) it does not start.
 */
export function startExamClock(rt: LearningOsRuntime, ctx: ExtensionContext, opts?: ExamClockOptions): void {
  stopExamClock();
  if (!ctx.hasUI) return;
  const state = activeExam(rt);
  if (state === null) return;

  const now = opts?.now ?? (() => new Date());
  const remaining = examRemainingMs(state.deadlineAt, now());
  if (state.sessionId !== shownSessionId) {
    shownSessionId = state.sessionId;
    shownWarnings = new Set<15 | 5>();
  }
  // A start or restart that lands past a threshold never replays it: a
  // ten-minute simulation begins with "faltam 15" behind it.
  if (remaining <= FIFTEEN_MINUTES_MS) shownWarnings.add(15);
  if (remaining <= FIVE_MINUTES_MS) shownWarnings.add(5);

  // The panel belongs to `refreshUi`. Capture it once now and re-capture it
  // after every subsequent full repaint, so the tick swaps only the first line
  // against a tail that is always current.
  wireTailRefresh(rt);
  rt.refreshUi(ctx);

  const intervalMs = Math.max(1, Math.floor(opts?.intervalMs ?? 1_000));
  timer = setInterval(() => tick(rt, ctx, now), intervalMs);
  if (typeof timer.unref === "function") timer.unref();
  tick(rt, ctx, now);
}

/** Stops the ticker; safe to call when it is not running. */
export function stopExamClock(): void {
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

  ctx.ui.setStatus(STATUS_KEY, line);
  ctx.ui.setWidget(WIDGET_KEY, [line, ...panelTail]);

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
}

/** The attached, unsubmitted simulation; null outside one or after submission. */
function activeExam(rt: LearningOsRuntime): ExerciseState | null {
  const state = rt.session?.harness.snapshot();
  if (state === undefined || state === null) return null;
  if ((state.mode ?? "study") !== "exam_simulation" || state.submittedAt !== null) return null;
  return state;
}

/**
 * Wraps `rt.refreshUi` once so every full repaint also records the panel lines
 * it wrote. The wrapper stays after the ticker stops: it is inert then, and the
 * next `startExamClock` re-renders and captures the current tail.
 */
function wireTailRefresh(rt: LearningOsRuntime): void {
  if (tailWired.has(rt)) return;
  tailWired.add(rt);
  const base = rt.refreshUi;
  rt.refreshUi = (ctx: ExtensionContext) => {
    base(withCapturingUi(ctx, recordTail));
  };
}

function recordTail(lines: readonly string[] | undefined): void {
  panelTail = [];
  if (lines === undefined) return;
  for (const line of lines) {
    if (!line.startsWith(EXAM_PREFIX)) panelTail.push(line);
  }
}

/** The `setWidget` a Pi UI exposes; narrowed to what this module needs. */
interface WidgetUi {
  setWidget(key: string, value: readonly string[] | undefined, options?: unknown): unknown;
}

/**
 * A copy of `ctx` whose `ui.setWidget` records the panel lines before the real
 * UI paints them. Only `setWidget` is intercepted; every other access (and the
 * paint itself) reaches the real objects, so a refresh behaves exactly as it
 * would without the ticker.
 */
function withCapturingUi(
  ctx: ExtensionContext,
  onWidget: (lines: readonly string[] | undefined) => void,
): ExtensionContext {
  const raw = (ctx as { ui?: unknown }).ui;
  if (raw === undefined || raw === null) return ctx;
  const ui = raw as WidgetUi;
  const original = ui.setWidget;
  const proxiedUi = new Proxy(ui as object, {
    get(target, property) {
      if (property === "setWidget") {
        return (key: string, value: readonly string[] | undefined, options?: unknown) => {
          if (key === WIDGET_KEY) onWidget(value);
          return original.call(target, key, value, options);
        };
      }
      const value = Reflect.get(target, property, target);
      return typeof value === "function" ? value.bind(target) : value;
    },
  });
  return new Proxy(ctx as object, {
    get(target, property) {
      if (property === "ui") return proxiedUi;
      const value = Reflect.get(target, property, target);
      return typeof value === "function" ? value.bind(target) : value;
    },
  }) as ExtensionContext;
}
