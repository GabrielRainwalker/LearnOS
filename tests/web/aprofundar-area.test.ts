/**
 * S-160 — the Aprofundar area view.
 *
 * The subject list is the gate: a fluent target with every non-retrieval slot
 * filled opens a comparison (`/deepen <target>`), and a locked one shows why and
 * offers no comparison command. The view is read-only and opens no database
 * handle by itself, like every other area.
 */
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, it } from "node:test";

import type { ExerciseState, SlotKind, Target } from "../../src/core/types.ts";
import { SqliteEvidenceStore } from "../../src/state/evidence-store.ts";
import { SqliteLearnerStore } from "../../src/state/learner-store.ts";
import { ensureProfile, profilePaths } from "../../src/state/profiles.ts";
import type { AprofundarView } from "../../web/views/aprofundar.ts";
import { loadView } from "../../web/views.ts";

const UNLOCKED = "cmp-unlocked";
const LOCKED = "cmp-locked";

function target(targetId: string, retention: Target["retention"]): Target {
  return {
    targetId,
    statement: `Comparar as fontes de ${targetId}.`,
    domainId: "reading.generic",
    domainVersion: "1.0.0",
    retention,
    requiredSlots:
      retention === "fluente" ? ["closed_production", "new_item_execution", "later_retrieval"] : ["closed_production"],
    hiddenCues: [],
    publicParameters: { sourceId: "manual", chapterOrd: 1, category: "reconhecer", itemId: "manual-cap1-1" },
    discipline: "Difração",
    sourceIds: ["manual"],
  };
}

function exercise(sessionId: string, state: Target, slots: readonly SlotKind[]): ExerciseState {
  return {
    sessionId,
    target: state,
    phase: "ClosedAttempt",
    sourceVisibility: "hidden",
    hintLevel: "none",
    currentItem: { itemId: state.targetId, publicParameters: state.publicParameters, kind: "original" },
    attempts: [],
    slots: slots.map((slot) => ({
      targetId: state.targetId,
      slot,
      attemptId: `${sessionId}-${slot}`,
      filledAt: "2026-11-29T10:00:00.000Z",
    })),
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
}

describe("S-160 — Aprofundar area", () => {
  it("only unlocked subjects can open a comparison", () => {
    const dataDir = mkdtempSync(join(tmpdir(), "learning-os-s160-aprofundar-"));
    try {
      const paths = profilePaths(dataDir, "default");
      ensureProfile(paths);

      const unlocked = target(UNLOCKED, "fluente");
      const locked = target(LOCKED, "consultar");

      const learner = new SqliteLearnerStore(paths.learnerDb);
      try {
        learner.save(exercise("s160-unlocked", unlocked, ["closed_production", "new_item_execution"]));
        learner.save(exercise("s160-locked", locked, []));
      } finally {
        learner.close();
      }

      const evidence = new SqliteEvidenceStore(paths.evidenceDb);
      try {
        evidence.addSource({
          sourceId: "manual",
          hash: "sha256:manual",
          role: "primary",
          authority: 1,
          lineage: "independent",
          title: "Manual de XRD",
          pages: 10,
        });
        evidence.addBlocks("manual", [
          {
            blockId: "p1-1",
            locator: "p. 1, §1",
            verbatim: "A Lei de Bragg relaciona o ângulo de difração com o espaçamento entre planos.",
            extractionConfidence: "high",
          },
        ]);
      } finally {
        evidence.close();
      }

      const view = loadView(paths, "aprofundar", {
        catalog: { targets: [unlocked, locked], courses: [] },
      }) as AprofundarView;

      assert.equal(view.area, "aprofundar");
      assert.equal(view.selected, UNLOCKED, "the first unlocked subject opens by default");

      const open = view.subjects.find((subject) => subject.targetId === UNLOCKED);
      assert.ok(open, "the unlocked subject is listed");
      assert.equal(open.unlocked, true);
      assert.equal(open.comparisonOpen, true);
      assert.equal(open.reason, null);
      assert.ok(
        open.actions.some((action) => action.command === `/deepen ${UNLOCKED}`),
        "an unlocked subject can open a comparison",
      );

      const closed = view.subjects.find((subject) => subject.targetId === LOCKED);
      assert.ok(closed, "the locked subject is listed");
      assert.equal(closed.unlocked, false);
      assert.equal(closed.comparisonOpen, false);
      assert.match(closed.reason ?? "", /fluente|slots|em estudo/);
      assert.equal(
        closed.actions.some((action) => action.command.startsWith(`/deepen ${LOCKED}`)),
        false,
        "a locked subject never opens a comparison",
      );
      assert.equal(view.subjects[0]?.targetId, UNLOCKED, "unlocked subjects come before locked ones in the area");
    } finally {
      rmSync(dataDir, { recursive: true, force: true });
    }
  });
});
