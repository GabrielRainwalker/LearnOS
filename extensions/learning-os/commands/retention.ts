/**
 * S-248 — `/retention decide` and `/retention tidy`.
 *
 * `decide <sourceId> <chapter> <itemId…>` records the learner's choice on the
 * chapter-end card: checked items become `confirmed`, the other proposed or
 * confirmed picks of the chapter become `declined`. `tidy <sourceId>` lists the
 * material's scheduled reading targets that have no confirmed pick and archives
 * them ("não revisar mais") only after a yes.
 */
import type { ExtensionContext } from "@earendil-works/pi-coding-agent";

import { Harness } from "../../../src/core/controller.ts";
import type { Target } from "../../../src/core/types.ts";
import { citationPage } from "../../../src/ingestion/reading-blocks.ts";
import { chapterTargetId } from "../../../src/ingestion/reading-items.ts";
import { READING_ID } from "../../../src/packs/reading/index.ts";
import { getPack } from "../../../src/packs/registry.ts";
import type { LearningOsRuntime } from "../runtime.ts";
import { COMMANDS } from "./names.ts";

type Context = ExtensionContext;

const DEFAULT_REASON = "Escolhida pelo aprendiz no fim do capítulo.";

function usageText(): string {
  return "Use retention decide <fonte> <capítulo> <pergunta…> ou retention tidy <fonte>.";
}

export function register(rt: LearningOsRuntime): void {
  const definition = {
    description: "Chapter retention: /retention decide <sourceId> <chapter> <itemId...> | /retention tidy <sourceId>",
    getArgumentCompletions(prefix: string) {
      const items = [
        { value: "decide", label: "decide", description: "Confirm the picks marked on the chapter-end card." },
        { value: "tidy", label: "tidy", description: "Reorganize old reviews without a confirmed pick." },
      ];
      const trimmed = prefix.trim();
      return trimmed === "" ? items : items.filter((item) => item.value.startsWith(trimmed));
    },
    handler: async (args: string, ctx: Context) => {
      const tokens = (args ?? "").trim().split(/\s+/u).filter(Boolean);
      const verb = tokens[0];
      if (verb === "decide") {
        decide(rt, ctx, tokens.slice(1));
        return;
      }
      if (verb === "tidy") {
        await tidy(rt, ctx, tokens.slice(1));
        return;
      }
      ctx.ui.notify(usageText(), "error");
    },
  };
  rt.pi.registerCommand(COMMANDS.retention, definition as Parameters<typeof rt.pi.registerCommand>[1]);
}

function decide(rt: LearningOsRuntime, ctx: ExtensionContext, tokens: readonly string[]): void {
  const sourceId = tokens[0] ?? "";
  const chapterOrd = Number(tokens[1]);
  if (sourceId === "" || !Number.isInteger(chapterOrd) || chapterOrd < 1) {
    ctx.ui.notify(usageText(), "error");
    return;
  }
  const kept = new Set(tokens.slice(2).filter((token) => token !== ""));
  const existing = rt.store.retentionPicks({ sourceId, chapterOrd });
  const byItem = new Map(existing.map((pick) => [pick.itemId, pick] as const));

  let confirmed = 0;
  let declined = 0;
  for (const itemId of kept) {
    const pick = byItem.get(itemId);
    if (pick !== undefined) {
      if (pick.status === "retired") continue;
      if (pick.status !== "confirmed") {
        rt.store.decideRetentionPick(sourceId, chapterOrd, itemId, "confirmed");
        confirmed += 1;
      }
      continue;
    }
    const item = rt.evidence.readingItem(itemId);
    if (item === null || item.sourceId !== sourceId || item.chapterOrd !== chapterOrd || item.status !== "active") {
      continue;
    }
    const pointer = pointerFor(rt, item, sourceId);
    const targetId = chapterTargetId(sourceId, chapterOrd, item.category);
    rt.store.recordRetentionPick({
      sourceId,
      chapterOrd,
      targetId,
      itemId,
      pointerPage: pointer.page,
      pointerLine: pointer.line,
      reason: DEFAULT_REASON,
      kind: "central",
      status: "proposed",
    });
    rt.store.decideRetentionPick(sourceId, chapterOrd, itemId, "confirmed");
    confirmed += 1;
  }

  for (const pick of existing) {
    if (kept.has(pick.itemId)) continue;
    if (pick.status === "proposed" || pick.status === "confirmed") {
      rt.store.decideRetentionPick(sourceId, chapterOrd, pick.itemId, "declined");
      declined += 1;
    }
  }

  scheduleConfirmedTargets(rt, sourceId, chapterOrd);
  ctx.ui.notify(`${confirmed} pergunta(s) guardada(s); ${declined} recusada(s).`, "info");
  rt.refreshUi(ctx);
}

