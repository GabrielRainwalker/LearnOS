/**
 * S-250 — the conversation shows people, not machinery: button commands,
 * the hidden tutor kickoff, provider errors in pt-BR, the header chip state,
 * empty system records and one coalesced view poll per change.
 */
import assert from "node:assert/strict";
import { describe, it } from "node:test";

import {
  createDom,
  installDom,
  type ShimDocument,
  type ShimElement,
  type ShimFetch,
  type ShimResponse,
} from "./dom-shim.ts";

interface ViewMessage {
  role: string;
  text: string;
  streaming: boolean;
  error: unknown;
  level?: string;
  provider?: string;
}

interface ViewState {
  messages: ViewMessage[];
}

interface EstudarModule {
  initialState(): ViewState;
}

interface StreamModule {
  KICKOFF_MARKER: string;
  applyPiRecord(state: ViewState, record: Record<string, unknown>): ViewState;
  learnerTranscript(state: ViewState): { visible: ViewMessage[]; technical: ViewMessage[] };
  renderMessage(
    message: ViewMessage,
    documentRef: ShimDocument,
    onCommand?: (command: string) => void,
  ): { element: ShimElement; body: ShimElement };
  mountInput(runtime: Record<string, unknown>): { send(text: string): Promise<void> };
  noteProviderOutcome(runtime: Record<string, unknown>, record: Record<string, unknown>): void;
}

interface HeaderModule {
  modelChipText(catalog: unknown, state?: unknown): string;
  mountHeader(runtime: Record<string, unknown>): {
    modelChip: ShimElement;
    updateModelChip(): void;
  };
}

interface RouterModule {
  mountStudyHosts(runtime: Record<string, unknown>): void;
  createRouter(runtime: Record<string, unknown>): {
    refreshStudy(): Promise<void>;
    refreshExam(): Promise<void>;
    noteExamEvent(): void;
  } | null;
}

interface StudyModule {
  KICKOFF_MARKER: string;
}

const ESTUDAR_URL = new URL("../../web/public/areas/estudar.js", import.meta.url).href;
const STREAM_URL = new URL("../../web/public/shell/stream.js", import.meta.url).href;
const HEADER_URL = new URL("../../web/public/shell/header.js", import.meta.url).href;
const ROUTER_URL = new URL("../../web/public/shell/router.js", import.meta.url).href;
const STUDY_URL = new URL("../../extensions/learning-os/commands/study.ts", import.meta.url).href;

let estudarCache: Promise<EstudarModule> | null = null;
let streamCache: Promise<StreamModule> | null = null;
let headerCache: Promise<HeaderModule> | null = null;
let routerCache: Promise<RouterModule> | null = null;
let studyCache: Promise<StudyModule> | null = null;

function loadEstudar(): Promise<EstudarModule> {
  estudarCache = estudarCache ?? (import(ESTUDAR_URL) as Promise<EstudarModule>);
  return estudarCache;
}

function loadStream(): Promise<StreamModule> {
  streamCache = streamCache ?? (import(STREAM_URL) as Promise<StreamModule>);
  return streamCache;
}

function loadHeader(): Promise<HeaderModule> {
  headerCache = headerCache ?? (import(HEADER_URL) as Promise<HeaderModule>);
  return headerCache;
}

function loadRouter(): Promise<RouterModule> {
  routerCache = routerCache ?? (import(ROUTER_URL) as Promise<RouterModule>);
  return routerCache;
}

function loadStudy(): Promise<StudyModule> {
  studyCache = studyCache ?? (import(STUDY_URL) as Promise<StudyModule>);
  return studyCache;
}

const CATALOG = {
  current: { provider: "moonshot", id: "kimi-k3" },
  default: { provider: "moonshot", id: "kimi-k3" },
  providers: [{ id: "moonshot", label: "Moonshot AI", keyConfigured: true, keyHint: "…1234" }],
  models: [{ provider: "moonshot", id: "kimi-k3", name: "Kimi K3" }],
};

function reply(status: number, payload: unknown): ShimResponse {
  return {
    ok: status >= 200 && status < 300,
    status,
    json: async () => payload,
    text: async () => JSON.stringify(payload),
  };
}

async function settle(): Promise<void> {
  for (let step = 0; step < 40; step += 1) await new Promise<void>((resolve) => setImmediate(resolve));
}

