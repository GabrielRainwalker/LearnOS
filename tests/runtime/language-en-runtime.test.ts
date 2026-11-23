/**
 * S-98 — runtime behaviour of `language.en` through the real harness and the
 * real hooks: the passage is a source like any other (readable while visible,
 * vetoed and stripped from the model context during the closed attempt), and a
 * correct unaided vocabulary answer fills exactly `closed_production`.
 */
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, it } from "node:test";
import { fileURLToPath } from "node:url";

import { type Clock, Harness, MemoryStore } from "../../src/core/controller.ts";
import type { Target } from "../../src/core/types.ts";
import { loadSourceCorpus } from "../../src/ingestion/source-pages.ts";
import { loadCatalog } from "../../src/packs/catalog.ts";
import { LANGUAGE_EN_ID, languageEnPack, VOCABULARY_ITEMS } from "../../src/packs/language-en/index.ts";

const PASSAGES_DIR = fileURLToPath(new URL("../../src/packs/language-en/passages", import.meta.url));

let tick = 0;
const clock: Clock = { now: () => new Date(Date.UTC(2026, 10, 23, 12, 0, tick++)), id: () => `id-${tick++}` };

function catalogTarget(targetId: string): Target {
  const { targets } = loadCatalog(LANGUAGE_EN_ID);
  const target = targets.find((candidate) => candidate.targetId === targetId);
  assert.ok(target, `${targetId} is in the language.en catalog`);
  return target;
}

interface ContextMessage {
  role: string;
  toolName?: string;
  content?: Array<{ type: string; text: string }>;
  details?: unknown;
}

interface HookEvent {
  toolName?: string;
  messages?: readonly ContextMessage[];
}

type HookResult = { block?: boolean; reason?: string; messages?: readonly ContextMessage[] } | undefined;

type HookHandler = (event: HookEvent, ctx?: unknown) => Promise<HookResult> | HookResult;

interface HooksModule {
  register(runtime: unknown): void;
}

/** Registers the real hooks against a fake runtime, as the S-68 test does. */
async function registerHooks(harness: Harness, target: Target, figuresDir: string): Promise<Map<string, HookHandler>> {
  const handlers = new Map<string, HookHandler>();
  const runtime = {
    pi: {
      on(event: string, handler: HookHandler) {
        handlers.set(event, handler);
      },
    },
    paths: { figuresDir },
    session: { harness, target },
    refreshUi: () => {},
  };
  const url = new URL("../../extensions/learning-os/hooks.ts", import.meta.url).href;
  const hooks = (await import(url)) as HooksModule;
  hooks.register(runtime);
  return handlers;
}

const learnerMessage: ContextMessage = { role: "user", content: [{ type: "text", text: "Leia o texto." }] };
const statusMessage: ContextMessage = { role: "toolResult", toolName: "study_status", details: { phase: "Input" } };

describe("S-98 runtime — language.en through the harness", () => {
  it("the passage is unreadable and leaves the context during the closed attempt", async () => {
    const passage = loadSourceCorpus("tidal-energy", PASSAGES_DIR);
    const passageText = passage.blocks.map((block) => block.verbatim).join("\n");
    assert.match(passageText, /Tidal turbines stand on the sea floor/);
    assert.ok(passage.blocks.length > 0, "the authored passage has blocks");

    const target = catalogTarget("en-reading-short");
    const harness = Harness.begin(languageEnPack, new MemoryStore(), "s98-reading", target, clock);
    const figuresDir = mkdtempSync(join(tmpdir(), "learning-os-s98-figures-"));

    try {
      const handlers = await registerHooks(harness, target, figuresDir);
      const toolCall = handlers.get("tool_call");
      const context = handlers.get("context");
      assert.ok(toolCall, "the extension registered a tool_call hook");
      assert.ok(context, "the extension registered a context hook");

      const firstBlock = passage.blocks[0];
      assert.ok(firstBlock, "the passage has a first block");
      const sourceMessage: ContextMessage = {
        role: "toolResult",
        toolName: "source_read",
        content: [{ type: "text", text: firstBlock.verbatim }],
        details: {
          learningOsSource: true,
          learningOsHidden: { kind: "source" },
          sourceId: "tidal-energy",
          blockId: firstBlock.blockId,
        },
      };

      const read = harness.acceptTurn({
        phase: "Target",
        actionKind: "read",
        instruction: "Leia o trecho indicado.",
        sourceVisibility: "visible",
        hintLevel: "none",
        diagnosis: null,
      });
      assert.equal(read.status, "accepted");
      assert.equal(harness.snapshot().sourceVisibility, "visible", "the passage is readable before the attempt");
      assert.equal(await toolCall({ toolName: "source_read" }, undefined), undefined, "source_read is allowed");
      assert.equal(
        await context({ messages: [learnerMessage, sourceMessage, statusMessage] }),
        undefined,
        "while visible, nothing leaves the context",
      );

      harness.closeSource();
      assert.equal(harness.phase, "ClosedAttempt");
      assert.equal(harness.snapshot().sourceVisibility, "hidden");

      const blocked = await toolCall({ toolName: "source_read" }, undefined);
      assert.ok(blocked, "source_read is vetoed while the source is closed");
      assert.equal(blocked.block, true);
      assert.match(blocked.reason ?? "", /source is closed/i);

      const filtered = await context({ messages: [learnerMessage, sourceMessage, statusMessage] });
      assert.ok(filtered, "the context hook removed the passage");
      assert.deepEqual(filtered.messages, [learnerMessage, statusMessage]);
      assert.equal(
        JSON.stringify(filtered.messages).includes("Tidal turbines stand on the sea floor"),
        false,
        "the passage text is not in the model context during the closed attempt",
      );
    } finally {
      rmSync(figuresDir, { recursive: true, force: true });
    }
  });

  it("a correct unaided vocabulary answer fills closed_production", () => {
    const target = catalogTarget("en-vocab-science");
    const harness = Harness.begin(languageEnPack, new MemoryStore(), "s98-vocab", target, clock);

    const read = harness.acceptTurn({
      phase: "Target",
      actionKind: "read",
      instruction: "Leia o trecho indicado.",
      sourceVisibility: "visible",
      hintLevel: "none",
      diagnosis: null,
    });
    assert.equal(read.status, "accepted");
    const attempt = harness.acceptTurn({
      phase: "Input",
      actionKind: "attempt",
      instruction: "Responda com a fonte fechada.",
      sourceVisibility: "visible",
      hintLevel: "none",
      diagnosis: null,
    });
    assert.equal(attempt.status, "accepted");
    assert.equal(harness.snapshot().sourceVisibility, "hidden");

    const first = VOCABULARY_ITEMS[0];
    assert.ok(first, "the vocabulary list is not empty");
    assert.equal(harness.snapshot().currentItem.publicParameters["prompt"], first.prompt);

    const outcome = harness.submitAttempt("  Photosynthesis ");
    assert.equal(outcome.verification.ok, true);
    assert.deepEqual(outcome.verification.failedFields, []);
    assert.equal(outcome.attempt.hintLevel, "none", "the attempt was unaided");
    assert.equal(outcome.attempt.sourceVisibility, "hidden", "the attempt was produced with the source closed");
    assert.equal(outcome.slotFilled, "closed_production");
    assert.deepEqual(
      harness.snapshot().slots.map((slot) => slot.slot),
      ["closed_production"],
    );
    assert.deepEqual(outcome.slotsRemaining, ["new_item_execution", "later_retrieval"]);
  });
});
