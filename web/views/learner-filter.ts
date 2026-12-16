/**
 * S-221 — the learner lists' filter, pure and shared by the area views.
 *
 * The demo fixtures the design boards used are hidden from the learner's lists
 * unless they are being studied; front/back matter chapter targets (S-198) are
 * not subjects; and a discipline backed by a source is named by the source's
 * title, never by its id.
 */
import { isFrontOrBackMatter } from "../../src/core/chapters.ts";
import type { Target } from "../../src/core/types.ts";

/** The demo fixtures the design boards used; they are not the learner's content. */
const DEMO_TARGET =
  /^(?:ponder|aluminium|nickel)-bragg-|^bragg-derivation$|^adicao-tres-grupos(?:-\d+)?$|^(?:en|es)-(?:vocab-science|reading-short|listening|writing)$/u;

/** True when a target id belongs to a design/demo fixture catalog (S-191). */
export function isDemoTarget(targetId: string): boolean {
  return DEMO_TARGET.test(targetId);
}

interface ChapterTargetLike {
  statement?: string | undefined;
  publicParameters?: Readonly<Record<string, unknown>> | undefined;
  chapterTitle?: string | null | undefined;
}

function chapterTitleOf(target: ChapterTargetLike): string | null {
  const parameters = target.publicParameters ?? {};
  const direct = target.chapterTitle ?? parameters["chapterTitle"];
  if (typeof direct === "string" && direct.trim().length > 0) return direct.trim();

  const sourceId = parameters["sourceId"];
  const chapterOrd = parameters["chapterOrd"];
  if (typeof sourceId !== "string") return null;
  if (typeof chapterOrd !== "number" || !Number.isInteger(chapterOrd) || chapterOrd < 1) return null;

  const statement = typeof target.statement === "string" ? target.statement : "";
  const match = /\bcap[íi]tulo\s+\d+\s*:\s*(.+)$/iu.exec(statement) ?? /\bchapter\s+\d+\s*:\s*(.+)$/iu.exec(statement);
  return match?.[1]?.trim() ?? null;
}

/** True when a chapter target's chapter title is front or back matter (S-198). */
export function isFrontMatterTarget(target: ChapterTargetLike): boolean {
  const title = chapterTitleOf(target);
  return title !== null && isFrontOrBackMatter(title);
}

/** The catalog targets a learner list may show: no demos, no front matter. */
export function learnerTargets<T extends ChapterTargetLike & Pick<Target, "targetId">>(targets: readonly T[]): T[] {
  return targets.filter((target) => !isDemoTarget(target.targetId) && !isFrontMatterTarget(target));
}

/** A source-backed discipline is labelled by its source title, never its id. */
export interface DisciplineSource {
  sourceId?: string | undefined;
  title?: string | null | undefined;
  discipline?: string | null | undefined;
}

export function disciplineLabel(id: string, sources: readonly DisciplineSource[]): string {
  for (const source of sources) {
    const backed = source.sourceId === id || source.discipline === id;
    if (!backed) continue;
    const title = typeof source.title === "string" ? source.title.trim() : "";
    if (title.length > 0 && title.toLowerCase() !== "fonte") return title;
  }
  return id;
}
