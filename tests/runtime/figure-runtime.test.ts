/**
 * S-61 runtime — `/figure` exports a disposable copy only while the source is
 * visible, `/close` deletes every copy, and `/library figures` lists the
 * ADR-009 class as short text.
 *
 * The extension modules, SQLite, the harness and the system opener (a recording
 * `.mjs` fixture via `LEARNING_OS_FIGURE_OPENER`, run through `process.execPath`
 * so Windows can spawn it) are real. Pi itself is a small fake that records the
 * handlers, as in the S-57 runtime test.
 */
import assert from "node:assert/strict";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterEach, describe, it } from "node:test";
import { fileURLToPath } from "node:url";
import { cleanupExports } from "../../extensions/learning-os/figure-exports.ts";
import { Harness } from "../../src/core/controller.ts";
import type { Target } from "../../src/core/types.ts";
import { crystallographyPack } from "../../src/packs/crystallography/index.ts";
import { type FigureAssetInput, SqliteEvidenceStore } from "../../src/state/evidence-store.ts";
import { SqliteLearnerStore } from "../../src/state/learner-store.ts";
import type { ProfilePaths } from "../../src/state/profiles.ts";

interface Paths extends ProfilePaths {
  dataDir: string;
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
  };
  paths: Paths;
  store: SqliteLearnerStore;
  evidence: SqliteEvidenceStore;
  session: { harness: Harness; target: Target } | null;
  refreshUi(ctx: unknown): void;
}

interface FigureAssetLike {
  assetId: string;
  figureClass: string;
  file: string;
  sha256: string;
  sourceId?: string;
  locator?: string;
  derivedFrom?: string;
  changes?: string;
  brief?: string;
  claimIds?: readonly string[];
}

interface HooksModule {
  register(runtime: FakeRuntime): void;
}

interface FigureModule {
  register(runtime: FakeRuntime): void;
  figureClassLabel(asset: FigureAssetLike): string;
}

interface LibraryModule {
  register(runtime: FakeRuntime): void;
}

interface CapturedUi {
  ctx: unknown;
  notifications: string[];
}

const PNG = Buffer.from(
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAusB9Wl2ZQAAAABJRU5ErkJggg==",
  "base64",
);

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

const savedOpener = process.env["LEARNING_OS_FIGURE_OPENER"];
const savedRecord = process.env["LEARNING_OS_FIGURE_OPENER_RECORD"];

afterEach(() => {
  if (savedOpener === undefined) delete process.env["LEARNING_OS_FIGURE_OPENER"];
  else process.env["LEARNING_OS_FIGURE_OPENER"] = savedOpener;
  if (savedRecord === undefined) delete process.env["LEARNING_OS_FIGURE_OPENER_RECORD"];
  else process.env["LEARNING_OS_FIGURE_OPENER_RECORD"] = savedRecord;
});

async function loadModule<T>(path: string): Promise<T> {
  const url = new URL(`../../extensions/learning-os/${path}`, import.meta.url).href;
  return (await import(url)) as T;
}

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

function writePng(figuresDir: string, relative: string): string {
  const path = join(figuresDir, relative);
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, PNG);
  return path;
}

function pathsFor(dir: string): Paths {
  return {
    dataDir: dir,
    dir,
    profile: "default",
    profileLocked: true,
    learnerDb: join(dir, "learner.sqlite"),
    evidenceDb: join(dir, "evidence.sqlite"),
    sourcesDir: join(dir, "sources"),
    figuresDir: join(dir, "figures"),
    notesDir: join(dir, "notes"),
    backupsDir: join(dir, "backups"),
    catalogDir: join(dir, "catalog"),
  };
}

async function waitForFile(path: string, timeoutMs = 3000): Promise<string | null> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (existsSync(path) && readFileSync(path, "utf8") !== "") return readFileSync(path, "utf8");
    await new Promise((resolve) => setTimeout(resolve, 20));
  }
  return null;
}

