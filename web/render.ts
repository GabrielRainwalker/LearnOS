/**
 * S-113 — PDF page renders for the web viewer.
 *
 * A page is rendered with Poppler's `pdftoppm` into
 * `os.tmpdir()/learning-os-web-<token>/`. The directory belongs to one server
 * instance and is wiped when the harness hides the source (and at server exit),
 * so a closed source leaves no cached page behind. Nothing here decides
 * visibility: the server has already read `.web-state.json` before calling.
 */
import { spawnSync } from "node:child_process";
import { createHash, randomBytes } from "node:crypto";
import { existsSync, mkdirSync, renameSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { pdfPageCount, popplerTool } from "../src/ingestion/poppler.ts";

const MAX_OUTPUT_BYTES = 64 * 1024 * 1024;
const RENDER_TIMEOUT_MS = 30_000;

/** The per-server directory named by the S-113 public interface. */
export function renderDirectory(token: string): string {
  const safe = token.replace(/[^A-Za-z0-9_-]/g, "") || "anonymous";
  return join(tmpdir(), `learning-os-web-${safe}`);
}

export class PageRenderCache {
  readonly dir: string;

  constructor(token: string) {
    this.dir = renderDirectory(token);
  }

  /**
   * Renders one 1-based page and returns the PNG's path, or null when the page
   * does not exist. Repeated requests reuse the same file; the caller decides
   * when the whole directory is revoked.
   */
  render(pdfPath: string, page: number): string | null {
    if (!Number.isInteger(page) || page < 1) return null;
    const target = join(this.dir, `${pageKey(pdfPath, page)}.png`);
    if (existsSync(target)) return target;
    if (page > pdfPageCount(pdfPath)) return null;

    mkdirSync(this.dir, { recursive: true });
    const prefix = join(this.dir, `render-${randomBytes(8).toString("hex")}`);
    const produced = `${prefix}.png`;
    const result = spawnSync(
      popplerTool("pdftoppm"),
      ["-png", "-f", String(page), "-l", String(page), "-singlefile", pdfPath, prefix],
      { encoding: "utf8", maxBuffer: MAX_OUTPUT_BYTES, timeout: RENDER_TIMEOUT_MS },
    );
    if (result.error !== undefined || result.status !== 0 || !existsSync(produced)) {
      rmSync(produced, { force: true });
      return null;
    }
    renameSync(produced, target);
    return target;
  }

  /** Removes every rendered page; later requests render again from the PDF. */
  wipe(): void {
    rmSync(this.dir, { recursive: true, force: true });
  }
}

/** A stable file name per PDF path and page; no caller input reaches the path. */
function pageKey(pdfPath: string, page: number): string {
  return createHash("sha256").update(pdfPath).update("\0").update(String(page)).digest("hex").slice(0, 24);
}
