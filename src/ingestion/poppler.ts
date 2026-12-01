/**
 * Poppler adapter (S-59, decision D1).
 *
 * The PDF text layer comes from `pdftotext`; no npm dependency and no call to
 * Poppler from `src/core` or `src/state`. `LEARNING_OS_POPPLER_DIR` points at
 * a directory that holds the executables (needed on Windows without PATH
 * changes); otherwise the tool is looked up on PATH.
 */
import { spawnSync } from "node:child_process";
import { existsSync, readdirSync, renameSync } from "node:fs";
import { basename, dirname, join } from "node:path";
import { type OutlineEntry, parseOutlineXml } from "./chapters.ts";
import type { Box } from "./figure-box.ts";
import { splitPages } from "./pdf-text.ts";

export type PopplerTool = "pdftotext" | "pdfimages" | "pdfinfo" | "pdftoppm" | "pdftohtml";

const POPPLER_DIR_ENV = "LEARNING_OS_POPPLER_DIR";
const MAX_OUTPUT_BYTES = 64 * 1024 * 1024;

/** Poppler is a host prerequisite; the message tells the learner how to install it. */
export class PopplerMissingError extends Error {
  constructor(
    readonly tool: PopplerTool,
    detail?: string,
  ) {
    super(
      `Poppler não encontrado: não consegui executar '${tool}'. ` +
        "Instale poppler-utils (Linux) ou Poppler (macOS/Windows) e, se preciso, " +
        `defina ${POPPLER_DIR_ENV}.${detail ? ` (${detail})` : ""}`,
    );
    this.name = "PopplerMissingError";
  }
}

/**
 * `<LEARNING_OS_POPPLER_DIR>/<tool>[.exe]` when the variable is set, otherwise
 * the bare tool name on PATH. Refuses early when the configured directory does
 * not contain the executable.
 */
export function popplerTool(tool: PopplerTool): string {
  const configured = process.env[POPPLER_DIR_ENV]?.trim();
  if (!configured) return tool;
  const executable = process.platform === "win32" ? `${tool}.exe` : tool;
  const candidate = join(configured, executable);
  if (!existsSync(candidate)) {
    throw new PopplerMissingError(tool, `${candidate} não existe`);
  }
  return candidate;
}

/** Runs `pdftotext -layout -enc UTF-8 <pdf> -` and returns its stdout. */
export function pdfToText(pdfPath: string): string {
  const tool = popplerTool("pdftotext");
  const result = spawnSync(tool, ["-layout", "-enc", "UTF-8", pdfPath, "-"], {
    encoding: "utf8",
    maxBuffer: MAX_OUTPUT_BYTES,
  });

  if (result.error) {
    const code = (result.error as NodeJS.ErrnoException).code;
    if (code === "ENOENT" || code === "EACCES") {
      throw new PopplerMissingError("pdftotext", result.error.message);
    }
    throw new Error(`Falha ao executar pdftotext: ${result.error.message}`);
  }
  if (result.status !== 0) {
    const stderr = (result.stderr ?? "").trim();
    throw new Error(`pdftotext falhou ao ler '${pdfPath}'${stderr ? `: ${stderr}` : ""}`);
  }
  return result.stdout;
}

/**
 * Runs `pdftotext -enc UTF-8 <pdf> -` in Poppler's default reading-order mode
 * and returns one string per page, with empty pages kept in place. This is the
 * mode that follows two-column pages in reading order; `pdfToText` keeps
 * `-layout` for the verbatim corpus.
 */
export function pdfToTextPages(pdfPath: string): string[] {
  const tool = popplerTool("pdftotext");
  const result = spawnSync(tool, ["-enc", "UTF-8", pdfPath, "-"], {
    encoding: "utf8",
    maxBuffer: MAX_OUTPUT_BYTES,
  });

  if (result.error) {
    const code = (result.error as NodeJS.ErrnoException).code;
    if (code === "ENOENT" || code === "EACCES") {
      throw new PopplerMissingError("pdftotext", result.error.message);
    }
    throw new Error(`Falha ao executar pdftotext: ${result.error.message}`);
  }
  if (result.status !== 0) {
    const stderr = (result.stderr ?? "").trim();
    throw new Error(`pdftotext falhou ao ler '${pdfPath}'${stderr ? `: ${stderr}` : ""}`);
  }
  return splitPages(result.stdout);
}

/** Page count from `pdfinfo`; a missing or malformed line is an error. */
export function pdfPageCount(pdfPath: string): number {
  const tool = popplerTool("pdfinfo");
  const result = spawnSync(tool, [pdfPath], {
    encoding: "utf8",
    maxBuffer: MAX_OUTPUT_BYTES,
  });
  throwOnFailure(result, "pdfinfo", pdfPath);
  const match = /^Pages:\s*(\d+)\s*$/m.exec(result.stdout);
  if (!match?.[1]) {
    throw new Error(`pdfinfo não informou o número de páginas de '${pdfPath}'`);
  }
  return Number(match[1]);
}

