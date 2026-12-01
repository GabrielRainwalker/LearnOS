/**
 * S-142 — the Estudar area: the chat side of the page.
 *
 * The pure view-model reducer for Pi records, the minimal markdown renderer and
 * the message bubbles. Everything here is DOM-free except the render helpers,
 * which take the document explicitly; `app.js` owns the SSE wiring.
 */

const MAX_TOASTS = 5;

/**
 * @typedef {{ message: string, hint: string | null }} ProviderError
 * @typedef {{ role: string, text: string, streaming: boolean, error: ProviderError | null }} ViewMessage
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
    messages: [...state.messages, { role, text, streaming: role === "tutor" && error === null, error }],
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
    };
    return { ...state, messages };
  }
  if (text.length === 0 && error === null) return state;
  messages.push({ role, text, streaming: false, error });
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

/** The same, against an injected document, so the DOM-level tests need no browser. */
function domElement(documentRef, tag, className, text) {
  const node = documentRef.createElement(tag);
  if (className) node.className = className;
  if (text !== undefined) node.textContent = text;
  return node;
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
