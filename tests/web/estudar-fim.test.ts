/**
 * S-145 — the end-of-activity screen in Estudar.
 *
 * The view builder opens the profile's two databases read-only and reports the
 * same summary the runtime builds: chapter and category, the score with the
 * source closed, the slots this session filled, the scheduled review, the errors
 * with their cited page and the next target. The renderer draws the four
 * actions of `docs/design/v3.2/Estudo-Fim.dc.html` and never receives a key.
 */
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, it } from "node:test";

import type { Attempt, ExerciseState, SlotKind, Target } from "../../src/core/types.ts";
import { SqliteEvidenceStore } from "../../src/state/evidence-store.ts";
import { SqliteLearnerStore } from "../../src/state/learner-store.ts";
import { ensureProfile, type ProfilePaths, profilePaths } from "../../src/state/profiles.ts";
import { type EstudarFimView, estudarFim } from "../../web/views/estudar.ts";
import { openReadOnlyDatabases } from "../../web/views/index.ts";

/** Readable fakes; never random-looking (S-103/S-131 notes). */
const SENTINEL_ANSWER = "GABARITO-SENTINELA-1450";
const SOURCE_ID = "livro";
const SOURCE_TITLE = "Biologia Geral";
const CHAPTER_TITLE = "Cloroplastos";
const TARGET_ID = "livro-cap2-aplicar";
const NEXT_TARGET_ID = "livro-cap2-relacionar";
const SESSION_ID = "s-fim";
const PREVIOUS_SESSION_ID = "s-anterior";
const REVIEW_AT = "2026-12-02T19:00:00.000Z";
const NOW = new Date("2026-12-02T12:00:00.000Z");

