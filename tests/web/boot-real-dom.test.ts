/**
 * S-255 — the web client boots in a standards DOM.
 *
 * The hand-made shim in `tests/web/dom-shim.ts` gave `children` as a plain
 * array, so a `.filter` on an HTMLCollection (`(nav.children ?? []).filter`)
 * stayed green while the real browser threw in `mountHeader` and never started
 * the router. This smoke test parses the real `web/public/index.html` with
 * linkedom, answers the read routes with the existing area fixtures, imports
 * the real `app.js` (which boots itself) and walks every menu area plus the two
 * material screens.
 */
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { before, describe, it } from "node:test";
import { parseHTML } from "linkedom";

import type { ShimFetch, ShimResponse } from "./dom-shim.ts";

interface MenuEntry {
  id: string;
  label: string;
  href: string;
}

interface AppModule {
  MENU: MenuEntry[];
}

interface DomElement {
  id: string;
  hidden: boolean;
  textContent: string | null;
  value: string;
  selected: boolean;
  setAttribute(name: string, value: string): void;
  getAttribute(name: string): string | null;
  removeAttribute(name: string): void;
  append(...nodes: unknown[]): void;
  prepend(...nodes: unknown[]): void;
  insertBefore(node: unknown, reference: unknown): unknown;
  removeChild(node: unknown): unknown;
  replaceChildren(...nodes: unknown[]): void;
  remove(): void;
  querySelector(selector: string): DomElement | null;
  querySelectorAll(selector: string): Iterable<DomElement> & { readonly length: number };
  addEventListener(type: string, listener: (event: unknown) => void, options?: unknown): void;
  dispatchEvent(event: unknown): boolean;
}

interface DomDocument {
  documentElement: DomElement;
  head: DomElement;
  body: DomElement;
  readyState: string;
  createElement(tag: string): DomElement;
  getElementById(id: string): DomElement | null;
  querySelector(selector: string): DomElement | null;
  querySelectorAll(selector: string): Iterable<DomElement> & { readonly length: number };
  addEventListener(type: string, listener: (event: unknown) => void): void;
}

interface RawWindow {
  document: DomDocument;
  Event: new (type: string) => unknown;
  addEventListener(type: string, listener: (event: unknown) => void): void;
  removeEventListener(type: string, listener: (event: unknown) => void): void;
  dispatchEvent(event: unknown): boolean;
  confirm(message: string): boolean;
  matchMedia(query: string): { matches: boolean };
}

class PageLocation {
  private _hash: string;

  constructor(
    private readonly baseHref: string,
    hash: string,
  ) {
    this._hash = hash;
  }

  get href(): string {
    return `${this.baseHref}${this._hash}`;
  }

  get hash(): string {
    return this._hash;
  }

  set hash(next: string) {
    this._hash = next.startsWith("#") ? next : `#/${next}`;
  }

  replace(next: string): void {
    this.hash = next;
  }
}

class PageStorage {
  private readonly values = new Map<string, string>();

  getItem(key: string): string | null {
    return this.values.get(key) ?? null;
  }

  setItem(key: string, value: string): void {
    this.values.set(key, String(value));
  }

  removeItem(key: string): void {
    this.values.delete(key);
  }

  clear(): void {
    this.values.clear();
  }
}

type PageListener = (event: { data?: string; type?: string }) => void;

class FakeEventSource {
  static instances: FakeEventSource[] = [];

  readonly url: string;
  private readonly listeners = new Map<string, PageListener[]>();

  constructor(url: string) {
    this.url = url;
    FakeEventSource.instances.push(this);
  }

  addEventListener(type: string, listener: PageListener): void {
    const list = this.listeners.get(type) ?? [];
    list.push(listener);
    this.listeners.set(type, list);
  }

  removeEventListener(type: string, listener: PageListener): void {
    const list = this.listeners.get(type);
    if (list === undefined) return;
    this.listeners.set(
      type,
      list.filter((entry) => entry !== listener),
    );
  }

  close(): void {
    // The test controls delivery by hand.
  }

  emit(type: string, data: unknown): void {
    const event = { type, data: typeof data === "string" ? data : JSON.stringify(data) };
    for (const listener of this.listeners.get(type) ?? []) listener(event);
  }
}

interface BrowserGlobals {
  location: PageLocation;
  localStorage: PageStorage;
  EventSource: typeof FakeEventSource;
  fetch: ShimFetch;
  matchMedia(query: string): { matches: boolean };
}

const PAGE_HREF = "http://127.0.0.1:9/";
const SENTINEL_PAGE_QUERY = "s255-dom-boot";
const APP_URL = new URL("../../web/public/app.js", import.meta.url).href;
const INDEX_FILE = new URL("../../web/public/index.html", import.meta.url);

