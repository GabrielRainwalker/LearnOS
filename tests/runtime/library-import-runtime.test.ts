/**
 * S-59 runtime — `/library` imports a real PDF into the same corpus
 * `source_read` already serves, and the harness still hides it while the
 * source is closed.
 *
 * The extension, SQLite, Poppler and the tool veto are real; only the model is
 * scripted. Skipped by default because it needs the Pi coding agent installed:
 *   LEARNING_OS_RUNTIME_TESTS=1 npm run test:runtime
 */
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, it } from "node:test";

import { SqliteEvidenceStore } from "../../src/state/evidence-store.ts";
import { writePdf } from "../fixtures/pdf/make-pdf.ts";
import {
  createStubModel,
  loadPiRuntime,
  openLearningOsSession,
  type RuntimeSession,
  runAndSettle,
  type StubStep,
} from "./stub-model.ts";

const RUNTIME = process.env["LEARNING_OS_RUNTIME_TESTS"] === "1";

const ORIENT: StubStep = {
  kind: "text",
  text: "Qual é a pergunta condutora e qual bloco ler primeiro?",
};

interface ToolResultLike {
  role: string;
  toolName?: string;
  content?: Array<{ type: string; text?: string }>;
  isError?: boolean;
}

function toolResults(session: RuntimeSession, name: string): ToolResultLike[] {
  return (session.messages as ToolResultLike[]).filter(
    (message) => message.role === "toolResult" && message.toolName === name,
  );
}

function textOf(result: ToolResultLike): string {
  return (result.content ?? []).map((block) => block.text ?? "").join("\n");
}

interface LibraryModule {
  summarizeSources(store: SqliteEvidenceStore): Array<{
    sourceId: string;
    title?: string;
    edition?: string;
    pages?: number;
    blocks: number;
  }>;
  formatSourceLines(summaries: ReturnType<LibraryModule["summarizeSources"]>): string[];
}

async function loadLibraryModule(): Promise<LibraryModule> {
  const url = new URL("../../extensions/learning-os/commands/sources/library.ts", import.meta.url).href;
  return (await import(url)) as LibraryModule;
}

describe("S-59 runtime — /library import", () => {
  it("/library import then /library lists the source with its page and block counts", { skip: !RUNTIME }, async () => {
    const dataDir = mkdtempSync(join(tmpdir(), "learning-os-s59-library-"));
    const pdfPath = join(dataDir, "artigo.pdf");
    writePdf(pdfPath, [["Rede cubica.", "", "Lei de Bragg."], ["Segunda pagina."]]);

    const { pi, ai } = await loadPiRuntime();
    const stub = await createStubModel({ pi, ai }, { dataDir });
    const { session, errors } = await openLearningOsSession(pi, stub, { dataDir });
    try {
      assert.deepEqual(errors, []);
      await session.prompt(`/library import "${pdfPath}" --title "Manual de XRD" --edition "2024"`);
      assert.equal(stub.calls, 0, "/library import asked the model nothing");

      const store = new SqliteEvidenceStore(join(dataDir, "evidence.sqlite"));
      try {
        const sources = store.listSources();
        assert.equal(sources.length, 1, "one source was registered");
        const source = sources[0];
        assert.ok(source);
        assert.equal(source.sourceId, "artigo");
        assert.equal(source.title, "Manual de XRD");
        assert.equal(source.edition, "2024");
        assert.equal(source.pages, 2);
        assert.equal(store.listBlocks(source.sourceId).length, 3);

        await session.prompt("/library");
        assert.equal(stub.calls, 0, "/library listing asked the model nothing");

        const library = await loadLibraryModule();
        const lines = library.formatSourceLines(library.summarizeSources(store));
        assert.equal(lines.length, 1);
        assert.match(lines[0] ?? "", /artigo/);
        assert.match(lines[0] ?? "", /Manual de XRD/);
        assert.match(lines[0] ?? "", /2024/);
        assert.match(lines[0] ?? "", /2 páginas/);
        assert.match(lines[0] ?? "", /3 blocos/);
      } finally {
        store.close();
      }
    } finally {
      session.dispose();
      stub.dispose();
      rmSync(dataDir, { recursive: true, force: true });
    }
  });

  it("after import, source_read is blocked while the source is closed", { skip: !RUNTIME }, async () => {
    const dataDir = mkdtempSync(join(tmpdir(), "learning-os-s59-closed-"));
    const pdfPath = join(dataDir, "fechado.pdf");
    writePdf(pdfPath, [["Texto unico para o bloqueio."]]);

    const { pi, ai } = await loadPiRuntime();
    const stub = await createStubModel(
      { pi, ai },
      {
        dataDir,
        responses: [
          ORIENT,
          {
            kind: "toolCall",
            name: "source_read",
            arguments: { sourceId: "fechado", blockId: "p1-1" },
          },
          { kind: "text", text: "Fim." },
        ],
      },
    );
    const { session, errors } = await openLearningOsSession(pi, stub, {
      dataDir,
      tools: ["tutor_turn", "study_status", "source_read"],
    });
    try {
      assert.deepEqual(errors, []);
      await session.prompt(`/library import "${pdfPath}"`);
      await runAndSettle(session, () => session.prompt("/study ponder-bragg-2theta"));
      await session.prompt("/close");

      await runAndSettle(session, () => session.prompt("sem números"));

      const results = toolResults(session, "source_read");
      assert.equal(results.length, 1, "source_read was called once");
      const result = results[0];
      assert.ok(result, "source_read produced a tool result");
      assert.equal(result.isError, true, "source_read was refused, not executed");
      assert.match(textOf(result), /source is closed/i);
    } finally {
      session.dispose();
      stub.dispose();
      rmSync(dataDir, { recursive: true, force: true });
    }
  });
});
