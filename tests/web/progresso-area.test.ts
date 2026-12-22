/**
 * S-151 — the Progresso sub-tabs.
 *
 * The area module is a plain ES module, so the test drives it with a tiny fake
 * document (the same style as `tests/web/inicio-area.test.ts`). The data comes
 * from the read-only `progress` view built from a real profile; the Mapa test
 * feeds the existing S-114 layout the same way `/api/view/map` does.
 */
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, it } from "node:test";

import { buildExamResult } from "../../src/core/exam.ts";
import { buildMap, type MapMark } from "../../src/core/map.ts";
import type { Attempt, ExerciseState, SlotKind, Target } from "../../src/core/types.ts";
import { loadCatalogSet } from "../../src/packs/catalog.ts";
import { SqliteEvidenceStore } from "../../src/state/evidence-store.ts";
import { SqliteLearnerStore } from "../../src/state/learner-store.ts";
import { ensureProfile, type ProfilePaths, profilePaths } from "../../src/state/profiles.ts";
import { layoutMap } from "../../web/map-layout.ts";
import { loadView, type ProgressView, type ProvasDesempenhoView } from "../../web/views.ts";

interface FakeNode {
  tag: string;
  className: string;
  textContent: string;
  href: string;
  value: string;
  type: string;
  checked: boolean;
  selected: boolean;
  hidden: boolean;
  open: boolean;
  attrs: Record<string, string>;
  children: FakeNode[];
  listeners: Record<string, (() => void)[]>;
  append(...nodes: FakeNode[]): void;
  replaceChildren(...nodes: FakeNode[]): void;
  setAttribute(name: string, value: string): void;
  addEventListener(type: string, listener: () => void): void;
  dispatch(type: string): void;
}

interface FakeDocument {
  createElement(tag: string): FakeNode;
}

interface ProgressoModule {
  renderProgress(
    view: ProgressView,
    body: FakeNode,
    onCommand?: (command: string) => void,
    deps?: { map?: unknown },
  ): void;
}

const PROGRESSO_URL = new URL("../../web/public/areas/progresso.js", import.meta.url).href;
const NOW = new Date("2026-11-30T12:00:00.000Z");

function fakeNode(tag: string): FakeNode {
  return {
    tag,
    className: "",
    textContent: "",
    href: "",
    value: "",
    type: "",
    checked: false,
    selected: false,
    hidden: false,
    open: false,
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
    dispatch(type: string): void {
      for (const listener of this.listeners[type] ?? []) listener();
    },
  };
}

function fakeDocument(): FakeDocument {
  return { createElement: (tag: string) => fakeNode(tag) };
}

function installGlobals(hash: string): void {
  const document = fakeDocument();
  const location = { hash };
  const globals = globalThis as unknown as { document: FakeDocument; window: { location: { hash: string } } };
  globals.document = document;
  globals.window = { location };
}

function textOf(node: FakeNode): string {
  if (node.hidden) return "";
  return [node.textContent, ...node.children.map(textOf)].join(" ");
}

function allNodes(node: FakeNode): FakeNode[] {
  return [node, ...node.children.flatMap(allNodes)];
}

async function loadProgresso(): Promise<ProgressoModule> {
  return (await import(PROGRESSO_URL)) as ProgressoModule;
}

function readingTarget(sourceId: string, ord: number, category: string): Target {
  return {
    targetId: `${sourceId}-cap${ord}-${category}`,
    statement: `${category} os conceitos do capítulo ${ord}`,
    domainId: "reading.generic",
    domainVersion: "1.0.0",
    retention: "fluente",
    requiredSlots: ["closed_production"],
    hiddenCues: [],
    publicParameters: {
      sourceId,
      chapterOrd: ord,
      category,
      itemId: `${sourceId}-cap${ord}-${category}-1`,
    },
    discipline: "Estruturas de dados",
    sourceIds: [sourceId],
  };
}

function concursoTarget(profileId: string, skill: string): Target {
  return {
    targetId: `${profileId}-${skill}`,
    statement: `Estudar ${skill} pelo edital`,
    domainId: "reading.generic",
    domainVersion: "1.0.0",
    retention: "fluente",
    requiredSlots: ["closed_production"],
    hiddenCues: [],
    publicParameters: { profileId, skill },
    discipline: "Ciência de dados",
    skills: [skill],
  };
}

