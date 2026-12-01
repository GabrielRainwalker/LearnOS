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
/** The panel lines besides the exam line, captured from the last full refresh. */
let panelTail: string[] = [];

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

  // The panel belongs to `refreshUi`; capture it once without taking ownership
  // of the other lines. Ticks then replace only the first line.
  panelTail = capturePanel(rt, ctx);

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
 * Runs one `refreshUi` through a proxy that records the panel lines for the
 * `learning-os` widget. Mutating the host UI or keeping a reference to a
 * transient context would both be worse; the refresh also renders the panel
 * once, exactly as it would have without the ticker.
 */
function capturePanel(rt: LearningOsRuntime, ctx: ExtensionContext): string[] {
  const lines: string[] = [];
  const ui = ctx.ui as unknown as {
    setWidget: (key: string, value: readonly string[] | undefined, options?: unknown) => unknown;
  };
  const original = ui.setWidget;
  const proxiedUi = new Proxy(ui as object, {
    get(target, property) {
      if (property === "setWidget") {
        return (key: string, value: readonly string[] | undefined, options?: unknown) => {
          if (key === WIDGET_KEY && Array.isArray(value)) {
            lines.length = 0;
            for (const line of value) {
              if (!line.startsWith(EXAM_PREFIX)) lines.push(line);
            }
          }
          return original.call(target, key, value, options);
        };
      }
      const value = Reflect.get(target, property, target);
      return typeof value === "function" ? value.bind(target) : value;
    },
  });
  const proxiedCtx = new Proxy(ctx as object, {
    get(target, property) {
      if (property === "ui") return proxiedUi;
      const value = Reflect.get(target, property, target);
      return typeof value === "function" ? value.bind(target) : value;
    },
  });
  rt.refreshUi(proxiedCtx as ExtensionContext);
  return lines;
}
