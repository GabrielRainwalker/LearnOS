/**
 * S-116 — trilha W: one day through the web UI, with the viewer obeying the
 * harness and the scanner entering the same `/scan` flow.
 *
 * The S-111, S-112, S-113, S-114 and S-115 proofs live in `tests/web`;
 * `uat:auto` runs only `tests/runtime` and `tests/uat`, so their exact
 * acceptance-test names are re-asserted here. Pi and NAPS2 are small fake
 * executables: no model, no scanner and no network are involved.
 */
import assert from "node:assert/strict";
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { request as httpRequest, type IncomingMessage } from "node:http";
import { tmpdir } from "node:os";
import { basename, join } from "node:path";
import { after, before, describe, it } from "node:test";

import { buildMap, type MapMark, type MapNode } from "../../src/core/map.ts";
import type { Target } from "../../src/core/types.ts";
import { loadCatalogSet } from "../../src/packs/catalog.ts";
import { SqliteEvidenceStore } from "../../src/state/evidence-store.ts";
import { SqliteLearnerStore } from "../../src/state/learner-store.ts";
import { ensureProfile, type ProfilePaths, profilePaths, setActiveProfile } from "../../src/state/profiles.ts";
import { layoutMap } from "../../web/map-layout.ts";
import { SCAN_TIMEOUT_MS, scanPage } from "../../web/scanner.ts";
import { type RunningWebServer, startWebServer, WEB_STATE_FILE } from "../../web/server.ts";
import { type LibraryView, loadView, openReadOnlyDatabases } from "../../web/views.ts";
import { writePdf } from "../fixtures/pdf/make-pdf.ts";

const PNG = Buffer.from(
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAusB9Wl2ZQAAAABJRU5ErkJggg==",
  "base64",
);

const SECRET = "A lei de Bragg relaciona o ângulo de difração ao espaçamento entre planos.";
const SOURCE_ID = "manual";
const ASSET_ID = "manual-p1-1";
const APP_URL = new URL("../../web/public/app.js", import.meta.url).href;

const PLAIN_PI = `#!/usr/bin/env node
// Fake Pi RPC endpoint: records every prompt and can publish a widget.
import { appendFileSync } from "node:fs";
const LOG = process.env.PI_LOG;
let buffer = "";
process.stdin.setEncoding("utf8");
process.stdin.on("data", (chunk) => {
  buffer += chunk;
  let newline = buffer.indexOf("\\n");
  while (newline !== -1) {
    const line = buffer.slice(0, newline);
    buffer = buffer.slice(newline + 1);
    if (line.trim().length > 0) handle(line);
    newline = buffer.indexOf("\\n");
  }
});
process.stdin.on("end", () => process.exit(0));

function write(record) {
  process.stdout.write(JSON.stringify(record) + "\\n");
}

function response(command) {
  return { id: command.id, type: "response", command: "prompt", success: true, data: { disposition: "started" } };
}

function handle(line) {
  const command = JSON.parse(line);
  if (command.type !== "prompt") return;
  if (LOG) appendFileSync(LOG, JSON.stringify({ message: command.message }) + "\\n");
  if (command.message === "widget") {
    write({
      type: "extension_ui_request",
      id: "ui-widget",
      method: "setWidget",
      widgetKey: "learning-os",
      widgetLines: ["NOW   Bragg", "GAP   —"],
    });
    write({
      type: "extension_ui_request",
      id: "ui-status",
      method: "setStatus",
      statusKey: "learning-os",
      statusText: "fase=explain · fonte=hidden · hint=none · slots=0/3",
    });
    write(response(command));
    return;
  }
  write(response(command));
}
`;

const DAY_PI = `#!/usr/bin/env node
// Fake Pi for the web day: /study opens the source, an answer is an attempt,
// /close hides the source. Every prompt is logged, so the test proves the
// browser reached the harness only through Pi.
import { appendFileSync, writeFileSync } from "node:fs";
const STATE = process.env.WEB_STATE;
const LOG = process.env.PI_LOG;
const ATTEMPTS = process.env.ATTEMPTS_LOG;
let buffer = "";
process.stdin.setEncoding("utf8");
process.stdin.on("data", (chunk) => {
  buffer += chunk;
  let newline = buffer.indexOf("\\n");
  while (newline !== -1) {
    const line = buffer.slice(0, newline);
    buffer = buffer.slice(newline + 1);
    if (line.trim().length > 0) handle(line);
    newline = buffer.indexOf("\\n");
  }
});
process.stdin.on("end", () => process.exit(0));

function write(record) {
  process.stdout.write(JSON.stringify(record) + "\\n");
}

function response(command) {
  return { id: command.id, type: "response", command: "prompt", success: true, data: { disposition: "started" } };
}

function state(phase, visibility) {
  writeFileSync(
    STATE,
    JSON.stringify({
      phase,
      sourceVisibility: visibility,
      sessionId: "s116-web-day",
      targetId: "ponder-bragg-2theta",
      updatedAt: new Date().toISOString(),
    }),
  );
}

function handle(line) {
  const command = JSON.parse(line);
  if (command.type !== "prompt") return;
  const message = command.message;
  if (LOG) appendFileSync(LOG, JSON.stringify({ message }) + "\\n");
  if (message === "widget") {
    write({ type: "extension_ui_request", id: "ui-widget", method: "setWidget", widgetKey: "learning-os", widgetLines: ["NOW   Bragg"] });
  }
  if (message.startsWith("/study")) state("Target", "visible");
  else if (message.startsWith("/close")) state("ClosedAttempt", "hidden");
  else if (!message.startsWith("/")) {
    if (ATTEMPTS) appendFileSync(ATTEMPTS, message + "\\n");
  }
  write(response(command));
}
`;