function exercise(
  sessionId: string,
  target: Target,
  overrides: { attempts?: Attempt[]; slots?: ExerciseState["slots"] } = {},
): ExerciseState {
  return {
    sessionId,
    target,
    phase: "ClosedAttempt",
    sourceVisibility: "hidden",
    hintLevel: "none",
    currentItem: { itemId: target.targetId, publicParameters: target.publicParameters, kind: "original" },
    attempts: overrides.attempts ?? [],
    slots: overrides.slots ?? [],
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

function slot(target: Target, kind: SlotKind, attemptId: string): ExerciseState["slots"][number] {
  return { targetId: target.targetId, slot: kind, attemptId, filledAt: "2026-11-29T10:00:00.000Z" };
}

function semModeloAttempt(attemptId: string, sessionId: string, target: Target, at: string): Attempt {
  return {
    attemptId,
    targetId: target.targetId,
    sessionId,
    phase: "ClosedAttempt",
    itemId: target.targetId,
    production: "tentativa",
    values: {},
    sourceVisibility: "hidden",
    hintLevel: "none",
    diagnosis: "sem_modelo",
    createdAt: at,
  };
}

interface Fixture {
  paths: ProfilePaths;
  view: ProgressView;
  catalogTargets: readonly Target[];
  cleanup(): void;
}

function makeFixture(): Fixture {
  const dataDir = mkdtempSync(join(tmpdir(), "learning-os-progresso-"));
  const paths = profilePaths(dataDir, "default");
  ensureProfile(paths);

  const base = loadCatalogSet();
  const byId = new Map(base.targets.map((target) => [target.targetId, target]));
  const ponder = requiredTarget(byId, "ponder-bragg-2theta");

  const reconhecer = readingTarget("livro-a", 1, "reconhecer");
  const aplicar = readingTarget("livro-a", 1, "aplicar");
  const algoritmo = concursoTarget("enade-2026", "algoritmos");
  const redes = concursoTarget("enade-2026", "redes");
  const catalogTargets = [...base.targets, reconhecer, aplicar, algoritmo, redes];

  const learner = new SqliteLearnerStore(paths.learnerDb);
  try {
    learner.save(exercise("s-reconhecer", reconhecer, { slots: [slot(reconhecer, "closed_production", "a-1")] }));
    learner.save(exercise("s-algoritmo", algoritmo, { slots: [slot(algoritmo, "closed_production", "a-2")] }));
    learner.save(exercise("s-redes", redes));
    learner.save(
      exercise("s-gap-1", ponder, { attempts: [semModeloAttempt("a-gap-1", "s-gap-1", ponder, NOW.toISOString())] }),
    );
    learner.save(
      exercise("s-gap-2", ponder, {
        attempts: [semModeloAttempt("a-gap-2", "s-gap-2", ponder, "2026-11-29T10:00:00.000Z")],
      }),
    );
    learner.recordExamResult(
      buildExamResult({
        examId: "exam-1",
        bankId: "enade-2024",
        profileId: "enade-2026",
        startedAt: "2026-11-24T10:00:00.000Z",
        submittedAt: "2026-11-24T11:00:00.000Z",
        minutes: 60,
        questions: [
          {
            questionId: "q-1",
            kind: "multiple_choice",
            skills: ["algoritmos"],
            answer: "A",
            ok: true,
            answeredAt: "2026-11-24T10:10:00.000Z",
          },
          {
            questionId: "q-2",
            kind: "multiple_choice",
            skills: ["algoritmos"],
            answer: "B",
            ok: false,
            answeredAt: "2026-11-24T10:20:00.000Z",
          },
        ],
      }),
    );
  } finally {
    learner.close();
  }

  const evidence = new SqliteEvidenceStore(paths.evidenceDb);
  try {
    evidence.addSource({
      sourceId: "livro-a",
      hash: "hash-livro-a",
      role: "primary",
      authority: 1,
      lineage: "independent",
      title: "Estruturas de dados",
      pages: 60,
    });
    evidence.setChapters("livro-a", [
      { ord: 1, title: "Listas", startPage: 1, endPage: 30, origin: "manual" },
      { ord: 2, title: "Árvores", startPage: 31, endPage: 60, origin: "manual" },
    ]);
    evidence.addProfile({
      profileId: "enade-2026",
      title: "ENADE 2026 · Engenharia de Computação",
      board: "ENADE",
      year: 2026,
      durationMinutes: 240,
      optionsPerQuestion: 5,
      sections: [{ id: "objetiva", label: "Objetiva", kind: "multiple_choice", count: 10 }],
      knowledge: [
        { skill: "algoritmos", label: "Algoritmos" },
        { skill: "redes", label: "Redes" },
      ],
    });
  } finally {
    evidence.close();
  }

  const view = loadView(paths, "progress", {
    catalog: { targets: catalogTargets, courses: base.courses },
    now: NOW,
    timeZone: "UTC",
  }) as ProgressView;

  return {
    paths,
    view,
    catalogTargets: catalogTargets,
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

describe("S-151 — Progresso area", () => {
  it("Visão geral is the default and no longer stacks Tudo details", async () => {
    installGlobals("#/progresso");
    const progresso = await loadProgresso();
    const fixture = makeFixture();
    try {
      const body = fakeNode("div");
      progresso.renderProgress(fixture.view, body, () => {});

      const sections = allNodes(body).filter(
        (node) => node.tag === "details" && node.className.includes("progress-section"),
      );
      assert.equal(sections.length, 0, "the old Tudo details stack is gone");
      const tabs = allNodes(body).filter((node) => node.tag === "a" && node.className.includes("progress-tab"));
      assert.deepEqual(
        tabs.map((tab) => tab.textContent),
        ["Visão geral", "Estudo", "Concursos", "Padrões que se repetem", "Mapa", "Uso e custo"],
      );
      assert.ok(
        allNodes(body).some((node) => node.className.includes("progress-overview-summary")),
        "Visão geral renders its summary",
      );
    } finally {
      fixture.cleanup();
    }
  });

  it("Estudo shows each book with progress per chapter and category", async () => {
    installGlobals("#/progresso/estudo");
    const progresso = await loadProgresso();
    const fixture = makeFixture();
    try {
      const overview = fakeNode("div");
      progresso.renderProgress(fixture.view, overview, () => {});
      assert.match(textOf(overview), /Estruturas de dados/);
      assert.match(textOf(overview), /0 de 2 capítulos em aplicar ou além/);

      installGlobals("#/progresso/estudo/livro-a");
      const body = fakeNode("div");
      progresso.renderProgress(fixture.view, body, () => {});
      const text = textOf(body);

      assert.match(text, /Estruturas de dados/);
      assert.match(text, /Cap\. 1/);
      assert.match(text, /Listas/);
      assert.match(text, /Cap\. 2/);
      assert.match(text, /Árvores/);
      assert.match(text, /reconhecer/);
      assert.match(text, /1 de 1/);
      assert.match(text, /aplicar/);
      assert.match(text, /0 de 1/);
      assert.match(text, /—/);
      assert.doesNotMatch(text, /0\/0/);
    } finally {
      fixture.cleanup();
    }
  });

  it("Provas shows the same numbers as /progress", async () => {
    installGlobals("#/progresso/provas");
    const progresso = await loadProgresso();
    const fixture = makeFixture();
    try {
      const desempenho = loadView(fixture.paths, "provas.desempenho") as ProvasDesempenhoView;
      assert.equal(fixture.view.provas.text, desempenho.text, "the Provas tab reuses the S-120 summary");

      const body = fakeNode("div");
      progresso.renderProgress(fixture.view, body, () => {});
      const text = textOf(body);

      assert.match(text, /algoritmos/);
      assert.match(text, /50%/);
      assert.match(text, /enade-2024/);
      assert.match(text, /último 1 de 2/);
      assert.match(text, /melhor 1 de 2/);
    } finally {
      fixture.cleanup();
    }
  });

  it("Mapa highlights gaps and the prerequisite to study first", async () => {
    installGlobals("#/progresso/mapa");
    const progresso = await loadProgresso();
    const fixture = makeFixture();
    try {
      const ponder = requiredTarget(new Map(fixture.catalogTargets.map((t) => [t.targetId, t])), "ponder-bragg-2theta");
      const nickel = requiredTarget(new Map(fixture.catalogTargets.map((t) => [t.targetId, t])), "nickel-bragg-220");
      const marks = new Map<string, MapMark>(fixture.view.concepts.map((concept) => [concept.targetId, concept.mark]));
      const tree = buildMap([ponder, nickel], marks);
      const map = {
        area: "map",
        courseId: "crystallography-cubic-bragg",
        title: "Lei de Bragg em redes cúbicas",
        discipline: "Cristalografia",
        tree,
        layout: layoutMap(tree),
        actions: [],
      };

      const body = fakeNode("div");
      progresso.renderProgress(fixture.view, body, () => {}, { map });

      const gapNode = allNodes(body).find(
        (node) => node.tag === "button" && node.attrs["data-target"] === "nickel-bragg-220",
      );
      assert.ok(gapNode !== undefined, "the map draws the dependent concept");
      assert.ok(gapNode.className.includes("gap"), "a blocked concept is highlighted as a gap");
      gapNode.dispatch("click");

      const text = textOf(body);
      assert.match(text, /lacuna/);
      assert.match(text, /bragg-law/);
      assert.match(text, /Estudar ponder-bragg-2theta primeiro/);
    } finally {
      fixture.cleanup();
    }
  });
});
