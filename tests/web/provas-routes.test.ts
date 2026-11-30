/**
 * S-133 — routes of the "Provas e concursos" views and the figure gate.
 *
 * Every new view is a read-only GET classified `read`/`view` in `WEB_ROUTES`,
 * and no method other than GET answers it. The figure route adopts
 * `figureVisible` (S-124): during a simulation only the current question's
 * figures are served; outside a simulation a bank figure is item stimulus and
 * stays reachable even while the Biblioteca is closed, while a book figure
 * still follows the source gate.
 */
import assert from "node:assert/strict";
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { request as httpRequest } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, it } from "node:test";

import { SqliteEvidenceStore } from "../../src/state/evidence-store.ts";
import { SqliteLearnerStore } from "../../src/state/learner-store.ts";
import { ensureProfile, type ProfilePaths, profilePaths } from "../../src/state/profiles.ts";
import { type RunningWebServer, startWebServer, WEB_ROUTES, WEB_STATE_FILE } from "../../web/server.ts";

const PNG = Buffer.from(
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAusB9Wl2ZQAAAABJRU5ErkJggg==",
  "base64",
);
const BANK_ID = "banco-figuras";
const BOOK_SOURCE = "manual";
const BOOK_FIGURE = "fig-livro";
const CURRENT_FIGURE = "fig-q1";
const OTHER_FIGURE = "fig-q2";

const PROVAS_ROUTES = [
  "GET /api/view/provas.perfis",
  "GET /api/view/provas.bancos",
  "GET /api/view/provas.banco",
  "GET /api/view/provas.simulados",
  "GET /api/view/provas.simulado",
  "GET /api/view/provas.desempenho",
];

interface Fixture {
  dataDir: string;
  paths: ProfilePaths;
  workspace: string;
  cleanup(): void;
}

