/**
 * S-175 — the web command palette.
 *
 * The first four tests drive the plain module with a tiny fake document, the
 * same style as the other web tests: no browser and no model. The last one
 * proves the route is classified read-only and that the server asks Pi for the
 * list once, then caches it.
 */
import assert from "node:assert/strict";
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { request as httpRequest, type IncomingMessage } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, it } from "node:test";

import { type RunningWebServer, startWebServer, WEB_ROUTES } from "../../web/server.ts";

interface CommandEntry {
  name: string;
  description: string;
  source: string;
}

interface PaletteModule {
  filterCommands(commands: CommandEntry[], typed: string): CommandEntry[];
  attachCommandPalette(
    textarea: FakeNode,
    fetchCommands: () => Promise<unknown> | unknown,
    doc?: FakeDocument,
  ): () => void;
}

interface FakeEvent {
  type: string;
  key: string;
  shiftKey: boolean;
  defaultPrevented: boolean;
  immediateStopped: boolean;
  preventDefault(): void;
  stopPropagation(): void;
  stopImmediatePropagation(): void;
}

interface Listener {
  callback: (event: FakeEvent) => void;
  capture: boolean;
}

interface FakeNode {
  tag: string;
  id: string;
  className: string;
  textContent: string;
  value: string;
  hidden: boolean;
  children: FakeNode[];
  parentElement: FakeNode | null;
  parentNode: FakeNode | null;
  listeners: Map<string, Listener[]>;
  attributes: Map<string, string>;
  append(...nodes: FakeNode[]): void;
  appendChild(child: FakeNode): void;
  replaceChildren(...nodes: FakeNode[]): void;
  setAttribute(name: string, value: string): void;
  getAttribute(name: string): string | null;
  removeAttribute(name: string): void;
  addEventListener(type: string, callback: (event: FakeEvent) => void, options?: boolean | { capture?: boolean }): void;
  removeEventListener(type: string, callback: (event: FakeEvent) => void): void;
  dispatchEvent(event: FakeEvent): boolean;
  setSelectionRange(start: number, end: number): void;
}

interface FakeDocument {
  body: FakeNode;
  createElement(tag: string): FakeNode;
}

const PALETTE_URL = new URL("../../web/public/command-palette.js", import.meta.url).href;

async function loadPalette(): Promise<PaletteModule> {
  return (await import(PALETTE_URL)) as PaletteModule;
}

function fakeNode(tag: string): FakeNode {
  const node: FakeNode = {
    tag,
    id: "",
    className: "",
    textContent: "",
    value: "",
    hidden: false,
    children: [],
    parentElement: null,
    parentNode: null,
    listeners: new Map(),
    attributes: new Map(),
    append(...nodes: FakeNode[]): void {
      for (const child of nodes) {
        child.parentNode = node;
        node.children.push(child);
      }
    },
    appendChild(child: FakeNode): void {
      node.append(child);
    },
    replaceChildren(...nodes: FakeNode[]): void {
      node.children = [];
      node.append(...nodes);
    },
    setAttribute(name: string, value: string): void {
      node.attributes.set(name, value);
    },
    getAttribute(name: string): string | null {
      return node.attributes.get(name) ?? null;
    },
    removeAttribute(name: string): void {
      node.attributes.delete(name);
    },
    addEventListener(
      type: string,
      callback: (event: FakeEvent) => void,
      options?: boolean | { capture?: boolean },
    ): void {
      const capture = typeof options === "boolean" ? options : options?.capture === true;
      const entries = node.listeners.get(type) ?? [];
      entries.push({ callback, capture });
      node.listeners.set(type, entries);
    },
    removeEventListener(type: string, callback: (event: FakeEvent) => void): void {
      const entries = node.listeners.get(type) ?? [];
      node.listeners.set(
        type,
        entries.filter((entry) => entry.callback !== callback),
      );
    },
    dispatchEvent(event: FakeEvent): boolean {
      const entries = [...(node.listeners.get(event.type) ?? [])];
      for (const capture of [true, false]) {
        for (const entry of entries) {
          if (entry.capture !== capture) continue;
          entry.callback(event);
          if (event.immediateStopped) return !event.defaultPrevented;
        }
      }
      return !event.defaultPrevented;
    },
    setSelectionRange(): void {
      // The palette always moves the caret to the end; the fake records nothing.
    },
  };
  return node;
}

function fakeDocument(): FakeDocument {
  return {
    body: fakeNode("body"),
    createElement(tag: string): FakeNode {
      return fakeNode(tag);
    },
  };
}

