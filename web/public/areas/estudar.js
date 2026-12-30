/**
 * S-142 — the Estudar area: the chat side of the page.
 *
 * The pure view-model reducer for Pi records, the minimal markdown renderer and
 * the message bubbles. Everything here is DOM-free except the render helpers,
 * which take the document explicitly; `app.js` owns the SSE wiring.
 */

const MAX_TOASTS = 5;

const SESSION_TOKEN =
  typeof window === "undefined" || typeof window.location?.href !== "string"
    ? ""
    : (new URL(window.location.href).searchParams.get("t") ?? "");
const MODULE_SUFFIX = SESSION_TOKEN.length > 0 ? `?t=${encodeURIComponent(SESSION_TOKEN)}` : "";
const ui = await import(`../ui.js${MODULE_SUFFIX}`);

/**
 * @typedef {{ message: string, hint: string | null }} ProviderError
 * @typedef {{ role: string, text: string, streaming: boolean, error: ProviderError | null, source?: boolean }} ViewMessage
 * @typedef {{ id: number, message: string, type: string }} Toast
 * @typedef {{ kind: "page", sourceId: string, page: number, src: string }
 *   | { kind: "figure", assetId: string, src: string }} SourceElement
 * @typedef {{
 *   messages: ViewMessage[],
 *   widget: string[],
 *   status: string | null,
 *   toasts: Toast[],
 *   nextToastId: number,
 *   piExited: boolean,
 *   sourceVisibility: "visible" | "hidden",
 *   sourceElements: SourceElement[],
 * }} ViewState
 * @typedef {{ type: "paragraph", text: string }
 *   | { type: "code", text: string }
 *   | { type: "list", ordered: boolean, items: string[] }} MarkdownBlock
 */

/** A fresh, empty view model. Source material starts hidden until the server says otherwise. */
export function initialState() {
  return {
    messages: [],
    widget: [],
    status: null,
    toasts: [],
    nextToastId: 1,
    piExited: false,
    sourceVisibility: "hidden",
    sourceElements: [],
  };
}

/** Maps one Pi record to the next view state. Pure: `state` is never mutated. */
export function reduce(state, event) {
  if (event === null || typeof event !== "object") return state;
  switch (event.type) {
    case "message_start":
      return startMessage(state, event.message);
    case "message_update":
      return updateMessage(state, event);
    case "message_end":
      return endMessage(state, event.message);
    case "extension_ui_request":
      return applyExtensionUi(state, event);
    case "visibility":
      return applyVisibility(state, event.sourceVisibility);
    case "source":
      return addSourceElements(state, event.elements);
    case "pi_exit":
      // Pi exiting also revokes what it was showing.
      return { ...state, piExited: true, sourceVisibility: "hidden", sourceElements: [] };
    default:
      return state;
  }
}

/** The status line first, then the widget panel lines. */
export function visibleWidgetLines(state) {
  if (typeof state.status === "string" && state.status.length > 0) return [state.status, ...state.widget];
  return state.widget.slice();
}

/** Removes one toast; the page's close button calls it. */
export function dismissToast(state, id) {
  return { ...state, toasts: state.toasts.filter((toast) => toast.id !== id) };
}

function messageText(message) {
  if (typeof message === "string") return message;
  if (message === null || typeof message !== "object") return "";
  const content = message.content;
  if (typeof content === "string") return content;
  if (!Array.isArray(content)) return "";
  const parts = [];
  for (const block of content) {
    if (typeof block === "string") {
      parts.push(block);
      continue;
    }
    if (block !== null && typeof block === "object" && block.type === "text" && typeof block.text === "string") {
      parts.push(block.text);
    }
  }
  return parts.join("\n");
}

function roleOf(message) {
  const role = message !== null && typeof message === "object" ? message.role : undefined;
  if (role === "user") return "learner";
  if (role === "assistant") return "tutor";
  return typeof role === "string" ? role : "system";
}

/**
 * S-184 — a message that carries source text (a `source_read` result or a
 * context block) must be maskable while the source is hidden. The tool records
 * the marker in `details`; older readers only have the `[fonte …]` header.
 */
function carriesSourceMessage(message) {
  if (message === null || typeof message !== "object") return false;
  const details = message.details;
  if (details !== null && typeof details === "object") {
    if (details.learningOsSource === true) return true;
    const hidden = details.learningOsHidden;
    if (hidden !== null && typeof hidden === "object" && hidden.kind === "source") return true;
  }
  const text = messageText(message);
  return /\[fonte\s/u.test(text) || text.includes("<learning_os_source");
}

/**
 * The provider failure carried by an assistant message, if any.
 *
 * Pi 1.5.2 `docs/message-types.md`: `AssistantMessage.stopReason` is
 * `"pending" | "stop" | "length" | "toolUse" | "error" | "aborted" | "deferred"`
 * and the message may carry `errorMessage?: string`. An error with no text is
 * still an error: the bubble says so instead of staying empty.
 */
export function assistantError(message) {
  if (message === null || typeof message !== "object" || message.role !== "assistant") return null;
  const text = typeof message.errorMessage === "string" ? message.errorMessage.trim() : "";
  if (message.stopReason !== "error" && text.length === 0) return null;
  const providerMessage = text.length > 0 ? text : "o provedor retornou um erro sem mensagem.";
  return { message: providerMessage, hint: errorHint(providerMessage) };
}

/** The actionable hint for a provider error; only the cases we can name. */
export function errorHint(text) {
  const value = typeof text === "string" ? text : "";
  if (/\b401\b|\bunauthori[sz]ed\b|\binvalid[ _-]?api[ _-]?key\b|\bauthentication\b/i.test(value)) {
    return "verifique a chave em Configuração";
  }
  return null;
}

function startMessage(state, message) {
  const role = roleOf(message);
  const text = messageText(message);
  const error = assistantError(message);
  return {
    ...state,
    messages: [
      ...state.messages,
      { role, text, streaming: role === "tutor" && error === null, error, source: carriesSourceMessage(message) },
    ],
  };
}

function updateMessage(state, event) {
  const update = event.assistantMessageEvent;
  if (update === null || typeof update !== "object") return state;
  if (update.type !== "text_delta" && update.type !== "text_end") return state;

  const messages = [...state.messages];
  const last = messages[messages.length - 1];
  const streaming = last !== undefined && last.role === "tutor" && last.streaming;
  const previous = streaming ? last.text : "";
  const next =
    update.type === "text_delta"
      ? previous + (typeof update.delta === "string" ? update.delta : "")
      : typeof update.content === "string" && update.content.length > 0
        ? update.content
        : previous;

  if (streaming && last !== undefined) {
    messages[messages.length - 1] = { ...last, text: next };
  } else {
    messages.push({ role: "tutor", text: next, streaming: true, error: null });
  }
  return { ...state, messages };
}

function endMessage(state, message) {
  const role = roleOf(message);
  const text = messageText(message);
  const error = assistantError(message);
  const messages = [...state.messages];
  const last = messages[messages.length - 1];

  if (last !== undefined && last.role === role) {
    messages[messages.length - 1] = {
      ...last,
      text: text.length > 0 ? text : last.text,
      streaming: false,
      error,
      source: last.source === true || carriesSourceMessage(message),
    };
    return { ...state, messages };
  }
  if (text.length === 0 && error === null) return state;
  messages.push({ role, text, streaming: false, error, source: carriesSourceMessage(message) });
  return { ...state, messages };
}

function applyExtensionUi(state, event) {
  if (event.method === "setWidget") {
    const lines = Array.isArray(event.widgetLines) ? event.widgetLines.filter((line) => typeof line === "string") : [];
    return { ...state, widget: lines };
  }
  if (event.method === "setStatus") {
    const text = typeof event.statusText === "string" && event.statusText.length > 0 ? event.statusText : null;
    return { ...state, status: text };
  }
  if (event.method === "notify") {
    if (typeof event.message !== "string" || event.message.length === 0) return state;
    const type = event.notifyType === "error" || event.notifyType === "warning" ? event.notifyType : "info";
    // S-187 — the timestamp lets the page close the toast after eight seconds.
    const toast = { id: state.nextToastId, message: event.message, type, createdAt: Date.now() };
    return {
      ...state,
      toasts: [...state.toasts, toast].slice(-MAX_TOASTS),
      nextToastId: state.nextToastId + 1,
    };
  }
  return state;
}

/**
 * S-113: the server is the only authority on visibility. A hidden event clears
 * every source element in the same reduction, so no image or page survives in
 * the view model (and therefore none survives in the DOM).
 */
function applyVisibility(state, visibility) {
  if (visibility !== "visible") {
    return { ...state, sourceVisibility: "hidden", sourceElements: [] };
  }
  return { ...state, sourceVisibility: "visible" };
}

function isSourceElement(element) {
  return (
    element !== null &&
    typeof element === "object" &&
    typeof element.src === "string" &&
    (element.kind === "page" || element.kind === "figure")
  );
}

function addSourceElements(state, elements) {
  // S-279 — source elements only exist while the source is visible; a hidden
  // state drops them instead of keeping stale pages around.
  if (state.sourceVisibility !== "visible") {
    return Array.isArray(state.sourceElements) && state.sourceElements.length === 0
      ? state
      : { ...state, sourceElements: [] };
  }
  if (!Array.isArray(elements)) return state;
  const accepted = elements.filter(isSourceElement);
  const existing = Array.isArray(state.sourceElements) ? state.sourceElements : [];
  return accepted.length === 0 ? state : { ...state, sourceElements: [...existing, ...accepted] };
}

const LIST_ITEM = /^\s*(?:[-*+]|\d+[.)])\s+(.*)$/;
const ORDERED_ITEM = /^\s*\d+[.)]\s+/;

/**
 * Minimal markdown: paragraphs, fenced code and lists. The result is plain
 * data; inline markup and raw HTML stay ordinary characters.
 *
 * @returns {MarkdownBlock[]}
 */
export function markdownBlocks(text) {
  const source = typeof text === "string" ? text : "";
  const lines = source.replace(/\r\n?/g, "\n").split("\n");
  const blocks = [];
  let paragraph = [];
  let index = 0;

  const flushParagraph = () => {
    if (paragraph.length === 0) return;
    blocks.push({ type: "paragraph", text: paragraph.join("\n") });
    paragraph = [];
  };

  while (index < lines.length) {
    const line = lines[index] ?? "";

    if (line.startsWith("```")) {
      flushParagraph();
      const code = [];
      index += 1;
      while (index < lines.length && !(lines[index] ?? "").startsWith("```")) {
        code.push(lines[index] ?? "");
        index += 1;
      }
      if (index < lines.length) index += 1;
      blocks.push({ type: "code", text: code.join("\n") });
      continue;
    }

    const item = LIST_ITEM.exec(line);
    if (item !== null) {
      flushParagraph();
      const ordered = ORDERED_ITEM.test(line);
      const items = [];
      while (index < lines.length) {
        const candidate = lines[index] ?? "";
        const match = LIST_ITEM.exec(candidate);
        if (match === null || ORDERED_ITEM.test(candidate) !== ordered) break;
        items.push(match[1] ?? "");
        index += 1;
      }
      blocks.push({ type: "list", ordered, items });
      continue;
    }

    if (line.trim().length === 0) {
      flushParagraph();
      index += 1;
      continue;
    }

    paragraph.push(line);
    index += 1;
  }

  flushParagraph();
  return blocks;
}

