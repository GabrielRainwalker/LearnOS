/**
 * S-258 — Progresso: a visual overview per material, a chapter drill-down and
 * six tabs. The view tests read real SQLite stores; the renderer tests drive
 * the plain area module through the S-178 DOM shim.
 */
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { describe, it } from "node:test";

import type { Attempt, ExerciseState, SlotKind, Target } from "../../src/core/types.ts";
import { SqliteEvidenceStore } from "../../src/state/evidence-store.ts";
import { SqliteLearnerStore } from "../../src/state/learner-store.ts";
import { ensureProfile, type ProfilePaths, profilePaths } from "../../src/state/profiles.ts";
import { chapterStage, type ProgressoBook, progressoEstudo } from "../../web/views/progresso.ts";
import type { ProgressView } from "../../web/views.ts";
import { loadView } from "../../web/views.ts";
import { createDom, type DomShim, installDom, type ShimElement } from "./dom-shim.ts";

const PROGRESSO_URL = new URL("../../web/public/areas/progresso.js", import.meta.url).href;
const PAGE_HREF = "http://127.0.0.1:9/?t=s258-progresso";
const NOW = new Date("2026-11-30T12:00:00.000Z");

const SOURCE_A = "an-introduction-to-mechanics";
const TITLE_A = "An Introduction to Mechanics";
const SOURCE_B = "calculo-volume-1";
const TITLE_B = "Cálculo Volume 1";
const SOURCE_C = "algebra-linear";
const TITLE_C = "Álgebra Linear";

interface ProgressoModule {
  renderProgress(view: unknown, body: ShimElement, onCommand?: (command: string) => void, deps?: unknown): void;
}

interface Fixture {
  paths: ProfilePaths;
  targets: Target[];
  view: ProgressView;
  cleanup(): void;
}

function readingTarget(sourceId: string, ord: number, category: string, suffix: string): Target {
  return {
    targetId: `${sourceId}-cap${ord}-${category}-${suffix}`,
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
      itemId: `${sourceId}-cap${ord}-${category}-${suffix}-item`,
    },
    discipline: "Física",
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
    discipline: "Engenharia",
    skills: [skill],
  };
}

function slot(target: Target, kind: SlotKind, attemptId: string): ExerciseState["slots"][number] {
  return { targetId: target.targetId, slot: kind, attemptId, filledAt: "2026-11-29T10:00:00.000Z" };
}

function attempt(attemptId: string, sessionId: string, target: Target, at: string): Attempt {
  return {
    attemptId,
    targetId: target.targetId,
    sessionId,
    phase: "ClosedAttempt",
    itemId: `${target.targetId}-item`,
    production: "tentativa",
    values: {},
    sourceVisibility: "hidden",
    hintLevel: "none",
    diagnosis: "sem_modelo",
    createdAt: at,
  };
}

