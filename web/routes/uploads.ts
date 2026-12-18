/**
 * S-221 — upload, edital, profile and scanner routes.
 */
import { existsSync, mkdirSync, readdirSync, rmSync, statSync, writeFileSync } from "node:fs";
import { basename, extname, join } from "node:path";
import { DatabaseSync } from "node:sqlite";

import { PiProcessExitedError } from "../pi-rpc.ts";
import { naps2Binary, scanOutputDir, scanPage } from "../scanner.ts";
import { resolveShippedProfilePath } from "../views/concursos.ts";
import {
  awaitingProduction,
  cutAfterReply,
  drainRequestBody,
  isRecord,
  type RouteContext,
  type RouteEntry,
  readJsonBody,
  refuse,
  sendJson,
} from "./session.ts";

const MAX_EDITAL_BYTES = 25_000_000;
/** S-198 — the generic upload ceiling is 300 MB per file (ADR-019 decision 3). */
export const MAX_UPLOAD_BYTES = 300 * 1024 * 1024;
/** S-230 — a listening transcript is at most 5 MB. */
export const MAX_TRANSCRIPT_BYTES = 5 * 1024 * 1024;
/** Base64 costs a third more; the JSON body is capped before decoding. */
const MAX_UPLOAD_BODY_BYTES = Math.ceil((MAX_UPLOAD_BYTES * 4) / 3) + 1024;
/** S-198 — an inbox file older than this and unreferenced is removed at start. */
export const INBOX_MAX_AGE_MS = 30 * 24 * 60 * 60 * 1000;
/** S-198 — the destination of a dropped file. */
export const INBOX_FOLDER = "inbox";

/** S-198/S-230 — the five footer kinds the generic upload route accepts. */
export type UploadKind = "pdf" | "image" | "profile" | "ics" | "transcript";

const UPLOAD_EXTENSIONS: Readonly<Record<UploadKind, readonly string[]>> = {
  pdf: [".pdf"],
  image: [".png", ".jpg", ".jpeg"],
  profile: [".json"],
  ics: [".ics"],
  transcript: [".txt", ".srt", ".vtt"],
};

const UPLOAD_LIMITS: Readonly<Record<UploadKind, number>> = {
  pdf: MAX_UPLOAD_BYTES,
  image: MAX_UPLOAD_BYTES,
  profile: MAX_UPLOAD_BYTES,
  ics: MAX_UPLOAD_BYTES,
  transcript: MAX_TRANSCRIPT_BYTES,
};

/** S-230 — the byte ceiling of one upload kind. */
export function uploadLimitBytes(kind: UploadKind): number {
  return UPLOAD_LIMITS[kind];
}

/** S-230 — a transcript must be strict UTF-8; decoding also strips a BOM. */
function isValidUtf8(bytes: Buffer): boolean {
  try {
    new TextDecoder("utf-8", { fatal: true }).decode(bytes);
    return true;
  } catch {
    return false;
  }
}

/** The kind when the request's `kind` and the name's extension agree, else null. */
export function uploadKindFor(name: string, kind: string): UploadKind | null {
  if (!Object.hasOwn(UPLOAD_EXTENSIONS, kind)) return null;
  const extension = extname(basename(String(name ?? ""))).toLowerCase();
  const accepted = UPLOAD_EXTENSIONS[kind as UploadKind];
  return accepted.includes(extension) ? (kind as UploadKind) : null;
}

/** A file name that cannot escape the inbox and keeps a recognisable extension. */
export function sanitiseUploadName(name: string): string {
  const base = String(name ?? "")
    .split(/[\\/]/u)
    .at(-1)
    ?.normalize("NFKD")
    .replace(/\p{M}+/gu, "")
    .toLowerCase();
  const extension = extname(base ?? "").toLowerCase();
  const stem = (base ?? "").slice(0, (base ?? "").length - extension.length);
  const clean = stem
    .replaceAll(/[^a-z0-9._-]+/gu, "-")
    .replaceAll(/\.+/gu, ".")
    .replaceAll(/^-+|-+$/gu, "");
  if (clean === "" || clean === "." || clean === "..") return `arquivo${extension}`;
  return `${clean.slice(0, 160)}${extension}`;
}

