/**
 * S-75 — the whole V2.2 adaptive cycle through the real Pi runtime.
 *
 * A learner studies a target twice; each closed, unaided error is diagnosed
 * `sem_modelo`, confirming a gap after the second session. The dependant target
 * is then refused, `/map` draws the tree with the gap marks, `/remediate`
 * starts a derived closed retest, and passing it lifts the block. Every
 * attempt, remediation and gap event stays in SQLite.
 *
 * The model is the scripted stub of `tests/runtime/stub-model.ts`, and every
 * step — including the refusal and `/map` — runs through the real Pi session;
 * a capturing UI context, bound to the session, observes the notifications.
 * Only the state persisted in SQLite is asserted. The catalog is the real one
 * plus a two-target overlay (source + dependant) so that one skill and one gap
 * are enough for the cycle, as in the S-72/S-73 runtime tests.
 *
 * Skipped by default because it needs the Pi coding agent:
 *   LEARNING_OS_RUNTIME_TESTS=1 npm run test:runtime
 */
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, it } from "node:test";

import type { Gap, GapEvent } from "../../src/core/gaps.ts";
import type { ExerciseState } from "../../src/core/types.ts";
import { expectedValues, readParameters } from "../../src/packs/crystallography/index.ts";
import { SqliteLearnerStore } from "../../src/state/learner-store.ts";
import {
  createStubModel,
  loadPiRuntime,
  openLearningOsSession,
  type RuntimeSession,
  runAndSettle,
  type StubModel,
  type StubStep,
} from "../runtime/stub-model.ts";
import { recordEvidence } from "./evidence.ts";

const RUNTIME = process.env["LEARNING_OS_RUNTIME_TESTS"] === "1";

const TEST_NAME =
  "adaptive cycle: two sem_modelo errors in two sessions, dependant blocked, /map shows the gap, /remediate retest passes, block lifts, history intact";

const SOURCE_TARGET = "adaptive-cycle-source";
const DEPENDANT_TARGET = "adaptive-cycle-dependant";
const DERIVED_TARGET = `${SOURCE_TARGET}-rem-1`;
const COURSE_ID = "adaptive-cycle";
const SKILL = "adaptive-cycle-skill";

/** The 2θ is wrong: the verifier fails, so the tutor can diagnose. */
const WRONG_ANSWER = "d = 0.2087 nm, θ = 21.68°, 2θ = 41.361°";

const ORIENT: StubStep = { kind: "text", text: "Qual é a pergunta condutora e qual bloco ler primeiro?" };
const WAIT: StubStep = { kind: "text", text: "Aguardando a próxima tentativa." };
const FINAL: StubStep = { kind: "text", text: "Tentativa recebida." };

/** The diagnosis the tutor records on the failed attempt, without help. */
const DIAGNOSE_SEM_MODELO: StubStep = {
  kind: "toolCall",
  name: "tutor_turn",
  arguments: {
    phase: "Diagnose",
    actionKind: "hint",
    instruction: "Reveja o modelo que liga o ângulo medido ao espaçamento entre planos.",
    sourceVisibility: "hidden",
    hintLevel: "H0",
    diagnosis: "sem_modelo",
  },
};

interface ToolResult {
  content: Array<{ type: string; text?: string }>;
  details?: unknown;
}

interface ToolDefinition {
  execute(
    id: string,
    params: Record<string, unknown>,
    signal: undefined,
    onUpdate: undefined,
    ctx: unknown,
  ): Promise<ToolResult>;
}

interface StudyStatusView {
  target: string;
  phase: string;
  sourceVisibility: string;
  gaps: Gap[];
}

interface BindableSession extends RuntimeSession {
  bindExtensions(bindings: { uiContext: unknown }): Promise<void>;
}

interface CapturedUi {
  ui: {
    notify(message: string, type?: "info" | "warning" | "error"): void;
    setStatus(key: string, text: string | undefined): void;
    setWidget(key: string, lines: readonly string[]): void;
  };
  notifications: string[];
}

/** The Pi test context has no UI: bind one so command notifications are observable. */
function captureUi(): CapturedUi {
  const notifications: string[] = [];
  return {
    notifications,
    ui: {
      notify: (message: string) => {
        notifications.push(message);
      },
      setStatus: () => {},
      setWidget: () => {},
    },
  };
}