function textOf(root: ShimElement | null): string {
  return root === null ? "" : root.textContent;
}

function element(doc: ShimDocument, tag: string, id?: string): ShimElement {
  const node = doc.createElement(tag);
  if (id !== undefined) node.id = id;
  return node;
}

describe("S-250 — the conversation shows people, not machinery", () => {
  it("a command sent by a button shows as its label, never as a learner bubble", async () => {
    const dom = createDom({ fetch: async () => reply(200, {}) });
    installDom(dom);
    const estudar = await loadEstudar();
    const stream = await loadStream();
    const doc = dom.document;
    const form = element(doc, "form", "input-form");
    const field = element(doc, "textarea", "text");
    form.append(field);
    doc.body.append(form);
    const runtime: Record<string, unknown> = {
      token: "test-token",
      document: doc,
      window: dom.window,
      form,
      field,
      state: estudar.initialState(),
      studyMaterialId: null,
      materialStreams: new Map(),
      idleSessionView: null,
      session: { rememberSession: () => undefined },
      render: () => undefined,
      setConnection: () => undefined,
    };
    stream.mountInput(runtime);
    const label = "Estudar · Cap. 1 · Imperfeições nos Sólidos";
    const command = "/study callister-4-5-cap1-reconhecer";
    const button = doc.createElement("button");
    button.textContent = label;
    doc.body.append(button);
    button.addEventListener("click", () => {
      void (runtime["send"] as (text: string) => Promise<void>)(command);
    });
    button.dispatchEvent({ type: "click" });
    await settle();

    const transcript = stream.learnerTranscript(runtime["state"] as ViewState);
    const actions = transcript.visible.filter((message) => message.role === "action");
    assert.equal(actions.length, 1, "the button command becomes one action line");
    assert.equal(actions[0]?.text, label, "the action line carries the button's label");
    assert.equal(
      transcript.visible.some((message) => message.role === "learner"),
      false,
      "the button command is never a VOCÊ bubble",
    );
    assert.equal(
      transcript.visible.some((message) => message.text === command),
      false,
      "the raw command is not shown in the conversation",
    );
    const rendered = stream.renderMessage(actions[0] as ViewMessage, doc);
    assert.match(textOf(rendered.element), /ação/);
    assert.match(textOf(rendered.element), /Estudar · Cap\. 1 · Imperfeições nos Sólidos/);

    field.value = "uma pergunta digitada no campo";
    form.addEventListener("submit", (event) => {
      event.preventDefault?.();
      const text = field.value;
      field.value = "";
      void (runtime["send"] as (text: string) => Promise<void>)(text);
    });
    form.dispatchEvent({ type: "submit", preventDefault: () => undefined });
    await settle();
    const after = stream.learnerTranscript(runtime["state"] as ViewState);
    const learners = after.visible.filter((message) => message.role === "learner");
    assert.equal(learners.length, 1, "only composer text is the learner's message");
    assert.equal(learners[0]?.text, "uma pergunta digitada no campo");
  });

  it("the tutor kickoff is hidden from the conversation and kept under details", async () => {
    const estudar = await loadEstudar();
    const stream = await loadStream();
    const study = await loadStudy();
    assert.equal(study.KICKOFF_MARKER, "\u200B", "the extension uses the leading zero-width tag");
    let state = estudar.initialState();
    state = stream.applyPiRecord(state, {
      type: "message_end",
      message: {
        role: "user",
        content: [{ type: "text", text: `${study.KICKOFF_MARKER}Bloco 1 de 4 · páginas 1–8` }],
      },
    });
    const transcript = stream.learnerTranscript(state);
    assert.equal(transcript.visible.length, 0, "the kickoff is not shown as a learner bubble");
    assert.equal(transcript.technical.length, 1, "the kickoff stays under detalhes técnicos");
    assert.match(transcript.technical[0]?.text ?? "", /Bloco 1 de 4/);
  });

  it("a 429 insufficient-balance error reads as a plain sentence with a Configurações action and masked ids", async () => {
    const dom = createDom();
    const estudar = await loadEstudar();
    const stream = await loadStream();
    const raw =
      '429: {"message":"Your account org-acct123 <ak-secret456> is suspended due to insufficient balance","type":"exceeded_current_quota_error"}';
    let state = estudar.initialState();
    state = stream.applyPiRecord(state, {
      type: "message_end",
      message: {
        role: "assistant",
        content: [],
        stopReason: "error",
        errorMessage: raw,
        provider: "Moonshot",
      },
    });
    const transcript = stream.learnerTranscript(state);
    assert.equal(transcript.visible.length, 1);
    const message = transcript.visible[0] as ViewMessage;
    assert.equal(
      message.text,
      "A conta de Moonshot está sem saldo. Recarregue ou escolha outro modelo em Configurações.",
    );
    const sent: string[] = [];
    const rendered = stream.renderMessage(message, dom.document, (command) => sent.push(command));
    const button = rendered.element.querySelector("button.notice-action");
    assert.ok(button, "the Configurações action is a quiet button");
    assert.equal(button.textContent, "Configurações");
    const details = rendered.element.querySelector("details");
    assert.ok(details, "the raw text is in Detalhes técnicos");
    assert.equal(details.querySelector("summary")?.textContent, "Detalhes técnicos");
    assert.match(details.textContent, /org-…/);
    assert.match(details.textContent, /ak-…/);
    assert.doesNotMatch(details.textContent, /org-acct123|ak-secret456/);
    assert.doesNotMatch(message.text, /429|org-|ak-|insufficient|balance/);
    button.dispatchEvent({ type: "click" });
    assert.deepEqual(sent, ["#/config"]);
  });

  it("401, 429 rate limit and 5xx each map to their sentence", async () => {
    const estudar = await loadEstudar();
    const stream = await loadStream();
    const cases: [string, string][] = [
      [
        "401 Unauthorized: authentication failed",
        "A chave de Moonshot foi recusada. Confira em Configurações › Tutor.",
      ],
      ["403 Forbidden", "A chave de Moonshot foi recusada. Confira em Configurações › Tutor."],
      ["429 Too Many Requests", "Muitas chamadas seguidas. Espere um minuto e tente de novo."],
      ["500 Internal Server Error", "Moonshot não respondeu. Tente de novo em instantes."],
      ["network error: ECONNREFUSED", "Moonshot não respondeu. Tente de novo em instantes."],
      [
        "402 Payment Required",
        "A conta de Moonshot está sem saldo. Recarregue ou escolha outro modelo em Configurações.",
      ],
      ["unexpected failure", "O tutor não conseguiu responder."],
    ];
    for (const [raw, expected] of cases) {
      let state = estudar.initialState();
      state = stream.applyPiRecord(state, {
        type: "message_end",
        message: {
          role: "assistant",
          content: [],
          stopReason: "error",
          errorMessage: raw,
          provider: "Moonshot",
        },
      });
      const transcript = stream.learnerTranscript(state);
      assert.equal(transcript.visible[0]?.text, expected, raw);
    }
  });

  it("after a balance error the model chip says sem saldo until a call succeeds", async () => {
    const dom = createDom();
    installDom(dom);
    const estudar = await loadEstudar();
    const stream = await loadStream();
    const header = await loadHeader();
    const doc = dom.document;
    const shell = buildShell(doc);
    const catalog = CATALOG;
    const runtime: Record<string, unknown> = {
      token: "test-token",
      document: doc,
      window: dom.window,
      connection: shell.connection,
      form: shell.form,
      catalog,
      headerState: null,
      state: estudar.initialState(),
      currentArea: "estudar",
      conversation: shell.conversation,
      areaView: null,
      showArea: () => undefined,
      contextState: () => ({ ...estudar.initialState(), onCommand: () => undefined }),
      renderContext: () => undefined,
      renderWidget: () => undefined,
      render: () => undefined,
      send: () => undefined,
      refreshStudy: async () => undefined,
      refreshExam: async () => undefined,
      sourceUrl: (path: string) => path,
    };
    const mounted = header.mountHeader(runtime);
    assert.equal(mounted.modelChip.textContent, "modelo: moonshot/kimi-k3");
    stream.noteProviderOutcome(runtime, {
      type: "message_end",
      message: {
        role: "assistant",
        content: [],
        stopReason: "error",
        errorMessage: '429: {"message":"insufficient balance org-123"}',
        provider: "Moonshot",
      },
    });
    assert.equal(mounted.modelChip.textContent, "modelo: moonshot/kimi-k3 · sem saldo");
    assert.equal(
      header.modelChipText(catalog, { modelState: "401 unauthorized" }),
      "modelo: moonshot/kimi-k3 · chave recusada",
    );
    stream.noteProviderOutcome(runtime, {
      type: "message_end",
      message: { role: "assistant", content: [{ type: "text", text: "pronto" }], stopReason: "stop" },
    });
    assert.equal(mounted.modelChip.textContent, "modelo: moonshot/kimi-k3");
  });

  it("a system record without text renders nothing", async () => {
    const estudar = await loadEstudar();
    const stream = await loadStream();
    const state = estudar.initialState();
    state.messages.push(
      { role: "system", text: "", streaming: false, error: null, level: "info" },
      { role: "system", text: "   \n  ", streaming: false, error: null, level: "warning" },
    );
    const transcript = stream.learnerTranscript(state);
    assert.deepEqual(transcript.visible, [], "empty system records are not rendered");
  });

  it("concurrent refreshes fetch study.current and exam.current once, and a 409 exam is not polled", async () => {
    const dom = createDom({ hash: "#/estudar" });
    installDom(dom);
    const doc = dom.document;
    const shell = buildShell(doc);
    const router = await loadRouter();
    let examCalls = 0;
    let studyCalls = 0;
    const fetchStub: ShimFetch = async (input) => {
      const url = new URL(typeof input === "string" ? input : input.href, "http://127.0.0.1/");
      if (url.pathname === "/api/view/exam.current") {
        examCalls += 1;
        return reply(409, { error: "no exam" });
      }
      if (url.pathname === "/api/view/study.current") {
        studyCalls += 1;
        return reply(404, {});
      }
      return reply(404, {});
    };
    const runtime: Record<string, unknown> = {
      token: "test-token",
      document: doc,
      window: dom.window,
      form: shell.form,
      conversation: shell.conversation,
      areaBody: shell.areaBody,
      areaActions: shell.areaActions,
      examHost: element(doc, "section", "exam-card"),
      studyHost: element(doc, "section", "study-current"),
      scanHost: element(doc, "section", "scan-pending"),
      menu: shell.menu,
      currentArea: "estudar",
      state: { sourceVisibility: "hidden" },
      activeSessionView: null,
      idleSessionView: null,
      studyActive: false,
      examActive: false,
      sessionDetached: false,
      studyMaterialId: null,
      materialStreams: new Map(),
      fetch: fetchStub,
      session: {
        observeSession: () => undefined,
        sessionIsIdle: () => false,
        rememberSession: () => undefined,
      },
      render: () => undefined,
      renderWidget: () => undefined,
      renderContext: () => undefined,
      renderSources: () => undefined,
      renderConversation: () => undefined,
      setConnection: () => undefined,
      notifyLocally: () => undefined,
      showArea: () => undefined,
      send: async () => undefined,
      sourceUrl: (path: string) => path,
    };
    router.mountStudyHosts(runtime);
    const controller = router.createRouter(runtime);
    assert.ok(controller, "the router mounts on the shell");
    await Promise.all([
      controller.refreshStudy(),
      controller.refreshExam(),
      controller.refreshStudy(),
      controller.refreshExam(),
    ]);
    assert.equal(studyCalls, 1, "concurrent refreshes share one study.current fetch");
    assert.equal(examCalls, 1, "concurrent refreshes share one exam.current fetch");

    await Promise.all([controller.refreshStudy(), controller.refreshExam()]);
    assert.equal(examCalls, 1, "a 409 exam.current means no exam and is not polled again");
    assert.equal(studyCalls, 2, "a new change still refreshes study.current once");

    controller.noteExamEvent();
    await controller.refreshExam();
    assert.equal(examCalls, 2, "an exam event clears the no-exam cache");
  });
});

function buildShell(doc: ShimDocument): {
  menu: ShimElement;
  header: ShimElement;
  conversation: ShimElement;
  contextColumn: ShimElement;
  areaBody: ShimElement;
  areaActions: ShimElement;
  connection: ShimElement;
  form: ShimElement;
  field: ShimElement;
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
  return { menu, header, conversation, contextColumn, areaBody, areaActions, connection, form, field };
}
