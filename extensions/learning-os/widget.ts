/**
 * The learner panel (NOW / GAP / NEXT / LATER) and the pt-BR strings it shows.
 *
 * Everything reads `rt.session` at call time: `/study`, `/study-resume` and
 * `/retrieve` replace the session, and S-57 swaps the stores.
 */
import type { ExtensionContext } from "@earendil-works/pi-coding-agent";

import { formatLimit, formatUsd } from "../../src/core/budget.ts";
import { examProgressText } from "../../src/core/exam.ts";
import { allowedActions, objectiveMet } from "../../src/core/policy.ts";
import { nextSlot, type Weekday } from "../../src/core/routine.ts";
import { RETRIEVALS_TO_ARCHIVE } from "../../src/core/schedule.ts";
import type { ExerciseState } from "../../src/core/types.ts";
import { budgetStatus } from "./budget-gate.ts";
import { isExploring } from "./commands/adaptive/explore.ts";
import { syncGaps } from "./gaps-sync.ts";
import { action, notice } from "./notice.ts";
import { routingLine } from "./routing.ts";
import type { LearningOsRuntime } from "./runtime.ts";
import { pendingScan } from "./vision-helper.ts";
import { writeWebState } from "./web-state.ts";

const KIND_PT_BR: Readonly<Record<string, string>> = {
  original: "original",
  isomorph: "isomorfo",
  selection: "seleção",
};

/** S-92: a transcription is waiting for confirmation before it becomes the attempt. */
export const PENDING_TRANSCRIPTION_LINE = notice(
  "Há uma transcrição pendente.",
  action("Confirmar a transcrição", "/scan confirm"),
  action("Editar a transcrição", "/scan edit"),
);

/** S-82: the learner-facing line while free exploration is on. */
export const EXPLORATION_LINE = notice("Modo exploração ativo.", action("Voltar ao tutor guiado", "/explore stop"));

/** S-94: the routine's weekday labels in the widget's one-line format. */
const WEEKDAY_SHORT: Readonly<Record<Weekday, string>> = {
  0: "dom",
  1: "seg",
  2: "ter",
  3: "qua",
  4: "qui",
  5: "sex",
  6: "sáb",
};

/** Compact `k=v` list for the widget; arrays keep their order (`hkl=1,1,1`). */
function compactParameters(parameters: Readonly<Record<string, unknown>>): string {
  return Object.entries(parameters)
    .map(([key, value]) => `${key}=${parameterValue(value)}`)
    .join(" ");
}

/** pt-BR toast text; it carries the same public parameters, never a derived value. */
export function parametersPtBr(parameters: Readonly<Record<string, unknown>>): string {
  return Object.entries(parameters)
    .map(([key, value]) => `${key} = ${parameterValue(value)}`)
    .join(", ");
}

function parameterValue(value: unknown): string {
  return Array.isArray(value) ? value.map((entry) => String(entry)).join(",") : String(value);
}

export function kindPtBr(kind: string): string {
  return KIND_PT_BR[kind] ?? kind;
}

/** The original item's statement, or the varied item's public parameters. */
function nowLine(state: ExerciseState): string {
  if (state.currentItem.kind === "original") return `NOW   ${state.target.statement}`;
  return `NOW   ${state.currentItem.kind}: ${compactParameters(state.currentItem.publicParameters)}`;
}

/** One line for the status bar: phase, visibility, hint and slot count. */
export function stateLine(rt: LearningOsRuntime): string {
  if (isExploring(rt)) return EXPLORATION_LINE;
  if (!rt.session) return notice("Nenhum alvo ativo.", action("Abrir um objetivo", "/study"));
  const s = rt.session.harness.snapshot();
  // S-104: the simulation's own line is the clock and the question count.
  const exam = examProgressText(s);
  if (exam !== null) return exam;
  return `fase=${s.phase} · fonte=${s.sourceVisibility} · hint=${s.hintLevel} · slots=${s.slots.length}/${s.target.requiredSlots.length}`;
}

/**
 * S-80: spent and limit for the session and the month. `⚠` marks the 80 %
 * warning and `⛔` a refusal; the amounts themselves stay two-place decimals.
 */
function budgetLine(rt: LearningOsRuntime): string {
  const status = budgetStatus(rt);
  const mark = status.decision.allowed ? (status.decision.warn === null ? "" : " ⚠") : " ⛔";
  return (
    `orçamento: US$ ${formatUsd(status.spent.sessionUsd)} / ${formatLimit(status.limits.sessionUsd)} sessão · ` +
    `US$ ${formatUsd(status.spent.monthUsd)} / ${formatLimit(status.limits.monthUsd)} mês${mark}`
  );
}

