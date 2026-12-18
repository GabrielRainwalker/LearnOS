/**
 * S-249 — the chapter's pages actually appear while the source is open.
 *
 * The material screen (`#/estudar/<sourceId>`) mounts the S-144 source column
 * in the main column, above the conversation. The old `#source-viewer` stays
 * for `?source=&page=` and figures; chapter pages use their own host and follow
 * `study.current.sourceVisible` on every render.
 */
import assert from "node:assert/strict";
import { describe, it } from "node:test";

import {
  createDom,
  type DomShim,
  installDom,
  type ShimDocument,
  type ShimElement,
  type ShimFetch,
  type ShimResponse,
} from "./dom-shim.ts";

interface StudyView {
  area: "study.current";
  source: { sourceId: string; title?: string };
  chapter: { ord: number; title: string; startPage: number; endPage: number };
  sourceVisible: boolean;
}

interface EstudarModule {
  renderSourceColumn(
    view: StudyView,
    container: ShimElement,
    document: ShimDocument,
    options?: { pageUrl?: (sourceId: string, page: number) => string },
  ): void;
}

interface MaterialController {
  openMaterial(source: unknown): Promise<void>;
}

interface MaterialRuntime {
  token: string;
  document: ShimDocument;
  window: DomShim["window"];
  conversation: ShimElement;
  currentArea: string;
  studyMaterialId: string | null;
  state: { sourceVisibility: "visible" | "hidden" };
  materialStreams: Map<string, unknown>;
  materialIndex: unknown;
  routed: string | null;
  sessionCrumbLabel: { textContent: string };
  sessionCrumb: { hidden: boolean };
  backToConcursos: { hidden: boolean };
  materialHomeHost: { hidden: boolean; replaceChildren(): void };
  materialSideHost: { hidden: boolean; replaceChildren(): void };
  sourceUrl(path: string): string;
  fetch: ShimFetch;
  render(): void;
  renderContext(): void;
  renderSources(): void;
  refreshStudy(): Promise<void>;
  showConversation(): void;
  send(text: string): Promise<void>;
  notifyLocally(message: string, type?: string): void;
  showArea(area: string): void;
}

interface MaterialModule {
  createMaterialController(runtime: MaterialRuntime): MaterialController;
}

const PAGE_HREF = "http://127.0.0.1:9/?t=pages-visible-249";
const SOURCE_ID = "callister";
const SOURCE_TITLE = "Callister";

const ESTUDAR_URL = new URL("../../web/public/areas/estudar.js", import.meta.url).href;
const MATERIAL_URL = new URL("../../web/public/shell/material.js", import.meta.url).href;

let cachedEstudar: Promise<EstudarModule> | null = null;
let cachedMaterial: Promise<MaterialModule> | null = null;

function loadEstudar(): Promise<EstudarModule> {
  cachedEstudar = cachedEstudar ?? (import(ESTUDAR_URL) as Promise<EstudarModule>);
  return cachedEstudar;
}

function loadMaterial(): Promise<MaterialModule> {
  cachedMaterial = cachedMaterial ?? (import(MATERIAL_URL) as Promise<MaterialModule>);
  return cachedMaterial;
}

function studyView(overrides: Partial<StudyView> = {}): StudyView {
  return {
    area: "study.current",
    source: { sourceId: SOURCE_ID, title: SOURCE_TITLE },
    chapter: { ord: 1, title: "Introdução", startPage: 1, endPage: 10 },
    sourceVisible: true,
    ...overrides,
  };
}

function allNodes(node: ShimElement): ShimElement[] {
  return [node, ...node.children.flatMap(allNodes)];
}

function textOf(node: ShimElement): string {
  return node.textContent;
}

function imagesIn(root: ShimElement): ShimElement[] {
  return allNodes(root).filter((node) => node.tag === "img");
}

function reply(status: number, payload: unknown): ShimResponse {
  return {
    ok: status >= 200 && status < 300,
    status,
    json: async () => payload,
    text: async () => JSON.stringify(payload),
  };
}

function buildDom(): {
  dom: DomShim;
  main: ShimElement;
  conversation: ShimElement;
  contextColumn: ShimElement;
} {
  const dom = createDom({ href: PAGE_HREF, hash: `#/estudar/${SOURCE_ID}` });
  const main = dom.document.createElement("main");
  main.id = "main-column";
  const header = dom.document.createElement("header");
  const conversation = dom.document.createElement("section");
  conversation.id = "conversation";
  const contextColumn = dom.document.createElement("aside");
  contextColumn.id = "context-column";
  main.append(header, conversation);
  dom.document.body.append(main, contextColumn);
  installDom(dom);
  return { dom, main, conversation, contextColumn };
}