/**
 * Appends the blocks to `container`, creating elements and assigning
 * `textContent`. There is deliberately no HTML string anywhere in this path.
 */
export function renderMarkdown(container, text, document) {
  const documentRef = document ?? container.ownerDocument ?? globalThis.document;

  for (const block of markdownBlocks(text)) {
    if (block.type === "code") {
      const pre = documentRef.createElement("pre");
      const code = documentRef.createElement("code");
      code.textContent = block.text;
      pre.appendChild(code);
      container.appendChild(pre);
      continue;
    }
    if (block.type === "list") {
      const list = documentRef.createElement(block.ordered ? "ol" : "ul");
      for (const item of block.items) {
        const entry = documentRef.createElement("li");
        entry.textContent = item;
        list.appendChild(entry);
      }
      container.appendChild(list);
      continue;
    }
    const paragraph = documentRef.createElement("p");
    paragraph.textContent = block.text;
    container.appendChild(paragraph);
  }
}

/** The same, against an injected document, so the DOM-level tests need no browser. */
function domElement(documentRef, tag, className, text) {
  const node = documentRef.createElement(tag);
  if (className) node.className = className;
  if (text !== undefined) node.textContent = text;
  return node;
}

/** S-197 — the command the control sends, in the map's `data-command` form. */
function markCommand(node, command) {
  if (typeof command === "string" && command.trim().length > 0) {
    node.setAttribute("data-command", command.trim().replace(/^\/+/, ""));
  }
  return node;
}

const STUDY_SUBCOMMANDS = ["status", "close", "prediction", "next", "confirm", "contest"];

/** S-197 — the map key of a command: the first token, plus a known subcommand. */
function commandFamily(command) {
  const tokens = String(command ?? "")
    .trim()
    .replace(/^\/+/, "")
    .split(/\s+/u);
  const first = tokens[0] ?? "";
  const second = tokens[1] ?? "";
  return STUDY_SUBCOMMANDS.includes(second) ? `${first} ${second}` : first;
}

/** Fills a message body: markdown for prose, a red block for a provider error. */
export function renderMessageBody(body, message, documentRef) {
  body.replaceChildren();
  if (message !== null && typeof message === "object" && message.error !== null && message.error !== undefined) {
    const box = domElement(documentRef, "div", "message-error");
    box.append(domElement(documentRef, "p", "error-text", message.error.message));
    if (typeof message.error.hint === "string" && message.error.hint.length > 0) {
      box.append(domElement(documentRef, "p", "error-hint", message.error.hint));
    }
    body.append(box);
    return;
  }
  renderMarkdown(body, message !== null && typeof message === "object" ? message.text : "", documentRef);
}

/** One view message as an article; the error variant carries the red bubble. */
export function renderMessage(message, documentRef) {
  const role = message !== null && typeof message === "object" ? message.role : "system";
  const error = message !== null && typeof message === "object" ? message.error : null;
  const article = domElement(documentRef, "article", `message ${role}${error ? " error" : ""}`);
  const who = domElement(documentRef, "div", "who", roleLabel(role));
  const body = domElement(documentRef, "div", "body");
  article.append(who, body);
  renderMessageBody(body, message, documentRef);
  return { element: article, body };
}

function roleLabel(role) {
  if (role === "learner") return "você";

  if (role === "tutor") return "tutor";

  return role;
}

/* — S-144: the Estudar screen — */

/** The three sub-tabs, in the canvas order; Investigar is conditional. */
export const STUDY_TABS = [
  { id: "capitulos", label: "Capítulos" },
  { id: "revisar", label: "Revisar" },
  { id: "investigar", label: "Investigar" },
];

export const INVESTIGATION_STAGE_LABELS = {
  formulate: "formular a pergunta",
  first_solution: "primeira solução",
  critique: "crítica",
  revision: "revisão",
  evaluation: "avaliação",
  closed: "encerrada",
};

export const INVESTIGATION_OUTCOME_LABELS = {
  sustentada: "sustentada",
  promissora: "promissora, mas incompleta",
  refutada: "refutada por erro demonstrável",
  inconclusiva: "inconclusiva",
};

/** The existing source route; app.js adds the session token when it renders. */
export function sourcePageUrl(sourceId, page) {
  return `/api/source/${encodeURIComponent(sourceId)}/page/${page}.png`;
}

/**
 * The pages the source column may draw: the bound block's range while a block
 * is bound, the chapter's range otherwise, and nothing at all while the source
 * is hidden. Pure, so the screen and the test agree on what "emptied" means.
 */
export function sourcePages(view) {
  if (view === null || typeof view !== "object" || view.sourceVisible !== true) return [];
  const range = pageRangeFor(view);
  if (range === null) return [];

  const pages = [];
  for (let page = range.start; page <= range.end; page += 1) pages.push(page);
  return pages;
}

function validPageRange(startValue, endValue) {
  const start = Number(startValue);
  const end = Number(endValue);
  if (!Number.isSafeInteger(start) || !Number.isSafeInteger(end) || start < 1 || end < start) return null;
  return { start, end };
}

function blockRangeOf(block) {
  if (block === null || typeof block !== "object") return null;
  return validPageRange(block.startPage, block.endPage);
}

function chapterRangeOf(view) {
  const chapter = view !== null && typeof view === "object" ? view.chapter : null;
  if (chapter === null || typeof chapter !== "object") return null;
  return validPageRange(chapter.startPage, chapter.endPage);
}

function currentBlockLine(view) {
  const lines = Array.isArray(view?.blocks) ? view.blocks : [];
  return (
    lines.find(
      (line) =>
        line !== null &&
        typeof line === "object" &&
        line.state === "current" &&
        validPageRange(line.startPage, line.endPage) !== null,
    ) ?? null
  );
}

function pageRangeFor(view) {
  const blockRange = blockRangeOf(view?.block);
  if (blockRange !== null) return blockRange;
  const current = currentBlockLine(view);
  if (current !== null) return validPageRange(current.startPage, current.endPage);
  const lines = Array.isArray(view?.blocks) ? view.blocks : [];
  const plan = view !== null && typeof view === "object" ? view.plan : null;
  const hasPlan = plan !== null && typeof plan === "object";
  // S-272 — the whole chapter is drawn only when there is no plan and no blocks.
  if (lines.length === 0 && !hasPlan) return chapterRangeOf(view);
  return null;
}

/** The chapter's full range even while S-244 narrows `view.chapter` to a block. */
function fullChapterRange(view) {
  const blockRange = blockRangeOf(view?.block);
  const chapterRange = chapterRangeOf(view);
  if (blockRange === null) return chapterRange;
  const lines = Array.isArray(view?.blocks) ? view.blocks : [];
  let start = null;
  let end = null;
  for (const line of lines) {
    const range = validPageRange(line?.startPage, line?.endPage);
    if (range === null) continue;
    start = start === null ? range.start : Math.min(start, range.start);
    end = end === null ? range.end : Math.max(end, range.end);
  }
  const blocksRange = start === null || end === null ? null : { start, end };
  if (
    chapterRange !== null &&
    (chapterRange.start < blockRange.start || chapterRange.end > blockRange.end) &&
    chapterRange.start <= blockRange.start &&
    chapterRange.end >= blockRange.end
  ) {
    return chapterRange;
  }
  return blocksRange ?? chapterRange ?? blockRange;
}

function pagesInRange(range) {
  if (range === null) return [];
  const pages = [];
  for (let page = range.start; page <= range.end; page += 1) pages.push(page);
  return pages;
}

/* — S-245: reading block screen state (view toggle and two-page offset) — */

let readingViewState = { key: null, wide: false, offset: 0 };

function readingKey(view) {
  const sourceId = view?.source?.sourceId ?? "";
  const current = boundBlockOf(view) === null ? currentBlockLine(view) : null;
  const block = view?.block ?? current ?? {};
  const chapter = fullChapterRange(view);
  return JSON.stringify([
    sourceId,
    view?.chapter?.ord ?? null,
    block.index ?? null,
    block.startPage ?? null,
    block.endPage ?? null,
    chapter?.start ?? null,
    chapter?.end ?? null,
  ]);
}

/** Resets the per-view toggle and page offset; exported for deterministic tests. */
export function resetReadingView() {
  readingViewState = { key: null, wide: false, offset: 0 };
}

function blockLineFor(view, index) {
  const lines = Array.isArray(view?.blocks) ? view.blocks : [];
  return (
    lines.find((line) => line !== null && typeof line === "object" && line.index === index) ?? lines[index] ?? null
  );
}

function boundBlockOf(view) {
  const block = view !== null && typeof view === "object" ? view.block : null;
  return block !== null && typeof block === "object" ? block : null;
}

function boundBlockDone(view) {
  const block = boundBlockOf(view);
  if (block === null) return false;
  const line = blockLineFor(view, block.index);
  if (line !== null) return line.state === "done";
  return block.closing === true && view.phase === "Gate";
}

function blockLabel(block) {
  if (block.closing === true) return "Fechamento do capítulo";
  return `Bloco ${Number(block.index) + 1} de ${Number(block.count)}`;
}

function readingHeading(block) {
  const range = blockRangeOf(block);
  if (range === null) return "";
  if (range.start === range.end) return `Leia a página ${range.start}`;
  return `Leia as páginas ${range.start} a ${range.end}`;
}

function boundBlockHeader(view) {
  const block = boundBlockOf(view);
  if (block === null) return "Pergunta em aberto";
  const label = block.closing === true ? "Fechamento do capítulo" : `Bloco ${Number(block.index) + 1}`;
  const line = blockLineFor(view, block.index);
  const total = line === null ? 0 : Math.max(0, Number(line.questions) || 0);
  const answered = line === null ? 0 : Math.max(0, Number(line.answered) || 0);
  if (total <= 0) return `${label} · livro fechado`;
  return `${label} · pergunta ${Math.min(total, answered + 1)} de ${total} · livro fechado`;
}

function sendAreaCommand(options, onCommand, command) {
  if (typeof onCommand === "function") {
    onCommand(command);
    return;
  }
  if (options !== null && options !== undefined && typeof options.onCommand === "function") {
    options.onCommand(command);
    return;
  }
  if (options !== null && options !== undefined && typeof options.send === "function") {
    options.send(command);
    return;
  }
  const headers = { "Content-Type": "application/json" };
  if (SESSION_TOKEN.length > 0) headers["X-Learning-OS-Token"] = SESSION_TOKEN;
  try {
    void fetch("/api/input", {
      method: "POST",
      headers,
      body: JSON.stringify({ text: command }),
    });
  } catch {
    // A failed optional command never breaks drawing the reading card.
  }
}

