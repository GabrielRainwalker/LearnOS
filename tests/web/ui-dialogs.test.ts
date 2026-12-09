/**
 * S-180 — extension dialogs are answered from the web.
 *
 * In RPC mode `ctx.ui.confirm`, `select`, `input` and `editor` block Pi until an
 * `extension_ui_response` with the same id arrives. These tests drive the page's
 * modal queue with a fake document and the S-176 builders, and then start the
 * real server with a fake Pi to prove the round trip: prompt -> dialog -> answer
 * -> Pi's stdin.
 */
import assert from "node:assert/strict";
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { request as httpRequest, type IncomingMessage } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, before, describe, it, mock } from "node:test";

import { type RunningWebServer, startWebServer, WEB_ROUTES } from "../../web/server.ts";

// --- fake DOM -----------------------------------------------------------------

interface FakeEvent {
  key?: string;
  preventDefault?: () => void;
}

interface FakeNode {
  tag: string;
  className: string;
  textContent: string;
  value: string;
  placeholder: string;
  attrs: Record<string, string>;
  children: FakeNode[];
  listeners: Record<string, ((event?: FakeEvent) => void)[]>;
  append(...nodes: FakeNode[]): void;
  replaceChildren(...nodes: FakeNode[]): void;
  setAttribute(name: string, value: string): void;
  getAttribute(name: string): string | null;
  addEventListener(type: string, listener: (event?: FakeEvent) => void): void;
  dispatch(type: string, event?: FakeEvent): void;
}

interface FakeDocument extends FakeNode {
  createElement(tag: string): FakeNode;
}

function fakeNode(tag: string): FakeNode {
  return {
    tag,
    className: "",
    textContent: "",
    value: "",
    placeholder: "",
    attrs: {},
    children: [],
    listeners: {},
    append(...nodes: FakeNode[]): void {
      this.children.push(...nodes);
    },
    replaceChildren(...nodes: FakeNode[]): void {
      this.children = nodes;
    },
    setAttribute(name: string, value: string): void {
      this.attrs[name] = value;
    },
    getAttribute(name: string): string | null {
      return this.attrs[name] ?? null;
    },
    addEventListener(type: string, listener: (event?: FakeEvent) => void): void {
      this.listeners[type] = [...(this.listeners[type] ?? []), listener];
    },
    dispatch(type: string, event?: FakeEvent): void {
      for (const listener of this.listeners[type] ?? []) listener(event);
    },
  };
}

function fakeDocument(): FakeDocument {
  const doc = fakeNode("#document") as FakeDocument;
  doc.createElement = (tag: string) => fakeNode(tag);
  return doc;
}

function allNodes(node: FakeNode): FakeNode[] {
  return [node, ...node.children.flatMap(allNodes)];
}

function byClass(root: FakeNode, className: string): FakeNode[] {
  return allNodes(root).filter((node) => node.className.split(/\s+/).includes(className));
}

function buttonByText(root: FakeNode, text: string): FakeNode {
  const found = allNodes(root).find((node) => node.tag === "button" && node.textContent === text);
  assert.ok(found !== undefined, `missing button '${text}'`);
  return found;
}

function textOf(node: FakeNode): string {
  return [node.textContent, ...node.children.map(textOf)].join("\n");
}

// --- page modules ---------------------------------------------------------------

interface UiModule {
  button(doc: FakeDocument, options: Record<string, unknown>): FakeNode;
  input(doc: FakeDocument, options?: Record<string, unknown>): FakeNode;
  textarea(doc: FakeDocument, options?: Record<string, unknown>): FakeNode;
  card(doc: FakeDocument, options?: Record<string, unknown>): FakeNode;
}

interface DialogQueue {
  enqueue(request: Record<string, unknown>): boolean;
  pending(): { id: string }[];
  close(): void;
}

interface UiDialogModule {
  isDialogRequest(request: unknown): boolean;
  createDialogQueue(options: {
    document: FakeDocument;
    ui: UiModule;
    respond: (id: string, payload: Record<string, unknown>) => void | Promise<void>;
    container: FakeNode;
  }): DialogQueue;
}

