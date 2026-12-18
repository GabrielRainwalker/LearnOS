/**
 * S-225 — Revisões: material titles and chapters, relative dates, one primary
 * action, collapsible material groups, the combobox filter without demos and
 * the V3.7 editorial tokens.
 */
import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { before, describe, it } from "node:test";
import type { ExerciseState, Phase, Target } from "../../src/core/types.ts";
import type { CatalogSet } from "../../src/packs/catalog.ts";
import { SqliteEvidenceStore } from "../../src/state/evidence-store.ts";
import { SqliteLearnerStore } from "../../src/state/learner-store.ts";
import { ensureProfile, type ProfilePaths, profilePaths } from "../../src/state/profiles.ts";
import type { ReviewsViewV37 } from "../../web/views/revisoes.ts";
import { loadView } from "../../web/views.ts";
import { createDom, installDom, type ShimElement } from "./dom-shim.ts";
import { assertDesignRules } from "./helpers/design-rules.ts";

interface RevisoesModule {
  renderReviews(view: unknown, body: ShimElement, onCommand: (command: string) => void): void;
}

const REVISOES_URL = new URL("../../web/public/areas/revisoes.js", import.meta.url).href;
const REVISOES_CSS_URL = new URL("../../web/public/areas/revisoes.css", import.meta.url);
const APP_CSS_URL = new URL("../../web/public/app.css", import.meta.url);
const PAGE_HREF = "http://127.0.0.1:9/?t=revisoes-v36";
const NOW = new Date("2026-12-18T12:00:00.000Z");

let revisoes: RevisoesModule;

before(async () => {
  const dom = createDom({ href: PAGE_HREF, hash: "#/revisoes" });
  installDom(dom);
  revisoes = (await import(REVISOES_URL)) as RevisoesModule;
});

function allNodes(root: ShimElement): ShimElement[] {
  return [root, ...root.children.flatMap(allNodes)];
}

function byClass(root: ShimElement, className: string): ShimElement[] {
  return allNodes(root).filter((node) => node.classList.contains(className));
}

function textOf(root: ShimElement): string {
  return root.textContent;
}

function buttonByText(root: ShimElement, label: string): ShimElement {
  const found = allNodes(root).find((node) => node.tag === "button" && node.textContent.trim() === label);
  assert.ok(found !== undefined, `missing button '${label}'`);
  return found;
}

function target(overrides: Partial<Target> & Pick<Target, "targetId" | "statement">): Target {
  return {
    domainId: "reading.generic",
    domainVersion: "1.0.0",
    retention: "fluente",
    requiredSlots: ["closed_production", "new_item_execution", "later_retrieval"],
    hiddenCues: [],
    publicParameters: {},
    ...overrides,
  };
}

const CAP4 = target({
  targetId: "callister-cap4-reconhecer",
  statement: "Reconhecer as imperfeições nos sólidos.",
  discipline: "material-x",
  publicParameters: {
    sourceId: "material-x",
    chapterOrd: 4,
    category: "reconhecer",
    itemId: "material-x-cap4-1",
  },
});

const CAP5 = target({
  targetId: "callister-cap5-aplicar",
  statement: "Aplicar o conceito de lacunas em um caso novo.",
  discipline: "material-x",
  publicParameters: {
    sourceId: "material-x",
    chapterOrd: 5,
    category: "aplicar",
    itemId: "material-x-cap5-1",
  },
});

const HALLIDAY2 = target({
  targetId: "halliday-cap2-reconhecer",
  statement: "Reconhecer as leis de Newton.",
  discipline: "material-y",
  publicParameters: {
    sourceId: "material-y",
    chapterOrd: 2,
    category: "reconhecer",
    itemId: "material-y-cap2-1",
  },
});

const DEMO = target({
  targetId: "adicao-tres-grupos",
  statement: "Some os grupos 5, 7 e 2.",
  discipline: "Aritmética",
});

const FUTURE = target({
  targetId: "callister-cap6-reconhecer",
  statement: "Reconhecer os diagramas de fase.",
  discipline: "material-x",
  publicParameters: {
    sourceId: "material-x",
    chapterOrd: 6,
    category: "reconhecer",
    itemId: "material-x-cap6-1",
  },
});

