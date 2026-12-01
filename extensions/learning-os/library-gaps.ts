/**
 * S-146 — runtime entry point for the library gap rule.
 *
 * The rule itself lives in `src/ingestion/library-gaps.ts`: it depends only on
 * `src/core` and `src/ingestion`, and the web UI must never import the
 * extension tree (AGENTS.md, layout and dependency rule). This module keeps the
 * path the spec names for callers on the Pi side and stays a pure re-export.
 */
export {
  type CoveredTarget,
  type LibraryGap,
  libraryGaps,
  type SourceSummary,
} from "../../src/ingestion/library-gaps.ts";
