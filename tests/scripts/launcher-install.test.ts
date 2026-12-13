/**
 * S-202 — `npm run launcher:install` and `launcher:uninstall`.
 *
 * The shortcut layout is deterministic and injectable, so the test writes into
 * a temp directory instead of the real Desktop or Start menu. The shortcut
 * writer is injected too: on Windows the real writer is PowerShell's
 * `WScript.Shell`, which CI cannot run.
 *
 * The second test is a static check of the PowerShell launcher: it must never
 * read `.env` and must never print the session token it reads from the instance
 * file.
 */
import assert from "node:assert/strict";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { describe, it } from "node:test";
import { fileURLToPath } from "node:url";

import {
  installLauncher,
  type LauncherOptions,
  type ShortcutSpec,
  shortcutPaths,
  uninstallLauncher,
} from "../../scripts/launcher-install.ts";

const REPO_ROOT = fileURLToPath(new URL("../..", import.meta.url));

/** The launcher text without the UTF-8 BOM Windows PowerShell needs to read it. */
function readLauncher(): string {
  return readFileSync(join(REPO_ROOT, "launcher", "learning-os.ps1"), "utf8").replace(/^\uFEFF/u, "");
}

/**
 * The body of the handler a registration such as `$menu.add_Opening(` opens.
 * Braces are counted, so the assertions read the handler and nothing around it.
 */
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

