/**
 * S-113 — the web source viewer obeys the harness.
 *
 * The server, the evidence database, Poppler and the client reducer are real.
 * Pi is a tiny executable that stays alive; these routes never call it.
 */
import assert from "node:assert/strict";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { request as httpRequest, type IncomingHttpHeaders } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, before, describe, it } from "node:test";

import { SqliteEvidenceStore } from "../../src/state/evidence-store.ts";
import { type RunningWebServer, startWebServer } from "../../web/server.ts";
import { writePdf } from "../fixtures/pdf/make-pdf.ts";

interface Response {
  status: number;
  headers: IncomingHttpHeaders;
  body: Buffer;
}

interface SourceElement {
  kind: "page" | "figure";
  sourceId?: string;
  page?: number;
  assetId?: string;
  src: string;
}

interface ViewState {
  sourceVisibility: "visible" | "hidden";
  sourceElements: SourceElement[];
}

interface AppModule {
  initialState(): ViewState;
  reduce(state: ViewState, event: Record<string, unknown>): ViewState;
}

const PNG = Buffer.from(
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAusB9Wl2ZQAAAABJRU5ErkJggg==",
  "base64",
);

const FAKE_PI = `#!/usr/bin/env node
// Fake Pi RPC endpoint: the viewer never prompts, but the bridge must spawn.
process.stdin.setEncoding("utf8");
process.stdin.on("data", () => {});
process.stdin.on("end", () => process.exit(0));
`;

const APP_URL = new URL("../../web/public/app.js", import.meta.url).href;

let tempDir = "";
let workspace = "";
let profileDir = "";
let fakePi = "";
let running: RunningWebServer;

const stateFile = (): string => join(profileDir, ".web-state.json");

function writeState(visibility: "visible" | "hidden", updatedAt: Date = new Date()): void {
  writeFileSync(
    stateFile(),
    JSON.stringify({
      phase: "Target",
      sourceVisibility: visibility,
      sessionId: "s113-session",
      targetId: "ponder-bragg-2theta",
      updatedAt: updatedAt.toISOString(),
    }),
    "utf8",
  );
}

function origin(): string {
  return `http://127.0.0.1:${running.port}`;
}

function get(path: string): Promise<Response> {
  return new Promise((resolve, reject) => {
    const request = httpRequest(
      new URL(path, origin()),
      { method: "GET", headers: { "X-Learning-OS-Token": running.token } },
      (response) => {
        const chunks: Buffer[] = [];
        response.on("data", (chunk: Buffer) => chunks.push(chunk));
        response.on("end", () =>
          resolve({
            status: response.statusCode ?? 0,
            headers: response.headers,
            body: Buffer.concat(chunks),
          }),
        );
      },
    );
    request.setTimeout(10_000, () => request.destroy(new Error("request timed out")));
    request.on("error", reject);
    request.end();
  });
}

const pagePath = "/api/source/manual/page/1.png";
const figurePath = "/api/figure/manual-p1-1";

before(async () => {
  tempDir = mkdtempSync(join(tmpdir(), "learnos-s113-viewer-"));
  workspace = join(tempDir, "workspace");
  profileDir = join(tempDir, "profile");
  mkdirSync(workspace, { recursive: true });
  mkdirSync(join(profileDir, "sources", "manual"), { recursive: true });
  mkdirSync(join(profileDir, "figures", "manual"), { recursive: true });

  writePdf(join(profileDir, "sources", "manual", "original.pdf"), [
    ["Primeira pagina do manual."],
    ["Segunda pagina do manual."],
  ]);
  writeFileSync(join(profileDir, "figures", "manual", "fig.png"), PNG);

  const evidence = new SqliteEvidenceStore(join(profileDir, "evidence.sqlite"));
  try {
    evidence.addSource({
      sourceId: "manual",
      hash: "sha256:manual",
      role: "primary",
      authority: 1,
      lineage: "independent",
    });
    evidence.addAsset({
      assetId: "manual-p1-1",
      figureClass: "original_source_figure",
      file: "manual/fig.png",
      sha256: "sha256:figure",
      sourceId: "manual",
      locator: "p. 1, fig. 1",
    });
  } finally {
    evidence.close();
  }

  fakePi = join(tempDir, "fake-pi.mjs");
  writeFileSync(fakePi, FAKE_PI, "utf8");
  chmodSync(fakePi, 0o755);
  running = await startWebServer({ port: 0, workspace, profileDir, piBin: fakePi });
});

