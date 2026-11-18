/**
 * S-36 — evidence recorder shared by the UAT scenario tests.
 *
 * Every runtime scenario appends one JSON line to
 * `$LEARNING_OS_UAT_EVIDENCE/<scenarioId>.jsonl`. The excerpt is read through
 * `LearnerStore`, never from the model transcript. When the env var is unset the
 * helper is a no-op, so the same tests also run under `npm run test:runtime`.
 */
import { appendFileSync, mkdirSync } from "node:fs";
import { join } from "node:path";
import { redact } from "../../scripts/uat/redact.ts";
import type { Attempt, ExerciseState } from "../../src/core/types.ts";
import { SqliteLearnerStore } from "../../src/state/learner-store.ts";

interface EvidenceAttempt {
  attemptId: string;
  phase: string;
  itemId: string;
  hintLevel: string;
  sourceVisibility: string;
  verification: { ok: boolean; failedFields: readonly string[] } | null;
  diagnosis: string | null;
  itemTaintedAtProduction: boolean | null;
  retrievalSessionId: string | null;
}

interface EvidenceState {
  sessionId: string;
  phase: string;
  sourceVisibility: string;
  hintLevel: string;
  itemTainted: boolean;
  slots: Array<{ slot: string; attemptId: string }>;
  attempts: EvidenceAttempt[];
  schedule: ExerciseState["schedule"];
  violationCodes: string[];
}

interface EvidenceContest {
  contestId: string;
  attemptId: string;
  kind: string;
  outcome: string;
}

function attemptExcerpt(attempt: Attempt): EvidenceAttempt {
  return {
    attemptId: attempt.attemptId,
    phase: attempt.phase,
    itemId: attempt.itemId,
    hintLevel: attempt.hintLevel,
    sourceVisibility: attempt.sourceVisibility,
    verification: attempt.verification
      ? { ok: attempt.verification.ok, failedFields: [...attempt.verification.failedFields] }
      : null,
    diagnosis: attempt.diagnosis ?? null,
    itemTaintedAtProduction: attempt.itemTaintedAtProduction ?? null,
    retrievalSessionId: attempt.retrievalSessionId ?? null,
  };
}

function stateExcerpt(state: ExerciseState): EvidenceState {
  return {
    sessionId: state.sessionId,
    phase: state.phase,
    sourceVisibility: state.sourceVisibility,
    hintLevel: state.hintLevel,
    itemTainted: state.itemTainted,
    slots: state.slots.map((slot) => ({ slot: slot.slot, attemptId: slot.attemptId })),
    attempts: state.attempts.slice(-3).map(attemptExcerpt),
    schedule: state.schedule,
    violationCodes: state.violations.map((violation) => violation.code),
  };
}

/**
 * Appends one JSON line to $LEARNING_OS_UAT_EVIDENCE/<scenarioId>.jsonl: the test name plus a SQLite
 * excerpt read through LearnerStore (phase, sourceVisibility, hintLevel, itemTainted, slots, the last 3
 * attempts with verification/hintLevel/diagnosis, schedule, violations codes, contests). No-op when the
 * env var is unset, so the tests also run plainly under `npm run test:runtime`.
 */
export function recordEvidence(
  scenarioId: string,
  testName: string,
  dataDir: string,
  extra?: Record<string, unknown>,
): void {
  const evidenceDir = process.env.LEARNING_OS_UAT_EVIDENCE?.trim();
  if (!evidenceDir) return;

  let state: EvidenceState | null = null;
  let contests: EvidenceContest[] = [];
  const store = new SqliteLearnerStore(join(dataDir, "learner.sqlite"));
  try {
    const sessions = store.listSessions();
    const sessionId = sessions[0]?.sessionId;
    if (sessionId) {
      const loaded = store.load(sessionId);
      if (loaded) {
        state = stateExcerpt(loaded);
        contests = store.listContests(sessionId).map((contest) => ({
          contestId: contest.contestId,
          attemptId: contest.attemptId,
          kind: contest.kind,
          outcome: contest.outcome,
        }));
      }
    }
  } finally {
    store.close();
  }

  const line = JSON.stringify({
    scenarioId,
    test: testName,
    recordedAt: new Date().toISOString(),
    state,
    contests,
    ...(extra ?? {}),
  });

  mkdirSync(evidenceDir, { recursive: true });
  appendFileSync(join(evidenceDir, `${scenarioId}.jsonl`), `${redact(line, process.env)}\n`, "utf8");
}
