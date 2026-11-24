/**
 * Local web server for Learning_OS (S-110).
 *
 * It binds 127.0.0.1 only, requires a random session token on every request
 * (query `t` or `X-Learning-OS-Token`) and rejects foreign `Host` headers as a
 * DNS-rebinding guard. The browser never reaches SQLite or the harness: every
 * action goes through Pi in RPC mode, so the same hooks, tools and refusals as
 * the TUI apply.
 *
 * Routes in this spec:
 * - POST /api/input  {text} -> RPC prompt, 202/503;
 * - GET  /api/events        -> Server-Sent Events (`event: pi`, `event: pi_exit`);
 * - GET  /api/widget        -> last `setWidget`/`setStatus` Pi reported (S-111);
 * - GET  static files under web/public with `Cache-Control: no-store`.
 *
 * No runtime dependency: node builtins only.
 */
import { randomBytes, timingSafeEqual } from "node:crypto";
import { readFile } from "node:fs/promises";
import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import { extname, resolve, sep } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

import { PiProcessExitedError, type PiRecord, PiRpc } from "./pi-rpc.ts";

const LOOPBACK = "127.0.0.1";
const MAX_BODY_BYTES = 1_000_000;
const DEFAULT_WORKSPACE = "examples/learner-workspace";

const CONTENT_TYPES: Readonly<Record<string, string>> = {
  ".css": "text/css; charset=utf-8",
  ".html": "text/html; charset=utf-8",
  ".ico": "image/x-icon",
  ".js": "text/javascript; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".png": "image/png",
  ".svg": "image/svg+xml",
  ".woff2": "font/woff2",
};

export interface WebServerOptions {
  /** TCP port; 0 (the default) asks the kernel for a random free port. */
  port?: number | undefined;
  /** Folder Pi runs in; the extension loads as in the TUI. */
  workspace?: string | undefined;
  /** Static root, defaults to `web/public/` next to this file. */
  publicDir?: string | undefined;
  /** Pi executable; defaults to `LEARNING_OS_PI_BIN` or `pi`. */
  piBin?: string | undefined;
  /** Environment for Pi; defaults to `process.env`, keys included. */
  env?: NodeJS.ProcessEnv | undefined;
}

export interface RunningWebServer {
  server: Server;
  pi: PiRpc;
  port: number;
  token: string;
  /** `http://127.0.0.1:<port>/?t=<token>` — the URL printed once at startup. */
  url: string;
  close(): Promise<void>;
}

interface StaticFile {
  path: string;
  contentType: string;
}

function defaultPublicDir(): string {
  return fileURLToPath(new URL("./public/", import.meta.url));
}

function tokenMatches(expected: string, provided: string | undefined): boolean {
  if (provided === undefined) return false;
  const expectedBytes = Buffer.from(expected, "utf8");
  const providedBytes = Buffer.from(provided, "utf8");
  if (expectedBytes.length !== providedBytes.length) return false;
  return timingSafeEqual(expectedBytes, providedBytes);
}

function requestToken(req: IncomingMessage, url: URL): string | undefined {
  const header = req.headers["x-learning-os-token"];
  if (typeof header === "string") return header;
  const query = url.searchParams.get("t");
  return query ?? undefined;
}

function hostAllowed(host: string | undefined, port: number): boolean {
  return host === `${LOOPBACK}:${port}` || host === `localhost:${port}`;
}

function sendJson(res: ServerResponse, status: number, body: unknown): void {
  if (res.writableEnded || res.destroyed) return;
  const payload = JSON.stringify(body);
  res.writeHead(status, {
    "Cache-Control": "no-store",
    "Content-Type": "application/json; charset=utf-8",
    "Content-Length": Buffer.byteLength(payload),
    "X-Content-Type-Options": "nosniff",
  });
  res.end(payload);
}

function writeSse(res: ServerResponse, event: string, payload: unknown): void {
  if (res.writableEnded || res.destroyed) return;
  res.write(`event: ${event}\ndata: ${JSON.stringify(payload)}\n\n`);
}

async function readJsonBody(req: IncomingMessage): Promise<unknown> {
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const chunk of req) {
    const buffer = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk as string);
    size += buffer.length;
    if (size > MAX_BODY_BYTES) throw new Error("request body is too large");
    chunks.push(buffer);
  }
  const text = Buffer.concat(chunks).toString("utf8");
  return JSON.parse(text);
}

