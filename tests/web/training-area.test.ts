/**
 * S-194 — training and exams run under Concursos, not Estudar.
 *
 * The conversation pane stays the one place where turns happen, but a
 * diagnostic training or a simulated exam owns the menu highlight, the header
 * and the hash. Leaving it for the Concursos overview (or entering Estudar)
 * keeps the session alive behind a "continuar treino" card. The stream notice
 * collapses to one line because the pinned card is the only full copy, and
 * skill ids never reach the screen.
 */
import assert from "node:assert/strict";
import { describe, it } from "node:test";

const APP_URL = new URL("../../web/public/app.js", import.meta.url).href;
const SHELL_URL = new URL("../../web/public/shell.js", import.meta.url).href;
const ESTUDAR_URL = new URL("../../web/public/areas/estudar.js", import.meta.url).href;
const CONCURSOS_URL = new URL("../../web/public/areas/concursos.js", import.meta.url).href;
const CONCURSOS_VIEW_URL = new URL("../../web/views/concursos.ts", import.meta.url).href;

interface FakeNode {
  tag: string;
  className: string;
  textContent: string;
  src: string;
  alt: string;
  value: string;
  hidden: boolean;
  attrs: Record<string, string>;
  children: FakeNode[];
  listeners: Record<string, ((event?: Record<string, unknown>) => void)[]>;
  append(...nodes: FakeNode[]): void;
  replaceChildren(...nodes: FakeNode[]): void;
  setAttribute(name: string, value: string): void;
  addEventListener(type: string, listener: (event?: Record<string, unknown>) => void): void;
  dispatch(type: string, event?: Record<string, unknown>): void;
}

interface FakeDocument {
  createElement(tag: string): FakeNode;
}

function fakeNode(tag: string): FakeNode {
  return {
    tag,
    className: "",
    textContent: "",
    src: "",
    alt: "",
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
    addEventListener(type: string, listener: (event?: Record<string, unknown>) => void): void {
      this.listeners[type] = [...(this.listeners[type] ?? []), listener];
    },
    dispatch(type: string, event?: Record<string, unknown>): void {
      for (const listener of this.listeners[type] ?? []) listener(event);
    },
  };
}

function fakeDocument(): FakeDocument {
  return { createElement: (tag) => fakeNode(tag) };
}

function allNodes(node: FakeNode): FakeNode[] {
  return [node, ...node.children.flatMap(allNodes)];
}

function textOf(node: FakeNode): string {
  return [node.textContent, ...node.children.map(textOf)].join(" ");
}

function buttonByText(root: FakeNode, text: string): FakeNode | undefined {
  return allNodes(root).find((node) => node.tag === "button" && node.textContent === text);
}

interface AppModule {
  sessionLocation(view: unknown): { area: string; header: string; hash: string };
  collapseQuestionNotice(text: string, session?: unknown): string;
  isSessionHash(hash: string): boolean;
  SESSION_HASH: string;
  CONCURSOS_HASH: string;
}

interface ShellModule {
  renderMenu(nav: FakeNode, activeId?: string | null, doc?: FakeDocument): FakeNode;
}

interface EstudarModule {
  skillIdLabel(skill: string, label?: string | null): string;
  diagnosticStatement(text: string): string;
  renderDiagnosticPinned(
    view: Record<string, unknown>,
    container: FakeNode,
    documentRef: FakeDocument,
    onCommand: (command: string) => void,
    handlers?: Record<string, unknown>,
  ): void;
}

interface ConcursosModule {
  renderContinueTraining(
    session: Record<string, unknown>,
    container: FakeNode,
    documentRef: FakeDocument,
    handlers?: Record<string, unknown>,
  ): FakeNode;
}

