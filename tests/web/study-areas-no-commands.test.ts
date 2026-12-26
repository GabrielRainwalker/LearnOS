/**
 * S-200 — Aprofundar, Progresso, Percursos and Idiomas send commands from
 * controls, exactly as the "/" would (ADR-019).
 *
 * The area modules are plain ES modules and the S-178 DOM shim gives them the
 * browser surface they use. Every assertion reads the command the control put
 * on `onCommand`; no test reaches into Pi or the databases.
 */
import assert from "node:assert/strict";
import { before, describe, it } from "node:test";

import { COMMAND_MAP, commandKey } from "../../web/command-map.ts";
import { createDom, type DomShim, installDom, type ShimElement } from "./dom-shim.ts";

interface AprofundarModule {
  renderAprofundar(view: unknown, body: ShimElement, onCommand: (command: string) => void, doc?: unknown): void;
}

interface ProgressoModule {
  renderProgress(view: unknown, body: ShimElement, onCommand: (command: string) => void, deps?: unknown): void;
}

interface PercursosModule {
  renderDisciplines(view: unknown, body: ShimElement, onCommand: (command: string) => void, loadMap?: unknown): void;
}

interface IdiomasModule {
  renderIdiomas(view: unknown, body: ShimElement, onCommand: (command: string) => void, doc?: unknown): void;
}

const PAGE_HREF = "http://127.0.0.1:9/?t=study-areas-token";

let dom: DomShim;
let aprofundar: AprofundarModule;
let progresso: ProgressoModule;
let percursos: PercursosModule;
let idiomas: IdiomasModule;

function allNodes(root: ShimElement): ShimElement[] {
  return [root, ...root.children.flatMap(allNodes)];
}

function buttonByText(root: ShimElement, label: string): ShimElement {
  const found = allNodes(root).find((node) => node.tag.toLowerCase() === "button" && node.textContent.trim() === label);
  assert.ok(found !== undefined, `missing button '${label}'`);
  return found;
}

function control(root: ShimElement, selector: string): ShimElement {
  const found = root.querySelector(selector);
  assert.ok(found !== null, `missing control '${selector}'`);
  return found;
}

function click(node: ShimElement): void {
  node.dispatchEvent({ type: "click" });
}

/** The text a learner sees: hidden tab sections are skipped. */
function visibleText(node: ShimElement): string {
  if (node.hidden) return "";
  return [node.textContent, ...node.children.map(visibleText)].join(" ");
}

function recorder(): { sent: string[]; onCommand: (command: string) => void } {
  const sent: string[] = [];
  return { sent, onCommand: (command) => sent.push(command) };
}

function mapEntry(command: string, sub: string) {
  const entry = COMMAND_MAP.find((candidate) => candidate.command === command && candidate.sub === sub);
  assert.ok(entry !== undefined, `/${command} ${sub}`.trim());
  return entry;
}

const APROFUNDAR = {
  area: "aprofundar",
  closed: false,
  exploring: true,
  selected: "bragg-2theta",
  subjects: [],
  sources: [],
  candidates: [],
  synthesis: null,
  drafts: [{ synthesisId: "syn-1", targetId: "bragg-2theta", version: 1, statementCount: 2, flaggedCount: 0 }],
  investigation: {
    investigationId: "inv-1",
    question: "Por que o céu é azul?",
    phase: "first_solution",
    outcome: null,
    entryCount: 1,
    lastEntry: { kind: "question", text: "Por que o céu é azul?" },
  },
  actions: [],
};

const MONEY = { requests: 3, inputTokens: 10, outputTokens: 5, costUsd: 0.5, unpricedRequests: 0 };

const PROGRESSO = {
  area: "progress",
  recurrences: [{ skill: "algoritmos", diagnosis: "sem_modelo", attempts: 2, sessions: 2, lastAt: "2026-12-10" }],
  gaps: [{ skill: "redes", diagnosis: "sem_acesso", attempts: 1, sessions: 1, openedAt: "2026-12-09" }],
  portfolio: {
    counts: [{ label: "investigações encerradas", value: 2 }],
    closed: [
      { investigationId: "inv-1", question: "Por que o céu é azul?", outcome: "resolvida", closedAt: "2026-12-08" },
    ],
  },
  usage: { timeZone: "UTC", sessionId: "s-1", session: MONEY, day: MONEY, month: MONEY },
  estudo: [],
  concursos: [],
  provas: { skills: [], banks: [], examCount: 0, text: "" },
  concepts: [],
  relations: [],
  coverage: {
    courses: [{ courseId: "cristalografia", title: "Cristalografia", discipline: "Cristalografia" }],
    lines: [
      {
        courseId: null,
        label: "todo o catálogo",
        report: {
          targetsWithoutSources: ["bragg-2theta"],
          missingSources: [{ targetId: "bragg-2theta", sourceId: "manual" }],
          uncoveredSkills: ["difração"],
          unusedSources: ["extra"],
        },
      },
      {
        courseId: "cristalografia",
        label: "percurso 'cristalografia'",
        report: {
          targetsWithoutSources: [],
          missingSources: [],
          uncoveredSkills: ["difração"],
          unusedSources: [],
        },
      },
    ],
  },
  rubrics: [{ rubricId: "writing-basic", official: false, criteria: ["tese", "clareza"] }],
  mapCourses: [],
  actions: [],
};

