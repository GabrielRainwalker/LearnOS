/**
 * Temporary figure exports (S-61).
 *
 * The TUI cannot show an image, so `/figure` hands the operating system's
 * viewer a copy under `<figuresDir>/.open/`. The copy is disposable by design:
 * `cleanupExports` removes the whole `.open/` folder when the harness hides the
 * source. The original under `figures/<sourceId>/` is never touched.
 */
import { spawn } from "node:child_process";
import { copyFileSync, mkdirSync, rmSync } from "node:fs";
import { extname, join, resolve } from "node:path";

import type { FigureAsset } from "../../src/state/evidence-store.ts";

/** The subfolder of the profile's figures dir that holds exported copies. */
export const FIGURE_EXPORTS_DIR = ".open";

/** Where `/figure` copies the asset before opening it. */
export function exportsDir(figuresDir: string): string {
  return join(figuresDir, FIGURE_EXPORTS_DIR);
}

/** Deletes every exported copy; idempotent and never touches the originals. */
export function cleanupExports(figuresDir: string): void {
  rmSync(exportsDir(figuresDir), { recursive: true, force: true });
}

export interface Opener {
  command: string;
  args: string[];
}

/**
 * The platform viewer, or the executable named by `LEARNING_OS_FIGURE_OPENER`
 * (tests point it at a script that records its argument).
 */
export function openerFor(
  file: string,
  platform: NodeJS.Platform = process.platform,
  env: Record<string, string | undefined> = process.env,
): Opener {
  const override = env["LEARNING_OS_FIGURE_OPENER"]?.trim();
  if (override) return { command: override, args: [file] };
  if (platform === "win32") return { command: "cmd", args: ["/c", "start", "", file] };
  if (platform === "darwin") return { command: "open", args: [file] };
  return { command: "xdg-open", args: [file] };
}

/**
 * Copies `asset.file` (relative to the figures dir) into `.open/` under the
 * asset id plus its original extension, and returns the copy's path.
 */
export function exportCopy(figuresDir: string, asset: FigureAsset): string {
  const source = resolve(figuresDir, asset.file);
  const target = join(exportsDir(figuresDir), `${asset.assetId}${extname(asset.file)}`);
  mkdirSync(exportsDir(figuresDir), { recursive: true });
  copyFileSync(source, target);
  return target;
}

/**
 * Exports the asset and spawns the opener detached with ignored stdio, so the
 * viewer outlives the Pi turn and never blocks it. Returns the copy's path.
 */
export function openExport(figuresDir: string, asset: FigureAsset): string {
  const copy = exportCopy(figuresDir, asset);
  const opener = openerFor(copy);
  const child = spawn(opener.command, opener.args, { detached: true, stdio: "ignore" });
  // A missing viewer must not crash the session; `/figure` already notified.
  child.on("error", () => {});
  child.unref();
  return copy;
}

/**
 * Hands a URL to the system browser through the same opener `/figure` uses.
 * This process never fetches the page: a video segment is opened, not
 * downloaded (S-100).
 */
export function openUrl(url: string): Opener {
  const opener = openerFor(url);
  const child = spawn(opener.command, opener.args, { detached: true, stdio: "ignore" });
  // A missing browser must not crash the session; `/video` already notified.
  child.on("error", () => {});
  child.unref();
  return opener;
}
