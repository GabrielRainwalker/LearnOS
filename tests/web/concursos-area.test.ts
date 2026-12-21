/**
 * S-153 — the Concursos area.
 *
 * The views are read-only payloads built from a real profile: the Visão geral
 * carries the edital and its rules with origin and status, the Provas tabs keep
 * the S-133 ids as aliases, and Progresso reads the same stored simulations.
 * The page is a plain ES module driven by a tiny fake document, like the other
 * area tests; the simulation card is the S-134 one, now in focus mode.
 */
import assert from "node:assert/strict";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, it } from "node:test";

import { SqliteEvidenceStore } from "../../src/state/evidence-store.ts";
import { SqliteLearnerStore } from "../../src/state/learner-store.ts";
import { ensureProfile, type ProfilePaths, profilePaths } from "../../src/state/profiles.ts";
import {
  type ConcursosProgressoView,
  type ConcursosVisaoView,
  isViewArea,
  loadView,
  type ProvasPerfisView,
} from "../../web/views.ts";

const PROFILE_ID = "enade-ecomp-2026";
const BANK_ID = "enade-ecomp-2023";

interface FakeClassList {
  add(name: string): void;
  remove(name: string): void;
  contains(name: string): boolean;
  toggle(name: string, force?: boolean): void;
}

interface FakeNode {
  tag: string;
  className: string;
  textContent: string;
  value: string;
  type: string;
  checked: boolean;
  hidden: boolean;
  attrs: Record<string, string>;
  children: FakeNode[];
  listeners: Record<string, ((event?: Record<string, unknown>) => void)[]>;
  classList: FakeClassList;
  append(...nodes: FakeNode[]): void;
  replaceChildren(...nodes: FakeNode[]): void;
  setAttribute(name: string, value: string): void;
  addEventListener(type: string, listener: (event?: Record<string, unknown>) => void): void;
  dispatch(type: string, event?: Record<string, unknown>): void;
  click(): void;
}

interface FakeDocument {
  body: FakeNode;
  listeners: Record<string, ((event?: Record<string, unknown>) => void)[]>;
  createElement(tag: string): FakeNode;
  addEventListener(type: string, listener: (event?: Record<string, unknown>) => void): void;
  removeEventListener(type: string, listener: (event?: Record<string, unknown>) => void): void;
  dispatch(type: string, event?: Record<string, unknown>): void;
}

interface ConcursosModule {
  CONCURSO_TABS: { id: string; label: string; view: string }[];
  renderConcursosView(
    view: unknown,
    body: FakeNode,
    actions: FakeNode,
    documentRef: FakeDocument,
    handlers?: Record<string, unknown>,
  ): void;
  renderProvasView(
    view: unknown,
    body: FakeNode,
    actions: FakeNode,
    documentRef: FakeDocument,
    handlers?: Record<string, unknown>,
  ): void;
  renderExamCard(
    container: FakeNode,
    view: Record<string, unknown>,
    documentRef: FakeDocument,
    handlers?: Record<string, unknown>,
  ): { element: FakeNode; header: FakeNode; submit: FakeNode };
  renderExamReport(
    container: FakeNode,
    report: Record<string, unknown>,
    documentRef: FakeDocument,
    handlers?: Record<string, unknown>,
  ): { element: FakeNode };
  updateExamHeader(record: unknown, view: Record<string, unknown>, now?: number): void;
  examKeyLetter(view: Record<string, unknown>, key: string): string | null;
  examCommand(choice: Record<string, unknown>): string;
  confirmRulesCommand(profileId: string, keys: readonly string[]): string;
  bankImportCommand(provaPath: string): string;
  bankBuildCommand(input: Record<string, unknown>): string;
  provasTabFor(area: string): string;
}

const CONCURSOS_URL = new URL("../../web/public/areas/concursos.js", import.meta.url).href;

function fakeNode(tag: string): FakeNode {
  const node: FakeNode = {
    tag,
    className: "",
    textContent: "",
    value: "",
    type: "",
    checked: false,
    hidden: false,
    attrs: {},
    children: [],
    listeners: {},
    classList: {
      add(name: string): void {
        const names = new Set(node.className.split(/\s+/).filter((entry) => entry.length > 0));
        names.add(name);
        node.className = [...names].join(" ");
      },
      remove(name: string): void {
        node.className = node.className
          .split(/\s+/)
          .filter((entry) => entry.length > 0 && entry !== name)
          .join(" ");
      },
      contains(name: string): boolean {
        return node.className.split(/\s+/).includes(name);
      },
      toggle(name: string, force?: boolean): void {
        const next = force === undefined ? !node.classList.contains(name) : force;
        if (next) node.classList.add(name);
        else node.classList.remove(name);
      },
    },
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
      const list = this.listeners[type] ?? [];
      list.push(listener);
      this.listeners[type] = list;
    },
    dispatch(type: string, event?: Record<string, unknown>): void {
      for (const listener of this.listeners[type] ?? []) listener(event);
    },
    click(): void {
      this.dispatch("click", { type: "click" });
    },
  };
  return node;
}

