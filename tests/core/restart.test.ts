/**
 * S-14 — everything the controller needs survives a restart.
 *
 * `Harness.resume` must behave exactly like an uninterrupted harness: the
 * "item corrected under a hint" taint and an open retrieval sitting are
 * pedagogical state and live in the LearnerStore (AGENTS.md invariant 6). Every
 * `Attempt` records the phase and the item it was produced on, so later specs
 * decide from stored facts only.
 *
 * Each scenario runs against both stores. For SQLite, opening a new store
 * instance on the same file stands for a new process; for MemoryStore the same
 * store is kept and only the `Harness` is rebuilt.
 */
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { describe, it } from "node:test";

import { type Clock, Harness, type LearnerStore, MemoryStore } from "../../src/core/controller.ts";
import type { Target } from "../../src/core/types.ts";
import { crystallographyPack, expectedValues, readParameters } from "../../src/packs/crystallography/index.ts";
import { SqliteLearnerStore } from "../../src/state/learner-store.ts";

const target: Target = {
  targetId: "ponder-bragg-2theta",
  statement: "Calcular d_hkl cúbico e θ/2θ pela Lei de Bragg para Cu (111), λ = 0,1542 nm",
  domainId: crystallographyPack.id,
  domainVersion: crystallographyPack.version,
  retention: "fluente",
  requiredSlots: ["closed_production", "new_item_execution", "later_retrieval"],
  hiddenCues: [],
  publicParameters: { a_nm: 0.3615, hkl: [1, 1, 1], wavelength_nm: 0.1542, order: 1 },
};

let tick = 0;
const clock: Clock = {
  now: () => new Date(Date.UTC(2026, 10, 10, 12, 0, tick++)),
  id: () => `id-${tick++}`,
};

/** A submission the pack verifies as correct for the given public parameters. */
function answerFor(parameters: Readonly<Record<string, unknown>>): string {
  const expected = expectedValues(readParameters(parameters));
  return `d = ${expected.dhkl_nm.toFixed(4)} nm; theta = ${expected.theta_deg.toFixed(3)}; 2theta = ${expected.two_theta_deg.toFixed(3)}`;
}

const readTurn = () => ({
  phase: "Input" as const,
  actionKind: "read" as const,
  instruction: "Leia o bloco sobre a relação cúbica.",
  sourceVisibility: "visible" as const,
  hintLevel: "none" as const,
  diagnosis: null,
});

const attemptTurn = () => ({
  phase: "ClosedAttempt" as const,
  actionKind: "attempt" as const,
  instruction: "Apresente a conta com a fonte fechada.",
  sourceVisibility: "visible" as const,
  hintLevel: "none" as const,
  diagnosis: null,
});

const retryTurn = () => ({
  phase: "ClosedAttempt" as const,
  actionKind: "retry" as const,
  instruction: "Refaça a conta com a fonte fechada.",
  sourceVisibility: "hidden" as const,
  hintLevel: "none" as const,
  diagnosis: null,
});

const varyTurn = () => ({
  phase: "Vary" as const,
  actionKind: "vary" as const,
  instruction: "Resolva o novo item com a fonte fechada.",
  sourceVisibility: "hidden" as const,
  hintLevel: "none" as const,
  diagnosis: null,
});

const hintTurn = (hintLevel: "H0" | "H2", instruction: string) => ({
  phase: "Intervene" as const,
  actionKind: "hint" as const,
  instruction,
  sourceVisibility: "hidden" as const,
  hintLevel,
  diagnosis: "sem_execucao" as const,
});

/** begin → read → attempt: the source is closed and the original item is bound. */
function start(store: LearnerStore, sessionId: string): Harness {
  const h = Harness.begin(crystallographyPack, store, sessionId, target, clock);
  assert.equal(h.acceptTurn(readTurn()).status, "accepted");
  assert.equal(h.acceptTurn(attemptTurn()).status, "accepted");
  return h;
}

/** Wrong 2θ, H2 correction on the same item (fills nothing), leaving the item tainted. */
function driveToCorrectedNaive(h: Harness): void {
  const failed = h.submitAttempt("d = 0.2087 nm; theta = 21.68; 2theta = 41.361");
  assert.equal(failed.verification.ok, false);

  const hint = h.acceptTurn(hintTurn("H2", "Use a relação entre θ e o ângulo que o difratômetro reporta."));
  assert.equal(hint.status, "accepted");

  const corrected = h.submitAttempt(answerFor(h.snapshot().currentItem.publicParameters));
  assert.equal(corrected.verification.ok, true);
  assert.equal(corrected.slotFilled, null, "a correct answer under H2 fills nothing");
}

/** Lower the hint to H0 and open a fresh attempt on the same (tainted) item. */
function lowerHintToH0AndRetry(h: Harness): void {
  const hint = h.acceptTurn(hintTurn("H0", "Releia a relação de Bragg."));
  assert.equal(hint.status, "accepted");
  const retry = h.acceptTurn(retryTurn());
  assert.equal(retry.status, "accepted");
}

