/**
 * S-221 — session routes and the shared route/session contract.
 *
 * The server keeps startup, token and Host checks and the dispatcher; every
 * route lives in a `web/routes/<group>.ts` table `{ method, match, handler,
 * classification }`.
 */
import { mkdirSync, rmSync, writeFileSync } from "node:fs";
import { readFile } from "node:fs/promises";
import type { IncomingMessage, ServerResponse } from "node:http";
import { join } from "node:path";

import { isProductionPhase } from "../../src/core/policy.ts";
import type { Phase } from "../../src/core/types.ts";
import { readNotes } from "../../src/state/notebook.ts";
import type { ModelRef } from "../config.ts";
import { PiProcessExitedError, type PiRpc, type UiResponsePayload } from "../pi-rpc.ts";
import type { PageRenderCache } from "../render.ts";
import { readSimulation } from "../views/index.ts";

export type SourceVisibility = "visible" | "hidden";

/** Shape of `.web-state.json` (S-113). Missing fields make the gate fail closed. */
export interface WebState {
  phase: string | null;
  sourceVisibility: SourceVisibility;
  sessionId: string | null;
  targetId: string | null;
  updatedAt: string;
}

/** S-113: the harness publishes its state here, inside the active profile. */
export const WEB_STATE_FILE = ".web-state.json";
/** A state file older than this is hidden, even if it says otherwise. */
export const WEB_STATE_STALE_MS = 10 * 60 * 1000;

/** S-181: the cross-process cancel flag the helper wrapper consumes once. */
export const HELPER_CANCEL_FILE = ".helper-cancel";
/** It is short-lived, so a stale click never cancels a later command. */
const HELPER_CANCEL_TTL_MS = 30_000;

const MAX_BODY_BYTES = 1_000_000;

export type WebRouteAccess = "read" | "pi" | "config";
export type WebRouteClosure = "gated" | "view" | "none" | "cover";

export interface WebRoute {
  method: "GET" | "POST" | "DELETE";
  /** Path template; `:name` is one URL segment. `/*` is the static fallback. */
  pattern: string;
  access: WebRouteAccess;
  closure: WebRouteClosure;
}

export interface RouteClassification {
  access: WebRouteAccess;
  closure: WebRouteClosure;
  /** Canonical pattern for a regex match in the audit table. */
  pattern?: string | undefined;
  /** False when a route postdates the S-116 audit table. */
  audited?: boolean | undefined;
}

export interface ServerContext {
  env: NodeJS.ProcessEnv;
  workspace: string;
  dataDir: string;
  profileDir: string;
  publicDir: string;
  stateFile: string;
  sourcesDir: string;
  figuresDir: string;
  evidenceDb: string;
  learnerDbPath: string;
  token: string;
  pi: PiRpc;
  renders: PageRenderCache;
  sseClients: Set<ServerResponse>;
  widget: { lines: string[]; status: string | null };
  commands: { cache: unknown[] | null };
  config: { pendingModel: ModelRef | null; modelNotice: string | null };
  modelReadyTimeoutMs: number;
  codeRoot: string;
  runningVersion: string;
  launcherControlled: boolean;
  exitProcess: (code: number) => void;
  readState(): Promise<WebState | null>;
  announce(visibility: SourceVisibility): void;
  /** S-271 — one page opened its `/api/events` stream. */
  pageConnected(): void;
  /** S-271 — one page's `/api/events` stream closed. */
  pageDisconnected(): void;
  isClosing(): boolean;
  close(): Promise<void>;
}

export interface RouteContext extends ServerContext {
  req: IncomingMessage;
  res: ServerResponse;
  url: URL;
}

export interface RouteEntry {
  method: "GET" | "POST" | "DELETE";
  match: string | RegExp;
  handler: (context: RouteContext, params: Record<string, string>) => Promise<void> | void;
  classification: RouteClassification;
}

export function sendJson(res: ServerResponse, status: number, body: unknown): void {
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

export function writeSse(res: ServerResponse, event: string, payload: unknown): void {
  if (res.writableEnded || res.destroyed) return;
  res.write(`event: ${event}\ndata: ${JSON.stringify(payload)}\n\n`);
}

export async function readJsonBody(req: IncomingMessage, limitBytes = MAX_BODY_BYTES): Promise<unknown> {
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const chunk of req) {
    const buffer = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk as string);
    size += buffer.length;
    if (size > limitBytes) throw new Error("request body is too large");
    chunks.push(buffer);
  }
  const text = Buffer.concat(chunks).toString("utf8");
  return JSON.parse(text);
}