const FAKE_NAPS2_SCRIPT = `#!/usr/bin/env node
// Fake NAPS2.Console.exe: records argv and writes the PNG where -o points.
import { appendFileSync, mkdirSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";
const argv = process.argv.slice(2);
if (process.env.SCAN_LOG) appendFileSync(process.env.SCAN_LOG, JSON.stringify({ argv }) + "\\n");
const at = argv.indexOf("-o");
const output = at === -1 ? undefined : argv[at + 1];
if (output !== undefined) {
  mkdirSync(dirname(output), { recursive: true });
  writeFileSync(output, Buffer.from("${PNG.toString("base64")}", "base64"));
}
`;

const HANGING_NAPS2_SCRIPT = `#!/usr/bin/env node
setInterval(() => {}, 1000);
`;

interface Fixture {
  root: string;
  dataDir: string;
  paths: ProfilePaths;
  workspace: string;
  cleanup(): void;
}

interface JsonResponse {
  status: number;
  headers: Record<string, string | string[] | undefined>;
  body: Record<string, unknown>;
  text: string;
  buffer: Buffer;
}

interface AppModule {
  initialState(): Record<string, unknown>;
  reduce(state: Record<string, unknown>, event: Record<string, unknown>): Record<string, unknown>;
}

let tempDir = "";
let fakeNaps2 = "";
let hangingNaps2 = "";
let viewer: Fixture;
let viewerServer: RunningWebServer;

before(async () => {
  tempDir = mkdtempSync(join(tmpdir(), "learnos-s116-web-"));
  const scannerDir = join(tempDir, "naps 2");
  mkdirSync(scannerDir, { recursive: true });
  fakeNaps2 = join(scannerDir, "NAPS2 Console.mjs");
  writeFileSync(fakeNaps2, FAKE_NAPS2_SCRIPT, "utf8");
  chmodSync(fakeNaps2, 0o755);
  hangingNaps2 = join(scannerDir, "hanging NAPS2 Console.mjs");
  writeFileSync(hangingNaps2, HANGING_NAPS2_SCRIPT, "utf8");
  chmodSync(hangingNaps2, 0o755);

  viewer = makeFixture("viewer");
  viewerServer = await startServer(viewer, {
    pi: writePlainPi(viewer.paths.dir),
    env: withScanner(viewer.paths.dir, null),
  });
});

after(async () => {
  await viewerServer.close();
  rmSync(tempDir, { recursive: true, force: true });
});

function makeFixture(name: string): Fixture {
  const root = join(tempDir, name);
  const dataDir = join(root, "data");
  const workspace = join(root, "workspace");
  const paths = profilePaths(dataDir, "default");
  ensureProfile(paths);
  setActiveProfile(dataDir, "default");
  mkdirSync(workspace, { recursive: true });
  mkdirSync(join(paths.sourcesDir, SOURCE_ID), { recursive: true });
  mkdirSync(join(paths.figuresDir, SOURCE_ID), { recursive: true });

  writePdf(join(paths.sourcesDir, SOURCE_ID, "original.pdf"), [
    ["Primeira pagina do manual."],
    ["Segunda pagina do manual."],
  ]);
  writeFileSync(join(paths.figuresDir, SOURCE_ID, "fig.png"), PNG);

  const learner = new SqliteLearnerStore(paths.learnerDb);
  learner.close();

  const evidence = new SqliteEvidenceStore(paths.evidenceDb);
  try {
    evidence.addSource({
      sourceId: SOURCE_ID,
      hash: "sha256:manual",
      role: "primary",
      authority: 1,
      lineage: "independent",
      title: "Cristalografia",
      edition: "2ª",
      pages: 2,
    });
    evidence.addBlocks(SOURCE_ID, [
      { blockId: "b-1", locator: "p. 1", verbatim: SECRET, extractionConfidence: "high" },
    ]);
    evidence.addAsset({
      assetId: ASSET_ID,
      figureClass: "original_source_figure",
      file: `${SOURCE_ID}/fig.png`,
      sha256: "sha256:figure",
      sourceId: SOURCE_ID,
      locator: "p. 1, fig. 1",
    });
    evidence.addSynthesisDraft({
      targetId: "ponder-bragg-2theta",
      helperModel: null,
      statements: [
        {
          claimId: "claim-1",
          text: SECRET,
          evidence: [{ sourceId: SOURCE_ID, blockId: "b-1", relation: "supports" }],
        },
      ],
    });
  } finally {
    evidence.close();
  }

  return {
    root,
    dataDir,
    paths,
    workspace,
    cleanup(): void {
      rmSync(root, { recursive: true, force: true });
    },
  };
}

