/**
 * S-140 — the `study.current` view the web study flow reads.
 *
 * The view opens the profile's two databases read-only and merges them with the
 * harness state `.web-state.json` publishes (S-113). It answers what the flow
 * needs: the target and chapter, the phase and visibility, the chapter range
 * while the source is open, the item prompt while the attempt is closed, and
 * the target's slots. Never a key, never source text while the source is closed.
 */
import assert from "node:assert/strict";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, it } from "node:test";

import type { ExerciseState, Target } from "../../src/core/types.ts";
import { SqliteEvidenceStore } from "../../src/state/evidence-store.ts";
import { SqliteLearnerStore } from "../../src/state/learner-store.ts";
import { ensureProfile, type ProfilePaths, profilePaths } from "../../src/state/profiles.ts";
import { loadView, type StudyCurrentView, StudyNotActiveError } from "../../web/views.ts";

/** A readable fake key; never random-looking (S-133/S-135 notes). */
const SENTINEL_ANSWER = "GABARITO-SENTINELA-4412";
const SOURCE_ID = "livro";
const SOURCE_TITLE = "Biologia Geral";
const SESSION_ID = "s-reading";
const CHAPTER_TITLE = "Cloroplastos";
const BLOCK_TEXT = "A clorofila capta a luz e a fotossíntese converte luz em energia química.";
const ITEM_ID = "livro-cap2-aplicar-1";
const ITEM_PROMPT = "Qual pigmento capta a luz usada na fotossíntese?";
const ITEM_OPTIONS = ["clorofila", "glicose", "amido", "celulose", "lipídio"];
const NOW = new Date("2026-11-30T12:00:00.000Z");

interface Fixture {
  dataDir: string;
  paths: ProfilePaths;
  target: Target;
  cleanup(): void;
}

function readingTarget(): Target {
  return {
    targetId: "livro-cap2-aplicar",
    statement: "Aplicar os conceitos do capítulo 2: Cloroplastos",
    domainId: "reading.generic",
    domainVersion: "1.0.0",
    retention: "fluente",
    requiredSlots: ["closed_production", "new_item_execution", "later_retrieval"],
    hiddenCues: [],
    publicParameters: { sourceId: SOURCE_ID, chapterOrd: 2, category: "aplicar", itemId: ITEM_ID },
    discipline: SOURCE_TITLE,
    sourceIds: [SOURCE_ID],
  };
}

function makeFixture(): Fixture {
  const dataDir = mkdtempSync(join(tmpdir(), "learning-os-study-current-"));
  const paths = profilePaths(dataDir, "default");
  ensureProfile(paths);
  writeFileSync(join(dataDir, "active-profile"), "default\n", "utf8");

  const evidence = new SqliteEvidenceStore(paths.evidenceDb);
  try {
    evidence.addSource({
      sourceId: SOURCE_ID,
      hash: "sha256:livro",
      role: "primary",
      authority: 1,
      lineage: "independent",
      title: SOURCE_TITLE,
      pages: 30,
    });
    evidence.addBlocks(SOURCE_ID, [
      { blockId: "p11-1", locator: "p. 11, §1", verbatim: BLOCK_TEXT, extractionConfidence: "high" },
      { blockId: "p25-1", locator: "p. 25, §1", verbatim: "Fora do capítulo.", extractionConfidence: "high" },
    ]);
    evidence.setChapters(SOURCE_ID, [
      { ord: 1, title: "A fotossíntese", startPage: 1, endPage: 10, origin: "manual" },
      { ord: 2, title: CHAPTER_TITLE, startPage: 11, endPage: 20, origin: "manual" },
    ]);
    evidence.addReadingItems([
      {
        itemId: ITEM_ID,
        sourceId: SOURCE_ID,
        chapterOrd: 2,
        kind: "multiple_choice",
        category: "aplicar",
        prompt: ITEM_PROMPT,
        options: ITEM_OPTIONS,
        // The accepted form lives only in the key; it must never reach the web.
        key: { kind: "multiple_choice", answer: "clorofila", accepted: [SENTINEL_ANSWER] },
        citations: [{ blockId: "p11-1", quote: "A clorofila capta a luz" }],
        origin: "ai",
      },
    ]);
  } finally {
    evidence.close();
  }

  const target = readingTarget();
  const learner = new SqliteLearnerStore(paths.learnerDb);
  try {
    const state: ExerciseState = {
      sessionId: SESSION_ID,
      target,
      phase: "Input",
      sourceVisibility: "visible",
      hintLevel: "none",
      currentItem: { itemId: target.targetId, publicParameters: target.publicParameters, kind: "original" },
      attempts: [],
      slots: [
        {
          targetId: target.targetId,
          slot: "closed_production",
          attemptId: "a-closed",
          filledAt: "2026-11-30T11:00:00.000Z",
        },
      ],
      violations: [],
      lastDiagnosis: null,
      schedule: null,
      itemTainted: false,
      retrievalSessionId: null,
      rejectionStreak: 0,
      mode: "study",
      deadlineAt: null,
      submittedAt: null,
    };
    learner.save(state);
  } finally {
    learner.close();
  }

  return {
    dataDir,
    paths,
    target,
    cleanup(): void {
      rmSync(dataDir, { recursive: true, force: true });
    },
  };
}