describe("S-202 — launcher install", () => {
  it("install writes the desktop and start-menu shortcuts and uninstall removes them", () => {
    const root = mkdtempSync(join(tmpdir(), "learning-os-launcher-"));
    try {
      const repoRoot = join(root, "repo");
      mkdirSync(join(repoRoot, "launcher"), { recursive: true });
      writeFileSync(join(repoRoot, "launcher", "learning-os.ps1"), "# launcher\n", "utf8");
      writeFileSync(join(repoRoot, "launcher", "learning-os.ico"), "", "utf8");

      const desktopDir = join(root, "Desktop");
      const startMenuDir = join(root, "Start Menu");
      const written: ShortcutSpec[] = [];
      const options: LauncherOptions = {
        repoRoot,
        platform: "win32",
        desktopDir,
        startMenuDir,
        writeShortcut: (spec: ShortcutSpec) => {
          mkdirSync(dirname(spec.path), { recursive: true });
          writeFileSync(spec.path, `${spec.target}\n${spec.args.join(" ")}\n`, "utf8");
          written.push(spec);
        },
      };

      assert.deepEqual(shortcutPaths(options), {
        desktop: join(desktopDir, "Learning_OS.lnk"),
        startMenu: join(startMenuDir, "Learning_OS.lnk"),
      });

      const installed = installLauncher(options);
      const desktop = join(desktopDir, "Learning_OS.lnk");
      const startMenu = join(startMenuDir, "Learning_OS.lnk");
      assert.deepEqual([...installed.files].sort(), [desktop, startMenu].sort());
      assert.ok(existsSync(desktop), "the Desktop shortcut exists");
      assert.ok(existsSync(startMenu), "the Start menu shortcut exists");
      assert.equal(written.length, 2);

      const icon = join(repoRoot, "launcher", "learning-os.ico");
      for (const spec of written) {
        assert.equal(spec.icon, icon, "the shortcut carries the original mark");
        assert.equal(spec.workingDirectory, repoRoot);
        assert.match(spec.args.join(" "), /-File .*learning-os\.ps1/, "the shortcut runs the launcher script");
      }

      const removed = uninstallLauncher({ repoRoot, platform: "win32", desktopDir, startMenuDir });
      assert.deepEqual([...removed.removed].sort(), [desktop, startMenu].sort());
      assert.equal(existsSync(desktop), false);
      assert.equal(existsSync(startMenu), false);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  it("the launcher script never references .env or prints the token", () => {
    const script = readFileSync(join(REPO_ROOT, "launcher", "learning-os.ps1"), "utf8");

    assert.doesNotMatch(script, /\.env\b/i, "the launcher never reads .env");
    const printing =
      /\b(?:Write-Host|Write-Output|Write-Verbose|Write-Debug|echo|Out-Host|Out-File|Set-Content|Add-Content)\b/i;
    for (const line of script.split(/\r?\n/)) {
      if (/token/i.test(line)) {
        assert.doesNotMatch(line, printing, `the launcher must not print the token: ${line.trim()}`);
      }
    }

    assert.match(script, /NotifyIcon/, "the launcher shows a tray icon");
    assert.match(script, /web-instance\.json/, "the launcher reads the instance file");
    assert.match(script, /\/api\/shutdown/, "Encerrar calls the shutdown route");
    assert.match(script, /--open/, "the launcher lets the server open the browser");
    assert.match(script, /Startup/, "Iniciar com o Windows uses the startup folder");
    assert.match(script, /-Tail 20/, "the failure balloon carries the last 20 log lines");
    assert.match(script, /o Learning_OS parou/, "the failure balloon names the stop");
  });

  it("the launcher restarts the server on exit code 75 and only then", () => {
    const script = readFileSync(join(REPO_ROOT, "launcher", "learning-os.ps1"), "utf8");

    assert.match(script, /\$server\.Refresh\(\)/, "the launcher asks the process for its exit code");
    assert.match(script, /\$server\.HasExited/, "only an exited server is restarted");
    assert.match(script, /\$server\.ExitCode\s+-eq\s+75/, "exit code 75 is the restart request");
    assert.match(script, /Start-Server/, "the launcher can start the server again");
    assert.match(script, /Wait-Instance/, "the restart waits for the new instance file");
    assert.match(script, /Start-Browser \$script:instance/, "the restart opens the browser at the new URL");

    const comparisons = script
      .split(/\r?\n/)
      .filter((line) => /ExitCode/.test(line) && /-eq/.test(line))
      .map((line) => line.trim());
    assert.ok(comparisons.length > 0, "the exit code is compared");
    for (const line of comparisons) {
      assert.match(line, /ExitCode\s+-eq\s+75/, `only 75 restarts the server: ${line}`);
    }
  });
});

describe("S-218 — the Startup item shows its state and a start stays quiet", () => {
  it("the startup item reflects the shortcut with a check mark refreshed on open", () => {
    const script = readLauncher();

    assert.match(script, /\$startupItem\.CheckOnClick\s*=\s*\$false/u, "a click never flips the mark by itself");
    assert.match(
      script,
      /\$startupItem\.Checked\s*=\s*\(Test-Path -LiteralPath \$startupShortcut\)/u,
      "the mark mirrors whether the Startup shortcut exists",
    );

    const opening = handlerBlock(script, "$menu.add_Opening(");
    assert.match(opening, /Update-StartupCheck/u, "opening the menu re-reads the Startup folder");

    const click = handlerBlock(script, "$startupItem.add_Click(");
    assert.match(click, /Update-StartupCheck/u, "a click refreshes the mark after the shortcut changes");

    assert.doesNotMatch(script, /Checked\s*=\s*\$true/u, "the mark is never forced on");
  });

  it("the startup shortcut passes -Minimized and a minimized start opens no browser", () => {
    const script = readLauncher();

    assert.match(script, /param\(\s*\[switch\]\$Minimized\s*\)/u, "the launcher accepts -Minimized");

    const startup = handlerBlock(script, "function Set-StartupShortcut");
    assert.match(startup, /-Minimized/u, "the Startup shortcut asks for a quiet start");

    assert.match(
      script,
      /\$server = Start-Server -OpenBrowser:\(-not \$Minimized\)/u,
      "a minimized start starts the server without the browser",
    );

    const installer = readFileSync(join(REPO_ROOT, "scripts", "launcher-install.ts"), "utf8");
    assert.doesNotMatch(installer, /-Minimized/u, "the Desktop and Start-menu shortcuts are unchanged");
  });

  it("turning startup on or off shows a balloon", () => {
    const script = readLauncher();
    const click = handlerBlock(script, "$startupItem.add_Click(");

    assert.match(click, /if \(\$enable\)/u, "the balloon follows whether startup was turned on or off");
    const on = click.indexOf(
      "Learning_OS vai abrir junto com o Windows (só o ícone na bandeja). Clique de novo para desligar.",
    );
    const off = click.indexOf("Learning_OS não abre mais com o Windows.");
    const announce = click.indexOf("ShowBalloonTip");
    assert.ok(on >= 0, "the on balloon explains the quiet start and how to turn it off");
    assert.ok(off >= 0, "the off balloon says the app stops opening with Windows");
    assert.ok(announce > on && announce > off, "both messages reach the tray balloon");
  });

  it("a restart with exit code 75 reopens the browser even after a minimized start", () => {
    const script = readLauncher();
    const tick = handlerBlock(script, "$watch.add_Tick(");

    const branchStart = tick.indexOf("ExitCode -eq 75");
    assert.ok(branchStart >= 0, "the watch loop restarts the server on exit code 75");
    const branchEnd = tick.indexOf('$tail = ""', branchStart);
    assert.ok(branchEnd > branchStart, "the restart branch runs before the failure balloon");
    const restart = tick.slice(branchStart, branchEnd);

    assert.match(
      restart,
      /^\s*Start-Browser \$script:instance$/mu,
      "a restart requested by the page always opens the new URL",
    );
    assert.doesNotMatch(
      restart,
      /\$Minimized/u,
      "-Minimized quiets the first start only, never a restart asked for by an open page",
    );
  });

  it("double-clicking the tray icon opens the browser", () => {
    const script = readLauncher();

    const doubleClick = handlerBlock(script, "$tray.add_DoubleClick(");
    assert.match(doubleClick, /Start-Browser \$instance/u, "a double-click opens the running instance");

    const open = handlerBlock(script, "$openItem.add_Click(");
    assert.match(open, /Start-Browser \$instance/u, "Abrir still opens the browser");

    assert.match(
      script,
      /if \(\$Minimized\)\s*\{[\s\S]*?Learning_OS pronto, clique no ícone para abrir/u,
      "the minimized start says how to open the browser",
    );
  });
});
