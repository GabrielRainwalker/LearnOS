/**
 * S-157 runtime — video on demand after a closed attempt.
 *
 * The store, the evidence store and the S-155 finder interface are real; the
 * finder itself is a fake, so the tests never reach the network. Watching is an
 * exposure: the suggestion changes status and the segment becomes an existing
 * `/video` row, while the slot table stays exactly as it was.
 *
 * `extensions/` is imported dynamically by URL, like every other runtime test:
 * a static import would pull Pi into `tsconfig.json`'s program, and the core
 * type-check must not depend on the optional peer (AGENTS.md, layout rule).
 */
import assert from "node:assert/strict";
import { describe, it } from "node:test";

import type { ExerciseState, Target } from "../../src/core/types.ts";
import { SqliteEvidenceStore } from "../../src/state/evidence-store.ts";
import { SqliteLearnerStore } from "../../src/state/learner-store.ts";

const TARGET_ID = "ponder-bragg-2theta";
const SESSION_ID = "s-video";
const ATTEMPT_ID = "attempt-video-1";
const VIDEO_URL = "https://www.youtube.com/watch?v=abc123";
const VIDEO_TITLE = "Vídeo de 6 min sobre a lei de Bragg";

const VIDEO_SUGGEST_URL = new URL("../../extensions/learning-os/video-suggest.ts", import.meta.url).href;

/** The finder result the card consumes (S-155), mirrored without importing Pi. */
interface FoundSource {
  title: string;
  author?: string;
  locator?: string;
  url?: string;
  why: string;
}

interface SourceFinder {
  mode: "suggest" | "search";
  find(subject: string, ctx: { profileId?: string; exclude: readonly FoundSource[] }): Promise<FoundSource[]>;
}

interface VideoSuggestion {
  suggestionId: string;
  targetId: string;
  attemptId: string;
  url: string;
  startSec: number;
  endSec: number;
  title: string;
  status: "suggested" | "watched" | "dismissed";
  decidedAt: string | null;
}

interface VideoSuggestionRequest {
  targetId: string;
  attemptId: string;
  subject: string;
}

interface VideoSuggestionState {
  featureOn: boolean;
  attemptClosed: boolean;
  examActive: boolean;
  sourceVisible: boolean;
}

interface VideoSuggestionModule {
  videoSuggestionAllowed(input: VideoSuggestionState & { existingForAttempt: boolean }): boolean;
  suggestVideoForAttempt(
    deps: { store: SqliteLearnerStore; evidence?: SqliteEvidenceStore },
    request: VideoSuggestionRequest,
    finder: SourceFinder,
    state: VideoSuggestionState,
  ): Promise<VideoSuggestion | null>;
  watchVideoSuggestion(
    deps: { store: SqliteLearnerStore; evidence?: SqliteEvidenceStore },
    suggestionId: string,
  ): VideoSuggestion;
  dismissVideoSuggestion(
    deps: { store: SqliteLearnerStore; evidence?: SqliteEvidenceStore },
    suggestionId: string,
  ): VideoSuggestion;
}

let cached: Promise<VideoSuggestionModule> | null = null;

function loadVideoSuggest(): Promise<VideoSuggestionModule> {
  if (cached === null) cached = import(VIDEO_SUGGEST_URL) as Promise<VideoSuggestionModule>;
  return cached;
}

const target: Target = {
  targetId: TARGET_ID,
  statement: "Calcular d_hkl cúbico e θ/2θ pela Lei de Bragg para Cu (111)",
  domainId: "crystallography",
  domainVersion: "1.0.0",
  retention: "fluente",
  requiredSlots: ["closed_production", "new_item_execution", "later_retrieval"],
  hiddenCues: [],
  publicParameters: { a_nm: 0.3615, hkl: [1, 1, 1], wavelength_nm: 0.1542 },
};