const PERCURSOS = {
  area: "disciplines",
  disciplines: [{ name: "Cristalografia", targets: [] }],
  courses: [
    {
      courseId: "cristalografia",
      title: "Lei de Bragg",
      discipline: "Cristalografia",
      targets: [],
      actions: [{ label: "mapa", command: "/map --course cristalografia" }],
    },
    {
      courseId: "difracao",
      title: "Difração",
      discipline: "Física",
      targets: [],
      actions: [{ label: "mapa", command: "/map --course difracao" }],
    },
  ],
  routes: [{ phase: "Target", model: "anthropic/claude", thinking: "low" }],
  actions: [{ label: "próximo", command: "/next" }],
};

const IDIOMAS = {
  area: "idiomas",
  selected: "en",
  languages: [{ id: "en", label: "Inglês", available: true }],
  addLanguageLabel: "+ adicionar idioma",
  session: [],
  minutes: 20,
  noLookup: true,
  streakDays: 0,
  vocabulary: { due: 0, words: [] },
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
  videos: [
    {
      segmentId: "video-1",
      title: "Tidal power",
      url: "https://www.youtube.com/watch?v=abc123",
      startSec: 45,
      endSec: 150,
      provenance: "palestra",
      targetIds: [],
    },
  ],
  actions: [],
};

before(async () => {
  dom = createDom({ href: PAGE_HREF, hash: "#/progresso" });
  installDom(dom);
  aprofundar = (await import(
    new URL("../../web/public/areas/aprofundar.js", import.meta.url).href
  )) as AprofundarModule;
  progresso = (await import(new URL("../../web/public/areas/progresso.js", import.meta.url).href)) as ProgressoModule;
  percursos = (await import(new URL("../../web/public/areas/percursos.js", import.meta.url).href)) as PercursosModule;
  idiomas = (await import(new URL("../../web/public/areas/idiomas.js", import.meta.url).href)) as IdiomasModule;
});

