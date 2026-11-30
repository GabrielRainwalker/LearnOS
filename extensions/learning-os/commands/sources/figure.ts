/**
 * `/figure` (S-61, S-124): open a figure the harness allows in the current
 * phase.
 *
 * The TUI does not render images, so the learner opens a disposable copy under
 * `<figuresDir>/.open/`. Invariant 3: the harness phase decides visibility. S-124
 * adds one exception from ADR-014 §2: during a simulation, the figures linked
 * to the question in front of the learner stay visible even with the source
 * closed; every other figure still follows the phase rule. `/close` and
 * submission delete the exported copies.
 *
 * The model never gets this as a tool: `/figure` is the learner's command, so
 * the `tool_call` veto does not apply and this policy check is the gate.
 */
import { figureVisible } from "../../../../src/core/policy.ts";
import type { FigureAsset } from "../../../../src/state/evidence-store.ts";
import { openExport } from "../../figure-exports.ts";
import type { LearningOsRuntime } from "../../runtime.ts";
import { currentQuestionId } from "../adaptive/exam.ts";

export const FIGURE_COMMAND = "figure";

const USAGE = "Uso: /figure <id da figura> — abre a figura original no visualizador do sistema.";

/** ADR-009's class, written as short text next to the asset. */
export function figureClassLabel(asset: FigureAsset): string {
  switch (asset.figureClass) {
    case "original_source_figure":
      return "figura original da fonte";
    case "reconstructed_figure":
      return `figura reconstruída (de ${asset.derivedFrom ?? "—"})`;
    case "ai_generated_figure":
      return "figura gerada por IA (não é da fonte)";
  }
}

/** One `/library figures` line: `assetId · class label · locator`. */
export function formatFigureLine(asset: FigureAsset): string {
  return `${asset.assetId} · ${figureClassLabel(asset)} · ${asset.locator ?? "—"}`;
}

export function formatFigureLines(assets: readonly FigureAsset[]): string[] {
  return assets.map(formatFigureLine);
}

export function register(rt: LearningOsRuntime): void {
  rt.pi.registerCommand("figure", {
    description: "Abre uma figura original no visualizador do sistema, enquanto a fonte estiver visível.",
    handler: async (args, ctx) => {
      const assetId = firstToken(args ?? "");
      if (!assetId) {
        ctx.ui.notify(USAGE, "error");
        return;
      }

      const asset = rt.evidence.getAsset(assetId);
      if (!asset) {
        ctx.ui.notify("figura não encontrada", "error");
        return;
      }

      // The harness policy is the only source of truth about visibility: the
      // phase rule, plus the current question's stimulus figures during an exam
      // (ADR-014 §2). No other path opens a figure.
      const allowed = figureAllowed(rt, assetId);
      if (!allowed.visible) {
        ctx.ui.notify(allowed.message, "error");
        return;
      }

      try {
        openExport(rt.paths.figuresDir, asset);
        ctx.ui.notify(`${figureClassLabel(asset)} · ${asset.locator ?? "—"}`, "info");
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error);
        ctx.ui.notify(`Learning_OS: não foi possível abrir a figura (${message}).`, "error");
      }
    },
  });
}

/**
 * `figureVisible` decides; this function only gathers the snapshot, the current
 * question and its linked figures. Outside a simulation the current question is
 * null and the phase rule stands as before.
 */
function figureAllowed(rt: LearningOsRuntime, assetId: string): { visible: boolean; message: string } {
  const snapshot = rt.session?.harness.snapshot();
  const current = currentQuestionId(rt);
  const questionFigureIds =
    current === null ? [] : rt.evidence.questionFigures(current).map((figure) => figure.assetId);
  const visible = figureVisible({
    phase: snapshot?.phase ?? "Target",
    mode: snapshot?.mode ?? "study",
    assetId,
    currentQuestionId: current,
    questionFigureIds,
    approvedStimulus: false,
  });
  if (visible) return { visible, message: "" };
  if (snapshot?.mode === "exam_simulation" && snapshot.submittedAt === null) {
    return {
      visible,
      message: "fonte fechada — no simulado só as figuras da questão atual abrem",
    };
  }
  return { visible, message: "fonte fechada — a figura volta quando a fonte reabrir" };
}

function firstToken(args: string): string | undefined {
  return args.trim().split(/\s+/)[0];
}
