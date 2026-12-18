/**
 * S-224 — Início: an Agora card that names one next step, the real week from
 * the learner store, a routine invitation when none exists and no demo content.
 */
import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, it } from "node:test";

import type { Attempt, ExerciseState, Target } from "../../src/core/types.ts";
import { loadCatalogSet } from "../../src/packs/catalog.ts";
import { SqliteEvidenceStore } from "../../src/state/evidence-store.ts";
import { SqliteLearnerStore } from "../../src/state/learner-store.ts";
import { ensureProfile, type ProfilePaths, profilePaths } from "../../src/state/profiles.ts";
import { type InicioView, loadView } from "../../web/views.ts";
import { assertDesignRules } from "./helpers/design-rules.ts";

interface FakeNode {
  tag: string;
  className: string;
  textContent: string;
  href: string;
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
  dispatch(type: string): void;
  remove(): void;
}

interface FakeDocument {
  createElement(tag: string): FakeNode;
}

interface InicioModule {
  renderInicio(view: InicioView, body: FakeNode, onCommand: (command: string) => void, doc?: FakeDocument): void;
}

const INICIO_URL = new URL("../../web/public/areas/inicio.js", import.meta.url).href;
const INICIO_CSS = new URL("../../web/public/areas/inicio.css", import.meta.url);
const APP_CSS = new URL("../../web/public/app.css", import.meta.url);
const NOW = new Date("2026-12-02T15:00:00.000Z");

function fakeNode(tag: string): FakeNode {
  return {
    tag,
    className: "",
    textContent: "",
    href: "",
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
    dispatch(type: string): void {
      for (const listener of this.listeners[type] ?? []) listener();
    },
    remove(): void {},
  };
}

function fakeDocument(): FakeDocument {
  return {
    createElement(tag: string): FakeNode {
      return fakeNode(tag);
    },
  };
}

function allNodes(root: FakeNode): FakeNode[] {
  return [root, ...root.children.flatMap(allNodes)];
}

function hasClass(node: FakeNode, name: string): boolean {
  return node.className.split(/\s+/).includes(name);
}

function byClass(root: FakeNode, name: string): FakeNode[] {
  return allNodes(root).filter((node) => hasClass(node, name));
}

function textOf(node: FakeNode): string {
  return [node.textContent, ...node.children.map(textOf)].filter((part) => part.length > 0).join(" ");
}

async function loadInicio(): Promise<InicioModule> {
  return (await import(INICIO_URL)) as InicioModule;
}

function readingTarget(overrides: Partial<Target> = {}): Target {
  return {
    targetId: "livro-a-cap1-reconhecer",
    statement: "Reconhecer os conceitos do capítulo 1: Movimento",
    domainId: "reading.generic",
    domainVersion: "1.0.0",
    retention: "consultar",
    requiredSlots: ["closed_production"],
    hiddenCues: [],
    publicParameters: { sourceId: "livro-a", chapterOrd: 1, category: "reconhecer", itemId: "livro-a-cap1-1" },
    ...overrides,
  };
}

function attempt(
  attemptId: string,
  sessionId: string,
  target: Target,
  createdAt: string,
  retrievalSessionId?: string,
): Attempt {
  return {
    attemptId,
    targetId: target.targetId,
    sessionId,
    phase: "ClosedAttempt",
    itemId: target.targetId,
    production: "resposta",
    values: {},
    sourceVisibility: "hidden",
    hintLevel: "none",
    createdAt,
    ...(retrievalSessionId === undefined ? {} : { retrievalSessionId }),
  };
}

function exerciseState(
  sessionId: string,
  target: Target,
  attempts: Attempt[] = [],
  overrides: Partial<ExerciseState> = {},
): ExerciseState {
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
    ...overrides,
  };
}

interface Fixture {
  paths: ProfilePaths;
  catalog: ReturnType<typeof loadCatalogSet>;
  learner<T>(work: (store: SqliteLearnerStore) => T): T;
  evidence<T>(work: (store: SqliteEvidenceStore) => T): T;
  view(): InicioView;
  cleanup(): void;
}

function makeFixture(): Fixture {
  const dataDir = mkdtempSync(join(tmpdir(), "learning-os-inicio-v36-"));
  const paths = profilePaths(dataDir, "default");
  ensureProfile(paths);
  const catalog = loadCatalogSet();
  catalog.targets.push(readingTarget());
  new SqliteLearnerStore(paths.learnerDb).close();
  new SqliteEvidenceStore(paths.evidenceDb).close();

  return {
    paths,
    catalog,
    learner<T>(work: (store: SqliteLearnerStore) => T): T {
      const store = new SqliteLearnerStore(paths.learnerDb);
      try {
        return work(store);
      } finally {
        store.close();
      }
    },
    evidence<T>(work: (store: SqliteEvidenceStore) => T): T {
      const store = new SqliteEvidenceStore(paths.evidenceDb);
      try {
        return work(store);
      } finally {
        store.close();
      }
    },
    view(): InicioView {
      return loadView(paths, "inicio", { now: NOW, timeZone: "UTC", catalog }) as InicioView;
    },
    cleanup(): void {
      rmSync(dataDir, { recursive: true, force: true });
    },
  };
}