function writeHarnessState(
  paths: ProfilePaths,
  targetId: string,
  phase: "Input" | "ClosedAttempt",
  sourceVisibility: "visible" | "hidden",
  sessionId: string | null = SESSION_ID,
): void {
  writeFileSync(
    join(paths.dir, ".web-state.json"),
    JSON.stringify({ phase, sourceVisibility, sessionId, targetId, updatedAt: NOW.toISOString() }),
    "utf8",
  );
}

function current(paths: ProfilePaths): StudyCurrentView {
  return loadView(paths, "study.current", { now: NOW }) as StudyCurrentView;
}

describe("S-140 — study.current view", () => {
  it("study.current shows the chapter range while open and the item prompt while closed, never a key", () => {
    const fixture = makeFixture();
    try {
      writeHarnessState(fixture.paths, fixture.target.targetId, "Input", "visible");

      const open = current(fixture.paths);
      assert.equal(open.area, "study.current");
      assert.equal(open.target.targetId, "livro-cap2-aplicar");
      assert.equal(open.target.statement, "Aplicar os conceitos do capítulo 2: Cloroplastos");
      assert.equal(open.target.category, "aplicar");
      assert.deepEqual(open.source, { sourceId: SOURCE_ID, title: SOURCE_TITLE });
      assert.deepEqual(open.chapter, {
        ord: 2,
        title: CHAPTER_TITLE,
        startPage: 11,
        endPage: 20,
      });
      assert.equal(open.phase, "Input");
      assert.equal(open.sourceVisible, true);
      assert.equal(open.item, null, "the item is not shown while the source is open");
      assert.deepEqual(open.slots, [
        { slot: "closed_production", filled: true },
        { slot: "new_item_execution", filled: false },
        { slot: "later_retrieval", filled: false },
      ]);

      writeHarnessState(fixture.paths, fixture.target.targetId, "ClosedAttempt", "hidden");
      const closed = current(fixture.paths);
      assert.equal(closed.sourceVisible, false);
      assert.ok(closed.item, "the item appears once the source is closed");
      assert.equal(closed.item.prompt, ITEM_PROMPT);
      assert.deepEqual(closed.item.options, ITEM_OPTIONS);

      const payload = JSON.stringify(closed);
      assert.equal(payload.includes(SENTINEL_ANSWER), false, "the key never reaches the browser");
      assert.equal(payload.includes('"key"'), false, "the payload has no key field");
      assert.equal(payload.includes('"verification"'), false, "no attempt verdict is exposed");
    } finally {
      fixture.cleanup();
    }
  });

  it("study.current never includes source text while the source is closed", () => {
    const fixture = makeFixture();
    try {
      writeHarnessState(fixture.paths, fixture.target.targetId, "ClosedAttempt", "hidden");

      const closed = current(fixture.paths);
      const payload = JSON.stringify(closed);
      assert.equal(payload.includes(BLOCK_TEXT), false, "the block verbatim is not in the closed view");
      assert.equal(payload.includes("Fora do capítulo."), false, "no other block of the source either");
      assert.equal(payload.includes("verbatim"), false, "the view has no verbatim field");
      assert.equal(payload.includes('"key"'), false);
      assert.equal(payload.includes(SENTINEL_ANSWER), false);
    } finally {
      fixture.cleanup();
    }
  });

  it("study.current answers 409 without an active session", () => {
    const fixture = makeFixture();
    try {
      writeFileSync(
        join(fixture.paths.dir, ".web-state.json"),
        JSON.stringify({
          phase: null,
          sourceVisibility: "hidden",
          sessionId: null,
          targetId: null,
          updatedAt: NOW.toISOString(),
        }),
        "utf8",
      );

      assert.throws(
        () => current(fixture.paths),
        (error: unknown) => error instanceof StudyNotActiveError && error.status === 409,
      );

      rmSync(join(fixture.paths.dir, ".web-state.json"), { force: true });
      assert.throws(
        () => current(fixture.paths),
        (error: unknown) => error instanceof StudyNotActiveError && error.status === 409,
        "a missing state file means no active session",
      );
    } finally {
      fixture.cleanup();
    }
  });
});
