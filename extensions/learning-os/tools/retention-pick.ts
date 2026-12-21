/**
 * S-248 — `retention_pick`: the tutor chooses up to three questions of a
 * chapter to keep for later retrieval (ADR-023). The harness refuses an item
 * from another chapter, a retired item, more than three picks (four only with
 * a recurring-pattern repair) and a load that would exceed a third of a day's
 * routine minutes. Accepted picks are stored as `proposed` with the pointer
 * filled from the item's first citation.
 */
import type { AgentToolResult } from "@earendil-works/pi-coding-agent";
import type { TSchema } from "typebox";

import { recurring } from "../../../src/core/recurrence.ts";
import { slotsOn } from "../../../src/core/routine.ts";
import { nextDueAt } from "../../../src/core/schedule.ts";
import { DUE_RETRIEVAL_MINUTES, slotsMinutes } from "../../../src/core/today.ts";
import type { Target } from "../../../src/core/types.ts";
import { dayKey } from "../../../src/core/usage.ts";
import { autoPlan, citationPage, type PlanItem } from "../../../src/ingestion/reading-blocks.ts";
import { chapterTargetId, type ReadingCategory } from "../../../src/ingestion/reading-items.ts";
import { loadCatalogSet } from "../../../src/packs/catalog.ts";
import { READING_ID } from "../../../src/packs/reading/index.ts";
import type { RetentionPickKind } from "../../../src/state/learner-store.ts";
import type { LearningOsRuntime } from "../runtime.ts";

/** Plain JSON Schema on purpose: the runtime tests load this module without typebox. */
const RETENTION_PICK_PARAMETERS = {
  type: "object",
  properties: {
    picks: {
      type: "array",
      description: "Questions to keep, at most 3 per chapter (4 only with one repair pick).",
      items: {
        type: "object",
        properties: {
          itemId: { type: "string" },
          reason: { type: "string", description: "One sentence in pt-BR." },
          kind: { type: "string", enum: ["central", "prerequisite", "repair"] },
        },
        required: ["itemId", "reason", "kind"],
        additionalProperties: false,
      },
    },
  },
  required: ["picks"],
  additionalProperties: false,
} as unknown as TSchema;

export interface RetentionPickToolDetails {
  accepted: boolean;
  refusal?: string[];
  picks?: Array<{
    sourceId: string;
    chapterOrd: number;
    targetId: string;
    itemId: string;
    pointerPage: number;
    pointerLine: string;
    reason: string;
    kind: RetentionPickKind;
    status: string;
  }>;
}

interface PickInput {
  itemId: string;
  reason: string;
  kind: RetentionPickKind;
}

const KINDS: readonly RetentionPickKind[] = ["central", "prerequisite", "repair"];

function rejected(reason: string): AgentToolResult<RetentionPickToolDetails> {
  return {
    content: [{ type: "text", text: `REJECTED: ${reason}` }],
    details: { accepted: false, refusal: [reason] },
  };
}

function chapterOf(target: Target): { sourceId: string; chapterOrd: number; blockIndex: number | null } | null {
  if (target.domainId !== READING_ID) return null;
  const params = target.publicParameters;
  let sourceId = typeof params["sourceId"] === "string" ? params["sourceId"] : null;
  const rawOrd = params["chapterOrd"];
  let chapterOrd = typeof rawOrd === "number" && Number.isInteger(rawOrd) && rawOrd >= 1 ? rawOrd : null;
  let blockIndex: number | null = null;
  const block = params["block"];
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
    if (typeof index === "number" && Number.isInteger(index) && index >= 0) blockIndex = index;
  }
  if (sourceId === null || chapterOrd === null) return null;
  return { sourceId, chapterOrd, blockIndex };
}

function planBlockCount(rt: LearningOsRuntime, sourceId: string, chapterOrd: number): number {
  const active = rt.store.activeReadingPlan(sourceId, chapterOrd);
  if (active !== null) return active.blocks.length;
  const chapter = rt.evidence.chapters(sourceId).find((candidate) => candidate.ord === chapterOrd);
  if (chapter === undefined) return 0;
  const items: PlanItem[] = rt.evidence.readingItems({ sourceId, chapterOrd, status: "active" }).map((item) => ({
    itemId: item.itemId,
    category: item.category,
    citations: item.citations.map((citation) => ({ blockId: citation.blockId })),
  }));
  return autoPlan(chapter, items, rt.evidence.chapterBlockFirstLines(sourceId, chapterOrd)).blocks.length;
}

