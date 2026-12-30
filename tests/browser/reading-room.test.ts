/**
 * S-277 — reading gets the room: with a material open and the source visible,
 * the reader takes most of the window, the reading card stays put, the composer
 * is one line until used, and an empty conversation takes no height.
 */
import assert from "node:assert/strict";
import { after, describe, it } from "node:test";
import type { Page } from "playwright";

import { browserSkipReason, closeHarness, openScreen, type ScreenViewport } from "./harness.ts";

export const SOURCE_ID = "an-introduction-to-mechanics";
const VIEWPORTS: ScreenViewport[] = [
  { width: 1366, height: 768 },
  { width: 1440, height: 900 },
];
export const TALL_PAGE = `<svg xmlns="http://www.w3.org/2000/svg" width="800" height="1100"><rect width="800" height="1100" fill="#fff"/></svg>`;

export function readingView(sourceVisible: boolean): Record<string, unknown> {
  return {
    area: "study.current",
    target: {
      targetId: `${SOURCE_ID}-cap2-reconhecer`,
      statement: "Reconhecer os vetores",
      category: "reconhecer",
    },
    source: { sourceId: SOURCE_ID, title: "An Introduction to Mechanics" },
    chapter: { ord: 2, title: "Vetores e cinemática", startPage: 1, endPage: 32 },
    phase: sourceVisible ? "Input" : "ClosedAttempt",
    sourceVisible,
    item: null,
    slots: [],
    fim: null,
    block: sourceVisible
      ? {
          index: 0,
          count: 4,
          startPage: 1,
          endPage: 8,
          title: "Vetores",
          readOnly: false,
          closing: false,
        }
      : null,
    blocks: [1, 9, 17, 25].map((start, index) => ({
      index,
      startPage: start,
      endPage: start + 7,
      title: `Bloco ${index + 1}`,
      questions: 2,
      answered: 0,
      correct: 0,
      state: index === 0 ? "current" : "next",
    })),
    plan: { origin: "auto", reason: null },
  };
}

export const READING_EVENT_SOURCE = `(() => {
  class ReadingEventSource {
    constructor(url) {
      this.url = url;
      this.listeners = new Map();
      window.__readingEventSource = this;
      setTimeout(() => {
        this.dispatch("open", {});
        this.dispatch("visibility", { sourceVisibility: "visible" });
      }, 0);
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
  window.EventSource = ReadingEventSource;
  window.__emitReadingEvent = (type, payload) => window.__readingEventSource?.dispatch(type, payload);
})();`;

export interface ReadingPage {
  page: Page;
  errors: string[];
  setSourceVisible(visible: boolean): void;
  emit(type: string, payload: unknown): Promise<void>;
}

export async function openReading(viewport: ScreenViewport): Promise<ReadingPage> {
  const { page, errors } = await openScreen("#/estudar", viewport);
  let sourceVisible = true;
  await page.addInitScript(READING_EVENT_SOURCE);
  await page.route("**/api/view/study.current*", async (route) => {
    await route.fulfill({
      status: 200,
      contentType: "application/json; charset=utf-8",
      body: JSON.stringify(readingView(sourceVisible)),
    });
  });
  await page.route("**/api/input*", async (route) => {
    await route.fulfill({ status: 200, contentType: "application/json; charset=utf-8", body: "{}" });
  });
  await page.route("**/api/source/**", async (route) => {
    await route.fulfill({ status: 200, contentType: "image/svg+xml", body: TALL_PAGE });
  });
  await page.reload({ waitUntil: "load" });
  await page.waitForFunction(
    `document.body.classList.contains("estudar-reading") && document.querySelector(".study-reading-card") !== null`,
  );
  return {
    page,
    errors,
    setSourceVisible(visible: boolean): void {
      sourceVisible = visible;
    },
    async emit(type: string, payload: unknown): Promise<void> {
      await page.evaluate(`window.__emitReadingEvent(${JSON.stringify(type)}, ${JSON.stringify(payload)})`);
    },
  };
}

const skip = browserSkipReason() ?? false;

after(async () => {
  await closeHarness();
});