/**
 * S-193 — Windows resets a socket when the server answers while the client is
 * still sending the body, so a 405/403/401 becomes a network error instead of
 * the refusal. Every early reply discards whatever body is left first.
 */
export async function drainRequestBody(req: IncomingMessage, limitBytes = MAX_BODY_BYTES): Promise<boolean> {
  if (req.destroyed || req.readableEnded) return false;
  let size = 0;
  try {
    for await (const chunk of req) {
      const buffer = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk as string);
      size += buffer.length;
      if (size > limitBytes) return true;
    }
  } catch {
    // A client that aborted mid-body already stopped; the answer still ends.
  }
  return false;
}

/** S-193 — the reply goes first, then an over-limit request is cut. */
export function cutAfterReply(req: IncomingMessage, res: ServerResponse): void {
  if (res.writableFinished) req.destroy();
  else res.once("finish", () => req.destroy());
}

/** S-193 — a refusal that arrives before any handler reads the request body. */
export async function refuse(req: IncomingMessage, res: ServerResponse, status: number, body: unknown): Promise<void> {
  const cut = await drainRequestBody(req);
  sendJson(res, status, body);
  if (cut) cutAfterReply(req, res);
}

export function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/**
 * S-180 — the three response shapes Pi documents. Anything else is refused
 * before the bridge sees it; `cancelled` wins when more than one field is sent.
 */
export function uiResponsePayload(body: Record<string, unknown>): UiResponsePayload | null {
  if (body["cancelled"] === true) return { cancelled: true };
  if (typeof body["confirmed"] === "boolean") return { confirmed: body["confirmed"] };
  if (typeof body["value"] === "string") return { value: body["value"] };
  return null;
}

/**
 * S-170 — the Caderno payload carries the stable id so the page can send
 * `/note edit <id>` or `/note delete <id>` through `/api/input`.
 */
export function attachNoteIds(view: unknown, notesDir: string, options: { query?: string; targetId?: string }): void {
  if (!isRecord(view) || !Array.isArray(view["notes"])) return;
  const stored = readNotes(notesDir, {
    ...(options.query === undefined ? {} : { query: options.query }),
    ...(options.targetId === undefined ? {} : { targetId: options.targetId }),
    limit: view["notes"].length,
  });
  view["notes"].forEach((note, index) => {
    if (isRecord(note)) note["id"] = stored[index]?.id ?? null;
  });
}

/** Reads a JSON file that may legitimately be missing; malformed counts as missing. */
export async function readOptionalJson(path: string): Promise<unknown> {
  try {
    return JSON.parse(await readFile(path, "utf8")) as unknown;
  } catch {
    return undefined;
  }
}

/** S-215 — reads `models.json` once, keeping the raw text for line/column errors. */
export async function readModelsFile(path: string): Promise<{ text: string | null; value: unknown }> {
  let text: string;
  try {
    text = await readFile(path, "utf8");
  } catch {
    return { text: null, value: undefined };
  }
  try {
    return { text, value: JSON.parse(text) as unknown };
  } catch {
    return { text, value: undefined };
  }
}

/** Parses `.web-state.json`; anything unexpected counts as absent (hidden). */
export function parseWebState(text: string): WebState | null {
  let raw: unknown;
  try {
    raw = JSON.parse(text) as unknown;
  } catch {
    return null;
  }
  if (typeof raw !== "object" || raw === null) return null;
  const record = raw as Record<string, unknown>;
  const visibility = record["sourceVisibility"];
  const updatedAt = record["updatedAt"];
  if (visibility !== "visible" && visibility !== "hidden") return null;
  if (typeof updatedAt !== "string" || Number.isNaN(Date.parse(updatedAt))) return null;
  return {
    phase: typeof record["phase"] === "string" ? record["phase"] : null,
    sourceVisibility: visibility,
    sessionId: typeof record["sessionId"] === "string" ? record["sessionId"] : null,
    targetId: typeof record["targetId"] === "string" ? record["targetId"] : null,
    updatedAt,
  };
}

