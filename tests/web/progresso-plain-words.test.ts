/**
 * S-219 — plain words in Progresso: the four diagnoses in pt-BR and costs
 * with a comma decimal, matching S-80's `formatUsd`.
 */
import assert from "node:assert/strict";
import { describe, it } from "node:test";

import { formatUsd as formatUsdCore } from "../../src/core/budget.ts";
import type { ProgressView } from "../../web/views.ts";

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
  formatUsd(value: number): string;
  renderProgress(
    view: ProgressView,
    body: FakeNode,
    onCommand?: (command: string) => void,
    deps?: { map?: unknown },
  ): void;
}

const PROGRESSO_URL = new URL("../../web/public/areas/progresso.js", import.meta.url).href;

const DIAGNOSIS_LABELS = {
  sem_modelo: "não sabia o conceito",
  sem_acesso: "não lembrei na hora",
  sem_execucao: "sabia, errei a execução",
  sem_selecao: "não reconheci o que a questão pedia",
} as const;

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

function installGlobals(hash: string): void {
  const document = { createElement: (tag: string) => fakeNode(tag) };
  const location = { hash };
  const globals = globalThis as unknown as { document: FakeDocument; window: { location: { hash: string } } };
  globals.document = document;
  globals.window = { location };
}

function textOf(node: FakeNode): string {
  if (node.hidden) return "";
  return [node.textContent, ...node.children.map(textOf)].join(" ");
}

async function loadProgresso(): Promise<ProgressoModule> {
  return (await import(PROGRESSO_URL)) as ProgressoModule;
}

describe("S-219 — plain words in Progresso", () => {
  it("Portfólio shows the four diagnoses by their pt-BR labels", async () => {
    installGlobals("#/progresso/portfolio");
    const progresso = await loadProgresso();
    const view = {
      portfolio: {
        counts: Object.keys(DIAGNOSIS_LABELS).map((code, index) => ({
          countId: `diagnosis:${code}`,
          label: `diagnósticos registrados: ${code}`,
          value: index + 1,
          evidence: [],
        })),
        closed: [],
      },
      usage: {},
      patterns: [],
    } as unknown as ProgressView;

    const body = fakeNode("div");
    progresso.renderProgress(view, body, () => {});
    const text = textOf(body);

    for (const [code, label] of Object.entries(DIAGNOSIS_LABELS)) {
      assert.match(text, new RegExp(`diagnósticos registrados: ${label}`), `${code} is shown in plain words`);
      assert.doesNotMatch(text, new RegExp(`diagnósticos registrados: ${code}`), `${code} never reaches the page`);
    }
  });

  it("costs in Progresso use a comma decimal", async () => {
    installGlobals("#/progresso/uso");
    const progresso = await loadProgresso();

    for (const value of [0, 0.12, 0.5, 1.25, 10.5, 1234.5]) {
      assert.equal(progresso.formatUsd(value), formatUsdCore(value), `formatUsd(${value}) matches S-80`);
    }

    const view = {
      portfolio: {},
      usage: {
        session: { costUsd: 1.25, requests: 1 },
        day: { costUsd: 0.5, requests: 2 },
        month: { costUsd: 12.3, requests: 10 },
        timeZone: "UTC",
      },
      patterns: [],
    } as unknown as ProgressView;

    const body = fakeNode("div");
    progresso.renderProgress(view, body, () => {});
    const text = textOf(body);

    assert.match(text, /US\$ 1,25/);
    assert.match(text, /US\$ 0,50/);
    assert.match(text, /US\$ 12,30/);
    assert.doesNotMatch(text, /US\$ \d+\.\d{2}/, "no cost prints with a dot decimal");
  });
});
