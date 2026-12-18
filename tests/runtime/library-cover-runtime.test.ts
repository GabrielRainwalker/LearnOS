/**
 * S-242 runtime — `/library cover <fonte> page <n>` and `simple`.
 *
 * The library command, the SQLite stores and the profile are real; Pi is a
 * small fake that records the handler. No model is involved: the command only
 * validates the page and writes `cover:<sourceId>` in the learner settings.
 */
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { describe, it } from "node:test";

import type { SqliteEvidenceStore } from "../../src/state/evidence-store.ts";
import { SqliteEvidenceStore as Store } from "../../src/state/evidence-store.ts";
import type { SqliteLearnerStore } from "../../src/state/learner-store.ts";
import { SqliteLearnerStore as LearnerStore } from "../../src/state/learner-store.ts";
import { ensureProfile, type ProfilePaths, profilePaths } from "../../src/state/profiles.ts";

interface CommandDefinition {
  description?: string;
  handler(args: string | undefined, ctx: unknown): Promise<void>;
}

interface FakeRuntime {
  pi: {
    registerCommand(name: string, definition: CommandDefinition): void;
    sendUserMessage(text: string): void;
  };
  paths: ProfilePaths;
  store: SqliteLearnerStore;
  evidence: SqliteEvidenceStore;
  session: null;
  refreshUi(): void;
}

interface CapturedUi {
  notifications: string[];
  ctx: unknown;
}

const SOURCE = "livro";

function withTempDir(run: (dir: string) => Promise<void>): Promise<void> {
  const dir = mkdtempSync(join(tmpdir(), "learnos-s242-runtime-"));
  return run(dir).finally(() => rmSync(dir, { recursive: true, force: true }));
}

function openRuntime(dir: string): FakeRuntime {
  const paths = profilePaths(dir, "default");
  ensureProfile(paths);
  return {
    pi: { registerCommand: () => {}, sendUserMessage: () => {} },
    paths,
    store: new LearnerStore(paths.learnerDb),
    evidence: new Store(paths.evidenceDb),
    session: null,
    refreshUi: () => {},
  };
}

function seedSource(rt: FakeRuntime): void {
  rt.evidence.addSource({
    sourceId: SOURCE,
    hash: "sha256:livro",
    role: "primary",
    authority: 1,
    lineage: "independent",
    title: "An Introduction to Mechanics",
    pages: 10,
  });
  rt.evidence.addSource({
    sourceId: "outro",
    hash: "sha256:outro",
    role: "primary",
    authority: 1,
    lineage: "independent",
    title: "Outro livro",
    pages: 4,
  });
}

function captureUi(): CapturedUi {
  const notifications: string[] = [];
  return {
    notifications,
    ctx: {
      ui: {
        notify: (message: string) => {
          notifications.push(message);
        },
      },
    },
  };
}

async function run(rt: FakeRuntime, ui: CapturedUi, args: string): Promise<void> {
  const commands = new Map<string, CommandDefinition>();
  rt.pi.registerCommand = (name, definition) => {
    commands.set(name, definition);
  };
  const url = new URL("../../extensions/learning-os/commands/sources/library.ts", import.meta.url).href;
  const module = (await import(url)) as { register(runtime: unknown): void };
  module.register(rt);
  const command = commands.get("library");
  assert.ok(command, "/library was registered");
  await command.handler(args, ui.ctx);
}

function storedChoice(rt: FakeRuntime, sourceId: string): string | null {
  const db = new DatabaseSync(rt.paths.learnerDb, { readOnly: true });
  try {
    const row = db.prepare("SELECT value FROM settings WHERE key = ?").get(`cover:${sourceId}`) as
      | Record<string, unknown>
      | undefined;
    return row === undefined ? null : String(row["value"]);
  } finally {
    db.close();
  }
}

describe("S-242 runtime — /library cover", () => {
  it("library cover stores page n or simple per material", async () => {
    await withTempDir(async (dir) => {
      const rt = openRuntime(dir);
      const ui = captureUi();
      try {
        seedSource(rt);
        assert.equal(rt.store.coverChoice(SOURCE), "page:1", "the default cover is page 1");

        await run(rt, ui, `cover ${SOURCE} page 3`);
        assert.equal(rt.store.coverChoice(SOURCE), "page:3");
        assert.equal(storedChoice(rt, SOURCE), "page:3", "the value lives in the learner settings table");
        assert.equal(rt.store.coverChoice("outro"), "page:1", "another material keeps its own choice");

        await run(rt, ui, `cover ${SOURCE} simple`);
        assert.equal(rt.store.coverChoice(SOURCE), "simple");
        assert.equal(storedChoice(rt, SOURCE), "simple");

        await run(rt, ui, `cover ${SOURCE} page 2`);
        assert.equal(rt.store.coverChoice(SOURCE), "page:2");

        await run(rt, ui, "cover outro page 4");
        assert.equal(rt.store.coverChoice("outro"), "page:4");
        assert.equal(rt.store.coverChoice(SOURCE), "page:2", "one material never overwrites another");
      } finally {
        rt.store.close();
        rt.evidence.close();
      }
    });
  });

  it("a page outside the material is refused", async () => {
    await withTempDir(async (dir) => {
      const rt = openRuntime(dir);
      const ui = captureUi();
      try {
        seedSource(rt);
        await run(rt, ui, `cover ${SOURCE} page 3`);
        assert.equal(rt.store.coverChoice(SOURCE), "page:3");

        for (const invalid of ["0", "11", "-2", "1.5", "abc"]) {
          await run(rt, ui, `cover ${SOURCE} page ${invalid}`);
          assert.equal(rt.store.coverChoice(SOURCE), "page:3", `page '${invalid}' is refused and changes nothing`);
          assert.match(ui.notifications.at(-1) ?? "", /fora do material|Uso:/);
        }

        await run(rt, ui, "cover missing page 1");
        assert.match(ui.notifications.at(-1) ?? "", /não encontrada/);
        assert.equal(storedChoice(rt, "missing"), null, "an unknown material stores nothing");

        await run(rt, ui, `cover ${SOURCE} page`);
        assert.match(ui.notifications.at(-1) ?? "", /Uso:/);
        assert.equal(rt.store.coverChoice(SOURCE), "page:3");
      } finally {
        rt.store.close();
        rt.evidence.close();
      }
    });
  });
});
