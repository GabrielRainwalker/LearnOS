/**
 * S-112 — the read-only views behind the web menu.
 *
 * The views open the active profile's two databases with SQLite `readOnly`
 * and never write. The Biblioteca area fails closed: while the harness state
 * says the source is hidden it lists ids and counts only, with no synthesis
 * text and no figure. The server has no state-changing route other than
 * `POST /api/input`.
 */
import assert from "node:assert/strict";
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { request as httpRequest } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, it } from "node:test";

import type { ExerciseState, Target } from "../../src/core/types.ts";
import { loadCatalogSet } from "../../src/packs/catalog.ts";
import { SqliteEvidenceStore } from "../../src/state/evidence-store.ts";
import { SqliteLearnerStore } from "../../src/state/learner-store.ts";
import { ensureProfile, type ProfilePaths, profilePaths } from "../../src/state/profiles.ts";
import { startWebServer } from "../../web/server.ts";
import {
  type DisciplinesView,
  type LibraryView,
  loadView,
  openReadOnlyDatabases,
  type ProgressView,
  type ReviewsView,
} from "../../web/views.ts";

const FIXED_NOW = new Date("2026-11-24T12:00:00.000Z");
const SECRET = "A lei de Bragg relaciona o ângulo de difração ao espaçamento entre planos.";
const SOURCE_ID = "livro-cristalografia";

interface Fixture {
  dataDir: string;
  paths: ProfilePaths;
  cleanup(): void;
}

function makeFixture(): Fixture {
  const dataDir = mkdtempSync(join(tmpdir(), "learning-os-views-"));
  const paths = profilePaths(dataDir, "default");
  ensureProfile(paths);
  writeFileSync(join(dataDir, "active-profile"), "default\n", "utf8");

  const catalog = loadCatalogSet();
  const byId = new Map(catalog.targets.map((target) => [target.targetId, target]));
  const ponder = requiredTarget(byId, "ponder-bragg-2theta");
  const arithmetic = requiredTarget(byId, "adicao-tres-grupos");

  const learner = new SqliteLearnerStore(paths.learnerDb);
  try {
    learner.save(
      exercise("s-gap-1", ponder, {
        attempts: [semModeloAttempt("a-gap-1", "s-gap-1", ponder, "2026-11-20T10:00:00.000Z")],
      }),
    );
    learner.save(
      exercise("s-gap-2", ponder, {
        attempts: [semModeloAttempt("a-gap-2", "s-gap-2", ponder, "2026-11-21T10:00:00.000Z")],
      }),
    );
    learner.save(
      exercise("s-met", arithmetic, {
        phase: "Gate",
        slots: [
          {
            targetId: arithmetic.targetId,
            slot: "closed_production",
            attemptId: "a-met",
            filledAt: "2026-11-22T10:00:00.000Z",
          },
        ],
        schedule: {
          targetId: arithmetic.targetId,
          question: "Some três grupos de três algarismos.",
          dueAt: "2026-11-20T09:00:00.000Z",
          retrievals: 0,
          archived: false,
        },
      }),
    );
    learner.setRoutine({ week: { 3: [{ start: "09:00", end: "10:00" }] }, timeZone: "UTC" });
    learner.recordModelUsage({
      at: "2026-11-24T10:00:00.000Z",
      sessionId: "s-met",
      task: "tutor_turn",
      provider: "fake",
      model: "fake-1",
      inputTokens: 100,
      outputTokens: 50,
      cacheReadTokens: 0,
      cacheWriteTokens: 0,
      costUsd: 0.25,
    });
  } finally {
    learner.close();
  }

  const evidence = new SqliteEvidenceStore(paths.evidenceDb);
  try {
    evidence.addSource({
      sourceId: SOURCE_ID,
      hash: "hash-livro",
      role: "primary",
      authority: 1,
      lineage: "independent",
      title: "Cristalografia",
      edition: "2ª",
      pages: 120,
    });
    evidence.addBlocks(SOURCE_ID, [
      {
        blockId: "b-1",
        locator: "p. 10",
        verbatim: SECRET,
        extractionConfidence: "high",
      },
    ]);
    evidence.addAsset({
      assetId: "fig-1",
      figureClass: "original_source_figure",
      file: "fig-1.png",
      sha256: "f".repeat(64),
      sourceId: SOURCE_ID,
      locator: "p. 11",
    });
    evidence.addVideoSegment(
      {
        segmentId: "vid-1",
        url: "https://example.com/aula",
        startSec: 0,
        endSec: 30,
        title: "Aula",
        provenance: "canal do curso",
        targetIds: [ponder.targetId],
      },
      catalog.targets.map((target) => target.targetId),
    );
    evidence.addSynthesisDraft({
      targetId: ponder.targetId,
      helperModel: null,
      statements: [
        {
          claimId: "claim-1",
          text: SECRET,
          evidence: [{ sourceId: SOURCE_ID, blockId: "b-1", relation: "supports" }],
        },
      ],
    });
  } finally {
    evidence.close();
  }

  return {
    dataDir,
    paths,
    cleanup(): void {
      rmSync(dataDir, { recursive: true, force: true });
    },
  };
}

