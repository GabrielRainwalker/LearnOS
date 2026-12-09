/**
 * S-142 — the V3.2 web shell: menu, hash router, SSE and the chat column.
 *
 * The page was one 2,300-line module. The screen specs that follow each own an
 * area file under `web/public/areas/`, so they never edit the same file. This
 * module keeps the wiring (the three columns, SSE, `/api/input`, the exam card)
 * and re-exports every symbol the existing tests and pages import today.
 *
 * Static files require the session token (S-110), and native ES imports do not
 * carry it. The shell therefore imports its modules dynamically with the same
 * `?t=` suffix the page used to import `app.js`; each area is a plain module.
 */

const SESSION_TOKEN = typeof window === "undefined" ? "" : (new URL(window.location.href).searchParams.get("t") ?? "");
const MODULE_SUFFIX = SESSION_TOKEN.length > 0 ? `?t=${encodeURIComponent(SESSION_TOKEN)}` : "";

const shell = await import(`./shell.js${MODULE_SUFFIX}`);

/**
 * S-181 — the stored theme wins over the browser preference and is applied as
 * soon as this module runs, before the first paint. `shell.applyTheme` already
 * resolves `system` through `prefers-color-scheme`; the fix is to run it here,
 * at startup, instead of only inside `boot()` after the area modules loaded.
 */
export function storedThemeChoice(doc = globalThis.document) {
  try {
    const storage = doc?.defaultView?.localStorage ?? globalThis.localStorage ?? null;
    const stored = storage?.getItem?.(shell.THEME_KEY);
    return stored === "light" || stored === "dark" ? stored : "system";
  } catch {
    return "system";
  }
}

export function applyInitialTheme(doc = globalThis.document) {
  const choice = storedThemeChoice(doc);
  shell.applyTheme(choice, doc);
  return choice;
}

if (typeof document !== "undefined") applyInitialTheme(document);

const math = await import(`./math.js${MODULE_SUFFIX}`);
const widgetCard = await import(`./widget-card.js${MODULE_SUFFIX}`);
const estudar = await import(`./areas/estudar.js${MODULE_SUFFIX}`);
const biblioteca = await import(`./areas/biblioteca.js${MODULE_SUFFIX}`);
const aprofundar = await import(`./areas/aprofundar.js${MODULE_SUFFIX}`);
const concursos = await import(`./areas/concursos.js${MODULE_SUFFIX}`);
const idiomas = await import(`./areas/idiomas.js${MODULE_SUFFIX}`);
const percursos = await import(`./areas/percursos.js${MODULE_SUFFIX}`);
const revisoes = await import(`./areas/revisoes.js${MODULE_SUFFIX}`);
const progresso = await import(`./areas/progresso.js${MODULE_SUFFIX}`);
const caderno = await import(`./areas/caderno.js${MODULE_SUFFIX}`);
const inicio = await import(`./areas/inicio.js${MODULE_SUFFIX}`);
const config = await import(`./areas/config.js${MODULE_SUFFIX}`);
const commandPalette = await import(`./command-palette.js${MODULE_SUFFIX}`);
const ui = await import(`./ui.js${MODULE_SUFFIX}`);
const uiDialog = await import(`./ui-dialog.js${MODULE_SUFFIX}`);

/** The V3.2 menu, re-exported so a page can read it without importing the shell. */
export const MENU = shell.MENU;

/**
 * The old S-112 menu ids, kept for callers that still speak in view names.
 * `config` is client-side; the other four are `/api/view/<id>` suffixes.
 */
export const AREAS = [
  { id: "disciplines", label: "Disciplinas e percursos" },
  { id: "library", label: "Biblioteca" },
  { id: "provas", label: "Provas e concursos" },
  { id: "progress", label: "Progresso" },
  { id: "reviews", label: "Revisões" },
  { id: "config", label: "Configuração" },
];

export const PROVAS_TABS = concursos.PROVAS_TABS;

// The chat side (S-111/S-113), moved to `areas/estudar.js`.
export const initialState = estudar.initialState;
export const reduce = estudar.reduce;
export const visibleWidgetLines = estudar.visibleWidgetLines;
export const dismissToast = estudar.dismissToast;
export const assistantError = estudar.assistantError;
export const errorHint = estudar.errorHint;
export const markdownBlocks = estudar.markdownBlocks;
export const renderMarkdown = estudar.renderMarkdown;
export const renderMessageBody = estudar.renderMessageBody;

/** S-181 — the system's own messages are labelled in pt-BR, not "system". */
const ROLE_LABELS = { learner: "você", tutor: "tutor", system: "sistema" };

export function roleLabel(role) {
  if (typeof role === "string" && Object.hasOwn(ROLE_LABELS, role)) return ROLE_LABELS[role];
  return typeof role === "string" && role.length > 0 ? role : "sistema";
}

/**
 * One view message as an article. It keeps the module's own label table, so a
 * system notice says "sistema"; every other piece comes from `estudar.js`.
 */