function exercise(
  sessionId: string,
  state: Target,
  schedule: { question: string; dueAt: string },
  phase: Phase,
): ExerciseState {
  return {
    sessionId,
    target: state,
    phase,
    sourceVisibility: "hidden",
    hintLevel: "none",
    currentItem: { itemId: state.targetId, publicParameters: state.publicParameters, kind: "original" },
    attempts: [],
    slots: [],
    violations: [],
    lastDiagnosis: null,
    schedule: {
      targetId: state.targetId,
      question: schedule.question,
      dueAt: schedule.dueAt,
      retrievals: 0,
      archived: false,
    },
    itemTainted: false,
    retrievalSessionId: null,
    rejectionStreak: 0,
    mode: "study",
    deadlineAt: null,
    submittedAt: null,
  };
}

interface Fixture {
  paths: ProfilePaths;
  catalog: CatalogSet;
  cleanup(): void;
}

function makeFixture(options: { futureOnly?: boolean } = {}): Fixture {
  const dataDir = mkdtempSync(join(tmpdir(), "learning-os-revisoes-v36-"));
  const paths = profilePaths(dataDir, "default");
  ensureProfile(paths);
  const catalog = { targets: [CAP4, CAP5, HALLIDAY2, DEMO, FUTURE], courses: [] } as unknown as CatalogSet;

  const learner = new SqliteLearnerStore(paths.learnerDb);
  try {
    if (options.futureOnly === true) {
      learner.save(
        exercise("s-future", FUTURE, { question: "Cite as fases.", dueAt: "2026-12-21T10:00:00.000Z" }, "Gate"),
      );
    } else {
      learner.save(
        exercise(
          "s-cap4",
          CAP4,
          { question: "O que é uma lacuna?", dueAt: "2026-12-18T10:00:00.000Z" },
          "ClosedAttempt",
        ),
      );
      learner.save(
        exercise("s-cap5", CAP5, { question: "Aplique o conceito.", dueAt: "2026-12-15T10:00:00.000Z" }, "Gate"),
      );
      learner.save(
        exercise("s-halliday2", HALLIDAY2, { question: "Enuncie as leis.", dueAt: "2026-12-18T09:00:00.000Z" }, "Gate"),
      );
      learner.save(
        exercise("s-future", FUTURE, { question: "Cite as fases.", dueAt: "2026-12-21T10:00:00.000Z" }, "Gate"),
      );
    }
  } finally {
    learner.close();
  }

  const evidence = new SqliteEvidenceStore(paths.evidenceDb);
  try {
    evidence.addSource({
      sourceId: "material-x",
      hash: "sha256:material-x",
      role: "primary",
      authority: 1,
      lineage: "independent",
      title: "Callister caps 4–5",
      pages: 200,
    });
    evidence.setChapters("material-x", [
      { ord: 1, title: "Estrutura atômica", startPage: 1, endPage: 20, origin: "manual" },
      { ord: 2, title: "Ligações químicas", startPage: 21, endPage: 40, origin: "manual" },
      { ord: 3, title: "Estrutura cristalina", startPage: 41, endPage: 60, origin: "manual" },
      { ord: 4, title: "Imperfeições nos Sólidos", startPage: 61, endPage: 90, origin: "manual" },
      { ord: 5, title: "Difusão", startPage: 91, endPage: 120, origin: "manual" },
      { ord: 6, title: "Diagramas de fase", startPage: 121, endPage: 150, origin: "manual" },
    ]);
    evidence.addSource({
      sourceId: "material-y",
      hash: "sha256:material-y",
      role: "primary",
      authority: 1,
      lineage: "independent",
      title: "Física Básica",
      pages: 150,
    });
    evidence.setChapters("material-y", [
      { ord: 1, title: "Cinemática", startPage: 1, endPage: 20, origin: "manual" },
      { ord: 2, title: "Leis de Newton", startPage: 21, endPage: 50, origin: "manual" },
    ]);
  } finally {
    evidence.close();
  }

  return {
    paths,
    catalog,
    cleanup(): void {
      rmSync(dataDir, { recursive: true, force: true });
    },
  };
}

function viewOf(fixture: Fixture): ReviewsViewV37 {
  return loadView(fixture.paths, "reviews", {
    now: NOW,
    timeZone: "UTC",
    catalog: fixture.catalog,
  }) as unknown as ReviewsViewV37;
}

function render(
  view: unknown,
  hash = "#/revisoes",
): {
  body: ShimElement;
  commands: string[];
  location: { hash: string };
} {
  const dom = createDom({ href: PAGE_HREF, hash });
  installDom(dom);
  const body = dom.document.createElement("div");
  const commands: string[] = [];
  revisoes.renderReviews(view, body, (command: string) => commands.push(command));
  return { body, commands, location: dom.window.location };
}

