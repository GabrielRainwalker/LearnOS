/**
 * S-134 — the `exam.current` view.
 *
 * While a simulation runs the web card asks this view for the question being
 * answered: position, statement, options, figure ids and the deadline. The view
 * opens the stores read-only and never reads `question_keys`, rubric text or an
 * earlier attempt's verdict: the exam is scored only after submission.
 */
import assert from "node:assert/strict";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, it } from "node:test";

import type { Attempt } from "../../src/core/types.ts";
import { SqliteEvidenceStore } from "../../src/state/evidence-store.ts";
import { SqliteLearnerStore } from "../../src/state/learner-store.ts";
import { ensureProfile, type ProfilePaths, profilePaths } from "../../src/state/profiles.ts";
import { type ExamCurrentView, ExamNotActiveError, loadView } from "../../web/views.ts";

/** A readable fake key; never random-looking (S-133/S-135 notes). */
const SENTINEL_ANSWER = "GABARITO-SENTINELA-8271";
const BANK_ID = "enade-2026";
const DEADLINE = "2026-11-24T10:30:00.000Z";
const NOW = new Date("2026-11-24T10:05:00.000Z");

interface Fixture {
  dataDir: string;
  paths: ProfilePaths;
  cleanup(): void;
}

function makeFixture(): Fixture {
  const dataDir = mkdtempSync(join(tmpdir(), "learning-os-exam-card-view-"));
  const paths = profilePaths(dataDir, "default");
  ensureProfile(paths);
  writeFileSync(join(dataDir, "active-profile"), "default\n", "utf8");

  const evidence = new SqliteEvidenceStore(paths.evidenceDb);
  try {
    evidence.addSource({
      sourceId: `bank:${BANK_ID}`,
      hash: "sha256:banco-enade",
      role: "exercise",
      authority: 1,
      lineage: "independent",
      title: "Banco ENADE 2026",
    });
    evidence.addBank({
      bankId: BANK_ID,
      origin: "official",
      board: "INEP/ENADE",
      year: 2026,
      questions: [
        {
          questionId: "q-1",
          statement: "No circuito da figura, qual é a corrente no resistor?",
          kind: "multiple_choice",
          options: ["1 A", "2 A", "3 A", "4 A", "5 A"],
          key: SENTINEL_ANSWER,
          skills: ["ce_redes"],
          figures: [{ assetId: "fig-q1", caption: "Circuito da questão 1" }],
        },
        {
          questionId: "q-2",
          statement: "Qual é a unidade de capacitância no SI?",
          kind: "multiple_choice",
          options: ["farad", "henry", "tesla", "weber", "ohm"],
          key: "A",
          skills: ["ce_redes"],
        },
      ],
    });
    evidence.addAsset({
      assetId: "fig-q1",
      figureClass: "original_source_figure",
      file: `banks/${BANK_ID}/q1-circuito.png`,
      sha256: "f".repeat(64),
      sourceId: `bank:${BANK_ID}`,
      locator: "questão q-1",
    });
  } finally {
    evidence.close();
  }

  return {
    dataDir,
    paths,
    cleanup(): void {
      rmSync(dataDir, { recursive: true, force: true });
    },
  };
}

function writeHarnessState(paths: ProfilePaths, sessionId: string | null): void {
  writeFileSync(
    join(paths.dir, ".web-state.json"),
    JSON.stringify({
      phase: "ClosedAttempt",
      sourceVisibility: "hidden",
      sessionId,
      targetId: "exam:banco",
      updatedAt: NOW.toISOString(),
    }),
    "utf8",
  );
}

function attemptFor(sessionId: string, ok: boolean): Attempt {
  return {
    attemptId: "attempt-1",
    targetId: "exam:banco",
    sessionId,
    phase: "ClosedAttempt",
    itemId: "q-1",
    production: "A",
    values: {},
    sourceVisibility: "hidden",
    hintLevel: "none",
    verification: { ok, fields: [], failedFields: [] },
    createdAt: "2026-11-24T10:02:00.000Z",
  };
}