/** `yyyymmdd-hhmmss` in UTC, the prefix that orders the inbox. */
export function inboxTimestamp(at: Date): string {
  const pad = (value: number, width = 2): string => String(value).padStart(width, "0");
  return (
    `${at.getUTCFullYear()}${pad(at.getUTCMonth() + 1)}${pad(at.getUTCDate())}-` +
    `${pad(at.getUTCHours())}${pad(at.getUTCMinutes())}${pad(at.getUTCSeconds())}`
  );
}

/** `<yyyymmdd-hhmmss>-<sanitised name>`, the leaf name inside the inbox. */
export function inboxFileName(name: string, at: Date = new Date()): string {
  return `${inboxTimestamp(at)}-${sanitiseUploadName(name)}`;
}

/** First free name for the inbox, so two files with the same name never collide. */
function uniqueInboxPath(folder: string, name: string): string {
  const extension = extname(name);
  const base = extension.length > 0 ? name.slice(0, -extension.length) : name;
  for (let index = 0; index < 1000; index += 1) {
    const candidate = join(folder, index === 0 ? name : `${base}-${index}${extension}`);
    if (!existsSync(candidate)) return candidate;
  }
  return join(folder, name);
}

/** S-198 — writes one uploaded file and returns its inbox path. */
export function writeInboxFile(dataDir: string, name: string, bytes: Buffer, at: Date = new Date()): string {
  const folder = join(dataDir, INBOX_FOLDER);
  mkdirSync(folder, { recursive: true });
  const path = uniqueInboxPath(folder, inboxFileName(name, at));
  writeFileSync(path, bytes);
  return path;
}

/** The source origins (inbox leaf names) the evidence store still references. */
export function inboxReferences(evidenceDb: string): Set<string> {
  let db: DatabaseSync | undefined;
  try {
    db = new DatabaseSync(evidenceDb, { readOnly: true });
    const rows = db.prepare("SELECT origin FROM sources WHERE origin IS NOT NULL AND origin <> ''").all() as Record<
      string,
      unknown
    >[];
    return new Set(rows.map((row) => String(row["origin"])));
  } catch {
    return new Set();
  } finally {
    db?.close();
  }
}

/**
 * S-198 — removes inbox files older than 30 days that no source references.
 */
export function pruneInbox(inboxDir: string, referenced: ReadonlySet<string>, now: number = Date.now()): string[] {
  const removed: string[] = [];
  let names: string[];
  try {
    names = readdirSync(inboxDir);
  } catch {
    return removed;
  }
  for (const name of names) {
    if (referenced.has(name)) continue;
    const path = join(inboxDir, name);
    try {
      const stat = statSync(path);
      if (!stat.isFile()) continue;
      if (now - stat.mtimeMs <= INBOX_MAX_AGE_MS) continue;
      rmSync(path, { force: true });
      removed.push(name);
    } catch {
      // A file that disappeared between the listing and the stat is already gone.
    }
  }
  return removed;
}

interface DecodedUpload {
  kind: UploadKind;
  name: string;
  bytes: Buffer;
}

/**
 * S-198 — validates one `{ name, kind, base64 }` payload. Returns a refusal
 * message instead of throwing; nothing is written until this succeeds.
 */
function decodeUpload(
  name: string,
  kind: string,
  base64: string,
): { upload: DecodedUpload } | { error: "kind" | "name" | "data" | "size" | "encoding"; limitMb?: number } {
  const uploadKind = uploadKindFor(name, kind);
  if (uploadKind === null) return { error: "kind" };
  const base = basename(name).trim();
  if (base.length === 0) return { error: "name" };
  if (base64.trim().length === 0) return { error: "data" };
  const bytes = Buffer.from(base64, "base64");
  if (bytes.length === 0) return { error: "data" };
  const limit = uploadLimitBytes(uploadKind);
  if (bytes.length > limit) {
    return { error: "size", limitMb: Math.round(limit / (1024 * 1024)) };
  }
  if (uploadKind === "transcript" && !isValidUtf8(bytes)) return { error: "encoding" };
  return { upload: { kind: uploadKind, name: base, bytes } };
}

/** S-166 — a plain file/draft id from the uploaded edital's name. */
function editalSlug(value: string): string {
  return value
    .normalize("NFKD")
    .replace(/\p{M}+/gu, "")
    .toLowerCase()
    .replaceAll(/[^a-z0-9._-]+/gu, "-")
    .replaceAll(/^-+|-+$/gu, "");
}

