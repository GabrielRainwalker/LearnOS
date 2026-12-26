/**
 * S-265 — Aprofundar, Idiomas and Percursos: text-sized buttons, plain words,
 * shared choice controls and no floating technical details or empty relations.
 */
import assert from "node:assert/strict";
import { before, describe, it } from "node:test";

import { createDom, type DomShim, installDom, type ShimElement } from "./dom-shim.ts";

interface AprofundarModule {
  renderAprofundar(view: unknown, body: ShimElement, onCommand: (command: string) => void, doc?: unknown): void;
}

interface IdiomasModule {
  renderIdiomas(view: unknown, body: ShimElement, onCommand: (command: string) => void, doc?: unknown): void;
}

interface PercursosModule {
  renderDisciplines(view: unknown, body: ShimElement, onCommand: (command: string) => void, loadMap?: unknown): void;
}

const PAGE_HREF = "http://127.0.0.1:9/?t=areas-v38";

let dom: DomShim;
let aprofundar: AprofundarModule;
let idiomas: IdiomasModule;
let percursos: PercursosModule;

function allNodes(root: ShimElement): ShimElement[] {
  return [root, ...root.children.flatMap((node) => allNodes(node))];
}

function byClass(root: ShimElement, name: string): ShimElement[] {
  return allNodes(root).filter((node) => node.classList.contains(name));
}

function visibleText(root: ShimElement): string {
  if (root.hidden) return "";
  const classes = root.className.split(/\s+/u);
  if (classes.includes("technical") || classes.includes("technical-entries")) return "";
  return [root.textContent, ...root.children.map(visibleText)].join(" ");
}

function buttonsByText(root: ShimElement, label: string): ShimElement[] {
  return allNodes(root).filter((node) => node.tag.toLowerCase() === "button" && node.textContent.trim() === label);
}

function buttonByText(root: ShimElement, label: string): ShimElement {
  const found = buttonsByText(root, label)[0];
  assert.ok(found !== undefined, `missing button '${label}'`);
  return found;
}

function newBody(): ShimElement {
  return dom.document.createElement("div");
}

function aprofundarView(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    area: "aprofundar",
    closed: false,
    exploring: false,
    selected: "bragg-2theta",
    subjects: [
      {
        targetId: "bragg-2theta",
        statement: "Difração de Bragg",
        discipline: "Cristalografia",
        unlocked: true,
        reason: null,
        filledSlots: ["closed_production", "new_item_execution"],
        missingSlots: [],
        comparisonOpen: true,
        sourceIds: ["manual"],
        actions: [
          { label: "comparar", command: "/deepen bragg-2theta" },
          { label: "status", command: "/deepen status bragg-2theta" },
        ],
      },
      {
        targetId: "locked-1",
        statement: "Lei de Bragg",
        discipline: "Cristalografia",
        unlocked: false,
        reason: "para liberar: acertar sem ajuda, com a fonte fechada. Ao completar, o assunto fica fluente.",
        filledSlots: [],
        missingSlots: ["closed_production"],
        comparisonOpen: false,
        sourceIds: ["manual"],
        actions: [{ label: "estudar", command: "/study locked-1" }],
      },
    ],
    sources: [],
    candidates: [],
    synthesis: null,
    drafts: [],
    investigation: null,
    actions: [],
    ...overrides,
  };
}

function idiomasView(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    area: "idiomas",
    selected: "en",
    languages: [
      { id: "en", label: "Inglês", available: true },
      { id: "pt", label: "Português", available: true },
      { id: "es", label: "Espanhol", available: true },
    ],
    addLanguageLabel: "+ adicionar idioma",
    session: [
      { kind: "vocabulary", label: "Vocabulário", detail: "0 cartão(ões) vencido(s) · 6 min", command: null },
      {
        kind: "listening",
        label: "Escuta",
        detail: "Tidal power · 2 perguntas · 7 min",
        command: "/listening items listening-1",
      },
    ],
    minutes: 20,
    noLookup: true,
    streakDays: 2,
    vocabulary: {
      due: 0,
      words: [{ text: "turbine", origin: "mistake", segmentTitle: "Tidal power" }],
    },
    readings: [],
    listening: null,
    listeningSegments: [
      {
        segmentId: "listening-1",
        title: "Tidal power",
        lang: "en",
        startSec: 45,
        endSec: 150,
        url: "https://www.youtube.com/watch?v=abc123",
        level: "B1",
        itemCount: 2,
      },
    ],
    videos: [],
    actions: [],
    ...overrides,
  };
}

