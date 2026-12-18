/** `study_status`: read-only view of the structured state. */
import type { AgentToolResult } from "@earendil-works/pi-coding-agent";
import type { TSchema } from "typebox";

import { publicVerification } from "../../../src/core/leaks.ts";
import { allowedActions, objectiveMet } from "../../../src/core/policy.ts";
import { recurring } from "../../../src/core/recurrence.ts";
import type { CurrentItem, Target } from "../../../src/core/types.ts";
import { assignItems, autoPlan, type PlanItem, type ReadingPlan } from "../../../src/ingestion/reading-blocks.ts";
import { normalizeReadingKey } from "../../../src/ingestion/reading-items.ts";
import { READING_ID } from "../../../src/packs/reading/index.ts";
import type { ReadingItem } from "../../../src/state/evidence-store.ts";
import type { ReadingPlanBlock, ReadingPlanOrigin } from "../../../src/state/learner-store.ts";
import { syncGaps } from "../gaps-sync.ts";
import type { LearningOsRuntime } from "../runtime.ts";

/** Plain JSON Schema so deterministic runtime tests load this module without typebox. */
const STUDY_STATUS_PARAMETERS = {
  type: "object",
  properties: {},
  additionalProperties: false,
} as unknown as TSchema;

/** The learner-facing item view: only what the pack already made public (invariant 4). */
function currentItemView(item: CurrentItem): {
  itemId: string;
  kind: string;
  publicParameters: Record<string, unknown>;
} {
  return { itemId: item.itemId, kind: item.kind, publicParameters: { ...item.publicParameters } };
}

/** One source named by the target; an unknown id stays listed as missing (S-67). */
interface SourceView {
  sourceId: string;
  title?: string;
  edition?: string;
  missing?: true;
}

function sourcesView(rt: LearningOsRuntime, sourceIds: readonly string[] | undefined): SourceView[] {
  if (sourceIds === undefined) return [];
  return sourceIds.map((sourceId) => {
    const source = rt.evidence.getSource(sourceId);
    if (!source) return { sourceId, missing: true };
    return {
      sourceId,
      ...(source.title === undefined ? {} : { title: source.title }),
      ...(source.edition === undefined ? {} : { edition: source.edition }),
    };
  });
}

interface ItemAttempts {
  attempted: number;
  correct: number;
  wrong: number;
}

function attemptsByItem(rt: LearningOsRuntime): Map<string, ItemAttempts> {
  const byItem = new Map<string, ItemAttempts>();
  for (const summary of rt.store.listSessions()) {
    const state = rt.store.load(summary.sessionId);
    if (state === null) continue;
    for (const attempt of state.attempts) {
      const entry = byItem.get(attempt.itemId) ?? { attempted: 0, correct: 0, wrong: 0 };
      entry.attempted += 1;
      if (attempt.verification?.ok === true) entry.correct += 1;
      else entry.wrong += 1;
      byItem.set(attempt.itemId, entry);
    }
  }
  return byItem;
}

function toPlanItem(item: Pick<ReadingItem, "itemId" | "category" | "citations">): PlanItem {
  return {
    itemId: item.itemId,
    category: item.category,
    citations: item.citations.map((citation) => ({ blockId: citation.blockId })),
  };
}

function keySignature(item: ReadingItem | undefined): string | null {
  if (item === undefined) return null;
  try {
    return normalizeReadingKey({ kind: item.key.kind, answer: item.key.answer });
  } catch {
    return `${item.key.kind}:${String(item.key.answer)}`;
  }
}

function blockDone(
  itemIds: readonly string[],
  attempts: ReadonlyMap<string, ItemAttempts>,
  itemsById: ReadonlyMap<string, ReadingItem>,
): boolean {
  if (itemIds.length === 0) return false;
  const attempted = itemIds.filter((itemId) => (attempts.get(itemId)?.attempted ?? 0) > 0);
  if (attempted.length === 0) return false;
  if (attempted.length === itemIds.length) return true;
  const attemptedKeys = new Set(
    attempted.map((itemId) => keySignature(itemsById.get(itemId))).filter((key): key is string => key !== null),
  );
  return itemIds.every((itemId) => {
    if (attempted.includes(itemId)) return true;
    const key = keySignature(itemsById.get(itemId));
    return key !== null && attemptedKeys.has(key);
  });
}

