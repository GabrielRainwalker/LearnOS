/**
 * S-264 — the Estudar chooser and Início before the tutor test: the review
 * line is a notice in the content column, the shelf is a list of action rows,
 * the continue card has one primary action, Início's concurso actions share a
 * row and a missing routine leaves no empty Hoje card.
 */
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { describe, it } from "node:test";

import { modelNoticeText } from "../../web/routes/config.ts";

interface FakeNode {
  tag: string;
  className: string;
  textContent: string;
  href: string;
  value: string;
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

interface EstudarModule {
  renderContinue(
    view: unknown,
    container: FakeNode,
    document: FakeDocument,
    handlers?: { open?: (source: unknown) => void; concursos?: () => void },
  ): void;
}

interface InicioModule {
  renderInicio(view: unknown, body: FakeNode, onCommand: (command: string) => void, doc?: FakeDocument): void;
}

const ESTUDAR_URL = new URL("../../web/public/areas/estudar.js", import.meta.url).href;
const INICIO_URL = new URL("../../web/public/areas/inicio.js", import.meta.url).href;
const ESTUDAR_CSS = new URL("../../web/public/areas/estudar.css", import.meta.url);
const INICIO_CSS = new URL("../../web/public/areas/inicio.css", import.meta.url);

let cachedEstudar: Promise<EstudarModule> | null = null;
let cachedInicio: Promise<InicioModule> | null = null;

function loadEstudar(): Promise<EstudarModule> {
  if (cachedEstudar === null) cachedEstudar = import(ESTUDAR_URL) as Promise<EstudarModule>;
  return cachedEstudar;
}

function loadInicio(): Promise<InicioModule> {
  if (cachedInicio === null) cachedInicio = import(INICIO_URL) as Promise<InicioModule>;
  return cachedInicio;
}

function fakeNode(tag: string): FakeNode {
  return {
    tag,
    className: "",
    textContent: "",
    href: "",
    value: "",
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

function textOf(root: FakeNode): string {
  return [root.textContent, ...root.children.map(textOf)].filter((part) => part.length > 0).join(" ");
}

function findButton(root: FakeNode, label: string): FakeNode | undefined {
  return allNodes(root).find((node) => node.tag === "button" && node.textContent === label);
}

function findLink(root: FakeNode, label: string): FakeNode | undefined {
  return allNodes(root).find((node) => node.tag === "a" && node.textContent === label);
}

function isPrimary(node: FakeNode): boolean {
  return hasClass(node, "btn--primary") || (hasClass(node, "area-action") && hasClass(node, "primary"));
}

const CONTINUE_VIEW = {
  area: "estudar.capitulos",
  sources: [
    {
      sourceId: "callister",
      title: "Callister caps 4-5",
      chapters: Array.from({ length: 14 }, (_, index) => ({ ord: index + 1, title: `Capítulo ${index + 1}` })),
      resumeSessionId: null,
    },
  ],
  continueCards: [
    {
      sourceId: "callister",
      title: "Callister caps 4-5",
      chapter: { ord: 1, title: "4. Imperfeições nos sólidos" },
      progress: { met: 2, total: 4 },
      reviewsToday: 1,
      sessionId: "s-callister",
      lastStudiedAt: "2026-12-21T10:00:00.000Z",
    },
  ],
  concursosInProgress: 0,
  actions: [],
};

function inicioView(overrides: Record<string, unknown> = {}) {
  return {
    area: "inicio",
    date: "2026-12-21",
    dateLabel: "segunda, 21 de dezembro",
    greeting: "Boa tarde",
    routine: { timeZone: "UTC", minutes: 120, slots: [], exception: false, label: "19:00–21:00" },
    plan: [],
    plannedMinutes: 0,
    minutesAvailable: 120,
    concurso: null,
    resume: null,
    week: [],
    actions: [],
    ...overrides,
  };
}

describe("S-264 — Estudar and Início V3.8", () => {
  it("the Estudar chooser puts the review line inside the content column as a notice", async () => {
    const estudar = await loadEstudar();
    const container = fakeNode("div");
    estudar.renderContinue(CONTINUE_VIEW, container, fakeDocument(), {});

    const notices = byClass(container, "notice");
    assert.equal(notices.length, 1, "one notice inside the chooser");
    const notice = notices[0] as FakeNode;
    assert.match(textOf(notice), /1 revisão esperando/u, "the review text uses the singular plural helper");
    assert.ok(allNodes(container).includes(notice), "the notice lives in the content column container, not outside it");
    const action = findLink(notice, "Ver revisões");
    assert.ok(action !== undefined, "the notice action is Ver revisões");
    assert.equal(action.attrs["href"], "#/revisoes");
  });

  it("Escolher outro material renders action rows without list bullets", async () => {
    const estudar = await loadEstudar();
    const container = fakeNode("div");
    const opened: unknown[] = [];
    estudar.renderContinue(CONTINUE_VIEW, container, fakeDocument(), { open: (source) => opened.push(source) });

    const choose = byClass(container, "estudar-choose")[0];
    assert.ok(choose !== undefined, "the shelf section is drawn");
    assert.equal(byClass(choose, "ul").length, 0, "no unordered list");
    assert.equal(byClass(choose, "li").length, 0, "no list items");
    const rows = byClass(choose, "action-row");
    assert.equal(rows.length, 1, "one action row per material");
    assert.match(textOf(rows[0] as FakeNode), /Callister caps 4-5/u);
    assert.match(textOf(rows[0] as FakeNode), /Livro · 14 capítulos/u);
    const study = findButton(rows[0] as FakeNode, "Estudar");
    assert.ok(study !== undefined, "the row carries the Estudar button");
    study.dispatch("click");
    assert.equal(opened.length, 1);
    assert.equal((opened[0] as { sourceId: string }).sourceId, "callister");
  });

  it("Continuar de onde parou shows one card with a single primary button", async () => {
    const estudar = await loadEstudar();
    const container = fakeNode("div");
    estudar.renderContinue(CONTINUE_VIEW, container, fakeDocument(), {});

    const cards = byClass(container, "estudar-continue-card");
    assert.equal(cards.length, 1, "one continue card");
    const card = cards[0] as FakeNode;
    assert.match(textOf(card), /Callister caps 4-5/u);
    const meta = byClass(card, "estudar-continue-meta")[0];
    assert.ok(meta !== undefined, "the card has one meta line");
    assert.equal(
      textOf(meta).replace(/\s+/gu, " ").trim(),
      "Cap. 1 · 4. Imperfeições nos sólidos · 2 de 4 objetivos · 1 revisão hoje",
    );
    const primaries = allNodes(card).filter(isPrimary);
    assert.equal(primaries.length, 1, "a single primary button");
    assert.equal(primaries[0]?.textContent, "Continuar");

    const css = readFileSync(ESTUDAR_CSS, "utf8");
    assert.match(css, /\.estudar-continue-title[^{]*\{[^}]*font-family:\s*var\(--font-serif\)/su);
    assert.match(css, /\.estudar-choose-heading[^{]*\{[^}]*font-family:\s*var\(--font-serif\)/su);
  });

  it("the model notice uses the display name and never provider/id when a name exists", () => {
    const catalog = {
      providers: [],
      models: [{ provider: "moonshotai", id: "kimi-k3", label: "Kimi K3", reasoning: false, input: ["text"] }],
      current: null,
      default: null,
    };
    const text = modelNoticeText({ provider: "moonshotai", id: "kimi-k3" }, catalog);
    assert.equal(text, "O Kimi K3 ainda não está disponível. Confira a chave em Configurações.");
    assert.doesNotMatch(text, /moonshotai|\/|kimi-k3/u, "no provider or id when the catalog has a name");
    assert.equal(
      modelNoticeText({ provider: "unknown", id: "some-model" }, catalog),
      "O some-model ainda não está disponível. Confira a chave em Configurações.",
      "falls back to the id only when there is no name",
    );
  });

  it("the Início concurso actions are one group with one primary button", async () => {
    const inicio = await loadInicio();
    const body = fakeNode("div");
    inicio.renderInicio(
      inicioView({
        concurso: {
          profileId: "enade-2026",
          title: "ENADE 2026 · Eng. Computação",
          studied: 7,
          total: 20,
          percent: 0.35,
          weakest: {
            label: "Algoritmos, programação e estruturas de dados",
            targetId: "algoritmos",
            percent: 0,
            skill: "algoritmos",
          },
          actions: [
            { label: "estudar o mais fraco", command: "/study algoritmos" },
            { label: "treinar o mais fraco", command: "/exam --profile enade-2026 --skills algoritmos" },
            { label: "edital", command: "/concurso show enade-2026" },
          ],
        },
      }),
      body,
      () => {},
      fakeDocument(),
    );

    const groups = byClass(body, "inicio-concurso-actions");
    assert.equal(groups.length, 1, "one action group");
    const group = groups[0] as FakeNode;
    assert.equal(allNodes(group).filter(isPrimary).length, 1, "one primary action in the group");
    assert.ok(findButton(group, "Estudar o mais fraco") !== undefined);
    assert.ok(findButton(group, "Treinar") !== undefined);
    assert.ok(findButton(group, "Ver edital") !== undefined);

    const weakest = byClass(body, "inicio-concurso-weakest")[0];
    assert.ok(weakest !== undefined, "the weakest topic has its own line");
    assert.equal(
      textOf(weakest).replace(/\s+/gu, " ").trim(),
      "Mais fraco: Algoritmos, programação e estruturas de dados (0%)",
    );

    const css = readFileSync(INICIO_CSS, "utf8");
    assert.match(css, /\.inicio-concurso-actions[^{]*\{[^}]*display:\s*flex[^}]*flex-wrap:\s*wrap/su);
    assert.match(css, /\.inicio-concurso-action[^{]*\{[^}]*min-height:\s*var\(--control-height\)/su);
  });

  it("Início without a routine shows the invitation once and no empty Hoje card", async () => {
    const inicio = await loadInicio();
    const body = fakeNode("div");
    inicio.renderInicio(inicioView({ routine: null, minutesAvailable: 0 }), body, () => {}, fakeDocument());

    const text = textOf(body);
    assert.equal(text.split("Defina sua rotina para eu planejar o dia").length - 1, 1, "the invitation appears once");
    assert.equal(text.includes("Hoje · sem plano"), false, "no empty Hoje card");
    assert.equal(byClass(body, "inicio-routine-invite").length, 1);
    const layout = byClass(body, "inicio-layout")[0];
    assert.ok(layout !== undefined);
    const invite = byClass(layout, "inicio-routine-invite")[0];
    assert.ok(invite !== undefined, "the invitation sits in the left column");
    const context = byClass(body, "inicio-context")[0];
    assert.ok(context !== undefined);
    assert.equal(byClass(context, "inicio-routine-invite").length, 0, "the right column does not repeat it");
  });
});
