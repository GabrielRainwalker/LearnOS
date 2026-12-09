/**
 * S-178 — a DOM shim that follows the platform where the web tests need it.
 *
 * The web areas run in a real browser, but the tests drive them with a
 * hand-made document. That document used to accept anything, so two
 * browser-only failures stayed green in CI:
 *
 * - a static `import "./x.js"` that the token gate refuses (S-173);
 * - `label.control = …`, which throws in strict mode because the property is
 *   read-only on `HTMLLabelElement` (hotfix `0e512c7`).
 *
 * This shim keeps the small surface the areas use, but the properties the DOM
 * defines as read-only are getters here too: assigning one from a module
 * throws `TypeError`, exactly as in the browser. The smoke test renders every
 * area from `MENU` through it.
 */

const HTML_NS = "http://www.w3.org/1999/xhtml";
const SVG_NS = "http://www.w3.org/2000/svg";
const FRAGMENT_NODE = 11;
const TEXT_NODE = 3;
const ELEMENT_NODE = 1;

/** Elements that expose `.form` in the DOM. */
const FORM_OWNERS = new Set(["button", "fieldset", "input", "object", "output", "select", "textarea", "label"]);
/** Elements that expose `.labels`. */
const LABELABLES = new Set(["button", "input", "meter", "output", "progress", "select", "textarea", "label"]);
/** Elements that expose `.validity`. */
const VALIDATABLES = new Set(["button", "fieldset", "input", "object", "output", "select", "textarea"]);

export interface ShimValidity {
  readonly valid: boolean;
  readonly valueMissing: boolean;
  checkValidity(): boolean;
  reportValidity(): boolean;
  setCustomValidity(message: string): void;
}

const VALID: ShimValidity = Object.freeze({
  valid: true,
  valueMissing: false,
  checkValidity: () => true,
  reportValidity: () => true,
  setCustomValidity: () => undefined,
});

export interface ShimEvent {
  type?: string;
  data?: string;
  key?: string;
  target?: unknown;
  preventDefault?(): void;
  stopPropagation?(): void;
  stopImmediatePropagation?(): void;
}

export type ShimListener = (event: ShimEvent) => void;

export interface ShimResponse {
  readonly ok: boolean;
  readonly status: number;
  json(): Promise<unknown>;
  text(): Promise<string>;
}

export type ShimFetch = (input: string | URL, init?: Record<string, unknown>) => Promise<ShimResponse>;

function describeClass(node: ShimElement): string {
  return node.className;
}

class ShimClassList {
  constructor(private readonly owner: ShimElement) {}

  private tokens(): string[] {
    return describeClass(this.owner)
      .split(/\s+/)
      .filter((token) => token.length > 0);
  }

  private write(tokens: string[]): void {
    this.owner.className = tokens.join(" ");
  }

  add(...tokens: string[]): void {
    this.write([...new Set([...this.tokens(), ...tokens.filter((token) => token.length > 0)])]);
  }

  remove(...tokens: string[]): void {
    const drop = new Set(tokens);
    this.write(this.tokens().filter((token) => !drop.has(token)));
  }

  contains(token: string): boolean {
    return this.tokens().includes(token);
  }

  toggle(token: string, force?: boolean): boolean {
    const present = this.contains(token);
    const next = force === undefined ? !present : force;
    if (next && !present) this.add(token);
    if (!next && present) this.remove(token);
    return next;
  }

  toString(): string {
    return describeClass(this.owner);
  }
}

function matchesSimple(node: ShimElement, selector: string): boolean {
  if (node.nodeType !== ELEMENT_NODE) return false;
  const trimmed = selector.trim();
  if (trimmed.length === 0) return false;
  if (trimmed === "*") return true;
  if (trimmed.startsWith(".")) return node.classList.contains(trimmed.slice(1));
  const [tag, ...classes] = trimmed.split(".");
  if (tag !== undefined && tag.length > 0 && node.tag.toLowerCase() !== tag.toLowerCase()) return false;
  return classes.every((name) => name.length === 0 || node.classList.contains(name));
}

