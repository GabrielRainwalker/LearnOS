/**
 * S-266 — the V3.8 polish scan.
 *
 * Boots the real client in a standards DOM (S-255) with rich fixtures and
 * walks every menu area, the Progresso material detail, the Concursos detail
 * and every Configurações section. On each screen it checks the visible text,
 * the document ids, the native selects and the Atalhos strip.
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

interface DomNode {
  nodeType: number;
  tagName?: string;
  localName?: string;
  id?: string;
  className?: string;
  value?: string;
  hidden?: boolean;
  open?: boolean;
  textContent: string | null;
  childNodes: Iterable<DomNode> & { readonly length: number };
  children: Iterable<DomNode> & { readonly length: number };
  parentNode: DomNode | null;
  getAttribute(name: string): string | null;
  setAttribute(name: string, value: string): void;
  removeAttribute(name: string): void;
  append(...nodes: unknown[]): void;
  prepend(...nodes: unknown[]): void;
  insertBefore(node: unknown, reference: unknown): unknown;
  removeChild(node: unknown): unknown;
  replaceChildren(...nodes: unknown[]): void;
  remove(): void;
  querySelector(selector: string): DomNode | null;
  querySelectorAll(selector: string): Iterable<DomNode> & { readonly length: number };
  addEventListener(type: string, listener: (event: unknown) => void, options?: unknown): void;
  dispatchEvent(event: unknown): boolean;
}

interface DomDocument {
  documentElement: DomNode;
  head: DomNode;
  body: DomNode;
  readyState: string;
  createElement(tag: string): DomNode;
  getElementById(id: string): DomNode | null;
  querySelector(selector: string): DomNode | null;
  querySelectorAll(selector: string): Iterable<DomNode> & { readonly length: number };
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

const PAGE_HREF = "http://127.0.0.1:9/";
const SENTINEL_PAGE_QUERY = "s266-polish-scan";
const APP_URL = new URL("../../web/public/app.js", import.meta.url).href;
const INDEX_FILE = new URL("../../web/public/index.html", import.meta.url);
const CATALOG = JSON.parse(readFileSync(new URL("./fixtures/polish/catalog.json", import.meta.url), "utf8")) as Record<
  string,
  unknown
>;
const VIEWS = JSON.parse(readFileSync(new URL("./fixtures/polish/views.json", import.meta.url), "utf8")) as Record<
  string,
  Record<string, unknown>
>;

const SOURCE_ID = "an-introduction-to-mechanics";
const PROFILE_ID = "enade-ecomp-2026";
const CONFIG_SECTIONS = [
  "modelo",
  "rotina",
  "lembretes",
  "backup",
  "dois-computadores",
  "orcamento",
  "perfis",
  "recursos",
  "sobre",
];
const TUTOR_MESSAGE = String(VIEWS.tutor?.message ?? "");
const SCREEN_MARKERS: Record<string, string[]> = {
  "#/inicio": ["Início", "An Introduction to Mechanics"],
  "#/estudar": ["An Introduction to Mechanics"],
  "#/biblioteca": ["Biblioteca", "An Introduction to Mechanics"],
  "#/aprofundar": ["Aprofundar", "Reconhecer os vetores"],
  "#/concursos": ["Concursos", "ENADE 2026 — Engenharia de Computação"],
  "#/idiomas": ["Idiomas", "Tidal power"],
  "#/percursos": ["Percursos", "Cristalografia"],
  "#/revisoes": ["Revisões", "Difusão nos sólidos"],
  "#/progresso": ["Progresso", "An Introduction to Mechanics"],
  "#/caderno": ["Caderno", "Lei de Bragg"],
  "#/config": ["Configurações", "Modelo e chaves"],
  [`#/progresso/estudo/${SOURCE_ID}`]: ["An Introduction to Mechanics", "Vetores e cinemática"],
  [`#/concursos/${PROFILE_ID}`]: ["ENADE 2026 — Engenharia de Computação", "Concursos"],
  "#/config/modelo": ["Modelo e chaves"],
  "#/config/rotina": ["Rotina", "19:00", "20:00", "20:30", "21:30"],
  "#/config/lembretes": ["Lembretes"],
  "#/config/backup": ["Backup", "Antes de atualizar o banco"],
  "#/config/dois-computadores": ["Dois computadores"],
  "#/config/orcamento": ["Orçamento"],
  "#/config/perfis": ["Perfis"],
  "#/config/recursos": ["Recursos"],
  "#/config/sobre": ["Sobre"],
};

const SOURCE_IDS = new Set(
  ((VIEWS.materials?.sources as { sourceId?: string }[] | undefined) ?? [])
    .map((source) => source.sourceId)
    .filter((id): id is string => typeof id === "string"),
);
const PROFILE_IDS = new Set(
  ((VIEWS.concursosIndex?.profiles as { profileId?: string }[] | undefined) ?? [])
    .map((profile) => profile.profileId)
    .filter((id): id is string => typeof id === "string"),
);
const CATALOG_IDS = new Set(
  ((CATALOG.models as { provider?: string; id?: string }[] | undefined) ?? [])
    .filter((model) => typeof model.provider === "string" && typeof model.id === "string")
    .map((model) => `${model.provider}/${model.id}`),
);

let rawWindow: RawWindow;
let document: DomDocument;
let location: PageLocation;
let app: AppModule;

function reply(status: number, payload: unknown): ShimResponse {
  return {
    ok: status >= 200 && status < 300,
    status,
    json: async () => payload,
    text: async () => JSON.stringify(payload),
  };
}

const fetchStub: ShimFetch = async (input) => {
  const raw = typeof input === "string" ? input : input.href;
  const url = new URL(raw, location.href);
  const path = url.pathname;

  if (path === "/api/config/models") return reply(200, CATALOG);
  if (path === "/api/config/features") return reply(200, { features: CATALOG.features ?? [] });
  if (path === "/api/widget") return reply(200, { widget: [], status: null });
  if (path === "/api/version") return reply(200, { stale: false });
  if (path === "/api/input") {
    queueMicrotask(() => {
      const events = FakeEventSource.instances.find((instance) => instance.url.includes("/api/events"));
      events?.emit("pi", {
        type: "message_end",
        message: { role: "assistant", content: [{ type: "text", text: TUTOR_MESSAGE }] },
      });
    });
    return reply(200, {});
  }
  if (path === "/api/commands") return reply(200, { commands: [] });
  if (path === "/api/ui-pending") return reply(200, { dialogs: [] });
  if (path === "/api/scan") return reply(404, {});
  if (path === "/api/session/new") return reply(200, {});
  if (path === "/api/view/exam.current") return reply(404, {});
  if (path === "/api/view/study.current") return reply(404, {});
  if (path.startsWith("/areas/")) return reply(404, {});
  if (path === "/api/view/concursos.visao") return reply(200, VIEWS.concursosVisao);
  if (path === "/api/view/provas.perfis") return reply(200, VIEWS.provasPerfis);
  if (path === "/api/view/concursos.index") return reply(200, VIEWS.concursosIndex);
  if (path === "/api/view/config.rotina") return reply(200, VIEWS.configRotina);
  if (path === "/api/view/config.backups") return reply(200, VIEWS.configBackups);
  if (path === "/api/view/config.sync") return reply(200, VIEWS.configSync);
  if (path === "/api/view/config.orcamento") return reply(200, VIEWS.configOrcamento);
  if (path === "/api/view/config.perfis") return reply(200, VIEWS.configPerfis);
  if (path === "/api/view/estudar.capitulos") return reply(200, VIEWS.estudarCapitulos);
  if (path === "/api/view/material.history") return reply(200, VIEWS.materialHistory);
  if (path === "/api/view/inicio") return reply(200, VIEWS.inicio);
  if (path === "/api/view/materials") return reply(200, VIEWS.materials);
  if (path === "/api/view/aprofundar") return reply(200, VIEWS.aprofundar);
  if (path === "/api/view/idiomas") return reply(200, VIEWS.idiomas);
  if (path === "/api/view/disciplines") return reply(200, VIEWS.disciplines);
  if (path === "/api/view/reviews") return reply(200, VIEWS.reviews);
  if (path === "/api/view/progress") return reply(200, VIEWS.progress);
  if (path === "/api/view/caderno") return reply(200, VIEWS.caderno);
  return reply(404, {});
};

function byId(id: string): DomNode {
  const found = document.getElementById(id);
  assert.ok(found !== null, `#${id} must exist in index.html`);
  return found;
}

function patchSelectValue(): void {
  const sample = document.createElement("select");
  const prototype = Object.getPrototypeOf(sample) as Record<string, PropertyDescriptor>;
  Object.defineProperty(prototype, "value", {
    configurable: true,
    get(this: DomNode): string {
      const selected = this.querySelector("option[selected]") ?? this.querySelector("option");
      return selected?.getAttribute("value") ?? "";
    },
    set(this: DomNode, next: unknown): void {
      const wanted = String(next ?? "");
      let matched = false;
      for (const option of Array.from(this.querySelectorAll("option"))) {
        if (!matched && String(option.getAttribute("value") ?? "") === wanted) {
          option.setAttribute("selected", "");
          matched = true;
        } else {
          option.removeAttribute("selected");
        }
      }
    },
  });
}

function settle(): Promise<void> {
  return new Promise((resolve) => {
    let remaining = 120;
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

  location = new PageLocation(`${PAGE_HREF}?t=${SENTINEL_PAGE_QUERY}`, "#/inicio");
  const storage = new PageStorage();
  const raw = rawWindow as unknown as Record<string, unknown>;
  Object.defineProperty(rawWindow, "location", { value: location, configurable: true, writable: true });
  Object.defineProperty(rawWindow, "localStorage", { value: storage, configurable: true, writable: true });
  raw.fetch = fetchStub;
  raw.EventSource = FakeEventSource;
  raw.matchMedia = () => ({ matches: false });
  raw.confirm = () => false;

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
  appUrl.searchParams.set("case", "s266-polish-scan");
  app = (await import(appUrl.href)) as AppModule;
  await settle();

  const events = FakeEventSource.instances.find((instance) => instance.url.includes("/api/events"));
  events?.emit("pi", {
    type: "message_end",
    message: { role: "assistant", content: [{ type: "text", text: TUTOR_MESSAGE }] },
  });
  await settle();

  const targets: { name: string; hash: string }[] = [];
  for (const entry of app.MENU) targets.push({ name: `#/${entry.id}`, hash: `#/${entry.id}` });
  targets.push({ name: `#/progresso/estudo/${SOURCE_ID}`, hash: `#/progresso/estudo/${SOURCE_ID}` });
  targets.push({ name: `#/concursos/${PROFILE_ID}`, hash: `#/concursos/${PROFILE_ID}` });
  for (const section of CONFIG_SECTIONS) {
    targets.push({ name: `#/config/${section}`, hash: `#/config/${section}` });
  }

  for (const target of targets) {
    await navigate(target.hash);
    const root = document.body;
    const areaView = byId("area-view");
    const content = areaView.hidden === true ? byId("conversation") : areaView;
    screens.push({ name: target.name, hash: target.hash, text: visibleText(content), root, content });
  }
});

function tagOf(node: DomNode): string {
  return String(node.tagName ?? node.localName ?? "").toLowerCase();
}

function isTextNode(node: DomNode): boolean {
  return node.nodeType === 3;
}

function isHiddenNode(node: DomNode): boolean {
  if (isTextNode(node)) return false;
  if (node.hidden === true) return true;
  if (typeof node.getAttribute === "function" && node.getAttribute("hidden") !== null) return true;
  const tag = tagOf(node);
  return tag === "script" || tag === "style" || tag === "template" || tag === "noscript";
}

function isClosedDetails(node: DomNode): boolean {
  return tagOf(node) === "details" && node.open !== true;
}

function summaryOf(details: DomNode): DomNode | null {
  for (const child of Array.from(details.children ?? [])) {
    if (tagOf(child) === "summary") return child;
  }
  return null;
}

function controlValue(node: DomNode): string | null {
  const tag = tagOf(node);
  if (tag === "input") {
    const type = String(node.getAttribute("type") ?? "text").toLowerCase();
    if (["checkbox", "radio", "hidden", "file", "button", "submit", "reset", "image"].includes(type)) return null;
    const value = typeof node.value === "string" ? node.value : (node.getAttribute("value") ?? "");
    return value.length > 0 ? value : null;
  }
  if (tag === "textarea") {
    const value = typeof node.value === "string" ? node.value : (node.textContent ?? "");
    return value.length > 0 ? value : null;
  }
  return null;
}

function visibleTextNodes(root: DomNode): string[] {
  const out: string[] = [];
  const visit = (node: DomNode): void => {
    if (isTextNode(node)) {
      const text = node.textContent ?? "";
      if (text.length > 0) out.push(text);
      return;
    }
    if (isHiddenNode(node)) return;
    if (isClosedDetails(node)) {
      const summary = summaryOf(node);
      if (summary !== null) visit(summary);
      return;
    }
    const value = controlValue(node);
    if (value !== null) {
      out.push(value);
      return;
    }
    for (const child of Array.from(node.childNodes ?? [])) visit(child);
  };
  visit(root);
  return out;
}

function visibleText(root: DomNode): string {
  return visibleTextNodes(root).join(" ");
}

function allElements(root: DomNode): DomNode[] {
  const out: DomNode[] = [];
  const visit = (node: DomNode): void => {
    if (isTextNode(node)) return;
    out.push(node);
    for (const child of Array.from(node.childNodes ?? [])) visit(child);
  };
  visit(root);
  return out;
}

function visibleElements(root: DomNode): DomNode[] {
  const out: DomNode[] = [];
  const visit = (node: DomNode): void => {
    if (isTextNode(node)) return;
    if (isHiddenNode(node)) return;
    if (isClosedDetails(node)) {
      const summary = summaryOf(node);
      if (summary !== null) visit(summary);
      return;
    }
    out.push(node);
    for (const child of Array.from(node.childNodes ?? [])) visit(child);
  };
  visit(root);
  return out;
}

function insideTechnicalDetails(node: DomNode): boolean {
  let current: DomNode | null = node.parentNode;
  while (current !== null) {
    if (isClosedDetails(current)) {
      const summary = summaryOf(current);
      if (summary !== null && /detalhes técnicos/iu.test(summary.textContent ?? "")) return true;
    }
    current = current.parentNode;
  }
  return false;
}

interface Screen {
  name: string;
  hash: string;
  text: string;
  root: DomNode;
  content: DomNode;
}

const screens: Screen[] = [];

function screenFailures(check: (screen: Screen) => string[]): string[] {
  const failures: string[] = [];
  for (const screen of screens) {
    for (const problem of check(screen)) failures.push(`${screen.name}: ${problem}`);
  }
  return failures;
}

describe("S-266 — polish scan", () => {
  it("every scanned screen rendered its fixture content", () => {
    const failures: string[] = [];
    for (const screen of screens) {
      const markers = SCREEN_MARKERS[screen.name];
      if (markers === undefined) {
        failures.push(`${screen.name}: no markers declared`);
        continue;
      }
      if (screen.text.length < 80) {
        failures.push(`${screen.name}: visible text has ${screen.text.length} characters`);
      }
      const loading = /carregando|não foi possível|erro ao carregar/iu.exec(screen.text);
      if (loading !== null) failures.push(`${screen.name}: loading or error text "${loading[0]}"`);
      for (const marker of markers) {
        if (!screen.text.includes(marker)) failures.push(`${screen.name}: missing marker "${marker}"`);
      }
    }
    assert.deepEqual(failures, [], failures.join("\n"));
  });

  it("no screen shows a source slug, profile id or backup id", () => {
    const failures = screenFailures((screen) => {
      const problems: string[] = [];
      for (const match of screen.text.matchAll(/\b[a-z0-9]+(?:-[a-z0-9]+){2,}\b/gu)) {
        const token = match[0];
        if (SOURCE_IDS.has(token) || PROFILE_IDS.has(token)) problems.push(`slug/id "${token}"`);
      }
      for (const match of screen.text.matchAll(/\b(?:learner|evidence)-\d{8}T\d{6}Z/gu)) {
        problems.push(`backup id "${match[0]}"`);
      }
      return problems;
    });
    assert.deepEqual(failures, [], failures.join("\n"));
  });

  it("no screen shows internal file names, byte counts or ISO timestamps", () => {
    const failures = screenFailures((screen) => {
      const problems: string[] = [];
      for (const match of screen.text.matchAll(/models\.json|auth\.json|\.sqlite/gu)) {
        problems.push(`internal file "${match[0]}"`);
      }
      for (const match of screen.text.matchAll(/\d{4,} bytes/gu)) {
        problems.push(`raw bytes "${match[0]}"`);
      }
      for (const match of screen.text.matchAll(/\d{4}-\d{2}-\d{2}T/gu)) {
        problems.push(`ISO timestamp "${match[0]}"`);
      }
      return problems;
    });
    assert.deepEqual(failures, [], failures.join("\n"));
  });

  it("no screen shows diagnosis codes, backup reasons, fluente, alvo or a provider/model id", () => {
    const failures = screenFailures((screen) => {
      const problems: string[] = [];
      for (const match of screen.text.matchAll(/\b(?:sem_modelo|sem_acesso|sem_execucao|sem_selecao)\b/gu)) {
        problems.push(`diagnosis code "${match[0]}"`);
      }
      for (const match of screen.text.matchAll(
        /\b(?:pre-migration|pre-restore|pre-repair|pre-sync|pre-profile-move)\b/gu,
      )) {
        problems.push(`backup reason "${match[0]}"`);
      }
      for (const match of screen.text.matchAll(/fluente/giu)) {
        problems.push(`internal word "${match[0]}"`);
      }
      for (const match of screen.text.matchAll(/\balvos?\b/giu)) {
        problems.push(`internal word "${match[0]}"`);
      }
      for (const match of screen.text.matchAll(/\b[a-z0-9-]+\/[a-z0-9.-]+\b/gu)) {
        if (CATALOG_IDS.has(match[0])) problems.push(`provider/model id "${match[0]}"`);
      }
      return problems;
    });
    assert.deepEqual(failures, [], failures.join("\n"));
  });

  it("no screen uses (ões), (s) or (es) plurals", () => {
    const failures = screenFailures((screen) => {
      const problems: string[] = [];
      for (const match of screen.text.matchAll(/\((?:ões|s|es)\)/giu)) {
        problems.push(`lazy plural "${match[0]}"`);
      }
      return problems;
    });
    assert.deepEqual(failures, [], failures.join("\n"));
  });

  it("no screen shows 0/0 or nada registrado", () => {
    const failures = screenFailures((screen) => {
      const problems: string[] = [];
      for (const match of screen.text.matchAll(/\b0\/0\b/gu)) problems.push(`empty counter "${match[0]}"`);
      for (const match of screen.text.matchAll(/nada registrado/giu)) problems.push(`empty text "${match[0]}"`);
      return problems;
    });
    assert.deepEqual(failures, [], failures.join("\n"));
  });

  it("no screen glues the text of two adjacent elements", () => {
    const failures = screenFailures((screen) => {
      const problems: string[] = [];
      const visit = (node: DomNode): void => {
        if (isHiddenNode(node)) return;
        if (isClosedDetails(node)) {
          const summary = summaryOf(node);
          if (summary !== null) visit(summary);
          return;
        }
        let previous: string | null = null;
        for (const child of Array.from(node.childNodes ?? [])) {
          if (isTextNode(child)) {
            const text = child.textContent ?? "";
            if (text.length === 0) continue;
            const first = text[0] ?? "";
            if (previous !== null && /[a-z0-9]/u.test(previous) && /\p{Lu}/u.test(first)) {
              problems.push(`"${previous}" + "${text.slice(0, 12)}"`);
            }
            previous = text[text.length - 1] ?? previous;
            continue;
          }
          if (isHiddenNode(child)) continue;
          if (isClosedDetails(child)) {
            visit(child);
            previous = null;
            continue;
          }
          const tag = tagOf(child);
          if (BLOCK_TAGS.has(tag)) {
            visit(child);
            previous = null;
            continue;
          }
          if (ATOMIC_TAGS.has(tag)) {
            visit(child);
            previous = null;
            continue;
          }
          const text = visibleText(child);
          if (text.length > 0 && previous !== null && /[a-z0-9]/u.test(previous) && /\p{Lu}/u.test(text[0] ?? "")) {
            problems.push(`"${previous}" + "${text.slice(0, 12)}"`);
          }
          visit(child);
          previous = text.length > 0 ? (text[text.length - 1] ?? previous) : previous;
        }
      };
      visit(screen.content);
      return problems;
    });
    assert.deepEqual(failures, [], failures.join("\n"));
  });

  it("no document has duplicate ids and the header has one Contexto toggle", () => {
    const failures = screenFailures((screen) => {
      const problems: string[] = [];
      const seen = new Map<string, number>();
      for (const node of allElements(screen.root)) {
        const id = node.id ?? "";
        if (id.length === 0) continue;
        seen.set(id, (seen.get(id) ?? 0) + 1);
      }
      for (const [id, count] of seen) {
        if (count > 1) problems.push(`duplicate id "${id}" (${count})`);
      }
      const toggles = allElements(screen.root).filter((node) => node.id === "context-toggle");
      if (toggles.length !== 1) problems.push(`#context-toggle count ${toggles.length}`);
      return problems;
    });
    assert.deepEqual(failures, [], failures.join("\n"));
  });

  it("no area body has a native select outside Detalhes técnicos", () => {
    const failures = screenFailures(() => {
      const areaBody = byId("area-body");
      const problems: string[] = [];
      for (const node of visibleElements(areaBody)) {
        if (tagOf(node) !== "select") continue;
        if (insideTechnicalDetails(node)) continue;
        problems.push(`native select in ${node.className ?? "area body"}`);
      }
      return problems;
    });
    assert.deepEqual(failures, [], failures.join("\n"));
  });

  it("the Atalhos strip never has a one-word lowercase button", () => {
    const failures = screenFailures(() => {
      const actions = byId("area-actions");
      const problems: string[] = [];
      for (const node of allElements(actions)) {
        if (tagOf(node) !== "button") continue;
        const label = (node.textContent ?? "").trim();
        if (/^[a-zà-ú]+$/u.test(label)) problems.push(`raw command button "${label}"`);
      }
      return problems;
    });
    assert.deepEqual(failures, [], failures.join("\n"));
  });
});

const BLOCK_TAGS = new Set([
  "html",
  "body",
  "main",
  "header",
  "footer",
  "nav",
  "section",
  "article",
  "aside",
  "div",
  "p",
  "h1",
  "h2",
  "h3",
  "h4",
  "h5",
  "h6",
  "ul",
  "ol",
  "li",
  "dl",
  "dt",
  "dd",
  "details",
  "summary",
  "table",
  "thead",
  "tbody",
  "tr",
  "td",
  "th",
  "form",
  "fieldset",
  "figure",
  "figcaption",
  "blockquote",
  "pre",
  "hr",
]);

const ATOMIC_TAGS = new Set([
  "button",
  "a",
  "img",
  "input",
  "select",
  "textarea",
  "iframe",
  "video",
  "audio",
  "canvas",
  "svg",
  "progress",
  "meter",
  "br",
]);
