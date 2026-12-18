/**
 * S-236 — the notice parser, the notice helpers and the web rendering of an
 * action button and the closed "Detalhes técnicos" block.
 */
import assert from "node:assert/strict";
import { describe, it } from "node:test";

import * as noticeHelpers from "../../extensions/learning-os/notice.ts";
import { createDom } from "./dom-shim.ts";

interface ParsedNotice {
  text: string;
  actions: { label: string; command: string }[];
  details: string[];
}

interface NoticeFormatModule {
  ACTION_MARK: string;
  DETAIL_MARK: string;
  parseNotice(message: string): ParsedNotice;
}

interface NoticeMessage {
  role: string;
  text: string;
  level?: string;
  streaming: boolean;
  error: null;
}

interface AppModule {
  renderMessageWithLevel(
    message: NoticeMessage,
    documentRef: unknown,
    onCommand?: (command: string) => void,
  ): {
    element: {
      className: string;
      textContent: string;
      querySelector(selector: string): {
        textContent: string;
        className: string;
        open: boolean;
        hasAttribute(name: string): boolean;
        dispatchEvent(event: { type: string }): boolean;
        querySelector(selector: string): { textContent: string } | null;
      } | null;
    };
  };
}

const FORMAT_URL = new URL("../../web/public/shell/notice-format.js", import.meta.url).href;
const APP_URL = new URL("../../web/public/app.js", import.meta.url).href;

let formatCache: Promise<NoticeFormatModule> | null = null;
let appCache: Promise<AppModule> | null = null;

function loadFormat(): Promise<NoticeFormatModule> {
  if (formatCache === null) formatCache = import(FORMAT_URL) as Promise<NoticeFormatModule>;
  return formatCache;
}

function loadApp(): Promise<AppModule> {
  if (appCache === null) appCache = import(APP_URL) as Promise<AppModule>;
  return appCache;
}

describe("S-236 — learner notices", () => {
  it("a notice with an action and a detail parses into text, one action and one detail", async () => {
    const { parseNotice } = await loadFormat();
    const message = noticeHelpers.notice(
      "Não encontrei esse concurso.",
      noticeHelpers.action("Ver concursos", "/concurso list"),
      noticeHelpers.technical("concurso pedido: enade-2025"),
    );

    assert.deepEqual(parseNotice(message), {
      text: "Não encontrei esse concurso.",
      actions: [{ label: "Ver concursos", command: "/concurso list" }],
      details: ["concurso pedido: enade-2025"],
    });
  });

  it("a message without marks comes back as plain text", async () => {
    const { parseNotice } = await loadFormat();
    const message = "Não encontrei esse concurso.";

    assert.deepEqual(parseNotice(message), { text: message, actions: [], details: [] });
    assert.deepEqual(parseNotice("linha um\nlinha dois"), {
      text: "linha um\nlinha dois",
      actions: [],
      details: [],
    });
  });

  it("an action renders as a button that sends its command like the palette", async () => {
    const app = await loadApp();
    const dom = createDom();
    const sent: string[] = [];
    const message: NoticeMessage = {
      role: "system",
      text: noticeHelpers.notice(
        "Não encontrei esse concurso.",
        noticeHelpers.action("Ver concursos", "/concurso list"),
      ),
      level: "info",
      streaming: false,
      error: null,
    };

    const rendered = app.renderMessageWithLevel(message, dom.document, (command) => sent.push(command));
    const button = rendered.element.querySelector("button.notice-action");
    assert.ok(button, "the action line becomes a quiet button");
    assert.equal(button.textContent, "Ver concursos");
    assert.match(button.className, /btn--quiet/);
    assert.match(rendered.element.textContent, /Não encontrei esse concurso\./);

    button.dispatchEvent({ type: "click" });
    assert.deepEqual(sent, ["/concurso list"], "clicking sends the command through the palette send path");
  });

  it("details render inside a closed Detalhes técnicos block", async () => {
    const app = await loadApp();
    const dom = createDom();
    const message: NoticeMessage = {
      role: "system",
      text: noticeHelpers.notice("Não consegui abrir o arquivo.", noticeHelpers.technical("caminho: /tmp/exemplo")),
      level: "error",
      streaming: false,
      error: null,
    };

    const rendered = app.renderMessageWithLevel(message, dom.document);
    const details = rendered.element.querySelector("details");
    assert.ok(details, "the detail line renders inside a details element");
    assert.equal(details.open, false, "the details block starts closed");
    assert.equal(details.hasAttribute("open"), false, "no open attribute is placed on the element");
    const summary = details.querySelector("summary");
    assert.equal(summary?.textContent, "Detalhes técnicos");
    assert.match(details.textContent, /caminho: \/tmp\/exemplo/);
  });

  it("the extension helpers and the web parser agree on the marks", async () => {
    const format = await loadFormat();

    assert.equal(noticeHelpers.ACTION_MARK, format.ACTION_MARK);
    assert.equal(noticeHelpers.DETAIL_MARK, format.DETAIL_MARK);
    assert.equal(noticeHelpers.action("Ver o painel", "/status"), "\u21b3 Ver o painel: /status");
    assert.equal(noticeHelpers.technical("id: 42"), "\u22ef id: 42");
    assert.equal(
      noticeHelpers.usage("/study <fonte>"),
      noticeHelpers.notice("Faltou uma informação para esse pedido.", noticeHelpers.technical("Uso: /study <fonte>")),
    );

    const parsed = format.parseNotice(
      noticeHelpers.notice(
        "Faltou uma informação para esse pedido.",
        noticeHelpers.action("Estudar a fonte", "/study bragg"),
        noticeHelpers.technical("Uso: /study <fonte>"),
      ),
    );
    assert.deepEqual(parsed, {
      text: "Faltou uma informação para esse pedido.",
      actions: [{ label: "Estudar a fonte", command: "/study bragg" }],
      details: ["Uso: /study <fonte>"],
    });
  });
});