function matches(node: ShimElement, selector: string): boolean {
  return selector.split(",").some((part) => matchesSimple(node, part));
}

/** One element (or text node) with the small DOM surface the web areas use. */
export class ShimElement {
  readonly ownerDocument: ShimDocument;
  readonly nodeType: number;
  readonly namespaceURI: string;
  readonly tag: string;

  private _text = "";
  private _childNodes: ShimElement[] = [];
  private _className = "";
  private _attributes = new Map<string, string>();
  private _listeners = new Map<string, ShimListener[]>();
  private readonly _classList = new ShimClassList(this);

  parentNode: ShimElement | null = null;

  id = "";
  hidden = false;
  title = "";
  value = "";
  checked = false;
  disabled = false;
  selected = false;
  type = "";
  name = "";
  placeholder = "";
  htmlFor = "";
  href = "";
  src = "";
  alt = "";
  rows = 0;
  open = false;
  scrollTop = 0;
  readonly style: Record<string, unknown> = {};

  // Defined as getters in the constructor, for the tags whose DOM interface
  // carries them. `declare` keeps TypeScript aware without emitting a field.
  declare readonly control: ShimElement | null;
  declare readonly form: ShimElement | null;
  declare readonly labels: ShimElement[];
  declare readonly validity: ShimValidity;

  constructor(ownerDocument: ShimDocument, tag: string, namespaceURI = HTML_NS) {
    this.ownerDocument = ownerDocument;
    this.tag = tag;
    this.namespaceURI = namespaceURI;
    this.nodeType = tag === "#text" ? TEXT_NODE : tag === "#fragment" ? FRAGMENT_NODE : ELEMENT_NODE;

    if (this.nodeType !== ELEMENT_NODE) return;

    const name = tag.toLowerCase();
    if (name === "label") {
      defineReadonly(this, "control", () => this.controlForLabel());
    }
    if (FORM_OWNERS.has(name)) {
      defineReadonly(this, "form", () => this.formForElement());
    }
    if (LABELABLES.has(name)) {
      defineReadonly(this, "labels", () => this.labelsForElement());
    }
    if (VALIDATABLES.has(name)) {
      defineReadonly(this, "validity", () => VALID);
    }
  }

  get tagName(): string {
    return this.namespaceURI === SVG_NS ? this.tag : this.tag.toUpperCase();
  }

  get nodeName(): string {
    return this.tagName;
  }

  get isConnected(): boolean {
    let current: ShimElement | null = this;
    while (current !== null) {
      if (current === this.ownerDocument.documentElement) return true;
      current = current.parentNode;
    }
    return false;
  }

  get className(): string {
    return this._className;
  }

  set className(value: string) {
    this._className = String(value ?? "");
  }

  get classList(): ShimClassList {
    return this._classList;
  }

  get innerHTML(): string {
    return this._text;
  }

  set innerHTML(value: string) {
    this.textContent = String(value ?? "");
  }

  get textContent(): string {
    if (this.nodeType === TEXT_NODE) return this._text;
    return this._text + this._childNodes.map((child) => child.textContent).join("");
  }

  set textContent(value: string) {
    this._text = String(value ?? "");
    for (const child of this._childNodes) child.parentNode = null;
    this._childNodes = [];
  }

  get childNodes(): ShimElement[] {
    return [...this._childNodes];
  }

  get children(): ShimElement[] {
    return this._childNodes.filter((child) => child.nodeType === ELEMENT_NODE);
  }

  get firstChild(): ShimElement | null {
    return this._childNodes[0] ?? null;
  }

  get lastChild(): ShimElement | null {
    return this._childNodes[this._childNodes.length - 1] ?? null;
  }

  get parentElement(): ShimElement | null {
    return this.parentNode !== null && this.parentNode.nodeType === ELEMENT_NODE ? this.parentNode : null;
  }

