/**
 * S-196 — the figure route serves the two images the learner must see.
 *
 * A region crop drawn as a question's statement is linked to its own question,
 * so a simulation or a diagnostic training hands it out and keeps every other
 * question's crop closed (ADR-014 §2). While the source is closed a reading
 * item's own `promptFigure` is part of the question, but only for the item in
 * front of the learner and only inside the same source and chapter.
 */
import assert from "node:assert/strict";
import { chmodSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { request as httpRequest } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, it } from "node:test";

import type { ExerciseState, Target } from "../../src/core/types.ts";
import { regionCropAssetId } from "../../src/ingestion/question-regions.ts";
import { SqliteEvidenceStore } from "../../src/state/evidence-store.ts";
import { SqliteLearnerStore } from "../../src/state/learner-store.ts";
import { ensureProfile, type ProfilePaths, profilePaths } from "../../src/state/profiles.ts";
import { type RunningWebServer, startWebServer, WEB_STATE_FILE } from "../../web/server.ts";

const PNG = Buffer.from(
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAusB9Wl2ZQAAAABJRU5ErkJggg==",
  "base64",
);
const BANK_ID = "banco-recortes";
const QUESTION_A = "q-a";
const QUESTION_B = "q-b";
const CROP_A = regionCropAssetId(BANK_ID, QUESTION_A, 1);
const CROP_B = regionCropAssetId(BANK_ID, QUESTION_B, 1);
const BOOK = "livro";
const BOOK_FIGURE = "livro-fig-p2";
const BOOK_OTHER = "livro-fig-p8";
const READING_ITEM = "livro-cap1-aplicar-1";
const READING_ITEM_OTHER = "livro-cap1-aplicar-2";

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

interface Fixture {
  dataDir: string;
  paths: ProfilePaths;
  workspace: string;
  cleanup(): void;
}

