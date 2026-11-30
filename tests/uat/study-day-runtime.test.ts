/**
 * S-65 — one end-to-end study day through the real Pi runtime.
 *
 * A learner opens Learning_OS with V2.1 profiles enabled (`LEARNING_OS_PROFILE_DIR`
 * is unset here), imports their own PDF with Poppler, opens a figure while the
 * source is visible, closes the source (the figure is refused and its export
 * cleaned up), answers the closed attempt, writes a note, reaches the explicit
 * stop criterion, follows the course with `/next`, and makes a verified backup.
 * The model is the scripted stub of `tests/runtime/stub-model.ts`; only the
 * state persisted in the profile's SQLite is asserted.
 *
 * Skipped by default because it needs the Pi coding agent and Poppler:
 *   LEARNING_OS_RUNTIME_TESTS=1 npm run test:runtime
 */
import assert from "node:assert/strict";
import { chmodSync, existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, before, describe, it } from "node:test";
import { fileURLToPath } from "node:url";

import type { ExerciseState } from "../../src/core/types.ts";
import { expectedValues, readParameters } from "../../src/packs/crystallography/index.ts";
import { listBackups, verifyBackup } from "../../src/state/backup.ts";
import { SqliteEvidenceStore } from "../../src/state/evidence-store.ts";
import { SqliteLearnerStore } from "../../src/state/learner-store.ts";
import { notebookFile } from "../../src/state/notebook.ts";
import { writePdf } from "../fixtures/pdf/make-pdf.ts";
import {
  createStubModel,
  loadPiRuntime,
  type PiSdk,
  type RuntimeSession,
  runAndSettle,
  type StubModel,
  type StubStep,
} from "../runtime/stub-model.ts";
import { recordEvidence } from "./evidence.ts";

const RUNTIME = process.env["LEARNING_OS_RUNTIME_TESTS"] === "1";

const TARGET_ID = "ponder-bragg-2theta";
const COURSE_ID = "crystallography-cubic-bragg";

const ORIENT: StubStep = { kind: "text", text: "Qual é a pergunta condutora e qual bloco ler primeiro?" };
const FINAL: StubStep = { kind: "text", text: "Tentativa recebida." };

/** The tutor's variation, accepted from Diagnose after the closed production. */
const VARY: StubStep = {
  kind: "toolCall",
  name: "tutor_turn",
  arguments: {
    phase: "Diagnose",
    actionKind: "vary",
    instruction: "Resolva o novo item com a fonte fechada.",
    sourceVisibility: "hidden",
    hintLevel: "none",
    diagnosis: null,
  },
};

interface ToolResult {
  content: Array<{ type: string; text?: string }>;
  details?: unknown;
}

interface ToolDefinition {
  execute(
    id: string,
    params: Record<string, unknown>,
    signal: undefined,
    onUpdate: undefined,
    ctx: unknown,
  ): Promise<ToolResult>;
}

interface StudyStatusView {
  target: string;
  phase: string;
  sourceVisibility: string;
  slotsFilled: string[];
  objectiveMet: boolean;
}

const uiCtx = {
  hasUI: false,
  cwd: process.cwd(),
  ui: {
    setStatus: () => {},
    setWidget: () => {},
    notify: () => {},
  },
};

const saved = {
  dataDir: process.env["LEARNING_OS_DATA_DIR"],
  profileDir: process.env["LEARNING_OS_PROFILE_DIR"],
  opener: process.env["LEARNING_OS_FIGURE_OPENER"],
  openerRecord: process.env["LEARNING_OS_FIGURE_OPENER_RECORD"],
};

before(() => {
  // S-57's escape hatch must stay off: this file exercises the real profile
  // resolution (`<dataDir>/profiles/default`) instead of a pinned directory.
  delete process.env["LEARNING_OS_PROFILE_DIR"];
});

after(() => {
  for (const [name, value] of [
    ["LEARNING_OS_DATA_DIR", saved.dataDir],
    ["LEARNING_OS_PROFILE_DIR", saved.profileDir],
    ["LEARNING_OS_FIGURE_OPENER", saved.opener],
    ["LEARNING_OS_FIGURE_OPENER_RECORD", saved.openerRecord],
  ] as const) {
    if (value === undefined) delete process.env[name];
    else process.env[name] = value;
  }
});