  get scrollHeight(): number {
    return 0;
  }

  append(...items: (ShimElement | string)[]): void {
    for (const item of items) this.appendChild(item);
  }

  appendChild(item: ShimElement | string): ShimElement {
    const node = this.adopt(item);
    if (node.nodeType === FRAGMENT_NODE) {
      for (const child of node.childNodes) this.appendChild(child);
      return node;
    }
    node.parentNode = this;
    this._childNodes.push(node);
    return node;
  }

  prepend(...items: (ShimElement | string)[]): void {
    for (const item of [...items].reverse()) {
      const node = this.adopt(item);
      if (node.nodeType === FRAGMENT_NODE) {
        for (const child of [...node.childNodes].reverse()) this.insertBefore(child, this._childNodes[0] ?? null);
        continue;
      }
      node.parentNode = this;
      this._childNodes.unshift(node);
    }
  }

  insertBefore(item: ShimElement | string, reference: ShimElement | null): ShimElement {
    const node = this.adopt(item);
    if (reference === null) return this.appendChild(node);
    const index = this._childNodes.indexOf(reference);
    if (index === -1) return this.appendChild(node);
    node.parentNode = this;
    this._childNodes.splice(index, 0, node);
    return node;
  }

  removeChild(item: ShimElement): ShimElement {
    const index = this._childNodes.indexOf(item);
    if (index !== -1) this._childNodes.splice(index, 1);
    item.parentNode = null;
    return item;
  }

  replaceChildren(...items: (ShimElement | string)[]): void {
    for (const child of this._childNodes) child.parentNode = null;
    this._childNodes = [];
    this._text = "";
    this.append(...items);
  }

  remove(): void {
    this.parentNode?.removeChild(this);
  }

  contains(other: ShimElement | null): boolean {
    let current: ShimElement | null = other;
    while (current !== null) {
      if (current === this) return true;
      current = current.parentNode;
    }
    return false;
  }

  closest(selector: string): ShimElement | null {
    let current: ShimElement | null = this;
    while (current !== null) {
      if (matches(current, selector)) return current;
      current = current.parentNode;
    }
    return null;
  }

  matches(selector: string): boolean {
    return matches(this, selector);
  }

  querySelector(selector: string): ShimElement | null {
    return this.querySelectorAll(selector)[0] ?? null;
  }

  querySelectorAll(selector: string): ShimElement[] {
    const found: ShimElement[] = [];
    const visit = (node: ShimElement): void => {
      for (const child of node.children) {
        if (matches(child, selector)) found.push(child);
        visit(child);
      }
    };
    visit(this);
    return found;
  }

  setAttribute(name: string, value: string): void {
    this._attributes.set(name, String(value));
  }

  getAttribute(name: string): string | null {
    return this._attributes.get(name) ?? null;
  }

  hasAttribute(name: string): boolean {
    return this._attributes.has(name);
  }

  removeAttribute(name: string): void {
    this._attributes.delete(name);
  }

  addEventListener(type: string, listener: ShimListener, _options?: unknown): void {
    const list = this._listeners.get(type) ?? [];
    list.push(listener);
    this._listeners.set(type, list);
  }

  removeEventListener(type: string, listener: ShimListener): void {
    const list = this._listeners.get(type);
    if (list === undefined) return;
    this._listeners.set(
      type,
      list.filter((entry) => entry !== listener),
    );
  }

  dispatchEvent(event: ShimEvent): boolean {
    const type = event.type ?? "";
    for (const listener of this._listeners.get(type) ?? []) listener(event);
    return true;
  }

  /** A `<form>` convenience: the tests never submit, but boot must not crash. */
  requestSubmit(): void {
    this.dispatchEvent({ type: "submit", preventDefault: () => undefined });
  }

  setSelectionRange(): void {
    // A textarea in a document that has no selection.
  }

  scrollIntoView(): void {
    // The shim has no layout.
  }

