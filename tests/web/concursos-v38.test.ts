/**
 * S-259 — Concursos: the index to choose from, a detail per concurso with its
 * trail, and the section rows in plural. The view builder and the page
 * renderer are both real; the fixture carries two editais and one simulation.
 */
import assert from "node:assert/strict";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, before, describe, it } from "node:test";

import { SqliteEvidenceStore } from "../../src/state/evidence-store.ts";
import { SqliteLearnerStore } from "../../src/state/learner-store.ts";
import { ensureProfile, type ProfilePaths, profilePaths } from "../../src/state/profiles.ts";
import type { ConcursosIndexView } from "../../web/views/concursos.ts";
import { loadView } from "../../web/views.ts";
import { createDom, type DomShim, installDom, type ShimElement } from "./dom-shim.ts";

const CONCURSOS_URL = new URL("../../web/public/areas/concursos.js", import.meta.url).href;
const PAGE_HREF = "http://127.0.0.1:9/?t=s259-concursos";

const FIRST_ID = "enade-ecomp-2026";
const FIRST_TITLE = "ENADE 2026 — Engenharia de Computação";
const SECOND_ID = "enade-ecomp-2025";
const SECOND_TITLE = "ENADE 2025 — Engenharia de Computação";

interface ConcursosModule {
  renderConcursosView(
    view: unknown,
    body: ShimElement,
    actions: ShimElement,
    documentRef: DomShim["document"],
    handlers?: Record<string, unknown>,
  ): void;
}

interface Fixture {
  paths: ProfilePaths;
  cleanup(): void;
}

let concursos: ConcursosModule;
let initialDom: DomShim;

before(async () => {
  initialDom = createDom({ href: PAGE_HREF, hash: "#/concursos" });
  installDom(initialDom);
  concursos = (await import(CONCURSOS_URL)) as ConcursosModule;
});

after(() => {
  installDom(initialDom);
});

function allNodes(root: ShimElement): ShimElement[] {
  return [root, ...root.children.flatMap(allNodes)];
}

function byClass(root: ShimElement, className: string): ShimElement[] {
  return allNodes(root).filter((node) => node.classList.contains(className));
}

function textOf(root: ShimElement): string {
  return [root.textContent, ...root.children.map(textOf)].join(" ");
}

function flatText(root: ShimElement): string {
  return textOf(root).replace(/\s+/g, " ").trim();
}

function futureDate(days: number): string {
  return new Date(Date.now() + days * 86_400_000).toISOString();
}

interface ProfileInput {
  profileId: string;
  title: string;
  year: number;
  knowledgeCount: number;
  examDate?: string;
}

