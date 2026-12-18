/**
 * S-221 — static assets, source pages, figures/crops, notebook export, KaTeX
 * and fonts.
 */
import { spawnSync } from "node:child_process";
import { createHash, randomBytes } from "node:crypto";
import { existsSync, mkdirSync, readdirSync, readFileSync, renameSync, rmSync, statSync } from "node:fs";
import { readFile } from "node:fs/promises";
import { extname, join, resolve, sep } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { fileURLToPath } from "node:url";

import { figureVisible, type PromptFigureVisibility } from "../../src/core/policy.ts";
import { pdfPageCount, popplerTool } from "../../src/ingestion/poppler.ts";
import { loadCatalogSet } from "../../src/packs/catalog.ts";
import { readSimulation } from "../views/index.ts";
import {
  notebookClosed,
  type RouteContext,
  type RouteEntry,
  sendJson,
  visibilityOf,
  WEB_STATE_STALE_MS,
  type WebState,
} from "./session.ts";

const PAGE_ROUTE_PATTERN = /^\/api\/source\/([^/]+)\/page\/(\d+)\.png$/;
const COVER_ROUTE_PATTERN = /^\/api\/source\/([^/]+)\/cover\.png$/;
const FIGURE_ROUTE_PATTERN = /^\/api\/figure\/([^/]+)$/;
const COVER_MAX_WIDTH = 360;
const COVER_RENDER_TIMEOUT_MS = 30_000;
const COVER_MAX_OUTPUT_BYTES = 64 * 1024 * 1024;

const KATEX_PREFIX = "/vendor/katex/";
const KATEX_DIST = fileURLToPath(new URL("../../node_modules/katex/dist/", import.meta.url));
const KATEX_TYPES: Readonly<Record<string, string>> = {
  ".css": "text/css; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".mjs": "text/javascript; charset=utf-8",
  ".ttf": "font/ttf",
  ".woff": "font/woff",
  ".woff2": "font/woff2",
};

const FONTS_STYLESHEET = "/fonts.css";
const FONTS_PREFIX = "/fonts/";
const FONT_TYPES: Readonly<Record<string, string>> = {
  ".woff2": "font/woff2",
};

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

const FIGURE_TYPES: Readonly<Record<string, string>> = {
  ".gif": "image/gif",
  ".jpeg": "image/jpeg",
  ".jpg": "image/jpeg",
  ".png": "image/png",
  ".svg": "image/svg+xml",
  ".webp": "image/webp",
};

interface StaticFile {
  path: string;
  contentType: string;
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

async function serveStatic(res: RouteContext["res"], publicDir: string, pathname: string): Promise<void> {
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
  res.end(content);
}

async function serveKatex(res: RouteContext["res"], pathname: string, token: string): Promise<void> {
  const root = resolve(KATEX_DIST);
  let decoded: string;
  try {
    decoded = decodeURIComponent(pathname.slice(KATEX_PREFIX.length));
  } catch {
    sendJson(res, 404, { error: "not found" });
    return;
  }
  if (decoded.length === 0 || decoded.includes("\0") || decoded.includes("\\")) {
    sendJson(res, 404, { error: "not found" });
    return;
  }
  const file = resolve(root, decoded);
  if (file !== root && !file.startsWith(root + sep)) {
    sendJson(res, 404, { error: "not found" });
    return;
  }
  const contentType = KATEX_TYPES[extname(file).toLowerCase()];
  if (contentType === undefined) {
    sendJson(res, 404, { error: "not found" });
    return;
  }

  if (contentType.startsWith("text/css")) {
    let css: string;
    try {
      css = await readFile(file, "utf8");
    } catch {
      sendJson(res, 404, { error: "not found" });
      return;
    }
    const withToken = css.replace(
      /url\(fonts\/([^)]+)\)/g,
      (_match: string, font: string) => `url(fonts/${font}?t=${encodeURIComponent(token)})`,
    );
    sendContent(res, withToken, contentType);
    return;
  }