const UI_URL = new URL("../../web/public/ui.js", import.meta.url).href;
const DIALOG_URL = new URL("../../web/public/ui-dialog.js", import.meta.url).href;

let cachedUi: Promise<UiModule> | null = null;
function loadUi(): Promise<UiModule> {
  if (cachedUi === null) cachedUi = import(UI_URL) as Promise<UiModule>;
  return cachedUi;
}

let cachedDialog: Promise<UiDialogModule> | null = null;
function loadDialog(): Promise<UiDialogModule> {
  if (cachedDialog === null) cachedDialog = import(DIALOG_URL) as Promise<UiDialogModule>;
  return cachedDialog;
}

interface Page {
  doc: FakeDocument;
  container: FakeNode;
  queue: DialogQueue;
  responses: { id: string; payload: Record<string, unknown> }[];
}

async function page(): Promise<Page> {
  const [ui, dialogs] = await Promise.all([loadUi(), loadDialog()]);
  const doc = fakeDocument();
  const container = fakeNode("section");
  const responses: { id: string; payload: Record<string, unknown> }[] = [];
  const queue = dialogs.createDialogQueue({
    document: doc,
    ui,
    container,
    respond: (id, payload) => {
      responses.push({ id, payload });
    },
  });
  return { doc, container, queue, responses };
}

function request(overrides: Record<string, unknown>): Record<string, unknown> {
  return {
    type: "extension_ui_request",
    id: "ui-1",
    method: "confirm",
    title: "Salvar os capítulos desta fonte?",
    message: "2 capítulos propostos\n\n1 · Introdução · 1-12\n2 · Bragg · 13-20",
    ...overrides,
  };
}

// --- server fixture -------------------------------------------------------------

interface JsonResponse {
  status: number;
  body: Record<string, unknown>;
  text: string;
}

let tempDir = "";
let workspace = "";

before(() => {
  tempDir = mkdtempSync(join(tmpdir(), "learning-os-ui-dialogs-"));
  workspace = join(tempDir, "workspace");
  mkdirSync(workspace, { recursive: true });
});

after(() => {
  rmSync(tempDir, { recursive: true, force: true });
});

function fakePi(name: string, source: string): string {
  const path = join(tempDir, `${name}.mjs`);
  writeFileSync(path, `#!/usr/bin/env node\n${source}`, "utf8");
  chmodSync(path, 0o755);
  return path;
}

const IDLE_PI = `
let buffer = "";
process.stdin.setEncoding("utf8");
process.stdin.on("data", (chunk) => {
  buffer += chunk;
  let newline = buffer.indexOf("\\n");
  while (newline !== -1) {
    buffer = buffer.slice(newline + 1);
    newline = buffer.indexOf("\\n");
  }
});
process.stdin.on("end", () => process.exit(0));
`;