/**
 * S-137 — the document outline (bookmarks) as `pdftohtml -xml -i -stdout`
 * reports it: `<outline><item page="N">Title</item>…</outline>`, where `page`
 * is the PDF page index. Only top-level items are chapters; a nested
 * `<outline>` is ignored. `null` when the PDF has no outline at all.
 */
export function pdfOutline(pdfPath: string): OutlineEntry[] | null {
  const tool = popplerTool("pdftohtml");
  const result = spawnSync(tool, ["-xml", "-i", "-stdout", pdfPath], {
    encoding: "utf8",
    maxBuffer: MAX_OUTPUT_BYTES,
  });
  throwOnFailure(result, "pdftohtml", pdfPath);
  const entries = parseOutlineXml(result.stdout);
  return entries.length > 0 ? entries : null;
}

/**
 * Renders page 1 of `pdfPath` as a PNG at `pngPath` with `pdftoppm -png -f 1
 * -l 1 -singlefile`. The caller checks the page count first; this function
 * never decides how many pages are acceptable.
 */
export function pdfFirstPageToPng(pdfPath: string, pngPath: string): void {
  const target = pngPath.endsWith(".png") ? pngPath : `${pngPath}.png`;
  const prefix = target.slice(0, -".png".length);
  const tool = popplerTool("pdftoppm");
  const result = spawnSync(tool, ["-png", "-f", "1", "-l", "1", "-singlefile", pdfPath, prefix], {
    encoding: "utf8",
    maxBuffer: MAX_OUTPUT_BYTES,
  });
  throwOnFailure(result, "pdftoppm", pdfPath);
  if (!existsSync(target)) {
    throw new Error(`pdftoppm não gerou a imagem de '${pdfPath}'`);
  }
  if (target !== pngPath) renameSync(target, pngPath);
}

/**
 * Renders one page of `pdfPath` as a PNG at `pngPath` with `pdftoppm -png -r
 * <dpi> -f <page> -l <page> -singlefile`. Used for exam pages whose text layer
 * is missing or garbled. The caller checks the page count first.
 */
export function pdfPageToPng(pdfPath: string, page: number, pngPath: string, dpi: number): void {
  if (!Number.isInteger(page) || page < 1) {
    throw new Error(`número de página inválido: ${page}`);
  }
  if (!Number.isFinite(dpi) || dpi <= 0) {
    throw new Error(`dpi inválido: ${dpi}`);
  }

  const target = pngPath.endsWith(".png") ? pngPath : `${pngPath}.png`;
  const prefix = target.slice(0, -".png".length);
  const tool = popplerTool("pdftoppm");
  const result = spawnSync(
    tool,
    ["-png", "-r", String(Math.round(dpi)), "-f", String(page), "-l", String(page), "-singlefile", pdfPath, prefix],
    { encoding: "utf8", maxBuffer: MAX_OUTPUT_BYTES },
  );
  throwOnFailure(result, "pdftoppm", pdfPath);
  if (!existsSync(target)) {
    throw new Error(`pdftoppm não gerou a imagem da página ${page} de '${pdfPath}'`);
  }
  if (target !== pngPath) renameSync(target, pngPath);
}

/**
 * Renders one page as a PNG cropped to `box`, in pixels at `dpi`, with
 * `pdftoppm -png -r <dpi> -x -y -W -H -f <page> -l <page> -singlefile`. Used by
 * the S-128 bank builder to keep only the figure of a `needsFigure` question.
 * The box comes from `cropBox`, which already clamped it to the page.
 */
export function pdfCropToPng(pdfPath: string, page: number, box: Box, pngPath: string, dpi: number): void {
  if (!Number.isInteger(page) || page < 1) {
    throw new Error(`número de página inválido: ${page}`);
  }
  if (!Number.isFinite(dpi) || dpi <= 0) {
    throw new Error(`dpi inválido: ${dpi}`);
  }
  if (![box.x, box.y, box.w, box.h].every((value) => Number.isFinite(value)) || box.w < 1 || box.h < 1) {
    throw new Error(`caixa inválida: ${JSON.stringify(box)}`);
  }

  const target = pngPath.endsWith(".png") ? pngPath : `${pngPath}.png`;
  const prefix = target.slice(0, -".png".length);
  const tool = popplerTool("pdftoppm");
  const result = spawnSync(
    tool,
    [
      "-png",
      "-r",
      String(Math.round(dpi)),
      "-f",
      String(page),
      "-l",
      String(page),
      "-x",
      String(Math.max(0, Math.round(box.x))),
      "-y",
      String(Math.max(0, Math.round(box.y))),
      "-W",
      String(Math.max(1, Math.round(box.w))),
      "-H",
      String(Math.max(1, Math.round(box.h))),
      "-singlefile",
      pdfPath,
      prefix,
    ],
    { encoding: "utf8", maxBuffer: MAX_OUTPUT_BYTES },
  );
  throwOnFailure(result, "pdftoppm", pdfPath);
  if (!existsSync(target)) {
    throw new Error(`pdftoppm não gerou o recorte da página ${page} de '${pdfPath}'`);
  }
  if (target !== pngPath) renameSync(target, pngPath);
}

