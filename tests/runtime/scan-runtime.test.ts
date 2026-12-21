/**
 * S-92 runtime — `/scan` with a stub vision model.
 *
 * The Pi host is the small fake used by the other runtime tests; the harness,
 * SQLite stores, hooks and the data lane are real. The vision helper is a
 * scripted stub, so no network call leaves the process and the test can assert
 * the exact request it received.
 */
import assert from "node:assert/strict";
import { existsSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { describe, it } from "node:test";

import { DEFAULT_LIMITS } from "../../src/core/budget.ts";
import { Harness } from "../../src/core/controller.ts";
import type { Target } from "../../src/core/types.ts";
import { crystallographyPack } from "../../src/packs/crystallography/index.ts";
import type { SqliteEvidenceStore } from "../../src/state/evidence-store.ts";
import type { SqliteLearnerStore } from "../../src/state/learner-store.ts";

const PNG_SIGNATURE = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
const TRANSCRIPTION = "d = 0.2087 nm, θ = 21.68°, 2θ = 43.36°";
const SENTINEL = "TRANSCRICAO-PENDENTE-9f2c: d = 0.2087 nm, 2θ = 43.36°";

const TARGET: Target = {
  targetId: "ponder-bragg-2theta",
  statement: "Calcular d_hkl cúbico e θ/2θ pela Lei de Bragg para Cu (111), λ = 0,1542 nm",
  domainId: crystallographyPack.id,
  domainVersion: crystallographyPack.version,
  retention: "fluente",
  requiredSlots: ["closed_production", "new_item_execution", "later_retrieval"],
  hiddenCues: [],
  publicParameters: { a_nm: 0.3615, hkl: [1, 1, 1], wavelength_nm: 0.1542, order: 1 },
};

interface Paths {
  dataDir: string;
  profile: string;
  dir: string;
  learnerDb: string;
  evidenceDb: string;
  sourcesDir: string;
  figuresDir: string;
  notesDir: string;
  backupsDir: string;
  catalogDir: string;
  profileLocked: boolean;
}

interface CommandDefinition {
  description?: string;
  handler(args: string | undefined, ctx: unknown): Promise<void>;
}

type HookHandler = (event: unknown, ctx: unknown) => Promise<unknown> | unknown;

interface FakeRuntime {
  pi: {
    registerCommand(name: string, definition: CommandDefinition): void;
    on(event: string, handler: HookHandler): void;
    sendUserMessage(text: string): void;
  };
  paths: Paths;
  store: SqliteLearnerStore;
  evidence: SqliteEvidenceStore;
  session: { harness: Harness; target: Target } | null;
  refreshUi(ctx: unknown): void;
}

interface StoresModule {
  resolveDataPaths(env: Record<string, string | undefined>): Paths;
  openStores(paths: Paths): { store: SqliteLearnerStore; evidence: SqliteEvidenceStore };
}

interface RegisterModule {
  register(rt: FakeRuntime): void;
}

interface DataModule {
  registerDataCommands(rt: FakeRuntime): void;
}

interface VisionModule {
  pendingScan(rt: FakeRuntime): { scanId: string; text: string } | null;
  VISION_INSTRUCTION: string;
}

interface StubVision {
  readonly calls: number;
  readonly requests: unknown[];
  readonly ctx: unknown;
  readonly notifications: string[];
}

function pngBytes(payload: string): Buffer {
  return Buffer.concat([PNG_SIGNATURE, Buffer.from(payload, "utf8")]);
}

async function loadModule<T>(path: string): Promise<T> {
  const url = new URL(`../../extensions/learning-os/${path}`, import.meta.url).href;
  return (await import(url)) as T;
}

function stubVision(text: string, provider = "stub", modelId = "vision"): StubVision {
  const requests: unknown[] = [];
  const notifications: string[] = [];
  let calls = 0;
  const model = {
    provider,
    id: modelId,
    api: "stub-vision",
    name: "Stub vision",
    cost: { input: 1, output: 2, cacheRead: 0, cacheWrite: 0 },
  };

  const ctx = {
    hasUI: false,
    cwd: process.cwd(),
    ui: {
      setStatus: () => {},
      setWidget: () => {},
      notify: (message: string) => {
        notifications.push(message);
      },
    },
    modelRegistry: {
      find(candidateProvider: string, candidateModel: string) {
        return candidateProvider === provider && candidateModel === modelId ? model : undefined;
      },
      async complete(_model: unknown, context: unknown) {
        calls += 1;
        requests.push(structuredClone(context));
        return {
          role: "assistant",
          api: model.api,
          provider,
          model: modelId,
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
      },
    },
  };

  return {
    get calls() {
      return calls;
    },
    requests,
    ctx,
    notifications,
  };
}

function attachedClosedAttempt(rt: FakeRuntime, sessionId: string): Harness {
  const harness = Harness.begin(crystallographyPack, rt.store, sessionId, TARGET);
  harness.closeSource();
  rt.session = { harness, target: TARGET };
  return harness;
}

function hook(handlers: Map<string, HookHandler[]>, event: string): HookHandler {
  const list = handlers.get(event) ?? [];
  assert.equal(list.length, 1, `the extension registers one '${event}' hook`);
  return list[0] as HookHandler;
}

function command(commands: Map<string, CommandDefinition>, name: string): CommandDefinition {
  const definition = commands.get(name);
  assert.ok(definition, `/${name} is registered`);
  return definition;
}

async function withRuntime(
  run: (context: {
    rt: FakeRuntime;
    commands: Map<string, CommandDefinition>;
    handlers: Map<string, HookHandler[]>;
    sent: string[];
    vision: VisionModule;
  }) => Promise<void>,
): Promise<void> {
  const dir = mkdtempSync(join(tmpdir(), "learnos-scan-runtime-"));
  const stores = await loadModule<StoresModule>("stores.ts");
  const paths = stores.resolveDataPaths({
    LEARNING_OS_DATA_DIR: dir,
    LEARNING_OS_PROFILE_DIR: dir,
  });
  const handles = stores.openStores(paths);

  const commands = new Map<string, CommandDefinition>();
  const handlers = new Map<string, HookHandler[]>();
  const sent: string[] = [];
  const rt: FakeRuntime = {
    pi: {
      registerCommand(name, definition) {
        commands.set(name, definition);
      },
      on(event, handler) {
        const list = handlers.get(event) ?? [];
        list.push(handler);
        handlers.set(event, list);
      },
      sendUserMessage(text) {
        sent.push(text);
      },
    },
    paths,
    store: handles.store,
    evidence: handles.evidence,
    session: null,
    refreshUi: () => {},
  };

  // The index composition order: hooks, then the data lane.
  (await loadModule<RegisterModule>("hooks.ts")).register(rt);
  (await loadModule<DataModule>("commands/data/index.ts")).registerDataCommands(rt);
  const vision = await loadModule<VisionModule>("vision-helper.ts");

  try {
    await run({ rt, commands, handlers, sent, vision });
  } finally {
    handles.store.close();
    handles.evidence.close();
    rmSync(dir, { recursive: true, force: true });
  }
}

function answerFile(rt: FakeRuntime, name = "resposta.png", payload = "escrita à mão"): string {
  const path = join(rt.paths.dataDir, name);
  writeFileSync(path, pngBytes(payload));
  return path;
}

function usageRows(learnerDb: string): Array<Record<string, unknown>> {
  const db = new DatabaseSync(learnerDb);
  try {
    return db.prepare("SELECT task, provider, model, cost_usd FROM model_usage ORDER BY id").all();
  } finally {
    db.close();
  }
}

describe("S-92 runtime — /scan", () => {
  it("the vision request contains the image and the fixed instruction and nothing else", async () => {
    await withRuntime(async ({ rt, commands, vision }) => {
      const helper = stubVision(TRANSCRIPTION);
      attachedClosedAttempt(rt, "s-scan-request");
      const file = answerFile(rt, "resposta.png", "conteúdo da imagem");

      await command(commands, "scan").handler(`--model stub/vision`, helper.ctx);
      await command(commands, "scan").handler(file, helper.ctx);

      assert.equal(helper.calls, 1, "one completion");
      assert.equal(helper.requests.length, 1, "one request");
      const request = helper.requests[0] as {
        messages?: Array<{
          role?: string;
          content?: Array<{ type?: string; text?: string; data?: string; mimeType?: string }>;
        }>;
      };
      assert.deepEqual(Object.keys(request), ["messages"], "nothing but the messages is sent");
      assert.equal(request.messages?.length, 1, "one user message");
      const message = request.messages?.[0];
      assert.equal(message?.role, "user");
      assert.equal(message?.content?.length, 2, "the image and the fixed instruction, and nothing else");

      const image = message?.content?.[0];
      assert.equal(image?.type, "image");
      assert.equal(image?.data, pngBytes("conteúdo da imagem").toString("base64"));
      assert.equal(image?.mimeType, "image/png");

      const instruction = message?.content?.[1];
      assert.equal(instruction?.type, "text");
      assert.equal(instruction?.text, vision.VISION_INSTRUCTION);

      const serialized = JSON.stringify(request);
      assert.ok(!serialized.includes(TARGET.statement), "the target statement never reaches the helper");
      assert.ok(!serialized.includes("Calcular d_hkl"), "no expected value or hidden cue reaches the helper");

      const rows = usageRows(rt.paths.learnerDb);
      assert.equal(rows.length, 1, "the helper call is in the ledger");
      assert.equal(rows[0]?.task, "vision");
      assert.equal(rows[0]?.provider, "stub");
      assert.equal(rows[0]?.model, "vision");
    });
  });

  it("no attempt exists before /scan confirm", async () => {
    await withRuntime(async ({ rt, commands, sent }) => {
      const helper = stubVision(TRANSCRIPTION);
      const harness = attachedClosedAttempt(rt, "s-scan-pending");
      const file = answerFile(rt);

      await command(commands, "scan").handler(`--model stub/vision`, helper.ctx);
      await command(commands, "scan").handler(file, helper.ctx);

      const state = harness.snapshot();
      assert.equal(state.phase, "ClosedAttempt", "the attempt is still open");
      assert.deepEqual(state.attempts, [], "the transcription is not an attempt");
      assert.deepEqual(state.slots, [], "nothing fills a slot before confirmation");
      assert.deepEqual(sent, [], "nothing reaches the tutor before confirmation");
      assert.equal(helper.notifications.at(-1), TRANSCRIPTION, "the learner sees the transcription");
    });
  });

  it("/scan confirm records exactly one attempt with the confirmed text, through the same capture as typing", async () => {
    await withRuntime(async ({ rt, commands, handlers, sent }) => {
      const helper = stubVision(TRANSCRIPTION);
      const harness = attachedClosedAttempt(rt, "s-scan-confirm");
      const file = answerFile(rt);

      await command(commands, "scan").handler(`--model stub/vision`, helper.ctx);
      await command(commands, "scan").handler(file, helper.ctx);
      await command(commands, "scan").handler("confirm", helper.ctx);

      let state = harness.snapshot();
      assert.equal(state.attempts.length, 1, "exactly one attempt");
      assert.equal(state.attempts[0]?.production, TRANSCRIPTION, "the confirmed text is the production");
      assert.equal(sent.length, 1, "the tutor receives the transformed text once");
      assert.match(sent[0] ?? "", new RegExp(`^${TRANSCRIPTION.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}`));

      // Pi fires the `input` hook for `sendUserMessage`; the one-shot guard must
      // stop it recording the same production again.
      await hook(handlers, "input")({ text: sent[0], source: "extension" }, helper.ctx);
      state = harness.snapshot();
      assert.equal(state.attempts.length, 1, "the extension message is not captured a second time");

      await withRuntime(async ({ rt: typedRt, handlers: typedHandlers }) => {
        const typed = stubVision(TRANSCRIPTION);
        const typedHarness = attachedClosedAttempt(typedRt, "s-scan-typed");

        const transformed = await hook(typedHandlers, "input")(
          { text: TRANSCRIPTION, source: "interactive" },
          typed.ctx,
        );
        assert.ok(transformed, "the typed answer is transformed by the same capture");

        const typedAttempt = typedHarness.snapshot().attempts[0];
        const scannedAttempt = harness.snapshot().attempts[0];
        assert.ok(typedAttempt && scannedAttempt);
        for (const field of [
          "phase",
          "itemId",
          "production",
          "sourceVisibility",
          "hintLevel",
          "diagnosis",
          "itemTaintedAtProduction",
        ] as const) {
          assert.deepEqual(scannedAttempt[field], typedAttempt[field], `${field} matches a typed attempt`);
        }
        assert.deepEqual(scannedAttempt.verification, typedAttempt.verification, "same verifier outcome");
        assert.deepEqual(
          typedHarness.snapshot().slots.map((slot) => slot.slot),
          harness.snapshot().slots.map((slot) => slot.slot),
          "same slot rules",
        );
      });
    });
  });

  it("/scan edit replaces the transcription that will be confirmed", async () => {
    await withRuntime(async ({ rt, commands, sent, vision }) => {
      const helper = stubVision(TRANSCRIPTION);
      const harness = attachedClosedAttempt(rt, "s-scan-edit");
      const file = answerFile(rt);
      const edited = "d = 0.2087 nm, θ = 21.68°, 2θ = 40.000°";

      await command(commands, "scan").handler(`--model stub/vision`, helper.ctx);
      await command(commands, "scan").handler(file, helper.ctx);
      await command(commands, "scan").handler(`edit ${edited}`, helper.ctx);

      assert.equal(vision.pendingScan(rt)?.text, edited, "the pending transcription was replaced");
      assert.equal(helper.notifications.at(-1), edited, "the learner sees the edited text again");

      await command(commands, "scan").handler("confirm", helper.ctx);

      const state = harness.snapshot();
      assert.equal(state.attempts.length, 1, "one attempt");
      assert.equal(state.attempts[0]?.production, edited, "the confirmed text is the edited one");
      assert.match(sent[0] ?? "", /2θ = 40\.000°/, "only the edited text reaches the tutor");
      assert.ok(!(sent[0] ?? "").includes(TRANSCRIPTION), "the original transcription is not sent");
    });
  });

  it("/scan is refused outside a closed attempt", async () => {
    await withRuntime(async ({ rt, commands }) => {
      const helper = stubVision(TRANSCRIPTION);
      const harness = Harness.begin(crystallographyPack, rt.store, "s-scan-open", TARGET);
      rt.session = { harness, target: TARGET };
      const file = answerFile(rt);

      await command(commands, "scan").handler(file, helper.ctx);

      assert.equal(helper.calls, 0, "no model call");
      assert.equal(harness.snapshot().attempts.length, 0, "no attempt");
      assert.match(
        helper.notifications.at(-1) ?? "",
        /A digitalização vale para a sua resposta numa tentativa fechada/,
        "the refusal explains when /scan is available",
      );
      assert.equal(existsSync(join(rt.paths.dir, "scans")), false, "nothing was stored");
    });
  });

  it("the transcription never appears in the model context before confirmation", async () => {
    await withRuntime(async ({ rt, commands, handlers, sent }) => {
      const helper = stubVision(SENTINEL);
      attachedClosedAttempt(rt, "s-scan-context");
      const file = answerFile(rt);

      await command(commands, "scan").handler(`--model stub/vision`, helper.ctx);
      await command(commands, "scan").handler(file, helper.ctx);

      assert.match(helper.notifications.at(-1) ?? "", /TRANSCRICAO-PENDENTE-9f2c/, "the learner sees it");
      assert.deepEqual(sent, [], "nothing was sent to the tutor");

      const before = await hook(handlers, "before_agent_start")({}, helper.ctx);
      const filtered = await hook(handlers, "context")(
        { messages: [{ role: "user", content: [{ type: "text", text: "qual é o próximo passo?" }] }] },
        helper.ctx,
      );
      assert.ok(!JSON.stringify(before ?? null).includes("TRANSCRICAO-PENDENTE-9f2c"));
      assert.ok(!JSON.stringify(filtered ?? null).includes("TRANSCRICAO-PENDENTE-9f2c"));
      assert.ok(
        !JSON.stringify(rt.session?.harness.snapshot() ?? null).includes("TRANSCRICAO-PENDENTE-9f2c"),
        "the transcription is not pedagogical state",
      );
    });
  });

  it("with the budget spent or no vision model set, no call is made", async () => {
    await withRuntime(async ({ rt, commands }) => {
      const helper = stubVision(TRANSCRIPTION);
      attachedClosedAttempt(rt, "s-scan-no-model");
      const file = answerFile(rt);

      await command(commands, "scan").handler(file, helper.ctx);

      assert.equal(helper.calls, 0, "no setting means no call");
      assert.match(helper.notifications.at(-1) ?? "", /helper\.vision/);
      assert.match(helper.notifications.at(-1) ?? "", /\/scan --model/);
    });

    await withRuntime(async ({ rt, commands }) => {
      const helper = stubVision(TRANSCRIPTION);
      const harness = attachedClosedAttempt(rt, "s-scan-budget");
      const file = answerFile(rt);

      await command(commands, "scan").handler(`--model stub/vision`, helper.ctx);
      rt.store.recordModelUsage({
        at: new Date().toISOString(),
        sessionId: harness.snapshot().sessionId,
        task: "tutor_turn",
        provider: "stub",
        model: "vision",
        inputTokens: 0,
        outputTokens: 0,
        cacheReadTokens: 0,
        cacheWriteTokens: 0,
        costUsd: DEFAULT_LIMITS.sessionUsd,
      });

      await command(commands, "scan").handler(file, helper.ctx);

      assert.equal(helper.calls, 0, "the refusal stops before the model call");
      assert.equal(harness.snapshot().attempts.length, 0, "no attempt");
      assert.match(helper.notifications.at(-1) ?? "", /limite de gasto da sessão/);
      const refusal = rt.store
        .listBudgetEvents()
        .filter((event) => event.kind === "refused")
        .at(-1);
      assert.ok(refusal, "the refusal is in the audit log");
      assert.match(refusal.detail ?? "", /task=vision/);
    });
  });
});