function readingInstruction(view, options) {
  const candidates = [options?.instruction, view?.instruction, view?.tutorInstruction, view?.currentInstruction];
  for (const value of candidates) {
    if (typeof value === "string" && value.trim().length > 0) return value.trim();
  }
  return null;
}

export const TUTOR_UNAVAILABLE_LINE = "O tutor está indisponível agora; a pergunta deste bloco fica esperando.";

function renderUnboundReadingCard(view, line, documentRef, options) {
  const doc = documentRef;
  const sourceId = typeof view?.source?.sourceId === "string" ? view.source.sourceId : "";
  const blocks = Array.isArray(view?.blocks) ? view.blocks : [];
  const total = Math.max(1, blocks.length);
  const index = Number.isInteger(Number(line?.index)) ? Number(line.index) : 0;
  const label = `Bloco ${index + 1} de ${total} · ${readingHeading(line)}`;
  const chapterOrd = Number(view?.chapter?.ord);
  const command = `/study ${sourceId} --chapter ${Number.isInteger(chapterOrd) && chapterOrd > 0 ? chapterOrd : 1}`;
  const card = domElement(doc, "section", "study-reading-card study-reading-card--unbound");
  card.append(domElement(doc, "p", "study-reading-label", label));
  if (options?.tutorUnavailable === true || view?.tutorUnavailable === true) {
    card.append(domElement(doc, "p", "study-reading-unavailable", TUTOR_UNAVAILABLE_LINE));
  }
  const actions = domElement(doc, "div", "study-reading-actions");
  const button = markCommand(
    ui.button(doc, {
      label: "Começar este bloco",
      kind: "primary",
      className: "area-action primary study-reading-start",
      onClick: () => sendAreaCommand(options, options?.onCommand, command),
    }),
    "study",
  );
  actions.append(button);
  card.append(actions);
  return card;
}

function renderReadingCard(view, documentRef, options) {
  const doc = documentRef;
  const block = view.block;
  const sourceId = typeof view?.source?.sourceId === "string" ? view.source.sourceId : "";
  const card = domElement(doc, "section", "study-reading-card");
  const copy = domElement(doc, "div", "study-reading-copy");
  copy.append(domElement(doc, "span", "study-reading-label", blockLabel(block)));
  copy.append(domElement(doc, "span", "study-reading-separator", " · "));
  copy.append(domElement(doc, "span", "study-reading-heading", readingHeading(block)));
  card.append(copy);
  const instruction = readingInstruction(view, options);
  if (instruction !== null) {
    card.append(domElement(doc, "p", "study-reading-instruction", instruction));
  }

  const actions = domElement(doc, "div", "study-reading-actions");
  if (block.readOnly === true) {
    const button = markCommand(
      ui.button(doc, {
        label: "Continuar lendo",
        kind: "primary",
        className: "area-action primary study-reading-continue",
        onClick: () => sendAreaCommand(options, options?.onCommand, `/study ${sourceId}`),
      }),
      "study",
    );
    actions.append(button, domElement(doc, "span", "study-reading-note", "Este trecho ainda não tem perguntas."));
  } else {
    const button = markCommand(
      ui.button(doc, {
        label: "Terminei de ler, pode perguntar",
        kind: "primary",
        className: "area-action primary study-reading-close",
        onClick: () => sendAreaCommand(options, options?.onCommand, "/close"),
      }),
      "close",
    );
    const line = blockLineFor(view, block.index);
    const remaining =
      line === null
        ? Math.max(0, Number(view?.block?.questions) || 0)
        : Math.max(0, (Number(line.questions) || 0) - (Number(line.answered) || 0));
    const note =
      remaining === 1
        ? "O livro fecha e vem 1 pergunta sobre este bloco."
        : `O livro fecha e vêm ${remaining} perguntas sobre este bloco.`;
    actions.append(button, domElement(doc, "span", "study-reading-note", note));
  }
  card.append(actions);
  // S-272 — a failed tutor kickoff keeps the reading card usable; the question
  // waits here until a tutor turn arrives.
  if (options?.tutorUnavailable === true || view?.tutorUnavailable === true) {
    card.append(domElement(doc, "p", "study-reading-unavailable", TUTOR_UNAVAILABLE_LINE));
  }
  return card;
}

function pagesRangeText(visiblePages, range) {
  if (visiblePages.length === 0) return "";
  const first = visiblePages[0];
  const last = visiblePages[visiblePages.length - 1];
  const total = `${range.start}–${range.end}`;
  return first === last ? `Página ${first} de ${total}` : `Páginas ${first}–${last} de ${total}`;
}

function renderPageImage(doc, page, sourceId, pageUrl, host, eager, onError) {
  const image = doc.createElement("img");
  image.className = "source-element";
  image.src = pageUrl(sourceId, page);
  image.alt = `página ${page} de ${sourceId}`;
  image.loading = eager ? "eager" : "lazy";
  image.setAttribute("loading", eager ? "eager" : "lazy");
  image.addEventListener("error", () => onError(page, image));
  host.append(image);
}

function renderReadingPages(host, view, doc, visiblePages, baseNote, pageUrl) {
  const sourceId = view.source.sourceId;
  const failed = [];
  const note = domElement(doc, "p", "study-source-note", baseNote);
  const updateNote = () => {
    note.textContent =
      failed.length === 0 ? baseNote : failed.map((page) => `Não consegui carregar a página ${page}`).join(" · ");
  };
  const onError = (page, image) => {
    if (typeof host.removeChild === "function" && image?.parentNode === host) {
      host.removeChild(image);
    } else if (typeof image?.remove === "function") {
      image.remove();
    }
    if (Array.isArray(host.children)) {
      const at = host.children.indexOf(image);
      if (at !== -1) host.children.splice(at, 1);
    }
    if (!failed.includes(page)) {
      failed.push(page);
      updateNote();
    }
  };
  visiblePages.forEach((page, index) => {
    renderPageImage(doc, page, sourceId, pageUrl, host, index < 3, onError);
  });
  return note;
}

/** Paints the Capítulos / Revisar / Investigar bar; Investigar starts hidden. */
export function renderStudyTabs(container, activeTab, investigarUnlocked, documentRef, onSelect) {
  const doc = documentRef ?? container?.ownerDocument ?? globalThis.document;
  container.replaceChildren();
  for (const tab of STUDY_TABS) {
    if (tab.id === "investigar" && investigarUnlocked !== true) continue;
    const node = ui.button(doc, {
      label: tab.label,
      kind: "quiet",
      className: `tab study-tab${tab.id === activeTab ? " active" : ""}`,
      onClick: () => {
        if (typeof onSelect === "function") onSelect(tab.id);
      },
    });
    if (tab.id === activeTab) node.setAttribute("aria-current", "page");
    container.append(node);
  }
}

/** The books in progress and their chapters; one button per chapter. */
export function renderCapitulos(view, container, documentRef, onCommand) {
  const doc = documentRef ?? container?.ownerDocument ?? globalThis.document;
  container.replaceChildren();
  const sources = view !== null && typeof view === "object" && Array.isArray(view.sources) ? view.sources : [];
  if (sources.length === 0) {
    container.append(domElement(doc, "p", "area-note", "nenhum capítulo cadastrado."));
    return;
  }

  for (const source of sources) {
    const section = domElement(doc, "section", "estudar-book");
    section.append(domElement(doc, "h3", "estudar-book-title", source.title ?? source.sourceId));
    const list = domElement(doc, "ul", "estudar-chapters");
    const chapters = Array.isArray(source.chapters) ? source.chapters : [];
    for (const chapter of chapters) {
      const item = domElement(doc, "li", "estudar-chapter");
      const line = `Capítulo ${chapter.ord} · ${chapter.title} · pp. ${chapter.startPage}–${chapter.endPage} · ${chapter.met}/${chapter.targets} objetivos`;
      item.append(domElement(doc, "span", "estudar-chapter-line", line));
      const node = markCommand(
        ui.button(doc, {
          label: "Estudar",
          className: "area-action",
          onClick: () => {
            if (typeof onCommand === "function") onCommand(`/study ${source.sourceId} --chapter ${chapter.ord}`);
          },
        }),
        "study",
      );
      item.append(node);
      list.append(item);
    }
    section.append(list);
    container.append(section);
  }
}

/**
 * S-264 — the review count of the chooser. `dueCount` is used when the caller
 * provides it; otherwise each continue card's reviewsToday is summed.
 */
function chooserReviewCount(view, cards) {
  for (const candidate of [view?.dueCount, view?.reviewsDue, Array.isArray(view?.due) ? view.due.length : null]) {
    if (typeof candidate === "number" && Number.isFinite(candidate)) return Math.max(0, Math.trunc(candidate));
  }
  let total = 0;
  for (const card of cards) {
    const count = Number(card?.reviewsToday ?? 0);
    if (Number.isFinite(count)) total += Math.max(0, Math.trunc(count));
  }
  return total;
}

function continueMeta(card) {
  const parts = [];
  if (card?.chapter !== null && card?.chapter !== undefined) {
    const ord = Number(card.chapter.ord);
    const title = typeof card.chapter.title === "string" ? card.chapter.title.trim() : "";
    const chapter = `Cap. ${Number.isFinite(ord) ? ord : 1}${title.length > 0 ? ` · ${title}` : ""}`;
    parts.push(chapter);
  } else {
    parts.push("Sem capítulo em aberto");
  }
  const met = Math.max(0, Math.trunc(Number(card?.progress?.met ?? 0)));
  const total = Math.max(0, Math.trunc(Number(card?.progress?.total ?? 0)));
  parts.push(`${met} de ${total} objetivos`);
  const reviews = Math.max(0, Math.trunc(Number(card?.reviewsToday ?? 0)));
  parts.push(`${ui.plural(reviews, "revisão", "revisões")} hoje`);
  return parts.join(" · ");
}

function sourceKindLabel(source) {
  const raw = source?.kind ?? source?.origin;
  if (typeof raw !== "string" || raw.trim().length === 0) return "Livro";
  const lower = raw.trim().toLowerCase();
  if (lower === "book" || lower === "livro" || lower === "pdf") return "Livro";
  if (lower === "apostila" || lower === "notes" || lower === "handout") return "Apostila";
  return "Livro";
}

function sourceMeta(source) {
  const chapters =
    typeof source?.mainChapterCount === "number"
      ? source.mainChapterCount
      : Array.isArray(source?.chapters)
        ? source.chapters.length
        : 0;
  return `${sourceKindLabel(source)} · ${ui.plural(chapters, "capítulo", "capítulos")}`;
}