/**
 * The decision for one request. A missing state, no session, `hidden`, or a file
 * older than ten minutes all answer `hidden`: the gate fails closed.
 */
export function visibilityOf(state: WebState | null, now: number = Date.now()): SourceVisibility {
  if (state === null) return "hidden";
  if (state.sourceVisibility !== "visible") return "hidden";
  if (state.sessionId === null) return "hidden";
  const updated = Date.parse(state.updatedAt);
  if (!Number.isFinite(updated) || now - updated > WEB_STATE_STALE_MS) return "hidden";
  return "visible";
}

/**
 * S-115: the scanner is allowed only while the harness awaits a production —
 * a fresh state file, a session, the source hidden and a production phase.
 */
export function awaitingProduction(state: WebState | null, now: number = Date.now()): boolean {
  if (state === null) return false;
  if (state.sourceVisibility !== "hidden") return false;
  if (state.sessionId === null) return false;
  if (state.phase === null || !isProductionPhase(state.phase as Phase)) return false;
  const updated = Date.parse(state.updatedAt);
  if (!Number.isFinite(updated) || now - updated > WEB_STATE_STALE_MS) return false;
  return true;
}

const NOTE_MUTATION = /^\/note[ \t]+(?:edit|delete)(?:[ \t]|$)/;

/** S-150/S-170 — the notebook closes with the source or during a simulation. */
export async function notebookClosed(ctx: ServerContext): Promise<boolean> {
  const state = await ctx.readState();
  const simulation = readSimulation(
    { learnerDb: ctx.learnerDbPath, evidenceDb: ctx.evidenceDb },
    { sessionId: state?.sessionId ?? null },
  );
  return visibilityOf(state) !== "visible" || simulation.active;
}

async function handleEvents(ctx: RouteContext): Promise<void> {
  const { req, res } = ctx;
  res.writeHead(200, {
    "Cache-Control": "no-store",
    Connection: "keep-alive",
    "Content-Type": "text/event-stream; charset=utf-8",
    "X-Content-Type-Options": "nosniff",
  });
  res.flushHeaders();
  if (ctx.pi.exited) {
    writeSse(res, "pi_exit", {});
    res.end();
    return;
  }
  ctx.sseClients.add(res);
  ctx.pageConnected();
  const visibility = visibilityOf(await ctx.readState());
  writeSse(res, "visibility", { sourceVisibility: visibility });
  if (ctx.config.modelNotice !== null) writeSse(res, "model_notice", { message: ctx.config.modelNotice });
  ctx.announce(visibility);
  const remove = (): void => {
    if (ctx.sseClients.delete(res)) ctx.pageDisconnected();
  };
  req.on("close", remove);
  res.on("close", remove);
}

function handleUiPending(ctx: RouteContext): void {
  sendJson(ctx.res, 200, { dialogs: ctx.pi.pendingUi() });
}

