/**
 * SQLite implementation of `LearnerStore` (docs/architecture/learner-state.md).
 *
 * The hot fields live in relational columns; the target and the verifier
 * payload are JSON because they are read as a whole and never queried.
 * `save` is a single transaction: a failed write leaves the previous state.
 */
import { randomUUID } from "node:crypto";
import type { DatabaseSync, SQLOutputValue } from "node:sqlite";

import { type BudgetEvent, type BudgetLimits, DEFAULT_LIMITS } from "../core/budget.ts";
import type { LearnerStore } from "../core/controller.ts";
import type { ExamGap, ExamItemResult, ExamResult, ExamResultSummary } from "../core/exam.ts";
import type { GapEvent } from "../core/gaps.ts";
import {
  type InvestigationAction,
  type InvestigationAuthor,
  type InvestigationDecision,
  type InvestigationEntry,
  type InvestigationEntryKind,
  type InvestigationOutcome,
  type InvestigationPhase,
  type InvestigationSnapshot,
  recordLearnerText,
  takeInvestigationAction,
} from "../core/investigation.ts";
import {
  isUnaided,
  type RetentionPick,
  type RetentionPickFilter,
  type RetentionPickKind,
  type RetentionPickStatus,
  taintedAtProduction,
} from "../core/policy.ts";
import type { RecurrenceAttempt } from "../core/recurrence.ts";
import type { RemediationRecord, RemediationStatus } from "../core/remediation.ts";
import type { Contest, ContestStore } from "../core/reviews.ts";
import type { Routine, RoutineException } from "../core/routine.ts";
import type { RubricFeedback, RubricFeedbackStore } from "../core/rubric.ts";
import type {
  Attempt,
  CurrentItem,
  Diagnosis,
  ExerciseState,
  HelpEvent,
  HintLevel,
  Phase,
  ScheduleEntry,
  SessionMode,
  SlotKind,
  SlotRecord,
  SourceVisibility,
  Target,
  VerifyResult,
  Violation,
  ViolationCode,
} from "../core/types.ts";
import type { UsageRecord, UsageTotals, UsageTotalsQuery } from "../core/usage.ts";
import { dayKey, monthKey } from "../core/usage.ts";
import { openDatabase, withTransaction } from "./db.ts";
import type { ScanRecord } from "./scans.ts";

export type { RetentionPick, RetentionPickFilter, RetentionPickKind, RetentionPickStatus } from "../core/policy.ts";

type Row = Record<string, SQLOutputValue>;

interface SessionSummary {
  sessionId: string;
  targetId: string;
  phase: Phase;
  updatedAt: string;
}

/** A persisted exercise, as `/resume` needs it to reattach after a restart. */
export interface ExerciseSummary {
  sessionId: string;
  targetId: string;
  domainId: string;
  phase: Phase;
  updatedAt: string;
}

/** How an approved synthesis reached the learner (S-90). */
export type SynthesisExposureVia = "tool" | "command";

/** One read of an approved synthesis, bound to the study session that saw it. */
export interface SynthesisExposure {
  sessionId: string;
  synthesisId: string;
  version: number;
  at: string;
  via: SynthesisExposureVia;
}

/** What a read appends; the store timestamps the row. */
export interface SynthesisExposureInput {
  sessionId: string;
  synthesisId: string;
  version: number;
  via: SynthesisExposureVia;
}

/** A schedule entry that is due, with the exercise it belongs to. */
export interface DueRetrieval {
  /** Store session that holds the target's slots and attempts. */
  sessionId: string;
  target: Target;
  entry: ScheduleEntry;
}

/** A stored investigation (S-106). Investigations fill no mastery slot. */
export interface InvestigationRecord {
  investigationId: string;
  question: string;
  phase: InvestigationPhase;
  outcome: InvestigationOutcome | null;
  createdAt: string;
  closedAt: string | null;
}

/** One append-only investigation entry; `position` is the write order. */
export interface InvestigationEntryRecord extends InvestigationEntry {
  investigationId: string;
  position: number;
}

/** A refused tutor turn in an investigation, kept as an audit log. */
export interface InvestigationRefusal {
  investigationId: string;
  action: string;
  reason: string;
  at: string;
}

/** A transition either advances the investigation or names why it was refused. */
export type InvestigationResult =
  | { ok: true; investigation: InvestigationRecord }
  | { ok: false; errors: readonly string[] };

/** S-157 — the learner's choice on a video suggestion. It is never a mastery slot. */
export type VideoSuggestionStatus = "suggested" | "watched" | "dismissed";

/** What a suggestion stores: the segment, the target and the closed attempt it followed. */
export interface VideoSuggestionInput {
  suggestionId: string;
  targetId: string;
  attemptId: string;
  url: string;
  startSec: number;
  endSec: number;
  title: string;
}

/** A stored suggestion, with the decision it reached (if any). */
export interface VideoSuggestion extends VideoSuggestionInput {
  status: VideoSuggestionStatus;
  createdAt: string;
  decidedAt: string | null;
}

/** Narrows `listVideoSuggestions`; both fields are optional filters. */
export interface VideoSuggestionQuery {
  targetId?: string;
  attemptId?: string;
}

/** S-244 — a planned reading block as the learner store keeps it. */
export interface ReadingPlanBlock {
  startPage: number;
  endPage: number;
  title: string | null;
  readOnly: boolean;
}

export type ReadingPlanOrigin = "auto" | "tutor";
export type ReadingPlanStatus = "active" | "refused" | "superseded";

/** S-244 — one stored plan or refused proposal; history is append-only. */
export interface ReadingPlanRecord {
  sourceId: string;
  chapterOrd: number;
  version: number;
  origin: ReadingPlanOrigin;
  blocks: ReadingPlanBlock[];
  reason: string | null;
  status: ReadingPlanStatus;
  /** The validator's reasons for a refused plan; empty otherwise. */
  refusal: string[];
  /** How far the learner has read this chapter; read-only blocks up to here are done. */
  readThroughPage: number;
  /** Optional alias of `refusal`, for callers naming `refusal_json`. */
  readonly refusalReasons?: string[];
  createdAt: string;
}

/** What `recordReadingPlan` accepts; active plans supersede the previous one. */
export interface ReadingPlanInput {
  sourceId: string;
  chapterOrd: number;
  origin: ReadingPlanOrigin;
  blocks: readonly ReadingPlanBlock[];
  reason?: string | null;
  status?: "active" | "refused";
  refusal?: readonly string[];
  /** Alias accepted for callers that name the parsed `refusal_json` field. */
  refusalReasons?: readonly string[];
}

/** S-248 — what `recordRetentionPick` accepts; accepted picks start proposed. */
export interface RetentionPickInput {
  sourceId: string;
  chapterOrd: number;
  targetId: string;
  itemId: string;
  pointerPage: number;
  pointerLine: string;
  reason: string;
  kind: RetentionPickKind;
  status?: RetentionPickStatus;
  createdAt?: string;
  decidedAt?: string | null;
}

export type RetentionPickDecision = "confirmed" | "declined" | "retired";

const ATTEMPT_COLUMNS =
  "attempt_id, phase, item_id, production, values_json, source_visibility, hint_level, verification_json, diagnosis, item_tainted_at_production, retrieval_session_id, resumed_after_pause, created_at";

const VIDEO_SUGGESTION_COLUMNS =
  "id, target_id, attempt_id, url, start_s, end_s, title, status, created_at, decided_at";

/** Settings key of the course chosen by the learner (S-62). */
const CHOSEN_COURSE_KEY = "chosen_course";

/** S-242 — per-material cover choice, stored under `cover:<sourceId>`. */
const COVER_KEY_PREFIX = "cover:";

/** The cover choice the shelf and the cover route share: `page:<n>` or `simple`. */
export type CoverChoice = `page:${number}` | "simple";

/** Structured cover choice accepted by `setCoverChoice`. */
export type CoverChoiceInput = CoverChoice | { kind: "page"; page: number } | { kind: "simple" };

/** Budget settings (S-80); a missing key means the default of that period. */
const BUDGET_SESSION_KEY = "budget.sessionUsd";
const BUDGET_MONTH_KEY = "budget.monthUsd";

/** One optional feature exposed by S-131; unknown keys are refused by the web. */
export interface FeatureToggle {
  key: string;
  label: string;
  enabled: boolean;
}

interface FeatureToggleDefinition {
  key: string;
  label: string;
  defaultEnabled: boolean;
}

/**
 * The optional features the web may toggle. These are the only keys
 * `setFeatureToggle` accepts; everything else stays out of the settings table.
 */
const FEATURE_TOGGLES: readonly FeatureToggleDefinition[] = [
  { key: "feature.scanner", label: "Serviço de digitalização", defaultEnabled: false },
  { key: "feature.calendarSync", label: "Lembrete de sincronização do calendário", defaultEnabled: false },
  { key: "feature.routing", label: "Roteamento por fase", defaultEnabled: false },
  { key: "feature.budgetMonthlyWarning", label: "Aviso do limite mensal de orçamento", defaultEnabled: false },
  {
    key: "feature.keepRunningOnClose",
    label: "Continuar rodando quando eu fechar o navegador",
    defaultEnabled: false,
  },
];

export class SqliteLearnerStore implements LearnerStore, ContestStore, RubricFeedbackStore {
  private readonly db: DatabaseSync;

  /**
   * S-184 — a usage row that could not be written (the database was locked)
   * waits here. It is retried on the next write instead of being dropped: the
   * ledger is what the budget screen reads, so losing a row hides real spend.
   */
  private pendingUsage: UsageRecord[] = [];