/**
 * Size of one page in PDF points from `pdfinfo -f <page> -l <page>`:
 * `Page 2 size: 612 x 792 pts (letter)` (or `Page size:` on page 1). The S-128
 * figure geometry converts this to the pixels of the locating render.
 */
export function pdfPageSize(pdfPath: string, page: number): { w: number; h: number } {
  if (!Number.isInteger(page) || page < 1) {
    throw new Error(`número de página inválido: ${page}`);
  }
  const tool = popplerTool("pdfinfo");
  const result = spawnSync(tool, ["-f", String(page), "-l", String(page), pdfPath], {
    encoding: "utf8",
    maxBuffer: MAX_OUTPUT_BYTES,
  });
  throwOnFailure(result, "pdfinfo", pdfPath);
  const match = /^Page(?:\s+\d+)?\s+size:\s*([\d.]+)\s+x\s+([\d.]+)\s+pts\b/m.exec(result.stdout);
  const width = Number(match?.[1]);
  const height = Number(match?.[2]);
  if (!Number.isFinite(width) || !Number.isFinite(height) || width <= 0 || height <= 0) {
    throw new Error(`pdfinfo não informou o tamanho da página ${page} de '${pdfPath}'`);
  }
  return { w: width, h: height };
}

/** One raster image listed by `pdfimages -list`. */
export interface PdfImageInfo {
  /** 1-based page that holds the image. */
  page: number;
  /** 0-based image number as `pdfimages` names it. */
  index: number;
  width: number;
  height: number;
}

/** One PNG written by `pdfimages -png -p`. */
export interface PdfImageFile {
  page: number;
  index: number;
  path: string;
}

/**
 * `pdfimages -list <pdf>`: page, image number and pixel size of every raster
 * image. Inline masks (`smask`) are provenance of an image, not a figure of
 * their own, so only rows of type `image` are returned.
 */
export function pdfImagesList(pdfPath: string): PdfImageInfo[] {
  const tool = popplerTool("pdfimages");
  const result = spawnSync(tool, ["-list", pdfPath], {
    encoding: "utf8",
    maxBuffer: MAX_OUTPUT_BYTES,
  });
  throwOnFailure(result, "pdfimages", pdfPath);
  return parsePdfImagesList(result.stdout);
}

/**
 * `pdfimages -png -p <pdf> <outputPrefix>` writes `<prefix>-ppp-nnn.png`, where
 * `ppp` is the page and `nnn` the image number. Returns the files it wrote; the
 * caller owns the directory and decides which sizes are figures.
 */
export function pdfImagesExtract(pdfPath: string, outputPrefix: string): PdfImageFile[] {
  const tool = popplerTool("pdfimages");
  const result = spawnSync(tool, ["-png", "-p", pdfPath, outputPrefix], {
    encoding: "utf8",
    maxBuffer: MAX_OUTPUT_BYTES,
  });
  throwOnFailure(result, "pdfimages", pdfPath);

  const directory = dirname(outputPrefix);
  const prefix = basename(outputPrefix);
  const pattern = new RegExp(`^${escapeRegExp(prefix)}-(\\d+)-(\\d+)\\.png$`, "i");
  return readdirSync(directory)
    .map((name) => ({ name, match: pattern.exec(name) }))
    .filter((entry): entry is { name: string; match: RegExpExecArray } => entry.match !== null)
    .map(({ name, match }) => ({
      page: Number(match[1]),
      index: Number(match[2]),
      path: join(directory, name),
    }));
}

function parsePdfImagesList(output: string): PdfImageInfo[] {
  const images: PdfImageInfo[] = [];
  for (const line of output.split(/\r?\n/)) {
    const fields = line.trim().split(/\s+/);
    if (fields.length < 5 || fields[2] !== "image") continue;
    const page = Number(fields[0]);
    const index = Number(fields[1]);
    const width = Number(fields[3]);
    const height = Number(fields[4]);
    if (![page, index, width, height].every((value) => Number.isInteger(value))) continue;
    images.push({ page, index, width, height });
  }
  return images;
}

function throwOnFailure(result: ReturnType<typeof spawnSync>, tool: PopplerTool, pdfPath: string): void {
  if (result.error) {
    const code = (result.error as NodeJS.ErrnoException).code;
    if (code === "ENOENT" || code === "EACCES") {
      throw new PopplerMissingError(tool, result.error.message);
    }
    throw new Error(`Falha ao executar ${tool}: ${result.error.message}`);
  }
  if (result.status !== 0) {
    const stderr = String(result.stderr ?? "").trim();
    throw new Error(`${tool} falhou ao ler '${pdfPath}'${stderr ? `: ${stderr}` : ""}`);
  }
}

function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}