function exercise(
  sessionId: string,
  target: Target,
  options: {
    met?: boolean;
    attempts?: Attempt[];
    schedule?: ExerciseState["schedule"];
  } = {},
): ExerciseState {
  return {
    sessionId,
    target,
    phase: "ClosedAttempt",
    sourceVisibility: "hidden",
    hintLevel: "none",
    currentItem: { itemId: `${target.targetId}-item`, publicParameters: target.publicParameters, kind: "original" },
    attempts: options.attempts ?? [],
    slots: options.met === true ? [slot(target, "closed_production", `slot-${sessionId}`)] : [],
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

function schedule(target: Target, dueAt: string, archived = false): ExerciseState["schedule"] {
  return { targetId: target.targetId, question: "pergunta", dueAt, retrievals: 1, archived };
}

function makeFixture(): Fixture {
  const dataDir = mkdtempSync(join(tmpdir(), "learning-os-progresso-v38-"));
  const paths = profilePaths(dataDir, "default");
  ensureProfile(paths);

  const targets: Target[] = [];
  const learner = new SqliteLearnerStore(paths.learnerDb);
  try {
    const saveTarget = (
      sourceId: string,
      ord: number,
      category: string,
      suffix: string,
      options: {
        met?: boolean;
        attempts?: Attempt[];
        schedule?: ExerciseState["schedule"];
      } = {},
    ): Target => {
      const target = readingTarget(sourceId, ord, category, suffix);
      targets.push(target);
      const sessionId = `session-${target.targetId}`;
      const attempts =
        options.attempts ??
        (options.met === true
          ? [attempt(`attempt-${target.targetId}`, sessionId, target, "2026-11-29T10:00:00.000Z")]
          : []);
      learner.save(exercise(sessionId, target, { ...options, attempts }));
      return target;
    };

    // Material A: five main chapters, plus front and back matter.
    saveTarget(SOURCE_A, 3, "reconhecer", "unmet", {
      schedule: schedule(targetsPlaceholder(SOURCE_A, 3, "reconhecer", "unmet"), "2026-12-05T12:00:00.000Z"),
    });
    const dueChapter = saveTarget(SOURCE_A, 4, "reconhecer", "met", {
      met: true,
      schedule: schedule(targetsPlaceholder(SOURCE_A, 4, "reconhecer", "met"), "2026-11-29T10:00:00.000Z"),
    });
    saveTarget(SOURCE_A, 4, "reconhecer", "unmet");
    saveTarget(SOURCE_A, 4, "aplicar", "unmet");
    saveTarget(SOURCE_A, 5, "reconhecer", "met", { met: true });
    saveTarget(SOURCE_A, 5, "aplicar", "met", { met: true });
    saveTarget(SOURCE_A, 5, "relacionar", "unmet", {
      schedule: schedule(targetsPlaceholder(SOURCE_A, 5, "relacionar", "unmet"), "2026-11-28T10:00:00.000Z"),
    });
    saveTarget(SOURCE_A, 6, "reconhecer", "met", { met: true });
    saveTarget(SOURCE_A, 6, "aplicar", "met", { met: true });
    saveTarget(SOURCE_A, 6, "relacionar", "met", { met: true });
    saveTarget(SOURCE_A, 8, "reconhecer", "archived", {
      schedule: schedule(targetsPlaceholder(SOURCE_A, 8, "reconhecer", "archived"), "2026-11-20T10:00:00.000Z", true),
    });

    // Material B: two chapters, all three categories complete (concluded).
    for (const ord of [1, 2]) {
      for (const category of ["reconhecer", "aplicar", "relacionar"]) {
        saveTarget(SOURCE_B, ord, category, "met", {
          met: true,
          ...(ord === 1 && category === "reconhecer"
            ? {
                attempts: [
                  attempt(
                    "attempt-b-last",
                    "session-b-last",
                    targetsPlaceholder(SOURCE_B, ord, category, "met"),
                    "2026-11-30T09:00:00.000Z",
                  ),
                ],
              }
            : {}),
        });
      }
    }

    const algoritmo = concursoTarget("enade-2026", "algoritmos");
    const redes = concursoTarget("enade-2026", "redes");
    targets.push(algoritmo, redes);
    learner.save(exercise("session-algoritmo", algoritmo, { met: true }));
    learner.save(exercise("session-redes", redes));
    void dueChapter;
  } finally {
    learner.close();
  }

  const evidence = new SqliteEvidenceStore(paths.evidenceDb);
  try {
    evidence.addSource({
      sourceId: SOURCE_A,
      hash: "hash-a",
      role: "primary",
      authority: 1,
      lineage: "independent",
      title: TITLE_A,
      pages: 120,
    });
    evidence.setChapters(SOURCE_A, [
      { ord: 1, title: "CONTENTS", startPage: 1, endPage: 4, origin: "manual" },
      { ord: 2, title: "Vetores e cinemática", startPage: 5, endPage: 24, origin: "manual" },
      { ord: 3, title: "Leis de Newton", startPage: 25, endPage: 44, origin: "manual" },
      { ord: 4, title: "Imperfeições nos sólidos", startPage: 45, endPage: 64, origin: "manual" },
      { ord: 5, title: "Dinâmica dos fluidos", startPage: 65, endPage: 84, origin: "manual" },
      { ord: 6, title: "Termodinâmica", startPage: 85, endPage: 104, origin: "manual" },
      { ord: 7, title: "PREFACE", startPage: 105, endPage: 112, origin: "manual" },
      { ord: 8, title: "INDEX", startPage: 113, endPage: 120, origin: "manual" },
    ]);
    evidence.addSource({
      sourceId: SOURCE_B,
      hash: "hash-b",
      role: "primary",
      authority: 1,
      lineage: "independent",
      title: TITLE_B,
      pages: 80,
    });
    evidence.setChapters(SOURCE_B, [
      { ord: 1, title: "Limites", startPage: 1, endPage: 40, origin: "manual" },
      { ord: 2, title: "Derivadas", startPage: 41, endPage: 80, origin: "manual" },
    ]);
    evidence.addSource({
      sourceId: SOURCE_C,
      hash: "hash-c",
      role: "primary",
      authority: 1,
      lineage: "independent",
      title: TITLE_C,
      pages: 50,
    });
    evidence.addProfile({
      profileId: "enade-2026",
      title: "ENADE 2026 — Engenharia de Computação",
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
    catalog: { targets, courses: [] },
    now: NOW,
    timeZone: "UTC",
  }) as ProgressView;

  return {
    paths,
    targets,
    view,
    cleanup(): void {
      rmSync(dataDir, { recursive: true, force: true });
    },
  };
}

function targetsPlaceholder(sourceId: string, ord: number, category: string, suffix: string): Target {
  return readingTarget(sourceId, ord, category, suffix);
}

function readBooks(fixture: Fixture): ProgressoBook[] {
  const learner = new DatabaseSync(fixture.paths.learnerDb, { readOnly: true });
  const evidence = new DatabaseSync(fixture.paths.evidenceDb, { readOnly: true });
  try {
    return progressoEstudo(evidence, learner, fixture.targets, NOW);
  } finally {
    learner.close();
    evidence.close();
  }
}

function setup(hash: string): DomShim {
  const dom = createDom({ href: PAGE_HREF, hash });
  installDom(dom);
  return dom;
}

async function loadProgresso(): Promise<ProgressoModule> {
  return (await import(PROGRESSO_URL)) as ProgressoModule;
}

function allNodes(root: ShimElement): ShimElement[] {
  return [root, ...root.children.flatMap(allNodes)];
}

function byClass(root: ShimElement, className: string): ShimElement[] {
  return allNodes(root).filter((node) => node.classList.contains(className));
}

function visibleText(node: ShimElement): string {
  if (node.hidden) return "";
  if (node.tag.toLowerCase() === "details" && node.open !== true) {
    const summary = node.children.find((child) => child.tag.toLowerCase() === "summary");
    return summary === undefined ? "" : visibleText(summary);
  }
  if (node.children.length === 0) return node.textContent;
  return node.children.map(visibleText).join(" ");
}

function click(node: ShimElement): void {
  node.dispatchEvent({ type: "click" });
}

function chipByLabel(root: ShimElement, label: string): ShimElement {
  const found = byClass(root, "choice-chip").find((node) => node.textContent.trim() === label);
  assert.ok(found !== undefined, `missing chip '${label}'`);
  return found;
}

function rowWithTitle(root: ShimElement, title: string): ShimElement {
  const found = byClass(root, "progress-material-row").find((row) => visibleText(row).includes(title));
  assert.ok(found !== undefined, `missing material row '${title}'`);
  return found;
}

function visibleRowTitles(root: ShimElement): string[] {
  return byClass(root, "progress-material-row")
    .filter((row) => {
      let parent = row.parentNode;
      while (parent !== null) {
        if (parent.hidden) return false;
        if (parent.tag.toLowerCase() === "details" && parent.open !== true) return false;
        parent = parent.parentNode;
      }
      return true;
    })
    .map((row) => byClass(row, "progress-material-title")[0]?.textContent ?? "");
}

describe("S-258 — Progresso V3.8", () => {
  it("chapterStage covers sem_perguntas, nao_iniciado, em_andamento and the three stages", () => {
    const progress = (reconhecer: [number, number], aplicar: [number, number], relacionar: [number, number]) => ({
      reconhecer: { met: reconhecer[0], total: reconhecer[1] },
      aplicar: { met: aplicar[0], total: aplicar[1] },
      relacionar: { met: relacionar[0], total: relacionar[1] },
    });

    assert.equal(chapterStage(progress([0, 0], [0, 0], [0, 0])), "sem_perguntas");
    assert.equal(chapterStage(progress([0, 2], [0, 1], [0, 0])), "nao_iniciado");
    assert.equal(chapterStage(progress([1, 2], [1, 1], [0, 1])), "em_andamento");
    assert.equal(chapterStage(progress([2, 2], [1, 2], [0, 1])), "reconhecer");
    assert.equal(chapterStage(progress([2, 2], [0, 0], [0, 0])), "reconhecer");
    assert.equal(chapterStage(progress([2, 2], [2, 2], [0, 1])), "aplicar");
    assert.equal(chapterStage(progress([2, 2], [2, 2], [2, 2])), "relacionar");
  });

  it("progressoEstudo drops front and back matter and numbers main chapters", () => {
    const fixture = makeFixture();
    try {
      const book = readBooks(fixture).find((entry) => entry.sourceId === SOURCE_A);
      assert.ok(book !== undefined);
      assert.deepEqual(
        book.chapters.map((chapter) => chapter.title),
        ["Vetores e cinemática", "Leis de Newton", "Imperfeições nos sólidos", "Dinâmica dos fluidos", "Termodinâmica"],
        "CONTENTS, PREFACE and INDEX are dropped",
      );
      assert.deepEqual(
        book.chapters.map((chapter) => chapter.number),
        [1, 2, 3, 4, 5],
      );
      assert.deepEqual(
        book.chapters.map((chapter) => chapter.ord),
        [2, 3, 4, 5, 6],
        "the stored ord stays for commands",
      );
      assert.equal(book.sourceId, SOURCE_A);
    } finally {
      fixture.cleanup();
    }
  });

  it("progressoEstudo uses the Biblioteca title, never the source id, when a title exists", () => {
    const fixture = makeFixture();
    try {
      const book = readBooks(fixture).find((entry) => entry.sourceId === SOURCE_A);
      assert.ok(book !== undefined);
      assert.equal(book.title, TITLE_A);
      assert.notEqual(book.title, SOURCE_A);
    } finally {
      fixture.cleanup();
    }
  });

  it("progressoEstudo counts due reviews per material and per chapter", () => {
    const fixture = makeFixture();
    try {
      const books = readBooks(fixture);
      const book = books.find((entry) => entry.sourceId === SOURCE_A);
      assert.ok(book !== undefined);
      assert.equal(book.dueCount, 2, "only the two due, non-archived reviews count");
      assert.equal(book.chapters[0]?.dueCount, 0);
      assert.equal(book.chapters[1]?.dueCount, 0, "the future review is not due yet");
      assert.equal(book.chapters[2]?.dueCount, 1);
      assert.equal(book.chapters[3]?.dueCount, 1);
      assert.equal(book.chapters[4]?.dueCount, 0);
      assert.equal(books.find((entry) => entry.sourceId === SOURCE_B)?.dueCount, 0);
    } finally {
      fixture.cleanup();
    }
  });

  it("the tab bar has six tabs and Visão geral is the default", async () => {
    const fixture = makeFixture();
    try {
      const dom = setup("#/progresso");
      const progresso = await loadProgresso();
      const body = dom.document.createElement("div");
      progresso.renderProgress(fixture.view, body, () => {});

      const tabs = byClass(body, "tab");
      assert.deepEqual(
        tabs.map((tab) => tab.textContent),
        ["Visão geral", "Estudo", "Concursos", "Padrões que se repetem", "Mapa", "Uso e custo"],
      );
      assert.equal(tabs[0]?.getAttribute("aria-current"), "page", "Visão geral is active by default");
      assert.match(visibleText(body), /materiais · .* em aplicar ou além · .* para relembrar/);

      dom.window.location.hash = "#/progresso/geral";
      const geral = dom.document.createElement("div");
      progresso.renderProgress(fixture.view, geral, () => {});
      assert.equal(byClass(geral, "tab")[0]?.getAttribute("aria-current"), "page");
      assert.match(visibleText(geral), /Uso do modelo neste mês: US\$ 0,00/);
    } finally {
      fixture.cleanup();
    }
  });

  it("old progresso hashes still render with a back link", async () => {
    const fixture = makeFixture();
    try {
      const progresso = await loadProgresso();
      const pages: [string, RegExp][] = [
        ["provas", /Desempenho em simulados por habilidade/],
        ["cobertura", /Cobertura/],
        ["portfolio", /Portfólio/],
        ["rubricas", /Correções automáticas/],
      ];
      for (const [tab, content] of pages) {
        const dom = setup(`#/progresso/${tab}`);
        const body = dom.document.createElement("div");
        progresso.renderProgress(fixture.view, body, () => {});
        const text = visibleText(body);
        assert.match(text, content, `#/progresso/${tab} renders its page`);
        const back = allNodes(body).find(
          (node) => node.tag.toLowerCase() === "a" && node.textContent.trim() === "← Visão geral",
        );
        assert.ok(back !== undefined, `#/progresso/${tab} has a back link`);
        assert.equal(back.getAttribute("href"), "#/progresso");
      }
    } finally {
      fixture.cleanup();
    }
  });

  it("each material row shows one strip cell per main chapter with an aria-label", async () => {
    const fixture = makeFixture();
    try {
      const dom = setup("#/progresso/estudo");
      const progresso = await loadProgresso();
      const body = dom.document.createElement("div");
      progresso.renderProgress(fixture.view, body, () => {});

      const row = rowWithTitle(body, TITLE_A);
      const cells = byClass(row, "progress-strip-cell");
      assert.equal(cells.length, 5, "one cell per main chapter");
      const dueCell = cells[2];
      assert.ok(dueCell !== undefined);
      assert.equal(
        dueCell.getAttribute("aria-label"),
        "Cap. 3 · Imperfeições nos sólidos · em andamento · 1 para relembrar",
      );
      assert.equal(dueCell.getAttribute("title"), dueCell.getAttribute("aria-label"));
      assert.match(visibleText(row), /2 de 5 capítulos em aplicar ou além/);
      assert.match(visibleText(row), /2 para relembrar/);
      assert.match(visibleText(row), /Ver capítulos/);
    } finally {
      fixture.cleanup();
    }
  });

  it("a due chapter is marked by a ring class, not a different stage colour", async () => {
    const fixture = makeFixture();
    try {
      const dom = setup("#/progresso/estudo");
      const progresso = await loadProgresso();
      const body = dom.document.createElement("div");
      progresso.renderProgress(fixture.view, body, () => {});

      const row = rowWithTitle(body, TITLE_A);
      const cells = byClass(row, "progress-strip-cell");
      const dueCell = cells[2];
      assert.ok(dueCell !== undefined);
      assert.ok(dueCell.classList.contains("stage-em_andamento"), "the stage class stays");
      assert.ok(dueCell.classList.contains("due-ring"), "the due mark is a ring class");
      assert.equal(
        cells.filter((cell) => cell.classList.contains("stage-em_andamento")).length,
        1,
        "the ring never changes the stage",
      );
      assert.equal(cells[1]?.classList.contains("due-ring"), false);
    } finally {
      fixture.cleanup();
    }
  });

  it("sort and filter chips reorder and filter the rows; finished materials start collapsed", async () => {
    const fixture = makeFixture();
    try {
      const dom = setup("#/progresso/estudo");
      const progresso = await loadProgresso();
      const body = dom.document.createElement("div");
      progresso.renderProgress(fixture.view, body, () => {});

      assert.deepEqual(visibleRowTitles(body), [TITLE_A, TITLE_C], "Recentes puts A before C; B is collapsed");
      const finished = byClass(body, "progress-finished")[0];
      assert.ok(finished !== undefined);
      assert.equal(finished.open, false, "finished materials start collapsed");
      assert.match(visibleText(finished), /1 materiais concluídos/);

      click(chipByLabel(body, "Menos avanço"));
      assert.deepEqual(visibleRowTitles(body), [TITLE_C, TITLE_A]);

      click(chipByLabel(body, "Mais para relembrar"));
      assert.deepEqual(visibleRowTitles(body), [TITLE_A, TITLE_C]);

      click(chipByLabel(body, "Concluídos"));
      assert.deepEqual(visibleRowTitles(body), [TITLE_B]);

      click(chipByLabel(body, "Em andamento"));
      assert.deepEqual(visibleRowTitles(body), [TITLE_A]);

      click(chipByLabel(body, "Não iniciados"));
      assert.deepEqual(visibleRowTitles(body), [TITLE_C]);

      click(chipByLabel(body, "Todos"));
      assert.deepEqual(visibleRowTitles(body), [TITLE_A, TITLE_C]);
    } finally {
      fixture.cleanup();
    }
  });

  it("the material detail shows three bars per chapter and ainda sem perguntas instead of 0/0", async () => {
    const fixture = makeFixture();
    try {
      const dom = setup(`#/progresso/estudo/${SOURCE_A}`);
      const progresso = await loadProgresso();
      const body = dom.document.createElement("div");
      progresso.renderProgress(fixture.view, body, () => {});

      const text = visibleText(body);
      assert.match(text, new RegExp(TITLE_A));
      const back = allNodes(body).find(
        (node) => node.tag.toLowerCase() === "a" && node.textContent.trim() === "← Estudo",
      );
      assert.equal(back?.getAttribute("href"), "#/progresso/estudo");

      const rows = byClass(body, "progress-detail-chapter");
      assert.equal(rows.length, 5);
      const emptyRow = rows[0];
      assert.ok(emptyRow !== undefined);
      assert.match(visibleText(emptyRow), /ainda sem perguntas/);
      assert.equal(visibleText(emptyRow).split("ainda sem perguntas").length - 1, 1);
      assert.equal(byClass(emptyRow, "progress-chapter-bar").length, 0);

      const chapter3 = rows[2];
      assert.ok(chapter3 !== undefined);
      const chapter3Text = visibleText(chapter3);
      assert.match(chapter3Text, /Cap\. 3/);
      assert.match(chapter3Text, /Imperfeições nos sólidos/);
      assert.match(chapter3Text, /reconhecer/);
      assert.match(chapter3Text, /1 de 2/);
      assert.match(chapter3Text, /—/);
      assert.match(chapter3Text, /1 para relembrar/);
      assert.equal(byClass(chapter3, "progress-chapter-bar").length, 2);
      assert.equal(byClass(chapter3, "progress-detail-category").length, 1);
      assert.doesNotMatch(text, /0\/0/);
    } finally {
      fixture.cleanup();
    }
  });

  it("an unknown material shows Material não encontrado", async () => {
    const fixture = makeFixture();
    try {
      const dom = setup("#/progresso/estudo/missing-material");
      const progresso = await loadProgresso();
      const body = dom.document.createElement("div");
      progresso.renderProgress(fixture.view, body, () => {});

      const text = visibleText(body);
      assert.match(text, /Material não encontrado/);
      const back = allNodes(body).find(
        (node) => node.tag.toLowerCase() === "a" && node.textContent.trim() === "← Estudo",
      );
      assert.ok(back !== undefined);
      assert.equal(back.getAttribute("href"), "#/progresso/estudo");
    } finally {
      fixture.cleanup();
    }
  });

  it("Visão geral never shows nada registrado and lists only non-zero portfolio counters", async () => {
    const fixture = makeFixture();
    try {
      const dom = setup("#/progresso");
      const progresso = await loadProgresso();
      const view = {
        ...fixture.view,
        portfolio: {
          counts: [
            {
              countId: "investigations:closed",
              label: "investigações encerradas",
              value: 2,
              evidence: [],
            },
            {
              countId: "diagnosis:sem_modelo",
              label: "diagnósticos registrados: sem_modelo",
              value: 0,
              evidence: [],
            },
          ],
          closed: [],
        },
      } as unknown as ProgressView;
      const body = dom.document.createElement("div");
      progresso.renderProgress(view, body, () => {});
      const text = visibleText(body);

      assert.doesNotMatch(text, /nada registrado/i);
      assert.match(text, /investigações encerradas: 2/);
      assert.doesNotMatch(text, /sem_modelo/);
      assert.doesNotMatch(text, /não sabia o conceito: 0/);
      assert.match(text, /nada ainda/);
      assert.match(text, /Uso do modelo neste mês: US\$ 0,00/);
    } finally {
      fixture.cleanup();
    }
  });

  it("no visible text in Progresso contains 0/0 or a raw source id", async () => {
    const fixture = makeFixture();
    try {
      const progresso = await loadProgresso();
      const hashes = [
        "#/progresso",
        "#/progresso/estudo",
        `#/progresso/estudo/${SOURCE_A}`,
        "#/progresso/concursos",
        "#/progresso/padroes",
        "#/progresso/uso",
      ];
      for (const hash of hashes) {
        const dom = setup(hash);
        const body = dom.document.createElement("div");
        progresso.renderProgress(fixture.view, body, () => {});
        const text = visibleText(body);
        assert.doesNotMatch(text, /0\/0/, `${hash} has no 0/0`);
        for (const sourceId of [SOURCE_A, SOURCE_B, SOURCE_C]) {
          assert.equal(text.includes(sourceId), false, `${hash} never shows the raw source id ${sourceId}`);
        }
      }
    } finally {
      fixture.cleanup();
    }
  });
});