/**
 * Opens the real Pi session with the extension and the stub model, without the
 * `LEARNING_OS_PROFILE_DIR` escape hatch `openLearningOsSession` sets. The
 * extension resolves its paths when it loads, so the environment is set first.
 */
async function openProfileSession(
  pi: PiSdk,
  stub: StubModel,
  dataDir: string,
): Promise<{ session: RuntimeSession; errors: unknown[] }> {
  process.env["LEARNING_OS_DATA_DIR"] = dataDir;
  delete process.env["LEARNING_OS_PROFILE_DIR"];

  const settingsManager = pi.SettingsManager.inMemory({
    compaction: { enabled: true, keepRecentTokens: 1 },
  });
  const loader = new pi.DefaultResourceLoader({
    cwd: process.cwd(),
    agentDir: pi.getAgentDir(),
    settingsManager,
    additionalExtensionPaths: [fileURLToPath(new URL("../../extensions/learning-os/index.ts", import.meta.url))],
    noSkills: true,
    noPromptTemplates: true,
    noThemes: true,
    noContextFiles: true,
  });
  await loader.reload();

  const { session, extensionsResult } = await pi.createAgentSession({
    cwd: process.cwd(),
    resourceLoader: loader,
    settingsManager,
    sessionManager: pi.SessionManager.inMemory(),
    modelRuntime: stub.runtime,
    model: stub.model,
    tools: ["tutor_turn", "study_status"],
  });
  return { session, errors: extensionsResult.errors };
}

function readState(profileDir: string): ExerciseState {
  const store = new SqliteLearnerStore(join(profileDir, "learner.sqlite"));
  try {
    const sessions = store.listSessions();
    assert.ok(sessions.length > 0, "the profile holds at least one exercise");
    const sessionId = sessions[0]?.sessionId;
    assert.ok(sessionId);
    const state = store.load(sessionId);
    assert.ok(state, "the exercise loads");
    return state;
  } finally {
    store.close();
  }
}

function toolDefinition(session: RuntimeSession, name: string): ToolDefinition {
  const definition = (
    session as unknown as {
      getToolDefinition(candidate: string): ToolDefinition | undefined;
    }
  ).getToolDefinition(name);
  assert.ok(definition, `${name} is registered`);
  return definition;
}

async function statusView(session: RuntimeSession): Promise<StudyStatusView> {
  const result = await toolDefinition(session, "study_status").execute("call-status", {}, undefined, undefined, uiCtx);
  return result.details as StudyStatusView;
}

function answerFor(parameters: Readonly<Record<string, unknown>>): string {
  const expected = expectedValues(readParameters(parameters));
  return `d = ${expected.dhkl_nm.toFixed(4)} nm, θ = ${expected.theta_deg.toFixed(3)}°, 2θ = ${expected.two_theta_deg.toFixed(3)}°`;
}

async function waitForFile(path: string, timeoutMs = 3000): Promise<string | null> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (existsSync(path) && readFileSync(path, "utf8") !== "") return readFileSync(path, "utf8");
    await new Promise((resolve) => setTimeout(resolve, 20));
  }
  return null;
}

