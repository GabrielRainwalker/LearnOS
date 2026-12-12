/**
 * S-213 — V3.5 in `uat:auto`: two books and a concurso on the same day, without
 * mixing.
 *
 * The extension commands, the harness, the SQLite stores and the web views are
 * real; the model is scripted (none is called) and every data dir is a fresh
 * temporary profile. The shelf, the material page's history, Estudar's
 * "continuar de onde parou" and Progresso's "Padrões que se repetem" are the
 * pages a learner opens; the tests drive the same builders and renderers.
 */
import assert from "node:assert/strict";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, it } from "node:test";

import type { Attempt, ExerciseState, Target } from "../../src/core/types.ts";
import type { CatalogSet } from "../../src/packs/catalog.ts";
import { SqliteEvidenceStore } from "../../src/state/evidence-store.ts";
import { SqliteLearnerStore } from "../../src/state/learner-store.ts";
import { ensureProfile, type ProfilePaths, profilePaths } from "../../src/state/profiles.ts";
import type { EstudarCapitulosView } from "../../web/views/estudar.ts";
import type { MaterialHistoryView, MaterialsView, ProgressView } from "../../web/views.ts";
import { loadView } from "../../web/views.ts";
import { createDom, installDom, type ShimElement } from "../web/dom-shim.ts";

/** Readable fakes; never random-looking (S-103/S-131 notes). */
const SOURCE_A = "livro-a";
const SOURCE_B = "livro-b";
const TITLE_A = "Biologia Geral";
const TITLE_B = "Mecânica Geral";
const FILE_B = "/entrada/Mecanica Geral.pdf";
const ITEM_A = "livro-a-item-1";
const ITEM_B = "livro-b-item-1";
const PROMPT_A = "Qual é o pigmento que capta a luz?";
const PROMPT_B = "Qual é a unidade de força no SI?";
const SENTINELA_RESPOSTA = "clorofila-sentinela-vinte-e-um";
const SHARED_SKILL = "adicao-com-reagrupamento";
const SHARED_SKILL_LABEL = "Adição com reagrupamento";
const NOW = new Date("2026-12-12T12:00:00.000Z");
const PAGE_HREF = "http://127.0.0.1:9/?t=s213-v35";

interface LibraryModule {
  renderLibrary(view: unknown, body: ShimElement, onCommand: (command: string) => void, options?: unknown): void;
}

interface ProgressoModule {
  renderProgress(view: unknown, body: ShimElement, onCommand: (command: string) => void, deps?: unknown): void;
}

interface AppModule {
  materialOpeningPlan(source: unknown): {
    sourceId: string;
    sessionId: string | null;
    hash: string;
    header: string;
    conversation: "resume" | "fresh";
    command: string;
  };
  clearMaterialStream(streams: Map<string, unknown>, sourceId: string): Map<string, unknown>;
  applyMaterialRecord(
    streams: Map<string, unknown>,
    sourceId: string,
    record: Record<string, unknown>,
  ): Map<string, unknown>;
  materialTranscript(streams: Map<string, unknown>, sourceId: string): { role: string; text: string }[];
}

interface CommandDefinition {
  handler(args: string | undefined, ctx: unknown): Promise<void>;
}

interface RegisterModule {
  register(rt: unknown): void;
}

interface RuntimeHandles {
  rt: {
    session: { harness: { snapshot(): ExerciseState }; target: Target } | null;
    store: SqliteLearnerStore;
  };
  commands: Map<string, CommandDefinition>;
  notifications: string[];
  ctx: unknown;
  close(): void;
}

interface Fixture {
  dir: string;
  paths: ProfilePaths;
  targets: Target[];
  catalog: CatalogSet;
  cleanup(): void;
}

const LIBRARY_URL = new URL("../../web/public/areas/biblioteca.js", import.meta.url).href;
const PROGRESSO_URL = new URL("../../web/public/areas/progresso.js", import.meta.url).href;
const APP_URL = new URL("../../web/public/app.js", import.meta.url).href;