/**
 * S-198 — the generic upload route (ADR-019 decision 3). It writes one file
 * under `<data>/inbox/<yyyymmdd-hhmmss>-<sanitised name>` and answers
 * `{ path }`; the page then sends the ordinary `/library import` or `/scan`
 * command with that path. It never reaches Pi itself.
 */
async function handleUpload(ctx: RouteContext): Promise<void> {
  const { req, res } = ctx;
  const declared = Number(req.headers["content-length"]);
  if (Number.isFinite(declared) && declared > MAX_UPLOAD_BODY_BYTES) {
    sendJson(res, 413, { error: "arquivo maior que 300 MB" });
    cutAfterReply(req, res);
    return;
  }

  let body: unknown;
  try {
    body = await readJsonBody(req, MAX_UPLOAD_BODY_BYTES);
  } catch (error) {
    const tooLarge = error instanceof Error && error.message.includes("too large");
    sendJson(res, tooLarge ? 413 : 400, {
      error: tooLarge ? "arquivo maior que 300 MB" : error instanceof Error ? error.message : "invalid JSON body",
    });
    return;
  }
  if (!isRecord(body)) {
    sendJson(res, 400, { error: "expected a JSON object with name, kind and base64" });
    return;
  }
  const name = typeof body["name"] === "string" ? body["name"] : "";
  const kind = typeof body["kind"] === "string" ? body["kind"] : "";
  const base64 = typeof body["base64"] === "string" ? body["base64"] : "";
  const decoded = decodeUpload(name, kind, base64);
  if ("error" in decoded) {
    switch (decoded.error) {
      case "kind":
        sendJson(res, 415, { error: "tipo de arquivo não aceito" });
        return;
      case "size": {
        const limitMb = decoded.limitMb ?? 300;
        sendJson(res, 413, { error: `arquivo maior que ${limitMb} MB` });
        return;
      }
      case "encoding":
        sendJson(res, 400, { error: "a transcrição precisa estar em UTF-8" });
        return;
      case "data":
        sendJson(res, 400, { error: "base64 must be a non-empty base64 string" });
        return;
      case "name":
        sendJson(res, 400, { error: "name must be a non-empty file name" });
        return;
    }
  }
  try {
    const path = writeInboxFile(ctx.dataDir, decoded.upload.name, decoded.upload.bytes);
    sendJson(res, 200, { path });
  } catch (error) {
    const message = error instanceof Error ? error.message : "could not write the file";
    sendJson(res, 500, { error: message });
  }
}

/**
 * S-166 — the browser uploads an edital as base64; the server writes it under
 * `<dataDir>/editais/` and sends `/concurso from-edital <file> --id <slug>` to
 * Pi. S-198 generalises the upload, but the edital keeps its own id and .txt
 * allowance because `/concurso from-edital` names the draft by the file.
 */
async function handleEditalUpload(ctx: RouteContext): Promise<void> {
  const { req, res, pi } = ctx;
  if (pi.exited) {
    await refuse(req, res, 503, { error: "pi process has exited" });
    return;
  }
  let body: unknown;
  try {
    body = await readJsonBody(req, MAX_EDITAL_BYTES);
  } catch (error) {
    const message = error instanceof Error ? error.message : "invalid JSON body";
    sendJson(res, 400, { error: message });
    return;
  }
  if (!isRecord(body)) {
    sendJson(res, 400, { error: "expected a JSON object with filename and data" });
    return;
  }
  const filename = typeof body["filename"] === "string" ? body["filename"].trim() : "";
  const data = typeof body["data"] === "string" ? body["data"] : "";
  const extension = extname(filename).toLowerCase();
  if (filename.length === 0 || (extension !== ".pdf" && extension !== ".txt")) {
    sendJson(res, 400, { error: "filename must end in .pdf or .txt" });
    return;
  }
  if (data.trim().length === 0) {
    sendJson(res, 400, { error: "data must be a non-empty base64 string" });
    return;
  }
  const bytes = Buffer.from(data, "base64");
  if (bytes.length === 0) {
    sendJson(res, 400, { error: "data must be a non-empty base64 string" });
    return;
  }

  const base = basename(filename, extname(filename));
  const draftId = editalSlug(base);
  if (draftId.length === 0) {
    sendJson(res, 400, { error: "filename must name a concurso" });
    return;
  }
  const folder = join(ctx.dataDir, "editais");
  const file = join(folder, `${draftId}${extension}`);
  try {
    mkdirSync(folder, { recursive: true });
    writeFileSync(file, bytes);
    const result = await pi.prompt(`/concurso from-edital "${file}" --id ${draftId}`);
    sendJson(res, 202, { ok: true, file, draftId, disposition: result.disposition ?? null });
  } catch (error) {
    if (error instanceof PiProcessExitedError || pi.exited) {
      sendJson(res, 503, { error: "pi process has exited" });
      return;
    }
    const message = error instanceof Error ? error.message : "pi rejected the prompt";
    sendJson(res, 502, { error: message });
  }
}

