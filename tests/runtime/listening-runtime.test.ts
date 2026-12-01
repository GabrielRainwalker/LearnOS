/**
 * S-158 — Escuta through the real harness, the real SQLite stores and the real
 * hooks.
 *
 * The transcript is a source: the harness hides it like a book while the
 * attempt is closed, and the reading tools are vetoed. The answer is checked
 * against the key the EvidenceStore holds, never against the model's text. An
 * item whose quote is not in the transcript never enters the store, and a wrong
 * answer puts the missed word in the Idiomas vocabulary.
 */
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, it } from "node:test";

import { type Clock, Harness, MemoryStore } from "../../src/core/controller.ts";
import type { Target } from "../../src/core/types.ts";
import {
  LANGUAGE_EN_ID,
  languageEnPack,
  parseSubmission,
  setListeningKeyResolver,
} from "../../src/packs/language-en/index.ts";
import {
  type EvidenceBlock,
  type ListeningItemInput,
  listeningKeyResolver,
  SqliteEvidenceStore,
} from "../../src/state/evidence-store.ts";
import { SqliteLearnerStore } from "../../src/state/learner-store.ts";
import { ensureProfile, profilePaths } from "../../src/state/profiles.ts";
import type { IdiomasView } from "../../web/views/idiomas.ts";
import { loadView } from "../../web/views.ts";

const SEGMENT_ID = "listening-1";
const TRANSCRIPT_SOURCE = "transcript-1";
const ITEM_ID = "listen-turbines";

const TRANSCRIPT: readonly string[] = [
  "Tidal turbines stand on the sea floor and turn with the moving water.",
  "The strongest currents arrive twice a day, when the moon and the sun pull together.",
];

const BLOCKS: readonly EvidenceBlock[] = TRANSCRIPT.map((verbatim, index) => ({
  sourceId: TRANSCRIPT_SOURCE,
  blockId: `b-${index + 1}`,
  locator: index === 0 ? "00:45–00:52" : "00:52–01:02",
  verbatim,
  extractionConfidence: "high",
}));

let tick = 0;
const clock: Clock = { now: () => new Date(Date.UTC(2026, 11, 1, 12, 0, tick++)), id: () => `id-${tick++}` };

const TARGET: Target = {
  targetId: ITEM_ID,
  statement: "Ouça o trecho e escreva a frase pedida, com a legenda fechada.",
  domainId: LANGUAGE_EN_ID,
  domainVersion: languageEnPack.version,
  retention: "consultar",
  requiredSlots: ["closed_production"],
  hiddenCues: [],
  publicParameters: { kind: "listening", segmentId: SEGMENT_ID, itemId: ITEM_ID },
};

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

interface ListeningModule {
  keepListeningItems(
    candidates: readonly { prompt: string; key: { answer: string }; quote: string }[],
    blocks: readonly Pick<EvidenceBlock, "blockId" | "verbatim">[],
  ): { kept: readonly unknown[]; discarded: readonly { reason: string }[] };
}

const LISTENING_URL = new URL("../../extensions/learning-os/commands/sources/listening.ts", import.meta.url).href;

function itemInput(overrides: Partial<ListeningItemInput> = {}): ListeningItemInput {
  return {
    itemId: ITEM_ID,
    segmentId: SEGMENT_ID,
    prompt: "Ditado: escreva a frase que você ouve entre 00:45 e 00:52.",
    key: { answer: TRANSCRIPT[0] ?? "" },
    quote: TRANSCRIPT[0] ?? "",
    ...overrides,
  };
}

function seedListening(evidence: SqliteEvidenceStore): void {
  evidence.addSource({
    sourceId: TRANSCRIPT_SOURCE,
    hash: "sha256:transcript",
    role: "primary",
    authority: 1,
    lineage: "independent",
    title: "Palestra — transcrição",
  });
  evidence.addBlocks(
    TRANSCRIPT_SOURCE,
    BLOCKS.map((block) => ({
      blockId: block.blockId,
      locator: block.locator,
      verbatim: block.verbatim,
      extractionConfidence: block.extractionConfidence,
    })),
  );
  evidence.addListeningSegment({
    segmentId: SEGMENT_ID,
    lang: "en",
    url: "https://www.youtube.com/watch?v=abc123",
    startSec: 45,
    endSec: 150,
    title: "Tidal power",
    level: "B1",
    transcriptSourceId: TRANSCRIPT_SOURCE,
  });
  evidence.addListeningItems([itemInput()]);
}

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

