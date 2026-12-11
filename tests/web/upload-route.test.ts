/**
 * S-198 — the generic upload route.
 *
 * Every dropped file reaches `<data>/inbox/<yyyymmdd-hhmmss>-<sanitised name>`
 * through one token-gated route; the route refuses a kind it does not know, a
 * body above 300 MB and a request without the session token. The inbox is
 * pruned at start: an old file that no source names as its origin is removed.
 */
import assert from "node:assert/strict";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readdirSync, rmSync, utimesSync, writeFileSync } from "node:fs";
import { request as httpRequest, type IncomingHttpHeaders, type IncomingMessage } from "node:http";
import { connect } from "node:net";
import { tmpdir } from "node:os";
import { basename, join } from "node:path";
import { after, before, describe, it } from "node:test";

import { SqliteEvidenceStore } from "../../src/state/evidence-store.ts";
import { MAX_UPLOAD_BYTES, type RunningWebServer, startWebServer } from "../../web/server.ts";

const FAKE_PI = `#!/usr/bin/env node
process.stdin.resume();
process.stdin.on("end", () => process.exit(0));
`;

interface JsonResponse {
  status: number;
  headers: IncomingHttpHeaders;
  body: Record<string, unknown>;
  text: string;
}

let tempDir = "";
let workspace = "";
let fakePi = "";

before(() => {
  tempDir = mkdtempSync(join(tmpdir(), "learning-os-s198-upload-"));
  workspace = join(tempDir, "workspace");
  mkdirSync(workspace, { recursive: true });
  fakePi = join(tempDir, "fake-pi.mjs");
  writeFileSync(fakePi, FAKE_PI, "utf8");
  chmodSync(fakePi, 0o755);
});

after(() => {
  rmSync(tempDir, { recursive: true, force: true });
});

function freshData(name: string): { dataDir: string; profileDir: string } {
  const dataDir = mkdtempSync(join(tempDir, `${name}-data-`));
  const profileDir = join(dataDir, "profile");
  mkdirSync(profileDir, { recursive: true });
  return { dataDir, profileDir };
}

async function start(dataDir: string, profileDir: string): Promise<RunningWebServer> {
  return startWebServer({ port: 0, workspace, dataDir, profileDir, piBin: fakePi });
}

function jsonRequest(
  origin: string,
  path: string,
  options: { method?: string; token?: string; body?: unknown } = {},
): Promise<JsonResponse> {
  return new Promise((resolve, reject) => {
    const headers: Record<string, string> = {};
    if (options.token !== undefined) headers["X-Learning-OS-Token"] = options.token;
    if (options.body !== undefined) headers["Content-Type"] = "application/json";
    const request = httpRequest(
      new URL(path, origin),
      { method: options.method ?? "GET", headers },
      (response: IncomingMessage) => {
        const chunks: Buffer[] = [];
        response.on("data", (chunk: Buffer) => chunks.push(chunk));
        response.on("end", () => {
          const text = Buffer.concat(chunks).toString("utf8");
          let body: Record<string, unknown> = {};
          try {
            body = text.length > 0 ? (JSON.parse(text) as Record<string, unknown>) : {};
          } catch {
            body = {};
          }
          resolve({ status: response.statusCode ?? 0, headers: response.headers, body, text });
        });
      },
    );
    request.setTimeout(5_000, () => request.destroy(new Error("request timed out")));
    request.on("error", reject);
    request.end(options.body === undefined ? undefined : JSON.stringify(options.body));
  });
}

const PDF_BYTES = Buffer.from("%PDF-1.4\nS-198 test pdf\n%%EOF\n");

