#!/usr/bin/env node
// S-193 — fake NAPS2.Console for the scanner tests. It is a `.mjs` run through
// `process.execPath`, so Windows spawns it without a shebang or a shell, and a
// path with spaces still reaches it as one argument.
import { appendFileSync, mkdirSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";

const PNG_BASE64 = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAusB9Wl2ZQAAAABJRU5ErkJggg==";

const argv = process.argv.slice(2);
const log = process.env.SCAN_LOG;
if (log !== undefined && log.length > 0) appendFileSync(log, `${JSON.stringify({ argv })}\n`);

// The timeout test needs a scanner that never answers.
if (process.env.LEARNING_OS_FAKE_SCANNER_HANG === "1") {
  setInterval(() => {}, 1000);
} else {
  const at = argv.indexOf("-o");
  const output = at === -1 ? undefined : argv[at + 1];
  if (output !== undefined) {
    mkdirSync(dirname(output), { recursive: true });
    writeFileSync(output, Buffer.from(PNG_BASE64, "base64"));
  }
}
