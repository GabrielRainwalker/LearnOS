/** `/study-resume`: reattach the exercise after a restart, from SQLite only. */
import { Harness } from "../../../src/core/controller.ts";
import type { Target } from "../../../src/core/types.ts";
import { READING_ID } from "../../../src/packs/reading/index.ts";
import { getPack } from "../../../src/packs/registry.ts";
import type { ReadingPlanRecord } from "../../../src/state/learner-store.ts";
import { notice, technical } from "../notice.ts";
import { type LearningOsRuntime, suspendIdleExercise } from "../runtime.ts";
import { COMMANDS } from "./names.ts";
import { startChapter } from "./study.ts";

interface BoundBlock {
  sourceId: string;
  chapterOrd: number;
  index: number;
  startPage: number;
  endPage: number;
  readOnly: boolean;
}

function boundBlockOf(target: Target): BoundBlock | null {
  const raw = target.publicParameters["block"];
  if (typeof raw !== "object" || raw === null || Array.isArray(raw)) return null;
  const record = raw as Record<string, unknown>;
  const { sourceId, chapterOrd, index, startPage, endPage, readOnly } = record;
  if (typeof sourceId !== "string" || sourceId.trim() === "") return null;
  if (typeof chapterOrd !== "number" || !Number.isInteger(chapterOrd) || chapterOrd < 1) return null;
  if (typeof index !== "number" || !Number.isInteger(index) || index < 0) return null;
  if (typeof startPage !== "number" || !Number.isInteger(startPage) || startPage < 1) return null;
  if (typeof endPage !== "number" || !Number.isInteger(endPage) || endPage < startPage) return null;
  if (typeof readOnly !== "boolean") return null;
  return { sourceId, chapterOrd, index, startPage, endPage, readOnly };
}

function chapterOfTarget(target: Target): { sourceId: string; chapterOrd: number } | null {
  const sourceId = target.publicParameters["sourceId"];
  const chapterOrd = target.publicParameters["chapterOrd"];
  if (typeof sourceId !== "string" || sourceId.trim() === "") return null;
  if (typeof chapterOrd !== "number" || !Number.isInteger(chapterOrd) || chapterOrd < 1) return null;
  return { sourceId, chapterOrd };
}

function blockMatchesPlan(target: Target, plan: ReadingPlanRecord | null): boolean {
  if (plan === null) return false;
  const block = boundBlockOf(target);
  if (block === null) return false;
  const chapter = chapterOfTarget(target);
  if (chapter === null) return false;
  if (block.sourceId !== chapter.sourceId || block.chapterOrd !== chapter.chapterOrd) return false;
  const planned = plan.blocks[block.index];
  if (planned === undefined) return false;
  return (
    planned.startPage === block.startPage && planned.endPage === block.endPage && planned.readOnly === block.readOnly
  );
}

export function register(rt: LearningOsRuntime): void {
  rt.pi.registerCommand(COMMANDS.resume, {
    description: "Retomar um exercício após reinício.",
    handler: async (args, ctx) => {
      suspendIdleExercise(rt, ctx);
      const requested = (args ?? "").trim();
      const sessionId = requested || rt.store.listExercises(1)[0]?.sessionId;
      if (!sessionId) {
        ctx.ui.notify("Nenhum exercício para retomar.", "info");
        return;
      }
      const stored = rt.store.load(sessionId);
      if (!stored) {
        ctx.ui.notify(notice("Não encontrei essa sessão.", technical(`sessão: ${sessionId}`)), "error");
        return;
      }
      try {
        // S-272: a reading session from before S-244 has no block (or a block
        // that no longer matches the chapter's active plan). It is superseded,
        // not resumed, and the chapter's current block is bound instead.
        const chapter = stored.target.domainId === READING_ID ? chapterOfTarget(stored.target) : null;
        if (chapter !== null) {
          const plan = rt.store.activeReadingPlan(chapter.sourceId, chapter.chapterOrd);
          if (!blockMatchesPlan(stored.target, plan)) {
            rt.session = null;
            try {
              startChapter(rt, ctx, chapter.sourceId, chapter.chapterOrd, null);
            } catch (error) {
              // A failed tutor kickoff never undoes a block already bound.
              if (rt.session === null) throw error;
            }
            if (rt.session !== null) {
              ctx.ui.notify("Retomando pelo bloco atual deste capítulo.", "info");
              return;
            }
            // Without catalog targets or chapters no block can be bound; the
            // stored session stays resumable instead of disappearing.
          }
        }
        const harness = Harness.resume(getPack(stored.target.domainId), rt.store, sessionId);
        rt.session = { harness, target: stored.target };
        rt.refreshUi(ctx);
        ctx.ui.notify(`Exercício ${stored.target.targetId} retomado (fase ${harness.phase}).`, "info");
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error);
        ctx.ui.notify(notice("Não consegui retomar o exercício.", technical(message)), "error");
      }
    },
  });
}