function concursoRowsOf(view) {
  const list = Array.isArray(view?.concursos)
    ? view.concursos
    : Array.isArray(view?.concursosInProgress)
      ? view.concursosInProgress
      : Array.isArray(view?.examProfiles)
        ? view.examProfiles
        : [];
  if (list.length > 0) return list;
  const total = Number(view?.concursosInProgress ?? 0);
  if (!Number.isFinite(total) || total <= 0) return [];
  return [{ title: `${ui.plural(Math.trunc(total), "concurso", "concursos")} em andamento` }];
}

function concursoHref() {
  // S-259 has not landed yet; the index is the one existing Concursos address.
  return "#/concursos";
}

/**
 * S-211 — the Estudar screen with no active session: the review notice, one
 * "Continuar de onde parou" card per material with work in progress, the shelf
 * under "Escolher outro material" as action rows and the Concursos rows.
 * Opening a material hands it to the caller, which decides between
 * `/study-resume` and `/study` (app.js). S-264 aligns the chooser with V3.7.
 */
export function renderContinue(view, container, documentRef, handlers = {}) {
  const doc = documentRef ?? container?.ownerDocument ?? globalThis.document;
  container.replaceChildren();
  const cards =
    view !== null && typeof view === "object" && Array.isArray(view.continueCards) ? view.continueCards : [];

  const reviewCount = chooserReviewCount(view, cards);
  if (reviewCount > 0) {
    const reviewAction = domElement(doc, "a", "area-action quiet notice-action estudar-due-review", "Ver revisões");
    reviewAction.href = "#/revisoes";
    if (typeof reviewAction.setAttribute === "function") reviewAction.setAttribute("href", "#/revisoes");
    container.append(
      ui.notice(doc, {
        kind: "info",
        text: ui.plural(reviewCount, "revisão esperando", "revisões esperando"),
        action: reviewAction,
        className: "estudar-due-notice",
      }),
    );
  }

  const section = domElement(doc, "section", "estudar-continue");
  section.append(domElement(doc, "h2", "estudar-continue-heading", "Continuar de onde parou"));

  if (cards.length === 0) {
    section.append(domElement(doc, "p", "area-note", "nada em andamento."));
  } else {
    const list = domElement(doc, "div", "estudar-continue-cards");
    for (const card of cards) {
      const item = domElement(doc, "article", "estudar-continue-card");
      item.append(domElement(doc, "h3", "estudar-continue-title", String(card?.title ?? card?.sourceId ?? "material")));
      item.append(domElement(doc, "p", "estudar-continue-meta", continueMeta(card)));
      item.append(
        ui.button(doc, {
          label: "Continuar",
          kind: "primary",
          className: "area-action primary estudar-continue-open",
          onClick: () => {
            if (typeof handlers.open === "function") handlers.open(card);
          },
        }),
      );
      list.append(item);
    }
    section.append(list);
  }

  const choose = domElement(doc, "section", "estudar-choose");
  choose.append(domElement(doc, "h3", "estudar-choose-heading", "Escolher outro material"));
  const sources = view !== null && typeof view === "object" && Array.isArray(view.sources) ? view.sources : [];
  const shelf = domElement(doc, "div", "estudar-choose-list");
  for (const source of sources) {
    const open = ui.button(doc, {
      label: "Estudar",
      className: "area-action estudar-choose-open",
      onClick: () => {
        if (typeof handlers.open === "function") handlers.open(source);
      },
    });
    const row = ui.actionRow(doc, {
      title: String(source?.title ?? source?.sourceId ?? "material"),
      meta: sourceMeta(source),
      actions: [open],
    });
    row.className = `${row.className} estudar-choose-row`.trim();
    shelf.append(row);
  }
  if (sources.length === 0) shelf.append(domElement(doc, "p", "area-note", "nenhum material importado."));
  choose.append(shelf);
  section.append(choose);

  const concursos = concursoRowsOf(view);
  if (concursos.length > 0) {
    const concursosSection = domElement(doc, "section", "estudar-concursos");
    concursosSection.append(domElement(doc, "h3", "estudar-concursos-title", "Concursos em andamento"));
    const rows = domElement(doc, "div", "estudar-concursos-list");
    for (const concurso of concursos) {
      const open = domElement(doc, "a", "btn btn--secondary area-action estudar-concursos-open", "Abrir");
      open.href = concursoHref();
      if (typeof open.setAttribute === "function") open.setAttribute("href", concursoHref());
      if (typeof open.addEventListener === "function") {
        open.addEventListener("click", (event) => {
          if (typeof handlers.concursos === "function") {
            if (event !== undefined && event !== null && typeof event.preventDefault === "function")
              event.preventDefault();
            handlers.concursos();
          }
        });
      }
      const row = ui.actionRow(doc, {
        title: String(concurso?.title ?? concurso?.profileId ?? concurso?.id ?? "Concurso em andamento"),
        actions: [open],
      });
      row.className = `${row.className} estudar-concursos-row`.trim();
      rows.append(row);
    }
    concursosSection.append(rows);
    section.append(concursosSection);
  }

  container.append(section);
}

/** S-211 — the material page the side column links to; the tabs paint client-side. */
export function materialHistoryHash(sourceId) {
  return `#/biblioteca/${encodeURIComponent(String(sourceId ?? ""))}`;
}

/**
 * S-211 — the side column during a material session. It reads the S-210
 * `material.history` payload as-is: the last five attempts and the open gaps of
 * this material only, plus "ver histórico completo" on the material page tab.
 */
function groupedAttempts(attempts) {
  const groups = [];
  const indexByKey = new Map();
  for (const attempt of attempts) {
    const prompt = String(attempt?.prompt ?? "pergunta");
    const result = ATTEMPT_RESULT_LABELS[attempt?.result] ?? "pendente";
    const key = `${prompt}\u0000${result}`;
    const existing = indexByKey.get(key);
    if (existing !== undefined) {
      groups[existing].count += 1;
      continue;
    }
    indexByKey.set(key, groups.length);
    groups.push({ prompt, result, count: 1 });
  }
  return groups;
}

export function renderMaterialSide(history, container, documentRef) {
  const doc = documentRef ?? container?.ownerDocument ?? globalThis.document;
  const nextStep = typeof container?.getAttribute === "function" ? container.getAttribute("data-next-step") : null;
  container.replaceChildren();
  const section = domElement(doc, "section", "estudar-material-side");
  section.append(domElement(doc, "h2", "estudar-material-side-heading", "Este material"));
  if (typeof nextStep === "string" && nextStep.trim().length > 0) {
    section.append(domElement(doc, "p", "estudar-material-next", nextStep.trim()));
  }

  const attempts =
    history !== null && typeof history === "object" && Array.isArray(history.attempts)
      ? history.attempts.slice(0, 5)
      : [];
  const attemptBlock = domElement(doc, "section", "estudar-material-attempts");
  attemptBlock.append(domElement(doc, "h3", "estudar-material-attempts-heading", "Últimas tentativas"));
  if (attempts.length === 0) {
    attemptBlock.append(domElement(doc, "p", "area-note", "nenhuma tentativa ainda."));
  } else {
    const list = domElement(doc, "ul", "estudar-material-attempt-list");
    const visible = groupedAttempts(attempts).slice(0, 3);
    for (const group of visible) {
      const count = group.count > 1 ? ` · ${group.count}×` : "";
      const line = `${group.prompt} · ${group.result}${count}`;
      list.append(domElement(doc, "li", "estudar-material-attempt", line));
    }
    attemptBlock.append(list);
  }
  section.append(attemptBlock);

  const gaps = history !== null && typeof history === "object" && Array.isArray(history.gaps) ? history.gaps : [];
  const gapBlock = domElement(doc, "section", "estudar-material-gaps");
  gapBlock.append(domElement(doc, "h3", "estudar-material-gaps-heading", "Lacunas em aberto"));
  if (gaps.length === 0) {
    gapBlock.append(domElement(doc, "p", "area-note", "nenhuma lacuna em aberto."));
  } else {
    const list = domElement(doc, "ul", "estudar-material-gap-list");
    for (const gap of gaps) {
      const label = DIAGNOSIS_LABELS[gap?.diagnosis] ?? String(gap?.diagnosis ?? "sem diagnóstico");
      list.append(domElement(doc, "li", "estudar-material-gap", `${String(gap?.skill ?? "habilidade")} · ${label}`));
    }
    gapBlock.append(list);
  }
  section.append(gapBlock);

  const link = domElement(doc, "a", "estudar-material-history", "ver histórico completo");
  link.href = materialHistoryHash(history?.sourceId);
  link.setAttribute("data-tab", "historico");
  section.append(link);

  container.append(section);
}

const ATTEMPT_RESULT_LABELS = { certo: "certo", errado: "errado", pendente: "pendente" };

/** The Revisar tab: due retrievals from the reviews payload. */
export function renderRevisar(view, container, documentRef, onCommand) {
  const doc = documentRef ?? container?.ownerDocument ?? globalThis.document;
  container.replaceChildren();
  const due = view !== null && typeof view === "object" && Array.isArray(view.due) ? view.due : [];
  if (due.length === 0) {
    container.append(domElement(doc, "p", "area-note", "nenhuma recuperação devida."));
    return;
  }

  const list = domElement(doc, "ul", "target-list");
  for (const entry of due) {
    const item = domElement(doc, "li", "target");
    const question = typeof entry.question === "string" && entry.question.length > 0 ? entry.question : "revisão";
    const dueText =
      typeof entry.dueAt === "string" && Number.isFinite(Date.parse(entry.dueAt))
        ? formatReview(entry.dueAt)
        : typeof entry.dueLabel === "string" && entry.dueLabel.length > 0
          ? entry.dueLabel
          : "sem data";
    item.append(domElement(doc, "span", "target-line", `${question} · vence ${dueText}`));
    const actions = Array.isArray(entry.actions) ? [...entry.actions] : [];
    if (!actions.some((action) => action !== null && typeof action === "object" && action.command === "/retrieve")) {
      actions.push({ label: "recuperar", command: "/retrieve" });
    }
    const buttons = domElement(doc, "span", "target-actions");
    appendActionButtons(buttons, actions, doc, onCommand);
    item.append(buttons);
    list.append(item);
  }
  container.append(list);
}

/**
 * The Investigar tab. It shows the question, the stage and the four possible
 * assessment states, marking the active one. It never receives an expected
 * solution: that note lives in the Pi transcript, not in the learner store.
 */
