/**
 * S-142 — the V3.2 shell: menu order, hash routing, theme and placeholder areas.
 *
 * The shell is a plain ES module. These tests load it in Node with a tiny fake
 * document (the same style as `tests/web/app.test.ts`) and read `app.css` for
 * the token pairs, so no browser and no network are needed.
 */
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { describe, it } from "node:test";

interface MenuEntry {
  id: string;
  label: string;
  href: string;
}

interface Route {
  area: string;
  tab: string | null;
}

interface FakeNode {
  tag: string;
  className: string;
  textContent: string;
  href: string;
  attrs: Record<string, string>;
  children: FakeNode[];
  append(...nodes: FakeNode[]): void;
  replaceChildren(...nodes: FakeNode[]): void;
  setAttribute(name: string, value: string): void;
}

interface FakeStorage {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
}

interface FakeDocument {
  documentElement: FakeNode;
  defaultView: {
    localStorage: FakeStorage;
    matchMedia(query: string): { matches: boolean };
  };
  createElement(tag: string): FakeNode;
}

interface ShellModule {
  MENU: MenuEntry[];
  THEME_KEY: string;
  THEMES: string[];
  routeFor(hash: string): Route;
  renderMenu(nav: FakeNode, activeId?: string | null, doc?: FakeDocument): FakeNode;
  applyTheme(choice?: string | null, doc?: FakeDocument): string;
}

interface PlaceholderModule {
  AREA_ID: string;
  PLACEHOLDER_SPEC: string;
  render(body: FakeNode, doc?: FakeDocument): FakeNode;
}

const SHELL_URL = new URL("../../web/public/shell.js", import.meta.url).href;
const CSS_URL = new URL("../../web/public/app.css", import.meta.url);

function fakeNode(tag: string): FakeNode {
  return {
    tag,
    className: "",
    textContent: "",
    href: "",
    attrs: {},
    children: [],
    append(...nodes: FakeNode[]): void {
      this.children.push(...nodes);
    },
    replaceChildren(...nodes: FakeNode[]): void {
      this.children = nodes;
    },
    setAttribute(name: string, value: string): void {
      this.attrs[name] = value;
    },
  };
}

function fakeDocument(options: { prefersDark?: boolean; readThrows?: boolean } = {}): {
  document: FakeDocument;
  values: Map<string, string>;
} {
  const values = new Map<string, string>();
  const document: FakeDocument = {
    documentElement: fakeNode("html"),
    defaultView: {
      localStorage: {
        getItem(key: string): string | null {
          if (options.readThrows === true) throw new Error("storage unavailable");
          return values.get(key) ?? null;
        },
        setItem(key: string, value: string): void {
          values.set(key, value);
        },
      },
      matchMedia(query: string): { matches: boolean } {
        return { matches: query.includes("dark") && options.prefersDark === true };
      },
    },
    createElement(tag: string): FakeNode {
      return fakeNode(tag);
    },
  };
  return { document, values };
}

function textOf(node: FakeNode): string {
  return [node.textContent, ...node.children.map(textOf)].join(" ");
}

function luminance(hex: string): number {
  const value = hex.replace("#", "");
  const channels = [0, 2, 4].map((offset) => Number.parseInt(value.slice(offset, offset + 2), 16) / 255);
  const linear = channels.map((channel) => (channel <= 0.03928 ? channel / 12.92 : ((channel + 0.055) / 1.055) ** 2.4));
  return 0.2126 * (linear[0] ?? 0) + 0.7152 * (linear[1] ?? 0) + 0.0722 * (linear[2] ?? 0);
}

function contrast(first: string, second: string): number {
  const a = luminance(first);
  const b = luminance(second);
  return (Math.max(a, b) + 0.05) / (Math.min(a, b) + 0.05);
}

