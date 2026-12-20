/**
 * S-243 — where Estudar opens: the active session, today's plan, the last
 * material, then the picker. Revisões never opens in Estudar; Início and
 * Biblioteca navigate instead of sending commands.
 */
import assert from "node:assert/strict";
import { describe, it } from "node:test";

import {
  createDom,
  type DomShim,
  installDom,
  type ShimDocument,
  type ShimElement,
  ShimEventSource,
  type ShimFetch,
  type ShimResponse,
} from "./dom-shim.ts";

interface AppModule {
  MENU: { id: string; label: string; href: string }[];
}

interface BootedPage {
  dom: DomShim;
  menu: ShimElement;
  header: ShimElement;
  conversation: ShimElement;
  contextColumn: ShimElement;
  areaBody: ShimElement;
  localStorage: DomShim["window"]["localStorage"];
  requests: { path: string; method: string; body: Record<string, unknown> | null }[];
}

const APP_URL = new URL("../../web/public/app.js", import.meta.url).href;
const INICIO_URL = new URL("../../web/public/areas/inicio.js", import.meta.url).href;
const PAGE_HREF = "http://127.0.0.1:9/?t=estudar-opening-243";

const CATALOG = {
  current: { provider: "moonshot", id: "kimi-k3" },
  default: { provider: "moonshot", id: "kimi-k3" },
  providers: [{ id: "moonshot", label: "Moonshot AI", keyConfigured: true, keyHint: "…1234" }],
  models: [{ provider: "moonshot", id: "kimi-k3", name: "Kimi K3" }],
  routine: {},
  backups: {},
  sync: {},
  budget: {},
  profiles: {},
};

function reply(status: number, payload: unknown): ShimResponse {
  return {
    ok: status >= 200 && status < 300,
    status,
    json: async () => payload,
    text: async () => JSON.stringify(payload),
  };
}

function element(doc: ShimDocument, tag: string, id?: string): ShimElement {
  const node = doc.createElement(tag);
  if (id !== undefined) node.id = id;
  return node;
}

function buildShell(doc: ShimDocument): {
  menu: ShimElement;
  header: ShimElement;
  conversation: ShimElement;
  contextColumn: ShimElement;
  areaBody: ShimElement;
  connection: ShimElement;
} {
  const menu = element(doc, "nav", "menu");
  const header = element(doc, "header");
  const main = element(doc, "main", "main-column");
  const conversation = element(doc, "section", "conversation");
  const areaView = element(doc, "section", "area-view");
  areaView.hidden = true;
  const areaHeading = element(doc, "h2", "area-title");
  const areaBody = element(doc, "div", "area-body");
  const areaActions = element(doc, "div", "area-actions");
  areaView.append(areaHeading, areaBody, areaActions);

  const footer = element(doc, "footer");
  const form = element(doc, "form", "input-form");
  const field = element(doc, "textarea", "text");
  const submit = doc.createElement("button");
  submit.type = "submit";
  submit.textContent = "Enviar";
  form.append(field, submit);
  footer.append(form);

  const contextColumn = element(doc, "aside", "context-column");
  const widgetSection = element(doc, "section", "widget");
  const widget = element(doc, "div", "widget");
  widgetSection.append(widget);
  const toasts = element(doc, "div", "toasts");
  contextColumn.append(widgetSection, toasts);

  const connection = element(doc, "span", "connection");
  connection.textContent = "conectando…";
  menu.append(connection);

  main.append(header, conversation, areaView, footer);
  doc.body.append(menu, main, contextColumn);
  return { menu, header, conversation, contextColumn, areaBody, connection };
}

async function settle(): Promise<void> {
  for (let step = 0; step < 80; step += 1) await new Promise<void>((resolve) => setImmediate(resolve));
}

interface PageOptions {
  hash?: string;
  studyCurrent?: unknown;
  inicioPlan?: unknown[];
  dueCount?: number;
  sources?: unknown[];
  materials?: unknown;
  storage?: Record<string, string>;
}

let bootCount = 0;

