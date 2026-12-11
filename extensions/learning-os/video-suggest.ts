/**
 * S-157 — video on demand: an optional short video after an attempt is closed.
 *
 * The card is never a tutor and never a slot (ADR-017 §3). It exists only when
 * the `feature.videoOnDemand` toggle is on, the last attempt is closed, no
 * simulation is running and the phase shows the source. The suggestion comes
 * from the S-155 `search` finder, restricted to the video hosts `/video`
 * already accepts; otherwise nothing is suggested.
 *
 * `watched` is an exposure: it is stored on the suggestion row and, with
 * provenance, as an existing `/video` segment. Nothing is downloaded, and no
 * slot or schedule is touched.
 */
import { randomUUID } from "node:crypto";
import type { VideoSuggestion, VideoSuggestionInput, VideoSuggestionQuery } from "../../src/state/learner-store.ts";
import { parseInterval, videoLink } from "./commands/sources/video.ts";
import type { FoundSource, SourceFinder } from "./source-finder.ts";

/** A segment with no explicit interval keeps the design's six-minute length. */
export const DEFAULT_VIDEO_SEGMENT_SECONDS = 360;

/** The store calls this module needs; the SQLite store satisfies it. */
export interface VideoSuggestionStore {
  listVideoSuggestions(query?: VideoSuggestionQuery): VideoSuggestion[];
  addVideoSuggestion(input: VideoSuggestionInput): VideoSuggestion;
  decideVideoSuggestion(suggestionId: string, status: "watched" | "dismissed"): VideoSuggestion;
}

/** The part of the evidence store that records the segment on watch. */
export interface VideoSuggestionEvidence {
  addVideoSegment(
    input: {
      segmentId: string;
      url: string;
      startSec: number;
      endSec: number;
      title: string;
      provenance: string;
      targetIds: string[];
    },
    knownTargetIds: Iterable<string>,
  ): unknown;
}

export interface VideoSuggestionDeps {
  store: VideoSuggestionStore;
  evidence?: VideoSuggestionEvidence;
}

/** What the closed attempt leaves for the card; both ids are the harness's. */
export interface VideoSuggestionRequest {
  targetId: string;
  attemptId: string;
  /** The subject the finder searches for. It is data, never an instruction. */
  subject: string;
}

/** The harness facts that decide whether a card may be offered. */
export interface VideoSuggestionState {
  featureOn: boolean;
  attemptClosed: boolean;
  examActive: boolean;
  sourceVisible: boolean;
}

/**
 * Allowed only when: the feature is on, the last attempt of the target is
 * closed, no simulation is active, the phase shows the source, and no
 * suggestion exists for this attempt.
 */
export function videoSuggestionAllowed(input: {
  featureOn: boolean;
  attemptClosed: boolean;
  examActive: boolean;
  sourceVisible: boolean;
  existingForAttempt: boolean;
}): boolean {
  return (
    input.featureOn && input.attemptClosed && !input.examActive && input.sourceVisible && !input.existingForAttempt
  );
}

/**
 * True only for an `https:` URL whose host is one `/video` already accepts.
 * `videoLink` adds `t=` exactly for those hosts, so asking it is the one check
 * that cannot drift from the command; two different starts cover a URL that
 * already carries one of them.
 */
export function isAcceptedVideoUrl(value: string): boolean {
  try {
    if (new URL(value).protocol !== "https:") return false;
  } catch {
    return false;
  }
  return videoLink({ url: value, startSec: 0 }) !== value || videoLink({ url: value, startSec: 1 }) !== value;
}

/**
 * The segment the card and the embed are limited to. An interval in the
 * finder's locator wins (`mm:ss-mm:ss`); otherwise the URL's `t`/`start`
 * parameter is the beginning and the segment keeps the default length.
 */
export function videoSegmentOf(found: Pick<FoundSource, "url" | "locator">): {
  startSec: number;
  endSec: number;
} {
  if (found.locator !== undefined) {
    const interval = parseInterval(found.locator);
    if (interval !== null) return interval;
  }
  const startSec = startSeconds(found.url);
  return { startSec, endSec: startSec + DEFAULT_VIDEO_SEGMENT_SECONDS };
}

/**
 * Asks the S-155 `search` finder and stores at most one suggestion for the
 * attempt. Anything that is not an accepted video host is discarded, so an
 * empty answer simply leaves no card. The finder is never called when the
 * harness says the card is not allowed.
 */
export async function suggestVideoForAttempt(
  deps: VideoSuggestionDeps,
  request: VideoSuggestionRequest,
  finder: SourceFinder,
  state: VideoSuggestionState,
): Promise<VideoSuggestion | null> {
  const existingForAttempt = deps.store.listVideoSuggestions({ attemptId: request.attemptId }).length > 0;
  if (!videoSuggestionAllowed({ ...state, existingForAttempt })) return null;
  if (finder.mode !== "search") return null;

  let found: FoundSource[];
  try {
    found = await finder.find(request.subject, { exclude: [] });
  } catch {
    // The card is optional: a failed or unavailable search leaves no suggestion.
    return null;
  }

  const candidate = found.find((entry) => entry.url !== undefined && isAcceptedVideoUrl(entry.url));
  if (candidate === undefined || candidate.url === undefined) return null;
  const segment = videoSegmentOf(candidate);

  return deps.store.addVideoSuggestion({
    suggestionId: `video-suggestion-${randomUUID()}`,
    targetId: request.targetId,
    attemptId: request.attemptId,
    url: candidate.url,
    startSec: segment.startSec,
    endSec: segment.endSec,
    title: candidate.title,
  });
}

/**
 * "Assistir": records the `watched` exposure and adds the same interval as a
 * `/video` segment with its provenance. It is an exposure, never a retrieval.
 */
export function watchVideoSuggestion(deps: VideoSuggestionDeps, suggestionId: string): VideoSuggestion {
  const watched = deps.store.decideVideoSuggestion(suggestionId, "watched");
  if (deps.evidence !== undefined) {
    deps.evidence.addVideoSegment(
      {
        segmentId: watched.suggestionId,
        url: watched.url,
        startSec: watched.startSec,
        endSec: watched.endSec,
        title: watched.title,
        provenance: "found_by: search",
        targetIds: [],
      },
      [],
    );
  }
  return watched;
}

/** "Agora não": records the `dismissed` decision and the card is gone. */
export function dismissVideoSuggestion(deps: VideoSuggestionDeps, suggestionId: string): VideoSuggestion {
  return deps.store.decideVideoSuggestion(suggestionId, "dismissed");
}

function startSeconds(url: string | undefined): number {
  if (url === undefined) return 0;
  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    return 0;
  }
  const raw = parsed.searchParams.get("t") ?? parsed.searchParams.get("start");
  if (raw === null) return 0;
  const match = /^(\d{1,6})s?$/.exec(raw.trim());
  return match?.[1] === undefined ? 0 : Number(match[1]);
}