let cachedLibrary: Promise<LibraryModule> | null = null;
let cachedProgresso: Promise<ProgressoModule> | null = null;
let cachedApp: Promise<AppModule> | null = null;

function loadLibrary(): Promise<LibraryModule> {
  cachedLibrary = cachedLibrary ?? (import(LIBRARY_URL) as Promise<LibraryModule>);
  return cachedLibrary;
}

function loadProgresso(): Promise<ProgressoModule> {
  cachedProgresso = cachedProgresso ?? (import(PROGRESSO_URL) as Promise<ProgressoModule>);
  return cachedProgresso;
}

function loadApp(): Promise<AppModule> {
  cachedApp = cachedApp ?? (import(APP_URL) as Promise<AppModule>);
  return cachedApp;
}

function readingTarget(sourceId: string, ord: number, discipline: string, skills: string[]): Target {
  return {
    targetId: `${sourceId}-cap${ord}-aplicar`,
    statement: `Aplicar os conceitos do capítulo ${ord} de ${discipline}`,
    domainId: "reading.generic",
    domainVersion: "1.0.0",
    retention: "fluente",
    requiredSlots: ["closed_production"],
    hiddenCues: [],
    publicParameters: {
      sourceId,
      chapterOrd: ord,
      category: "aplicar",
      itemId: `${sourceId}-item-1`,
    },
    discipline,
    sourceIds: [sourceId],
    skills,
  };
}

function attemptOf(attemptId: string, target: Target, sessionId: string, itemId: string, at: string): Attempt {
  return {
    attemptId,
    targetId: target.targetId,
    sessionId,
    phase: "ClosedAttempt",
    itemId,
    production: "resposta do aluno",
    values: {},
    sourceVisibility: "hidden",
    hintLevel: "none",
    diagnosis: "sem_modelo",
    verification: { ok: false, fields: [], failedFields: ["answer"] },
    itemTaintedAtProduction: false,
    createdAt: at,
  };
}