function writePlainPi(dir: string): string {
  const path = join(dir, "plain-pi.mjs");
  writeFileSync(path, PLAIN_PI, "utf8");
  chmodSync(path, 0o755);
  return path;
}

function writeDayPi(dir: string): string {
  const path = join(dir, "day-pi.mjs");
  writeFileSync(path, DAY_PI, "utf8");
  chmodSync(path, 0o755);
  return path;
}

function withScanner(profileDir: string, scanner: string | null): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = {
    ...process.env,
    PI_LOG: join(profileDir, "pi.log"),
    SCAN_LOG: join(profileDir, "scan.log"),
  };
  if (scanner === null) delete env["LEARNING_OS_NAPS2"];
  else env["LEARNING_OS_NAPS2"] = scanner;
  return env;
}

async function startServer(
  fixture: Fixture,
  options: { pi?: string; env?: NodeJS.ProcessEnv } = {},
): Promise<RunningWebServer> {
  return startWebServer({
    port: 0,
    workspace: fixture.workspace,
    dataDir: fixture.dataDir,
    profileDir: fixture.paths.dir,
    piBin: options.pi ?? writePlainPi(fixture.paths.dir),
    env: options.env ?? withScanner(fixture.paths.dir, null),
  });
}

function originOf(running: RunningWebServer): string {
  return `http://127.0.0.1:${running.port}`;
}

function request(
  running: RunningWebServer,
  path: string,
  options: { method?: string; body?: unknown; headers?: Record<string, string>; token?: string | null } = {},
): Promise<JsonResponse> {
  return new Promise((resolve, reject) => {
    const headers: Record<string, string> = { ...options.headers };
    const token = options.token === undefined ? running.token : options.token;
    if (token !== null) headers["X-Learning-OS-Token"] = token;
    if (options.body !== undefined) headers["Content-Type"] = "application/json";
    const outgoing = httpRequest(
      new URL(path, originOf(running)),
      { method: options.method ?? "GET", headers },
      (response: IncomingMessage) => {
        const chunks: Buffer[] = [];
        response.on("data", (chunk: Buffer) => chunks.push(chunk));
        response.on("end", () => {
          const buffer = Buffer.concat(chunks);
          const text = buffer.toString("utf8");
          const contentType = String(response.headers["content-type"] ?? "");
          const body =
            text.length > 0 && contentType.includes("application/json")
              ? (JSON.parse(text) as Record<string, unknown>)
              : {};
          resolve({ status: response.statusCode ?? 0, headers: response.headers, body, text, buffer });
        });
      },
    );
    outgoing.setTimeout(10_000, () => outgoing.destroy(new Error("request timed out")));
    outgoing.on("error", reject);
    outgoing.end(options.body === undefined ? undefined : JSON.stringify(options.body));
  });
}

function writeState(paths: ProfilePaths, visibility: "visible" | "hidden", at: Date = new Date()): void {
  writeFileSync(
    join(paths.dir, WEB_STATE_FILE),
    JSON.stringify({
      phase: visibility === "visible" ? "Target" : "ClosedAttempt",
      sourceVisibility: visibility,
      sessionId: "s116-web-day",
      targetId: "ponder-bragg-2theta",
      updatedAt: at.toISOString(),
    }),
    "utf8",
  );
}

function readLines<T>(path: string): T[] {
  if (!existsSync(path)) return [];
  return readFileSync(path, "utf8")
    .split("\n")
    .filter((line) => line.trim().length > 0)
    .map((line) => JSON.parse(line) as T);
}

function readTextLines(path: string): string[] {
  if (!existsSync(path)) return [];
  return readFileSync(path, "utf8")
    .split("\n")
    .filter((line) => line.trim().length > 0);
}

let cachedApp: Promise<AppModule> | null = null;

function loadApp(): Promise<AppModule> {
  if (cachedApp === null) cachedApp = import(APP_URL) as Promise<AppModule>;
  return cachedApp;
}

function target(targetId: string, options: { deps?: string[]; statement?: string } = {}): Target {
  return {
    targetId,
    statement: options.statement ?? `Alvo ${targetId}`,
    domainId: "test.pack",
    domainVersion: "1.0.0",
    retention: "consultar",
    requiredSlots: ["closed_production"],
    hiddenCues: [],
    publicParameters: {},
    ...(options.deps ? { deps: options.deps } : {}),
  };
}

