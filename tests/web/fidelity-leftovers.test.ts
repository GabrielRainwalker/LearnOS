/**
 * S-192 — the small fidelity leftovers from the S-191 browser review.
 *
 * The primary actions are the filled button; profile cards speak Portuguese for
 * kinds and skills and collapse the long object line; a gap row keeps its action
 * on the same line; and a diagnostic/exam session with no activity for 12 h is
 * offered as retomar/encerrar instead of pinned as "Estudando" on every area.
 *
 * The area modules are plain ES modules driven by a tiny fake document, like the
 * other web tests. The page module (app.js) is imported before any global is
 * installed, so its `boot()` does not run: the test calls the exported helpers.
 */
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { describe, it } from "node:test";

interface FakeNode {
  tag: string;
  className: string;
  textContent: string;
  value: string;
  type: string;
  checked: boolean;
  selected: boolean;
  hidden: boolean;
  href: string;
  src: string;
  attrs: Record<string, string>;
  children: FakeNode[];
  listeners: Record<string, ((event?: Record<string, unknown>) => void)[]>;
  append(...nodes: FakeNode[]): void;
  replaceChildren(...nodes: FakeNode[]): void;
  setAttribute(name: string, value: string): void;
  addEventListener(type: string, listener: (event?: Record<string, unknown>) => void): void;
  remove(): void;
  dispatch(type: string): void;
  click(): void;
}

interface FakeDocument {
  createElement(tag: string): FakeNode;
}

interface LibraryModule {
  renderLibrary(view: unknown, body: FakeNode, onCommand: (command: string) => void): void;
}

interface ConcursosModule {
  renderProvasView(
    view: unknown,
    body: FakeNode,
    actions: FakeNode,
    documentRef: FakeDocument,
    handlers?: Record<string, unknown>,
  ): void;
  renderNovoSimulado(
    container: FakeNode,
    view: unknown,
    documentRef: FakeDocument,
    onCommand: (command: string) => void,
  ): { start: FakeNode };
}

interface ConcursosViewModule {
  questionKindLabel(kind: string): string;
  skillLabel(skill: string, knowledge?: { skill: string; label: string; description?: string }[]): string;
  profileSectionLines(
    sections: { id: string; label: string; kind: string; count: number; skills?: string[] }[],
    knowledge?: { skill: string; label: string; description?: string }[],
  ): { kindLabel: string; skillLabels: string[] }[];
}

interface AppModule {
  SESSION_IDLE_MS: number;
  sessionIdle(lastActivityAt: number | null, now?: number): boolean;
  idleSessionActions(): { label: string; command: string }[];
  plainContextForArea(area: string, state?: Record<string, unknown>): { title: string; lines: string[] };
  renderContextColumn(container: FakeNode, area: string, state: Record<string, unknown>, doc: FakeDocument): unknown;
}

const APP_URL = new URL("../../web/public/app.js", import.meta.url).href;
const BIBLIOTECA_URL = new URL("../../web/public/areas/biblioteca.js", import.meta.url).href;
const CONCURSOS_URL = new URL("../../web/public/areas/concursos.js", import.meta.url).href;
const CONCURSOS_VIEW_URL = new URL("../../web/views/concursos.ts", import.meta.url).href;
const COMPONENTS_CSS = new URL("../../web/public/components.css", import.meta.url);
const APP_CSS = new URL("../../web/public/app.css", import.meta.url);

// Imported before any global exists, so `boot()` stays off and the exported
// helpers can be called directly.
const app = (await import(APP_URL)) as AppModule;