function staticFile(publicDir: string, pathname: string): StaticFile | null {
  let decoded: string;
  try {
    decoded = decodeURIComponent(pathname);
  } catch {
    return null;
  }
  if (decoded.includes("\0")) return null;
  const relative = decoded === "/" ? "index.html" : decoded.replace(/^\/+/, "");
  const file = resolve(publicDir, relative);
  if (file !== publicDir && !file.startsWith(publicDir + sep)) return null;
  const contentType = CONTENT_TYPES[extname(file).toLowerCase()];
  if (contentType === undefined) return null;
  return { path: file, contentType };
}

async function serveStatic(
  req: IncomingMessage,
  res: ServerResponse,
  publicDir: string,
  pathname: string,
): Promise<void> {
  const file = staticFile(publicDir, pathname);
  if (file === null) {
    sendJson(res, 404, { error: "not found" });
    return;
  }
  let content: Buffer;
  try {
    content = await readFile(file.path);
  } catch {
    sendJson(res, 404, { error: "not found" });
    return;
  }
  res.writeHead(200, {
    "Cache-Control": "no-store",
    "Content-Length": content.length,
    "Content-Type": file.contentType,
    "X-Content-Type-Options": "nosniff",
  });
  if (req.method === "HEAD") res.end();
  else res.end(content);
}

export async function startWebServer(options: WebServerOptions = {}): Promise<RunningWebServer> {
  const workspace = resolve(options.workspace ?? DEFAULT_WORKSPACE);
  const publicDir = resolve(options.publicDir ?? defaultPublicDir());
  const requestedPort = options.port ?? 0;
  const token = randomBytes(32).toString("hex");
  const sseClients = new Set<ServerResponse>();

  const pi = new PiRpc({
    workspace,
    bin: options.piBin,
    env: options.env,
  });

  let boundPort = requestedPort;
  let closing = false;
  // S-111: the last widget panel and status line the extension pushed through
  // Pi's RPC extension-UI subprotocol. The browser asks for it when it opens or
  // reconnects, so it does not have to replay the event stream.
  let widgetLines: string[] = [];
  let statusText: string | null = null;

  const trackExtensionUi = (record: PiRecord): void => {
    if (record["type"] !== "extension_ui_request") return;
    const method = record["method"];
    if (method === "setWidget") {
      const lines = record["widgetLines"];
      widgetLines = Array.isArray(lines) ? lines.filter((line): line is string => typeof line === "string") : [];
      return;
    }
    if (method === "setStatus") {
      const text = record["statusText"];
      statusText = typeof text === "string" && text.length > 0 ? text : null;
    }
  };

  const removeEvent = pi.onEvent((record: PiRecord) => {
    trackExtensionUi(record);
    for (const client of sseClients) writeSse(client, "pi", record);
  });
  const removeExit = pi.onExit(() => {
    for (const client of sseClients) {
      writeSse(client, "pi_exit", {});
      client.end();
    }
    sseClients.clear();
  });

  const openEvents = (req: IncomingMessage, res: ServerResponse): void => {
    res.writeHead(200, {
      "Cache-Control": "no-store",
      Connection: "keep-alive",
      "Content-Type": "text/event-stream; charset=utf-8",
      "X-Content-Type-Options": "nosniff",
    });
    res.flushHeaders();
    if (pi.exited) {
      writeSse(res, "pi_exit", {});
      res.end();
      return;
    }
    sseClients.add(res);
    const remove = (): void => {
      sseClients.delete(res);
    };
    req.on("close", remove);
    res.on("close", remove);
  };

  const handleInput = async (req: IncomingMessage, res: ServerResponse): Promise<void> => {
    if (pi.exited) {
      sendJson(res, 503, { error: "pi process has exited" });
      return;
    }
    let body: unknown;
    try {
      body = await readJsonBody(req);
    } catch (error) {
      const message = error instanceof Error ? error.message : "invalid JSON body";
      sendJson(res, 400, { error: message });
      return;
    }
    if (typeof body !== "object" || body === null) {
      sendJson(res, 400, { error: "expected a JSON object with a text field" });
      return;
    }
    const text = (body as Record<string, unknown>)["text"];
    if (typeof text !== "string" || text.trim().length === 0) {
      sendJson(res, 400, { error: "text must be a non-empty string" });
      return;
    }
    try {
      const result = await pi.prompt(text);
      sendJson(res, 202, { ok: true, disposition: result.disposition ?? null });
    } catch (error) {
      if (error instanceof PiProcessExitedError || pi.exited) {
        sendJson(res, 503, { error: "pi process has exited" });
        return;
      }
      const message = error instanceof Error ? error.message : "pi rejected the prompt";
      sendJson(res, 502, { error: message });
    }
  };

  const server = createServer((req, res) => {
    void (async () => {
      const url = new URL(req.url ?? "/", `http://${LOOPBACK}:${boundPort}`);
      if (!hostAllowed(req.headers.host, boundPort)) {
        sendJson(res, 403, { error: "forbidden host" });
        return;
      }
      if (!tokenMatches(token, requestToken(req, url))) {
        sendJson(res, 401, { error: "missing or invalid token" });
        return;
      }

      if (req.method === "GET" && url.pathname === "/api/events") {
        openEvents(req, res);
        return;
      }
      if (req.method === "GET" && url.pathname === "/api/widget") {
        sendJson(res, 200, { widget: widgetLines, status: statusText });
        return;
      }
      if (req.method === "POST" && url.pathname === "/api/input") {
        await handleInput(req, res);
        return;
      }
      if (req.method === "GET" || req.method === "HEAD") {
        await serveStatic(req, res, publicDir, url.pathname);
        return;
      }
      sendJson(res, 405, { error: "method not allowed" });
    })().catch((error: unknown) => {
      const message = error instanceof Error ? error.message : "internal error";
      if (!res.headersSent) sendJson(res, 500, { error: message });
      else if (!res.writableEnded) res.end();
    });
  });

  try {
    await new Promise<void>((resolveListen, rejectListen) => {
      const onError = (error: Error): void => {
        rejectListen(error);
      };
      server.once("error", onError);
      server.listen(requestedPort, LOOPBACK, () => {
        server.off("error", onError);
        resolveListen();
      });
    });
  } catch (error) {
    removeEvent();
    removeExit();
    await pi.dispose();
    throw error;
  }

  const address = server.address();
  if (typeof address === "object" && address !== null) boundPort = address.port;

  const url = `http://${LOOPBACK}:${boundPort}/?t=${token}`;

  const close = async (): Promise<void> => {
    if (closing) return;
    closing = true;
    removeEvent();
    removeExit();
    for (const client of sseClients) client.end();
    sseClients.clear();
    const closed = new Promise<void>((resolveClose) => {
      server.close(() => resolveClose());
    });
    server.closeAllConnections();
    await closed;
    await pi.dispose();
  };

  return { server, pi, port: boundPort, token, url, close };
}