function addSource(evidence: SqliteEvidenceStore): void {
  evidence.addSource({
    sourceId: "manual",
    hash: "sha256:manual",
    role: "primary",
    authority: 1,
    lineage: "independent",
  });
}

function addOriginal(
  evidence: SqliteEvidenceStore,
  figuresDir: string,
  assetId: string,
  page: number,
): FigureAssetInput {
  const file = join("manual", `${assetId}.png`);
  writePng(figuresDir, file);
  const asset: FigureAssetInput = {
    assetId,
    figureClass: "original_source_figure",
    file,
    sha256: `sha256:${assetId}`,
    sourceId: "manual",
    locator: `p. 12, fig. ${page}`,
  };
  evidence.addAsset(asset);
  return asset;
}

interface FigureContext {
  dir: string;
  rt: FakeRuntime;
  harness: Harness;
  evidence: SqliteEvidenceStore;
  commands: Map<string, CommandDefinition>;
  figuresDir: string;
  ui: CapturedUi;
  recordFile: string;
  figure: FigureModule;
}

async function withFigureRuntime(run: (context: FigureContext) => Promise<void>): Promise<void> {
  const dir = mkdtempSync(join(tmpdir(), "learnos-s61-figure-"));
  const paths = pathsFor(dir);
  const learner = new SqliteLearnerStore(":memory:");
  const evidence = new SqliteEvidenceStore(":memory:");
  const harness = Harness.begin(crystallographyPack, learner, "s61-session", target);

  const commands = new Map<string, CommandDefinition>();
  const rt: FakeRuntime = {
    pi: {
      registerCommand(name, definition) {
        commands.set(name, definition);
      },
      on() {},
    },
    paths,
    store: learner,
    evidence,
    session: { harness, target },
    refreshUi: () => {},
  };

  const hooks = await loadModule<HooksModule>("hooks.ts");
  hooks.register(rt);
  const close = await loadModule<{ register(runtime: FakeRuntime): void }>("commands/close.ts");
  close.register(rt);
  const figure = await loadModule<FigureModule>("commands/sources/figure.ts");
  figure.register(rt);
  const library = await loadModule<LibraryModule>("commands/sources/library.ts");
  library.register(rt);

  const ui = captureUi();
  const recordFile = join(dir, "opened.txt");
  // S-193 — a `.mjs` fixture chosen by `LEARNING_OS_FIGURE_OPENER`; `openerFor`
  // runs it through `process.execPath`, the portable way on Windows.
  const opener = fileURLToPath(new URL("../fixtures/fake-opener.mjs", import.meta.url));
  process.env["LEARNING_OS_FIGURE_OPENER"] = opener;
  process.env["LEARNING_OS_FIGURE_OPENER_RECORD"] = recordFile;

  try {
    await run({ dir, rt, harness, evidence, commands, figuresDir: paths.figuresDir, ui, recordFile, figure });
  } finally {
    cleanupExports(paths.figuresDir);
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

describe("S-61 runtime — figures", () => {
  it("/figure opens a copy of the original while the source is visible", async () => {
    await withFigureRuntime(async ({ evidence, commands, figuresDir, ui, recordFile, harness }) => {
      addSource(evidence);
      addOriginal(evidence, figuresDir, "manual-p12-1", 1);
      assert.equal(harness.snapshot().sourceVisibility, "visible", "the source is visible in Target");

      await command(commands, "figure").handler("manual-p12-1", ui.ctx);

      const opened = await waitForFile(recordFile);
      assert.ok(opened, "the system opener received the exported copy");
      assert.equal(opened, join(figuresDir, ".open", "manual-p12-1.png"));
      assert.ok(existsSync(opened), "the copy exists under .open/");
      assert.match(ui.notifications.at(-1) ?? "", /figura original da fonte · p\. 12, fig\. 1/);
    });
  });

  it("/figure is refused while the source is closed and nothing is copied or opened", async () => {
    await withFigureRuntime(async ({ evidence, commands, figuresDir, ui, recordFile, harness }) => {
      addSource(evidence);
      addOriginal(evidence, figuresDir, "manual-p12-2", 2);

      harness.closeSource();
      assert.equal(harness.snapshot().sourceVisibility, "hidden");

      await command(commands, "figure").handler("manual-p12-2", ui.ctx);

      assert.match(ui.notifications.at(-1) ?? "", /fonte fechada — a figura volta quando a fonte reabrir/);
      assert.equal(existsSync(join(figuresDir, ".open")), false, "nothing was copied");
      assert.equal(existsSync(recordFile), false, "nothing was opened");
      assert.ok(existsSync(join(figuresDir, "manual", "manual-p12-2.png")), "the original stays");
    });
  });

  it("closing the source deletes every exported copy and keeps the original", async () => {
    await withFigureRuntime(async ({ evidence, commands, figuresDir, ui, harness }) => {
      addSource(evidence);
      addOriginal(evidence, figuresDir, "manual-p12-3", 3);
      addOriginal(evidence, figuresDir, "manual-p12-4", 4);

      await command(commands, "figure").handler("manual-p12-3", ui.ctx);
      await command(commands, "figure").handler("manual-p12-4", ui.ctx);
      assert.ok(existsSync(join(figuresDir, ".open", "manual-p12-3.png")));
      assert.ok(existsSync(join(figuresDir, ".open", "manual-p12-4.png")));

      await command(commands, "close").handler("", ui.ctx);

      assert.equal(harness.snapshot().sourceVisibility, "hidden");
      assert.equal(existsSync(join(figuresDir, ".open")), false, "every exported copy is gone");
      assert.ok(existsSync(join(figuresDir, "manual", "manual-p12-3.png")), "the original is untouched");
      assert.ok(existsSync(join(figuresDir, "manual", "manual-p12-4.png")), "the original is untouched");
    });
  });

  it("/library figures lists each asset with its ADR-009 class label", async () => {
    await withFigureRuntime(async ({ evidence, commands, figuresDir, ui, harness, figure }) => {
      addSource(evidence);
      addOriginal(evidence, figuresDir, "manual-p12-5", 5);
      addOriginal(evidence, figuresDir, "manual-p12-6", 6);

      // Listing is allowed in any phase, including with the source closed.
      harness.closeSource();
      await command(commands, "library").handler("figures manual", ui.ctx);

      const lines = (ui.notifications.at(-1) ?? "").split("\n");
      assert.deepEqual(lines, [
        "manual-p12-5 · figura original da fonte · p. 12, fig. 5",
        "manual-p12-6 · figura original da fonte · p. 12, fig. 6",
      ]);
      assert.equal(existsSync(join(figuresDir, ".open")), false, "listing never exports the image");

      // The other two ADR-009 classes, in the same short-text form.
      const original: FigureAssetLike = {
        assetId: "manual-p12-5",
        figureClass: "original_source_figure",
        file: join("manual", "manual-p12-5.png"),
        sha256: "sha256:original",
        sourceId: "manual",
        locator: "p. 12, fig. 5",
      };
      assert.equal(figure.figureClassLabel(original), "figura original da fonte");
      assert.equal(
        figure.figureClassLabel({
          ...original,
          assetId: "reconstrucao-1",
          figureClass: "reconstructed_figure",
          derivedFrom: "manual-p12-5",
          changes: "contraste",
        }),
        "figura reconstruída (de manual-p12-5)",
      );
      assert.equal(
        figure.figureClassLabel({
          assetId: "gerada-1",
          figureClass: "ai_generated_figure",
          file: "gerada/gerada-1.png",
          sha256: "sha256:generated",
          brief: "diagrama do plano (111)",
          claimIds: ["claim-1"],
        }),
        "figura gerada por IA (não é da fonte)",
      );
    });
  });
});
