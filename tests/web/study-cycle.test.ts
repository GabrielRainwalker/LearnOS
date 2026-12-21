/**
 * S-184 — the learner-facing study cycle in the web.
 *
 * During `ClosedAttempt`/`Vary` the item is pinned with A–E buttons; source-bearing
 * transcript entries are masked while the source is hidden and restored after;
 * the learner view keeps only the accepted turn's rendered instruction; assistant
 * markdown is safe; and `Gate` shows the S-145 end screen with the first review.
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
import { loadView, type StudyCurrentView } from "../../web/views.ts";

const SOURCE_ID = "livro";
const SOURCE_TITLE = "Biologia Geral";
const SESSION_ID = "s-184";
const ITEM_ID = "livro-cap2-aplicar-1";
const ITEM_PROMPT = "Qual pigmento capta a luz usada na fotossíntese?";
const ITEM_OPTIONS = ["clorofila", "glicose", "amido", "celulose", "lipídio"];
const NOW = new Date("2026-12-09T12:00:00.000Z");
const INSTRUCTION = "Responda ao item com a fonte fechada.";

interface FakeNode {
  tag: string;
  className: string;
  textContent: string;
  hidden: boolean;
  attrs: Record<string, string>;
  children: FakeNode[];
  listeners: Record<string, (() => void)[]>;
  append(...nodes: FakeNode[]): void;
  appendChild(node: FakeNode): void;
  replaceChildren(...nodes: FakeNode[]): void;
  setAttribute(name: string, value: string): void;
  addEventListener(type: string, listener: () => void): void;
  dispatch(type: string): void;
}

interface FakeDocument {
  createElement(tag: string): FakeNode;
  createTextNode(text: string): FakeNode;
}

function fakeNode(tag: string, textContent = ""): FakeNode {
  return {
    tag,
    className: "",
    textContent,
    hidden: false,
    attrs: {},
    children: [],
    listeners: {},
    append(...nodes: FakeNode[]): void {
      this.children.push(...nodes);
    },
    appendChild(node: FakeNode): void {
      this.children.push(node);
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
    createTextNode(text: string): FakeNode {
      return fakeNode("#text", text);
    },
  };
}

function allNodes(node: FakeNode): FakeNode[] {
  return [node, ...node.children.flatMap(allNodes)];
}

function textOf(node: FakeNode): string {
  return [node.textContent, ...node.children.map(textOf)].join(" ");
}

function buttons(root: FakeNode): FakeNode[] {
  return allNodes(root).filter((node) => node.tag === "button");
}

const APP_URL = new URL("../../web/public/app.js", import.meta.url).href;
const ESTUDAR_URL = new URL("../../web/public/areas/estudar.js", import.meta.url).href;
const MARKDOWN_URL = new URL("../../web/public/markdown.js", import.meta.url).href;

interface AppModule {
  reduce(state: Record<string, unknown>, event: Record<string, unknown>): Record<string, unknown>;
  initialState(): Record<string, unknown>;
  applyPiRecord(state: Record<string, unknown>, record: Record<string, unknown>): Record<string, unknown>;
  echoLearnerCommand(state: Record<string, unknown>, text: string): Record<string, unknown>;
  learnerTranscript(state: Record<string, unknown>): { visible: ViewMessage[]; technical: ViewMessage[] };
  transcriptText(message: ViewMessage, sourceVisibility: string): string;
  SOURCE_MASK: string;
}

interface ViewMessage {
  role: string;
  text: string;
  source?: boolean;
  plain?: boolean;
  details?: unknown;
}

interface EstudarModule {
  renderPinnedItem(
    view: StudyCurrentView,
    container: FakeNode,
    document: FakeDocument,
    onCommand: (command: string) => void,
  ): void;
  renderFim(
    view: StudyCurrentView["fim"],
    container: FakeNode,
    document: FakeDocument,
    onCommand: (command: string) => void,
  ): void;
}

interface MarkdownModule {
  renderMarkdown(container: FakeNode, text: string, document: FakeDocument): void;
}

let app: Promise<AppModule> | null = null;
let estudar: Promise<EstudarModule> | null = null;
let markdown: Promise<MarkdownModule> | null = null;

function loadApp(): Promise<AppModule> {
  app ??= import(APP_URL) as Promise<AppModule>;
  return app;
}

function loadEstudar(): Promise<EstudarModule> {
  estudar ??= import(ESTUDAR_URL) as Promise<EstudarModule>;
  return estudar;
}

function loadMarkdown(): Promise<MarkdownModule> {
  markdown ??= import(MARKDOWN_URL) as Promise<MarkdownModule>;
  return markdown;
}

function firstMessage(state: Record<string, unknown>): ViewMessage {
  const message = (state["messages"] as ViewMessage[])[0];
  assert.ok(message !== undefined, "the state has one message");
  return message;
}

function readingTarget(): Target {
  return {
    targetId: "livro-cap2-aplicar",
    statement: "Aplicar os conceitos do capítulo 2: Cloroplastos",
    domainId: "reading.generic",
    domainVersion: "1.0.0",
    retention: "fluente",
    requiredSlots: ["closed_production", "new_item_execution", "later_retrieval"],
    hiddenCues: [],
    publicParameters: { sourceId: SOURCE_ID, chapterOrd: 2, category: "aplicar", itemId: ITEM_ID },
    discipline: SOURCE_TITLE,
    sourceIds: [SOURCE_ID],
  };
}

function exercise(
  target: Target,
  phase: Phase,
  slots: SlotKind[],
  schedule: ExerciseState["schedule"] = null,
): ExerciseState {
  return {
    sessionId: SESSION_ID,
    target,
    phase,
    sourceVisibility: phase === "Input" ? "visible" : "hidden",
    hintLevel: "none",
    currentItem: { itemId: target.targetId, publicParameters: target.publicParameters, kind: "original" },
    attempts: [],
    slots: slots.map((slot) => ({
      targetId: target.targetId,
      slot,
      attemptId: `${SESSION_ID}-${slot}`,
      filledAt: "2026-12-09T11:00:00.000Z",
    })),
    violations: [],
    lastDiagnosis: null,
    schedule,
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
  catalog: CatalogSet;
  cleanup(): void;
}

function makeFixture(phase: Phase, slots: SlotKind[], schedule: ExerciseState["schedule"] = null): Fixture {
  const dataDir = mkdtempSync(join(tmpdir(), "learning-os-study-cycle-"));
  const paths = profilePaths(dataDir, "default");
  ensureProfile(paths);
  writeFileSync(join(dataDir, "active-profile"), "default\n", "utf8");

  const target = readingTarget();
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
      { ord: 2, title: "Cloroplastos", startPage: 11, endPage: 20, origin: "manual" },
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
        key: { kind: "multiple_choice", answer: "clorofila" },
        citations: [{ blockId: "p11-1", quote: "A clorofila capta a luz" }],
        origin: "ai",
      },
    ]);
  } finally {
    evidence.close();
  }

  const learner = new SqliteLearnerStore(paths.learnerDb);
  try {
    learner.save(exercise(target, phase, slots, schedule));
  } finally {
    learner.close();
  }

  writeFileSync(
    join(paths.dir, ".web-state.json"),
    JSON.stringify({
      phase,
      sourceVisibility: phase === "Input" ? "visible" : "hidden",
      sessionId: SESSION_ID,
      targetId: target.targetId,
      updatedAt: NOW.toISOString(),
    }),
    "utf8",
  );

  return {
    dataDir,
    paths,
    catalog: { targets: [target], courses: [] },
    cleanup(): void {
      rmSync(dataDir, { recursive: true, force: true });
    },
  };
}

function current(fixture: Fixture): StudyCurrentView {
  return loadView(fixture.paths, "study.current", { now: NOW, catalog: fixture.catalog }) as StudyCurrentView;
}

describe("S-184 — web study cycle", () => {
  it("the item and its options are pinned during ClosedAttempt", async () => {
    const fixture = makeFixture("ClosedAttempt", ["closed_production"]);
    try {
      const view = current(fixture);
      const estudarModule = await loadEstudar();
      const container = fakeNode("section");

      estudarModule.renderPinnedItem(view, container, fakeDocument(), () => {});

      assert.equal(container.hidden, false);
      const text = textOf(container);
      assert.match(text, new RegExp(ITEM_PROMPT.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")));
      for (const option of ITEM_OPTIONS) assert.ok(text.includes(option), `option '${option}' is pinned`);
      const optionButtons = buttons(container).filter((button) => /^[A-E]\) /.test(button.textContent));
      assert.equal(optionButtons.length, ITEM_OPTIONS.length, "each option is its own A–E button");

      // `Input` is not an attempt: nothing is pinned.
      const input = makeFixture("Input", [], null);
      try {
        const open = current(input);
        const closedContainer = fakeNode("section");
        estudarModule.renderPinnedItem(open, closedContainer, fakeDocument(), () => {});
        assert.equal(closedContainer.hidden, true, "the item waits for the source to close");
      } finally {
        input.cleanup();
      }
    } finally {
      fixture.cleanup();
    }
  });

  it("an option button sends its letter", async () => {
    const fixture = makeFixture("ClosedAttempt", ["closed_production"]);
    try {
      const estudarModule = await loadEstudar();
      const container = fakeNode("section");
      const commands: string[] = [];
      estudarModule.renderPinnedItem(current(fixture), container, fakeDocument(), (command) => commands.push(command));

      const optionButtons = buttons(container).filter((button) => /^[A-E]\) /.test(button.textContent));
      assert.equal(optionButtons.length, 5);
      for (const button of optionButtons) button.dispatch("click");

      assert.deepEqual(commands, ["A", "B", "C", "D", "E"]);
    } finally {
      fixture.cleanup();
    }
  });

  it("source tool results are masked while the source is hidden and restored after", async () => {
    const appModule = await loadApp();
    const sourceText = "[fonte livro · p. 2, §4 · extração high]\n4.1 INTRODUÇÃO\nA clorofila capta a luz.";
    let state = appModule.initialState();
    state = appModule.reduce(state, {
      type: "message_end",
      message: { role: "toolResult", toolName: "source_read", content: [{ type: "text", text: sourceText }] },
    });
    state = appModule.reduce(state, { type: "visibility", sourceVisibility: "visible" });

    const message = firstMessage(state);
    assert.equal(appModule.transcriptText(message, String(state["sourceVisibility"])), sourceText);

    state = appModule.reduce(state, { type: "visibility", sourceVisibility: "hidden" });
    const masked = appModule.transcriptText(firstMessage(state), "hidden");
    assert.equal(masked, appModule.SOURCE_MASK);
    assert.equal(masked, "trecho da fonte (fechado)");
    assert.equal(masked.includes("clorofila"), false, "no source text survives in the learner view");

    state = appModule.reduce(state, { type: "visibility", sourceVisibility: "visible" });
    assert.equal(
      appModule.transcriptText(firstMessage(state), "visible"),
      sourceText,
      "opening the source again restores the entry",
    );
  });

  it("accepted turns show only the rendered instruction; internals sit behind detalhes técnicos", async () => {
    const appModule = await loadApp();
    let state = appModule.initialState();
    state = appModule.reduce(state, {
      type: "message_end",
      message: { role: "user", content: [{ type: "text", text: "B" }] },
    });
    state = appModule.reduce(state, {
      type: "message_end",
      message: { role: "assistant", content: [{ type: "text", text: "O aprendiz deve responder agora." }] },
    });
    state = appModule.applyPiRecord(state, {
      type: "message_end",
      message: {
        role: "toolResult",
        toolName: "tutor_turn",
        content: [{ type: "text", text: `ACCEPTED (accepted). Rendered to learner: "${INSTRUCTION}". fase=Vary` }],
        details: { rendered: INSTRUCTION },
      },
    });
    state = appModule.reduce(state, {
      type: "message_end",
      message: {
        role: "custom",
        content: [{ type: "text", text: "<learning_os_state>phase: Vary</learning_os_state>" }],
      },
    });

    const transcript = appModule.learnerTranscript(state);
    assert.deepEqual(
      transcript.visible.map((message) => message.text),
      ["B", INSTRUCTION],
      "only the learner's own message and the accepted rendered instruction are visible",
    );
    const visibleText = transcript.visible.map((message) => message.text).join("\n");
    assert.equal(visibleText.includes("ACCEPTED"), false);
    assert.equal(visibleText.includes("<learning_os_state>"), false);
    assert.equal(visibleText.includes("O aprendiz"), false);

    assert.equal(transcript.technical.length, 3, "assistant, tool result and custom entries stay internal");
    assert.ok(transcript.technical.some((message) => message.role === "toolResult"));
  });

  it("assistant markdown renders without HTML", async () => {
    const markdownModule = await loadMarkdown();
    const doc = fakeDocument();
    const container = fakeNode("div");
    const malicious = "**Item novo** <img src=x onerror=alert(1)><script>alert(2)</script>";

    markdownModule.renderMarkdown(container, malicious, doc);

    const tags = allNodes(container).map((node) => node.tag);
    assert.equal(tags.includes("img"), false, "raw HTML never becomes an element");
    assert.equal(tags.includes("script"), false);
    const strong = allNodes(container).find((node) => node.tag === "strong");
    assert.equal(textOf(strong ?? fakeNode("span")).trim(), "Item novo", "markdown emphasis is rendered");
    assert.match(textOf(container), /<img src=x onerror=alert\(1\)>/, "the raw tag stays ordinary text");

    const fenced = fakeNode("div");
    markdownModule.renderMarkdown(fenced, "```\n<b>literal</b>\n```", doc);
    assert.equal(textOf(fenced).includes("<b>literal</b>"), true);
  });

  it("a rendered instruction with inner quotes is shown whole", async () => {
    const appModule = await loadApp();
    const instruction = 'Pergunta condutora: "o que é difusão…"';
    let state = appModule.initialState();
    state = appModule.applyPiRecord(state, {
      type: "message_end",
      message: {
        role: "toolResult",
        toolName: "tutor_turn",
        content: [{ type: "text", text: `ACCEPTED (accepted). Rendered to learner: "${instruction}". fase=Vary` }],
        details: { rendered: instruction },
      },
    });

    const transcript = appModule.learnerTranscript(state);
    assert.deepEqual(
      transcript.visible.map((message) => message.text),
      [instruction],
      "the structured field carries the whole instruction, quotes included",
    );
    assert.equal(transcript.visible[0]?.text.includes("Pergunta condutora:"), true);
    assert.equal(transcript.visible[0]?.text.includes("difusão…"), true);
  });

  it("a learner message appears once", async () => {
    const appModule = await loadApp();
    const text = "110 h";
    let state = appModule.initialState();
    state = appModule.echoLearnerCommand(state, text);
    state = appModule.reduce(state, {
      type: "message_start",
      message: { role: "user", content: [{ type: "text", text }] },
    });
    state = appModule.reduce(state, {
      type: "message_end",
      message: { role: "user", content: [{ type: "text", text }] },
    });

    const transcript = appModule.learnerTranscript(state);
    const learnerMessages = transcript.visible.filter((message) => message.role === "learner");
    assert.equal(learnerMessages.length, 1, "the S-181 echo and the transcript record are one entry");
    assert.equal(learnerMessages[0]?.text, text);
  });

  it("attempt and schedule notices are shown in pt-BR with local time", async () => {
    const appModule = await loadApp();
    const dueAt = "2026-12-10T21:10:51Z";
    const notice = "[attempt recorded under hint none; verifier: ok; slot filled: new_item_execution]";
    const schedule = `[retrieval scheduled for ${dueAt}]`;
    const text = `A\n\n${notice}\n\n${schedule}`;

    let state = appModule.initialState();
    state = appModule.applyPiRecord(state, {
      type: "message_end",
      message: {
        role: "user",
        content: [{ type: "text", text }],
        details: {
          learningOsNotices: {
            appended: `${notice}\n\n${schedule}`,
            attempt: { hintLevel: "none", verifierOk: true, failedFields: [], slot: "new_item_execution" },
            schedule: { dueAt },
          },
        },
      },
    });

    const transcript = appModule.learnerTranscript(state);
    const visibleText = transcript.visible.map((message) => message.text).join("\n");
    assert.match(visibleText, /resposta conferida: certa · sem ajuda · etapa preenchida: aplicar em um caso novo/);
    assert.equal(visibleText.includes("new_item_execution"), false, "no internal id reaches the learner");
    assert.equal(visibleText.includes("attempt recorded under hint"), false);

    const at = new Date(dueAt);
    const weekday = new Intl.DateTimeFormat("pt-BR", { weekday: "short" }).format(at).replace(/\.$/u, "");
    const date = new Intl.DateTimeFormat("pt-BR", { day: "2-digit", month: "2-digit" }).format(at);
    const time = new Intl.DateTimeFormat("pt-BR", { hour: "2-digit", minute: "2-digit", hour12: false }).format(at);
    assert.match(visibleText, new RegExp(`revisão marcada: ${weekday} ${date}, ${time}`), "the review uses local time");
    assert.equal(visibleText.includes(dueAt), false, "the raw ISO timestamp stays out of the learner view");

    const technicalText = transcript.technical.map((message) => message.text).join("\n");
    assert.match(technicalText, /attempt recorded under hint none/, "the original line stays behind detalhes técnicos");
    assert.match(technicalText, new RegExp(`retrieval scheduled for ${dueAt}`));
  });

  it("Gate shows the end screen with the first retrieval date", async () => {
    const fixture = makeFixture("Gate", ["closed_production", "new_item_execution"], {
      targetId: "livro-cap2-aplicar",
      question: ITEM_PROMPT,
      dueAt: "2026-12-10T12:00:00.000Z",
      retrievals: 0,
      archived: false,
    });
    try {
      const view = current(fixture);
      assert.equal(view.phase, "Gate");
      assert.ok(view.fim !== null, "the end screen exists at Gate");
      assert.equal(view.fim.visible, true, "the objective was reached");
      assert.equal(view.fim.nextReview, "2026-12-10T12:00:00.000Z");

      const estudarModule = await loadEstudar();
      const container = fakeNode("section");
      estudarModule.renderFim(view.fim, container, fakeDocument(), () => {});

      const text = textOf(container);
      assert.match(text, /Revisão marcada/);
      assert.match(text, /10\/12/, "the first retrieval date is on screen");
    } finally {
      fixture.cleanup();
    }
  });
});