function makeFixture(profiles: ProfileInput[]): Fixture {
  const dataDir = mkdtempSync(join(tmpdir(), "learning-os-concursos-v38-"));
  const paths = profilePaths(dataDir, "default");
  ensureProfile(paths);
  writeFileSync(join(dataDir, "active-profile"), "default\n", "utf8");

  const evidence = new SqliteEvidenceStore(paths.evidenceDb);
  try {
    for (const profile of profiles) {
      const knowledge = Array.from({ length: profile.knowledgeCount }, (_, index) => ({
        skill: index === 0 ? "fg_formacao_geral" : `ce_topico_${index}`,
        label: index === 0 ? "Formação Geral" : `Tópico ${index}`,
      }));
      evidence.addProfile({
        profileId: profile.profileId,
        title: profile.title,
        board: "INEP/ENADE",
        year: profile.year,
        ...(profile.examDate === undefined ? {} : { examDate: profile.examDate }),
        durationMinutes: 240,
        optionsPerQuestion: 5,
        sections: [
          { id: "fg", label: "Formação Geral", kind: "multiple_choice", count: 15, skills: ["fg_formacao_geral"] },
          { id: "ce", label: "Componente Específico", kind: "discursive", count: 5, skills: ["ce_topico_1"] },
        ],
        knowledge,
      });
    }
  } finally {
    evidence.close();
  }

  const learner = new SqliteLearnerStore(paths.learnerDb);
  try {
    if (profiles.some((profile) => profile.profileId === FIRST_ID)) {
      learner.recordExamResult({
        examId: "exam-ultimo",
        bankId: "enade-2023",
        profileId: FIRST_ID,
        startedAt: "2026-12-21T10:00:00.000Z",
        submittedAt: new Date().toISOString(),
        minutes: 60,
        n: 2,
        skillsFilter: null,
        correct: 1,
        total: 2,
        pending: 0,
        items: [],
        reportText: "RELATÓRIO · 1/2",
      });
    }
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

function twoProfileFixture(): Fixture {
  return makeFixture([
    { profileId: FIRST_ID, title: FIRST_TITLE, year: 2026, knowledgeCount: 21, examDate: futureDate(14) },
    { profileId: SECOND_ID, title: SECOND_TITLE, year: 2025, knowledgeCount: 2 },
  ]);
}

function indexFor(fixture: Fixture, id?: string): ConcursosIndexView {
  return loadView(fixture.paths, "concursos.index", id === undefined ? {} : { id }) as unknown as ConcursosIndexView;
}

function renderAt(
  view: unknown,
  hash: string,
  handlers: Record<string, unknown> = {},
): { dom: DomShim; body: ShimElement; actions: ShimElement } {
  const dom = createDom({ href: PAGE_HREF, hash });
  installDom(dom);
  const body = dom.document.createElement("div");
  const actions = dom.document.createElement("div");
  concursos.renderConcursosView(view, body, actions, dom.document, {
    open: () => {},
    onCommand: () => {},
    ...handlers,
  });
  return { dom, body, actions };
}

describe("S-259 — Concursos: index, detail trail and plural rows", () => {
  it("#/concursos renders the index with one card per concurso and a Novo concurso card", () => {
    const fixture = twoProfileFixture();
    try {
      const view = indexFor(fixture);
      assert.equal(view.area, "concursos.index");
      assert.equal(view.cards.length, 2, "one card per concurso");
      const first = view.cards.find((card) => card.profileId === FIRST_ID);
      assert.ok(first);
      assert.equal(first.title, FIRST_TITLE);
      assert.equal(first.kindLine, "INEP/ENADE · 2026");
      assert.equal(first.objectsMet, 0);
      assert.equal(first.objectsTotal, 21);
      assert.equal(first.lastExam?.correct, 1);
      assert.equal(first.lastExam?.total, 2);
      assert.ok(first.examDate, "the exam date reaches the card");

      const commands: string[] = [];
      const { body } = renderAt(view, "#/concursos", {
        onCommand: (command: string) => commands.push(command),
      });
      assert.equal(byClass(body, "concurso-card-profile").length, 2);
      assert.equal(byClass(body, "concurso-new-card").length, 1);
      const firstCard = byClass(body, "concurso-card-profile").find((card) => textOf(card).includes(FIRST_TITLE));
      assert.ok(firstCard, "the first concurso has its card");
      const firstText = flatText(firstCard);
      assert.match(firstText, /INEP\/ENADE · 2026/);
      assert.match(firstText, /0 de 21 objetos de conhecimento/);
      assert.match(firstText, /1\/2/);
      assert.match(firstText, /faltam \d+ dias/);
      assert.ok(byClass(firstCard, "concurso-card-open").some((node) => node.textContent === "Abrir"));

      const secondCard = byClass(body, "concurso-card-profile").find((card) => textOf(card).includes(SECOND_TITLE));
      assert.ok(secondCard);
      assert.match(flatText(secondCard), /nenhum simulado ainda/);

      const newCard = byClass(body, "concurso-new-card")[0];
      assert.ok(newCard);
      assert.match(flatText(newCard), /Novo concurso/);
      const add = byClass(newCard, "concurso-new-open")[0];
      assert.ok(add);
      add.dispatchEvent({ type: "click" });
      assert.deepEqual(commands, ["/concurso add"], "Novo concurso starts the existing add flow");
    } finally {
      fixture.cleanup();
    }
  });

  it("the index shows Continuar for the selected concurso", () => {
    const fixture = twoProfileFixture();
    try {
      const view = indexFor(fixture, FIRST_ID);
      assert.equal(view.selectedProfileId, FIRST_ID);
      const opened: [string, string | undefined][] = [];
      const { body } = renderAt(view, "#/concursos", {
        open: (next: string, id?: string) => opened.push([next, id]),
      });
      const strip = byClass(body, "concurso-continue")[0];
      assert.ok(strip, "the index has a Continuar line");
      assert.match(flatText(strip), new RegExp(`Continuar: ${FIRST_TITLE.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}`));
      const open = byClass(strip, "concurso-continue-open")[0];
      assert.ok(open);
      assert.equal(open.textContent, "Abrir");
      assert.equal(open.classList.contains("btn--primary"), true);
      open.dispatchEvent({ type: "click" });
      assert.deepEqual(opened.at(-1), ["concursos.visao", FIRST_ID]);
    } finally {
      fixture.cleanup();
    }
  });

  it("with one concurso the index still shows and does not open it", () => {
    const fixture = makeFixture([
      { profileId: FIRST_ID, title: FIRST_TITLE, year: 2026, knowledgeCount: 21, examDate: futureDate(10) },
    ]);
    try {
      const view = indexFor(fixture);
      assert.equal(view.cards.length, 1);
      const opened: unknown[] = [];
      const { body } = renderAt(view, "#/concursos", { open: (...args: unknown[]) => opened.push(args) });
      assert.equal(opened.length, 0, "showing the index never auto-opens the single concurso");
      assert.equal(byClass(body, "concurso-card-profile").length, 1);
      assert.equal(byClass(body, "concurso-new-card").length, 1);
      assert.match(flatText(body), new RegExp(FIRST_TITLE));
    } finally {
      fixture.cleanup();
    }
  });

  it("with no concurso the index shows one sentence and Cadastrar concurso", () => {
    const fixture = makeFixture([]);
    try {
      const view = indexFor(fixture);
      assert.equal(view.cards.length, 0);
      assert.equal(view.selectedProfileId, null);
      const commands: string[] = [];
      const { body } = renderAt(view, "#/concursos", {
        onCommand: (command: string) => commands.push(command),
      });
      const empty = byClass(body, "concurso-index-empty")[0];
      assert.ok(empty, "the empty state is shown");
      assert.match(flatText(empty), /Comece cadastrando um concurso/);
      const notes = byClass(empty, "area-note");
      assert.equal(notes.length, 1, "one sentence explains the empty state");
      const cta = byClass(empty, "concurso-empty-action")[0];
      assert.ok(cta);
      assert.equal(cta.textContent, "Cadastrar concurso");
      assert.equal(cta.classList.contains("btn--primary"), true);
      cta.dispatchEvent({ type: "click" });
      assert.deepEqual(commands, ["/concurso add"]);
    } finally {
      fixture.cleanup();
    }
  });

  it("#/concursos/<id> opens the detail with a trail and the title once", () => {
    const fixture = twoProfileFixture();
    try {
      const view = loadView(fixture.paths, "concursos.visao", { id: FIRST_ID });
      const { body } = renderAt(view, `#/concursos/${FIRST_ID}`);
      const trail = byClass(body, "concurso-trail")[0];
      assert.ok(trail, "the detail starts with a trail");
      const trailText = flatText(trail);
      assert.match(trailText, /Concursos › /);
      assert.ok(trailText.includes(FIRST_TITLE));
      const link = byClass(trail, "concurso-trail-link")[0];
      assert.equal(link?.tag.toLowerCase(), "a");
      assert.equal(link?.getAttribute("href"), "#/concursos");
      const current = byClass(trail, "concurso-trail-current")[0];
      assert.ok(current);
      assert.notEqual(current.tag.toLowerCase(), "a", "the current item is not a link");
      assert.equal(current.textContent, FIRST_TITLE);

      const headings = allNodes(body).filter(
        (node) => node.classList.contains("concurso-title") && node.textContent === FIRST_TITLE,
      );
      assert.equal(headings.length, 1, "the detail title is shown once, as its heading");
    } finally {
      fixture.cleanup();
    }
  });

  it("#/concursos/<id>/treinar opens the Treinar tab of that concurso", () => {
    const fixture = twoProfileFixture();
    try {
      const view = loadView(fixture.paths, "provas.simulados", { id: FIRST_ID });
      const { body } = renderAt(view, `#/concursos/${FIRST_ID}/treinar`);
      const active = byClass(body, "tab").filter((node) => node.classList.contains("active"));
      assert.equal(active.length, 1);
      assert.equal(active[0]?.textContent, "Treinar");
      assert.match(flatText(body), /Novo treino/, "the Treinar tab content is painted");
      const trail = byClass(body, "concurso-trail")[0];
      assert.ok(trail);
      assert.ok(flatText(trail ?? body).includes(FIRST_TITLE));
    } finally {
      fixture.cleanup();
    }
  });

  it("a legacy #/concursos/treinar redirects to the selected concurso's tab", () => {
    const fixture = twoProfileFixture();
    try {
      const view = indexFor(fixture, SECOND_ID);
      const opened: [string, string | undefined][] = [];
      const { dom } = renderAt(view, "#/concursos/treinar", {
        open: (next: string, id?: string) => opened.push([next, id]),
      });
      assert.equal(dom.window.location.hash, `#/concursos/${SECOND_ID}/treinar`);
      assert.deepEqual(opened.at(-1), ["provas.simulados", SECOND_ID]);
    } finally {
      fixture.cleanup();
    }

    const emptyFixture = makeFixture([]);
    try {
      const view = indexFor(emptyFixture);
      const { dom } = renderAt(view, "#/concursos/estudar");
      assert.equal(dom.window.location.hash, "#/concursos", "no profile sends the legacy tab to the index");
    } finally {
      emptyFixture.cleanup();
    }
  });

  it("opening a concurso from the index makes it the selected profile", () => {
    const fixture = twoProfileFixture();
    try {
      const view = indexFor(fixture);
      const opened: [string, string | undefined][] = [];
      const { dom, body } = renderAt(view, "#/concursos", {
        open: (next: string, id?: string) => opened.push([next, id]),
      });
      const card = byClass(body, "concurso-card-profile").find((node) => textOf(node).includes(FIRST_TITLE));
      assert.ok(card);
      const open = byClass(card, "concurso-card-open")[0];
      assert.ok(open);
      open.dispatchEvent({ type: "click" });
      assert.deepEqual(opened.at(-1), ["concursos.visao", FIRST_ID]);
      assert.equal(dom.window.location.hash, `#/concursos/${FIRST_ID}`);
      assert.equal(indexFor(fixture, FIRST_ID).selectedProfileId, FIRST_ID);
    } finally {
      fixture.cleanup();
    }
  });

  it("the detail has no Trocar de concurso select", () => {
    const fixture = twoProfileFixture();
    try {
      const view = loadView(fixture.paths, "concursos.visao", { id: FIRST_ID });
      const { body } = renderAt(view, `#/concursos/${FIRST_ID}`);
      assert.equal(byClass(body, "concurso-select").length, 0, "the old switcher is gone");
      assert.equal(byClass(body, "concurso-selector").length, 0);
      assert.doesNotMatch(flatText(body), /Trocar de concurso/);
      const all = byClass(body, "concurso-view-all")[0];
      assert.ok(all, "Ver todos sits next to the trail");
      assert.equal(all.getAttribute("href"), "#/concursos");
    } finally {
      fixture.cleanup();
    }
  });

  it("section lines use plural forms, never (ões)", () => {
    const fixture = twoProfileFixture();
    try {
      const view = loadView(fixture.paths, "concursos.visao", { id: FIRST_ID });
      const { body } = renderAt(view, `#/concursos/${FIRST_ID}`);
      const text = flatText(body);
      assert.doesNotMatch(text, /\(ões\)/);
      assert.match(text, /15 questões/);
      const rows = byClass(body, "concurso-section-row");
      assert.ok(rows.length > 0, "the section lines are rows");
      for (const row of rows) {
        assert.equal(byClass(row, "concurso-section-name").length, 1, "the name is on the left");
        assert.equal(byClass(row, "concurso-section-meta").length, 1, "kind and count are on the right");
      }
      const fg = rows.find((row) => textOf(row).includes("Formação Geral"));
      assert.ok(fg);
      assert.match(flatText(fg), /múltipla escolha/);
      assert.match(flatText(fg), /15 questões/);
    } finally {
      fixture.cleanup();
    }
  });
});
