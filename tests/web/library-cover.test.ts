/**
 * S-242 — bookshelf covers: page 1 of the PDF by default, a simple cover on
 * failure or by choice.
 *
 * The cover route, the fixture profile, Poppler and the DOM shim are real.
 * Pi is a tiny executable that stays alive; neither the route nor the shelf
 * calls it.
 */
import assert from "node:assert/strict";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { request as httpRequest, type IncomingHttpHeaders } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, before, describe, it } from "node:test";

import type { Attempt, ExerciseState, Target } from "../../src/core/types.ts";
import { SqliteEvidenceStore } from "../../src/state/evidence-store.ts";
import { SqliteLearnerStore } from "../../src/state/learner-store.ts";
import { type RunningWebServer, startWebServer, WEB_ROUTES, WEB_STATE_FILE } from "../../web/server.ts";
import { type MaterialSourceLine, type MaterialsView, materialChapterTitle } from "../../web/views/biblioteca.ts";
import { writePdf } from "../fixtures/pdf/make-pdf.ts";
import { createDom, installDom, type ShimElement } from "./dom-shim.ts";

interface Response {
  status: number;
  headers: IncomingHttpHeaders;
  body: Buffer;
}

interface LibraryModule {
  renderLibrary(view: unknown, body: ShimElement, onCommand: (command: string) => void, options?: unknown): void;
  materialCoverColor(sourceId: string): string;
  COVER_PALETTE: string[];
}

const LIBRARY_URL = new URL("../../web/public/areas/biblioteca.js", import.meta.url).href;
const PAGE_HREF = "http://127.0.0.1:9/?t=s242-cover";

const FAKE_PI = `#!/usr/bin/env node
// Fake Pi RPC endpoint: the cover tests never prompt, but the bridge spawns.
process.stdin.setEncoding("utf8");
process.stdin.on("data", () => {});
process.stdin.on("end", () => process.exit(0));
`;

let tempDir = "";
let workspace = "";
let profileDir = "";
let fakePi = "";
let running: RunningWebServer;
let cachedLibrary: Promise<LibraryModule> | null = null;

function loadLibrary(): Promise<LibraryModule> {
  cachedLibrary = cachedLibrary ?? (import(LIBRARY_URL) as Promise<LibraryModule>);
  return cachedLibrary;
}

function setupDom(hash = "#/biblioteca"): ReturnType<typeof createDom> {
  const dom = createDom({ href: PAGE_HREF, hash });
  installDom(dom);
  return dom;
}

function allNodes(node: ShimElement): ShimElement[] {
  return [node, ...node.children.flatMap(allNodes)];
}

function nodesWithClass(root: ShimElement, className: string): ShimElement[] {
  return allNodes(root).filter((node) => node.classList.contains(className));
}

function buttonByText(root: ShimElement, text: string): ShimElement | undefined {
  return allNodes(root).find((node) => node.tag.toLowerCase() === "button" && node.textContent === text);
}

function chapter(ord: number, title: string) {
  return {
    ord,
    number: ord,
    title,
    startPage: ord * 10 + 1,
    endPage: (ord + 1) * 10,
    itemCount: 2,
    targetCount: 1,
    targetId: `livro-a-cap${ord}-reconhecer`,
    met: 0,
    matter: false,
  };
}

function materialSource(overrides: Partial<MaterialSourceLine> = {}): MaterialSourceLine {
  return {
    sourceId: "livro-a",
    title: "Estruturas de dados",
    author: "Ana Souza",
    kind: "book",
    pages: 60,
    chapterCount: 1,
    itemCount: 2,
    progress: { met: 0, total: 1 },
    lastStudiedAt: null,
    cover: { kind: "page", page: 1, url: "/api/source/livro-a/cover.png" },
    discipline: "Ciência de dados",
    chapters: [chapter(1, "1. Introdução")],
    reviewItems: [],
    figureList: [],
    actions: [],
    ...overrides,
  };
}

