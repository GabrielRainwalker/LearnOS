/**
 * S-220 — design-rule assertions for rendered area fixtures.
 *
 * The area specs call `assertDesignRules(root, { area })` on the DOM their
 * fixture view rendered (through the S-178 shim or a browser-like fake). It
 * fails on the rules of V3.6 §4 that can be checked mechanically:
 *
 * - raw ids/codes, ISO timestamps and dot-decimal money in visible text;
 * - more than one primary action inside a `.card`;
 * - a native `<select>` that did not come from `ui.js`;
 * - an empty-state message with no action next to it.
 */
import assert from "node:assert/strict";

interface NodeLike {
  tag?: unknown;
  tagName?: unknown;
  nodeName?: unknown;
  nodeType?: unknown;
  className?: unknown;
  classList?: { contains?(token: string): boolean };
  textContent?: unknown;
  text?: unknown;
  data?: unknown;
  children?: unknown;
  childNodes?: unknown;
  parentNode?: unknown;
  parentElement?: unknown;
  attrs?: unknown;
  attributes?: { get?(name: string): unknown };
  getAttribute?(name: string): string | null;
  hasAttribute?(name: string): boolean;
}

export interface DesignRulesOptions {
  area: string;
}

function asNode(value: unknown): NodeLike | null {
  return value !== null && typeof value === "object" ? (value as NodeLike) : null;
}

function tagOf(node: NodeLike): string {
  const value = node.tag ?? node.tagName ?? node.nodeName ?? "";
  return typeof value === "string" ? value.toLowerCase() : "";
}

function isTextNode(node: NodeLike): boolean {
  return node.nodeType === 3 || tagOf(node) === "#text";
}

function childrenOf(node: NodeLike): unknown[] {
  if (Array.isArray(node.children)) return node.children;
  if (Array.isArray(node.childNodes)) return node.childNodes;
  return [];
}

function attrOf(node: NodeLike, name: string): string | null {
  if (typeof node.getAttribute === "function") {
    const value = node.getAttribute(name);
    if (typeof value === "string") return value;
  }
  if (typeof node.hasAttribute === "function" && node.hasAttribute(name)) return "";
  const attrs = asNode(node.attrs);
  if (attrs !== null) {
    const value = (attrs as Record<string, unknown>)[name];
    if (typeof value === "string") return value;
  }
  if (node.attributes !== undefined && node.attributes !== null && typeof node.attributes.get === "function") {
    const value = node.attributes.get(name);
    if (typeof value === "string") return value;
  }
  return null;
}

function classesOf(node: NodeLike): string[] {
  const name = typeof node.className === "string" ? node.className : (attrOf(node, "class") ?? "");
  return name.split(/\s+/).filter((token) => token.length > 0);
}

function hasClass(node: NodeLike, name: string): boolean {
  return classesOf(node).includes(name);
}

function textOf(node: NodeLike): string {
  if (typeof node.textContent === "string") return node.textContent;
  if (typeof node.text === "string") return node.text;
  if (typeof node.data === "string") return node.data;
  return childrenOf(node)
    .map((child) => {
      if (typeof child === "string") return child;
      const childNode = asNode(child);
      return childNode === null ? "" : textOf(childNode);
    })
    .join("");
}

function parentOf(node: NodeLike): NodeLike | null {
  return asNode(node.parentElement) ?? asNode(node.parentNode);
}

function allNodes(root: unknown): NodeLike[] {
  const node = asNode(root);
  if (node === null) return [];
  const found: NodeLike[] = [node];
  for (const child of childrenOf(node)) {
    const childNode = asNode(child);
    if (childNode !== null && !isTextNode(childNode)) found.push(...allNodes(childNode));
  }
  return found;
}

function collectText(value: unknown, skip: (node: NodeLike) => boolean, out: string[]): void {
  if (typeof value === "string") {
    out.push(value);
    return;
  }
  const node = asNode(value);
  if (node === null) return;
  if (isTextNode(node)) {
    out.push(textOf(node));
    return;
  }
  if (skip(node)) return;
  const children = childrenOf(node);
  const full = textOf(node);
  if (children.length === 0) {
    if (full.length > 0) out.push(full);
    return;
  }
  let remaining = full;
  for (const child of children) {
    const childNode = asNode(child);
    const childFull = typeof child === "string" ? child : childNode === null ? "" : textOf(childNode);
    if (childFull.length > 0) {
      const index = remaining.indexOf(childFull);
      if (index !== -1) {
        if (index > 0) out.push(remaining.slice(0, index));
        collectText(child, skip, out);
        remaining = remaining.slice(index + childFull.length);
        continue;
      }
    }
    collectText(child, skip, out);
  }
  if (remaining.length > 0) out.push(remaining);
}

function isTechnical(node: NodeLike): boolean {
  const classes = classesOf(node);
  if (classes.includes("technical-entries") || classes.includes("technical")) return true;
  if (attrOf(node, "data-technical") !== null) return true;
  const label = attrOf(node, "aria-label");
  if (label !== null && label.toLowerCase().includes("detalhes técnicos")) return true;
  if (tagOf(node) === "details" && textOf(node).toLowerCase().includes("detalhes técnicos")) return true;
  return false;
}

