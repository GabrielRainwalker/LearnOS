/**
 * S-93 — V2.3.1 in `uat:auto`: synthesis and scan end to end.
 *
 * Two runtime scenarios drive the real Pi session through the extension with
 * scripted stub helpers, so no network call and no token leaves the process:
 *
 * - synthesis: a draft, its review, approval of the whole version with
 *   `--accept-flagged`, a read while the source is visible, the same read
 *   blocked once the source closes, and the exposure of each version recorded
 *   in the learner store;
 * - scan: a closed attempt, `/scan` with a stub vision helper, `/scan edit`,
 *   `/scan confirm`, and exactly one verified attempt produced from the
 *   confirmed text.
 *
 * The file also carries the two V2.3.1 checklist proofs whose own acceptance
 * tests live in `tests/state`: `uat:auto` runs only `tests/runtime` and
 * `tests/uat`, and the runner is not changed for this spec. Their `it` names are
 * the exact ones of S-87 and S-91.
 *
 * Skipped by default because it needs the Pi coding agent:
 *   LEARNING_OS_RUNTIME_TESTS=1 npm run test:runtime
 */
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { describe, it } from "node:test";

import type { ExerciseState, Target } from "../../src/core/types.ts";
import { crystallographyPack, expectedValues, readParameters } from "../../src/packs/crystallography/index.ts";
import { EvidenceError, SqliteEvidenceStore } from "../../src/state/evidence-store.ts";
import { SqliteLearnerStore } from "../../src/state/learner-store.ts";
import { storeScan } from "../../src/state/scans.ts";
import {
  createStubModel,
  loadPiRuntime,
  type ModelRuntimeLike,
  openLearningOsSession,
  type PiAiSdk,
  type RuntimeSession,
  runAndSettle,
  type StubModel,
  type StubModelDescriptor,
  type StubStep,
} from "../runtime/stub-model.ts";
import { recordEvidence } from "./evidence.ts";

const RUNTIME = process.env["LEARNING_OS_RUNTIME_TESTS"] === "1";

const SYNTHESIS_SCENARIO =
  "synthesis: synthesize, review, approve with --accept-flagged, read while visible, hidden after close, exposure recorded";
const SCAN_SCENARIO = "scan: closed attempt, /scan, edit, confirm, one attempt recorded and verified";
const SYNTH_TARGET_ID = "synth-scan-uat";
const SCAN_TARGET_ID = "ponder-bragg-2theta";
const SOURCE_ID = "manual";
const SOURCE_TEXT_1 = "A Lei de Bragg relaciona o ângulo de difração com o espaçamento entre planos.";
const SOURCE_TEXT_2 = "A ordem de difração é um número inteiro.";
const STATEMENT_1 = "O ângulo de difração cresce com o espaçamento entre planos.";
const STATEMENT_2 = "A ordem de difração é um número inteiro.";
const SYNTHESIS_JSON = JSON.stringify({
  statements: [
    { text: STATEMENT_1, cites: [`${SOURCE_ID}#p1-1`] },
    { text: STATEMENT_2, cites: [`${SOURCE_ID}#p2-1`] },
    { text: "Uma afirmação que não cita bloco real.", cites: [`${SOURCE_ID}#p9-9`] },
  ],
});

const HELPER_PROVIDER = "learning-os-uat-helper";
const SYNTHESIS_MODEL = "synthesize";
const VISION_MODEL = "vision";
const SYNTHESIS_ROUTE = `${HELPER_PROVIDER}/${SYNTHESIS_MODEL}`;
const VISION_ROUTE = `${HELPER_PROVIDER}/${VISION_MODEL}`;

const HELPER_MODEL_SPEC = {
  type: "chat",
  id: SYNTHESIS_MODEL,
  name: "Synthesis stub",
  reasoning: false,
  input: ["text"],
  cost: { input: 1, output: 2, cacheRead: 0, cacheWrite: 0 },
  contextWindow: 128_000,
  maxTokens: 4_096,
} as const;
const VISION_MODEL_SPEC = {
  type: "chat",
  id: VISION_MODEL,
  name: "Vision stub",
  reasoning: false,
  input: ["text", "image"],
  cost: { input: 1, output: 2, cacheRead: 0, cacheWrite: 0 },
  contextWindow: 128_000,
  maxTokens: 4_096,
} as const;

