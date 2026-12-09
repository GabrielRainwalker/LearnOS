/**
 * S-179 — the Poppler check the first screen can show.
 *
 * `popplerStatus()` uses the same resolver as `importPdf` (`LEARNING_OS_POPPLER_DIR`
 * then `PATH`), reports what is missing and never throws: a learner opening
 * Início with no Poppler gets install steps instead of an error page.
 */
import assert from "node:assert/strict";
import { chmodSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, describe, it } from "node:test";

import { type PopplerStatus, popplerStatus } from "../../src/ingestion/poppler.ts";

const created: string[] = [];

function tempDir(): string {
  const dir = mkdtempSync(join(tmpdir(), "learning-os-poppler-status-"));
  created.push(dir);
  return dir;
}

function executableName(tool: string, platform: NodeJS.Platform): string {
  return platform === "win32" ? `${tool}.exe` : tool;
}

function writeTool(dir: string, tool: string): string {
  const file = join(dir, executableName(tool, process.platform));
  writeFileSync(file, "#!/bin/sh\nexit 0\n", "utf8");
  if (process.platform !== "win32") chmodSync(file, 0o755);
  return file;
}

after(() => {
  for (const dir of created) rmSync(dir, { recursive: true, force: true });
});

describe("S-179 — Poppler status", () => {
  it("reports missing pdftotext and pdftoppm without throwing", () => {
    assert.doesNotThrow(() => popplerStatus({ PATH: "" }, "linux"));
    const status: PopplerStatus = popplerStatus({ PATH: "" }, "linux");

    assert.equal(status.available, false);
    assert.deepEqual(status.missing, ["pdftotext", "pdftoppm"]);
    assert.equal(status.tools.pdftotext, null);
    assert.equal(status.tools.pdftoppm, null);
    assert.match(status.message, /poppler-utils|Poppler/i, "the learner gets install steps");
  });

  it("honors LEARNING_OS_POPPLER_DIR", () => {
    const dir = tempDir();
    const textTool = writeTool(dir, "pdftotext");
    const renderTool = writeTool(dir, "pdftoppm");

    const status = popplerStatus({ LEARNING_OS_POPPLER_DIR: dir, PATH: "" }, process.platform);
    assert.equal(status.available, true);
    assert.deepEqual(status.missing, []);
    assert.equal(status.dir, dir);
    assert.equal(status.tools.pdftotext, textTool);
    assert.equal(status.tools.pdftoppm, renderTool);

    const partial = tempDir();
    writeTool(partial, "pdftotext");
    const partialStatus = popplerStatus({ LEARNING_OS_POPPLER_DIR: partial, PATH: "" }, process.platform);
    assert.equal(partialStatus.available, false);
    assert.deepEqual(
      partialStatus.missing,
      ["pdftoppm"],
      "a configured folder is authoritative, with no PATH fallback",
    );
    assert.equal(partialStatus.tools.pdftotext, join(partial, executableName("pdftotext", process.platform)));

    // Without the variable the same folder is not considered: PATH is empty.
    const withoutDir = popplerStatus({ PATH: "" }, process.platform);
    assert.equal(withoutDir.dir, null);
    assert.deepEqual(withoutDir.missing, ["pdftotext", "pdftoppm"]);
  });
});
