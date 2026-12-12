/**
 * S-204 — a reading item's `promptFigure` lives in its own `prompt_figure`
 * column.
 *
 * S-196 stored it inside the free-text `origin` column as `ai\u001f<assetId>`.
 * The evidence migration splits the rows it wrote, the store reads and writes
 * the column, and the figure route reads it directly instead of decoding an
 * origin.
 */
import assert from "node:assert/strict";
import { chmodSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { request as httpRequest } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { describe, it } from "node:test";

import type { ExerciseState, Target } from "../../src/core/types.ts";
import { loadMigrations } from "../../src/state/db.ts";
import { type ReadingItemInput, SqliteEvidenceStore } from "../../src/state/evidence-store.ts";
import { SqliteLearnerStore } from "../../src/state/learner-store.ts";
import { ensureProfile, type ProfilePaths, profilePaths } from "../../src/state/profiles.ts";
import { type RunningWebServer, startWebServer, WEB_STATE_FILE } from "../../web/server.ts";

const BOOK = "livro";
const BOOK_FIGURE = "livro-fig-p2";
const BOOK_OTHER = "livro-fig-p8";
const ITEM = "livro-cap1-aplicar-1";
const ITEM_OTHER = "livro-cap1-aplicar-2";

const PNG = Buffer.from(
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAusB9Wl2ZQAAAABJRU5ErkJggg==",
  "base64",
);

const FAKE_PI = `#!/usr/bin/env node
let buffer = "";
process.stdin.setEncoding("utf8");
process.stdin.on("data", (chunk) => {
  buffer += chunk;
  let newline = buffer.indexOf("\\n");
  while (newline !== -1) {
    const line = buffer.slice(0, newline);
    buffer = buffer.slice(newline + 1);
    if (line.trim().length > 0) handle(line);
    newline = buffer.indexOf("\\n");
  }
});
process.stdin.on("end", () => process.exit(0));

function handle(line) {
  const command = JSON.parse(line);
  if (command.type !== "prompt") return;
  process.stdout.write(
    JSON.stringify({
      id: command.id,
      type: "response",
      command: "prompt",
      success: true,
      data: { disposition: "started" },
    }) + "\\n",
  );
}
`;

const ITEM_WITH_FIGURE: ReadingItemInput = {
  itemId: ITEM,
  sourceId: BOOK,
  chapterOrd: 1,
  kind: "short",
  category: "aplicar",
  prompt: "Qual pigmento capta a luz na figura?",
  key: { kind: "short", answer: "clorofila" },
  citations: [{ blockId: "p2-1", quote: "A clorofila capta a luz" }],
  origin: "ai",
  promptFigure: BOOK_FIGURE,
};

const ITEM_PLAIN: ReadingItemInput = {
  itemId: ITEM_OTHER,
  sourceId: BOOK,
  chapterOrd: 1,
  kind: "short",
  category: "aplicar",
  prompt: "O que a outra figura mostra?",
  key: { kind: "short", answer: "amido" },
  citations: [{ blockId: "p8-1", quote: "O amido é armazenado" }],
  origin: "ai",
  promptFigure: BOOK_OTHER,
};

const ENCODED_ORIGIN = `ai\u001f${BOOK_FIGURE}`;

function withTempDir(prefix: string, run: (dir: string) => void | Promise<void>): Promise<void> | void {
  const dir = mkdtempSync(join(tmpdir(), prefix));
  const cleanup = (): void => rmSync(dir, { recursive: true, force: true });
  try {
    const result = run(dir);
    if (result instanceof Promise) return result.finally(cleanup);
    cleanup();
  } catch (error) {
    cleanup();
    throw error;
  }
}

/** A database as S-196 left it: version 19, the figure encoded in `origin`. */
function writeVersion19(path: string): void {
  const legacy = new DatabaseSync(path);
  try {
    legacy.exec("CREATE TABLE evidence_migrations (version INTEGER PRIMARY KEY)");
    for (const migration of loadMigrations("evidence").slice(0, 19)) {
      legacy.exec(migration.sql);
      legacy.prepare("INSERT INTO evidence_migrations (version) VALUES (?)").run(migration.version);
    }
    legacy
      .prepare("INSERT INTO sources (source_id, hash, role, authority, lineage) VALUES (?, ?, ?, ?, ?)")
      .run(BOOK, "sha256:livro", "primary", 1, "independent");
    const insert = legacy.prepare(
      `INSERT INTO reading_items
         (item_id, source_id, chapter_ord, kind, category, prompt, options_json,
          key_json, citations_json, origin, status, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    );
    insert.run(
      ITEM,
      BOOK,
      1,
      "short",
      "aplicar",
      ITEM_WITH_FIGURE.prompt,
      null,
      JSON.stringify(ITEM_WITH_FIGURE.key),
      JSON.stringify(ITEM_WITH_FIGURE.citations),
      ENCODED_ORIGIN,
      "active",
      "2026-12-10T10:00:00.000Z",
    );
    insert.run(
      ITEM_OTHER,
      BOOK,
      1,
      "short",
      "aplicar",
      ITEM_PLAIN.prompt,
      null,
      JSON.stringify(ITEM_PLAIN.key),
      JSON.stringify(ITEM_PLAIN.citations),
      "manual",
      "active",
      "2026-12-10T10:00:00.000Z",
    );
  } finally {
    legacy.close();
  }
}

function rawReadingRow(path: string, itemId: string): Record<string, unknown> | undefined {
  const db = new DatabaseSync(path, { readOnly: true });
  try {
    return db.prepare("SELECT origin, prompt_figure FROM reading_items WHERE item_id = ?").get(itemId) as
      | Record<string, unknown>
      | undefined;
  } finally {
    db.close();
  }
}

describe("S-204 — promptFigure gets its own column", () => {
  it("an encoded origin is split into origin and prompt_figure by the migration", () => {
    withTempDir("learnos-s204-migration-", (dir) => {
      const path = join(dir, "evidence.sqlite");
      writeVersion19(path);

      const store = new SqliteEvidenceStore(path);
      try {
        const migrated = store.readingItem(ITEM);
        assert.ok(migrated, "the migrated item is still there");
        assert.equal(migrated.origin, "ai", "only the plain origin stays in the origin column");
        assert.equal(migrated.promptFigure, BOOK_FIGURE, "the encoded figure moved to prompt_figure");

        const plain = store.readingItem(ITEM_OTHER);
        assert.ok(plain);
        assert.equal(plain.origin, "manual", "an origin without a separator is untouched");
        assert.equal(plain.promptFigure, undefined, "a plain origin carries no figure");
      } finally {
        store.close();
      }

      assert.equal(rawReadingRow(path, ITEM)?.["origin"], "ai");
      assert.equal(rawReadingRow(path, ITEM)?.["prompt_figure"], BOOK_FIGURE);
      assert.equal(rawReadingRow(path, ITEM_OTHER)?.["prompt_figure"], null);
    });
  });

  it("a new item round-trips promptFigure through the column", () => {
    withTempDir("learnos-s204-round-trip-", (dir) => {
      const path = join(dir, "evidence.sqlite");
      let store = new SqliteEvidenceStore(path);
      try {
        store.addSource({
          sourceId: BOOK,
          hash: "sha256:livro",
          role: "primary",
          authority: 1,
          lineage: "independent",
          title: "Biologia Geral",
          pages: 20,
        });
        store.addReadingItems([ITEM_WITH_FIGURE, ITEM_PLAIN]);

        const stored = store.readingItem(ITEM);
        assert.equal(stored?.origin, "ai");
        assert.equal(stored?.promptFigure, BOOK_FIGURE, "promptFigure comes back from the column");
        assert.equal(store.readingItem(ITEM_OTHER)?.promptFigure, BOOK_OTHER);
      } finally {
        store.close();
      }

      assert.equal(rawReadingRow(path, ITEM)?.["origin"], "ai");
      assert.equal(rawReadingRow(path, ITEM)?.["prompt_figure"], BOOK_FIGURE);

      store = new SqliteEvidenceStore(path);
      try {
        assert.equal(store.readingItem(ITEM)?.promptFigure, BOOK_FIGURE, "the column survives reopening");

        store.addReadingItems([{ ...ITEM_WITH_FIGURE, promptFigure: BOOK_OTHER }]);
        assert.equal(store.readingItem(ITEM)?.promptFigure, BOOK_OTHER, "a re-run updates the figure");

        const { promptFigure: _figure, ...withoutFigure } = ITEM_WITH_FIGURE;
        store.addReadingItems([withoutFigure]);
        assert.equal(store.readingItem(ITEM)?.promptFigure, undefined, "an item without a figure stores no value");
      } finally {
        store.close();
      }

      assert.equal(rawReadingRow(path, ITEM)?.["prompt_figure"], null);
      assert.equal(rawReadingRow(path, ITEM)?.["origin"], "ai", "the origin never carries the figure again");
    });
  });

  it("the figure route still serves only the current item's promptFigure", async () => {
    const fixture = makeFixture();
    const running = await start(fixture);
    try {
      const origin = `http://127.0.0.1:${running.port}`;
      startReading(fixture.paths, "reading-prompt-figure", ITEM);
      writeHarnessState(fixture.paths, "reading-prompt-figure", "hidden");

      const current = await request(origin, `/api/figure/${BOOK_FIGURE}`, running.token);
      assert.equal(current.status, 200, "the current item's promptFigure is served");

      const other = await request(origin, `/api/figure/${BOOK_OTHER}`, running.token);
      assert.equal(other.status, 403, "another figure of the same source stays closed");

      startReading(fixture.paths, "reading-prompt-figure", ITEM_OTHER);

      const previous = await request(origin, `/api/figure/${BOOK_FIGURE}`, running.token);
      assert.equal(previous.status, 403, "the figure left with the item it belonged to");

      const next = await request(origin, `/api/figure/${BOOK_OTHER}`, running.token);
      assert.equal(next.status, 200, "the new item's own figure is served");
    } finally {
      await running.close();
      fixture.cleanup();
    }
  });
});

