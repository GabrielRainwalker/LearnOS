/**
 * S-241 — the web client and its areas speak plain pt-BR: the three slot names
 * have a single learner-facing map, client errors keep the raw text under
 * "Detalhes técnicos", no screen sentence names a slash command and the web
 * files carry no internal term, ISO date or dot money in learner text.
 */
import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, it } from "node:test";
import { createDom, type ShimElement } from "./dom-shim.ts";
import { ALLOWLIST_DIR, type CopyFinding, REPO_ROOT, scanSource } from "./helpers/copy-voice.ts";

const WEB_FILES = [
  "web/public/areas/aprofundar.js",
  "web/public/areas/biblioteca.js",
  "web/public/areas/caderno.js",
  "web/public/areas/concursos.js",
  "web/public/areas/config.js",
  "web/public/areas/estudar.js",
  "web/public/areas/idiomas.js",
  "web/public/areas/inicio.js",
  "web/public/areas/percursos.js",
  "web/public/areas/progresso.js",
  "web/public/areas/revisoes.js",
  "web/public/shell/notice-format.js",
  "web/public/shell/stream.js",
  "web/public/shell/palette.js",
  "web/public/widget-card.js",
] as const;

const ESTUDAR_URL = new URL("../../web/public/areas/estudar.js", import.meta.url).href;
const STREAM_URL = new URL("../../web/public/shell/stream.js", import.meta.url).href;
const FORMAT_URL = new URL("../../web/public/shell/notice-format.js", import.meta.url).href;
const APP_URL = new URL("../../web/public/app.js", import.meta.url).href;
const WIDGET_URL = new URL("../../web/public/widget-card.js", import.meta.url).href;

const SLOT_PHRASES = {
  closed_production: "responder sem o livro",
  new_item_execution: "aplicar em um caso novo",
  later_retrieval: "lembrar em outro dia",
} as const;

interface EstudarModule {
  SLOT_LABELS: Record<string, string>;
  renderFim(view: unknown, container: ShimElement, documentRef: unknown, onCommand: (command: string) => void): void;
}

interface StreamModule {
  attemptNoticeText(attempt: unknown): string | null;
}

interface NoticeFormatModule {
  clientErrorNotice(sentence: string, error: unknown): string;
  parseNotice(message: string): { text: string; actions: { label: string; command: string }[]; details: string[] };
}

interface AppModule {
  renderMessageWithLevel(
    message: Record<string, unknown>,
    documentRef: unknown,
    onCommand?: (command: string) => void,
  ): { element: ShimElement };
}

interface WidgetModule {
  plainPanel(state: { status?: string | null; lines?: string[] }): { lines: string[] };
}

function sourceOf(path: string): string {
  return readFileSync(join(REPO_ROOT, ...path.split("/")), "utf8");
}

function findingsOf(path: string): CopyFinding[] {
  return scanSource(path, sourceOf(path));
}

function textOf(node: ShimElement): string {
  return [node.textContent, ...node.children.map(textOf)].join(" ");
}