const CATALOG = {
  current: { provider: "moonshot", id: "kimi-k3" },
  default: { provider: "moonshot", id: "kimi-k3" },
  providers: [{ id: "moonshot", label: "Moonshot AI", keyConfigured: true, keyHint: "…1234" }],
  models: [{ provider: "moonshot", id: "kimi-k3", name: "Kimi K3" }],
  routine: {},
  backups: {},
  sync: {},
  budget: {},
  profiles: {},
};

const INICIO_VIEW = {
  greeting: "Olá, Gabriel",
  dateLabel: "quarta, 9 de dezembro",
  routine: { label: "Rotina padrão" },
  plannedMinutes: 25,
  plan: [],
  onboarding: { dismissed: true, steps: [] },
  actions: [],
  week: [],
};

const BIBLIOTECA_VIEW = {
  area: "library",
  closed: false,
  disciplines: ["Cristalografia"],
  sources: [
    {
      sourceId: "manual",
      title: "Manual de Cristalografia",
      kind: "book",
      pages: 120,
      chapterCount: 1,
      itemCount: 4,
      progress: { met: 1, total: 3 },
      chapters: [
        {
          ord: 1,
          title: "Introdução",
          startPage: 1,
          endPage: 18,
          itemCount: 4,
          targetCount: 3,
          met: 1,
          targetId: "bragg-2theta",
        },
      ],
      figureList: [],
      actions: [],
    },
  ],
  gaps: [],
  syntheses: [],
  videoCount: 0,
};

const MATERIALS_VIEW = { ...BIBLIOTECA_VIEW, area: "materials" };

const APROFUNDAR_VIEW = {
  selected: "bragg-2theta",
  subjects: [{ targetId: "bragg-2theta", statement: "Difração de Bragg", comparisonOpen: true }],
  sources: [],
  candidates: [],
  synthesis: null,
  actions: [],
};

const CONCURSOS_VIEW = {
  area: "provas.perfis",
  profiles: [
    {
      profileId: "enade-2024",
      title: "ENADE 2024",
      board: "INEP",
      year: 2024,
      durationMinutes: 240,
      optionsPerQuestion: 5,
      sections: [{ label: "Formação geral", kind: "objetiva", count: 10, skills: [] }],
      knowledge: [],
      banks: [],
      actions: [],
    },
  ],
  concursoProfiles: [{ profileId: "enade-2024", title: "ENADE 2024" }],
  selectedProfileId: "enade-2024",
  actions: [],
};

const IDIOMAS_VIEW = {
  languages: [{ id: "en", label: "Inglês" }],
  selected: "en",
  noLookup: true,
  minutes: 20,
  streakDays: 3,
  session: [{ kind: "vocabulary", label: "Vocabulário", detail: "10 palavras" }],
  vocabulary: { due: 0, words: [] },
};

const PERCURSOS_VIEW = {
  area: "disciplines",
  disciplines: [
    {
      name: "Cristalografia",
      targets: [{ glyph: "✓", targetId: "bragg-2theta", statement: "Lei de Bragg", actions: [] }],
    },
  ],
  courses: [],
};

const REVISOES_VIEW = {
  area: "reviews",
  disciplines: ["Cristalografia"],
  due: [],
  routine: null,
};

const PROGRESSO_VIEW = {
  area: "progress",
  estudo: [],
  concursos: [],
  provas: {},
  recurrences: [],
  gaps: [],
  portfolio: { counts: [], closed: [] },
  usage: {},
};

const CADERNO_VIEW = { notes: [], targets: [], query: "", targetId: "" };

const ESTUDAR_CAPITULOS = {
  area: "estudar.capitulos",
  sources: [{ sourceId: "manual", title: "Manual de Cristalografia" }],
  continueCards: [],
  concursosInProgress: 0,
};

const MATERIAL_HISTORY = {
  sourceId: "manual",
  sessions: [],
  attempts: [],
  gaps: [],
  reviews: [],
};

const VIEWS: Record<string, unknown> = {
  "/api/view/inicio": INICIO_VIEW,
  "/api/view/library": BIBLIOTECA_VIEW,
  "/api/view/materials": MATERIALS_VIEW,
  "/api/view/aprofundar": APROFUNDAR_VIEW,
  "/api/view/provas.perfis": CONCURSOS_VIEW,
  "/api/view/idiomas": IDIOMAS_VIEW,
  "/api/view/disciplines": PERCURSOS_VIEW,
  "/api/view/reviews": REVISOES_VIEW,
  "/api/view/progress": PROGRESSO_VIEW,
  "/api/view/caderno": CADERNO_VIEW,
  "/api/view/config.rotina": {},
  "/api/view/estudar.capitulos": ESTUDAR_CAPITULOS,
  "/api/view/material.history": MATERIAL_HISTORY,
};