/** Reads one JSONL record per line; `handle` answers a parsed command. */
const DRIVER = `
import { appendFileSync } from "node:fs";
const log = process.env.S180_LOG;
let buffer = "";
const write = (record) => process.stdout.write(JSON.stringify(record) + "\\n");
const remember = (record) => { if (log) appendFileSync(log, JSON.stringify(record) + "\\n"); };
const handle = (command) => {
  remember({ stdin: command });
  if (command.type === "extension_ui_response") {
    if (command.cancelled === true) {
      write({ type: "extension_ui_request", id: "ui-notify", method: "notify", notifyType: "info", message: "Capítulos não salvos." });
    } else if (command.confirmed === true) {
      write({ type: "extension_ui_request", id: "ui-notify", method: "notify", notifyType: "info", message: "Capítulos de 'livro' definidos: 2." });
      remember({ saved: true });
    }
    return;
  }
  if (command.type !== "prompt") return;
  if (command.message === "ask") {
    write({
      type: "extension_ui_request",
      id: "ui-late",
      method: "confirm",
      title: "Salvar os capítulos desta fonte?",
      message: "1 · Introdução · 1-12\\n2 · Bragg · 13-20",
      timeout: 60000,
    });
  } else if (command.message === "/library chapters livro --auto") {
    write({
      type: "extension_ui_request",
      id: "ui-chapters",
      method: "confirm",
      title: "Salvar os capítulos desta fonte?",
      message: "2 capítulos propostos\\n\\n1 · Introdução · 1-12\\n2 · Bragg · 13-20",
    });
  } else {
    write({ type: "fake_prompt", command });
  }
  write({ id: command.id, type: "response", command: "prompt", success: true, data: { disposition: "started" } });
};
process.stdin.setEncoding("utf8");
process.stdin.on("data", (chunk) => {
  buffer += chunk;
  let newline = buffer.indexOf("\\n");
  while (newline !== -1) {
    const line = buffer.slice(0, newline);
    buffer = buffer.slice(newline + 1);
    if (line.trim().length > 0) handle(JSON.parse(line));
    newline = buffer.indexOf("\\n");
  }
});
process.stdin.on("end", () => process.exit(0));
`;

async function start(piBin: string, log?: string): Promise<RunningWebServer> {
  const profileDir = join(tempDir, "profile");
  mkdirSync(profileDir, { recursive: true });
  return startWebServer({
    port: 0,
    workspace,
    dataDir: tempDir,
    profileDir,
    piBin,
    ...(log === undefined ? {} : { env: { ...process.env, S180_LOG: log } }),
  });
}

function originOf(running: RunningWebServer): string {
  return `http://127.0.0.1:${running.port}`;
}

function jsonRequest(
  origin: string,
  path: string,
  options: { method?: string; token?: string; body?: unknown } = {},
): Promise<JsonResponse> {
  return new Promise((resolve, reject) => {
    const headers: Record<string, string> = {};
    if (options.token !== undefined) headers["X-Learning-OS-Token"] = options.token;
    if (options.body !== undefined) headers["Content-Type"] = "application/json";
    const req = httpRequest(
      new URL(path, origin),
      { method: options.method ?? "GET", headers },
      (response: IncomingMessage) => {
        const chunks: Buffer[] = [];
        response.on("data", (chunk: Buffer) => chunks.push(chunk));
        response.on("end", () => {
          const text = Buffer.concat(chunks).toString("utf8");
          const body =
            text.length > 0 && (response.headers["content-type"] ?? "").includes("application/json")
              ? (JSON.parse(text) as Record<string, unknown>)
              : {};
          resolve({ status: response.statusCode ?? 0, body, text });
        });
      },
    );
    req.setTimeout(5_000, () => req.destroy(new Error("request timed out")));
    req.on("error", reject);
    req.end(options.body === undefined ? undefined : JSON.stringify(options.body));
  });
}

async function waitFor<T>(
  check: () => T | null | undefined | false | Promise<T | null | undefined | false>,
  label: string,
  timeoutMs = 5_000,
): Promise<T> {
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    const value = await check();
    if (value !== null && value !== undefined && value !== false) return value;
    if (Date.now() > deadline) throw new Error(`timed out waiting for ${label}`);
    await new Promise((resolve) => setTimeout(resolve, 25));
  }
}

