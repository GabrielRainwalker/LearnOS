/**
 * S-67 runtime — the tutor sees the current target's sources: `study_status`
 * reports them and `source_outline` lists their blocks without the text.
 *
 * A profile overlay target carries `sourceIds`; the evidence store is seeded
 * before the extension opens it. The extension, SQLite, the tool veto and the
 * real Pi tools are real; only the model is scripted. Skipped by default
 * because it needs the Pi coding agent installed:
 *   LEARNING_OS_RUNTIME_TESTS=1 npm run test:runtime
 */
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, it } from "node:test";

import { crystallographyPack } from "../../src/packs/crystallography/index.ts";
import { SqliteEvidenceStore } from "../../src/state/evidence-store.ts";
import {
  createStubModel,
  loadPiRuntime,
  openLearningOsSession,
  type RuntimeSession,
  runAndSettle,
  type StubStep,
} from "./stub-model.ts";

const RUNTIME = process.env["LEARNING_OS_RUNTIME_TESTS"] === "1";
const SOURCE_ID = "manual-xrd";
const TARGET_ID = "overlay-bragg-400";
const ORIENT: StubStep = {
  kind: "text",
  text: "Qual é a pergunta condutora e qual bloco ler primeiro?",
};

interface ToolResultLike {
  content?: Array<{ type: string; text?: string }>;
  details?: unknown;
  isError?: boolean;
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

interface SourceLine {
  sourceId: string;
  title?: string;
  edition?: string;
  missing?: boolean;
}

interface StudyStatusView {
  sources?: SourceLine[];
}

interface OutlineBlock {
  blockId: string;
  locator: string;
}

interface OutlineDetails {
  learningOsSource?: boolean;
  learningOsHidden?: { kind: string };
  sourceId?: string;
  blocks?: OutlineBlock[];
}

const uiCtx = {
  hasUI: false,
  cwd: process.cwd(),
  ui: {
    setStatus: () => {},
    setWidget: () => {},
    notify: () => {},
  },
};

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

function toolResults(session: RuntimeSession, name: string): ToolResultLike[] {
  return (session.messages as Array<ToolResultLike & { role?: string; toolName?: string }>).filter(
    (message) => message.role === "toolResult" && message.toolName === name,
  );
}

/** The profile overlay that gives a catalog target its `sourceIds` (S-62). */
function writeOverlay(dataDir: string, sourceIds: readonly string[]): void {
  const catalogDir = join(dataDir, "catalog");
  mkdirSync(catalogDir, { recursive: true });
  writeFileSync(
    join(catalogDir, "overlay.json"),
    JSON.stringify({
      packId: crystallographyPack.id,
      version: crystallographyPack.version,
      targets: [
        {
          targetId: TARGET_ID,
          statement: "Calcular d_hkl cúbico a partir da fonte indicada.",
          retention: "consultar",
          requiredSlots: ["closed_production"],
          hiddenCues: [],
          publicParameters: { a_nm: 0.4049, hkl: [4, 0, 0], wavelength_nm: 0.1542, order: 1 },
          discipline: "Cristalografia",
          sourceIds,
        },
      ],
      courses: [],
    }),
  );
}

/** One source with bibliographic metadata and two verbally distinct blocks. */
function seedSource(dataDir: string): void {
  const store = new SqliteEvidenceStore(join(dataDir, "evidence.sqlite"));
  try {
    store.addSource({
      sourceId: SOURCE_ID,
      hash: "sha256-manual-xrd",
      role: "primary",
      authority: 1,
      lineage: "independent",
      title: "Manual de XRD",
      edition: "2024",
      pages: 2,
    });
    store.addBlocks(SOURCE_ID, [
      {
        blockId: "p1-1",
        locator: "p. 1 §1",
        verbatim: "VERBATIM-SECRETO-1: rede cúbica.",
        extractionConfidence: "high",
      },
      {
        blockId: "p2-1",
        locator: "p. 2 §2",
        verbatim: "VERBATIM-SECRETO-2: lei de Bragg.",
        extractionConfidence: "high",
      },
    ]);
  } finally {
    store.close();
  }
}

async function study(
  dataDir: string,
  stub: StubStep[] = [ORIENT],
): Promise<{
  session: RuntimeSession;
  dispose(): void;
}> {
  const { pi, ai } = await loadPiRuntime();
  const model = await createStubModel({ pi, ai }, { dataDir, responses: stub });
  const opened = await openLearningOsSession(pi, model, {
    dataDir,
    tools: ["tutor_turn", "study_status", "source_read", "source_outline"],
  });
  assert.deepEqual(opened.errors, []);
  await runAndSettle(opened.session, () => opened.session.prompt(`/study ${TARGET_ID}`));
  return {
    session: opened.session,
    dispose(): void {
      opened.session.dispose();
      model.dispose();
    },
  };
}

describe("S-67 runtime — target sources and source_outline", () => {
  it("study_status lists the target's sources with title and edition", { skip: !RUNTIME }, async () => {
    const dataDir = mkdtempSync(join(tmpdir(), "learning-os-s67-status-"));
    try {
      seedSource(dataDir);
      writeOverlay(dataDir, [SOURCE_ID]);
      const opened = await study(dataDir);
      try {
        const result = await tool(opened.session, "study_status").execute(
          "call-status",
          {},
          undefined,
          undefined,
          uiCtx,
        );
        const view = result.details as StudyStatusView;
        assert.deepEqual(view.sources, [{ sourceId: SOURCE_ID, title: "Manual de XRD", edition: "2024" }]);
      } finally {
        opened.dispose();
      }
    } finally {
      rmSync(dataDir, { recursive: true, force: true });
    }
  });

  it("source_outline lists block ids and locators and never block text", { skip: !RUNTIME }, async () => {
    const dataDir = mkdtempSync(join(tmpdir(), "learning-os-s67-outline-"));
    try {
      seedSource(dataDir);
      writeOverlay(dataDir, [SOURCE_ID]);
      const opened = await study(dataDir);
      try {
        const result = await tool(opened.session, "source_outline").execute(
          "call-outline",
          { sourceId: SOURCE_ID },
          undefined,
          undefined,
          uiCtx,
        );
        const text = textOf(result);
        assert.deepEqual(text.split("\n"), ["p1-1 · p. 1 §1", "p2-1 · p. 2 §2"]);
        assert.doesNotMatch(text, /VERBATIM-SECRETO/, "the outline never carries block text");

        const details = result.details as OutlineDetails;
        assert.equal(details.learningOsSource, true);
        assert.deepEqual(details.learningOsHidden, { kind: "source" });
        assert.equal(details.sourceId, SOURCE_ID);
        assert.deepEqual(details.blocks, [
          { blockId: "p1-1", locator: "p. 1 §1" },
          { blockId: "p2-1", locator: "p. 2 §2" },
        ]);
      } finally {
        opened.dispose();
      }
    } finally {
      rmSync(dataDir, { recursive: true, force: true });
    }
  });

  it("source_outline is blocked while the source is closed", { skip: !RUNTIME }, async () => {
    const dataDir = mkdtempSync(join(tmpdir(), "learning-os-s67-closed-"));
    try {
      seedSource(dataDir);
      writeOverlay(dataDir, [SOURCE_ID]);
      const opened = await study(dataDir, [
        ORIENT,
        { kind: "toolCall", name: "source_outline", arguments: { sourceId: SOURCE_ID } },
        { kind: "text", text: "Fim." },
      ]);
      try {
        await opened.session.prompt("/close");
        await runAndSettle(opened.session, () => opened.session.prompt("sem números"));

        const results = toolResults(opened.session, "source_outline");
        assert.equal(results.length, 1, "source_outline was called once");
        const result = results[0];
        assert.ok(result, "source_outline produced a tool result");
        assert.equal(result.isError, true, "source_outline was refused, not executed");
        assert.match(textOf(result), /source is closed/i);
        assert.match(textOf(result), /source_outline/);
      } finally {
        opened.dispose();
      }
    } finally {
      rmSync(dataDir, { recursive: true, force: true });
    }
  });

  it("an unknown sourceId in the target is reported as missing, not as an error", { skip: !RUNTIME }, async () => {
    const dataDir = mkdtempSync(join(tmpdir(), "learning-os-s67-missing-"));
    try {
      seedSource(dataDir);
      writeOverlay(dataDir, [SOURCE_ID, "fantasma"]);
      const opened = await study(dataDir);
      try {
        const status = await tool(opened.session, "study_status").execute(
          "call-status",
          {},
          undefined,
          undefined,
          uiCtx,
        );
        const view = status.details as StudyStatusView;
        assert.deepEqual(view.sources, [
          { sourceId: SOURCE_ID, title: "Manual de XRD", edition: "2024" },
          { sourceId: "fantasma", missing: true },
        ]);
        assert.notEqual(status.isError, true, "an unknown id does not turn study_status into an error");

        const outline = await tool(opened.session, "source_outline").execute(
          "call-outline",
          { sourceId: "fantasma" },
          undefined,
          undefined,
          uiCtx,
        );
        assert.equal(textOf(outline), "No source 'fantasma' in the evidence store.");
        assert.notEqual(outline.isError, true, "an unknown source is reported, not thrown");
      } finally {
        opened.dispose();
      }
    } finally {
      rmSync(dataDir, { recursive: true, force: true });
    }
  });
});
