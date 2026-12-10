#!/usr/bin/env node
// S-193 — fake system opener for the runtime tests. It is a `.mjs` run through
// `process.execPath`, so Windows spawns it without a shebang or a shell.
// It records the single argument it received, exactly as a viewer would open it.
import { writeFileSync } from "node:fs";

const target = process.argv[2] ?? "";
const record = process.env.LEARNING_OS_FIGURE_OPENER_RECORD;
if (record !== undefined && record.length > 0) writeFileSync(record, target, "utf8");
