/**
 * S-226 — Percursos: one card per course or material path, with progress,
 * the next target and one primary action; demos behind "Mostrar exemplos".
 *
 * The view builder is driven with a small real learner database, and the area
 * module is driven with the same fake DOM the other area tests use.
 */
import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { describe, it } from "node:test";

import type { ExerciseState, Target } from "../../src/core/types.ts";
import type { CatalogSet } from "../../src/packs/catalog.ts";
import { SqliteLearnerStore } from "../../src/state/learner-store.ts";
import { disciplinesView, type PercursosView } from "../../web/views/percursos.ts";
import { assertDesignRules } from "./helpers/design-rules.ts";

interface FakeNode {
  tag: string;
  className: string;
  textContent: string;
  href: string;
  value: string;
  type: string;
  checked: boolean;
  hidden: boolean;
  open: boolean;
  id: string;
  style: Record<string, string>;
  attrs: Record<string, string>;
  children: FakeNode[];
  append(...nodes: FakeNode[]): void;
  replaceChildren(...nodes: FakeNode[]): void;
  setAttribute(name: string, value: string): void;
  getAttribute(name: string): string | null;
  addEventListener(type: string, listener: (event?: unknown) => void): void;
  dispatch(type: string): void;
}

interface FakeDocument {
  createElement(tag: string): FakeNode;
  defaultView?: { localStorage: { getItem(key: string): string | null; setItem(key: string, value: string): void } };
}

interface PercursosModule {
  EXAMPLES_KEY: string;
  renderDisciplines(view: unknown, body: FakeNode, onCommand: (command: string) => void, loadMap?: unknown): void;
}

const PERCURSOS_URL = new URL("../../web/public/areas/percursos.js", import.meta.url).href;
const APP_CSS = new URL("../../web/public/app.css", import.meta.url);
const COMPONENTS_CSS = new URL("../../web/public/components.css", import.meta.url);
const PERCURSOS_CSS = new URL("../../web/public/areas/percursos.css", import.meta.url);

const SOURCE_ID = "an-introduction-to-mechanics";
const SOURCE_TITLE = "An Introduction to Mechanics";

function fakeNode(tag: string): FakeNode {
  return {
    tag,
    className: "",
    textContent: "",
    href: "",
    value: "",
    type: "",
    checked: false,
    hidden: false,
    open: false,
    id: "",
    style: {},
    attrs: {},
    children: [],
    append(...nodes: FakeNode[]): void {
      this.children.push(...nodes);
    },
    replaceChildren(...nodes: FakeNode[]): void {
      this.children = nodes;
    },
    setAttribute(name: string, value: string): void {
      this.attrs[name] = value;
    },
    getAttribute(name: string): string | null {
      return this.attrs[name] ?? (name === "href" && this.href.length > 0 ? this.href : null);
    },
    addEventListener(type: string, listener: (event?: unknown) => void): void {
      const key = `listener:${type}`;
      const map = this as unknown as Record<string, ((event?: unknown) => void)[]>;
      const list = map[key] ?? [];
      list.push(listener);
      map[key] = list;
    },
    dispatch(type: string): void {
      const key = `listener:${type}`;
      const list = (this as unknown as Record<string, ((event?: unknown) => void)[] | undefined>)[key] ?? [];
      for (const listener of list) listener({ type, target: this });
    },
  };
}

function allNodes(node: FakeNode): FakeNode[] {
  return [node, ...node.children.flatMap(allNodes)];
}

function textOf(node: FakeNode): string {
  return [node.textContent, ...node.children.map(textOf)].join(" ");
}

function visibleText(node: FakeNode): string {
  if (node.hidden) return "";
  const classes = node.className.split(/\s+/);
  if (classes.includes("technical") || classes.includes("technical-entries")) return "";
  return [node.textContent, ...node.children.map(visibleText)].join(" ");
}

function byClass(root: FakeNode, name: string): FakeNode[] {
  return allNodes(root).filter((node) => node.className.split(/\s+/).includes(name));
}

function buttonByText(root: FakeNode, label: string): FakeNode {
  const found = allNodes(root).find((node) => node.tag.toLowerCase() === "button" && node.textContent.trim() === label);
  assert.ok(found !== undefined, `missing button '${label}'`);
  return found;
}