export function renderInvestigar(view, container, documentRef, onCommand) {
  const doc = documentRef ?? container?.ownerDocument ?? globalThis.document;
  container.replaceChildren();
  const section = domElement(doc, "section", "estudar-investigation");

  if (view === null || typeof view !== "object") {
    section.append(domElement(doc, "p", "area-note", "investigação indisponível."));
    container.append(section);
    return;
  }

  if (view.unlocked !== true) {
    section.append(domElement(doc, "p", "area-note", "a investigação abre quando a tentativa em andamento terminar."));
  }

  const active = view.active ?? null;
  if (active === null) {
    section.append(domElement(doc, "p", "area-note", "nenhuma investigação aberta."));
  } else {
    section.append(domElement(doc, "h3", "estudar-investigation-question", active.question));
    const stage = INVESTIGATION_STAGE_LABELS[active.stage] ?? active.stage;
    section.append(domElement(doc, "p", "estudar-investigation-stage", `etapa: ${stage}`));
    const assessment =
      typeof active.assessment === "string"
        ? (INVESTIGATION_OUTCOME_LABELS[active.assessment] ?? active.assessment)
        : "ainda não avaliada";
    section.append(domElement(doc, "p", "estudar-investigation-assessment", `avaliação: ${assessment}`));
  }

  const stages = Array.isArray(view.stages) ? view.stages : [];
  if (stages.length > 0) {
    section.append(domElement(doc, "h4", undefined, "Fluxo"));
    const flow = domElement(doc, "ol", "estudar-investigation-stages");
    for (const entry of stages) {
      const label = INVESTIGATION_STAGE_LABELS[entry.phase] ?? entry.phase;
      const state = entry.current === true ? " · em andamento" : entry.done === true ? " · feita" : "";
      flow.append(domElement(doc, "li", undefined, `${label}${state}`));
    }
    section.append(flow);
  }

  const outcomes = Array.isArray(view.outcomes) ? view.outcomes : [];
  if (outcomes.length > 0) {
    section.append(domElement(doc, "h4", undefined, "Avaliação possível"));
    const list = domElement(doc, "ul", "estudar-investigation-outcomes");
    const chosen = active === null ? null : active.assessment;
    for (const outcome of outcomes) {
      const label = INVESTIGATION_OUTCOME_LABELS[outcome] ?? outcome;
      list.append(domElement(doc, "li", outcome === chosen ? "current" : undefined, label));
    }
    section.append(list);
  }

  const actions = domElement(doc, "div", "area-actions");
  appendActionButtons(actions, Array.isArray(view.actions) ? view.actions : [], doc, onCommand);
  if (actions.children.length > 0) section.append(actions);

  container.append(section);
}

/**
 * S-203 — the command the contest dialog sends. The justification is required;
 * the checkbox adds `--diagnosis` when the learner disputes the diagnosis too.
 */
export function contestCommand(justification, diagnosis = false) {
  const text = typeof justification === "string" ? justification.trim() : "";
  if (text.length === 0) return "";
  return `/contest ${text}${diagnosis === true ? " --diagnosis" : ""}`;
}

/**
 * S-203 — the justification dialog (S-180's input, drawn by the area): one
 * textarea and the "contestar o diagnóstico" checkbox. Nothing is sent until
 * the learner confirms, and an empty justification never becomes a command.
 */
export function renderContestForm(container, documentRef, onCommand) {
  const doc = documentRef ?? container?.ownerDocument ?? globalThis.document;
  container.replaceChildren();
  const dialog = domElement(doc, "div", "study-contest-dialog ui-dialog");
  dialog.setAttribute("role", "dialog");
  dialog.setAttribute("aria-label", "Contestar a correção");
  dialog.append(
    domElement(
      doc,
      "p",
      "ui-dialog__message",
      "A correção ou o diagnóstico não se aplica? Escreva a justificativa; a decisão fica com o host.",
    ),
  );
  const justification = ui.textarea(doc, {
    className: "textarea study-contest-justification ui-dialog__control",
    ariaLabel: "Justificativa",
    placeholder: "por que a correção não se aplica",
  });
  dialog.append(ui.field(doc, { label: "Justificativa", control: justification }));

  const diagnosis = ui.input(doc, {
    type: "checkbox",
    className: "study-contest-diagnosis ui-dialog__checkbox",
    checked: false,
  });
  const diagnosisLabel = domElement(doc, "label", "study-contest-diagnosis-label");
  diagnosisLabel.append(diagnosis, domElement(doc, "span", undefined, "contestar o diagnóstico"));
  dialog.append(diagnosisLabel);

  const actions = domElement(doc, "div", "ui-dialog__actions");
  actions.append(
    ui.button(doc, {
      label: "Enviar contestação",
      kind: "primary",
      onClick: () => {
        const command = contestCommand(justification.value, diagnosis.checked === true);
        if (command.length === 0) return;
        container.replaceChildren();
        if (typeof onCommand === "function") onCommand(command);
      },
    }),
    ui.button(doc, {
      label: "Cancelar",
      onClick: () => {
        container.replaceChildren();
      },
    }),
  );
  dialog.append(actions);
  container.append(dialog);
  return container;
}

/** The "contestar" button and the host its dialog opens into. */
function appendContestControl(container, documentRef, onCommand) {
  const host = domElement(documentRef, "div", "study-contest");
  const open = markCommand(
    ui.button(documentRef, {
      label: "contestar",
      className: "area-action study-contest-open",
      onClick: () => renderContestForm(host, documentRef, onCommand),
    }),
    "contest",
  );
  container.append(open, host);
  return host;
}

/* — S-248: the "Guardar para lembrar" card at the end of the chapter — */

function retentionPayload(view) {
  const raw =
    view !== null && typeof view === "object"
      ? (view.retention ?? view.retentionCard ?? view.retentionPicks ?? null)
      : null;
  if (Array.isArray(raw)) return { picks: raw, items: Array.isArray(view.chapterItems) ? view.chapterItems : [] };
  if (raw !== null && typeof raw === "object") {
    const picks = Array.isArray(raw.picks) ? raw.picks : Array.isArray(raw.proposed) ? raw.proposed : [];
    const items = Array.isArray(raw.items)
      ? raw.items
      : Array.isArray(raw.chapterItems)
        ? raw.chapterItems
        : Array.isArray(view?.chapterItems)
          ? view.chapterItems
          : [];
    return { picks, items };
  }
  return { picks: [], items: [] };
}

function retentionPageOf(entry) {
  const page = Number(entry?.page ?? entry?.pointerPage ?? Number.NaN);
  return Number.isInteger(page) && page > 0 ? page : null;
}

function retentionReferenceOf(entry) {
  if (typeof entry?.firstWords === "string" && entry.firstWords.trim().length > 0) return entry.firstWords.trim();
  if (typeof entry?.reference === "string" && entry.reference.trim().length > 0) return entry.reference.trim();
  return "Pergunta do capítulo";
}

function retentionPromptVisible(view) {
  if (view === null || typeof view !== "object") return false;
  if (view.sourceVisible !== true) return false;
  return view.phase !== "ClosedAttempt" && view.phase !== "Vary";
}

function retentionInitialPicks(view) {
  const payload = retentionPayload(view);
  return payload.picks
    .filter((entry) => entry !== null && typeof entry === "object" && typeof entry.itemId === "string")
    .map((entry) => ({
      itemId: entry.itemId,
      reason: typeof entry.reason === "string" ? entry.reason : "",
      kind: typeof entry.kind === "string" ? entry.kind : "central",
      page: retentionPageOf(entry),
      line:
        typeof entry.line === "string" ? entry.line : typeof entry.pointerLine === "string" ? entry.pointerLine : "",
      prompt: typeof entry.prompt === "string" ? entry.prompt : null,
      firstWords:
        typeof entry.firstWords === "string"
          ? entry.firstWords
          : typeof entry.reference === "string"
            ? entry.reference
            : null,
      checked: entry.checked !== false,
    }));
}

/**
 * S-248 — the chapter-end card. Each pick shows a checkbox (checked by
 * default), the question as a short reference (the full prompt only when the
 * source is visible again and no attempt is open), the reason and the page.
 * "Escolher outra pergunta do capítulo" lists the chapter's items by their
 * first words. Confirming sends `/retention decide` with the kept item ids.
 */
export function renderRetentionCard(view, container, documentRef, onCommand, options = {}) {
  const doc = documentRef ?? container?.ownerDocument ?? globalThis.document;
  const payload = retentionPayload(view);
  const picks = retentionInitialPicks(view);
  if (picks.length === 0) return false;

  const sourceId =
    typeof view?.retention?.sourceId === "string"
      ? view.retention.sourceId
      : typeof view?.source?.sourceId === "string"
        ? view.source.sourceId
        : typeof payload.sourceId === "string"
          ? payload.sourceId
          : "";
  const chapterOrd = Number(
    view?.retention?.chapterOrd ?? view?.chapter?.ord ?? view?.retention?.chapter ?? Number.NaN,
  );
  const chapter = Number.isInteger(chapterOrd) && chapterOrd > 0 ? chapterOrd : 1;

  const card = domElement(doc, "article", "card study-retention-card");
  card.append(domElement(doc, "h2", "study-retention-title", "Guardar para lembrar"));

  const list = domElement(doc, "ul", "study-retention-picks");
  const model = picks.map((pick) => pick.checked);
  const rows = [];

  const drawRows = () => {
    list.replaceChildren();
    rows.length = 0;
    picks.forEach((pick, index) => {
      const row = domElement(doc, "li", "study-retention-pick");
      const checkbox = ui.input(doc, {
        type: "checkbox",
        className: "study-retention-check",
        checked: model[index] !== false,
        onChange: () => {
          model[index] = checkbox.checked;
        },
      });
      checkbox.checked = model[index] !== false;
      const body = domElement(doc, "div", "study-retention-body");
      const promptVisible = retentionPromptVisible(view);
      const question =
        promptVisible && typeof pick.prompt === "string" && pick.prompt.trim().length > 0
          ? pick.prompt.trim()
          : retentionReferenceOf(pick);
      body.append(domElement(doc, "p", "study-retention-question", question));
      if (pick.reason.length > 0) {
        body.append(domElement(doc, "p", "study-retention-reason", pick.reason));
      }
      if (pick.page !== null) {
        body.append(domElement(doc, "p", "study-retention-page", `pág. ${pick.page}`));
      }
      row.append(checkbox, body);
      list.append(row);
      rows.push(checkbox);
    });
  };
  drawRows();
  card.append(list);

  const picker = domElement(doc, "div", "study-retention-picker");
  picker.hidden = true;
  const itemList = domElement(doc, "div", "study-retention-items");
  const chapterItems = Array.isArray(payload.items) ? payload.items : [];
  const promptVisible = retentionPromptVisible(view);
  for (const item of chapterItems) {
    if (item === null || typeof item !== "object" || typeof item.itemId !== "string") continue;
    let label = typeof item.firstWords === "string" ? item.firstWords.trim() : "";
    if (label.length === 0 && promptVisible && typeof item.prompt === "string") {
      label = item.prompt.trim().split(/\s+/u).slice(0, 6).join(" ");
    }
    if (label.length === 0) label = "Pergunta do capítulo";
    const choose = ui.button(doc, {
      label,
      className: "area-action study-retention-item",
      onClick: () => {
        if (picks.some((pick) => pick.itemId === item.itemId)) return;
        picks.push({
          itemId: item.itemId,
          reason:
            typeof item.reason === "string" && item.reason.length > 0 ? item.reason : "Escolhida no fim do capítulo.",
          kind: typeof item.kind === "string" ? item.kind : "central",
          page: retentionPageOf(item),
          line: "",
          prompt: typeof item.prompt === "string" ? item.prompt : null,
          firstWords: typeof item.firstWords === "string" ? item.firstWords : null,
          checked: true,
        });
        model.push(true);
        drawRows();
        picker.hidden = true;
      },
    });
    itemList.append(choose);
  }
  picker.append(itemList);
  const chooseOther = ui.button(doc, {
    label: "Escolher outra pergunta do capítulo",
    className: "area-action study-retention-choose",
    onClick: () => {
      picker.hidden = !picker.hidden;
    },
  });
  card.append(chooseOther, picker);

  const actions = domElement(doc, "div", "study-retention-actions");
  const confirm = markCommand(
    ui.button(doc, {
      label: "Confirmar",
      kind: "primary",
      className: "area-action primary study-retention-confirm",
      onClick: () => {
        const kept = picks
          .filter((_pick, index) => {
            const control = rows[index];
            return control !== undefined ? control.checked : model[index] !== false;
          })
          .map((pick) => pick.itemId);
        const parts = ["/retention", "decide", sourceId, String(chapter), ...kept].filter(
          (part) => typeof part === "string" && part.length > 0,
        );
        sendAreaCommand(options, onCommand, parts.join(" "));
      },
    }),
    "retention decide",
  );
  actions.append(confirm);
  card.append(actions);
  container.append(card);
  return true;
}