interface ConcursosViewModule {
  skillLabel(skill: string, knowledge?: { skill: string; label: string }[]): string;
  pinnedQuestionLine(
    question: { statement: string; skills?: string[]; needsFigure?: boolean },
    figures?: { assetId: string; caption: string | null; ord: number }[],
    knowledge?: { skill: string; label: string }[],
    sourceAvailable?: boolean,
    cropAssetIds?: string[],
  ): {
    statement: string;
    extractedText: string;
    figures: { assetId: string }[];
    cropAssetIds: string[];
    visual: boolean;
    page: number | null;
    skillLabels: string[];
  };
}

async function load<T>(url: string): Promise<T> {
  return (await import(url)) as T;
}

describe("S-194 — training area", () => {
  it("a diagnostic session highlights Concursos and titles the header Concursos › Treino diagnóstico", async () => {
    const app = await load<AppModule>(APP_URL);
    const shell = await load<ShellModule>(SHELL_URL);

    const location = app.sessionLocation({ mode: "diagnostic", examId: "diagnostic-session", step: "ask" });
    assert.deepEqual(location, {
      area: "concursos",
      header: "Concursos › Treino diagnóstico",
      hash: "#/concursos/sessao",
    });
    assert.equal(app.isSessionHash(location.hash), true);

    const exam = app.sessionLocation({ mode: "simulation", examId: "exam-session" });
    assert.deepEqual(exam, {
      area: "concursos",
      header: "Concursos › Simulado",
      hash: "#/concursos/sessao",
    });

    const menu = fakeNode("nav");
    shell.renderMenu(menu, location.area, fakeDocument());
    const current = menu.children.filter((node) => node.attrs["aria-current"] === "page");
    assert.equal(current.length, 1);
    assert.equal(current[0]?.textContent, "Concursos", "the menu highlights Concursos, not Estudar");
  });

  it("a study session keeps Estudar", async () => {
    const app = await load<AppModule>(APP_URL);
    assert.deepEqual(app.sessionLocation({ mode: "study", phase: "ClosedAttempt" }), {
      area: "estudar",
      header: "Estudar",
      hash: "#/estudar",
    });
    assert.deepEqual(app.sessionLocation(null), { area: "estudar", header: "Estudar", hash: "#/estudar" });
  });

  it("voltar para Concursos keeps the session and shows continuar treino", async () => {
    const app = await load<AppModule>(APP_URL);
    const concursos = await load<ConcursosModule>(CONCURSOS_URL);
    const view = {
      mode: "diagnostic",
      examId: "diagnostic-session",
      step: "ask",
      index: 4,
      total: 10,
      statement: "Questão em aberto",
    };

    const container = fakeNode("section");
    const routed: string[] = [];
    const commands: string[] = [];
    concursos.renderContinueTraining(view, container, fakeDocument(), {
      resume: (hash: string) => routed.push(hash),
      onCommand: (command: string) => commands.push(command),
    });

    const text = textOf(container);
    assert.match(text, /continuar treino/i);
    assert.match(text, /Treino diagnóstico em andamento/);
    assert.equal(view.examId, "diagnostic-session", "the session is not closed");

    const resume = buttonByText(container, "continuar treino");
    assert.ok(resume !== undefined);
    resume.dispatch("click");
    assert.deepEqual(routed, ["#/concursos/sessao"], "resume returns to the session pane");
    assert.deepEqual(commands, [], "leaving the session never sends a command");
    assert.equal(app.CONCURSOS_HASH, "#/concursos");
  });

  it("the stream notice for a pinned question is one line", async () => {
    const app = await load<AppModule>(APP_URL);
    const notice =
      "Learning_OS: treino diagnóstico · 10 questão(ões).\n" +
      "Questão 4/10 (múltipla escolha) — Em um banco de dados relacional, o que a chave primária garante?\n" +
      "A) unicidade da linha\nB) ausência de índices";

    const collapsed = app.collapseQuestionNotice(notice, { mode: "diagnostic", step: "retest" });
    assert.equal(collapsed, "Questão 4/10 · reteste sem ajuda, fonte fechada");
    assert.equal(collapsed.split("\n").length, 1, "the pinned card is the only full copy");
    assert.doesNotMatch(collapsed, /chave primária/, "the statement is not printed twice");

    const training = app.collapseQuestionNotice(notice, { mode: "diagnostic", step: "ask" });
    assert.equal(training, "Questão 4/10 · treino sem ajuda, fonte fechada");

    assert.equal(app.collapseQuestionNotice(notice, null), notice, "without a pinned session the notice is untouched");
  });

  it("skill ids are shown as labels", async () => {
    const estudar = await load<EstudarModule>(ESTUDAR_URL);
    const views = await load<ConcursosViewModule>(CONCURSOS_VIEW_URL);
    const knowledge = [{ skill: "fg_formacao_geral", label: "Formação Geral" }];

    assert.equal(views.skillLabel("fg_formacao_geral", knowledge), "Formação Geral");
    assert.equal(estudar.skillIdLabel("fg_formacao_geral", "Formação Geral"), "Formação Geral");

    const container = fakeNode("section");
    estudar.renderDiagnosticPinned(
      {
        mode: "diagnostic",
        examId: "diagnostic-session",
        step: "remediate",
        index: 4,
        total: 10,
        skill: "fg_formacao_geral",
        skillLabel: "Formação Geral",
      },
      container,
      fakeDocument(),
      () => {},
    );
    const text = textOf(container);
    assert.match(text, /Formação Geral/);
    assert.doesNotMatch(text, /fg_formacao_geral/, "the raw skill id never reaches the screen");

    const pinned = views.pinnedQuestionLine(
      { statement: "Qual é a função da chave primária?", skills: ["fg_formacao_geral"] },
      [],
      knowledge,
    );
    assert.deepEqual(pinned.skillLabels, ["Formação Geral"]);
    assert.equal(pinned.page, null, "no marker, no page button");
  });

  it("a visual question renders the crop as the statement and keeps the options as buttons", async () => {
    const estudar = await load<EstudarModule>(ESTUDAR_URL);
    const views = await load<ConcursosViewModule>(CONCURSOS_VIEW_URL);
    const poem = "b a p b o a a w m u n d o q r s t Qual é a leitura do poema visual?";
    const cropAssetId = "enade-2019-enade-2019-q02-crop1";

    const pinned = views.pinnedQuestionLine(
      { statement: poem, skills: [] },
      [{ assetId: cropAssetId, caption: null, ord: 0 }],
      [],
      true,
    );
    assert.equal(pinned.visual, true, "the unreadable statement is shown as a crop");
    assert.deepEqual(pinned.cropAssetIds, [cropAssetId]);
    assert.deepEqual(pinned.figures, [], "the crop is not repeated as an ordinary figure");
    assert.equal(pinned.extractedText, poem, "the raw extraction stays available for search");

    const container = fakeNode("section");
    const commands: string[] = [];
    estudar.renderDiagnosticPinned(
      {
        mode: "diagnostic",
        examId: "diagnostic-session",
        step: "ask",
        index: 1,
        total: 10,
        statement: pinned.statement,
        extractedText: pinned.extractedText,
        options: ["uma", "duas", "três", "quatro", "cinco"],
        visual: pinned.visual,
        cropAssetIds: pinned.cropAssetIds,
      },
      container,
      fakeDocument(),
      (command: string) => commands.push(command),
    );

    const images = allNodes(container).filter((node) => node.tag === "img");
    assert.equal(images.length, 1, "the crop is the statement");
    assert.match(images[0]?.className ?? "", /crop/);
    assert.match(images[0]?.src ?? "", /enade-2019-enade-2019-q02-crop1/);
    assert.match(textOf(container), /texto extraído/i, "the extraction is collapsed, not lost");

    const option = buttonByText(container, "A) uma");
    assert.ok(option !== undefined, "the option is still a button");
    option.dispatch("click");
    assert.deepEqual(commands, ["A"], "the answer path is unchanged");
  });
});
