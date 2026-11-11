/**
 * SQLite implementation of `LearnerStore` (docs/architecture/learner-state.md).
 *
 * The hot fields live in relational columns; the target and the verifier
 * payload are JSON because they are read as a whole and never queried.
 * `save` is a single transaction: a failed write leaves the previous state.
 */
import type { DatabaseSync, SQLOutputValue } from "node:sqlite";

import type { LearnerStore } from "../core/controller.ts";
import type {
  Attempt,
  Diagnosis,
  ExerciseState,
  HintLevel,
  Phase,
  ScheduleEntry,
  SlotKind,
  SlotRecord,
  SourceVisibility,
  Target,
  VerifyResult,
  Violation,
  ViolationCode,
} from "../core/types.ts";
import { openDatabase, withTransaction } from "./db.ts";

type Row = Record<string, SQLOutputValue>;

interface SessionSummary {
  sessionId: string;
  targetId: string;
  phase: Phase;
  updatedAt: string;
}

const ATTEMPT_COLUMNS =
  "attempt_id, production, values_json, source_visibility, hint_level, verification_json, diagnosis, created_at";

export class SqliteLearnerStore implements LearnerStore {
  private readonly db: DatabaseSync;

  /** `":memory:"` is allowed for tests. */
  constructor(path: string) {
    this.db = openDatabase(path);
  }

  load(sessionId: string): ExerciseState | null {
    const exercise = this.db
      .prepare(
        "SELECT target_json, phase, source_visibility, hint_level, last_diagnosis, rejection_streak FROM exercises WHERE session_id = ?",
      )
      .get(sessionId);
    if (!exercise) return null;

    const target = JSON.parse(String(exercise["target_json"])) as Target;
    const attempts = (this.db
      .prepare(`SELECT ${ATTEMPT_COLUMNS} FROM attempts WHERE session_id = ? ORDER BY rowid`)
      .all(sessionId) as Row[]).map((row) => hydrateAttempt(row, sessionId, target.targetId));

    const slots = (this.db
      .prepare("SELECT slot, attempt_id, filled_at FROM slots WHERE session_id = ? ORDER BY rowid")
      .all(sessionId) as Row[]).map(
      (row): SlotRecord => ({
        targetId: target.targetId,
        slot: String(row["slot"]) as SlotKind,
        attemptId: String(row["attempt_id"]),
        filledAt: String(row["filled_at"]),
      }),
    );

    const violations = (this.db
      .prepare("SELECT code, detail, at FROM violations WHERE session_id = ? ORDER BY id")
      .all(sessionId) as Row[]).map(
      (row): Violation => ({
        code: String(row["code"]) as ViolationCode,
        detail: String(row["detail"]),
        at: String(row["at"]),
      }),
    );

    const lastDiagnosis =
      exercise["last_diagnosis"] === null ? null : (String(exercise["last_diagnosis"]) as Diagnosis);

    return {
      sessionId,
      target,
      phase: String(exercise["phase"]) as Phase,
      sourceVisibility: String(exercise["source_visibility"]) as SourceVisibility,
      hintLevel: String(exercise["hint_level"]) as HintLevel,
      // S-11 will persist the live item; until then load restores the target's original item,
      // matching what Harness already does for a legacy state without `currentItem`.
      currentItem: {
        itemId: target.targetId,
        publicParameters: target.publicParameters,
        kind: "original",
      },
      attempts,
      slots,
      violations,
      lastDiagnosis,
      schedule: this.loadSchedule(target.targetId),
      rejectionStreak: Number(exercise["rejection_streak"]),
    };
  }

