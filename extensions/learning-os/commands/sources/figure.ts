/**
 * `/figure` (S-61, S-124, S-136): open a figure the harness allows in the
 * current phase, and approve a book figure as a stimulus.
 *
 * The TUI does not render images, so the learner opens a disposable copy under
 * `<figuresDir>/.open/`. Invariant 3: the harness phase decides visibility. S-124
 * adds one exception from ADR-014 §2: during a simulation, the figures linked
 * to the question in front of the learner stay visible even with the source
 * closed; every other figure still follows the phase rule. S-136 adds the book
 * case of ADR-014 §4: while the source is open the learner may approve one
 * figure as a stimulus, and after that the figure named by the current item
 * stays visible in the closed phase.
 *
 * The model never gets this as a tool: `/figure` is the learner's command, so
 * the `tool_call` veto does not apply and this policy check is the gate.
 */
import type { ExtensionCommandContext } from "@earendil-works/pi-coding-agent";

import { figureVisible } from "../../../../src/core/policy.ts";
import type { FigureAsset } from "../../../../src/state/evidence-store.ts";
import { openExport } from "../../figure-exports.ts";
import { notice, technical, usage } from "../../notice.ts";
import type { LearningOsRuntime } from "../../runtime.ts";
import { currentQuestionId } from "../adaptive/exam.ts";

export const FIGURE_COMMAND = "figure";

const USAGE = usage(
  "/figure <id da figura> — abre a figura original no visualizador do sistema. " +
    "/figure approve <id> [nota] — aprova a figura como estímulo da questão atual (só com a fonte aberta). " +
    "/figure revoke <id> — retira a aprovação.",
);

/** Which assets the learner approved, for `/library figures`; set by `register`. */
let approvalLookup: ((assetId: string) => boolean) | null = null;

/** The approved stimulus figure the current item names, if any (S-136). */
interface StimulusFigureRef {
  sessionId: string;
  itemId: string;
  assetId: string;
}

/**
 * Memory only, one reference per runtime. The approval itself lives in the
 * evidence store; this is only which figure the current item named, and it is
 * dropped the moment the item or the session changes (entry A, S-136).
 */
const stimulusFigures = new WeakMap<LearningOsRuntime, StimulusFigureRef>();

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

/** One `/library figures` line: `assetId · class label · locator [· approval]`. */
export function formatFigureLine(asset: FigureAsset, approved = false): string {
  const base = `${asset.assetId} · ${figureClassLabel(asset)} · ${asset.locator ?? "—"}`;
  return approved ? `${base} · aprovada como estímulo` : base;
}

export function formatFigureLines(assets: readonly FigureAsset[]): string[] {
  return assets.map((asset) => formatFigureLine(asset, approvalLookup?.(asset.assetId) === true));
}

/** The approved stimulus figure named by the current item, or null (S-136). */
export function currentStimulusFigureId(rt: LearningOsRuntime): string | null {
  const ref = stimulusFigures.get(rt);
  if (ref === undefined) return null;
  const snapshot = rt.session?.harness.snapshot();
  if (!snapshot || snapshot.sessionId !== ref.sessionId || snapshot.currentItem.itemId !== ref.itemId) {
    stimulusFigures.delete(rt);
    return null;
  }
  if (!rt.evidence.isApprovedStimulus(ref.assetId)) {
    stimulusFigures.delete(rt);
    return null;
  }
  return ref.assetId;
}

/** Records that an accepted turn named `assetId` for the item now in front of the learner. */
export function rememberStimulusFigure(rt: LearningOsRuntime, assetId: string): void {
  const snapshot = rt.session?.harness.snapshot();
  if (!snapshot || !rt.evidence.isApprovedStimulus(assetId)) return;
  stimulusFigures.set(rt, { sessionId: snapshot.sessionId, itemId: snapshot.currentItem.itemId, assetId });
}

/** Drops the reference, for one asset or for every one. */
export function forgetStimulusFigure(rt: LearningOsRuntime, assetId?: string): void {
  const ref = stimulusFigures.get(rt);
  if (ref === undefined) return;
  if (assetId === undefined || ref.assetId === assetId) stimulusFigures.delete(rt);
}

/** `/figure approve` needs the source open: the learner must see what they approve. */
function sourceIsOpen(rt: LearningOsRuntime): boolean {
  const snapshot = rt.session?.harness.snapshot();
  return snapshot === undefined || snapshot.sourceVisibility !== "hidden";
}

