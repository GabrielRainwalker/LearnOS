/**
 * S-191 — the approved V3.2 design is the source of truth for the look.
 *
 * These tests read the static boards in `docs/design/v3.2/*.dc.html` and compare
 * the values with the custom properties in `web/public/app.css`, so the site
 * cannot slowly drift away from the design again. They also check the local
 * font files and the one-way theme migration (`system` → `light`).
 */
import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { describe, it } from "node:test";
import { fileURLToPath } from "node:url";

const DESIGN_DIR = new URL("../../docs/design/v3.2/", import.meta.url);
const APP_CSS = new URL("../../web/public/app.css", import.meta.url);
const COMPONENTS_CSS = new URL("../../web/public/components.css", import.meta.url);
const FONTS_CSS = new URL("../../web/public/fonts.css", import.meta.url);

function designFiles(): string[] {
  const directory = fileURLToPath(DESIGN_DIR);
  return readdirSync(directory)
    .filter((name) => name.endsWith(".dc.html"))
    .map((name) => readFileSync(`${directory}${name}`, "utf8"));
}

function designPixels(property: string): Set<number> {
  const values = new Set<number>();
  const pattern = new RegExp(`${property}\\s*:\\s*(\\d+)px`, "gi");
  for (const html of designFiles()) {
    for (const match of html.matchAll(pattern)) {
      const value = Number(match[1]);
      if (Number.isSafeInteger(value)) values.add(value);
    }
  }
  return values;
}

