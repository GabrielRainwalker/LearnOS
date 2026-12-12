/**
 * S-212 — Padrões que se repetem: the only view that crosses materials.
 *
 * A recurrence is a hypothesis over a transversal skill (S-69/S-70), so it may
 * name every material where its attempts happened. Gaps, individual attempts
 * and sessions stay on the page of their own material: the cross-material view
 * never lists them.
 */
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, it } from "node:test";

import type { Attempt, ExerciseState, Target } from "../../src/core/types.ts";
import { SqliteEvidenceStore } from "../../src/state/evidence-store.ts";
import { SqliteLearnerStore } from "../../src/state/learner-store.ts";
import { ensureProfile, type ProfilePaths, profilePaths } from "../../src/state/profiles.ts";
import type { MaterialSourceLine, MaterialsView } from "../../web/views/biblioteca.ts";
import type { ProgressoPattern } from "../../web/views/progresso.ts";
import type { ProgressView } from "../../web/views.ts";
import { loadView } from "../../web/views.ts";
import { createDom, installDom, type ShimElement } from "./dom-shim.ts";

const LIBRARY_URL = new URL("../../web/public/areas/biblioteca.js", import.meta.url).href;
const PROGRESSO_URL = new URL("../../web/public/areas/progresso.js", import.meta.url).href;
const PAGE_HREF = "http://127.0.0.1:9/?t=s212-patterns";
const SHARED_SKILL = "adicao-com-reagrupamento";
const ONLY_B_SKILL = "leitura-de-graficos";
const NOW = new Date("2026-12-12T12:00:00.000Z");

interface LibraryModule {
  renderLibrary(view: unknown, body: ShimElement, onCommand: (command: string) => void, options?: unknown): void;
}

interface ProgressoModule {
  renderProgress(view: unknown, body: ShimElement, onCommand: (command: string) => void, deps?: unknown): void;
}

interface MaterialWithPatterns extends MaterialSourceLine {
  patterns?: ProgressoPattern[];
}