  if (contentType.startsWith("text/javascript")) {
    let script: string;
    try {
      script = await readFile(file, "utf8");
    } catch {
      sendJson(res, 404, { error: "not found" });
      return;
    }
    const encoded = encodeURIComponent(token);
    const withToken = script.replace(
      /((?:from|import)\s*\(?\s*["'])(\.{1,2}\/[^"'?]+\.m?js)(["'])/g,
      (_match: string, before: string, specifier: string, quote: string) =>
        `${before}${specifier}?t=${encoded}${quote}`,
    );
    sendContent(res, withToken, contentType);
    return;
  }

  await sendFile(res, file, contentType);
}

async function serveFontsStylesheet(res: RouteContext["res"], publicDir: string, token: string): Promise<void> {
  let css: string;
  try {
    css = await readFile(join(publicDir, FONTS_STYLESHEET.slice(1)), "utf8");
  } catch {
    sendJson(res, 404, { error: "not found" });
    return;
  }
  const encoded = encodeURIComponent(token);
  const withToken = css.replace(/url\(\s*(["']?)([^"')]+)\1\s*\)/g, (whole: string, quote: string, url: string) => {
    if (/^(?:data:|https?:|\/\/)/i.test(url)) return whole;
    const separator = url.includes("?") ? "&" : "?";
    return `url(${quote}${url}${separator}t=${encoded}${quote})`;
  });
  sendContent(res, withToken, "text/css; charset=utf-8");
}

async function serveFont(res: RouteContext["res"], publicDir: string, pathname: string): Promise<void> {
  const root = resolve(publicDir, "fonts");
  let decoded: string;
  try {
    decoded = decodeURIComponent(pathname.slice(FONTS_PREFIX.length));
  } catch {
    sendJson(res, 404, { error: "not found" });
    return;
  }
  if (decoded.length === 0 || decoded.includes("\0") || decoded.includes("\\") || decoded.includes("/")) {
    sendJson(res, 404, { error: "not found" });
    return;
  }
  const file = resolve(root, decoded);
  if (file !== root && !file.startsWith(root + sep)) {
    sendJson(res, 404, { error: "not found" });
    return;
  }
  const contentType = FONT_TYPES[extname(file).toLowerCase()];
  if (contentType === undefined) {
    sendJson(res, 404, { error: "not found" });
    return;
  }
  await sendFile(res, file, contentType);
}

function sendContent(res: RouteContext["res"], content: string, contentType: string): void {
  if (res.writableEnded || res.destroyed) return;
  res.writeHead(200, {
    "Cache-Control": "no-store",
    "Content-Length": Buffer.byteLength(content),
    "Content-Type": contentType,
    "X-Content-Type-Options": "nosniff",
  });
  res.end(content);
}

/** One URL path segment after decoding; null for anything that could escape a folder. */
function safeSegment(value: string): string | null {
  let decoded: string;
  try {
    decoded = decodeURIComponent(value);
  } catch {
    return null;
  }
  if (decoded.length === 0 || decoded.includes("\0") || decoded.includes("/") || decoded.includes("\\")) return null;
  if (decoded === "." || decoded === "..") return null;
  return decoded;
}

interface FigureAssetFile {
  assetId: string;
  file: string;
  sourceId: string | null;
  figureClass: string | null;
  page: number | null;
}

function figurePage(locator: string): number | null {
  const match = /^p\.?\s*(\d+)/iu.exec(locator.trim());
  return match?.[1] === undefined ? null : Number(match[1]);
}

function figureAsset(evidenceDb: string, figuresDir: string, assetId: string): FigureAssetFile | null {
  let db: DatabaseSync | undefined;
  try {
    db = new DatabaseSync(evidenceDb, { readOnly: true });
    const row = db
      .prepare("SELECT file, source_id, figure_class, locator FROM assets WHERE asset_id = ?")
      .get(assetId) as Record<string, unknown> | undefined;
    const relative = row?.["file"];
    if (typeof relative !== "string" || relative.length === 0) return null;
    const candidate = resolve(figuresDir, relative);
    if (candidate !== figuresDir && !candidate.startsWith(figuresDir + sep)) return null;
    const sourceId = row?.["source_id"];
    const figureClass = row?.["figure_class"];
    const locator = row?.["locator"];
    return {
      assetId,
      file: candidate,
      sourceId: typeof sourceId === "string" ? sourceId : null,
      figureClass: typeof figureClass === "string" ? figureClass : null,
      page: typeof locator === "string" ? figurePage(locator) : null,
    };
  } catch {
    return null;
  } finally {
    db?.close();
  }
}

function currentReadingItemId(row: Record<string, unknown>): string | null {
  const current = row["current_item_json"];
  if (current !== null && current !== undefined) {
    try {
      const item = JSON.parse(String(current)) as { publicParameters?: Record<string, unknown> };
      const itemId = item.publicParameters?.["itemId"];
      if (typeof itemId === "string" && itemId.length > 0) return itemId;
    } catch {
      // A malformed item falls through to the target's original id.
    }
  }
  try {
    const target = JSON.parse(String(row["target_json"])) as { publicParameters?: Record<string, unknown> };
    const itemId = target.publicParameters?.["itemId"];
    return typeof itemId === "string" && itemId.length > 0 ? itemId : null;
  } catch {
    return null;
  }
}

function readingPromptFigure(
  learnerDb: string,
  evidenceDb: string,
  sessionId: string | null,
  asset: FigureAssetFile,
): { promptFigure: PromptFigureVisibility; assetSourceId: string; assetPage: number } | null {
  if (sessionId === null) return null;
  if (asset.figureClass !== "original_source_figure") return null;
  if (asset.sourceId === null || asset.page === null) return null;

  let learner: DatabaseSync | undefined;
  let evidence: DatabaseSync | undefined;
  try {
    learner = new DatabaseSync(learnerDb, { readOnly: true });
    evidence = new DatabaseSync(evidenceDb, { readOnly: true });

    const row = learner
      .prepare("SELECT mode, target_json, current_item_json FROM exercises WHERE session_id = ?")
      .get(sessionId) as Record<string, unknown> | undefined;
    if (row === undefined) return null;
    if (String(row["mode"] ?? "study") !== "study") return null;

    const itemId = currentReadingItemId(row);
    if (itemId === null) return null;

    const item = evidence
      .prepare(
        "SELECT source_id, chapter_ord, prompt_figure FROM reading_items WHERE item_id = ? AND status = 'active'",
      )
      .get(itemId) as Record<string, unknown> | undefined;
    if (item === undefined) return null;
    const promptFigure = item["prompt_figure"];
    const sourceId = item["source_id"];
    if (typeof promptFigure !== "string" || promptFigure === "" || promptFigure !== asset.assetId) return null;
    if (typeof sourceId !== "string" || sourceId !== asset.sourceId) return null;

    const chapter = evidence
      .prepare("SELECT start_page, end_page FROM source_chapters WHERE source_id = ? AND ord = ?")
      .get(sourceId, Number(item["chapter_ord"])) as Record<string, unknown> | undefined;
    if (chapter === undefined) return null;

    return {
      promptFigure: {
        assetId: asset.assetId,
        sourceId,
        startPage: Number(chapter["start_page"]),
        endPage: Number(chapter["end_page"]),
      },
      assetSourceId: asset.sourceId,
      assetPage: asset.page,
    };
  } catch {
    return null;
  } finally {
    learner?.close();
    evidence?.close();
  }
}

async function sendFile(res: RouteContext["res"], path: string, contentType: string): Promise<void> {
  let content: Buffer;
  try {
    content = await readFile(path);
  } catch {
    sendJson(res, 404, { error: "not found" });
    return;
  }
  res.writeHead(200, {
    "Cache-Control": "no-store",
    "Content-Length": content.length,
    "Content-Type": contentType,
    "X-Content-Type-Options": "nosniff",
  });
  res.end(content);
}

interface ZipEntry {
  name: string;
  data: Buffer;
  mtime: Date;
}

function crc32(data: Buffer): number {
  let crc = 0xffffffff;
  for (const byte of data) {
    crc ^= byte;
    for (let bit = 0; bit < 8; bit += 1) crc = (crc >>> 1) ^ ((crc & 1) === 1 ? 0xedb88320 : 0);
  }
  return (crc ^ 0xffffffff) >>> 0;
}

function dosTimestamp(at: Date): { time: number; date: number } {
  const year = Math.max(1980, at.getFullYear());
  return {
    time: (at.getHours() << 11) | (at.getMinutes() << 5) | Math.floor(at.getSeconds() / 2),
    date: ((year - 1980) << 9) | ((at.getMonth() + 1) << 5) | at.getDate(),
  };
}

function zipStore(entries: readonly ZipEntry[]): Buffer {
  const localParts: Buffer[] = [];
  const centralParts: Buffer[] = [];
  let offset = 0;

  for (const entry of entries) {
    const name = Buffer.from(entry.name, "utf8");
    const checksum = crc32(entry.data);
    const stamp = dosTimestamp(entry.mtime);

    const local = Buffer.alloc(30);
    local.writeUInt32LE(0x04034b50, 0);
    local.writeUInt16LE(20, 4);
    local.writeUInt16LE(0x0800, 6);
    local.writeUInt16LE(0, 8);
    local.writeUInt16LE(stamp.time, 10);
    local.writeUInt16LE(stamp.date, 12);
    local.writeUInt32LE(checksum, 14);
    local.writeUInt32LE(entry.data.length, 18);
    local.writeUInt32LE(entry.data.length, 22);
    local.writeUInt16LE(name.length, 26);
    local.writeUInt16LE(0, 28);
    localParts.push(local, name, entry.data);

    const central = Buffer.alloc(46);
    central.writeUInt32LE(0x02014b50, 0);
    central.writeUInt16LE(20, 4);
    central.writeUInt16LE(20, 6);
    central.writeUInt16LE(0x0800, 8);
    central.writeUInt16LE(0, 10);
    central.writeUInt16LE(stamp.time, 12);
    central.writeUInt16LE(stamp.date, 14);
    central.writeUInt32LE(checksum, 16);
    central.writeUInt32LE(entry.data.length, 20);
    central.writeUInt32LE(entry.data.length, 24);
    central.writeUInt16LE(name.length, 28);
    central.writeUInt16LE(0, 30);
    central.writeUInt16LE(0, 32);
    central.writeUInt16LE(0, 34);
    central.writeUInt16LE(0, 36);
    central.writeUInt32LE(0, 38);
    central.writeUInt32LE(offset, 42);
    centralParts.push(central, name);

    offset += local.length + name.length + entry.data.length;
  }

  const central = Buffer.concat(centralParts);
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0);
  end.writeUInt16LE(0, 4);
  end.writeUInt16LE(0, 6);
  end.writeUInt16LE(entries.length, 8);
  end.writeUInt16LE(entries.length, 10);
  end.writeUInt32LE(central.length, 12);
  end.writeUInt32LE(offset, 16);
  end.writeUInt16LE(0, 20);

  return Buffer.concat([...localParts, central, end]);
}

async function requireVisible(ctx: RouteContext): Promise<boolean> {
  const visibility = visibilityOf(await ctx.readState());
  ctx.announce(visibility);
  if (visibility === "visible") return true;
  ctx.renders.wipe();
  sendJson(ctx.res, 403, { error: "source is hidden" });
  return false;
}

/**
 * S-242 — the settings row `cover:<sourceId>` holds `page:<n>` or `simple`.
 * The route only needs the page; `simple` keeps page 1 as the fallback image.
 */
function coverPageChoice(learnerDbPath: string, sourceId: string): number {
  if (!existsSync(learnerDbPath)) return 1;
  let db: DatabaseSync | undefined;
  try {
    db = new DatabaseSync(learnerDbPath, { readOnly: true });
    const row = db.prepare("SELECT value FROM settings WHERE key = ?").get(`cover:${sourceId}`) as
      | Record<string, unknown>
      | undefined;
    const raw = row === undefined ? "" : String(row["value"] ?? "").trim();
    const match = /^page:(\d+)$/u.exec(raw);
    if (match?.[1] !== undefined) {
      const page = Number(match[1]);
      if (Number.isSafeInteger(page) && page >= 1) return page;
    }
    return 1;
  } catch {
    return 1;
  } finally {
    db?.close();
  }
}

function targetSourceIdsFromJson(raw: unknown): string[] {
  try {
    const target = JSON.parse(String(raw)) as { sourceIds?: unknown };
    return Array.isArray(target.sourceIds)
      ? target.sourceIds.filter((id): id is string => typeof id === "string" && id.length > 0)
      : [];
  } catch {
    return [];
  }
}

/** S-242 — the sourceIds of the exercise target the fresh web state is bound to. */
function boundTargetSourceIds(learnerDbPath: string, state: WebState): string[] {
  if (!existsSync(learnerDbPath)) return [];
  let db: DatabaseSync | undefined;
  try {
    db = new DatabaseSync(learnerDbPath, { readOnly: true });
    if (state.sessionId !== null) {
      const row = db.prepare("SELECT target_json FROM exercises WHERE session_id = ?").get(state.sessionId) as
        | Record<string, unknown>
        | undefined;
      if (row !== undefined) return targetSourceIdsFromJson(row["target_json"]);
    }
    if (state.targetId !== null) {
      const rows = db.prepare("SELECT target_json FROM exercises ORDER BY updated_at DESC, session_id").all() as Record<
        string,
        unknown
      >[];
      for (const row of rows) {
        try {
          const target = JSON.parse(String(row["target_json"])) as { targetId?: unknown };
          if (target.targetId === state.targetId) return targetSourceIdsFromJson(row["target_json"]);
        } catch {
          // Malformed rows are skipped; the catalog fallback still runs.
        }
      }
    }
    return [];
  } catch {
    return [];
  } finally {
    db?.close();
  }
}

function catalogTargetSourceIds(ctx: RouteContext, targetId: string): string[] {
  try {
    const catalog = loadCatalogSet(join(ctx.profileDir, "catalog"));
    const target = catalog.targets.find((candidate) => candidate.targetId === targetId);
    return target?.sourceIds === undefined ? [] : [...target.sourceIds];
  } catch {
    return [];
  }
}

/**
 * S-242 — the `cover` closure: only a fresh web state that hides the source
 * *and* binds a target naming it makes the route answer 404. No session,
 * another material or a stale state all keep their covers.
 */
async function coverRefused(ctx: RouteContext, sourceId: string): Promise<boolean> {
  const state = await ctx.readState();
  if (state === null) return false;
  if (state.sourceVisibility !== "hidden") return false;
  const updated = Date.parse(state.updatedAt);
  if (!Number.isFinite(updated) || Date.now() - updated > WEB_STATE_STALE_MS) return false;
  if (state.sessionId === null) return false;
  let sourceIds = boundTargetSourceIds(ctx.learnerDbPath, state);
  if (sourceIds.length === 0 && state.targetId !== null) {
    sourceIds = catalogTargetSourceIds(ctx, state.targetId);
  }
  return sourceIds.includes(sourceId);
}

function coverCachePath(ctx: RouteContext, sourceId: string, pdfPath: string, page: number): string {
  const key = createHash("sha256")
    .update(pdfPath)
    .update("\0")
    .update(sourceId)
    .update("\0")
    .update(String(page))
    .digest("hex")
    .slice(0, 24);
  return join(ctx.profileDir, "covers", `${key}.png`);
}

/** S-242 — renders at most 360 px wide into `<profile>/covers/`, or null on failure. */
function renderCover(ctx: RouteContext, sourceId: string, pdfPath: string, page: number): string | null {
  const target = coverCachePath(ctx, sourceId, pdfPath, page);
  if (existsSync(target)) return target;
  try {
    if (page < 1 || page > pdfPageCount(pdfPath)) return null;
  } catch {
    return null;
  }

  const directory = join(ctx.profileDir, "covers");
  try {
    mkdirSync(directory, { recursive: true });
  } catch {
    return null;
  }
  const prefix = join(directory, `render-${randomBytes(8).toString("hex")}`);
  const produced = `${prefix}.png`;
  const result = spawnSync(
    popplerTool("pdftoppm"),
    [
      "-png",
      "-f",
      String(page),
      "-l",
      String(page),
      "-singlefile",
      "-scale-to-x",
      String(COVER_MAX_WIDTH),
      "-scale-to-y",
      "-1",
      pdfPath,
      prefix,
    ],
    { encoding: "utf8", maxBuffer: COVER_MAX_OUTPUT_BYTES, timeout: COVER_RENDER_TIMEOUT_MS },
  );
  if (result.error !== undefined || result.status !== 0 || !existsSync(produced)) {
    rmSync(produced, { force: true });
    return null;
  }
  try {
    renameSync(produced, target);
  } catch {
    rmSync(produced, { force: true });
    return existsSync(target) ? target : null;
  }
  return target;
}

async function serveCover(ctx: RouteContext, match: RegExpExecArray): Promise<void> {
  const sourceId = safeSegment(match[1] ?? "");
  if (sourceId === null) {
    sendJson(ctx.res, 404, { error: "not found" });
    return;
  }
  if (await coverRefused(ctx, sourceId)) {
    sendJson(ctx.res, 404, { error: "not found" });
    return;
  }
  const pdfPath = join(ctx.sourcesDir, sourceId, "original.pdf");
  if (!existsSync(pdfPath)) {
    sendJson(ctx.res, 404, { error: "not found" });
    return;
  }
  const page = coverPageChoice(ctx.learnerDbPath, sourceId);
  const rendered = renderCover(ctx, sourceId, pdfPath, page);
  if (rendered === null) {
    sendJson(ctx.res, 404, { error: "not found" });
    return;
  }
  await sendFile(ctx.res, rendered, "image/png");
}

async function servePage(ctx: RouteContext, match: RegExpExecArray): Promise<void> {
  const sourceId = safeSegment(match[1] ?? "");
  const page = Number(match[2]);
  if (sourceId === null || !Number.isSafeInteger(page) || page < 1) {
    sendJson(ctx.res, 404, { error: "not found" });
    return;
  }
  if (!(await requireVisible(ctx))) return;
  const pdfPath = join(ctx.sourcesDir, sourceId, "original.pdf");
  if (!existsSync(pdfPath)) {
    sendJson(ctx.res, 404, { error: "not found" });
    return;
  }
  let rendered: string | null;
  try {
    rendered = ctx.renders.render(pdfPath, page);
  } catch (error) {
    const message = error instanceof Error ? error.message : "page rendering failed";
    sendJson(ctx.res, 500, { error: message });
    return;
  }
  if (rendered === null) {
    sendJson(ctx.res, 404, { error: "not found" });
    return;
  }
  await sendFile(ctx.res, rendered, "image/png");
}

async function serveFigure(ctx: RouteContext, match: RegExpExecArray): Promise<void> {
  const assetId = safeSegment(match[1] ?? "");
  if (assetId === null) {
    sendJson(ctx.res, 404, { error: "not found" });
    return;
  }
  const asset = figureAsset(ctx.evidenceDb, ctx.figuresDir, assetId);
  if (asset === null) {
    sendJson(ctx.res, 404, { error: "not found" });
    return;
  }

  const state = await ctx.readState();
  const simulation = readSimulation(
    { learnerDb: ctx.learnerDbPath, evidenceDb: ctx.evidenceDb },
    { sessionId: state?.sessionId ?? null },
  );
  if (simulation.active) {
    const visible = figureVisible({
      phase: simulation.phase,
      mode: "exam_simulation",
      assetId,
      currentQuestionId: simulation.currentQuestionId,
      questionFigureIds: simulation.questionFigureIds,
      approvedStimulus: false,
    });
    if (!visible) {
      sendJson(ctx.res, 403, { error: "figure is hidden during the simulation" });
      return;
    }
  } else if (asset.sourceId === null || !asset.sourceId.startsWith("bank:")) {
    const reading = readingPromptFigure(ctx.learnerDbPath, ctx.evidenceDb, state?.sessionId ?? null, asset);
    const promptVisible =
      reading !== null &&
      figureVisible({
        phase: "ClosedAttempt",
        mode: "study",
        assetId,
        currentQuestionId: null,
        questionFigureIds: [],
        approvedStimulus: false,
        promptFigure: reading.promptFigure,
        assetSourceId: reading.assetSourceId,
        assetPage: reading.assetPage,
      });
    if (!promptVisible && !(await requireVisible(ctx))) return;
  }

  const contentType = FIGURE_TYPES[extname(asset.file).toLowerCase()];
  if (contentType === undefined) {
    sendJson(ctx.res, 404, { error: "not found" });
    return;
  }
  await sendFile(ctx.res, asset.file, contentType);
}

async function handlePage(ctx: RouteContext): Promise<void> {
  const match = PAGE_ROUTE_PATTERN.exec(ctx.url.pathname);
  if (match === null) {
    sendJson(ctx.res, 404, { error: "not found" });
    return;
  }
  await servePage(ctx, match);
}

async function handleCover(ctx: RouteContext): Promise<void> {
  const match = COVER_ROUTE_PATTERN.exec(ctx.url.pathname);
  if (match === null) {
    sendJson(ctx.res, 404, { error: "not found" });
    return;
  }
  await serveCover(ctx, match);
}

async function handleFigure(ctx: RouteContext): Promise<void> {
  const match = FIGURE_ROUTE_PATTERN.exec(ctx.url.pathname);
  if (match === null) {
    sendJson(ctx.res, 404, { error: "not found" });
    return;
  }
  await serveFigure(ctx, match);
}

async function handleNotebookExport(ctx: RouteContext): Promise<void> {
  if (await notebookClosed(ctx)) {
    sendJson(ctx.res, 423, { error: "o caderno fecha junto com a fonte" });
    return;
  }

  const notesDir = join(ctx.profileDir, "notes");
  const entries: ZipEntry[] = [];
  try {
    for (const name of readdirSync(notesDir).sort()) {
      if (!name.endsWith(".md")) continue;
      const file = join(notesDir, name);
      const stat = statSync(file);
      if (!stat.isFile()) continue;
      entries.push({ name, data: readFileSync(file), mtime: stat.mtime });
    }
  } catch {
    // No notes folder yet: the export is an empty zip, not an error.
  }

  const zip = zipStore(entries);
  ctx.res.writeHead(200, {
    "Cache-Control": "no-store",
    "Content-Disposition": 'attachment; filename="caderno.zip"',
    "Content-Length": zip.length,
    "Content-Type": "application/zip",
    "X-Content-Type-Options": "nosniff",
    "X-Notebook-Folder": encodeURIComponent(notesDir),
  });
  ctx.res.end(zip);
}

async function handleKatex(ctx: RouteContext): Promise<void> {
  await serveKatex(ctx.res, ctx.url.pathname, ctx.token);
}

async function handleFontsStylesheet(ctx: RouteContext): Promise<void> {
  await serveFontsStylesheet(ctx.res, ctx.publicDir, ctx.token);
}

async function handleFont(ctx: RouteContext): Promise<void> {
  await serveFont(ctx.res, ctx.publicDir, ctx.url.pathname);
}

async function handleStatic(ctx: RouteContext): Promise<void> {
  await serveStatic(ctx.res, ctx.publicDir, ctx.url.pathname);
}

export const routes: readonly RouteEntry[] = [
  {
    method: "GET",
    match: "/api/source/:sourceId/cover.png",
    handler: handleCover,
    classification: { access: "read", closure: "cover" },
  },
  {
    method: "GET",
    match: "/api/source/:sourceId/page/:page.png",
    handler: handlePage,
    classification: { access: "read", closure: "gated" },
  },
  {
    method: "GET",
    match: "/api/figure/:assetId",
    handler: handleFigure,
    classification: { access: "read", closure: "gated" },
  },
  {
    method: "GET",
    match: "/api/notebook/export",
    handler: handleNotebookExport,
    classification: { access: "read", closure: "view" },
  },
  {
    method: "GET",
    match: /^\/vendor\/katex\//,
    handler: handleKatex,
    classification: { access: "read", closure: "none", pattern: "/vendor/katex/katex.min.css" },
  },
  {
    method: "GET",
    match: "/fonts.css",
    handler: handleFontsStylesheet,
    classification: { access: "read", closure: "none" },
  },
  {
    method: "GET",
    match: /^\/fonts\//,
    handler: handleFont,
    classification: { access: "read", closure: "none", audited: false },
  },
  {
    method: "GET",
    match: "/*",
    handler: handleStatic,
    classification: { access: "read", closure: "none" },
  },
];