async function handleUiResponse(ctx: RouteContext): Promise<void> {
  const { req, res, pi } = ctx;
  if (pi.exited) {
    await refuse(req, res, 503, { error: "pi process has exited" });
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
  if (!isRecord(body) || typeof body["id"] !== "string") {
    sendJson(res, 400, { error: "expected a JSON object with an id" });
    return;
  }
  const payload = uiResponsePayload(body);
  if (payload === null) {
    sendJson(res, 400, { error: "expected confirmed, value or cancelled" });
    return;
  }
  const id = body["id"];
  try {
    pi.respondUi(id, payload);
  } catch (error) {
    const message = error instanceof Error ? error.message : "unknown dialog";
    sendJson(res, 404, { error: message });
    return;
  }
  sendJson(res, 200, { ok: true, id });
}

async function handleInput(ctx: RouteContext): Promise<void> {
  const { req, res, pi } = ctx;
  if (pi.exited) {
    await refuse(req, res, 503, { error: "pi process has exited" });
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
  if (NOTE_MUTATION.test(text.trim()) && (await notebookClosed(ctx))) {
    sendJson(res, 423, { error: "o caderno fecha junto com a fonte" });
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
}

/** S-232 — the material each Pi conversation currently belongs to (per bridge). */
const sessionMaterials = new WeakMap<PiRpc, string>();
const SWITCH_CANCELLED_NOTICE = "termine ou encerre a tentativa antes de trocar de material";

function requestedSourceId(body: unknown): string | null {
  if (!isRecord(body)) return null;
  const raw = typeof body["sourceId"] === "string" ? body["sourceId"] : body["materialId"];
  if (typeof raw !== "string") return null;
  const trimmed = raw.trim();
  return trimmed.length > 0 ? trimmed : null;
}

/**
 * S-232 — guarantees the Pi conversation belongs to the requested material.
 * The current material lives here, never in a client claim. The first material
 * adopts the empty conversation; a different material waits for Pi to settle
 * and asks for a fresh session. A `session_before_switch` cancellation keeps
 * the current material and turns into a conflict the page shows as a notice.
 */
async function handleSessionNew(ctx: RouteContext): Promise<void> {
  const { req, res, pi } = ctx;
  if (pi.exited) {
    await refuse(req, res, 503, { error: "pi process has exited" });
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
  const sourceId = requestedSourceId(body);
  if (sourceId === null) {
    sendJson(res, 400, { error: "sourceId must be a non-empty string" });
    return;
  }
  const current = sessionMaterials.get(pi);
  if (current === sourceId) {
    sendJson(res, 200, { ok: true, cancelled: false, newSession: false, sourceId });
    return;
  }
  if (current === undefined) {
    sessionMaterials.set(pi, sourceId);
    sendJson(res, 200, { ok: true, cancelled: false, newSession: false, sourceId });
    return;
  }
  try {
    const result = await pi.newSession();
    if (result?.["cancelled"] === true) {
      sendJson(res, 409, {
        ok: false,
        cancelled: true,
        newSession: false,
        error: SWITCH_CANCELLED_NOTICE,
        sourceId,
        currentSourceId: current,
      });
      return;
    }
    sessionMaterials.set(pi, sourceId);
    sendJson(res, 200, { ok: true, cancelled: false, newSession: true, sourceId });
  } catch (error) {
    if (error instanceof PiProcessExitedError || pi.exited) {
      sendJson(res, 503, { error: "pi process has exited" });
      return;
    }
    const message = error instanceof Error ? error.message : "pi rejected new_session";
    sendJson(res, 502, { error: message });
  }
}

async function handleAbort(ctx: RouteContext): Promise<void> {
  const { res, pi } = ctx;
  if (pi.exited) {
    sendJson(res, 503, { error: "pi process has exited" });
    return;
  }
  try {
    const flag = join(ctx.dataDir, HELPER_CANCEL_FILE);
    mkdirSync(ctx.dataDir, { recursive: true });
    writeFileSync(flag, new Date().toISOString(), "utf8");
    const timer = setTimeout(() => {
      try {
        rmSync(flag, { force: true });
      } catch {
        // A best-effort cleanup; the wrapper also consumes it once.
      }
    }, HELPER_CANCEL_TTL_MS);
    timer.unref();
  } catch {
    // The RPC abort below is still the primary path.
  }
  try {
    await pi.abort();
    sendJson(res, 202, { ok: true });
  } catch (error) {
    if (error instanceof PiProcessExitedError || pi.exited) {
      sendJson(res, 503, { error: "pi process has exited" });
      return;
    }
    const message = error instanceof Error ? error.message : "pi rejected the abort";
    sendJson(res, 502, { error: message });
  }
}

export const routes: readonly RouteEntry[] = [
  {
    method: "GET",
    match: "/api/events",
    handler: handleEvents,
    classification: { access: "read", closure: "none" },
  },
  {
    method: "GET",
    match: "/api/ui-pending",
    handler: handleUiPending,
    classification: { access: "read", closure: "none" },
  },
  {
    method: "POST",
    match: "/api/ui-response",
    handler: handleUiResponse,
    classification: { access: "pi", closure: "none" },
  },
  {
    method: "POST",
    match: "/api/input",
    handler: handleInput,
    classification: { access: "pi", closure: "none" },
  },
  {
    method: "POST",
    match: "/api/session/new",
    handler: handleSessionNew,
    classification: { access: "pi", closure: "none" },
  },
  {
    method: "POST",
    match: "/api/abort",
    handler: handleAbort,
    classification: { access: "pi", closure: "none" },
  },
];