function marks(entries: Record<string, MapMark>): Map<string, MapMark> {
  return new Map(Object.entries(entries));
}

function uniqueNodes(nodes: readonly MapNode[]): Map<string, MapNode> {
  const byId = new Map<string, MapNode>();
  const visit = (node: MapNode): void => {
    if (!byId.has(node.targetId)) byId.set(node.targetId, node);
    for (const child of node.children) visit(child);
  };
  for (const node of nodes) visit(node);
  return byId;
}

describe("S-116 — web day runtime", () => {
  it("message deltas accumulate into one tutor message", async () => {
    const app = await loadApp();
    let state = app.initialState();
    state = app.reduce(state, { type: "message_start", message: { role: "assistant", content: [] } });
    state = app.reduce(state, {
      type: "message_update",
      assistantMessageEvent: { type: "text_delta", contentIndex: 0, delta: "Olá" },
    });
    state = app.reduce(state, {
      type: "message_update",
      assistantMessageEvent: { type: "text_delta", contentIndex: 0, delta: ", tutor" },
    });
    state = app.reduce(state, {
      type: "message_end",
      message: { role: "assistant", content: [{ type: "text", text: "Olá, tutor" }] },
    });

    const messages = state.messages as { role: string; text: string; streaming: boolean }[];
    assert.equal(messages.length, 1);
    assert.equal(messages[0]?.role, "tutor");
    assert.equal(messages[0]?.text, "Olá, tutor");
    assert.equal(messages[0]?.streaming, false);
  });

  it("widget and status events replace the widget lines", async () => {
    const app = (await loadApp()) as unknown as {
      initialState(): Record<string, unknown>;
      reduce(state: Record<string, unknown>, event: Record<string, unknown>): Record<string, unknown>;
      visibleWidgetLines(state: Record<string, unknown>): string[];
    };
    let state = app.initialState();
    state = app.reduce(state, {
      type: "extension_ui_request",
      method: "setWidget",
      widgetKey: "learning-os",
      widgetLines: ["NOW   Bragg", "GAP   —"],
    });
    state = app.reduce(state, {
      type: "extension_ui_request",
      method: "setStatus",
      statusKey: "learning-os",
      statusText: "fase=explain · fonte=hidden · hint=none · slots=0/3",
    });
    state = app.reduce(state, {
      type: "extension_ui_request",
      method: "notify",
      message: "Learning_OS: alvo 'bragg' não existe.",
      notifyType: "error",
    });

    assert.deepEqual(state["widget"], ["NOW   Bragg", "GAP   —"]);
    assert.equal(state["status"], "fase=explain · fonte=hidden · hint=none · slots=0/3");
    const toasts = state["toasts"] as { type: string }[];
    assert.equal(toasts.length, 1);
    assert.equal(toasts[0]?.type, "error");

    state = app.reduce(state, {
      type: "extension_ui_request",
      method: "setWidget",
      widgetKey: "learning-os",
      widgetLines: ["NEXT  advance | answer"],
    });
    assert.deepEqual(state["widget"], ["NEXT  advance | answer"]);
    assert.deepEqual(app.visibleWidgetLines(state), [
      "fase=explain · fonte=hidden · hint=none · slots=0/3",
      "NEXT  advance | answer",
    ]);

    state = app.reduce(state, { type: "extension_ui_request", method: "setStatus", statusKey: "learning-os" });
    assert.equal(state["status"], null);
  });

  it("message text is never interpreted as HTML", async () => {
    const app = (await loadApp()) as unknown as {
      initialState(): Record<string, unknown>;
      reduce(state: Record<string, unknown>, event: Record<string, unknown>): Record<string, unknown>;
      markdownBlocks(text: string): unknown;
      renderMarkdown(container: FakeNode, text: string, document: FakeDocument): void;
    };
    const malicious = '<img src=x onerror="alert(1)"><script>alert(2)</script>';

    assert.deepEqual(app.markdownBlocks(malicious), [{ type: "paragraph", text: malicious }]);

    const doc = fakeDocument();
    app.renderMarkdown(doc.container, malicious, doc.document);
    assert.equal(doc.container.children.length, 1);
    const paragraph = doc.container.children[0];
    assert.equal(paragraph?.tag, "p");
    assert.equal(paragraph?.textContent, malicious);
    assert.deepEqual(tagsOf(doc.container), ["p"]);

    const fenced = `\`\`\`\n${malicious}\n\`\`\``;
    assert.deepEqual(app.markdownBlocks(fenced), [{ type: "code", text: malicious }]);
    const code = fakeDocument();
    app.renderMarkdown(code.container, fenced, code.document);
    assert.deepEqual(tagsOf(code.container), ["pre", "code"]);
    assert.equal(code.container.children[0]?.children[0]?.textContent, malicious);

    let state = app.reduce(app.initialState(), {
      type: "message_end",
      message: { role: "assistant", content: [{ type: "text", text: malicious }] },
    });
    state = app.reduce(state, {
      type: "extension_ui_request",
      method: "notify",
      message: malicious,
      notifyType: "info",
    });
    const messages = state["messages"] as { text: string }[];
    const toasts = state["toasts"] as { message: string }[];
    assert.equal(messages[0]?.text, malicious);
    assert.equal(toasts[0]?.message, malicious);
  });

  it("/api/widget returns the last widget lines Pi reported", async () => {
    const fixture = makeFixture("widget");
    const running = await startServer(fixture);
    try {
      const accepted = await request(running, "/api/input", { method: "POST", body: { text: "widget" } });
      assert.equal(accepted.status, 202);

      const snapshot = await request(running, "/api/widget");
      assert.equal(snapshot.status, 200);
      assert.deepEqual(snapshot.body["widget"], ["NOW   Bragg", "GAP   —"]);
      assert.equal(snapshot.body["status"], "fase=explain · fonte=hidden · hint=none · slots=0/3");
    } finally {
      await running.close();
      fixture.cleanup();
    }
  });

  it("views open the databases read-only and a write attempt throws", async () => {
    const fixture = makeFixture("views");
    try {
      writeState(fixture.paths, "visible");
      const beforeBytes = readFileSync(fixture.paths.learnerDb);

      for (const area of ["disciplines", "library", "progress", "reviews"] as const) {
        const view = loadView(fixture.paths, area) as { area: string };
        assert.equal(view.area, area);
      }
      assert.deepEqual(
        readFileSync(fixture.paths.learnerDb),
        beforeBytes,
        "reading every view changed no byte of the learner database",
      );

      const databases = openReadOnlyDatabases(fixture.paths);
      try {
        assert.ok(databases.learner, "the learner database was opened");
        assert.ok(databases.evidence, "the evidence database was opened");
        assert.throws(
          () => databases.learner?.exec("INSERT INTO settings (key, value) VALUES ('x', 'y')"),
          /readonly|read-only|read only/i,
        );
        assert.throws(
          () =>
            databases.evidence?.exec(
              "INSERT INTO sources (source_id, hash, role, authority, lineage) " +
                "VALUES ('x', 'y', 'primary', 1, 'independent')",
            ),
          /readonly|read-only|read only/i,
        );
      } finally {
        databases.close();
      }
    } finally {
      fixture.cleanup();
    }
  });

  it("the library view hides synthesis text and figures while the source is closed", () => {
    const fixture = makeFixture("library");
    try {
      writeState(fixture.paths, "visible");
      const visible = loadView(fixture.paths, "library") as LibraryView;
      assert.equal(visible.closed, false);
      const source = visible.sources.find((entry) => entry.sourceId === SOURCE_ID);
      assert.ok(source, "the imported source is listed");
      assert.equal(source.figureList?.length, 1);
      assert.equal(visible.syntheses.length, 1);
      assert.equal(visible.syntheses[0]?.statementList?.[0]?.text, SECRET);

      writeState(fixture.paths, "hidden");
      const hidden = loadView(fixture.paths, "library") as LibraryView;
      assert.equal(hidden.closed, true);
      const closedSource = hidden.sources.find((entry) => entry.sourceId === SOURCE_ID);
      assert.ok(closedSource, "the closed view still lists the source id");
      assert.equal(closedSource.title, "Cristalografia", "S-191 — the title stays visible");
      assert.equal(closedSource.edition, undefined);
      assert.equal(closedSource.pages, undefined);
      assert.equal(closedSource.figureList, undefined);
      assert.equal(closedSource.figureCount, 1, "counts stay available");
      assert.equal(closedSource.blocks, 1);
      assert.equal(hidden.syntheses[0]?.statementList, undefined);
      assert.equal(hidden.syntheses[0]?.statementCount, 1);

      const payload = JSON.stringify(hidden);
      assert.ok(!payload.includes(SECRET), "no synthesis text reaches the closed view");
      assert.ok(!payload.includes("fig.png"), "no figure reaches the closed view");
    } finally {
      fixture.cleanup();
    }
  });

  it("page and figure routes answer 403 while hidden and 200 while visible", async () => {
    const pagePath = `/api/source/${SOURCE_ID}/page/1.png`;
    const figurePath = `/api/figure/${ASSET_ID}`;
    writeState(viewer.paths, "hidden");
    assert.equal((await request(viewerServer, pagePath)).status, 403);
    assert.equal((await request(viewerServer, figurePath)).status, 403);

    writeState(viewer.paths, "visible");
    const page = await request(viewerServer, pagePath);
    assert.equal(page.status, 200);
    assert.equal(page.headers["content-type"], "image/png");
    assert.deepEqual([...page.buffer.subarray(0, 4)], [0x89, 0x50, 0x4e, 0x47], "the body is a PNG");

    const figure = await request(viewerServer, figurePath);
    assert.equal(figure.status, 200);
    assert.equal(figure.headers["content-type"], "image/png");
    assert.deepEqual(figure.buffer, PNG);
  });

  it("a missing or stale state file is treated as hidden", async () => {
    const pagePath = `/api/source/${SOURCE_ID}/page/1.png`;
    writeState(viewer.paths, "visible");
    assert.equal((await request(viewerServer, pagePath)).status, 200);

    rmSync(join(viewer.paths.dir, WEB_STATE_FILE), { force: true });
    assert.equal((await request(viewerServer, pagePath)).status, 403, "missing state is hidden");

    writeState(viewer.paths, "visible", new Date(Date.now() - 11 * 60 * 1000));
    assert.equal((await request(viewerServer, pagePath)).status, 403, "a stale state is hidden");

    writeState(viewer.paths, "visible");
    assert.equal((await request(viewerServer, pagePath)).status, 200, "a fresh state is visible again");
  });

  it("responses carry Cache-Control no-store", async () => {
    const pagePath = `/api/source/${SOURCE_ID}/page/1.png`;
    const figurePath = `/api/figure/${ASSET_ID}`;
    writeState(viewer.paths, "visible");
    assert.equal((await request(viewerServer, pagePath)).headers["cache-control"], "no-store");
    assert.equal((await request(viewerServer, figurePath)).headers["cache-control"], "no-store");

    writeState(viewer.paths, "hidden");
    const refused = await request(viewerServer, pagePath);
    assert.equal(refused.status, 403);
    assert.equal(refused.headers["cache-control"], "no-store");
  });

  it("the render cache is deleted when the source becomes hidden", async () => {
    const pagePath = `/api/source/${SOURCE_ID}/page/1.png`;
    writeState(viewer.paths, "visible");
    assert.equal((await request(viewerServer, pagePath)).status, 200);

    const renderDir = join(tmpdir(), `learning-os-web-${viewerServer.token}`);
    assert.ok(existsSync(renderDir), "a render lives in os.tmpdir()/learning-os-web-<token>/");
    assert.ok(readdirSync(renderDir).some((name) => name.endsWith(".png")));

    writeState(viewer.paths, "hidden");
    assert.equal((await request(viewerServer, pagePath)).status, 403);
    assert.equal(existsSync(renderDir), false, "the closed source leaves no rendered page");
  });

  it("the client reducer removes every source element on a hidden visibility event", async () => {
    const app = (await loadApp()) as unknown as {
      initialState(): Record<string, unknown>;
      reduce(state: Record<string, unknown>, event: Record<string, unknown>): Record<string, unknown>;
    };
    let state = app.initialState();
    state = app.reduce(state, { type: "visibility", sourceVisibility: "visible" });
    state = app.reduce(state, {
      type: "source",
      elements: [
        { kind: "page", sourceId: SOURCE_ID, page: 1, src: `/api/source/${SOURCE_ID}/page/1.png` },
        { kind: "figure", assetId: ASSET_ID, src: `/api/figure/${ASSET_ID}` },
      ],
    });
    assert.equal(state["sourceVisibility"], "visible");
    assert.equal((state["sourceElements"] as unknown[]).length, 2);

    state = app.reduce(state, { type: "visibility", sourceVisibility: "hidden" });
    assert.equal(state["sourceVisibility"], "hidden");
    assert.deepEqual(state["sourceElements"], [], "every page and figure is gone");

    state = app.reduce(state, { type: "visibility", sourceVisibility: "visible" });
    assert.deepEqual(state["sourceElements"], []);
  });

  it("a target is always placed below all its prerequisites", () => {
    const a = target("a");
    const b = target("b", { deps: ["a"] });
    const c = target("c", { deps: ["a"] });
    const d = target("d", { deps: ["b", "c"] });

    const layout = layoutMap(buildMap([a, b, c, d], marks({})));
    const byId = new Map(layout.nodes.map((node) => [node.targetId, node]));

    assert.equal(byId.size, 4, "a target that appears under two prerequisites is drawn once");
    const root = byId.get("a");
    const left = byId.get("b");
    const right = byId.get("c");
    const bottom = byId.get("d");
    assert.ok(root && left && right && bottom, "every target was placed");

    assert.ok(left.x < right.x, "order inside a layer follows course order");
    assert.equal(root.y, 0, "a target without prerequisites opens the first layer");
    assert.equal(left.y, right.y, "siblings of the same prerequisite share a layer");
    assert.ok(bottom.y > left.y && bottom.y > right.y, "the deepest prerequisite path sets the layer");
    assert.ok(bottom.y > root.y);

    const prerequisites = layout.edges.filter((edge) => edge.kind === "prerequisite");
    assert.ok(prerequisites.length >= 4, "every parent-child pair is an edge");
    for (const edge of prerequisites) {
      const from = byId.get(edge.from);
      const to = byId.get(edge.to);
      assert.ok(from && to, `edge ${edge.from} -> ${edge.to} names placed targets`);
      assert.ok(to.y > from.y, `${edge.to} sits below its prerequisite ${edge.from}`);
    }
  });

  it("the layout is deterministic for the same map", () => {
    const a = target("a");
    const b = target("b", { deps: ["a"] });
    const c = target("c", { deps: ["a"] });
    const d = target("d", { deps: ["b"] });
    const tree = buildMap([a, b, c, d], marks({ a: "met", b: "gap" }));

    assert.deepEqual(layoutMap(tree), layoutMap(tree), "the same tree gives the same coordinates");
    const again = buildMap([a, b, c, d], marks({ a: "met", b: "gap" }));
    assert.deepEqual(layoutMap(again), layoutMap(tree), "the same map built again gives the same layout");
  });

  it("nodes and marks match buildMap for the same course", () => {
    const catalog = loadCatalogSet();
    const course = catalog.courses.find((entry) => entry.courseId === "crystallography-cubic-bragg");
    assert.ok(course, "the crystallography course exists");

    const byId = new Map(catalog.targets.map((entry) => [entry.targetId, entry]));
    const selection = course.targets.flatMap((targetId) => {
      const found = byId.get(targetId);
      return found === undefined ? [] : [found];
    });
    const tree = buildMap(selection, marks({ "ponder-bragg-2theta": "met", "aluminium-bragg-200": "gap" }));
    const layout = layoutMap(tree);
    const expected = uniqueNodes(tree);

    assert.equal(layout.nodes.length, expected.size, "one drawn node per target of the course");
    for (const node of layout.nodes) {
      const source = expected.get(node.targetId);
      assert.ok(source, `${node.targetId} comes from buildMap`);
      assert.equal(node.mark, source.mark, `${node.targetId} keeps the mark buildMap gave it`);
    }
    assert.deepEqual(
      layout.nodes.map((node) => node.targetId).sort(),
      [...expected.keys()].sort(),
      "the drawing has exactly the buildMap targets",
    );
    assert.ok(
      layout.edges.some(
        (edge) => edge.kind === "prerequisite" && edge.from === "ponder-bragg-2theta" && edge.to === "nickel-bragg-220",
      ),
      "the prerequisite edge of the course is drawn",
    );
    assert.ok(
      layout.edges.some(
        (edge) => edge.kind === "application" && edge.from === "nickel-bragg-220" && edge.to === "ponder-bragg-2theta",
      ),
      "the application relation of the course is drawn",
    );
  });

  it("with LEARNING_OS_NAPS2 unset the route is absent", async () => {
    const fixture = makeFixture("scan-unset");
    const running = await startServer(fixture, { env: withScanner(fixture.paths.dir, null) });
    try {
      assert.equal((await request(running, "/api/scan", { method: "POST" })).status, 404);
      assert.equal((await request(running, "/api/scan")).status, 404);
      assert.equal(existsSync(join(fixture.paths.dir, "scan.log")), false, "the scanner must not run");
    } finally {
      await running.close();
      fixture.cleanup();
    }
  });

  it("a scan outside a closed attempt is refused without running the scanner", async () => {
    const fixture = makeFixture("scan-open");
    writeState(fixture.paths, "visible");
    const running = await startServer(fixture, { env: withScanner(fixture.paths.dir, fakeNaps2) });
    try {
      const refused = await request(running, "/api/scan", { method: "POST" });
      assert.equal(refused.status, 409);
      assert.equal(existsSync(join(fixture.paths.dir, "scan.log")), false, "the scanner must not run");
      assert.deepEqual(readLines(join(fixture.paths.dir, "pi.log")), []);
    } finally {
      await running.close();
      fixture.cleanup();
    }
  });

  it("a scan sends /scan with the produced file to Pi", async () => {
    const fixture = makeFixture("scan-closed");
    writeState(fixture.paths, "hidden");
    const running = await startServer(fixture, { env: withScanner(fixture.paths.dir, fakeNaps2) });
    try {
      const accepted = await request(running, "/api/scan", { method: "POST" });
      assert.equal(accepted.status, 202);
      assert.equal(accepted.body["ok"], true);

      const invocations = readLines<{ argv: string[] }>(join(fixture.paths.dir, "scan.log"));
      assert.equal(invocations.length, 1);
      const produced = invocations[0]?.argv[1];
      if (typeof produced !== "string") assert.fail("the fake scanner did not receive an output path");
      assert.match(basename(produced), /^scan-\d+\.png$/);
      assert.ok(existsSync(produced), "NAPS2 wrote the page");

      const prompts = readLines<{ message: string }>(join(fixture.paths.dir, "pi.log"));
      assert.equal(prompts.length, 1);
      assert.equal(prompts[0]?.message, `/scan ${produced}`);
    } finally {
      await running.close();
      fixture.cleanup();
    }
  });

  it("the scanner is run with an argument array and a timeout, never through a shell", async () => {
    const dir = mkdtempSync(join(tmpdir(), "learnos-s116-args-"));
    const log = join(dir, "scan.log");
    const env: NodeJS.ProcessEnv = { ...process.env, LEARNING_OS_NAPS2: fakeNaps2, SCAN_LOG: log };
    try {
      const scanned = await scanPage(join(dir, "out"), { env, now: () => 1_234 });
      assert.ok(scanned.ok);
      assert.equal(scanned.file, join(dir, "out", "scan-1234.png"));
      assert.ok(existsSync(scanned.file));

      const invocations = readLines<{ argv: string[] }>(log);
      assert.deepEqual(
        invocations.map((entry) => entry.argv),
        [["-o", join(dir, "out", "scan-1234.png"), "--force"]],
      );

      assert.equal(SCAN_TIMEOUT_MS, 120_000);
      const timedOut = await scanPage(join(dir, "timeout"), {
        env: { ...env, LEARNING_OS_NAPS2: hangingNaps2 },
        timeoutMs: 200,
      });
      assert.equal(timedOut.ok, false);
      if (!timedOut.ok) assert.match(timedOut.error, /scanner/);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("web day: open with token, /study via input, viewer visible, /close hides it and returns 403, attempt recorded through Pi", async () => {
    const fixture = makeFixture("day");
    const stateFile = join(fixture.paths.dir, WEB_STATE_FILE);
    const attemptsFile = join(fixture.paths.dir, "attempts.log");
    const env: NodeJS.ProcessEnv = {
      ...withScanner(fixture.paths.dir, null),
      WEB_STATE: stateFile,
      ATTEMPTS_LOG: attemptsFile,
    };
    const running = await startServer(fixture, { pi: writeDayPi(fixture.paths.dir), env });
    try {
      // 1. Open with the token: without it the page is unreachable.
      assert.equal((await request(running, "/", { token: null })).status, 401);
      assert.equal((await request(running, "/")).status, 200);

      // 2. /study goes through Pi and opens the source.
      const studied = await request(running, "/api/input", {
        method: "POST",
        body: { text: "/study ponder-bragg-2theta" },
      });
      assert.equal(studied.status, 202);
      const opened = JSON.parse(readFileSync(stateFile, "utf8")) as Record<string, unknown>;
      assert.equal(opened["sourceVisibility"], "visible");

      // 3. The viewer serves the open source.
      const page = await request(running, `/api/source/${SOURCE_ID}/page/1.png`);
      assert.equal(page.status, 200);
      assert.equal(page.headers["content-type"], "image/png");

      // 4. The answer is an attempt because Pi received it; the web wrote nothing.
      const answer = "2θ = 2 arcsen(λ / 2d)";
      const attempted = await request(running, "/api/input", { method: "POST", body: { text: answer } });
      assert.equal(attempted.status, 202);
      assert.deepEqual(readTextLines(attemptsFile), [answer]);

      // 5. /close hides the source; the next viewer request is refused.
      const closed = await request(running, "/api/input", { method: "POST", body: { text: "/close" } });
      assert.equal(closed.status, 202);
      assert.equal((await request(running, `/api/source/${SOURCE_ID}/page/1.png`)).status, 403);
      assert.equal((await request(running, `/api/figure/${ASSET_ID}`)).status, 403);

      // The whole day reached the harness through Pi, in order.
      assert.deepEqual(
        readLines<{ message: string }>(join(fixture.paths.dir, "pi.log")).map((entry) => entry.message),
        ["/study ponder-bragg-2theta", answer, "/close"],
      );
    } finally {
      await running.close();
      fixture.cleanup();
    }
  });
});

interface FakeNode {
  tag: string;
  textContent: string;
  children: FakeNode[];
  appendChild(child: FakeNode): void;
  replaceChildren(...children: FakeNode[]): void;
}

interface FakeDocument {
  createElement(tag: string): FakeNode;
}

function fakeNode(tag: string): FakeNode {
  return {
    tag,
    textContent: "",
    children: [],
    appendChild(child: FakeNode): void {
      this.children.push(child);
    },
    replaceChildren(...children: FakeNode[]): void {
      this.children = children;
    },
  };
}

function fakeDocument(): { document: FakeDocument; container: FakeNode } {
  return {
    document: {
      createElement(tag: string): FakeNode {
        return fakeNode(tag);
      },
    },
    container: fakeNode("#fragment"),
  };
}

function tagsOf(node: FakeNode): string[] {
  return node.children.flatMap((child) => [child.tag, ...tagsOf(child)]);
}
