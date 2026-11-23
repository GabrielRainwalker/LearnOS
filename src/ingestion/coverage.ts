/**
 * S-97 — coverage gaps: what the catalog asks for that the corpus does not
 * support.
 *
 * The comparison is pure and local (decision G3): no web search and no model
 * call. It only names ids, so `/coverage` is allowed in every phase. A source
 * with 0 blocks counts as missing: importing no text supports no target.
 *
 * `src/ingestion` never imports `src/packs`, so the catalog is accepted by
 * shape.
 */
import type { Target } from "../core/types.ts";

export interface CoverageReport {
  targetsWithoutSources: string[];
  missingSources: { targetId: string; sourceId: string }[];
  uncoveredSkills: string[];
  unusedSources: string[];
}

/** Structural subset of the catalog set (`src/packs/catalog.ts`). */
export interface CatalogSet {
  readonly targets: readonly Target[];
}

/** One imported source and how many blocks it contributed to the corpus. */
export interface ImportedSource {
  sourceId: string;
  blocks: number;
}

/**
 * Compares the catalog targets with the imported corpus, in catalog/source
 * order:
 * - a target with no `sourceIds` (or an empty list) has no sources;
 * - a `sourceId` absent from `sources`, or with 0 blocks, is missing;
 * - a skill is uncovered when no target with at least one imported source
 *   declares it;
 * - an imported source no target references is unused.
 */
export function coverage(catalog: CatalogSet, sources: readonly ImportedSource[]): CoverageReport {
  const imported = new Set(sources.filter((source) => source.blocks > 0).map((source) => source.sourceId));
  const referenced = new Set<string>();
  const targetsWithoutSources: string[] = [];
  const missingSources: CoverageReport["missingSources"] = [];
  const skills = new Set<string>();
  const coveredSkills = new Set<string>();

  for (const target of catalog.targets) {
    const sourceIds = target.sourceIds ?? [];
    if (sourceIds.length === 0) targetsWithoutSources.push(target.targetId);

    let hasImportedSource = false;
    for (const sourceId of sourceIds) {
      referenced.add(sourceId);
      if (imported.has(sourceId)) {
        hasImportedSource = true;
      } else {
        missingSources.push({ targetId: target.targetId, sourceId });
      }
    }

    for (const skill of target.skills ?? []) {
      skills.add(skill);
      if (hasImportedSource) coveredSkills.add(skill);
    }
  }

  return {
    targetsWithoutSources,
    missingSources,
    uncoveredSkills: [...skills].filter((skill) => !coveredSkills.has(skill)),
    unusedSources: sources.map((source) => source.sourceId).filter((sourceId) => !referenced.has(sourceId)),
  };
}