/**
 * S-245 — a finished block's card in the chat. It carries only the block
 * result (or the closing step's chapter result) and one primary action:
 * `Continuar lendo` asks `/study <sourceId>` to bind the next block with the
 * source visible again (S-244).
 */
export function renderBlockDone(view, container, documentRef, onCommand, options = {}) {
  const doc = documentRef ?? container?.ownerDocument ?? globalThis.document;
  container.replaceChildren();
  const block = boundBlockOf(view);
  if (block === null) return false;

  const line = blockLineFor(view, block.index);
  const closing = block.closing === true;
  let title;
  if (closing) {
    const rawOrd = view?.chapter?.ord;
    const ord = Number.isFinite(Number(rawOrd)) && Number(rawOrd) > 0 ? Math.trunc(Number(rawOrd)) : null;
    title = ord === null ? "Capítulo concluído" : `Capítulo ${ord} concluído`;
  } else {
    const correct = Math.max(0, Number(line?.correct ?? 0));
    const questions = Math.max(0, Number(line?.questions ?? 0));
    const noun = questions === 1 ? "certa" : "certas";
    title = `Bloco ${Number(block.index) + 1} concluído · ${correct} de ${questions} ${noun}`;
  }

  if (closing) {
    renderRetentionCard(view, container, doc, onCommand, options);
  }

  const card = domElement(doc, "article", "card study-reading-done");
  card.append(domElement(doc, "p", "study-reading-done-title", title));
  const sourceId = typeof view?.source?.sourceId === "string" ? view.source.sourceId : "";
  const button = markCommand(
    ui.button(doc, {
      label: "Continuar lendo",
      kind: "primary",
      className: "area-action primary study-reading-continue",
      onClick: () => sendAreaCommand(options, onCommand, `/study ${sourceId}`),
    }),
    "study",
  );
  card.append(button);
  container.append(card);
  container.hidden = false;
  return true;
}

/**
 * The current item pinned above the chat while the attempt is closed. Only the
 * prompt and the options reach the DOM; a key is never part of this view.
 *
 * S-184: the pin exists only in `ClosedAttempt` and `Vary`, and each option is a
 * button A–E that sends its letter (the pack verifies multiple choice by letter
 * or text, and the learner answers with one keystroke).
 */
export function renderPinnedItem(view, container, documentRef, onCommand) {
  const doc = documentRef ?? container?.ownerDocument ?? globalThis.document;
  container.replaceChildren();
  const phase = view !== null && typeof view === "object" ? view.phase : null;
  const item = view !== null && typeof view === "object" ? view.item : null;
  const block = boundBlockOf(view);
  if (block !== null && view.sourceVisible !== true && boundBlockDone(view)) {
    renderBlockDone(view, container, doc, onCommand);
    return;
  }
  if ((phase !== "ClosedAttempt" && phase !== "Vary") || item === null || item === undefined) {
    container.hidden = true;
    return;
  }

  container.hidden = false;
  const panel = domElement(doc, "section", "study-pinned");
  panel.append(domElement(doc, "h3", "study-pinned-title", boundBlockHeader(view)));
  panel.append(domElement(doc, "p", "study-pinned-prompt", item.prompt));
  if (view.tutorUnavailable === true) {
    panel.append(domElement(doc, "p", "study-pinned-unavailable", TUTOR_UNAVAILABLE_LINE));
  }

  const options = Array.isArray(item.options) ? item.options : [];
  if (options.length > 0) {
    const list = domElement(doc, "ol", "study-pinned-options");
    options.forEach((option, index) => {
      const letter = String.fromCharCode(65 + index);
      const entry = domElement(doc, "li");
      const node = ui.button(doc, {
        label: `${letter}) ${option}`,
        className: "study-option",
        onClick: () => {
          if (typeof onCommand === "function") onCommand(letter);
        },
      });
      entry.append(node);
      list.append(entry);
    });
    panel.append(list);
  }
  appendContestControl(panel, doc, onCommand);
  container.append(panel);
}

/* — S-186: the diagnostic training pinned above the chat — */

/** The four diagnoses in the learner's own words (S-186). */
export const DIAGNOSIS_LABELS = {
  sem_modelo: "não sabia o conceito",
  sem_acesso: "não lembrei na hora",
  sem_execucao: "sabia, errei a execução",
  sem_selecao: "não reconheci o que a questão pedia",
};

const DIAGNOSIS_ORDER = ["sem_modelo", "sem_acesso", "sem_execucao", "sem_selecao"];

/**
 * One button per diagnosis. The proposed one confirms (`/exam confirm`); the
 * other three contest it with their enum value, while the learner reads only the
 * plain words.
 */
export function diagnosisButtons(proposed) {
  return DIAGNOSIS_ORDER.map((diagnosis) => ({
    diagnosis,
    label: DIAGNOSIS_LABELS[diagnosis],
    command: diagnosis === proposed ? "/exam confirm" : `/exam contest ${diagnosis}`,
  }));
}

/**
 * S-194 — the learner-facing skill label. The server sends the edital's own
 * label (S-192); a bare id is only prettified so an underscore never reaches
 * the screen.
 */
export function skillIdLabel(skill, label) {
  if (typeof label === "string" && label.trim().length > 0) return label.trim();
  const words = String(skill ?? "")
    .replaceAll("_", " ")
    .replaceAll("-", " ")
    .trim();
  if (words.length === 0) return "";
  return words.charAt(0).toUpperCase() + words.slice(1);
}

/**
 * S-194 — a legacy ENADE question may carry a concrete poem extracted as a run
 * of single letters. Runs of at least twelve one-letter tokens are display
 * noise; the marker that names the original page is kept.
 */
export function diagnosticStatement(text) {
  if (typeof text !== "string") return "";
  const tokens = text.split(/\s+/).filter((token) => token.length > 0);
  const dropped = new Set();
  for (let index = 0; index < tokens.length; index++) {
    if ([...tokens[index]].length !== 1) continue;
    let end = index;
    while (end < tokens.length && [...tokens[end]].length === 1) end++;
    if (end - index >= 12) {
      for (let position = index; position < end; position++) dropped.add(position);
    }
    index = end - 1;
  }
  if (dropped.size === 0) return text;
  return tokens
    .filter((_, index) => !dropped.has(index))
    .join(" ")
    .trim();
}

/** The page of the legacy extraction marker, or null when there is none. */
export function diagnosticPage(statement) {
  const match = /ver prova original,\s*p\.\s*(\d+)/i.exec(typeof statement === "string" ? statement : "");
  return match === null ? null : Number(match[1]);
}

/**
 * The diagnostic training pinned like an S-184 item: the current question and
 * its options, the four diagnosis buttons, the remediation and the retest. The
 * view carries no key and no correctness signal, only what `exam.current` says.
 */