let rawWindow: RawWindow;
let document: DomDocument;
let location: PageLocation;
let app: AppModule;
const requestedPaths: string[] = [];
let activeSourceId: string | null = null;

function reply(status: number, payload: unknown): ShimResponse {
  return {
    ok: status >= 200 && status < 300,
    status,
    json: async () => payload,
    text: async () => JSON.stringify(payload),
  };
}

const fetchStub: ShimFetch = async (input, init) => {
  const raw = typeof input === "string" ? input : input.href;
  const url = new URL(raw, location.href);
  requestedPaths.push(url.pathname);

  if (url.pathname === "/api/config/models") return reply(200, CATALOG);
  if (url.pathname === "/api/config/features") return reply(200, { features: [] });
  if (url.pathname === "/api/widget") return reply(200, { widget: [], status: null });
  if (url.pathname === "/api/version") return reply(200, { stale: false });
  if (url.pathname === "/api/input") return reply(200, {});
  if (url.pathname === "/api/commands") return reply(200, { commands: [] });
  if (url.pathname === "/api/ui-pending") return reply(200, { dialogs: [] });
  if (url.pathname === "/api/scan") return reply(404, {});
  if (url.pathname === "/api/view/exam.current") return reply(404, {});
  if (url.pathname === "/api/session/new") {
    const body = typeof init?.body === "string" ? init.body : "";
    try {
      const payload = JSON.parse(body) as { sourceId?: unknown };
      if (typeof payload.sourceId === "string" && payload.sourceId.length > 0) activeSourceId = payload.sourceId;
    } catch {
      // An empty body leaves the current material untouched.
    }
    return reply(200, {});
  }
  if (url.pathname === "/api/view/study.current") {
    if (activeSourceId === null) return reply(404, {});
    return reply(200, {
      source: { sourceId: activeSourceId, title: "Manual de Cristalografia" },
      chapter: { ord: 1, title: "Introdução", startPage: 1, endPage: 18 },
      phase: "Reading",
      sourceVisible: true,
    });
  }
  if (url.pathname.startsWith("/api/source/") || url.pathname.startsWith("/api/figure/")) return reply(404, {});
  if (url.pathname.startsWith("/areas/")) return reply(404, {});
  const view = VIEWS[url.pathname];
  if (view !== undefined) return reply(200, view);
  return reply(404, {});
};

function byId(id: string): DomElement {
  const found = document.getElementById(id);
  assert.ok(found !== null, `#${id} must exist in index.html`);
  return found;
}

/**
 * linkedom 0.18 exposes `HTMLSelectElement.value` as a getter only; the HTML
 * standard has a setter that selects the matching option. Give the test DOM
 * that standard setter so the client's `ui.select` can boot every area.
 */
function patchSelectValue(): void {
  const sample = document.createElement("select");
  const prototype = Object.getPrototypeOf(sample) as Record<string, PropertyDescriptor>;
  Object.defineProperty(prototype, "value", {
    configurable: true,
    get(this: DomElement): string {
      const selected = this.querySelector("option[selected]") ?? this.querySelector("option");
      return selected?.value ?? "";
    },
    set(this: DomElement, next: unknown): void {
      const wanted = String(next ?? "");
      let matched = false;
      for (const option of Array.from(this.querySelectorAll("option"))) {
        if (!matched && String(option.value ?? "") === wanted) {
          option.selected = true;
          matched = true;
        } else {
          option.selected = false;
        }
      }
    },
  });
}

function settle(): Promise<void> {
  return new Promise((resolve) => {
    let remaining = 40;
    const tick = (): void => {
      remaining -= 1;
      if (remaining <= 0) resolve();
      else setImmediate(tick);
    };
    setImmediate(tick);
  });
}

async function navigate(hash: string): Promise<void> {
  location.hash = hash;
  rawWindow.dispatchEvent(new rawWindow.Event("hashchange"));
  await settle();
}

