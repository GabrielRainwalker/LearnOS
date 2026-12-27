/**
 * S-268 — the shell seen in a real browser: the header never shrinks, the
 * side column really collapses when an area has no content of its own, and
 * `role="switch"` controls look like switches.
 */
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { describe, it } from "node:test";
import { parseHTML } from "linkedom";

import type { ShimFetch, ShimResponse } from "./dom-shim.ts";

interface DomElement {
  id: string;
  hidden: boolean;
  textContent: string | null;
  value: string;
  selected: boolean;
  classList: { contains(name: string): boolean };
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
}

const PAGE_HREF = "http://127.0.0.1:9/";
const SENTINEL_PAGE_QUERY = "s268-shell-real-browser";
const APP_URL = new URL("../../web/public/app.js", import.meta.url).href;
const INDEX_FILE = new URL("../../web/public/index.html", import.meta.url);
const APP_CSS_URL = new URL("../../web/public/app.css", import.meta.url);
const COMPONENTS_CSS_URL = new URL("../../web/public/components.css", import.meta.url);
const indexHtml = readFileSync(INDEX_FILE, "utf8");

const CATALOG = {
  current: { provider: "moonshot", id: "kimi-k3" },
  default: { provider: "moonshot", id: "kimi-k3" },
  providers: [{ id: "moonshot", label: "Moonshot AI", keyConfigured: true, keyHint: "…1234" }],
  models: [{ provider: "moonshot", id: "kimi-k3", label: "Kimi K3", name: "Kimi K3" }],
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
  area: "materials",
  closed: false,
  disciplines: [],
  sources: [],
  gaps: [],
  syntheses: [],
  videoCount: 0,
  actions: [],
};

const CONCURSOS_VIEW = {
  area: "provas.perfis",
  profiles: [],
  concursoProfiles: [],
  selectedProfileId: null,
  actions: [],
};

const REVISOES_VIEW = {
  area: "reviews",
  disciplines: [],
  due: [],
  routine: null,
  actions: [],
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
  actions: [],
};

const ESTUDAR_CAPITULOS = {
  area: "estudar.capitulos",
  sources: [],
  continueCards: [],
  concursosInProgress: 0,
};

const BUDGET_ONLY_WIDGET = {
  widget: ["orçamento: US$ 0,00 / US$ 0,50 sessão"],
  status: "Nenhum alvo ativo.",
};

const NEXT_STEP_WIDGET = {
  widget: ["NOW   Difração de Bragg", "orçamento: US$ 0,00 / US$ 0,50 sessão"],
  status: "fase=Target · fonte=visible · hint=none · slots=0/3",
};

const VIEWS: Record<string, unknown> = {
  "/api/view/inicio": INICIO_VIEW,
  "/api/view/library": BIBLIOTECA_VIEW,
  "/api/view/materials": BIBLIOTECA_VIEW,
  "/api/view/provas.perfis": CONCURSOS_VIEW,
  "/api/view/reviews": REVISOES_VIEW,
  "/api/view/progress": PROGRESSO_VIEW,
  "/api/view/caderno": { notes: [], targets: [], query: "", targetId: "" },
  "/api/view/idiomas": {
    area: "idiomas",
    languages: [],
    selected: null,
    session: [],
    vocabulary: { due: 0, words: [] },
    actions: [],
  },
  "/api/view/disciplines": { area: "disciplines", disciplines: [], courses: [], actions: [] },
  "/api/view/config.rotina": {},
  "/api/view/estudar.capitulos": ESTUDAR_CAPITULOS,
};

let bootCount = 0;

interface BootOptions {
  hash?: string;
  widget?: { widget: string[]; status: string | null };
  storage?: Record<string, string>;
}

interface BootedPage {
  rawWindow: RawWindow;
  document: DomDocument;
  location: PageLocation;
  storage: PageStorage;
}

function reply(status: number, payload: unknown): ShimResponse {
  return {
    ok: status >= 200 && status < 300,
    status,
    json: async () => payload,
    text: async () => JSON.stringify(payload),
  };
}

/**
 * linkedom 0.18 exposes `HTMLSelectElement.value` as a getter only; give it
 * the standard setter so the client's `ui.select` can boot every area.
 */