function exercise(): ExerciseState {
  return {
    sessionId: SESSION_ID,
    target,
    phase: "ClosedAttempt",
    sourceVisibility: "visible",
    hintLevel: "none",
    currentItem: { itemId: TARGET_ID, publicParameters: target.publicParameters, kind: "original" },
    attempts: [
      {
        attemptId: ATTEMPT_ID,
        targetId: TARGET_ID,
        sessionId: SESSION_ID,
        phase: "ClosedAttempt",
        itemId: TARGET_ID,
        production: "21,7°",
        values: { answer: "21,7°" },
        sourceVisibility: "hidden",
        hintLevel: "none",
        verification: { ok: false, fields: [], failedFields: ["answer"] },
        createdAt: "2026-12-02T18:00:00.000Z",
      },
    ],
    slots: [
      {
        targetId: TARGET_ID,
        slot: "closed_production",
        attemptId: "attempt-before",
        filledAt: "2026-12-01T18:00:00.000Z",
      },
    ],
    violations: [],
    lastDiagnosis: null,
    schedule: {
      targetId: TARGET_ID,
      question: "Qual é o ângulo 2θ?",
      dueAt: "2026-12-05T18:00:00.000Z",
      retrievals: 0,
      archived: false,
    },
    itemTainted: false,
    retrievalSessionId: null,
    rejectionStreak: 0,
    mode: "study",
    deadlineAt: null,
    submittedAt: null,
  };
}

interface Stores {
  store: SqliteLearnerStore;
  evidence: SqliteEvidenceStore;
  close(): void;
}

function makeStores(): Stores {
  const store = new SqliteLearnerStore(":memory:");
  const evidence = new SqliteEvidenceStore(":memory:");
  store.save(exercise());
  return {
    store,
    evidence,
    close(): void {
      store.close();
      evidence.close();
    },
  };
}

interface RecordingFinder extends SourceFinder {
  calls: string[];
}

function recordingFinder(results: readonly FoundSource[]): RecordingFinder {
  const calls: string[] = [];
  return {
    mode: "search",
    calls,
    async find(subject) {
      calls.push(subject);
      return [...results];
    },
  };
}

const allowedState = {
  featureOn: true,
  attemptClosed: true,
  examActive: false,
  sourceVisible: true,
} as const;

const request = { targetId: TARGET_ID, attemptId: ATTEMPT_ID, subject: "lei de Bragg" };