export function renderMessage(message, documentRef) {
  const rendered = estudar.renderMessage(message, documentRef);
  const who = whoNode(rendered.element);
  if (who !== null) who.textContent = roleLabel(message !== null && typeof message === "object" ? message.role : null);
  return rendered;
}

function whoNode(article) {
  if (article === null || typeof article !== "object") return null;
  for (const child of article.children ?? []) {
    if (child !== null && typeof child === "object" && child.className === "who") return child;
  }
  if (typeof article.querySelector === "function") return article.querySelector(".who");
  return null;
}

/**
 * S-181 — the learner's own command is echoed as a "você" message before any
 * result. RPC mode does not reliably emit the user record for a slash command,
 * so the page adds the line it just sent; a repeated identical record is not
 * echoed twice.
 */
export function echoLearnerCommand(state, text) {
  if (typeof text !== "string" || text.trim().length === 0) return state;
  const command = text.trimEnd();
  const last = state.messages[state.messages.length - 1];
  if (last !== undefined && last.role === "learner" && last.text === command) return state;
  return {
    ...state,
    messages: [...state.messages, { role: "learner", text: command, streaming: false, error: null }],
  };
}

/** The three levels a `notify` record can carry; anything else is neutral. */
function notifyLevel(type) {
  return type === "error" || type === "warning" ? type : "info";
}

/**
 * S-179 — a Pi record plus the conversation copy of a `notify`. The extension
 * UI request used to become a toast only; command results and errors now stay
 * in the chat as a system message with their level.
 */
export function applyPiRecord(state, record) {
  const next = reduce(state, record);
  if (
    record === null ||
    typeof record !== "object" ||
    record.type !== "extension_ui_request" ||
    record.method !== "notify" ||
    typeof record.message !== "string" ||
    record.message.length === 0
  ) {
    return next;
  }
  const level = notifyLevel(record.notifyType);
  return {
    ...next,
    // The conversation carries info and warning; only an error keeps the toast.
    toasts: level === "error" ? next.toasts : state.toasts,
    messages: [...next.messages, { role: "system", text: record.message, streaming: false, error: null, level }],
  };
}

/** A view message as an article; the system notice keeps its level class. */
export function renderMessageWithLevel(message, documentRef) {
  const rendered = renderMessage(message, documentRef);
  if (message !== null && typeof message === "object" && typeof message.level === "string") {
    rendered.element.classList.add("system-notice", `level-${message.level}`);
  }
  return rendered;
}

// The area renderers, moved to one module per area.
export const renderMapSvg = percursos.renderMapSvg;
export const renderDisciplines = percursos.renderDisciplines;
export const renderLibrary = biblioteca.renderLibrary;
export const renderProgress = progresso.renderProgress;
export const renderReviews = revisoes.renderReviews;

// Concursos, the exam card and the configuration page.
export const provasTabFor = concursos.provasTabFor;
export const examCommand = concursos.examCommand;
export const renderExamForm = concursos.renderExamForm;
export const examRemainingMs = concursos.examRemainingMs;
export const examClockText = concursos.examClockText;
export const examHeaderText = concursos.examHeaderText;
export const updateExamHeader = concursos.updateExamHeader;
export const examLineCount = concursos.examLineCount;
export const reviewPrompt = concursos.reviewPrompt;
export const renderExamCard = concursos.renderExamCard;
export const renderExamReport = concursos.renderExamReport;
export const renderProvasView = concursos.renderProvasView;
export const modelGroups = config.modelGroups;
export const filterModelGroups = config.filterModelGroups;
export const renderModelPicker = config.renderModelPicker;
export const keyStatus = config.keyStatus;
export const renderKeyRow = config.renderKeyRow;
export const renderConfigArea = config.renderConfigArea;
export const modelChipLabel = config.modelChipLabel;

/**
 * Areas with no screen yet: the router paints the module's "em breve"
 * placeholder instead of asking the server for a view it does not have.
 */
const PLACEHOLDERS = {
  inicio,
  aprofundar,
  idiomas,
  caderno,
};

/** Menu ids whose payload comes from `GET /api/view/<area>`. */
const AREA_VIEWS = {
  biblioteca: "library",
  percursos: "disciplines",
  progresso: "progress",
  revisoes: "reviews",
};

/** The area-level "construir" button goes to a plain `<button>`. */
function element(tag, className, text) {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text !== undefined) node.textContent = text;
  return node;
}

/**
 * S-143 — every prose block the tutor wrote goes through KaTeX. Markdown has
 * already decided the structure, so this only rewrites the text of paragraphs
 * and list items; code blocks keep their literal `$`.
 */
function renderMathBlocks(root) {
  for (const node of root.querySelectorAll("p, li")) {
    if (node.closest("pre") !== null) continue;
    const text = node.textContent;
    if (typeof text !== "string" || !text.includes("$")) continue;
    node.replaceChildren(math.renderMath(text, document));
  }
}

function appendActions(container, actions, onCommand) {
  for (const action of actions ?? []) {
    if (action !== null && typeof action === "object" && typeof action.command === "string") {
      const button = ui.button(document, {
        label: action.label,
        className: "area-action",
        onClick: () => onCommand(action.command),
      });
      container.append(button);
    }
  }
}

