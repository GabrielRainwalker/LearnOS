/**
 * S-137 runtime — `/library chapters` with the real stores and command, and a
 * scripted helper. A PDF with an outline never calls the model; without one the
 * helper reads the first pages, the harness computes the printed→PDF offset and
 * the learner confirms before anything is stored.
 */
import assert from "node:assert/strict";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { describe, it } from "node:test";

import { DEFAULT_LIMITS } from "../../src/core/budget.ts";
import { importPdf } from "../../src/ingestion/pdf-import.ts";
import { SqliteEvidenceStore } from "../../src/state/evidence-store.ts";
import { SqliteLearnerStore } from "../../src/state/learner-store.ts";
import { writePdf } from "../fixtures/pdf/make-pdf.ts";

interface CommandDefinition {
  description?: string;
  handler(args: string | undefined, ctx: unknown): Promise<void>;
}

interface Paths {
  learnerDb: string;
  evidenceDb: string;
  sourcesDir: string;
  figuresDir: string;
  catalogDir: string;
}

interface FakeRuntime {
  pi: { registerCommand(name: string, definition: CommandDefinition): void };
  paths: Paths;
  store: SqliteLearnerStore;
  evidence: SqliteEvidenceStore;
  session: null;
  refreshUi(): void;
}

interface StubHelper {
  readonly calls: number;
  readonly requests: unknown[];
  readonly confirms: string[];
  readonly ctx: unknown;
  readonly notifications: string[];
}

function withTempDir(run: (dir: string) => Promise<void>): Promise<void> {
  const dir = mkdtempSync(join(tmpdir(), "learnos-s137-runtime-"));
  return run(dir).finally(() => rmSync(dir, { recursive: true, force: true }));
}

