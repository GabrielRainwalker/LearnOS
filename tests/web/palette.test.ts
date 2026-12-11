/**
 * S-197 — the palette line and "abrir na área".
 *
 * The palette is the browser-facing half of `web/command-map.ts`: every line
 * shows the Portuguese name, the area and the raw command. A `web` line offers
 * "abrir na área", which navigates and focuses the control instead of sending.
 * The tests use the S-178 DOM shim, no browser and no model.
 */
import assert from "node:assert/strict";
import { describe, it } from "node:test";

import { COMMAND_MAP } from "../../web/command-map.ts";
import { createDom, type DomShim, installDom, type ShimElement } from "./dom-shim.ts";

interface PaletteEntry {
  command: string;
  sub: string;
  label: string;
  area: string;
  status: "web" | "planned" | "terminalOnly";
}

interface PaletteModule {
  PALETTE_COMMANDS: PaletteEntry[];
  attachAreaCommandPalette(
    textarea: ShimElement,
    fetchCommands: () => Promise<unknown> | unknown,
    doc?: ShimDocumentLike,
    options?: Record<string, unknown>,
  ): () => void;
  openCommandArea(
    doc: ShimDocumentLike,
    entry: PaletteEntry,
    options?: Record<string, unknown>,
  ): Promise<ShimElement | null>;
  paletteKey(entry: PaletteEntry): string;
}

interface ShimDocumentLike {
  body: ShimElement;
  createElement(tag: string): ShimElement;
}

const APP_URL = new URL("../../web/public/app.js", import.meta.url).href;
const PAGE_HREF = "http://127.0.0.1:9/?t=palette-token";

let cached: Promise<PaletteModule> | null = null;

function loadApp(): Promise<PaletteModule> {
  if (cached === null) cached = import(APP_URL) as Promise<PaletteModule>;
  return cached;
}

const CATALOG: PaletteEntry[] = [
  { command: "library", sub: "", label: "Listar as fontes", area: "biblioteca", status: "web" },
  { command: "library", sub: "import", label: "Importar arquivo", area: "biblioteca", status: "web" },
  { command: "route", sub: "", label: "Rota por fase", area: "percursos", status: "terminalOnly" },
];

function tick(): Promise<void> {
  return new Promise((resolve) => setImmediate(resolve));
}

async function settle(): Promise<void> {
  for (let step = 0; step < 10; step += 1) await tick();
}

function typeInto(textarea: ShimElement, value: string): void {
  textarea.value = value;
  textarea.dispatchEvent({ type: "input" });
}

function textOf(node: ShimElement): string {
  return [node.textContent, ...node.children.map(textOf)].filter((part) => part.length > 0).join("\n");
}

function listboxOf(dom: DomShim): ShimElement {
  const listbox = dom.document.body.children.find((child) => child.className === "command-palette");
  assert.ok(listbox, "the palette appended a listbox to the document");
  return listbox;
}

function commandOption(dom: DomShim, raw: string): ShimElement {
  const option = listboxOf(dom).children.find((child) => textOf(child).includes(raw));
  assert.ok(option, `the palette has a line for ${raw}`);
  return option;
}

function openButtonOf(option: ShimElement): ShimElement {
  const button = option.children.find((child) => child.className === "command-open-area");
  assert.ok(button, "a web line offers 'abrir na área'");
  return button;
}

function prepare(): { dom: DomShim; textarea: ShimElement } {
  const dom = createDom({ href: PAGE_HREF, hash: "#/estudar" });
  installDom(dom);
  const textarea = dom.document.createElement("textarea");
  dom.document.body.append(textarea);
  return { dom, textarea };
}

describe("S-197 — command palette", () => {
  it("palette lines show the Portuguese name and the area", async () => {
    const app = await loadApp();
    const { dom, textarea } = prepare();
    assert.deepEqual(
      app.PALETTE_COMMANDS.map((entry) => ({
        command: entry.command,
        sub: entry.sub,
        label: entry.label,
        area: entry.area,
        status: entry.status,
      })),
      COMMAND_MAP.map((entry) => ({
        command: entry.command,
        sub: entry.sub,
        label: entry.control,
        area: entry.area,
        status: entry.status,
      })),
      "the browser palette table stays in agreement with web/command-map.ts",
    );

    app.attachAreaCommandPalette(
      textarea,
      async () => ({ commands: [{ name: "library" }, { name: "route" }] }),
      dom.document as unknown as ShimDocumentLike,
    );

    typeInto(textarea, "/");
    await settle();

    const libraryLine = commandOption(dom, "/library import");
    assert.match(textOf(libraryLine), /Importar arquivo/, "the Portuguese control name is on the line");
    assert.match(textOf(libraryLine), /Biblioteca/, "the area is on the line");
    assert.equal(libraryLine.children[0]?.className, "command-name");
    assert.equal(libraryLine.children[2]?.className, "command-usage", "the raw command is the small grey line");
    assert.match(textOf(listboxOf(dom)), /Listar as fontes/, "the bare command keeps its own line");
    assert.match(textOf(listboxOf(dom)), /Rota por fase/, "terminal-only commands are still listed");
    assert.equal(textarea.getAttribute("aria-expanded"), "true");
  });

  it("abrir na área navigates and focuses the control instead of sending", async () => {
    const app = await loadApp();
    const { dom, textarea } = prepare();

    let navigated = "";
    let focused = false;
    let scrolled = false;
    let timer: (() => void) | null = null;

    const control = dom.document.createElement("button");
    control.id = "library-import";
    control.setAttribute("data-command", "library import");
    control.focus = () => {
      focused = true;
    };
    control.scrollIntoView = () => {
      scrolled = true;
    };
    dom.document.body.append(control);

    app.attachAreaCommandPalette(
      textarea,
      async () => ({ commands: [{ name: "library" }] }),
      dom.document as unknown as ShimDocumentLike,
      {
        catalog: CATALOG,
        navigate: (area: string) => {
          navigated = area;
        },
        timers: {
          setTimeout: (callback: () => void) => {
            timer = callback;
            return { unref: () => {} };
          },
        },
      },
    );

    typeInto(textarea, "/");
    await settle();
    const option = commandOption(dom, "/library import");
    openButtonOf(option).dispatchEvent({ type: "click" });
    await settle();

    assert.equal(navigated, "biblioteca", "the area is opened");
    assert.equal(focused, true, "the control receives focus");
    assert.equal(scrolled, true, "the control is scrolled into view");
    assert.match(String(control.style.outline), /2px solid/);
    assert.equal(textarea.value, "/", "picking 'abrir na área' does not complete or send the command");
    assert.equal(listboxOf(dom).hidden, true);

    assert.ok(timer !== null, "the outline has a two-second timer");
    (timer as () => void)();
    assert.equal(control.style.outline, "", "the outline goes away after the timer");
    assert.equal(control.classList.contains("command-focus"), false);
  });
});
