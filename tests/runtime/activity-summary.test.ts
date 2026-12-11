/**
 * S-145 — the end-of-activity summary.
 *
 * The builder reads the exercise the harness already persisted and reports it
 * back: the score with the source closed, the slots this session filled, the
 * schedule entry that already exists and the errors that are worth revisiting.
 * It is a read-only projection: no slot is filled and no schedule is created
 * here, and the item key never reaches the payload.
 */
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { describe, it } from "node:test";
import {
  activityLookupFromEvidence,
  buildActivitySummary,
  buildActivitySummaryWithLookup,
  pageFromLocator,
} from "../../extensions/learning-os/activity-summary.ts";
import type { LearnerStore } from "../../src/core/controller.ts";
import type { Attempt, ExerciseState, SlotKind, Target } from "../../src/core/types.ts";
import { SqliteEvidenceStore } from "../../src/state/evidence-store.ts";
import { SqliteLearnerStore } from "../../src/state/learner-store.ts";

/** Readable fakes; never random-looking (S-103/S-131 notes). */
const SENTINEL_ANSWER = "GABARITO-SENTINELA-1450";
const SOURCE_ID = "livro";
const SOURCE_TITLE = "Biologia Geral";
const CHAPTER_TITLE = "Cloroplastos";
const TARGET_ID = "livro-cap2-aplicar";
const SESSION_ID = "s-fim";
const PREVIOUS_SESSION_ID = "s-anterior";
const REVIEW_AT = "2026-12-02T19:00:00.000Z";

function readingTarget(overrides: Partial<Target> = {}): Target {
  return {
    targetId: TARGET_ID,
    statement: `Aplicar os conceitos do capítulo 2: ${CHAPTER_TITLE}`,
    domainId: "reading.generic",
    domainVersion: "1.0.0",
    retention: "fluente",
    requiredSlots: ["closed_production", "new_item_execution", "later_retrieval"],
    hiddenCues: [],
    publicParameters: {
      sourceId: SOURCE_ID,
      chapterOrd: 2,
      category: "aplicar",
      itemId: "item-1",
    },
    discipline: SOURCE_TITLE,
    sourceIds: [SOURCE_ID],
    ...overrides,
  };
}

function attempt(target: Target, sessionId: string, itemId: string, ok: boolean, at: string): Attempt {
  return {
    attemptId: `${sessionId}-${itemId}`,
    targetId: target.targetId,
    sessionId,
    phase: "ClosedAttempt",
    itemId,
    production: ok ? "clorofila" : "glicose",
    values: { answer: ok ? "clorofila" : "glicose" },
    sourceVisibility: "hidden",
    hintLevel: "none",
    verification: { ok, fields: [], failedFields: ok ? [] : ["answer"] },
    createdAt: at,
  };
}

function slot(target: Target, sessionId: string, slotKind: SlotKind): ExerciseState["slots"][number] {
  return {
    targetId: target.targetId,
    slot: slotKind,
    attemptId: `${sessionId}-${slotKind}`,
    filledAt: "2026-12-02T18:00:00.000Z",
  };
}

function exercise(
  sessionId: string,
  target: Target,
  options: {
    attempts?: Attempt[];
    slots?: ExerciseState["slots"];
    schedule?: ExerciseState["schedule"];
  } = {},
): ExerciseState {
  return {
    sessionId,
    target,
    phase: "ClosedAttempt",
    sourceVisibility: "hidden",
    hintLevel: "none",
    currentItem: {
      itemId: target.publicParameters["itemId"] as string,
      publicParameters: target.publicParameters,
      kind: "original",
    },
    attempts: options.attempts ?? [],
    slots: options.slots ?? [],
    violations: [],
    lastDiagnosis: null,
    schedule: options.schedule ?? null,
    itemTainted: false,
    retrievalSessionId: null,
    rejectionStreak: 0,
    mode: "study",
    deadlineAt: null,
    submittedAt: null,
  };
}