interface MaterialsWithPatterns extends MaterialsView {
  sources: MaterialWithPatterns[];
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

function click(node: ShimElement): void {
  node.dispatchEvent({ type: "click" });
}

function buttonByText(root: ShimElement, text: string): ShimElement | undefined {
  return allNodes(root).find((node) => node.tag.toLowerCase() === "button" && node.textContent === text);
}

function readingTarget(sourceId: string, ord: number, category: string, skills: string[]): Target {
  return {
    targetId: `${sourceId}-${category}`,
    statement: `Ler e resolver o capítulo ${ord} de ${sourceId}`,
    domainId: "reading.generic",
    domainVersion: "1.0.0",
    retention: "fluente",
    requiredSlots: ["closed_production"],
    hiddenCues: [],
    publicParameters: {
      sourceId,
      chapterOrd: ord,
      category,
      itemId: `${sourceId}-${category}-1`,
    },
    discipline: "Aritmética",
    sourceIds: [sourceId],
    skills,
  };
}

function attempt(attemptId: string, sessionId: string, target: Target, at: string): Attempt {
  return {
    attemptId,
    targetId: target.targetId,
    sessionId,
    phase: "ClosedAttempt",
    itemId: `${target.targetId}-1`,
    production: "tentativa",
    values: {},
    sourceVisibility: "hidden",
    hintLevel: "none",
    diagnosis: "sem_modelo",
    itemTaintedAtProduction: false,
    createdAt: at,
  };
}

function exercise(sessionId: string, target: Target, attempts: Attempt[]): ExerciseState {
  return {
    sessionId,
    target,
    phase: "ClosedAttempt",
    sourceVisibility: "hidden",
    hintLevel: "none",
    currentItem: { itemId: target.targetId, publicParameters: target.publicParameters, kind: "original" },
    attempts,
    slots: [],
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

interface Fixture {
  paths: ProfilePaths;
  catalog: { targets: Target[]; courses: [] };
  cleanup(): void;
}

function makeFixture(): Fixture {
  const dataDir = mkdtempSync(join(tmpdir(), "learning-os-patterns-"));
  const paths = profilePaths(dataDir, "default");
  ensureProfile(paths);

  const sourceA = readingTarget("livro-a", 1, "reconhecer", [SHARED_SKILL]);
  const sourceB = readingTarget("livro-b", 1, "aplicar", [SHARED_SKILL]);
  const onlyB = readingTarget("livro-b", 2, "relacionar", [ONLY_B_SKILL]);
  const catalogTargets = [sourceA, sourceB, onlyB];

  const learner = new SqliteLearnerStore(paths.learnerDb);
  try {
    learner.save(
      exercise("sessao-a", sourceA, [attempt("tentativa-a", "sessao-a", sourceA, "2026-12-01T10:00:00.000Z")]),
    );
    learner.save(
      exercise("sessao-b", sourceB, [attempt("tentativa-b", "sessao-b", sourceB, "2026-12-02T10:00:00.000Z")]),
    );
    learner.save(
      exercise("sessao-so-b", onlyB, [attempt("tentativa-so-b", "sessao-so-b", onlyB, "2026-12-03T10:00:00.000Z")]),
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
      title: "Aritmética básica",
      pages: 40,
    });
    evidence.addSource({
      sourceId: "livro-b",
      hash: "hash-livro-b",
      role: "primary",
      authority: 1,
      lineage: "independent",
      title: "Aritmética avançada",
      pages: 80,
    });
  } finally {
    evidence.close();
  }

  return {
    paths,
    catalog: { targets: catalogTargets, courses: [] },
    cleanup(): void {
      rmSync(dataDir, { recursive: true, force: true });
    },
  };
}

function progressView(fixture: Fixture): ProgressView & { patterns: ProgressoPattern[] } {
  return loadView(fixture.paths, "progress", {
    catalog: fixture.catalog,
    now: NOW,
    timeZone: "UTC",
  }) as ProgressView & { patterns: ProgressoPattern[] };
}

describe("S-212 — Padrões que se repetem", () => {
  it("a recurrence lists every material it appeared in", () => {
    const fixture = makeFixture();
    try {
      const view = progressView(fixture);
      const shared = view.patterns.find((pattern) => pattern.skill === SHARED_SKILL);
      assert.ok(shared, "the shared-skill recurrence is a pattern");
      assert.equal(shared.attempts, 2);
      assert.equal(shared.sessions, 2);

      const materials = new Map(shared.materials.map((material) => [material.sourceId, material]));
      assert.deepEqual([...materials.keys()].sort(), ["livro-a", "livro-b"], "both materials are named");
      assert.equal(materials.get("livro-a")?.title, "Aritmética básica");
      assert.equal(materials.get("livro-b")?.title, "Aritmética avançada");
      assert.equal(materials.get("livro-a")?.href, "#/biblioteca/livro-a", "each material links to its page");
      assert.equal(materials.get("livro-b")?.href, "#/biblioteca/livro-b");
    } finally {
      fixture.cleanup();
    }
  });

  it("the material strip shows only recurrences that touch it", async () => {
    const fixture = makeFixture();
    try {
      const view = loadView(fixture.paths, "materials", {
        catalog: fixture.catalog,
        now: NOW,
      }) as unknown as MaterialsWithPatterns;

      const materialA = view.sources.find((source) => source.sourceId === "livro-a");
      const materialB = view.sources.find((source) => source.sourceId === "livro-b");
      assert.ok(materialA !== undefined && materialB !== undefined, "both materials are on the shelf");

      const skillsA = (materialA.patterns ?? []).map((pattern) => pattern.skill);
      const skillsB = (materialB.patterns ?? []).map((pattern) => pattern.skill);
      assert.ok(skillsA.includes(SHARED_SKILL), "the shared recurrence touches material A");
      assert.ok(skillsB.includes(SHARED_SKILL), "the shared recurrence touches material B");
      assert.ok(!skillsA.includes(ONLY_B_SKILL), "a recurrence only from B never touches A");
      assert.ok(skillsB.includes(ONLY_B_SKILL), "material B keeps its own recurrence");

      const dom = setup("#/biblioteca/livro-a");
      const library = (await import(LIBRARY_URL)) as LibraryModule;
      const body = dom.document.createElement("div");
      library.renderLibrary(view, body, () => {});

      const history = buttonByText(body, "Histórico");
      assert.ok(history !== undefined, "the material page keeps its Histórico tab");
      click(history);

      const strip = nodesWithClass(body, "library-material-patterns")[0];
      assert.ok(strip !== undefined, "the history tab carries the patterns strip");
      assert.match(strip.textContent, /Adição com reagrupamento/);
      assert.doesNotMatch(strip.textContent, /Leitura de gráficos/, "only patterns that touch this material appear");
    } finally {
      fixture.cleanup();
    }
  });

  it("recurrences are worded as hypotheses", async () => {
    const fixture = makeFixture();
    try {
      const view = progressView(fixture);
      const shared = view.patterns.find((pattern) => pattern.skill === SHARED_SKILL);
      assert.ok(shared, "the shared-skill recurrence is a pattern");
      assert.match(shared.hypothesis, /^parece que /u);
      assert.match(shared.hypothesis, /não sabia o conceito/u);
      assert.match(shared.hypothesis, /Adição com reagrupamento/u);
      assert.doesNotMatch(shared.hypothesis, /sem_modelo/u, "the raw enum never reaches the learner");
      assert.doesNotMatch(shared.hypothesis, /você (?:é|tem)/iu, "a pattern is not a label about the learner");

      const dom = setup("#/progresso/padroes");
      const progresso = (await import(PROGRESSO_URL)) as ProgressoModule;
      const body = dom.document.createElement("div");
      progresso.renderProgress(view, body, () => {});
      const patternsSection = nodesWithClass(body, "progress-patterns")[0];
      assert.ok(patternsSection !== undefined, "the new section is painted");

      assert.match(patternsSection.textContent, /parece que/u);
      assert.match(patternsSection.textContent, /não sabia o conceito/u);
      assert.doesNotMatch(patternsSection.textContent, /sem_modelo/u);
      assert.doesNotMatch(patternsSection.textContent, /você (?:é|tem)/iu);
    } finally {
      fixture.cleanup();
    }
  });

  it("gaps and attempts never appear outside their material", async () => {
    const fixture = makeFixture();
    try {
      const view = progressView(fixture);
      const shared = view.patterns.find((pattern) => pattern.skill === SHARED_SKILL);
      assert.ok(shared, "the shared-skill recurrence is a pattern");
      assert.ok(
        view.gaps.some((gap) => gap.skill === SHARED_SKILL),
        "the confirmed gap still exists in its own view",
      );

      const serialized = JSON.stringify(view.patterns);
      for (const attemptId of ["tentativa-a", "tentativa-b", "tentativa-so-b"]) {
        assert.ok(!serialized.includes(attemptId), `attempt '${attemptId}' is not listed across materials`);
      }
      for (const sessionId of ["sessao-a", "sessao-b", "sessao-so-b"]) {
        assert.ok(!serialized.includes(sessionId), `session '${sessionId}' is not listed across materials`);
      }
      for (const pattern of view.patterns) {
        assert.equal(Object.hasOwn(pattern, "gaps"), false, "a pattern carries no gap list");
        assert.equal(Object.hasOwn(pattern, "attemptIds"), false, "a pattern carries no attempt ids");
        assert.equal(Object.hasOwn(pattern, "sessionIds"), false, "a pattern carries no session ids");
      }

      const dom = setup("#/progresso");
      const progresso = (await import(PROGRESSO_URL)) as ProgressoModule;
      const body = dom.document.createElement("div");
      progresso.renderProgress(view, body, () => {});
      assert.doesNotMatch(body.textContent, /Lacunas/u, "the progress area does not list gaps across materials");
      assert.doesNotMatch(body.textContent, /tentativa-a/u);
      assert.doesNotMatch(body.textContent, /sessao-a/u);

      const materials = loadView(fixture.paths, "materials", {
        catalog: fixture.catalog,
        now: NOW,
      }) as unknown as MaterialsWithPatterns;
      const materialA = materials.sources.find((source) => source.sourceId === "livro-a");
      assert.ok(materialA !== undefined);
      assert.ok(
        !(materialA.patterns ?? []).some((pattern) => pattern.skill === ONLY_B_SKILL),
        "material A never receives material B's recurrence",
      );
    } finally {
      fixture.cleanup();
    }
  });
});
