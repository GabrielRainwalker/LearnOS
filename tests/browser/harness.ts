/**
 * S-274 — a real browser harness: the real web server, a fake Pi, the polish
 * fixtures through `page.route`, and Chromium via the Playwright library.
 */
import { chmodSync, existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { type Browser, chromium, type Page } from "playwright";

import { ensureProfile, profilePaths } from "../../src/state/profiles.ts";
import { type RunningWebServer, startWebServer } from "../../web/server.ts";
import {
  POLISH_ROUTES,
  SCREEN_MARKERS,
  SOURCE_ID,
  STUDY_CURRENT_BOUND,
  STUDY_CURRENT_NO_BLOCK,
} from "../web/fixtures/polish/routes.ts";

export { SOURCE_ID };

const REPO_ROOT = fileURLToPath(new URL("../../", import.meta.url));
export const BROWSER_SHOTS_DIR = join(REPO_ROOT, "browser-shots");
const LONG_IDLE_EXIT_MS = "600000";
const TINY_PNG = Buffer.from(
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=",
  "base64",
);

const FAKE_PI = `#!/usr/bin/env node
import { appendFileSync } from "node:fs";
const marker = process.env["LEARNING_OS_TEST_PI_PID_FILE"];
if (typeof marker === "string" && marker.length > 0) appendFileSync(marker, process.pid + "\\n");
process.stdin.setEncoding("utf8");
process.stdin.on("data", () => {});
process.stdin.on("end", () => process.exit(0));
`;

export interface ScreenViewport {
  width: number;
  height: number;
}

export interface OpenedScreen {
  page: Page;
  errors: string[];
}

export interface OpenScreenOptions {
  /** Overrides `/api/view/study.current` for this page. */
  studyCurrent?: unknown;
  /** Extra marker text to wait for on routes without a `SCREEN_MARKERS` entry. */
  markers?: string[];
  /** Waits until the reader shows at least one loaded page image. */
  waitForReader?: boolean;
}

export type StudyCurrentVariant = "bound" | "no-block";

const VISIBILITY_INIT_SCRIPT = `(() => {
  const NativeEventSource = window.EventSource;
  if (typeof NativeEventSource !== "function") return;
  class HarnessEventSource extends NativeEventSource {
    constructor(url, options) {
      super(url, options);
      setTimeout(() => {
        try {
          this.dispatchEvent(new MessageEvent("visibility", {
            data: JSON.stringify({ sourceVisibility: "visible" }),
          }));
        } catch {
          // The page is closing.
        }
      }, 0);
    }
  }
  window.EventSource = HarnessEventSource;
})();`;

function pageImage(page: number): string {
  return `<svg xmlns="http://www.w3.org/2000/svg" width="240" height="320" viewBox="0 0 240 320"><rect width="240" height="320" fill="#fffdf8"/><rect x="1" y="1" width="238" height="318" fill="none" stroke="#dcd3c2"/><text x="120" y="164" font-family="sans-serif" font-size="20" text-anchor="middle" fill="#1d2024">página ${page}</text></svg>`;
}

interface HarnessState {
  browser: Browser;
  running: RunningWebServer;
  root: string;
  exits: number[];
}

let statePromise: Promise<HarnessState> | null = null;

/** True when Playwright's Chromium binary exists on this machine. */
export function chromiumInstalled(): boolean {
  try {
    return existsSync(chromium.executablePath());
  } catch {
    return false;
  }
}

/**
 * Reason to skip under plain `npm test`; `null` when Chromium is present.
 * `LEARNING_OS_BROWSER_TESTS=1` never skips: a missing browser fails instead.
 */
export function browserSkipReason(): string | null {
  if (chromiumInstalled()) return null;
  if (process.env.LEARNING_OS_BROWSER_TESTS === "1") return null;
  const path = (() => {
    try {
      return chromium.executablePath();
    } catch {
      return "the Playwright cache";
    }
  })();
  return `Playwright Chromium is not installed at ${path}; run \`npx playwright install --with-deps chromium\``;
}

function chromiumPathOrNull(): string | null {
  try {
    return chromium.executablePath();
  } catch {
    return null;
  }
}

async function startState(): Promise<HarnessState> {
  const executable = chromiumPathOrNull();
  if (executable === null || !existsSync(executable)) {
    throw new Error(
      `Chromium is not installed${executable === null ? "" : ` at ${executable}`}; run \`npx playwright install --with-deps chromium\``,
    );
  }
  const root = mkdtempSync(join(tmpdir(), "learnos-s274-browser-"));
  const dataDir = join(root, "data");
  const workspace = join(root, "workspace");
  const pidFile = join(root, "pi.pid");
  mkdirSync(workspace, { recursive: true });
  const paths = profilePaths(dataDir, "default");
  ensureProfile(paths);
  const fakePi = join(root, "fake-pi.mjs");
  writeFileSync(fakePi, FAKE_PI, "utf8");
  chmodSync(fakePi, 0o755);

  const exits: number[] = [];
  let running: RunningWebServer | null = null;
  let browser: Browser | null = null;
  try {
    running = await startWebServer({
      port: 0,
      workspace,
      dataDir,
      profileDir: paths.dir,
      piBin: fakePi,
      env: {
        ...process.env,
        LEARNING_OS_IDLE_EXIT_MS: LONG_IDLE_EXIT_MS,
        LEARNING_OS_TEST_PI_PID_FILE: pidFile,
      },
      exitProcess: (code) => {
        exits.push(code);
      },
    });
    browser = await chromium.launch();
    return { browser, running, root, exits };
  } catch (error) {
    if (browser !== null) await browser.close().catch(() => undefined);
    if (running !== null) await running.close().catch(() => undefined);
    rmSync(root, { recursive: true, force: true });
    throw error;
  }
}

function ensureState(): Promise<HarnessState> {
  if (statePromise === null) statePromise = startState();
  return statePromise;
}

function screenName(hash: string): string {
  const cleaned = hash
    .replace(/^#\/?/u, "")
    .replace(/[^a-z0-9]+/giu, "-")
    .replace(/^-+|-+$/gu, "");
  return cleaned.length > 0 ? cleaned : "root";
}

/** Opens a screen in a fresh browser context and waits for its marker text. */
export async function openScreen(
  hash: string,
  viewport: ScreenViewport,
  options: OpenScreenOptions = {},
): Promise<OpenedScreen> {
  const markers =
    options.markers ??
    SCREEN_MARKERS[hash] ??
    (hash.startsWith("#/estudar/") ? ["An Introduction to Mechanics"] : undefined);
  if (markers === undefined) throw new Error(`no SCREEN_MARKERS entry for ${hash}`);
  const state = await ensureState();
  const context = await state.browser.newContext({
    viewport: { width: viewport.width, height: viewport.height },
  });
  const page = await context.newPage();
  const errors: string[] = [];
  page.on("pageerror", (error) => {
    errors.push(`page error: ${error.message}`);
  });
  page.on("console", (message) => {
    if (message.type() === "error") errors.push(`console error: ${message.text()}`);
  });
  page.on("close", () => {
    void context.close().catch(() => undefined);
  });
  await page.addInitScript(VISIBILITY_INIT_SCRIPT);

  await page.route("**/favicon.ico", async (route) => {
    await route.fulfill({ status: 204, body: "" });
  });
  await page.route("**/api/**", async (route) => {
    const request = route.request();
    const url = new URL(request.url());
    if (url.pathname === "/api/events") {
      await route.continue();
      return;
    }
    if (request.method() === "POST" && url.pathname === "/api/session/new") {
      await route.fulfill({
        status: 200,
        contentType: "application/json; charset=utf-8",
        body: JSON.stringify({ ok: true, cancelled: false, newSession: false }),
      });
      return;
    }
    if (request.method() === "POST" && url.pathname === "/api/input") {
      await route.fulfill({
        status: 202,
        contentType: "application/json; charset=utf-8",
        body: JSON.stringify({ ok: true, disposition: null }),
      });
      return;
    }
    if (request.method() !== "GET") {
      await route.continue();
      return;
    }
    if (url.pathname === "/api/view/study.current" && options.studyCurrent !== undefined) {
      await route.fulfill({
        status: 200,
        contentType: "application/json; charset=utf-8",
        body: JSON.stringify(options.studyCurrent),
      });
      return;
    }
    // Reads the fixtures do not cover answer explicitly, so the browser never
    // logs a failed resource as a console error.
    if (url.pathname === "/api/scan" || url.pathname === "/api/view/exam.current") {
      await route.fulfill({ status: 200, contentType: "application/json; charset=utf-8", body: "{}" });
      return;
    }
    const fixture = POLISH_ROUTES[url.pathname];
    if (fixture !== undefined) {
      await route.fulfill({
        status: 200,
        contentType: "application/json; charset=utf-8",
        body: JSON.stringify(fixture),
      });
      return;
    }
    const pageMatch = /^\/api\/source\/[^/]+\/page\/(\d+)\.png$/u.exec(url.pathname);
    if (pageMatch !== null && pageMatch[1] !== undefined) {
      await route.fulfill({
        status: 200,
        contentType: "image/svg+xml",
        body: pageImage(Number(pageMatch[1])),
      });
      return;
    }
    if (url.pathname.startsWith("/api/source/") && url.pathname.endsWith(".png")) {
      await route.fulfill({ status: 200, contentType: "image/png", body: TINY_PNG });
      return;
    }
    await route.fulfill({ status: 200, contentType: "application/json; charset=utf-8", body: "{}" });
  });

  await page.goto(`${state.running.url}${hash}`, { waitUntil: "load" });
  const markersJson = JSON.stringify(markers);
  await page.waitForFunction(
    `(() => {
      const body = document.body;
      if (!body) return false;
      const values = Array.from(body.querySelectorAll("input, textarea, select"))
        .map((node) => node.value || "")
        .join("\\n");
      const text = (body.innerText || "") + "\\n" + values;
      return (${markersJson}).every((marker) => text.includes(marker));
    })()`,
    undefined,
    { timeout: 15_000 },
  );
  await page.waitForFunction(
    `(() => {
      const links = Array.from(document.querySelectorAll('link[rel="stylesheet"]'));
      const areaLink = document.querySelector('link[data-area]');
      return links.length > 0 && links.every((link) => link.sheet !== null) && areaLink !== null && areaLink.sheet !== null;
    })()`,
    undefined,
    { timeout: 15_000 },
  );
  if (options.waitForReader === true) {
    await page.waitForFunction(
      `(() => {
        const host = document.getElementById("study-pages");
        if (!host || host.hidden || getComputedStyle(host).display === "none") return false;
        const images = Array.from(host.querySelectorAll(".study-source-pages img"));
        return images.length > 0 && images.every((image) => image.complete && image.naturalWidth > 0);
      })()`,
      undefined,
      { timeout: 15_000 },
    );
  }
  return { page, errors };
}

/**
 * Opens Estudar on one material with the S-275 study fixture. `no-block` is
 * the variant Gabriel hit on 2026-12-29, where `study.current.block` is null.
 */
export async function openEstudarMaterial(
  viewport: ScreenViewport,
  variant: StudyCurrentVariant = "bound",
): Promise<OpenedScreen> {
  return openScreen(`#/estudar/${SOURCE_ID}`, viewport, {
    markers: ["An Introduction to Mechanics"],
    studyCurrent: variant === "no-block" ? STUDY_CURRENT_NO_BLOCK : STUDY_CURRENT_BOUND,
    waitForReader: true,
  });
}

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

/** Writes `browser-shots/<width>-<name>.png` and returns its path. */
export async function shot(page: Page, name: string): Promise<string> {
  const viewport = page.viewportSize();
  if (viewport === null) throw new Error("the page has no viewport to name the screenshot");
  const safeName = name.replace(/[^a-z0-9._-]+/giu, "-").replace(/^-+|-+$/gu, "");
  mkdirSync(BROWSER_SHOTS_DIR, { recursive: true });
  const file = join(BROWSER_SHOTS_DIR, `${viewport.width}-${safeName.length > 0 ? safeName : "screen"}.png`);
  await page.screenshot({ path: file });
  return file;
}

/** Closes Chromium, stops the server and deletes the temporary folders. */
export async function closeHarness(): Promise<void> {
  const pending = statePromise;
  statePromise = null;
  if (pending === null) return;
  let state: HarnessState;
  try {
    state = await pending;
  } catch {
    return;
  }
  try {
    await state.browser.close().catch(() => undefined);
  } finally {
    try {
      await state.running.close().catch(() => undefined);
    } finally {
      rmSync(state.root, { recursive: true, force: true });
    }
  }
}

export { screenName };