/** Allowed only at the chapter's closing step or right after it. */
function atClosingStep(rt: LearningOsRuntime, target: Target): boolean {
  const chapter = chapterOf(target);
  if (chapter === null || chapter.blockIndex === null) return false;
  return chapter.blockIndex >= planBlockCount(rt, chapter.sourceId, chapter.chapterOrd);
}

function parsePicks(raw: unknown): PickInput[] | string {
  if (!Array.isArray(raw) || raw.length === 0) return "picks must be a non-empty array";
  const picks: PickInput[] = [];
  const seen = new Set<string>();
  for (const entry of raw) {
    if (typeof entry !== "object" || entry === null || Array.isArray(entry)) return "each pick must be an object";
    const record = entry as Record<string, unknown>;
    const itemId = typeof record["itemId"] === "string" ? record["itemId"].trim() : "";
    const reason = typeof record["reason"] === "string" ? record["reason"].trim() : "";
    const kind = record["kind"];
    if (itemId === "" || reason === "") return "each pick needs itemId and reason";
    if (typeof kind !== "string" || !(KINDS as readonly string[]).includes(kind)) {
      return "pick kind must be central, prerequisite or repair";
    }
    if (seen.has(itemId)) return `item '${itemId}' is repeated in the same proposal`;
    seen.add(itemId);
    picks.push({ itemId, reason, kind: kind as RetentionPickKind });
  }
  return picks;
}