interface Fixture {
  dataDir: string;
  paths: ProfilePaths;
  workspace: string;
  cleanup(): void;
}

function makeFixture(): Fixture {
  const root = mkdtempSync(join(tmpdir(), "learnos-s204-route-"));
  const dataDir = join(root, "data");
  const workspace = join(root, "workspace");
  const paths = profilePaths(dataDir, "default");
  ensureProfile(paths);
  writeFileSync(join(dataDir, "active-profile"), "default\n", "utf8");
  const learner = new SqliteLearnerStore(paths.learnerDb);
  learner.close();
  mkdirSync(workspace, { recursive: true });
  mkdirSync(join(paths.figuresDir, BOOK), { recursive: true });
  writeFileSync(join(paths.figuresDir, BOOK, "fig-p2.png"), PNG);
  writeFileSync(join(paths.figuresDir, BOOK, "fig-p8.png"), PNG);

  const evidence = new SqliteEvidenceStore(paths.evidenceDb);
  try {
    evidence.addSource({
      sourceId: BOOK,
      hash: "sha256:livro",
      role: "primary",
      authority: 1,
      lineage: "independent",
      title: "Biologia Geral",
      pages: 20,
    });
    evidence.setChapters(BOOK, [{ ord: 1, title: "A fotossíntese", startPage: 1, endPage: 10, origin: "manual" }]);
    evidence.addAsset({
      assetId: BOOK_FIGURE,
      figureClass: "original_source_figure",
      file: `${BOOK}/fig-p2.png`,
      sha256: "3".repeat(64),
      sourceId: BOOK,
      locator: "p. 2, fig. 1",
    });
    evidence.addAsset({
      assetId: BOOK_OTHER,
      figureClass: "original_source_figure",
      file: `${BOOK}/fig-p8.png`,
      sha256: "4".repeat(64),
      sourceId: BOOK,
      locator: "p. 8, fig. 2",
    });
    evidence.addReadingItems([ITEM_WITH_FIGURE, ITEM_PLAIN]);
  } finally {
    evidence.close();
  }

  return {
    dataDir,
    paths,
    workspace,
    cleanup(): void {
      rmSync(root, { recursive: true, force: true });
    },
  };
}