interface StoreFactory {
  readonly name: string;
  /**
   * Runs `run` with a function that opens a store. For SQLite every call opens a
   * new instance on the same temp file (a new process); for MemoryStore the same
   * store is reused and only the harness is rebuilt.
   */
  withStores(run: (open: () => LearnerStore) => void): void;
}

const storeFactories: readonly StoreFactory[] = [
  {
    name: "MemoryStore",
    withStores(run) {
      const store = new MemoryStore();
      run(() => store);
    },
  },
  {
    name: "SqliteLearnerStore",
    withStores(run) {
      const dir = mkdtempSync(join(tmpdir(), "learnos-restart-"));
      const path = join(dir, "learner.sqlite");
      const opened: SqliteLearnerStore[] = [];
      const open = (): LearnerStore => {
        const store = new SqliteLearnerStore(path);
        opened.push(store);
        return store;
      };
      try {
        run(open);
      } finally {
        for (const store of opened) store.close();
        rmSync(dir, { recursive: true, force: true });
      }
    },
  },
];

for (const factory of storeFactories) {
  describe(`restart (${factory.name})`, () => {
    it("after a correction under H2, lowering the hint to H0 does not let the same item fill closed_production, with or without a restart", () => {
      factory.withStores((open) => {
        // No restart: the in-memory taint already blocks the slot.
        const uninterrupted = start(open(), "s-uninterrupted");
        driveToCorrectedNaive(uninterrupted);
        lowerHintToH0AndRetry(uninterrupted);
        const last = uninterrupted.submitAttempt(answerFor(uninterrupted.snapshot().currentItem.publicParameters));
        assert.equal(last.verification.ok, true);
        assert.equal(last.slotFilled, null, "the item was corrected under a hint; no closed_production");
        assert.equal(
          uninterrupted.snapshot().slots.some((slot) => slot.slot === "closed_production"),
          false,
        );

        // Restart right before the last answer: resume must know the item is tainted.
        const beforeRestart = start(open(), "s-restart");
        driveToCorrectedNaive(beforeRestart);
        lowerHintToH0AndRetry(beforeRestart);

        const resumed = Harness.resume(crystallographyPack, open(), "s-restart", clock);
        assert.equal(resumed.snapshot().itemTainted, true, "the taint survives Harness.resume");
        const afterRestart = resumed.submitAttempt(answerFor(resumed.snapshot().currentItem.publicParameters));
        assert.equal(afterRestart.verification.ok, true);
        assert.equal(afterRestart.slotFilled, null, "the taint must also block the slot after a restart");
        assert.equal(
          resumed.snapshot().slots.some((slot) => slot.slot === "closed_production"),
          false,
        );
      });
    });

    it("vary clears the taint and the varied item fills new_item_execution after a restart", () => {
      factory.withStores((open) => {
        const h = start(open(), "s-vary");
        driveToCorrectedNaive(h);
        assert.equal(h.acceptTurn(varyTurn()).status, "accepted");

        const varied = h.snapshot().currentItem;
        const resumed = Harness.resume(crystallographyPack, open(), "s-vary", clock);
        assert.equal(resumed.snapshot().itemTainted, false, "vary clears the taint before the restart");
        assert.equal(resumed.snapshot().currentItem.itemId, varied.itemId);

        const outcome = resumed.submitAttempt(answerFor(resumed.snapshot().currentItem.publicParameters));
        assert.equal(outcome.verification.ok, true);
        assert.equal(outcome.slotFilled, "new_item_execution");
      });
    });

    it("an open retrieval sitting survives a restart and a correct unaided answer fills later_retrieval", () => {
      factory.withStores((open) => {
        const h = start(open(), "s-primary");
        const original = h.submitAttempt(answerFor(h.snapshot().currentItem.publicParameters));
        assert.equal(original.slotFilled, "closed_production");

        assert.equal(h.acceptTurn(varyTurn()).status, "accepted");
        const newItem = h.submitAttempt(answerFor(h.snapshot().currentItem.publicParameters));
        assert.equal(newItem.slotFilled, "new_item_execution");

        const due = new Date(Date.UTC(2026, 10, 12, 12, 0, 0));
        assert.equal(h.requestSchedule("Enuncie d_hkl e 2θ para o item atual.", due).ok, true);
        assert.equal(h.startRetrievalSession("r-2", due).ok, true);

        const resumed = Harness.resume(crystallographyPack, open(), "s-primary", clock);
        assert.equal(resumed.snapshot().retrievalSessionId, "r-2", "the sitting survives Harness.resume");

        // The retrieval asks the target statement: answered from the original item.
        const retrieved = resumed.submitAttempt(answerFor(target.publicParameters));
        assert.equal(retrieved.verification.ok, true);
        assert.equal(retrieved.slotFilled, "later_retrieval");
        assert.equal(resumed.snapshot().schedule?.retrievals, 1);
      });
    });

    it("every attempt records the phase and the item it was produced on", () => {
      factory.withStores((open) => {
        const h = start(open(), "s-phases");
        const originalId = h.snapshot().currentItem.itemId;
        assert.equal(
          h.submitAttempt(answerFor(h.snapshot().currentItem.publicParameters)).slotFilled,
          "closed_production",
        );

        assert.equal(h.acceptTurn(varyTurn()).status, "accepted");
        const variedId = h.snapshot().currentItem.itemId;
        assert.notEqual(variedId, originalId);
        assert.equal(
          h.submitAttempt(answerFor(h.snapshot().currentItem.publicParameters)).slotFilled,
          "new_item_execution",
        );

        const resumed = Harness.resume(crystallographyPack, open(), "s-phases", clock);
        const [closed, varied] = resumed.snapshot().attempts;
        assert.ok(closed);
        assert.ok(varied);
        assert.equal(closed.phase, "ClosedAttempt");
        assert.equal(closed.itemId, originalId);
        assert.equal(varied.phase, "Vary");
        assert.equal(varied.itemId, variedId);
      });
    });
  });
}