export function renderDiagnosticPinned(view, container, documentRef, onCommand, handlers = {}) {
  const doc = documentRef ?? container?.ownerDocument ?? globalThis.document;
  container.replaceChildren();
  const mode = view !== null && typeof view === "object" ? view.mode : null;
  const step = view !== null && typeof view === "object" ? view.step : null;
  if (mode !== "diagnostic" || step === null || typeof view?.examId !== "string") {
    container.hidden = true;
    return;
  }

  container.hidden = false;
  const panel = domElement(doc, "section", "study-pinned diagnostic-pinned");
  panel.append(domElement(doc, "h3", "study-pinned-title", "Treino diagnóstico"));
  const index = Number.isSafeInteger(view.index) ? view.index : 1;
  const total = Number.isSafeInteger(view.total) ? view.total : index;
  panel.append(domElement(doc, "p", "study-pinned-progress", `questão ${index}/${total} · sem cronômetro`));

  if (step === "ask" || step === "retest") {
    const statement = diagnosticStatement(typeof view.statement === "string" ? view.statement.trim() : "");
    const options = Array.isArray(view.options) ? view.options : [];
    if (step === "retest" && statement.length === 0) {
      // S-190 — the bank has no other question of the gap's skill: say so and
      // offer the way on instead of a card with nothing to do.
      panel.append(domElement(doc, "p", "diagnostic-step", "Sem outra questão desta habilidade."));
      panel.append(
        markCommand(
          ui.button(doc, {
            label: "Próxima questão",
            kind: "primary",
            className: "area-action primary diagnostic-next",
            onClick: () => {
              if (typeof onCommand === "function") onCommand("/exam next");
            },
          }),
          "exam next",
        ),
      );
    } else {
      if (step === "retest") panel.append(domElement(doc, "p", "diagnostic-step", "Reteste"));
      // S-196 — a visual question is the crop of its region in the source PDF.
      // The extracted text stays searchable in a collapsed block; the options
      // remain ordinary buttons and the answer path does not change.
      const figureIds = (Array.isArray(view.figureIds) ? view.figureIds : []).filter(
        (assetId) => typeof assetId === "string" && assetId.length > 0,
      );
      const explicitCrops = (Array.isArray(view.cropAssetIds) ? view.cropAssetIds : []).filter(
        (assetId) => typeof assetId === "string" && assetId.length > 0,
      );
      const cropAssetIds =
        explicitCrops.length > 0 ? explicitCrops : figureIds.filter((assetId) => /-crop\d+$/.test(assetId));
      const otherFigureIds = figureIds.filter((assetId) => !cropAssetIds.includes(assetId));
      const visual = cropAssetIds.length > 0 && view.visual !== false;
      if (visual) {
        const crops = domElement(doc, "div", "study-pinned-figures study-pinned-crop");
        for (const assetId of cropAssetIds) {
          const image = doc.createElement("img");
          image.className = "study-pinned-crop-image";
          image.alt = "enunciado da questão";
          image.src =
            typeof handlers.figureUrl === "function"
              ? handlers.figureUrl(assetId)
              : `/api/figure/${encodeURIComponent(assetId)}`;
          crops.append(image);
        }
        panel.append(crops);
        const extracted =
          typeof view.extractedText === "string" && view.extractedText.length > 0 ? view.extractedText : statement;
        const details = domElement(doc, "details", "study-pinned-extracted");
        details.append(domElement(doc, "summary", undefined, "texto extraído"));
        details.append(domElement(doc, "p", undefined, extracted));
        panel.append(details);
      } else {
        panel.append(domElement(doc, "p", "study-pinned-prompt", statement));
        if (cropAssetIds.length > 0) {
          // S-196 — the text stays the statement; the crop of the source page is
          // one click away.
          const original = domElement(doc, "details", "study-pinned-original");
          original.append(domElement(doc, "summary", undefined, "ver como na prova"));
          const crops = domElement(doc, "div", "study-pinned-crop");
          for (const assetId of cropAssetIds) {
            const image = doc.createElement("img");
            image.className = "study-pinned-crop-image";
            image.alt = "enunciado como na prova";
            image.src =
              typeof handlers.figureUrl === "function"
                ? handlers.figureUrl(assetId)
                : `/api/figure/${encodeURIComponent(assetId)}`;
            crops.append(image);
          }
          original.append(crops);
          panel.append(original);
        }
        // S-194 — a figure the bank holds is part of the item; without one, the
        // legacy marker may still name the page of the source PDF.
        if (otherFigureIds.length > 0) {
          const figures = domElement(doc, "div", "study-pinned-figures");
          for (const assetId of otherFigureIds) {
            if (typeof assetId !== "string" || assetId.length === 0) continue;
            const image = doc.createElement("img");
            image.className = "study-pinned-figure";
            image.alt = "figura da questão";
            image.src =
              typeof handlers.figureUrl === "function"
                ? handlers.figureUrl(assetId)
                : `/api/figure/${encodeURIComponent(assetId)}`;
            figures.append(image);
          }
          if (figures.children.length > 0) panel.append(figures);
        } else {
          // "the bank's source PDF is known": the server names the source, so the
          // existing page-render route can render the marker's page.
          const sourceId = typeof view.sourceId === "string" && view.sourceId.length > 0 ? view.sourceId : null;
          const page =
            Number.isSafeInteger(view.page) && view.page > 0
              ? view.page
              : sourceId === null
                ? null
                : diagnosticPage(statement);
          if (sourceId !== null && page !== null && Number.isSafeInteger(page) && page > 0) {
            panel.append(
              ui.button(doc, {
                label: `ver a página ${page} da prova`,
                className: "area-action study-pinned-page",
                onClick: () => {
                  const url = typeof handlers.pageUrl === "function" ? handlers.pageUrl(sourceId, page) : null;
                  if (typeof url === "string" && url.length > 0) window.open(url, "_blank", "noopener");
                },
              }),
            );
          }
        }
      }
      if (options.length > 0) {
        const list = domElement(doc, "ol", "study-pinned-options");
        options.forEach((option, position) => {
          const letter = String.fromCharCode(65 + position);
          const entry = domElement(doc, "li");
          entry.append(
            ui.button(doc, {
              label: `${letter}) ${option}`,
              className: "study-option",
              onClick: () => {
                if (typeof onCommand === "function") onCommand(letter);
              },
            }),
          );
          list.append(entry);
        });
        panel.append(list);
      }
    }
  } else if (step === "diagnose") {
    const proposed = typeof view.diagnosis === "string" ? view.diagnosis : "sem_execucao";
    panel.append(
      domElement(doc, "p", "diagnostic-proposal", `diagnóstico proposto: ${DIAGNOSIS_LABELS[proposed] ?? proposed}`),
    );
    const list = domElement(doc, "div", "diagnosis-choices");
    for (const choice of diagnosisButtons(proposed)) {
      list.append(
        markCommand(
          ui.button(doc, {
            label: choice.label,
            kind: choice.diagnosis === proposed ? "primary" : "secondary",
            className: `area-action diagnosis-choice${choice.diagnosis === proposed ? " primary" : ""}`,
            onClick: () => {
              if (typeof onCommand === "function") onCommand(choice.command);
            },
          }),
          commandFamily(choice.command),
        ),
      );
    }
    panel.append(list);
  } else if (step === "remediate") {
    panel.append(domElement(doc, "p", "diagnostic-step", "Remediação"));
    const skill = typeof view.skill === "string" && view.skill.length > 0 ? view.skill : null;
    // S-194 — the skill id becomes the edital's own label, never an engine token.
    const skillText = skillIdLabel(skill, view.skillLabel);
    if (skillText.length > 0) {
      panel.append(domElement(doc, "p", "diagnostic-skill", `habilidade: ${skillText}`));
    }
    // S-190 — the remediation and the retest are both on the card, so the step
    // never dead-ends on a single action.
    const actions = domElement(doc, "div", "diagnostic-actions");
    actions.append(
      markCommand(
        ui.button(doc, {
          label: "Abrir remediação",
          kind: "primary",
          className: "area-action primary diagnostic-remediate",
          onClick: () => {
            if (typeof onCommand === "function") onCommand(skill === null ? "/remediate" : `/remediate ${skill}`);
          },
        }),
        "remediate",
      ),
    );
    actions.append(
      markCommand(
        ui.button(doc, {
          label: "Ir para o reteste",
          className: "area-action diagnostic-retest",
          onClick: () => {
            if (typeof onCommand === "function") onCommand("/exam next");
          },
        }),
        "exam next",
      ),
    );
    panel.append(actions);
  }

  container.append(panel);
}

/* — S-145: end of activity — */

/** S-241 — learner-facing names for the core slot kinds. */
export const SLOT_LABELS = {
  closed_production: "responder sem o livro",
  new_item_execution: "aplicar em um caso novo",
  later_retrieval: "lembrar em outro dia",
};

/**
 * `qua 02/12, 19:00`, the review line of the design. An invalid ISO date is
 * shown as it came, because the screen must not invent a date.
 */
export function formatReview(iso) {
  const at = new Date(iso);
  if (!Number.isFinite(at.getTime())) return iso;
  const weekday = new Intl.DateTimeFormat("pt-BR", { weekday: "short" }).format(at).replace(/\.$/u, "");
  const date = new Intl.DateTimeFormat("pt-BR", { day: "2-digit", month: "2-digit" }).format(at);
  const time = new Intl.DateTimeFormat("pt-BR", { hour: "2-digit", minute: "2-digit", hour12: false }).format(at);
  return `${weekday} ${date}, ${time}`;
}

/** The score in words, with the singular spelled out. */
export function scoreLine(view) {
  const correct = Number(view?.correctClosed ?? 0);
  const total = Number(view?.attemptsClosed ?? 0);
  const noun = total === 1 ? "certa" : "certas";
  return `${correct} de ${total} ${noun} com a fonte fechada`;
}

/**
 * The end-of-activity screen. It draws only the summary it receives: no item
 * key, no source text and no invented exercise. The four actions send their
 * existing commands through `onCommand`; the screen closes the session instead
 * of offering extra practice.
 */
export function renderFim(view, container, documentRef, onCommand) {
  const doc = documentRef ?? container?.ownerDocument ?? globalThis.document;
  container.replaceChildren();
  // S-245 — a StudyCurrentView whose bound block is done paints the "Continuar
  // lendo" card instead of the end-of-activity summary.
  if (
    view !== null &&
    typeof view === "object" &&
    view.visible === undefined &&
    Array.isArray(view.blocks) &&
    boundBlockOf(view) !== null &&
    boundBlockDone(view)
  ) {
    renderBlockDone(view, container, doc, onCommand);
    return;
  }
  if (view === null || typeof view !== "object" || view.visible !== true) {
    container.append(domElement(doc, "p", "area-note", "a atividade ainda não terminou."));
    return;
  }

  const section = domElement(doc, "section", "estudar-fim");
  section.setAttribute("aria-label", "Atividade concluída");

  const heading = domElement(doc, "div", "estudar-fim-heading");
  const chapter = view.chapter ?? null;
  const where =
    chapter === null
      ? ""
      : `Capítulo ${chapter.ord}${typeof chapter.title === "string" ? ` · ${chapter.title}` : ""} · `;
  const category = typeof view.category === "string" ? view.category : "concluído";
  heading.append(domElement(doc, "span", "estudar-fim-chapter", `${where}${category} · concluído`));
  section.append(heading);
  section.append(domElement(doc, "h1", "estudar-fim-score", scoreLine(view)));

  const list = domElement(doc, "ul", "estudar-fim-lines");
  const slots = Array.isArray(view.slotsFilledNow) ? view.slotsFilledNow : [];
  const gained =
    slots.length === 0 ? "nenhuma nova" : slots.map((slot) => SLOT_LABELS[slot] ?? "outra etapa").join(" · ");
  list.append(domElement(doc, "li", "estudar-fim-line", `Evidência ganha · ${gained}`));
  const review = typeof view.nextReview === "string" ? formatReview(view.nextReview) : "não marcada";
  list.append(domElement(doc, "li", "estudar-fim-line", `Revisão marcada · ${review}`));

  const errors = Array.isArray(view.errors) ? view.errors : [];
  if (errors.length > 0) {
    const question = Number.isSafeInteger(view.reviewQuestion) ? view.reviewQuestion : 1;
    const pages = errors
      .map((error) => (error !== null && Number.isSafeInteger(error?.page) ? `p. ${error.page}` : "sem página"))
      .join("; ");
    const label = errors.length === 1 ? "Erro para rever" : "Erros para rever";
    list.append(domElement(doc, "li", "estudar-fim-line", `${label} · pergunta ${question} · ${pages}`));
  }
  section.append(list);

  const actions = domElement(doc, "div", "estudar-fim-actions");
  const entries = Array.isArray(view.actions) ? view.actions : [];
  for (const action of entries) {
    if (action === null || typeof action !== "object" || typeof action.command !== "string") continue;
    const primary = typeof action.label === "string" && action.label.startsWith("Próxima");
    const node = markCommand(
      ui.button(doc, {
        label: action.label,
        kind: primary ? "primary" : "secondary",
        className: `area-action${primary ? " primary" : ""}`,
        onClick: () => {
          if (typeof onCommand === "function") onCommand(action.command);
        },
      }),
      commandFamily(action.command),
    );
    actions.append(node);
  }
  section.append(actions);
  appendContestControl(section, doc, onCommand);
  section.append(
    domElement(
      doc,
      "p",
      "estudar-fim-note",
      "O objetivo da sessão foi cumprido: nada de exercício extra só para encher o tempo.",
    ),
  );

  container.append(section);
}

/* — S-157: optional video card — */

