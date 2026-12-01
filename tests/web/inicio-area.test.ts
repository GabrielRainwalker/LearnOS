/**
 * S-147 — the Início screen.
 *
 * The area module is a plain ES module, so the test drives it with a tiny fake
 * document (the same style as `tests/web/biblioteca-area.test.ts`). The data
 * comes from the read-only `inicio` view built from a real profile.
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
import { type InicioView, loadView } from "../../web/views.ts";

interface FakeNode {
  tag: string;
  className: string;
  textContent: string;
  href: string;
  value: string;
  type: string;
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

interface InicioModule {
  renderInicio(view: InicioView, body: FakeNode, onCommand: (command: string) => void, doc?: FakeDocument): void;
}

const INICIO_URL = new URL("../../web/public/areas/inicio.js", import.meta.url).href;
const NOW = new Date("2026-11-30T12:00:00.000Z");

function fakeNode(tag: string): FakeNode {
  return {
    tag,
    className: "",
    textContent: "",
    href: "",
    value: "",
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

function textOf(node: FakeNode): string {
  return [node.textContent, ...node.children.map(textOf)].join(" ");
}

function allNodes(node: FakeNode): FakeNode[] {
  return [node, ...node.children.flatMap(allNodes)];
}

function buttonByText(root: FakeNode, label: string): FakeNode {
  const found = allNodes(root).find((node) => node.tag === "button" && node.textContent === label);
  assert.ok(found !== undefined, `missing button '${label}'`);
  return found;
}

async function loadInicio(): Promise<InicioModule> {
  return (await import(INICIO_URL)) as InicioModule;
}

function requiredTarget(targets: readonly Target[], targetId: string): Target {
  const target = targets.find((candidate) => candidate.targetId === targetId);
  assert.ok(target, `catalog target '${targetId}'`);
  return target;
}

function exercise(
  sessionId: string,
  target: Target,
  overrides: {
    slots?: ExerciseState["slots"];
    schedule?: ExerciseState["schedule"];
  } = {},
): ExerciseState {
  return {
    sessionId,
    target,
    phase: "ClosedAttempt",
    sourceVisibility: "hidden",
    hintLevel: "none",
    currentItem: { itemId: target.targetId, publicParameters: target.publicParameters, kind: "original" },
    attempts: [],
    slots: overrides.slots ?? [],
    violations: [],
    lastDiagnosis: null,
    schedule: overrides.schedule ?? null,
    itemTainted: false,
    retrievalSessionId: null,
    rejectionStreak: 0,
    mode: "study",
    deadlineAt: null,
    submittedAt: null,
  };
}

function makeFixture(): { paths: ProfilePaths; cleanup(): void } {
  const dataDir = mkdtempSync(join(tmpdir(), "learning-os-inicio-"));
  const paths = profilePaths(dataDir, "default");
  ensureProfile(paths);

  const catalog = loadCatalogSet();
  const dueTarget = requiredTarget(catalog.targets, "adicao-tres-grupos");
  const metTarget = requiredTarget(catalog.targets, "adicao-tres-grupos-02");

  const learner = new SqliteLearnerStore(paths.learnerDb);
  try {
    // Monday is the routine day; Tuesday is a one-day exception with no study.
    learner.setRoutine({
      timeZone: "UTC",
      week: {
        1: [{ start: "19:00", end: "21:00" }],
        2: [{ start: "19:00", end: "20:30" }],
      },
    });
    learner.setRoutineException({ date: "2026-12-01", slots: [] });
    learner.save(
      exercise("s-met", metTarget, {
        slots: [
          {
            targetId: metTarget.targetId,
            slot: "closed_production",
            attemptId: "a-met",
            filledAt: "2026-11-29T10:00:00.000Z",
          },
        ],
      }),
    );
    learner.save(
      exercise("s-due", dueTarget, {
        schedule: {
          targetId: dueTarget.targetId,
          question: "Some os grupos 5, 7 e 2.",
          dueAt: "2026-11-30T10:00:00.000Z",
          retrievals: 0,
          archived: false,
        },
      }),
    );
  } finally {
    learner.close();
  }

  const evidence = new SqliteEvidenceStore(paths.evidenceDb);
  try {
    evidence.addProfile({
      profileId: "enade-2026",
      title: "ENADE 2026 · Eng. Computação",
      board: "ENADE",
      year: 2026,
      durationMinutes: 240,
      optionsPerQuestion: 5,
      sections: [{ id: "objetiva", label: "Objetiva", kind: "multiple_choice", count: 10 }],
      knowledge: [
        { skill: "bragg-law", label: "Lei de Bragg" },
        { skill: "adicao-com-reagrupamento", label: "Adição com reagrupamento" },
      ],
    });
  } finally {
    evidence.close();
  }

  return {
    paths,
    cleanup(): void {
      rmSync(dataDir, { recursive: true, force: true });
    },
  };
}

function emptyView(): InicioView {
  return {
    area: "inicio",
    date: "2026-11-30",
    dateLabel: "segunda, 30 de novembro",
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
    week: [],
    actions: [],
  };
}

describe("S-147 — Início area", () => {
  it("the inicio view shows the plan, the concurso and the week", async () => {
    const fixture = makeFixture();
    try {
      const view = loadView(fixture.paths, "inicio", { now: NOW, timeZone: "UTC" }) as InicioView;
      assert.equal(view.area, "inicio");
      assert.equal(view.date, "2026-11-30");
      assert.equal(view.minutesAvailable, 120);
      assert.deepEqual(
        view.plan.map((block) => block.kind),
        ["review", "concurso", "continue"],
        "the plan follows review → concurso → continue",
      );
      assert.equal(view.concurso?.profileId, "enade-2026");
      assert.equal(view.concurso?.weakest.label, "Lei de Bragg");
      assert.equal(view.week.find((day) => day.date === "2026-12-01")?.exception, true);

      const inicio = await loadInicio();
      const body = fakeNode("div");
      inicio.renderInicio(view, body, () => {}, fakeDocument());
      const text = textOf(body);

      assert.match(text, /Início|Boa tarde/);
      assert.match(text, /Hoje ·/);
      assert.match(text, /Revisão/);
      assert.match(text, /ENADE 2026/);
      assert.match(text, /mais fraco: Lei de Bragg/);
      assert.match(text, /Esta semana/);
      assert.match(text, /ter.*(exceção|sem estudo)/);
    } finally {
      fixture.cleanup();
    }
  });

  it("Hoje não vou estudar sends /hoje off", async () => {
    const inicio = await loadInicio();
    const body = fakeNode("div");
    const commands: string[] = [];

    inicio.renderInicio(emptyView(), body, (command) => commands.push(command), fakeDocument());
    buttonByText(body, "Hoje não vou estudar").dispatch("click");

    assert.deepEqual(commands, ["/hoje off"]);
  });
});