function fakeEvent(type: string, init: { key?: string; shiftKey?: boolean } = {}): FakeEvent {
  const event: FakeEvent = {
    type,
    key: init.key ?? "",
    shiftKey: init.shiftKey ?? false,
    defaultPrevented: false,
    immediateStopped: false,
    preventDefault(): void {
      event.defaultPrevented = true;
    },
    stopPropagation(): void {
      // Nothing else listens above the textarea in this test.
    },
    stopImmediatePropagation(): void {
      event.immediateStopped = true;
    },
  };
  return event;
}

function tick(): Promise<void> {
  return new Promise((resolve) => setImmediate(resolve));
}

function typeInto(textarea: FakeNode, value: string): void {
  textarea.value = value;
  textarea.dispatchEvent(fakeEvent("input"));
}

function listboxOf(doc: FakeDocument): FakeNode {
  const listbox = doc.body.children.find((child) => child.className === "command-palette");
  assert.ok(listbox, "the palette appended a listbox to the document");
  return listbox;
}

function textOf(node: FakeNode): string {
  return [node.textContent, ...node.children.map(textOf)].filter((part) => part.length > 0).join("\n");
}

const COMMANDS: CommandEntry[] = [
  { name: "study", description: "Iniciar um exercício: /study <fonte>", source: "extension" },
  { name: "status", description: "Mostra o painel do aprendiz.", source: "extension" },
  { name: "fix-tests", description: "Fix failing tests", source: "prompt" },
  { name: "skill:review", description: "Review the last session", source: "skill" },
];

describe("S-175 — web command palette", () => {
  it("typing / opens the list from get_commands", async () => {
    const palette = await loadPalette();
    const doc = fakeDocument();
    const textarea = fakeNode("textarea");
    let calls = 0;
    palette.attachCommandPalette(
      textarea,
      async () => {
        calls += 1;
        return COMMANDS;
      },
      doc,
    );

    typeInto(textarea, "/");
    await tick();

    const listbox = listboxOf(doc);
    assert.equal(calls, 1, "the list is asked from get_commands once");
    assert.equal(listbox.hidden, false);
    assert.equal(listbox.getAttribute("role"), "listbox");
    assert.equal(listbox.children.length, COMMANDS.length);
    assert.match(textOf(listbox), /Iniciar um exercício/);
    assert.match(textOf(listbox), /\/study <fonte>/, "the extension command's usage is shown");
    assert.equal(textarea.getAttribute("aria-expanded"), "true");
    assert.equal(textarea.getAttribute("aria-activedescendant"), listbox.children[0]?.id);
  });

  it("typing filters by prefix then substring", async () => {
    const palette = await loadPalette();
    const commands: CommandEntry[] = [
      { name: "contest", description: "", source: "extension" },
      { name: "status", description: "", source: "extension" },
      { name: "study", description: "", source: "extension" },
      { name: "study-resume", description: "", source: "extension" },
      { name: "list", description: "", source: "extension" },
    ];

    const filtered = palette.filterCommands(commands, "/st");
    assert.deepEqual(
      filtered.map((command) => command.name),
      ["status", "study", "study-resume", "contest", "list"],
      "prefix matches come first, then substring matches",
    );
    assert.deepEqual(
      palette.filterCommands(commands, "/ST").map((command) => command.name),
      ["status", "study", "study-resume", "contest", "list"],
      "matching is case-insensitive",
    );
    assert.deepEqual(
      palette.filterCommands(commands, "stu").map((command) => command.name),
      ["study", "study-resume"],
    );
  });

  it("Enter inserts the command and a space without sending", async () => {
    const palette = await loadPalette();
    const doc = fakeDocument();
    const textarea = fakeNode("textarea");
    let calls = 0;
    palette.attachCommandPalette(
      textarea,
      async () => {
        calls += 1;
        return COMMANDS;
      },
      doc,
    );

    let submitted = false;
    textarea.addEventListener("keydown", (event) => {
      if (event.key === "Enter" && !event.defaultPrevented) submitted = true;
    });

    typeInto(textarea, "/st");
    await tick();
    textarea.dispatchEvent(fakeEvent("keydown", { key: "ArrowDown" }));
    textarea.dispatchEvent(fakeEvent("keydown", { key: "Enter" }));

    assert.equal(textarea.value, "/status ");
    assert.equal(listboxOf(doc).hidden, true);
    assert.equal(submitted, false, "choosing a command never submits the form");

    typeInto(textarea, "/st");
    await tick();
    textarea.dispatchEvent(fakeEvent("keydown", { key: "Tab" }));

    assert.equal(textarea.value, "/study ");
    assert.equal(listboxOf(doc).hidden, true);
    assert.equal(calls, 1, "the cached list is reused while the palette is open");
  });

  it("Esc closes and a / in the middle of text does not open", async () => {
    const palette = await loadPalette();
    const doc = fakeDocument();
    const textarea = fakeNode("textarea");
    palette.attachCommandPalette(textarea, async () => COMMANDS, doc);

    typeInto(textarea, "/");
    await tick();
    assert.equal(listboxOf(doc).hidden, false);

    textarea.dispatchEvent(fakeEvent("keydown", { key: "Escape" }));
    assert.equal(listboxOf(doc).hidden, true);
    assert.equal(textarea.getAttribute("aria-expanded"), "false");

    typeInto(textarea, "hello /st");
    await tick();
    assert.equal(listboxOf(doc).hidden, true, "a slash in the middle of the text is not a command");

    typeInto(textarea, "/st more");
    await tick();
    assert.equal(listboxOf(doc).hidden, true, "the palette closes after the first token");
  });

  it("the commands route is classified and read-only", async () => {
    const route = WEB_ROUTES.find((candidate) => candidate.pattern === "/api/commands");
    assert.deepEqual(route, { method: "GET", pattern: "/api/commands", access: "read", closure: "none" });
    assert.equal(
      WEB_ROUTES.some((candidate) => candidate.method !== "GET" && candidate.pattern === "/api/commands"),
      false,
      "there is no write method for the commands route",
    );

    const root = mkdtempSync(join(tmpdir(), "learning-os-commands-"));
    const workspace = join(root, "workspace");
    const dataDir = join(root, "data");
    const profileDir = join(root, "profile");
    mkdirSync(workspace, { recursive: true });
    mkdirSync(dataDir, { recursive: true });
    mkdirSync(profileDir, { recursive: true });
    const log = join(root, "get-commands.log");
    const fakePi = join(root, "fake-pi.mjs");
    writeFileSync(fakePi, fakePiScript(log, COMMANDS), "utf8");
    chmodSync(fakePi, 0o755);

    const running = await startWebServer({ port: 0, workspace, dataDir, profileDir, piBin: fakePi });
    try {
      const first = await jsonRequest(running, "/api/commands");
      assert.equal(first.status, 200);
      assert.deepEqual(first.body["commands"], COMMANDS);

      const second = await jsonRequest(running, "/api/commands");
      assert.equal(second.status, 200);
      assert.deepEqual(second.body["commands"], COMMANDS);

      const logged = readFileSync(log, "utf8")
        .split("\n")
        .filter((line) => line.trim().length > 0);
      assert.equal(logged.length, 1, "the list is cached until the Pi child restarts");

      const write = await jsonRequest(running, "/api/commands", { method: "POST" });
      assert.equal(write.status, 405);
    } finally {
      await running.close();
      rmSync(root, { recursive: true, force: true });
    }
  });
});