function exercise(
  sessionId: string,
  target: Target,
  options: { attempts: Attempt[]; slots?: string[]; hintLevel?: ExerciseState["hintLevel"] } = {
    attempts: [],
  },
): ExerciseState {
  return {
    sessionId,
    target,
    phase: "ClosedAttempt",
    sourceVisibility: "hidden",
    hintLevel: options.hintLevel ?? "none",
    currentItem: { itemId: target.targetId, publicParameters: target.publicParameters, kind: "original" },
    attempts: options.attempts,
    slots: (options.slots ?? []).map((slot) => ({
      targetId: target.targetId,
      slot: slot as ExerciseState["slots"][number]["slot"],
      attemptId: `${sessionId}-${slot}`,
      filledAt: "2026-12-12T09:00:00.000Z",
    })),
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
}

/**
 * Two imported materials with one chapter each and one reading item per
 * chapter. The optional `untitledB` drops material B's title so the shelf has
 * to fall back to the file name it was imported from.
 */
function makeFixture(options: { untitledB?: boolean } = {}): Fixture {
  const dir = mkdtempSync(join(tmpdir(), "learning-os-s213-"));
  const paths = profilePaths(dir, "default");
  ensureProfile(paths);

  const targetA = readingTarget(SOURCE_A, 1, TITLE_A, [SHARED_SKILL]);
  const targetB = readingTarget(SOURCE_B, 1, TITLE_B, [SHARED_SKILL]);
  const targets = [targetA, targetB];

  const evidence = new SqliteEvidenceStore(paths.evidenceDb);
  try {
    evidence.addSource({
      sourceId: SOURCE_A,
      hash: "hash-livro-a",
      role: "primary",
      authority: 1,
      lineage: "independent",
      title: TITLE_A,
      origin: "/entrada/biologia-geral.pdf",
      pages: 40,
    });
    evidence.addSource({
      sourceId: SOURCE_B,
      hash: "hash-livro-b",
      role: "primary",
      authority: 1,
      lineage: "independent",
      ...(options.untitledB === true ? {} : { title: TITLE_B }),
      origin: FILE_B,
      pages: 80,
    });
    evidence.setChapters(SOURCE_A, [{ ord: 1, title: "1. Fotossíntese", startPage: 1, endPage: 20, origin: "manual" }]);
    evidence.setChapters(SOURCE_B, [{ ord: 1, title: "1. Mecânica", startPage: 1, endPage: 30, origin: "manual" }]);
    evidence.addReadingItems([
      {
        itemId: ITEM_A,
        sourceId: SOURCE_A,
        chapterOrd: 1,
        kind: "short",
        category: "aplicar",
        prompt: PROMPT_A,
        key: { kind: "short", answer: SENTINELA_RESPOSTA },
        citations: [{ blockId: "a-1", quote: "texto da fonte A" }],
        origin: "manual",
      },
      {
        itemId: ITEM_B,
        sourceId: SOURCE_B,
        chapterOrd: 1,
        kind: "short",
        category: "aplicar",
        prompt: PROMPT_B,
        key: { kind: "short", answer: "resposta do material B" },
        citations: [{ blockId: "b-1", quote: "texto da fonte B" }],
        origin: "manual",
      },
    ]);
  } finally {
    evidence.close();
  }

  const learner = new SqliteLearnerStore(paths.learnerDb);
  try {
    learner.save(
      exercise("s-a", targetA, {
        attempts: [attemptOf("tentativa-a", targetA, "s-a", ITEM_A, "2026-12-12T09:00:00.000Z")],
        slots: ["closed_production"],
        hintLevel: "H1",
      }),
    );
    learner.save(
      exercise("s-b", targetB, {
        attempts: [attemptOf("tentativa-b", targetB, "s-b", ITEM_B, "2026-12-12T10:00:00.000Z")],
      }),
    );
  } finally {
    learner.close();
  }

  return {
    dir,
    paths,
    targets,
    catalog: { targets, courses: [] },
    cleanup(): void {
      rmSync(dir, { recursive: true, force: true });
    },
  };
}

function setup(hash: string): ReturnType<typeof createDom> {
  const dom = createDom({ href: PAGE_HREF, hash });
  installDom(dom);
  return dom;
}

function allNodes(node: ShimElement): ShimElement[] {
  return [node, ...node.children.flatMap(allNodes)];
}

function nodesWithClass(root: ShimElement, className: string): ShimElement[] {
  return allNodes(root).filter((node) => node.classList.contains(className));
}

function viewOf(fixture: Fixture, area: "materials" | "material.history" | "estudar.capitulos" | "progress") {
  return loadView(fixture.paths, area, {
    catalog: fixture.catalog,
    now: NOW,
    timeZone: "UTC",
    ...(area === "material.history" ? { sourceId: SOURCE_A } : {}),
  });
}

function historyOf(fixture: Fixture, sourceId: string): MaterialHistoryView {
  return loadView(fixture.paths, "material.history", {
    catalog: fixture.catalog,
    now: NOW,
    sourceId,
  }) as MaterialHistoryView;
}

function writeHarnessState(
  paths: ProfilePaths,
  phase: string,
  sourceVisibility: "visible" | "hidden",
  sessionId: string | null,
  targetId: string | null,
): void {
  writeFileSync(
    join(paths.dir, ".web-state.json"),
    JSON.stringify({ phase, sourceVisibility, sessionId, targetId, updatedAt: NOW.toISOString() }),
    "utf8",
  );
}

async function loadRegister(path: string): Promise<RegisterModule> {
  const url = new URL(`../../extensions/learning-os/${path}`, import.meta.url).href;
  return (await import(url)) as RegisterModule;
}

/** A runtime with the real stores and the real `/study-resume`; no model is reached. */
async function openRuntime(fixture: Fixture): Promise<RuntimeHandles> {
  const store = new SqliteLearnerStore(fixture.paths.learnerDb);
  const commands = new Map<string, CommandDefinition>();
  const notifications: string[] = [];
  const rt = {
    pi: {
      registerCommand(name: string, definition: CommandDefinition) {
        commands.set(name, definition);
      },
      on() {},
      sendUserMessage() {},
    },
    paths: { ...fixture.paths, dataDir: fixture.dir, profileLocked: true },
    store,
    evidence: null,
    session: null as RuntimeHandles["rt"]["session"],
    exploring: null,
    refreshUi() {},
  };
  rt.evidence = new SqliteEvidenceStore(fixture.paths.evidenceDb) as never;
  (await loadRegister("commands/study-resume.ts")).register(rt);

  const ctx = {
    hasUI: true,
    cwd: process.cwd(),
    ui: {
      setStatus() {},
      setWidget() {},
      notify(message: string) {
        notifications.push(message);
      },
      confirm: async () => true,
    },
  };

  return {
    rt: rt as unknown as RuntimeHandles["rt"],
    commands,
    notifications,
    ctx,
    close() {
      store.close();
      (rt.evidence as unknown as { close(): void }).close();
    },
  };
}

function command(commands: Map<string, CommandDefinition>, name: string): CommandDefinition {
  const definition = commands.get(name);
  assert.ok(definition, `/${name} is registered`);
  return definition;
}

function messageOf(text: string): Record<string, unknown> {
  return { type: "message_end", message: { role: "assistant", content: [{ type: "text", text }] } };
}

// --- 25.1 ------------------------------------------------------------------

describe("S-213 — V3.5 in uat:auto", () => {
  it("25.1 two imported sources give two shelf cards and an empty title shows its file name", async () => {
    const fixture = makeFixture({ untitledB: true });
    try {
      const view = viewOf(fixture, "materials") as MaterialsView;
      assert.equal(view.sources.length, 2, "two imported sources, two shelf entries");

      const titles = new Map(view.sources.map((source) => [source.sourceId, source.title]));
      assert.equal(titles.get(SOURCE_A), TITLE_A);
      assert.equal(
        titles.get(SOURCE_B),
        "Mecanica Geral",
        "a source imported without a title is named by its file, never by its id",
      );
      assert.notEqual(titles.get(SOURCE_B), SOURCE_B);

      const dom = setup("#/biblioteca");
      const library = await loadLibrary();
      const body = dom.document.createElement("div");
      library.renderLibrary(view, body, () => {});
      const cards = nodesWithClass(body, "library-card");
      assert.equal(cards.length, 2, "the shelf paints one card per material");
      const cardTitles = nodesWithClass(body, "library-card-title").map((node) => node.textContent);
      assert.deepEqual([...cardTitles].sort(), [TITLE_A, "Mecanica Geral"].sort());
      assert.equal(
        cards.some((card) => card.textContent.includes("fonte")),
        false,
        "no card carries the old 'fonte' placeholder",
      );
    } finally {
      fixture.cleanup();
    }
  });

  // --- 25.2 ----------------------------------------------------------------

  it("25.2 studying A then B then A resumes A with phase, hint and slots and never shows B's messages", async () => {
    const fixture = makeFixture();
    const runtime = await openRuntime(fixture);
    try {
      const chapters = viewOf(fixture, "estudar.capitulos") as EstudarCapitulosView;
      const sourceA = chapters.sources.find((source) => source.sourceId === SOURCE_A);
      const sourceB = chapters.sources.find((source) => source.sourceId === SOURCE_B);
      assert.ok(sourceA && sourceB, "both materials are on Estudar's shelf");
      assert.equal(sourceA.resumeSessionId, "s-a", "A resumes the stored session");
      assert.equal(sourceB.resumeSessionId, "s-b", "B resumes its own session");

      const app = await loadApp();
      const planA = app.materialOpeningPlan(sourceA);
      const planB = app.materialOpeningPlan(sourceB);
      assert.equal(planA.command, "/study-resume s-a", "Estudar continues exactly where A stopped");
      assert.equal(planB.command, "/study-resume s-b");

      const resume = command(runtime.commands, "study-resume");
      await resume.handler("s-a", runtime.ctx);
      const firstA = runtime.rt.session?.harness.snapshot();
      assert.ok(firstA, "A's exercise resumed");
      assert.equal(firstA.target.targetId, `${SOURCE_A}-cap1-aplicar`);
      assert.equal(firstA.phase, "ClosedAttempt");
      assert.equal(firstA.hintLevel, "H1", "the hint in force came back with the exercise");
      assert.deepEqual(
        firstA.slots.map((slot) => slot.slot),
        ["closed_production"],
        "the filled slot came back with the exercise",
      );
      assert.match(runtime.notifications.at(-1) ?? "", /Exercício livro-a-cap1-aplicar retomado/u);

      // Study B: a different material, a different exercise.
      await resume.handler("s-b", runtime.ctx);
      const snapshotB = runtime.rt.session?.harness.snapshot();
      assert.ok(snapshotB, "B's exercise opened");
      assert.equal(snapshotB.target.targetId, `${SOURCE_B}-cap1-aplicar`);
      assert.equal(snapshotB.hintLevel, "none");
      assert.deepEqual(snapshotB.slots, [], "B keeps its own, still empty slots");

      // Back to A: the same exercise, untouched by the visit to B.
      await resume.handler("s-a", runtime.ctx);
      const backToA = runtime.rt.session?.harness.snapshot();
      assert.ok(backToA);
      assert.equal(backToA.target.targetId, firstA.target.targetId);
      assert.equal(backToA.phase, firstA.phase);
      assert.equal(backToA.hintLevel, firstA.hintLevel);
      assert.deepEqual(backToA.slots, firstA.slots);
      assert.deepEqual(
        backToA.attempts.map((attempt) => attempt.attemptId),
        ["tentativa-a"],
        "A's attempt is still the only one in A",
      );

      // The conversation pane is keyed by material: B's message never shows in A.
      let streams: Map<string, unknown> = new Map();
      streams = app.clearMaterialStream(streams, SOURCE_A);
      streams = app.applyMaterialRecord(streams, SOURCE_A, messageOf("MENSAGEM DO MATERIAL A"));
      streams = app.clearMaterialStream(streams, SOURCE_B);
      streams = app.applyMaterialRecord(streams, SOURCE_B, messageOf("MENSAGEM DO MATERIAL B"));
      assert.deepEqual(
        app.materialTranscript(streams, SOURCE_A).map((entry) => entry.text),
        ["MENSAGEM DO MATERIAL A"],
        "coming back to A keeps A's conversation and none of B's messages",
      );
      assert.deepEqual(
        app.materialTranscript(streams, SOURCE_B).map((entry) => entry.text),
        ["MENSAGEM DO MATERIAL B"],
      );
    } finally {
      runtime.close();
      fixture.cleanup();
    }
  });

  // --- 25.3 ----------------------------------------------------------------

  it("25.3 each material's history lists only its own attempts", () => {
    const fixture = makeFixture();
    try {
      writeHarnessState(fixture.paths, "ClosedAttempt", "visible", "s-a", `${SOURCE_A}-cap1-aplicar`);
      const historyA = historyOf(fixture, SOURCE_A);
      const historyB = historyOf(fixture, SOURCE_B);

      assert.deepEqual(
        historyA.sessions.map((session) => session.sessionId),
        ["s-a"],
      );
      assert.deepEqual(
        historyA.attempts.map((line) => line.attemptId),
        ["tentativa-a"],
        "A's history lists A's attempt only",
      );
      assert.equal(historyA.attempts[0]?.prompt, PROMPT_A);

      assert.deepEqual(
        historyB.sessions.map((session) => session.sessionId),
        ["s-b"],
      );
      assert.deepEqual(
        historyB.attempts.map((line) => line.attemptId),
        ["tentativa-b"],
        "B's history lists B's attempt only",
      );
      assert.equal(historyB.attempts[0]?.prompt, PROMPT_B);

      assert.ok(
        !historyA.attempts.some((line) => line.prompt === PROMPT_B || line.targetId.startsWith(SOURCE_B)),
        "no attempt of B reaches A's history",
      );
      assert.ok(
        !historyB.attempts.some((line) => line.prompt === PROMPT_A || line.targetId.startsWith(SOURCE_A)),
        "no attempt of A reaches B's history",
      );
    } finally {
      fixture.cleanup();
    }
  });

  // --- 25.4 ----------------------------------------------------------------

  it("25.4 one transversal pattern appears once and names both materials", async () => {
    const fixture = makeFixture();
    try {
      const view = viewOf(fixture, "progress") as ProgressView;
      const shared = view.patterns.filter((pattern) => pattern.skill === SHARED_SKILL);
      assert.equal(shared.length, 1, "the same transversal skill is one pattern, not one per material");
      const pattern = shared[0];
      assert.ok(pattern, "the shared-skill recurrence is a pattern");
      assert.equal(pattern.attempts, 2);
      assert.equal(pattern.sessions, 2);
      assert.equal(pattern.skillLabel, SHARED_SKILL_LABEL);
      assert.deepEqual(
        pattern.materials.map((material) => material.sourceId).sort(),
        [SOURCE_A, SOURCE_B],
        "the pattern names both materials",
      );
      assert.deepEqual(pattern.materials.map((material) => material.title).sort(), [TITLE_A, TITLE_B].sort());

      const dom = setup("#/progresso/padroes");
      const progresso = await loadProgresso();
      const body = dom.document.createElement("div");
      progresso.renderProgress(view, body, () => {});
      const section = nodesWithClass(body, "progress-patterns")[0];
      assert.ok(section, "Padrões que se repetem is painted");
      const rendered = nodesWithClass(section, "progress-pattern");
      assert.equal(rendered.length, 1, "the pattern appears once in the section");
      const text = section.textContent;
      assert.match(text, new RegExp(SHARED_SKILL_LABEL));
      assert.match(text, new RegExp(TITLE_A));
      assert.match(text, new RegExp(TITLE_B));
    } finally {
      fixture.cleanup();
    }
  });

  // --- 25.5 ----------------------------------------------------------------

  it("25.5 with A's source hidden A's history shows no reading prompt and no key", async () => {
    const fixture = makeFixture();
    try {
      writeHarnessState(fixture.paths, "ClosedAttempt", "hidden", "s-a", `${SOURCE_A}-cap1-aplicar`);
      const history = historyOf(fixture, SOURCE_A);
      assert.equal(history.closed, true, "the history knows the source is closed");
      assert.equal(
        history.attempts[0]?.prompt,
        "pergunta do capítulo 1",
        "the reading prompt becomes the chapter label",
      );

      const serialized = JSON.stringify(history);
      assert.equal(serialized.includes(PROMPT_A), false, "no reading prompt text leaves the view");
      assert.equal(serialized.includes(SENTINELA_RESPOSTA), false, "the item key never leaves the evidence store");
      assert.equal(serialized.includes("key_json"), false, "the key column is never selected");

      const dom = setup(`#/biblioteca/${SOURCE_A}`);
      const library = await loadLibrary();
      const body = dom.document.createElement("div");
      const shelf = viewOf(fixture, "materials") as MaterialsView;
      library.renderLibrary(shelf, body, () => {}, { materialId: SOURCE_A, history });
      const tab = allNodes(body).find(
        (node) => node.tag.toLowerCase() === "button" && node.textContent === "Histórico",
      );
      assert.ok(tab, "the material page keeps its Histórico tab");
      tab.dispatchEvent({ type: "click" });
      const text = body.textContent;
      assert.equal(text.includes(PROMPT_A), false, "the page never prints the hidden reading prompt");
      assert.equal(text.includes(SENTINELA_RESPOSTA), false, "and never the key");
      assert.match(text, /pergunta do capítulo 1/u);
    } finally {
      fixture.cleanup();
    }
  });
});