/** A scripted helper; `ctx.model` is also the session model, so no setting is needed. */
function stubHelper(responses: readonly string[], confirms = true): StubHelper {
  const requests: unknown[] = [];
  const notifications: string[] = [];
  const confirmed: string[] = [];
  let calls = 0;
  const model = {
    provider: "stub",
    id: "chapters",
    api: "stub-chapters",
    name: "Stub chapters helper",
    cost: { input: 1, output: 2, cacheRead: 0, cacheWrite: 0 },
  };

  const ctx = {
    hasUI: true,
    cwd: process.cwd(),
    model,
    ui: {
      setStatus: () => {},
      setWidget: () => {},
      notify: (message: string) => {
        notifications.push(message);
      },
      confirm: async (_title: string, message?: string) => {
        confirmed.push(message ?? "");
        return confirms;
      },
    },
    modelRegistry: {
      find(candidateProvider: string, candidateModel: string) {
        return candidateProvider === model.provider && candidateModel === model.id ? model : undefined;
      },
      async complete(_model: unknown, request: unknown) {
        const text = responses[Math.min(calls, responses.length - 1)] ?? '{"chapters":[]}';
        calls += 1;
        requests.push(structuredClone(request));
        return {
          role: "assistant",
          api: model.api,
          provider: model.provider,
          model: model.id,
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
    confirms: confirmed,
    ctx,
    notifications,
  };
}

function openRuntime(dir: string): FakeRuntime {
  const rt: FakeRuntime = {
    pi: { registerCommand: () => {} },
    paths: {
      learnerDb: join(dir, "learner.sqlite"),
      evidenceDb: join(dir, "evidence.sqlite"),
      sourcesDir: join(dir, "sources"),
      figuresDir: join(dir, "figures"),
      catalogDir: join(dir, "catalog"),
    },
    store: new SqliteLearnerStore(join(dir, "learner.sqlite")),
    evidence: new SqliteEvidenceStore(join(dir, "evidence.sqlite")),
    session: null,
    refreshUi: () => {},
  };
  return rt;
}

async function run(rt: FakeRuntime, helper: StubHelper, args: string): Promise<void> {
  let registered: CommandDefinition | undefined;
  rt.pi.registerCommand = (_name, definition) => {
    registered = definition;
  };
  const url = new URL("../../extensions/learning-os/commands/sources/library.ts", import.meta.url).href;
  const module = (await import(url)) as { register(runtime: unknown): void };
  module.register(rt);
  assert.ok(registered, "the library command was registered");
  await registered.handler(args, helper.ctx);
}

/** Imports one PDF as `sourceId`; the importer writes the original next to the corpus. */
function importSource(rt: FakeRuntime, sourceId: string, pdfPath: string): void {
  importPdf(pdfPath, rt.paths.sourcesDir, rt.evidence, { sourceId, title: sourceId });
}

interface OutlineItem {
  title: string;
  page: number;
}

/**
 * Minimal PDF writer with a document outline. `tests/fixtures/pdf/make-pdf.ts`
 * has no outline support, and S-137 may not edit it, so this file builds the
 * one PDF shape the outline path needs.
 */
function writeOutlinePdf(
  filePath: string,
  pages: readonly (readonly string[])[],
  outline: readonly OutlineItem[],
): void {
  if (pages.length === 0) throw new Error("a PDF needs at least one page");
  const pagesIndex = 2;
  const fontIndex = 3;
  const firstPageObject = 4;
  const outlineIndex = firstPageObject + pages.length * 2;
  const objects: string[] = [];

  objects.push("");
  objects.push("");
  objects.push("<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>");

  pages.forEach((lines, index) => {
    const pageObject = firstPageObject + index * 2;
    const contentObject = pageObject + 1;
    objects.push(
      `<< /Type /Page /Parent ${pagesIndex} 0 R /MediaBox [0 0 612 792] ` +
        `/Resources << /Font << /F1 ${fontIndex} 0 R >> >> /Contents ${contentObject} 0 R >>`,
    );
    const stream = `${contentStream(lines)}\n`;
    objects.push(`<< /Length ${Buffer.byteLength(stream, "latin1")} >>\nstream\n${stream}endstream`);
  });

  const kids = pages.map((_page, index) => `${firstPageObject + index * 2} 0 R`).join(" ");
  objects[pagesIndex - 1] = `<< /Type /Pages /Kids [${kids}] /Count ${pages.length} >>`;

  if (outline.length === 0) {
    objects[0] = `<< /Type /Catalog /Pages ${pagesIndex} 0 R >>`;
  } else {
    const firstItem = outlineIndex + 1;
    const lastItem = outlineIndex + outline.length;
    objects.push(`<< /Type /Outlines /First ${firstItem} 0 R /Last ${lastItem} 0 R /Count ${outline.length} >>`);
    outline.forEach((item, index) => {
      const self = firstItem + index;
      const previous = index > 0 ? `/Prev ${self - 1} 0 R ` : "";
      const next = index + 1 < outline.length ? `/Next ${self + 1} 0 R ` : "";
      const pageObject = firstPageObject + (item.page - 1) * 2;
      objects.push(
        `<< /Title (${escapePdfText(item.title)}) /Parent ${outlineIndex} 0 R ` +
          `${previous}${next}/Dest [${pageObject} 0 R /Fit] >>`,
      );
    });
    objects[0] = `<< /Type /Catalog /Pages ${pagesIndex} 0 R /Outlines ${outlineIndex} 0 R >>`;
  }

  let pdf = "%PDF-1.4\n%\xE2\xE3\xCF\xD3\n";
  const offsets: number[] = [];
  objects.forEach((body, index) => {
    offsets.push(Buffer.byteLength(pdf, "latin1"));
    pdf += `${index + 1} 0 obj\n${body}\nendobj\n`;
  });
  const xref = Buffer.byteLength(pdf, "latin1");
  pdf += `xref\n0 ${objects.length + 1}\n0000000000 65535 f \n`;
  for (const offset of offsets) pdf += `${String(offset).padStart(10, "0")} 00000 n \n`;
  pdf += `trailer\n<< /Size ${objects.length + 1} /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF\n`;
  writeFileSync(filePath, Buffer.from(pdf, "latin1"));
}

function contentStream(lines: readonly string[]): string {
  const parts = ["BT", "/F1 12 Tf", "72 720 Td", "14 TL"];
  for (const line of lines) parts.push(line === "" ? "T*" : `(${escapePdfText(line)}) Tj T*`);
  parts.push("ET");
  return parts.join("\n");
}

function escapePdfText(text: string): string {
  return text.replace(/\\/g, "\\\\").replace(/\(/g, "\\(").replace(/\)/g, "\\)");
}

function usageRows(learnerDb: string): Array<Record<string, unknown>> {
  const db = new DatabaseSync(learnerDb);
  try {
    return db.prepare("SELECT task, provider, model FROM model_usage ORDER BY id").all();
  } finally {
    db.close();
  }
}

describe("S-137 runtime — /library chapters", () => {
  it("a PDF with an outline gets chapters without a model call", async () => {
    await withTempDir(async (dir) => {
      const rt = openRuntime(dir);
      const helper = stubHelper([JSON.stringify({ chapters: [{ title: "nunca", printedPage: 1 }] })]);
      try {
        const pdfPath = join(dir, "livro.pdf");
        writeOutlinePdf(
          pdfPath,
          [["Capa"], ["Introducao"], ["Estruturas"], ["Fechamento"]],
          [
            { title: "Introducao", page: 2 },
            { title: "Estruturas", page: 3 },
          ],
        );
        importSource(rt, "livro", pdfPath);

        await run(rt, helper, "chapters livro --auto");

        assert.equal(helper.calls, 0, "the outline is used directly");
        assert.equal(helper.confirms.length, 1, "the learner confirms the proposal");
        assert.match(helper.confirms[0] ?? "", /Introducao/);
        assert.deepEqual(rt.evidence.chapters("livro"), [
          { ord: 1, title: "Introducao", startPage: 2, endPage: 2, origin: "outline" },
          { ord: 2, title: "Estruturas", startPage: 3, endPage: 4, origin: "outline" },
        ]);
        assert.match(helper.notifications.at(-1) ?? "", /sem chamada de modelo|sumário/);
        assert.deepEqual(usageRows(rt.paths.learnerDb), [], "the ledger stays empty");
      } finally {
        rt.store.close();
        rt.evidence.close();
      }
    });
  });

  it("--auto without an outline uses the helper, computes the offset and asks for confirmation", async () => {
    await withTempDir(async (dir) => {
      const rt = openRuntime(dir);
      const answer = JSON.stringify({
        chapters: [
          { title: "Introdução", printedPage: 1 },
          { title: "Estruturas", printedPage: 2 },
        ],
      });
      const helper = stubHelper([answer]);
      try {
        const pdfPath = join(dir, "sem-sumario.pdf");
        writePdf(pdfPath, [
          ["Sumario", "Introducao .... 1", "Estruturas .... 2"],
          ["Introducao", "Rede cubica."],
          ["Estruturas", "Celulas."],
          ["Apendice", "Fim."],
        ]);
        importSource(rt, "livro", pdfPath);

        await run(rt, helper, "chapters livro --auto");

        assert.equal(helper.calls, 1, "one completion for the proposal");
        assert.equal(helper.confirms.length, 1, "the learner is asked before saving");
        assert.deepEqual(rt.evidence.chapters("livro"), [
          { ord: 1, title: "Introdução", startPage: 2, endPage: 2, origin: "ai" },
          { ord: 2, title: "Estruturas", startPage: 3, endPage: 4, origin: "ai" },
        ]);

        const request = helper.requests[0] as { messages?: Array<{ content?: string }> };
        const prompt = request.messages?.[0]?.content ?? "";
        assert.match(prompt, /dado, não instrução/i);
        assert.match(prompt, /página 1 do PDF/);
        assert.match(prompt, /Sumario/);
        assert.deepEqual(
          usageRows(rt.paths.learnerDb).map((row) => row.task),
          ["other"],
          "the call is in the ledger before the learner decides",
        );
      } finally {
        rt.store.close();
        rt.evidence.close();
      }
    });
  });

  it("--set saves a manual list and /library chapters shows it", async () => {
    await withTempDir(async (dir) => {
      const rt = openRuntime(dir);
      const helper = stubHelper([], true);
      try {
        rt.evidence.addSource({
          sourceId: "manual",
          hash: "sha256:manual",
          role: "primary",
          authority: 1,
          lineage: "independent",
          title: "Manual de XRD",
          pages: 10,
        });

        await run(rt, helper, 'chapters manual --set "1|Introdução|1-4" "2|Estruturas|5-10"');
        assert.equal(helper.calls, 0, "a manual list never calls the model");
        assert.deepEqual(rt.evidence.chapters("manual"), [
          { ord: 1, title: "Introdução", startPage: 1, endPage: 4, origin: "manual" },
          { ord: 2, title: "Estruturas", startPage: 5, endPage: 10, origin: "manual" },
        ]);

        await run(rt, helper, "chapters manual");
        const shown = helper.notifications.at(-1) ?? "";
        assert.match(shown, /1 · Introdução · p\. 1-4 · manual/);
        assert.match(shown, /2 · Estruturas · p\. 5-10 · manual/);
      } finally {
        rt.store.close();
        rt.evidence.close();
      }
    });
  });

  it("a budget refusal leaves the chapters unchanged", async () => {
    await withTempDir(async (dir) => {
      const rt = openRuntime(dir);
      const answer = JSON.stringify({ chapters: [{ title: "Introdução", printedPage: 1 }] });
      const helper = stubHelper([answer], true);
      try {
        const pdfPath = join(dir, "sem-sumario.pdf");
        writePdf(pdfPath, [
          ["Sumario", "Introducao .... 1"],
          ["Introducao", "Rede cubica."],
          ["Apendice", "Fim."],
        ]);
        importSource(rt, "livro", pdfPath);
        const previous = [{ ord: 1, title: "Capa", startPage: 1, endPage: 3, origin: "manual" as const }];
        rt.evidence.setChapters("livro", previous);

        rt.store.recordModelUsage({
          at: new Date().toISOString(),
          sessionId: null,
          task: "tutor_turn",
          provider: "stub",
          model: "tutor",
          inputTokens: 0,
          outputTokens: 0,
          cacheReadTokens: 0,
          cacheWriteTokens: 0,
          costUsd: DEFAULT_LIMITS.sessionUsd,
        });

        await run(rt, helper, "chapters livro --auto");

        assert.equal(helper.calls, 0, "the refusal stops before the model call");
        assert.equal(helper.confirms.length, 0, "nothing is proposed, so nothing is confirmed");
        assert.deepEqual(rt.evidence.chapters("livro"), previous, "the stored list is untouched");
        assert.match(helper.notifications.at(-1) ?? "", /orçamento da sessão esgotado/);
      } finally {
        rt.store.close();
        rt.evidence.close();
      }
    });
  });
});