function fakeDocument(): FakeDocument {
  const body = fakeNode("body");
  return {
    body,
    listeners: {},
    createElement: (tag: string) => fakeNode(tag),
    addEventListener(type: string, listener: (event?: Record<string, unknown>) => void): void {
      const list = this.listeners[type] ?? [];
      list.push(listener);
      this.listeners[type] = list;
    },
    removeEventListener(type: string, listener: (event?: Record<string, unknown>) => void): void {
      this.listeners[type] = (this.listeners[type] ?? []).filter((entry) => entry !== listener);
    },
    dispatch(type: string, event?: Record<string, unknown>): void {
      for (const listener of [...(this.listeners[type] ?? [])]) listener(event);
    },
  };
}

function installGlobals(document: FakeDocument): void {
  const globals = globalThis as unknown as { document: FakeDocument; window: { location: { hash: string } } };
  globals.document = document;
  globals.window = { location: { hash: "#/concursos" } };
}

function allNodes(node: FakeNode): FakeNode[] {
  return [node, ...node.children.flatMap(allNodes)];
}

function byClass(node: FakeNode, className: string): FakeNode[] {
  return allNodes(node).filter((child) => child.className.split(/\s+/).includes(className));
}

function textOf(node: FakeNode): string {
  return [node.textContent, ...node.children.map(textOf)].join(" ");
}

async function loadConcursos(): Promise<ConcursosModule> {
  return (await import(CONCURSOS_URL)) as ConcursosModule;
}

interface Fixture {
  paths: ProfilePaths;
  cleanup(): void;
}

function makeFixture(): Fixture {
  const dataDir = mkdtempSync(join(tmpdir(), "learning-os-concursos-area-"));
  const paths = profilePaths(dataDir, "default");
  ensureProfile(paths);
  writeFileSync(join(dataDir, "active-profile"), "default\n", "utf8");

  const evidence = new SqliteEvidenceStore(paths.evidenceDb);
  try {
    evidence.addProfile({
      profileId: PROFILE_ID,
      title: "ENADE 2026 — Engenharia de Computação",
      board: "INEP/ENADE",
      year: 2026,
      examDate: "2026-11-29T13:00:00.000Z",
      durationMinutes: 240,
      optionsPerQuestion: 5,
      sections: [
        { id: "fg", label: "Formação Geral", kind: "multiple_choice", count: 15 },
        { id: "ce-obj", label: "Componente Específico", kind: "multiple_choice", count: 30 },
      ],
      knowledge: [
        { skill: "algoritmos", label: "Algoritmos, programação e estruturas de dados" },
        { skill: "redes", label: "Redes de computadores" },
      ],
    });
    evidence.addSource({
      sourceId: `bank:${BANK_ID}`,
      hash: "sha256:banco-enade-2023",
      role: "exercise",
      authority: 1,
      lineage: "independent",
      title: "Banco ENADE 2023",
    });
    evidence.addBank({
      bankId: BANK_ID,
      origin: "official",
      board: "INEP/ENADE",
      year: 2023,
      questions: [
        {
          questionId: "q-1",
          statement: "Qual estrutura de dados usa a política LIFO?",
          kind: "multiple_choice",
          options: ["fila", "pilha", "lista", "árvore", "grafo"],
          key: "B",
          skills: ["algoritmos"],
        },
      ],
    });
    evidence.linkBank(PROFILE_ID, BANK_ID);
    evidence.proposeExamRules([
      {
        profileId: PROFILE_ID,
        key: "optionsPerQuestion",
        value: 5,
        origin: { kind: "past_exam", ref: "2014–2023" },
      },
      {
        profileId: PROFILE_ID,
        key: "wrongPenalty",
        value: 1,
        origin: { kind: "learner", ref: "você disse" },
      },
      {
        profileId: PROFILE_ID,
        key: "blankScoresZero",
        value: true,
        origin: { kind: "learner", ref: "Nota Técnica 15/2026" },
      },
    ]);
    evidence.confirmExamRules(PROFILE_ID, ["blankScoresZero"]);
  } finally {
    evidence.close();
  }

  const learner = new SqliteLearnerStore(paths.learnerDb);
  try {
    learner.recordExamResult({
      examId: "exam-2019",
      bankId: BANK_ID,
      profileId: PROFILE_ID,
      startedAt: "2026-11-25T10:00:00.000Z",
      submittedAt: "2026-11-25T11:00:00.000Z",
      minutes: 60,
      n: 2,
      skillsFilter: null,
      correct: 1,
      total: 2,
      pending: 0,
      items: [
        {
          questionId: "q-1",
          kind: "multiple_choice",
          skills: ["algoritmos"],
          answer: "A",
          outcome: "wrong",
          rubricScore: null,
          rubricMax: null,
          seconds: 40,
          section: "ce-obj",
        },
        {
          questionId: "q-2",
          kind: "multiple_choice",
          skills: ["redes"],
          answer: "B",
          outcome: "correct",
          rubricScore: null,
          rubricMax: null,
          seconds: 40,
          section: "ce-obj",
        },
      ],
      reportText: "RELATÓRIO · 1/2",
    });
  } finally {
    learner.close();
  }

  return {
    paths,
    cleanup(): void {
      rmSync(dataDir, { recursive: true, force: true });
    },
  };
}