describe("S-241 — web copy voice", () => {
  it("slot kinds show as the three plain phrases on every screen", async () => {
    const estudar = (await import(ESTUDAR_URL)) as EstudarModule;
    assert.deepEqual(estudar.SLOT_LABELS, SLOT_PHRASES);

    const dom = createDom();
    const body = dom.document.createElement("div");
    estudar.renderFim(
      {
        visible: true,
        chapter: null,
        category: "aplicar",
        correctClosed: 1,
        attemptsClosed: 1,
        slotsFilledNow: ["closed_production", "new_item_execution", "later_retrieval"],
        nextReview: "2026-12-02T19:00:00.000Z",
        errors: [],
        actions: [],
      },
      body,
      dom.document,
      () => {},
    );
    const rendered = textOf(body);
    for (const [kind, phrase] of Object.entries(SLOT_PHRASES)) {
      assert.ok(rendered.includes(phrase), `the end screen shows "${phrase}"`);
      assert.equal(rendered.includes(kind), false, `the end screen never prints the raw slot kind ${kind}`);
    }

    const stream = (await import(STREAM_URL)) as StreamModule;
    const notice = stream.attemptNoticeText({
      hintLevel: "none",
      verifierOk: true,
      failedFields: [],
      slot: "later_retrieval",
    });
    assert.match(notice ?? "", /etapa preenchida: lembrar em outro dia/u);
    assert.equal((notice ?? "").includes("later_retrieval"), false, "the notice uses the slot map");
    const unknown = stream.attemptNoticeText({
      hintLevel: "none",
      verifierOk: true,
      failedFields: [],
      slot: "future_slot_kind",
    });
    assert.equal((unknown ?? "").includes("future_slot_kind"), false, "unknown slot kinds stay out too");
  });

  it("client errors show a plain sentence and keep the raw error under Detalhes técnicos", async () => {
    const format = (await import(FORMAT_URL)) as NoticeFormatModule;
    const message = format.clientErrorNotice(
      "Não consegui enviar sua mensagem. Tente de novo.",
      new Error("connect ECONNREFUSED 127.0.0.1:9"),
    );
    const parsed = format.parseNotice(message);
    assert.equal(parsed.text, "Não consegui enviar sua mensagem. Tente de novo.");
    assert.equal(parsed.details.length, 1);
    assert.match(parsed.details[0] ?? "", /ECONNREFUSED/);
    assert.equal(parsed.text.includes("ECONNREFUSED"), false, "the raw error stays out of the sentence");

    const app = (await import(APP_URL)) as AppModule;
    const dom = createDom();
    const rendered = app.renderMessageWithLevel(
      { role: "system", text: message, level: "error", streaming: false, error: null },
      dom.document,
    );
    assert.match(rendered.element.textContent, /Não consegui enviar sua mensagem\. Tente de novo\./);
    const details = rendered.element.querySelector("details");
    assert.ok(details, "the raw error renders inside a details block");
    assert.equal(details.open, false, "the details block starts closed");
    assert.equal(details.querySelector("summary")?.textContent, "Detalhes técnicos");
    assert.match(details.textContent, /connect ECONNREFUSED 127\.0\.0\.1:9/);

    assert.match(sourceOf("web/public/shell/stream.js"), /\bclientErrorNotice\b/u);
    for (const path of WEB_FILES) {
      assert.doesNotMatch(
        sourceOf(path),
        /falha ao (?:enviar|cancelar|carregar|aplicar|salvar|remover|ler|trocar|digitalizar)/u,
        `${path} raises client errors as a plain sentence`,
      );
    }
  });

  it("no screen sentence names a slash command", async () => {
    for (const path of WEB_FILES) {
      const commands = findingsOf(path).filter((finding) => finding.kind === "command");
      assert.deepEqual(
        commands.map((finding) => `${path}:${finding.line} ${finding.match} :: ${finding.text}`),
        [],
        `${path} keeps slash commands out of learner sentences`,
      );
    }

    const widget = (await import(WIDGET_URL)) as WidgetModule;
    const lines = widget.plainPanel({ status: null, lines: [] }).lines.join("\n");
    assert.doesNotMatch(lines, /\/study/u);
    assert.match(lines, /capítulo na Biblioteca/u);
  });

  it("web files have no internal term, ISO date or dot money in learner text", () => {
    for (const path of WEB_FILES) {
      const findings = findingsOf(path).filter(
        (finding) =>
          finding.kind === "internal" ||
          finding.kind === "date" ||
          finding.kind === "money" ||
          finding.kind === "prefix",
      );
      assert.deepEqual(
        findings.map((finding) => `${path}:${finding.line} ${finding.kind} ${finding.match} :: ${finding.text}`),
        [],
        `${path} carries no internal term, ISO date, dot money or prefix`,
      );
    }
    assert.equal(
      existsSync(join(ALLOWLIST_DIR, "web.json")),
      false,
      "the web allowlist is deleted once its counts reach zero",
    );
  });
});
