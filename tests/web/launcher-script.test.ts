/**
 * S-271 — the tray launcher follows a server that exits by itself.
 *
 * There is no Windows runner for PowerShell, so the check reads the script text:
 * exit code 0 disposes the tray and exits; other codes keep the failure balloon;
 * exit code 75 keeps the restart.
 */
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, it } from "node:test";
import { fileURLToPath } from "node:url";

const REPO_ROOT = fileURLToPath(new URL("../..", import.meta.url));

function readLauncher(): string {
  return readFileSync(join(REPO_ROOT, "launcher", "learning-os.ps1"), "utf8").replace(/^\uFEFF/u, "");
}

function handlerBlock(script: string, registration: string): string {
  const at = script.indexOf(registration);
  assert.ok(at >= 0, `the launcher registers ${registration}`);
  const open = script.indexOf("{", at);
  assert.ok(open >= 0, `${registration} has a handler body`);
  let depth = 0;
  for (let index = open; index < script.length; index += 1) {
    const char = script[index];
    if (char === "{") depth += 1;
    else if (char === "}") {
      depth -= 1;
      if (depth === 0) return script.slice(open + 1, index);
    }
  }
  return assert.fail(`${registration} closes its handler body`);
}

describe("S-271 — launcher follows the server exit code", () => {
  it("the watch loop disposes the tray and exits on exit code 0", () => {
    const tick = handlerBlock(readLauncher(), "$watch.add_Tick(");

    const zeroStart = tick.indexOf("$exitCode -eq 0");
    assert.ok(zeroStart >= 0, "the watch loop checks for exit code 0");
    const zeroEnd = tick.indexOf('$tail = ""', zeroStart);
    assert.ok(zeroEnd > zeroStart, "the exit code 0 branch runs before the failure balloon");
    const zeroBranch = tick.slice(zeroStart, zeroEnd);
    assert.match(zeroBranch, /\$tray\.Visible\s*=\s*\$false/u, "the tray icon is hidden");
    assert.match(zeroBranch, /\$tray\.Dispose\(\)/u, "the tray icon is disposed");
    assert.match(zeroBranch, /^\s*exit 0\s*$/mu, "the launcher exits without a balloon");
    assert.doesNotMatch(zeroBranch, /ShowBalloonTip/u, "no error balloon on a clean server exit");
  });

  it("other exit codes keep the failure balloon and code 75 keeps the restart", () => {
    const tick = handlerBlock(readLauncher(), "$watch.add_Tick(");

    assert.match(tick, /\$server\.ExitCode\s+-eq\s+75/u, "exit code 75 still restarts");
    assert.match(tick, /Start-Server/u, "the restart starts the server again");
    assert.match(tick, /Start-Browser \$script:instance/u, "the restart reopens the browser");
    assert.match(tick, /ShowBalloonTip\([\s\S]*o Learning_OS parou/u, "other codes keep the balloon");

    const comparisons = readLauncher()
      .split(/\r?\n/u)
      .filter((line) => /ExitCode/.test(line) && /-eq/.test(line))
      .map((line) => line.trim());
    for (const line of comparisons) {
      assert.match(line, /ExitCode\s+-eq\s+75/u, `only 75 compares with ExitCode directly: ${line}`);
    }
  });
});