function makeFixture(): Fixture {
  const root = mkdtempSync(join(tmpdir(), "learning-os-provas-routes-"));
  const dataDir = join(root, "data");
  const workspace = join(root, "workspace");
  const paths = profilePaths(dataDir, "default");
  ensureProfile(paths);
  writeFileSync(join(dataDir, "active-profile"), "default\n", "utf8");
  const learner = new SqliteLearnerStore(paths.learnerDb);
  learner.close();
  mkdirSync(workspace, { recursive: true });
  mkdirSync(join(paths.figuresDir, `banks/${BANK_ID}`), { recursive: true });
  mkdirSync(join(paths.figuresDir, BOOK_SOURCE), { recursive: true });
  writeFileSync(join(paths.figuresDir, `banks/${BANK_ID}/q1.png`), PNG);
  writeFileSync(join(paths.figuresDir, `banks/${BANK_ID}/q2.png`), PNG);
  writeFileSync(join(paths.figuresDir, BOOK_SOURCE, "fig.png"), PNG);

  const evidence = new SqliteEvidenceStore(paths.evidenceDb);
  try {
    evidence.addSource({
      sourceId: `bank:${BANK_ID}`,
      hash: "sha256:banco-figuras",
      role: "exercise",
      authority: 1,
      lineage: "independent",
      title: "Banco com figuras",
    });
    evidence.addBank({
      bankId: BANK_ID,
      origin: "official",
      questions: [
        {
          questionId: "q-1",
          statement: "Observe o circuito da figura.",
          kind: "multiple_choice",
          options: ["1 A", "2 A"],
          key: "A",
          figures: [{ assetId: CURRENT_FIGURE, caption: "Circuito" }],
        },
        {
          questionId: "q-2",
          statement: "Observe o gráfico da figura.",
          kind: "multiple_choice",
          options: ["a", "b"],
          key: "B",
          figures: [{ assetId: OTHER_FIGURE, caption: "Gráfico" }],
        },
      ],
    });
    evidence.addAsset({
      assetId: CURRENT_FIGURE,
      figureClass: "original_source_figure",
      file: `banks/${BANK_ID}/q1.png`,
      sha256: "1".repeat(64),
      sourceId: `bank:${BANK_ID}`,
      locator: "questão q-1",
    });
    evidence.addAsset({
      assetId: OTHER_FIGURE,
      figureClass: "original_source_figure",
      file: `banks/${BANK_ID}/q2.png`,
      sha256: "2".repeat(64),
      sourceId: `bank:${BANK_ID}`,
      locator: "questão q-2",
    });
    evidence.addSource({
      sourceId: BOOK_SOURCE,
      hash: "sha256:manual",
      role: "primary",
      authority: 1,
      lineage: "independent",
      title: "Manual",
    });
    evidence.addAsset({
      assetId: BOOK_FIGURE,
      figureClass: "original_source_figure",
      file: `${BOOK_SOURCE}/fig.png`,
      sha256: "3".repeat(64),
      sourceId: BOOK_SOURCE,
      locator: "p. 1",
    });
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

function writeHarnessState(paths: ProfilePaths, sessionId: string | null, visibility: "visible" | "hidden"): void {
  writeFileSync(
    join(paths.dir, WEB_STATE_FILE),
    JSON.stringify({
      phase: "ClosedAttempt",
      sourceVisibility: visibility,
      sessionId,
      targetId: "exam:banco",
      updatedAt: new Date().toISOString(),
    }),
    "utf8",
  );
}

function startSimulation(paths: ProfilePaths, sessionId: string, submittedAt: string | null = null): void {
  const learner = new SqliteLearnerStore(paths.learnerDb);
  try {
    learner.save({
      sessionId,
      target: {
        targetId: "exam:banco",
        statement: "Simulado — 2 questões",
        domainId: "exam",
        domainVersion: "1",
        retention: "descartar",
        requiredSlots: [],
        hiddenCues: [],
        publicParameters: {
          bankId: BANK_ID,
          seed: 7,
          n: 2,
          allowGenerated: true,
          startedAt: "2026-11-24T10:00:00.000Z",
          questionIds: ["q-1", "q-2"],
        },
      },
      phase: "ClosedAttempt",
      sourceVisibility: "hidden",
      hintLevel: "none",
      currentItem: { itemId: "q-1", publicParameters: {}, kind: "original" },
      attempts: [],
      slots: [],
      violations: [],
      lastDiagnosis: null,
      schedule: null,
      itemTainted: false,
      retrievalSessionId: null,
      rejectionStreak: 0,
      mode: "exam_simulation",
      deadlineAt: "2026-11-24T10:30:00.000Z",
      submittedAt,
    });
  } finally {
    learner.close();
  }
}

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

describe("S-133 — Provas e concursos routes", () => {
  it("every new route is read-only and classified in the route table", async () => {
    const tables = WEB_ROUTES.filter((route) => route.pattern.startsWith("/api/view/provas"));
    assert.deepEqual(
      tables.map((route) => `${route.method} ${route.pattern}`).sort(),
      [...PROVAS_ROUTES].sort(),
      "the six new views are in the table exactly once",
    );
    for (const route of tables) {
      assert.equal(route.method, "GET", `${route.pattern} is a GET`);
      assert.equal(route.access, "read", `${route.pattern} is read-only`);
      assert.equal(route.closure, "view", `${route.pattern} applies the closure itself`);
    }

    const fixture = makeFixture();
    const running = await start(fixture);
    try {
      const origin = `http://127.0.0.1:${running.port}`;
      const before = readFileSync(fixture.paths.learnerDb);
      for (const route of tables) {
        const response = await request(origin, route.pattern, "GET", running.token);
        assert.equal(response.status, 200, `GET ${route.pattern} answers`);
        assert.equal(typeof response.body["area"], "string");
        for (const method of ["POST", "PUT", "PATCH", "DELETE"]) {
          const refused = await request(
            origin,
            route.pattern,
            method,
            running.token,
            method === "POST" ? {} : undefined,
          );
          assert.equal(refused.status, 405, `${method} ${route.pattern} changes no state`);
        }
      }
      assert.deepEqual(
        readFileSync(fixture.paths.learnerDb),
        before,
        "reading every new view changed no byte of the learner database",
      );

      const bank = await request(origin, `/api/view/provas.banco?id=${BANK_ID}`, "GET", running.token);
      assert.equal(bank.status, 200);
      assert.equal((bank.body["questions"] as unknown[]).length, 2);
      assert.ok(!bank.text.includes('"key"'), "the route never serves a key");
    } finally {
      await running.close();
      fixture.cleanup();
    }
  });

  it("during a simulation the figure route serves only the current question's figures", async () => {
    const fixture = makeFixture();
    const running = await start(fixture);
    try {
      const origin = `http://127.0.0.1:${running.port}`;

      startSimulation(fixture.paths, "exam-active");
      writeHarnessState(fixture.paths, "exam-active", "hidden");

      const current = await request(origin, `/api/figure/${CURRENT_FIGURE}`, "GET", running.token);
      assert.equal(current.status, 200, "the current question's figure is served");

      const other = await request(origin, `/api/figure/${OTHER_FIGURE}`, "GET", running.token);
      assert.equal(other.status, 403, "another question's figure is refused during the simulation");

      const book = await request(origin, `/api/figure/${BOOK_FIGURE}`, "GET", running.token);
      assert.equal(book.status, 403, "a book figure stays closed with the source");

      // After submission the simulation is no longer active: the bank figures
      // become browser stimulus again, while the book figure still waits for the
      // source gate.
      startSimulation(fixture.paths, "exam-active", "2026-11-24T10:30:00.000Z");
      for (const assetId of [CURRENT_FIGURE, OTHER_FIGURE]) {
        const afterSubmit = await request(origin, `/api/figure/${assetId}`, "GET", running.token);
        assert.equal(afterSubmit.status, 200, `${assetId} is a bank figure in the browser after submission`);
      }
      const closedBook = await request(origin, `/api/figure/${BOOK_FIGURE}`, "GET", running.token);
      assert.equal(closedBook.status, 403, "the book figure follows the source gate");

      // Outside any simulation a bank figure is item stimulus: the browser shows
      // it even while the Biblioteca is closed.
      writeHarnessState(fixture.paths, null, "hidden");
      const bankFigure = await request(origin, `/api/figure/${OTHER_FIGURE}`, "GET", running.token);
      assert.equal(bankFigure.status, 200, "the bank figure is visible in the browser");

      writeHarnessState(fixture.paths, "session-observer", "visible");
      const visibleBook = await request(origin, `/api/figure/${BOOK_FIGURE}`, "GET", running.token);
      assert.equal(visibleBook.status, 200, "the book figure is visible with the source");
    } finally {
      await running.close();
      fixture.cleanup();
    }
  });
});

interface JsonResponse {
  status: number;
  body: Record<string, unknown>;
  text: string;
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
        resolve({ status: response.statusCode ?? 0, body: parsed, text });
      });
    });
    outgoing.setTimeout(5_000, () => outgoing.destroy(new Error("request timed out")));
    outgoing.on("error", reject);
    outgoing.end(body === undefined ? undefined : JSON.stringify(body));
  });
}