function designColors(): Set<string> {
  const values = new Set<string>();
  for (const html of designFiles()) {
    for (const match of html.matchAll(/#[0-9a-fA-F]{6}/g)) values.add((match[0] ?? "").toLowerCase());
  }
  return values;
}

function allDesignPixels(): Set<number> {
  const values = new Set<number>();
  for (const html of designFiles()) {
    for (const match of html.matchAll(/(\d+)px/g)) {
      const value = Number(match[1]);
      if (Number.isSafeInteger(value)) values.add(value);
    }
  }
  return values;
}

function cssBlock(css: string, selector: string): string {
  const start = css.indexOf(selector);
  assert.notEqual(start, -1, `missing ${selector}`);
  const open = css.indexOf("{", start);
  const close = css.indexOf("}", open);
  assert.ok(open !== -1 && close !== -1, `unterminated ${selector}`);
  return css.slice(open + 1, close);
}

function tokens(css: string): Record<string, string> {
  const parsed: Record<string, string> = {};
  for (const match of css.matchAll(/--([\w-]+):\s*([^;]+);/g)) {
    const name = match[1];
    const value = (match[2] ?? "").trim().toLowerCase();
    if (name !== undefined) parsed[name] = value;
  }
  return parsed;
}

interface FakeNode {
  attrs: Record<string, string>;
  setAttribute(name: string, value: string): void;
}

interface FakeDocument {
  documentElement: FakeNode;
  defaultView: {
    localStorage: {
      getItem(key: string): string | null;
      setItem(key: string, value: string): void;
    };
    matchMedia(query: string): { matches: boolean };
  };
}

interface ShellModule {
  THEME_KEY: string;
  THEMES: string[];
  applyTheme(choice?: string | null, doc?: FakeDocument): string;
  migrateTheme(doc?: FakeDocument): string | null;
  storedThemeChoice(doc?: FakeDocument): string;
}

function fakeThemeDocument(options: { prefersDark?: boolean; stored?: string | null } = {}): {
  document: FakeDocument;
  values: Map<string, string>;
} {
  const values = new Map<string, string>();
  if (options.stored !== undefined && options.stored !== null) {
    // The key is filled after the module is imported, so the helper receives it too.
    values.set("learning-os.theme", options.stored);
  }
  const document: FakeDocument = {
    documentElement: {
      attrs: {},
      setAttribute(name: string, value: string): void {
        this.attrs[name] = value;
      },
    },
    defaultView: {
      localStorage: {
        getItem(key: string): string | null {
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
  };
  return { document, values };
}

describe("S-191 — design fidelity tokens", () => {
  it("type scale, radii, button height and primary color match the design files", () => {
    const css = readFileSync(APP_CSS, "utf8");
    const root = tokens(cssBlock(css, ":root"));
    const fontSizes = designPixels("font-size");
    const radii = designPixels("border-radius");
    const minHeights = designPixels("min-height");
    const colors = designColors();
    const everyPixel = allDesignPixels();

    const typeScale: Record<string, number> = {
      "text-xs": 12,
      "text-sm": 13,
      "text-base": 14,
      "text-md": 15,
      "text-lg": 17,
      "text-xl": 20,
      title: 26,
    };
    for (const [name, size] of Object.entries(typeScale)) {
      assert.equal(root[name], `${size}px`, `--${name} keeps the design size`);
      assert.ok(fontSizes.has(size), `the design boards use ${size}px type`);
    }

    const shape: Record<string, number> = {
      "radius-xs": 6,
      "radius-sm": 8,
      "radius-md": 10,
      "radius-lg": 14,
    };
    for (const [name, size] of Object.entries(shape)) {
      assert.equal(root[name], `${size}px`, `--${name} keeps the design radius`);
      assert.ok(radii.has(size), `the design boards use a ${size}px radius`);
    }

    const spacing: Record<string, number> = {
      "space-1": 4,
      "space-2": 8,
      "space-3": 12,
      "space-4": 16,
      "space-5": 24,
      "space-6": 32,
    };
    for (const [name, size] of Object.entries(spacing)) {
      assert.equal(root[name], `${size}px`, `--${name} keeps the design spacing`);
      assert.ok(everyPixel.has(size), `the design boards use ${size}px spacing`);
    }

    assert.ok(minHeights.has(44), "the boards use 44px controls");
    assert.equal(root["card-padding"], "22px", "the design's card padding");
    assert.ok(everyPixel.has(22), "the boards pad cards with 22px");

    assert.equal(root["accent"], "#2f5d8a", "the design's primary colour");
    assert.equal(root["on-accent"], "#ffffff", "white text on the primary button");
    assert.equal(root["card-border"], "#e5e0d5", "the design's card border");
    assert.ok(colors.has(root["accent"] ?? ""), "the design boards use the primary colour");
    assert.ok(colors.has(root["on-accent"] ?? ""), "the design boards use white on the primary button");
    assert.ok(colors.has(root["card-border"] ?? ""), "the design boards use the card border");

    // The sizes above only matter if the components read the tokens.
    const app = readFileSync(APP_CSS, "utf8");
    const components = readFileSync(COMPONENTS_CSS, "utf8");
    assert.match(cssBlock(app, "header h1"), /font-size:\s*var\(--title\)/);
    assert.match(cssBlock(components, ".card"), /border-radius:\s*var\(--radius-lg\)/);
    assert.match(cssBlock(components, ".card"), /padding:\s*var\(--card-padding\)/);
    assert.match(cssBlock(components, ".btn"), /min-height:\s*44px/);
    assert.equal(root["control-height"], "44px", "the design's control height");
    assert.match(cssBlock(components, ".list-row"), /min-height:\s*var\(--control-height\)/);
    assert.match(cssBlock(components, ".btn"), /border-radius:\s*var\(--radius-md\)/);
    assert.match(cssBlock(components, ".btn--primary"), /background:\s*var\(--accent\)/);
    assert.match(cssBlock(components, ".btn--primary"), /color:\s*var\(--on-accent\)/);
  });

  it("Inter and Source Serif 4 are declared with local woff2 files", () => {
    const css = readFileSync(FONTS_CSS, "utf8");
    const directory = fileURLToPath(new URL("../../web/public/", import.meta.url));
    const faces = [...css.matchAll(/@font-face\s*\{([\s\S]*?)\}/g)].map((match) => match[1] ?? "");
    assert.equal(faces.length, 5, "three Inter weights and two Source Serif 4 weights");

    const expected = new Map([
      [
        "Inter",
        new Map([
          ["400", "Inter-400.woff2"],
          ["500", "Inter-500.woff2"],
          ["600", "Inter-600.woff2"],
        ]),
      ],
      [
        "Source Serif 4",
        new Map([
          ["400", "SourceSerif4-400.woff2"],
          ["600", "SourceSerif4-600.woff2"],
        ]),
      ],
    ]);

    for (const face of faces) {
      const family = /font-family:\s*"([^"]+)"/.exec(face)?.[1] ?? "";
      const weight = /font-weight:\s*(\d+)/.exec(face)?.[1] ?? "";
      const url = /url\("?([^")]+)"?\)/.exec(face)?.[1] ?? "";
      assert.match(face, /font-display:\s*swap/, `${family} ${weight} swaps in`);
      assert.match(face, /format\("woff2"\)/, `${family} ${weight} is a woff2 face`);
      assert.ok(!url.startsWith("http"), `${family} ${weight} is served locally`);

      const file = url.split("/").at(-1) ?? "";
      assert.equal(file, expected.get(family)?.get(weight), `${family} ${weight} names its local file`);
      const bytes = readFileSync(`${directory}fonts/${file}`);
      assert.equal(bytes.subarray(0, 4).toString("latin1"), "wOF2", `${file} is a real woff2 file`);
    }

    assert.doesNotMatch(css, /https?:\/\//, "no CDN font in the stylesheet");
    for (const license of ["OFL-Inter.txt", "OFL-SourceSerif4.txt"]) {
      const text = readFileSync(`${directory}fonts/${license}`, "utf8");
      assert.match(text, /SIL OPEN FONT LICENSE/i, `${license} ships beside the fonts`);
    }

    const html = readFileSync(new URL("../../web/public/index.html", import.meta.url), "utf8");
    assert.match(html, /\.\/fonts\.css/);
    assert.ok(
      html.indexOf("./fonts.css") < html.indexOf("./app.css"),
      "fonts.css loads before the styles that use the families",
    );
    assert.doesNotMatch(html, /fonts\.(?:googleapis|gstatic)\.com/, "the page works offline");
  });

  it("the default theme is light and a stored system choice migrates once", async () => {
    const shell = (await import(new URL("../../web/public/shell.js", import.meta.url).href)) as ShellModule;

    const fresh = fakeThemeDocument({ prefersDark: true });
    assert.equal(shell.applyTheme(undefined, fresh.document), "light", "no choice means claro");
    assert.equal(fresh.document.documentElement.attrs["data-theme"], "light");
    assert.equal(fresh.values.get(shell.THEME_KEY), "light");

    const old = fakeThemeDocument({ prefersDark: true, stored: "system" });
    assert.equal(shell.migrateTheme(old.document), "light", "the old system choice becomes claro");
    assert.equal(old.values.get(shell.THEME_KEY), "light");
    assert.equal(shell.applyTheme(undefined, old.document), "light");

    // After the migration, choosing "igual ao sistema" is respected.
    assert.equal(shell.applyTheme("system", old.document), "dark");
    assert.equal(old.values.get(shell.THEME_KEY), "system");
    assert.equal(shell.migrateTheme(old.document), null, "the migration runs once");
    assert.equal(old.values.get(shell.THEME_KEY), "system");
    assert.equal(shell.storedThemeChoice(old.document), "system");
    assert.equal(shell.applyTheme(undefined, old.document), "dark");
  });
});
