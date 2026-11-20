/**
 * The learner panel (NOW / GAP / NEXT / LATER) and the pt-BR strings it shows.
 *
 * Everything reads `rt.session` at call time: `/study`, `/study-resume` and
 * `/retrieve` replace the session, and S-57 swaps the stores.
 */
import type { ExtensionContext } from "@earendil-works/pi-coding-agent";

import { allowedActions, objectiveMet } from "../../src/core/policy.ts";
import { RETRIEVALS_TO_ARCHIVE } from "../../src/core/schedule.ts";
import type { ExerciseState } from "../../src/core/types.ts";
import { syncGaps } from "./gaps-sync.ts";
import type { LearningOsRuntime } from "./runtime.ts";

const KIND_PT_BR: Readonly<Record<string, string>> = {
  original: "original",
  isomorph: "isomorfo",
  selection: "seleção",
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
  if (!rt.session) return "Learning_OS: sem alvo ativo. Use /study.";
  const s = rt.session.harness.snapshot();
  return `fase=${s.phase} · fonte=${s.sourceVisibility} · hint=${s.hintLevel} · slots=${s.slots.length}/${s.target.requiredSlots.length}`;
}

/** Push the status line and the panel; a no-op without UI. */
export function refreshUi(rt: LearningOsRuntime, ctx: ExtensionContext): void {
  // S-72: every refresh follows an attempt, a command or the session start, so
  // this is where the gap log is brought up to date. It appends only openings.
  const gaps = syncGaps(rt);
  if (!ctx.hasUI) return;
  ctx.ui.setStatus("learning-os", stateLine(rt));
  if (!rt.session) {
    ctx.ui.setWidget("learning-os", []);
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
    lines.push(`✓ objetivo cumprido — /next para seguir${scheduled}`);
  }
  ctx.ui.setWidget("learning-os", lines);
}
