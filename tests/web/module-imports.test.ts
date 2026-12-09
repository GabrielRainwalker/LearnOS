/**
 * S-173 — the web page loads on a real browser again.
 *
 * Static files require the session token (S-110), so a native ES import of a
 * sibling (`import "./x.js"`) asks the server for a file without the token and
 * receives 401. The areas now import every sibling dynamically with the token
 * suffix, exactly as `app.js` already did.
 *
 * The first test reads `web/public` from disk and forbids the static form. The
 * other two start the real server with a fake Pi and walk the module graph the
 * way a browser does: each import URL is requested as written in the source, so
 * an import that forgot the token fails with 401.
 */
import assert from "node:assert/strict";
import { chmodSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, relative } from "node:path";
import { after, before, describe, it } from "node:test";
import { fileURLToPath } from "node:url";

import { type RunningWebServer, startWebServer } from "../../web/server.ts";

const PUBLIC_DIR = fileURLToPath(new URL("../../web/public/", import.meta.url));

/** A Pi stand-in: the tests only read static files, so it just drains stdin. */
const FAKE_PI = `#!/usr/bin/env node
process.stdin.resume();
process.stdin.on("data", () => {});
process.stdin.on("end", () => process.exit(0));
`;

/**
 * A static `import … from "./x.js"` or `export … from "../x.js"`, plus the
 * side-effect form `import "./x.js"`. It only matches a declaration at the
 * start of a line, so prose and dynamic `import(…)` calls never match.
 */
const STATIC_RELATIVE_IMPORT = /(?:^|\n)[ \t]*(?:import|export)\s+(?:[^;\n]*?\bfrom\s+)?["'](\.{1,2}\/[^"']+)["']/g;

function modulesUnder(dir: string): string[] {
  const files: string[] = [];
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const path = join(dir, entry.name);
    if (entry.isDirectory()) files.push(...modulesUnder(path));
    else if (entry.isFile() && entry.name.endsWith(".js")) files.push(path);
  }
  return files;
}

/** A specifier the browser resolves as a URL; a bare package name is skipped. */
function isModulePath(specifier: string): boolean {
  return (
    specifier.startsWith("./") ||
    specifier.startsWith("../") ||
    specifier.startsWith("/") ||
    specifier.startsWith("http://") ||
    specifier.startsWith("https://")
  );
}

/** The literal URL prefix of an import specifier, ignoring the token variable. */
function referenceUrls(source: string, base: URL, token: string): URL[] {
  const urls: URL[] = [];

  for (const match of source.matchAll(STATIC_RELATIVE_IMPORT)) {
    const specifier = match[1];
    if (specifier === undefined) continue;
    // Fetched exactly as written: a relative import without a token must fail.
    urls.push(new URL(specifier, base));
  }

  for (const match of source.matchAll(/\bimport\s*\(\s*`([^`]*)`\s*\)/g)) {
    const template = match[1];
    if (template === undefined) continue;
    const interpolation = template.indexOf("${");
    const literal = interpolation === -1 ? template : template.slice(0, interpolation);
    if (!isModulePath(literal)) continue;
    const url = new URL(literal, base);
    // The browser evaluates `${MODULE_SUFFIX}` (and the KaTeX equivalent) to
    // the page token. A template without interpolation is fetched unchanged.
    if (interpolation !== -1) url.searchParams.set("t", token);
    urls.push(url);
  }

  for (const match of source.matchAll(/\bimport\s*\(\s*["']([^"']+)["']\s*\)/g)) {
    const specifier = match[1];
    if (specifier !== undefined && isModulePath(specifier)) urls.push(new URL(specifier, base));
  }

  return urls;
}

/** Fetches every module reachable from the page, following imports as written. */
async function loadModuleGraph(origin: string, token: string): Promise<Map<string, number>> {
  const queue: URL[] = [new URL(`/?t=${token}`, origin)];
  const statuses = new Map<string, number>();

  while (queue.length > 0) {
    const url = queue.shift();
    if (url === undefined) break;
    if (statuses.has(url.pathname)) continue;

    const response = await fetch(url);
    statuses.set(url.pathname, response.status);
    assert.equal(response.status, 200, `${url.pathname} must load with the token, got ${response.status}`);
    const source = await response.text();
    queue.push(...referenceUrls(source, url, token));
  }

  return statuses;
}

describe("S-173 — module imports carry the session token", () => {
  let tempDir = "";
  let running: RunningWebServer | null = null;

  before(async () => {
    tempDir = mkdtempSync(join(tmpdir(), "learning-os-modules-"));
    const workspace = join(tempDir, "workspace");
    const profileDir = join(tempDir, "profile");
    mkdirSync(workspace, { recursive: true });
    mkdirSync(profileDir, { recursive: true });
    const fakePi = join(tempDir, "fake-pi.mjs");
    writeFileSync(fakePi, FAKE_PI, "utf8");
    chmodSync(fakePi, 0o755);
    running = await startWebServer({
      port: 0,
      workspace,
      dataDir: tempDir,
      profileDir,
      piBin: fakePi,
    });
  });

  after(async () => {
    if (running !== null) await running.close();
    rmSync(tempDir, { recursive: true, force: true });
  });

  it("no module under web/public has a static relative import", () => {
    const offenders: string[] = [];
    for (const file of modulesUnder(PUBLIC_DIR)) {
      const source = readFileSync(file, "utf8");
      for (const match of source.matchAll(STATIC_RELATIVE_IMPORT)) {
        offenders.push(`${relative(PUBLIC_DIR, file)}: ${match[0].trim()}`);
      }
    }
    assert.deepEqual(offenders, [], "import siblings with a token-suffixed dynamic import");
  });

  it("the whole module graph loads through the server with the token", async () => {
    assert.ok(running !== null, "the server must be running");
    const statuses = await loadModuleGraph(`http://127.0.0.1:${running.port}`, running.token);

    for (const path of [
      "/module-suffix.js",
      "/math.js",
      "/notify.js",
      "/shell.js",
      "/areas/caderno.js",
      "/areas/inicio.js",
      "/areas/config.js",
    ]) {
      assert.ok(statuses.has(path), `${path} must be reachable from the page`);
      assert.equal(statuses.get(path), 200, `${path} must answer 200`);
    }
  });

  it("a module request without the token is still refused", async () => {
    assert.ok(running !== null, "the server must be running");
    const origin = `http://127.0.0.1:${running.port}`;
    for (const path of ["/app.js", "/module-suffix.js", "/areas/caderno.js"]) {
      const response = await fetch(new URL(path, origin));
      assert.equal(response.status, 401, `${path} must stay behind the token gate`);
    }
  });
});