function makeFixture(): Fixture {
  const root = mkdtempSync(join(tmpdir(), "learning-os-crop-route-"));
  const dataDir = join(root, "data");
  const workspace = join(root, "workspace");
  const paths = profilePaths(dataDir, "default");
  ensureProfile(paths);
  writeFileSync(join(dataDir, "active-profile"), "default\n", "utf8");
  const learner = new SqliteLearnerStore(paths.learnerDb);
  learner.close();
  mkdirSync(workspace, { recursive: true });
  mkdirSync(join(paths.figuresDir, `banks/${BANK_ID}`), { recursive: true });
  mkdirSync(join(paths.figuresDir, BOOK), { recursive: true });
  writeFileSync(join(paths.figuresDir, `banks/${BANK_ID}/q-a.png`), PNG);
  writeFileSync(join(paths.figuresDir, `banks/${BANK_ID}/q-b.png`), PNG);
  writeFileSync(join(paths.figuresDir, BOOK, "fig-p2.png"), PNG);
  writeFileSync(join(paths.figuresDir, BOOK, "fig-p8.png"), PNG);

  const evidence = new SqliteEvidenceStore(paths.evidenceDb);
  try {
    evidence.addSource({
      sourceId: `bank:${BANK_ID}`,
      hash: "sha256:banco-recortes",
      role: "exercise",
      authority: 1,
      lineage: "independent",
      title: "Banco com recortes",
    });
    evidence.addBank({
      bankId: BANK_ID,
      origin: "official",
      questions: [
        {
          questionId: QUESTION_A,
          statement: "Questão visual A.",
          kind: "multiple_choice",
          options: ["a", "b"],
          key: "A",
        },
        {
          questionId: QUESTION_B,
          statement: "Questão visual B.",
          kind: "multiple_choice",
          options: ["a", "b"],
          key: "B",
        },
      ],
    });
    evidence.addAsset({
      assetId: CROP_A,
      figureClass: "original_source_figure",
      file: `banks/${BANK_ID}/q-a.png`,
      sha256: "1".repeat(64),
      sourceId: `bank:${BANK_ID}`,
      locator: `questão ${QUESTION_A}`,
    });
    evidence.addAsset({
      assetId: CROP_B,
      figureClass: "original_source_figure",
      file: `banks/${BANK_ID}/q-b.png`,
      sha256: "2".repeat(64),
      sourceId: `bank:${BANK_ID}`,
      locator: `questão ${QUESTION_B}`,
    });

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
    evidence.addReadingItems([
      {
        itemId: READING_ITEM,
        sourceId: BOOK,
        chapterOrd: 1,
        kind: "short",
        category: "aplicar",
        prompt: "Qual pigmento capta a luz na figura?",
        key: { kind: "short", answer: "clorofila" },
        citations: [{ blockId: "p2-1", quote: "A clorofila capta a luz" }],
        origin: "ai",
        promptFigure: BOOK_FIGURE,
      },
      {
        itemId: READING_ITEM_OTHER,
        sourceId: BOOK,
        chapterOrd: 1,
        kind: "short",
        category: "aplicar",
        prompt: "O que a outra figura mostra?",
        key: { kind: "short", answer: "amido" },
        citations: [{ blockId: "p8-1", quote: "O amido é armazenado" }],
        origin: "ai",
        promptFigure: BOOK_OTHER,
      },
    ]);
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

function bankTarget(questionIds: string[], diagnostic?: Record<string, unknown>): Target {
  return {
    targetId: "bank-session",
    statement: "Sessão do banco",
    domainId: "exam",
    domainVersion: "1",
    retention: "descartar",
    requiredSlots: [],
    hiddenCues: [],
    publicParameters: {
      bankId: BANK_ID,
      seed: 7,
      n: questionIds.length,
      allowGenerated: false,
      startedAt: "2026-12-11T10:00:00.000Z",
      questionIds,
      ...(diagnostic === undefined ? {} : { mode: "diagnostic", diagnostic }),
    },
  };
}

function saveState(
  paths: ProfilePaths,
  state: Partial<ExerciseState> & Pick<ExerciseState, "sessionId" | "target">,
): void {
  const learner = new SqliteLearnerStore(paths.learnerDb);
  try {
    learner.save({
      phase: "ClosedAttempt",
      sourceVisibility: "hidden",
      hintLevel: "none",
      currentItem: { itemId: state.target.targetId, publicParameters: {}, kind: "original" },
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
      ...state,
    });
  } finally {
    learner.close();
  }
}

function startSimulation(paths: ProfilePaths, sessionId: string): void {
  const target = bankTarget([QUESTION_A, QUESTION_B]);
  saveState(paths, {
    sessionId,
    target,
    currentItem: { itemId: QUESTION_A, publicParameters: {}, kind: "original" },
    mode: "exam_simulation",
  });
}

function startDiagnostic(paths: ProfilePaths, sessionId: string): void {
  const target = bankTarget([QUESTION_A, QUESTION_B], {
    drawn: [QUESTION_A, QUESTION_B],
    answered: {},
    phase: "ask",
    current: QUESTION_A,
    asked: [],
    gaps: [],
  });
  saveState(paths, {
    sessionId,
    target,
    phase: "Diagnose",
    currentItem: { itemId: QUESTION_A, publicParameters: {}, kind: "original" },
    mode: "diagnostic_training",
  });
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
  const target = readingTarget(itemId);
  saveState(paths, {
    sessionId,
    target,
    phase: "ClosedAttempt",
    currentItem: { itemId, publicParameters: { itemId }, kind: "original" },
    mode: "study",
  });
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

describe("S-196 — crop and promptFigure routes", () => {
  it("during a simulation the current question's crop answers 200 and another question's crop answers 403", async () => {
    const fixture = makeFixture();
    const running = await start(fixture);
    try {
      const origin = `http://127.0.0.1:${running.port}`;
      startSimulation(fixture.paths, "simulation-crops");
      writeHarnessState(fixture.paths, "simulation-crops", "hidden");

      const current = await request(origin, `/api/figure/${CROP_A}`, running.token);
      assert.equal(current.status, 200, "the current question's crop is served");

      const other = await request(origin, `/api/figure/${CROP_B}`, running.token);
      assert.equal(other.status, 403, "another question's crop stays closed");
    } finally {
      await running.close();
      fixture.cleanup();
    }
  });

  it("in a diagnostic training the current question's crop answers 200", async () => {
    const fixture = makeFixture();
    const running = await start(fixture);
    try {
      const origin = `http://127.0.0.1:${running.port}`;
      startDiagnostic(fixture.paths, "diagnostic-crops");
      writeHarnessState(fixture.paths, "diagnostic-crops", "hidden");

      const current = await request(origin, `/api/figure/${CROP_A}`, running.token);
      assert.equal(current.status, 200, "the diagnostic's current crop is served");

      const other = await request(origin, `/api/figure/${CROP_B}`, running.token);
      assert.equal(other.status, 403, "another question's crop stays closed");
    } finally {
      await running.close();
      fixture.cleanup();
    }
  });

  it("with the source closed the current reading item's promptFigure answers 200", async () => {
    const fixture = makeFixture();
    const running = await start(fixture);
    try {
      const origin = `http://127.0.0.1:${running.port}`;
      startReading(fixture.paths, "reading-figure", READING_ITEM);
      writeHarnessState(fixture.paths, "reading-figure", "hidden");

      const figure = await request(origin, `/api/figure/${BOOK_FIGURE}`, running.token);
      assert.equal(figure.status, 200, "the item's own figure is part of the question");
    } finally {
      await running.close();
      fixture.cleanup();
    }
  });

  it("with the source closed another figure of the same chapter answers 403", async () => {
    const fixture = makeFixture();
    const running = await start(fixture);
    try {
      const origin = `http://127.0.0.1:${running.port}`;
      startReading(fixture.paths, "reading-figure", READING_ITEM);
      writeHarnessState(fixture.paths, "reading-figure", "hidden");

      const other = await request(origin, `/api/figure/${BOOK_OTHER}`, running.token);
      assert.equal(other.status, 403, "a figure of the hidden pages stays hidden");
    } finally {
      await running.close();
      fixture.cleanup();
    }
  });

  it("after the item changes, the previous promptFigure answers 403", async () => {
    const fixture = makeFixture();
    const running = await start(fixture);
    try {
      const origin = `http://127.0.0.1:${running.port}`;
      startReading(fixture.paths, "reading-figure", READING_ITEM);
      writeHarnessState(fixture.paths, "reading-figure", "hidden");
      const before = await request(origin, `/api/figure/${BOOK_FIGURE}`, running.token);
      assert.equal(before.status, 200);

      startReading(fixture.paths, "reading-figure", READING_ITEM_OTHER);

      const previous = await request(origin, `/api/figure/${BOOK_FIGURE}`, running.token);
      assert.equal(previous.status, 403, "the figure left with the item it belonged to");

      const current = await request(origin, `/api/figure/${BOOK_OTHER}`, running.token);
      assert.equal(current.status, 200, "the new item's own figure is served");
    } finally {
      await running.close();
      fixture.cleanup();
    }
  });
});