describe("S-277 — reading room", () => {
  it("while reading, the pages area is at least 60% of the window at 1366x768 and 1440x900", { skip }, async () => {
    for (const viewport of VIEWPORTS) {
      const opened = await openReading(viewport);
      try {
        await opened.page.waitForFunction(
          `(() => { const due = document.querySelector(".estudar-due-line"); return due !== null && due.hidden !== true; })()`,
        );
        const metrics = (await opened.page.evaluate(`(() => {
          const pages = document.querySelector("#study-pages");
          const context = document.getElementById("page-context");
          const due = document.querySelector(".estudar-due-line");
          const crumb = document.getElementById("session-crumb");
          const switchLink = document.querySelector(".estudar-switch-material");
          return {
            pagesHeight: pages ? pages.getBoundingClientRect().height : 0,
            windowHeight: window.innerHeight,
            contextShown: context !== null && context.hidden !== true && getComputedStyle(context).display !== "none",
            dueInTrail: due !== null && crumb !== null && crumb.contains(due),
            switchShown: switchLink !== null && switchLink.hidden !== true && switchLink.getBoundingClientRect().height > 0,
          };
        })()`)) as {
          pagesHeight: number;
          windowHeight: number;
          contextShown: boolean;
          dueInTrail: boolean;
          switchShown: boolean;
        };
        assert.ok(
          metrics.pagesHeight >= metrics.windowHeight * 0.6,
          `${viewport.width}x${viewport.height}: pages area ${metrics.pagesHeight}px is at least 60% of ${metrics.windowHeight}px`,
        );
        assert.equal(metrics.contextShown, false, "the area description is hidden while reading");
        assert.equal(metrics.dueInTrail, true, "the review line moved to the trail's line");
        assert.equal(metrics.switchShown, true, "Trocar de material stays visible");
        assert.deepEqual(opened.errors, [], "the reading screen has no page or console errors");
      } finally {
        await opened.page.close();
      }
    }
  });

  it("Terminei de ler stays visible after scrolling to the last page of the block", { skip }, async () => {
    const opened = await openReading({ width: 1366, height: 768 });
    try {
      await opened.page.evaluate(`(() => {
        let guard = 0;
        while (guard < 10) {
          const next = document.querySelector(".study-pages-next");
          if (next === null || next.disabled === true) break;
          next.click();
          guard += 1;
        }
        return guard;
      })()`);
      await opened.page.waitForFunction(`(() => {
        const host = document.querySelector("#study-pages .study-source-pages");
        return host !== null && host.scrollHeight > host.clientHeight;
      })()`);
      await opened.page.evaluate(`(() => {
        const host = document.querySelector("#study-pages .study-source-pages");
        if (host !== null) host.scrollTop = host.scrollHeight;
      })()`);
      await opened.page.waitForFunction(`(() => {
        const host = document.querySelector("#study-pages .study-source-pages");
        return host !== null && host.scrollTop > 0;
      })()`);
      const metrics = (await opened.page.evaluate(`(() => {
        const button = document.querySelector(".study-reading-close");
        const card = document.querySelector(".study-reading-card");
        const host = document.querySelector("#study-pages .study-source-pages");
        const rect = button ? button.getBoundingClientRect() : null;
        const cardRect = card ? card.getBoundingClientRect() : null;
        return {
          text: button ? button.textContent : "",
          top: rect ? rect.top : -1,
          bottom: rect ? rect.bottom : -1,
          width: rect ? rect.width : 0,
          height: rect ? rect.height : 0,
          cardTop: cardRect ? cardRect.top : -1,
          viewportHeight: window.innerHeight,
          scrollTop: host ? host.scrollTop : 0,
          scrollHeight: host ? host.scrollHeight : 0,
          clientHeight: host ? host.clientHeight : 0,
        };
      })()`)) as {
        text: string;
        top: number;
        bottom: number;
        width: number;
        height: number;
        cardTop: number;
        viewportHeight: number;
        scrollTop: number;
        scrollHeight: number;
        clientHeight: number;
      };
      assert.match(metrics.text, /Terminei de ler, pode perguntar/u);
      assert.ok(metrics.scrollHeight > metrics.clientHeight, "the page list itself scrolls");
      assert.ok(metrics.scrollTop > 0, "the last page was reached");
      assert.ok(metrics.width > 0 && metrics.height > 0, "the close button is drawn");
      assert.ok(metrics.top >= 0 && metrics.bottom <= metrics.viewportHeight, "the close button stays in the window");
      assert.ok(metrics.cardTop >= 0, "the reading card stays above the scrolling pages");
    } finally {
      await opened.page.close();
    }
  });

  it("the composer is one line until focused and grows with text", { skip }, async () => {
    const opened = await openReading({ width: 1366, height: 768 });
    try {
      const measure = async () =>
        (await opened.page.evaluate(`(() => {
          const field = document.getElementById("text");
          const send = document.querySelector("#input-form button[type=submit]");
          const hint = document.querySelector("footer .hint");
          const fieldRect = field.getBoundingClientRect();
          const sendRect = send.getBoundingClientRect();
          return {
            field: fieldRect.height,
            send: sendRect.height,
            hint: hint !== null && hint.getBoundingClientRect().height > 0 && getComputedStyle(hint).display !== "none",
          };
        })()`)) as { field: number; send: number; hint: boolean };

      const initial = await measure();
      assert.ok(initial.field >= 43 && initial.field <= 45, `one line is 44px (got ${initial.field})`);
      assert.ok(Math.abs(initial.send - initial.field) <= 1, "Enviar has the field's height");
      assert.equal(initial.hint, false, "the hint is hidden until focus");

      await opened.page.focus("#text");
      await opened.page.waitForFunction(`document.getElementById("text").getBoundingClientRect().height > 50`);
      const focused = await measure();
      assert.ok(focused.field > initial.field, "focus grows the field to its full size");
      assert.equal(focused.hint, true, "the hint shows on focus");

      await opened.page.evaluate(`document.getElementById("text").blur()`);
      await opened.page.waitForFunction(`document.getElementById("text").getBoundingClientRect().height <= 45`);
      const blurred = await measure();
      assert.ok(blurred.field >= 43 && blurred.field <= 45, "empty and unfocused returns to one line");
      assert.equal(blurred.hint, false, "the hint hides again");

      await opened.page.fill("#text", "Explique a folga");
      await opened.page.evaluate(`document.getElementById("text").blur()`);
      await opened.page.waitForFunction(`document.getElementById("text").getBoundingClientRect().height > 50`);
      const filled = await measure();
      assert.ok(filled.field > initial.field, "text keeps the full size even without focus");
    } finally {
      await opened.page.close();
    }
  });

  it("Cancelar is shown only while the tutor is answering", { skip }, async () => {
    const opened = await openReading({ width: 1366, height: 768 });
    try {
      const cancelState = async () =>
        (await opened.page.evaluate(`(() => {
          const cancel = document.querySelector(".cancel-run");
          const field = document.getElementById("text");
          const rect = cancel ? cancel.getBoundingClientRect() : null;
          const fieldRect = field ? field.getBoundingClientRect() : null;
          return {
            hidden: cancel === null || cancel.hidden === true,
            height: rect ? rect.height : 0,
            fieldHeight: fieldRect ? fieldRect.height : 0,
          };
        })()`)) as { hidden: boolean; height: number; fieldHeight: number };

      assert.equal((await cancelState()).hidden, true, "at rest the tutor is not answering");

      await opened.page.fill("#text", "Qual é a folga?");
      await opened.page.click("#input-form button[type=submit]");
      await opened.page.waitForFunction(
        `(() => { const button = document.querySelector(".cancel-run"); return button !== null && button.hidden !== true; })()`,
      );
      const running = await cancelState();
      assert.equal(running.hidden, false, "Cancelar appears while the tutor answers");
      assert.ok(Math.abs(running.height - running.fieldHeight) <= 1, "Cancelar has the field's height");

      await opened.emit("pi", { type: "agent_settled" });
      await opened.page.waitForFunction(`document.querySelector(".cancel-run").hidden === true`);
      assert.equal((await cancelState()).hidden, true, "Cancelar hides once the tutor settles");
    } finally {
      await opened.page.close();
    }
  });

  it("an empty conversation takes no height", { skip }, async () => {
    const opened = await openReading({ width: 1366, height: 768 });
    try {
      const empty = (await opened.page.evaluate(`(() => {
        const conversation = document.getElementById("conversation");
        const rect = conversation.getBoundingClientRect();
        return { height: rect.height, display: getComputedStyle(conversation).display };
      })()`)) as { height: number; display: string };
      assert.ok(
        empty.height === 0 || empty.display === "none",
        `empty conversation takes no height (got ${empty.height}px)`,
      );

      await opened.emit("pi", {
        type: "message_end",
        message: { role: "assistant", content: [{ type: "text", text: "Leia com calma." }] },
      });
      await opened.page.waitForFunction(`document.querySelector("#conversation .message") !== null`);
      const withMessage = (await opened.page.evaluate(`(() => {
        const conversation = document.getElementById("conversation");
        return { height: conversation.getBoundingClientRect().height, windowHeight: window.innerHeight };
      })()`)) as { height: number; windowHeight: number };
      assert.ok(withMessage.height > 0, "a message gives the conversation height");
      assert.ok(
        withMessage.height <= withMessage.windowHeight * 0.35 + 1,
        `the conversation keeps the 35% limit (got ${withMessage.height}px of ${withMessage.windowHeight}px)`,
      );
    } finally {
      await opened.page.close();
    }
  });

  it("when the source closes, the composer returns to its full size", { skip }, async () => {
    const opened = await openReading({ width: 1366, height: 768 });
    try {
      const readingHeight = (await opened.page.evaluate(
        `document.getElementById("text").getBoundingClientRect().height`,
      )) as number;
      assert.ok(readingHeight >= 43 && readingHeight <= 45, "the reading composer starts at one line");

      opened.setSourceVisible(false);
      await opened.emit("visibility", { sourceVisibility: "hidden" });
      await opened.page.waitForFunction(`document.body.classList.contains("estudar-reading") === false`);
      await opened.page.waitForFunction(`document.getElementById("text").getBoundingClientRect().height > 50`);
      const afterClose = (await opened.page.evaluate(`(() => {
        const field = document.getElementById("text");
        const conversation = document.getElementById("conversation");
        const hint = document.querySelector("footer .hint");
        return {
          fieldHeight: field.getBoundingClientRect().height,
          conversationDisplay: getComputedStyle(conversation).display,
          hintVisible: hint !== null && getComputedStyle(hint).display !== "none" && hint.getBoundingClientRect().height > 0,
        };
      })()`)) as { fieldHeight: number; conversationDisplay: string; hintVisible: boolean };
      assert.ok(afterClose.fieldHeight > readingHeight, "the composer returns to its full size");
      assert.notEqual(afterClose.conversationDisplay, "none", "the conversation area is shown again");
      assert.equal(afterClose.hintVisible, true, "the composer hint is back");
    } finally {
      await opened.page.close();
    }
  });
});
