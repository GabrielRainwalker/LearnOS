/**
 * S-169 — relations on Progresso → Mapa.
 *
 * The area module is a plain ES module, so the test drives it with a tiny fake
 * document (the same style as the other area tests). The server payload is
 * simulated: `view.relations` carries the proposed and approved rows, and
 * `deps.map` carries the S-114 layout the tab already draws.
 */
import assert from "node:assert/strict";
import { describe, it } from "node:test";

interface FakeNode {
  tag: string;
  className: string;
  textContent: string;
  href: string;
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

interface ProgressoModule {
  renderProgress(view: unknown, body: FakeNode, onCommand?: (command: string) => void, deps?: { map?: unknown }): void;
}

const PROGRESSO_URL = new URL("../../web/public/areas/progresso.js", import.meta.url).href;

function fakeNode(tag: string): FakeNode {
  return {
    tag,
    className: "",
    textContent: "",
    href: "",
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

function installGlobals(hash: string): FakeDocument {
  const document: FakeDocument = { createElement: (tag: string) => fakeNode(tag) };
  const globals = globalThis as unknown as { document: FakeDocument; window: { location: { hash: string } } };
  globals.document = document;
  globals.window = { location: { hash } };
  return document;
}

function allNodes(node: FakeNode): FakeNode[] {
  return [node, ...node.children.flatMap(allNodes)];
}

function textOf(node: FakeNode): string {
  return [node.textContent, ...node.children.map(textOf)].join(" ");
}

async function loadProgresso(): Promise<ProgressoModule> {
  return (await import(PROGRESSO_URL)) as ProgressoModule;
}

function view(relations: readonly Record<string, unknown>[]): unknown {
  return {
    area: "progress",
    recurrences: [],
    gaps: [],
    portfolio: { closed: [], counts: [] },
    usage: { session: {}, day: {}, month: {} },
    estudo: [],
    concursos: [],
    provas: { skills: [], banks: [], examCount: 0, text: "" },
    concepts: [],
    mapCourses: [{ courseId: "crystallography-cubic-bragg", title: "Lei de Bragg", discipline: "Cristalografia" }],
    relations,
    actions: [],
  };
}

function mapPayload(): unknown {
  return {
    area: "map",
    courseId: "crystallography-cubic-bragg",
    title: "Lei de Bragg",
    discipline: "Cristalografia",
    tree: [],
    layout: {
      nodes: [
        { targetId: "ponder-bragg-2theta", x: 0, y: 0, mark: "open" },
        { targetId: "aluminium-bragg-200", x: 240, y: 0, mark: "open" },
      ],
      edges: [],
    },
    actions: [],
  };
}

function proposed(): Record<string, unknown> {
  return {
    relationId: "rel-1",
    from: "ponder-bragg-2theta",
    to: "aluminium-bragg-200",
    kind: "prerequisite",
    justification: "a mesma lei, com outro retículo",
    status: "proposed",
  };
}

describe("S-169 — Mapa relations", () => {
  it("proposed relations are dashed with Aceitar and Recusar", async () => {
    installGlobals("#/progresso/mapa");
    const progresso = await loadProgresso();
    const body = fakeNode("div");
    progresso.renderProgress(view([proposed()]), body, () => {}, { map: mapPayload() });

    const relation = allNodes(body).find((node) => node.attrs["data-relation"] === "rel-1");
    assert.ok(relation, "the proposed relation is drawn");
    assert.ok(relation.className.includes("proposed"), "it is marked proposed");
    assert.ok(relation.className.includes("dashed"), "proposed relations are dashed");
    assert.match(relation.attrs["style"] ?? "", /dashed/);

    const buttons = allNodes(relation).filter((node) => node.tag === "button");
    assert.deepEqual(
      buttons.map((button) => button.textContent),
      ["Aceitar", "Recusar"],
    );
    assert.match(textOf(relation), /sem citação/, "without a source quote the relation says so");
  });

  it("Aceitar sends /map relations approve", async () => {
    installGlobals("#/progresso/mapa");
    const progresso = await loadProgresso();
    const body = fakeNode("div");
    const commands: string[] = [];
    progresso.renderProgress(view([proposed()]), body, (command) => commands.push(command), {
      map: mapPayload(),
    });

    const relation = allNodes(body).find((node) => node.attrs["data-relation"] === "rel-1");
    assert.ok(relation, "the proposed relation is drawn");
    const accept = allNodes(relation).find((node) => node.textContent === "Aceitar");
    assert.ok(accept, "the Aceitar button exists");
    accept.dispatch("click");

    assert.deepEqual(commands, ["/map relations approve rel-1"]);
  });
});
