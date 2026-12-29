/**
 * S-144 — the Estudar area: the three-column study screen and its Capítulos,
 * Revisar and Investigar sub-tabs.
 *
 * The read-only builders open the profile's databases through `loadView`; the
 * renderers are plain ES modules driven by a tiny fake document, the same style
 * as `tests/web/biblioteca-area.test.ts`. The source column only ever points at
 * the existing `/api/source/<id>/page/<n>.png` route, and the pinned item only
 * carries what `study.current` already publishes: prompt and options, never a
 * key.
 */
import assert from "node:assert/strict";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, it } from "node:test";
import type { ExerciseState, Phase, SlotKind, Target } from "../../src/core/types.ts";
import type { CatalogSet } from "../../src/packs/catalog.ts";
import { SqliteEvidenceStore } from "../../src/state/evidence-store.ts";
import { SqliteLearnerStore } from "../../src/state/learner-store.ts";
import { ensureProfile, type ProfilePaths, profilePaths } from "../../src/state/profiles.ts";
import {
  type EstudarCapitulosView,
  type EstudarInvestigarView,
  loadView,
  type ReviewsView,
  type StudyCurrentView,
} from "../../web/views.ts";

/** Readable fakes; never random-looking (S-103/S-131 notes). */
const SENTINEL_ANSWER = "GABARITO-SENTINELA-1440";
const REFERENCE_SOLUTION = "SOLUCAO-DE-REFERENCIA-1440";
const SOURCE_ID = "livro";
const SOURCE_TITLE = "Biologia Geral";
const CHAPTER_TITLE = "Cloroplastos";
const ITEM_ID = "livro-cap2-aplicar-1";
const ITEM_PROMPT = "Qual pigmento capta a luz usada na fotossíntese?";
const ITEM_OPTIONS = ["clorofila", "glicose", "amido", "celulose", "lipídio"];
const NOW = new Date("2026-11-30T12:00:00.000Z");

interface FakeNode {
  tag: string;
  className: string;
  textContent: string;
  src: string;
  alt: string;
  hidden: boolean;
  type: string;
  value: string;
  checked: boolean;
  attrs: Record<string, string>;
  children: FakeNode[];
  listeners: Record<string, (() => void)[]>;
  append(...nodes: FakeNode[]): void;
  replaceChildren(...nodes: FakeNode[]): void;
  setAttribute(name: string, value: string): void;
  addEventListener(type: string, listener: () => void): void;
  remove(): void;
  dispatch(type: string): void;
}

interface FakeDocument {
  createElement(tag: string): FakeNode;
}

interface EstudarModule {
  sourcePages(view: StudyCurrentView): number[];
  renderStudyTabs(
    container: FakeNode,
    active: string,
    investigarUnlocked: boolean,
    document: FakeDocument,
    onSelect: (id: string) => void,
  ): void;
  renderCapitulos(
    view: EstudarCapitulosView,
    container: FakeNode,
    document: FakeDocument,
    onCommand: (command: string) => void,
  ): void;
  renderRevisar(
    view: ReviewsView,
    container: FakeNode,
    document: FakeDocument,
    onCommand: (command: string) => void,
  ): void;
  renderInvestigar(
    view: EstudarInvestigarView,
    container: FakeNode,
    document: FakeDocument,
    onCommand: (command: string) => void,
  ): void;
  renderPinnedItem(
    view: StudyCurrentView,
    container: FakeNode,
    document: FakeDocument,
    onCommand: (command: string) => void,
  ): void;
  renderSourceColumn(
    view: StudyCurrentView,
    container: FakeNode,
    document: FakeDocument,
    options?: { pageUrl?: (sourceId: string, page: number) => string },
  ): void;
}

interface Fixture {
  dataDir: string;
  paths: ProfilePaths;
  targets: Target[];
  catalog: CatalogSet;
  cleanup(): void;
}

const ESTUDAR_URL = new URL("../../web/public/areas/estudar.js", import.meta.url).href;

let cached: Promise<EstudarModule> | null = null;

function loadEstudar(): Promise<EstudarModule> {
  if (cached === null) cached = import(ESTUDAR_URL) as Promise<EstudarModule>;
  return cached;
}

