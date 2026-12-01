/**
 * S-156 — Concursos → Estudar.
 *
 * The view builder and the page renderer are both real. The fixture is one
 * edital with a linked past exam, one proposed candidate and one approved
 * source for the skill; the search radio is disabled by the explicit
 * availability the caller passes, exactly as a provider without
 * `compat.webSearch` would.
 */
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { describe, it } from "node:test";

import type { SourceCandidate } from "../../src/state/evidence-store.ts";
import { SqliteEvidenceStore } from "../../src/state/evidence-store.ts";
import { SqliteLearnerStore } from "../../src/state/learner-store.ts";
import { type ConcursosEstudarView, concursosEstudar } from "../../web/views/concursos.ts";

const PROFILE_ID = "enade-ecomp-2026";
const BANK_ID = "enade-ecomp-2023";
const SKILL = "redes";
const SEARCH_REASON = "o modelo do provedor ativo não declara compat.webSearch: true";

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
  name: string;
  checked: boolean;
  disabled: boolean;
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
  createElement(tag: string): FakeNode;
}

interface ConcursosModule {
  renderConcursosView(
    view: unknown,
    body: FakeNode,
    actions: FakeNode,
    documentRef: FakeDocument,
    handlers?: Record<string, unknown>,
  ): void;
}

const CONCURSOS_URL = new URL("../../web/public/areas/concursos.js", import.meta.url).href;

function fakeNode(tag: string): FakeNode {
  const node: FakeNode = {
    tag,
    className: "",
    textContent: "",
    value: "",
    type: "",
    name: "",
    checked: false,
    disabled: false,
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
  return { body: fakeNode("body"), createElement: (tag: string) => fakeNode(tag) };
}

function installGlobals(document: FakeDocument): void {
  const globals = globalThis as unknown as { document: FakeDocument; window: { location: { hash: string } } };
  globals.document = document;
  globals.window = { location: { hash: "#/concursos/estudar" } };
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
  view: ConcursosEstudarView;
  cleanup(): void;
}

function makeFixture(): Fixture {
  const dir = mkdtempSync(join(tmpdir(), "learning-os-estudar-"));
  const evidencePath = join(dir, "evidence.sqlite");
  const learnerPath = join(dir, "learner.sqlite");

  const evidence = new SqliteEvidenceStore(evidencePath);
  let proposed: SourceCandidate | undefined;
  try {
    evidence.addProfile({
      profileId: PROFILE_ID,
      title: "ENADE 2026 — Engenharia de Computação",
      board: "INEP/ENADE",
      year: 2026,
      durationMinutes: 240,
      optionsPerQuestion: 5,
      sections: [{ id: "ce", label: "Componente Específico", kind: "multiple_choice", count: 30 }],
      knowledge: [
        { skill: SKILL, label: "Redes de computadores", description: "Camadas, protocolos e segurança." },
        { skill: "algoritmos", label: "Algoritmos e estruturas de dados" },
      ],
    });
    evidence.addBank({
      bankId: BANK_ID,
      origin: "official",
      board: "INEP/ENADE",
      year: 2023,
      questions: [
        {
          questionId: "q-1",
          statement: "Qual camada entrega os pacotes fim a fim?",
          kind: "multiple_choice",
          options: ["física", "enlace", "rede", "transporte", "aplicação"],
          key: "D",
          skills: [SKILL],
        },
        {
          questionId: "q-2",
          statement: "Qual estrutura usa LIFO?",
          kind: "multiple_choice",
          options: ["fila", "pilha", "lista", "árvore", "grafo"],
          key: "B",
          skills: ["algoritmos"],
        },
      ],
    });
    evidence.linkBank(PROFILE_ID, BANK_ID);

    const seeded = evidence.addSourceCandidates([
      {
        subject: SKILL,
        profileId: PROFILE_ID,
        mode: "suggest",
        title: "Apostila de redes",
        author: "Autora Exemplo",
        locator: "cap. 3",
      },
      {
        subject: SKILL,
        profileId: PROFILE_ID,
        mode: "search",
        title: "Redes para concursos",
        url: "https://example.org/redes.pdf",
      },
    ]);
    proposed = seeded[0];
    const approved = seeded[1];
    assert.ok(proposed);
    assert.ok(approved);
    evidence.decideSourceCandidate(approved.candidateId, "approved");
  } finally {
    evidence.close();
  }

  const learner = new SqliteLearnerStore(learnerPath);
  try {
    learner.recordExamResult({
      examId: "exam-2023",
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
          skills: [SKILL],
          answer: "A",
          outcome: "wrong",
          rubricScore: null,
          rubricMax: null,
          seconds: 40,
          section: "ce",
        },
        {
          questionId: "q-2",
          kind: "multiple_choice",
          skills: ["algoritmos"],
          answer: "B",
          outcome: "correct",
          rubricScore: null,
          rubricMax: null,
          seconds: 40,
          section: "ce",
        },
      ],
      reportText: "RELATÓRIO · 1/2",
    });
  } finally {
    learner.close();
  }

  const evidenceDb = new DatabaseSync(evidencePath);
  const learnerDb = new DatabaseSync(learnerPath);
  const view = concursosEstudar(evidenceDb, learnerDb, [], PROFILE_ID, {
    search: { available: false, reason: SEARCH_REASON },
  });

  return {
    view,
    cleanup(): void {
      evidenceDb.close();
      learnerDb.close();
      rmSync(dir, { recursive: true, force: true });
    },
  };
}

