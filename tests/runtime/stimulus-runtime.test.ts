/**
 * S-136 runtime — a book figure approved as a stimulus (ADR-014 §4).
 *
 * The extension modules, SQLite and the harness are real; Pi itself is a small
 * fake that records the handlers, as in the S-61 and S-68 runtime tests. The
 * learner approves a figure with `/figure approve` while the source is open;
 * from then on the current item may name it, and the `context` hook keeps its
 * reference for the tutor while the source text stays stripped.
 */
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { describe, it } from "node:test";

import { cleanupExports } from "../../extensions/learning-os/figure-exports.ts";
import { Harness } from "../../src/core/controller.ts";
import type { Target } from "../../src/core/types.ts";
import { crystallographyPack } from "../../src/packs/crystallography/index.ts";
import { type FigureAssetInput, SqliteEvidenceStore } from "../../src/state/evidence-store.ts";
import { SqliteLearnerStore } from "../../src/state/learner-store.ts";

interface CommandDefinition {
  description?: string;
  handler(args: string | undefined, ctx: unknown): Promise<void>;
}

type HookHandler = (event: unknown, ctx: unknown) => Promise<unknown> | unknown;

interface FakeRuntime {
  pi: {
    registerCommand(name: string, definition: CommandDefinition): void;
    on(event: string, handler: HookHandler): void;
  };
  paths: { figuresDir: string };
  store: SqliteLearnerStore;
  evidence: SqliteEvidenceStore;
  session: { harness: Harness; target: Target } | null;
  exploring?: null;
  refreshUi(ctx: unknown): void;
}

interface FigureModule {
  register(runtime: FakeRuntime): void;
  formatFigureLines(assets: readonly { assetId: string }[]): string[];
}

interface RegisterModule {
  register(runtime: FakeRuntime): void;
}

interface CapturedUi {
  ctx: unknown;
  notifications: string[];
}

interface StimulusContext {
  dir: string;
  rt: FakeRuntime;
  harness: Harness;
  evidence: SqliteEvidenceStore;
  commands: Map<string, CommandDefinition>;
  handlers: Map<string, HookHandler[]>;
  figuresDir: string;
  ui: CapturedUi;
  figure: FigureModule;
}

const PNG = Buffer.from(
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAusB9Wl2ZQAAAABJRU5ErkJggg==",
  "base64",
);

const target: Target = {
  targetId: "livro-figura-1",
  statement: "Interpretar o difratograma da figura do livro",
  domainId: crystallographyPack.id,
  domainVersion: crystallographyPack.version,
  retention: "consultar",
  requiredSlots: [],
  hiddenCues: [],
  publicParameters: { a_nm: 0.3615, hkl: [1, 1, 1], wavelength_nm: 0.1542, order: 1 },
  sourceIds: ["manual"],
};

const FIGURE = "manual-p12-1";
const OTHER_FIGURE = "manual-p12-2";
const FOREIGN_FIGURE = "outro-p3-1";

function captureUi(): CapturedUi {
  const notifications: string[] = [];
  return {
    notifications,
    ctx: {
      hasUI: false,
      cwd: process.cwd(),
      ui: {
        setStatus: () => {},
        setWidget: () => {},
        notify: (message: string) => {
          notifications.push(message);
        },
      },
    },
  };
}

async function loadModule<T>(path: string): Promise<T> {
  const url = new URL(`../../extensions/learning-os/${path}`, import.meta.url).href;
  return (await import(url)) as T;
}

function addSource(evidence: SqliteEvidenceStore, sourceId: string): void {
  evidence.addSource({
    sourceId,
    hash: `sha256:${sourceId}`,
    role: "primary",
    authority: 1,
    lineage: "independent",
  });
}

function addOriginal(
  evidence: SqliteEvidenceStore,
  figuresDir: string,
  assetId: string,
  sourceId: string,
  page: number,
): FigureAssetInput {
  const file = join(sourceId, `${assetId}.png`);
  const path = join(figuresDir, file);
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, PNG);
  const asset: FigureAssetInput = {
    assetId,
    figureClass: "original_source_figure",
    file,
    sha256: `sha256:${assetId}`,
    sourceId,
    locator: `p. 12, fig. ${page}`,
  };
  evidence.addAsset(asset);
  return asset;
}