function fakePiScript(logPath: string, commands: CommandEntry[]): string {
  return `#!/usr/bin/env node
// Fake Pi 1.5.2 RPC endpoint for tests/web/command-palette.test.ts.
import { appendFileSync } from "node:fs";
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

function handle(line) {
  const command = JSON.parse(line);
  if (command.type === "get_commands") {
    appendFileSync(${JSON.stringify(logPath)}, "get_commands\\n");
    write({
      id: command.id,
      type: "response",
      command: "get_commands",
      success: true,
      data: { commands: ${JSON.stringify(commands)} },
    });
    return;
  }
  if (command.type === "prompt") {
    write({ id: command.id, type: "response", command: "prompt", success: true, data: { disposition: "started" } });
  }
}
`;
}

interface JsonResponse {
  status: number;
  body: Record<string, unknown>;
}

function jsonRequest(
  running: RunningWebServer,
  path: string,
  options: { method?: string } = {},
): Promise<JsonResponse> {
  return new Promise((resolve, reject) => {
    const request = httpRequest(
      new URL(path, `http://127.0.0.1:${running.port}`),
      { method: options.method ?? "GET", headers: { "X-Learning-OS-Token": running.token } },
      (response: IncomingMessage) => {
        const chunks: Buffer[] = [];
        response.on("data", (chunk: Buffer) => chunks.push(chunk));
        response.on("end", () => {
          const text = Buffer.concat(chunks).toString("utf8");
          const body = text.length > 0 ? (JSON.parse(text) as Record<string, unknown>) : {};
          resolve({ status: response.statusCode ?? 0, body });
        });
      },
    );
    request.setTimeout(10_000, () => request.destroy(new Error("request timed out")));
    request.on("error", reject);
    request.end();
  });
}
