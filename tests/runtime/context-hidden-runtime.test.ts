/**
 * S-68 runtime — the `context` hook hides by kind.
 *
 * The extension, the hook registrations and the harness are real; Pi itself is
 * a small fake that records the handlers, as in the S-61 runtime test. The
 * source block here carries only `details.learningOsHidden` (no legacy
 * `learningOsSource`), so the test proves the new mechanism on its own.
 */
import assert from "node:assert/strict";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, it } from "node:test";

import { Harness } from "../../src/core/controller.ts";
import type { Target } from "../../src/core/types.ts";
import { crystallographyPack } from "../../src/packs/crystallography/index.ts";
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

interface ContextMessage {
  role: string;
  toolName?: string;
  content?: Array<{ type: string; text: string }>;
  details?: unknown;
}

interface ContextEvent {
  messages: readonly ContextMessage[];
}

type ContextResult = { messages: readonly ContextMessage[] } | undefined;

type HookHandler = (event: ContextEvent, ctx: unknown) => Promise<ContextResult> | ContextResult;

interface FakeRuntime {
  pi: { on(event: string, handler: HookHandler): void };
  paths: { figuresDir: string };
  store: SqliteLearnerStore;
  session: { harness: Harness; target: Target } | null;
  refreshUi(ctx: unknown): void;
}

interface HooksModule {
  register(runtime: FakeRuntime): void;
}

interface ContextRuntime {
  harness: Harness;
  filter(event: ContextEvent): Promise<ContextResult>;
}

async function loadModule<T>(path: string): Promise<T> {
  const url = new URL(`../../extensions/learning-os/${path}`, import.meta.url).href;
  return (await import(url)) as T;
}

async function withContextRuntime(run: (context: ContextRuntime) => Promise<void>): Promise<void> {
  const learner = new SqliteLearnerStore(":memory:");
  const harness = Harness.begin(crystallographyPack, learner, "s68-session", target);
  const handlers = new Map<string, HookHandler>();
  const rt: FakeRuntime = {
    pi: {
      on(event, handler) {
        handlers.set(event, handler);
      },
    },
    paths: { figuresDir: join(tmpdir(), "learning-os-s68-figures") },
    store: learner,
    session: { harness, target },
    refreshUi: () => {},
  };

  try {
    const hooks = await loadModule<HooksModule>("hooks.ts");
    hooks.register(rt);
    const handler = handlers.get("context");
    assert.ok(handler, "the extension registered a context hook");
    await run({ harness, filter: (event) => Promise.resolve(handler(event, undefined)) });
  } finally {
    learner.close();
  }
}

const learnerMessage: ContextMessage = { role: "user", content: [{ type: "text", text: "Qual é o d_hkl?" }] };

const sourceBlock: ContextMessage = {
  role: "toolResult",
  toolName: "source_read",
  content: [{ type: "text", text: "1/d² = (h² + k² + l²)/a²" }],
  details: { learningOsHidden: { kind: "source" }, sourceId: "notes", blockId: "b1" },
};

const statusBlock: ContextMessage = {
  role: "toolResult",
  toolName: "study_status",
  content: [{ type: "text", text: "phase=ClosedAttempt" }],
  details: { phase: "ClosedAttempt" },
};

describe("S-68 runtime — context hides by kind", () => {
  it("a source block tagged only with learningOsHidden leaves the model context when the source closes", async () => {
    await withContextRuntime(async ({ harness, filter }) => {
      assert.equal(harness.snapshot().sourceVisibility, "visible", "the source is visible in Target");

      harness.closeSource();
      assert.equal(harness.snapshot().sourceVisibility, "hidden");

      const result = await filter({ messages: [learnerMessage, sourceBlock, statusBlock] });

      assert.ok(result, "the hook returned a filtered message list");
      assert.deepEqual(result.messages, [learnerMessage, statusBlock]);
    });
  });

  it("a block tagged with a kind that is not hidden stays in the context", async () => {
    await withContextRuntime(async ({ harness, filter }) => {
      const figureBlock: ContextMessage = {
        role: "toolResult",
        toolName: "figure",
        content: [{ type: "text", text: "figura original da fonte · p. 12, fig. 1" }],
        details: { learningOsHidden: { kind: "figure" }, sourceId: "notes" },
      };
      const solutionBlock: ContextMessage = {
        role: "toolResult",
        toolName: "predicted_solution",
        content: [{ type: "text", text: "2θ = 43,36°" }],
        details: { learningOsHidden: { kind: "expected_solution" } },
      };

      harness.closeSource();
      assert.equal(harness.snapshot().sourceVisibility, "hidden");

      const result = await filter({ messages: [learnerMessage, sourceBlock, figureBlock, solutionBlock] });

      assert.ok(result, "only the source block was dropped");
      assert.deepEqual(result.messages, [learnerMessage, figureBlock, solutionBlock]);
    });
  });
});