  focus(): void {
    // The shim has no focus.
  }

  blur(): void {
    // The shim has no focus.
  }

  private adopt(item: ShimElement | string): ShimElement {
    if (typeof item === "string") {
      const node = new ShimElement(this.ownerDocument, "#text");
      node.textContent = item;
      return node;
    }
    return item;
  }

  private controlForLabel(): ShimElement | null {
    if (this.htmlFor.length > 0) {
      const byId = this.ownerDocument.getElementById(this.htmlFor);
      if (byId !== null) return byId;
    }
    return this.querySelector("input, select, textarea, button");
  }

  private formForElement(): ShimElement | null {
    let current = this.parentNode;
    while (current !== null) {
      if (current.tag.toLowerCase() === "form") return current;
      current = current.parentNode;
    }
    return null;
  }

  private labelsForElement(): ShimElement[] {
    const id = this.id;
    return this.ownerDocument
      .querySelectorAll("label")
      .filter((label) => (id.length > 0 && label.htmlFor === id) || label.control === this);
  }
}

function defineReadonly(node: ShimElement, name: string, get: () => unknown): void {
  Object.defineProperty(node, name, { get, configurable: true, enumerable: false });
}

class ShimStorage {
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

class ShimLocation {
  href: string;
  hash: string;

  constructor(href: string, hash: string) {
    this.href = href;
    this.hash = hash;
  }

  replace(next: string): void {
    this.hash = next.startsWith("#") ? next : `#/${next}`;
  }
}

export class ShimEventSource {
  static instances: ShimEventSource[] = [];

  readonly url: string;
  private readonly listeners = new Map<string, ShimListener[]>();

  constructor(url: string) {
    this.url = url;
    ShimEventSource.instances.push(this);
  }

  addEventListener(type: string, listener: ShimListener): void {
    const list = this.listeners.get(type) ?? [];
    list.push(listener);
    this.listeners.set(type, list);
  }

  removeEventListener(type: string, listener: ShimListener): void {
    const list = this.listeners.get(type);
    if (list === undefined) return;
    this.listeners.set(
      type,
      list.filter((entry) => entry !== listener),
    );
  }

  close(): void {
    // The tests keep the instance to deliver events by hand.
  }

  emit(type: string, data: unknown): void {
    const event: ShimEvent = { type, data: JSON.stringify(data) };
    for (const listener of this.listeners.get(type) ?? []) listener(event);
  }
}

export class ShimDocument {
  readonly documentElement: ShimElement;
  readonly body: ShimElement;
  defaultView!: ShimWindow;
  readyState = "complete";
  compatMode = "CSS1Compat";
  title = "";

  private readonly listeners = new Map<string, ShimListener[]>();

  constructor() {
    this.documentElement = new ShimElement(this, "html");
    this.body = new ShimElement(this, "body");
    this.documentElement.append(this.body);
  }

  attachWindow(window: ShimWindow): void {
    this.defaultView = window;
  }

  createElement(tag: string): ShimElement {
    return new ShimElement(this, tag);
  }

  createElementNS(namespace: string, tag: string): ShimElement {
    return new ShimElement(this, tag, namespace);
  }

  createTextNode(text: string): ShimElement {
    const node = new ShimElement(this, "#text");
    node.textContent = text;
    return node;
  }

  createDocumentFragment(): ShimElement {
    return new ShimElement(this, "#fragment");
  }

  getElementById(id: string): ShimElement | null {
    const visit = (node: ShimElement): ShimElement | null => {
      for (const child of node.children) {
        if (child.id === id) return child;
        const found = visit(child);
        if (found !== null) return found;
      }
      return null;
    };
    return visit(this.documentElement);
  }

  querySelector(selector: string): ShimElement | null {
    return this.documentElement.querySelector(selector);
  }

  querySelectorAll(selector: string): ShimElement[] {
    return this.documentElement.querySelectorAll(selector);
  }