before(async () => {
  const html = readFileSync(INDEX_FILE, "utf8");
  const parsed = parseHTML(html) as unknown as RawWindow;
  rawWindow = parsed;
  document = rawWindow.document;
  patchSelectValue();

  location = new PageLocation(`${PAGE_HREF}?t=${SENTINEL_PAGE_QUERY}`, "#/estudar");
  const storage = new PageStorage();
  const raw = rawWindow as unknown as Record<string, unknown>;
  Object.defineProperty(rawWindow, "location", { value: location, configurable: true, writable: true });
  Object.defineProperty(rawWindow, "localStorage", { value: storage, configurable: true, writable: true });
  raw.fetch = fetchStub;
  raw.EventSource = FakeEventSource;
  raw.matchMedia = () => ({ matches: false });
  raw.confirm = () => false;

  // math.js chooses the vendored browser KaTeX only when `window.document`
  // exists. Node cannot resolve `/vendor/katex/`, so hide `document` on the
  // global window while keeping `document` itself as the page document.
  const pageWindow = new Proxy(raw as Record<string, unknown>, {
    get(target, prop) {
      if (prop === "document") return undefined;
      const value = Reflect.get(target, prop, target);
      return typeof value === "function" ? value.bind(target) : value;
    },
    set(target, prop, value) {
      Reflect.set(target, prop, value, target);
      return true;
    },
  });
  const globals = globalThis as unknown as Record<string, unknown>;
  globals.window = pageWindow;
  globals.document = document;
  globals.location = location;
  globals.localStorage = storage;
  globals.EventSource = FakeEventSource;
  globals.fetch = fetchStub;
  globals.matchMedia = raw.matchMedia;

  const appUrl = new URL(APP_URL);
  appUrl.searchParams.set("case", "s255-boot-real-dom");
  app = (await import(appUrl.href)) as AppModule;
  await settle();

  const events = FakeEventSource.instances.find((instance) => instance.url.includes("/api/events"));
  events?.emit("pi", {
    type: "message_end",
    message: { role: "assistant", content: [{ type: "text", text: "Fixture do tutor" }] },
  });
  await settle();
});

describe("S-255 — boot in a standards DOM", () => {
  it("boot runs in a standards DOM and starts the router", () => {
    assert.ok(app.MENU.length > 0, "app.js exports the shell menu");
    assert.equal(byId("page-title").textContent, "Estudar", "the header paints the routed area title");
    assert.equal(byId("conversation").hidden, false, "Estudar opens the conversation");
    assert.equal(byId("area-view").hidden, true, "Estudar keeps the area panel hidden");
    assert.ok(
      requestedPaths.includes("/api/view/estudar.capitulos") || requestedPaths.includes("/api/view/inicio"),
      "the router ran the Estudar route and requested its views",
    );
  });

  it("every menu area renders its title and a non-empty body", async () => {
    for (const entry of app.MENU) {
      await navigate(`#/${entry.id}`);
      const pageTitle = byId("page-title");
      const areaView = byId("area-view");
      const conversation = byId("conversation");
      const areaBody = byId("area-body");

      assert.equal(pageTitle.textContent, entry.label, `${entry.id} paints the menu label as page title`);

      if (entry.id === "estudar") {
        assert.equal(conversation.hidden, false, "Estudar shows the conversation");
        assert.ok((conversation.textContent ?? "").trim().length > 0, "Estudar conversation is not empty");
        assert.match(conversation.textContent ?? "", /Fixture do tutor/u, "Estudar renders the chat fixture");
        continue;
      }

      assert.equal(areaView.hidden, false, `${entry.id} shows #area-view`);
      assert.equal(byId("area-title").textContent, entry.label, `${entry.id} paints #area-title`);
      const bodyText = (areaBody.textContent ?? "").trim();
      assert.ok(bodyText.length > 0, `${entry.id} renders a non-empty #area-body`);
      assert.doesNotMatch(
        bodyText,
        /falha ao carregar|vista indisponível|mapa indisponível|Não consegui carregar/u,
        `${entry.id} renders without the error state`,
      );
    }
  });

  it("the material screens for Estudar and Biblioteca render", async () => {
    await navigate("#/estudar/manual");
    const conversation = byId("conversation");
    const pages = byId("study-pages");
    const crumb = byId("session-crumb");
    assert.equal(byId("page-title").textContent, "Estudar");
    assert.equal(conversation.hidden, false, "the Estudar material screen keeps the conversation");
    assert.equal(crumb.hidden, false, "the material crumb is shown");
    assert.match(crumb.textContent ?? "", /Estudar › Manual de Cristalografia/u);
    assert.equal(pages.hidden, false, "the chapter pages column is shown for the open material");
    assert.match(pages.textContent ?? "", /Manual de Cristalografia/u);
    assert.doesNotMatch(byId("main-column").textContent ?? "", /falha ao carregar|Não consegui carregar/u);

    await navigate("#/biblioteca/manual");
    const areaView = byId("area-view");
    const body = byId("area-body");
    assert.equal(byId("page-title").textContent, "Biblioteca");
    assert.equal(areaView.hidden, false, "the Biblioteca material screen shows #area-view");
    assert.match(body.textContent ?? "", /Manual de Cristalografia/u, "the material page renders the source");
    assert.doesNotMatch(body.textContent ?? "", /falha ao carregar|vista indisponível|não encontrado/u);
  });
});