async function withStimulusRuntime(run: (context: StimulusContext) => Promise<void>): Promise<void> {
  const dir = mkdtempSync(join(tmpdir(), "learnos-s136-stimulus-"));
  const figuresDir = join(dir, "figures");
  const learner = new SqliteLearnerStore(":memory:");
  const evidence = new SqliteEvidenceStore(":memory:");
  const harness = Harness.begin(crystallographyPack, learner, "s136-session", target);

  const commands = new Map<string, CommandDefinition>();
  const handlers = new Map<string, HookHandler[]>();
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
    },
    paths: { figuresDir },
    store: learner,
    evidence,
    session: { harness, target },
    refreshUi: () => {},
  };

  const ui = captureUi();

  try {
    (await loadModule<RegisterModule>("hooks.ts")).register(rt);
    const figure = await loadModule<FigureModule>("commands/sources/figure.ts");
    figure.register(rt);
    await run({ dir, rt, harness, evidence, commands, handlers, figuresDir, ui, figure });
  } finally {
    cleanupExports(figuresDir);
    learner.close();
    evidence.close();
    rmSync(dir, { recursive: true, force: true });
  }
}

function command(commands: Map<string, CommandDefinition>, name: string): CommandDefinition {
  const definition = commands.get(name);
  assert.ok(definition, `/${name} is registered`);
  return definition;
}

async function runHook(
  handlers: Map<string, HookHandler[]>,
  event: string,
  payload: unknown,
  ctx?: unknown,
): Promise<unknown> {
  let result: unknown;
  for (const handler of handlers.get(event) ?? []) {
    result = (await handler(payload, ctx)) ?? result;
  }
  return result;
}

function poseTurn(stimulusFigureId: string): Record<string, unknown> {
  return {
    phase: "Target",
    actionKind: "attempt",
    instruction: "Calcule d_hkl e 2θ para o item.",
    sourceVisibility: "visible",
    hintLevel: "none",
    diagnosis: null,
    stimulusFigureId,
  };
}

