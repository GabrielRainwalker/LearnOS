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
import { POLISH_ROUTES, SCREEN_MARKERS } from "../web/fixtures/polish/routes.ts";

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
export async function openScreen(hash: string, viewport: ScreenViewport): Promise<OpenedScreen> {
  const markers = SCREEN_MARKERS[hash];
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

  await page.route("**/favicon.ico", async (route) => {
    await route.fulfill({ status: 204, body: "" });
  });
  await page.route("**/api/**", async (route) => {
    const request = route.request();
    const url = new URL(request.url());
    if (request.method() !== "GET" || url.pathname === "/api/events") {
      await route.continue();
      return;
    }
    // Reads the fixtures do not cover answer explicitly, so the browser never
    // logs a failed resource as a console error.
    if (
      url.pathname === "/api/scan" ||
      url.pathname === "/api/view/study.current" ||
      url.pathname === "/api/view/exam.current"
    ) {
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
  return { page, errors };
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
