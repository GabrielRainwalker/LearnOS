/**
 * S-86 — one budgeted day through the real Pi runtime.
 *
 * The learner chooses a route for the Target phase, studies until the session
 * budget refuses the tutor (the attempt is still captured by the harness),
 * explores freely, classifies an imported source, approves the proposal into
 * the profile catalog and lets `/next` start the approved target. The model is
 * a scripted stub, so no network call and no token leaves the process.
 *
 * The file also carries the two V2.3 checklist proofs whose own acceptance tests
 * live in `tests/core`: `uat:auto` runs only `tests/runtime` and `tests/uat`,
 * and the runner is not changed for this spec.
 *
 * Skipped by default because it needs the Pi coding agent:
 *   LEARNING_OS_RUNTIME_TESTS=1 npm run test:runtime
 */
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, isAbsolute, join, relative, resolve, sep } from "node:path";
import { describe, it } from "node:test";
import { fileURLToPath } from "node:url";

import { DEFAULT_LIMITS } from "../../src/core/budget.ts";
import { type GapEvent, openGaps } from "../../src/core/gaps.ts";
import type { Recurrence, RecurrenceAttemptDetail } from "../../src/core/recurrence.ts";
import type { ExerciseState } from "../../src/core/types.ts";
import { loadCatalogSet } from "../../src/packs/catalog.ts";
import { crystallographyPack, expectedValues, readParameters } from "../../src/packs/crystallography/index.ts";
import { openDatabase } from "../../src/state/db.ts";
import { SqliteEvidenceStore } from "../../src/state/evidence-store.ts";
import { SqliteLearnerStore } from "../../src/state/learner-store.ts";
import {
  createStubModel,
  loadPiRuntime,
  type ModelRuntimeLike,
  openLearningOsSession,
  type PiAiSdk,
  type RuntimeSession,
  runAndSettle,
  type StubModelDescriptor,
} from "../runtime/stub-model.ts";
import { recordEvidence } from "./evidence.ts";

const RUNTIME = process.env["LEARNING_OS_RUNTIME_TESTS"] === "1";

const TARGET_ID = "ponder-bragg-2theta";
const PROPOSED_ID = "proposed-nickel-222";
const COURSE_ID = "budgeted-day-approved";
const SOURCE_ID = "manual";

const PROVIDER_ROUTED = "learning-os-budget-route";
const MODEL_ROUTED = "stub-budget-route";
const ROUTE = `${PROVIDER_ROUTED}/${MODEL_ROUTED}`;
const PROVIDER_HELPER = "learning-os-budget-helper";
const MODEL_HELPER = "stub-budget-classify";

const DAY =
  "a budgeted day: route set, study until the session budget refuses, attempt still captured, /explore, classify proposals approved into the catalog, /next starts the approved target";

/** The single proposal the stub helper returns; it binds to the crystallography pack. */
const PROPOSAL = {
  targetId: PROPOSED_ID,
  statement: "Calcular d_hkl, θ e 2θ do Ni (222) pela Lei de Bragg",
  packId: crystallographyPack.id,
  retention: "fluente",
  requiredSlots: ["closed_production", "new_item_execution", "later_retrieval"],
  hiddenCues: ["Bragg"],
  publicParameters: { material: "Ni", a_nm: 0.3524, hkl: [2, 2, 2], wavelength_nm: 0.1542, order: 1 },
  discipline: "Cristalografia",
  skills: ["dhkl-cubic", "bragg-law"],
  sourceIds: [SOURCE_ID],
  fromBlocks: ["p1-1"],
  uncertainty: "medium",
  rationale: "O bloco enuncia a lei para uma célula cúbica.",
};

interface Counter {
  calls(): number;
}

function withTempDir(run: (dir: string) => Promise<void>): Promise<void> {
  const dir = mkdtempSync(join(tmpdir(), "learning-os-s86-day-"));
  return run(dir).finally(() => rmSync(dir, { recursive: true, force: true }));
}

/**
 * A second provider on the stub runtime: the routed model of the Target phase.
 * It answers any request with plain text and counts its requests.
 */