  /** `":memory:"` is allowed for tests. */
  constructor(path: string) {
    this.db = openDatabase(path);
    // The contest log is a review concern owned by this store, not part of the
    // exercise snapshot: it is append-only and survives independently of a
    // target's save/load cycle. Created idempotently so older databases open.
    withTransaction(this.db, () => {
      this.db.exec(`
        CREATE TABLE IF NOT EXISTS contests (
          contest_id    TEXT PRIMARY KEY,
          session_id    TEXT NOT NULL,
          attempt_id    TEXT NOT NULL,
          kind          TEXT NOT NULL,
          justification TEXT NOT NULL,
          outcome       TEXT NOT NULL,
          rationale     TEXT,
          opened_at     TEXT NOT NULL,
          decided_at    TEXT
        );
        CREATE INDEX IF NOT EXISTS contests_by_session ON contests (session_id);

        -- S-99: formative rubric feedback. A grade is stored next to the answer
        -- it judged, never in the exercise snapshot: no attempt, slot or
        -- diagnosis changes because a model graded a text. Append-only, like
        -- the contests table, so it needs no migration number.
        CREATE TABLE IF NOT EXISTS rubric_feedback (
          feedback_id TEXT PRIMARY KEY,
          session_id  TEXT NOT NULL,
          target_id   TEXT NOT NULL,
          attempt_id  TEXT,
          rubric_id   TEXT NOT NULL,
          label       TEXT NOT NULL CHECK (label IN ('formativa','oficial')),
          total       REAL NOT NULL,
          max_points  REAL NOT NULL,
          scores_json TEXT NOT NULL,
          answer      TEXT NOT NULL,
          model       TEXT NOT NULL,
          created_at  TEXT NOT NULL
        );
        CREATE INDEX IF NOT EXISTS rubric_feedback_by_session ON rubric_feedback (session_id);

        CREATE TRIGGER IF NOT EXISTS rubric_feedback_no_update
        BEFORE UPDATE ON rubric_feedback
        BEGIN
          SELECT RAISE(ABORT, 'rubric_feedback is append-only');
        END;

        CREATE TRIGGER IF NOT EXISTS rubric_feedback_no_delete
        BEFORE DELETE ON rubric_feedback
        BEGIN
          SELECT RAISE(ABORT, 'rubric_feedback is append-only');
        END;
      `);
    });
  }

  load(sessionId: string): ExerciseState | null {
    const exercise = this.db
      .prepare(
        "SELECT target_json, phase, source_visibility, hint_level, last_diagnosis, rejection_streak, current_item_json, item_tainted, retrieval_session_id, mode, deadline_at, submitted_at, suspended_at FROM exercises WHERE session_id = ?",
      )
      .get(sessionId);
    if (!exercise) return null;

    const target = JSON.parse(String(exercise["target_json"])) as Target;
    const attempts = (
      this.db
        .prepare(`SELECT ${ATTEMPT_COLUMNS} FROM attempts WHERE session_id = ? ORDER BY rowid`)
        .all(sessionId) as Row[]
    ).map((row) => hydrateAttempt(row, sessionId, target.targetId));

    const slots = (
      this.db
        .prepare("SELECT slot, attempt_id, filled_at FROM slots WHERE session_id = ? ORDER BY rowid")
        .all(sessionId) as Row[]
    ).map(
      (row): SlotRecord => ({
        targetId: target.targetId,
        slot: String(row["slot"]) as SlotKind,
        attemptId: String(row["attempt_id"]),
        filledAt: String(row["filled_at"]),
      }),
    );

    const violations = (
      this.db
        .prepare("SELECT code, detail, at FROM violations WHERE session_id = ? ORDER BY id")
        .all(sessionId) as Row[]
    ).map(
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
      // Rows written before S-11 (NULL column) predate `currentItem`: the learner
      // is still on the target's original item.
      currentItem:
        exercise["current_item_json"] === null
          ? {
              itemId: target.targetId,
              publicParameters: target.publicParameters,
              kind: "original",
            }
          : (JSON.parse(String(exercise["current_item_json"])) as CurrentItem),
      attempts,
      slots,
      violations,
      lastDiagnosis,
      schedule: this.loadSchedule(target.targetId),
      // Rows written before S-14 carry the migration default: no taint, no open
      // retrieval sitting.
      itemTainted: Number(exercise["item_tainted"]) !== 0,
      retrievalSessionId: exercise["retrieval_session_id"] === null ? null : String(exercise["retrieval_session_id"]),
      rejectionStreak: Number(exercise["rejection_streak"]),
      // Rows written before S-102 carry the migration default: study, no exam.
      mode: String(exercise["mode"] ?? "study") as SessionMode,
      deadlineAt: exercise["deadline_at"] === null ? null : String(exercise["deadline_at"]),
      submittedAt: exercise["submitted_at"] === null ? null : String(exercise["submitted_at"]),
      // S-231: absent on rows that were not suspended, so old states stay equal.
      ...(exercise["suspended_at"] === null || exercise["suspended_at"] === undefined
        ? {}
        : { suspendedAt: String(exercise["suspended_at"]) }),
    } as ExerciseState;
  }

  /** S-231: stores (or clears, with null) when the exercise row was suspended. */
  setSuspendedAt(sessionId: string, suspendedAt: string | null): void {
    this.db.prepare("UPDATE exercises SET suspended_at = ? WHERE session_id = ?").run(suspendedAt, sessionId);
  }

  /** S-231: the row's last activity timestamp, read without loading the state. */
  exerciseUpdatedAt(sessionId: string): string | null {
    const row = this.db.prepare("SELECT updated_at FROM exercises WHERE session_id = ?").get(sessionId);
    return row === undefined || row["updated_at"] === null ? null : String(row["updated_at"]);
  }