function installGlobals(hash = "#/percursos"): { document: FakeDocument; localStorage: Map<string, string> } {
  const values = new Map<string, string>();
  const localStorage = {
    getItem(key: string): string | null {
      return values.get(key) ?? null;
    },
    setItem(key: string, value: string): void {
      values.set(key, value);
    },
  };
  const document: FakeDocument = {
    createElement: (tag: string) => fakeNode(tag),
    defaultView: { localStorage },
  };
  const location = { hash };
  const globals = globalThis as unknown as {
    document: FakeDocument;
    window: { location: { hash: string }; localStorage: typeof localStorage };
  };
  globals.document = document;
  globals.window = { location, localStorage };
  return { document, localStorage: values };
}

function target(targetId: string, statement: string, overrides: Partial<Target> = {}): Target {
  return {
    targetId,
    statement,
    domainId: "reading.generic",
    domainVersion: "1.0.0",
    retention: "consultar",
    requiredSlots: ["closed_production"],
    hiddenCues: [],
    publicParameters: { sourceId: SOURCE_ID },
    discipline: SOURCE_ID,
    ...overrides,
  };
}

function exercise(sessionId: string, targetValue: Target): ExerciseState {
  return {
    sessionId,
    target: targetValue,
    phase: "Gate",
    sourceVisibility: "hidden",
    hintLevel: "none",
    currentItem: {
      itemId: targetValue.targetId,
      publicParameters: targetValue.publicParameters,
      kind: "original",
    },
    attempts: [],
    slots: [
      {
        targetId: targetValue.targetId,
        slot: "closed_production",
        attemptId: "attempt-met",
        filledAt: "2026-12-14T10:00:00.000Z",
      },
    ],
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
  view: PercursosView;
  cleanup(): void;
}

function makeView(): Fixture {
  const dataDir = mkdtempSync(join(tmpdir(), "learning-os-percursos-"));
  const learnerPath = join(dataDir, "learner.db");

  const courseMet = target("mechanics-course-met", "Descrever o movimento uniforme");
  const courseNext = target("mechanics-course-next", "Aplicar a segunda lei de Newton");
  const pathFirst = target("mechanics-cap1-reconhecer", "Reconhecer os conceitos do capítulo 1: Movimento", {
    publicParameters: { sourceId: SOURCE_ID, chapterOrd: 1, category: "reconhecer" },
  });
  const pathBlocked = target("mechanics-cap2-reconhecer", "Reconhecer os conceitos do capítulo 2: Força", {
    deps: ["mechanics-cap1-reconhecer"],
    publicParameters: { sourceId: SOURCE_ID, chapterOrd: 2, category: "reconhecer" },
  });
  const demoOne = target("adicao-tres-grupos", "Some os grupos 5, 7 e 2.", { discipline: "Aritmética" });
  const demoTwo = target("adicao-tres-grupos-02", "Some os grupos 4, 9 e 3.", { discipline: "Aritmética" });

  const catalog: CatalogSet = {
    targets: [courseMet, courseNext, pathFirst, pathBlocked, demoOne, demoTwo],
    courses: [
      {
        courseId: "mechanics-course",
        title: "Mecânica",
        discipline: SOURCE_ID,
        targets: ["mechanics-course-met", "mechanics-course-next"],
      },
      {
        courseId: "demo-arithmetic",
        title: "Aritmética demo",
        discipline: "Aritmética",
        targets: ["adicao-tres-grupos", "adicao-tres-grupos-02"],
      },
    ],
  };

  const store = new SqliteLearnerStore(learnerPath);
  try {
    store.save(exercise("session-met", courseMet));
  } finally {
    store.close();
  }
  const learner = new DatabaseSync(learnerPath, { readOnly: true });
  try {
    const view = disciplinesView(catalog, learner, [{ sourceId: SOURCE_ID, title: SOURCE_TITLE }]);
    return {
      view,
      cleanup(): void {
        rmSync(dataDir, { recursive: true, force: true });
      },
    };
  } finally {
    learner.close();
  }
}

async function loadPercursos(): Promise<PercursosModule> {
  return (await import(PERCURSOS_URL)) as PercursosModule;
}

async function render(view: unknown, onCommand: (command: string) => void = () => {}): Promise<FakeNode> {
  installGlobals();
  const percursos = await loadPercursos();
  const body = fakeNode("div");
  percursos.renderDisciplines(view, body, onCommand);
  return body;
}

describe("S-226 — Percursos V3.7", () => {
  it("the area follows the V3.7 tokens: serif page title, hairline lists, at most one primary button per block", async () => {
    const appCss = readFileSync(APP_CSS, "utf8");
    const headerRule = /header h1\s*\{([^}]*)\}/.exec(appCss)?.[1] ?? "";
    assert.match(headerRule, /font-family:\s*var\(--font-serif\)/, "the page title uses the serif token");
    assert.match(headerRule, /font-size:\s*var\(--text-title\)/, "the page title uses the V3.7 title scale");

    const components = readFileSync(COMPONENTS_CSS, "utf8");
    assert.match(
      components,
      /\.card__title\s*\{[^}]*font-family:\s*var\(--font-serif\)/s,
      "card titles use the serif face from the tokens",
    );
    assert.match(
      components,
      /\.rule-list > \*\s*\{[^}]*border-top:\s*1px solid var\(--rule\)/s,
      "rule lists separate rows with a hairline from the tokens",
    );

    const areaCss = readFileSync(PERCURSOS_CSS, "utf8");
    assert.doesNotMatch(
      areaCss,
      /#[0-9a-f]{3,8}\b|\brgba?\(|\bhsla?\(/i,
      "the area CSS holds layout only; colours come from the tokens",
    );
    assert.match(areaCss, /var\(--space-|grid-template-columns/);

    const fixture = makeView();
    try {
      const body = await render(fixture.view);
      const cards = byClass(body, "percursos-card");
      assert.ok(cards.length > 0, "the area renders at least one course card");
      for (const card of cards) {
        const primaries = allNodes(card).filter(
          (node) =>
            node.className.split(/\s+/).includes("primary") || node.className.split(/\s+/).includes("btn--primary"),
        );
        assert.ok(primaries.length <= 1, `at most one primary button per block: ${textOf(card)}`);
      }
      assert.ok(byClass(body, "rule-list").length > 0, "expanded target lists use the hairline rule list");
    } finally {
      fixture.cleanup();
    }
  });

  it("each course is a card with progress, next target and one primary action", async () => {
    const fixture = makeView();
    try {
      const commands: string[] = [];
      const body = await render(fixture.view, (command) => commands.push(command));
      const cards = byClass(body, "percursos-card").filter((card) => textOf(card).includes("Mecânica"));
      assert.equal(cards.length, 1, "one card for the Mecânica course");
      const card = cards[0] as FakeNode;
      const text = textOf(card);

      assert.match(text, /1\/2 objetivos/, "progress shows met / total targets");
      assert.ok(byClass(card, "progress-bar").length === 1, "progress is a bar");
      assert.match(text, /Aplicar a segunda lei de Newton/, "the card shows the next target statement");

      const primary = buttonByText(card, "Começar o próximo");
      assert.ok(primary.className.includes("btn--primary"), "the next action is primary");
      assert.equal(primary.getAttribute("data-command"), "next");
      primary.dispatch("click");
      assert.deepEqual(commands, ["/next --course mechanics-course"]);

      const details = allNodes(card).find((node) => node.tag === "details");
      assert.ok(details, "the target list is a collapsible details");
      assert.equal(
        allNodes(details).some((node) => node.textContent.trim() === "ver todos os objetivos"),
        true,
      );
      const lines = byClass(details, "percursos-target");
      assert.equal(lines.length, 2, "one line per target");
      assert.match(textOf(details), /Descrever o movimento uniforme/);
      assert.match(textOf(details), /Aplicar a segunda lei de Newton/);
      assert.doesNotMatch(textOf(details), /mechanics-course-met/, "no target id in the expanded list");

      const study = allNodes(lines[1] as FakeNode).find((node) => node.textContent.trim() === "estudar");
      assert.ok(study, "each target line offers estudar");
      study.dispatch("click");
      assert.ok(commands.includes("/study mechanics-course-next"));
    } finally {
      fixture.cleanup();
    }
  });

  it("no target id and no demo course appear unless Mostrar exemplos is on", async () => {
    const fixture = makeView();
    try {
      const { localStorage } = installGlobals();
      const percursos = await loadPercursos();
      const body = fakeNode("div");
      percursos.renderDisciplines(fixture.view, body, () => {});

      let visible = visibleText(body);
      for (const id of ["mechanics-course-met", "mechanics-cap1-reconhecer", "adicao-tres-grupos"]) {
        assert.equal(visible.includes(id), false, `no target id visible: ${id}`);
      }
      assert.equal(visible.includes("Aritmética demo"), false, "the demo course is hidden by default");

      const toggle = allNodes(body).find(
        (node) => node.tag.toLowerCase() === "input" && node.getAttribute("role") === "switch",
      );
      assert.ok(toggle, "the Mostrar exemplos switch exists");
      assert.equal(toggle.checked, false, "the switch is off by default");
      assert.match(textOf(body), /Mostrar exemplos/);

      toggle.checked = true;
      toggle.dispatch("change");
      visible = visibleText(body);
      assert.match(visible, /Aritmética demo/, "with the switch on the demo course shows");
      assert.match(visible, /exemplo/, "the demo course carries the exemplo tag");
      assert.equal(localStorage.get(percursos.EXAMPLES_KEY), "1", "the choice is kept in localStorage");

      const demoCard = byClass(body, "percursos-card").find((card) => textOf(card).includes("Aritmética demo"));
      assert.ok(demoCard, "the demo course rendered as a card");
      assert.ok(byClass(demoCard, "percursos-example-tag").length === 1, "the tag is the exemplo chip");

      const toggleAgain = allNodes(body).find(
        (node) => node.tag.toLowerCase() === "input" && node.getAttribute("role") === "switch",
      );
      assert.ok(toggleAgain);
      toggleAgain.checked = false;
      toggleAgain.dispatch("change");
      assert.equal(visibleText(body).includes("Aritmética demo"), false, "turning it off hides the demo again");
      assert.equal(localStorage.get(percursos.EXAMPLES_KEY), "0");
    } finally {
      fixture.cleanup();
    }
  });

  it("a blocked target names its missing prerequisite", async () => {
    const fixture = makeView();
    try {
      const body = await render(fixture.view);
      const card = byClass(body, "percursos-card").find(
        (node) => byClass(node, "card__title")[0]?.textContent === SOURCE_TITLE,
      );
      assert.ok(card, "the material path card is titled by the source title, never its id");
      const lines = byClass(card, "percursos-target");
      assert.equal(lines.length, 2, "one line per target of the material path");
      const blocked = lines.find((line) => textOf(line).includes("capítulo 2"));
      assert.ok(blocked, "the dependent target line exists");
      const text = textOf(blocked);
      assert.match(text, /bloqueado por/, "the mark names the block");
      assert.match(text, /Reconhecer os conceitos do capítulo 1: Movimento/, "the missing prerequisite is named");
      assert.equal(text.includes("mechanics-cap1-reconhecer"), false, "the prerequisite id stays out");
      const first = lines.find((line) => textOf(line).includes("capítulo 1"));
      assert.match(textOf(first as FakeNode), /em andamento/);
    } finally {
      fixture.cleanup();
    }
  });

  it("Percursos passes the design rules", async () => {
    const fixture = makeView();
    try {
      installGlobals();
      const percursos = await loadPercursos();
      const body = fakeNode("div");
      percursos.renderDisciplines(fixture.view, body, () => {});
      assert.doesNotThrow(() => assertDesignRules(body, { area: "percursos" }));

      const toggle = allNodes(body).find(
        (node) => node.tag.toLowerCase() === "input" && node.getAttribute("role") === "switch",
      );
      assert.ok(toggle);
      toggle.checked = true;
      toggle.dispatch("change");
      assert.doesNotThrow(() => assertDesignRules(body, { area: "percursos (com exemplos)" }));
    } finally {
      fixture.cleanup();
    }
  });
});
