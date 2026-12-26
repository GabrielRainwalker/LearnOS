/**
 * S-151 — the shared discipline filter in Percursos and Revisões, and the
 * "Incluir revisões de concursos" switch in Revisões.
 *
 * The switch is display state in the URL hash (`?concursos=1`): turning it off
 * hides concurso retrievals from the list and leaves the schedule untouched.
 */
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, it } from "node:test";

import type { ExerciseState, Target } from "../../src/core/types.ts";
import { loadCatalogSet } from "../../src/packs/catalog.ts";
import { SqliteEvidenceStore } from "../../src/state/evidence-store.ts";
import { SqliteLearnerStore } from "../../src/state/learner-store.ts";
import { ensureProfile, type ProfilePaths, profilePaths } from "../../src/state/profiles.ts";
import { type DisciplinesView, loadView, type ReviewsView } from "../../web/views.ts";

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

interface RevisoesModule {
  renderReviews(view: ReviewsView, body: FakeNode, onCommand: (command: string) => void): void;
}

interface PercursosModule {
  renderDisciplines(
    view: DisciplinesView,
    body: FakeNode,
    onCommand: (command: string) => void,
    loadMap?: (courseId: string, container: FakeNode, onCommand: (command: string) => void) => Promise<void>,
  ): void;
}

const REVISOES_URL = new URL("../../web/public/areas/revisoes.js", import.meta.url).href;
const PERCURSOS_URL = new URL("../../web/public/areas/percursos.js", import.meta.url).href;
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

function installGlobals(hash: string): { document: FakeDocument; location: { hash: string } } {
  const document: FakeDocument = { createElement: (tag: string) => fakeNode(tag) };
  const location = { hash };
  const globals = globalThis as unknown as { document: FakeDocument; window: { location: { hash: string } } };
  globals.document = document;
  globals.window = { location };
  return { document, location };
}

function textOf(node: FakeNode): string {
  if (node.hidden) return "";
  return [node.textContent, ...node.children.map(textOf)].join(" ");
}

function allNodes(node: FakeNode): FakeNode[] {
  return [node, ...node.children.flatMap(allNodes)];
}

async function loadRevisoes(): Promise<RevisoesModule> {
  return (await import(REVISOES_URL)) as RevisoesModule;
}

async function loadPercursos(): Promise<PercursosModule> {
  return (await import(PERCURSOS_URL)) as PercursosModule;
}

function concursoTarget(): Target {
  return {
    targetId: "enade-2026-redes",
    statement: "Revisar redes de computadores pelo edital",
    domainId: "reading.generic",
    domainVersion: "1.0.0",
    retention: "fluente",
    requiredSlots: ["closed_production"],
    hiddenCues: [],
    publicParameters: { profileId: "enade-2026", skill: "redes" },
    discipline: "Ciência de dados",
    skills: ["redes"],
  };
}

function exercise(sessionId: string, target: Target, schedule: { question: string; dueAt: string }): ExerciseState {
  return {
    sessionId,
    target,
    phase: "ClosedAttempt",
    sourceVisibility: "hidden",
    hintLevel: "none",
    currentItem: { itemId: target.targetId, publicParameters: target.publicParameters, kind: "original" },
    attempts: [],
    slots: [],
    violations: [],
    lastDiagnosis: null,
    schedule: {
      targetId: target.targetId,
      question: schedule.question,
      dueAt: schedule.dueAt,
      retrievals: 0,
      archived: false,
    },
    itemTainted: false,
    retrievalSessionId: null,
    rejectionStreak: 0,
    mode: "study",
    deadlineAt: null,
    submittedAt: null,
  };
}

interface Fixture {
  paths: ProfilePaths;
  catalog: ReturnType<typeof loadCatalogSet>;
  cleanup(): void;
}

function makeFixture(): Fixture {
  const dataDir = mkdtempSync(join(tmpdir(), "learning-os-revisoes-"));
  const paths = profilePaths(dataDir, "default");
  ensureProfile(paths);

  const base = loadCatalogSet();
  const arithmetic = base.targets.find((target) => target.targetId === "adicao-tres-grupos");
  assert.ok(arithmetic, "catalog target 'adicao-tres-grupos'");
  const concurso = concursoTarget();
  const catalog = { targets: [...base.targets, concurso], courses: base.courses };

  const learner = new SqliteLearnerStore(paths.learnerDb);
  try {
    learner.save(
      exercise("s-arithmetic", arithmetic, {
        question: "Some os grupos 5, 7 e 2.",
        dueAt: NOW.toISOString(),
      }),
    );
    learner.save(
      exercise("s-concurso", concurso, {
        question: "Explique o modelo TCP/IP.",
        dueAt: NOW.toISOString(),
      }),
    );
  } finally {
    learner.close();
  }

  const evidence = new SqliteEvidenceStore(paths.evidenceDb);
  try {
    evidence.addProfile({
      profileId: "enade-2026",
      title: "ENADE 2026 · Engenharia de Computação",
      board: "ENADE",
      year: 2026,
      durationMinutes: 240,
      optionsPerQuestion: 5,
      sections: [{ id: "objetiva", label: "Objetiva", kind: "multiple_choice", count: 10 }],
      knowledge: [{ skill: "redes", label: "Redes" }],
    });
  } finally {
    evidence.close();
  }

  return {
    paths,
    catalog,
    cleanup(): void {
      rmSync(dataDir, { recursive: true, force: true });
    },
  };
}

