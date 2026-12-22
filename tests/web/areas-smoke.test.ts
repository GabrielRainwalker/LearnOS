/**
 * S-178 — every web area renders through browser-like DOM semantics.
 *
 * The hand-made shim used to accept assignments the browser refuses and to
 * hide the module graph the page really loads. This smoke test boots the real
 * `web/public/app.js` against `tests/web/dom-shim.ts`, walks every entry of
 * `MENU` with fixture views, and fails on any thrown error. The second pass
 * answers every view with 500 and proves each area paints its error state.
 */
import assert from "node:assert/strict";
import { before, describe, it } from "node:test";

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

interface MenuEntry {
  id: string;
  label: string;
  href: string;
}

interface AppModule {
  MENU: MenuEntry[];
}

const APP_URL = new URL("../../web/public/app.js", import.meta.url).href;
const PAGE_HREF = "http://127.0.0.1:9/?t=smoke-token";

let dom: DomShim;
let app: AppModule;
let fetchMode: "fixture" | "error" = "fixture";

let header: ShimElement;
let conversation: ShimElement;
let widget: ShimElement;
let toasts: ShimElement;
let connection: ShimElement;
let inputForm: ShimElement;
let textarea: ShimElement;
let contextColumn: ShimElement;
let areaView: ShimElement;
let areaHeading: ShimElement;
let areaBody: ShimElement;
let areaActions: ShimElement;

/** One response with the two read methods the page uses. */
function reply(status: number, payload: unknown): ShimResponse {
  return {
    ok: status >= 200 && status < 300,
    status,
    json: async () => payload,
    text: async () => JSON.stringify(payload),
  };
}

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

const INICIO_VIEW = {
  greeting: "Olá, Gabriel",
  dateLabel: "quarta, 9 de dezembro",
  routine: { label: "Rotina padrão" },
  plannedMinutes: 25,
  plan: [{ kind: "review", label: "Revisão de Bragg", minutes: 25, command: "/retrieve" }],
  onboarding: { dismissed: true, steps: [] },
  actions: [],
  week: [],
};

const BIBLIOTECA_VIEW = {
  area: "library",
  closed: false,
  disciplines: ["Cristalografia"],
  sources: [
    {
      sourceId: "manual",
      title: "Manual de Cristalografia",
      pages: 120,
      chapterCount: 1,
      itemCount: 4,
      progress: { met: 1, total: 3 },
      chapters: [
        {
          ord: 1,
          title: "Introdução",
          startPage: 1,
          endPage: 18,
          itemCount: 4,
          targetCount: 3,
          met: 1,
          targetId: "bragg-2theta",
        },
      ],
      figureList: [],
      actions: [],
    },
  ],
  gaps: [],
  syntheses: [],
  videoCount: 0,
};

const APROFUNDAR_VIEW = {
  selected: "bragg-2theta",
  subjects: [{ targetId: "bragg-2theta", statement: "Difração de Bragg", comparisonOpen: true }],
  sources: [],
  candidates: [],
  synthesis: null,
  actions: [],
};

const CONCURSOS_VIEW = {
  area: "provas.perfis",
  profiles: [
    {
      profileId: "enade-2024",
      title: "ENADE 2024",
      board: "INEP",
      year: 2024,
      durationMinutes: 240,
      optionsPerQuestion: 5,
      sections: [{ label: "Formação geral", kind: "objetiva", count: 10, skills: [] }],
      knowledge: [],
      banks: [],
      actions: [],
    },
  ],
  concursoProfiles: [{ profileId: "enade-2024", title: "ENADE 2024" }],
  selectedProfileId: "enade-2024",
  actions: [],
};

const IDIOMAS_VIEW = {
  languages: [{ id: "en", label: "Inglês" }],
  selected: "en",
  noLookup: true,
  minutes: 20,
  streakDays: 3,
  session: [{ kind: "vocabulary", label: "Vocabulário", detail: "10 palavras" }],
  vocabulary: { due: 0, words: [] },
};

const PERCURSOS_VIEW = {
  area: "disciplines",
  disciplines: [
    {
      name: "Cristalografia",
      targets: [{ glyph: "✓", targetId: "bragg-2theta", statement: "Lei de Bragg", actions: [] }],
    },
  ],
  courses: [],
};

const REVISOES_VIEW = {
  area: "reviews",
  disciplines: ["Cristalografia"],
  due: [],
  routine: null,
};

const PROGRESSO_VIEW = {
  area: "progress",
  estudo: [],
  concursos: [],
  provas: {},
  recurrences: [],
  gaps: [],
  portfolio: { counts: [], closed: [] },
  usage: {},
};

const CADERNO_VIEW = { notes: [], targets: [], query: "", targetId: "" };

const VIEWS: Record<string, unknown> = {
  "/api/view/inicio": INICIO_VIEW,
  "/api/view/library": BIBLIOTECA_VIEW,
  "/api/view/aprofundar": APROFUNDAR_VIEW,
  "/api/view/provas.perfis": CONCURSOS_VIEW,
  "/api/view/idiomas": IDIOMAS_VIEW,
  "/api/view/disciplines": PERCURSOS_VIEW,
  "/api/view/reviews": REVISOES_VIEW,
  "/api/view/progress": PROGRESSO_VIEW,
  "/api/view/caderno": CADERNO_VIEW,
  "/api/view/config.rotina": {},
};