interface FakeNode {
  tag: string;
  className: string;
  textContent: string;
  src: string;
  alt: string;
  hidden: boolean;
  type: string;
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
  renderFim(
    view: EstudarFimView,
    container: FakeNode,
    document: FakeDocument,
    onCommand: (command: string) => void,
  ): void;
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
      // The renderer rebuilds the container instead of removing nodes.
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

function buttons(root: FakeNode, label: RegExp): FakeNode[] {
  return allNodes(root).filter((node) => node.tag === "button" && label.test(node.textContent));
}

function readingTarget(ord: number, category: string): Target {
  return {
    targetId: `${SOURCE_ID}-cap${ord}-${category}`,
    statement: `${category === "aplicar" ? "Aplicar" : "Relacionar"} os conceitos do capítulo ${ord}: ${CHAPTER_TITLE}`,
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

function attempt(target: Target, itemId: string, ok: boolean, at: string): Attempt {
  return {
    attemptId: `${SESSION_ID}-${itemId}`,
    targetId: target.targetId,
    sessionId: SESSION_ID,
    phase: "ClosedAttempt",
    itemId,
    production: ok ? "clorofila" : "glicose",
    values: { answer: ok ? "clorofila" : "glicose" },
    sourceVisibility: "hidden",
    hintLevel: "none",
    verification: { ok, fields: [], failedFields: ok ? [] : ["answer"] },
    createdAt: at,
  };
}

function slot(target: Target, sessionId: string, slotKind: SlotKind): ExerciseState["slots"][number] {
  return {
    targetId: target.targetId,
    slot: slotKind,
    attemptId: `${sessionId}-${slotKind}`,
    filledAt: "2026-12-02T18:00:00.000Z",
  };
}

function exercise(
  sessionId: string,
  target: Target,
  options: { attempts?: Attempt[]; slots?: ExerciseState["slots"]; schedule?: ExerciseState["schedule"] } = {},
): ExerciseState {
  return {
    sessionId,
    target,
    phase: "ClosedAttempt",
    sourceVisibility: "hidden",
    hintLevel: "none",
    currentItem: {
      itemId: String(target.publicParameters["itemId"]),
      publicParameters: target.publicParameters,
      kind: "original",
    },
    attempts: options.attempts ?? [],
    slots: options.slots ?? [],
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

interface Fixture {
  dataDir: string;
  paths: ProfilePaths;
  targets: Target[];
  cleanup(): void;
}

function makeFixture(): Fixture {
  const dataDir = mkdtempSync(join(tmpdir(), "learning-os-estudar-fim-"));
  const paths = profilePaths(dataDir, "default");
  ensureProfile(paths);
  const targets = [readingTarget(2, "aplicar"), readingTarget(2, "relacionar")];
  const aplicar = targets[0];
  const relacionar = targets[1];
  assert.ok(aplicar && relacionar);

  const evidence = new SqliteEvidenceStore(paths.evidenceDb);
  try {
    evidence.addSource({
      sourceId: SOURCE_ID,
      hash: "sha256:livro",
      role: "primary",
      authority: 1,
      lineage: "independent",
      title: SOURCE_TITLE,
      pages: 80,
    });
    evidence.addBlocks(SOURCE_ID, [
      { blockId: "p60", locator: "p. 60", verbatim: "O cloroplasto contém clorofila.", extractionConfidence: "high" },
      { blockId: "p61", locator: "p. 61, §1", verbatim: "A clorofila capta a luz.", extractionConfidence: "high" },
      { blockId: "p62", locator: "p. 62", verbatim: "A fotossíntese converte a luz.", extractionConfidence: "high" },
      { blockId: "p63", locator: "p. 63", verbatim: "A planta libera oxigênio.", extractionConfidence: "high" },
    ]);
    evidence.setChapters(SOURCE_ID, [
      { ord: 1, title: "A célula", startPage: 1, endPage: 10, origin: "manual" },
      { ord: 2, title: CHAPTER_TITLE, startPage: 60, endPage: 70, origin: "manual" },
    ]);
    const itemIds = ["item-1", "item-2", "item-3", "item-4"];
    const citationBlocks = ["p60", "p62", "p61", "p63"];
    evidence.addReadingItems(
      itemIds.map((itemId, index) => ({
        itemId,
        sourceId: SOURCE_ID,
        chapterOrd: 2,
        kind: "multiple_choice" as const,
        category: "aplicar" as const,
        prompt: `Pergunta ${index + 1}`,
        options: ["clorofila", "glicose"],
        key: { kind: "multiple_choice", answer: "clorofila", accepted: [SENTINEL_ANSWER] },
        citations: [{ blockId: citationBlocks[index] ?? "p60", quote: "A clorofila capta a luz" }],
        origin: "ai",
      })),
    );
  } finally {
    evidence.close();
  }

  const attempts = [
    attempt(aplicar, "item-1", true, "2026-12-02T18:01:00.000Z"),
    attempt(aplicar, "item-2", true, "2026-12-02T18:02:00.000Z"),
    attempt(aplicar, "item-3", false, "2026-12-02T18:03:00.000Z"),
    attempt(aplicar, "item-4", true, "2026-12-02T18:04:00.000Z"),
  ];
  const learner = new SqliteLearnerStore(paths.learnerDb);
  try {
    learner.save(
      exercise(PREVIOUS_SESSION_ID, aplicar, {
        slots: [slot(aplicar, PREVIOUS_SESSION_ID, "later_retrieval")],
      }),
    );
    learner.save(
      exercise(SESSION_ID, aplicar, {
        attempts,
        slots: [slot(aplicar, SESSION_ID, "closed_production"), slot(aplicar, SESSION_ID, "new_item_execution")],
        schedule: {
          targetId: aplicar.targetId,
          question: "Qual pigmento capta a luz?",
          dueAt: REVIEW_AT,
          retrievals: 0,
          archived: false,
        },
      }),
    );
    learner.save(exercise("s-open", relacionar));
  } finally {
    learner.close();
  }

  return {
    dataDir,
    paths,
    targets,
    cleanup(): void {
      rmSync(dataDir, { recursive: true, force: true });
    },
  };
}

function harness(sessionId: string, targetId: string) {
  return {
    phase: "Gate",
    sourceVisibility: "hidden" as const,
    sessionId,
    targetId,
    updatedAt: NOW.toISOString(),
  };
}

describe("S-145 — Estudar end of activity", () => {
  it("the end screen appears when the objective is met and offers the four actions", async () => {
    const fixture = makeFixture();
    try {
      const databases = openReadOnlyDatabases(fixture.paths);
      let view: EstudarFimView;
      let openView: EstudarFimView;
      try {
        view = estudarFim(databases.evidence, databases.learner, fixture.targets, harness(SESSION_ID, TARGET_ID));
        openView = estudarFim(
          databases.evidence,
          databases.learner,
          fixture.targets,
          harness("s-open", NEXT_TARGET_ID),
        );
      } finally {
        databases.close();
      }

      assert.equal(view.area, "estudar.fim");
      assert.equal(view.visible, true);
      assert.equal(view.targetId, TARGET_ID);
      assert.deepEqual(view.chapter, { ord: 2, title: CHAPTER_TITLE });
      assert.equal(view.category, "aplicar");
      assert.equal(view.correctClosed, 3);
      assert.equal(view.attemptsClosed, 4);
      assert.deepEqual(view.slotsFilledNow, ["closed_production", "new_item_execution"]);
      assert.equal(view.nextReview, REVIEW_AT);
      assert.deepEqual(view.errors, [{ itemId: "item-3", page: 61 }]);
      assert.equal(view.next?.targetId, NEXT_TARGET_ID);
      assert.equal(view.actions.length, 4);
      assert.equal(JSON.stringify(view).includes(SENTINEL_ANSWER), false, "the key never reaches the view");

      assert.equal(openView.visible, false, "an unmet objective does not show the end screen");

      const estudar = await loadEstudar();
      const body = fakeNode("div");
      const commands: string[] = [];
      estudar.renderFim(view, body, fakeDocument(), (command) => commands.push(command));

      const text = textOf(body);
      assert.match(text, /Capítulo 2/);
      assert.match(text, new RegExp(CHAPTER_TITLE));
      assert.match(text, /3 de 4 certas com a fonte fechada/);
      assert.match(text, /responder sem o livro/);
      assert.match(text, /aplicar em um caso novo/);
      assert.match(text, /p\. 61/);
      assert.equal(text.includes(SENTINEL_ANSWER), false);

      const review = buttons(body, /^Rever a pergunta 3$/);
      const next = buttons(body, /^Próxima/);
      const note = buttons(body, /^Anotar no caderno$/);
      const home = buttons(body, /^Voltar ao início$/);
      assert.equal(review.length, 1, "the failed question has its review action");
      assert.equal(next.length, 1, "the next target has its action");
      assert.equal(note.length, 1, "the notebook action is present");
      assert.equal(home.length, 1, "the home action is present");

      review[0]?.dispatch("click");
      next[0]?.dispatch("click");
      note[0]?.dispatch("click");
      home[0]?.dispatch("click");
      assert.deepEqual(commands, [`/study ${TARGET_ID}`, `/study ${NEXT_TARGET_ID}`, "/note", "/hoje"]);
    } finally {
      fixture.cleanup();
    }
  });
});