/** A two-target overlay: one skill, one prerequisite edge, one course for `/map`. */
function writeAdaptiveOverlay(profileDir: string): void {
  mkdirSync(join(profileDir, "catalog"), { recursive: true });
  writeFileSync(
    join(profileDir, "catalog", "adaptive-cycle.json"),
    JSON.stringify({
      packId: "crystallography.cubic-bragg",
      version: "1.0.0",
      targets: [
        {
          targetId: SOURCE_TARGET,
          statement: "Calcular d_hkl cúbico, θ e 2θ pela Lei de Bragg para Cu (111), λ = 0,1542 nm",
          retention: "consultar",
          requiredSlots: ["closed_production"],
          hiddenCues: ["Bragg", "nλ = 2d", "2d sen", "h² + k² + l²", "λ/(2d)", "λ/2d"],
          discipline: "Cristalografia",
          skills: [SKILL],
          publicParameters: {
            material: "Cu",
            structure: "CFC",
            a_nm: 0.3615,
            hkl: [1, 1, 1],
            wavelength_nm: 0.1542,
            order: 1,
          },
        },
        {
          targetId: DEPENDANT_TARGET,
          statement: "Calcular d_hkl cúbico, θ e 2θ pela Lei de Bragg para Ni (220), λ = 0,1542 nm",
          retention: "consultar",
          requiredSlots: ["closed_production"],
          hiddenCues: ["Bragg", "nλ = 2d", "2d sen", "h² + k² + l²", "λ/(2d)", "λ/2d"],
          discipline: "Cristalografia",
          deps: [SOURCE_TARGET],
          skills: [SKILL],
          publicParameters: {
            material: "Ni",
            structure: "CFC",
            a_nm: 0.3524,
            hkl: [2, 2, 0],
            wavelength_nm: 0.1542,
            order: 1,
          },
        },
      ],
      courses: [
        {
          courseId: COURSE_ID,
          title: "Ciclo adaptativo",
          discipline: "Cristalografia",
          targets: [SOURCE_TARGET, DEPENDANT_TARGET],
        },
      ],
    }),
    "utf8",
  );
}

function toolDefinition(session: RuntimeSession, name: string): ToolDefinition {
  const definition = (
    session as unknown as {
      getToolDefinition(candidate: string): ToolDefinition | undefined;
    }
  ).getToolDefinition(name);
  assert.ok(definition, `${name} is registered`);
  return definition;
}

async function statusView(session: RuntimeSession, ui: CapturedUi["ui"]): Promise<StudyStatusView> {
  const result = await toolDefinition(session, "study_status").execute("call-status", {}, undefined, undefined, ui);
  return result.details as StudyStatusView;
}

function answerFor(parameters: Readonly<Record<string, unknown>>): string {
  const expected = expectedValues(readParameters(parameters));
  return `d = ${expected.dhkl_nm.toFixed(4)} nm, θ = ${expected.theta_deg.toFixed(3)}°, 2θ = ${expected.two_theta_deg.toFixed(3)}°`;
}

function readState(store: SqliteLearnerStore, sessionId: string): ExerciseState {
  const state = store.load(sessionId);
  assert.ok(state, `${sessionId} loads`);
  return state;
}

/** The most recently updated exercise, as `/study`/`/remediate` leave it. */
function latestState(store: SqliteLearnerStore): ExerciseState {
  const [latest] = store.listSessions();
  assert.ok(latest, "at least one exercise is stored");
  return readState(store, latest.sessionId);
}