function writeHarnessState(paths: ProfilePaths, sessionId: string, visibility: "visible" | "hidden"): void {
  writeFileSync(
    join(paths.dir, WEB_STATE_FILE),
    JSON.stringify({
      phase: "ClosedAttempt",
      sourceVisibility: visibility,
      sessionId,
      targetId: "session",
      updatedAt: new Date().toISOString(),
    }),
    "utf8",
  );
}

function readingTarget(itemId: string): Target {
  return {
    targetId: "livro-cap1-aplicar",
    statement: "Aplicar os conceitos do capítulo 1: A fotossíntese",
    domainId: "reading.generic",
    domainVersion: "1.0.0",
    retention: "fluente",
    requiredSlots: ["closed_production", "new_item_execution", "later_retrieval"],
    hiddenCues: [],
    publicParameters: { sourceId: BOOK, chapterOrd: 1, category: "aplicar", itemId },
    discipline: "Biologia Geral",
    sourceIds: [BOOK],
  };
}

function startReading(paths: ProfilePaths, sessionId: string, itemId: string): void {
  const state: ExerciseState = {
    sessionId,
    target: readingTarget(itemId),
    phase: "ClosedAttempt",
    sourceVisibility: "hidden",
    hintLevel: "none",
    currentItem: { itemId, publicParameters: { itemId }, kind: "original" },
    attempts: [],
    slots: [],
    violations: [],
    lastDiagnosis: null,
    schedule: null,
    itemTainted: false,
    retrievalSessionId: null,
    rejectionStreak: 0,
    mode: "study",
    deadlineAt: null,
    submittedAt: null,
  };
  const learner = new SqliteLearnerStore(paths.learnerDb);
  try {
    learner.save(state);
  } finally {
    learner.close();
  }
}