function fakeNode(tag: string): FakeNode {
  return {
    tag,
    className: "",
    textContent: "",
    src: "",
    alt: "",
    hidden: false,
    type: "",
    value: "",
    checked: false,
    attrs: {},
    children: [],
    listeners: {},
    append(...nodes: FakeNode[]): void {
      this.children.push(...nodes);
    },
    replaceChildren(...nodes: FakeNode[]): void {
      this.children = nodes;
    },
    setAttribute(name: string, value: string): void {
      this.attrs[name] = value;
    },
    addEventListener(type: string, listener: () => void): void {
      const list = this.listeners[type] ?? [];
      list.push(listener);
      this.listeners[type] = list;
    },
    remove(): void {
      // The renderers rebuild containers instead of removing single nodes.
    },
    dispatch(type: string): void {
      for (const listener of this.listeners[type] ?? []) listener();
    },
  };
}

function fakeDocument(): FakeDocument {
  return {
    createElement(tag: string): FakeNode {
      return fakeNode(tag);
    },
  };
}

function allNodes(node: FakeNode): FakeNode[] {
  return [node, ...node.children.flatMap(allNodes)];
}

function textOf(node: FakeNode): string {
  return [node.textContent, ...node.children.map(textOf)].join(" ");
}

function buttons(root: FakeNode, label: string): FakeNode[] {
  return allNodes(root).filter((node) => node.tag === "button" && node.textContent === label);
}

function chapterTarget(ord: number, category: string): Target {
  return {
    targetId: `${SOURCE_ID}-cap${ord}-${category}`,
    statement: `Aplicar o capítulo ${ord}: ${category}`,
    domainId: "reading.generic",
    domainVersion: "1.0.0",
    retention: "fluente",
    requiredSlots: ["closed_production", "new_item_execution", "later_retrieval"],
    hiddenCues: [],
    publicParameters: {
      sourceId: SOURCE_ID,
      chapterOrd: ord,
      category,
      itemId: `${SOURCE_ID}-cap${ord}-${category}-1`,
    },
    discipline: SOURCE_TITLE,
    sourceIds: [SOURCE_ID],
  };
}

function exercise(
  sessionId: string,
  target: Target,
  options: { phase: Phase; slots?: SlotKind[]; schedule?: ExerciseState["schedule"] },
): ExerciseState {
  return {
    sessionId,
    target,
    phase: options.phase,
    sourceVisibility: "hidden",
    hintLevel: "none",
    currentItem: { itemId: target.targetId, publicParameters: target.publicParameters, kind: "original" },
    attempts: [],
    slots: (options.slots ?? []).map((slot) => ({
      targetId: target.targetId,
      slot,
      attemptId: `${sessionId}-${slot}`,
      filledAt: "2026-11-30T11:00:00.000Z",
    })),
    violations: [],
    lastDiagnosis: null,
    schedule: options.schedule ?? null,
    itemTainted: false,
    retrievalSessionId: null,
    rejectionStreak: 0,
    mode: "study",
    deadlineAt: null,
    submittedAt: null,
  };
}