const learnerMessage: ContextMessage = { role: "user", content: [{ type: "text", text: "Ouça o trecho." }] };
const statusMessage: ContextMessage = { role: "toolResult", toolName: "study_status", details: { phase: "Input" } };

function answer(harness: Harness, production: string): void {
  const read = harness.acceptTurn({
    phase: "Target",
    actionKind: "read",
    instruction: "Ouça o trecho antes de responder.",
    sourceVisibility: "visible",
    hintLevel: "none",
    diagnosis: null,
  });
  assert.equal(read.status, "accepted");
  const attempt = harness.acceptTurn({
    phase: "Input",
    actionKind: "attempt",
    instruction: "Responda com a legenda fechada.",
    sourceVisibility: "visible",
    hintLevel: "none",
    diagnosis: null,
  });
  assert.equal(attempt.status, "accepted");
  assert.equal(harness.snapshot().sourceVisibility, "hidden");
  harness.submitAttempt(production);
}

describe("S-158 runtime — Escuta", () => {
  it("a listening answer is verified against the stored key, not the model", () => {
    const evidence = new SqliteEvidenceStore(":memory:");
    try {
      seedListening(evidence);
      const resolver = listeningKeyResolver(evidence);
      setListeningKeyResolver(resolver);
      assert.match(resolver.prompt(ITEM_ID)?.text ?? "", /Ditado/);
      assert.equal(
        JSON.stringify(resolver.prompt(ITEM_ID)).includes("Tidal turbines stand"),
        false,
        "the prompt the verifier sees carries no key",
      );

      const correct = languageEnPack.verify(TARGET, parseSubmission(TRANSCRIPT[0] ?? "").values);
      assert.equal(correct.ok, true, "the stored key verifies the right answer");
      assert.deepEqual(correct.failedFields, []);

      // A plausible answer a model might volunteer is still wrong: only the
      // stored key decides.
      const plausible = languageEnPack.verify(TARGET, parseSubmission("wind power").values);
      assert.equal(plausible.ok, false);
      assert.deepEqual(plausible.failedFields, ["answer"]);

      // Change the stored key and the same production flips: the verifier
      // reads the store, not a model transcript.
      evidence.addListeningItems([itemInput({ key: { answer: "wind power" } })]);
      assert.equal(
        languageEnPack.verify(TARGET, parseSubmission(TRANSCRIPT[0] ?? "").values).ok,
        false,
        "the old answer no longer verifies after the key changes",
      );
      assert.equal(languageEnPack.verify(TARGET, parseSubmission("wind power").values).ok, true);

      setListeningKeyResolver(null);
      assert.equal(
        languageEnPack.verify(TARGET, parseSubmission("wind power").values).ok,
        false,
        "without a resolver nothing passes",
      );
    } finally {
      setListeningKeyResolver(null);
      evidence.close();
    }
  });

  it("the transcript is hidden while the attempt is closed", async () => {
    const target = TARGET;
    const harness = Harness.begin(languageEnPack, new MemoryStore(), "s158-closed", target, clock);
    const figuresDir = mkdtempSync(join(tmpdir(), "learning-os-s158-figures-"));

    try {
      const handlers = await registerHooks(harness, target, figuresDir);
      const toolCall = handlers.get("tool_call");
      const context = handlers.get("context");
      assert.ok(toolCall, "the extension registered a tool_call hook");
      assert.ok(context, "the extension registered a context hook");

      const sourceMessage: ContextMessage = {
        role: "toolResult",
        toolName: "source_read",
        content: [{ type: "text", text: TRANSCRIPT[0] ?? "" }],
        details: {
          learningOsSource: true,
          learningOsHidden: { kind: "source" },
          sourceId: TRANSCRIPT_SOURCE,
          blockId: "b-1",
        },
      };

      const read = harness.acceptTurn({
        phase: "Target",
        actionKind: "read",
        instruction: "Ouça o trecho antes de responder.",
        sourceVisibility: "visible",
        hintLevel: "none",
        diagnosis: null,
      });
      assert.equal(read.status, "accepted");
      assert.equal(harness.snapshot().sourceVisibility, "visible", "the transcript is readable before the attempt");

      harness.closeSource();
      assert.equal(harness.phase, "ClosedAttempt");
      assert.equal(harness.snapshot().sourceVisibility, "hidden");

      const blocked = await toolCall({ toolName: "source_read" }, undefined);
      assert.ok(blocked, "source_read is vetoed while the transcript is closed");
      assert.equal(blocked.block, true);
      assert.match(blocked.reason ?? "", /source is closed/i);

      const filtered = await context({ messages: [learnerMessage, sourceMessage, statusMessage] });
      assert.ok(filtered, "the context hook removed the transcript");
      assert.deepEqual(filtered.messages, [learnerMessage, statusMessage]);
      assert.equal(
        JSON.stringify(filtered.messages).includes("Tidal turbines stand on the sea floor"),
        false,
        "the transcript text is not in the model context during the closed attempt",
      );
    } finally {
      rmSync(figuresDir, { recursive: true, force: true });
    }
  });

  it("an item whose quote is not in the transcript is discarded", async () => {
    const listening = (await import(LISTENING_URL)) as ListeningModule;
    const candidates = [
      { prompt: "Ditado: frase 1.", key: { answer: TRANSCRIPT[0] ?? "" }, quote: TRANSCRIPT[0] ?? "" },
      { prompt: "Ditado: frase inventada.", key: { answer: "invented" }, quote: "a phrase nobody said" },
    ];
    const { kept, discarded } = listening.keepListeningItems(
      candidates,
      BLOCKS.map((block) => ({ blockId: block.blockId, verbatim: block.verbatim })),
    );
    assert.equal(kept.length, 1, "only the verbatim quote is kept");
    assert.equal(discarded.length, 1);
    assert.match(discarded[0]?.reason ?? "", /citation/);

    const evidence = new SqliteEvidenceStore(":memory:");
    try {
      seedListening(evidence);
      const stored = evidence.addListeningItems([
        itemInput({ itemId: "listen-valid", quote: TRANSCRIPT[1] ?? "", key: { answer: TRANSCRIPT[1] ?? "" } }),
        itemInput({ itemId: "listen-invalid", quote: "absent from every block", key: { answer: "absent" } }),
      ]);
      assert.deepEqual(
        stored.map((item) => item.itemId),
        ["listen-valid"],
        "the store discards an item whose quote is not in the transcript",
      );
      assert.deepEqual(
        evidence.listeningItems(SEGMENT_ID).map((item) => item.itemId),
        [ITEM_ID, "listen-valid"],
      );
      assert.equal(evidence.listeningKey("listen-invalid"), null);
    } finally {
      evidence.close();
    }
  });

  it("a wrong answer adds the missed words to vocabulary", () => {
    const dataDir = mkdtempSync(join(tmpdir(), "learning-os-s158-vocabulary-"));
    try {
      const paths = profilePaths(dataDir, "default");
      ensureProfile(paths);

      const evidence = new SqliteEvidenceStore(paths.evidenceDb);
      const learner = new SqliteLearnerStore(paths.learnerDb);
      try {
        seedListening(evidence);
        setListeningKeyResolver(listeningKeyResolver(evidence));

        const harness = Harness.begin(languageEnPack, learner, "s158-wrong", TARGET, clock);
        answer(harness, "wind power");

        const wrongView = loadView(paths, "idiomas") as unknown as IdiomasView;
        const missed = wrongView.vocabulary.words.filter((word) => word.origin === "mistake");
        assert.equal(missed.length, 1, "the wrong answer added exactly one missed word");
        assert.equal(missed[0]?.text, TRANSCRIPT[0]);
        assert.equal(missed[0]?.segmentId, SEGMENT_ID);

        // A later correct answer for the same item clears it: the list is the
        // latest attempt, not a permanent record of every miss.
        const retry = Harness.begin(languageEnPack, learner, "s158-right", TARGET, clock);
        answer(retry, TRANSCRIPT[0] ?? "");
        const rightView = loadView(paths, "idiomas") as unknown as IdiomasView;
        assert.deepEqual(
          rightView.vocabulary.words.filter((word) => word.origin === "mistake"),
          [],
          "a correct answer removes the word from the vocabulary",
        );
      } finally {
        setListeningKeyResolver(null);
        learner.close();
        evidence.close();
      }
    } finally {
      rmSync(dataDir, { recursive: true, force: true });
    }
  });
});