function registerRoutedModel(ai: PiAiSdk, runtime: ModelRuntimeLike): Counter {
  let calls = 0;
  runtime.registerProvider(PROVIDER_ROUTED, {
    name: "Learning_OS routed stub",
    baseUrl: "http://127.0.0.1:0/v1",
    apiKey: "stub-no-network",
    api: "learning-os-stub",
    models: [
      {
        type: "chat",
        id: MODEL_ROUTED,
        name: "Routed stub",
        reasoning: true,
        input: ["text"],
        cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
        contextWindow: 128_000,
        maxTokens: 4_096,
      },
    ],
    streamSimple: (model: StubModelDescriptor) => {
      calls += 1;
      const text = "resposta do modelo roteado";
      const message = {
        role: "assistant",
        api: "learning-os-stub",
        provider: model.provider,
        model: model.id,
        content: [{ type: "text", text }],
        usage: {
          input: 10,
          output: 5,
          cacheRead: 0,
          cacheWrite: 0,
          totalTokens: 15,
          cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
        },
        stopReason: "stop",
        timestamp: Date.now(),
      };
      const stream = ai.createAssistantMessageEventStream();
      queueMicrotask(() => {
        stream.push({ type: "start", partial: message });
        stream.push({ type: "text_start", contentIndex: 0, partial: message });
        stream.push({ type: "text_delta", contentIndex: 0, delta: text, partial: message });
        stream.push({ type: "text_end", contentIndex: 0, content: text, partial: message });
        stream.push({ type: "done", reason: "stop", message });
        stream.end();
      });
      return stream;
    },
  });
  return { calls: () => calls };
}

/** The extraction helper of `/library classify`, priced so the ledger has a cost. */
function registerHelperModel(ai: PiAiSdk, runtime: ModelRuntimeLike): Counter {
  let calls = 0;
  const text = JSON.stringify({ proposals: [PROPOSAL] });
  runtime.registerProvider(PROVIDER_HELPER, {
    name: "Learning_OS classify stub",
    baseUrl: "http://127.0.0.1:0/v1",
    apiKey: "stub-no-network",
    api: "learning-os-stub",
    models: [
      {
        type: "chat",
        id: MODEL_HELPER,
        name: "Classify stub",
        reasoning: false,
        input: ["text"],
        cost: { input: 1, output: 2, cacheRead: 0, cacheWrite: 0 },
        contextWindow: 128_000,
        maxTokens: 4_096,
      },
    ],
    streamSimple: (model: StubModelDescriptor) => {
      calls += 1;
      const message = {
        role: "assistant",
        api: "learning-os-stub",
        provider: model.provider,
        model: model.id,
        content: [{ type: "text", text }],
        usage: {
          input: 100,
          output: 50,
          cacheRead: 0,
          cacheWrite: 0,
          totalTokens: 150,
          cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0.05 },
        },
        stopReason: "stop",
        timestamp: Date.now(),
      };
      const stream = ai.createAssistantMessageEventStream();
      queueMicrotask(() => {
        stream.push({ type: "start", partial: message });
        stream.push({ type: "text_start", contentIndex: 0, partial: message });
        stream.push({ type: "text_delta", contentIndex: 0, delta: text, partial: message });
        stream.push({ type: "text_end", contentIndex: 0, content: text, partial: message });
        stream.push({ type: "done", reason: "stop", message });
        stream.end();
      });
      return stream;
    },
  });
  return { calls: () => calls };
}

/** Runs a slash command that does not start an agent turn. */
async function command(session: RuntimeSession, text: string): Promise<void> {
  await session.prompt(text);
  await session.waitForIdle();
}

function routingSetting(dataDir: string): unknown {
  const db = openDatabase(join(dataDir, "learner.sqlite"), "learner");
  try {
    const row = db.prepare("SELECT value FROM settings WHERE key = ?").get("routing");
    return row === undefined ? null : JSON.parse(String(row.value));
  } finally {
    db.close();
  }
}

function loadState(dataDir: string, sessionId: string): ExerciseState {
  const store = new SqliteLearnerStore(join(dataDir, "learner.sqlite"));
  try {
    const state = store.load(sessionId);
    assert.ok(state, `exercise ${sessionId} is stored`);
    return state;
  } finally {
    store.close();
  }
}