/** Draws one `/api/view/<area>` payload with `textContent` only. */
export function renderAreaView(view, body, actions, onCommand, loadMap) {
  body.replaceChildren();
  actions.replaceChildren();
  if (view === null || typeof view !== "object") {
    body.append(element("p", "area-note", "vista indisponível."));
    return;
  }

  if (view.area === "disciplines") renderDisciplines(view, body, onCommand, loadMap);
  else if (view.area === "library") renderLibrary(view, body, onCommand);
  else if (view.area === "progress") renderProgress(view, body, onCommand);
  else if (view.area === "reviews") renderReviews(view, body, onCommand);
  else body.append(element("p", "area-note", "vista desconhecida."));

  appendActions(actions, view.actions, onCommand);
}

/** The short "o que é esta área" shown in the context column. */
export const AREA_CONTEXT = {
  inicio: {
    title: "Início",
    lines: ["O plano de hoje, a rotina e o que está mais perto de vencer."],
  },
  estudar: { title: "Estudar", lines: [] },
  biblioteca: {
    title: "Biblioteca",
    lines: ["Seus livros e capítulos, as sínteses e o que ainda falta importar."],
  },
  aprofundar: {
    title: "Aprofundar",
    lines: ["Comparar fontes de um assunto já fluente e revisar a síntese."],
  },
  concursos: {
    title: "Concursos",
    lines: ["Edital, objetos de conhecimento, provas e simulados do concurso escolhido."],
  },
  idiomas: {
    title: "Idiomas",
    lines: ["A sessão de hoje, o vocabulário e a escuta com legenda escondida."],
  },
  percursos: {
    title: "Percursos",
    lines: ["Alvos por disciplina, percursos e o mapa de pré-requisitos."],
  },
  revisoes: {
    title: "Revisões",
    lines: ["As recuperações devidas e a rotina da semana."],
  },
  progresso: {
    title: "Progresso",
    lines: ["Evidência por capítulo, por concurso e por habilidade."],
  },
  caderno: {
    title: "Caderno",
    lines: ["Suas notas, ligadas ao alvo ou capítulo que você estuda."],
  },
  config: {
    title: "Configurações",
    lines: ["Modelo, chaves, rotina, lembretes, backups e limites de orçamento."],
  },
};

/**
 * The context the design shows while a target is open: the harness status (phase,
 * visibility, hint and slots) plus the widget lines (target and chapter). Every
 * other area gets a short explanation, so the column is never empty.
 */
export function contextForArea(area, state = {}) {
  if (area === "estudar") {
    const lines = [];
    const status = state !== null && typeof state === "object" ? state.status : null;
    if (typeof status === "string" && status.trim().length > 0) lines.push(status);
    const widget = state !== null && typeof state === "object" && Array.isArray(state.widget) ? state.widget : [];
    for (const line of widget) {
      if (typeof line === "string" && line.trim().length > 0) lines.push(line);
    }
    if (lines.length === 0) {
      lines.push("Nenhum alvo em aberto. Abra um capítulo na Biblioteca ou envie /study <alvo>.");
    }
    return { title: "Estudar", lines };
  }
  const known = AREA_CONTEXT[area];
  if (known !== undefined) return { title: known.title, lines: known.lines.slice() };
  return {
    title: "Área",
    lines: ["Esta área ainda não tem contexto próprio; o tutor mostra o estado no chat."],
  };
}

/** Paints the context column for `area`, following the live state. */
export function renderContextColumn(container, area, state = {}, doc = globalThis.document) {
  if (container === null || container === undefined || typeof container.replaceChildren !== "function") {
    return container;
  }
  const documentRef = doc ?? globalThis.document;
  const context = contextForArea(area, state);
  container.replaceChildren();
  const card = ui.card(documentRef, { title: context.title, className: "context-area" });
  for (const line of context.lines) {
    const row = documentRef.createElement("p");
    row.className = "context-area__line";
    row.textContent = line;
    card.append(row);
  }
  container.append(card);
  return container;
}