/** S-199 — the server resolves a shipped edital profile by name. */
function handleProfileLookup(ctx: RouteContext): void {
  const name = ctx.url.searchParams.get("name") ?? "";
  sendJson(ctx.res, 200, { path: resolveShippedProfilePath(name) });
}

/**
 * S-115: the browser asks the server for one scan. The server refuses unless
 * `.web-state.json` says the harness awaits a production, then runs NAPS2 and
 * sends `/scan <file>` through the ordinary prompt path.
 */
async function handleScan(ctx: RouteContext): Promise<void> {
  const { res, pi } = ctx;
  if (naps2Binary(ctx.env) === null) {
    sendJson(res, 404, { error: "not found" });
    return;
  }
  if (!awaitingProduction(await ctx.readState())) {
    sendJson(res, 409, { error: "O scanner só funciona numa tentativa fechada aguardando produção." });
    return;
  }
  if (pi.exited) {
    sendJson(res, 503, { error: "pi process has exited" });
    return;
  }
  let outDir: string;
  try {
    outDir = scanOutputDir();
  } catch (error) {
    const message = error instanceof Error ? error.message : "temporary folder failed";
    sendJson(res, 500, { error: `Não foi possível preparar a digitalização: ${message}` });
    return;
  }
  const scanned = await scanPage(outDir, { env: ctx.env });
  if (!scanned.ok) {
    sendJson(res, 502, { error: scanned.error });
    return;
  }
  try {
    const result = await pi.prompt(`/scan ${scanned.file}`);
    sendJson(res, 202, { ok: true, file: scanned.file, disposition: result.disposition ?? null });
  } catch (error) {
    if (error instanceof PiProcessExitedError || pi.exited) {
      sendJson(res, 503, { error: "pi process has exited" });
      return;
    }
    const message = error instanceof Error ? error.message : "pi rejected the prompt";
    sendJson(res, 502, { error: message });
  }
}

async function handleScanGet(ctx: RouteContext): Promise<void> {
  if (naps2Binary(ctx.env) === null) {
    await refuse(ctx.req, ctx.res, 404, { error: "not found" });
    return;
  }
  sendJson(ctx.res, 200, { available: true });
}

async function handleScanPost(ctx: RouteContext): Promise<void> {
  if (naps2Binary(ctx.env) === null) {
    await refuse(ctx.req, ctx.res, 404, { error: "not found" });
    return;
  }
  const cut = await drainRequestBody(ctx.req);
  await handleScan(ctx);
  if (cut) cutAfterReply(ctx.req, ctx.res);
}

export const routes: readonly RouteEntry[] = [
  {
    method: "GET",
    match: "/api/scan",
    handler: handleScanGet,
    classification: { access: "read", closure: "none" },
  },
  {
    method: "POST",
    match: "/api/scan",
    handler: handleScanPost,
    classification: { access: "pi", closure: "none" },
  },
  {
    method: "POST",
    match: "/api/upload",
    handler: handleUpload,
    classification: { access: "pi", closure: "none" },
  },
  {
    method: "POST",
    match: "/api/concurso/edital",
    handler: handleEditalUpload,
    classification: { access: "pi", closure: "none" },
  },
  {
    method: "GET",
    match: "/api/concurso/profile",
    handler: handleProfileLookup,
    classification: { access: "read", closure: "none" },
  },
];