  save(state: ExerciseState): void {
    // S-184 — any write is an opportunity to drain a usage row that met a lock.
    this.flushPendingUsage();
    withTransaction(this.db, () => {
      const now = new Date().toISOString();
      this.db
        .prepare(
          `INSERT INTO exercises
             (session_id, target_json, phase, source_visibility, hint_level, last_diagnosis, rejection_streak, current_item_json, item_tainted, retrieval_session_id, mode, deadline_at, submitted_at, updated_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
           ON CONFLICT(session_id) DO UPDATE SET
             target_json = excluded.target_json,
             phase = excluded.phase,
             source_visibility = excluded.source_visibility,
             hint_level = excluded.hint_level,
             last_diagnosis = excluded.last_diagnosis,
             rejection_streak = excluded.rejection_streak,
             current_item_json = excluded.current_item_json,
             item_tainted = excluded.item_tainted,
             retrieval_session_id = excluded.retrieval_session_id,
             mode = excluded.mode,
             deadline_at = excluded.deadline_at,
             submitted_at = excluded.submitted_at,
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
          JSON.stringify(state.currentItem),
          state.itemTainted ? 1 : 0,
          state.retrievalSessionId,
          state.mode ?? "study",
          state.deadlineAt ?? null,
          state.submittedAt ?? null,
          now,
        );

      // Children of this session are rewritten wholesale; the transaction makes
      // the delete + insert pair invisible to a concurrent reader on failure.
      this.db.prepare("DELETE FROM attempts WHERE session_id = ?").run(state.sessionId);
      this.db.prepare("DELETE FROM slots WHERE session_id = ?").run(state.sessionId);
      this.db.prepare("DELETE FROM violations WHERE session_id = ?").run(state.sessionId);

      const insertAttempt = this.db.prepare(
        `INSERT INTO attempts (attempt_id, session_id, phase, item_id, production, values_json, source_visibility, hint_level, verification_json, diagnosis, item_tainted_at_production, retrieval_session_id, resumed_after_pause, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      );
      for (const attempt of state.attempts) {
        const resumedAfterPause = attempt.resumedAfterPause;
        insertAttempt.run(
          attempt.attemptId,
          state.sessionId,
          attempt.phase,
          attempt.itemId,
          attempt.production,
          JSON.stringify(attempt.values),
          attempt.sourceVisibility,
          attempt.hintLevel,
          attempt.verification ? JSON.stringify(attempt.verification) : null,
          attempt.diagnosis ?? null,
          attempt.itemTaintedAtProduction === undefined ? null : attempt.itemTaintedAtProduction ? 1 : 0,
          attempt.retrievalSessionId ?? null,
          resumedAfterPause === true ? 1 : null,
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
          .prepare("INSERT INTO schedule (target_id, question, due_at, retrievals, archived) VALUES (?, ?, ?, ?, ?)")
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
    return (
      this.db
        .prepare(
          "SELECT session_id, target_json, phase, updated_at FROM exercises ORDER BY updated_at DESC, session_id",
        )
        .all() as Row[]
    ).map((row) => {
      const target = JSON.parse(String(row["target_json"])) as Target;
      return {
        sessionId: String(row["session_id"]),
        targetId: target.targetId,
        phase: String(row["phase"]) as Phase,
        updatedAt: String(row["updated_at"]),
      };
    });
  }

  /** Most recently updated exercises first; `/resume` asks for just the latest. */
  listExercises(limit: number): ExerciseSummary[] {
    return (
      this.db
        .prepare(
          "SELECT session_id, target_json, phase, updated_at FROM exercises ORDER BY updated_at DESC, session_id LIMIT ?",
        )
        .all(limit) as Row[]
    ).map((row) => {
      const target = JSON.parse(String(row["target_json"])) as Target;
      return {
        sessionId: String(row["session_id"]),
        targetId: target.targetId,
        domainId: target.domainId,
        phase: String(row["phase"]) as Phase,
        updatedAt: String(row["updated_at"]),
      };
    });
  }

  /**
   * Schedule entries whose next retrieval is due (`dueAt <= now`) and that are
   * not archived, each joined to the exercise that holds its slots. ISO strings
   * in UTC compare correctly as text.
   */
  due(now: Date): DueRetrieval[] {
    const rows = this.db
      .prepare(
        "SELECT target_id, question, due_at, retrievals, archived FROM schedule WHERE archived = 0 AND due_at <= ? ORDER BY due_at, target_id",
      )
      .all(now.toISOString()) as Row[];
    if (rows.length === 0) return [];

    const byTarget = new Map<string, { sessionId: string; target: Target }>();
    for (const row of this.db
      .prepare("SELECT session_id, target_json FROM exercises ORDER BY updated_at DESC, session_id")
      .all() as Row[]) {
      const target = JSON.parse(String(row["target_json"])) as Target;
      if (!byTarget.has(target.targetId)) {
        byTarget.set(target.targetId, { sessionId: String(row["session_id"]), target });
      }
    }

    const due: DueRetrieval[] = [];
    for (const row of rows) {
      const targetId = String(row["target_id"]);
      const bound = byTarget.get(targetId);
      if (!bound) continue;
      due.push({
        sessionId: bound.sessionId,
        target: bound.target,
        entry: {
          targetId,
          question: String(row["question"]),
          dueAt: String(row["due_at"]),
          retrievals: Number(row["retrievals"]),
          archived: Number(row["archived"]) !== 0,
        },
      });
    }
    return due;
  }

  // ---- exam results (S-119) ------------------------------------------------

  /**
   * Inserts one submitted simulation. Idempotent on `examId`: a repeated report
   * (submit, deadline, reattached session) keeps the first durable row.
   */
  recordExamResult(result: ExamResult): void {
    const now = new Date().toISOString();
    this.db
      .prepare(
        `INSERT INTO exam_results
           (exam_id, bank_id, profile_id, started_at, submitted_at, minutes, n, skills_filter_json,
            correct, total, pending, items_json, report_text, mode, gaps_json, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT(exam_id) DO NOTHING`,
      )
      .run(
        result.examId,
        result.bankId,
        result.profileId,
        result.startedAt,
        result.submittedAt,
        result.minutes,
        result.n,
        result.skillsFilter === null ? null : JSON.stringify(result.skillsFilter),
        result.correct,
        result.total,
        result.pending,
        JSON.stringify(result.items),
        result.reportText,
        result.mode ?? "simulation",
        serializeGaps(result),
        now,
        now,
      );
  }

  /** Replaces an already stored row; S-122 uses it after a regrade. */
  updateExamResult(result: ExamResult): void {
    this.db
      .prepare(
        `UPDATE exam_results
            SET bank_id = ?, profile_id = ?, started_at = ?, submitted_at = ?, minutes = ?, n = ?,
                skills_filter_json = ?, correct = ?, total = ?, pending = ?, items_json = ?,
                report_text = ?, mode = ?, gaps_json = ?, updated_at = ?
          WHERE exam_id = ?`,
      )
      .run(
        result.bankId,
        result.profileId,
        result.startedAt,
        result.submittedAt,
        result.minutes,
        result.n,
        result.skillsFilter === null ? null : JSON.stringify(result.skillsFilter),
        result.correct,
        result.total,
        result.pending,
        JSON.stringify(result.items),
        result.reportText,
        result.mode ?? "simulation",
        serializeGaps(result),
        new Date().toISOString(),
        result.examId,
      );
  }

  /** Submitted simulations, newest first; `limit` and `bankId` narrow the list. */
  listExamResults(opts: { limit?: number; bankId?: string } = {}): ExamResultSummary[] {
    const clauses: string[] = [];
    const params: Array<string | number> = [];
    if (opts.bankId !== undefined) {
      clauses.push("bank_id = ?");
      params.push(opts.bankId);
    }
    const where = clauses.length === 0 ? "" : ` WHERE ${clauses.join(" AND ")}`;
    const limit = opts.limit === undefined ? -1 : Math.max(0, Math.floor(opts.limit));
    const rows = this.db
      .prepare(
        `SELECT exam_id, bank_id, profile_id, started_at, submitted_at, minutes, n, correct, total, pending,
                mode, gaps_json
           FROM exam_results${where}
          ORDER BY submitted_at DESC, rowid DESC
          LIMIT ?`,
      )
      .all(...params, limit) as Row[];
    return rows.map((row) => ({
      examId: String(row["exam_id"]),
      bankId: String(row["bank_id"]),
      profileId: row["profile_id"] === null ? null : String(row["profile_id"]),
      startedAt: String(row["started_at"]),
      submittedAt: String(row["submitted_at"]),
      minutes: Number(row["minutes"]),
      n: Number(row["n"]),
      correct: Number(row["correct"]),
      total: Number(row["total"]),
      pending: Number(row["pending"]),
      mode: readExamMode(row["mode"]),
      gaps: hydrateGaps(row["gaps_json"]),
    }));
  }

  /** One stored simulation with its per-question items and report, or null. */
  getExamResult(examId: string): ExamResult | null {
    const row = this.db
      .prepare(
        `SELECT exam_id, bank_id, profile_id, started_at, submitted_at, minutes, n, skills_filter_json,
                correct, total, pending, items_json, report_text, mode, gaps_json
           FROM exam_results
          WHERE exam_id = ?`,
      )
      .get(examId);
    return row ? hydrateExamResult(row) : null;
  }

  close(): void {
    this.flushPendingUsage();
    if (this.pendingUsage.length > 0) {
      console.warn(
        `Learning_OS: ${this.pendingUsage.length} registro(s) de uso do modelo não puderam ser gravados antes de fechar.`,
      );
    }
    this.db.close();
  }

  // ---- settings (S-62) -----------------------------------------------------

  /** Course chosen in `/course`; null when the learner follows no course yet. */
  getChosenCourse(): string | null {
    const row = this.db.prepare("SELECT value FROM settings WHERE key = ?").get(CHOSEN_COURSE_KEY);
    return row === undefined ? null : String(row["value"]);
  }

  setChosenCourse(courseId: string): void {
    this.db
      .prepare(
        `INSERT INTO settings (key, value) VALUES (?, ?)
         ON CONFLICT(key) DO UPDATE SET value = excluded.value`,
      )
      .run(CHOSEN_COURSE_KEY, courseId);
  }

  /**
   * S-242 — the cover choice of one material. Missing or malformed values fall
   * back to page 1; `simple` asks the shelf for the typographic cover.
   */
  coverChoice(sourceId: string): CoverChoice {
    const row = this.db.prepare("SELECT value FROM settings WHERE key = ?").get(`${COVER_KEY_PREFIX}${sourceId}`);
    return row === undefined ? "page:1" : parseCoverChoice(String(row["value"]));
  }

  /** S-242 — stores `simple` or `page:<n>` for one material. */
  setCoverChoice(sourceId: string, choice: CoverChoiceInput): void {
    requireNonEmpty(sourceId, "sourceId");
    const value = normalizeCoverChoice(choice);
    this.db
      .prepare(
        `INSERT INTO settings (key, value) VALUES (?, ?)
         ON CONFLICT(key) DO UPDATE SET value = excluded.value`,
      )
      .run(`${COVER_KEY_PREFIX}${sourceId}`, value);
  }

  /** S-131: the known optional features and whether the learner enabled each. */
  listFeatureToggles(): FeatureToggle[] {
    const rows = this.db.prepare("SELECT key, value FROM settings WHERE key LIKE 'feature.%'").all() as Row[];
    const stored = new Map<string, string>();
    for (const row of rows) stored.set(String(row["key"]), String(row["value"]));
    return FEATURE_TOGGLES.map((feature) => {
      const value = stored.get(feature.key);
      return {
        key: feature.key,
        label: feature.label,
        enabled: value === undefined ? feature.defaultEnabled : value === "true" || value === "1",
      };
    });
  }

  /** S-131: writes one known optional feature; false means the key is not known. */
  setFeatureToggle(key: string, enabled: boolean): boolean {
    const known = FEATURE_TOGGLES.some((feature) => feature.key === key);
    if (!known) return false;
    this.db
      .prepare(
        `INSERT INTO settings (key, value) VALUES (?, ?)
         ON CONFLICT(key) DO UPDATE SET value = excluded.value`,
      )
      .run(key, enabled ? "true" : "false");
    return true;
  }

  /**
   * The union of filled slots across every stored session of each target. Read
   * from the exercises and their slots; never from a transcript (invariant 6).
   */
  filledSlotsByTarget(): Map<string, SlotKind[]> {
    const rows = this.db
      .prepare(
        `SELECT exercises.target_json AS target_json, slots.slot AS slot
           FROM exercises
           JOIN slots ON slots.session_id = exercises.session_id
          ORDER BY exercises.rowid, slots.rowid`,
      )
      .all() as Row[];

    const byTarget = new Map<string, SlotKind[]>();
    for (const row of rows) {
      const target = JSON.parse(String(row["target_json"])) as Target;
      const slots = byTarget.get(target.targetId) ?? [];
      const slot = String(row["slot"]) as SlotKind;
      if (!slots.includes(slot)) slots.push(slot);
      byTarget.set(target.targetId, slots);
    }
    return byTarget;
  }

  // ---- routine (S-94) ------------------------------------------------------

  /** The active profile's routine, or null when the learner has not set one. */
  getRoutine(): Routine | null {
    const row = this.db.prepare("SELECT json FROM routine WHERE id = 1").get();
    if (row === undefined) return null;
    return JSON.parse(String(row["json"])) as Routine;
  }

  /** Replaces the whole routine; the single row makes a half write impossible. */
  setRoutine(routine: Routine): void {
    this.db
      .prepare(
        `INSERT INTO routine (id, json) VALUES (1, ?)
         ON CONFLICT(id) DO UPDATE SET json = excluded.json`,
      )
      .run(JSON.stringify(routine));
  }

  /** Every one-day exception, in local date order. */
  routineExceptions(): RoutineException[] {
    return (this.db.prepare("SELECT date, json FROM routine_exceptions ORDER BY date").all() as Row[]).map((row) => {
      const stored = JSON.parse(String(row["json"])) as RoutineException;
      return { date: String(row["date"]), slots: stored.slots };
    });
  }

  /** Adds an exception for one date, replacing a previous one for the same date. */
  setRoutineException(exception: RoutineException): void {
    this.db
      .prepare(
        `INSERT INTO routine_exceptions (date, json) VALUES (?, ?)
         ON CONFLICT(date) DO UPDATE SET json = excluded.json`,
      )
      .run(exception.date, JSON.stringify(exception));
  }

  // ---- help events (S-102) -------------------------------------------------

  /** Appends one help received in diagnostic training. There is no update or delete counterpart. */
  appendHelpEvent(event: HelpEvent): void {
    this.db
      .prepare("INSERT INTO help_events (session_id, at, kind, hint_level) VALUES (?, ?, ?, ?)")
      .run(event.sessionId, event.at, event.kind, event.hintLevel);
  }

  /** Every help of one session, in the order it was received. */
  listHelpEvents(sessionId: string): HelpEvent[] {
    return (
      this.db
        .prepare("SELECT session_id, at, kind, hint_level FROM help_events WHERE session_id = ? ORDER BY id")
        .all(sessionId) as Row[]
    ).map(
      (row): HelpEvent => ({
        sessionId: String(row["session_id"]),
        at: String(row["at"]),
        kind: String(row["kind"]) as HelpEvent["kind"],
        hintLevel: String(row["hint_level"]) as HintLevel,
      }),
    );
  }

  // ---- budget settings and events (S-80) -----------------------------------

  /** The limits stored in `settings`; a missing or invalid key means the default. */
  getBudgetLimits(): BudgetLimits {
    return {
      sessionUsd: this.budgetSetting(BUDGET_SESSION_KEY, DEFAULT_LIMITS.sessionUsd),
      monthUsd: this.budgetSetting(BUDGET_MONTH_KEY, DEFAULT_LIMITS.monthUsd),
    };
  }

  /** Writes both keys together, so a half-applied change never reaches a check. */
  setBudgetLimits(limits: BudgetLimits): void {
    withTransaction(this.db, () => {
      const write = this.db.prepare(
        `INSERT INTO settings (key, value) VALUES (?, ?)
         ON CONFLICT(key) DO UPDATE SET value = excluded.value`,
      );
      write.run(BUDGET_SESSION_KEY, String(limits.sessionUsd));
      write.run(BUDGET_MONTH_KEY, String(limits.monthUsd));
    });
  }

  /** Appends one audit event. There is deliberately no update or delete counterpart. */
  appendBudgetEvent(event: BudgetEvent): void {
    this.db
      .prepare(
        `INSERT INTO budget_events (at, kind, period, spent_usd, limit_usd, detail)
         VALUES (?, ?, ?, ?, ?, ?)`,
      )
      .run(event.at, event.kind, event.period, event.spentUsd, event.limitUsd, event.detail);
  }

  /** The append-only audit log, in the order it was written. */
  listBudgetEvents(): BudgetEvent[] {
    return (
      this.db
        .prepare("SELECT at, kind, period, spent_usd, limit_usd, detail FROM budget_events ORDER BY id")
        .all() as Row[]
    ).map(
      (row): BudgetEvent => ({
        at: String(row["at"]),
        kind: String(row["kind"]) as BudgetEvent["kind"],
        period: String(row["period"]) as BudgetEvent["period"],
        spentUsd: row["spent_usd"] === null ? null : Number(row["spent_usd"]),
        limitUsd: row["limit_usd"] === null ? null : Number(row["limit_usd"]),
        detail: row["detail"] === null ? null : String(row["detail"]),
      }),
    );
  }

  private budgetSetting(key: string, fallback: number): number {
    const row = this.db.prepare("SELECT value FROM settings WHERE key = ?").get(key);
    if (row === undefined) return fallback;
    const value = Number(row["value"]);
    return Number.isFinite(value) && value >= 0 ? value : fallback;
  }

  // ---- scans (S-91) --------------------------------------------------------

  /**
   * Registers a file that `storeScan` already copied into the profile. The
   * lifecycle starts at `stored`; only `setScanTranscription` and `confirmScan`
   * move it forward.
   */
  addScan(scan: Omit<ScanRecord, "status" | "transcription" | "confirmedText">): void {
    this.db
      .prepare(
        `INSERT INTO scans
           (scan_id, session_id, file, sha256, bytes, mime, original_name, status,
            transcription, confirmed_text, created_at, confirmed_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, 'stored', NULL, NULL, ?, NULL)`,
      )
      .run(
        scan.scanId,
        scan.sessionId,
        scan.file,
        scan.sha256,
        scan.bytes,
        scan.mime,
        scan.originalName,
        scan.createdAt,
      );
  }

  /** One scan by id, or null when it was never stored. */
  getScan(scanId: string): ScanRecord | null {
    const row = this.db
      .prepare(
        `SELECT scan_id, session_id, file, sha256, bytes, mime, original_name, status,
                transcription, confirmed_text, created_at
           FROM scans
          WHERE scan_id = ?`,
      )
      .get(scanId);
    return row ? hydrateScan(row) : null;
  }

  /**
   * Stores the transcription the learner is about to confirm. A scan that is
   * already confirmed is evidence and never changes; replacing the pending
   * transcription (S-92's `/scan edit`) keeps it `transcribed`.
   */
  setScanTranscription(scanId: string, transcription: string): void {
    const result = this.db
      .prepare(
        `UPDATE scans
            SET transcription = ?, status = 'transcribed'
          WHERE scan_id = ? AND status IN ('stored', 'transcribed')`,
      )
      .run(transcription, scanId);
    if (Number(result.changes) === 0) {
      throw new Error(`A digitalização '${scanId}' não existe ou já foi confirmada: o texto não muda.`);
    }
  }

  /** `transcribed → confirmed`; only a pending transcription can be confirmed. */
  confirmScan(scanId: string, text: string): void {
    const result = this.db
      .prepare(
        `UPDATE scans
            SET status = 'confirmed', confirmed_text = ?, confirmed_at = ?
          WHERE scan_id = ? AND status = 'transcribed'`,
      )
      .run(text, new Date().toISOString(), scanId);
    if (Number(result.changes) === 0) {
      throw new Error(`A digitalização '${scanId}' não tem transcrição pendente para confirmar.`);
    }
  }

  // ---- synthesis exposures (S-90) ------------------------------------------

  /** Appends one read of an approved synthesis. There is deliberately no update or delete counterpart. */
  recordSynthesisExposure(exposure: SynthesisExposureInput): void {
    if (!Number.isInteger(exposure.version) || exposure.version < 1) {
      throw new Error("a synthesis exposure needs a positive integer version.");
    }
    this.db
      .prepare(
        `INSERT INTO synthesis_exposures (session_id, synthesis_id, version, at, via)
         VALUES (?, ?, ?, ?, ?)`,
      )
      .run(exposure.sessionId, exposure.synthesisId, exposure.version, new Date().toISOString(), exposure.via);
  }

  /** Every exposure of one study session, in the order it was read. */
  synthesisExposures(sessionId: string): SynthesisExposure[] {
    return (
      this.db
        .prepare(
          `SELECT session_id, synthesis_id, version, at, via
             FROM synthesis_exposures
            WHERE session_id = ?
            ORDER BY id`,
        )
        .all(sessionId) as Row[]
    ).map(
      (row): SynthesisExposure => ({
        sessionId: String(row["session_id"]),
        synthesisId: String(row["synthesis_id"]),
        version: Number(row["version"]),
        at: String(row["at"]),
        via: String(row["via"]) as SynthesisExposureVia,
      }),
    );
  }

  // ---- model usage ledger (S-78) -------------------------------------------

  /** Appends one assistant message. There is deliberately no update or delete counterpart. */
  recordModelUsage(record: UsageRecord): void {
    this.pendingUsage.push(record);
    this.flushPendingUsage();
  }

  /** Retries every queued usage row in order; keeps the rest on a later failure. */
  private flushPendingUsage(): void {
    while (this.pendingUsage.length > 0) {
      const next = this.pendingUsage[0];
      if (next === undefined) return;
      try {
        this.insertUsage(next);
        this.pendingUsage.shift();
      } catch (error) {
        // The row stays in memory for the next write; the warning keeps the
        // loss visible instead of silently under-reporting the budget.
        console.warn(
          `Learning_OS: não foi possível registrar o uso do modelo (${messageOf(error)}); nova tentativa no próximo registro.`,
        );
        return;
      }
    }
  }

  private insertUsage(record: UsageRecord): void {
    this.db
      .prepare(
        `INSERT INTO model_usage
           (at, session_id, task, provider, model, input_tokens, output_tokens,
            cache_read_tokens, cache_write_tokens, cost_usd)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        record.at,
        record.sessionId,
        record.task,
        record.provider,
        record.model,
        record.inputTokens,
        record.outputTokens,
        record.cacheReadTokens,
        record.cacheWriteTokens,
        record.costUsd,
      );
  }

  /**
   * Totals over the ledger, narrowed by session, local day and local month.
   * Day and month are compared in `timeZone`, so a request late at night in
   * São Paulo belongs to the learner's day even though its `at` is the next
   * UTC day.
   */
  usageTotals(query: UsageTotalsQuery, timeZone: string): UsageTotals {
    const rows = this.db
      .prepare("SELECT at, session_id, input_tokens, output_tokens, cost_usd FROM model_usage ORDER BY id")
      .all() as Row[];

    const totals: UsageTotals = {
      requests: 0,
      inputTokens: 0,
      outputTokens: 0,
      costUsd: 0,
      unpricedRequests: 0,
    };
    for (const row of rows) {
      const at = String(row["at"]);
      const rowSessionId = row["session_id"] === null ? null : String(row["session_id"]);
      if (query.sessionId !== undefined && rowSessionId !== query.sessionId) continue;
      if (query.day !== undefined && dayKey(at, timeZone) !== query.day) continue;
      if (query.month !== undefined && monthKey(at, timeZone) !== query.month) continue;

      totals.requests += 1;
      totals.inputTokens += Number(row["input_tokens"]);
      totals.outputTokens += Number(row["output_tokens"]);
      if (row["cost_usd"] === null || row["cost_usd"] === undefined) {
        totals.unpricedRequests += 1;
      } else {
        totals.costUsd += Number(row["cost_usd"]);
      }
    }
    // Binary floating point would otherwise turn 0.01 + 0.005 into 0.015000…1.
    totals.costUsd = Math.round(totals.costUsd * 1e12) / 1e12;
    return totals;
  }

  // ---- recurrence (S-70) ---------------------------------------------------

  /**
   * Every attempt produced in a closed phase (`ClosedAttempt` or `Vary`), with
   * the skills its target carried at that time. `unaided` follows the same rule
   * as slot crediting — hint `none`/`H0` and an item not tainted at production —
   * and `contestedUpheld` comes from the append-only contest log (S-08).
   */
  closedAttemptsForRecurrence(): RecurrenceAttempt[] {
    const rows = this.db
      .prepare(
        `SELECT attempts.attempt_id, attempts.session_id, attempts.phase, attempts.item_id,
                attempts.production, attempts.values_json, attempts.source_visibility,
                attempts.hint_level, attempts.verification_json, attempts.diagnosis,
                attempts.item_tainted_at_production, attempts.retrieval_session_id,
                attempts.created_at, exercises.target_json
           FROM attempts
           JOIN exercises ON exercises.session_id = attempts.session_id
          ORDER BY attempts.session_id, attempts.rowid`,
      )
      .all() as Row[];

    const bySession = new Map<string, { target: Target; attempts: Attempt[] }>();
    for (const row of rows) {
      const sessionId = String(row["session_id"]);
      const target = JSON.parse(String(row["target_json"])) as Target;
      const bucket = bySession.get(sessionId) ?? { target, attempts: [] };
      bucket.attempts.push(hydrateAttempt(row, sessionId, target.targetId));
      bySession.set(sessionId, bucket);
    }

    const upheld = new Set(
      (this.db.prepare("SELECT attempt_id FROM contests WHERE outcome = 'upheld'").all() as Row[]).map((row) =>
        String(row["attempt_id"]),
      ),
    );

    const closed: RecurrenceAttempt[] = [];
    for (const [sessionId, bucket] of bySession) {
      bucket.attempts.forEach((attempt, index) => {
        if (attempt.phase !== "ClosedAttempt" && attempt.phase !== "Vary") return;
        closed.push({
          attemptId: attempt.attemptId,
          sessionId,
          targetId: bucket.target.targetId,
          skills: bucket.target.skills ?? [],
          diagnosis: attempt.diagnosis ?? null,
          unaided: isUnaided(attempt.hintLevel) && !taintedAtProduction(bucket.attempts, index),
          contestedUpheld: upheld.has(attempt.attemptId),
          at: attempt.createdAt,
        });
      });
    }
    return closed;
  }

  // ---- gap events (S-72) ---------------------------------------------------

  /**
   * The append-only gap log, in the order it was written. Events are never
   * updated or deleted (learner migration 0006 enforces it at the table too).
   */
  listGapEvents(): GapEvent[] {
    return (
      this.db
        .prepare("SELECT at, kind, skill, diagnosis, reason, attempt_ids_json FROM gap_events ORDER BY id")
        .all() as Row[]
    ).map(
      (row): GapEvent => ({
        at: String(row["at"]),
        kind: String(row["kind"]) as GapEvent["kind"],
        skill: String(row["skill"]),
        diagnosis: String(row["diagnosis"]) as GapEvent["diagnosis"],
        reason: String(row["reason"]) as GapEvent["reason"],
        attemptIds: JSON.parse(String(row["attempt_ids_json"])) as string[],
      }),
    );
  }

  /** Appends one event. There is deliberately no update or delete counterpart. */
  appendGapEvent(event: GapEvent): void {
    this.db
      .prepare(
        "INSERT INTO gap_events (at, kind, skill, diagnosis, reason, attempt_ids_json) VALUES (?, ?, ?, ?, ?, ?)",
      )
      .run(event.at, event.kind, event.skill, event.diagnosis, event.reason, JSON.stringify(event.attemptIds));
  }

  // ---- remediations (S-73) -------------------------------------------------

  /** Every remediation ever opened, in insertion order. */
  listRemediations(): RemediationRecord[] {
    return (
      this.db
        .prepare(
          `SELECT remediation_id, skill, diagnosis, from_target_id, derived_json, gap_attempt_ids_json,
                  session_id, status, opened_at, closed_at
             FROM remediations
            ORDER BY rowid`,
        )
        .all() as Row[]
    ).map(hydrateRemediation);
  }

  /** One remediation by id, or null when it was never opened. */
  getRemediation(remediationId: string): RemediationRecord | null {
    const row = this.db
      .prepare(
        `SELECT remediation_id, skill, diagnosis, from_target_id, derived_json, gap_attempt_ids_json,
                session_id, status, opened_at, closed_at
           FROM remediations
          WHERE remediation_id = ?`,
      )
      .get(remediationId);
    return row ? hydrateRemediation(row) : null;
  }

  /** Inserts a remediation or replaces the open one with the same id. */
  saveRemediation(remediation: RemediationRecord): void {
    this.db
      .prepare(
        `INSERT INTO remediations
           (remediation_id, skill, diagnosis, from_target_id, derived_json, gap_attempt_ids_json,
            session_id, status, opened_at, closed_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT(remediation_id) DO UPDATE SET
           skill = excluded.skill,
           diagnosis = excluded.diagnosis,
           from_target_id = excluded.from_target_id,
           derived_json = excluded.derived_json,
           gap_attempt_ids_json = excluded.gap_attempt_ids_json,
           session_id = excluded.session_id,
           status = excluded.status,
           opened_at = excluded.opened_at,
           closed_at = excluded.closed_at`,
      )
      .run(
        remediation.remediationId,
        remediation.skill,
        remediation.diagnosis,
        remediation.fromTargetId,
        JSON.stringify(remediation.derived),
        JSON.stringify(remediation.gapAttemptIds),
        remediation.sessionId,
        remediation.status,
        remediation.openedAt,
        remediation.closedAt,
      );
  }

  /**
   * Marks a remediation passed. The derived target and the supporting gap
   * attempts are evidence and stay exactly as stored; only the lifecycle
   * columns change, and only from `open`.
   */
  markRemediationPassed(remediationId: string, closedAt: string): void {
    this.db
      .prepare(
        `UPDATE remediations
            SET status = 'passed', closed_at = ?
          WHERE remediation_id = ? AND status = 'open'`,
      )
      .run(closedAt, remediationId);
  }

  /**
   * Every item id the learner attempted on `targetId`, across all sessions,
   * including items derived from it (a remediation microlesson).
   */
  attemptedItemIds(targetId: string): string[] {
    const rows = this.db
      .prepare(
        `SELECT exercises.target_json AS target_json, attempts.item_id AS item_id
           FROM attempts
           JOIN exercises ON exercises.session_id = attempts.session_id
          ORDER BY attempts.rowid`,
      )
      .all() as Row[];

    const ids = new Set<string>();
    for (const row of rows) {
      const target = JSON.parse(String(row["target_json"])) as Target;
      if (target.targetId === targetId || target.lineage?.from === targetId) {
        ids.add(String(row["item_id"]));
      }
    }
    return [...ids];
  }

  // ---- video suggestions (S-157) -------------------------------------------

  /**
   * Stores at most one suggestion per attempt. A second call for the same
   * attempt returns the row already stored: the card is offered once, and a
   * repeated render never duplicates it.
   */
  addVideoSuggestion(input: VideoSuggestionInput): VideoSuggestion {
    requireNonEmpty(input.suggestionId, "suggestionId");
    requireNonEmpty(input.targetId, "targetId");
    requireNonEmpty(input.attemptId, "attemptId");
    requireNonEmpty(input.title, "title");
    requireHttpsUrl(input.url);
    if (!Number.isInteger(input.startSec) || !Number.isInteger(input.endSec) || input.startSec < 0) {
      throw new Error("a video suggestion needs whole seconds with 0 ≤ start < end.");
    }
    if (input.endSec <= input.startSec) {
      throw new Error("a video suggestion needs 0 ≤ start < end.");
    }

    this.db
      .prepare(
        `INSERT INTO video_suggestions
           (id, target_id, attempt_id, url, start_s, end_s, title, status, created_at, decided_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, 'suggested', ?, NULL)
         ON CONFLICT(attempt_id) DO NOTHING`,
      )
      .run(
        input.suggestionId,
        input.targetId,
        input.attemptId,
        input.url,
        input.startSec,
        input.endSec,
        input.title,
        new Date().toISOString(),
      );

    const row = this.db
      .prepare(`SELECT ${VIDEO_SUGGESTION_COLUMNS} FROM video_suggestions WHERE attempt_id = ?`)
      .get(input.attemptId);
    if (!row) throw new Error(`video suggestion for attempt '${input.attemptId}' was not stored`);
    return hydrateVideoSuggestion(row);
  }

  /**
   * Records the learner's choice once. `watched` is an exposure and `dismissed`
   * closes the card; neither touches a slot or a schedule. A decided suggestion
   * is evidence and never flips to another status.
   */
  decideVideoSuggestion(suggestionId: string, status: "watched" | "dismissed"): VideoSuggestion {
    const current = this.requireVideoSuggestion(suggestionId);
    if (current.status === status) return current;
    if (current.status !== "suggested") {
      throw new Error(`video suggestion '${suggestionId}' was already ${current.status}.`);
    }
    this.db
      .prepare(
        `UPDATE video_suggestions
            SET status = ?, decided_at = ?
          WHERE id = ? AND status = 'suggested'`,
      )
      .run(status, new Date().toISOString(), suggestionId);
    return this.requireVideoSuggestion(suggestionId);
  }

  /** Every stored suggestion, oldest first, optionally narrowed by target or attempt. */
  listVideoSuggestions(query: VideoSuggestionQuery = {}): VideoSuggestion[] {
    const clauses: string[] = [];
    const params: string[] = [];
    if (query.targetId !== undefined) {
      clauses.push("target_id = ?");
      params.push(query.targetId);
    }
    if (query.attemptId !== undefined) {
      clauses.push("attempt_id = ?");
      params.push(query.attemptId);
    }
    const where = clauses.length === 0 ? "" : ` WHERE ${clauses.join(" AND ")}`;
    return (
      this.db
        .prepare(`SELECT ${VIDEO_SUGGESTION_COLUMNS} FROM video_suggestions${where} ORDER BY created_at, rowid`)
        .all(...params) as Row[]
    ).map(hydrateVideoSuggestion);
  }

  private requireVideoSuggestion(suggestionId: string): VideoSuggestion {
    const row = this.db
      .prepare(`SELECT ${VIDEO_SUGGESTION_COLUMNS} FROM video_suggestions WHERE id = ?`)
      .get(suggestionId);
    if (!row) throw new Error(`unknown video suggestion '${suggestionId}'`);
    return hydrateVideoSuggestion(row);
  }

  // ---- reading plans (S-244) ------------------------------------------------

  /** The one active plan of a source chapter, or null when none was accepted. */
  activeReadingPlan(sourceId: string, chapterOrd: number): ReadingPlanRecord | null {
    const row = this.db
      .prepare(
        `SELECT source_id, chapter_ord, version, origin, blocks_json, reason, status, refusal_json, read_through_page, created_at
           FROM reading_plans
          WHERE source_id = ? AND chapter_ord = ? AND status = 'active'
          ORDER BY version DESC
          LIMIT 1`,
      )
      .get(sourceId, chapterOrd);
    return row ? hydrateReadingPlan(row) : null;
  }

  /**
   * S-244 — records how far the learner has read a chapter, advancing only the
   * active plan and never moving the mark backwards.
   */
  markReadThrough(sourceId: string, chapterOrd: number, page: number): void {
    requireNonEmpty(sourceId, "sourceId");
    if (!Number.isInteger(chapterOrd) || chapterOrd < 1) {
      throw new Error(`reading plan needs chapterOrd as a positive integer, got ${chapterOrd}`);
    }
    if (!Number.isInteger(page) || page < 0) {
      throw new Error(`read-through page must be a non-negative integer, got ${page}`);
    }
    this.db
      .prepare(
        `UPDATE reading_plans
            SET read_through_page = MAX(COALESCE(read_through_page, 0), ?)
          WHERE source_id = ? AND chapter_ord = ? AND status = 'active'`,
      )
      .run(page, sourceId, chapterOrd);
  }

  /**
   * Records a plan. An active plan supersedes the chapter's previous active
   * plan and receives the next version; a refused proposal is kept with its
   * reasons and leaves the active plan untouched.
   */
  recordReadingPlan(input: ReadingPlanInput): ReadingPlanRecord {
    requireNonEmpty(input.sourceId, "sourceId");
    if (!Number.isInteger(input.chapterOrd) || input.chapterOrd < 1) {
      throw new Error(`reading plan needs chapterOrd as a positive integer, got ${input.chapterOrd}`);
    }
    if (input.origin !== "auto" && input.origin !== "tutor") {
      throw new Error(`reading plan origin must be 'auto' or 'tutor', got '${String(input.origin)}'`);
    }
    const status = input.status ?? "active";
    if (status !== "active" && status !== "refused") {
      throw new Error(`reading plan status must be 'active' or 'refused', got '${String(status)}'`);
    }
    if (!Array.isArray(input.blocks)) throw new Error("reading plan needs a blocks array");
    const blocks: ReadingPlanBlock[] = input.blocks.map((block, index) => {
      if (!block || typeof block !== "object") throw new Error(`reading plan block ${index + 1} is invalid`);
      if (!Number.isInteger(block.startPage) || !Number.isInteger(block.endPage) || block.endPage < block.startPage) {
        throw new Error(`reading plan block ${index + 1} has invalid page bounds`);
      }
      if (typeof block.readOnly !== "boolean") {
        throw new Error(`reading plan block ${index + 1} needs readOnly as a boolean`);
      }
      if (block.title !== null && typeof block.title !== "string") {
        throw new Error(`reading plan block ${index + 1} needs title as a string or null`);
      }
      return {
        startPage: block.startPage,
        endPage: block.endPage,
        title: block.title,
        readOnly: block.readOnly,
      };
    });
    const refusal = [...(input.refusal ?? input.refusalReasons ?? [])].map((reason) => String(reason));
    const reason = typeof input.reason === "string" && input.reason.trim() !== "" ? input.reason.trim() : null;
    const createdAt = new Date().toISOString();
    let version = 0;
    let readThroughPage = 0;

    withTransaction(this.db, () => {
      const previous = this.db
        .prepare(
          `SELECT read_through_page
             FROM reading_plans
            WHERE source_id = ? AND chapter_ord = ? AND status = 'active'
            ORDER BY version DESC
            LIMIT 1`,
        )
        .get(input.sourceId, input.chapterOrd);
      readThroughPage = previous === undefined ? 0 : Number(previous["read_through_page"] ?? 0);
      const maxRow = this.db
        .prepare(
          "SELECT COALESCE(MAX(version), 0) AS version FROM reading_plans WHERE source_id = ? AND chapter_ord = ?",
        )
        .get(input.sourceId, input.chapterOrd);
      version = Number(maxRow?.["version"] ?? 0) + 1;
      if (status === "active") {
        this.db
          .prepare(
            `UPDATE reading_plans
                SET status = 'superseded'
              WHERE source_id = ? AND chapter_ord = ? AND status = 'active'`,
          )
          .run(input.sourceId, input.chapterOrd);
      }
      this.db
        .prepare(
          `INSERT INTO reading_plans
             (source_id, chapter_ord, version, origin, blocks_json, reason, status, refusal_json,
              read_through_page, created_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        )
        .run(
          input.sourceId,
          input.chapterOrd,
          version,
          input.origin,
          JSON.stringify(blocks),
          reason,
          status,
          status === "refused" ? JSON.stringify(refusal) : null,
          readThroughPage,
          createdAt,
        );
    });

    const row = this.db
      .prepare(
        `SELECT source_id, chapter_ord, version, origin, blocks_json, reason, status, refusal_json, read_through_page, created_at
           FROM reading_plans
          WHERE source_id = ? AND chapter_ord = ? AND version = ?`,
      )
      .get(input.sourceId, input.chapterOrd, version);
    if (!row) throw new Error("reading plan was not stored");
    return hydrateReadingPlan(row);
  }

  // ---- selective retention picks (S-248) -----------------------------------

  /** S-248 — picks narrowed by source, chapter, target, item and/or status. */
  retentionPicks(filter: RetentionPickFilter = {}): RetentionPick[] {
    const clauses: string[] = [];
    const params: Array<string | number> = [];
    if (filter.sourceId !== undefined) {
      clauses.push("source_id = ?");
      params.push(filter.sourceId);
    }
    if (filter.chapterOrd !== undefined) {
      clauses.push("chapter_ord = ?");
      params.push(filter.chapterOrd);
    }
    if (filter.targetId !== undefined) {
      clauses.push("target_id = ?");
      params.push(filter.targetId);
    }
    if (filter.itemId !== undefined) {
      clauses.push("item_id = ?");
      params.push(filter.itemId);
    }
    if (filter.status !== undefined) {
      clauses.push("status = ?");
      params.push(filter.status);
    }
    const where = clauses.length === 0 ? "" : ` WHERE ${clauses.join(" AND ")}`;
    return (
      this.db
        .prepare(
          `SELECT source_id, chapter_ord, target_id, item_id, pointer_page, pointer_line,
                  reason, kind, status, created_at, decided_at
             FROM retention_picks${where}
            ORDER BY created_at, rowid`,
        )
        .all(...params) as Row[]
    ).map(hydrateRetentionPick);
  }

  /** S-248 — stores a pick, proposed by default; repeated item ids update the row. */
  recordRetentionPick(input: RetentionPickInput): RetentionPick {
    requireNonEmpty(input.sourceId, "sourceId");
    if (!Number.isInteger(input.chapterOrd) || input.chapterOrd < 1) {
      throw new Error(`retention pick needs chapterOrd as a positive integer, got ${input.chapterOrd}`);
    }
    requireNonEmpty(input.targetId, "targetId");
    requireNonEmpty(input.itemId, "itemId");
    requireNonEmpty(input.reason, "reason");
    if (!Number.isInteger(input.pointerPage) || input.pointerPage < 0) {
      throw new Error(`retention pick needs pointerPage as a non-negative integer, got ${input.pointerPage}`);
    }
    const pointerLine = input.pointerLine.trim().slice(0, 120);
    if (pointerLine === "") throw new Error("retention pick needs a non-empty pointerLine");
    if (input.kind !== "central" && input.kind !== "prerequisite" && input.kind !== "repair") {
      throw new Error(`retention pick kind must be central, prerequisite or repair, got '${String(input.kind)}'`);
    }
    const status = input.status ?? "proposed";
    if (status !== "proposed" && status !== "confirmed" && status !== "declined" && status !== "retired") {
      throw new Error(`retention pick status is invalid: '${String(status)}'`);
    }
    const createdAt = input.createdAt ?? new Date().toISOString();
    const decidedAt = status === "proposed" ? null : (input.decidedAt ?? new Date().toISOString());
    this.db
      .prepare(
        `INSERT INTO retention_picks
           (source_id, chapter_ord, target_id, item_id, pointer_page, pointer_line,
            reason, kind, status, created_at, decided_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT(source_id, chapter_ord, item_id) DO UPDATE SET
           target_id = excluded.target_id,
           pointer_page = excluded.pointer_page,
           pointer_line = excluded.pointer_line,
           reason = excluded.reason,
           kind = excluded.kind,
           status = excluded.status,
           created_at = excluded.created_at,
           decided_at = excluded.decided_at`,
      )
      .run(
        input.sourceId.trim(),
        input.chapterOrd,
        input.targetId.trim(),
        input.itemId.trim(),
        input.pointerPage,
        pointerLine,
        input.reason.trim(),
        input.kind,
        status,
        createdAt,
        decidedAt,
      );
    return this.requireRetentionPick(input.sourceId.trim(), input.chapterOrd, input.itemId.trim());
  }

  /** S-248 — records the learner's (or recovery's) decision on one pick. */
  decideRetentionPick(
    sourceId: string,
    chapterOrd: number,
    itemId: string,
    status: RetentionPickDecision,
  ): RetentionPick {
    if (status !== "confirmed" && status !== "declined" && status !== "retired") {
      throw new Error(`retention pick decision must be confirmed, declined or retired, got '${String(status)}'`);
    }
    const current = this.requireRetentionPick(sourceId, chapterOrd, itemId);
    if (current.status === status) return current;
    const decidedAt = new Date().toISOString();
    this.db
      .prepare(
        `UPDATE retention_picks
            SET status = ?, decided_at = ?
          WHERE source_id = ? AND chapter_ord = ? AND item_id = ?`,
      )
      .run(status, decidedAt, sourceId, chapterOrd, itemId);
    return this.requireRetentionPick(sourceId, chapterOrd, itemId);
  }

  private requireRetentionPick(sourceId: string, chapterOrd: number, itemId: string): RetentionPick {
    const row = this.db
      .prepare(
        `SELECT source_id, chapter_ord, target_id, item_id, pointer_page, pointer_line,
                reason, kind, status, created_at, decided_at
           FROM retention_picks
          WHERE source_id = ? AND chapter_ord = ? AND item_id = ?`,
      )
      .get(sourceId, chapterOrd, itemId);
    if (!row) throw new Error(`unknown retention pick '${itemId}' in chapter ${chapterOrd} of '${sourceId}'`);
    return hydrateRetentionPick(row);
  }

  // ---- contest history (S-08) ---------------------------------------------

  saveContest(contest: Contest): void {
    this.db
      .prepare(
        `INSERT INTO contests
           (contest_id, session_id, attempt_id, kind, justification, outcome, rationale, opened_at, decided_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT(contest_id) DO UPDATE SET
           kind = excluded.kind,
           justification = excluded.justification,
           outcome = excluded.outcome,
           rationale = excluded.rationale,
           decided_at = excluded.decided_at`,
      )
      .run(
        contest.contestId,
        contest.sessionId,
        contest.attemptId,
        contest.kind,
        contest.justification,
        contest.outcome,
        contest.rationale,
        contest.openedAt,
        contest.decidedAt,
      );
  }

  getContest(contestId: string): Contest | null {
    const row = this.db
      .prepare(
        "SELECT contest_id, session_id, attempt_id, kind, justification, outcome, rationale, opened_at, decided_at FROM contests WHERE contest_id = ?",
      )
      .get(contestId);
    return row ? hydrateContest(row) : null;
  }

  /** Insertion order: a review history reads in the order it was written. */
  listContests(sessionId: string): Contest[] {
    return (
      this.db
        .prepare(
          "SELECT contest_id, session_id, attempt_id, kind, justification, outcome, rationale, opened_at, decided_at FROM contests WHERE session_id = ? ORDER BY rowid",
        )
        .all(sessionId) as Row[]
    ).map(hydrateContest);
  }

  // ---- rubric feedback (S-99) ---------------------------------------------

  /** Appends one grade. There is deliberately no update or delete counterpart. */
  addRubricFeedback(feedback: RubricFeedback): void {
    this.db
      .prepare(
        `INSERT INTO rubric_feedback
           (feedback_id, session_id, target_id, attempt_id, rubric_id, label, total, max_points,
            scores_json, answer, model, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        feedback.feedbackId,
        feedback.sessionId,
        feedback.targetId,
        feedback.attemptId,
        feedback.rubricId,
        feedback.label,
        feedback.total,
        feedback.max,
        JSON.stringify(feedback.scores),
        feedback.answer,
        feedback.model,
        feedback.createdAt,
      );
  }

  /** The append-only feedback log, oldest first; `sessionId` narrows it. */
  listRubricFeedback(sessionId?: string): RubricFeedback[] {
    const sql =
      sessionId === undefined
        ? "SELECT feedback_id, session_id, target_id, attempt_id, rubric_id, label, total, max_points, scores_json, answer, model, created_at FROM rubric_feedback ORDER BY rowid"
        : "SELECT feedback_id, session_id, target_id, attempt_id, rubric_id, label, total, max_points, scores_json, answer, model, created_at FROM rubric_feedback WHERE session_id = ? ORDER BY rowid";
    const rows = (sessionId === undefined ? this.db.prepare(sql).all() : this.db.prepare(sql).all(sessionId)) as Row[];
    return rows.map(hydrateRubricFeedback);
  }

  // ---- investigations (S-106) ----------------------------------------------

  /** Starts an investigation in `formulate` and records its question as entry 0. */
  openInvestigation(question: string, at: string, investigationId: string = randomUUID()): InvestigationRecord {
    const text = question.trim();
    if (text.length === 0) throw new Error("an investigation needs a question");
    withTransaction(this.db, () => {
      this.db
        .prepare(
          `INSERT INTO investigations (id, question, phase, outcome, created_at, closed_at)
           VALUES (?, ?, 'formulate', NULL, ?, NULL)`,
        )
        .run(investigationId, text, at);
      this.db
        .prepare(
          `INSERT INTO investigation_entries (investigation_id, position, kind, author, text, at)
           VALUES (?, 0, 'question', 'learner', ?, ?)`,
        )
        .run(investigationId, text, at);
    });
    return this.requireInvestigation(investigationId);
  }

  /** The investigation open in the profile; `closed` investigations are history. */
  activeInvestigation(): InvestigationRecord | null {
    const row = this.db
      .prepare(
        `SELECT id, question, phase, outcome, created_at, closed_at
           FROM investigations
          WHERE phase <> 'closed'
          ORDER BY rowid DESC
          LIMIT 1`,
      )
      .get();
    return row ? hydrateInvestigation(row) : null;
  }

  /** One investigation by id, or null when it was never started. */
  getInvestigation(investigationId: string): InvestigationRecord | null {
    const row = this.db
      .prepare(
        `SELECT id, question, phase, outcome, created_at, closed_at
           FROM investigations
          WHERE id = ?`,
      )
      .get(investigationId);
    return row ? hydrateInvestigation(row) : null;
  }

  /** Every investigation ever started, oldest first. */
  listInvestigations(): InvestigationRecord[] {
    return (
      this.db
        .prepare(
          `SELECT id, question, phase, outcome, created_at, closed_at
             FROM investigations
            ORDER BY rowid`,
        )
        .all() as Row[]
    ).map(hydrateInvestigation);
  }

  /** The append-only entries of one investigation, in write order. */
  listInvestigationEntries(investigationId: string): InvestigationEntryRecord[] {
    return (
      this.db
        .prepare(
          `SELECT investigation_id, position, kind, author, text, at
             FROM investigation_entries
            WHERE investigation_id = ?
            ORDER BY position`,
        )
        .all(investigationId) as Row[]
    ).map(hydrateInvestigationEntry);
  }

  /** The append-only refusal log of one investigation, oldest first. */
  listInvestigationRefusals(investigationId: string): InvestigationRefusal[] {
    return (
      this.db
        .prepare(
          `SELECT investigation_id, action, reason, at
             FROM investigation_refusals
            WHERE investigation_id = ?
            ORDER BY id`,
        )
        .all(investigationId) as Row[]
    ).map((row) => ({
      investigationId: String(row["investigation_id"]),
      action: String(row["action"]),
      reason: String(row["reason"]),
      at: String(row["at"]),
    }));
  }

  /** Appends one refusal; the tool calls this when it rejects a turn before the state machine. */
  logInvestigationRefusal(investigationId: string, action: string, reason: string, at: string): void {
    this.db
      .prepare("INSERT INTO investigation_refusals (investigation_id, action, reason, at) VALUES (?, ?, ?, ?)")
      .run(investigationId, action, reason, at);
  }

  /** The learner's next message after the question is the first solution; only then may critique follow. */
  recordInvestigationFirstSolution(investigationId: string, text: string, at: string): InvestigationResult {
    const decision = recordLearnerText(this.snapshotOf(investigationId), text, at);
    return this.commitInvestigation(investigationId, "first_solution", decision, at);
  }

  /** A revision is a new row; the earlier solution and critique stay untouched. */
  recordInvestigationRevision(investigationId: string, text: string, at: string): InvestigationResult {
    const decision = recordLearnerText(this.snapshotOf(investigationId), text, at);
    return this.commitInvestigation(investigationId, "revision", decision, at);
  }

  /** The tutor asks a clarifying question; the phase moves to waiting for the first solution. */
  askInvestigationQuestion(investigationId: string, text: string, at: string): InvestigationResult {
    return this.tutorAction(investigationId, { action: "ask_question", text, at });
  }

  /** The tutor critiques; refused until the first solution is recorded. */
  recordInvestigationCritique(investigationId: string, text: string, at: string): InvestigationResult {
    return this.tutorAction(investigationId, { action: "critique", text, at });
  }

  /** The tutor asks for a revision; the learner's next message becomes a new row. */
  requestInvestigationRevision(investigationId: string, text: string, at: string): InvestigationResult {
    return this.tutorAction(investigationId, { action: "request_revision", text, at });
  }

  /** Records one of the four outcomes; needs a critique and a revision unless the learner skips it. */
  recordInvestigationEvaluation(
    investigationId: string,
    outcome: InvestigationOutcome,
    text: string,
    at: string,
    skipRevision = false,
  ): InvestigationResult {
    return this.tutorAction(investigationId, { action: "evaluate", outcome, text, at, skipRevision });
  }

  /** Closes an investigation; `closed_at` is set once and the outcome, if any, is kept. */
  closeInvestigation(investigationId: string, at: string): InvestigationResult {
    return this.tutorAction(investigationId, { action: "close", at });
  }

  private tutorAction(
    investigationId: string,
    input: {
      action: InvestigationAction;
      text?: string;
      outcome?: InvestigationOutcome;
      skipRevision?: boolean;
      at: string;
    },
  ): InvestigationResult {
    const decision = takeInvestigationAction(this.snapshotOf(investigationId), input);
    return this.commitInvestigation(investigationId, input.action, decision, input.at);
  }

  private snapshotOf(investigationId: string): InvestigationSnapshot {
    const record = this.requireInvestigation(investigationId);
    return {
      phase: record.phase,
      outcome: record.outcome,
      entries: this.listInvestigationEntries(investigationId).map(({ kind, author, text, at }) => ({
        kind,
        author,
        text,
        at,
      })),
    };
  }

  private commitInvestigation(
    investigationId: string,
    action: string,
    decision: InvestigationDecision,
    at: string,
  ): InvestigationResult {
    if (!decision.ok) {
      this.logInvestigationRefusal(investigationId, action, decision.errors.join("; "), at);
      return { ok: false, errors: decision.errors };
    }
    const current = this.requireInvestigation(investigationId);
    withTransaction(this.db, () => {
      const closedAt = decision.phase === "closed" ? (current.closedAt ?? at) : current.closedAt;
      this.db
        .prepare("UPDATE investigations SET phase = ?, outcome = ?, closed_at = ? WHERE id = ?")
        .run(decision.phase, decision.outcome, closedAt, investigationId);
      if (decision.entry) this.appendInvestigationEntry(investigationId, decision.entry);
    });
    return { ok: true, investigation: this.requireInvestigation(investigationId) };
  }

  private appendInvestigationEntry(investigationId: string, entry: InvestigationEntry): void {
    const next = this.db
      .prepare(
        "SELECT COALESCE(MAX(position), -1) + 1 AS position FROM investigation_entries WHERE investigation_id = ?",
      )
      .get(investigationId);
    const position = Number(next?.["position"] ?? 0);
    this.db
      .prepare(
        `INSERT INTO investigation_entries (investigation_id, position, kind, author, text, at)
         VALUES (?, ?, ?, ?, ?, ?)`,
      )
      .run(investigationId, position, entry.kind, entry.author, entry.text, entry.at);
  }

  private requireInvestigation(investigationId: string): InvestigationRecord {
    const record = this.getInvestigation(investigationId);
    if (!record) throw new Error(`unknown investigation '${investigationId}'`);
    return record;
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

function hydrateInvestigation(row: Row): InvestigationRecord {
  return {
    investigationId: String(row["id"]),
    question: String(row["question"]),
    phase: String(row["phase"]) as InvestigationPhase,
    outcome: row["outcome"] === null ? null : (String(row["outcome"]) as InvestigationOutcome),
    createdAt: String(row["created_at"]),
    closedAt: row["closed_at"] === null ? null : String(row["closed_at"]),
  };
}

function hydrateInvestigationEntry(row: Row): InvestigationEntryRecord {
  return {
    investigationId: String(row["investigation_id"]),
    position: Number(row["position"]),
    kind: String(row["kind"]) as InvestigationEntryKind,
    author: String(row["author"]) as InvestigationAuthor,
    text: String(row["text"]),
    at: String(row["at"]),
  };
}

function hydrateVideoSuggestion(row: Row): VideoSuggestion {
  return {
    suggestionId: String(row["id"]),
    targetId: String(row["target_id"]),
    attemptId: String(row["attempt_id"]),
    url: String(row["url"]),
    startSec: Number(row["start_s"]),
    endSec: Number(row["end_s"]),
    title: String(row["title"]),
    status: String(row["status"]) as VideoSuggestionStatus,
    createdAt: String(row["created_at"]),
    decidedAt: row["decided_at"] === null ? null : String(row["decided_at"]),
  };
}

function hydrateRetentionPick(row: Row): RetentionPick {
  return {
    sourceId: String(row["source_id"]),
    chapterOrd: Number(row["chapter_ord"]),
    targetId: String(row["target_id"]),
    itemId: String(row["item_id"]),
    pointerPage: Number(row["pointer_page"]),
    pointerLine: String(row["pointer_line"]),
    reason: String(row["reason"]),
    kind: String(row["kind"]) as RetentionPickKind,
    status: String(row["status"]) as RetentionPickStatus,
    createdAt: String(row["created_at"]),
    decidedAt: row["decided_at"] === null ? null : String(row["decided_at"]),
  };
}

function hydrateReadingPlan(row: Row): ReadingPlanRecord {
  const rawBlocks = JSON.parse(String(row["blocks_json"])) as ReadingPlanBlock[];
  const rawRefusal = row["refusal_json"];
  const record: ReadingPlanRecord = {
    sourceId: String(row["source_id"]),
    chapterOrd: Number(row["chapter_ord"]),
    version: Number(row["version"]),
    origin: String(row["origin"]) as ReadingPlanOrigin,
    blocks: rawBlocks.map((block) => ({
      startPage: Number(block.startPage),
      endPage: Number(block.endPage),
      title: block.title === null ? null : String(block.title),
      readOnly: block.readOnly === true,
    })),
    reason: row["reason"] === null ? null : String(row["reason"]),
    status: String(row["status"]) as ReadingPlanStatus,
    refusal: rawRefusal === null ? [] : (JSON.parse(String(rawRefusal)) as string[]),
    readThroughPage:
      row["read_through_page"] === null || row["read_through_page"] === undefined
        ? 0
        : Number(row["read_through_page"]),
    createdAt: String(row["created_at"]),
  };
  // Alias for callers naming the parsed column; non-enumerable so records
  // stay deep-equal to their plain shape.
  Object.defineProperty(record, "refusalReasons", {
    enumerable: false,
    get(): string[] {
      return record.refusal;
    },
  });
  return record;
}

/** S-242 — reads a stored cover value; malformed text means the default page 1. */
export function parseCoverChoice(value: string | null | undefined): CoverChoice {
  const text = typeof value === "string" ? value.trim() : "";
  if (text === "simple") return "simple";
  const match = /^page:(\d+)$/u.exec(text);
  if (match?.[1] !== undefined) {
    const page = Number(match[1]);
    if (Number.isSafeInteger(page) && page >= 1) return `page:${page}`;
  }
  return "page:1";
}

function normalizeCoverChoice(choice: CoverChoiceInput): CoverChoice {
  if (typeof choice === "string") {
    if (choice === "simple") return "simple";
    const match = /^page:(\d+)$/u.exec(choice);
    if (match?.[1] !== undefined) {
      const page = Number(match[1]);
      if (Number.isSafeInteger(page) && page >= 1) return `page:${page}`;
    }
  } else if (choice.kind === "simple") {
    return "simple";
  } else if (choice.kind === "page" && Number.isSafeInteger(choice.page) && choice.page >= 1) {
    return `page:${choice.page}`;
  }
  throw new Error(`invalid cover choice: ${JSON.stringify(choice)}`);
}

function requireNonEmpty(value: string, field: string): void {
  if (typeof value !== "string" || value.trim() === "") {
    throw new Error(`${field} must be a non-empty string.`);
  }
}

function requireHttpsUrl(value: string): void {
  let parsed: URL;
  try {
    parsed = new URL(value);
  } catch {
    throw new Error("url must be a valid https URL.");
  }
  if (parsed.protocol !== "https:") throw new Error("url must be a valid https URL.");
}

function hydrateRemediation(row: Row): RemediationRecord {
  return {
    remediationId: String(row["remediation_id"]),
    skill: String(row["skill"]),
    diagnosis: String(row["diagnosis"]) as RemediationRecord["diagnosis"],
    fromTargetId: String(row["from_target_id"]),
    derived: JSON.parse(String(row["derived_json"])) as RemediationRecord["derived"],
    gapAttemptIds: JSON.parse(String(row["gap_attempt_ids_json"])) as string[],
    sessionId: String(row["session_id"]),
    status: String(row["status"]) as RemediationStatus,
    openedAt: String(row["opened_at"]),
    closedAt: row["closed_at"] === null ? null : String(row["closed_at"]),
  };
}

function hydrateContest(row: Row): Contest {
  return {
    contestId: String(row["contest_id"]),
    sessionId: String(row["session_id"]),
    attemptId: String(row["attempt_id"]),
    kind: String(row["kind"]) as Contest["kind"],
    justification: String(row["justification"]),
    outcome: String(row["outcome"]) as Contest["outcome"],
    rationale: row["rationale"] === null ? null : String(row["rationale"]),
    openedAt: String(row["opened_at"]),
    decidedAt: row["decided_at"] === null ? null : String(row["decided_at"]),
  };
}

function hydrateRubricFeedback(row: Row): RubricFeedback {
  return {
    feedbackId: String(row["feedback_id"]),
    sessionId: String(row["session_id"]),
    targetId: String(row["target_id"]),
    attemptId: row["attempt_id"] === null ? null : String(row["attempt_id"]),
    rubricId: String(row["rubric_id"]),
    label: String(row["label"]) as RubricFeedback["label"],
    scores: JSON.parse(String(row["scores_json"])) as RubricFeedback["scores"],
    total: Number(row["total"]),
    max: Number(row["max_points"]),
    answer: String(row["answer"]),
    model: String(row["model"]),
    createdAt: String(row["created_at"]),
  };
}

function hydrateExamResult(row: Row): ExamResult {
  const skillsFilter = row["skills_filter_json"];
  return {
    examId: String(row["exam_id"]),
    bankId: String(row["bank_id"]),
    profileId: row["profile_id"] === null ? null : String(row["profile_id"]),
    startedAt: String(row["started_at"]),
    submittedAt: String(row["submitted_at"]),
    minutes: Number(row["minutes"]),
    n: Number(row["n"]),
    skillsFilter: skillsFilter === null ? null : (JSON.parse(String(skillsFilter)) as string[]),
    correct: Number(row["correct"]),
    total: Number(row["total"]),
    pending: Number(row["pending"]),
    items: JSON.parse(String(row["items_json"])) as ExamItemResult[],
    reportText: String(row["report_text"]),
    mode: readExamMode(row["mode"]),
    gaps: hydrateGaps(row["gaps_json"]),
  };
}

/** S-154: a row written before the mode columns is a simulation. */
function readExamMode(value: unknown): NonNullable<ExamResult["mode"]> {
  return value === "diagnostic" ? "diagnostic" : "simulation";
}

/** S-154: a row written before the mode columns has no gaps. */
function hydrateGaps(value: unknown): ExamGap[] {
  return value === null || value === undefined ? [] : (JSON.parse(String(value)) as ExamGap[]);
}

/** Null when there is no gap, so an old row and a simulation row stay equal. */
function serializeGaps(result: ExamResult): string | null {
  return result.gaps === undefined || result.gaps.length === 0 ? null : JSON.stringify(result.gaps);
}

function hydrateScan(row: Row): ScanRecord {
  return {
    scanId: String(row["scan_id"]),
    sessionId: String(row["session_id"]),
    file: String(row["file"]),
    sha256: String(row["sha256"]),
    bytes: Number(row["bytes"]),
    mime: String(row["mime"]) as ScanRecord["mime"],
    originalName: String(row["original_name"]),
    status: String(row["status"]) as ScanRecord["status"],
    transcription: row["transcription"] === null ? null : String(row["transcription"]),
    confirmedText: row["confirmed_text"] === null ? null : String(row["confirmed_text"]),
    createdAt: String(row["created_at"]),
  };
}

function hydrateAttempt(row: Row, sessionId: string, targetId: string): Attempt {
  const verification =
    row["verification_json"] === null ? undefined : hydrateVerification(String(row["verification_json"]));
  const diagnosis = row["diagnosis"] === null ? undefined : (String(row["diagnosis"]) as Diagnosis);
  // Rows written before S-33 have NULL in both columns: the field stays absent
  // and `policy.taintedAtProduction` falls back to the legacy inference.
  const taintedAtProduction = row["item_tainted_at_production"];
  const retrievalSessionId = row["retrieval_session_id"];
  const resumedAfterPause = row["resumed_after_pause"];
  return {
    attemptId: String(row["attempt_id"]),
    targetId,
    sessionId,
    // Rows written before S-14 have no recorded phase or item: the attempt was a
    // closed production on the exercise's original item.
    phase: row["phase"] === null ? "ClosedAttempt" : (String(row["phase"]) as Phase),
    itemId: row["item_id"] === null ? targetId : String(row["item_id"]),
    production: String(row["production"]),
    values: JSON.parse(String(row["values_json"])) as Readonly<Record<string, unknown>>,
    sourceVisibility: String(row["source_visibility"]) as SourceVisibility,
    hintLevel: String(row["hint_level"]) as HintLevel,
    ...(verification ? { verification } : {}),
    ...(diagnosis ? { diagnosis } : {}),
    ...(taintedAtProduction === null || taintedAtProduction === undefined
      ? {}
      : { itemTaintedAtProduction: Number(taintedAtProduction) !== 0 }),
    ...(retrievalSessionId === null || retrievalSessionId === undefined
      ? {}
      : { retrievalSessionId: String(retrievalSessionId) }),
    ...(resumedAfterPause === null || resumedAfterPause === undefined || Number(resumedAfterPause) === 0
      ? {}
      : { resumedAfterPause: true }),
    createdAt: String(row["created_at"]),
  } satisfies Attempt;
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

function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}
