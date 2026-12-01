/**
 * S-159 — Português: interpretation of real texts, critical reading and the
 * weekly writing.
 *
 * The view is a read-only payload built from a real profile: numbered
 * paragraphs from the evidence store, the four interpretation questions plus
 * the critical-reading one (prompt and options only, never the key), and the
 * rubric the weekly writing uses. The page module is a plain ES module, so the
 * test drives it with a tiny fake document, like the other area tests.
 */
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { describe, it } from "node:test";

import type { Rubric } from "../../src/core/rubric.ts";
import type { Target } from "../../src/core/types.ts";
import type { CatalogSet } from "../../src/packs/catalog.ts";
import { LANGUAGE_PT_ID, LANGUAGE_PT_VERSION } from "../../src/packs/language-pt/index.ts";
import { type ReadingItemInput, SqliteEvidenceStore } from "../../src/state/evidence-store.ts";
import { ensureProfile, profilePaths } from "../../src/state/profiles.ts";
import {
  type IdiomasPortuguesView,
  idiomasPortugues,
  PORTUGUES_AREA,
  PortuguesUnavailableError,
} from "../../web/views/idiomas.ts";
import type { HarnessState } from "../../web/views.ts";

interface FakeNode {
  tag: string;
  className: string;
  textContent: string;
  value: string;
  type: string;
  hidden: boolean;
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

interface PortuguesModule {
  PORTUGUES_SPEC: string;
  renderPortugues(
    view: IdiomasPortuguesView,
    body: FakeNode,
    handlers?: { onCommand?: (command: string) => void; onSwitch?: (sourceId: string) => void },
    documentRef?: FakeDocument,
  ): FakeNode;
}

const PORTUGUES_URL = new URL("../../web/public/areas/idiomas.js", import.meta.url).href;

const CITY_SOURCE = "opiniao-cidade";
const SCHOOL_SOURCE = "opiniao-escola";
const CITY_TEXT = [
  "O ruído da cidade cresceu junto com o comércio do centro.",
  "Os moradores pedem limites e horários, mas não foram ouvidos pela prefeitura.",
];
const SCHOOL_TEXT = [
  "A escola pública perdeu alunos para a rede privada.",
  "O texto defende investimento na rede pública.",
];
const CITY_ITEMS = ["cidade-problema", "cidade-quem", "cidade-causa", "cidade-efeito"];
const CITY_CRITICAL = "cidade-critica";
const SCHOOL_ITEMS = ["escola-problema", "escola-quem", "escola-causa", "escola-efeito"];
const SCHOOL_CRITICAL = "escola-critica";
const CRITICAL_ANSWER = "A tese é limitar o ruído; o argumento mais fraco omite os dados de comércio.";

const EDITAL_RUBRIC: Rubric = {
  rubricId: "edital-redacao-enade",
  official: true,
  criteria: [
    {
      id: "tese",
      title: "Tese",
      levels: [
        { score: 0, descriptor: "Sem tese." },
        { score: 2, descriptor: "Tese explícita." },
      ],
    },
    {
      id: "repertorio",
      title: "Repertório",
      levels: [
        { score: 0, descriptor: "Sem repertório." },
        { score: 2, descriptor: "Repertório pertinente." },
      ],
    },
  ],
};

function fakeNode(tag: string): FakeNode {
  return {
    tag,
    className: "",
    textContent: "",
    value: "",
    type: "",
    hidden: false,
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
    remove(): void {},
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
  if (node.hidden) return "";
  return [node.textContent, ...node.children.map(textOf)].join(" ");
}

function buttonByText(root: FakeNode, label: string): FakeNode {
  const found = allNodes(root).find((node) => node.tag === "button" && node.textContent === label);
  assert.ok(found !== undefined, `missing button '${label}'`);
  return found;
}

function readingItem(
  itemId: string,
  sourceId: string,
  prompt: string,
  options: string[] | undefined,
  answer: string,
): ReadingItemInput {
  const base = {
    itemId,
    sourceId,
    chapterOrd: 1,
    category: "reconhecer" as const,
    prompt,
    citations: [{ blockId: "b-1", quote: "O ruído da cidade cresceu." }],
    origin: "ai",
  };
  return options === undefined
    ? { ...base, kind: "short" as const, key: { kind: "short" as const, answer } }
    : {
        ...base,
        kind: "multiple_choice" as const,
        options: [...options],
        key: { kind: "multiple_choice" as const, answer },
      };
}

function seedText(
  evidence: SqliteEvidenceStore,
  sourceId: string,
  title: string,
  paragraphs: readonly string[],
  items: readonly string[],
  criticalId: string,
): void {
  evidence.addSource({
    sourceId,
    hash: `sha256:${sourceId}`,
    role: "primary",
    authority: 1,
    lineage: "independent",
    title,
  });
  evidence.addBlocks(
    sourceId,
    paragraphs.map((verbatim, index) => ({
      blockId: `b-${index + 1}`,
      locator: `§${index + 1}`,
      verbatim,
      extractionConfidence: "high" as const,
    })),
  );
  evidence.addReadingItems([
    readingItem(items[0] ?? "", sourceId, "Qual é o problema descrito?", undefined, "o ruído da cidade"),
    readingItem(
      items[1] ?? "",
      sourceId,
      "Quem pede limites?",
      ["A prefeitura", "Os moradores", "O comércio"],
      "Os moradores",
    ),
    readingItem(items[2] ?? "", sourceId, "O texto atribui o aumento ao comércio.", ["Certo", "Errado"], "Certo"),
    readingItem(items[3] ?? "", sourceId, "Que efeito o texto espera?", undefined, "reduzir o ruído"),
    readingItem(
      criticalId,
      sourceId,
      "Qual é a tese do texto e qual argumento é mais fraco?",
      [CRITICAL_ANSWER, "O texto não tem tese.", "A tese é ampliar o comércio."],
      CRITICAL_ANSWER,
    ),
  ]);
}

function ptTarget(targetId: string, sourceId: string, itemIds: readonly string[], criticalItemId: string): Target {
  return {
    targetId,
    statement: "Responder, com o texto fechado, às perguntas de interpretação e à de leitura crítica.",
    domainId: LANGUAGE_PT_ID,
    domainVersion: LANGUAGE_PT_VERSION,
    retention: "consultar",
    requiredSlots: ["closed_production"],
    hiddenCues: [],
    publicParameters: {
      kind: "interpretation",
      sourceId,
      chapterOrd: 1,
      category: "reconhecer",
      itemIds: [...itemIds],
      criticalItemId,
    },
  };
}

const CATALOG: CatalogSet = {
  targets: [
    ptTarget(`pt-${CITY_SOURCE}`, CITY_SOURCE, CITY_ITEMS, CITY_CRITICAL),
    ptTarget(`pt-${SCHOOL_SOURCE}`, SCHOOL_SOURCE, SCHOOL_ITEMS, SCHOOL_CRITICAL),
  ],
  courses: [],
};

function harnessState(phase = "Target", sessionId: string | null = "s159"): HarnessState {
  return {
    phase,
    sourceVisibility: phase === "Target" || phase === "Input" ? "visible" : "hidden",
    sessionId,
    targetId: `pt-${CITY_SOURCE}`,
    updatedAt: new Date().toISOString(),
  };
}

/** A confirmed edital essay rule, written exactly as S-152 stores it. */
function confirmEssayRule(db: DatabaseSync): void {
  db.prepare(
    `INSERT INTO exam_rules (profile_id, rule_key, value_json, origin_kind, origin_ref, status, proposed_at, confirmed_at)
     VALUES ('enade-ecomp-2026', 'kinds', ?, 'edital', 'edital, item 9.2', 'confirmed', ?, ?)`,
  ).run(JSON.stringify(["multiple_choice", "discursive"]), new Date().toISOString(), new Date().toISOString());
}

async function loadModule(): Promise<PortuguesModule> {
  return (await import(PORTUGUES_URL)) as PortuguesModule;
}

describe("S-159 — Português", () => {
  it("Fechar o texto e responder hides the text and shows the first question", async () => {
    await withEvidenceAsync(async (evidence) => {
      const view = idiomasPortugues(null, evidence, CATALOG, harnessState(), CITY_SOURCE);
      assert.equal(view.area, PORTUGUES_AREA);
      assert.equal(view.closed, false, "the learner is still reading");
      assert.equal(view.text.sourceId, CITY_SOURCE);
      assert.equal(view.text.title, "A cidade e o ruído");
      assert.deepEqual(
        view.text.paragraphs?.map((paragraph) => paragraph.text),
        [...CITY_TEXT],
      );
      assert.equal(view.text.paragraphCount, 2);
      assert.equal(view.questions.length, 5, "four interpretation questions and one critical");
      assert.deepEqual(
        view.questions.map((question) => question.role),
        ["interpretation", "interpretation", "interpretation", "interpretation", "critical"],
      );
      assert.equal(view.questions[0]?.prompt, "Qual é o problema descrito?");
      assert.match(view.questions[4]?.prompt ?? "", /tese/);
      assert.deepEqual(view.questions[4]?.options, [
        CRITICAL_ANSWER,
        "O texto não tem tese.",
        "A tese é ampliar o comércio.",
      ]);

      const payload = JSON.stringify(view);
      assert.equal(payload.includes("CRITICAL_ANSWER"), false);
      assert.equal(payload.includes("key_json"), false, "no key field reaches the page");
      assert.equal(payload.includes("o ruído da cidade"), false, "the stored short answer is not in the payload");

      const module = await loadModule();
      assert.equal(module.PORTUGUES_SPEC, "S-159");
      const document = fakeDocument();
      const body = fakeNode("div");
      const commands: string[] = [];
      module.renderPortugues(view, body, { onCommand: (command) => commands.push(command) }, document);

      assert.ok(textOf(body).includes(CITY_TEXT[0] ?? ""), "the text is shown while it is open");
      buttonByText(body, "Fechar o texto e responder").dispatch("click");

      assert.equal(textOf(body).includes(CITY_TEXT[0] ?? ""), false, "the text is hidden while answering");
      assert.ok(textOf(body).includes("Qual é o problema descrito?"), "the first question is shown");
      assert.equal(textOf(body).includes(CRITICAL_ANSWER), false, "a key never appears on the page");
      assert.equal(textOf(body).includes("Qual é a tese do texto"), false, "one question at a time");
      buttonByText(body, "Próxima pergunta").dispatch("click");
      assert.ok(textOf(body).includes("Quem pede limites?"), "the next question follows");
      assert.equal(commands.length, 0, "closing the text sends no command on its own");

      // The harness closes the text itself: the payload carries no paragraph.
      const answering = idiomasPortugues(null, evidence, CATALOG, harnessState("ClosedAttempt"), CITY_SOURCE);
      assert.equal(answering.closed, true);
      assert.equal(answering.text.paragraphs, null, "a closed source never reaches the page");
      const closedBody = fakeNode("div");
      module.renderPortugues(answering, closedBody, {}, document);
      assert.ok(textOf(closedBody).includes("Qual é o problema descrito?"));
      assert.equal(textOf(closedBody).includes(CITY_TEXT[0] ?? ""), false);
    });
  });

  it("Trocar por outro texto picks another approved text", async () => {
    await withEvidenceAsync(async (evidence) => {
      const view = idiomasPortugues(null, evidence, CATALOG, harnessState(), CITY_SOURCE);
      assert.deepEqual(view.others, [{ sourceId: SCHOOL_SOURCE, title: "A escola pública" }]);

      const module = await loadModule();
      const document = fakeDocument();
      const body = fakeNode("div");
      const switched: string[] = [];
      module.renderPortugues(view, body, { onSwitch: (sourceId) => switched.push(sourceId) }, document);
      buttonByText(body, "Trocar por outro texto").dispatch("click");
      assert.deepEqual(switched, [SCHOOL_SOURCE], "the page asks for another approved text, never an invented one");

      const other = idiomasPortugues(null, evidence, CATALOG, harnessState(), SCHOOL_SOURCE);
      assert.equal(other.text.sourceId, SCHOOL_SOURCE);
      assert.equal(other.text.title, "A escola pública");
      assert.deepEqual(
        other.text.paragraphs?.map((paragraph) => paragraph.text),
        [...SCHOOL_TEXT],
      );
      assert.notDeepEqual(other.text.paragraphs, view.text.paragraphs, "another text, another reading");
      assert.deepEqual(other.others, [{ sourceId: CITY_SOURCE, title: "A cidade e o ruído" }]);

      // Without an approved text there is nothing to swap to.
      assert.throws(
        () => idiomasPortugues(null, evidence, { targets: [], courses: [] }, harnessState(), CITY_SOURCE),
        PortuguesUnavailableError,
      );
    });
  });

  it("the weekly writing is formative and follows a confirmed edital rule", async () => {
    await withEvidenceAsync(async (evidence) => {
      const view = idiomasPortugues(null, evidence, CATALOG, harnessState(), CITY_SOURCE);
      assert.equal(view.writing.rubricId, "writing-opinion");
      assert.equal(view.writing.source, "pack", "no concurso rule: the pack's rubric");
      assert.equal(view.writing.label, "formativa");
      assert.equal(view.writing.maxLines, 30);
      assert.match(view.writing.note, /formativa, não oficial/);

      confirmEssayRule(evidence);
      const withRule = idiomasPortugues(null, evidence, CATALOG, harnessState(), CITY_SOURCE);
      assert.equal(withRule.writing.rubricId, "edital-redacao-enade");
      assert.equal(withRule.writing.source, "edital", "a confirmed rule uses the edital's rubric");
      assert.equal(withRule.writing.label, "formativa", "the weekly grade is still never official");
      assert.deepEqual(
        withRule.writing.criteria.map((criterion) => criterion.id),
        ["tese", "repertorio"],
      );
    });
  });
});

/**
 * Seeds one profile and hands the view a raw handle the way `loadView` does
 * (read-only in production). The test keeps it writable only to store the
 * confirmed edital rule between the two view builds.
 */
async function withEvidenceAsync(run: (evidence: DatabaseSync) => Promise<void>): Promise<void> {
  const dataDir = mkdtempSync(join(tmpdir(), "learning-os-s159-"));
  try {
    const paths = profilePaths(dataDir, "default");
    ensureProfile(paths);
    const store = new SqliteEvidenceStore(paths.evidenceDb);
    try {
      seedText(store, CITY_SOURCE, "A cidade e o ruído", CITY_TEXT, CITY_ITEMS, CITY_CRITICAL);
      seedText(store, SCHOOL_SOURCE, "A escola pública", SCHOOL_TEXT, SCHOOL_ITEMS, SCHOOL_CRITICAL);
      store.addRubric(EDITAL_RUBRIC);
    } finally {
      store.close();
    }
    const evidence = new DatabaseSync(paths.evidenceDb);
    try {
      await run(evidence);
    } finally {
      evidence.close();
    }
  } finally {
    rmSync(dataDir, { recursive: true, force: true });
  }
}
