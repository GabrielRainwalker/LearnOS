/**
 * S-198 — the Biblioteca without commands.
 *
 * The top of the area drops a file or opens the file picker; a PDF becomes
 * `/library import "<inbox path>"` and photos become `/scan "<path>"`. Each
 * source carries a "⋯" menu that sends the existing reextract, classify,
 * figures and review commands, and its figure gallery approves or revokes a
 * stimulus with `/figure`.
 */
import assert from "node:assert/strict";
import { describe, it } from "node:test";

import { createDom, installDom, type ShimElement } from "./dom-shim.ts";

const LIBRARY_URL = new URL("../../web/public/areas/biblioteca.js", import.meta.url).href;
const SOURCES_LIBRARY_URL = new URL("../../extensions/learning-os/commands/sources/library.ts", import.meta.url).href;
const PAGE_HREF = "http://127.0.0.1:9/?t=s198-biblioteca";
const INBOX_PATH = "/dados/inbox/20261211-120000-meu-livro.pdf";

interface FakeFile {
  name: string;
  arrayBuffer(): Promise<ArrayBuffer>;
}

interface UploadBody {
  name: string;
  kind: string;
  base64: string;
}

interface LibraryModule {
  renderLibrary(view: unknown, body: ShimElement, onCommand: (command: string) => void, options?: unknown): void;
}

interface SourcesLibraryModule {
  askImportTitle(ctx: unknown, path: string): Promise<string | null | undefined>;
  titleFromImportPath(path: string): string;
}

let cachedSources: Promise<SourcesLibraryModule> | null = null;

function loadSourcesLibrary(): Promise<SourcesLibraryModule> {
  cachedSources = cachedSources ?? (import(SOURCES_LIBRARY_URL) as Promise<SourcesLibraryModule>);
  return cachedSources;
}

function fileOf(name: string): FakeFile {
  return {
    name,
    async arrayBuffer(): Promise<ArrayBuffer> {
      return Uint8Array.from([0x25, 0x50, 0x44, 0x46]).buffer;
    },
  };
}

function tick(): Promise<void> {
  return new Promise((resolve) => setImmediate(resolve));
}

async function settle(): Promise<void> {
  for (let step = 0; step < 10; step += 1) await tick();
}

function setup(path = INBOX_PATH): {
  dom: ReturnType<typeof createDom>;
  uploads: UploadBody[];
  commands: string[];
} {
  const uploads: UploadBody[] = [];
  const commands: string[] = [];
  const dom = createDom({
    href: PAGE_HREF,
    hash: "#/biblioteca",
    fetch: async (input, init) => {
      const url = String(input);
      if (url.startsWith("/api/upload")) {
        const body = JSON.parse(String(init?.["body"] ?? "{}")) as UploadBody;
        uploads.push(body);
        return {
          ok: true,
          status: 200,
          json: async () => ({ path }),
          text: async () => "",
        };
      }
      return { ok: false, status: 404, json: async () => ({}), text: async () => "" };
    },
  });
  installDom(dom);
  return { dom, uploads, commands };
}

let cached: Promise<LibraryModule> | null = null;

function loadLibrary(): Promise<LibraryModule> {
  cached = cached ?? (import(LIBRARY_URL) as Promise<LibraryModule>);
  return cached;
}

function allNodes(node: ShimElement): ShimElement[] {
  return [node, ...node.children.flatMap(allNodes)];
}

function byText(root: ShimElement, text: string): ShimElement | undefined {
  return allNodes(root).find((node) => node.tag.toLowerCase() === "button" && node.textContent === text);
}

function drop(body: ShimElement, files: FakeFile[]): void {
  const zone = allNodes(body).find((node) => node.classList.contains("library-drop"));
  assert.ok(zone !== undefined, "the Biblioteca has a drop zone");
  zone.dispatchEvent({
    type: "drop",
    preventDefault: () => undefined,
    dataTransfer: { files },
  } as never);
}

function source(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    sourceId: "livro-a",
    title: "Estruturas de dados",
    discipline: "Ciência de dados",
    blocks: 40,
    figureCount: 0,
    chapterCount: 1,
    chapters: [],
    itemCount: 0,
    progress: { met: 0, total: 0 },
    reviewItems: [],
    actions: [],
    ...overrides,
  };
}

function view(sources: Record<string, unknown>[]): unknown {
  return {
    area: "library",
    closed: false,
    disciplines: ["Ciência de dados"],
    sources,
    gaps: [],
    videoCount: 0,
    syntheses: [],
    actions: [],
  };
}