/** One simulation question with fewer than five options, as the focus card sees it. */
function examView(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    area: "exam.current",
    examId: "exam-active",
    index: 1,
    total: 2,
    kind: "multiple_choice",
    statement: "Qual estrutura de dados usa a política LIFO?",
    options: ["fila", "pilha", "lista"],
    figureIds: [],
    deadlineAt: new Date(Date.now() + 5 * 60 * 1000).toISOString(),
    ...overrides,
  };
}

describe("S-153 — Concursos area", () => {
  it("a Windows path is quoted without escaping backslashes", async () => {
    installGlobals(fakeDocument());
    const concursos = await loadConcursos();
    const prova = "C:\\Users\\Gabriel\\provas\\enade.pdf";
    assert.equal(
      concursos.bankImportCommand(prova),
      `/bank import "${prova}"`,
      "the path reaches the command with one backslash per separator",
    );
    assert.equal(concursos.bankImportCommand(prova).includes("\\\\"), false, "no doubled backslashes");

    const build = concursos.bankBuildCommand({ prova, name: "ENADE 2024" });
    assert.ok(build.startsWith(`/bank build --prova "${prova}"`), build);
    assert.equal(build.includes("\\\\"), false, "the build command quotes the same way");

    assert.equal(
      concursos.bankImportCommand('C:\\provas\\"citada".pdf'),
      "",
      "a path with a quote is refused instead of escaped",
    );
  });

  it("Visão geral lists each rule with its origin and draft or confirmed status", async () => {
    installGlobals(fakeDocument());
    const concursos = await loadConcursos();
    const fixture = makeFixture();
    try {
      const view = loadView(fixture.paths, "concursos.visao") as ConcursosVisaoView;
      assert.equal(view.area, "concursos.visao");
      assert.equal(view.profile?.profileId, PROFILE_ID);
      assert.deepEqual(
        view.rules.map((rule) => [rule.key, rule.status]),
        [
          ["blankScoresZero", "confirmed"],
          ["optionsPerQuestion", "draft"],
          ["wrongPenalty", "draft"],
        ],
      );
      assert.deepEqual(view.rules.find((rule) => rule.key === "optionsPerQuestion")?.origin, {
        kind: "past_exam",
        ref: "2014–2023",
      });

      const document = fakeDocument();
      const body = fakeNode("div");
      const actions = fakeNode("div");
      concursos.renderConcursosView(view, body, actions, document, { onCommand: () => {} });

      const text = textOf(body);
      assert.match(text, /ENADE 2026 — Engenharia de Computação/);
      assert.match(text, /INEP\/ENADE/);
      assert.match(text, /29\/11\/2026/);
      assert.match(text, /240 min/);
      assert.match(text, /Formação Geral/);
      assert.match(text, /Componente Específico/);
      assert.match(text, /Algoritmos, programação e estruturas de dados/);
      assert.match(text, /Redes de computadores/);

      const rules = byClass(body, "concurso-rule");
      assert.equal(rules.length, 3, "every rule is listed");
      const optionsRule = rules.find((rule) => textOf(rule).includes("optionsPerQuestion"));
      assert.ok(optionsRule, "the rule key is shown");
      assert.match(textOf(optionsRule), /provas 2014–2023/);
      assert.match(textOf(optionsRule), /rascunho/);

      const confirmed = rules.find((rule) => textOf(rule).includes("blankScoresZero"));
      assert.ok(confirmed);
      assert.match(textOf(confirmed), /Nota Técnica 15\/2026/);
      assert.match(textOf(confirmed), /confirmada/);

      assert.ok(byClass(body, "rule-propose")[0], "propor regras is offered");
      assert.ok(byClass(body, "rule-confirm")[0], "confirmar is offered");
    } finally {
      fixture.cleanup();
    }
  });

  it("confirmar sends /concurso rules confirm for the selected drafts", async () => {
    installGlobals(fakeDocument());
    const concursos = await loadConcursos();
    const fixture = makeFixture();
    try {
      const view = loadView(fixture.paths, "concursos.visao") as ConcursosVisaoView;
      const document = fakeDocument();
      const body = fakeNode("div");
      const sent: string[] = [];
      concursos.renderConcursosView(view, body, fakeNode("div"), document, {
        onCommand: (command: string) => sent.push(command),
      });

      const drafts = byClass(body, "rule-draft");
      assert.equal(drafts.length, 2, "only drafts are selectable");
      const selected = drafts.find((draft) => draft.value === "optionsPerQuestion");
      assert.ok(selected);
      selected.checked = true;

      byClass(body, "rule-confirm")[0]?.click();
      assert.deepEqual(
        sent,
        ["/concurso rules confirm enade-ecomp-2026 optionsPerQuestion"],
        "the command names the selected drafts only",
      );
      assert.equal(
        concursos.confirmRulesCommand(PROFILE_ID, ["wrongPenalty", "optionsPerQuestion"]),
        "/concurso rules confirm enade-ecomp-2026 optionsPerQuestion wrongPenalty",
      );

      // "propor regras" asks the helper to propose from the sources.
      byClass(body, "rule-propose")[0]?.click();
      assert.equal(sent.at(-1), "/concurso rules propose enade-ecomp-2026");
    } finally {
      fixture.cleanup();
    }
  });

  it("Novo simulado sends --diagnostic for Treino diagnóstico", async () => {
    installGlobals(fakeDocument());
    const concursos = await loadConcursos();
    const fixture = makeFixture();
    try {
      const view = loadView(fixture.paths, "provas.perfis") as ProvasPerfisView;
      const document = fakeDocument();
      const body = fakeNode("div");
      const sent: string[] = [];
      concursos.renderConcursosView(view, body, fakeNode("div"), document, {
        open: () => {},
        onCommand: (command: string) => sent.push(command),
      });

      const diagnostic = byClass(body, "exam-mode-diagnostic");
      assert.ok(diagnostic.length > 0, "the form offers Treino diagnóstico");
      assert.ok(byClass(body, "exam-mode-simulation").length > 0, "and Simulado de prova");
      const diagnosticRadio = diagnostic[0];
      assert.ok(diagnosticRadio);
      diagnosticRadio.checked = true;

      const start = byClass(body, "exam-start")[0];
      assert.ok(start, "the form starts a simulation");
      start.click();

      assert.equal(sent.length, 1);
      assert.match(sent[0] ?? "", /^\/exam /);
      assert.match(sent[0] ?? "", /--profile enade-ecomp-2026/);
      assert.match(sent[0] ?? "", /--diagnostic/);
      assert.equal(
        concursos.examCommand({ id: BANK_ID, source: "bank", diagnostic: true }),
        `/exam ${BANK_ID} --diagnostic`,
      );
    } finally {
      fixture.cleanup();
    }
  });

  it("focus mode hides the menu during a simulation and restores it after submit", async () => {
    installGlobals(fakeDocument());
    const concursos = await loadConcursos();
    const document = fakeDocument();
    const container = fakeNode("div");

    const record = concursos.renderExamCard(container, examView(), document, {
      onInput: () => {},
      confirm: () => true,
    });
    assert.ok(document.body.classList.contains("focus-mode"), "the menu and context column are hidden");

    concursos.updateExamHeader(record, examView({ deadlineAt: "2020-01-01T00:00:00.000Z" }), Date.now());
    assert.equal(document.body.classList.contains("focus-mode"), false, "at the deadline the menu comes back");

    concursos.renderExamCard(container, examView(), document, { onInput: () => {}, confirm: () => true });
    assert.ok(document.body.classList.contains("focus-mode"));

    concursos.renderExamReport(
      container,
      { examId: "exam-active", reportText: "RELATÓRIO · 1/2", items: [] },
      document,
      { onInput: () => {} },
    );
    assert.equal(document.body.classList.contains("focus-mode"), false, "after submission the menu is back");
  });

  it("letter keys answer only within the question's option count", async () => {
    installGlobals(fakeDocument());
    const concursos = await loadConcursos();

    const three = examView();
    assert.equal(concursos.examKeyLetter(three, "A"), "A");
    assert.equal(concursos.examKeyLetter(three, "C"), "C");
    assert.equal(concursos.examKeyLetter(three, "D"), null, "only the letters the question shows answer");
    assert.equal(concursos.examKeyLetter(three, "E"), null);

    const four = examView({ options: ["a", "b", "c", "d"] });
    assert.equal(concursos.examKeyLetter(four, "D"), "D");
    assert.equal(concursos.examKeyLetter(four, "E"), null);

    const certoErrado = examView({ kind: "true_false", options: ["Certo", "Errado"] });
    assert.equal(concursos.examKeyLetter(certoErrado, "C"), "C");
    assert.equal(concursos.examKeyLetter(certoErrado, "E"), "E");
    assert.equal(concursos.examKeyLetter(certoErrado, "A"), null, "certo/errado uses only C and E");

    // The card listens while the focus is not in a text field; Enter confirms.
    const document = fakeDocument();
    const sent: string[] = [];
    concursos.renderExamCard(fakeNode("div"), three, document, { onInput: (text: string) => sent.push(text) });
    document.dispatch("keydown", { key: "e", target: { tagName: "BODY" } });
    document.dispatch("keydown", { key: "Enter", target: { tagName: "BODY" } });
    assert.deepEqual(sent, [], "an out-of-range letter is ignored");

    document.dispatch("keydown", { key: "a", target: { tagName: "BODY" } });
    document.dispatch("keydown", { key: "Enter", target: { tagName: "BODY" } });
    assert.deepEqual(sent, ["A"]);

    const discursive = examView({ kind: "discursive", options: [], statement: "Explique a pilha." });
    document.dispatch("keydown", { key: "b", target: { tagName: "TEXTAREA" } });
    document.dispatch("keydown", { key: "Enter", target: { tagName: "TEXTAREA" } });
    assert.deepEqual(sent, ["A"], "a discursive answer keeps the textarea and ignores the letter keys");
    assert.equal(concursos.examKeyLetter(discursive, "A"), null);
  });

  it("old provas views still answer under their ids", async () => {
    installGlobals(fakeDocument());
    const concursos = await loadConcursos();
    const fixture = makeFixture();
    try {
      for (const area of [
        "provas.perfis",
        "provas.bancos",
        "provas.banco",
        "provas.simulados",
        "provas.simulado",
        "provas.desempenho",
      ] as const) {
        assert.equal(isViewArea(area), true, `${area} is still a known view`);
      }

      const view = loadView(fixture.paths, "provas.perfis") as ProvasPerfisView;
      const document = fakeDocument();
      const body = fakeNode("div");
      concursos.renderProvasView(view, body, fakeNode("div"), document, { open: () => {}, onCommand: () => {} });

      assert.equal(view.area, "provas.perfis");
      const text = textOf(body);
      assert.match(text, /Perfis/);
      assert.match(text, /ENADE 2026 — Engenharia de Computação/);
      assert.equal(concursos.provasTabFor("provas.perfis"), "perfis");
      assert.equal(concursos.provasTabFor("provas.banco"), "bancos");
      assert.equal(concursos.provasTabFor("concursos.visao"), "visao");
      assert.equal(concursos.provasTabFor("concursos.progresso"), "progresso");

      const progresso = loadView(fixture.paths, "concursos.progresso") as ConcursosProgressoView;
      assert.equal(progresso.area, "concursos.progresso");
      assert.equal(progresso.profile?.profileId, PROFILE_ID);
      assert.ok(progresso.simulations.some((simulation) => simulation.examId === "exam-2019"));
      assert.ok(progresso.objects.some((object) => object.label === "Algoritmos, programação e estruturas de dados"));
      assert.ok(progresso.weakest.length > 0, "the weakest objects are named");
    } finally {
      fixture.cleanup();
    }
  });
});