function makeFixture(): Fixture {
  const dataDir = mkdtempSync(join(tmpdir(), "learning-os-estudar-"));
  const paths = profilePaths(dataDir, "default");
  ensureProfile(paths);
  writeFileSync(join(dataDir, "active-profile"), "default\n", "utf8");

  const targets = [chapterTarget(1, "reconhecer"), chapterTarget(2, "aplicar")];
  const met = targets[0];
  const reading = targets[1];
  assert.ok(met && reading);

  const evidence = new SqliteEvidenceStore(paths.evidenceDb);
  try {
    evidence.addSource({
      sourceId: SOURCE_ID,
      hash: "sha256:livro",
      role: "primary",
      authority: 1,
      lineage: "independent",
      title: SOURCE_TITLE,
      pages: 30,
    });
    evidence.addBlocks(SOURCE_ID, [
      {
        blockId: "p11-1",
        locator: "p. 11, §1",
        verbatim: "A clorofila capta a luz e a fotossíntese converte luz em energia química.",
        extractionConfidence: "high",
      },
    ]);
    evidence.setChapters(SOURCE_ID, [
      { ord: 1, title: "A fotossíntese", startPage: 1, endPage: 10, origin: "manual" },
      { ord: 2, title: CHAPTER_TITLE, startPage: 11, endPage: 20, origin: "manual" },
    ]);
    evidence.addReadingItems([
      {
        itemId: ITEM_ID,
        sourceId: SOURCE_ID,
        chapterOrd: 2,
        kind: "multiple_choice",
        category: "aplicar",
        prompt: ITEM_PROMPT,
        options: ITEM_OPTIONS,
        // The accepted form lives only in the key; it must never reach the web.
        key: { kind: "multiple_choice", answer: "clorofila", accepted: [SENTINEL_ANSWER] },
        citations: [{ blockId: "p11-1", quote: "A clorofila capta a luz" }],
        origin: "ai",
      },
    ]);
  } finally {
    evidence.close();
  }

  const learner = new SqliteLearnerStore(paths.learnerDb);
  try {
    learner.save(
      exercise("s-met", met, {
        phase: "Gate",
        slots: ["closed_production", "new_item_execution"],
      }),
    );
    learner.save(
      exercise("s-read", reading, {
        phase: "ClosedAttempt",
        slots: ["closed_production"],
        schedule: {
          targetId: reading.targetId,
          question: ITEM_PROMPT,
          dueAt: "2026-11-20T09:00:00.000Z",
          retrievals: 0,
          archived: false,
        },
      }),
    );
  } finally {
    learner.close();
  }

  return {
    dataDir,
    paths,
    targets,
    catalog: { targets, courses: [] },
    cleanup(): void {
      rmSync(dataDir, { recursive: true, force: true });
    },
  };
}

