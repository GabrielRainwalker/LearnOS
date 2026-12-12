/**
 * S-150 — the Caderno area: notes, search, a new `/note`, the scan shortcut and
 * the Markdown export.
 *
 * The notebook counts as a source (ADR-017 §7). The view and the export use the
 * same closure as the source view: hidden, stale, sessionless or during a
 * simulation they answer 423 and never list a note. The area module is a plain
 * ES module; the tests drive it with the same tiny fake document as the other
 * screen specs.
 */
import assert from "node:assert/strict";
import { chmodSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { request as httpRequest } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, it } from "node:test";

import type { ExerciseState, Target } from "../../src/core/types.ts";
import { SqliteLearnerStore } from "../../src/state/learner-store.ts";
import { appendNote } from "../../src/state/notebook.ts";
import { ensureProfile, profilePaths } from "../../src/state/profiles.ts";
import { type RunningWebServer, startWebServer, WEB_ROUTES, WEB_STATE_FILE } from "../../web/server.ts";
import { CadernoClosedError } from "../../web/views/caderno.ts";
import { loadView } from "../../web/views.ts";

interface FakeNode {
  tag: string;
  className: string;
  textContent: string;
  href: string;
  value: string;
  type: string;
  placeholder: string;
  attrs: Record<string, string>;
  children: FakeNode[];
  listeners: Record<string, (() => void)[]>;
  append(...nodes: FakeNode[]): void;
  appendChild(node: FakeNode): void;
  replaceChildren(...nodes: FakeNode[]): void;
  setAttribute(name: string, value: string): void;
  addEventListener(type: string, listener: () => void): void;
  dispatch(type: string): void;
}

interface FakeDocument {
  createElement(tag: string): FakeNode;
  createTextNode(text: string): FakeNode;
  createDocumentFragment(): FakeNode;
  defaultView?: {
    location: { href: string };
    fetch: (url: string, init?: Record<string, unknown>) => Promise<unknown>;
  };
}

interface CadernoModule {
  renderCaderno(
    view: CadernoViewLike,
    body: FakeNode,
    onCommand: (command: string) => void,
    documentRef?: FakeDocument,
    options?: Record<string, unknown>,
  ): FakeNode;
  sendNote(documentRef: FakeDocument, token: string, text: string): Promise<unknown>;
  renderScanCard(
    container: FakeNode,
    pending: { text?: string; transcription?: string },
    documentRef: FakeDocument,
    onCommand: (command: string) => void,
  ): FakeNode;
}

interface CadernoNote {
  at: string;
  text: string;
  targetId: string | null;
  phase: string | null;
  file: string;
  target?: unknown;
}

interface CadernoViewLike {
  area: "caderno";
  notes: CadernoNote[];
  query: string;
  targetId: string | null;
  total: number;
  folder: string;
  exportPath: string;
  targets: { targetId: string; statement: string; discipline: string | null }[];
  actions: { label: string; command: string }[];
}

const CADERNO_URL = new URL("../../web/public/areas/caderno.js", import.meta.url).href;
const NOTE_TEXT = "Demonstração da Lei de Bragg com $d_{hkl}$.";

function fakeNode(tag: string): FakeNode {
  return {
    tag,
    className: "",
    textContent: "",
    href: "",
    value: "",
    type: "",
    placeholder: "",
    attrs: {},
    children: [],
    listeners: {},
    append(...nodes: FakeNode[]): void {
      this.children.push(...nodes);
    },
    appendChild(node: FakeNode): void {
      this.children.push(node);
    },
    replaceChildren(...nodes: FakeNode[]): void {
      this.children = nodes;
    },
    setAttribute(name: string, value: string): void {
      this.attrs[name] = value;
    },
    addEventListener(type: string, listener: () => void): void {
      const list = this.listeners[type] ?? [];
      list.push(listener);
      this.listeners[type] = list;
    },
    dispatch(type: string): void {
      for (const listener of this.listeners[type] ?? []) listener();
    },
  };
}