function boot() {
  const token = new URL(window.location.href).searchParams.get("t") ?? "";
  let state = initialState();
  let renderedMessages = 0;
  let lastElement = null;
  let lastBody = null;

  const conversation = document.getElementById("conversation");
  const widget = document.getElementById("widget");
  const toasts = document.getElementById("toasts");
  const connection = document.getElementById("connection");
  const form = document.getElementById("input-form");
  const field = document.getElementById("text");
  if (
    conversation === null ||
    widget === null ||
    toasts === null ||
    connection === null ||
    form === null ||
    field === null
  ) {
    return;
  }

  // S-175 — typing `/` opens Pi's command list; choosing only completes the
  // text, the learner still presses Enter to send it.
  commandPalette.attachCommandPalette(
    field,
    async () => {
      const response = await fetch("/api/commands", { headers: { "X-Learning-OS-Token": token } });
      if (!response.ok) return { commands: [] };
      return response.json();
    },
    document,
  );

  // S-113: index.html is fixed, so the viewer owns a section it creates itself.
  let viewer = document.getElementById("source-viewer");
  if (viewer === null) {
    viewer = document.createElement("section");
    viewer.id = "source-viewer";
    viewer.className = "viewer";
    viewer.setAttribute("aria-label", "fonte");
    const context = document.getElementById("context-column") ?? document.querySelector("main");
    context?.append(viewer);
  }

  // S-134: the exam card lives in the conversation area; while a simulation
  // runs it replaces the free chat (`.exam-active` hides the messages).
  const examHost = document.createElement("section");
  examHost.id = "exam-card";
  examHost.className = "exam-card-host";
  examHost.hidden = true;
  conversation.append(examHost);

  const setConnection = (text) => {
    connection.textContent = text;
  };

  const contextColumn = document.getElementById("context-column");
  let contextHost = document.getElementById("context-area-host");
  if (contextHost === null) {
    contextHost = document.createElement("section");
    contextHost.id = "context-area-host";
    contextHost.setAttribute("aria-label", "Contexto da área");
    contextColumn?.prepend(contextHost);
  }
  let currentArea = "estudar";

  // S-180 — extension commands block on confirm/select/input/editor. The modal
  // queue answers `/api/ui-response`; a page opened after the request loads the
  // pending list below, and the stream opens each new dialog in arrival order.
  const dialogHost = document.createElement("section");
  dialogHost.id = "ui-dialogs";
  dialogHost.setAttribute("aria-label", "diálogo");
  document.body.append(dialogHost);

  const answerDialog = async (id, payload) => {
    try {
      const response = await fetch("/api/ui-response", {
        method: "POST",
        headers: { "Content-Type": "application/json", "X-Learning-OS-Token": token },
        body: JSON.stringify({ id, ...payload }),
      });
      if (response.status === 503) setConnection("Pi encerrou");
    } catch {
      // The modal already closed; Pi's own timeout remains the last resort.
    }
  };

  const dialogs = uiDialog.createDialogQueue({
    document,
    ui,
    container: dialogHost,
    respond: (id, payload) => void answerDialog(id, payload),
  });

  const loadPendingDialogs = async () => {
    try {
      const response = await fetch("/api/ui-pending", { headers: { "X-Learning-OS-Token": token } });
      if (!response.ok) return;
      const payload = await response.json();
      const pending =
        payload !== null && typeof payload === "object" && Array.isArray(payload.dialogs) ? payload.dialogs : [];
      for (const dialog of pending) {
        if (dialog !== null && typeof dialog === "object") {
          dialogs.enqueue({ ...dialog, type: "extension_ui_request" });
        }
      }
    } catch {
      // SSE still delivers live dialogs; a failed snapshot is only a missed replay.
    }
  };

  // S-132: the header shows the current model; clicking it opens the same
  // picker as the Configuração area.
  const modelChip = ui.button(document, {
    label: "modelo: —",
    kind: "quiet",
    className: "model-chip",
    onClick: () => {
      void showArea("config");
    },
  });
  modelChip.id = "model-chip";
  modelChip.title = "escolher modelo";
  const headerElement = document.querySelector("header");
  if (headerElement !== null) headerElement.insertBefore(modelChip, connection);

  // S-142 — theme: light, dark or the same as the system. Display only.
  const themeLabel = { light: "claro", dark: "escuro", system: "sistema" };
  const readThemeChoice = () => {
    try {
      const stored = window.localStorage.getItem(shell.THEME_KEY);
      return stored === "light" || stored === "dark" ? stored : "system";
    } catch {
      return "system";
    }
  };
  let themeChoice = readThemeChoice();
  const themeButton = ui.button(document, {
    label: "",
    kind: "quiet",
    className: "theme-toggle",
    onClick: () => {
      themeChoice = shell.THEMES[(shell.THEMES.indexOf(themeChoice) + 1) % shell.THEMES.length] ?? "system";
      shell.applyTheme(themeChoice);
      paintThemeLabel();
    },
  });
  themeButton.id = "theme-toggle";
  themeButton.title = "escolher tema";
  const paintThemeLabel = () => {
    themeButton.textContent = `tema: ${themeLabel[themeChoice] ?? "sistema"}`;
  };
  shell.applyTheme(themeChoice);
  paintThemeLabel();
  if (headerElement !== null) headerElement.append(themeButton);

  /** Every source URL carries the session token; none is an in-memory object URL. */
  const sourceUrl = (path) => `${path}?t=${encodeURIComponent(token)}`;

  const renderSources = () => {
    if (viewer === null) return;
    viewer.replaceChildren();
    const elements = state.sourceVisibility === "visible" ? state.sourceElements : [];
    viewer.hidden = elements.length === 0;
    for (const source of elements) {
      const image = document.createElement("img");
      image.className = "source-element";
      image.src = source.src;
      image.alt = source.kind === "page" ? `página ${source.page} de ${source.sourceId}` : `figura ${source.assetId}`;
      image.loading = "eager";
      image.decoding = "sync";
      image.addEventListener("error", () => {
        // A 403 means the harness closed the source between the event and the load.
        image.remove();
      });
      viewer.append(image);
    }
  };

  // The viewer follows the page URL (`?source=<id>&page=<n>` or `?figure=<id>`).
  const params = new URL(window.location.href).searchParams;
  const requestedSources = [];
  const requestedSource = params.get("source");
  if (requestedSource !== null && requestedSource.length > 0) {
    const requestedPage = Number(params.get("page") ?? "1");
    const page = Number.isSafeInteger(requestedPage) && requestedPage > 0 ? requestedPage : 1;
    requestedSources.push({
      kind: "page",
      sourceId: requestedSource,
      page,
      src: sourceUrl(`/api/source/${encodeURIComponent(requestedSource)}/page/${page}.png`),
    });
  }
  const requestedFigure = params.get("figure");
  if (requestedFigure !== null && requestedFigure.length > 0) {
    requestedSources.push({
      kind: "figure",
      assetId: requestedFigure,
      src: sourceUrl(`/api/figure/${encodeURIComponent(requestedFigure)}`),
    });
  }

  const renderConversation = () => {
    if (state.messages.length < renderedMessages) {
      conversation.replaceChildren();
      conversation.append(examHost);
      renderedMessages = 0;
      lastElement = null;
      lastBody = null;
    }
    for (let index = renderedMessages; index < state.messages.length; index += 1) {
      const rendered = renderMessageWithLevel(state.messages[index], document);
      renderMathBlocks(rendered.body);
      conversation.append(rendered.element);
      lastElement = rendered.element;
      lastBody = rendered.body;
    }
    renderedMessages = state.messages.length;

    const last = state.messages[state.messages.length - 1];
    if (last !== undefined && lastBody !== null && lastElement !== null) {
      renderMessageBody(lastBody, last, document);
      renderMathBlocks(lastBody);
      lastElement.classList.toggle("streaming", last.streaming);
    }
    conversation.scrollTop = conversation.scrollHeight;
  };

  // S-179 — the widget is a formatted card (target, phase, budget), not raw lines.
  const renderWidget = () => {
    widgetCard.renderWidgetCard(widget, { status: state.status, lines: state.widget }, document);
  };

  const renderToasts = () => {
    toasts.replaceChildren();
    for (const toast of state.toasts) {
      const item = document.createElement("div");
      item.className = `toast ${toast.type}`;
      const text = document.createElement("span");
      text.textContent = toast.message;
      const close = ui.button(document, {
        label: "×",
        kind: "quiet",
        className: "toast-close",
        onClick: () => {
          state = dismissToast(state, toast.id);
          renderToasts();
        },
      });
      close.setAttribute("aria-label", "fechar");
      item.append(text, close);
      toasts.append(item);
    }
  };

  const render = () => {
    renderConversation();
    renderWidget();
    renderToasts();
    renderSources();
    renderContextColumn(contextHost, currentArea, state, document);
  };

  const notifyLocally = (message, type) => {
    state = applyPiRecord(state, {
      type: "extension_ui_request",
      method: "notify",
      message,
      notifyType: type,
    });
    render();
  };

  // S-181 — while a command runs the learner can cancel it. The button sends
  // Pi's RPC `abort`; it disappears when the agent settles or Pi exits.
  const cancelButton = ui.button(document, {
    label: "Cancelar",
    kind: "secondary",
    className: "cancel-run",
    onClick: () => {
      void abortRun();
    },
  });
  cancelButton.hidden = true;
  form.append(cancelButton);

  const abortRun = async () => {
    cancelButton.disabled = true;
    try {
      const response = await fetch("/api/abort", {
        method: "POST",
        headers: { "X-Learning-OS-Token": token },
      });
      if (!response.ok) {
        const body = await response.json().catch(() => null);
        const detail =
          body !== null && typeof body === "object" && typeof body.error === "string"
            ? body.error
            : `cancelamento ${response.status}`;
        if (response.status === 503) setConnection("Pi encerrou");
        notifyLocally(detail, "error");
      }
    } catch (error) {
      notifyLocally(`falha ao cancelar: ${String(error)}`, "error");
    } finally {
      cancelButton.disabled = false;
    }
  };

  const send = async (text) => {
    // S-181 — the command is the learner's message; it appears before the result.
    state = echoLearnerCommand(state, text);
    render();
    cancelButton.hidden = false;
    try {
      const response = await fetch("/api/input", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "X-Learning-OS-Token": token,
        },
        body: JSON.stringify({ text }),
      });
      if (!response.ok) {
        const body = await response.json().catch(() => null);
        const detail =
          body !== null && typeof body === "object" && typeof body.error === "string"
            ? body.error
            : `input ${response.status}`;
        if (response.status === 503) setConnection("Pi encerrou");
        notifyLocally(detail, "error");
        cancelButton.hidden = true;
      }
    } catch (error) {
      notifyLocally(`falha ao enviar: ${String(error)}`, "error");
      cancelButton.hidden = true;
    }
  };

  // S-115: scanning is optional. The server answers 404 while LEARNING_OS_NAPS2
  // is unset, and the button stays hidden. A click is the only action that runs
  // the scanner; the server still gates it on the harness awaiting a production.
  const scanButton = ui.button(document, {
    label: "Digitalizar",
    kind: "secondary",
    className: "scan",
    onClick: () => {
      void scan();
    },
  });
  scanButton.hidden = true;
  form.append(scanButton);

  const scan = async () => {
    scanButton.disabled = true;
    try {
      const response = await fetch("/api/scan", {
        method: "POST",
        headers: { "X-Learning-OS-Token": token },
      });
      if (!response.ok) {
        const body = await response.json().catch(() => null);
        const detail =
          body !== null && typeof body === "object" && typeof body.error === "string"
            ? body.error
            : `digitalização ${response.status}`;
        if (response.status === 503) setConnection("Pi encerrou");
        notifyLocally(detail, "error");
        return;
      }
      notifyLocally("página digitalizada; confira a transcrição e confirme com /scan confirm", "info");
    } catch (error) {
      notifyLocally(`falha ao digitalizar: ${String(error)}`, "error");
    } finally {
      scanButton.disabled = false;
    }
  };

  const loadScanner = async () => {
    try {
      const response = await fetch("/api/scan", { headers: { "X-Learning-OS-Token": token } });
      scanButton.hidden = !response.ok;
    } catch {
      scanButton.hidden = true;
    }
  };

  // S-142 — the menu and the area panel already exist in index.html; the
  // router only paints them. The three columns are CSS, not DOM creation.
  const menu = document.getElementById("menu");
  const areaPanel = document.getElementById("area-view");
  const areaHeading = document.getElementById("area-title");
  const areaBody = document.getElementById("area-body");
  const areaActions = document.getElementById("area-actions");
  if (areaPanel === null || areaHeading === null || areaBody === null || areaActions === null) return;
  if (menu !== null) shell.renderMenu(menu, null);

  const showConversation = () => {
    areaPanel.hidden = true;
    conversation.hidden = false;
    form.hidden = conversation.classList.contains("exam-active");
    if (menu !== null) shell.renderMenu(menu, "estudar");
    currentArea = "estudar";
    renderContextColumn(contextHost, currentArea, state, document);
    setConnection("conectado");
  };

  const loadMap = async (courseId, container, onCommand) => {
    try {
      const response = await fetch(`/api/view/map?course=${encodeURIComponent(courseId)}`, {
        headers: { "X-Learning-OS-Token": token },
      });
      if (!response.ok) throw new Error(`mapa ${response.status}`);
      const payload = await response.json();
      container.replaceChildren(renderMapSvg(payload.layout, document, onCommand));
    } catch (error) {
      container.replaceChildren(element("p", "area-note", `mapa indisponível: ${String(error)}`));
    }
  };

  let catalog = null;

  const updateModelChip = () => {
    modelChip.textContent = modelChipLabel(catalog);
  };

  const configRequest = async (path, method, payload) => {
    const response = await fetch(path, {
      method,
      headers: { "Content-Type": "application/json", "X-Learning-OS-Token": token },
      body: JSON.stringify(payload),
    });
    const result = await response.json().catch(() => null);
    if (!response.ok) {
      const detail =
        result !== null && typeof result === "object" && typeof result.error === "string"
          ? result.error
          : `configuração ${response.status}`;
      throw new Error(detail);
    }
    return result;
  };

  const loadCatalog = async () => {
    const response = await fetch("/api/config/models", { headers: { "X-Learning-OS-Token": token } });
    if (!response.ok) throw new Error(`catálogo ${response.status}`);
    return response.json();
  };

  const loadFeatures = async () => {
    const response = await fetch("/api/config/features", { headers: { "X-Learning-OS-Token": token } });
    if (!response.ok) throw new Error(`opcionais ${response.status}`);
    return response.json();
  };

  const refreshCatalog = async () => {
    try {
      catalog = await loadCatalog();
    } catch {
      catalog = null;
    }
    updateModelChip();
  };

  /** S-132: the Configuração area is client-side; `/api/view` has no `config`. */
  const showConfigArea = async () => {
    try {
      const [catalogView, featuresView] = await Promise.all([loadCatalog(), loadFeatures()]);
      catalog = catalogView;
      updateModelChip();
      renderConfigArea(
        {
          ...catalogView,
          features: Array.isArray(featuresView.features) ? featuresView.features : [],
        },
        areaBody,
        document,
        {
          model: {
            apply: async (choice) => {
              const result = await configRequest("/api/config/model", "POST", choice);
              await refreshCatalog();
              return result;
            },
          },
          key: {
            save: (provider, value) => configRequest("/api/config/key", "POST", { provider, key: value }),
            remove: (provider) => configRequest("/api/config/key", "DELETE", { provider }),
          },
          feature: {
            set: (feature, enabled) => configRequest("/api/config/features", "POST", { key: feature, enabled }),
          },
        },
      );
    } catch (error) {
      areaBody.replaceChildren(
        areaError(`falha ao carregar a configuração: ${String(error)}`, () => void showArea("config")),
      );
    }
  };

  /** S-133: the tab bar and every payload come from `/api/view/provas.<tab>`. */
  const showProvasArea = async (viewId, id) => {
    conversation.hidden = true;
    areaPanel.hidden = false;
    areaHeading.textContent = "Concursos";
    areaBody.replaceChildren(loadingFor(() => void showProvasArea(viewId, id)));
    areaActions.replaceChildren();
    if (menu !== null) shell.renderMenu(menu, "concursos");
    currentArea = "concursos";
    renderContextColumn(contextHost, currentArea, state, document);
    const query = typeof id === "string" && id.length > 0 ? `?id=${encodeURIComponent(id)}` : "";
    try {
      const response = await fetch(`/api/view/${encodeURIComponent(viewId)}${query}`, {
        headers: { "X-Learning-OS-Token": token },
      });
      if (!response.ok) throw new Error(`vista ${response.status}`);
      const view = await response.json();
      renderProvasView(view, areaBody, areaActions, document, {
        open: (nextView, nextId) => void showProvasArea(nextView, nextId),
        onCommand: (command) => void send(command),
        figureUrl: (assetId) => sourceUrl(`/api/figure/${encodeURIComponent(assetId)}`),
      });
    } catch (error) {
      areaBody.replaceChildren(
        areaError(`falha ao carregar a área: ${String(error)}`, () => void showProvasArea(viewId, id)),
      );
    }
  };

  /**
   * S-134 — the conversation area follows the live exam. Every SSE update and
   * the local clock refresh from `/api/view/exam.current`; after submission the
   * route answers 409 and the same host shows the stored report.
   */
  let lastExamId = null;
  let examQuestionIndex = 0;
  let examClockTimer = null;
  let examRecord = null;
  let examReportShown = false;

  const clearExamClock = () => {
    if (examClockTimer !== null) clearInterval(examClockTimer);
    examClockTimer = null;
  };

  const hideExamCard = () => {
    clearExamClock();
    examRecord = null;
    examHost.replaceChildren();
    examHost.hidden = true;
    conversation.classList.remove("exam-active");
    form.hidden = false;
  };

  const showExamCard = (view) => {
    // A refresh for the same question must not replace the card: the learner
    // may be halfway through a discursive answer.
    if (examRecord !== null && lastExamId === view.examId && examQuestionIndex === view.index) {
      updateExamHeader(examRecord, view);
      return;
    }
    lastExamId = view.examId;
    examQuestionIndex = view.index;
    examReportShown = false;
    examHost.hidden = false;
    conversation.classList.add("exam-active");
    form.hidden = true;
    examRecord = renderExamCard(examHost, view, document, {
      onInput: (text) => {
        void send(text);
        // The harness records the answer asynchronously; one delayed refresh
        // moves the card to the next question even if no SSE frame arrives.
        setTimeout(() => void refreshExam(), 400);
      },
      confirm: (text) => window.confirm(text),
      figureUrl: (assetId) => sourceUrl(`/api/figure/${encodeURIComponent(assetId)}`),
    });
    clearExamClock();
    const tick = () => updateExamHeader(examRecord, view);
    examClockTimer = setInterval(tick, 1000);
    tick();
  };

  const showExamReport = (report) => {
    clearExamClock();
    examRecord = null;
    examReportShown = true;
    examHost.hidden = false;
    conversation.classList.remove("exam-active");
    form.hidden = false;
    renderExamReport(examHost, report, document, {
      onInput: (text) => void send(text),
      open: (viewId) => void showProvasArea(viewId),
    });
  };

  const refreshExam = async () => {
    try {
      const response = await fetch("/api/view/exam.current", {
        headers: { "X-Learning-OS-Token": token },
      });
      if (response.ok) {
        const view = await response.json();
        if (view !== null && typeof view === "object" && typeof view.examId === "string") {
          showExamCard(view);
          return;
        }
        hideExamCard();
        return;
      }
      if (response.status === 409 && lastExamId !== null) {
        if (examReportShown) return;
        const stored = await fetch(`/api/view/provas.simulado?id=${encodeURIComponent(lastExamId)}`, {
          headers: { "X-Learning-OS-Token": token },
        });
        if (stored.ok) {
          const payload = await stored.json();
          if (
            payload !== null &&
            typeof payload === "object" &&
            payload.result !== null &&
            payload.result !== undefined
          ) {
            showExamReport(payload.result);
            return;
          }
        }
      }
      hideExamCard();
    } catch {
      hideExamCard();
    }
  };

  /** The loading row every area starts with; it becomes an error with retry. */
  const loadingFor = (retry) => ui.loading(document, { onRetry: retry });

  /** A failed area keeps a retry button instead of only an error string. */
  const areaError = (message, retry) => {
    const again = ui.button(document, { label: "tentar de novo", kind: "primary", onClick: retry });
    return ui.notice(document, {
      kind: "warning",
      title: "falha ao carregar a área",
      text: message,
      action: again,
    });
  };

  const showArea = async (area) => {
    if (area === "estudar") {
      showConversation();
      return;
    }
    const label = MENU.find((entry) => entry.id === area)?.label ?? area;
    conversation.hidden = true;
    areaPanel.hidden = false;
    areaHeading.textContent = label;
    areaBody.replaceChildren(loadingFor(() => void showArea(area)));
    areaActions.replaceChildren();
    if (menu !== null) shell.renderMenu(menu, area);
    currentArea = area;
    renderContextColumn(contextHost, currentArea, state, document);
    if (area === "config") {
      await showConfigArea();
      return;
    }
    if (area === "concursos") {
      await showProvasArea("provas.perfis");
      return;
    }
    const placeholder = PLACEHOLDERS[area];
    if (placeholder !== undefined) {
      placeholder.render(areaBody, document);
      return;
    }
    const viewArea = AREA_VIEWS[area] ?? area;
    try {
      const response = await fetch(`/api/view/${encodeURIComponent(viewArea)}`, {
        headers: { "X-Learning-OS-Token": token },
      });
      if (!response.ok) throw new Error(`vista ${response.status}`);
      const view = await response.json();
      renderAreaView(view, areaBody, areaActions, (command) => void send(command), loadMap);
    } catch (error) {
      areaBody.replaceChildren(areaError(String(error), () => void showArea(area)));
    }
  };

  /** `#/provas/...` is the old hash; it now lives under Concursos. */
  const canonicalHash = (hash) =>
    hash.startsWith("#/provas") ? `#/concursos/provas${hash.slice("#/provas".length)}` : hash;

  let routed = null;
  const route = () => {
    const hash = window.location.hash;
    const canonical = canonicalHash(hash);
    if (canonical !== hash) {
      window.location.replace(canonical);
      void showArea("concursos");
      return;
    }
    const next = shell.routeFor(hash);
    const key = `${next.area}/${next.tab ?? ""}`;
    if (key === routed) return;
    routed = key;
    void showArea(next.area);
  };
  window.addEventListener("hashchange", route);

  form.addEventListener("submit", (event) => {
    event.preventDefault();
    const text = field.value;
    if (text.trim().length === 0) return;
    field.value = "";
    void send(text);
  });

  field.addEventListener("keydown", (event) => {
    if (event.key === "Enter" && !event.shiftKey && !event.isComposing) {
      event.preventDefault();
      form.requestSubmit();
    }
  });

  const stream = new EventSource(`/api/events?t=${encodeURIComponent(token)}`);
  stream.addEventListener("open", () => {
    setConnection("conectado");
    // A page opened after a command asked something still sees the dialog.
    void loadPendingDialogs();
  });
  stream.addEventListener("pi", (message) => {
    let record;
    try {
      record = JSON.parse(message.data);
    } catch {
      return;
    }
    if (uiDialog.isDialogRequest(record)) dialogs.enqueue(record);
    if (record.type === "agent_settled") cancelButton.hidden = true;
    state = applyPiRecord(state, record);
    render();
    void refreshExam();
  });
  stream.addEventListener("visibility", (message) => {
    let payload;
    try {
      payload = JSON.parse(message.data);
    } catch {
      return;
    }
    state = reduce(state, { type: "visibility", sourceVisibility: payload.sourceVisibility });
    if (state.sourceVisibility === "visible" && requestedSources.length > 0 && state.sourceElements.length === 0) {
      state = reduce(state, { type: "source", elements: requestedSources });
    }
    renderSources();
    void refreshExam();
  });
  stream.addEventListener("pi_exit", () => {
    stream.close();
    dialogs.close();
    cancelButton.hidden = true;
    state = reduce(state, { type: "pi_exit" });
    setConnection("Pi encerrou");
    render();
  });
  stream.addEventListener("error", () => {
    setConnection("reconectando…");
  });

  const loadWidget = async () => {
    try {
      const response = await fetch("/api/widget", { headers: { "X-Learning-OS-Token": token } });
      if (!response.ok) return;
      const snapshot = await response.json();
      if (Array.isArray(snapshot.widget)) {
        state = reduce(state, { type: "extension_ui_request", method: "setWidget", widgetLines: snapshot.widget });
      }
      state = reduce(state, {
        type: "extension_ui_request",
        method: "setStatus",
        statusText: snapshot.status,
      });
      renderWidget();
    } catch (error) {
      // SSE is the primary source; a failed snapshot is only a missed refresh.
      setConnection(`widget indisponível (${String(error)})`);
    }
  };

  setConnection("conectando…");
  render();
  route();
  void loadWidget();
  void loadScanner();
  void refreshCatalog();
  void refreshExam();
}

if (typeof window !== "undefined" && typeof document !== "undefined") {
  if (document.readyState === "loading") {
    document.addEventListener("DOMContentLoaded", boot, { once: true });
  } else {
    boot();
  }
}