function writeHarnessState(
  paths: ProfilePaths,
  phase: Phase,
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

function studyCurrent(fixture: Fixture): StudyCurrentView {
  return loadView(fixture.paths, "study.current", { now: NOW, catalog: fixture.catalog }) as StudyCurrentView;
}

describe("S-144 — Estudar area", () => {
  it("clicking a chapter sends /study <fonte> --chapter n", async () => {
    const fixture = makeFixture();
    try {
      const view = loadView(fixture.paths, "estudar.capitulos", {
        now: NOW,
        catalog: fixture.catalog,
      }) as EstudarCapitulosView;
      const estudar = await loadEstudar();
      const body = fakeNode("div");
      const commands: string[] = [];

      estudar.renderCapitulos(view, body, fakeDocument(), (command) => commands.push(command));

      const chapterButtons = buttons(body, "Estudar");
      assert.equal(chapterButtons.length, 2, "each chapter offers one Estudar button");
      chapterButtons[1]?.dispatch("click");

      assert.deepEqual(commands, ["/study livro --chapter 2"]);
    } finally {
      fixture.cleanup();
    }
  });

  it("the source column is emptied when study.current says the source is hidden", async () => {
    const fixture = makeFixture();
    try {
      writeHarnessState(fixture.paths, "Input", "visible", "s-read", fixture.targets[1]?.targetId ?? null);
      const open = studyCurrent(fixture);
      assert.equal(open.sourceVisible, true);

      const estudar = await loadEstudar();
      const body = fakeNode("div");
      estudar.renderSourceColumn(open, body, fakeDocument());

      let images = allNodes(body).filter((node) => node.tag === "img");
      assert.equal(images.length, 8, "only the pages of the block marked current are drawn");
      assert.match(images[0]?.src ?? "", /\/api\/source\/livro\/page\/11\.png$/);
      assert.match(images[7]?.src ?? "", /\/api\/source\/livro\/page\/18\.png$/);
      assert.deepEqual(estudar.sourcePages(open), [11, 12, 13, 14, 15, 16, 17, 18]);

      writeHarnessState(fixture.paths, "ClosedAttempt", "hidden", "s-read", fixture.targets[1]?.targetId ?? null);
      const closed = studyCurrent(fixture);
      assert.equal(closed.sourceVisible, false);

      estudar.renderSourceColumn(closed, body, fakeDocument());
      images = allNodes(body).filter((node) => node.tag === "img");
      assert.equal(images.length, 0, "no page image survives while the source is hidden");
      assert.equal(estudar.sourcePages(closed).length, 0);

      const pages = allNodes(body).find((node) => node.className === "study-source-pages");
      assert.ok(pages !== undefined, "the page host is still present but empty");
      assert.equal(pages.children.length, 0);
      assert.match(textOf(body), /fonte fechada/i);
    } finally {
      fixture.cleanup();
    }
  });

  it("the pinned item shows the prompt and options but never a key", async () => {
    const fixture = makeFixture();
    try {
      writeHarnessState(fixture.paths, "ClosedAttempt", "hidden", "s-read", fixture.targets[1]?.targetId ?? null);
      const view = studyCurrent(fixture);
      assert.ok(view.item !== null && view.item !== undefined, "the item is pinned while the attempt is closed");

      const estudar = await loadEstudar();
      const body = fakeNode("div");
      estudar.renderPinnedItem(view, body, fakeDocument(), () => {});

      const text = textOf(body);
      assert.match(text, new RegExp(ITEM_PROMPT.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")));
      for (const option of ITEM_OPTIONS) {
        assert.ok(text.includes(option), `option '${option}' is shown`);
      }
      assert.equal(text.includes(SENTINEL_ANSWER), false, "the key never reaches the browser");
      assert.equal(JSON.stringify(view).includes(SENTINEL_ANSWER), false);
      assert.equal(JSON.stringify(view).includes('"key"'), false);
    } finally {
      fixture.cleanup();
    }
  });

  it("a contest button opens the justification dialog and sends /contest", async () => {
    const estudar = await loadEstudar();
    const body = fakeNode("div");
    const doc = fakeDocument();
    const sent: string[] = [];
    estudar.renderPinnedItem(
      { phase: "ClosedAttempt", item: { prompt: ITEM_PROMPT, options: ITEM_OPTIONS } } as unknown as StudyCurrentView,
      body,
      doc,
      (command: string) => sent.push(command),
    );

    const open = buttons(body, "contestar")[0];
    assert.ok(open, "the result card offers contestar");
    open.dispatch("click");

    const justification = allNodes(body).find((node) =>
      node.className.split(/\s+/).includes("study-contest-justification"),
    );
    assert.ok(justification, "the dialog asks for the justification");
    justification.value = "a resposta aceita também deveria valer";

    const diagnosis = allNodes(body).find((node) => node.className.split(/\s+/).includes("study-contest-diagnosis"));
    assert.ok(diagnosis, "the dialog offers contestar o diagnóstico");
    diagnosis.checked = true;

    const send = buttons(body, "Enviar contestação")[0];
    assert.ok(send, "the dialog offers Enviar contestação");
    send.dispatch("click");

    assert.deepEqual(sent, ["/contest a resposta aceita também deveria valer --diagnosis"]);
  });

  it("estudar.capitulos lists chapters with met counts", () => {
    const fixture = makeFixture();
    try {
      const view = loadView(fixture.paths, "estudar.capitulos", {
        now: NOW,
        catalog: fixture.catalog,
      }) as EstudarCapitulosView;

      assert.equal(view.area, "estudar.capitulos");
      assert.equal(view.sources.length, 1);
      const source = view.sources[0];
      assert.ok(source !== undefined);
      assert.equal(source.sourceId, SOURCE_ID);
      assert.equal(source.title, SOURCE_TITLE);
      assert.deepEqual(source.chapters, [
        { ord: 1, title: "A fotossíntese", startPage: 1, endPage: 10, targets: 1, met: 1 },
        { ord: 2, title: CHAPTER_TITLE, startPage: 11, endPage: 20, targets: 1, met: 0 },
      ]);
    } finally {
      fixture.cleanup();
    }
  });

  it("the Investigar tab shows the stage and four-state assessment without a reference solution", async () => {
    const fixture = makeFixture();
    try {
      const learner = new SqliteLearnerStore(fixture.paths.learnerDb);
      let investigationId = "";
      try {
        const investigation = learner.openInvestigation("Por que o céu é azul?", "2026-11-30T09:00:00.000Z");
        investigationId = investigation.investigationId;
        learner.recordInvestigationFirstSolution(
          investigationId,
          "A luz azul se espalha mais.",
          "2026-11-30T09:05:00.000Z",
        );
        learner.recordInvestigationCritique(
          investigationId,
          "Compare os comprimentos de onda.",
          "2026-11-30T09:10:00.000Z",
        );
        learner.recordInvestigationRevision(
          investigationId,
          "O azul tem onda curta e espalha mais.",
          "2026-11-30T09:15:00.000Z",
        );
        // The evaluation prose may quote the reference solution; the view only
        // publishes the outcome, never the tutor's text.
        learner.recordInvestigationEvaluation(
          investigationId,
          "sustentada",
          `A explicação se sustenta; compare com ${REFERENCE_SOLUTION}.`,
          "2026-11-30T09:20:00.000Z",
        );
      } finally {
        learner.close();
      }

      writeHarnessState(fixture.paths, "ClosedAttempt", "visible", null, null);
      const view = loadView(fixture.paths, "estudar.investigar", { now: NOW }) as EstudarInvestigarView;

      assert.equal(view.area, "estudar.investigar");
      assert.equal(view.unlocked, true);
      assert.ok(view.active !== null);
      assert.equal(view.active.investigationId, investigationId);
      assert.equal(view.active.question, "Por que o céu é azul?");
      assert.equal(view.active.stage, "evaluation");
      assert.equal(view.active.assessment, "sustentada");
      assert.deepEqual(view.outcomes, ["sustentada", "promissora", "refutada", "inconclusiva"]);

      const estudar = await loadEstudar();
      const body = fakeNode("div");
      const tabs = fakeNode("div");
      estudar.renderStudyTabs(tabs, "investigar", view.unlocked, fakeDocument(), () => {});
      estudar.renderInvestigar(view, body, fakeDocument(), () => {});

      assert.equal(buttons(tabs, "Investigar").length, 1, "the unlocked area shows the Investigar tab");
      const text = textOf(body);
      assert.match(text, /Por que o céu é azul\?/);
      assert.match(text, /avaliação/i);
      assert.match(text, /sustentada/);
      for (const outcome of view.outcomes) {
        assert.ok(text.includes(outcome), `the four-state assessment names '${outcome}'`);
      }
      assert.equal(text.includes(REFERENCE_SOLUTION), false, "the reference solution never reaches the tab");
      const payload = JSON.stringify(view);
      assert.equal(payload.includes(REFERENCE_SOLUTION), false);
      assert.equal(payload.includes('"entries"'), false, "the view carries no free-text entries");
      assert.equal(payload.includes('"prediction"'), false);
      assert.equal(payload.includes('"expectedSolution"'), false);

      writeHarnessState(fixture.paths, "ClosedAttempt", "hidden", "s-read", fixture.targets[1]?.targetId ?? null);
      const locked = loadView(fixture.paths, "estudar.investigar", { now: NOW }) as EstudarInvestigarView;
      assert.equal(locked.unlocked, false);
      const lockedTabs = fakeNode("div");
      estudar.renderStudyTabs(lockedTabs, "capitulos", locked.unlocked, fakeDocument(), () => {});
      assert.equal(buttons(lockedTabs, "Investigar").length, 0, "a pending closed attempt hides the tab");
    } finally {
      fixture.cleanup();
    }
  });

  it("Revisar sends /retrieve for a due item", async () => {
    const fixture = makeFixture();
    try {
      const view = loadView(fixture.paths, "estudar.revisar", {
        now: NOW,
        catalog: fixture.catalog,
        timeZone: "UTC",
      }) as ReviewsView;

      assert.equal(view.area, "reviews", "Revisar reuses the reviews view data");
      assert.equal(view.due.length, 1);
      assert.equal(view.due[0]?.targetId, fixture.targets[1]?.targetId);

      const estudar = await loadEstudar();
      const body = fakeNode("div");
      const commands: string[] = [];
      estudar.renderRevisar(view, body, fakeDocument(), (command) => commands.push(command));

      const retrieve = buttons(body, "recuperar");
      assert.equal(retrieve.length, 1, "the due item offers one recuperar action");
      retrieve[0]?.dispatch("click");

      assert.deepEqual(commands, ["/retrieve"]);
    } finally {
      fixture.cleanup();
    }
  });
});