describe("S-75 runtime — the adaptive cycle", () => {
  it("adaptive cycle: two sem_modelo errors in two sessions, dependant blocked, /map shows the gap, /remediate retest passes, block lifts, history intact", {
    skip: !RUNTIME,
  }, async () => {
    const profileDir = mkdtempSync(join(tmpdir(), "learning-os-s75-cycle-"));
    writeAdaptiveOverlay(profileDir);

    const { pi, ai } = await loadPiRuntime();
    const stub: StubModel = await createStubModel(
      { pi, ai },
      {
        dataDir: profileDir,
        // Two diagnosed sessions, then the remediation retest and the
        // dependant start. Extra text steps keep the stub quiet if a turn
        // settles later than scripted.
        responses: [ORIENT, DIAGNOSE_SEM_MODELO, WAIT, ORIENT, DIAGNOSE_SEM_MODELO, WAIT, ORIENT, FINAL, ORIENT],
      },
    );
    const { session, errors } = await openLearningOsSession(pi, stub, { dataDir: profileDir });
    const captured = captureUi();
    await (session as BindableSession).bindExtensions({ uiContext: captured.ui });
    const store = new SqliteLearnerStore(join(profileDir, "learner.sqlite"));
    let firstSessionId = "";
    let secondSessionId = "";
    let remediationSessionId = "";
    try {
      assert.deepEqual(errors, []);

      // 1. First sem_modelo error, in the first session.
      await runAndSettle(session, () => session.prompt(`/study ${SOURCE_TARGET}`));
      await session.prompt("/close");
      await runAndSettle(session, () => session.prompt(WRONG_ANSWER));

      let state = latestState(store);
      firstSessionId = state.sessionId;
      assert.equal(state.target.targetId, SOURCE_TARGET);
      assert.equal(state.attempts.length, 1);
      assert.equal(state.attempts[0]?.verification?.ok, false, "the wrong answer fails the verifier");
      assert.equal(state.attempts[0]?.diagnosis, "sem_modelo", "the tutor diagnosed the failed attempt");
      assert.equal(state.attempts[0]?.hintLevel, "none", "the production itself was unaided");
      assert.equal(state.sourceVisibility, "hidden", "the diagnosis keeps the source closed");
      assert.deepEqual(store.listGapEvents(), [], "one attempt is only a hypothesis");

      // 2. Second sem_modelo error, in a second session of the same target.
      await runAndSettle(session, () => session.prompt(`/study ${SOURCE_TARGET}`));
      await session.prompt("/close");
      await runAndSettle(session, () => session.prompt(WRONG_ANSWER));

      state = latestState(store);
      secondSessionId = state.sessionId;
      assert.notEqual(secondSessionId, firstSessionId, "the second error happened in another session");
      assert.equal(state.attempts.length, 1);
      assert.equal(state.attempts[0]?.diagnosis, "sem_modelo");

      // 3. Two sessions confirm the gap; the tutor sees it with its evidence.
      const opened: GapEvent[] = store.listGapEvents();
      assert.equal(opened.length, 1, "one gap is opened once");
      assert.equal(opened[0]?.kind, "opened");
      assert.equal(opened[0]?.reason, "confirmed");
      assert.equal(opened[0]?.skill, SKILL);
      assert.equal(opened[0]?.diagnosis, "sem_modelo");
      assert.deepEqual(
        opened[0]?.attemptIds,
        [
          readState(store, firstSessionId).attempts[0]?.attemptId,
          readState(store, secondSessionId).attempts[0]?.attemptId,
        ],
        "both supporting attempts are recorded",
      );

      const status = await statusView(session, captured.ui);
      assert.ok(
        status.gaps.some((gap) => gap.skill === SKILL && gap.diagnosis === "sem_modelo"),
        "study_status reports the gap with its evidence",
      );

      // 4. Only the dependant is refused, with the reason; nothing is created.
      const sessionsBeforeRefusal = store.listSessions().length;
      const notesBeforeRefusal = captured.notifications.length;
      await session.prompt(`/study ${DEPENDANT_TARGET}`);
      const refusal = captured.notifications.slice(notesBeforeRefusal).join("\n");
      assert.match(refusal, /alvo bloqueado/, "the dependant target is refused");
      assert.match(refusal, /falta consolidar/, "the reason names the missing consolidation");
      assert.ok(refusal.includes(SKILL), "the refusal names the skill whose gap blocks the target");
      assert.equal(store.listSessions().length, sessionsBeforeRefusal, "a blocked target starts no session");
      assert.equal(latestState(store).sessionId, secondSessionId, "the previous exercise stays active");

      // 5. `/map` draws the prerequisite tree with the gap marks.
      await session.prompt(`/map --course ${COURSE_ID}`);
      const tree = captured.notifications.at(-1) ?? "";
      assert.match(tree, new RegExp(`percurso '${COURSE_ID}'`), "the chosen course is named");
      assert.match(tree, new RegExp(`^⚠ ${SOURCE_TARGET} ·`, "m"), "the target carrying the gap is marked ⚠");
      assert.match(
        tree,
        new RegExp(`^  ⚠ ${DEPENDANT_TARGET} ·`, "m"),
        "the dependant is marked ⚠ under its prerequisite",
      );

      // 6. `/remediate` starts the derived closed retest; passing it closes the gap.
      await runAndSettle(session, () => session.prompt(`/remediate ${SKILL}`));
      state = latestState(store);
      remediationSessionId = state.sessionId;
      assert.equal(state.target.targetId, DERIVED_TARGET, "the derived microlesson is a new target");
      assert.deepEqual(state.target.lineage, { from: SOURCE_TARGET }, "it keeps lineage to the original");
      assert.deepEqual(state.target.requiredSlots, ["closed_production"], "the retest asks for one closed production");
      assert.equal(state.phase, "Target", "it starts like /study");

      await session.prompt("/close");
      state = latestState(store);
      assert.equal(state.sourceVisibility, "hidden", "the retest runs with the source hidden");
      assert.equal(state.hintLevel, "none", "the retest runs with no hint");
      const retestParameters = state.currentItem.publicParameters;

      await runAndSettle(session, () => session.prompt(answerFor(retestParameters)));
      state = latestState(store);
      assert.equal(state.attempts.at(-1)?.verification?.ok, true, "the retest answer is correct");
      assert.deepEqual(
        state.slots.map((slot) => slot.slot),
        ["closed_production"],
        "the derived target's slot is what fills",
      );

      const [remediation] = store.listRemediations();
      assert.equal(remediation?.status, "passed", "the remediation is marked passed");
      assert.deepEqual(remediation?.gapAttemptIds, opened[0]?.attemptIds, "the gap's attempts travel with it");

      // 7. The block lifts: the dependant target starts again.
      await runAndSettle(session, () => session.prompt(`/study ${DEPENDANT_TARGET}`));
      assert.equal(latestState(store).target.targetId, DEPENDANT_TARGET, "the block lifted with the retest");

      // 8. History is intact: every attempt, remediation and gap event.
      const history = store.listGapEvents();
      assert.deepEqual(
        history.map((event) => `${event.kind}/${event.reason}/${event.skill}`),
        [`opened/confirmed/${SKILL}`, `closed/retest_passed/${SKILL}`],
        "the closing is appended after the opening, never in place of it",
      );
      assert.deepEqual(history[0], opened[0], "the opening event is byte-for-byte unchanged");
      assert.deepEqual(
        history[1]?.attemptIds,
        [state.attempts.at(-1)?.attemptId].filter((id): id is string => id !== undefined),
        "the retest attempt supports the closing",
      );

      const diagnosed = [firstSessionId, secondSessionId].flatMap((sessionId) =>
        readState(store, sessionId).attempts.filter((attempt) => attempt.diagnosis === "sem_modelo"),
      );
      assert.equal(diagnosed.length, 2, "both diagnosed errors are still stored");
      assert.equal(readState(store, firstSessionId).attempts.length, 1);
      assert.equal(readState(store, secondSessionId).attempts.length, 1);
      const retest = readState(store, remediationSessionId);
      assert.equal(retest.attempts.length, 1, "the retest attempt is kept");
      assert.equal(retest.target.lineage?.from, SOURCE_TARGET);
      assert.ok(
        store.listSessions().some((entry) => entry.targetId === DEPENDANT_TARGET),
        "the dependant session was created only after the retest passed",
      );
      assert.equal(store.listRemediations()[0]?.sessionId, remediationSessionId);
    } finally {
      recordEvidence("12.3", TEST_NAME, profileDir, {
        sourceTarget: SOURCE_TARGET,
        dependantTarget: DEPENDANT_TARGET,
        derivedTarget: DERIVED_TARGET,
        firstSessionId,
        secondSessionId,
        remediationSessionId,
      });
      store.close();
      session.dispose();
      stub.dispose();
      rmSync(profileDir, { recursive: true, force: true });
    }
  });
});