after(async () => {
  await running.close();
  rmSync(tempDir, { recursive: true, force: true });
});

describe("S-113 — web source viewer", () => {
  it("page and figure routes answer 403 while hidden and 200 while visible", async () => {
    writeState("hidden");
    assert.equal((await get(pagePath)).status, 403);
    assert.equal((await get(figurePath)).status, 403);

    writeState("visible");
    const page = await get(pagePath);
    assert.equal(page.status, 200);
    assert.equal(page.headers["content-type"], "image/png");
    assert.deepEqual([...page.body.subarray(0, 4)], [0x89, 0x50, 0x4e, 0x47], "the body is a PNG");

    const figure = await get(figurePath);
    assert.equal(figure.status, 200);
    assert.equal(figure.headers["content-type"], "image/png");
    assert.deepEqual(figure.body, PNG);
  });

  it("a missing or stale state file is treated as hidden", async () => {
    writeState("visible");
    assert.equal((await get(pagePath)).status, 200);

    rmSync(stateFile(), { force: true });
    assert.equal((await get(pagePath)).status, 403, "missing state is hidden");

    writeState("visible", new Date(Date.now() - 11 * 60 * 1000));
    assert.equal((await get(pagePath)).status, 403, "a stale state is hidden");

    writeState("visible");
    assert.equal((await get(pagePath)).status, 200, "a fresh state is visible again");
  });

  it("responses carry Cache-Control no-store", async () => {
    writeState("visible");
    assert.equal((await get(pagePath)).headers["cache-control"], "no-store");
    assert.equal((await get(figurePath)).headers["cache-control"], "no-store");

    writeState("hidden");
    const refused = await get(pagePath);
    assert.equal(refused.status, 403);
    assert.equal(refused.headers["cache-control"], "no-store");
  });

  it("the render cache is deleted when the source becomes hidden", async () => {
    writeState("visible");
    assert.equal((await get(pagePath)).status, 200);

    const renderDir = join(tmpdir(), `learning-os-web-${running.token}`);
    assert.ok(existsSync(renderDir), "a render lives in os.tmpdir()/learning-os-web-<token>/");
    assert.ok(readdirSync(renderDir).some((name) => name.endsWith(".png")));

    writeState("hidden");
    assert.equal((await get(pagePath)).status, 403);
    assert.equal(existsSync(renderDir), false, "the closed source leaves no rendered page");
  });

  it("the client reducer removes every source element on a hidden visibility event", async () => {
    const app = (await import(APP_URL)) as AppModule;
    let state = app.initialState();

    state = app.reduce(state, { type: "visibility", sourceVisibility: "visible" });
    state = app.reduce(state, {
      type: "source",
      elements: [
        { kind: "page", sourceId: "manual", page: 1, src: "/api/source/manual/page/1.png" },
        { kind: "figure", assetId: "manual-p1-1", src: "/api/figure/manual-p1-1" },
      ],
    });
    assert.equal(state.sourceVisibility, "visible");
    assert.equal(state.sourceElements.length, 2);

    state = app.reduce(state, { type: "visibility", sourceVisibility: "hidden" });
    assert.equal(state.sourceVisibility, "hidden");
    assert.deepEqual(state.sourceElements, [], "every page and figure is gone");

    // A later visible event does not resurrect the removed elements by itself.
    state = app.reduce(state, { type: "visibility", sourceVisibility: "visible" });
    assert.deepEqual(state.sourceElements, []);
  });
});