function percursosView(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  const targetLine = (targetId: string, statement: string) => ({
    targetId,
    statement,
    discipline: "Cristalografia",
    retention: "fluente",
    mark: "open",
    markLabel: "em andamento",
    blockedBy: null,
    glyph: "·",
    actions: [{ label: "estudar", command: `/study ${targetId}` }],
  });
  const card = {
    courseId: "crystallography",
    title: "Cristalografia",
    discipline: "Cristalografia",
    rawDiscipline: "Cristalografia",
    demo: false,
    materialPath: false,
    met: 1,
    total: 2,
    nextTarget: { targetId: "bragg-2theta", statement: "Aplicar a Lei de Bragg", mark: "open" },
    targets: [targetLine("bragg-2theta", "Aplicar a Lei de Bragg")],
    actions: [{ label: "mapa", command: "/map --course crystallography" }],
  };
  return {
    area: "disciplines",
    disciplines: [{ name: "Cristalografia", targets: [] }],
    courses: [{ courseId: "crystallography", title: "Cristalografia", discipline: "Cristalografia", targets: [] }],
    cards: [card],
    examples: [],
    sources: [],
    routes: [],
    relations: [],
    actions: [],
    ...overrides,
  };
}

before(async () => {
  dom = createDom({ href: PAGE_HREF, hash: "#/aprofundar" });
  installDom(dom);
  aprofundar = (await import(
    new URL("../../web/public/areas/aprofundar.js", import.meta.url).href
  )) as AprofundarModule;
  idiomas = (await import(new URL("../../web/public/areas/idiomas.js", import.meta.url).href)) as IdiomasModule;
  percursos = (await import(new URL("../../web/public/areas/percursos.js", import.meta.url).href)) as PercursosModule;
});