/** What the stub vision helper "reads" from the image; the learner then edits it. */
const VISION_TEXT = "transcrição provisória: d = 0,2000 nm, θ = 10,000°, 2θ = 20,000°";

const ORIENT: StubStep = { kind: "text", text: "Qual é a pergunta condutora e qual bloco ler primeiro?" };
const AFTER_CONFIRM: StubStep = { kind: "text", text: "Tentativa recebida." };

const PNG_SIGNATURE = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);

interface HelperCall {
  model: string;
  context: unknown;
}

interface HelperStub {
  readonly calls: number;
  readonly requests: readonly HelperCall[];
  callsOf(modelId: string): number;
}

interface ToolResultLike {
  content?: Array<{ type: string; text?: string }>;
  details?: unknown;
}

interface ToolLike {
  execute(
    id: string,
    params: Record<string, unknown>,
    signal: undefined,
    onUpdate: undefined,
    ctx: unknown,
  ): Promise<ToolResultLike>;
}

function pngBytes(payload: string): Buffer {
  return Buffer.concat([PNG_SIGNATURE, Buffer.from(payload, "utf8")]);
}

function withTempDir(run: (dir: string) => Promise<void>): Promise<void> {
  const dir = mkdtempSync(join(tmpdir(), "learning-os-s93-"));
  return run(dir).finally(() => rmSync(dir, { recursive: true, force: true }));
}

function target(targetId: string, sourceIds?: string[]): Target {
  return {
    targetId,
    statement: "Calcular d_hkl cúbico, θ e 2θ pela Lei de Bragg para Cu (111), λ = 0,1542 nm",
    domainId: crystallographyPack.id,
    domainVersion: crystallographyPack.version,
    retention: "consultar",
    requiredSlots: ["closed_production"],
    hiddenCues: [],
    publicParameters: {
      material: "Cu",
      structure: "CFC",
      a_nm: 0.3615,
      hkl: [1, 1, 1],
      wavelength_nm: 0.1542,
      order: 1,
    },
    ...(sourceIds === undefined ? {} : { sourceIds }),
  };
}

/** The overlay target of the synthesis scenario: it names the imported source. */
function writeSynthesisOverlay(dataDir: string): void {
  const catalogDir = join(dataDir, "catalog");
  mkdirSync(catalogDir, { recursive: true });
  writeFileSync(
    join(catalogDir, "overlay.json"),
    `${JSON.stringify(
      {
        packId: crystallographyPack.id,
        version: crystallographyPack.version,
        targets: [target(SYNTH_TARGET_ID, [SOURCE_ID])],
        courses: [],
      },
      null,
      2,
    )}\n`,
    "utf8",
  );
}

/** The imported source the synthesis helper may quote. */
function seedSource(dataDir: string): void {
  const evidence = new SqliteEvidenceStore(join(dataDir, "evidence.sqlite"));
  try {
    evidence.addSource({
      sourceId: SOURCE_ID,
      hash: "sha256:manual",
      role: "primary",
      authority: 1,
      lineage: "independent",
      title: "Manual de XRD",
      edition: "2024",
      pages: 2,
    });
    evidence.addBlocks(SOURCE_ID, [
      { blockId: "p1-1", locator: "p. 1, §1", verbatim: SOURCE_TEXT_1, extractionConfidence: "high" },
      { blockId: "p2-1", locator: "p. 2, §2", verbatim: SOURCE_TEXT_2, extractionConfidence: "high" },
    ]);
  } finally {
    evidence.close();
  }
}

/**
 * Two helper models on one provider, both scripted: the synthesis helper returns
 * the fixed JSON and the vision helper the provisional transcription. The
 * synthesis and vision requests are kept so the test can assert what each one
 * received.
 */