function chapterHasRecurringPattern(
  rt: LearningOsRuntime,
  target: Target,
  sourceId: string,
  chapterOrd: number,
): boolean {
  const attempts = rt.store.closedAttemptsForRecurrence();
  const chapterTargetIds = new Set<string>([target.targetId]);
  const catalogPath = rt.paths.catalogDir;
  try {
    for (const candidate of loadCatalogSet(catalogPath).targets) {
      if (candidate.domainId !== READING_ID) continue;
      const params = candidate.publicParameters;
      if (params["sourceId"] === sourceId && params["chapterOrd"] === chapterOrd) {
        chapterTargetIds.add(candidate.targetId);
      }
    }
  } catch {
    // A missing catalog leaves the bound target's own attempts as evidence.
  }
  const chapterSkills = new Set<string>(target.skills ?? []);
  for (const attempt of attempts) {
    if (chapterTargetIds.has(attempt.targetId)) {
      for (const skill of attempt.skills) chapterSkills.add(skill);
    }
  }
  const patterns = recurring(attempts);
  const attemptIds = new Set(
    attempts.filter((attempt) => chapterTargetIds.has(attempt.targetId)).map((a) => a.attemptId),
  );
  return patterns.some(
    (pattern) => chapterSkills.has(pattern.skill) || pattern.attempts.some((attemptId) => attemptIds.has(attemptId)),
  );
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

function itemTargetId(sourceId: string, chapterOrd: number, category: ReadingCategory): string {
  return chapterTargetId(sourceId, chapterOrd, category);
}

function overloadRefusal(
  rt: LearningOsRuntime,
  sourceId: string,
  chapterOrd: number,
  newTargetIds: readonly string[],
  existingPickTargetIds: readonly string[],
): string | null {
  const routine = rt.store.getRoutine();
  if (routine === null) return null;
  const exceptions = rt.store.routineExceptions();
  const now = new Date();
  const nextDate = dayKey(nextDueAt(0, now).toISOString(), routine.timeZone);
  const scheduled = rt.store.due(new Date("9999-12-31T23:59:59.999Z"));
  const scheduledTargets = new Set(scheduled.map((entry) => entry.target.targetId));
  const byDay = new Map<string, number>();
  for (const entry of scheduled) {
    const date = dayKey(entry.entry.dueAt, routine.timeZone);
    byDay.set(date, (byDay.get(date) ?? 0) + 1);
  }
  const pendingTargets = new Set<string>(
    [...existingPickTargetIds, ...newTargetIds].filter((targetId) => !scheduledTargets.has(targetId)),
  );
  if (pendingTargets.size > 0) {
    byDay.set(nextDate, (byDay.get(nextDate) ?? 0) + pendingTargets.size);
  }
  for (const [date, reviews] of byDay) {
    let slots: ReturnType<typeof slotsOn>;
    try {
      slots = slotsOn(routine, exceptions, date);
    } catch {
      continue;
    }
    const minutes = slotsMinutes(slots);
    const load = reviews * DUE_RETRIEVAL_MINUTES;
    if (load > minutes / 3) {
      return (
        `as revisões de ${date} passariam de um terço da rotina daquele dia ` +
        `(${load} min de ${minutes} min); proponha menos perguntas`
      );
    }
  }
  void sourceId;
  void chapterOrd;
  return null;
}

export function register(rt: LearningOsRuntime): void {
  rt.pi.registerTool({
    name: "retention_pick",
    label: "Retention pick",
    description:
      "Propose up to three questions of the bound chapter to keep for later retrieval. " +
      "Allowed only at the chapter's closing step or right after it; the harness refuses " +
      "another chapter's item, a retired item, more than three picks (four only with a " +
      "recurring-pattern repair) and a daily review overload.",
    promptSnippet:
      "retention_pick: choose 1–3 questions to keep at the chapter's closing step; each with a reason and kind.",
    parameters: RETENTION_PICK_PARAMETERS,
    async execute(_id, raw): Promise<AgentToolResult<RetentionPickToolDetails>> {
      if (!rt.session) return rejected("no active target");
      const target = rt.session.harness.snapshot().target;
      const chapter = chapterOf(target);
      if (chapter === null) return rejected("the bound target is not a reading target");
      if (!atClosingStep(rt, target)) {
        return rejected("retention_pick is allowed only at the chapter's closing step or right after it");
      }
      const params = raw as { picks?: unknown };
      const parsed = parsePicks(params.picks);
      if (typeof parsed === "string") return rejected(parsed);

      for (const pick of parsed) {
        const item = rt.evidence.readingItem(pick.itemId);
        if (item === null || item.sourceId !== chapter.sourceId || item.chapterOrd !== chapter.chapterOrd) {
          return rejected(
            `item '${pick.itemId}' does not belong to chapter ${chapter.chapterOrd} of '${chapter.sourceId}'`,
          );
        }
        if (item.status === "retired") return rejected(`item '${pick.itemId}' is retired`);
      }

      const existing = rt.store
        .retentionPicks({ sourceId: chapter.sourceId, chapterOrd: chapter.chapterOrd })
        .filter((pick) => pick.status === "proposed" || pick.status === "confirmed");
      const combined = new Map<string, { itemId: string; kind: RetentionPickKind }>();
      for (const pick of existing) combined.set(pick.itemId, { itemId: pick.itemId, kind: pick.kind });
      for (const pick of parsed) combined.set(pick.itemId, { itemId: pick.itemId, kind: pick.kind });
      const total = combined.size;
      if (total > 4) {
        return rejected(`at most 3 picks per chapter (4 only with a repair); got ${total}`);
      }
      if (total === 4) {
        const hasRepair = [...combined.values()].some((pick) => pick.kind === "repair");
        if (!hasRepair) return rejected("at most 3 picks per chapter; four only with one repair pick");
        if (!chapterHasRecurringPattern(rt, target, chapter.sourceId, chapter.chapterOrd)) {
          return rejected("four picks need a repair of a recurring pattern on this chapter");
        }
      }

      const newTargetIds = parsed.map((pick) => {
        const item = rt.evidence.readingItem(pick.itemId);
        return item === null ? target.targetId : itemTargetId(chapter.sourceId, chapter.chapterOrd, item.category);
      });
      const existingPickTargetIds = existing.map((pick) => pick.targetId);
      const overload = overloadRefusal(rt, chapter.sourceId, chapter.chapterOrd, newTargetIds, existingPickTargetIds);
      if (overload !== null) return rejected(overload);

      const stored: RetentionPickToolDetails["picks"] = [];
      for (const pick of parsed) {
        const item = rt.evidence.readingItem(pick.itemId);
        if (item === null) return rejected(`item '${pick.itemId}' was not found`);
        const pointer = pointerFor(rt, item, chapter.sourceId);
        const targetId = itemTargetId(chapter.sourceId, chapter.chapterOrd, item.category);
        const saved = rt.store.recordRetentionPick({
          sourceId: chapter.sourceId,
          chapterOrd: chapter.chapterOrd,
          targetId,
          itemId: pick.itemId,
          pointerPage: pointer.page,
          pointerLine: pointer.line,
          reason: pick.reason,
          kind: pick.kind,
          status: "proposed",
        });
        stored.push({
          sourceId: saved.sourceId,
          chapterOrd: saved.chapterOrd,
          targetId: saved.targetId,
          itemId: saved.itemId,
          pointerPage: saved.pointerPage,
          pointerLine: saved.pointerLine,
          reason: saved.reason,
          kind: saved.kind,
          status: saved.status,
        });
      }

      return {
        content: [
          {
            type: "text",
            text: `ACCEPTED: ${stored.length} pick(s) proposed for chapter ${chapter.chapterOrd}; the learner decides.`,
          },
        ],
        details: { accepted: true, picks: stored },
      };
    },
  });
}