/**
 * S-94: the next study slot together with the due retrievals. Null when the
 * learner has no routine yet, so the panel keeps its previous shape.
 */
function nextSessionLine(rt: LearningOsRuntime, now: Date = new Date()): string | null {
  const routine = rt.store.getRoutine();
  if (routine === null) return null;

  const next = nextSlot(routine, rt.store.routineExceptions(), now);
  const when = next === null ? "—" : `${WEEKDAY_SHORT[weekdayOf(next.date)]} ${next.slot.start}`;
  const due = rt.store.due(now).length;
  const retrievals = due === 1 ? "1 revisão vencida" : `${due} revisões vencidas`;
  return `próxima sessão: ${when} · ${retrievals}`;
}

function weekdayOf(date: string): Weekday {
  return new Date(`${date}T00:00:00.000Z`).getUTCDay() as Weekday;
}

/** Push the status line and the panel; a no-op without UI. */
export function refreshUi(rt: LearningOsRuntime, ctx: ExtensionContext): void {
  // S-113: the web server lives in another process; every refresh publishes the
  // harness visibility it may serve source material under. It runs without a UI,
  // and before anything that could throw, so closure is never missed.
  writeWebState(rt);
  // S-72: every refresh follows an attempt, a command or the session start, so
  // this is where the gap log is brought up to date. It appends only openings.
  const gaps = syncGaps(rt);
  // S-92: reading the pending scan also discards it when the phase or session
  // changed, even without a UI.
  const pending = pendingScan(rt);
  if (!ctx.hasUI) return;
  // S-82: free conversation has no exercise panel, only the mode line and the
  // budget (S-80 applies there as usual).
  if (isExploring(rt)) {
    ctx.ui.setStatus("learning-os", EXPLORATION_LINE);
    ctx.ui.setWidget("learning-os", [EXPLORATION_LINE, budgetLine(rt)]);
    return;
  }
  ctx.ui.setStatus("learning-os", stateLine(rt));
  // S-94: the routine's next slot is useful with or without an open exercise.
  const nextSession = nextSessionLine(rt);
  if (!rt.session) {
    ctx.ui.setWidget("learning-os", nextSession === null ? [budgetLine(rt)] : [nextSession, budgetLine(rt)]);
    return;
  }
  const s = rt.session.harness.snapshot();
  const remaining = s.target.requiredSlots.filter((slot) => !s.slots.some((f) => f.slot === slot));
  const later = s.schedule
    ? s.schedule.archived
      ? "recuperação arquivada"
      : `recuperação ${s.schedule.dueAt} (${s.schedule.retrievals}/${RETRIEVALS_TO_ARCHIVE})`
    : remaining.length
      ? `slots: ${remaining.join(", ")}`
      : "—";
  // Minimal panel from the manual: NOW / GAP / NEXT / LATER.
  const lines = [
    nowLine(s),
    `GAP   ${s.lastDiagnosis ?? "—"}`,
    `NEXT  ${allowedActions(s.phase).join(" | ")}`,
    `LATER ${later}`,
  ];
  // S-104: while an exam runs, the clock and the question count lead the panel.
  const exam = examProgressText(s);
  if (exam !== null) lines.unshift(exam);
  // S-72: one warning line per open gap the current target itself touches.
  const touched = new Set<string>();
  for (const gap of gaps) {
    if (!(s.target.skills ?? []).includes(gap.skill) || touched.has(gap.skill)) continue;
    touched.add(gap.skill);
    lines.push(`⚠ lacuna em ${gap.skill}`);
  }
  if (objectiveMet(s.target, s.slots)) {
    const scheduled =
      s.target.retention === "fluente" && s.schedule ? ` · recuperação agendada para ${s.schedule.dueAt}` : "";
    lines.push(notice(`✓ objetivo cumprido${scheduled}.`, action("Seguir para o próximo", "/next")));
  }
  // S-92: the learner sees the pending transcription only as a notification;
  // the panel carries the one line that says how to confirm or edit it.
  if (pending !== null) lines.push(PENDING_TRANSCRIPTION_LINE);
  // S-83: the routed model, marked `(manual)` while a /model change outlives
  // the route in this phase.
  const routed = routingLine(rt, ctx);
  if (routed !== null) lines.push(routed);
  if (nextSession !== null) lines.push(nextSession);
  lines.push(budgetLine(rt));
  ctx.ui.setWidget("learning-os", lines);
}