  save(state: ExerciseState): void {
    withTransaction(this.db, () => {
      const now = new Date().toISOString();
      this.db
        .prepare(
          `INSERT INTO exercises
             (session_id, target_json, phase, source_visibility, hint_level, last_diagnosis, rejection_streak, updated_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?)
           ON CONFLICT(session_id) DO UPDATE SET
             target_json = excluded.target_json,
             phase = excluded.phase,
             source_visibility = excluded.source_visibility,
             hint_level = excluded.hint_level,
             last_diagnosis = excluded.last_diagnosis,
             rejection_streak = excluded.rejection_streak,
             updated_at = excluded.updated_at`,
        )
        .run(
          state.sessionId,
          JSON.stringify(state.target),
          state.phase,
          state.sourceVisibility,
          state.hintLevel,
          state.lastDiagnosis,
          state.rejectionStreak,
          now,
        );

      // Children of this session are rewritten wholesale; the transaction makes
      // the delete + insert pair invisible to a concurrent reader on failure.
      this.db.prepare("DELETE FROM attempts WHERE session_id = ?").run(state.sessionId);
      this.db.prepare("DELETE FROM slots WHERE session_id = ?").run(state.sessionId);
      this.db.prepare("DELETE FROM violations WHERE session_id = ?").run(state.sessionId);

      const insertAttempt = this.db.prepare(
        `INSERT INTO attempts (attempt_id, session_id, production, values_json, source_visibility, hint_level, verification_json, diagnosis, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      );
      for (const attempt of state.attempts) {
        insertAttempt.run(
          attempt.attemptId,
          state.sessionId,
          attempt.production,
          JSON.stringify(attempt.values),
          attempt.sourceVisibility,
          attempt.hintLevel,
          attempt.verification ? JSON.stringify(attempt.verification) : null,
          attempt.diagnosis ?? null,
          attempt.createdAt,
        );
      }

      const insertSlot = this.db.prepare(
        "INSERT INTO slots (session_id, slot, attempt_id, filled_at) VALUES (?, ?, ?, ?)",
      );
      for (const slot of state.slots) {
        insertSlot.run(state.sessionId, slot.slot, slot.attemptId, slot.filledAt);
      }

      const insertViolation = this.db.prepare(
        "INSERT INTO violations (session_id, code, detail, at) VALUES (?, ?, ?, ?)",
      );
      for (const violation of state.violations) {
        insertViolation.run(state.sessionId, violation.code, violation.detail, violation.at);
      }

      this.db.prepare("DELETE FROM schedule WHERE target_id = ?").run(state.target.targetId);
      if (state.schedule) {
        this.db
          .prepare(
            "INSERT INTO schedule (target_id, question, due_at, retrievals, archived) VALUES (?, ?, ?, ?, ?)",
          )
          .run(
            state.schedule.targetId,
            state.schedule.question,
            state.schedule.dueAt,
            state.schedule.retrievals,
            state.schedule.archived ? 1 : 0,
          );
      }
    });
  }

  listSessions(): SessionSummary[] {
    return (this.db
      .prepare("SELECT session_id, target_json, phase, updated_at FROM exercises ORDER BY updated_at DESC, session_id")
      .all() as Row[]).map((row) => {
      const target = JSON.parse(String(row["target_json"])) as Target;
      return {
        sessionId: String(row["session_id"]),
        targetId: target.targetId,
        phase: String(row["phase"]) as Phase,
        updatedAt: String(row["updated_at"]),
      };
    });
  }

  close(): void {
    this.db.close();
  }

  private loadSchedule(targetId: string): ScheduleEntry | null {
    const row = this.db
      .prepare("SELECT target_id, question, due_at, retrievals, archived FROM schedule WHERE target_id = ?")
      .get(targetId);
    if (!row) return null;
    return {
      targetId: String(row["target_id"]),
      question: String(row["question"]),
      dueAt: String(row["due_at"]),
      retrievals: Number(row["retrievals"]),
      archived: Number(row["archived"]) !== 0,
    };
  }
}

function hydrateAttempt(row: Row, sessionId: string, targetId: string): Attempt {
  const verification = row["verification_json"] === null ? undefined : hydrateVerification(String(row["verification_json"]));
  const diagnosis = row["diagnosis"] === null ? undefined : (String(row["diagnosis"]) as Diagnosis);
  return {
    attemptId: String(row["attempt_id"]),
    targetId,
    sessionId,
    production: String(row["production"]),
    values: JSON.parse(String(row["values_json"])) as Readonly<Record<string, unknown>>,
    sourceVisibility: String(row["source_visibility"]) as SourceVisibility,
    hintLevel: String(row["hint_level"]) as HintLevel,
    ...(verification ? { verification } : {}),
    ...(diagnosis ? { diagnosis } : {}),
    createdAt: String(row["created_at"]),
  };
}

/**
 * JSON cannot express `undefined`: a missing observation is absent from the
 * stored object (or null, if it ever was). Rebuild the key as `undefined` so a
 * loaded state is deep-equal to the saved one (`observed: undefined` means "not
 * produced"; the harness and the fixture rely on that distinction).
 */
function hydrateVerification(json: string): VerifyResult {
  const parsed = JSON.parse(json) as VerifyResult;
  return {
    ok: parsed.ok,
    fields: parsed.fields.map((field) => ({
      field: field.field,
      expected: field.expected,
      observed: field.observed ?? undefined,
      tolerance: field.tolerance,
      ok: field.ok,
    })),
    failedFields: parsed.failedFields,
  };
}