describe("restart (legacy database)", () => {
  it("a database written before migration 3 loads with itemTainted false, no retrieval sitting, and attempts on the original item", () => {
    // Literal copies of migrations 1 and 2: this file predates S-14 and must
    // keep loading after migration 3 runs.
    const migration1 = `
      CREATE TABLE IF NOT EXISTS exercises (
        session_id       TEXT PRIMARY KEY,
        target_json      TEXT NOT NULL,
        phase            TEXT NOT NULL,
        source_visibility TEXT NOT NULL,
        hint_level       TEXT NOT NULL,
        last_diagnosis   TEXT,
        rejection_streak INTEGER NOT NULL,
        updated_at       TEXT NOT NULL
      );

      CREATE TABLE IF NOT EXISTS attempts (
        attempt_id        TEXT PRIMARY KEY,
        session_id        TEXT NOT NULL,
        production        TEXT NOT NULL,
        values_json       TEXT NOT NULL,
        source_visibility TEXT NOT NULL,
        hint_level        TEXT NOT NULL,
        verification_json TEXT,
        diagnosis         TEXT,
        created_at        TEXT NOT NULL
      );
      CREATE INDEX IF NOT EXISTS attempts_by_session ON attempts (session_id);

      CREATE TABLE IF NOT EXISTS slots (
        session_id TEXT NOT NULL,
        slot       TEXT NOT NULL,
        attempt_id TEXT NOT NULL,
        filled_at  TEXT NOT NULL,
        PRIMARY KEY (session_id, slot)
      );

      CREATE TABLE IF NOT EXISTS violations (
        id         INTEGER PRIMARY KEY AUTOINCREMENT,
        session_id TEXT NOT NULL,
        code       TEXT NOT NULL,
        detail     TEXT NOT NULL,
        at         TEXT NOT NULL
      );
      CREATE INDEX IF NOT EXISTS violations_by_session ON violations (session_id);

      CREATE TABLE IF NOT EXISTS schedule (
        target_id  TEXT PRIMARY KEY,
        question   TEXT NOT NULL,
        due_at     TEXT NOT NULL,
        retrievals INTEGER NOT NULL,
        archived   INTEGER NOT NULL
      );
    `;
    const migration2 = `
      ALTER TABLE exercises ADD COLUMN current_item_json TEXT;
    `;

    const dir = mkdtempSync(join(tmpdir(), "learnos-legacy-"));
    const path = join(dir, "learner.sqlite");
    try {
      const legacy = new DatabaseSync(path);
      try {
        legacy.exec("CREATE TABLE migrations (version INTEGER PRIMARY KEY)");
        legacy.exec(migration1);
        legacy.exec(migration2);
        legacy.prepare("INSERT INTO migrations (version) VALUES (1)").run();
        legacy.prepare("INSERT INTO migrations (version) VALUES (2)").run();
        legacy
          .prepare(
            `INSERT INTO exercises
               (session_id, target_json, phase, source_visibility, hint_level, last_diagnosis, rejection_streak, updated_at)
             VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
          )
          .run("s-legacy", JSON.stringify(target), "Diagnose", "hidden", "none", null, 0, "2026-11-10T12:00:00.000Z");
        legacy
          .prepare(
            `INSERT INTO attempts
               (attempt_id, session_id, production, values_json, source_visibility, hint_level, verification_json, diagnosis, created_at)
             VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
          )
          .run(
            "a-legacy",
            "s-legacy",
            "d = 0.2087 nm; theta = 21.68; 2theta = 41.361",
            JSON.stringify({ dhkl_nm: 0.2087, theta_deg: 21.68, two_theta_deg: 41.361 }),
            "hidden",
            "none",
            null,
            null,
            "2026-11-10T12:00:00.000Z",
          );
      } finally {
        legacy.close();
      }

      const store = new SqliteLearnerStore(path);
      try {
        const loaded = store.load("s-legacy");
        assert.ok(loaded);
        assert.equal(loaded.itemTainted, false);
        assert.equal(loaded.retrievalSessionId, null);
        assert.equal(loaded.attempts.length, 1);
        assert.equal(loaded.attempts[0]?.phase, "ClosedAttempt");
        assert.equal(loaded.attempts[0]?.itemId, target.targetId);
      } finally {
        store.close();
      }
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