function requiredTarget(byId: ReadonlyMap<string, Target>, targetId: string): Target {
  const target = byId.get(targetId);
  assert.ok(target, `catalog target '${targetId}'`);
  return target;
}

function exercise(
  sessionId: string,
  target: Target,
  overrides: {
    phase?: ExerciseState["phase"];
    attempts?: ExerciseState["attempts"];
    slots?: ExerciseState["slots"];
    schedule?: ExerciseState["schedule"];
  } = {},
): ExerciseState {
  return {
    sessionId,
    target,
    phase: overrides.phase ?? "ClosedAttempt",
    sourceVisibility: "hidden",
    hintLevel: "none",
    currentItem: { itemId: target.targetId, publicParameters: target.publicParameters, kind: "original" },
    attempts: overrides.attempts ?? [],
    slots: overrides.slots ?? [],
    violations: [],
    lastDiagnosis: overrides.attempts?.[0]?.diagnosis ?? null,
    schedule: overrides.schedule ?? null,
    itemTainted: false,
    retrievalSessionId: null,
    rejectionStreak: 0,
    mode: "study",
    deadlineAt: null,
    submittedAt: null,
  };
}

function semModeloAttempt(
  attemptId: string,
  sessionId: string,
  target: Target,
  createdAt: string,
): ExerciseState["attempts"][number] {
  return {
    attemptId,
    targetId: target.targetId,
    sessionId,
    phase: "ClosedAttempt",
    itemId: target.targetId,
    production: "tentativa sem modelo",
    values: {},
    sourceVisibility: "hidden",
    hintLevel: "none",
    diagnosis: "sem_modelo",
    itemTaintedAtProduction: false,
    createdAt,
  };
}

function writeHarnessState(paths: ProfilePaths, visibility: "visible" | "hidden", at: Date = new Date()): void {
  writeFileSync(
    join(paths.dir, ".web-state.json"),
    JSON.stringify({
      phase: "Intervene",
      sourceVisibility: visibility,
      sessionId: "s-met",
      targetId: "adicao-tres-grupos",
      updatedAt: at.toISOString(),
    }),
    "utf8",
  );
}

