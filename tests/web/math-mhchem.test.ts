/**
 * S-170 — chemistry in KaTeX and the vendored mhchem contrib.
 *
 * `\ce{…}` and `\pu{…}` come from the `mhchem` extension that ships inside the
 * `katex` package; no new dependency and no network. The first test renders
 * through the same module the page uses. The last test proves the browser can
 * load that contrib from the KaTeX prefix, with the session token propagated to
 * its relative import, and nowhere else.
 */
import assert from "node:assert/strict";
import { chmodSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { request as httpRequest } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, it } from "node:test";

import { type RunningWebServer, startWebServer } from "../../web/server.ts";

class FakeNode {
  tag: string | null;
  nodeType: number;
  textContent = "";
  className = "";
  innerHTML = "";
  style: Record<string, string> = {};
  children: FakeNode[] = [];

  constructor(tag: string | null, nodeType = 1) {
    this.tag = tag;
    this.nodeType = nodeType;
  }

  append(...nodes: FakeNode[]): void {
    for (const node of nodes) this.children.push(node);
  }

  appendChild(node: FakeNode): void {
    this.children.push(node);
  }

  addEventListener(): void {
    // The tests never click a KaTeX node.
  }

  setAttribute(): void {
    // Attributes are irrelevant to the math path.
  }
}

interface FakeDocument {
  createElement(tag: string): FakeNode;
  createTextNode(text: string): FakeNode;
  createDocumentFragment(): FakeNode;
}

interface MathModule {
  renderMath(text: string, doc?: FakeDocument): FakeNode;
}

const MATH_URL = new URL("../../web/public/math.js", import.meta.url).href;

function fakeDocument(): FakeDocument {
  return {
    createElement(tag: string): FakeNode {
      return new FakeNode(tag);
    },
    createTextNode(text: string): FakeNode {
      const node = new FakeNode(null, 3);
      node.textContent = text;
      return node;
    },
    createDocumentFragment(): FakeNode {
      return new FakeNode(null, 11);
    },
  };
}

function all(node: FakeNode): FakeNode[] {
  return [node, ...node.children.flatMap((child) => all(child))];
}

function byClass(node: FakeNode, className: string): FakeNode[] {
  return all(node).filter((child) => child.className.split(/\s+/).includes(className));
}

const FAKE_PI = `#!/usr/bin/env node
let buffer = "";
process.stdin.setEncoding("utf8");
process.stdin.on("data", (chunk) => {
  buffer += chunk;
  let newline = buffer.indexOf("\\n");
  while (newline !== -1) {
    const line = buffer.slice(0, newline);
    buffer = buffer.slice(newline + 1);
    if (line.trim().length > 0) handle(line);
    newline = buffer.indexOf("\\n");
  }
});
process.stdin.on("end", () => process.exit(0));

function handle(line) {
  const command = JSON.parse(line);
  if (command.type !== "prompt") return;
  process.stdout.write(
    JSON.stringify({ id: command.id, type: "response", command: "prompt", success: true, data: { disposition: "started" } }) + "\\n",
  );
}
`;

interface RawResponse {
  status: number;
  headers: Record<string, string | string[] | undefined>;
  body: Buffer;
}

function httpGet(origin: string, path: string, token: string): Promise<RawResponse> {
  return new Promise((resolve, reject) => {
    const request = httpRequest(
      new URL(path, origin),
      { method: "GET", headers: { "X-Learning-OS-Token": token } },
      (response) => {
        const chunks: Buffer[] = [];
        response.on("data", (chunk: Buffer) => chunks.push(chunk));
        response.on("end", () =>
          resolve({
            status: response.statusCode ?? 0,
            headers: response.headers,
            body: Buffer.concat(chunks),
          }),
        );
      },
    );
    request.setTimeout(10_000, () => request.destroy(new Error("request timed out")));
    request.on("error", reject);
    request.end();
  });
}

async function start(fixture: { dataDir: string; workspace: string; profileDir: string }): Promise<RunningWebServer> {
  const fakePi = join(fixture.dataDir, "fake-pi.mjs");
  writeFileSync(fakePi, FAKE_PI, "utf8");
  chmodSync(fakePi, 0o755);
  return startWebServer({
    port: 0,
    workspace: fixture.workspace,
    dataDir: fixture.dataDir,
    profileDir: fixture.profileDir,
    piBin: fakePi,
  });
}

describe("S-170 — mhchem in KaTeX", () => {
  it("\\ce{H2O} renders with a subscript 2", async () => {
    const math = (await import(MATH_URL)) as MathModule;
    const { document: doc } = { document: fakeDocument() };

    const fragment = math.renderMath("Água: $\\ce{H2O}$.", doc);
    const [katexNode] = byClass(fragment, "math-inline");
    assert.ok(katexNode, "inline chemistry becomes a KaTeX node");
    assert.doesNotMatch(katexNode.innerHTML, /katex-error/, "mhchem understood \\ce");
    assert.match(katexNode.innerHTML, /<msub>/, "the 2 is a subscript");
    assert.match(katexNode.innerHTML, /<mn>2<\/mn>/);
    assert.match(katexNode.innerHTML, />H</);
    assert.match(katexNode.innerHTML, />O</);

    const units = math.renderMath("$\\pu{123 kJ mol-1}$", doc);
    const [unitsNode] = byClass(units, "math-inline");
    assert.ok(unitsNode);
    assert.doesNotMatch(unitsNode.innerHTML, /katex-error/, "mhchem understood \\pu");
  });

  it("the contrib path is served under the katex prefix only", async () => {
    const dataDir = mkdtempSync(join(tmpdir(), "learning-os-s170-katex-"));
    try {
      const workspace = join(dataDir, "workspace");
      const profileDir = join(dataDir, "profile");
      mkdirSync(workspace, { recursive: true });
      mkdirSync(profileDir, { recursive: true });

      const running = await start({ dataDir, workspace, profileDir });
      try {
        const origin = `http://127.0.0.1:${running.port}`;
        const contrib = await httpGet(origin, "/vendor/katex/contrib/mhchem.mjs", running.token);
        assert.equal(contrib.status, 200, "the contrib is vendored under the KaTeX prefix");
        assert.equal(contrib.headers["content-type"], "text/javascript; charset=utf-8");
        const source = contrib.body.toString("utf8");
        assert.match(source, /mhchem/i, "the mhchem extension is what the browser receives");
        assert.ok(
          source.includes(`../katex.mjs?t=${running.token}`),
          "the relative import carries the session token, so the browser can load it",
        );

        const outside = await httpGet(origin, "/vendor/katex/%2e%2e/package.json", running.token);
        assert.equal(outside.status, 404, "the prefix never escapes the vendored dist folder");

        const wrongToken = await httpGet(origin, "/vendor/katex/contrib/mhchem.mjs", "not-the-token");
        assert.equal(wrongToken.status, 401, "the contrib uses the same token check as every asset");
      } finally {
        await running.close();
      }
    } finally {
      rmSync(dataDir, { recursive: true, force: true });
    }
  });
});