export function register(rt: LearningOsRuntime): void {
  approvalLookup = (assetId) => rt.evidence.isApprovedStimulus(assetId);

  rt.pi.registerCommand("figure", {
    description: "Abre uma figura no visualizador, aprova uma figura do livro como estímulo ou retira a aprovação.",
    handler: async (args, ctx) => {
      const tokens = tokenize(args ?? "");
      const [first, ...rest] = tokens;
      if (!first) {
        ctx.ui.notify(USAGE, "error");
        return;
      }

      if (first === "approve") {
        handleApprove(rt, ctx, rest[0], rest.slice(1).join(" "));
        return;
      }
      if (first === "revoke") {
        handleRevoke(rt, ctx, rest[0]);
        return;
      }

      const assetId = first;
      const asset = rt.evidence.getAsset(assetId);
      if (!asset) {
        ctx.ui.notify("figura não encontrada", "error");
        return;
      }

      // The harness policy is the only source of truth about visibility: the
      // phase rule, the current question's stimulus figures during an exam
      // (ADR-014 §2), and the current item's approved book figure (S-136). No
      // other path opens a figure.
      const allowed = figureAllowed(rt, assetId, rt.evidence.isApprovedStimulus(assetId));
      if (!allowed.visible) {
        ctx.ui.notify(allowed.message, "error");
        return;
      }

      try {
        openExport(rt.paths.figuresDir, asset);
        ctx.ui.notify(`${figureClassLabel(asset)} · ${asset.locator ?? "—"}`, "info");
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error);
        ctx.ui.notify(notice("Não consegui abrir a figura.", technical(message)), "error");
      }
    },
  });
}

function handleApprove(
  rt: LearningOsRuntime,
  ctx: ExtensionCommandContext,
  assetId: string | undefined,
  note: string,
): void {
  if (!assetId) {
    ctx.ui.notify(USAGE, "error");
    return;
  }
  if (!sourceIsOpen(rt)) {
    ctx.ui.notify("fonte fechada — aprove a figura como estímulo com a fonte aberta", "error");
    return;
  }
  const asset = rt.evidence.getAsset(assetId);
  if (!asset) {
    ctx.ui.notify("figura não encontrada", "error");
    return;
  }
  if (asset.figureClass === "ai_generated_figure") {
    ctx.ui.notify("figura gerada por IA não vira estímulo da fonte", "error");
    return;
  }

  try {
    if (note === "") rt.evidence.approveStimulus(assetId);
    else rt.evidence.approveStimulus(assetId, note);
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    ctx.ui.notify(notice("Não consegui aprovar a figura.", technical(message)), "error");
    return;
  }
  ctx.ui.notify(`figura '${assetId}' aprovada como estímulo${note === "" ? "" : ` · ${note}`}`, "info");
}

function handleRevoke(rt: LearningOsRuntime, ctx: ExtensionCommandContext, assetId: string | undefined): void {
  if (!assetId) {
    ctx.ui.notify(USAGE, "error");
    return;
  }
  rt.evidence.revokeStimulus(assetId);
  forgetStimulusFigure(rt, assetId);
  ctx.ui.notify(`figura '${assetId}' não é mais estímulo`, "info");
}

/**
 * `figureVisible` decides; this function only gathers the snapshot, the current
 * question and its linked figures, plus the approved figure the current item
 * names. Outside a simulation the current question is null and the phase rule
 * stands, with the S-136 exception for that one approved figure.
 */
function figureAllowed(
  rt: LearningOsRuntime,
  assetId: string,
  approvedStimulus: boolean,
): { visible: boolean; message: string } {
  const snapshot = rt.session?.harness.snapshot();
  const current = currentQuestionId(rt);
  const currentStimulus = currentStimulusFigureId(rt);
  const questionFigureIds =
    current === null
      ? currentStimulus === null
        ? []
        : [currentStimulus]
      : rt.evidence.questionFigures(current).map((figure) => figure.assetId);
  const visible = figureVisible({
    phase: snapshot?.phase ?? "Target",
    mode: snapshot?.mode ?? "study",
    assetId,
    currentQuestionId: current,
    questionFigureIds,
    approvedStimulus,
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

/** Accepts quotes so a note with spaces stays one argument. */
function tokenize(args: string): string[] {
  return [...args.matchAll(/"([^"]*)"|'([^']*)'|(\S+)/g)].map((match) => match[1] ?? match[2] ?? match[3] ?? "");
}