function toggle(body: FakeNode): FakeNode {
  const found = allNodes(body).find((node) => node.tag === "input" && node.attrs["role"] === "switch");
  assert.ok(found !== undefined, "the concursos toggle is rendered");
  return found;
}

describe("S-151 — Revisões and Percursos filters", () => {
  it("the concursos toggle hides concurso reviews without changing the schedule", async () => {
    installGlobals("#/revisoes");
    const revisoes = await loadRevisoes();
    const fixture = makeFixture();
    try {
      const view = loadView(fixture.paths, "reviews", { now: NOW, timeZone: "UTC" }) as ReviewsView;
      assert.equal(view.due.length, 2, "both retrievals are due in the schedule");
      assert.equal(view.due.filter((entry) => entry.concurso !== null).length, 1);

      const body = fakeNode("div");
      revisoes.renderReviews(view, body, () => {});
      let text = textOf(body);
      assert.match(text, /adicao-tres-grupos/);
      assert.ok(!text.includes("enade-2026-redes"), "concurso reviews start hidden");
      assert.equal(toggle(body).checked, false);

      toggle(body).checked = true;
      toggle(body).dispatch("change");
      text = textOf(body);
      assert.match(text, /enade-2026-redes/);
      assert.match(text, /Concursos · ENADE 2026/);

      const after = loadView(fixture.paths, "reviews", { now: NOW, timeZone: "UTC" }) as ReviewsView;
      assert.equal(after.due.length, 2, "the toggle never changes the schedule");

      toggle(body).checked = false;
      toggle(body).dispatch("change");
      text = textOf(body);
      assert.ok(!text.includes("enade-2026-redes"), "turning it off hides the same retrievals again");
    } finally {
      fixture.cleanup();
    }
  });

  it("the discipline filter narrows Percursos and Revisões", async () => {
    const fixture = makeFixture();
    try {
      const { location } = installGlobals(`#/percursos?d=${encodeURIComponent("Aritmética")}`);
      const percursos = await loadPercursos();
      const disciplines = loadView(fixture.paths, "disciplines", { catalog: fixture.catalog }) as DisciplinesView;

      const routes = fakeNode("div");
      percursos.renderDisciplines(disciplines, routes, () => {});
      let text = textOf(routes);
      assert.ok(!text.includes("enade-2026-redes"), "only Aritmética is listed");
      const arithmeticChip = allNodes(routes).find(
        (node) => node.tag === "button" && textOf(node).trim() === "Aritmética",
      );
      assert.equal(arithmeticChip?.attrs["aria-checked"], "true", "the shared filter checks the chosen chip");

      const chip = allNodes(routes).find((node) => node.tag === "button" && textOf(node).trim() === "Ciência de dados");
      assert.ok(chip !== undefined, "the shared filter renders chips");
      chip.dispatch("click");
      text = textOf(routes);
      assert.match(text, /enade-2026-redes/);
      assert.ok(!text.includes("adicao-tres-grupos"), "the other discipline replaces the list");
      assert.equal(location.hash, `#/percursos?d=${encodeURIComponent("Ciência de dados")}`);

      const reviewsLocation = installGlobals(`#/revisoes?d=${encodeURIComponent("Aritmética")}&concursos=1`).location;
      const revisoes = await loadRevisoes();
      const view = loadView(fixture.paths, "reviews", { now: NOW, timeZone: "UTC" }) as ReviewsView;
      const body = fakeNode("div");
      revisoes.renderReviews(view, body, () => {});
      text = textOf(body);
      assert.match(text, /adicao-tres-grupos/);
      assert.ok(!text.includes("enade-2026-redes"), "Revisões narrows to the chosen discipline");

      const reviewChip = allNodes(body).find(
        (node) => node.tag === "button" && textOf(node).trim() === "Ciência de dados",
      );
      assert.ok(reviewChip !== undefined, "Revisões reuses the shared chip filter");
      reviewChip.dispatch("click");
      text = textOf(body);
      assert.match(text, /enade-2026-redes/);
      assert.ok(!text.includes("adicao-tres-grupos"), "only the concurso review remains");
      const reviewParams = new URLSearchParams(reviewsLocation.hash.slice(reviewsLocation.hash.indexOf("?") + 1));
      assert.equal(reviewParams.get("d"), "Ciência de dados", "the discipline is in the hash");
      assert.equal(reviewParams.get("concursos"), "1", "the toggle and the discipline share the hash");
    } finally {
      fixture.cleanup();
    }
  });
});