interface ReadingBlockView {
  index: number;
  startPage: number;
  endPage: number;
  title: string | null;
  readOnly: boolean;
  state: "done" | "current" | "next";
  correct: number;
  wrong: number;
}

interface FinishedBlockCounts {
  chapterOrd: number;
  blockIndex: number;
  correct: number;
  wrong: number;
}

interface ChapterPlanView {
  chapterOrd: number;
  origin: ReadingPlanOrigin;
  reason: string | null;
  blocks: ReadingBlockView[];
  finished: FinishedBlockCounts[];
}

interface ReadingPlanView {
  sourceId: string;
  chapterOrd: number;
  origin: ReadingPlanOrigin;
  reason: string | null;
  blocks: ReadingBlockView[];
  finished: FinishedBlockCounts[];
  previous: {
    chapterOrd: number;
    origin: ReadingPlanOrigin;
    reason: string | null;
    blocks: ReadingBlockView[];
  } | null;
}

function chapterPlanView(
  rt: LearningOsRuntime,
  sourceId: string,
  chapterOrd: number,
  boundIndex: number | null,
  attempts: ReadonlyMap<string, ItemAttempts>,
): ChapterPlanView | null {
  const chapter = rt.evidence.chapters(sourceId).find((candidate) => candidate.ord === chapterOrd);
  if (chapter === undefined) return null;
  const items = rt.evidence.readingItems({ sourceId, chapterOrd, status: "active" });
  const planItems = items.map(toPlanItem);
  const active = rt.store.activeReadingPlan(sourceId, chapterOrd);
  const firstLines = rt.evidence.chapterBlockFirstLines(sourceId, chapterOrd);
  const automatic = autoPlan(chapter, planItems, firstLines);
  const origin: ReadingPlanOrigin = active?.origin ?? "auto";
  const reason: string | null = active?.reason ?? null;
  const blocks: readonly ReadingPlanBlock[] = active?.blocks ?? automatic.blocks;
  const readThroughPage = active?.readThroughPage ?? 0;

  const plan: ReadingPlan = { blocks: blocks.map((block) => ({ ...block })) };
  const assigned = assignItems(plan, planItems).blocks;
  const itemsById = new Map(items.map((item) => [item.itemId, item] as const));
  const done = assigned.map((block) =>
    block.readOnly ? block.endPage <= readThroughPage : blockDone(block.itemIds, attempts, itemsById),
  );
  const currentIndex =
    boundIndex !== null && boundIndex >= 0 && boundIndex < assigned.length
      ? boundIndex
      : done.findIndex((entry) => !entry);

  const views: ReadingBlockView[] = assigned.map((block, index) => {
    let correct = 0;
    let wrong = 0;
    for (const itemId of block.itemIds) {
      const entry = attempts.get(itemId);
      if (entry === undefined) continue;
      correct += entry.correct;
      wrong += entry.wrong;
    }
    const state: ReadingBlockView["state"] =
      done[index] === true ? "done" : index === currentIndex ? "current" : "next";
    return {
      index,
      startPage: block.startPage,
      endPage: block.endPage,
      title: block.title,
      readOnly: block.readOnly,
      state,
      correct,
      wrong,
    };
  });

  const finished: FinishedBlockCounts[] = views
    .filter((_block, index) => done[index] === true)
    .map((block) => ({
      chapterOrd,
      blockIndex: block.index,
      correct: block.correct,
      wrong: block.wrong,
    }));

  return { chapterOrd, origin, reason, blocks: views, finished };
}

function boundReadingChapter(target: Target): {
  sourceId: string;
  chapterOrd: number;
  boundIndex: number | null;
} | null {
  if (target.domainId !== READING_ID) return null;
  const parameters = target.publicParameters;
  const rawSource = parameters["sourceId"];
  const rawOrd = parameters["chapterOrd"];
  let sourceId = typeof rawSource === "string" ? rawSource : null;
  let chapterOrd = typeof rawOrd === "number" && Number.isInteger(rawOrd) && rawOrd >= 1 ? rawOrd : null;
  let boundIndex: number | null = null;
  const block = parameters["block"];
  if (typeof block === "object" && block !== null && !Array.isArray(block)) {
    const record = block as Record<string, unknown>;
    if (sourceId === null && typeof record["sourceId"] === "string") sourceId = record["sourceId"];
    if (
      chapterOrd === null &&
      typeof record["chapterOrd"] === "number" &&
      Number.isInteger(record["chapterOrd"]) &&
      record["chapterOrd"] >= 1
    ) {
      chapterOrd = record["chapterOrd"];
    }
    const index = record["index"];
    if (typeof index === "number" && Number.isInteger(index) && index >= 0) boundIndex = index;
  }
  if (sourceId === null || chapterOrd === null) return null;
  return { sourceId, chapterOrd, boundIndex };
}