function registerHelperProvider(ai: PiAiSdk, runtime: ModelRuntimeLike): HelperStub {
  const requests: HelperCall[] = [];
  runtime.registerProvider(HELPER_PROVIDER, {
    name: "Learning_OS UAT helpers",
    baseUrl: "http://127.0.0.1:0/v1",
    apiKey: "stub-no-network",
    api: "learning-os-stub",
    models: [HELPER_MODEL_SPEC, VISION_MODEL_SPEC],
    streamSimple: (model: StubModelDescriptor, context: unknown) => {
      requests.push({ model: model.id, context: structuredClone(context) });
      const text = model.id === VISION_MODEL ? VISION_TEXT : SYNTHESIS_JSON;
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
          cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0.25 },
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
  return {
    get calls() {
      return requests.length;
    },
    requests,
    callsOf(modelId: string): number {
      return requests.filter((request) => request.model === modelId).length;
    },
  };
}

/** Runs a slash command that does not start an agent turn. */
async function command(session: RuntimeSession, text: string): Promise<void> {
  await session.prompt(text);
  await session.waitForIdle();
}

function tool(session: RuntimeSession, name: string): ToolLike {
  const registered = (
    session as unknown as {
      getToolDefinition(name: string): ToolLike | undefined;
    }
  ).getToolDefinition(name);
  assert.ok(registered, `${name} is registered`);
  return registered;
}

function textOf(result: ToolResultLike): string {
  return (result.content ?? []).map((block) => block.text ?? "").join("\n");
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

function usageTasks(learnerDb: string): string[] {
  const db = new DatabaseSync(learnerDb);
  try {
    return db
      .prepare("SELECT task FROM model_usage ORDER BY id")
      .all()
      .map((row) => String(row["task"]));
  } finally {
    db.close();
  }
}

function scanIds(learnerDb: string, sessionId: string): string[] {
  const db = new DatabaseSync(learnerDb);
  try {
    return db
      .prepare("SELECT scan_id FROM scans WHERE session_id = ? ORDER BY scan_id")
      .all(sessionId)
      .map((row) => String(row["scan_id"]));
  } finally {
    db.close();
  }
}

interface ScenarioRuntime {
  session: RuntimeSession;
  stub: StubModel;
  dispose(): void;
}

async function openRuntime(
  dataDir: string,
  responses: readonly StubStep[],
  tools?: readonly string[],
): Promise<{ runtime: ScenarioRuntime; helper: HelperStub }> {
  const { pi, ai } = await loadPiRuntime();
  const stub = await createStubModel({ pi, ai }, { dataDir, responses });
  const helper = registerHelperProvider(ai, stub.runtime);
  const opened = await openLearningOsSession(pi, stub, {
    dataDir,
    ...(tools === undefined ? {} : { tools: [...tools] }),
  });
  assert.deepEqual(opened.errors, []);
  return {
    runtime: {
      session: opened.session,
      stub,
      dispose(): void {
        opened.session.dispose();
        stub.dispose();
      },
    },
    helper,
  };
}

// --- S-87 / S-91 proofs, in the uat:auto scope -----------------------------

function synthesisStore(): SqliteEvidenceStore {
  const store = new SqliteEvidenceStore(":memory:");
  store.addSource({ sourceId: "source-a", hash: "sha256:aaa", role: "primary", authority: 1, lineage: "independent" });
  store.addBlocks("source-a", [
    {
      blockId: "b1",
      locator: "p. 12, §2",
      verbatim: "A relação cúbica é 1/d² = (h² + k² + l²)/a².",
      extractionConfidence: "high",
    },
  ]);
  return store;
}

function isEvidenceError(code: string) {
  return (error: unknown): boolean => error instanceof EvidenceError && error.code === code;
}

describe("S-93 — V2.3.1 in uat:auto", () => {
  it("a draft gets the next version number and never replaces an earlier version", () => {
    const store = synthesisStore();
    try {
      const first = store.addSynthesisDraft({
        targetId: SYNTH_TARGET_ID,
        helperModel: "openai/gpt-6.1-sol",
        statements: [
          {
            claimId: "claim-v1",
            text: "O espaçamento interplanar cúbico depende de h, k, l e a.",
            evidence: [{ sourceId: "source-a", blockId: "b1", relation: "supports" }],
          },
        ],
      });
      assert.equal(first.version, 1);
      assert.equal(first.status, "draft");

      const second = store.addSynthesisDraft({
        targetId: SYNTH_TARGET_ID,
        helperModel: null,
        statements: [
          {
            claimId: "claim-v2",
            text: "Uma segunda redação sobre o mesmo alvo.",
            evidence: [{ sourceId: "source-a", blockId: "b1", relation: "mentions" }],
          },
        ],
      });
      assert.equal(second.version, 2);
      assert.notEqual(second.synthesisId, first.synthesisId);
      assert.deepEqual(store.getSynthesis(first.synthesisId), first, "the first version is stored untouched");
      assert.deepEqual(
        store.listSyntheses(SYNTH_TARGET_ID).map((version) => version.version),
        [2, 1],
        "newest first, both versions kept",
      );
    } finally {
      store.close();
    }
  });

  it("statement support is computed by the store and is never common for single-source prose", () => {
    const store = synthesisStore();
    try {
      const draft = store.addSynthesisDraft({
        targetId: SYNTH_TARGET_ID,
        helperModel: "openai/gpt-6.1-sol",
        statements: [
          {
            claimId: "claim-single",
            text: "Uma única fonte sustenta a relação cúbica.",
            evidence: [{ sourceId: "source-a", blockId: "b1", relation: "supports" }],
          },
        ],
      });

      assert.deepEqual(store.statementStatuses(draft), [
        { claimId: "claim-single", supportStatus: "single_source", flagged: false },
      ]);
      assert.throws(
        () => store.setSupportStatus("claim-single", "common"),
        isEvidenceError("support_not_common"),
        "one source can never become common, even through the store's own setter",
      );
      assert.equal(store.statementStatuses(draft)[0]?.supportStatus, "single_source", "nothing became common");
    } finally {
      store.close();
    }
  });

  it("a png or jpg is copied into scans/ with its sha256 and detected by magic bytes", async () => {
    await withTempDir(async (dir) => {
      const scansDir = join(dir, "scans");

      // No extension at all: the type comes from the bytes.
      const pngPath = join(dir, "resposta");
      const png = pngBytes("primeira resposta");
      writeFileSync(pngPath, png);
      const pngScan = storeScan(pngPath, scansDir, "s93-scan");

      assert.equal(pngScan.mime, "image/png");
      assert.equal(pngScan.bytes, png.length);
      assert.equal(pngScan.sha256, createHash("sha256").update(png).digest("hex"));
      assert.ok(pngScan.file.endsWith(".png"));
      assert.deepEqual(readFileSync(join(scansDir, pngScan.file)), png, "the bytes are copied into the profile");

      // A JPEG that pretends to be a PNG is still a JPEG.
      const jpgPath = join(dir, "foto.png");
      const jpg = Buffer.concat([Buffer.from([0xff, 0xd8, 0xff]), Buffer.from("segunda resposta", "utf8")]);
      writeFileSync(jpgPath, jpg);
      const jpgScan = storeScan(jpgPath, scansDir, "s93-scan");
      assert.equal(jpgScan.mime, "image/jpeg");
      assert.equal(jpgScan.sha256, createHash("sha256").update(jpg).digest("hex"));

      const store = new SqliteLearnerStore(":memory:");
      try {
        store.addScan(pngScan);
        const registered = store.getScan(pngScan.scanId);
        assert.equal(registered?.status, "stored");
        assert.equal(registered?.sha256, pngScan.sha256);
        assert.equal(registered?.sessionId, "s93-scan");
      } finally {
        store.close();
      }
    });
  });

  // --- the two end-to-end runtime scenarios --------------------------------

  it("synthesis: synthesize, review, approve with --accept-flagged, read while visible, hidden after close, exposure recorded", {
    skip: !RUNTIME,
  }, async () => {
    await withTempDir(async (dataDir) => {
      writeSynthesisOverlay(dataDir);
      seedSource(dataDir);
      const { runtime, helper } = await openRuntime(
        dataDir,
        [ORIENT],
        ["tutor_turn", "study_status", "synthesis_read"],
      );
      const { session } = runtime;
      let draftVersion: number | null = null;
      let approved = false;
      try {
        await runAndSettle(session, () => session.prompt(`/study ${SYNTH_TARGET_ID}`));
        const sessionId = latestSessionId(dataDir);
        assert.equal(loadState(dataDir, sessionId).sourceVisibility, "visible");

        // 1. The helper drafts from the target's real blocks; the statement that
        // cites no block is dropped, and the call is in the ledger.
        await command(session, `/synthesize ${SYNTH_TARGET_ID} --model ${SYNTHESIS_ROUTE}`);
        assert.equal(helper.callsOf(SYNTHESIS_MODEL), 1, "one helper completion");

        const evidence = new SqliteEvidenceStore(join(dataDir, "evidence.sqlite"));
        let synthesisId: string;
        try {
          const drafts = evidence.listSyntheses(SYNTH_TARGET_ID);
          assert.equal(drafts.length, 1);
          const draft = drafts[0];
          assert.ok(draft);
          assert.equal(draft.status, "draft");
          assert.equal(draft.version, 1);
          assert.equal(draft.helperModel, SYNTHESIS_ROUTE);
          assert.deepEqual(
            draft.statements.map((statement) => statement.text),
            [STATEMENT_1, STATEMENT_2],
            "only statements citing real blocks survive",
          );
          assert.equal(evidence.latestApproved(SYNTH_TARGET_ID), null, "a draft is never readable yet");
          // A real conflict is what decision F1 marks; the store computes the flag.
          evidence.setSupportStatus(draft.statements[1]?.claimId ?? "", "conflict");
          draftVersion = draft.version;
          synthesisId = draft.synthesisId;
        } finally {
          evidence.close();
        }
        assert.ok(
          usageTasks(join(dataDir, "learner.sqlite")).includes("synthesize"),
          "the helper call is in the ledger",
        );

        // 2. The review decides the whole version: without --accept-flagged the
        // flagged statement refuses the approval and nothing changes.
        await command(session, `/approve-synthesis ${synthesisId}`);
        await command(session, `/approve-synthesis ${synthesisId} --confirm`);
        let verdict = new SqliteEvidenceStore(join(dataDir, "evidence.sqlite"));
        try {
          assert.equal(verdict.getSynthesis(synthesisId)?.status, "draft", "the flagged version is not approved");
        } finally {
          verdict.close();
        }

        await command(session, `/approve-synthesis ${synthesisId} --confirm --accept-flagged`);
        verdict = new SqliteEvidenceStore(join(dataDir, "evidence.sqlite"));
        try {
          const decided = verdict.getSynthesis(synthesisId);
          assert.equal(decided?.status, "approved");
          assert.equal(decided?.flaggedAccepted, true);
          assert.equal(verdict.latestApproved(SYNTH_TARGET_ID)?.synthesisId, synthesisId);
        } finally {
          verdict.close();
        }
        approved = true;

        // 3. Both the tutor's tool and the learner's command read the approved
        // version while the source is visible, and each read is an exposure.
        const read = await tool(session, "synthesis_read").execute("s93-read", {}, undefined, undefined, undefined);
        const text = textOf(read);
        assert.ok(text.includes(STATEMENT_1), "the approved statement is served");
        assert.ok(text.includes("conflict"), "each statement carries its support status");
        assert.ok(text.includes(`${SOURCE_ID} p. 2, §2`), "each statement carries its locators");
        assert.ok(!text.includes(SOURCE_TEXT_1), "the read never carries block text");
        const details = read.details as { version?: number; synthesisId?: string; learningOsHidden?: { kind: string } };
        assert.equal(details.version, draftVersion);
        assert.equal(details.synthesisId, synthesisId);
        assert.deepEqual(details.learningOsHidden, { kind: "source" }, "the synthesis is hidden with the source");

        await command(session, `/synthesis ${SYNTH_TARGET_ID}`);

        let exposures: Array<{ version: number; via: string }>;
        let learner = new SqliteLearnerStore(join(dataDir, "learner.sqlite"));
        try {
          exposures = learner.synthesisExposures(sessionId);
        } finally {
          learner.close();
        }
        assert.deepEqual(
          exposures.map((row) => [row.version, row.via]),
          [
            [draftVersion, "tool"],
            [draftVersion, "command"],
          ],
          "each read records the exposed version for the session",
        );

        // 4. Closing the source hides the same synthesis: the tool is blocked and
        // the command refused, and a refused read records no exposure.
        await command(session, "/close");
        assert.equal(loadState(dataDir, sessionId).sourceVisibility, "hidden");
        const blocked = await tool(session, "synthesis_read").execute(
          "s93-blocked",
          {},
          undefined,
          undefined,
          undefined,
        );
        assert.match(textOf(blocked), /BLOCKED/);
        await command(session, `/synthesis ${SYNTH_TARGET_ID}`);

        learner = new SqliteLearnerStore(join(dataDir, "learner.sqlite"));
        try {
          assert.equal(learner.synthesisExposures(sessionId).length, 2, "a refused read records nothing");
        } finally {
          learner.close();
        }
      } finally {
        recordEvidence("17.3", SYNTHESIS_SCENARIO, dataDir, { draftVersion, approved });
        runtime.dispose();
      }
    });
  });

  it("scan: closed attempt, /scan, edit, confirm, one attempt recorded and verified", { skip: !RUNTIME }, async () => {
    await withTempDir(async (dataDir) => {
      const { runtime, helper } = await openRuntime(dataDir, [ORIENT, AFTER_CONFIRM]);
      const { session } = runtime;
      let confirmedText: string | null = null;
      try {
        // 1. A closed attempt: the source is hidden and the harness awaits an answer.
        await runAndSettle(session, () => session.prompt(`/study ${SCAN_TARGET_ID}`));
        await command(session, "/close");
        const sessionId = latestSessionId(dataDir);
        const closed = loadState(dataDir, sessionId);
        assert.equal(closed.phase, "ClosedAttempt");
        assert.equal(closed.sourceVisibility, "hidden");

        const learnerDb = join(dataDir, "learner.sqlite");
        const scanId = (): string => {
          const ids = scanIds(learnerDb, sessionId);
          assert.equal(ids.length, 1, "the profile holds one scan");
          const id = ids[0];
          assert.ok(id);
          return id;
        };

        // 2. `/scan` stores the image and sends only it to the vision helper; the
        // transcription is proposed, never recorded as an attempt.
        await command(session, `/scan --model ${VISION_ROUTE}`);
        const imagePath = join(dataDir, "resposta.png");
        const image = pngBytes("resposta manuscrita");
        writeFileSync(imagePath, image);
        await command(session, `/scan ${imagePath}`);

        assert.equal(helper.callsOf(VISION_MODEL), 1, "one vision completion");
        assert.equal(loadState(dataDir, sessionId).attempts.length, 0, "no attempt before confirmation");
        const pending = scanId();
        let scanStore = new SqliteLearnerStore(learnerDb);
        try {
          const record = scanStore.getScan(pending);
          assert.equal(record?.status, "transcribed");
          assert.equal(record?.transcription, VISION_TEXT);
          assert.equal(record?.sha256, createHash("sha256").update(image).digest("hex"), "the image is in the profile");
        } finally {
          scanStore.close();
        }
        assert.ok(usageTasks(learnerDb).includes("vision"), "the vision call is in the ledger");

        // 3. The learner replaces the transcription; only the confirmed text is
        // submitted, through the same capture as a typed answer.
        confirmedText = answerFor(closed.currentItem.publicParameters);
        await command(session, `/scan edit ${confirmedText}`);
        scanStore = new SqliteLearnerStore(learnerDb);
        try {
          assert.equal(scanStore.getScan(pending)?.transcription, confirmedText, "the edit replaces the pending text");
        } finally {
          scanStore.close();
        }

        await runAndSettle(session, () => session.prompt("/scan confirm"));

        const answered = loadState(dataDir, sessionId);
        assert.equal(answered.attempts.length, 1, "exactly one attempt");
        const attempt = answered.attempts[0];
        assert.ok(attempt);
        assert.equal(attempt.production, confirmedText, "the confirmed text is the production");
        assert.equal(attempt.verification?.ok, true, "the confirmed answer verifies");
        assert.equal(attempt.sourceVisibility, "hidden");

        scanStore = new SqliteLearnerStore(learnerDb);
        try {
          const record = scanStore.getScan(pending);
          assert.equal(record?.status, "confirmed");
          assert.equal(record?.confirmedText, confirmedText);
        } finally {
          scanStore.close();
        }
      } finally {
        recordEvidence("17.3", SCAN_SCENARIO, dataDir, { confirmedText });
        runtime.dispose();
      }
    });
  });
});