describe("S-198 — Biblioteca without commands", () => {
  it("dropping a pdf asks for the title and sends library import with the inbox path", async () => {
    if (typeof globalThis.btoa !== "function") {
      globalThis.btoa = (value: string) => Buffer.from(value, "binary").toString("base64");
    }
    const { dom, uploads, commands } = setup();
    const library = await loadLibrary();
    const body = dom.document.createElement("div");

    library.renderLibrary(view([source()]), body, (command) => commands.push(command));
    drop(body, [fileOf("Meu Livro.pdf")]);
    await settle();

    assert.equal(uploads.length, 1, "the drop goes to the generic upload route");
    assert.equal(uploads[0]?.kind, "pdf");
    assert.equal(uploads[0]?.name, "Meu Livro.pdf");
    assert.deepEqual(commands, [`/library import "${INBOX_PATH}"`], "the page sends the ordinary import command");

    const sources = await loadSourcesLibrary();
    const titles: { title: string; prefill: string }[] = [];
    const ctx = {
      hasUI: true,
      ui: {
        input: async (title: string, prefill: string) => {
          titles.push({ title, prefill });
          return "Meu Livro de Estruturas";
        },
        notify: () => {},
      },
    };
    const title = await sources.askImportTitle(ctx as never, INBOX_PATH);
    assert.equal(title, "Meu Livro de Estruturas", "the learner can edit the title");
    assert.equal(titles[0]?.title, "Título da fonte");
    assert.equal(titles[0]?.prefill, "meu livro", "the title is prefilled from the file name");
    assert.equal(sources.titleFromImportPath(INBOX_PATH), "meu livro");
  });

  it("dropping images starts the scan flow", async () => {
    if (typeof globalThis.btoa !== "function") {
      globalThis.btoa = (value: string) => Buffer.from(value, "binary").toString("base64");
    }
    const imagePath = "/dados/inbox/20261211-120000-foto.jpg";
    const { dom, uploads, commands } = setup(imagePath);
    const library = await loadLibrary();
    const body = dom.document.createElement("div");

    library.renderLibrary(view([source()]), body, (command) => commands.push(command));
    drop(body, [fileOf("foto.jpg")]);
    await settle();

    assert.equal(uploads.length, 1);
    assert.equal(uploads[0]?.kind, "image");
    assert.deepEqual(commands, [`/scan "${imagePath}"`], "the existing scan flow receives the file");
  });

  it("the source menu sends reextract, classify, figures and review", async () => {
    const { dom, commands } = setup();
    const library = await loadLibrary();
    const body = dom.document.createElement("div");
    dom.window.confirm = () => true;

    library.renderLibrary(
      view([
        source({
          figureList: [
            {
              assetId: "fig-1",
              figureClass: "original_source_figure",
              file: "fig-1.png",
              locator: "p. 1",
              approved: false,
            },
          ],
        }),
      ]),
      body,
      (command) => commands.push(command),
    );

    const menu = allNodes(body).find((node) => node.getAttribute("aria-label") === "Menu da fonte");
    assert.ok(menu !== undefined, "every source has a ⋯ menu");
    menu.dispatchEvent({ type: "click" });

    for (const label of ["Reprocessar texto", "Figuras", "Classificar", "Revisar itens"]) {
      const button = byText(body, label);
      assert.ok(button !== undefined, `the menu offers ${label}`);
      button.dispatchEvent({ type: "click" });
    }

    assert.deepEqual(commands, [
      "/library reextract livro-a",
      "/library figures livro-a",
      "/library classify livro-a",
      "/library review livro-a",
    ]);
  });

  it("the figure gallery approves and revokes", async () => {
    const { dom, commands } = setup();
    const library = await loadLibrary();
    const body = dom.document.createElement("div");

    library.renderLibrary(
      view([
        source({
          figureCount: 2,
          figureList: [
            {
              assetId: "fig-1",
              figureClass: "original_source_figure",
              file: "fig-1.png",
              locator: "p. 1",
              approved: false,
            },
            {
              assetId: "fig-2",
              figureClass: "original_source_figure",
              file: "fig-2.png",
              locator: "p. 2",
              approved: true,
            },
          ],
        }),
      ]),
      body,
      (command) => commands.push(command),
    );

    const approve = byText(body, "usar como estímulo");
    const revoke = byText(body, "retirar");
    assert.ok(approve !== undefined, "an unapproved figure offers 'usar como estímulo'");
    assert.ok(revoke !== undefined, "an approved figure offers 'retirar'");

    approve.dispatchEvent({ type: "click" });
    revoke.dispatchEvent({ type: "click" });
    assert.deepEqual(commands, ["/figure approve fig-1", "/figure revoke fig-2"]);
  });
});