describe("S-65 runtime — a whole study day", () => {
  it("a study day: profile, PDF import, figure while visible, closed attempt, figure refused and cleaned, note, objective met, next target, backup verified", {
    skip: !RUNTIME,
  }, async () => {
    const dataDir = mkdtempSync(join(tmpdir(), "learning-os-s65-day-"));
    const profileDir = join(dataDir, "profiles", "default");
    const figureExports = join(profileDir, "figures", ".open");
    const noteFile = notebookFile(join(profileDir, "notes"), new Date());
    const backupsDir = join(profileDir, "backups");
    const recordFile = join(dataDir, "opened.txt");
    const opener = join(dataDir, "record-opener.sh");
    const pdfPath = join(dataDir, "manual-xrd.pdf");
    writePdf(
      pdfPath,
      [
        ["Rede cubica de face centrada.", "", "A lei de Bragg relaciona o angulo de difracao ao espacamento."],
        ["Segunda pagina do manual: o espacamento d(111) = a/sqrt(3)."],
      ],
      { images: [{ page: 1 }] },
    );
    writeFileSync(opener, '#!/bin/sh\nprintf \'%s\' "$1" > "$LEARNING_OS_FIGURE_OPENER_RECORD"\n');
    chmodSync(opener, 0o755);
    process.env["LEARNING_OS_FIGURE_OPENER"] = opener;
    process.env["LEARNING_OS_FIGURE_OPENER_RECORD"] = recordFile;

    const { pi, ai } = await loadPiRuntime();
    const stub = await createStubModel({ pi, ai }, { dataDir, responses: [ORIENT, FINAL, VARY, FINAL, ORIENT] });
    const { session, errors } = await openProfileSession(pi, stub, dataDir);
    let finalState: ExerciseState | null = null;
    let figureId = "";
    let figureFile = "";
    let nextTargetId: string | null = null;
    let backupIds: string[] = [];
    try {
      assert.deepEqual(errors, []);

      // 1. The profile is the unit: nothing is written at the data dir root.
      assert.equal(existsSync(join(profileDir, "learner.sqlite")), true, "the learner db is in profiles/default");
      assert.equal(existsSync(join(profileDir, "evidence.sqlite")), true, "the evidence db is in profiles/default");
      assert.equal(existsSync(join(dataDir, "learner.sqlite")), false, "no V2.0 root database was created");

      // 2. Import the learner's own PDF: verbatim blocks with page locators, a
      // hash, and the embedded original figure with its ADR-009 class.
      await session.prompt(`/library import "${pdfPath}" --title "Manual de XRD" --edition "2024"`);
      assert.equal(stub.calls, 0, "/library import asked the model nothing");

      const evidence = new SqliteEvidenceStore(join(profileDir, "evidence.sqlite"));
      try {
        const source = evidence.getSource("manual-xrd");
        assert.ok(source, "the PDF became a source");
        assert.equal(source.title, "Manual de XRD");
        assert.equal(source.edition, "2024");
        assert.equal(source.pages, 2);
        assert.equal(source.origin, "manual-xrd.pdf");
        assert.match(source.hash, /^[0-9a-f]{64}$/, "the source carries the file's sha256");

        const blocks = evidence.listBlocks("manual-xrd");
        assert.ok(blocks.length >= 3, "both pages produced blocks");
        const pageOne = blocks.find((block) => block.blockId === "p1-1");
        assert.ok(pageOne);
        assert.equal(pageOne.locator, "p. 1, §1");
        assert.equal(pageOne.verbatim, "Rede cubica de face centrada.");
        assert.ok(
          blocks.some((block) => block.locator.startsWith("p. 2, §")),
          "the second page keeps its page locator",
        );

        const figures = evidence.listAssets("manual-xrd");
        assert.equal(figures.length, 1, "the embedded image became a figure asset");
        const figure = figures[0];
        assert.ok(figure);
        figureId = figure.assetId;
        figureFile = figure.file;
        assert.equal(figure.figureClass, "original_source_figure");
        assert.equal(figure.locator, "p. 1, fig. 1");
        assert.match(figure.sha256, /^[0-9a-f]{64}$/);
      } finally {
        evidence.close();
      }

      // 3. While the source is visible, `/figure` opens a disposable copy.
      await runAndSettle(session, () => session.prompt(`/study ${TARGET_ID}`));
      assert.equal(stub.calls, 1, "the tutor opened the target");
      assert.equal(readState(profileDir).sourceVisibility, "visible");

      await session.prompt(`/figure ${figureId}`);
      const opened = await waitForFile(recordFile);
      assert.ok(opened, "the system opener received the exported copy");
      assert.equal(opened, join(figureExports, `${figureId}.png`));
      assert.ok(existsSync(opened), "the copy exists under .open/");
      assert.ok(
        existsSync(join(profileDir, "figures", figureFile)),
        "the original figure stays under figures/<sourceId>/",
      );

      // 4. Closing the source deletes the copy, and `/figure` is refused from
      // then on: nothing is copied or opened again.
      await session.prompt("/close");
      const closed = readState(profileDir);
      assert.equal(closed.phase, "ClosedAttempt");
      assert.equal(closed.sourceVisibility, "hidden");
      assert.equal(existsSync(figureExports), false, "closing the source cleaned the export");
      const openedBeforeRefusal = readFileSync(recordFile, "utf8");

      await session.prompt(`/figure ${figureId}`);
      assert.equal(readFileSync(recordFile, "utf8"), openedBeforeRefusal, "nothing new was opened");
      assert.equal(existsSync(figureExports), false, "nothing was copied");
      assert.ok(existsSync(join(profileDir, "figures", figureFile)), "the original figure is untouched");

      // 5. The closed attempt is a real production: unaided, correct, hidden.
      await runAndSettle(session, () => session.prompt(answerFor(closed.currentItem.publicParameters)));
      let state = readState(profileDir);
      assert.equal(state.attempts.length, 1);
      const attempt = state.attempts[0];
      assert.ok(attempt);
      assert.equal(attempt.verification?.ok, true);
      assert.equal(attempt.sourceVisibility, "hidden");
      assert.equal(attempt.hintLevel, "none");
      assert.deepEqual(
        state.slots.map((slot) => slot.slot),
        ["closed_production"],
      );
      assert.equal(state.schedule, null, "one evidence is not enough for a schedule");

      // 6. `/note` writes into the active profile and is neither an attempt nor
      // a model request.
      const callsBeforeNote = stub.calls;
      const attemptsBeforeNote = state.attempts.length;
      await session.prompt("/note revisar a lei de Bragg com o PDF do curso");
      assert.equal(stub.calls, callsBeforeNote, "/note asked the model nothing");
      assert.equal(existsSync(noteFile), true, "the note landed in profiles/default/notes");
      const note = readFileSync(noteFile, "utf8");
      assert.ok(note.includes("revisar a lei de Bragg com o PDF do curso"));
      assert.match(note, /^## \d{2}:\d{2} — ponder-bragg-2theta \(Diagnose\)$/m);
      assert.equal(readState(profileDir).attempts.length, attemptsBeforeNote, "/note is not an attempt");

      // 7. The variation gives the second independent evidence; the objective
      // is then met (later_retrieval belongs to the schedule).
      await runAndSettle(session, () => session.prompt("ok"));
      state = readState(profileDir);
      assert.equal(state.phase, "Vary");
      assert.equal(state.currentItem.kind, "isomorph");
      await runAndSettle(session, () => session.prompt(answerFor(state.currentItem.publicParameters)));

      finalState = readState(profileDir);
      assert.deepEqual(finalState.slots.map((slot) => slot.slot).sort(), ["closed_production", "new_item_execution"]);
      assert.ok(finalState.schedule, "the fluent target scheduled its retrieval");
      const met = await statusView(session);
      assert.equal(met.objectiveMet, true, "study_status reports the explicit stop criterion");

      // 8. `/next` follows the course: the met target is skipped.
      await runAndSettle(session, () => session.prompt(`/next --course ${COURSE_ID}`));
      const next = await statusView(session);
      assert.match(next.target, /Al \(200\)/, "the second target of the course started");
      nextTargetId = readState(profileDir).target.targetId;
      assert.equal(nextTargetId, "aluminium-bragg-200");

      // 9. A verified backup of both databases, inside this profile.
      await session.prompt("/backup");
      const records = listBackups(backupsDir);
      assert.equal(records.length, 2, "one backup per database");
      assert.deepEqual(records.map((record) => record.kind).sort(), ["evidence", "learner"]);
      backupIds = records.map((record) => record.backupId);
      for (const record of records) {
        assert.equal(existsSync(record.file), true);
        assert.match(record.sha256, /^[0-9a-f]{64}$/);
        assert.deepEqual(verifyBackup(record), [], `${record.backupId} verifies`);
        await session.prompt(`/backup verify ${record.backupId}`);
      }
    } finally {
      recordEvidence(
        "9.3",
        "a study day: profile, PDF import, figure while visible, closed attempt, figure refused and cleaned, note, objective met, next target, backup verified",
        profileDir,
        {
          sourceId: "manual-xrd",
          figureId,
          blocks: 3,
          noteFile,
          nextTarget: nextTargetId,
          backups: backupIds,
        },
      );
      session.dispose();
      stub.dispose();
      rmSync(dataDir, { recursive: true, force: true });
    }
  });
});