function materialsView(sources: MaterialSourceLine[] = [materialSource()]): MaterialsView {
  return {
    area: "materials",
    closed: false,
    disciplines: ["Ciência de dados"],
    sources,
    gaps: [],
    videoCount: 0,
    syntheses: [],
    actions: [],
  };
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

function writeState(
  visibility: "visible" | "hidden",
  options: { sessionId?: string | null; targetId?: string | null; updatedAt?: Date } = {},
): void {
  const sessionId = options.sessionId === undefined ? "cover-session" : options.sessionId;
  const targetId = options.targetId === undefined ? "manual-target" : options.targetId;
  writeFileSync(
    join(profileDir, WEB_STATE_FILE),
    JSON.stringify({
      phase: visibility === "hidden" ? "ClosedAttempt" : "Target",
      sourceVisibility: visibility,
      sessionId,
      targetId,
      updatedAt: (options.updatedAt ?? new Date()).toISOString(),
    }),
    "utf8",
  );
}

function statePath(): string {
  return join(profileDir, WEB_STATE_FILE);
}

before(async () => {
  tempDir = mkdtempSync(join(tmpdir(), "learnos-s242-cover-"));
  workspace = join(tempDir, "workspace");
  profileDir = join(tempDir, "profile");
  mkdirSync(workspace, { recursive: true });
  for (const sourceId of ["manual", "other"]) {
    mkdirSync(join(profileDir, "sources", sourceId), { recursive: true });
    writePdf(join(profileDir, "sources", sourceId, "original.pdf"), [
      ["Primeira pagina do manual."],
      ["Segunda pagina do manual."],
    ]);
  }

  const evidence = new SqliteEvidenceStore(join(profileDir, "evidence.sqlite"));
  try {
    evidence.addSource({
      sourceId: "manual",
      hash: "sha256:manual",
      role: "primary",
      authority: 1,
      lineage: "independent",
      title: "Manual de Cristalografia",
      pages: 2,
    });
    evidence.addSource({
      sourceId: "other",
      hash: "sha256:other",
      role: "primary",
      authority: 1,
      lineage: "independent",
      title: "Outro livro",
      pages: 2,
    });
  } finally {
    evidence.close();
  }

  const target: Target = {
    targetId: "manual-target",
    statement: "Reconhecer os conceitos do manual.",
    domainId: "reading.generic",
    domainVersion: "1",
    retention: "fluente",
    requiredSlots: ["closed_production"],
    hiddenCues: [],
    publicParameters: { sourceId: "manual", chapterOrd: 1 },
    sourceIds: ["manual"],
  };
  const attempt: Attempt = {
    attemptId: "cover-attempt-1",
    targetId: target.targetId,
    sessionId: "cover-session",
    phase: "ClosedAttempt",
    itemId: "manual-cap1-1",
    production: "resposta",
    values: {},
    sourceVisibility: "hidden",
    hintLevel: "none",
    createdAt: "2026-12-14T12:00:00.000Z",
  };
  const state: ExerciseState = {
    sessionId: "cover-session",
    target,
    phase: "ClosedAttempt",
    sourceVisibility: "hidden",
    hintLevel: "none",
    currentItem: {
      itemId: "manual-cap1-1",
      publicParameters: target.publicParameters,
      kind: "original",
    },
    attempts: [attempt],
    slots: [],
    violations: [],
    lastDiagnosis: null,
    schedule: null,
    itemTainted: false,
    retrievalSessionId: null,
    rejectionStreak: 0,
    mode: "study",
  };
  const learner = new SqliteLearnerStore(join(profileDir, "learner.sqlite"));
  try {
    learner.save(state);
  } finally {
    learner.close();
  }

  fakePi = join(tempDir, "fake-pi.mjs");
  writeFileSync(fakePi, FAKE_PI, "utf8");
  chmodSync(fakePi, 0o755);
  running = await startWebServer({
    port: 0,
    workspace,
    dataDir: tempDir,
    profileDir,
    piBin: fakePi,
  });
});

after(async () => {
  await running.close();
  rmSync(tempDir, { recursive: true, force: true });
});

describe("S-242 — bookshelf covers", () => {
  it("the cover route serves page 1 when there is no session", async () => {
    const route = WEB_ROUTES.find((candidate) => candidate.pattern === "/api/source/:sourceId/cover.png");
    assert.deepEqual(
      route,
      { method: "GET", pattern: "/api/source/:sourceId/cover.png", access: "read", closure: "cover" },
      "the cover route has its own classified closure",
    );

    rmSync(statePath(), { force: true });
    const response = await get("/api/source/manual/cover.png");
    assert.equal(response.status, 200, "a profile without a session still gets the cover");
    assert.equal(response.headers["content-type"], "image/png");
    assert.deepEqual([...response.body.subarray(0, 4)], [0x89, 0x50, 0x4e, 0x47], "the body is a PNG");
    const width = response.body.readUInt32BE(16);
    assert.ok(width > 0 && width <= 360, `the cover is at most 360 px wide (got ${width})`);
    assert.ok(existsSync(join(profileDir, "covers")), "the render is cached under the learner data directory");
    assert.ok(
      readdirSync(join(profileDir, "covers")).some((name) => name.endsWith(".png")),
      "a cached PNG exists",
    );

    writeState("hidden", { sessionId: null, targetId: null });
    assert.equal(
      (await get("/api/source/manual/cover.png")).status,
      200,
      "a hidden state with no session still serves",
    );
  });

  it("the cover route refuses only the material whose source is hidden right now", async () => {
    writeState("hidden");
    assert.equal((await get("/api/source/manual/cover.png")).status, 404, "the bound material is refused while hidden");
    const other = await get("/api/source/other/cover.png");
    assert.equal(other.status, 200, "the other material keeps its cover");
    assert.deepEqual([...other.body.subarray(0, 4)], [0x89, 0x50, 0x4e, 0x47]);

    writeState("visible");
    assert.equal((await get("/api/source/manual/cover.png")).status, 200, "visible again serves the page");

    writeState("hidden", { updatedAt: new Date(Date.now() - 11 * 60 * 1000) });
    assert.equal((await get("/api/source/manual/cover.png")).status, 200, "a stale state does not count as hidden");

    writeState("hidden", { sessionId: null });
    assert.equal((await get("/api/source/manual/cover.png")).status, 200, "no session means no bound material");

    rmSync(statePath(), { force: true });
  });

  it("a cover image that fails to load becomes the simple cover with an explanation", async () => {
    const dom = setupDom();
    const library = await loadLibrary();
    const body = dom.document.createElement("div");
    library.renderLibrary(materialsView(), body, () => {});

    const card = nodesWithClass(body, "library-card")[0];
    assert.ok(card, "the shelf drew a card");
    const image = allNodes(card).find((node) => node.tag.toLowerCase() === "img");
    assert.ok(image, "the page cover is an img");
    assert.equal(image.src, "/api/source/livro-a/cover.png?t=s242-cover");

    image.dispatchEvent({ type: "error" });

    assert.equal(allNodes(card).filter((node) => node.tag.toLowerCase() === "img").length, 0, "the img is gone");
    const simple = nodesWithClass(card, "library-card-cover-simple")[0];
    assert.ok(simple, "the simple cover replaces it");
    assert.match(simple.textContent, /Estruturas de dados/);
    assert.match(
      card.textContent,
      /Não consegui ler a página 1, então usei a capa simples\./,
      "the card explains the fallback",
    );
  });

  it("the simple cover has the title and a stable colour per material", async () => {
    const dom = setupDom();
    const library = await loadLibrary();
    const source = materialSource({
      cover: { kind: "simple", page: 1, url: "/api/source/livro-a/cover.png" },
    });
    const first = dom.document.createElement("div");
    library.renderLibrary(materialsView([source]), first, () => {});
    const second = dom.document.createElement("div");
    library.renderLibrary(materialsView([source]), second, () => {});

    const cover = nodesWithClass(first, "library-card-cover-simple")[0];
    const again = nodesWithClass(second, "library-card-cover-simple")[0];
    assert.ok(cover, "the simple cover is the typographic canvas cover");
    assert.ok(again, "the second render has one too");
    assert.match(cover.textContent, /Estruturas de dados/, "the title is on the cover");
    assert.match(cover.textContent, /Ana Souza/, "the author line appears when the material has one");
    assert.ok(
      library.COVER_PALETTE.includes(String(cover.style.backgroundColor)),
      `the colour comes from the six-colour palette (got ${String(cover.style.backgroundColor)})`,
    );
    assert.equal(cover.style.backgroundColor, again.style.backgroundColor, "the colour is stable per source id");
    assert.equal(
      cover.style.backgroundColor,
      library.materialCoverColor("livro-a"),
      "the DOM uses the stable hash of the source id",
    );
    assert.equal(library.COVER_PALETTE.length, 6, "the palette has six colours");
    assert.ok(new Set(library.COVER_PALETTE).size === 6, "the six colours are distinct");
  });

  it("the cover menu marks the current choice and sends the library cover command", async () => {
    const dom = setupDom();
    const library = await loadLibrary();
    const commands: string[] = [];
    const body = dom.document.createElement("div");
    library.renderLibrary(materialsView(), body, (command) => commands.push(command));

    const toggle = allNodes(body).find((node) => node.getAttribute("aria-label") === "Menu da fonte");
    assert.ok(toggle, "the card has its one ⋯ button");
    toggle.dispatchEvent({ type: "click" });
    assert.match(body.textContent, /Capa/);

    const pageOne = buttonByText(body, "Capa: página 1 do PDF");
    const simpleButton = buttonByText(body, "Capa simples");
    const otherButton = buttonByText(body, "Escolher outra capa…");
    assert.ok(pageOne && simpleButton && otherButton, "the three entries are offered");
    assert.equal(pageOne.getAttribute("aria-pressed"), "true", "page 1 is marked as selected");
    assert.equal(simpleButton.getAttribute("aria-pressed"), "false");
    assert.equal(pageOne.getAttribute("data-command"), "library cover");

    pageOne.dispatchEvent({ type: "click" });
    simpleButton.dispatchEvent({ type: "click" });
    (dom.window as unknown as { prompt: () => string }).prompt = () => "3";
    otherButton.dispatchEvent({ type: "click" });
    assert.deepEqual(commands, [
      "/library cover livro-a page 1",
      "/library cover livro-a simple",
      "/library cover livro-a page 3",
    ]);

    const simpleBody = dom.document.createElement("div");
    library.renderLibrary(
      materialsView([
        materialSource({
          cover: { kind: "simple", page: 1, url: "/api/source/livro-a/cover.png" },
        }),
      ]),
      simpleBody,
      () => {},
    );
    const simpleToggle = allNodes(simpleBody).find((node) => node.getAttribute("aria-label") === "Menu da fonte");
    assert.ok(simpleToggle);
    simpleToggle.dispatchEvent({ type: "click" });
    assert.equal(buttonByText(simpleBody, "Capa simples")?.getAttribute("aria-pressed"), "true");
    assert.equal(buttonByText(simpleBody, "Capa: página 1 do PDF")?.getAttribute("aria-pressed"), "false");
  });

  it("an all-caps title keeps only known short acronyms in caps", () => {
    assert.equal(materialChapterTitle("2 NEWTON'S LAWS"), "2 Newton's laws");
    assert.equal(materialChapterTitle("4 RIGID BODY MOTION"), "4 Rigid body motion");
    assert.equal(
      materialChapterTitle("6 ANGULAR MOMENTUM AND FIXED AXIS ROTATION"),
      "6 Angular momentum and fixed axis rotation",
    );
    assert.equal(materialChapterTitle("3 SI UNITS AND DNA"), "3 SI units and DNA");
    assert.equal(materialChapterTitle("7 PDF AND HTML"), "7 PDF and HTML");
    assert.equal(materialChapterTitle("1. Introdução"), "1. Introdução");
    assert.equal(materialChapterTitle("2 Newton's laws"), "2 Newton's laws", "mixed-case titles keep their case");
  });
});