async function bootPage(options: PageOptions = {}): Promise<BootedPage> {
  const href = PAGE_HREF;
  const hash = options.hash ?? "#/estudar";
  const dom = createDom({ href, hash });
  for (const [key, value] of Object.entries(options.storage ?? {})) {
    dom.window.localStorage.setItem(key, value);
  }
  const shellRefs = buildShell(dom.document);
  const requests: BootedPage["requests"] = [];
  const due = Array.from({ length: options.dueCount ?? 0 }, (_, index) => ({
    targetId: `revisao-${index + 1}`,
    question: "Revisão",
    dueAt: "2026-12-14T20:00:00.000Z",
  }));
  const fetchStub: ShimFetch = async (input, init) => {
    const url = new URL(typeof input === "string" ? input : input.href, href);
    const method = typeof init?.["method"] === "string" ? init["method"] : "GET";
    let body: Record<string, unknown> | null = null;
    if (typeof init?.["body"] === "string") {
      try {
        body = JSON.parse(init["body"]) as Record<string, unknown>;
      } catch {
        body = null;
      }
    }
    requests.push({ path: url.pathname, method, body });
    if (url.pathname === "/api/config/models") return reply(200, CATALOG);
    if (url.pathname === "/api/config/features") return reply(200, { features: [] });
    if (url.pathname === "/api/widget") return reply(200, { widget: [], status: null });
    if (url.pathname === "/api/version") return reply(200, { stale: false, launcher: false });
    if (url.pathname === "/api/ui-pending") return reply(200, { dialogs: [] });
    if (url.pathname === "/api/commands") return reply(200, { commands: [{ name: "study", description: "estudar" }] });
    if (url.pathname === "/api/scan") return reply(404, {});
    if (url.pathname === "/api/view/study.current") {
      return options.studyCurrent === undefined ? reply(404, {}) : reply(200, options.studyCurrent);
    }
    if (url.pathname === "/api/view/inicio") {
      return reply(200, {
        area: "inicio",
        greeting: "Olá, Gabriel",
        dateLabel: "segunda, 14 de dezembro",
        routine: { label: "Rotina padrão" },
        plannedMinutes: 25,
        plan: options.inicioPlan ?? [],
        dueCount: options.dueCount ?? 0,
        onboarding: { dismissed: true, steps: [] },
        actions: [],
        week: [],
      });
    }
    if (url.pathname === "/api/view/reviews") {
      return reply(200, { area: "reviews", disciplines: [], due, routine: null });
    }
    if (url.pathname === "/api/view/estudar.capitulos") {
      return reply(200, {
        area: "estudar.capitulos",
        sources: options.sources ?? [],
        continueCards: [],
        concursosInProgress: 0,
        actions: [],
      });
    }
    if (url.pathname === "/api/view/materials") {
      return reply(
        200,
        options.materials ?? {
          area: "materials",
          closed: false,
          disciplines: [],
          sources: [],
          gaps: [],
          videoCount: 0,
          syntheses: [],
          actions: [],
        },
      );
    }
    if (url.pathname === "/api/view/material.history") {
      const sourceId = typeof body?.["sourceId"] === "string" ? body["sourceId"] : "livro";
      return reply(200, {
        area: "material.history",
        sourceId,
        chapter: null,
        closed: false,
        sessions: [],
        attempts: [],
        gaps: [],
        reviews: [],
        summary: { sessions: 0, attempts: 0, accuracy: 0, openGaps: 0 },
        chapters: [],
        limit: 5,
        next: null,
      });
    }
    if (url.pathname === "/api/session/new") {
      const sourceId = typeof body?.["sourceId"] === "string" ? body["sourceId"] : "";
      return reply(200, { ok: true, cancelled: false, newSession: false, sourceId });
    }
    if (url.pathname === "/api/input") return reply(200, {});
    if (url.pathname === "/api/abort") return reply(200, {});
    if (url.pathname === "/api/ui-response") return reply(200, {});
    return reply(404, {});
  };
  dom.window.fetch = fetchStub;
  installDom(dom);
  bootCount += 1;
  const appUrl = new URL(APP_URL);
  appUrl.searchParams.set("case", String(bootCount));
  await (import(appUrl.href) as Promise<AppModule>);
  await settle();
  return {
    dom,
    menu: shellRefs.menu,
    header: shellRefs.header,
    conversation: shellRefs.conversation,
    contextColumn: shellRefs.contextColumn,
    areaBody: shellRefs.areaBody,
    localStorage: dom.window.localStorage,
    requests,
  };
}

