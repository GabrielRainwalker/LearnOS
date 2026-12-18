/**
 * S-229 — Concursos V3.7: one concurso selector, a Treinar tab, Provas e
 * bancos separate and the perfil do edital card with a combobox.
 */
import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, before, describe, it } from "node:test";

import { SqliteEvidenceStore } from "../../src/state/evidence-store.ts";
import { SqliteLearnerStore } from "../../src/state/learner-store.ts";
import { ensureProfile, type ProfilePaths, profilePaths } from "../../src/state/profiles.ts";
import { loadView } from "../../web/views.ts";
import { createDom, type DomShim, installDom, type ShimElement } from "./dom-shim.ts";
import { assertDesignRules } from "./helpers/design-rules.ts";

const CONCURSOS_URL = new URL("../../web/public/areas/concursos.js", import.meta.url).href;
const CSS_URL = new URL("../../web/public/areas/concursos.css", import.meta.url);

const PROFILE_ID = "enade-ecomp-2026";
const SECOND_ID = "enade-ecomp-2025";
const TITLE = "ENADE 2026 — Engenharia de Computação";
const SECOND_TITLE = "ENADE 2025 — Engenharia de Computação";
const BANK_ID = "enade-2023";

interface ConcursosModule {
  CONCURSO_TABS: { id: string; label: string; view: string }[];
  renderConcursosView(
    view: unknown,
    body: ShimElement,
    actions: ShimElement,
    documentRef: DomShim["document"],
    handlers?: Record<string, unknown>,
  ): void;
  concursoHashTarget(hash: string): string;
  learnerProfileLabel(name: string | null | undefined): string;
}

let concursos: ConcursosModule;
let dom: DomShim;
let dataDir = "";
let paths: ProfilePaths;

function allNodes(root: ShimElement): ShimElement[] {
  return [root, ...root.children.flatMap(allNodes)];
}

function byClass(root: ShimElement, className: string): ShimElement[] {
  return allNodes(root).filter((node) => node.classList.contains(className));
}

function byText(root: ShimElement, text: string): ShimElement | undefined {
  return allNodes(root).find((node) => node.tag.toLowerCase() === "button" && node.textContent.trim() === text);
}

function textOf(root: ShimElement): string {
  return [root.textContent, ...root.children.map(textOf)].join(" ");
}

function render(view: unknown, handlers: Record<string, unknown> = {}): { body: ShimElement; actions: ShimElement } {
  const body = dom.document.createElement("div");
  const actions = dom.document.createElement("div");
  concursos.renderConcursosView(view, body, actions, dom.document, {
    open: () => {},
    onCommand: () => {},
    ...handlers,
  });
  return { body, actions };
}

function makeFixture(): { dataDir: string; paths: ProfilePaths; cleanup(): void } {
  const root = mkdtempSync(join(tmpdir(), "learning-os-concursos-v36-"));
  const profile = profilePaths(root, "default");
  ensureProfile(profile);
  ensureProfile(profilePaths(root, "gabriel"));
  writeFileSync(join(root, "active-profile"), "default\n", "utf8");

  const evidence = new SqliteEvidenceStore(profile.evidenceDb);
  try {
    evidence.addProfile({
      profileId: PROFILE_ID,
      title: TITLE,
      board: "INEP/ENADE",
      year: 2026,
      examDate: "2026-11-29T13:00:00.000Z",
      durationMinutes: 240,
      optionsPerQuestion: 5,
      sections: [{ id: "fg", label: "Formação Geral", kind: "multiple_choice", count: 15, skills: ["algoritmos"] }],
      knowledge: [
        { skill: "algoritmos", label: "Algoritmos, programação e estruturas de dados" },
        { skill: "redes", label: "Redes de computadores" },
      ],
    });
    evidence.addProfile({
      profileId: SECOND_ID,
      title: SECOND_TITLE,
      board: "INEP/ENADE",
      year: 2025,
      durationMinutes: 240,
      optionsPerQuestion: 5,
      sections: [{ id: "ce", label: "Componente Específico", kind: "multiple_choice", count: 30 }],
      knowledge: [{ skill: "redes", label: "Redes de computadores" }],
    });
    evidence.addSource({
      sourceId: `bank:${BANK_ID}`,
      hash: "sha256:banco-v36",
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
    ]);
  } finally {
    evidence.close();
  }

  const learner = new SqliteLearnerStore(profile.learnerDb);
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
          section: "fg",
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
          section: "fg",
        },
      ],
      reportText: "RELATÓRIO · 1/2",
    });
  } finally {
    learner.close();
  }

  return {
    dataDir: root,
    paths: profile,
    cleanup(): void {
      rmSync(root, { recursive: true, force: true });
    },
  };
}