describe("S-157 — video on demand", () => {
  it("no suggestion while the feature is off", async () => {
    const video = await loadVideoSuggest();
    const stores = makeStores();
    try {
      const finder = recordingFinder([
        { title: VIDEO_TITLE, url: VIDEO_URL, locator: "1:00-2:30", why: "explica o cálculo" },
      ]);

      const suggestion = await video.suggestVideoForAttempt(stores, request, finder, {
        ...allowedState,
        featureOn: false,
      });

      assert.equal(suggestion, null);
      assert.deepEqual(stores.store.listVideoSuggestions(), []);
      assert.deepEqual(finder.calls, [], "the finder is never asked while the feature is off");
      assert.equal(
        video.videoSuggestionAllowed({ ...allowedState, featureOn: false, existingForAttempt: false }),
        false,
      );
    } finally {
      stores.close();
    }
  });

  it("no suggestion during an attempt with the source closed or during a simulation", async () => {
    const video = await loadVideoSuggest();
    const stores = makeStores();
    try {
      const finder = recordingFinder([{ title: VIDEO_TITLE, url: VIDEO_URL, why: "explica o cálculo" }]);

      const closed = await video.suggestVideoForAttempt(stores, request, finder, {
        ...allowedState,
        attemptClosed: false,
        sourceVisible: false,
      });
      const simulated = await video.suggestVideoForAttempt(
        stores,
        { ...request, attemptId: "attempt-video-2" },
        finder,
        {
          ...allowedState,
          examActive: true,
        },
      );

      assert.equal(closed, null, "an attempt with the source closed offers no card");
      assert.equal(simulated, null, "a running simulation offers no card");
      assert.deepEqual(finder.calls, []);
      assert.deepEqual(stores.store.listVideoSuggestions(), []);
      assert.equal(
        video.videoSuggestionAllowed({ ...allowedState, sourceVisible: false, existingForAttempt: false }),
        false,
      );
      assert.equal(
        video.videoSuggestionAllowed({ ...allowedState, examActive: true, existingForAttempt: false }),
        false,
      );
    } finally {
      stores.close();
    }
  });

  it("watching records an exposure and fills no slot", async () => {
    const video = await loadVideoSuggest();
    const stores = makeStores();
    try {
      const before = stores.store.load(SESSION_ID);
      assert.ok(before);
      const finder = recordingFinder([
        { title: VIDEO_TITLE, url: VIDEO_URL, locator: "1:00-2:30", why: "explica o cálculo" },
      ]);
      const suggestion = await video.suggestVideoForAttempt(stores, request, finder, allowedState);
      assert.ok(suggestion, "the accepted video becomes one suggestion");
      assert.equal(suggestion.url, VIDEO_URL);
      assert.equal(suggestion.startSec, 60);
      assert.equal(suggestion.endSec, 150);
      assert.equal(suggestion.status, "suggested");

      const watched = video.watchVideoSuggestion(stores, suggestion.suggestionId);
      assert.equal(watched.status, "watched");
      assert.ok(watched.decidedAt, "the decision is timestamped");

      const after = stores.store.load(SESSION_ID);
      assert.ok(after);
      assert.deepEqual(after.slots, before.slots, "an exposure never fills a slot");
      assert.deepEqual(after.attempts, before.attempts, "an exposure never becomes an attempt");
      assert.deepEqual(after.schedule, before.schedule, "an exposure never counts as a retrieval");

      const segments = stores.evidence.listVideoSegments();
      assert.equal(segments.length, 1, "the watched segment joins the existing /video segments");
      assert.equal(segments[0]?.segmentId, suggestion.suggestionId);
      assert.equal(segments[0]?.startSec, 60);
      assert.equal(segments[0]?.endSec, 150);
      assert.match(segments[0]?.provenance ?? "", /found_by: search/);
    } finally {
      stores.close();
    }
  });

  it("one suggestion per attempt at most", async () => {
    const video = await loadVideoSuggest();
    const stores = makeStores();
    try {
      const first = recordingFinder([
        { title: VIDEO_TITLE, url: VIDEO_URL, locator: "1:00-2:30", why: "explica o cálculo" },
      ]);
      const second = recordingFinder([
        { title: "Outro vídeo", url: "https://youtu.be/xyz789", why: "repetiria a sugestão" },
      ]);

      const stored = await video.suggestVideoForAttempt(stores, request, first, allowedState);
      const repeated = await video.suggestVideoForAttempt(stores, request, second, allowedState);

      assert.ok(stored);
      assert.equal(repeated, null, "the attempt already has its suggestion");
      assert.equal(stores.store.listVideoSuggestions().length, 1);
      assert.equal(stores.store.listVideoSuggestions()[0]?.title, VIDEO_TITLE);
      assert.deepEqual(first.calls, ["lei de Bragg"]);
      assert.deepEqual(second.calls, [], "a second suggestion never asks the finder");

      const retried = stores.store.addVideoSuggestion({
        suggestionId: "video-suggestion-other",
        targetId: TARGET_ID,
        attemptId: ATTEMPT_ID,
        url: "https://youtu.be/xyz789",
        startSec: 0,
        endSec: 30,
        title: "Outro vídeo",
      });
      assert.equal(retried.suggestionId, stored.suggestionId, "the store keeps the first row");
      assert.equal(stores.store.listVideoSuggestions().length, 1);

      video.dismissVideoSuggestion(stores, stored.suggestionId);
      assert.equal(stores.store.listVideoSuggestions()[0]?.status, "dismissed");
    } finally {
      stores.close();
    }
  });
});