function isPrimaryAction(node: NodeLike): boolean {
  const classes = classesOf(node);
  if (classes.includes("button--primary") || classes.includes("btn--primary")) return true;
  return classes.includes("area-action") && classes.includes("primary");
}

function isAction(node: NodeLike): boolean {
  const tag = tagOf(node);
  if (tag === "button" || isPrimaryAction(node)) return true;
  if (tag === "a" && (attrOf(node, "href") !== null || attrOf(node, "role") === "button")) return true;
  if (tag === "input") {
    const type = attrOf(node, "type") ?? "";
    if (type === "button" || type === "submit") return true;
  }
  const classes = classesOf(node);
  if (classes.includes("btn") || classes.includes("button") || classes.includes("area-action")) return true;
  return attrOf(node, "role") === "button";
}

const RAW_WORD = /[A-Za-z0-9]+(?:_[A-Za-z0-9]+)+/g;
const KEBAB_ID = /\b[a-z][a-z0-9]*(?:-[a-z0-9]+)+\b/g;
const RAW_CODES =
  /\b(?:sem_modelo|sem_acesso|sem_execucao|sem_selecao|closed_production|new_item_execution|later_retrieval|unlabelled_selection)\b/g;
const ISO_DATE = /\d{4}-\d{2}-\d{2}T\d{2}:/g;
const DOT_MONEY = /US\$ ?\d+\.\d/g;
const EMPTY_PHRASE =
  /\b(?:nenhum|nenhuma|nada|vazi[oa]|sem\s+(?:dados|itens|fontes|notas|tentativas|registros|questões|perguntas|capítulos|conteúdo))\b/iu;

function snippet(text: string): string {
  const compact = text.replace(/\s+/g, " ").trim();
  return compact.length > 80 ? `${compact.slice(0, 77)}…` : compact;
}

function matchesOf(text: string, pattern: RegExp, filter?: (match: string) => boolean): string[] {
  const found: string[] = [];
  for (const match of text.matchAll(new RegExp(pattern.source, pattern.flags))) {
    if (match[0].length === 0) continue;
    if (filter !== undefined && !filter(match[0])) continue;
    found.push(match[0]);
  }
  return found;
}

/**
 * Asserts the V3.6 §4 design rules over the rendered DOM of an area fixture.
 */
export function assertDesignRules(root: unknown, options: DesignRulesOptions): void {
  const area = options?.area ?? "unknown";
  const violations: string[] = [];
  const rootNode = asNode(root);

  const visibleTexts: string[] = [];
  collectText(root, (node) => isTechnical(node) || tagOf(node) === "code", visibleTexts);
  const visibleText = visibleTexts.join(" ");

  const rawWords = [
    ...matchesOf(visibleText, RAW_WORD),
    ...matchesOf(visibleText, KEBAB_ID, (match) => /\d/.test(match)),
    ...matchesOf(visibleText, RAW_CODES),
  ];
  if (rawWords.length > 0) {
    violations.push(`raw id or internal code in visible text: ${[...new Set(rawWords)].join(", ")}`);
  }

  const iso = matchesOf(visibleText, ISO_DATE);
  if (iso.length > 0) violations.push(`ISO timestamp in visible text: ${[...new Set(iso)].join(", ")}`);

  const money = matchesOf(visibleText, DOT_MONEY);
  if (money.length > 0) violations.push(`dot-decimal money in visible text: ${[...new Set(money)].join(", ")}`);

  const nodes = allNodes(root);
  for (const card of nodes) {
    if (!hasClass(card, "card")) continue;
    const primary = allNodes(card)
      .slice(1)
      .filter((node) => isPrimaryAction(node));
    if (primary.length > 1) {
      violations.push(`more than one primary action in a card (${primary.length}): "${snippet(textOf(card))}"`);
    }
  }

  for (const node of nodes) {
    if (tagOf(node) !== "select") continue;
    if (!hasClass(node, "select")) {
      violations.push("native <select> not built by ui.js");
    }
  }

  for (const node of nodes) {
    if (tagOf(node) === "code" || tagOf(node) === "pre" || tagOf(node) === "#text") continue;
    const classes = classesOf(node);
    const text = textOf(node).trim();
    if (text.length === 0) continue;
    const explicitEmpty = classes.some((token) => token.includes("empty"));
    const isNote = classes.includes("area-note") || explicitEmpty;
    const looksEmpty = EMPTY_PHRASE.test(text);
    if (!((isNote && (explicitEmpty || looksEmpty)) || ((tagOf(node) === "p" || tagOf(node) === "li") && looksEmpty))) {
      continue;
    }
    const container = parentOf(node) ?? rootNode;
    const containerNodes = container === null ? [] : allNodes(container);
    const hasAction = containerNodes.some((candidate) => candidate !== node && isAction(candidate));
    if (!hasAction) {
      violations.push(`empty-state message with no action next to it: "${snippet(text)}"`);
    }
  }

  if (violations.length > 0) {
    assert.fail(`design rules failed for ${area}:\n- ${violations.join("\n- ")}`);
  }
}