function latestSessionId(dataDir: string): string {
  const store = new SqliteLearnerStore(join(dataDir, "learner.sqlite"));
  try {
    const sessionId = store.listSessions()[0]?.sessionId;
    assert.ok(sessionId, "the profile holds an exercise");
    return sessionId;
  } finally {
    store.close();
  }
}

function answerFor(parameters: Readonly<Record<string, unknown>>): string {
  const expected = expectedValues(readParameters(parameters));
  return `d = ${expected.dhkl_nm.toFixed(4)} nm, θ = ${expected.theta_deg.toFixed(3)}°, 2θ = ${expected.two_theta_deg.toFixed(3)}°`;
}

function addManualSource(dataDir: string): void {
  const evidence = new SqliteEvidenceStore(join(dataDir, "evidence.sqlite"));
  try {
    evidence.addSource({
      sourceId: SOURCE_ID,
      hash: "sha256:manual",
      role: "primary",
      authority: 1,
      lineage: "independent",
      title: "Manual de XRD",
      pages: 1,
    });
    evidence.addBlocks(SOURCE_ID, [
      {
        blockId: "p1-1",
        locator: "p. 1, §1",
        verbatim: "A Lei de Bragg relaciona o ângulo com o espaçamento.",
        extractionConfidence: "high",
      },
    ]);
  } finally {
    evidence.close();
  }
}

/** The overlay course that will name the approved target once it exists. */
function writeCourseOverlay(dataDir: string): void {
  writeFileSync(
    join(dataDir, "catalog", "budgeted-day-course.json"),
    `${JSON.stringify(
      {
        packId: crystallographyPack.id,
        version: crystallographyPack.version,
        targets: [],
        courses: [
          {
            courseId: COURSE_ID,
            title: "Alvos aprovados da importação",
            discipline: "Cristalografia",
            targets: [PROPOSED_ID],
          },
        ],
      },
      null,
      2,
    )}\n`,
    "utf8",
  );
}

// --- S-76 / S-77 proofs, in the uat:auto scope -----------------------------

const SRC = fileURLToPath(new URL("../../src/", import.meta.url));

function tsFiles(dir: string): string[] {
  return readdirSync(dir, { recursive: true, encoding: "utf8" })
    .filter((entry) => entry.endsWith(".ts"))
    .map((entry) => join(dir, entry));
}

function specifiersOf(file: string): string[] {
  const text = readFileSync(file, "utf8");
  const found = new Set<string>();
  const patterns = [
    /^\s*(?:import|export)\b[^;"'`]*?\bfrom\s*["']([^"']+)["']/gm,
    /^\s*import\s*["']([^"']+)["']/gm,
    /\bimport\s*\(\s*["']([^"']+)["']\s*\)/g,
  ];
  for (const pattern of patterns) {
    for (const match of text.matchAll(pattern)) {
      const specifier = match[1];
      if (specifier !== undefined) found.add(specifier);
    }
  }
  return [...found];
}

function resolvesInside(file: string, specifier: string, dir: string): boolean {
  if (!specifier.startsWith(".")) return false;
  const target = resolve(dirname(file), specifier);
  const fromRoot = relative(dir, target);
  return fromRoot !== ".." && !fromRoot.startsWith(`..${sep}`) && !isAbsolute(fromRoot);
}

function detail(attemptId: string, sessionId: string, at: string): RecurrenceAttemptDetail {
  return { attemptId, sessionId, at };
}

