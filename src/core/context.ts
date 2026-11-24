/**
 * Context filtering for source visibility.
 *
 * Closing the source is the harness's act, not a request to the model. The
 * `context` hook calls these pure functions so source blocks leave the model's
 * context exactly when they leave the learner's view
 * (docs/architecture/source-ingestion-and-provenance.md, "Duas vistas").
 *
 * S-68: the hook hides by kind, so future kinds (`figure`,
 * `expected_solution`) reuse the same mechanism without touching the hook.
 * S-107: `expected_solution` is hidden exactly while an investigation is in
 * `evaluation`, so the turn that evaluates cannot anchor on the prediction.
 */
import type { InvestigationPhase } from "./investigation.ts";
import type { SourceVisibility } from "./types.ts";

/** Any message that can carry tool-result details. */
export interface MessageWithDetails {
  details?: unknown;
}

/** Tool-result kinds the `context` hook can hide. */
export type HiddenKind = "source" | "figure" | "expected_solution";

/** What the `context` hook must know to decide which kinds to hide now. */
export interface HiddenKindsSnapshot {
  sourceVisibility: SourceVisibility;
  /** Phase of the investigation open in the profile, when there is one (S-107). */
  investigationPhase?: InvestigationPhase | null;
}

/**
 * Kinds hidden right now. "source" when visibility is hidden
 * (policy.visibilityForPhase); "expected_solution" exactly while the
 * investigation is in `evaluation` (S-107). `figure` is never hidden yet.
 */
export function hiddenKinds(snapshot: HiddenKindsSnapshot): ReadonlySet<HiddenKind> {
  const kinds: HiddenKind[] = [];
  if (snapshot.sourceVisibility === "hidden") kinds.push("source");
  if (snapshot.investigationPhase === "evaluation") kinds.push("expected_solution");
  return new Set(kinds);
}

/**
 * True when a block's details mark it as one of `kinds`. Legacy
 * `learningOsSource: true` counts as kind "source". Unknown kinds and malformed
 * details are never dropped: the hook hides only what the harness names.
 */
export function shouldDrop(details: unknown, kinds: ReadonlySet<HiddenKind>): boolean {
  if (typeof details !== "object" || details === null) return false;
  const record = details as { learningOsSource?: unknown; learningOsHidden?: unknown };
  if (record.learningOsSource === true && kinds.has("source")) return true;
  const hidden = record.learningOsHidden;
  if (typeof hidden !== "object" || hidden === null) return false;
  const kind = (hidden as { kind?: unknown }).kind;
  return typeof kind === "string" && kinds.has(kind as HiddenKind);
}

/**
 * Returns the messages the model may see. While `hidden`, every tool result
 * marked `details.learningOsSource === true` or with a hidden
 * `details.learningOsHidden.kind` is removed; while visible, the list is
 * returned unchanged. Never mutates the input.
 */
export function stripSourceMessages<T extends MessageWithDetails>(messages: T[], hidden: boolean): T[] {
  if (!hidden) return messages;
  return messages.filter((message) => !shouldDrop(message.details, hiddenKinds({ sourceVisibility: "hidden" })));
}