function createRuntime(dom: DomShim, conversation: ShimElement, viewBox: { view: StudyView | null }): MaterialRuntime {
  const fetchStub: ShimFetch = async (input) => {
    const url = new URL(typeof input === "string" ? input : input.href, PAGE_HREF);
    if (url.pathname === "/api/view/study.current") {
      return viewBox.view === null ? reply(409, { error: "no active session" }) : reply(200, viewBox.view);
    }
    return reply(404, { error: "not found" });
  };
  const runtime: MaterialRuntime = {
    token: "pages-visible-249",
    document: dom.document,
    window: dom.window,
    conversation,
    currentArea: "estudar",
    studyMaterialId: SOURCE_ID,
    state: { sourceVisibility: "visible" },
    materialStreams: new Map(),
    materialIndex: null,
    routed: null,
    sessionCrumbLabel: { textContent: "" },
    sessionCrumb: { hidden: true },
    backToConcursos: { hidden: true },
    materialHomeHost: { hidden: true, replaceChildren: () => undefined },
    materialSideHost: { hidden: true, replaceChildren: () => undefined },
    sourceUrl: (path: string) => `${path}?t=pages-visible-249`,
    fetch: fetchStub,
    render: () => undefined,
    renderContext: () => undefined,
    renderSources: () => undefined,
    refreshStudy: async () => undefined,
    showConversation: () => undefined,
    send: async () => undefined,
    notifyLocally: () => undefined,
    showArea: () => undefined,
  };
  return runtime;
}

describe("S-249 — the chapter's pages actually appear while the source is open", () => {
  it("with the source visible the material screen shows the chapter's pages in the main column", async () => {
    const { dom, main, conversation, contextColumn } = buildDom();
    const viewBox = { view: studyView() as StudyView | null };
    const runtime = createRuntime(dom, conversation, viewBox);
    const material = await loadMaterial();
    material.createMaterialController(runtime);

    await runtime.refreshStudy();

    const host = dom.document.getElementById("study-pages");
    assert.ok(host !== null, "the material screen mounts its page host");
    assert.equal(host.hidden, false);
    assert.equal(host.parentNode, main, "the pages live in the main column, not the side column");
    const mainChildren = main.children;
    assert.ok(mainChildren.indexOf(host) < mainChildren.indexOf(conversation), "the pages sit above the conversation");
    assert.equal(imagesIn(contextColumn).length, 0, "nothing is drawn in the 300 px side column");

    const images = imagesIn(host);
    assert.equal(images.length, 10, "the chapter's whole page range is drawn");
    assert.match(images[0]?.src ?? "", /\/api\/source\/callister\/page\/1\.png/);
    assert.match(images[9]?.src ?? "", /\/api\/source\/callister\/page\/10\.png/);
    assert.match(textOf(host), /Callister · pp\. 1–10/);

    const style = new URL("../../web/public/areas/estudar.css", import.meta.url);
    const css = await (await import("node:fs/promises")).readFile(style, "utf8");
    assert.match(css, /70vh/);
    assert.match(css, /overflow-y:\s*auto/);
  });

  it("closing the source removes every page in the same render", async () => {
    const { dom, main, conversation } = buildDom();
    const viewBox = { view: studyView() as StudyView | null };
    const runtime = createRuntime(dom, conversation, viewBox);
    const material = await loadMaterial();
    material.createMaterialController(runtime);
    await runtime.refreshStudy();

    const host = dom.document.getElementById("study-pages");
    assert.ok(host !== null);
    assert.equal(imagesIn(host).length, 10);

    // The live visibility event closes the source: the next synchronous render
    // must leave no page image anywhere in the main column.
    runtime.state.sourceVisibility = "visible";
    await runtime.refreshStudy();
    runtime.state.sourceVisibility = "hidden";
    runtime.renderSources();

    assert.equal(imagesIn(main).length, 0, "no page survives the hidden render");
    assert.match(textOf(host), /Livro fechado/);

    // A closed study.current does the same through the regular refresh.
    viewBox.view = studyView({ sourceVisible: false });
    runtime.state.sourceVisibility = "hidden";
    await runtime.refreshStudy();
    assert.equal(imagesIn(main).length, 0, "the closed view leaves no page image");
    assert.match(textOf(host), /Livro fechado/);
  });

  it("a page that fails to load is removed and named in the note", async () => {
    const { dom } = buildDom();
    const estudar = await loadEstudar();
    const container = dom.document.createElement("div");
    estudar.renderSourceColumn(studyView(), container, dom.document);

    const images = imagesIn(container);
    assert.equal(images.length, 10);
    const failed = images[1];
    assert.ok(failed !== undefined);
    assert.match(failed.src, /\/page\/2\.png/);
    failed.dispatchEvent({ type: "error" });

    const remaining = imagesIn(container);
    assert.equal(remaining.length, 9, "the broken page is removed");
    assert.equal(
      remaining.some((image) => image.src.endsWith("/page/2.png")),
      false,
      "the failed page is not shown again",
    );
    const note = allNodes(container).find((node) => node.className === "study-source-note");
    assert.ok(note !== undefined);
    assert.match(textOf(note), /Não consegui carregar a página 2/);
  });

  it("only the first three pages load eagerly", async () => {
    const { dom } = buildDom();
    const estudar = await loadEstudar();
    const container = dom.document.createElement("div");
    estudar.renderSourceColumn(studyView(), container, dom.document);

    const images = imagesIn(container);
    assert.equal(images.length, 10);
    const loadingOf = (image: ShimElement): string | null =>
      image.getAttribute("loading") ?? (image as unknown as { loading?: string }).loading ?? null;
    assert.deepEqual(images.map(loadingOf), [
      "eager",
      "eager",
      "eager",
      "lazy",
      "lazy",
      "lazy",
      "lazy",
      "lazy",
      "lazy",
      "lazy",
    ]);
  });
});