function fakeDocument(): FakeDocument {
  return {
    createElement(tag: string): FakeNode {
      return fakeNode(tag);
    },
    createTextNode(text: string): FakeNode {
      const node = fakeNode("#text");
      node.textContent = text;
      return node;
    },
    createDocumentFragment(): FakeNode {
      return fakeNode("#fragment");
    },
  };
}

function allNodes(node: FakeNode): FakeNode[] {
  return [node, ...node.children.flatMap(allNodes)];
}

function byClass(root: FakeNode, className: string): FakeNode[] {
  return allNodes(root).filter((node) => node.className.split(/\s+/).includes(className));
}

function byTagAndText(root: FakeNode, tag: string, text: string): FakeNode | undefined {
  return allNodes(root).find((node) => node.tag === tag && node.textContent === text);
}

function writeState(dir: string, visibility: "visible" | "hidden", phase = "ClosedAttempt"): void {
  writeFileSync(
    join(dir, WEB_STATE_FILE),
    `${JSON.stringify({
      phase,
      sourceVisibility: visibility,
      sessionId: "s150-session",
      targetId: "ponder-bragg-2theta",
      updatedAt: new Date().toISOString(),
    })}\n`,
    "utf8",
  );
}

function target(): Target {
  return {
    targetId: "ponder-bragg-2theta",
    statement: "Demonstre a Lei de Bragg.",
    domainId: "reading.generic",
    domainVersion: "1.0.0",
    retention: "fluente",
    requiredSlots: ["closed_production", "new_item_execution", "later_retrieval"],
    hiddenCues: [],
    publicParameters: { sourceId: "manual", chapterOrd: 2, itemId: "manual-cap2-1" },
  };
}

function exercise(): ExerciseState {
  return {
    sessionId: "s150-session",
    target: target(),
    phase: "ClosedAttempt",
    sourceVisibility: "hidden",
    hintLevel: "none",
    currentItem: { itemId: "manual-cap2-1", publicParameters: {}, kind: "original" },
    attempts: [],
    slots: [],
    violations: [],
    lastDiagnosis: null,
    schedule: null,
    itemTainted: false,
    retrievalSessionId: null,
    rejectionStreak: 0,
    mode: "exam_simulation",
    deadlineAt: null,
    submittedAt: null,
  };
}

function view(overrides: Partial<CadernoViewLike> = {}): CadernoViewLike {
  return {
    area: "caderno",
    notes: [
      {
        at: "2026-03-04T09:05",
        text: NOTE_TEXT,
        targetId: "ponder-bragg-2theta",
        phase: "Vary",
        file: "/tmp/notes/2026-03-04.md",
        target: {
          targetId: "ponder-bragg-2theta",
          statement: "Demonstre a Lei de Bragg.",
          discipline: "Física",
          sourceId: "manual",
          sourceTitle: "Cristalografia",
          chapterOrd: 2,
          chapterTitle: "Difração",
        },
      },
      {
        at: "2026-03-05T08:00",
        text: "Quicksort: por que o pior caso é n²?",
        targetId: "algoritmos-quicksort",
        phase: null,
        file: "/tmp/notes/2026-03-05.md",
        target: null,
      },
    ],
    query: "",
    targetId: null,
    total: 2,
    folder: "/tmp/notes",
    exportPath: "/api/notebook/export",
    targets: [
      { targetId: "ponder-bragg-2theta", statement: "Demonstre a Lei de Bragg.", discipline: "Física" },
      { targetId: "algoritmos-quicksort", statement: "Quicksort.", discipline: "Ciência de dados" },
    ],
    actions: [{ label: "nota de hoje", command: "/note" }],
    ...overrides,
  };
}

async function loadCaderno(): Promise<CadernoModule> {
  return (await import(CADERNO_URL)) as CadernoModule;
}

const FAKE_PI = `#!/usr/bin/env node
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

function handle(line) {
  const command = JSON.parse(line);
  if (command.type !== "prompt") return;
  process.stdout.write(
    JSON.stringify({ id: command.id, type: "response", command: "prompt", success: true, data: { disposition: "started" } }) + "\\n",
  );
}
`;