function tokens(block: string): Record<string, string> {
  const parsed: Record<string, string> = {};
  for (const match of block.matchAll(/--([\w-]+):\s*(#[0-9a-fA-F]{6})\s*;/g)) {
    const name = match[1];
    const value = match[2];
    if (name !== undefined && value !== undefined) parsed[name] = value;
  }
  return parsed;
}

function cssBlock(css: string, selector: string): string {
  const start = css.indexOf(selector);
  assert.notEqual(start, -1, `missing ${selector} in app.css`);
  const open = css.indexOf("{", start);
  const close = css.indexOf("}", open);
  return css.slice(open + 1, close);
}

describe("S-142 — web shell", () => {
  it("the menu lists the V3.2 areas in order with Configurações last", async () => {
    const shell = (await import(SHELL_URL)) as ShellModule;
    assert.deepEqual(
      shell.MENU.map((entry) => entry.id),
      [
        "inicio",
        "estudar",
        "biblioteca",
        "aprofundar",
        "concursos",
        "idiomas",
        "percursos",
        "revisoes",
        "progresso",
        "caderno",
        "config",
      ],
    );
    assert.equal(shell.MENU.at(-1)?.label, "Configurações");

    const { document } = fakeDocument();
    const nav = fakeNode("nav");
    shell.renderMenu(nav, "estudar", document);
    assert.equal(nav.children.length, shell.MENU.length);
    assert.equal(nav.children[0]?.href, "#/inicio");
    assert.equal(nav.children[1]?.attrs["aria-current"], "page");
    assert.match(nav.children.at(-1)?.className ?? "", /menu-link-bottom/);
  });

  it("routeFor parses area and sub-tab from the hash", async () => {
    const shell = (await import(SHELL_URL)) as ShellModule;
    assert.deepEqual(shell.routeFor("#/concursos/provas"), { area: "concursos", tab: "provas" });
    assert.deepEqual(shell.routeFor("#/biblioteca/capitulos"), { area: "biblioteca", tab: "capitulos" });
    assert.deepEqual(shell.routeFor("#/progresso"), { area: "progresso", tab: null });
    assert.deepEqual(shell.routeFor(""), { area: "estudar", tab: null });
    assert.deepEqual(shell.routeFor("#/nao-existe"), { area: "estudar", tab: null });
  });

  it("old provas hashes redirect to the concursos area", async () => {
    const shell = (await import(SHELL_URL)) as ShellModule;
    for (const hash of ["#/provas", "#/provas/perfis", "#/provas/simulados"]) {
      const route = shell.routeFor(hash);
      assert.equal(route.area, "concursos", `${hash} lands in Concursos`);
      assert.equal(route.tab, "provas");
    }
    assert.deepEqual(shell.routeFor("#/provas/bancos"), shell.routeFor("#/concursos/provas"));
  });

  it("applyTheme sets data-theme and falls back to system when storage throws", async () => {
    const shell = (await import(SHELL_URL)) as ShellModule;

    const dark = fakeDocument({ prefersDark: true });
    assert.equal(shell.applyTheme("dark", dark.document), "dark");
    assert.equal(dark.document.documentElement.attrs["data-theme"], "dark");
    assert.equal(dark.values.get(shell.THEME_KEY), "dark");

    assert.equal(shell.applyTheme("light", dark.document), "light");
    assert.equal(dark.document.documentElement.attrs["data-theme"], "light");
    assert.equal(dark.values.get(shell.THEME_KEY), "light");

    assert.equal(shell.applyTheme("system", dark.document), "dark");
    assert.equal(dark.document.documentElement.attrs["data-theme"], "dark");
    assert.equal(dark.values.get(shell.THEME_KEY), "system");

    // A storage that throws on read means "system", which follows the media query.
    const broken = fakeDocument({ prefersDark: true, readThrows: true });
    assert.equal(shell.applyTheme(undefined, broken.document), "dark");
    assert.equal(broken.document.documentElement.attrs["data-theme"], "dark");
  });

  it("both themes meet AA contrast for text and controls", () => {
    const css = readFileSync(CSS_URL, "utf8");
    const light = tokens(cssBlock(css, ":root"));
    const dark = tokens(cssBlock(css, '[data-theme="dark"]'));

    const textPairs: [string, string][] = [
      ["ink", "paper"],
      ["ink", "surface"],
      ["text-muted", "paper"],
      ["text-muted", "surface"],
    ];
    const controlPairs: [string, string][] = [
      ["on-accent", "accent"],
      ["accent", "paper"],
      ["ink", "surface-muted"],
    ];

    for (const [name, palette] of [
      ["light", light],
      ["dark", dark],
    ] as const) {
      for (const [foreground, background] of textPairs) {
        const first = palette[foreground];
        const second = palette[background];
        assert.ok(first !== undefined && second !== undefined, `${name}: missing ${foreground}/${background}`);
        assert.ok(contrast(first, second) >= 4.5, `${name}: ${foreground} on ${background} must reach 4.5:1`);
      }
      for (const [foreground, background] of controlPairs) {
        const first = palette[foreground];
        const second = palette[background];
        assert.ok(first !== undefined && second !== undefined, `${name}: missing ${foreground}/${background}`);
        assert.ok(contrast(first, second) >= 3, `${name}: control ${foreground} on ${background} must reach 3:1`);
      }
    }
  });

  it("areas without a screen render the em breve placeholder", async () => {
    const { document } = fakeDocument();
    const areas: [string, string][] = [
      ["inicio", "S-147"],
      ["aprofundar", "S-160"],
      ["idiomas", "S-158"],
      ["caderno", "S-150"],
    ];
    for (const [file, spec] of areas) {
      const module = (await import(
        new URL(`../../web/public/areas/${file}.js`, import.meta.url).href
      )) as PlaceholderModule;
      assert.equal(module.AREA_ID, file);
      const body = fakeNode("div");
      module.render(body, document);
      const text = textOf(body);
      assert.match(text, /em breve/i, `${file} says "em breve"`);
      assert.ok(text.includes(spec), `${file} names the spec that fills it`);
    }
  });
});