/** An exam is active while its mode is `exam_simulation` and it is unsubmitted. */
function startSimulation(
  paths: ProfilePaths,
  sessionId: string,
  options: { attempts?: Attempt[]; submittedAt?: string | null } = {},
): void {
  const learner = new SqliteLearnerStore(paths.learnerDb);
  try {
    learner.save({
      sessionId,
      target: {
        targetId: "exam:banco",
        statement: "ENADE — 2 questões · 30 min",
        domainId: "exam",
        domainVersion: "1",
        retention: "descartar",
        requiredSlots: [],
        hiddenCues: [],
        publicParameters: {
          bankId: BANK_ID,
          seed: 1,
          n: 2,
          allowGenerated: true,
          startedAt: "2026-11-24T10:00:00.000Z",
          questionIds: ["q-1", "q-2"],
        },
      },
      phase: "ClosedAttempt",
      sourceVisibility: "hidden",
      hintLevel: "none",
      currentItem: { itemId: "q-1", publicParameters: {}, kind: "original" },
      attempts: options.attempts ?? [],
      slots: [],
      violations: [],
      lastDiagnosis: null,
      schedule: null,
      itemTainted: false,
      retrievalSessionId: null,
      rejectionStreak: 0,
      mode: "exam_simulation",
      deadlineAt: DEADLINE,
      submittedAt: options.submittedAt ?? null,
    });
  } finally {
    learner.close();
  }
}

function current(paths: ProfilePaths): ExamCurrentView {
  return loadView(paths, "exam.current", { now: NOW }) as ExamCurrentView;
}

describe("S-134 — exam.current view", () => {
  it("the current-question view has statement, options and figure ids but no key", () => {
    const fixture = makeFixture();
    try {
      startSimulation(fixture.paths, "exam-active");
      writeHarnessState(fixture.paths, "exam-active");

      const view = current(fixture.paths);
      assert.equal(view.area, "exam.current");
      assert.equal(view.examId, "exam-active");
      assert.equal(view.index, 1);
      assert.equal(view.total, 2);
      assert.equal(view.kind, "multiple_choice");
      assert.equal(view.statement, "No circuito da figura, qual é a corrente no resistor?");
      assert.deepEqual(view.options, ["1 A", "2 A", "3 A", "4 A", "5 A"]);
      assert.deepEqual(view.figureIds, ["fig-q1"], "only the current question's figure ids");
      assert.equal(view.deadlineAt, DEADLINE);

      const payload = JSON.stringify(view);
      assert.ok(!payload.includes(SENTINEL_ANSWER), "the key never reaches the browser");
      assert.ok(!payload.includes('"key"'), "the payload has no key field");
      assert.ok(!payload.includes("rubric"), "the view carries no rubric descriptor");
      assert.ok(!payload.includes('"verification"'), "no attempt verdict is exposed");
    } finally {
      fixture.cleanup();
    }
  });

  it("the view does not reveal whether earlier answers were right", () => {
    const fixture = makeFixture();
    try {
      const sessionId = "exam-active";
      writeHarnessState(fixture.paths, sessionId);

      startSimulation(fixture.paths, sessionId, { attempts: [attemptFor(sessionId, true)] });
      const right = current(fixture.paths);

      startSimulation(fixture.paths, sessionId, { attempts: [attemptFor(sessionId, false)] });
      const wrong = current(fixture.paths);

      assert.equal(right.index, 2, "the second question is the current one");
      assert.equal(right.total, 2);
      assert.equal(right.statement, "Qual é a unidade de capacitância no SI?");
      assert.deepEqual(right.figureIds, [], "the second question has no figure");
      assert.deepEqual(wrong, right, "a right and a wrong earlier answer give the same view");

      const payload = JSON.stringify(right);
      assert.ok(!payload.includes('"verification"'));
      assert.ok(!payload.includes('"correct"'));
      assert.ok(!payload.includes('"ok"'));
      assert.ok(!payload.includes(SENTINEL_ANSWER));

      // Only an unsubmitted simulation is current: after submission the card
      // switches to the stored report via `provas.simulado`.
      startSimulation(fixture.paths, sessionId, { submittedAt: DEADLINE });
      assert.throws(() => current(fixture.paths), ExamNotActiveError);
    } finally {
      fixture.cleanup();
    }
  });
});
