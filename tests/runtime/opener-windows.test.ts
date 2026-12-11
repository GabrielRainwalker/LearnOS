/**
 * S-193 — the Windows opener never goes through `cmd`.
 *
 * `cmd /c start "" <url>` treats `&` as a command separator: the start time of
 * a video segment was dropped and a crafted URL could run a second command.
 * The opener now hands URLs to `rundll32 url.dll,FileProtocolHandler` and files
 * to `explorer.exe`, so nothing is shell-parsed.
 */
import assert from "node:assert/strict";
import { describe, it } from "node:test";

import { openerFor } from "../../extensions/learning-os/figure-exports.ts";

const URL_WITH_AMPERSAND = "https://www.youtube.com/watch?v=abc123&t=60s";

/** True when the executable is `cmd`/`cmd.exe`, in any spelling of a path. */
function isCmd(command: string): boolean {
  return /(?:^|[\\/])(?:cmd)(?:\.exe)?$/iu.test(command);
}

describe("S-193 — win32 opener", () => {
  it("on win32 a URL with & opens through rundll32 and keeps the whole URL", () => {
    const opener = openerFor(URL_WITH_AMPERSAND, "win32", {});

    assert.equal(opener.command, "rundll32");
    assert.deepEqual(opener.args, ["url.dll,FileProtocolHandler", URL_WITH_AMPERSAND]);
    assert.equal(opener.args.length, 2, "the URL is one argument, never split at &");
    assert.equal(opener.args[1], URL_WITH_AMPERSAND, "the start time survives");
  });

  it("on win32 no opener runs through cmd", () => {
    const file = "C:\\Users\\Gabriel\\LearnOS\\figures\\.open\\manual-p12-1.png";
    const targets = [URL_WITH_AMPERSAND, "https://example.org/talk?x=1&y=2", file];
    for (const target of targets) {
      const opener = openerFor(target, "win32", {});
      assert.equal(isCmd(opener.command), false, `${target} must not run through cmd (got ${opener.command})`);
      for (const arg of opener.args) {
        assert.notEqual(arg.toLowerCase(), "cmd", `${target}: cmd must not be an argument`);
        assert.notEqual(arg.toLowerCase(), "/c", `${target}: /c is a cmd switch`);
        assert.notEqual(arg.toLowerCase(), "start", `${target}: start is a cmd builtin`);
      }
    }

    // A file is opened by Explorer, a URL by the protocol handler.
    assert.equal(openerFor(file, "win32", {}).command, "explorer.exe");
    assert.deepEqual(openerFor(file, "win32", {}).args, [file]);

    // The test override keeps working, and a `.mjs` opener is run by Node:
    // Windows cannot execute a script by its shebang (`EFTYPE`).
    const scripted = openerFor(file, "win32", { LEARNING_OS_FIGURE_OPENER: "C:\\tools\\opener.mjs" });
    assert.equal(scripted.command, process.execPath);
    assert.deepEqual(scripted.args, ["C:\\tools\\opener.mjs", file]);
    assert.equal(isCmd(scripted.command), false);
  });
});