export interface CliOptions extends WebServerOptions {
  port: number;
}

export function parseArgs(argv: readonly string[]): CliOptions {
  const options: CliOptions = { port: 0 };
  for (let index = 0; index < argv.length; index += 1) {
    const argument = argv[index];
    if (argument === undefined) continue;
    if (argument === "--port" || argument.startsWith("--port=")) {
      const value = argument === "--port" ? argv[index + 1] : argument.slice("--port=".length);
      if (argument === "--port") index += 1;
      const port = Number(value);
      if (!Number.isInteger(port) || port < 0 || port > 65535) {
        throw new Error(`invalid --port value: ${value ?? ""}`);
      }
      options.port = port;
      continue;
    }
    if (argument === "--workspace" || argument.startsWith("--workspace=")) {
      const value = argument === "--workspace" ? argv[index + 1] : argument.slice("--workspace=".length);
      if (argument === "--workspace") index += 1;
      if (value === undefined || value.trim().length === 0) throw new Error("--workspace needs a directory");
      options.workspace = value;
      continue;
    }
    throw new Error(`unknown argument: ${argument}`);
  }
  return options;
}

async function main(): Promise<void> {
  let options: CliOptions;
  try {
    options = parseArgs(process.argv.slice(2));
  } catch (error) {
    const message = error instanceof Error ? error.message : "invalid arguments";
    process.stderr.write(`${message}\nusage: npm run web -- [--port <number>] [--workspace <dir>]\n`);
    process.exitCode = 1;
    return;
  }

  const running = await startWebServer(options);
  process.stdout.write(`${running.url}\n`);

  const shutdown = (): void => {
    void running.close().finally(() => process.exit(0));
  };
  process.once("SIGINT", shutdown);
  process.once("SIGTERM", shutdown);
}

const entry = process.argv[1];
if (entry !== undefined && import.meta.url === pathToFileURL(entry).href) {
  main().catch((error: unknown) => {
    const message = error instanceof Error ? error.message : "failed to start the web server";
    process.stderr.write(`${message}\n`);
    process.exitCode = 1;
  });
}