describe("S-200 — study areas without commands", () => {
  it("aprofundar sends explore, investigate and synthesis commands from controls", () => {
    const body = dom.document.createElement("div");
    const run = recorder();
    aprofundar.renderAprofundar(APROFUNDAR, body, run.onCommand, dom.document);

    click(buttonByText(body, "Voltar ao tutor"));
    assert.ok(run.sent.includes("/explore stop"), "voltando ao tutor sends /explore stop");

    const topic = control(body, ".aprofundar-explore-topic");
    topic.value = "fotossíntese";
    click(buttonByText(body, "Conversa livre"));
    assert.ok(run.sent.includes("/explore fotossíntese"), "conversa livre sends /explore with the tema");

    const prediction = control(body, ".aprofundar-investigation-prediction");
    prediction.value = "A luz se espalha no ar.";
    click(buttonByText(body, "Enviar a primeira solução"));
    assert.ok(run.sent.includes("A luz se espalha no ar."), "the first solution goes to the tutor");
    click(buttonByText(body, "Encerrar"));
    assert.ok(run.sent.includes("/investigate close"));
    click(buttonByText(body, "Ver o estado"));
    assert.ok(run.sent.includes("/investigate status"));

    click(buttonByText(body, "Gerar síntese"));
    assert.ok(run.sent.includes("/synthesize bragg-2theta"));
    click(buttonByText(body, "Ver a síntese aprovada"));
    assert.ok(run.sent.includes("/synthesis bragg-2theta"));
    click(buttonByText(body, "Aprovar"));
    assert.ok(run.sent.includes("/approve-synthesis syn-1 --confirm"));

    for (const [command, sub] of [
      ["explore", ""],
      ["explore", "stop"],
      ["investigate", ""],
      ["investigate", "close"],
      ["investigate", "status"],
      ["synthesize", ""],
      ["synthesis", ""],
      ["approve-synthesis", ""],
      ["reject-synthesis", ""],
    ] as const) {
      assert.equal(mapEntry(command, sub).status, "web");
    }
    assert.ok(
      allNodes(body).some((node) => node.getAttribute("data-command") === commandKey(mapEntry("explore", "stop"))),
    );
  });

  it("rejecting a synthesis asks for the reason", () => {
    const body = dom.document.createElement("div");
    const run = recorder();
    aprofundar.renderAprofundar(APROFUNDAR, body, run.onCommand, dom.document);

    click(buttonByText(body, "Rejeitar"));
    assert.deepEqual(run.sent, [], "opening the reason dialog sends nothing yet");
    const reason = control(body, ".aprofundar-reject-reason");
    reason.value = "as fontes divergem demais";
    const confirm = allNodes(body).find(
      (node) => node.tag.toLowerCase() === "button" && node.textContent === "Rejeitar mesmo assim",
    );
    assert.ok(confirm !== undefined, "the dialog has a confirm button");
    click(confirm);
    assert.equal(run.sent.length, 1);
    assert.match(run.sent[0] ?? "", /^\/reject-synthesis syn-1 /u);
    assert.match(run.sent[0] ?? "", /fontes divergem demais/u);
  });

  it("progresso sections render usage, coverage, portfolio and rubrics in place", () => {
    const tabs = [
      ["uso", /US\$ 0,50/u],
      ["cobertura", /bragg-2theta/u],
      ["portfolio", /investigações encerradas/u],
      ["rubricas", /Correção formativa/u],
    ] as const;

    for (const [tab, pattern] of tabs) {
      dom.window.location.hash = `#/progresso/${tab}`;
      const body = dom.document.createElement("div");
      const run = recorder();
      progresso.renderProgress(PROGRESSO, body, run.onCommand);
      const text = visibleText(body);
      assert.match(text, pattern, `the ${tab} section renders its data`);
      assert.equal(
        allNodes(body).some((node) => node.getAttribute("data-command") !== null),
        true,
        `the ${tab} section has a control`,
      );
    }

    assert.equal(mapEntry("progress", "").status, "web");
    assert.equal(mapEntry("usage", "").status, "web");
    assert.equal(mapEntry("portfolio", "").status, "web");
    assert.equal(mapEntry("rubric", "").status, "web");

    dom.window.location.hash = "#/progresso/uso";
    const body = dom.document.createElement("div");
    const run = recorder();
    progresso.renderProgress(PROGRESSO, body, run.onCommand);
    click(buttonByText(body, "Atualizar o uso"));
    assert.deepEqual(run.sent, ["/usage"]);
    assert.match(visibleText(body), /hoje/u);
  });

  it("percursos starts the next target for the selected course", () => {
    dom.window.location.hash = "#/percursos";
    const body = dom.document.createElement("div");
    const run = recorder();
    percursos.renderDisciplines(PERCURSOS, body, run.onCommand);

    const course = allNodes(body).find(
      (node) =>
        node.tag.toLowerCase() === "button" &&
        node.getAttribute("role") === "radio" &&
        node.textContent.trim() === "Difração",
    );
    assert.ok(course !== undefined, "the course choice renders as chips");
    click(course);
    click(buttonByText(body, "Começar o próximo objetivo"));
    assert.deepEqual(run.sent, ["/next --course difracao"]);
    assert.equal(mapEntry("next", "").status, "web");

    click(buttonByText(body, "Sugerir relações"));
    click(buttonByText(body, "Relações aprovadas"));
    assert.ok(run.sent.includes("/map suggest"));
    assert.ok(run.sent.includes("/map relations"));
    assert.match(visibleText(body), /Rota por etapa da sessão/u);
    assert.match(visibleText(body), /ler o material → anthropic\/claude \(low\)/u);
  });

  it("idiomas adds a listening item and a video by link", () => {
    const body = dom.document.createElement("div");
    const run = recorder();
    idiomas.renderIdiomas(IDIOMAS, body, run.onCommand, dom.document);

    control(body, ".idiomas-listening-url").value = "https://www.youtube.com/watch?v=abc123";
    control(body, ".idiomas-listening-interval").value = "00:45-02:30";
    control(body, ".idiomas-listening-lang").value = "en";
    control(body, ".idiomas-listening-transcript-path").value = "tidal.vtt";
    click(control(body, ".idiomas-listening-add-open"));
    click(control(body, ".idiomas-listening-add-submit"));
    assert.equal(
      run.sent[0],
      "/listening add https://www.youtube.com/watch?v=abc123 00:45-02:30 --lang en --transcript tidal.vtt",
    );

    click(buttonByText(body, "Gerar itens"));
    assert.ok(run.sent.includes("/listening items listening-1"));

    control(body, ".idiomas-video-url").value = "https://www.youtube.com/watch?v=abc123";
    control(body, ".idiomas-video-interval").value = "00:45-02:30";
    control(body, ".idiomas-video-title-input").value = "Tidal power";
    control(body, ".idiomas-video-provenance").value = "palestra";
    click(buttonByText(body, "Adicionar vídeo"));
    assert.ok(
      run.sent.includes(
        '/video add https://www.youtube.com/watch?v=abc123 00:45-02:30 --title "Tidal power" --prov palestra',
      ),
    );

    click(buttonByText(body, "Abrir"));
    assert.ok(run.sent.includes("/video open video-1"));

    for (const [command, sub] of [
      ["listening", ""],
      ["listening", "add"],
      ["listening", "items"],
      ["video", ""],
      ["video", "add"],
      ["video", "open"],
    ] as const) {
      assert.equal(mapEntry(command, sub).status, "web");
    }
  });
});