function viewFixture(overrides: Partial<InicioView> = {}): InicioView {
  return {
    area: "inicio",
    date: "2026-12-02",
    dateLabel: "quarta, 2 de dezembro",
    greeting: "Boa tarde",
    routine: {
      timeZone: "UTC",
      minutes: 120,
      slots: [{ start: "19:00", end: "21:00" }],
      exception: false,
      label: "19:00–21:00",
    },
    plan: [],
    plannedMinutes: 0,
    minutesAvailable: 120,
    concurso: null,
    resume: null,
    week: [
      {
        date: "2026-11-30",
        weekday: 1,
        minutes: 0,
        exception: false,
        label: "seg",
        note: null,
        attempts: 0,
        reviewsDone: false,
        isToday: false,
      },
      {
        date: "2026-12-01",
        weekday: 2,
        minutes: 0,
        exception: false,
        label: "ter",
        note: null,
        attempts: 0,
        reviewsDone: false,
        isToday: false,
      },
      {
        date: "2026-12-02",
        weekday: 3,
        minutes: 0,
        exception: false,
        label: "qua",
        note: null,
        attempts: 0,
        reviewsDone: false,
        isToday: true,
      },
    ],
    actions: [],
    trainingInProgress: false,
    dueCount: 0,
    lastMaterial: null,
    ...overrides,
  };
}

function primaryAction(body: FakeNode): FakeNode {
  const agora = byClass(body, "inicio-agora")[0];
  assert.ok(agora !== undefined, "the Agora card is rendered");
  const primary = allNodes(agora).find(
    (node) => hasClass(node, "btn--primary") || (hasClass(node, "area-action") && hasClass(node, "primary")),
  );
  assert.ok(primary !== undefined, "the Agora card has one primary action");
  return primary;
}

