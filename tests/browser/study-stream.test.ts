/**
 * S-279 — the study stream keeps one source state per page, and a tutor
 * message that arrives while a material opens stays in that material's
 * conversation.
 */
import assert from "node:assert/strict";
import { after, describe, it } from "node:test";
import type { Page, Route } from "playwright";

import { browserSkipReason, closeHarness, openScreen, type ScreenViewport } from "./harness.ts";
import { readingView, SOURCE_ID, TALL_PAGE } from "./reading-room.test.ts";

const OTHER_SOURCE_ID = "callister";
const OTHER_TITLE = "Callister — Ciência e Engenharia de Materiais";
const VIEWPORT: ScreenViewport = { width: 1366, height: 768 };

const STUDY_EVENT_SOURCE = `(() => {
  class StudyEventSource {
    constructor(url) {
      this.url = url;
      this.listeners = new Map();
      window.__studyEventSource = this;
      queueMicrotask(() => {
        this.dispatch("open", {});
        this.dispatch("visibility", { sourceVisibility: "visible" });
      });
    }
    addEventListener(type, listener) {
      const list = this.listeners.get(type) ?? [];
      list.push(listener);
      this.listeners.set(type, list);
    }
    close() {}
    dispatch(type, payload) {
      for (const listener of this.listeners.get(type) ?? []) {
        listener({ data: JSON.stringify(payload) });
      }
    }
  }
  window.EventSource = StudyEventSource;
  window.__emitStudyEvent = (type, payload) => window.__studyEventSource?.dispatch(type, payload);
})();`;

const MATERIAL_INDEX = {
  area: "estudar.capitulos",
  sources: [
    {
      sourceId: SOURCE_ID,
      title: "An Introduction to Mechanics",
      chapters: [],
      resumeSessionId: null,
    },
    {
      sourceId: OTHER_SOURCE_ID,
      title: OTHER_TITLE,
      chapters: [],
      resumeSessionId: null,
    },
  ],
  continueCards: [],
  concursosInProgress: 0,
  actions: [],
};

function messageEnd(text: string): Record<string, unknown> {
  return {
    type: "message_end",
    message: { role: "assistant", content: [{ type: "text", text }] },
  };
}

function assistantRecords(text: string): Record<string, unknown>[] {
  return [
    {
      type: "message_start",
      message: { role: "assistant", content: [{ type: "text", text: "" }] },
    },
    messageEnd(text),
  ];
}

interface StudyPage {
  page: Page;
  errors: string[];
  emit(type: string, payload: unknown): Promise<void>;
  waitForReading(): Promise<void>;
}

interface OpenStudyOptions {
  hash?: string;
  sessionNew?: (route: Route, call: number, page: Page) => Promise<void>;
}

async function openStudyPage(options: OpenStudyOptions = {}): Promise<StudyPage> {
  const hash = options.hash ?? "#/estudar";
  const { page, errors } = await openScreen(hash, VIEWPORT, { markers: [] });
  let sourceVisible = true;
  let sessionNewCalls = 0;
  await page.addInitScript(STUDY_EVENT_SOURCE);
  await page.route("**/api/view/study.current*", async (route) => {
    await route.fulfill({
      status: 200,
      contentType: "application/json; charset=utf-8",
      body: JSON.stringify(readingView(sourceVisible)),
    });
  });
  await page.route("**/api/view/estudar.capitulos*", async (route) => {
    await route.fulfill({
      status: 200,
      contentType: "application/json; charset=utf-8",
      body: JSON.stringify(MATERIAL_INDEX),
    });
  });
  await page.route("**/api/session/new*", async (route) => {
    sessionNewCalls += 1;
    if (options.sessionNew !== undefined) {
      await options.sessionNew(route, sessionNewCalls, page);
      return;
    }
    await route.fulfill({
      status: 200,
      contentType: "application/json; charset=utf-8",
      body: JSON.stringify({ ok: true, cancelled: false, newSession: false }),
    });
  });
  await page.route("**/api/input*", async (route) => {
    await route.fulfill({ status: 200, contentType: "application/json; charset=utf-8", body: "{}" });
  });
  await page.route("**/api/source/**", async (route) => {
    await route.fulfill({ status: 200, contentType: "image/svg+xml", body: TALL_PAGE });
  });
  await page.reload({ waitUntil: "load" });
  return {
    page,
    errors,
    async emit(type: string, payload: unknown): Promise<void> {
      await page.evaluate(`window.__emitStudyEvent(${JSON.stringify(type)}, ${JSON.stringify(payload)})`);
    },
    async waitForReading(): Promise<void> {
      await page.waitForFunction(
        `document.body.classList.contains("estudar-reading") && document.querySelector(".study-reading-card") !== null`,
      );
    },
  };
}

