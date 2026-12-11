/**
 * S-179 — command results are visible in the conversation.
 *
 * An extension command answers with an `extension_ui_request` `notify` over
 * SSE. The page used to drop it: only a toast appeared, so a Poppler error was
 * invisible. Every notify is now a system message with its level, and an error
 * still raises the toast the learner already knew.
 */
import assert from "node:assert/strict";
import { describe, it } from "node:test";

import { createDom } from "./dom-shim.ts";

interface ViewMessage {
  role: string;
  text: string;
  streaming: boolean;
  level?: string;
}

interface Toast {
  id: number;
  message: string;
  type: string;
}

interface ViewState {
  messages: ViewMessage[];
  toasts: Toast[];
}

interface AppModule {
  initialState(): ViewState;
  applyPiRecord(state: ViewState, record: Record<string, unknown>): ViewState;
  renderMessageWithLevel(
    message: ViewMessage,
    document: unknown,
  ): { element: { className: string; textContent: string } };
}

const APP_URL = new URL("../../web/public/app.js", import.meta.url).href;

let cached: Promise<AppModule> | null = null;

function loadApp(): Promise<AppModule> {
  if (cached === null) cached = import(APP_URL) as Promise<AppModule>;
  return cached;
}

describe("S-179 — command results in the conversation", () => {
  it("a notify record is shown in the conversation with its level", async () => {
    const app = await loadApp();
    let state = app.initialState();

    state = app.applyPiRecord(state, {
      type: "extension_ui_request",
      id: "ui-1",
      method: "notify",
      message: "não consegui ler o PDF\ninstale o Poppler",
      notifyType: "warning",
    });

    assert.equal(state.messages.length, 1, "the notify becomes one conversation message");
    const message = state.messages[0];
    assert.ok(message);
    assert.equal(message.role, "system");
    assert.equal(message.level, "warning");
    assert.equal(message.text, "não consegui ler o PDF\ninstale o Poppler", "multi-line text keeps its breaks");
    assert.equal(message.streaming, false);
    assert.equal(state.toasts.length, 0, "a warning stays in the conversation; only an error also toasts");

    const dom = createDom();
    const rendered = app.renderMessageWithLevel(message, dom.document);
    assert.match(rendered.element.className, /message/);
    assert.match(rendered.element.className, /system-notice/);
    assert.match(rendered.element.className, /level-warning/);
    assert.match(rendered.element.textContent, /não consegui ler o PDF/);

    const info = app.applyPiRecord(app.initialState(), {
      type: "extension_ui_request",
      method: "notify",
      message: "biblioteca atualizada",
      notifyType: "info",
    });
    assert.equal(info.messages[0]?.level, "info", "an omitted level is neutral");
  });

  it("an error notify also raises a toast", async () => {
    const app = await loadApp();
    const state = app.applyPiRecord(app.initialState(), {
      type: "extension_ui_request",
      method: "notify",
      message: "Poppler não encontrado: instale poppler-utils.",
      notifyType: "error",
    });

    assert.equal(state.messages.length, 1);
    assert.equal(state.messages[0]?.level, "error");
    assert.equal(state.toasts.length, 1, "the error also reaches the toast area");
    assert.equal(state.toasts[0]?.type, "error");
    assert.match(state.toasts[0]?.message ?? "", /Poppler/);
  });
});