function fakeNode(tag: string): FakeNode {
  const node: FakeNode = {
    tag,
    className: "",
    textContent: "",
    value: "",
    type: "",
    checked: false,
    selected: false,
    hidden: false,
    href: "",
    src: "",
    attrs: {},
    children: [],
    listeners: {},
    append(...nodes: FakeNode[]): void {
      node.children.push(...nodes);
    },
    replaceChildren(...nodes: FakeNode[]): void {
      node.children = nodes;
    },
    setAttribute(name: string, value: string): void {
      node.attrs[name] = value;
    },
    addEventListener(type: string, listener: (event?: Record<string, unknown>) => void): void {
      const list = node.listeners[type] ?? [];
      list.push(listener);
      node.listeners[type] = list;
    },
    remove(): void {
      // The renderers rebuild a container instead of removing nodes.
    },
    dispatch(type: string): void {
      for (const listener of node.listeners[type] ?? []) listener();
    },
    click(): void {
      node.dispatch("click");
    },
  };
  return node;
}

function fakeDocument(): FakeDocument {
  return {
    createElement(tag: string): FakeNode {
      return fakeNode(tag);
    },
  };
}

/** The area modules read `document` and `window.location` as globals. */
function installGlobals(): FakeDocument {
  const documentRef = fakeDocument();
  const globals = globalThis as unknown as {
    document: FakeDocument;
    window: { location: { hash: string; href: string } };
  };
  globals.document = documentRef;
  globals.window = { location: { hash: "#/biblioteca", href: "http://127.0.0.1:9/?t=fidelity" } };
  return documentRef;
}

function allNodes(node: FakeNode): FakeNode[] {
  return [node, ...node.children.flatMap(allNodes)];
}

function byText(root: FakeNode, tag: string, label: string): FakeNode | undefined {
  return allNodes(root).find((node) => node.tag === tag && node.textContent === label);
}

function classesOf(node: FakeNode): string[] {
  return node.className.split(/\s+/).filter(Boolean);
}

function textOf(node: FakeNode): string {
  if (node.hidden) return "";
  return [node.textContent, ...node.children.map(textOf)].join(" ");
}

function libraryView(): Record<string, unknown> {
  return {
    area: "library",
    closed: false,
    disciplines: [],
    sources: [
      {
        sourceId: "callister",
        title: "Callister",
        discipline: "Materiais",
        blocks: 10,
        figureCount: 0,
        chapterCount: 1,
        itemCount: 3,
        progress: { met: 0, total: 1 },
        chapters: [
          {
            ord: 1,
            title: "Imperfeições",
            startPage: 1,
            endPage: 20,
            itemCount: 3,
            targetCount: 1,
            targetId: "callister-cap1-reconhecer",
            met: 0,
          },
        ],
        actions: [],
      },
    ],
    gaps: [
      {
        kind: "no_source",
        label: "ponder-bragg-2theta",
        statement: "Calcular d_hkl cúbico, θ e 2θ pela Lei de Bragg",
        discipline: "Cristalografia",
        origin: "catalog",
      },
    ],
    syntheses: [],
    videoCount: 0,
    actions: [],
  };
}

function profileView(): Record<string, unknown> {
  const knowledge = Array.from({ length: 21 }, (_, index) => ({
    skill: index === 0 ? "fg_formacao_geral" : `ce_topico_${index}`,
    label: index === 0 ? "Formação Geral" : `Tópico ${index}`,
  }));
  return {
    area: "provas.perfis",
    profiles: [
      {
        profileId: "enade-ecomp-2019",
        title: "ENADE 2019 — Engenharia de Computação",
        board: "INEP/ENADE",
        year: 2019,
        durationMinutes: 300,
        optionsPerQuestion: 5,
        sections: [
          {
            id: "fg",
            label: "Formação Geral",
            kind: "multiple_choice",
            kindLabel: "múltipla escolha",
            count: 10,
            skills: ["fg_formacao_geral"],
            skillLabels: ["Formação Geral"],
          },
          {
            id: "ce",
            label: "Componente Específico",
            kind: "discursive",
            kindLabel: "discursiva",
            count: 5,
            skills: ["ce_redes"],
            skillLabels: ["Redes de computadores"],
          },
        ],
        knowledge,
        banks: [],
        actions: [],
      },
    ],
    concursoProfiles: [{ profileId: "enade-ecomp-2019", title: "ENADE 2019" }],
    selectedProfileId: "enade-ecomp-2019",
    actions: [],
  };
}