function allNodes(root: ShimElement): ShimElement[] {
  return [root, ...root.children.flatMap(allNodes)];
}

function byClass(root: ShimElement, className: string): ShimElement[] {
  return allNodes(root).filter((node) => node.classList.contains(className));
}

function byText(root: ShimElement, text: string): ShimElement | undefined {
  return allNodes(root).find((node) => node.textContent.trim() === text);
}

function textOf(root: ShimElement): string {
  return root.textContent;
}

function navigate(dom: DomShim, hash: string): void {
  dom.window.location.hash = hash;
  dom.window.dispatchEvent({ type: "hashchange" });
}

function inputCommands(page: BootedPage): string[] {
  return page.requests
    .filter((request) => request.path === "/api/input")
    .map((request) => (typeof request.body?.["text"] === "string" ? request.body["text"] : ""));
}

function sessionSwitches(page: BootedPage): Record<string, unknown>[] {
  return page.requests.filter((request) => request.path === "/api/session/new").map((request) => request.body ?? {});
}

const BIOLOGY_SOURCE = {
  sourceId: "livro-a",
  title: "Biologia Geral",
  chapters: [],
  resumeSessionId: null,
};

const MATERIAL_VIEW = {
  area: "materials",
  closed: false,
  disciplines: [],
  sources: [
    {
      sourceId: "livro-a",
      title: "Biologia Geral",
      kind: "book",
      cover: { kind: "simple", page: 1, url: "/api/source/livro-a/cover.png" },
      chapterCount: 1,
      itemCount: 1,
      progress: { met: 0, total: 1 },
      lastStudiedAt: null,
      discipline: null,
      chapters: [
        {
          ord: 1,
          number: 1,
          title: "Célula",
          startPage: 1,
          endPage: 10,
          itemCount: 1,
          targetCount: 1,
          targetId: "livro-a-cap1-reconhecer",
          met: 0,
          matter: false,
        },
      ],
      reviewItems: [],
      figureList: [],
      actions: [],
    },
  ],
  gaps: [],
  videoCount: 0,
  syntheses: [],
  actions: [],
};