describe("S-86 — V2.3 in uat:auto", () => {
  it("no file in src/core imports from outside src/core, types included", () => {
    const core = join(SRC, "core");
    const offenders: string[] = [];
    for (const file of tsFiles(core)) {
      for (const specifier of specifiersOf(file)) {
        if (specifier.startsWith("node:")) continue;
        if (resolvesInside(file, specifier, core)) continue;
        offenders.push(`${relative(SRC, file)} -> ${specifier}`);
      }
    }
    assert.deepEqual(offenders, [], "src/core may only import itself and node: built-ins");
  });

  it("one qualifying attempt after a closed event does not reopen the gap", () => {
    const recurrence: Recurrence = {
      skill: "dhkl-cubic",
      diagnosis: "sem_modelo",
      attempts: ["a-1", "a-2", "a-3"],
      sessions: 3,
      lastAt: "2026-11-20T12:00:00.000Z",
      attemptDetails: [
        detail("a-1", "s-1", "2026-11-19T12:00:00.000Z"),
        detail("a-2", "s-2", "2026-11-19T13:00:00.000Z"),
        detail("a-3", "s-3", "2026-11-20T12:00:00.000Z"),
      ],
    };
    const closed: GapEvent = {
      at: "2026-11-19T18:00:00.000Z",
      kind: "closed",
      skill: "dhkl-cubic",
      diagnosis: "sem_modelo",
      reason: "retest_passed",
      attemptIds: ["a-1", "a-2"],
    };

    assert.deepEqual(openGaps([recurrence], [closed]), [], "one fresh attempt is not enough to reopen the gap");
  });

  it("a budgeted day: route set, study until the session budget refuses, attempt still captured, /explore, classify proposals approved into the catalog, /next starts the approved target", {
    skip: !RUNTIME,
  }, async () => {
    await withTempDir(async (dataDir) => {
      const catalogDir = join(dataDir, "catalog");
      mkdirSync(catalogDir, { recursive: true });

      const { pi, ai } = await loadPiRuntime();
      const stub = await createStubModel({ pi, ai }, { dataDir });
      const routed = registerRoutedModel(ai, stub.runtime);
      const helper = registerHelperModel(ai, stub.runtime);
      const opened = await openLearningOsSession(pi, stub, { dataDir });
      const { session } = opened;
      let refusedSessionId: string | null = null;
      let approved = false;
      let nextTargetId: string | null = null;
      try {
        assert.deepEqual(opened.errors, []);

        // 1. The learner chooses the route of the Target phase before any call.
        await command(session, `/route set Target ${ROUTE} high`);
        assert.deepEqual(routingSetting(dataDir), { Target: { model: ROUTE, thinking: "high" } });

        // 2. The study opens on the routed model, not on the session model.
        await runAndSettle(session, () => session.prompt(`/study ${TARGET_ID}`));
        assert.equal(routed.calls(), 1, "the routed model answered the Target request");
        assert.equal(stub.calls, 0, "the pre-route model made no request");

        // 3. The closed attempt is produced while the source is hidden, and the
        // session budget is spent: the harness records the production and the
        // slot, then the gate refuses the tutor before any request.
        await command(session, "/close");
        refusedSessionId = latestSessionId(dataDir);
        const closed = loadState(dataDir, refusedSessionId);
        assert.equal(closed.phase, "ClosedAttempt");
        assert.equal(closed.sourceVisibility, "hidden");

        const seeded = new SqliteLearnerStore(join(dataDir, "learner.sqlite"));
        try {
          seeded.recordModelUsage({
            at: new Date().toISOString(),
            sessionId: refusedSessionId,
            task: "tutor_turn",
            provider: "seeded",
            model: "seeded",
            inputTokens: 0,
            outputTokens: 0,
            cacheReadTokens: 0,
            cacheWriteTokens: 0,
            costUsd: DEFAULT_LIMITS.sessionUsd,
          });
        } finally {
          seeded.close();
        }

        const callsBeforeRefusal = routed.calls();
        await session.prompt(answerFor(closed.currentItem.publicParameters));
        await session.waitForIdle();
        assert.equal(routed.calls(), callsBeforeRefusal, "the refusal stopped before the model call");

        const refused = loadState(dataDir, refusedSessionId);
        assert.equal(refused.attempts.length, 1, "the attempt is captured although the tutor never ran");
        assert.equal(refused.attempts[0]?.verification?.ok, true);
        assert.deepEqual(
          refused.slots.map((slot) => slot.slot),
          ["closed_production"],
          "the harness credited the unaided closed production",
        );

        const audited = new SqliteLearnerStore(join(dataDir, "learner.sqlite"));
        try {
          const refusals = audited.listBudgetEvents().filter((event) => event.kind === "refused");
          assert.equal(refusals.length, 1, "the refusal is in the audit log");
          assert.equal(refusals[0]?.period, "session");
        } finally {
          audited.close();
        }

        // 4. The learner raises the session limit before the rest of the day.
        await command(session, "/budget set session 5");
        const budgetStore = new SqliteLearnerStore(join(dataDir, "learner.sqlite"));
        try {
          assert.deepEqual(budgetStore.getBudgetLimits(), { sessionUsd: 5, monthUsd: DEFAULT_LIMITS.monthUsd });
        } finally {
          budgetStore.close();
        }

        // 5. A visible exercise can be detached for free exploration; the
        // message there is answered but never becomes an attempt.
        await runAndSettle(session, () => session.prompt(`/study ${TARGET_ID}`));
        const exploringSessionId = latestSessionId(dataDir);
        assert.equal(loadState(dataDir, exploringSessionId).attempts.length, 0);

        await command(session, "/explore difração");
        const callsBeforeExplore = routed.calls();
        await session.prompt("por que o 2θ é o dobro de θ?");
        await session.waitForIdle();
        assert.equal(routed.calls(), callsBeforeExplore + 1, "the exploration message reached the model");
        assert.equal(loadState(dataDir, exploringSessionId).attempts.length, 0, "exploration fills no attempt");
        assert.deepEqual(loadState(dataDir, exploringSessionId).slots, [], "exploration fills no slot");

        await command(session, "/explore stop");

        // 6. Classification stores pending proposals and the catalog is still
        // unchanged; approval is what writes the target.
        addManualSource(dataDir);
        const catalogBefore = loadCatalogSet(catalogDir);
        await command(session, `/library classify --model ${PROVIDER_HELPER}/${MODEL_HELPER}`);
        await command(session, `/library classify ${SOURCE_ID}`);
        assert.equal(helper.calls(), 1, "one helper completion for one chunk");

        const evidence = new SqliteEvidenceStore(join(dataDir, "evidence.sqlite"));
        let pending = 0;
        try {
          pending = evidence.listProposals({ sourceId: SOURCE_ID, status: "pending" }).length;
          assert.equal(pending, 1);
          assert.equal(evidence.listProposals({ sourceId: SOURCE_ID })[0]?.target.targetId, PROPOSED_ID);
        } finally {
          evidence.close();
        }
        assert.deepEqual(loadCatalogSet(catalogDir), catalogBefore, "classification writes no catalog");
        assert.equal(
          loadCatalogSet(catalogDir).targets.some((target) => target.targetId === PROPOSED_ID),
          false,
          "the proposal is not a catalog target before approval",
        );

        await command(session, `/library review ${SOURCE_ID} approve`);
        approved = true;
        assert.ok(
          loadCatalogSet(catalogDir).targets.some((target) => target.targetId === PROPOSED_ID),
          "the approved target is in the profile catalog",
        );

        // 7. `/next` starts the approved target, still on the Target route.
        writeCourseOverlay(dataDir);
        assert.ok(
          loadCatalogSet(catalogDir).courses.some((course) => course.courseId === COURSE_ID),
          "the course overlay names the approved target",
        );
        const callsBeforeNext = routed.calls();
        await runAndSettle(session, () => session.prompt(`/next --course ${COURSE_ID}`));
        assert.equal(routed.calls(), callsBeforeNext + 1, "the routed model answered the new Target phase");
        nextTargetId = latestSessionId(dataDir);
        const started = loadState(dataDir, nextTargetId);
        assert.equal(started.target.targetId, PROPOSED_ID);
        assert.equal(started.phase, "Target");
        assert.equal(started.sourceVisibility, "visible");

        // 8. The ledger holds the helper call and the tutor turns.
        const ledger = new SqliteLearnerStore(join(dataDir, "learner.sqlite"));
        try {
          const dayTotals = ledger.usageTotals({ day: new Date().toISOString().slice(0, 10) }, "UTC");
          assert.ok(dayTotals.requests >= 4, "every model call of the day is in the ledger");
          assert.ok(dayTotals.costUsd >= 0.05, "the helper's cost is recorded");
        } finally {
          ledger.close();
        }
      } finally {
        recordEvidence("15.3", DAY, dataDir, {
          refusedSession: refusedSessionId,
          approved,
          nextTarget: nextTargetId,
        });
        session.dispose();
        stub.dispose();
      }
    });
  });
});