describe("S-192 — fidelity leftovers", () => {
  it("primary actions render as filled primary buttons", async () => {
    const documentRef = installGlobals();
    const biblioteca = (await import(BIBLIOTECA_URL)) as LibraryModule;
    const concursos = (await import(CONCURSOS_URL)) as ConcursosModule;

    const library = fakeNode("div");
    biblioteca.renderLibrary(libraryView(), library, () => {});
    const study = byText(library, "button", "Estudar");
    assert.ok(study, "the chapter offers Estudar");
    assert.ok(classesOf(study).includes("btn--primary"), "Estudar is the filled primary button");
    assert.ok(classesOf(study).includes("primary"), "the component's primary modifier is present");
    const secondary = byText(library, "button", "Gerar perguntas");
    assert.ok(secondary, "the secondary action is still there");
    assert.ok(classesOf(secondary).includes("btn--secondary"), "secondary actions stay outlined");

    const panel = fakeNode("div");
    const novo = concursos.renderNovoSimulado(
      panel,
      {
        concursoProfiles: [{ profileId: "enade-ecomp-2019", title: "ENADE 2019" }],
        selectedProfileId: "enade-ecomp-2019",
      },
      documentRef,
      () => {},
    );
    assert.equal(novo.start.textContent, "começar simulado");
    assert.ok(classesOf(novo.start).includes("btn--primary"), "começar simulado is filled");

    const components = readFileSync(COMPONENTS_CSS, "utf8").replace(/\/\*[\s\S]*?\*\//g, "");
    const primary = /\.btn--primary,\s*\.area-action\.primary\s*\{([^}]*)\}/.exec(components)?.[1] ?? "";
    assert.match(primary, /background:\s*var\(--accent\)/, "the primary fill is the accent");
    assert.match(primary, /color:\s*var\(--on-accent\)/, "white text on the fill");
    const base = /\.btn,\s*\.area-action\s*\{([^}]*)\}/.exec(components)?.[1] ?? "";
    assert.match(base, /min-height:\s*44px/, "the primary button keeps its 44 px height");
    const tokens = readFileSync(APP_CSS, "utf8");
    assert.match(tokens, /--accent:\s*#2f5d8a/i);
    assert.match(tokens, /--on-accent:\s*#ffffff/i);
  });

  it("profile cards show kinds and skills in Portuguese labels", async () => {
    const documentRef = installGlobals();
    const concursos = (await import(CONCURSOS_URL)) as ConcursosModule;
    const views = (await import(CONCURSOS_VIEW_URL)) as ConcursosViewModule;

    // The view layer owns the mapping, so every caller gets the same words.
    assert.equal(views.questionKindLabel("multiple_choice"), "múltipla escolha");
    assert.equal(views.questionKindLabel("discursive"), "discursiva");
    assert.equal(
      views.skillLabel("fg_formacao_geral", [{ skill: "fg_formacao_geral", label: "Formação Geral" }]),
      "Formação Geral",
    );
    const lines = views.profileSectionLines(
      [{ id: "fg", label: "Formação Geral", kind: "multiple_choice", count: 10, skills: ["fg_formacao_geral"] }],
      [{ skill: "fg_formacao_geral", label: "Formação Geral" }],
    );
    assert.equal(lines[0]?.kindLabel, "múltipla escolha");
    assert.deepEqual(lines[0]?.skillLabels, ["Formação Geral"]);

    const body = fakeNode("div");
    const actions = fakeNode("div");
    concursos.renderProvasView(profileView(), body, actions, documentRef, { onCommand: () => {} });
    const text = textOf(body);
    assert.match(text, /múltipla escolha/);
    assert.match(text, /discursiva/);
    assert.doesNotMatch(text, /multiple_choice|discursive/, "no engine kind reaches the card");
    assert.doesNotMatch(text, /fg_formacao_geral|ce_topico|ce_redes/, "no skill id reaches the card");
    assert.match(text, /Formação Geral/);
    assert.match(text, /Redes de computadores/);

    const knowledge = allNodes(body).find((node) => classesOf(node).includes("profile-knowledge"));
    assert.ok(knowledge, "the object list is a collapsed details block");
    assert.equal(knowledge.tag, "details");
    assert.match(textOf(knowledge), /21 objetos de conhecimento/);
    assert.match(textOf(knowledge), /ver todos/);
  });

  it("gap rows keep their action on the same line", async () => {
    const documentRef = installGlobals();
    const biblioteca = (await import(BIBLIOTECA_URL)) as LibraryModule;
    const body = fakeNode("div");
    biblioteca.renderLibrary(libraryView(), body, () => {});

    const row = allNodes(body).find((node) => classesOf(node).includes("library-gap"));
    assert.ok(row, "the gap is listed");
    assert.ok(classesOf(row).includes("list-row"), "the row uses the shared one-line component");
    const action = allNodes(row).find((node) => classesOf(node).includes("list-row__action"));
    assert.ok(action, "the action has its own slot");
    assert.equal(action.tag, "button");
    assert.equal(action.textContent, "ver cobertura");

    const components = readFileSync(COMPONENTS_CSS, "utf8").replace(/\/\*[\s\S]*?\*\//g, "");
    const listRow = /\.list-row\s*\{([^}]*)\}/.exec(components)?.[1] ?? "";
    assert.match(listRow, /display:\s*flex/);
    assert.match(listRow, /flex-wrap:\s*nowrap/, "the row never wraps the action under the text");
    const actionBlock = /\.list-row__action\s*\{([^}]*)\}/.exec(components)?.[1] ?? "";
    assert.match(actionBlock, /flex:\s*0 0 auto/, "the action never shrinks");
    assert.match(actionBlock, /margin-left:\s*auto/, "the action sits on the right");
    assert.ok(classesOf(row).includes("list-row__title") === false, "the title class lives on the text side");
    const title = allNodes(row).find((node) => classesOf(node).includes("list-row__title"));
    assert.ok(title, "the gap statement is the flexible side");
  });

  it("a session idle for 12 hours is offered as retomar or encerrar", () => {
    assert.equal(app.SESSION_IDLE_MS, 12 * 60 * 60 * 1000);
    const now = Date.parse("2026-12-10T12:00:00.000Z");
    assert.equal(app.sessionIdle(now - 11 * 60 * 60 * 1000, now), false, "11 h is still recent");
    assert.equal(app.sessionIdle(now - 12 * 60 * 60 * 1000, now), false, "exactly 12 h is the boundary");
    assert.equal(app.sessionIdle(now - 13 * 60 * 60 * 1000, now), true, "13 h is idle");
    assert.equal(app.sessionIdle(null, now), true, "no recorded activity is not 'studying now'");

    const actions = app.idleSessionActions();
    assert.deepEqual(
      actions.map((action) => action.label),
      ["retomar", "encerrar"],
    );
    assert.deepEqual(
      actions.map((action) => action.command),
      ["/exam next", "/exam submit"],
    );

    const context = app.plainContextForArea("biblioteca", {
      sessionIdle: true,
      idleSession: { mode: "diagnostic", examId: "exam-1" },
    });
    assert.equal(context.title, "Sessão parada");
    assert.match(context.lines.join(" "), /treino diagnóstico sem atividade há mais de 12 h/);

    const documentRef = installGlobals();
    const painted = fakeNode("div");
    const commands: string[] = [];
    app.renderContextColumn(
      painted,
      "inicio",
      {
        sessionIdle: true,
        idleSession: { mode: "diagnostic", examId: "exam-1" },
        onCommand: (command: string) => commands.push(command),
      },
      documentRef,
    );
    assert.match(textOf(painted), /Sessão parada/);
    const buttons = allNodes(painted).filter((node) => node.tag === "button");
    assert.deepEqual(
      buttons.map((node) => node.textContent),
      ["retomar", "encerrar"],
      "the panel offers both ways out, on any area",
    );
    buttons[0]?.click();
    buttons[1]?.click();
    assert.deepEqual(commands, ["/exam next", "/exam submit"]);
  });
});