function loadTab(tabId: string, id = PROFILE_ID): unknown {
  const tab = concursos.CONCURSO_TABS.find((candidate) => candidate.id === tabId);
  assert.ok(tab, `missing tab ${tabId}`);
  return loadView(paths, tab.view as never, { id });
}

before(async () => {
  dom = createDom({ href: "http://127.0.0.1:9/?t=concursos-v36", hash: "#/concursos" });
  installDom(dom);
  concursos = (await import(CONCURSOS_URL)) as ConcursosModule;
  const fixture = makeFixture();
  dataDir = fixture.dataDir;
  paths = fixture.paths;
});

after(() => {
  if (dataDir.length > 0) rmSync(dataDir, { recursive: true, force: true });
});

describe("S-229 — Concursos V3.7", () => {
  it("the area follows the V3.7 tokens: serif page title, hairline lists, at most one primary button per block", () => {
    const css = readFileSync(CSS_URL, "utf8");
    assert.doesNotMatch(css, /#[0-9a-fA-F]{3,8}\b/, "no raw colour hex in the area stylesheet");
    assert.doesNotMatch(css, /rgba?\(/, "no raw rgb colour in the area stylesheet");

    const titleBlock = /\.concurso-title\s*\{([^}]*)\}/.exec(css)?.[1] ?? "";
    assert.match(titleBlock, /font-family:\s*var\(--font-serif\)/, "the page title uses the serif token");
    assert.match(titleBlock, /font-size:\s*var\(--text-title\)/, "the page title uses the title scale");

    const hairline = /\.concurso-list\s*>\s*\*\s*\{([^}]*)\}/.exec(css)?.[1] ?? "";
    assert.match(hairline, /border-top:\s*1px solid var\(--rule\)/, "lists use a hairline separator");
    assert.doesNotMatch(hairline, /background|border-radius|box-shadow/, "a hairline row has no box");

    for (const tabId of ["visao", "treinar", "provas"]) {
      const { body } = render(loadTab(tabId));
      for (const card of byClass(body, "card")) {
        const primaries = allNodes(card).filter((node) => node.classList.contains("btn--primary"));
        assert.ok(primaries.length <= 1, `${tabId} has at most one primary action per card`);
      }
    }
  });

  it("there is one concurso selector and every tab follows it", () => {
    assert.deepEqual(
      concursos.CONCURSO_TABS.map((tab) => tab.label),
      ["Visão geral", "Estudar", "Treinar", "Provas e bancos", "Progresso"],
    );
    for (const tab of concursos.CONCURSO_TABS) {
      const opened: [string, string | undefined][] = [];
      const view = loadView(paths, tab.view as never, { id: SECOND_ID });
      const { body } = render(view, { open: (next: string, id?: string) => opened.push([next, id]) });
      const selectors = byClass(body, "concurso-select");
      assert.equal(selectors.length, 1, `${tab.id} has exactly one concurso selector`);
      assert.match(textOf(body), /Trocar de concurso/);
      assert.match(textOf(body), new RegExp(SECOND_TITLE.slice(0, 14)), `${tab.id} shows the chosen concurso`);
      assert.doesNotMatch(textOf(body), /Listar os bancos/, `${tab.id} has no list-banks button`);

      const tabs = byClass(body, "concurso-tab").filter((node) => node.tag.toLowerCase() === "button");
      assert.equal(tabs.length, concursos.CONCURSO_TABS.length);
      const trainTab = tabs.find((node) => node.textContent.trim() === "Treinar");
      assert.ok(trainTab);
      trainTab.dispatchEvent({ type: "click" });
      assert.deepEqual(opened.at(-1), ["provas.simulados", SECOND_ID], "a tab keeps the chosen concurso");

      const option = byClass(body, "combobox__option").find((node) => node.textContent === TITLE);
      assert.ok(option, `${tab.id} lists the other concurso`);
      option.dispatchEvent({ type: "click" });
      assert.deepEqual(opened.at(-1), [tab.view, PROFILE_ID], "the selector follows the current tab");
    }
  });

  it("Treinar has one primary Começar and shows continuar treino when one is in progress", () => {
    const view = loadTab("treinar") as Record<string, unknown>;
    const commands: string[] = [];
    const { body } = render(view, { onCommand: (command: string) => commands.push(command) });
    const starts = byText(body, "Começar");
    assert.ok(starts, "Treinar offers Começar");
    assert.ok(starts.classList.contains("btn--primary"), "Começar is the primary action");
    assert.equal(allNodes(body).filter((node) => node.textContent.trim() === "Começar").length, 1);

    const diagnostic = byClass(body, "exam-mode-diagnostic")[0];
    assert.ok(diagnostic);
    diagnostic.checked = true;
    starts.dispatchEvent({ type: "click" });
    assert.deepEqual(commands, [`/exam --profile ${PROFILE_ID} --diagnostic`]);

    const resumed: string[] = [];
    const running = {
      ...view,
      activeSession: { mode: "diagnostic", examId: "diag-1", index: 2, total: 10 },
    };
    const painted = render(running, { resume: (hash: string) => resumed.push(hash) });
    assert.match(textOf(painted.body), /continuar treino/);
    const children = painted.body.children;
    const continueIndex = children.findIndex(
      (node) => node.classList.contains("continue-training-host") || textOf(node).includes("continuar treino"),
    );
    const formIndex = children.findIndex((node) => node.classList.contains("treinar-form"));
    assert.ok(continueIndex !== -1 && formIndex !== -1 && continueIndex < formIndex, "continuar treino comes first");
    byText(painted.body, "continuar treino")?.dispatchEvent({ type: "click" });
    assert.deepEqual(resumed, ["#/concursos/sessao"]);
  });

  it("the profile is a combobox showing a name, never default", () => {
    assert.equal(concursos.learnerProfileLabel("default"), "Perfil padrão");
    assert.equal(concursos.learnerProfileLabel("gabriel"), "gabriel");

    const view = loadTab("visao");
    const commands: string[] = [];
    const { body } = render(view, { onCommand: (command: string) => commands.push(command) });
    const picker = byClass(body, "provas-profile-select")[0];
    assert.ok(picker, "the perfil do edital card carries the profile combobox");
    assert.notEqual(picker.tag.toLowerCase(), "select", "the profile is a combobox, not a native select");
    assert.ok(picker.classList.contains("combobox"));
    assert.equal(byClass(body, "profile-card").length > 0, true, "Perfis lives under Visão geral");
    assert.match(textOf(picker), /Perfil padrão/);
    assert.doesNotMatch(textOf(picker), /\bdefault\b/);
    const option = byClass(picker, "combobox__option").find((node) => node.textContent === "gabriel");
    assert.ok(option, "the named profile appears by its name");
    option.dispatchEvent({ type: "click" });
    assert.ok(commands.includes("/profile gabriel"));

    const named = render({ ...(view as Record<string, unknown>), activeLearnerProfile: "gabriel" });
    const namedPicker = byClass(named.body, "provas-profile-select")[0];
    assert.ok(namedPicker);
    assert.match(textOf(namedPicker), /gabriel/);
    assert.doesNotMatch(textOf(namedPicker).split("gabriel")[0] ?? "", /Perfil padrão/);
  });

  it("#/concursos/provas redirects to #/concursos/treinar", () => {
    assert.equal(concursos.concursoHashTarget("#/concursos/provas"), "#/concursos/treinar");
    const old = createDom({ href: "http://127.0.0.1:9/?t=concursos-v36", hash: "#/concursos/provas" });
    installDom(old);
    try {
      const view = loadView(paths, "concursos.visao");
      const body = old.document.createElement("div");
      const actions = old.document.createElement("div");
      concursos.renderConcursosView(view, body, actions, old.document, {
        open: () => {},
        onCommand: () => {},
      });
      assert.equal(old.window.location.hash, "#/concursos/treinar");
    } finally {
      installDom(dom);
    }
  });

  it("Concursos passes the design rules", () => {
    for (const tab of concursos.CONCURSO_TABS) {
      const view = loadView(paths, tab.view as never, { id: PROFILE_ID });
      const { body, actions } = render(view);
      assert.doesNotThrow(() => assertDesignRules(body, { area: `concursos ${tab.id}` }));
      assert.doesNotThrow(() => assertDesignRules(actions, { area: `concursos ${tab.id} actions` }));
    }
  });
});