const skip = browserSkipReason() ?? false;

after(async () => {
  await closeHarness();
});

describe("S-279 — study stream", () => {
  it("a tutor message keeps the reading room on while the source is visible", { skip }, async () => {
    const opened = await openStudyPage();
    try {
      await opened.waitForReading();
      for (const text of ["Primeira resposta do tutor", "Segunda resposta do tutor"]) {
        for (const record of assistantRecords(text)) await opened.emit("pi", record);
      }
      await opened.page.waitForFunction(`(() => {
        const text = document.getElementById("conversation")?.innerText ?? "";
        return text.includes("Primeira resposta do tutor") && text.includes("Segunda resposta do tutor");
      })()`);
      const state = (await opened.page.evaluate(`(() => {
        const field = document.getElementById("text");
        const pages = document.getElementById("study-pages");
        return {
          reading: document.body.classList.contains("estudar-reading"),
          card: document.querySelector(".study-reading-card") !== null,
          pagesHidden: pages === null ? true : pages.hidden,
          fieldHeight: field === null ? 0 : field.getBoundingClientRect().height,
          messages: Array.from(document.querySelectorAll("#conversation .message")).map((node) => node.textContent ?? ""),
        };
      })()`)) as {
        reading: boolean;
        card: boolean;
        pagesHidden: boolean;
        fieldHeight: number;
        messages: string[];
      };
      assert.equal(state.reading, true, "the reading room stays on after the tutor messages");
      assert.equal(state.card, true, "the reading card stays visible");
      assert.equal(state.pagesHidden, false, "the pages area stays visible");
      assert.ok(state.fieldHeight >= 43 && state.fieldHeight <= 45, "the composer stays one line while reading");
      const messageText = state.messages.join("\\n");
      assert.match(messageText, /Primeira resposta do tutor/u);
      assert.match(messageText, /Segunda resposta do tutor/u);
      assert.deepEqual(opened.errors, [], "the reading screen has no page or console errors");
    } finally {
      await opened.page.close();
    }
  });

  it("a tutor message never reopens a source the server closed", { skip }, async () => {
    const opened = await openStudyPage();
    try {
      await opened.waitForReading();
      await opened.emit("visibility", { sourceVisibility: "hidden" });
      await opened.page.waitForFunction(`document.body.classList.contains("estudar-reading") === false`);
      await opened.emit("pi", messageEnd("Mensagem depois de fechado"));
      await opened.page.waitForFunction(
        `(document.getElementById("conversation")?.innerText ?? "").includes("Mensagem depois de fechado")`,
      );
      const state = (await opened.page.evaluate(`(() => {
        const viewer = document.getElementById("source-viewer");
        return {
          reading: document.body.classList.contains("estudar-reading"),
          viewerHidden: viewer === null ? true : viewer.hidden,
        };
      })()`)) as { reading: boolean; viewerHidden: boolean };
      assert.equal(state.reading, false, "the closed source stays closed after a tutor message");
      assert.equal(state.viewerHidden, true, "no source element is shown while closed");
      assert.deepEqual(opened.errors, [], "the reading screen has no page or console errors");
    } finally {
      await opened.page.close();
    }
  });

  it("a message received while the material opens stays in its conversation", { skip }, async () => {
    for (const delay of [20, 60, 300]) {
      const first = `Primeira mensagem durante a abertura (${delay} ms)`;
      const second = `Segunda mensagem durante a abertura (${delay} ms)`;
      const opened = await openStudyPage({
        hash: `#/estudar/${SOURCE_ID}`,
        sessionNew: async (route, _call, page) => {
          const records = [...assistantRecords(first), ...assistantRecords(second)];
          await page.evaluate(`(() => {
            for (const record of ${JSON.stringify(records)}) {
              window.__emitStudyEvent("pi", record);
            }
          })()`);
          await new Promise<void>((resolve) => setTimeout(resolve, delay));
          await route.fulfill({
            status: 200,
            contentType: "application/json; charset=utf-8",
            body: JSON.stringify({ ok: true, cancelled: false, newSession: false }),
          });
        },
      });
      try {
        await opened.page.waitForFunction(`(() => {
          const text = document.getElementById("conversation")?.innerText ?? "";
          return text.includes(${JSON.stringify(first)}) && text.includes(${JSON.stringify(second)});
        })()`);
        const messages = (await opened.page.evaluate(`Array.from(
          document.querySelectorAll("#conversation .message"),
          (node) => node.textContent ?? "",
        )`)) as string[];
        const mine = messages.filter((text) => text.includes("mensagem durante a abertura"));
        assert.deepEqual(
          mine.map((text) => (text.includes(first) ? first : second)),
          [first, second],
          `${delay} ms: the opening messages arrive in order and once`,
        );
        assert.deepEqual(opened.errors, [], `${delay} ms: no page or console errors`);
      } finally {
        await opened.page.close();
      }
    }
  });

  it("a cancelled switch keeps the message in the material that was open", { skip }, async () => {
    const duringSwitch = "Mensagem durante a troca cancelada";
    const opened = await openStudyPage({
      hash: `#/estudar/${SOURCE_ID}`,
      sessionNew: async (route, call, page) => {
        if (call === 1) {
          await route.fulfill({
            status: 200,
            contentType: "application/json; charset=utf-8",
            body: JSON.stringify({ ok: true, cancelled: false, newSession: false }),
          });
          return;
        }
        if (call === 2) {
          await page.evaluate(`window.__emitStudyEvent("pi", ${JSON.stringify(messageEnd(duringSwitch))})`);
          await new Promise<void>((resolve) => setTimeout(resolve, 40));
          await route.fulfill({
            status: 200,
            contentType: "application/json; charset=utf-8",
            body: JSON.stringify({
              ok: true,
              cancelled: true,
              error: "termine ou encerre a tentativa antes de trocar de material",
            }),
          });
          return;
        }
        await route.fulfill({
          status: 200,
          contentType: "application/json; charset=utf-8",
          body: JSON.stringify({ ok: true, cancelled: false, newSession: false }),
        });
      },
    });
    try {
      await opened.waitForReading();
      await opened.page.waitForFunction(
        `(document.getElementById("session-crumb")?.textContent ?? "").includes("An Introduction to Mechanics")`,
      );
      await opened.page.evaluate(`(() => {
        window.location.hash = ${JSON.stringify(`#/estudar/${OTHER_SOURCE_ID}`)};
      })()`);
      await opened.page.waitForFunction(`window.location.hash === ${JSON.stringify(`#/estudar/${SOURCE_ID}`)}`);
      await opened.page.waitForFunction(
        `(document.getElementById("conversation")?.innerText ?? "").includes(${JSON.stringify(duringSwitch)})`,
      );
      const state = (await opened.page.evaluate(`(() => ({
        hash: window.location.hash,
        crumb: document.getElementById("session-crumb")?.textContent ?? "",
        occurrences: (document.getElementById("conversation")?.innerText ?? "").split(${JSON.stringify(duringSwitch)}).length - 1,
      }))()`)) as { hash: string; crumb: string; occurrences: number };
      assert.equal(state.hash, `#/estudar/${SOURCE_ID}`, "the page stays on the material that was open");
      assert.match(state.crumb, /An Introduction to Mechanics/u);
      assert.equal(state.occurrences, 1, "the message stays in that material's conversation once");
      assert.equal(state.crumb.includes(OTHER_TITLE), false, "the cancelled material is not shown");
      assert.deepEqual(opened.errors, [], "the reading screen has no page or console errors");
    } finally {
      await opened.page.close();
    }
  });
});