function patchSelectValue(document: DomDocument): void {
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

async function bootPage(options: BootOptions = {}): Promise<BootedPage> {
  const parsed = parseHTML(indexHtml) as unknown as RawWindow;
  const document = parsed.document;
  patchSelectValue(document);
  const location = new PageLocation(`${PAGE_HREF}?t=${SENTINEL_PAGE_QUERY}`, options.hash ?? "#/estudar");
  const storage = new PageStorage();
  for (const [key, value] of Object.entries(options.storage ?? {})) storage.setItem(key, value);

  const widget = options.widget ?? BUDGET_ONLY_WIDGET;
  const fetchStub: ShimFetch = async (input, init) => {
    const raw = typeof input === "string" ? input : input.href;
    const url = new URL(raw, location.href);
    if (url.pathname === "/api/config/models") return reply(200, CATALOG);
    if (url.pathname === "/api/config/features") return reply(200, { features: [] });
    if (url.pathname === "/api/config/routine") return reply(200, {});
    if (url.pathname === "/api/widget") return reply(200, widget);
    if (url.pathname === "/api/version") return reply(200, { stale: false });
    if (url.pathname === "/api/input") return reply(200, {});
    if (url.pathname === "/api/commands") return reply(200, { commands: [] });
    if (url.pathname === "/api/ui-pending") return reply(200, { dialogs: [] });
    if (url.pathname === "/api/scan") return reply(404, {});
    if (url.pathname === "/api/view/exam.current") return reply(404, {});
    if (url.pathname === "/api/view/study.current") return reply(404, {});
    if (url.pathname.startsWith("/api/source/") || url.pathname.startsWith("/api/figure/")) return reply(404, {});
    if (url.pathname.startsWith("/areas/")) return reply(404, {});
    if (url.pathname === "/api/session/new") {
      void init;
      return reply(200, {});
    }
    const view = VIEWS[url.pathname];
    if (view !== undefined) return reply(200, view);
    return reply(404, {});
  };

  const raw = parsed as unknown as Record<string, unknown>;
  Object.defineProperty(parsed, "location", { value: location, configurable: true, writable: true });
  Object.defineProperty(parsed, "localStorage", { value: storage, configurable: true, writable: true });
  raw.fetch = fetchStub;
  raw.EventSource = FakeEventSource;
  raw.matchMedia = () => ({ matches: false });
  raw.confirm = () => false;

  // Keep math.js from looking for the vendored browser KaTeX in Node.
  const pageWindow = new Proxy(raw, {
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

  bootCount += 1;
  const appUrl = new URL(APP_URL);
  appUrl.searchParams.set("case", `s268-${bootCount}`);
  await import(appUrl.href);
  await settle();
  return { rawWindow: parsed, document, location, storage };
}

async function navigate(page: BootedPage, hash: string): Promise<void> {
  page.location.hash = hash;
  page.rawWindow.dispatchEvent(new page.rawWindow.Event("hashchange"));
  await settle();
}

function byId(document: DomDocument, id: string): DomElement {
  const node = document.getElementById(id);
  assert.ok(node !== null, `#${id} must exist in index.html`);
  return node;
}

function stripComments(css: string): string {
  return css.replace(/\/\*[\s\S]*?\*\//g, "");
}

interface CssRule {
  selectors: string[];
  body: string;
}

function cssRules(css: string): CssRule[] {
  return [...stripComments(css).matchAll(/([^{}]+)\{([^{}]*)\}/g)].map((match) => ({
    selectors: (match[1] ?? "")
      .split(",")
      .map((selector) => selector.trim())
      .filter((selector) => selector.length > 0),
    body: match[2] ?? "",
  }));
}

describe("S-268 — shell in a real browser", () => {
  it("the header and page header never shrink inside the main column", () => {
    const css = stripComments(readFileSync(APP_CSS_URL, "utf8"));
    const rule = cssRules(css).find(
      (entry) => entry.selectors.includes("header") && entry.selectors.includes(".page-header"),
    );
    assert.ok(rule, "app.css styles header and .page-header together");
    assert.match(
      rule.body,
      /(?:^|[;\s])flex\s*:\s*0\s+0\s+auto|(?:^|[;\s])flex-shrink\s*:\s*0/,
      "the header never shrinks inside the main column",
    );
    assert.doesNotMatch(rule.body, /(?:^|[;\s])height\s*:/, "the header height is its content, never a fixed height");
  });

  it("after boot, Configurações, Início, Biblioteca, Revisões, Progresso and Concursos start with the side column hidden", async () => {
    const routes: [string, string][] = [
      ["config", "#/config"],
      ["inicio", "#/inicio"],
      ["biblioteca", "#/biblioteca"],
      ["revisoes", "#/revisoes"],
      ["progresso", "#/progresso"],
      ["concursos", "#/concursos"],
    ];
    for (const [area, hash] of routes) {
      const page = await bootPage({ hash, widget: BUDGET_ONLY_WIDGET });
      const column = byId(page.document, "context-column");
      assert.equal(column.hidden, true, `${area} starts with the side column hidden`);
      assert.equal(
        page.document.body.classList.contains("context-hidden"),
        true,
        `${area} gives the side column width back to the main column`,
      );
    }
  });

  it("Estudar with a next step starts with the side column visible", async () => {
    const page = await bootPage({ hash: "#/estudar", widget: NEXT_STEP_WIDGET });
    const column = byId(page.document, "context-column");
    assert.equal(column.hidden, false, "Estudar's next step keeps the side column visible");
    assert.match(column.textContent ?? "", /Próximo passo/u);
  });

  it("navigating from Estudar to Biblioteca hides the column again when nothing is stored", async () => {
    const page = await bootPage({ hash: "#/estudar", widget: NEXT_STEP_WIDGET });
    const column = byId(page.document, "context-column");
    assert.equal(column.hidden, false, "Estudar starts with the column visible");
    await navigate(page, "#/biblioteca");
    assert.equal(column.hidden, true, "Biblioteca hides the column again");
    assert.equal(page.document.body.classList.contains("context-hidden"), true);
    assert.equal(page.document.body.getAttribute("data-context"), "hidden");
  });

  it("a stored per-area choice still wins", async () => {
    const visible = await bootPage({
      hash: "#/biblioteca",
      widget: BUDGET_ONLY_WIDGET,
      storage: { "learning-os.context-column.biblioteca": "visible" },
    });
    assert.equal(
      byId(visible.document, "context-column").hidden,
      false,
      "a stored visible choice opens Biblioteca even with no content of its own",
    );

    const hidden = await bootPage({
      hash: "#/estudar",
      widget: NEXT_STEP_WIDGET,
      storage: { "learning-os.context-column.estudar": "hidden" },
    });
    assert.equal(
      byId(hidden.document, "context-column").hidden,
      true,
      "a stored hidden choice closes Estudar even with a next step",
    );
  });

  it("components.css styles role=switch inputs as a track and knob, with a checked state and a focus ring", () => {
    const css = stripComments(readFileSync(COMPONENTS_CSS_URL, "utf8"));
    const rules = cssRules(css);
    const track = rules.find((rule) =>
      rule.selectors.some((selector) => /(?:^|\s|,)input\[role="switch"\](?::not\([^)]*\))?$/.test(selector)),
    );
    assert.ok(track, "components.css styles input[role=switch]");
    assert.match(track.body, /appearance\s*:\s*none/, "the native checkbox is replaced");
    assert.match(track.body, /width\s*:\s*32px/, "the track is 32 px wide");
    assert.match(track.body, /height\s*:\s*18px/, "the track is 18 px tall");
    assert.match(track.body, /border-radius\s*:/, "the track is rounded");

    const knob = rules.find((rule) =>
      rule.selectors.some((selector) => /input\[role="switch"\]::before$/.test(selector)),
    );
    assert.ok(knob, "the switch has a knob pseudo-element");
    assert.match(knob.body, /width\s*:\s*14px/, "the knob is 14 px wide");
    assert.match(knob.body, /height\s*:\s*14px/, "the knob is 14 px tall");
    assert.match(knob.body, /border-radius\s*:\s*50%|border-radius\s*:\s*999px/, "the knob is round");

    const checkedTrack = rules.find((rule) =>
      rule.selectors.some((selector) => /input\[role="switch"\]:checked$/.test(selector)),
    );
    assert.ok(checkedTrack, "the checked track changes its fill");
    assert.match(checkedTrack.body, /background\s*:/, "the checked track is filled");
    const checkedKnob = rules.find((rule) =>
      rule.selectors.some((selector) => /input\[role="switch"\]:checked::before$/.test(selector)),
    );
    assert.ok(checkedKnob, "the checked knob moves and changes its fill");
    assert.match(checkedKnob.body, /(?:left|transform)\s*:/, "the checked knob changes position");
    assert.match(checkedKnob.body, /background\s*:/, "the checked knob changes its fill");

    const focus = rules.find((rule) =>
      rule.selectors.some((selector) => /input\[role="switch"\]:focus-visible$/.test(selector)),
    );
    assert.ok(focus, "the switch shows a focus ring");
    assert.match(focus.body, /outline\s*:\s*2px\s+solid/, "the focus ring is 2 px");
  });
});
