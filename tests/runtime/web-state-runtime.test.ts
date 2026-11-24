/**
 * S-113 runtime — the extension publishes the harness visibility to
 * `<profile>/.web-state.json`, so the web server can gate source material.
 *
 * The stores, SQLite and the `Harness` are real; Pi is a tiny fake. The test
 * drives the same `refreshUi` the extension calls after every state change.
 */
import assert from "node:assert/strict";
import { mkdtempSync, readdirSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, it } from "node:test";

import { Harness } from "../../src/core/controller.ts";
import type { Target } from "../../src/core/types.ts";
import { crystallographyPack } from "../../src/packs/crystallography/index.ts";
import { SqliteEvidenceStore } from "../../src/state/evidence-store.ts";
import { SqliteLearnerStore } from "../../src/state/learner-store.ts";
import type { ProfilePaths } from "../../src/state/profiles.ts";

interface Paths extends ProfilePaths {
  dataDir: string;
  profileLocked: boolean;
}

interface FakeRuntime {
  pi: { on(): void };
  paths: Paths;
  store: SqliteLearnerStore;
  evidence: SqliteEvidenceStore;
  session: { harness: Harness; target: Target } | null;
  refreshUi(ctx: unknown): void;
}

interface WidgetModule {
  refreshUi(rt: unknown, ctx: unknown): void;
}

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

const uiCtx = {
  hasUI: false,
  cwd: process.cwd(),
  ui: {
    setStatus: () => {},
    setWidget: () => {},
    notify: () => {},
  },
};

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

async function widgetModule(): Promise<WidgetModule> {
  const url = new URL("../../extensions/learning-os/widget.ts", import.meta.url).href;
  return (await import(url)) as WidgetModule;
}

interface StateFile {
  phase: unknown;
  sourceVisibility: unknown;
  sessionId: unknown;
  targetId: unknown;
  updatedAt: unknown;
}

function readState(dir: string): StateFile {
  return JSON.parse(readFileSync(join(dir, ".web-state.json"), "utf8")) as StateFile;
}

describe("S-113 runtime — web state", () => {
  it("the extension writes hidden to .web-state.json when the source closes", async () => {
    const dir = mkdtempSync(join(tmpdir(), "learnos-s113-state-"));
    const learner = new SqliteLearnerStore(":memory:");
    const evidence = new SqliteEvidenceStore(":memory:");
    const harness = Harness.begin(crystallographyPack, learner, "s113-session", target);
    const rt: FakeRuntime = {
      pi: { on: () => {} },
      paths: pathsFor(dir),
      store: learner,
      evidence,
      session: { harness, target },
      refreshUi: () => {},
    };
    const widget = await widgetModule();

    try {
      widget.refreshUi(rt, uiCtx);

      const visible = readState(dir);
      assert.equal(visible.sourceVisibility, "visible");
      assert.equal(visible.phase, "Target");
      assert.equal(visible.sessionId, "s113-session");
      assert.equal(visible.targetId, target.targetId);
      assert.equal(typeof visible.updatedAt, "string");

      harness.closeSource();
      widget.refreshUi(rt, uiCtx);

      const hidden = readState(dir);
      assert.equal(hidden.sourceVisibility, "hidden");
      assert.equal(hidden.phase, harness.snapshot().phase);
      assert.equal(hidden.sessionId, "s113-session");
      assert.equal(hidden.targetId, target.targetId);
      assert.deepEqual(
        readdirSync(dir).filter((name) => name.includes(".tmp")),
        [],
        "the atomic write leaves no temp file",
      );
    } finally {
      learner.close();
      evidence.close();
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