function makePaths(): { dataDir: string; learnerDb: string; evidenceDb: string; cleanup(): void } {
  const dataDir = mkdtempSync(join(tmpdir(), "learning-os-activity-summary-"));
  return {
    dataDir,
    learnerDb: join(dataDir, "learner.sqlite"),
    evidenceDb: join(dataDir, "evidence.sqlite"),
    cleanup(): void {
      rmSync(dataDir, { recursive: true, force: true });
    },
  };
}

/**
 * The four closed attempts of the fixture: three right and one wrong, with the
 * wrong one third — the screen may say "Rever a pergunta 3".
 */
function seedAttempts(target: Target): Attempt[] {
  return [
    attempt(target, SESSION_ID, "item-1", true, "2026-12-02T18:01:00.000Z"),
    attempt(target, SESSION_ID, "item-2", true, "2026-12-02T18:02:00.000Z"),
    attempt(target, SESSION_ID, "item-3", false, "2026-12-02T18:03:00.000Z"),
    attempt(target, SESSION_ID, "item-4", true, "2026-12-02T18:04:00.000Z"),
  ];
}

describe("S-145 — activity summary", () => {
  it("reports only slots filled in this session", () => {
    const paths = makePaths();
    const target = readingTarget();
    const learner = new SqliteLearnerStore(paths.learnerDb);
    try {
      learner.save(
        exercise(PREVIOUS_SESSION_ID, target, {
          slots: [slot(target, PREVIOUS_SESSION_ID, "later_retrieval")],
        }),
      );
      learner.save(
        exercise(SESSION_ID, target, {
          attempts: seedAttempts(target),
          slots: [slot(target, SESSION_ID, "closed_production"), slot(target, SESSION_ID, "new_item_execution")],
          schedule: {
            targetId: target.targetId,
            question: "Qual pigmento capta a luz?",
            dueAt: REVIEW_AT,
            retrievals: 0,
            archived: false,
          },
        }),
      );

      const summary = buildActivitySummary(learner, target.targetId, SESSION_ID);

      assert.deepEqual(summary.slotsFilledNow, ["closed_production", "new_item_execution"]);
      assert.equal(summary.slotsFilledNow.includes("later_retrieval"), false);
      assert.equal(summary.correctClosed, 3);
      assert.equal(summary.attemptsClosed, 4);
    } finally {
      learner.close();
      paths.cleanup();
    }
  });

  it("nextReview comes from the schedule and is null for non-fluent targets", () => {
    const paths = makePaths();
    const fluent = readingTarget();
    const consultar = readingTarget({
      targetId: "livro-cap2-reconhecer",
      retention: "consultar",
      requiredSlots: ["closed_production"],
    });
    const schedule = {
      targetId: fluent.targetId,
      question: "Qual pigmento capta a luz?",
      dueAt: REVIEW_AT,
      retrievals: 0,
      archived: false,
    };
    const learner = new SqliteLearnerStore(paths.learnerDb);
    try {
      learner.save(exercise(SESSION_ID, fluent, { slots: [slot(fluent, SESSION_ID, "closed_production")], schedule }));
      learner.save(
        exercise("s-consultar", consultar, {
          slots: [slot(consultar, "s-consultar", "closed_production")],
          schedule: { ...schedule, targetId: consultar.targetId },
        }),
      );

      assert.equal(buildActivitySummary(learner, fluent.targetId, SESSION_ID).nextReview, REVIEW_AT);
      assert.equal(buildActivitySummary(learner, consultar.targetId, "s-consultar").nextReview, null);
    } finally {
      learner.close();
      paths.cleanup();
    }
  });

  it("errors carry the cited page and never the key", () => {
    const paths = makePaths();
    const target = readingTarget();
    const evidence = new SqliteEvidenceStore(paths.evidenceDb);
    let learner: SqliteLearnerStore | null = null;
    try {
      evidence.addSource({
        sourceId: SOURCE_ID,
        hash: "sha256:livro",
        role: "primary",
        authority: 1,
        lineage: "independent",
        title: SOURCE_TITLE,
        pages: 80,
      });
      evidence.addBlocks(SOURCE_ID, [
        { blockId: "p60", locator: "p. 60", verbatim: "O cloroplasto contém clorofila.", extractionConfidence: "high" },
        { blockId: "p61", locator: "p. 61, §1", verbatim: "A clorofila capta a luz.", extractionConfidence: "high" },
        { blockId: "p62", locator: "p. 62", verbatim: "A fotossíntese converte a luz.", extractionConfidence: "high" },
        { blockId: "p63", locator: "p. 63", verbatim: "A planta libera oxigênio.", extractionConfidence: "high" },
      ]);
      evidence.setChapters(SOURCE_ID, [
        { ord: 1, title: "A célula", startPage: 1, endPage: 10, origin: "manual" },
        { ord: 2, title: CHAPTER_TITLE, startPage: 60, endPage: 70, origin: "manual" },
      ]);
      const itemIds = ["item-1", "item-2", "item-3", "item-4"];
      const citationBlocks = ["p60", "p62", "p61", "p63"];
      evidence.addReadingItems(
        itemIds.map((itemId, index) => ({
          itemId,
          sourceId: SOURCE_ID,
          chapterOrd: 2,
          kind: "multiple_choice" as const,
          category: "aplicar" as const,
          prompt: `Pergunta ${index + 1}`,
          options: ["clorofila", "glicose"],
          key: { kind: "multiple_choice", answer: "clorofila", accepted: [SENTINEL_ANSWER] },
          citations: [{ blockId: citationBlocks[index] ?? "p60", quote: "A clorofila capta a luz" }],
          origin: "ai",
        })),
      );

      learner = new SqliteLearnerStore(paths.learnerDb);
      learner.save(
        exercise(SESSION_ID, target, {
          attempts: seedAttempts(target),
          slots: [slot(target, SESSION_ID, "closed_production"), slot(target, SESSION_ID, "new_item_execution")],
        }),
      );

      const summary = buildActivitySummaryWithLookup(
        learner,
        target.targetId,
        SESSION_ID,
        activityLookupFromEvidence(evidence),
      );

      assert.deepEqual(summary.errors, [{ itemId: "item-3", page: 61 }]);
      assert.deepEqual(summary.chapter, { ord: 2, title: CHAPTER_TITLE });
      assert.equal(summary.category, "aplicar");
      assert.equal(JSON.stringify(summary).includes(SENTINEL_ANSWER), false);
      assert.equal(JSON.stringify(summary).includes('"key"'), false);
      assert.equal(pageFromLocator("p. 61, §1"), 61);
    } finally {
      learner?.close();
      evidence.close();
      paths.cleanup();
    }
  });

  it("building a summary writes nothing", () => {
    const paths = makePaths();
    const target = readingTarget();
    const learner = new SqliteLearnerStore(paths.learnerDb);
    const reader = new DatabaseSync(paths.learnerDb, { readOnly: true });
    try {
      learner.save(
        exercise(SESSION_ID, target, {
          attempts: seedAttempts(target),
          slots: [slot(target, SESSION_ID, "closed_production"), slot(target, SESSION_ID, "new_item_execution")],
          schedule: {
            targetId: target.targetId,
            question: "Qual pigmento capta a luz?",
            dueAt: REVIEW_AT,
            retrievals: 0,
            archived: false,
          },
        }),
      );

      const before = tableSnapshot(reader);
      const guarded: LearnerStore = {
        load: (sessionId) => learner.load(sessionId),
        save: () => {
          throw new Error("the activity summary wrote an exercise");
        },
        appendHelpEvent: () => {
          throw new Error("the activity summary wrote a help event");
        },
      };

      const summary = buildActivitySummary(guarded, target.targetId, SESSION_ID);
      assert.equal(summary.targetId, target.targetId);
      assert.deepEqual(tableSnapshot(reader), before);
    } finally {
      reader.close();
      learner.close();
      paths.cleanup();
    }
  });
});

function tableSnapshot(db: DatabaseSync): Record<string, number> {
  const tables = db
    .prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%' ORDER BY name")
    .all() as { name: string }[];
  const counts: Record<string, number> = {};
  for (const table of tables) {
    const row = db.prepare(`SELECT COUNT(*) AS n FROM "${table.name}"`).get() as { n: number } | undefined;
    counts[table.name] = Number(row?.n ?? 0);
  }
  return counts;
}