function rowWith(root: ShimElement, text: string): ShimElement {
  const row = byClass(root, "reviews-row").find((node) => node.textContent.includes(text));
  assert.ok(row !== undefined, `missing review row with '${text}'`);
  return row;
}

describe("S-225 — Revisões V3.7", () => {
  it("the area follows the V3.7 tokens: serif page title, hairline lists, at most one primary button per block", () => {
    const css = readFileSync(REVISOES_CSS_URL, "utf8");
    assert.doesNotMatch(css, /#[0-9a-f]{3,8}\b/iu, "no hardcoded colours in the area stylesheet");
    assert.doesNotMatch(css, /\brgba?\(/u, "no hardcoded rgb colours in the area stylesheet");
    assert.match(css, /var\(--rule\)/u, "hairline lists use the rule token");
    assert.match(css, /var\(--font-serif\)/u, "titles and statements use the serif token");
    assert.match(css, /var\(--label\)/u, "date labels use the label token");

    const appCss = readFileSync(APP_CSS_URL, "utf8");
    const titleRule = /header h1\s*\{([^}]*)\}/u.exec(appCss);
    assert.ok(titleRule !== null, "the shared page header has an h1 rule");
    assert.match(titleRule[1] ?? "", /font-family:\s*var\(--font-serif\)/u);
    assert.match(titleRule[1] ?? "", /font-size:\s*var\(--text-title\)/u);
    assert.match(titleRule[1] ?? "", /font-weight:\s*500/u);

    const fixture = makeFixture();
    try {
      const { body } = render(viewOf(fixture));
      const rows = byClass(body, "reviews-row");
      assert.ok(rows.length > 0, "the due reviews render as rows");
      for (const row of rows) {
        const primary = allNodes(row).filter((node) => node.classList.contains("btn--primary"));
        assert.equal(primary.length, 1, "each row has exactly one primary action");
        assert.equal(row.textContent.includes("Revisar"), true);
      }
      assert.equal(byClass(body, "card").length, 0, "reviews are hairline rows, not cards");
    } finally {
      fixture.cleanup();
    }
  });

  it("a due review shows material, chapter, statement and a relative date, never an id or ISO date", () => {
    const fixture = makeFixture();
    try {
      const view = viewOf(fixture);
      assert.equal(view.due.length, 3);
      const { body } = render(view);
      const text = textOf(body);

      assert.match(text, /Callister caps 4–5/u);
      assert.match(text, /Física Básica/u);
      assert.match(text, /Cap\. 4 · Imperfeições nos Sólidos/u);
      assert.match(text, /Reconhecer as imperfeições nos sólidos\./u);
      assert.match(text, /vence hoje/u);
      assert.match(text, /atrasada 3 dias/u);

      for (const forbidden of ["material-x", "material-y", "callister-cap4-reconhecer", "halliday-cap2-reconhecer"]) {
        assert.equal(text.includes(forbidden), false, `visible text never shows '${forbidden}'`);
      }
      assert.doesNotMatch(text, /\d{4}-\d{2}-\d{2}T\d{2}:/u, "no ISO timestamp in visible text");

      const materialLink = allNodes(body).find(
        (node) =>
          node.tag === "a" &&
          node.classList.contains("reviews-material") &&
          node.getAttribute("href") === "#/biblioteca/material-x" &&
          node.textContent.includes("Cap. 4"),
      );
      assert.ok(materialLink !== undefined, "the material title links to the S-209 material page");
      assert.match(materialLink.textContent, /Callister caps 4–5/u);
      assert.match(materialLink.textContent, /Cap\. 4/u);
    } finally {
      fixture.cleanup();
    }
  });

  it("Revisar sends retrieve and voltar ao exercício shows only with an unfinished exercise", () => {
    const fixture = makeFixture();
    try {
      const { body, commands } = render(viewOf(fixture));
      const unfinished = rowWith(body, "Reconhecer as imperfeições nos sólidos.");
      assert.match(unfinished.textContent, /voltar ao exercício/u);
      buttonByText(unfinished, "Revisar").dispatchEvent({ type: "click" });
      assert.deepEqual(commands, ["/retrieve"]);

      const finished = rowWith(body, "Aplicar o conceito de lacunas em um caso novo.");
      assert.equal(finished.textContent.includes("voltar ao exercício"), false);

      const resume = allNodes(unfinished).find((node) => node.textContent === "voltar ao exercício");
      assert.ok(resume !== undefined);
      resume.dispatchEvent({ type: "click" });
      assert.deepEqual(commands, ["/retrieve", "/study-resume s-cap4"]);

      const completedTarget = rowWith(body, "Reconhecer as leis de Newton.");
      assert.equal(completedTarget.textContent.includes("voltar ao exercício"), false);
    } finally {
      fixture.cleanup();
    }
  });

  it("reviews are grouped by material", () => {
    const fixture = makeFixture();
    try {
      const { body } = render(viewOf(fixture));
      const groups = byClass(body, "reviews-group");
      assert.equal(groups.length, 2, "one collapsible group per material");
      for (const group of groups) assert.equal(group.tag, "details");

      const callister = groups.find((group) => group.textContent.includes("Callister caps 4–5"));
      assert.ok(callister !== undefined);
      assert.match(callister.textContent, /2 revisões/u);
      assert.equal(
        byClass(callister, "reviews-row").filter((row) => row.textContent.includes("Callister caps")).length,
        2,
      );

      const physics = groups.find((group) => group.textContent.includes("Física Básica"));
      assert.ok(physics !== undefined);
      assert.match(physics.textContent, /1 revisão/u);
      assert.ok(physics.textContent.includes("Reconhecer as leis de Newton."));

      const empty = {
        area: "reviews",
        due: [],
        routine: null,
        disciplines: [],
        now: NOW.toISOString(),
        timeZone: "UTC",
        nextDueAt: "2026-12-21T10:00:00.000Z",
        actions: [],
        reminders: {
          path: "learning-os.ics",
          settings: { icsAuto: false },
          status: "reescrita automática: desligada",
        },
      };
      const emptyRender = render(empty);
      const emptyText = textOf(emptyRender.body);
      assert.match(emptyText, /Nenhuma revisão para hoje\. A próxima vence seg 21\/12\./u);
      assert.ok(buttonByText(emptyRender.body, "ver calendário"));
    } finally {
      fixture.cleanup();
    }
  });

  it("the discipline filter has no demos and labels sources by title", () => {
    const fixture = makeFixture();
    try {
      const view = viewOf(fixture);
      assert.deepEqual(view.disciplines, ["Callister caps 4–5", "Física Básica"]);
      const { body, location } = render(view);

      const combobox = byClass(body, "combobox")[0];
      assert.ok(combobox !== undefined, "the filter is the ui.js combobox");
      const labels = byClass(body, "combobox__option").map((node) => node.textContent.trim());
      assert.ok(labels.includes("Callister caps 4–5"));
      assert.ok(labels.includes("Física Básica"));
      assert.ok(labels.includes("Todas"));
      assert.equal(labels.includes("Aritmética"), false, "demo discipline is excluded");
      assert.equal(
        labels.some((label) => label.includes("material-")),
        false,
        "source ids are not labels",
      );
      assert.equal(textOf(body).includes("adicao-tres-grupos"), false);

      const physics = byClass(body, "combobox__option").find((node) => node.textContent.trim() === "Física Básica");
      assert.ok(physics !== undefined);
      physics.dispatchEvent({ type: "click" });
      const filtered = textOf(body);
      assert.ok(filtered.includes("Reconhecer as leis de Newton."));
      assert.equal(filtered.includes("Reconhecer as imperfeições nos sólidos."), false);
      const query = location.hash.slice(location.hash.indexOf("?") + 1);
      assert.equal(new URLSearchParams(query).get("d"), "Física Básica");
    } finally {
      fixture.cleanup();
    }
  });

  it("Revisões passes the design rules", () => {
    const fixture = makeFixture();
    try {
      const view = {
        ...viewOf(fixture),
        reminders: { path: "learning-os.ics", settings: { icsAuto: false } },
      };
      const { body } = render(view);
      assert.doesNotThrow(() => assertDesignRules(body, { area: "Revisões" }));

      const text = textOf(body);
      const calendarLines = text.match(/arquivo do calendário: learning-os\.ics/gu) ?? [];
      assert.equal(calendarLines.length, 1, "the calendar file line appears once");
      assert.match(text, /Lembretes/u);
    } finally {
      fixture.cleanup();
    }
  });
});