/** A confirmed pick on a target whose non-retrieval slots are full schedules now. */
function scheduleConfirmedTargets(rt: LearningOsRuntime, sourceId: string, chapterOrd: number): void {
  const targetIds = new Set(
    rt.store.retentionPicks({ sourceId, chapterOrd, status: "confirmed" }).map((pick) => pick.targetId),
  );
  for (const targetId of targetIds) {
    const session = rt.store
      .listSessions()
      .map((summary) => rt.store.load(summary.sessionId))
      .find((state) => state !== null && state.target.targetId === targetId);
    if (session === null || session === undefined) continue;
    try {
      const pack = getPack(session.target.domainId);
      const harness = Harness.resume(pack, rt.store, session.sessionId);
      const entry = harness.scheduleIfFluent();
      if (rt.session !== null && rt.session.harness.snapshot().sessionId === session.sessionId) {
        rt.session = { harness, target: harness.snapshot().target };
      }
      void entry;
    } catch {
      // A session whose pack is unavailable cannot be scheduled from here.
    }
  }
}

function pointerFor(
  rt: LearningOsRuntime,
  item: { citations: readonly { blockId: string; quote: string }[] },
  sourceId: string,
): { page: number; line: string } {
  const citation = item.citations[0];
  if (citation === undefined) return { page: 0, line: "" };
  const block = rt.evidence.getBlock(sourceId, citation.blockId);
  let page = citationPage(citation.blockId) ?? 0;
  if (block !== null) {
    const locator = /^p\.?\s*(\d+)/iu.exec(block.locator.trim());
    if (locator?.[1] !== undefined) page = Number(locator[1]);
  }
  const text = block?.verbatim ?? citation.quote;
  const first =
    text
      .split(/\r?\n/u)
      .map((line) => line.trim())
      .find((line) => line !== "") ?? "";
  return { page, line: first.slice(0, 120) };
}

async function tidy(rt: LearningOsRuntime, ctx: ExtensionContext, tokens: readonly string[]): Promise<void> {
  const sourceId = tokens[0] ?? "";
  if (sourceId === "") {
    ctx.ui.notify(usageText(), "error");
    return;
  }
  const scheduled = rt.store
    .due(new Date("9999-12-31T23:59:59.999Z"))
    .filter((entry) => {
      if (entry.entry.archived) return false;
      if (entry.target.domainId !== READING_ID) return false;
      return sourceIdOf(entry.target) === sourceId;
    })
    .filter((entry) => rt.store.retentionPicks({ targetId: entry.target.targetId, status: "confirmed" }).length === 0);

  if (scheduled.length === 0) {
    ctx.ui.notify(`Nenhuma revisão agendada sem pergunta guardada em '${sourceId}'.`, "info");
    return;
  }
  const lines = scheduled.map((entry) => `• ${entry.target.statement} — não revisar mais`);
  lines.push("O tutor ainda pode propor perguntas antes de arquivar.");
  const confirmed = await ctx.ui.confirm("Arquivar estas revisões — não revisar mais?", lines.join("\n"));
  if (!confirmed) {
    ctx.ui.notify("Nada foi arquivado.", "info");
    return;
  }
  let archived = 0;
  for (const entry of scheduled) {
    if (archiveTargetSchedule(rt, entry.target.targetId)) archived += 1;
  }
  ctx.ui.notify(`${archived} revisão(ões) arquivada(s): não revisar mais.`, "info");
  rt.refreshUi(ctx);
}

function sourceIdOf(target: Target): string | null {
  const direct = target.publicParameters["sourceId"];
  if (typeof direct === "string" && direct.length > 0) return direct;
  const block = target.publicParameters["block"];
  if (typeof block === "object" && block !== null && !Array.isArray(block)) {
    const value = (block as Record<string, unknown>)["sourceId"];
    if (typeof value === "string" && value.length > 0) return value;
  }
  return target.sourceIds?.[0] ?? null;
}

function archiveTargetSchedule(rt: LearningOsRuntime, targetId: string): boolean {
  for (const summary of rt.store.listSessions()) {
    const state = rt.store.load(summary.sessionId);
    if (state === null || state.schedule === null || state.schedule.targetId !== targetId) continue;
    if (state.schedule.archived) return false;
    state.schedule = { ...state.schedule, archived: true };
    rt.store.save(state);
    return true;
  }
  return false;
}
