/**
 * S-83 runtime — per-phase routing through the real Pi runtime.
 *
 * Two scripted models are registered on the same model runtime: A is the
 * session model, B is the routed one. Only the model changes; the extension,
 * the harness, SQLite and the command are real.
 */
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, it } from "node:test";

import { openDatabase } from "../../src/state/db.ts";
import {
  createStubModel,
  loadPiRuntime,
  type ModelRuntimeLike,
  openLearningOsSession,
  type PiAiSdk,
  type RuntimeSession,
  runAndSettle,
  type StubModelDescriptor,
} from "./stub-model.ts";

const RUNTIME = process.env["LEARNING_OS_RUNTIME_TESTS"] === "1";
const FIRST_TARGET = "ponder-bragg-2theta";
const PROVIDER_A = "learning-os-route-a";
const MODEL_A = "stub-cheap";
const PROVIDER_B = "learning-os-route-b";
const MODEL_B = "stub-reasoning";
const ROUTE_B = `${PROVIDER_B}/${MODEL_B}`;
/** A real wrong production in the crystallography pack's format. */
const WRONG_ANSWER = "d = 0.2087 nm, θ = 21.68°, 2θ = 41.361°";

interface SecondStub {
  calls(): number;
}

/** Registers the routed model on the stub runtime, with its own request counter. */
function registerSecondModel(ai: PiAiSdk, runtime: ModelRuntimeLike, providerId: string, modelId: string): SecondStub {
  let calls = 0;
  runtime.registerProvider(providerId, {
    name: "Learning_OS routed stub",
    baseUrl: "http://127.0.0.1:0/v1",
    apiKey: "stub-no-network",
    api: "learning-os-stub",
    models: [
      {
        type: "chat",
        id: modelId,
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

function withTempDir(run: (dir: string) => Promise<void>): Promise<void> {
  const dir = mkdtempSync(join(tmpdir(), "learnos-routing-runtime-"));
  return run(dir).finally(() => rmSync(dir, { recursive: true, force: true }));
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

describe("S-83 runtime — per-phase routing", () => {
  it("entering a routed phase switches to its model before the next request", { skip: !RUNTIME }, async () => {
    await withTempDir(async (dataDir) => {
      const { pi, ai } = await loadPiRuntime();
      const cheap = await createStubModel({ pi, ai }, { dataDir, providerId: PROVIDER_A, modelId: MODEL_A });
      const routed = registerSecondModel(ai, cheap.runtime, PROVIDER_B, MODEL_B);
      const opened = await openLearningOsSession(pi, cheap, { dataDir });
      try {
        assert.deepEqual(opened.errors, []);
        await command(opened.session, `/route set Target ${ROUTE_B} high`);
        assert.deepEqual(routingSetting(dataDir), { Target: { model: ROUTE_B, thinking: "high" } });

        await runAndSettle(opened.session, () => opened.session.prompt(`/study ${FIRST_TARGET}`));

        assert.equal(routed.calls(), 1, "the routed model answered the Target request");
        assert.equal(cheap.calls, 0, "the pre-route model made no request");
      } finally {
        opened.session.dispose();
        cheap.dispose();
      }
    });
  });

  it("with no routing nothing switches", { skip: !RUNTIME }, async () => {
    await withTempDir(async (dataDir) => {
      const { pi, ai } = await loadPiRuntime();
      const cheap = await createStubModel({ pi, ai }, { dataDir, providerId: PROVIDER_A, modelId: MODEL_A });
      const routed = registerSecondModel(ai, cheap.runtime, PROVIDER_B, MODEL_B);
      const opened = await openLearningOsSession(pi, cheap, { dataDir });
      try {
        assert.deepEqual(opened.errors, []);
        await runAndSettle(opened.session, () => opened.session.prompt(`/study ${FIRST_TARGET}`));

        assert.equal(cheap.calls, 1, "the session model answered, as /model chose");
        assert.equal(routed.calls(), 0, "no route means no switch");
      } finally {
        opened.session.dispose();
        cheap.dispose();
      }
    });
  });

  it("a phase without a route keeps the previous model", { skip: !RUNTIME }, async () => {
    await withTempDir(async (dataDir) => {
      const { pi, ai } = await loadPiRuntime();
      const cheap = await createStubModel({ pi, ai }, { dataDir, providerId: PROVIDER_A, modelId: MODEL_A });
      const routed = registerSecondModel(ai, cheap.runtime, PROVIDER_B, MODEL_B);
      const opened = await openLearningOsSession(pi, cheap, { dataDir });
      try {
        assert.deepEqual(opened.errors, []);
        await command(opened.session, `/route set Target ${ROUTE_B}`);
        await runAndSettle(opened.session, () => opened.session.prompt(`/study ${FIRST_TARGET}`));
        assert.equal(routed.calls(), 1, "Target is routed");

        // ClosedAttempt and Diagnose have no route: the previous model (B) stays.
        await command(opened.session, "/close");
        await runAndSettle(opened.session, () => opened.session.prompt(WRONG_ANSWER));

        assert.equal(routed.calls(), 2, "the unrouted Diagnose request kept the routed model");
        assert.equal(cheap.calls, 0, "the original model was not restored");
      } finally {
        opened.session.dispose();
        cheap.dispose();
      }
    });
  });

  it("/route set refuses a model the registry does not know", { skip: !RUNTIME }, async () => {
    await withTempDir(async (dataDir) => {
      const { pi, ai } = await loadPiRuntime();
      const cheap = await createStubModel({ pi, ai }, { dataDir, providerId: PROVIDER_A, modelId: MODEL_A });
      registerSecondModel(ai, cheap.runtime, PROVIDER_B, MODEL_B);
      const opened = await openLearningOsSession(pi, cheap, { dataDir });
      try {
        assert.deepEqual(opened.errors, []);

        await command(opened.session, `/route set Target ${ROUTE_B}`);
        assert.deepEqual(routingSetting(dataDir), { Target: { model: ROUTE_B } }, "a known model is stored");

        await command(opened.session, "/route set Target ghost/model");
        assert.deepEqual(
          routingSetting(dataDir),
          { Target: { model: ROUTE_B } },
          "the unknown model leaves the route untouched",
        );
      } finally {
        opened.session.dispose();
        cheap.dispose();
      }
    });
  });
});