describe("S-156 — Concursos → Estudar", () => {
  it("the search option is disabled with the reason when web search is unavailable", async () => {
    installGlobals(fakeDocument());
    const concursos = await loadConcursos();
    const fixture = makeFixture();
    try {
      assert.equal(fixture.view.area, "concursos.estudar");
      assert.equal(fixture.view.profile?.profileId, PROFILE_ID);
      assert.equal(fixture.view.search.available, false);
      assert.equal(fixture.view.search.reason, SEARCH_REASON);
      assert.deepEqual(
        fixture.view.objects.map((object) => object.skill),
        [SKILL, "algoritmos"],
        "the plan is ordered: the weakest is the one with a wrong answer",
      );
      assert.equal(fixture.view.objects.find((object) => object.skill === SKILL)?.pastQuestions, 1);
      assert.equal(fixture.view.objects.find((object) => object.skill === SKILL)?.pendingCandidates, 1);

      const body = fakeNode("div");
      concursos.renderConcursosView(fixture.view, body, fakeNode("div"), fakeDocument(), {
        onCommand: () => {},
        open: () => {},
      });

      const search = byClass(body, "estudar-mode-search")[0];
      assert.ok(search, "the search option is shown");
      assert.equal(search.disabled, true, "it is disabled when the provider has no web search");
      assert.ok(textOf(body).includes(SEARCH_REASON), "the reason is visible next to the option");
      const suggest = byClass(body, "estudar-mode-suggest")[0];
      assert.ok(suggest);
      assert.equal(suggest.checked, true, "the suggestion mode is the available choice");
    } finally {
      fixture.cleanup();
    }
  });

  it("Abrir e aprovar sends /sources approve", async () => {
    installGlobals(fakeDocument());
    const concursos = await loadConcursos();
    const fixture = makeFixture();
    try {
      const body = fakeNode("div");
      const sent: string[] = [];
      concursos.renderConcursosView(fixture.view, body, fakeNode("div"), fakeDocument(), {
        onCommand: (command: string) => sent.push(command),
        open: () => {},
      });

      const approve = byClass(body, "candidate-approve")[0];
      assert.ok(approve, "the pending candidate offers Abrir e aprovar");
      approve.click();
      assert.equal(sent.length, 1);
      assert.match(sent[0] ?? "", /^\/sources approve cand-/);

      const reject = byClass(body, "candidate-reject")[0];
      assert.ok(reject, "and Recusar");
      reject.click();
      assert.match(sent.at(-1) ?? "", /^\/sources reject cand-/);
    } finally {
      fixture.cleanup();
    }
  });

  it("Treinar 10 questões sends a diagnostic exam filtered by the skill", async () => {
    installGlobals(fakeDocument());
    const concursos = await loadConcursos();
    const fixture = makeFixture();
    try {
      const body = fakeNode("div");
      const sent: string[] = [];
      concursos.renderConcursosView(fixture.view, body, fakeNode("div"), fakeDocument(), {
        onCommand: (command: string) => sent.push(command),
        open: () => {},
      });

      const train = byClass(body, "estudar-train").find((node) => textOf(node).includes("Treinar 10"));
      assert.ok(train, "the object offers Treinar 10 questões do tópico");
      train.click();
      assert.equal(sent.length, 1);
      assert.equal(
        sent[0],
        `/exam --profile ${PROFILE_ID} --skills ${SKILL} --n 10 --diagnostic`,
        "the training is a diagnostic draw of ten questions of this skill",
      );
    } finally {
      fixture.cleanup();
    }
  });
});