/** `6 min`, `45 s`; an invalid duration renders no duration at all. */
export function formatVideoDuration(seconds) {
  const total = Number(seconds);
  if (!Number.isFinite(total) || total <= 0) return "";
  if (total < 60) return `${Math.round(total)} s`;
  return `${Math.round(total / 60)} min`;
}

/**
 * The suggestion card drawn in `Main.dc.html`: thumbnail, title, duration,
 * "Assistir" and "Agora não". It is optional and only drawn when the view says
 * it is visible. "Assistir" swaps the card for the official embed, already
 * limited to the segment; "Agora não" empties the card on the spot and asks the
 * page to record the dismissal. Neither path reaches the network by itself.
 */
export function renderVideoCard(view, container, documentRef, handlers) {
  const doc = documentRef ?? container?.ownerDocument ?? globalThis.document;
  container.replaceChildren();

  const suggestion = view !== null && typeof view === "object" && view.visible === true ? view.suggestion : null;
  if (suggestion === null || suggestion === undefined || typeof suggestion.embedUrl !== "string") {
    container.hidden = true;
    return;
  }

  container.hidden = false;
  const card = domElement(doc, "aside", "video-card");
  card.setAttribute("aria-label", "Sugestão de vídeo");

  const thumb = domElement(doc, "div", "video-card-thumb", "▶");
  thumb.setAttribute("aria-hidden", "true");

  const text = domElement(doc, "div", "video-card-text");
  text.append(domElement(doc, "strong", "video-card-title", suggestion.title));
  const duration = formatVideoDuration(suggestion.durationSec);
  const note = `${duration === "" ? "vídeo" : `vídeo de ${duration}`} · opcional · só aparece depois da tentativa · conta como exposição, não como domínio`;
  text.append(domElement(doc, "span", "video-card-note", note));

  const watch = ui.button(doc, {
    label: "Assistir",
    kind: "primary",
    className: "area-action primary",
    onClick: () => {
      openVideoEmbed(container, suggestion, doc);
      if (handlers !== null && handlers !== undefined && typeof handlers.onWatch === "function") {
        handlers.onWatch(suggestion.suggestionId, suggestion.embedUrl);
      }
    },
  });

  const dismiss = ui.button(doc, {
    label: "Agora não",
    className: "video-card-dismiss",
    onClick: () => {
      container.hidden = true;
      container.replaceChildren();
      if (handlers !== null && handlers !== undefined && typeof handlers.onDismiss === "function") {
        handlers.onDismiss(suggestion.suggestionId);
      }
    },
  });

  card.append(thumb, text, watch, dismiss);
  container.append(card);
}

/** The official embed, limited to the segment; no download and no extra request. */
function openVideoEmbed(container, suggestion, documentRef) {
  const frame = documentRef.createElement("iframe");
  frame.className = "video-card-player";
  frame.src = suggestion.embedUrl;
  frame.title = suggestion.title;
  frame.setAttribute("allow", "accelerometer; encrypted-media; picture-in-picture");
  frame.setAttribute("allowfullscreen", "");
  frame.setAttribute("loading", "lazy");
  container.hidden = false;
  container.replaceChildren(frame);
}

/**
 * The source column: the chapter's page images while `study.current` says the
 * source is visible, "Livro fechado" and no image otherwise. Visibility is
 * already enforced by the source route; this only honors the view.
 *
 * S-249 — the first three pages load eagerly and the rest lazily, so opening a
 * chapter does not request every page of a long chapter at once. A page that
 * fails (403 when the source closed mid-load, or 404) is removed instead of
 * leaving a broken image, and the note names the page.
 */
export function renderSourceColumn(view, container, documentRef, options) {
  const doc = documentRef ?? container?.ownerDocument ?? globalThis.document;
  const opts = options !== null && options !== undefined ? options : {};
  const pageUrl = typeof opts.pageUrl === "function" ? opts.pageUrl : sourcePageUrl;
  const closedNote =
    typeof opts.closedNote === "string" && opts.closedNote.length > 0
      ? opts.closedNote
      : "Livro fechado · fonte fechada";
  container.replaceChildren();

  const bound = boundBlockOf(view);
  if (view === null || typeof view !== "object" || view.sourceVisible !== true) {
    resetReadingView();
    const host = domElement(doc, "div", "study-source-pages");
    host.hidden = true;
    container.append(host);
    // S-245 — after a block's questions end, the main column offers the way
    // back to reading even while the source itself is closed. During a closed
    // attempt the pinned card below is the single card.
    if (bound !== null && boundBlockDone(view) && view.phase !== "ClosedAttempt" && view.phase !== "Vary") {
      renderBlockDone(view, container, doc, opts.onCommand, opts);
      return;
    }
    container.append(domElement(doc, "p", "study-source-note", closedNote));
    return;
  }

  const pages = sourcePages(view);
  if (pages.length === 0) {
    resetReadingView();
    const host = domElement(doc, "div", "study-source-pages");
    host.hidden = true;
    container.append(host, domElement(doc, "p", "study-source-note", closedNote));
    return;
  }

  const chapterRange = fullChapterRange(view);
  const current = bound === null ? currentBlockLine(view) : null;
  if (bound === null && current === null) {
    resetReadingView();
    const host = domElement(doc, "div", "study-source-pages");
    host.hidden = false;
    const sourceId = view.source.sourceId;
    const title = view.source.title ?? sourceId;
    const baseNote = `${title} · pp. ${view.chapter.startPage}–${view.chapter.endPage}`;
    const note = renderReadingPages(host, view, doc, pages, baseNote, pageUrl);
    container.append(host, note);
    return;
  }

  if (bound === null && current !== null) {
    resetReadingView();
    const range = blockRangeOf(current) ?? chapterRange;
    const blockPages = range === null ? pages : pagesInRange(range);
    const host = domElement(doc, "div", "study-source-pages");
    host.hidden = false;
    const sourceId = view.source.sourceId;
    const title = view.source.title ?? sourceId;
    const baseNote = range === null ? title : `${title} · pp. ${range.start}–${range.end}`;
    container.append(renderUnboundReadingCard(view, current, doc, opts));
    const note = renderReadingPages(host, view, doc, blockPages, baseNote, pageUrl);
    container.append(host, note);
    return;
  }

  const block = bound;
  const key = readingKey(view);
  if (readingViewState.key !== key) readingViewState = { key, wide: false, offset: 0 };
  const wide = readingViewState.wide === true;
  const blockRange = blockRangeOf(block) ?? chapterRange;
  const activeRange = wide && chapterRange !== null ? chapterRange : blockRange;
  const activePages = activeRange === null ? pages : pagesInRange(activeRange);
  const maxOffset = Math.max(0, activePages.length - 1);
  if (readingViewState.offset > maxOffset) readingViewState.offset = 0;
  const offset = Math.max(0, Math.min(readingViewState.offset, maxOffset));
  if (offset !== readingViewState.offset) readingViewState.offset = offset;
  const visiblePages = activePages.slice(offset, offset + 2);

  container.append(renderReadingCard(view, doc, opts));

  const host = domElement(doc, "div", "study-source-pages");
  host.hidden = false;
  const sourceId = view.source.sourceId;
  const title = view.source.title ?? sourceId;
  const baseNote = `${title} · pp. ${activeRange.start}–${activeRange.end}`;
  const note = renderReadingPages(host, view, doc, visiblePages, baseNote, pageUrl);
  container.append(host);

  const controls = domElement(doc, "div", "study-pages-controls");
  controls.append(domElement(doc, "span", "study-pages-range", pagesRangeText(visiblePages, activeRange)));
  const previous = markCommand(
    ui.button(doc, {
      label: "Páginas anteriores",
      kind: "secondary",
      className: "area-action study-pages-prev",
      onClick: () => {
        if (readingViewState.offset <= 0) return;
        readingViewState.offset = Math.max(0, readingViewState.offset - 2);
        renderSourceColumn(view, container, doc, opts);
      },
    }),
    "study",
  );
  if (offset <= 0) previous.disabled = true;
  const next = markCommand(
    ui.button(doc, {
      label: "Próximas páginas",
      kind: "secondary",
      className: "area-action study-pages-next",
      onClick: () => {
        if (readingViewState.offset + 2 >= activePages.length) return;
        readingViewState.offset += 2;
        renderSourceColumn(view, container, doc, opts);
      },
    }),
    "study",
  );
  if (offset + 2 >= activePages.length) next.disabled = true;
  const toggle = markCommand(
    ui.button(doc, {
      label: wide ? "Ver só este bloco" : "Ver o capítulo inteiro",
      kind: "quiet",
      className: "study-pages-toggle",
      onClick: () => {
        readingViewState.wide = !wide;
        readingViewState.offset = 0;
        renderSourceColumn(view, container, doc, opts);
      },
    }),
    "study",
  );
  controls.append(previous, next, toggle);
  container.append(controls, note);
}

/* — S-187: the composer's "+" menu — */

/**
 * S-187 — "Digitalizar" leaves the composer for a "+" menu beside the input.
 * The scan entry exists only while the server offers the scanner; the menu is
 * closed by default and the caller receives `setScanEnabled` to follow the
 * `/api/scan` answer.
 */
export function renderComposerExtras(documentRef, handlers = {}) {
  const doc = documentRef ?? globalThis.document;
  const wrap = domElement(doc, "div", "composer-extras");
  const plus = ui.button(doc, {
    label: "+",
    kind: "quiet",
    className: "composer-plus",
    onClick: () => {
      menu.hidden = !menu.hidden;
      plus.setAttribute("aria-expanded", String(menu.hidden === false));
    },
  });
  plus.setAttribute("aria-label", "mais opções");
  plus.setAttribute("aria-haspopup", "menu");
  plus.setAttribute("aria-expanded", "false");

  const menu = domElement(doc, "div", "composer-plus-menu");
  menu.hidden = true;
  menu.setAttribute("role", "menu");
  const scan = ui.button(doc, {
    label: "Anexar foto ou scan",
    kind: "quiet",
    className: "composer-scan",
    onClick: () => {
      menu.hidden = true;
      plus.setAttribute("aria-expanded", "false");
      if (typeof handlers.onScan === "function") handlers.onScan();
    },
  });
  scan.setAttribute("role", "menuitem");
  scan.hidden = true;
  menu.append(scan);
  wrap.append(plus, menu);

  wrap.element = wrap;
  wrap.plus = plus;
  wrap.menu = menu;
  wrap.scan = scan;
  wrap.setScanEnabled = (enabled) => {
    scan.hidden = enabled !== true;
    if (enabled !== true) menu.hidden = true;
  };
  return wrap;
}

function appendActionButtons(container, actions, documentRef, onCommand) {
  for (const action of actions) {
    if (action === null || typeof action !== "object" || typeof action.command !== "string") continue;
    const node = markCommand(
      ui.button(documentRef, {
        label: action.label,
        className: "area-action",
        onClick: () => {
          if (typeof onCommand === "function") onCommand(action.command);
        },
      }),
      commandFamily(action.command),
    );
    container.append(node);
  }
}