describe("S-224 — Início V3.7", () => {
  it("the area follows the V3.7 tokens: serif page title, hairline lists, at most one primary button per block", async () => {
    const css = readFileSync(INICIO_CSS, "utf8");
    const appCss = readFileSync(APP_CSS, "utf8");
    assert.doesNotMatch(css, /#[0-9a-fA-F]{3,8}\b/, "the area CSS has no raw colours");
    assert.match(css, /var\(--rule\)/, "hairlines use the rule token");
    assert.match(css, /var\(--font-serif\)/, "titles use the serif token");
    assert.match(css, /var\(--space-\d\)/, "spacing uses the scale tokens");
    assert.match(css, /\.inicio-block[^{]*\{[^}]*border-top:\s*1px solid var\(--rule\)/, "list rows are hairlines");
    assert.match(appCss, /header h1\s*\{[^}]*font-family:\s*var\(--font-serif\)/, "the page title is serif");
    assert.match(appCss, /header h1\s*\{[^}]*font-size:\s*var\(--text-title\)/, "the page title uses the title scale");

    const inicio = await loadInicio();
    const body = fakeNode("div");
    inicio.renderInicio(
      viewFixture({
        concurso: {
          profileId: "enade-2026",
          title: "ENADE 2026 · Eng. Computação",
          studied: 7,
          total: 20,
          percent: 0.35,
          weakest: { label: "Lei de Bragg", targetId: null, percent: 0.31, skill: "bragg-law" },
          actions: [
            {
              label: "treinar o mais fraco",
              command: "/exam --profile enade-2026 --skills bragg-law --n 10 --diagnostic",
            },
          ],
        },
      }),
      body,
      () => {},
      fakeDocument(),
    );
    for (const card of byClass(body, "card")) {
      const primaries = allNodes(card).filter(
        (node) => hasClass(node, "btn--primary") || (hasClass(node, "area-action") && hasClass(node, "primary")),
      );
      assert.ok(primaries.length <= 1, "at most one primary button per block");
    }
  });

  it("the Agora card picks training, then reviews, then the last material, then the library", async () => {
    const inicio = await loadInicio();
    const doc = fakeDocument();

    const material = {
      sourceId: "livro-calculo",
      title: "Cálculo",
      chapter: { ord: 4, title: "Integrais" },
      progress: { met: 1, total: 3 },
      sessionId: "s-calculo",
      reviewsToday: 0,
      lastStudiedAt: "2026-12-02T10:00:00.000Z",
    };

    const training = fakeNode("div");
    const commands: string[] = [];
    inicio.renderInicio(
      viewFixture({ trainingInProgress: true, dueCount: 3, lastMaterial: material }),
      training,
      (command) => commands.push(command),
      doc,
    );
    assert.equal(primaryAction(training).textContent, "continuar treino");
    primaryAction(training).dispatch("click");
    assert.deepEqual(commands, ["/exam next"]);

    const reviews = fakeNode("div");
    inicio.renderInicio(
      viewFixture({ trainingInProgress: false, dueCount: 3, lastMaterial: material }),
      reviews,
      () => {},
      doc,
    );
    assert.equal(primaryAction(reviews).textContent, "fazer as revisões (3)");
    assert.equal(primaryAction(reviews).href, "#/revisoes");

    const materialBody = fakeNode("div");
    inicio.renderInicio(
      viewFixture({ trainingInProgress: false, dueCount: 0, lastMaterial: material }),
      materialBody,
      () => {},
      doc,
    );
    assert.equal(primaryAction(materialBody).textContent, "continuar Cálculo · cap. 4");
    assert.equal(primaryAction(materialBody).href, "#/estudar/livro-calculo");

    const library = fakeNode("div");
    inicio.renderInicio(viewFixture(), library, () => {}, doc);
    assert.equal(primaryAction(library).textContent, "escolher o que estudar");
    assert.equal(primaryAction(library).href, "#/biblioteca");

    for (const body of [training, reviews, materialBody, library]) {
      const secondary = byClass(body, "inicio-secondary-link");
      assert.ok(secondary.length <= 2, "at most two quiet secondary links below the primary action");
      assert.ok(
        secondary.every((node) => hasClass(node, "btn--quiet")),
        "secondary links stay quiet",
      );
    }
  });

  it("no demo target appears on Início", async () => {
    const fixture = makeFixture();
    try {
      const catalog = fixture.catalog;
      const demo = catalog.targets.find((target) => target.targetId === "adicao-tres-grupos");
      const real = catalog.targets.find((target) => target.targetId === "livro-a-cap1-reconhecer");
      assert.ok(demo !== undefined && real !== undefined, "fixture targets exist");
      fixture.learner((store) => {
        store.save(exerciseState("s-demo", demo, [attempt("a-demo", "s-demo", demo, "2026-12-01T10:00:00.000Z")]));
        store.save(exerciseState("s-real", real, [attempt("a-real", "s-real", real, "2026-12-02T09:00:00.000Z")]));
      });

      const view = fixture.view();
      assert.equal(view.resume?.targetId, real.targetId, "the resume target is filtered through learnerTargets");
      assert.equal(
        view.plan.some((block) => block.kind === "continue" && block.label.includes("fósforos")),
        false,
      );
      assert.equal(
        view.week.some((day) => (day.attempts ?? 0) > 0),
        true,
      );

      const inicio = await loadInicio();
      const body = fakeNode("div");
      inicio.renderInicio(view, body, () => {}, fakeDocument());
      const text = textOf(body);
      for (const forbidden of [
        "adicao-tres-grupos",
        "Determine o total de fósforos",
        "ponder-bragg-2theta",
        "bragg-derivation",
      ]) {
        assert.equal(text.includes(forbidden), false, `demo content '${forbidden}' is not on Início`);
      }
    } finally {
      fixture.cleanup();
    }
  });

  it("the week strip shows minutes and attempts per day from the store", async () => {
    const fixture = makeFixture();
    try {
      const target = fixture.catalog.targets.find((candidate) => candidate.targetId === "livro-a-cap1-reconhecer");
      assert.ok(target !== undefined);
      fixture.learner((store) => {
        store.save(
          exerciseState("s-monday", target, [
            attempt("a-mon-1", "s-monday", target, "2026-11-30T10:00:00.000Z"),
            attempt("a-mon-2", "s-monday", target, "2026-11-30T10:30:00.000Z", "retrieval-1"),
          ]),
        );
        store.save(
          exerciseState("s-tuesday", target, [
            attempt("a-tue-1", "s-tuesday", target, "2026-12-01T19:00:00.000Z"),
            attempt("a-tue-2", "s-tuesday", target, "2026-12-01T19:20:00.000Z"),
          ]),
        );
      });

      const view = fixture.view();
      assert.equal(view.week.length, 7, "the strip covers the whole current week");
      const monday = view.week.find((day) => day.date === "2026-11-30");
      const tuesday = view.week.find((day) => day.date === "2026-12-01");
      const wednesday = view.week.find((day) => day.date === "2026-12-02");
      assert.ok(monday !== undefined && tuesday !== undefined && wednesday !== undefined);
      assert.equal(monday.minutes, 30, "Monday studied 30 minutes");
      assert.equal(monday.attempts, 2, "Monday made two attempts");
      assert.equal(monday.reviewsDone, true, "Monday did a retrieval");
      assert.equal(tuesday.minutes, 20, "Tuesday studied 20 minutes");
      assert.equal(tuesday.attempts, 2, "Tuesday made two attempts");
      assert.equal(tuesday.reviewsDone, false);
      assert.equal(wednesday.isToday, true, "today is marked");
      assert.equal(wednesday.minutes, 0);

      const inicio = await loadInicio();
      const body = fakeNode("div");
      inicio.renderInicio(view, body, () => {}, fakeDocument());
      const days = byClass(body, "inicio-day");
      const mondayCell = days.find((node) => node.attrs["data-date"] === "2026-11-30");
      const tuesdayCell = days.find((node) => node.attrs["data-date"] === "2026-12-01");
      const wednesdayCell = days.find((node) => node.attrs["data-date"] === "2026-12-02");
      assert.ok(mondayCell !== undefined && tuesdayCell !== undefined && wednesdayCell !== undefined);
      assert.match(textOf(mondayCell), /30 min/);
      assert.match(textOf(mondayCell), /2 tentativas/);
      assert.equal(byClass(mondayCell, "inicio-day-review-dot").length, 1, "a review dot marks days with reviews done");
      assert.match(textOf(tuesdayCell), /20 min/);
      assert.match(textOf(tuesdayCell), /2 tentativas/);
      assert.equal(byClass(tuesdayCell, "inicio-day-review-dot").length, 0);
      assert.equal(hasClass(wednesdayCell, "today"), true, "today is outlined");
      assert.equal(textOf(wednesdayCell).includes("—"), false, "a day with nothing is never a dash");
      assert.ok(byClass(wednesdayCell, "inicio-day-dot").length > 0, "a day with nothing shows an empty dot");
    } finally {
      fixture.cleanup();
    }
  });

  it("without a routine Início invites to define one and hides Hoje é diferente", async () => {
    const inicio = await loadInicio();
    const doc = fakeDocument();
    const body = fakeNode("div");
    inicio.renderInicio(viewFixture({ routine: null, minutesAvailable: 0 }), body, () => {}, doc);
    const text = textOf(body);
    assert.match(text, /Defina sua rotina para eu planejar o dia/);
    const invite = byClass(body, "inicio-routine-invite")[0];
    assert.ok(invite !== undefined, "a short routine invitation is shown");
    const link = allNodes(invite).find(
      (node) => node.href === "#/config/rotina" || node.attrs["href"] === "#/config/rotina",
    );
    assert.ok(link !== undefined, "the invitation links to Configurações › Rotina");
    assert.equal(byClass(body, "inicio-different").length, 0, "Hoje é diferente stays hidden without a routine");

    const withRoutine = fakeNode("div");
    inicio.renderInicio(viewFixture(), withRoutine, () => {}, doc);
    assert.equal(byClass(withRoutine, "inicio-routine-invite").length, 0);
    assert.equal(byClass(withRoutine, "inicio-different").length, 1, "with a routine Hoje é diferente stays");
  });

  it("Início passes the design rules", async () => {
    const inicio = await loadInicio();
    const body = fakeNode("div");
    inicio.renderInicio(
      viewFixture({
        dueCount: 2,
        lastMaterial: {
          sourceId: "livro-calculo",
          title: "Cálculo",
          chapter: { ord: 4, title: "Integrais" },
          progress: { met: 1, total: 3 },
          sessionId: "s-calculo",
          reviewsToday: 1,
          lastStudiedAt: "2026-12-02T10:00:00.000Z",
        },
        concurso: {
          profileId: "enade-2026",
          title: "ENADE 2026 · Eng. Computação",
          studied: 7,
          total: 20,
          percent: 0.35,
          weakest: { label: "Lei de Bragg", targetId: null, percent: 0.31, skill: "bragg-law" },
          actions: [
            {
              label: "treinar o mais fraco",
              command: "/exam --profile enade-2026 --skills bragg-law --n 10 --diagnostic",
            },
            { label: "edital", command: "/concurso show enade-2026" },
          ],
        },
        week: [
          {
            date: "2026-11-30",
            weekday: 1,
            minutes: 30,
            exception: false,
            label: "seg",
            note: null,
            attempts: 2,
            reviewsDone: true,
            isToday: false,
          },
          {
            date: "2026-12-01",
            weekday: 2,
            minutes: 0,
            exception: false,
            label: "ter",
            note: null,
            attempts: 0,
            reviewsDone: false,
            isToday: false,
          },
          {
            date: "2026-12-02",
            weekday: 3,
            minutes: 45,
            exception: false,
            label: "qua",
            note: null,
            attempts: 4,
            reviewsDone: false,
            isToday: true,
          },
        ],
      }),
      body,
      () => {},
      fakeDocument(),
    );
    assert.doesNotThrow(() => assertDesignRules(body, { area: "inicio" }));
  });
});
