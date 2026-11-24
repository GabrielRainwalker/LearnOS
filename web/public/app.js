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
 * @typedef {{
 *   messages: ViewMessage[],
 *   widget: string[],
 *   status: string | null,
 *   toasts: Toast[],
 *   nextToastId: number,
 *   piExited: boolean,
 * }} ViewState
 * @typedef {{ type: "paragraph", text: string }
 *   | { type: "code", text: string }
 *   | { type: "list", ordered: boolean, items: string[] }} MarkdownBlock
 */

/** A fresh, empty view model. */
export function initialState() {
  return {
    messages: [],
    widget: [],
    status: null,
    toasts: [],
    nextToastId: 1,
    piExited: false,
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
    case "pi_exit":
      return { ...state, piExited: true };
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

  const setConnection = (text) => {
    connection.textContent = text;
  };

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
}

if (typeof window !== "undefined" && typeof document !== "undefined") {
  if (document.readyState === "loading") {
    document.addEventListener("DOMContentLoaded", boot, { once: true });
  } else {
    boot();
  }
}
