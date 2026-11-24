/**
 * Learning_OS web page (S-111): view-model reducer, minimal markdown and the
 * browser wiring. It is a plain ES module with no build step and no framework.
 *
 * The page renders what Pi emits. It never computes pedagogical state: widget
 * lines and status come from the extension's `setWidget`/`setStatus` calls, and
 * message text is inserted with `textContent`, never as HTML.
 */

const MAX_TOASTS = 5;

/**
 * @typedef {{ role: string, text: string, streaming: boolean }} ViewMessage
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

function startMessage(state, message) {
  const role = roleOf(message);
  const text = messageText(message);
  return {
    ...state,
    messages: [...state.messages, { role, text, streaming: role === "tutor" }],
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
    messages.push({ role: "tutor", text: next, streaming: true });
  }
  return { ...state, messages };
}

function endMessage(state, message) {
  const role = roleOf(message);
  const text = messageText(message);
  const messages = [...state.messages];
  const last = messages[messages.length - 1];

  if (last !== undefined && last.role === role) {
    messages[messages.length - 1] = {
      ...last,
      text: text.length > 0 ? text : last.text,
      streaming: false,
    };
    return { ...state, messages };
  }
  if (text.length === 0) return state;
  messages.push({ role, text, streaming: false });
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
    const toast = { id: state.nextToastId, message: event.message, type };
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
  if (!Array.isArray(elements)) return state;
  const accepted = elements.filter(isSourceElement);
  return accepted.length === 0 ? state : { ...state, sourceElements: [...state.sourceElements, ...accepted] };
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

function roleLabel(role) {
  if (role === "learner") return "você";
  if (role === "tutor") return "tutor";
  return role;
}

/** The browser wiring: SSE in, DOM out. Never runs outside a document. */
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

  // S-113: index.html is fixed, so the viewer owns a section it creates itself.
  let viewer = document.getElementById("source-viewer");
  if (viewer === null) {
    viewer = document.createElement("section");
    viewer.id = "source-viewer";
    viewer.className = "viewer";
    viewer.setAttribute("aria-label", "fonte");
    document.querySelector("main")?.append(viewer);
  }

  const setConnection = (text) => {
    connection.textContent = text;
  };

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

  const messageElement = (message) => {
    const element = document.createElement("article");
    element.className = `message ${message.role}`;
    const who = document.createElement("div");
    who.className = "who";
    who.textContent = roleLabel(message.role);
    const body = document.createElement("div");
    body.className = "body";
    element.append(who, body);
    return { element, body };
  };

  const renderConversation = () => {
    if (state.messages.length < renderedMessages) {
      conversation.replaceChildren();
      renderedMessages = 0;
      lastElement = null;
      lastBody = null;
    }
    for (let index = renderedMessages; index < state.messages.length; index += 1) {
      const rendered = messageElement(state.messages[index]);
      conversation.append(rendered.element);
      lastElement = rendered.element;
      lastBody = rendered.body;
    }
    renderedMessages = state.messages.length;

    const last = state.messages[state.messages.length - 1];
    if (last !== undefined && lastBody !== null && lastElement !== null) {
      lastBody.replaceChildren();
      renderMarkdown(lastBody, last.text, document);
      lastElement.classList.toggle("streaming", last.streaming);
    }
    conversation.scrollTop = conversation.scrollHeight;
  };

  const renderWidget = () => {
    widget.replaceChildren();
    for (const line of visibleWidgetLines(state)) {
      const row = document.createElement("div");
      row.className = "widget-line";
      row.textContent = line;
      widget.append(row);
    }
  };

  const renderToasts = () => {
    toasts.replaceChildren();
    for (const toast of state.toasts) {
      const item = document.createElement("div");
      item.className = `toast ${toast.type}`;
      const text = document.createElement("span");
      text.textContent = toast.message;
      const close = document.createElement("button");
      close.type = "button";
      close.className = "toast-close";
      close.setAttribute("aria-label", "fechar");
      close.textContent = "×";
      close.addEventListener("click", () => {
        state = dismissToast(state, toast.id);
        renderToasts();
      });
      item.append(text, close);
      toasts.append(item);
    }
  };

  const render = () => {
    renderConversation();
    renderWidget();
    renderToasts();
    renderSources();
  };

  const notifyLocally = (message, type) => {
    state = reduce(state, {
      type: "extension_ui_request",
      method: "notify",
      message,
      notifyType: type,
    });
    renderToasts();
  };

  const send = async (text) => {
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
      }
    } catch (error) {
      notifyLocally(`falha ao enviar: ${String(error)}`, "error");
    }
  };

  // S-115: scanning is optional. The server answers 404 while LEARNING_OS_NAPS2
  // is unset, and the button stays hidden. A click is the only action that runs
  // the scanner; the server still gates it on the harness awaiting a production.
  const scanButton = document.createElement("button");
  scanButton.type = "button";
  scanButton.className = "scan";
  scanButton.textContent = "Digitalizar";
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

  scanButton.addEventListener("click", () => {
    void scan();
  });

  const loadScanner = async () => {
    try {
      const response = await fetch("/api/scan", { headers: { "X-Learning-OS-Token": token } });
      scanButton.hidden = !response.ok;
    } catch {
      scanButton.hidden = true;
    }
  };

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
  });
  stream.addEventListener("pi", (message) => {
    let record;
    try {
      record = JSON.parse(message.data);
    } catch {
      return;
    }
    state = reduce(state, record);
    render();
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
  });
  stream.addEventListener("pi_exit", () => {
    stream.close();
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
  void loadWidget();
  void loadScanner();
}

if (typeof window !== "undefined" && typeof document !== "undefined") {
  if (document.readyState === "loading") {
    document.addEventListener("DOMContentLoaded", boot, { once: true });
  } else {
    boot();
  }
}
