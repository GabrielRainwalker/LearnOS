/**
 * S-146 — library gaps, pure.
 *
 * The Biblioteca area shows what the catalog and the editais ask for but the
 * imported corpus does not support. Two kinds exist:
 *
 * - `no_source`: nothing imported covers the target or the edital object;
 * - `thin_source`: exactly one imported source covers it and that source's
 *   covering blocks span fewer than three pages.
 *
 * The coverage report names ids only, so a caller that wants the discipline and
 * the page span of a covered target passes them along with the source in
 * `covers` and `blockPages`. That is data, not a mastery claim: nothing here
 * reads source text or writes state.
 */
import type { ExamProfile } from "../../src/core/exam.ts";
import type { CoverageReport } from "../../src/ingestion/coverage.ts";

/** One target a source covers, with the discipline the target names. */
export interface CoveredTarget {
  targetId: string;
  discipline?: string | null;
}

/**
 * Structural copy of `/library`'s `SourceSummary` (S-59), extended with the
 * coverage view the gaps notice needs. `blockPages` are the pages where the
 * source has at least one block; when absent, the document's `pages` is used.
 */
export interface SourceSummary {
  sourceId: string;
  title?: string;
  edition?: string;
  pages?: number;
  blocks: number;
  covers?: readonly (string | CoveredTarget)[];
  /** Skills the source's targets exercise, used for edital objects. */
  skills?: readonly string[];
  blockPages?: readonly number[];
}

export interface LibraryGap {
  kind: "no_source" | "thin_source";
  label: string;
  discipline: string | null;
  origin: "catalog" | "edital";
  profileId?: string;
}

/** A source is thin when its covering blocks span fewer than this many pages. */
const THIN_SPAN_PAGES = 3;

/**
 * Gaps in catalog order, then edital gaps in profile and knowledge order. The
 * same label never appears twice for the same origin and profile.
 */
export function libraryGaps(input: {
  coverage: CoverageReport;
  profiles: readonly ExamProfile[];
  sources: readonly SourceSummary[];
}): LibraryGap[] {
  const imported = input.sources.filter((source) => source.blocks > 0);
  const covers = coverIndex(imported);
  const skills = skillIndex(imported);
  const gaps: LibraryGap[] = [];
  const seen = new Set<string>();

  const push = (gap: LibraryGap): void => {
    const key = `${gap.origin}:${gap.profileId ?? ""}:${gap.kind}:${gap.label}`;
    if (seen.has(key)) return;
    seen.add(key);
    gaps.push(gap);
  };

  for (const targetId of input.coverage.targetsWithoutSources) {
    push({
      kind: "no_source",
      label: targetId,
      discipline: disciplineOf(covers.get(targetId)),
      origin: "catalog",
    });
  }

  // A target whose only referenced sources were never imported has no source.
  const covered = new Set(covers.keys());
  for (const targetId of unique(input.coverage.missingSources.map((pair) => pair.targetId))) {
    if (covered.has(targetId)) continue;
    push({ kind: "no_source", label: targetId, discipline: null, origin: "catalog" });
  }

  for (const [targetId, entries] of covers) {
    if (entries.length !== 1) continue;
    const only = entries[0];
    if (only === undefined || !isThin(only.source)) continue;
    push({ kind: "thin_source", label: targetId, discipline: only.discipline, origin: "catalog" });
  }

  for (const profile of input.profiles) {
    for (const knowledge of profile.knowledge) {
      const entries = skills.get(knowledge.skill) ?? [];
      if (entries.length === 0) {
        push({
          kind: "no_source",
          label: knowledge.label,
          discipline: null,
          origin: "edital",
          profileId: profile.profileId,
        });
        continue;
      }
      if (entries.length === 1 && entries[0] !== undefined && isThin(entries[0])) {
        push({
          kind: "thin_source",
          label: knowledge.label,
          discipline: null,
          origin: "edital",
          profileId: profile.profileId,
        });
      }
    }
  }

  return gaps;
}

interface CoverEntry {
  source: SourceSummary;
  discipline: string | null;
}

function coverIndex(sources: readonly SourceSummary[]): Map<string, CoverEntry[]> {
  const index = new Map<string, CoverEntry[]>();
  for (const source of sources) {
    for (const cover of source.covers ?? []) {
      const targetId = typeof cover === "string" ? cover : cover.targetId;
      if (targetId.trim() === "") continue;
      const discipline = typeof cover === "string" ? null : (cover.discipline ?? null);
      const entries = index.get(targetId) ?? [];
      if (!entries.some((entry) => entry.source.sourceId === source.sourceId)) {
        entries.push({ source, discipline });
      }
      index.set(targetId, entries);
    }
  }
  return index;
}

function skillIndex(sources: readonly SourceSummary[]): Map<string, SourceSummary[]> {
  const index = new Map<string, SourceSummary[]>();
  for (const source of sources) {
    for (const skill of source.skills ?? []) {
      const entries = index.get(skill) ?? [];
      if (!entries.some((entry) => entry.sourceId === source.sourceId)) entries.push(source);
      index.set(skill, entries);
    }
  }
  return index;
}

function disciplineOf(entries: readonly CoverEntry[] | undefined): string | null {
  return entries?.find((entry) => entry.discipline !== null)?.discipline ?? null;
}

/** The covering blocks' page span; an unknown span is never thin. */
function isThin(source: SourceSummary): boolean {
  const pages = [...new Set((source.blockPages ?? []).filter((page) => Number.isSafeInteger(page) && page >= 1))];
  if (pages.length > 0) {
    return Math.max(...pages) - Math.min(...pages) + 1 < THIN_SPAN_PAGES;
  }
  return typeof source.pages === "number" && source.pages > 0 && source.pages < THIN_SPAN_PAGES;
}

function unique(values: readonly string[]): string[] {
  return [...new Set(values)];
}