describe("S-198 — the generic upload route", () => {
  it("a pdf upload lands in the data inbox with a sanitised name", async () => {
    const { dataDir, profileDir } = freshData("pdf");
    const running = await start(dataDir, profileDir);
    try {
      const response = await jsonRequest(`http://127.0.0.1:${running.port}`, "/api/upload", {
        method: "POST",
        token: running.token,
        body: { name: "Meu Livro (2).PDF", kind: "pdf", base64: PDF_BYTES.toString("base64") },
      });

      assert.equal(response.status, 200);
      const path = response.body["path"];
      assert.equal(typeof path, "string");
      const file = String(path);
      assert.ok(existsSync(file), "the route wrote the file");
      assert.equal(join(dataDir, "inbox"), join(file, ".."), "the file is inside <data>/inbox");
      assert.match(basename(file), /^\d{8}-\d{6}-meu-livro-2\.pdf$/u, "the timestamp prefixes a sanitised file name");
      assert.deepEqual(readdirSync(join(dataDir, "inbox")), [basename(file)]);
    } finally {
      await running.close();
    }
  });

  it("an unknown kind is refused with 415", async () => {
    const { dataDir, profileDir } = freshData("kind");
    const running = await start(dataDir, profileDir);
    try {
      const response = await jsonRequest(`http://127.0.0.1:${running.port}`, "/api/upload", {
        method: "POST",
        token: running.token,
        body: { name: "programa.exe", kind: "exe", base64: Buffer.from("MZ").toString("base64") },
      });
      assert.equal(response.status, 415);
      assert.equal(response.body["error"], "tipo de arquivo não aceito");
      assert.ok(!existsSync(join(dataDir, "inbox")), "nothing was written");
    } finally {
      await running.close();
    }
  });

  it("an upload without the session token is refused", async () => {
    const { dataDir, profileDir } = freshData("token");
    const running = await start(dataDir, profileDir);
    try {
      const response = await jsonRequest(`http://127.0.0.1:${running.port}`, "/api/upload", {
        method: "POST",
        body: { name: "livro.pdf", kind: "pdf", base64: PDF_BYTES.toString("base64") },
      });
      assert.equal(response.status, 401);
      assert.ok(!existsSync(join(dataDir, "inbox")), "an unauthorised upload writes nothing");
    } finally {
      await running.close();
    }
  });

  it("a file above 300 MB is refused before it is written", async () => {
    const { dataDir, profileDir } = freshData("size");
    const running = await start(dataDir, profileDir);
    try {
      const status = await rawStatus(
        running.port,
        `POST /api/upload?t=${encodeURIComponent(running.token)} HTTP/1.1\r\n` +
          `Host: 127.0.0.1:${running.port}\r\n` +
          "Content-Type: application/json\r\n" +
          `Content-Length: ${MAX_UPLOAD_BYTES * 2}\r\n` +
          "Connection: close\r\n\r\n",
      );
      assert.equal(status, 413, "the declared body is larger than 300 MB");
      assert.ok(!existsSync(join(dataDir, "inbox")), "nothing was written before the refusal");
    } finally {
      await running.close();
    }
  });

  it("inbox files older than 30 days and unreferenced are pruned at start", async () => {
    const { dataDir, profileDir } = freshData("prune");
    const inbox = join(dataDir, "inbox");
    mkdirSync(inbox, { recursive: true });

    const oldUnreferenced = join(inbox, "20260101-000000-velho.pdf");
    const oldReferenced = join(inbox, "20260101-000001-livro.pdf");
    const recent = join(inbox, "20261211-120000-novo.pdf");
    for (const file of [oldUnreferenced, oldReferenced, recent]) writeFileSync(file, PDF_BYTES);
    const old = new Date(Date.now() - 40 * 24 * 60 * 60 * 1000);
    utimesSync(oldUnreferenced, old, old);
    utimesSync(oldReferenced, old, old);

    const store = new SqliteEvidenceStore(join(profileDir, "evidence.sqlite"));
    try {
      store.addSource({
        sourceId: "livro",
        hash: "hash-livro",
        role: "primary",
        authority: 1,
        lineage: "independent",
        origin: basename(oldReferenced),
      });
    } finally {
      store.close();
    }

    const running = await start(dataDir, profileDir);
    try {
      assert.equal(existsSync(oldUnreferenced), false, "the old unreferenced file is gone");
      assert.equal(existsSync(oldReferenced), true, "a source still names this file");
      assert.equal(existsSync(recent), true, "a recent file survives");
    } finally {
      await running.close();
    }
  });
});

/** Sends raw headers and reads the status line; used for the oversized body. */
function rawStatus(port: number, headers: string): Promise<number> {
  return new Promise((resolve, reject) => {
    const socket = connect(port, "127.0.0.1");
    let text = "";
    const timer = setTimeout(() => {
      socket.destroy();
      reject(new Error("raw request timed out"));
    }, 5_000);
    socket.on("connect", () => socket.write(headers));
    socket.on("data", (chunk: Buffer) => {
      text += chunk.toString("utf8");
      const match = /^HTTP\/1\.[01]\s+(\d{3})/u.exec(text);
      if (match?.[1] === undefined) return;
      clearTimeout(timer);
      socket.destroy();
      resolve(Number(match[1]));
    });
    socket.on("error", (error) => {
      clearTimeout(timer);
      reject(error);
    });
    socket.on("close", () => {
      clearTimeout(timer);
      const match = /^HTTP\/1\.[01]\s+(\d{3})/u.exec(text);
      if (match?.[1] !== undefined) resolve(Number(match[1]));
      else reject(new Error(`no status line in '${text.slice(0, 80)}'`));
    });
  });
}