interface RawResponse {
  status: number;
  headers: Record<string, string | string[] | undefined>;
  body: Buffer;
}

function httpGet(origin: string, path: string, token: string): Promise<RawResponse> {
  return new Promise((resolve, reject) => {
    const request = httpRequest(
      new URL(path, origin),
      { method: "GET", headers: { "X-Learning-OS-Token": token } },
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

async function start(fixture: { dataDir: string; workspace: string; profileDir: string }): Promise<RunningWebServer> {
  const fakePi = join(fixture.dataDir, "fake-pi.mjs");
  writeFileSync(fakePi, FAKE_PI, "utf8");
  chmodSync(fakePi, 0o755);
  return startWebServer({
    port: 0,
    workspace: fixture.workspace,
    dataDir: fixture.dataDir,
    profileDir: fixture.profileDir,
    piBin: fakePi,
  });
}

describe("S-150 — Caderno area", () => {
  it("the caderno view is refused while the source is hidden", () => {
    const dataDir = mkdtempSync(join(tmpdir(), "learning-os-s150-hidden-"));
    try {
      const paths = profilePaths(dataDir, "default");
      ensureProfile(paths);
      writeState(paths.dir, "hidden");

      assert.throws(
        () => loadView(paths, "caderno"),
        (error: unknown) =>
          error instanceof CadernoClosedError &&
          error.status === 423 &&
          /o caderno fecha junto com a fonte/.test(error.message),
      );
    } finally {
      rmSync(dataDir, { recursive: true, force: true });
    }
  });

  it("the caderno view is refused during an active simulation", () => {
    const dataDir = mkdtempSync(join(tmpdir(), "learning-os-s150-simulation-"));
    try {
      const paths = profilePaths(dataDir, "default");
      ensureProfile(paths);
      writeState(paths.dir, "visible");

      const learner = new SqliteLearnerStore(paths.learnerDb);
      try {
        learner.save(exercise());
      } finally {
        learner.close();
      }

      assert.throws(
        () => loadView(paths, "caderno"),
        (error: unknown) => error instanceof CadernoClosedError && error.status === 423,
      );

      // The same state with a study session opens: only the simulation closes it.
      const reopened = new SqliteLearnerStore(paths.learnerDb);
      try {
        reopened.save({ ...exercise(), mode: "study" });
      } finally {
        reopened.close();
      }
      const open = loadView(paths, "caderno") as CadernoViewLike;
      assert.equal(open.area, "caderno");
    } finally {
      rmSync(dataDir, { recursive: true, force: true });
    }
  });

  it("a new note is sent as /note through the input route", async () => {
    const caderno = await loadCaderno();
    const doc = fakeDocument();
    const body = fakeNode("div");
    const commands: string[] = [];

    caderno.renderCaderno(view(), body, (command) => commands.push(command), doc);

    const [textarea] = byClass(body, "caderno-new-text");
    assert.ok(textarea, "the composer has a text field");
    textarea.value = "minha nota sobre Bragg";

    const send = byTagAndText(body, "button", "Nova nota");
    assert.ok(send, "the composer offers Nova nota");
    send.dispatch("click");

    assert.deepEqual(commands, ["/note minha nota sobre Bragg"]);

    const calls: { url: string; init?: Record<string, unknown> }[] = [];
    const browser: FakeDocument = {
      ...fakeDocument(),
      defaultView: {
        location: { href: "http://127.0.0.1:9/?t=sentinel" },
        fetch: async (url, init) => {
          calls.push(init === undefined ? { url } : { url, init });
          return { ok: true, status: 202, json: async () => ({ ok: true }) };
        },
      },
    };
    await caderno.sendNote(browser, "sentinel", "minha nota sobre Bragg");

    assert.equal(calls[0]?.url, "/api/input");
    assert.deepEqual(JSON.parse(String(calls[0]?.init?.["body"])), { text: "/note minha nota sobre Bragg" });
    assert.equal((calls[0]?.init?.["method"] ?? "") as string, "POST");
  });

  it("a scanned transcription offers confirmar, editar and descartar", async () => {
    const caderno = await loadCaderno();
    const doc = fakeDocument();
    const body = fakeNode("div");
    const commands: string[] = [];
    const transcription = "a clorofila capta a luz";

    caderno.renderScanCard(body, { text: transcription }, doc, (command) => commands.push(command));
    assert.ok(byTagAndText(body, "h3", "Confira a transcrição"), "the card names the transcription");
    assert.ok(byTagAndText(body, "blockquote", transcription), "the transcription is shown verbatim");

    const confirm = byTagAndText(body, "button", "Confirmar");
    assert.ok(confirm, "the card offers Confirmar");
    confirm.dispatch("click");
    assert.equal(commands[0], "/scan confirm");

    const edit = byTagAndText(body, "button", "Editar");
    assert.ok(edit, "the card offers Editar");
    edit.dispatch("click");
    const [field] = byClass(body, "caderno-scan-edit");
    assert.ok(field, "Editar opens the prefilled editor");
    assert.equal(field.value, transcription, "the dialog starts with the transcription");
    field.value = "a clorofila absorve a luz";
    const save = byTagAndText(body, "button", "Salvar edição");
    assert.ok(save, "the editor offers Salvar edição");
    save.dispatch("click");
    assert.equal(commands[1], "/scan edit a clorofila absorve a luz");

    const discard = byTagAndText(body, "button", "Descartar");
    assert.ok(discard, "the card offers Descartar");
    discard.dispatch("click");
    assert.equal(commands[2], "/scan discard");
  });

  it("the export route is classified and closes with the source", async () => {
    const route = WEB_ROUTES.find((candidate) => candidate.pattern === "/api/notebook/export");
    assert.deepEqual(route, {
      method: "GET",
      pattern: "/api/notebook/export",
      access: "read",
      closure: "view",
    });

    const dataDir = mkdtempSync(join(tmpdir(), "learning-os-s150-export-"));
    try {
      const paths = profilePaths(dataDir, "default");
      ensureProfile(paths);
      mkdirSync(join(dataDir, "workspace"), { recursive: true });
      appendNote(paths.notesDir, {
        at: new Date(2026, 2, 4, 9, 5),
        text: NOTE_TEXT,
        targetId: "ponder-bragg-2theta",
        phase: "Vary",
      });
      writeState(paths.dir, "visible");

      const running = await start({ dataDir, workspace: join(dataDir, "workspace"), profileDir: paths.dir });
      try {
        const origin = `http://127.0.0.1:${running.port}`;
        const exported = await httpGet(origin, "/api/notebook/export", running.token);
        assert.equal(exported.status, 200);
        assert.equal(exported.headers["content-type"], "application/zip");
        assert.equal(exported.headers["content-disposition"], 'attachment; filename="caderno.zip"');
        assert.equal(
          decodeURIComponent(String(exported.headers["x-notebook-folder"])),
          paths.notesDir,
          "the page receives the folder it offers",
        );
        assert.equal(exported.body.subarray(0, 2).toString("utf8"), "PK", "a zip download");
        assert.ok(exported.body.includes(Buffer.from(NOTE_TEXT)), "the daily Markdown file travels in the zip");

        const open = await httpGet(origin, "/api/view/caderno", running.token);
        assert.equal(open.status, 200);
        assert.equal((JSON.parse(open.body.toString("utf8")) as { area: string }).area, "caderno");

        writeState(paths.dir, "hidden");
        const closed = await httpGet(origin, "/api/notebook/export", running.token);
        assert.equal(closed.status, 423);
        assert.equal(
          (JSON.parse(closed.body.toString("utf8")) as { error: string }).error,
          "o caderno fecha junto com a fonte",
        );

        const closedView = await httpGet(origin, "/api/view/caderno", running.token);
        assert.equal(closedView.status, 423, "the view closes with the source too");
      } finally {
        await running.close();
      }
    } finally {
      rmSync(dataDir, { recursive: true, force: true });
    }
  });
});
