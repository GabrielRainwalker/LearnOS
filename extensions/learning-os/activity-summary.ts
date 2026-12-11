/**
 * S-145 — the end-of-activity summary.
 *
 * Pure, read-only projection over the exercise the harness already persisted.
 * It never fills a slot, creates a schedule entry or consults a key: it reports
 * what is already in the LearnerStore so the Estudar area can close the session
 * on purpose. The chapter title, the cited page of a failed item and the next
 * target are not part of `ExerciseState`; the caller supplies them through
 * `ActivityLookup` when it can read the evidence store or the catalog.
 */
import type { LearnerStore } from "../../src/core/controller.ts";
import type { Attempt, ScheduleEntry, SlotKind, Target } from "../../src/core/types.ts";
import type { SqliteEvidenceStore } from "../../src/state/evidence-store.ts";

export interface ActivitySummary {
  targetId: string;
  chapter: { ord: number; title: string } | null;
  category: string | null;
  correctClosed: number;
  attemptsClosed: number;
  /** Only the slots whose fill event belongs to this session. */
  slotsFilledNow: string[];
  /** ISO, from the schedule; null for non-fluent targets and archived entries. */
  nextReview: string | null;
  /** Failed items of this session that were not answered correctly later. */
  errors: { itemId: string; page: number | null }[];
  next: { targetId: string; label: string } | null;
}

/**
 * The lookups the LearnerStore does not own. Every field is optional: a plain
 * store still yields the score, the slots and the schedule, while a caller with
 * the evidence store can add the chapter title and the cited pages. None of
 * these functions may write.
 */
export interface ActivityLookup {
  chapter?(sourceId: string, ord: number): { ord: number; title: string } | null;
  citedPage?(itemId: string): number | null;
  next?(targetId: string): { targetId: string; label: string } | null;
}

/** What `activityLookupFromEvidence` needs; the SQLite store satisfies it. */
export type ActivityEvidence = Pick<SqliteEvidenceStore, "chapters" | "readingItem" | "getBlock">;

/**
 * Reads the parts of the summary that live in the evidence store: the chapter
 * title and the page of the first citation of a reading item. The key is never
 * read — `readingItem` is used only for its source, citations and item id.
 */
export function activityLookupFromEvidence(evidence: ActivityEvidence): ActivityLookup {
  return {
    chapter(sourceId, ord) {
      const chapter = evidence.chapters(sourceId).find((candidate) => candidate.ord === ord);
      return chapter === undefined ? null : { ord: chapter.ord, title: chapter.title };
    },
    citedPage(itemId) {
      const item = evidence.readingItem(itemId);
      if (item === null) return null;
      for (const citation of item.citations) {
        const block = evidence.getBlock(item.sourceId, citation.blockId);
        if (block === null) continue;
        const page = pageFromLocator(block.locator);
        if (page !== null) return page;
      }
      return null;
    },
  };
}

/** The page a locator names: `p. 61`, `página 61`, `pag. 61`, `page 61`. */
export function pageFromLocator(locator: string): number | null {
  const match = /\b(?:p(?:[áa]g(?:ina)?)?\.?|page)\s*(\d+)\b/i.exec(locator);
  if (match?.[1] === undefined) return null;
  const page = Number(match[1]);
  return Number.isSafeInteger(page) && page >= 1 ? page : null;
}

/**
 * The summary of one target's attempt cycle, with no evidence lookups: the
 * chapter title and the cited pages stay null. This is the stable signature the
 * rest of the system calls; a caller that also has the evidence store uses
 * `buildActivitySummaryWithLookup`.
 */
export function buildActivitySummary(store: LearnerStore, targetId: string, sessionId: string): ActivitySummary {
  return buildActivitySummaryWithLookup(store, targetId, sessionId, {});
}

/**
 * The same summary with the optional, read-only lookups the LearnerStore cannot
 * answer. `sessionId` is the exercise that just ended; the history of other
 * sessions is never mixed into the score or the slots, because the screen
 * reports what this session gained.
 */
export function buildActivitySummaryWithLookup(
  store: LearnerStore,
  targetId: string,
  sessionId: string,
  lookup: ActivityLookup,
): ActivitySummary {
  const state = store.load(sessionId);
  if (state === null) {
    return {
      targetId,
      chapter: null,
      category: null,
      correctClosed: 0,
      attemptsClosed: 0,
      slotsFilledNow: [],
      nextReview: null,
      errors: [],
      next: null,
    };
  }

  const target = state.target;
  const closed = state.attempts.filter(isClosedAttempt);
  const slotsFilledNow = uniqueSlots(state.slots.map((slot) => slot.slot));
  const sourceId = target.publicParameters["sourceId"];
  const chapterOrd = positiveInteger(target.publicParameters["chapterOrd"]);
  const category = target.publicParameters["category"];

  return {
    targetId,
    chapter:
      typeof sourceId === "string" && chapterOrd !== null ? (lookup.chapter?.(sourceId, chapterOrd) ?? null) : null,
    category: typeof category === "string" ? category : null,
    correctClosed: closed.filter((attempt) => attempt.verification?.ok === true).length,
    attemptsClosed: closed.length,
    slotsFilledNow,
    nextReview: nextReviewOf(target, state.schedule),
    errors: errorsOf(closed, lookup),
    next: lookup.next?.(targetId) ?? null,
  };
}

function isClosedAttempt(attempt: Attempt): boolean {
  return attempt.sourceVisibility === "hidden";
}

function uniqueSlots(slots: readonly SlotKind[]): string[] {
  return [...new Set(slots)];
}

function nextReviewOf(target: Target, schedule: ScheduleEntry | null): string | null {
  if (target.retention !== "fluente" || schedule === null || schedule.archived) return null;
  return schedule.dueAt;
}

/**
 * The failed items of the session, in the order they failed, dropping an item
 * that a later attempt answered correctly. The page comes from the item's
 * citation; an item without one carries `null` and never a guess.
 */
function errorsOf(closed: readonly Attempt[], lookup: ActivityLookup): ActivitySummary["errors"] {
  const failed = new Map<string, string>();
  const passed = new Set<string>();

  for (const attempt of closed) {
    if (attempt.verification?.ok === true) {
      passed.add(attempt.itemId);
      continue;
    }
    if (attempt.verification?.ok === false) failed.set(attempt.itemId, attempt.itemId);
  }

  return [...failed.values()]
    .filter((itemId) => !passed.has(itemId))
    .map((itemId) => ({ itemId, page: lookup.citedPage?.(itemId) ?? null }));
}

function positiveInteger(value: unknown): number | null {
  return typeof value === "number" && Number.isSafeInteger(value) && value >= 1 ? value : null;
}
