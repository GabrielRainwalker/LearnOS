/**
 * S-234 — migration folders hold only numbered migrations.
 *
 * `00NN-*` was a temporary reservation name for S-204; the real migration is
 * `0020-reading-prompt-figure.sql`. The loader is strict again, so every file
 * in both migration folders must be a numbered `NNNN-<name>.sql`.
 */
import assert from "node:assert/strict";
import { readdirSync } from "node:fs";
import { describe, it } from "node:test";
import { fileURLToPath } from "node:url";

import { loadMigrations } from "../../src/state/db.ts";

const MIGRATION_FILE = /^\d{4}-[a-z0-9-]+\.sql$/;
const KINDS = ["learner", "evidence"] as const;

describe("S-234 — migration names", () => {
  it("the migration folders hold only numbered migrations", () => {
    for (const kind of KINDS) {
      const dir = fileURLToPath(new URL(`../../src/state/migrations/${kind}/`, import.meta.url));
      const files = readdirSync(dir).sort();
      assert.ok(files.length > 0, `${kind} has migrations`);
      for (const file of files) {
        assert.match(file, MIGRATION_FILE, `${kind}/${file} is a numbered migration`);
      }
      const versions = loadMigrations(kind).map((migration) => migration.version);
      assert.deepEqual(
        versions,
        Array.from({ length: files.length }, (_value, index) => index + 1),
        `${kind} migrations are numbered 1..${files.length} without gaps`,
      );
    }
  });
});