function readingPlanView(rt: LearningOsRuntime, target: Target): ReadingPlanView | null {
  const bound = boundReadingChapter(target);
  if (bound === null) return null;
  const attempts = attemptsByItem(rt);
  const current = chapterPlanView(rt, bound.sourceId, bound.chapterOrd, bound.boundIndex, attempts);
  if (current === null) return null;
  const previousOrd = bound.chapterOrd > 1 ? bound.chapterOrd - 1 : null;
  const previous = previousOrd === null ? null : chapterPlanView(rt, bound.sourceId, previousOrd, null, attempts);
  return {
    sourceId: bound.sourceId,
    chapterOrd: bound.chapterOrd,
    origin: current.origin,
    reason: current.reason,
    blocks: current.blocks,
    finished: [...current.finished, ...(previous?.finished ?? [])],
    previous:
      previous === null
        ? null
        : {
            chapterOrd: previous.chapterOrd,
            origin: previous.origin,
            reason: previous.reason,
            blocks: previous.blocks,
          },
  };
}

export function register(rt: LearningOsRuntime): void {
  rt.pi.registerTool({
    name: "study_status",
    label: "Study status",
    description: "Read the structured learner state (phase, visibility, hint, slots, last verification). Read-only.",
    parameters: STUDY_STATUS_PARAMETERS,
    async execute(): Promise<AgentToolResult<Record<string, unknown>>> {
      if (!rt.session) return { content: [{ type: "text", text: "no active target" }], details: {} };
      const s = rt.session.harness.snapshot();
      const last = s.attempts.at(-1);
      // Hypotheses, not labels (S-70): only the top three that touch the
      // current target's skills. Nothing is blocked from here.
      const skills = new Set(s.target.skills ?? []);
      const recurringView = recurring(rt.store.closedAttemptsForRecurrence())
        .filter((entry) => skills.has(entry.skill))
        .slice(0, 3);
      // Open gaps on the current target's own skills (S-72). A gap in another
      // target only enters the view through `/map` or the refusal of /study.
      const gaps = syncGaps(rt).filter((gap) => skills.has(gap.skill));
      const approved = rt.evidence.latestApproved(s.target.targetId);
      const view = {
        target: s.target.statement,
        sources: sourcesView(rt, s.target.sourceIds),
        // The latest approved synthesis, if any: the tutor reads its statements
        // with `synthesis_read` while the source is visible (S-90). A draft is
        // never named here.
        synthesis: approved === null ? null : { synthesisId: approved.synthesisId, version: approved.version },
        currentItem: currentItemView(s.currentItem),
        retention: s.target.retention,
        phase: s.phase,
        sourceVisibility: s.sourceVisibility,
        hintLevel: s.hintLevel,
        allowedActions: allowedActions(s.phase),
        slotsFilled: s.slots.map((x) => x.slot),
        slotsRequired: s.target.requiredSlots,
        objectiveMet: objectiveMet(s.target, s.slots),
        lastAttempt: last
          ? {
              verification: last.verification ? publicVerification(last.verification) : undefined,
              hintLevel: last.hintLevel,
              diagnosis: last.diagnosis ?? null,
            }
          : null,
        lastDiagnosis: s.lastDiagnosis,
        // Recurring diagnoses on the current target's skills, as hypotheses
        // with their supporting attempts (S-70).
        recurring: recurringView,
        // Confirmed gaps on the current target's own skills (S-72), with the
        // attempts that support each one.
        gaps,
        // Pending and decided contests: the tutor may read the justification and
        // propose a rationale, but the decision is recorded by the host.
        contests: rt.store.listContests(s.sessionId),
        // S-246: the active reading plan of the bound chapter with block states
        // and the correct/wrong counts of finished blocks here and in the
        // previous chapter. Numbers only: no prompts, keys or source text.
        readingPlan: readingPlanView(rt, s.target),
      };
      return { content: [{ type: "text", text: JSON.stringify(view, null, 2) }], details: view };
    },
  });
}