describe("S-180 — dialogs in the web", () => {
  it("a confirm request opens a modal and Confirmar sends confirmed true with the same id", async () => {
    const view = await page();
    assert.equal(view.queue.enqueue(request({})), true);

    const modal = byClass(view.container, "ui-dialog")[0];
    assert.ok(modal !== undefined, "the dialog is a modal");
    assert.match(textOf(modal), /Salvar os capítulos desta fonte\?/);
    assert.deepEqual(
      byClass(modal, "ui-dialog__message").map((line) => line.textContent),
      ["2 capítulos propostos", "1 · Introdução · 1-12", "2 · Bragg · 13-20"],
      "the message keeps its line breaks",
    );

    buttonByText(modal, "Confirmar").dispatch("click");
    assert.deepEqual(view.responses, [{ id: "ui-1", payload: { confirmed: true } }]);
    assert.equal(view.container.children.length, 0, "the modal closes after the answer");
  });

  it("select sends the chosen option as value", async () => {
    const view = await page();
    view.queue.enqueue(
      request({
        id: "ui-select",
        method: "select",
        title: "Qual a melhor demonstração?",
        options: ["Lei de Bragg", "Lei de Snell"],
      }),
    );

    const modal = byClass(view.container, "ui-dialog")[0];
    assert.ok(modal !== undefined);
    buttonByText(modal, "Lei de Snell").dispatch("click");
    assert.deepEqual(view.responses, [{ id: "ui-select", payload: { value: "Lei de Snell" } }]);
  });

  it("input and editor send the typed text", async () => {
    const view = await page();
    view.queue.enqueue(request({ id: "ui-input", method: "input", title: "Nome", placeholder: "seu nome" }));

    const inputModal = byClass(view.container, "ui-dialog")[0];
    assert.ok(inputModal !== undefined);
    const field = byClass(inputModal, "ui-dialog__control")[0];
    assert.ok(field !== undefined);
    assert.equal(field.placeholder, "seu nome");
    field.value = "Ana";
    buttonByText(inputModal, "Enviar").dispatch("click");

    view.queue.enqueue(request({ id: "ui-editor", method: "editor", title: "Editar", prefill: "Linha 1\nLinha 2" }));
    const editorModal = byClass(view.container, "ui-dialog")[0];
    assert.ok(editorModal !== undefined, "the editor opens after the input settles");
    const editor = byClass(editorModal, "ui-dialog__control")[0];
    assert.ok(editor !== undefined);
    assert.equal(editor.value, "Linha 1\nLinha 2", "the prefill arrives in the textarea");
    editor.value = "Linha 1\nLinha 2\nLinha 3";
    buttonByText(editorModal, "Salvar").dispatch("click");

    assert.deepEqual(view.responses, [
      { id: "ui-input", payload: { value: "Ana" } },
      { id: "ui-editor", payload: { value: "Linha 1\nLinha 2\nLinha 3" } },
    ]);
  });

  it("Esc sends cancelled", async () => {
    const view = await page();
    view.queue.enqueue(request({ id: "ui-esc" }));

    view.doc.dispatch("keydown", { key: "Escape" });
    assert.deepEqual(view.responses, [{ id: "ui-esc", payload: { cancelled: true } }]);
    assert.equal(view.container.children.length, 0);
  });

  it("a timeout closes the modal without answering", async () => {
    mock.timers.enable({ apis: ["setTimeout"] });
    try {
      const view = await page();
      view.queue.enqueue(request({ id: "ui-timeout", timeout: 1_000 }));
      assert.equal(byClass(view.container, "ui-dialog").length, 1);

      mock.timers.tick(1_000);
      assert.equal(byClass(view.container, "ui-dialog").length, 0, "the modal goes away when Pi gives up");
      assert.deepEqual(view.responses, []);
    } finally {
      mock.timers.reset();
    }
  });

  it("an unknown id is refused", async () => {
    const piBin = fakePi("idle", IDLE_PI);
    const running = await start(piBin);
    try {
      const origin = originOf(running);
      const empty = await jsonRequest(origin, "/api/ui-pending", { token: running.token });
      assert.equal(empty.status, 200);
      assert.deepEqual(empty.body["dialogs"], []);

      const unknown = await jsonRequest(origin, "/api/ui-response", {
        method: "POST",
        token: running.token,
        body: { id: "nope", confirmed: true },
      });
      assert.equal(unknown.status, 404);
      assert.match(unknown.text, /unknown dialog/);

      const invalid = await jsonRequest(origin, "/api/ui-response", {
        method: "POST",
        token: running.token,
        body: { id: "nope" },
      });
      assert.equal(invalid.status, 400);

      const withoutId = await jsonRequest(origin, "/api/ui-response", {
        method: "POST",
        token: running.token,
        body: { confirmed: true },
      });
      assert.equal(withoutId.status, 400);
    } finally {
      await running.close();
    }
  });

  it("a page opened later sees the pending dialog", async () => {
    const piBin = fakePi("driver", DRIVER);
    const running = await start(piBin);
    try {
      const origin = originOf(running);
      const accepted = await jsonRequest(origin, "/api/input", {
        method: "POST",
        token: running.token,
        body: { text: "ask" },
      });
      assert.equal(accepted.status, 202);

      // No SSE client: this is the page that opens after the command asked.
      const dialog = await waitFor<Record<string, unknown>>(async () => {
        const response = await jsonRequest(origin, "/api/ui-pending", { token: running.token });
        const dialogs = response.body["dialogs"];
        return Array.isArray(dialogs) && dialogs.length > 0 ? (dialogs[0] as Record<string, unknown>) : null;
      }, "the pending dialog");
      assert.deepEqual(dialog, {
        id: "ui-late",
        method: "confirm",
        title: "Salvar os capítulos desta fonte?",
        message: "1 · Introdução · 1-12\n2 · Bragg · 13-20",
        timeout: 60000,
      });
    } finally {
      await running.close();
    }
  });

  it("the ui-response route is classified as pi", () => {
    const response = WEB_ROUTES.find((route) => route.method === "POST" && route.pattern === "/api/ui-response");
    assert.deepEqual(response, {
      method: "POST",
      pattern: "/api/ui-response",
      access: "pi",
      closure: "none",
    });
    const pending = WEB_ROUTES.find((route) => route.pattern === "/api/ui-pending");
    assert.deepEqual(pending, { method: "GET", pattern: "/api/ui-pending", access: "read", closure: "none" });
  });

  it("/library chapters --auto completes end to end with a fake Pi", async () => {
    const log = join(tempDir, "s180-driver.log");
    const piBin = fakePi("e2e", DRIVER);
    const running = await start(piBin, log);
    try {
      const origin = originOf(running);
      const accepted = await jsonRequest(origin, "/api/input", {
        method: "POST",
        token: running.token,
        body: { text: "/library chapters livro --auto" },
      });
      assert.equal(accepted.status, 202);

      const dialog = await waitFor<Record<string, unknown>>(async () => {
        const snapshot = await jsonRequest(origin, "/api/ui-pending", { token: running.token });
        const dialogs = snapshot.body["dialogs"];
        return Array.isArray(dialogs) && dialogs.length === 1 ? (dialogs[0] as Record<string, unknown>) : null;
      }, "the chapter proposal");
      assert.equal(dialog["id"], "ui-chapters");
      assert.equal(dialog["method"], "confirm");

      const answered = await jsonRequest(origin, "/api/ui-response", {
        method: "POST",
        token: running.token,
        body: { id: "ui-chapters", confirmed: true },
      });
      assert.equal(answered.status, 200);
      assert.equal(answered.body["ok"], true);

      await waitFor(() => readFileSync(log, "utf8").includes('"saved":true'), "Pi to save the chapters");
      const records = readFileSync(log, "utf8")
        .trim()
        .split("\n")
        .map((line) => JSON.parse(line) as Record<string, unknown>);
      const answer = records
        .map((record) => record["stdin"])
        .find((command) => {
          return (
            command !== null &&
            typeof command === "object" &&
            (command as Record<string, unknown>)["type"] === "extension_ui_response"
          );
        }) as Record<string, unknown> | undefined;
      assert.ok(answer !== undefined, "Pi's stdin received the answer");
      assert.equal(answer["id"], "ui-chapters");
      assert.equal(answer["confirmed"], true);
      assert.equal(answer["cancelled"], undefined);

      const after = await jsonRequest(origin, "/api/ui-pending", { token: running.token });
      assert.deepEqual(after.body["dialogs"], [], "an answered dialog is no longer pending");
    } finally {
      await running.close();
    }
  });
});