describe("S-112 — web menu and areas", () => {
  it("views open the databases read-only and a write attempt throws", () => {
    const fixture = makeFixture();
    try {
      writeHarnessState(fixture.paths, "visible", FIXED_NOW);
      const before = readFileSync(fixture.paths.learnerDb);

      const disciplines = loadView(fixture.paths, "disciplines", {
        now: FIXED_NOW,
        timeZone: "UTC",
      }) as DisciplinesView;
      const crystallography = disciplines.disciplines.find((entry) => entry.name === "Cristalografia");
      assert.ok(crystallography, "the crystallography discipline is listed");
      const ponder = crystallography.targets.find((target) => target.targetId === "ponder-bragg-2theta");
      assert.equal(ponder?.mark, "gap");
      assert.equal(ponder?.glyph, "⚠");

      const arithmetic = disciplines.disciplines.find((entry) => entry.name === "Aritmética");
      const met = arithmetic?.targets.find((target) => target.targetId === "adicao-tres-grupos");
      assert.equal(met?.mark, "met");
      assert.equal(met?.glyph, "✓");
      assert.ok(met?.actions.some((action) => action.command === "/study adicao-tres-grupos"));

      const progress = loadView(fixture.paths, "progress", {
        now: FIXED_NOW,
        timeZone: "UTC",
      }) as ProgressView;
      assert.ok(progress.recurrences.some((entry) => entry.skill === "bragg-law" && entry.diagnosis === "sem_modelo"));
      assert.ok(progress.gaps.some((entry) => entry.skill === "bragg-law" && entry.diagnosis === "sem_modelo"));
      assert.equal(progress.portfolio.counts.find((count) => count.countId === "diagnosis:sem_modelo")?.value, 2);
      assert.equal(progress.usage.day.requests, 1);
      assert.equal(progress.usage.day.costUsd, 0.25);

      const reviews = loadView(fixture.paths, "reviews", {
        now: FIXED_NOW,
        timeZone: "UTC",
      }) as ReviewsView;
      assert.equal(reviews.due.length, 1);
      assert.equal(reviews.due[0]?.targetId, "adicao-tres-grupos");
      assert.ok(reviews.due[0]?.actions.some((action) => action.command === "/retrieve"));
      assert.equal(reviews.routine?.timeZone, "UTC");
      assert.equal(reviews.routine?.next?.date, "2026-11-25");

      const after = readFileSync(fixture.paths.learnerDb);
      assert.deepEqual(after, before, "reading every view changed no byte of the learner database");

      const databases = openReadOnlyDatabases(fixture.paths);
      try {
        assert.ok(databases.learner, "the learner database was opened");
        assert.ok(databases.evidence, "the evidence database was opened");
        assert.throws(
          () => databases.learner?.exec("INSERT INTO settings (key, value) VALUES ('x', 'y')"),
          /readonly|read-only|read only/i,
        );
        assert.throws(
          () =>
            databases.evidence?.exec(
              "INSERT INTO sources (source_id, hash, role, authority, lineage) " +
                "VALUES ('x', 'y', 'primary', 1, 'independent')",
            ),
          /readonly|read-only|read only/i,
        );
      } finally {
        databases.close();
      }
    } finally {
      fixture.cleanup();
    }
  });

  it("the library view hides synthesis text and figures while the source is closed", () => {
    const fixture = makeFixture();
    try {
      writeHarnessState(fixture.paths, "visible");
      const visible = loadView(fixture.paths, "library") as LibraryView;
      assert.equal(visible.closed, false);
      const source = visible.sources.find((entry) => entry.sourceId === SOURCE_ID);
      assert.ok(source, "the imported source is listed");
      assert.equal(source.title, "Cristalografia");
      assert.equal(source.figureList?.length, 1);
      assert.equal(visible.syntheses.length, 1);
      assert.equal(visible.syntheses[0]?.statementList?.[0]?.text, SECRET);
      assert.equal(visible.videos?.length, 1);

      writeHarnessState(fixture.paths, "hidden");
      const hidden = loadView(fixture.paths, "library") as LibraryView;
      assert.equal(hidden.closed, true);

      const closedSource = hidden.sources.find((entry) => entry.sourceId === SOURCE_ID);
      assert.ok(closedSource, "the closed view still lists the source id");
      assert.equal(closedSource.sourceId, SOURCE_ID);
      // S-191 — the title identifies the source and stays visible; the
      // bibliographic material (edition, pages) and the figures stay closed.
      assert.equal(closedSource.title, "Cristalografia");
      assert.equal(closedSource.edition, undefined);
      assert.equal(closedSource.pages, undefined);
      assert.equal(closedSource.figureList, undefined);
      assert.equal(closedSource.figureCount, 1, "counts stay available");
      assert.equal(closedSource.blocks, 1);

      assert.equal(hidden.videos, undefined);
      assert.equal(hidden.videoCount, 1);
      assert.equal(hidden.syntheses.length, 1);
      assert.equal(hidden.syntheses[0]?.statementList, undefined);
      assert.equal(hidden.syntheses[0]?.statementCount, 1);

      const payload = JSON.stringify(hidden);
      assert.ok(!payload.includes(SECRET), "no synthesis text reaches the closed view");
      assert.ok(!payload.includes("fig-1.png"), "no figure reaches the closed view");
      assert.ok(!payload.includes("https://example.com/aula"), "no video link reaches the closed view");
    } finally {
      fixture.cleanup();
    }
  });

  it("there is no route that changes state: every non-GET route other than /api/input answers 405", async () => {
    const fixture = makeFixture();
    const workspace = join(fixture.dataDir, "workspace");
    mkdirSync(workspace, { recursive: true });
    const fakePi = join(fixture.dataDir, "fake-pi.mjs");
    writeFileSync(fakePi, FAKE_PI, "utf8");
    chmodSync(fakePi, 0o755);

    const running = await startWebServer({
      port: 0,
      workspace,
      dataDir: fixture.dataDir,
      piBin: fakePi,
    });
    try {
      const origin = `http://127.0.0.1:${running.port}`;

      const view = await request(origin, "/api/view/disciplines", "GET", running.token);
      assert.equal(view.status, 200, "GET is the only method the views answer");
      assert.equal(view.body["area"], "disciplines");
      const unknown = await request(origin, "/api/view/no-such-area", "GET", running.token);
      assert.equal(unknown.status, 404);

      // Every route the server knows, hit with every method that could attempt
      // a change. The only accepted write is POST /api/input.
      const routes = [
        "/",
        "/index.html",
        "/app.js",
        "/app.css",
        "/missing.png",
        "/api/input",
        "/api/events",
        "/api/widget",
        "/api/view/disciplines",
        "/api/view/library",
        "/api/view/progress",
        "/api/view/reviews",
        "/api/view/no-such-area",
      ];
      for (const path of routes) {
        for (const method of ["POST", "PUT", "PATCH", "DELETE"]) {
          if (method === "POST" && path === "/api/input") continue;
          const response = await request(origin, path, method, running.token, method === "POST" ? {} : undefined);
          assert.equal(response.status, 405, `${method} ${path} must not change state`);
        }
      }
      for (const path of routes) {
        const response = await request(origin, path, "HEAD", running.token);
        assert.equal(response.status, 405, `HEAD ${path} must not change state`);
      }

      const accepted = await request(origin, "/api/input", "POST", running.token, { text: "/next" });
      assert.equal(accepted.status, 202);
      assert.equal(accepted.body["ok"], true);
    } finally {
      await running.close();
      fixture.cleanup();
    }
  });
});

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

interface JsonResponse {
  status: number;
  body: Record<string, unknown>;
}

function request(origin: string, path: string, method: string, token: string, body?: unknown): Promise<JsonResponse> {
  return new Promise((resolve, reject) => {
    const headers: Record<string, string> = { "X-Learning-OS-Token": token };
    if (body !== undefined) headers["Content-Type"] = "application/json";
    const outgoing = httpRequest(new URL(path, origin), { method, headers }, (response) => {
      const chunks: Buffer[] = [];
      response.on("data", (chunk: Buffer) => chunks.push(chunk));
      response.on("end", () => {
        const text = Buffer.concat(chunks).toString("utf8");
        const contentType = response.headers["content-type"] ?? "";
        let parsed: Record<string, unknown> = {};
        if (text.length > 0 && contentType.includes("application/json")) {
          parsed = JSON.parse(text) as Record<string, unknown>;
        }
        resolve({ status: response.statusCode ?? 0, body: parsed });
      });
    });
    outgoing.setTimeout(5_000, () => outgoing.destroy(new Error("request timed out")));
    outgoing.on("error", reject);
    outgoing.end(body === undefined ? undefined : JSON.stringify(body));
  });
}
