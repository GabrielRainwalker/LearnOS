/**
 * `/figure` (S-61): open an original figure in the system image viewer.
 *
 * The TUI does not render images, so the learner opens a disposable copy under
 * `<figuresDir>/.open/`. Invariant 3: the harness phase decides visibility. An
 * exercise with the source closed refuses the command before anything is copied
 * or opened; `/close` then deletes every exported copy.
 *
 * The model never gets this as a tool: `/figure` is the learner's command, so
 * the `tool_call` veto does not apply and this phase check is the gate.
 */
import type { FigureAsset } from "../../../../src/state/evidence-store.ts";
import { openExport } from "../../figure-exports.ts";
import type { LearningOsRuntime } from "../../runtime.ts";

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

      // The harness snapshot is the only source of truth about visibility.
      if (rt.session && rt.session.harness.snapshot().sourceVisibility === "hidden") {
        ctx.ui.notify("fonte fechada — a figura volta quando a fonte reabrir", "error");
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

function firstToken(args: string): string | undefined {
  return args.trim().split(/\s+/)[0];
}
