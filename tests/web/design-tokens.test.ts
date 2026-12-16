/**
 * S-253 — the approved V3.7 "editorial calmo" design is the source of truth
 * for the look.
 *
 * These tests read the static board in `docs/design/v3.7/Tipografia.dc.html`
 * and compare the values with the custom properties in `web/public/app.css`,
 * so the site cannot slowly drift away from the design again. They also check
 * the local font files, the shared components and the one-way theme migration
 * (`system` → `light`).
 */
import assert from "node:assert/strict";
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { get as httpGet } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, it } from "node:test";
import { fileURLToPath } from "node:url";

import { startWebServer } from "../../web/server.ts";

const DESIGN_BOARD = new URL("../../docs/design/v3.7/Tipografia.dc.html", import.meta.url);
const APP_CSS = new URL("../../web/public/app.css", import.meta.url);
const COMPONENTS_CSS = new URL("../../web/public/components.css", import.meta.url);
const FONTS_CSS = new URL("../../web/public/fonts.css", import.meta.url);

function designHtml(): string {
  return readFileSync(DESIGN_BOARD, "utf8");
}

function designColors(): Set<string> {
  const values = new Set<string>();
  for (const match of designHtml().matchAll(/#[0-9a-fA-F]{6}/g)) values.add((match[0] ?? "").toLowerCase());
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

const FAKE_PI = `#!/usr/bin/env node
// Fake Pi RPC endpoint: stays alive so the web server boots. The font routes
// never reach Pi.
process.stdin.resume();
process.stdin.on("end", () => process.exit(0));
`;

interface Fetched {
  status: number;
  headers: Record<string, string | string[] | undefined>;
  text: string;
  body: Buffer;
}

function fetchPath(origin: string, path: string): Promise<Fetched> {
  return new Promise((resolve, reject) => {
    const request = httpGet(new URL(path, origin), (response) => {
      const chunks: Buffer[] = [];
      response.on("data", (chunk: Buffer) => chunks.push(chunk));
      response.on("end", () => {
        const body = Buffer.concat(chunks);
        resolve({
          status: response.statusCode ?? 0,
          headers: response.headers,
          text: body.toString("utf8"),
          body,
        });
      });
    });
    request.setTimeout(10_000, () => request.destroy(new Error("request timed out")));
    request.on("error", reject);
  });
}

describe("S-253 — design fidelity tokens", () => {
  it("colours and the type scale match docs/design/v3.7/Tipografia.dc.html", () => {
    const css = readFileSync(APP_CSS, "utf8");
    const root = tokens(cssBlock(css, ":root"));
    const components = readFileSync(COMPONENTS_CSS, "utf8");
    const colors = designColors();
    const html = designHtml().toLowerCase();

    const palette: Record<string, string> = {
      paper: "#f7f3ea",
      surface: "#fffdf8",
      "surface-muted": "#f1ebdf",
      hover: "#ece5d7",
      ink: "#1d2024",
      "text-muted": "#5e6168",
      label: "#6b6e74",
      accent: "#2a4a73",
      "on-accent": "#ffffff",
      "accent-soft": "#e6ecf3",
      warning: "#8a4b0f",
      "warning-bg": "#f5e7d0",
      ok: "#2f6b4f",
      "ok-bg": "#eaf2ec",
      rule: "#e0d8c8",
      "card-border": "#e6decf",
      "control-border": "#dcd3c2",
      "input-border": "#cfc5b2",
    };
    for (const [name, value] of Object.entries(palette)) {
      assert.equal(root[name], value, `--${name} matches the V3.7 palette`);
    }
    for (const name of [
      "paper",
      "surface",
      "ink",
      "text-muted",
      "label",
      "accent",
      "warning",
      "warning-bg",
      "ok",
      "rule",
    ]) {
      assert.ok(colors.has(root[name] ?? ""), `the board uses the --${name} colour`);
    }

    const typeScale: Record<string, string> = {
      "text-title": "34px",
      "text-highlight": "30px",
      "text-section": "24px",
      "text-reading": "19px",
      "text-ui": "15px",
      "text-small": "14px",
      "text-label": "12px",
    };
    for (const [name, value] of Object.entries(typeScale)) {
      assert.equal(root[name], value, `--${name} matches the V3.7 type scale`);
    }
    for (const size of ["34px", "30px", "24px", "19px", "15px", "12px"]) {
      assert.ok(html.includes(size), `the board shows ${size} type`);
    }

    assert.match(root["font-serif"] ?? "", /^"newsreader"/, "Newsreader sets titles");
    assert.match(root["font-sans"] ?? "", /^"instrument sans"/, "Instrument Sans sets the interface");
    assert.match(cssBlock(css, "header h1"), /font-size:\s*var\(--text-title\)/);
    assert.match(cssBlock(css, "header h1"), /font-weight:\s*500/);
    assert.match(cssBlock(css, "header h1"), /letter-spacing:\s*-0\.015em/);
    assert.match(cssBlock(css, ".message.tutor"), /font-size:\s*var\(--text-reading\)/);
    assert.match(cssBlock(css, ".message.tutor"), /line-height:\s*1\.6/);
    assert.match(css, /font-variant-numeric:\s*tabular-nums/);

    const card = cssBlock(components, ".card");
    assert.match(card, /background:\s*var\(--surface\)/);
    assert.match(card, /border:\s*1px solid var\(--card-border\)/);
    assert.match(card, /border-radius:\s*var\(--radius-lg\)/);
    assert.match(card, /padding:\s*var\(--card-padding\)/);
    assert.ok(Number.parseInt(root["card-padding"] ?? "", 10) >= 26, "cards pad 26-30 px");
    assert.ok(Number.parseInt(root["card-padding"] ?? "", 10) <= 30, "cards pad 26-30 px");

    const primary = cssBlock(components, ".btn-primary");
    assert.match(primary, /background:\s*var\(--accent\)/);
    assert.match(primary, /color:\s*var\(--on-accent\)/);
    assert.match(primary, /font-weight:\s*600/);
    assert.match(primary, /min-height:\s*46px/);
    assert.match(primary, /border-radius:\s*var\(--radius-md\)/);
    const secondary = cssBlock(components, ".btn-secondary");
    assert.match(secondary, /background:\s*var\(--surface\)/);
    assert.match(secondary, /border:\s*1px solid var\(--control-border\)/);
    const quiet = cssBlock(components, ".btn-quiet");
    assert.match(quiet, /background:\s*transparent/);
    assert.match(quiet, /min-height:\s*44px/);
    assert.match(components, /\.btn-quiet:hover[\s\S]*?text-decoration:\s*underline/);

    const ruleList = cssBlock(components, ".rule-list > *");
    assert.match(ruleList, /border-top:\s*1px solid var\(--rule\)/);
    assert.doesNotMatch(ruleList, /background|border-radius|box-shadow/, "rule-list items have no box");
    const kicker = cssBlock(components, ".kicker");
    assert.match(kicker, /color:\s*var\(--label\)/);
    assert.match(kicker, /font-size:\s*var\(--text-label\)/);
    assert.match(kicker, /font-weight:\s*600/);
    assert.match(kicker, /letter-spacing:\s*0\.1em/);
    assert.match(kicker, /text-transform:\s*uppercase/);
    const menuLabel = cssBlock(components, ".menu-group-label");
    assert.match(menuLabel, /color:\s*var\(--label\)/);
    assert.match(menuLabel, /text-transform:\s*uppercase/);
    const tabs = cssBlock(components, ".tabs");
    assert.match(tabs, /border-bottom:\s*1px solid var\(--rule\)/);
    const tab = cssBlock(components, ".tab");
    assert.match(tab, /border-bottom:\s*2px solid transparent/);
    assert.match(components, /\.tab\.active[\s\S]*?border-bottom-color:\s*var\(--accent\)/);
  });

  it("Newsreader and Instrument Sans are declared with local woff2 files and OFL notices", () => {
    const css = readFileSync(FONTS_CSS, "utf8");
    const directory = fileURLToPath(new URL("../../web/public/", import.meta.url));
    const faces = [...css.matchAll(/@font-face\s*\{([\s\S]*?)\}/g)].map((match) => match[1] ?? "");
    assert.equal(faces.length, 7, "four Newsreader faces and three Instrument Sans weights");

    interface ExpectedFace {
      family: string;
      style: string;
      weight: string;
      file: string;
    }
    const expected: ExpectedFace[] = [
      { family: "Newsreader", style: "normal", weight: "400", file: "Newsreader-400.woff2" },
      { family: "Newsreader", style: "normal", weight: "500", file: "Newsreader-500.woff2" },
      { family: "Newsreader", style: "normal", weight: "600", file: "Newsreader-600.woff2" },
      { family: "Newsreader", style: "italic", weight: "400", file: "Newsreader-400-italic.woff2" },
      { family: "Instrument Sans", style: "normal", weight: "400", file: "InstrumentSans-400.woff2" },
      { family: "Instrument Sans", style: "normal", weight: "500", file: "InstrumentSans-500.woff2" },
      { family: "Instrument Sans", style: "normal", weight: "600", file: "InstrumentSans-600.woff2" },
    ];

    const declared = faces.map((face) => {
      const family = /font-family:\s*"([^"]+)"/.exec(face)?.[1] ?? "";
      const style = /font-style:\s*([^;]+);/.exec(face)?.[1]?.trim() ?? "";
      const weight = /font-weight:\s*(\d+)/.exec(face)?.[1] ?? "";
      const url = /url\("?([^")]+)"?\)/.exec(face)?.[1] ?? "";
      assert.match(face, /font-display:\s*swap/, `${family} ${weight} swaps in`);
      assert.match(face, /format\("woff2"\)/, `${family} ${weight} is a woff2 face`);
      assert.ok(!url.startsWith("http"), `${family} ${weight} is served locally`);

      const file = url.split("/").at(-1) ?? "";
      const bytes = readFileSync(`${directory}fonts/${file}`);
      assert.equal(bytes.subarray(0, 4).toString("latin1"), "wOF2", `${file} is a real woff2 file`);
      return { family, style, weight, file };
    });

    for (const face of expected) {
      assert.ok(
        declared.some(
          (found) =>
            found.family === face.family &&
            found.style === face.style &&
            found.weight === face.weight &&
            found.file === face.file,
        ),
        `${face.family} ${face.style} ${face.weight} names ${face.file}`,
      );
    }

    assert.doesNotMatch(css, /https?:\/\//, "no CDN font in the stylesheet");
    for (const license of ["OFL-Newsreader.txt", "OFL-InstrumentSans.txt"]) {
      const text = readFileSync(`${directory}fonts/${license}`, "utf8");
      assert.match(text, /SIL OPEN FONT LICENSE/i, `${license} ships beside the fonts`);
    }
    for (const removed of [
      "Inter-400.woff2",
      "Inter-500.woff2",
      "Inter-600.woff2",
      "SourceSerif4-400.woff2",
      "SourceSerif4-600.woff2",
      "OFL-Inter.txt",
      "OFL-SourceSerif4.txt",
    ]) {
      assert.equal(existsSync(`${directory}fonts/${removed}`), false, `${removed} is gone`);
    }

    const html = readFileSync(new URL("../../web/public/index.html", import.meta.url), "utf8");
    assert.match(html, /\.\/fonts\.css/);
    assert.ok(
      html.indexOf("./fonts.css") < html.indexOf("./app.css"),
      "fonts.css loads before the styles that use the families",
    );
    assert.doesNotMatch(html, /fonts\.(?:googleapis|gstatic)\.com/, "the page works offline");
  });

  it("the old token names still resolve as aliases", () => {
    const css = readFileSync(APP_CSS, "utf8");
    for (const [selector, theme] of [
      [":root", "light"],
      ['[data-theme="dark"]', "dark"],
    ] as const) {
      const palette = tokens(cssBlock(css, selector));
      assert.equal(palette.bg, palette.paper, `${theme}: --bg resolves to --paper`);
      assert.equal(palette.text, palette.ink, `${theme}: --text resolves to --ink`);
      assert.equal(palette.muted, palette["text-muted"], `${theme}: --muted resolves to --text-muted`);
      assert.equal(palette.border, palette.rule, `${theme}: --border resolves to --rule`);
    }
  });

  it("the dark theme defines every light token", () => {
    const css = readFileSync(APP_CSS, "utf8");
    const light = tokens(cssBlock(css, ":root"));
    const dark = tokens(cssBlock(css, '[data-theme="dark"]'));
    const isColor = (value: string | undefined): boolean => /^#[0-9a-f]{3,8}$/i.test(value ?? "");
    const lightColors = Object.keys(light).filter((name) => isColor(light[name]));
    assert.ok(lightColors.length >= 20, "the light theme exposes the full palette");
    for (const name of lightColors) {
      assert.ok(isColor(dark[name]), `dark theme defines --${name}`);
    }

    const expectedDark: Record<string, string> = {
      paper: "#16181b",
      surface: "#1e2125",
      rule: "#33373d",
      ink: "#ece6da",
      "text-muted": "#a7abb1",
      accent: "#8fb0d6",
      "on-accent": "#10233a",
      warning: "#e8c58a",
      ok: "#8cc7a6",
    };
    for (const [name, value] of Object.entries(expectedDark)) {
      assert.equal(dark[name], value, `dark --${name} matches the V3.7 palette`);
    }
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

  it("the served fonts.css gives every url() the token and each woff2 answers 200", async () => {
    const root = mkdtempSync(join(tmpdir(), "learning-os-fonts-"));
    const workspace = join(root, "workspace");
    mkdirSync(workspace, { recursive: true });
    const fakePi = join(root, "fake-pi.mjs");
    writeFileSync(fakePi, FAKE_PI, "utf8");
    chmodSync(fakePi, 0o755);

    const running = await startWebServer({
      port: 0,
      workspace,
      dataDir: join(root, "data"),
      profileDir: join(root, "profile"),
      piBin: fakePi,
    });
    try {
      const origin = `http://127.0.0.1:${running.port}`;
      assert.equal((await fetchPath(origin, "/fonts.css")).status, 401, "the stylesheet still needs the token");

      const served = await fetchPath(origin, `/fonts.css?t=${running.token}`);
      assert.equal(served.status, 200);
      assert.equal(served.headers["content-type"], "text/css; charset=utf-8");

      const urls = [...served.text.matchAll(/url\(\s*["']?([^"')]+)["']?\s*\)/g)].map((match) => match[1] ?? "");
      assert.equal(urls.length, 7, "four Newsreader faces and three Instrument Sans weights");

      const directory = fileURLToPath(new URL("../../web/public/fonts/", import.meta.url));
      const available = new Set(readdirSync(directory));
      for (const raw of urls) {
        assert.match(raw, /^\.\/fonts\/[A-Za-z0-9-]+\.woff2\?t=/, `${raw} carries the token`);
        const target = new URL(raw, origin);
        const file = target.pathname.split("/").at(-1) ?? "";
        assert.ok(available.has(file), `${file} lives in web/public/fonts/`);
        const font = await fetchPath(origin, `${target.pathname}${target.search}`);
        assert.equal(font.status, 200, `${raw} answers with the token`);
        assert.equal(font.headers["content-type"], "font/woff2");
        assert.equal(font.body.subarray(0, 4).toString("latin1"), "wOF2", `${file} is a real woff2 file`);
      }

      const licence = await fetchPath(origin, `/fonts/OFL-Newsreader.txt?t=${running.token}`);
      assert.equal(licence.status, 404, "only woff2 is served from the fonts folder");
      const traversal = await fetchPath(origin, `/fonts/..%2findex.html?t=${running.token}`);
      assert.equal(traversal.status, 404, "the font route cannot escape its folder");
    } finally {
      await running.close();
      rmSync(root, { recursive: true, force: true });
    }
  });
});