describe("S-136 runtime — a book figure approved as a stimulus", () => {
  it("/figure approve is refused while the source is closed", async () => {
    await withStimulusRuntime(async ({ evidence, commands, harness, figuresDir, ui, figure }) => {
      addSource(evidence, "manual");
      addOriginal(evidence, figuresDir, FIGURE, "manual", 1);
      addOriginal(evidence, figuresDir, OTHER_FIGURE, "manual", 2);

      // With the source open the learner approves a figure and sees it in the
      // `/library figures` listing as a stimulus.
      await command(commands, "figure").handler(`approve ${OTHER_FIGURE}`, ui.ctx);
      assert.equal(evidence.isApprovedStimulus(OTHER_FIGURE), true);
      assert.match(ui.notifications.at(-1) ?? "", /aprovada como estímulo/);
      const approvedLine = figure
        .formatFigureLines(evidence.listAssets("manual"))
        .find((line) => line.startsWith(OTHER_FIGURE));
      assert.match(approvedLine ?? "", /aprovada como estímulo/);

      harness.closeSource();
      assert.equal(harness.snapshot().sourceVisibility, "hidden");

      await command(commands, "figure").handler(`approve ${FIGURE}`, ui.ctx);
      assert.match(ui.notifications.at(-1) ?? "", /fonte fechada/);
      assert.match(ui.notifications.at(-1) ?? "", /fonte aberta/);
      assert.equal(evidence.isApprovedStimulus(FIGURE), false, "a closed source approves nothing");
    });
  });

  it("a turn naming an unapproved figure is rejected and logged as stimulus_not_approved", async () => {
    await withStimulusRuntime(async ({ evidence, commands, harness, handlers, figuresDir, ui }) => {
      addSource(evidence, "manual");
      addSource(evidence, "outro");
      addOriginal(evidence, figuresDir, FIGURE, "manual", 1);
      addOriginal(evidence, figuresDir, FOREIGN_FIGURE, "outro", 1);

      const refused = (await runHook(
        handlers,
        "tool_call",
        { toolName: "tutor_turn", input: poseTurn(FIGURE) },
        ui.ctx,
      )) as { block?: boolean; reason?: string } | undefined;

      assert.equal(refused?.block, true, "the turn never reaches the harness");
      assert.match(refused?.reason ?? "", /stimulus_not_approved/);
      assert.match(refused?.reason ?? "", new RegExp(FIGURE));
      assert.equal(harness.snapshot().attempts.length, 0, "no attempt was recorded");
      assert.equal(harness.snapshot().phase, "Target", "the phase did not move");

      // Once approved, the same figure from the exercise's source passes the gate.
      await command(commands, "figure").handler(`approve ${FIGURE}`, ui.ctx);
      const allowed = await runHook(handlers, "tool_call", { toolName: "tutor_turn", input: poseTurn(FIGURE) }, ui.ctx);
      assert.equal(allowed, undefined, "an approved figure of the exercise's source is not blocked");

      // An approved figure from another source is still refused.
      await command(commands, "figure").handler(`approve ${FOREIGN_FIGURE}`, ui.ctx);
      const foreign = (await runHook(
        handlers,
        "tool_call",
        { toolName: "tutor_turn", input: poseTurn(FOREIGN_FIGURE) },
        ui.ctx,
      )) as { block?: boolean; reason?: string } | undefined;
      assert.equal(foreign?.block, true);
      assert.match(foreign?.reason ?? "", /stimulus_not_approved/);
    });
  });

  it("source text blocks are still stripped while the stimulus figure is shown", async () => {
    await withStimulusRuntime(async ({ evidence, commands, harness, handlers, figuresDir, ui }) => {
      addSource(evidence, "manual");
      addOriginal(evidence, figuresDir, FIGURE, "manual", 1);
      await command(commands, "figure").handler(`approve ${FIGURE}`, ui.ctx);

      const turn = poseTurn(FIGURE);
      const accepted = harness.acceptTurn(turn);
      assert.equal(accepted.status, "accepted");
      assert.equal(harness.snapshot().sourceVisibility, "hidden", "posing the item closed the source");

      // The accepted turn names the figure of the item now in front of the learner.
      await runHook(
        handlers,
        "tool_result",
        {
          toolName: "tutor_turn",
          input: turn,
          content: [{ type: "text", text: "ACCEPTED (accepted)." }],
        },
        ui.ctx,
      );

      const learner = { role: "user", content: [{ type: "text", text: "Qual é o d_hkl?" }] };
      const sourceBlock = {
        role: "toolResult",
        toolName: "source_read",
        content: [{ type: "text", text: "1/d² = (h² + k² + l²)/a²" }],
        details: { learningOsHidden: { kind: "source" }, sourceId: "manual", blockId: "b1" },
      };
      const figureBlock = {
        role: "toolResult",
        toolName: "figure",
        content: [{ type: "text", text: "figura original da fonte · p. 12, fig. 1" }],
        details: { learningOsHidden: { kind: "figure" }, assetId: FIGURE, sourceId: "manual" },
      };

      const withImages = (await runHook(
        handlers,
        "context",
        { messages: [learner, sourceBlock, figureBlock] },
        { model: { input: ["text", "image"] } },
      )) as { messages: Array<{ content?: unknown }> } | undefined;

      assert.ok(withImages, "the hook returned a context");
      const text = JSON.stringify(withImages.messages);
      assert.doesNotMatch(text, /1\/d²/, "the source text block is stripped");
      assert.match(text, new RegExp(FIGURE), "the stimulus figure reference stays");
      assert.match(text, /<learning_os_stimulus_figure/, "the tutor sees the approved stimulus reference");

      // A model that does not accept images never receives the figure reference.
      const textOnly = (await runHook(
        handlers,
        "context",
        { messages: [learner, sourceBlock, figureBlock] },
        { model: { input: ["text"] } },
      )) as { messages: Array<{ content?: unknown }> } | undefined;
      assert.ok(textOnly, "the hook returned a context");
      assert.doesNotMatch(JSON.stringify(textOnly.messages), /1\/d²/, "the source text block is stripped");
      assert.doesNotMatch(
        JSON.stringify(textOnly.messages),
        /<learning_os_stimulus_figure/,
        "a model without images gets no figure reference",
      );
    });
  });
});