async function start(fixture: Fixture): Promise<RunningWebServer> {
  const fakePi = join(fixture.dataDir, "fake-pi.mjs");
  writeFileSync(fakePi, FAKE_PI, "utf8");
  chmodSync(fakePi, 0o755);
  return startWebServer({
    port: 0,
    workspace: fixture.workspace,
    dataDir: fixture.dataDir,
    profileDir: fixture.paths.dir,
    piBin: fakePi,
  });
}

interface JsonResponse {
  status: number;
  body: Record<string, unknown>;
}

function request(origin: string, path: string, token: string): Promise<JsonResponse> {
  return new Promise((resolve, reject) => {
    const outgoing = httpRequest(
      new URL(path, origin),
      { method: "GET", headers: { "X-Learning-OS-Token": token } },
      (response) => {
        const chunks: Buffer[] = [];
        response.on("data", (chunk: Buffer) => chunks.push(chunk));
        response.on("end", () => {
          const text = Buffer.concat(chunks).toString("utf8");
          const contentType = response.headers["content-type"] ?? "";
          const body =
            text.length > 0 && contentType.includes("application/json")
              ? (JSON.parse(text) as Record<string, unknown>)
              : {};
          resolve({ status: response.statusCode ?? 0, body });
        });
      },
    );
    outgoing.setTimeout(5_000, () => outgoing.destroy(new Error("request timed out")));
    outgoing.on("error", reject);
    outgoing.end();
  });
}