describe("S-265 — Aprofundar, Idiomas and Percursos", () => {
  it("Aprofundar buttons are text-sized and one primary per form", () => {
    const body = newBody();
    aprofundar.renderAprofundar(aprofundarView(), body, () => {}, dom.document);

    const explore = byClass(body, "aprofundar-explore")[0];
    const investigate = byClass(body, "aprofundar-investigate")[0];
    assert.ok(explore && investigate, "both forms render");
    for (const [section, primaryLabel] of [
      [explore, "Conversa livre"],
      [investigate, "Investigar"],
    ] as const) {
      const primaries = allNodes(section).filter((node) => node.classList.contains("btn--primary"));
      assert.equal(primaries.length, 1, `one primary in ${primaryLabel}`);
      assert.equal(primaries[0]?.textContent.trim(), primaryLabel);
      const row = primaries[0]?.parentElement;
      assert.ok(row?.classList.contains("aprofundar-form-actions"), "the primary sits in its actions row");
      assert.ok(
        byClass(section, "area-note").some((note) => note.textContent.trim().length > 0),
        "the muted note stays under the form",
      );
    }
    const prediction = buttonByText(investigate, "Ver a previsão do tutor");
    assert.ok(
      prediction.classList.contains("btn--secondary"),
      "Ver a previsão do tutor is a secondary button next to Investigar",
    );
    assert.equal(prediction.parentElement, buttonByText(investigate, "Investigar").parentElement);
  });

  it("Aprofundar never shows the word fluente", () => {
    const body = newBody();
    const commands: string[] = [];
    aprofundar.renderAprofundar(aprofundarView(), body, (command) => commands.push(command), dom.document);
    const text = body.textContent;
    assert.doesNotMatch(text, /fluente/iu, "the internal retention word never reaches the learner");

    const lockedRow = byClass(body, "aprofundar-subject").find((row) => textOf(row).includes("Lei de Bragg"));
    assert.ok(lockedRow, "the locked subject row is rendered");
    assert.ok(byClass(lockedRow, "action-row").length === 1, "each subject is an actionRow");
    assert.match(
      textOf(lockedRow),
      /Para liberar: acertar sem ajuda e com a fonte fechada, depois um item novo do mesmo tipo\./u,
    );
    const lockedAction = buttonByText(lockedRow, "Estudar este");
    lockedAction.dispatchEvent({ type: "click" });
    assert.deepEqual(commands, ["/study locked-1"]);

    const openRow = byClass(body, "aprofundar-subject").find((row) => textOf(row).includes("Difração de Bragg"));
    assert.ok(openRow, "the unlocked subject row is rendered");
    assert.ok(byClass(openRow, "action-row").length === 1, "each subject is an actionRow");
    assert.match(textOf(openRow), /Liberado para aprofundar/u);
    assert.equal(buttonsByText(openRow, "Comparar fontes").length, 1);

    const empty = newBody();
    aprofundar.renderAprofundar(aprofundarView({ subjects: [] }), empty, () => {}, dom.document);
    assert.doesNotMatch(empty.textContent, /fluente/iu, "the empty state never says fluente");
  });

  it("Idiomas picks the language with chips and never shows a language code", () => {
    const body = newBody();
    idiomas.renderIdiomas(idiomasView(), body, () => {}, dom.document);
    assert.equal(
      allNodes(body).some((node) => node.tag.toLowerCase() === "select"),
      false,
      "no native select",
    );

    const chips = byClass(body, "idiomas-language");
    assert.equal(chips.length, 1, "the language choice is one chip group");
    assert.equal(chips[0]?.getAttribute("role"), "radiogroup");
    const chipButtons = allNodes(chips[0] as ShimElement).filter((node) => node.getAttribute("role") === "radio");
    assert.deepEqual(
      chipButtons.map((node) => node.textContent.trim()),
      ["Inglês", "Português", "Espanhol"],
    );
    assert.equal(chipButtons[0]?.getAttribute("aria-checked"), "true", "the selected language is checked");
    chipButtons[1]?.dispatchEvent({ type: "click" });
    assert.equal(chipButtons[1]?.getAttribute("aria-checked"), "true", "clicking a chip picks the language");
    assert.equal(chipButtons[0]?.getAttribute("aria-checked"), "false");

    assert.doesNotMatch(body.textContent, /\ben\b/u, "the language code is never printed");
    const languageField = body.querySelector(".idiomas-listening-lang");
    assert.ok(languageField !== null);
    assert.equal(languageField.value, "Inglês", "the field shows the language name");
    assert.match(body.textContent, /Inglês/u);
  });

  it("Idiomas counts use plural forms, never (ões) or (s)", () => {
    const body = newBody();
    idiomas.renderIdiomas(idiomasView(), body, () => {}, dom.document);
    const text = body.textContent;
    assert.doesNotMatch(text, /\(ões\)|\(s\)/u, "no raw plural placeholder remains");
    assert.match(text, /0 cartões vencidos/u);
    assert.doesNotMatch(text, /cartão\(ões\)/u);
    const row = byClass(body, "idiomas-block")[0];
    assert.ok(row, "the session row renders");
    assert.match(row.textContent, /Vocabulário · 0 cartões · 6 min/u);
    assert.equal(byClass(row as ShimElement, "idiomas-block-time")[0]?.textContent.trim(), "6 min");

    const singular = newBody();
    idiomas.renderIdiomas(
      idiomasView({
        session: [
          { kind: "vocabulary", label: "Vocabulário", detail: "1 cartão(ões) vencido(s) · 6 min", command: null },
        ],
        vocabulary: { due: 1, words: [] },
      }),
      singular,
      () => {},
      dom.document,
    );
    assert.match(singular.textContent, /1 cartão vencido/u);
    assert.doesNotMatch(singular.textContent, /1 cartões/u);
  });

  it("the Escuta form opens only after Adicionar trecho and can be cancelled", () => {
    const body = newBody();
    idiomas.renderIdiomas(idiomasView(), body, () => {}, dom.document);
    assert.match(body.textContent, /Escuta/u);
    assert.doesNotMatch(body.textContent, /Listening/u, "the section title is Escuta");
    const form = byClass(body, "idiomas-listening-form")[0];
    assert.ok(form, "the form exists");
    assert.equal(form.hidden, true, "the form starts closed");
    const opener = byClass(body, "idiomas-listening-add-open")[0];
    assert.ok(opener, "Adicionar trecho opens the form");
    assert.equal(opener.textContent.trim(), "Adicionar trecho");
    opener.dispatchEvent({ type: "click" });
    assert.equal(form.hidden, false, "Adicionar trecho opens the form");
    const cancel = buttonByText(form, "Cancelar");
    cancel.dispatchEvent({ type: "click" });
    assert.equal(form.hidden, true, "Cancelar closes it again");

    const empty = newBody();
    idiomas.renderIdiomas(idiomasView({ listeningSegments: [] }), empty, () => {}, dom.document);
    assert.match(empty.textContent, /Nenhum trecho de escuta ainda\./u);
    const emptyOpen = byClass(empty, "idiomas-listening-add-open")[0];
    assert.ok(emptyOpen, "the empty state has Adicionar trecho");
    assert.ok(emptyOpen.classList.contains("btn--primary"), "the empty-state action is primary");
    const emptyForm = byClass(empty, "idiomas-listening-form")[0];
    assert.ok(emptyForm, "the empty-state form exists");
    assert.equal(emptyForm.hidden, true, "the empty-state form starts closed");
    emptyOpen.dispatchEvent({ type: "click" });
    assert.equal(emptyForm.hidden, false);
  });

  it("Percursos puts Detalhes técnicos inside the card", () => {
    const body = newBody();
    percursos.renderDisciplines(percursosView(), body, () => {});
    const card = byClass(body, "percursos-card")[0];
    assert.ok(card, "the course card renders");
    const technical = allNodes(card as ShimElement).find(
      (node) => node.tag.toLowerCase() === "details" && node.textContent.includes("Detalhes técnicos"),
    );
    assert.ok(technical, "Detalhes técnicos lives in the card");
    assert.equal(card.children[card.children.length - 1], technical, "the disclosure sits at the bottom of the card");
    assert.equal(
      byClass(body, "percursos-card").some((node) => node === technical?.parentElement),
      true,
    );
    assert.match(textOf(card), /Próximo/u);
    assert.match(textOf(card), /Aplicar a Lei de Bragg/u);
    const primary = buttonByText(card, "Começar o próximo");
    assert.ok(primary.classList.contains("btn--primary"));
  });

  it("Percursos hides Relações entre conceitos when it is empty", () => {
    const body = newBody();
    percursos.renderDisciplines(percursosView(), body, () => {});
    assert.equal(byClass(body, "percursos-relations").length, 0, "the empty relations section is not rendered");
    assert.doesNotMatch(visibleText(body), /Relações entre conceitos/u);

    const withRelations = newBody();
    percursos.renderDisciplines(
      percursosView({
        relations: [
          {
            relationId: "rel-1",
            from: "Lei de Bragg",
            to: "Difração",
            kind: "prerequisite",
            justification: "a mesma lei com outro retículo",
            status: "proposed",
          },
        ],
      }),
      withRelations,
      () => {},
    );
    const relations = byClass(withRelations, "percursos-relations");
    assert.equal(relations.length, 1, "the relations section appears with content");
    assert.match(relations[0]?.textContent ?? "", /Relações entre conceitos/u);
    assert.match(relations[0]?.textContent ?? "", /Lei de Bragg/u);
    const heading = byClass(relations[0] as ShimElement, "percursos-relations-heading")[0];
    assert.ok(heading, "the relations section has a heading row");
    assert.ok(
      allNodes(heading as ShimElement).some((node) => node.getAttribute("role") === "switch"),
      "Mostrar exemplos sits in the heading row",
    );
    assert.match(heading.textContent, /Mostrar exemplos/u);
  });

  it("Percursos uses no native select", () => {
    const small = newBody();
    percursos.renderDisciplines(percursosView(), small, () => {});
    assert.equal(
      allNodes(small).some((node) => node.tag.toLowerCase() === "select"),
      false,
    );
    assert.ok(byClass(small, "discipline-filter-chips").length === 1, "few disciplines use chips");
    assert.ok(
      allNodes(small).some(
        (node) => node.classList.contains("percursos-course") && node.getAttribute("role") === "radiogroup",
      ),
      "few courses use chips",
    );

    const manyDisciplines = Array.from({ length: 8 }, (_, index) => `Disciplina ${index + 1}`);
    const manyCourses = Array.from({ length: 8 }, (_, index) => ({
      courseId: `course-${index + 1}`,
      title: `Curso ${index + 1}`,
      discipline: manyDisciplines[index],
      targets: [],
    }));
    const many = newBody();
    percursos.renderDisciplines(
      percursosView({ disciplines: manyDisciplines.map((name) => ({ name, targets: [] })), courses: manyCourses }),
      many,
      () => {},
    );
    assert.equal(
      allNodes(many).some((node) => node.tag.toLowerCase() === "select"),
      false,
    );
    assert.ok(byClass(many, "discipline-filter-listbox").length === 1, "many disciplines use a listbox");
    assert.ok(
      allNodes(many).some((node) => node.classList.contains("percursos-course") && node.classList.contains("listbox")),
      "many courses use a listbox",
    );
  });
});

function textOf(node: ShimElement): string {
  return [node.textContent, ...node.children.map(textOf)].join(" ");
}