const fetchStub: ShimFetch = async (input) => {
  const url = new URL(typeof input === "string" ? input : input.href, PAGE_HREF);
  if (fetchMode === "error") return reply(500, { error: "falha simulada" });

  const view = VIEWS[url.pathname];
  if (view !== undefined) return reply(200, view);
  if (url.pathname === "/api/config/models") return reply(200, CATALOG);
  if (url.pathname === "/api/config/features") return reply(200, { features: [] });
  if (url.pathname === "/api/widget") return reply(200, { widget: [], status: null });
  if (url.pathname === "/api/input") return reply(200, {});
  if (url.pathname === "/api/scan") return reply(404, {});
  if (url.pathname === "/api/view/exam.current") return reply(404, {});
  return reply(404, {});
};

function element(doc: ShimDocument, tag: string, id?: string): ShimElement {
  const node = doc.createElement(tag);
  if (id !== undefined) node.id = id;
  return node;
}

/** The index.html skeleton `boot()` looks up by id. */
function buildShell(doc: ShimDocument): void {
  header = element(doc, "header");
  connection = element(doc, "span", "connection");
  header.append(connection);

  const main = element(doc, "main");
  const menu = element(doc, "nav", "menu");
  conversation = element(doc, "section", "conversation");
  widget = element(doc, "section", "widget");
  toasts = element(doc, "div", "toasts");

  inputForm = element(doc, "form", "input-form");
  textarea = element(doc, "textarea", "text");
  inputForm.append(textarea);

  contextColumn = element(doc, "div", "context-column");

  areaView = element(doc, "section", "area-view");
  areaHeading = element(doc, "h2", "area-title");
  areaBody = element(doc, "div", "area-body");
  areaActions = element(doc, "div", "area-actions");
  areaView.append(areaHeading, areaBody, areaActions);

  main.append(menu, conversation, widget, toasts, inputForm, contextColumn, areaView);
  doc.body.append(header, main);
}

/** Lets every promise chain started by a route settle. */
async function settle(): Promise<void> {
  for (let step = 0; step < 30; step += 1) {
    await new Promise<void>((resolve) => setImmediate(resolve));
  }
}

function navigate(hash: string): void {
  dom.window.location.hash = hash;
  dom.window.dispatchEvent({ type: "hashchange" });
}

/** Routes through Estudar first, so one area can be opened more than once. */
async function openArea(id: string): Promise<void> {
  navigate("#/estudar");
  await settle();
  navigate(`#/${id}`);
  await settle();
}

function pageStream(): ShimEventSource | undefined {
  return ShimEventSource.instances.find((stream) => stream.url.includes("/api/events"));
}

before(async () => {
  const created = createDom({ href: PAGE_HREF, hash: "#/estudar", fetch: fetchStub });
  dom = created;
  buildShell(dom.document);
  installDom(dom);

  app = (await import(APP_URL)) as AppModule;
  await settle();

  pageStream()?.emit("pi", {
    type: "message_end",
    message: { role: "assistant", content: [{ type: "text", text: "Fixture do tutor" }] },
  });
  await settle();
});

describe("S-178 — browser DOM semantics in the web tests", () => {
  it("assigning label.control throws like a browser", () => {
    const doc = dom.document;
    const label = doc.createElement("label");
    const input = doc.createElement("input");
    label.append(input);
    const writable = label as unknown as Record<string, unknown>;

    assert.throws(() => {
      writable.control = input;
    }, TypeError);
    assert.throws(() => {
      writable.form = null;
    }, TypeError);

    for (const [node, name] of [
      [input, "validity"],
      [input, "labels"],
      [input, "isConnected"],
      [input, "tagName"],
      [input, "nodeName"],
    ] as const) {
      assert.throws(
        () => {
          (node as unknown as Record<string, unknown>)[name] = null;
        },
        TypeError,
        `${name} is read-only on ${input.tagName}`,
      );
    }
  });

  it("every area renders with fixture data without throwing", async () => {
    fetchMode = "fixture";
    const markers: Record<string, string> = {
      inicio: "Olá, Gabriel",
      estudar: "Fixture do tutor",
      biblioteca: "Adicionar material",
      aprofundar: "Assuntos liberados",
      concursos: "ENADE 2024",
      idiomas: "Sessão de hoje",
      percursos: "bragg-2theta",
      revisoes: "Rotina",
      progresso: "Visão geral",
      caderno: "Notas recentes",
      config: "Modelo do tutor",
    };

    assert.equal(app.MENU.length, Object.keys(markers).length);
    for (const entry of app.MENU) {
      await openArea(entry.id);
      const marker = markers[entry.id];
      assert.ok(marker !== undefined, `no fixture marker for ${entry.id}`);

      if (entry.id === "estudar") {
        assert.equal(conversation.hidden, false, "Estudar keeps the conversation visible");
        assert.match(conversation.textContent, new RegExp(marker), "the chat fixture must be rendered");
        continue;
      }

      assert.equal(areaView.hidden, false, `${entry.id} must open the area panel`);
      const text = areaBody.textContent;
      assert.ok(text.includes(marker), `${entry.id} must render '${marker}', got: ${text.slice(0, 200)}`);
      assert.ok(!/falha ao carregar|vista indisponível|mapa indisponível/.test(text), `${entry.id} must not error`);
    }
  });

  it("every area renders its error state when its view answers 500", async () => {
    fetchMode = "error";
    try {
      for (const entry of app.MENU) {
        await openArea(entry.id);
        if (entry.id === "estudar") {
          // Estudar is the conversation, not a `/api/view` payload: with the
          // server failing it still shows the chat instead of an empty panel.
          assert.equal(conversation.hidden, false, "Estudar keeps the conversation visible");
          continue;
        }
        assert.equal(areaView.hidden, false, `${entry.id} must keep the area panel`);
        assert.match(
          areaBody.textContent,
          /falha ao carregar|Não consegui carregar a área\./,
          `${entry.id} must show the error state, got: ${areaBody.textContent.slice(0, 200)}`,
        );
      }
    } finally {
      fetchMode = "fixture";
    }
  });
});