  addEventListener(type: string, listener: ShimListener): void {
    const list = this.listeners.get(type) ?? [];
    list.push(listener);
    this.listeners.set(type, list);
  }

  removeEventListener(type: string, listener: ShimListener): void {
    const list = this.listeners.get(type);
    if (list === undefined) return;
    this.listeners.set(
      type,
      list.filter((entry) => entry !== listener),
    );
  }

  dispatchEvent(event: ShimEvent): boolean {
    for (const listener of this.listeners.get(event.type ?? "") ?? []) listener(event);
    return true;
  }
}

export interface ShimWindow {
  /**
   * Deliberately absent: `web/public/math.js` uses `window.document` to choose
   * between the browser's vendored KaTeX and the installed package. A Node
   * process cannot resolve `/vendor/katex/…`, so the page runs here with the
   * installed package, the same path the existing tests take.
   */
  readonly document?: ShimDocument;
  readonly location: ShimLocation;
  readonly localStorage: ShimStorage;
  readonly EventSource: typeof ShimEventSource;
  fetch: ShimFetch;
  confirm(message: string): boolean;
  matchMedia(query: string): { matches: boolean };
  addEventListener(type: string, listener: ShimListener): void;
  removeEventListener(type: string, listener: ShimListener): void;
  dispatchEvent(event: ShimEvent): boolean;
}

class BrowserWindow implements ShimWindow {
  readonly location: ShimLocation;
  readonly localStorage = new ShimStorage();
  readonly EventSource = ShimEventSource;
  fetch: ShimFetch;

  private readonly listeners = new Map<string, ShimListener[]>();

  constructor(location: ShimLocation, fetchImpl: ShimFetch) {
    this.location = location;
    this.fetch = fetchImpl;
  }

  confirm(): boolean {
    return false;
  }

  matchMedia(): { matches: boolean } {
    return { matches: false };
  }

  addEventListener(type: string, listener: ShimListener): void {
    const list = this.listeners.get(type) ?? [];
    list.push(listener);
    this.listeners.set(type, list);
  }

  removeEventListener(type: string, listener: ShimListener): void {
    const list = this.listeners.get(type);
    if (list === undefined) return;
    this.listeners.set(
      type,
      list.filter((entry) => entry !== listener),
    );
  }

  dispatchEvent(event: ShimEvent): boolean {
    for (const listener of this.listeners.get(event.type ?? "") ?? []) listener(event);
    return true;
  }
}

export interface DomShim {
  readonly document: ShimDocument;
  readonly window: ShimWindow;
}

export interface CreateDomOptions {
  /** The page URL, token included. */
  href?: string;
  /** The initial hash. */
  hash?: string;
  /** The page's `fetch`; the default answers 404. */
  fetch?: ShimFetch;
}

async function missingRoute(): Promise<ShimResponse> {
  return {
    ok: false,
    status: 404,
    json: async () => ({}),
    text: async () => "",
  };
}

/** Creates one document/window pair with the read-only DOM properties in place. */
export function createDom(options: CreateDomOptions = {}): DomShim {
  ShimEventSource.instances = [];
  const document = new ShimDocument();
  const location = new ShimLocation(options.href ?? "http://127.0.0.1/?t=test-token", options.hash ?? "#/estudar");
  const window = new BrowserWindow(location, options.fetch ?? missingRoute);
  document.attachWindow(window);
  return { document, window };
}

/**
 * Publishes the shim as the page globals before the area modules are imported.
 * They read `window` and `document` at import time (the token suffix) and at
 * render time (every DOM call).
 */
export function installDom(dom: DomShim): void {
  const globals = globalThis as unknown as Record<string, unknown>;
  globals.document = dom.document;
  globals.window = dom.window;
  globals.location = dom.window.location;
  globals.EventSource = dom.window.EventSource;
  globals.localStorage = dom.window.localStorage;
  globals.fetch = dom.window.fetch;
}