describe("S-243 — where Estudar opens", () => {
  it("with an active session Estudar opens its material", async () => {
    const page = await bootPage({
      hash: "#/estudar",
      studyCurrent: {
        area: "study.current",
        target: {
          targetId: "livro-a-cap2-aplicar",
          statement: "Aplicar o capítulo 2",
          category: "aplicar",
        },
        source: { sourceId: "livro-a", title: "Biologia Geral" },
        chapter: { ord: 2, title: "Célula", startPage: 1, endPage: 10 },
        phase: "ClosedAttempt",
        sourceVisible: false,
        item: null,
        slots: [],
        fim: null,
        block: null,
        blocks: [],
        plan: null,
      },
    });

    assert.equal(page.dom.window.location.hash, "#/estudar/livro-a");
    assert.equal(textOf(page.conversation).includes("Continuar de onde parou"), false);
    assert.equal(textOf(page.dom.document.body).includes("Nenhum alvo em aberto"), false);
    assert.match(textOf(page.header), /Estudar › Biologia Geral/u);
    assert.deepEqual(inputCommands(page), [], "the active session is not restarted");
    assert.deepEqual(sessionSwitches(page), [], "no new session is requested for the active material");
    assert.equal(page.localStorage.getItem("learning-os.lastMaterial"), "livro-a");
  });

  it("without a session Estudar opens today's unfinished study material with the plan chip", async () => {
    const page = await bootPage({
      hash: "#/estudar",
      inicioPlan: [
        {
          kind: "concurso",
          label: "Concurso · Feito",
          minutes: 20,
          command: "/study alvo-feito",
          sourceId: "livro-feito",
          route: "estudar",
          done: true,
        },
        {
          kind: "review",
          label: "Revisão · Material revisado · Cap. 1",
          minutes: 5,
          command: "/retrieve",
          sourceId: "livro-revisao",
          route: "revisoes",
        },
        {
          kind: "continue",
          label: "Continuar · Plano de Hoje · Cap. 10",
          minutes: 30,
          command: "/study alvo-plano",
          sourceId: "livro-plano",
          route: "estudar",
        },
      ],
      sources: [{ sourceId: "livro-plano", title: "Plano de Hoje", chapters: [], resumeSessionId: null }],
    });

    assert.equal(page.dom.window.location.hash, "#/estudar/livro-plano");
    assert.match(textOf(page.header), /Do seu plano de hoje/u);
    assert.equal(byClass(page.header, "estudar-plan-chip")[0]?.hidden, false);
    assert.ok(inputCommands(page).includes("/study livro-plano"));
    assert.deepEqual(sessionSwitches(page), [{ sourceId: "livro-plano" }]);
    assert.equal(page.localStorage.getItem("learning-os.lastMaterial"), "livro-plano");
  });

  it("otherwise Estudar opens the last material opened in Biblioteca or Estudar", async () => {
    const page = await bootPage({
      hash: "#/biblioteca/livro-a",
      materials: MATERIAL_VIEW,
      sources: [BIOLOGY_SOURCE],
    });
    assert.equal(page.localStorage.getItem("learning-os.lastMaterial"), "livro-a");

    navigate(page.dom, "#/estudar");
    await settle();

    assert.equal(page.dom.window.location.hash, "#/estudar/livro-a");
    assert.ok(inputCommands(page).includes("/study livro-a"));
    assert.equal(textOf(page.header).includes("Do seu plano de hoje"), false);
  });

  it("with nothing to open Estudar shows the picker, which also lives at escolher", async () => {
    const empty = await bootPage({ hash: "#/estudar" });
    assert.equal(empty.dom.window.location.hash, "#/estudar");
    assert.ok(textOf(empty.conversation).includes("Continuar de onde parou"), "the picker is shown");
    assert.ok(textOf(empty.conversation).includes("Escolher outro material"));
    const switchLink = allNodes(empty.header).find(
      (node) => node.tag.toLowerCase() === "a" && node.textContent.trim() === "Trocar de material",
    );
    assert.ok(switchLink !== undefined);
    assert.equal(switchLink.getAttribute("href"), "#/estudar?escolher=1");

    const explicit = await bootPage({
      hash: "#/estudar?escolher=1",
      inicioPlan: [
        {
          kind: "continue",
          label: "Continuar · Plano",
          minutes: 30,
          command: "/study alvo-plano",
          sourceId: "livro-plano",
          route: "estudar",
        },
      ],
      sources: [{ sourceId: "livro-plano", title: "Plano", chapters: [], resumeSessionId: null }],
    });
    assert.equal(explicit.dom.window.location.hash, "#/estudar?escolher=1");
    assert.ok(textOf(explicit.conversation).includes("Continuar de onde parou"), "escolher forces the picker");
    assert.deepEqual(sessionSwitches(explicit), [], "the plan does not open over an explicit picker");
    assert.deepEqual(inputCommands(explicit), []);
  });

  it("Início Abrir navigates to the material's study screen or to Revisões instead of sending a command", async () => {
    const dom = createDom({ href: PAGE_HREF, hash: "#/inicio" });
    installDom(dom);
    const inicio = (await import(INICIO_URL)) as {
      renderInicio(view: unknown, body: ShimElement, onCommand: (command: string) => void, doc?: ShimDocument): void;
    };
    const body = dom.document.createElement("div");
    const commands: string[] = [];
    const view = {
      area: "inicio",
      date: "2026-12-14",
      dateLabel: "segunda, 14 de dezembro",
      greeting: "Boa tarde",
      routine: { timeZone: "UTC", minutes: 120, slots: [], exception: false, label: "—" },
      plan: [
        {
          kind: "review",
          label: "Revisão · Biologia · Cap. 2",
          minutes: 5,
          command: "/retrieve",
          sourceId: "livro-rev",
          route: "revisoes",
        },
        {
          kind: "concurso",
          label: "Concurso · Complexidade",
          minutes: 20,
          command: "/study alvo-conc",
          sourceId: "livro-conc",
          route: "estudar",
        },
        {
          kind: "concurso",
          label: "Concurso · Sem alvo",
          minutes: 20,
          command: "/concurso show enade",
          sourceId: null,
          route: "concursos",
        },
        {
          kind: "continue",
          label: "Continuar · Plano · Cap. 10",
          minutes: 30,
          command: "/study alvo-plano",
          sourceId: "livro-plano",
          route: "estudar",
        },
      ],
      plannedMinutes: 75,
      minutesAvailable: 120,
      concurso: null,
      resume: null,
      week: [],
      actions: [],
    };
    inicio.renderInicio(view, body, (command) => commands.push(command), dom.document);
    const blockOf = (label: string): ShimElement => {
      const block = byClass(body, "inicio-block").find((node) => node.textContent.includes(label));
      assert.ok(block !== undefined, `missing block '${label}'`);
      return block;
    };
    const clickOpen = (label: string): void => {
      const button = allNodes(blockOf(label)).find((node) => node.tag === "button" && node.textContent === "Abrir");
      assert.ok(button !== undefined, `missing Abrir for '${label}'`);
      button.dispatchEvent({ type: "click" });
    };

    clickOpen("Revisão · Biologia");
    assert.equal(dom.window.location.hash, "#/revisoes");
    clickOpen("Concurso · Complexidade");
    assert.equal(dom.window.location.hash, "#/estudar/livro-conc");
    clickOpen("Concurso · Sem alvo");
    assert.equal(dom.window.location.hash, "#/concursos");
    clickOpen("Continuar · Plano");
    assert.equal(dom.window.location.hash, "#/estudar/livro-plano");
    assert.deepEqual(commands, [], "Abrir navigates and never sends the command");
  });

  it("due reviews show a link to Revisões and never open in Estudar", async () => {
    const page = await bootPage({
      hash: "#/estudar",
      dueCount: 2,
      inicioPlan: [
        {
          kind: "review",
          label: "Revisão · Biologia · Cap. 2",
          minutes: 5,
          command: "/retrieve",
          sourceId: "livro-a",
          route: "revisoes",
        },
      ],
      sources: [BIOLOGY_SOURCE],
    });

    assert.equal(page.dom.window.location.hash, "#/estudar");
    const line = byClass(page.dom.document.body, "estudar-due-line")[0];
    assert.ok(line !== undefined);
    assert.equal(line.hidden, false);
    assert.match(textOf(line), /2 revisões esperando/u);
    const link = allNodes(line).find((node) => node.tag.toLowerCase() === "a");
    assert.ok(link !== undefined);
    assert.equal(link.getAttribute("href"), "#/revisoes");
    assert.match(textOf(link), /revisões/u);
    assert.deepEqual(sessionSwitches(page), [], "a due review never opens a material in Estudar");
    assert.deepEqual(inputCommands(page), []);
    assert.ok(textOf(page.conversation).includes("Continuar de onde parou"));
  });

  it("Biblioteca Estudar buttons open the material's study screen", async () => {
    const page = await bootPage({
      hash: "#/biblioteca/livro-a",
      materials: MATERIAL_VIEW,
      sources: [BIOLOGY_SOURCE],
    });

    const chapterStudy = allNodes(page.areaBody).find(
      (node) => node.tag === "button" && node.textContent === "Estudar",
    );
    assert.ok(chapterStudy !== undefined, "the chapter offers Estudar");
    chapterStudy.dispatchEvent({ type: "click" });
    await settle();

    assert.equal(page.dom.window.location.hash, "#/estudar/livro-a");
    const commands = inputCommands(page);
    assert.ok(commands.includes("/study livro-a"), "the material screen opens through materialOpeningPlan");
    assert.ok(
      commands.includes("/study livro-a-cap1-reconhecer"),
      "the chapter's study command is sent after the material screen opens",
    );
    assert.ok(
      commands.indexOf("/study livro-a") < commands.indexOf("/study livro-a-cap1-reconhecer"),
      "the material opens first so the conversation is the material's own",
    );

    const materialPage = await bootPage({
      hash: "#/biblioteca/livro-a",
      materials: MATERIAL_VIEW,
      sources: [BIOLOGY_SOURCE],
    });
    const materialStudy = allNodes(materialPage.areaBody).find(
      (node) => node.tag === "button" && node.textContent === "Estudar este material",
    );
    assert.ok(materialStudy !== undefined, "the material page offers Estudar este material");
    materialStudy.dispatchEvent({ type: "click" });
    await settle();

    assert.equal(materialPage.dom.window.location.hash, "#/estudar/livro-a");
    assert.ok(inputCommands(materialPage).includes("/study livro-a"));
    assert.equal(inputCommands(materialPage).includes("/study livro-a-cap1-reconhecer"), false);
  });
});
