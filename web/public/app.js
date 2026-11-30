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
 * The side menu (S-112). Each id is also the `/api/view/<area>` suffix, except
 * `config` (S-132): it is loaded client-side from the `/api/config/*` routes,
 * because it edits Pi's configuration and the learner settings, not a view.
 */
export const AREAS = [
  { id: "disciplines", label: "Disciplinas e percursos" },
  { id: "library", label: "Biblioteca" },
  { id: "provas", label: "Provas e concursos" },
  { id: "progress", label: "Progresso" },
  { id: "reviews", label: "Revisões" },
  { id: "config", label: "Configuração" },
];

/**
 * S-133 — the four sub-tabs of "Provas e concursos". Each id is also the
 * `/api/view/provas.<id>` suffix; `banco` and `simulado` open one row.
 */
export const PROVAS_TABS = [
  { id: "perfis", label: "Perfis", view: "provas.perfis" },
  { id: "bancos", label: "Bancos", view: "provas.bancos" },
  { id: "simulados", label: "Simulados", view: "provas.simulados" },
  { id: "desempenho", label: "Desempenho", view: "provas.desempenho" },
];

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

function element(tag, className, text) {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text !== undefined) node.textContent = text;
  return node;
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

function actionButton(action, onCommand) {
  const button = element("button", "area-action", action.label);
  button.type = "button";
  button.addEventListener("click", () => onCommand(action.command));
  return button;
}

function appendActions(container, actions, onCommand) {
  for (const action of actions ?? []) {
    if (action !== null && typeof action === "object" && typeof action.command === "string") {
      container.append(actionButton(action, onCommand));
    }
  }
}

function appendList(title, lines) {
  const section = element("section", "area-group");
  section.append(element("h3", undefined, title));
  if (lines.length === 0) {
    section.append(element("p", "area-note", "nada registrado."));
    return section;
  }
  const list = element("ul", "area-list");
  for (const line of lines) {
    list.append(element("li", undefined, line));
  }
  section.append(list);
  return section;
}

const SVG_NS = "http://www.w3.org/2000/svg";
const MAP_MARK_GLYPH = { met: "✓", open: "·", gap: "⚠" };
const MAP_MARK_COLOR = { met: "var(--accent)", open: "var(--muted)", gap: "var(--warning)" };
const MAP_NODE_WIDTH = 190;
const MAP_NODE_HEIGHT = 56;
let mapArrowId = 0;

/**
 * S-114: draws one `layoutMap` result as an SVG. Prerequisite edges carry an
 * arrow; deepening and application relations are dashed. Clicking a node sends
 * `/study <targetId>`, the same command the target list uses.
 */
export function renderMapSvg(layout, document, onCommand) {
  const nodes = layout !== null && typeof layout === "object" && Array.isArray(layout.nodes) ? layout.nodes : [];
  const edges = layout !== null && typeof layout === "object" && Array.isArray(layout.edges) ? layout.edges : [];
  const width = Math.max(320, ...nodes.map((node) => node.x + MAP_NODE_WIDTH + 20));
  const height = Math.max(160, ...nodes.map((node) => node.y + MAP_NODE_HEIGHT + 20));

  const svg = document.createElementNS(SVG_NS, "svg");
  svg.setAttribute("class", "course-map-svg");
  svg.setAttribute("viewBox", `0 0 ${width} ${height}`);
  svg.setAttribute("width", String(width));
  svg.setAttribute("height", String(height));
  svg.setAttribute("style", "max-width: 100%; height: auto;");
  svg.setAttribute("role", "img");
  svg.setAttribute("aria-label", "mapa de pré-requisitos");

  mapArrowId += 1;
  const arrowId = `map-arrow-${mapArrowId}`;
  const defs = document.createElementNS(SVG_NS, "defs");
  const marker = document.createElementNS(SVG_NS, "marker");
  marker.setAttribute("id", arrowId);
  marker.setAttribute("viewBox", "0 0 10 10");
  marker.setAttribute("refX", "9");
  marker.setAttribute("refY", "5");
  marker.setAttribute("markerWidth", "7");
  marker.setAttribute("markerHeight", "7");
  marker.setAttribute("orient", "auto-start-reverse");
  const arrow = document.createElementNS(SVG_NS, "path");
  arrow.setAttribute("d", "M 0 0 L 10 5 L 0 10 z");
  arrow.setAttribute("fill", "var(--muted)");
  marker.append(arrow);
  defs.append(marker);
  svg.append(defs);

  const placed = new Map(nodes.map((node) => [node.targetId, node]));
  const connection = (from, to) => {
    const fromX = from.x + MAP_NODE_WIDTH / 2;
    const fromY = from.y + MAP_NODE_HEIGHT / 2;
    const toX = to.x + MAP_NODE_WIDTH / 2;
    const toY = to.y + MAP_NODE_HEIGHT / 2;
    const dx = toX - fromX;
    const dy = toY - fromY;
    const distance = Math.hypot(dx, dy);
    if (distance === 0) return null;
    const ux = dx / distance;
    const uy = dy / distance;
    const reach = (x, y) => {
      const tx = x === 0 ? Number.POSITIVE_INFINITY : MAP_NODE_WIDTH / 2 / Math.abs(x);
      const ty = y === 0 ? Number.POSITIVE_INFINITY : MAP_NODE_HEIGHT / 2 / Math.abs(y);
      return Math.min(tx, ty) + 4;
    };
    return {
      x1: fromX + ux * reach(ux, uy),
      y1: fromY + uy * reach(ux, uy),
      x2: toX - ux * reach(ux, uy),
      y2: toY - uy * reach(ux, uy),
    };
  };
  for (const edge of edges) {
    const from = placed.get(edge.from);
    const to = placed.get(edge.to);
    if (from === undefined || to === undefined) continue;
    const ends = connection(from, to);
    if (ends === null) continue;
    const line = document.createElementNS(SVG_NS, "line");
    line.setAttribute("class", `map-edge ${edge.kind}`);
    line.setAttribute("x1", String(ends.x1));
    line.setAttribute("y1", String(ends.y1));
    line.setAttribute("x2", String(ends.x2));
    line.setAttribute("y2", String(ends.y2));
    line.setAttribute("stroke", "var(--muted)");
    line.setAttribute("stroke-width", "1.5");
    if (edge.kind === "prerequisite") line.setAttribute("marker-end", `url(#${arrowId})`);
    else line.setAttribute("stroke-dasharray", "6 4");
    svg.append(line);
  }

  for (const node of nodes) {
    const glyph = MAP_MARK_GLYPH[node.mark] ?? MAP_MARK_GLYPH.open;
    const color = MAP_MARK_COLOR[node.mark] ?? MAP_MARK_COLOR.open;
    const group = document.createElementNS(SVG_NS, "g");
    group.setAttribute("class", `map-node ${node.mark}`);
    group.setAttribute("transform", `translate(${node.x} ${node.y})`);
    group.setAttribute("tabindex", "0");
    group.setAttribute("role", "button");
    group.setAttribute("aria-label", `${glyph} ${node.targetId}`);

    const rect = document.createElementNS(SVG_NS, "rect");
    rect.setAttribute("width", String(MAP_NODE_WIDTH));
    rect.setAttribute("height", String(MAP_NODE_HEIGHT));
    rect.setAttribute("rx", "8");
    rect.setAttribute("fill", "var(--surface)");
    rect.setAttribute("stroke", color);

    const mark = document.createElementNS(SVG_NS, "text");
    mark.setAttribute("x", "12");
    mark.setAttribute("y", "23");
    mark.setAttribute("font-size", "14");
    mark.setAttribute("fill", color);
    mark.textContent = glyph;

    const label = document.createElementNS(SVG_NS, "text");
    label.setAttribute("x", "12");
    label.setAttribute("y", "43");
    label.setAttribute("font-size", "12");
    label.setAttribute("fill", "var(--text)");
    label.textContent = node.targetId;

    group.append(rect, mark, label);
    const choose = () => {
      if (typeof onCommand === "function") onCommand(`/study ${node.targetId}`);
    };
    group.addEventListener("click", choose);
    group.addEventListener("keydown", (event) => {
      if (event.key === "Enter" || event.key === " ") {
        event.preventDefault();
        choose();
      }
    });
    svg.append(group);
  }
  return svg;
}

function renderDisciplines(view, body, onCommand, loadMap) {
  for (const group of view.disciplines ?? []) {
    const section = element("section", "area-group");
    section.append(element("h3", undefined, group.name));
    const list = element("ul", "target-list");
    for (const target of group.targets ?? []) {
      const item = element("li", "target");
      item.append(element("span", "target-line", `${target.glyph} ${target.targetId} · ${target.statement}`));
      const buttons = element("span", "target-actions");
      appendActions(buttons, target.actions, onCommand);
      item.append(buttons);
      list.append(item);
    }
    section.append(list);
    body.append(section);
  }

  if (Array.isArray(view.courses) && view.courses.length > 0) {
    const section = element("section", "area-group");
    section.append(element("h3", undefined, "Percursos"));
    for (const course of view.courses) {
      const card = element("article", "course");
      card.append(element("div", "course-title", `${course.title} (${course.discipline})`));
      card.append(element("div", "area-note", course.targets.map((target) => target.targetId).join(" · ")));
      const buttons = element("span", "target-actions");
      appendActions(buttons, course.actions, onCommand);
      card.append(buttons);
      if (typeof loadMap === "function") {
        const holder = element("div", "course-map");
        holder.append(element("p", "area-note", "carregando mapa…"));
        card.append(holder);
        void loadMap(course.courseId, holder, onCommand);
      }
      section.append(card);
    }
    body.append(section);
  }
}

function renderLibrary(view, body, onCommand) {
  const closed = view.closed === true;
  body.append(
    element("p", "area-note", closed ? "fonte fechada: apenas ids e contagens." : "fonte visível: material completo."),
  );

  for (const source of view.sources ?? []) {
    const card = element("article", "library-source");
    const title = typeof source.title === "string" ? ` · ${source.title}` : "";
    card.append(element("h3", undefined, `${source.sourceId}${title}`));
    const pages = typeof source.pages === "number" ? `${source.pages} páginas · ` : "";
    card.append(
      element(
        "p",
        "area-note",
        `${pages}${source.blocks} blocos · ${source.figureCount} figuras${typeof source.edition === "string" ? ` · ${source.edition}` : ""}`,
      ),
    );
    if (Array.isArray(source.figureList) && source.figureList.length > 0) {
      const list = element("ul", "area-list");
      for (const figure of source.figureList) {
        list.append(element("li", undefined, `${figure.assetId} · ${figure.figureClass} · ${figure.locator ?? "—"}`));
      }
      card.append(list);
    }
    const buttons = element("span", "target-actions");
    appendActions(buttons, source.actions, onCommand);
    card.append(buttons);
    body.append(card);
  }

  const synthesisLines = (view.syntheses ?? []).map((synthesis) => {
    const head = `${synthesis.synthesisId} · ${synthesis.targetId} · v${synthesis.version} · ${synthesis.status} · ${synthesis.statementCount} afirmações`;
    if (!Array.isArray(synthesis.statementList)) return head;
    return `${head}\n${synthesis.statementList.map((statement) => `— ${statement.text}`).join("\n")}`;
  });
  body.append(appendList("Sínteses", synthesisLines));

  if (view.videoCount > 0) {
    const lines = Array.isArray(view.videos)
      ? view.videos.map((video) => `${video.segmentId} · ${video.title} · ${video.startSec}-${video.endSec}s`)
      : [`${view.videoCount} vídeos (fonte fechada)`];
    body.append(appendList("Vídeos", lines));
  }
}

function renderProgress(view, body) {
  body.append(
    appendList(
      "Recorrências",
      (view.recurrences ?? []).map(
        (entry) => `${entry.skill} · ${entry.diagnosis} · ${entry.attempts} tentativas · ${entry.sessions} sessões`,
      ),
    ),
  );
  body.append(
    appendList(
      "Lacunas",
      (view.gaps ?? []).map(
        (entry) => `${entry.skill} · ${entry.diagnosis} · ${entry.attempts} tentativas · aberta em ${entry.openedAt}`,
      ),
    ),
  );

  const portfolio = view.portfolio ?? {};
  const counts = (portfolio.counts ?? []).map((count) => `${count.label}: ${count.value}`);
  const closed = (portfolio.closed ?? []).map(
    (investigation) =>
      `${investigation.investigationId} · ${investigation.question} · ${investigation.outcome ?? "sem avaliação"}`,
  );
  body.append(appendList("Portfólio", [...counts, ...closed]));

  const usage = view.usage ?? {};
  const money = (totals) => `US$ ${Number(totals?.costUsd ?? 0).toFixed(2)} · ${totals?.requests ?? 0} requisições`;
  body.append(
    appendList("Uso", [`sessão: ${money(usage.session)}`, `hoje: ${money(usage.day)}`, `mês: ${money(usage.month)}`]),
  );
}

function renderReviews(view, body, onCommand) {
  const due = view.due ?? [];
  const section = element("section", "area-group");
  section.append(element("h3", undefined, "Revisões devidas"));
  if (due.length === 0) {
    section.append(element("p", "area-note", "nenhuma recuperação devida."));
  } else {
    const list = element("ul", "target-list");
    for (const entry of due) {
      const item = element("li", "target");
      item.append(element("span", "target-line", `${entry.targetId} · ${entry.question} · desde ${entry.dueAt}`));
      const buttons = element("span", "target-actions");
      appendActions(buttons, entry.actions, onCommand);
      item.append(buttons);
      list.append(item);
    }
    section.append(list);
  }
  body.append(section);

  const routine = view.routine;
  const routineSection = element("section", "area-group");
  routineSection.append(element("h3", undefined, "Rotina"));
  if (routine === null || routine === undefined) {
    routineSection.append(element("p", "area-note", "nenhuma rotina definida."));
  } else {
    const next = routine.next;
    routineSection.append(
      element(
        "p",
        "area-note",
        next
          ? `próximo bloco: ${next.date} · ${next.slot.start}-${next.slot.end} (${routine.timeZone})`
          : `sem bloco nas próximas duas semanas (${routine.timeZone}).`,
      ),
    );
  }
  body.append(routineSection);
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
  else if (view.area === "progress") renderProgress(view, body);
  else if (view.area === "reviews") renderReviews(view, body, onCommand);
  else body.append(element("p", "area-note", "vista desconhecida."));

  appendActions(actions, view.actions, onCommand);
}

/** The sub-tab a detail view belongs to; the tab bar stays highlighted. */
export function provasTabFor(area) {
  if (area === "provas.banco") return "bancos";
  if (area === "provas.simulado") return "simulados";
  return typeof area === "string" && area.startsWith("provas.") ? area.slice("provas.".length) : "perfis";
}

/**
 * S-133 — builds the `/exam` text from the form. It only assembles the command:
 * the server sends it through `POST /api/input`, exactly as if typed.
 */
export function examCommand(choice = {}) {
  const parts = ["/exam"];
  const id = typeof choice.id === "string" ? choice.id.trim() : "";
  if (choice.source === "profile") {
    if (id.length > 0) parts.push("--profile", id);
  } else if (id.length > 0) {
    parts.push(id);
  }

  const n = choice.n === undefined || choice.n === null ? "" : String(choice.n).trim();
  if (/^\d+$/.test(n) && Number(n) > 0) parts.push("--n", n);
  const minutes = choice.minutes === undefined || choice.minutes === null ? "" : String(choice.minutes).trim();
  if (/^\d+$/.test(minutes) && Number(minutes) > 0) parts.push("--min", minutes);
  if (choice.kind === "objetiva" || choice.kind === "discursiva") parts.push("--kind", choice.kind);

  const raw = Array.isArray(choice.skills) ? choice.skills : String(choice.skills ?? "").split(",");
  const skills = raw.map((skill) => String(skill).trim()).filter((skill) => skill.length > 0);
  if (skills.length > 0) parts.push("--skills", skills.join(","));
  return parts.join(" ");
}

function commandButton(documentRef, label, command, onCommand, className = "area-action") {
  const button = domElement(documentRef, "button", className, label);
  button.type = "button";
  button.addEventListener("click", () => {
    if (typeof onCommand === "function") onCommand(command);
  });
  return button;
}

/** The "iniciar simulado" form: bank or profile, N, minutes, kind and skills. */
export function renderExamForm(container, documentRef, onCommand, preset = {}) {
  const form = domElement(documentRef, "div", "exam-form");
  const source = domElement(documentRef, "select", "exam-source");
  for (const [value, label] of [
    ["bank", "banco"],
    ["profile", "perfil"],
  ]) {
    const option = domElement(documentRef, "option", undefined, label);
    option.value = value;
    source.append(option);
  }
  source.value = preset.source === "profile" ? "profile" : "bank";

  const id = domElement(documentRef, "input", "exam-id");
  id.type = "text";
  id.placeholder = "id do banco ou perfil";
  id.value = typeof preset.id === "string" ? preset.id : "";
  id.autocomplete = "off";

  const n = domElement(documentRef, "input", "exam-n");
  n.type = "number";
  n.min = "1";
  n.placeholder = "N";
  if (preset.n !== undefined) n.value = String(preset.n);

  const minutes = domElement(documentRef, "input", "exam-minutes");
  minutes.type = "number";
  minutes.min = "1";
  minutes.placeholder = "minutos";
  if (preset.minutes !== undefined) minutes.value = String(preset.minutes);

  const kind = domElement(documentRef, "select", "exam-kind");
  for (const [value, label] of [
    ["todas", "todas"],
    ["objetiva", "objetiva"],
    ["discursiva", "discursiva"],
  ]) {
    const option = domElement(documentRef, "option", undefined, label);
    option.value = value;
    kind.append(option);
  }
  kind.value = "todas";

  const skills = domElement(documentRef, "input", "exam-skills");
  skills.type = "text";
  skills.placeholder = "habilidades (separadas por vírgula)";
  skills.autocomplete = "off";

  const start = domElement(documentRef, "button", "area-action exam-start", "iniciar simulado");
  start.type = "button";
  start.addEventListener("click", () => {
    if (typeof onCommand !== "function") return;
    onCommand(
      examCommand({
        source: source.value,
        id: id.value,
        n: n.value,
        minutes: minutes.value,
        kind: kind.value,
        skills: skills.value,
      }),
    );
  });

  form.append(source, id, n, minutes, kind, skills, start);
  container.append(form);
  return { element: form, source, id, n, minutes, kind, skills, start };
}

/** S-134 — the ENADE line limit on a discursive answer. */
const EXAM_LINE_LIMIT = 15;

/** Milliseconds until `deadlineAt`, or zero when absent/invalid/passed. */
export function examRemainingMs(deadlineAt, now = Date.now()) {
  if (typeof deadlineAt !== "string" || deadlineAt.length === 0) return 0;
  const deadline = Date.parse(deadlineAt);
  if (!Number.isFinite(deadline)) return 0;
  return Math.max(0, deadline - now);
}

/** `mm:ss`; invalid or negative values become `00:00`. */
export function examClockText(milliseconds) {
  const totalSeconds = Math.max(0, Math.floor((Number.isFinite(milliseconds) ? milliseconds : 0) / 1000));
  const minutes = Math.floor(totalSeconds / 60);
  const seconds = totalSeconds % 60;
  return `${String(minutes).padStart(2, "0")}:${String(seconds).padStart(2, "0")}`;
}

/** Header of the card: `questão i/n · mm:ss restantes`, or the timeout notice. */
export function examHeaderText(view, now = Date.now()) {
  const remaining = examRemainingMs(view?.deadlineAt, now);
  const clock = examClockText(remaining);
  if (remaining <= 0) return `questão ${view.index}/${view.total} · tempo esgotado`;
  return `questão ${view.index}/${view.total} · ${clock} restantes`;
}

/** Updates only the clock line, so typing in the answer area is never lost. */
export function updateExamHeader(record, view, now = Date.now()) {
  if (record !== null && typeof record === "object" && record.header !== null && record.header !== undefined) {
    record.header.textContent = examHeaderText(view, now);
  }
}

/** Line counter for the discursive answer; above 15 lines follows the ENADE warning. */
export function examLineCount(text) {
  const value = typeof text === "string" ? text : "";
  return value.length === 0 ? 0 : value.split("\n").length;
}

function askConfirmation(handlers, text) {
  if (typeof handlers?.confirm === "function") return handlers.confirm(text) === true;
  const confirmFn = typeof globalThis === "object" ? globalThis.confirm : undefined;
  return typeof confirmFn === "function" ? confirmFn(text) === true : false;
}

/**
 * S-134 — the question card shown in the conversation area while a simulation
 * runs. Every answer goes through the same `POST /api/input` as typing:
 * an option button sends its letter, the discursive button sends the text and
 * "Entregar simulado" sends `/exam submit` after a confirmation.
 */
export function renderExamCard(container, view, documentRef, handlers = {}) {
  container.replaceChildren();
  const card = domElement(documentRef, "section", "exam-card");
  const header = domElement(documentRef, "div", "exam-card-header", examHeaderText(view));
  card.append(header);

  if (typeof view?.statement === "string" && view.statement.length > 0) {
    card.append(domElement(documentRef, "p", "question-statement", view.statement));
  }

  const figures = Array.isArray(view?.figureIds) ? view.figureIds : [];
  for (const assetId of figures) {
    const image = domElement(documentRef, "img", "question-figure");
    image.src =
      typeof handlers.figureUrl === "function"
        ? handlers.figureUrl(assetId)
        : `/api/figure/${encodeURIComponent(assetId)}`;
    image.alt = `figura ${assetId}`;
    card.append(image);
  }

  const options = Array.isArray(view?.options) ? view.options : [];
  if (view?.kind === "multiple_choice" && options.length > 0) {
    const list = domElement(documentRef, "div", "exam-options");
    options.forEach((option, index) => {
      const letter = String.fromCharCode(65 + index);
      const button = domElement(documentRef, "button", "area-action exam-option", `${letter}) ${option}`);
      button.type = "button";
      button.addEventListener("click", () => {
        if (typeof handlers.onInput === "function") handlers.onInput(letter);
      });
      list.append(button);
    });
    card.append(list);
  } else if (view?.statement !== null && view?.statement !== undefined) {
    const answer = domElement(documentRef, "textarea", "exam-answer");
    answer.rows = 8;
    answer.placeholder = "resposta discursiva";
    const counter = domElement(documentRef, "div", "exam-line-counter");
    const update = () => {
      const lines = examLineCount(answer.value);
      counter.textContent =
        lines > EXAM_LINE_LIMIT
          ? `${lines} linhas · acima de ${EXAM_LINE_LIMIT} linhas (limite ENADE)`
          : `${lines} linha(s)`;
      counter.className = lines > EXAM_LINE_LIMIT ? "exam-line-counter warning" : "exam-line-counter";
    };
    answer.addEventListener("input", update);
    update();
    const send = domElement(documentRef, "button", "area-action exam-answer-submit", "registrar resposta");
    send.type = "button";
    send.addEventListener("click", () => {
      if (answer.value.trim().length === 0) return;
      if (typeof handlers.onInput === "function") handlers.onInput(answer.value);
    });
    card.append(answer, counter, send);
  }

  const footer = domElement(documentRef, "div", "exam-card-footer");
  const submit = domElement(documentRef, "button", "area-action exam-submit", "Entregar simulado");
  submit.type = "button";
  submit.addEventListener("click", () => {
    if (!askConfirmation(handlers, "Entregar o simulado agora?")) return;
    if (typeof handlers.onInput === "function") handlers.onInput("/exam submit");
  });
  footer.append(submit);
  card.append(footer);

  container.append(card);
  return { element: card, header, submit };
}

/** The natural review prompt the "Explicar a questão X" buttons send. */
export function reviewPrompt(index) {
  return `Explique a questão ${index} do simulado.`;
}

/**
 * S-134 — after submission the same card area shows the stored report, a link
 * to Provas › Simulados and one review button per question.
 */
export function renderExamReport(container, report, documentRef, handlers = {}) {
  container.replaceChildren();
  const card = domElement(documentRef, "section", "exam-card exam-report");
  card.append(domElement(documentRef, "h3", undefined, `Relatório · ${report.examId}`));
  const text = domElement(documentRef, "pre", "report-text");
  text.textContent = typeof report.reportText === "string" ? report.reportText : "";
  card.append(text);

  const actions = domElement(documentRef, "div", "exam-report-actions");
  const items = Array.isArray(report.items) ? report.items : [];
  items.forEach((_item, index) => {
    const button = domElement(documentRef, "button", "area-action exam-explain", `Explicar a questão ${index + 1}`);
    button.type = "button";
    button.addEventListener("click", () => {
      if (typeof handlers.onInput === "function") handlers.onInput(reviewPrompt(index + 1));
    });
    actions.append(button);
  });

  const open = domElement(documentRef, "button", "area-action exam-report-link", "Provas › Simulados");
  open.type = "button";
  open.addEventListener("click", () => {
    if (typeof handlers.open === "function") handlers.open("provas.simulados");
  });
  actions.append(open);
  card.append(actions);

  container.append(card);
  return { element: card };
}

function percentBar(documentRef, label, value, detail) {
  const row = domElement(documentRef, "div", "performance-row");
  row.append(domElement(documentRef, "span", "performance-label", label));
  const bar = domElement(documentRef, "div", "performance-bar");
  const bounded = Number.isFinite(value) ? Math.max(0, Math.min(1, value)) : 0;
  const fill = domElement(documentRef, "span", "performance-fill");
  fill.style.width = `${Math.round(bounded * 100)}%`;
  bar.append(fill);
  row.append(bar, domElement(documentRef, "span", "performance-value", detail));
  return row;
}

function renderProvasPerfis(view, body, documentRef, handlers) {
  for (const profile of view.profiles ?? []) {
    const card = domElement(documentRef, "article", "profile-card");
    card.append(
      domElement(documentRef, "h3", undefined, `${profile.title} · ${profile.profileId}`),
      domElement(
        documentRef,
        "p",
        "area-note",
        `${profile.board} · ${profile.year} · ${profile.durationMinutes} min · ${profile.optionsPerQuestion} alternativas`,
      ),
    );
    const sectionList = domElement(documentRef, "ul", "area-list");
    for (const section of profile.sections ?? []) {
      sectionList.append(
        domElement(
          documentRef,
          "li",
          undefined,
          `${section.label} · ${section.kind} · ${section.count} questão(ões)` +
            (Array.isArray(section.skills) && section.skills.length > 0 ? ` · ${section.skills.join(", ")}` : ""),
        ),
      );
    }
    card.append(sectionList);
    if (Array.isArray(profile.knowledge) && profile.knowledge.length > 0) {
      card.append(
        domElement(
          documentRef,
          "p",
          "area-note",
          `objetos de conhecimento: ${profile.knowledge.map((entry) => entry.label ?? entry.skill).join(" · ")}`,
        ),
      );
    }
    if (typeof profile.scoringNotes === "string" && profile.scoringNotes.length > 0) {
      card.append(domElement(documentRef, "p", "area-note", profile.scoringNotes));
    }
    const banks = domElement(documentRef, "div", "profile-banks");
    banks.append(domElement(documentRef, "span", "area-note", "bancos ligados:"));
    for (const bank of profile.banks ?? []) {
      banks.append(
        commandButton(
          documentRef,
          `${bank.bankId} (${bank.questionCount})`,
          `/bank show ${bank.bankId}`,
          handlers.onCommand,
        ),
      );
    }
    if ((profile.banks ?? []).length === 0) banks.append(domElement(documentRef, "span", "area-note", "nenhum."));
    card.append(banks);
    const buttons = domElement(documentRef, "span", "target-actions");
    appendActions(buttons, profile.actions ?? [], handlers.onCommand);
    card.append(buttons);
    renderExamForm(card, documentRef, handlers.onCommand, { source: "profile", id: profile.profileId });
    body.append(card);
  }
}

function renderProvasBancos(view, body, documentRef, handlers) {
  for (const bank of view.banks ?? []) {
    const card = domElement(documentRef, "article", "bank-card");
    card.append(domElement(documentRef, "h3", undefined, `${bank.bankId} · ${bank.origin}`));
    const stats = bank.stats ?? {};
    const kinds = Object.entries(stats.byKind ?? {})
      .map(([kind, count]) => `${kind}: ${count}`)
      .join(" · ");
    const skills = Object.entries(stats.bySkill ?? {})
      .map(([skill, count]) => `${skill}: ${count}`)
      .join(" · ");
    card.append(
      domElement(
        documentRef,
        "p",
        "area-note",
        `${stats.total ?? bank.questionCount} questões · ${stats.withFigures ?? 0} com figura` +
          (kinds.length > 0 ? ` · ${kinds}` : "") +
          (skills.length > 0 ? ` · ${skills}` : ""),
      ),
    );
    const buttons = domElement(documentRef, "span", "target-actions");
    const open = domElement(documentRef, "button", "area-action", "abrir questões");
    open.type = "button";
    open.addEventListener("click", () => handlers.open?.("provas.banco", bank.bankId));
    buttons.append(open);
    appendActions(buttons, [{ label: "simulado", command: `/exam ${bank.bankId}` }], handlers.onCommand);
    card.append(buttons);
    renderExamForm(card, documentRef, handlers.onCommand, { source: "bank", id: bank.bankId });
    body.append(card);
  }
}

function renderProvasBanco(view, body, documentRef, handlers) {
  if (view.blocked === true) {
    body.append(domElement(documentRef, "p", "area-note blocked", view.message ?? "simulado em andamento"));
    return;
  }
  if (view.bank === null || view.bank === undefined) {
    body.append(domElement(documentRef, "p", "area-note", "banco não encontrado."));
    return;
  }
  body.append(
    domElement(
      documentRef,
      "p",
      "area-note",
      `${view.bank.bankId} · ${view.bank.origin} · ${view.questions?.length ?? 0} questões`,
    ),
  );
  for (const question of view.questions ?? []) {
    const card = domElement(documentRef, "article", "question");
    card.append(domElement(documentRef, "h3", undefined, `${question.questionId} · ${question.kind}`));
    card.append(domElement(documentRef, "p", "question-statement", question.statement));
    if (Array.isArray(question.options) && question.options.length > 0) {
      const list = domElement(documentRef, "ol", "question-options");
      question.options.forEach((option, index) => {
        const letter = String.fromCharCode(65 + index);
        list.append(domElement(documentRef, "li", undefined, `${letter}) ${option}`));
      });
      card.append(list);
    }
    for (const figure of question.figures ?? []) {
      const image = domElement(documentRef, "img", "question-figure");
      image.src = typeof handlers.figureUrl === "function" ? handlers.figureUrl(figure.assetId) : "";
      image.alt = figure.caption ?? `figura ${figure.assetId}`;
      card.append(image);
      if (typeof figure.caption === "string" && figure.caption.length > 0) {
        card.append(domElement(documentRef, "p", "area-note", figure.caption));
      }
    }
    body.append(card);
  }
}

function renderProvasSimulados(view, body, documentRef, handlers) {
  const results = view.results ?? [];
  if (results.length === 0) {
    body.append(domElement(documentRef, "p", "area-note", "nenhum simulado registrado."));
    return;
  }
  for (const result of results) {
    const card = domElement(documentRef, "article", "simulado");
    card.append(
      domElement(
        documentRef,
        "h3",
        undefined,
        `${String(result.submittedAt ?? "").slice(0, 10)} · ${result.bankId} · ${result.correct}/${result.total}`,
      ),
    );
    card.append(
      domElement(
        documentRef,
        "p",
        "area-note",
        `${result.minutes} min · pendentes: ${result.pending} · ${result.examId}`,
      ),
    );
    const buttons = domElement(documentRef, "span", "target-actions");
    const open = domElement(documentRef, "button", "area-action", "abrir relatório");
    open.type = "button";
    open.addEventListener("click", () => handlers.open?.("provas.simulado", result.examId));
    buttons.append(open);
    appendActions(buttons, result.actions ?? [], handlers.onCommand);
    card.append(buttons);
    body.append(card);
  }
}

function renderProvasSimulado(view, body, documentRef, handlers) {
  if (view.result === null || view.result === undefined) {
    body.append(domElement(documentRef, "p", "area-note", "relatório não encontrado."));
    return;
  }
  body.append(domElement(documentRef, "h3", undefined, `Relatório · ${view.result.examId}`));
  const report = domElement(documentRef, "pre", "report-text");
  report.textContent = view.result.reportText;
  body.append(report);
  const buttons = domElement(documentRef, "span", "target-actions");
  appendActions(buttons, view.actions ?? [], handlers.onCommand);
  body.append(buttons);
}

function renderProvasDesempenho(view, body, documentRef) {
  const skills = domElement(documentRef, "section", "area-group");
  skills.append(domElement(documentRef, "h3", undefined, "Por habilidade"));
  if ((view.skills ?? []).length === 0) {
    skills.append(domElement(documentRef, "p", "area-note", "sem questões de simulado respondidas."));
  }
  for (const skill of view.skills ?? []) {
    skills.append(
      percentBar(
        documentRef,
        skill.skill,
        skill.accuracy,
        `${Math.round(skill.accuracy * 100)}% · ${skill.answered} questão(ões)`,
      ),
    );
  }
  body.append(skills);

  const banks = domElement(documentRef, "section", "area-group");
  banks.append(domElement(documentRef, "h3", undefined, "Por banco"));
  if ((view.banks ?? []).length === 0) {
    banks.append(domElement(documentRef, "p", "area-note", "sem simulados registrados."));
  }
  for (const bank of view.banks ?? []) {
    const accuracy = bank.last.total > 0 ? bank.last.correct / bank.last.total : 0;
    banks.append(
      percentBar(
        documentRef,
        bank.bankId,
        accuracy,
        `último ${bank.last.correct}/${bank.last.total} · melhor ${bank.best.correct}/${bank.best.total}`,
      ),
    );
  }
  body.append(banks);
}

/**
 * The "Provas e concursos" area: the four sub-tabs plus the current payload.
 * Reading is the server's job; every button only sends an existing command.
 */
export function renderProvasView(view, body, actions, documentRef, handlers = {}) {
  body.replaceChildren();
  actions.replaceChildren();
  const active = provasTabFor(view !== null && typeof view === "object" ? view.area : "");

  const tabs = domElement(documentRef, "nav", "provas-tabs");
  tabs.setAttribute("aria-label", "Provas e concursos");
  for (const tab of PROVAS_TABS) {
    const button = domElement(documentRef, "button", `provas-tab${tab.id === active ? " active" : ""}`, tab.label);
    button.type = "button";
    button.addEventListener("click", () => handlers.open?.(tab.view));
    tabs.append(button);
  }
  body.append(tabs);

  if (view === null || typeof view !== "object") {
    body.append(domElement(documentRef, "p", "area-note", "vista indisponível."));
    return;
  }

  if (view.area === "provas.perfis") renderProvasPerfis(view, body, documentRef, handlers);
  else if (view.area === "provas.bancos") renderProvasBancos(view, body, documentRef, handlers);
  else if (view.area === "provas.banco") renderProvasBanco(view, body, documentRef, handlers);
  else if (view.area === "provas.simulados") renderProvasSimulados(view, body, documentRef, handlers);
  else if (view.area === "provas.simulado") renderProvasSimulado(view, body, documentRef, handlers);
  else if (view.area === "provas.desempenho") renderProvasDesempenho(view, body, documentRef);
  else body.append(domElement(documentRef, "p", "area-note", "vista desconhecida."));

  appendActions(actions, view.actions, handlers.onCommand);
}

const IMAGE_INPUT = "image";

/**
 * S-132 — groups catalog entries by model id. The same id offered by two
 * providers is one group with two provider choices (S-131 returns one entry
 * per provider). A group reads images when any of its entries does.
 *
 * @returns {{ id: string, label: string, image: boolean, reasoning: boolean,
 *   providers: { provider: string, label: string }[] }[]}
 */
export function modelGroups(models, providers = []) {
  const providerLabels = new Map();
  for (const entry of Array.isArray(providers) ? providers : []) {
    if (entry !== null && typeof entry === "object" && typeof entry.id === "string") {
      providerLabels.set(entry.id, typeof entry.label === "string" && entry.label.length > 0 ? entry.label : entry.id);
    }
  }

  const groups = new Map();
  for (const model of Array.isArray(models) ? models : []) {
    if (model === null || typeof model !== "object") continue;
    if (typeof model.id !== "string" || typeof model.provider !== "string") continue;
    const label = typeof model.label === "string" && model.label.length > 0 ? model.label : model.id;
    const group = groups.get(model.id) ?? { id: model.id, label, image: false, reasoning: false, providers: [] };
    if (Array.isArray(model.input) && model.input.includes(IMAGE_INPUT)) group.image = true;
    if (model.reasoning === true) group.reasoning = true;
    if (!group.providers.some((entry) => entry.provider === model.provider)) {
      group.providers.push({ provider: model.provider, label: providerLabels.get(model.provider) ?? model.provider });
    }
    groups.set(model.id, group);
  }

  const grouped = [...groups.values()];
  for (const group of grouped) {
    group.providers.sort((left, right) => left.provider.localeCompare(right.provider));
  }
  grouped.sort((left, right) => left.label.localeCompare(right.label) || left.id.localeCompare(right.id));
  return grouped;
}

/** Pure client-side filtering of the catalog: no request per keystroke. */
export function filterModelGroups(groups, query) {
  const needle = typeof query === "string" ? query.trim().toLowerCase() : "";
  if (needle.length === 0) return groups;
  return groups.filter((group) => {
    const haystack = [group.id, group.label, ...group.providers.map((entry) => `${entry.provider} ${entry.label}`)]
      .join(" ")
      .toLowerCase();
    return haystack.includes(needle);
  });
}

function chosenModel(catalog) {
  if (catalog === null || typeof catalog !== "object") return null;
  const chosen = catalog.current ?? catalog.default;
  return chosen !== null && typeof chosen === "object" && typeof chosen.id === "string" ? chosen : null;
}

function initialModelId(groups, catalog) {
  const chosen = chosenModel(catalog);
  if (chosen !== null) {
    const match = groups.find(
      (group) => group.id === chosen.id && group.providers.some((entry) => entry.provider === chosen.provider),
    );
    if (match !== undefined) return match.id;
  }
  return groups[0]?.id ?? null;
}

/**
 * The searchable model list: grouped rows, a provider `<select>` only when the
 * id has several providers, the "usar como padrão" checkbox and "Aplicar".
 * Returns the groups and an `apply()` that hands the choice to the page.
 */
export function renderModelPicker(container, catalog, documentRef, handlers = {}) {
  const models = catalog !== null && typeof catalog === "object" && Array.isArray(catalog.models) ? catalog.models : [];
  const providers =
    catalog !== null && typeof catalog === "object" && Array.isArray(catalog.providers) ? catalog.providers : [];
  const groups = modelGroups(models, providers);
  const chosen = chosenModel(catalog);
  const radios = new Map();
  const selects = new Map();
  let selectedId = initialModelId(groups, catalog);

  container.replaceChildren();
  const search = domElement(documentRef, "input", "model-search");
  search.type = "search";
  search.placeholder = "buscar modelo";
  search.autocomplete = "off";
  const list = domElement(documentRef, "div", "model-list");
  const note = domElement(documentRef, "p", "area-note", "");
  const defaultToggle = domElement(documentRef, "input", "model-default");
  defaultToggle.type = "checkbox";
  const defaultLabel = domElement(documentRef, "label", "model-default-label");
  defaultLabel.append(defaultToggle, domElement(documentRef, "span", undefined, "usar como padrão"));
  const applyButton = domElement(documentRef, "button", "model-apply", "Aplicar");
  applyButton.type = "button";
  const footer = domElement(documentRef, "div", "model-footer");
  footer.append(defaultLabel, applyButton);

  const renderList = () => {
    list.replaceChildren();
    radios.clear();
    selects.clear();
    const visible = filterModelGroups(groups, search.value);
    for (const group of visible) {
      const row = domElement(documentRef, "div", "model-row");
      const radio = domElement(documentRef, "input", "model-radio");
      radio.type = "radio";
      radio.name = "model-choice";
      radio.value = group.id;
      radio.checked = group.id === selectedId;
      radio.addEventListener("change", () => {
        selectedId = group.id;
        note.textContent = "";
      });
      radios.set(group.id, radio);
      row.append(radio, domElement(documentRef, "span", "model-name", `${group.label} · ${group.id}`));
      if (group.image) row.append(domElement(documentRef, "span", "tag image", "lê imagem"));

      if (group.providers.length > 1) {
        const select = domElement(documentRef, "select", "model-provider");
        for (const entry of group.providers) {
          const option = domElement(documentRef, "option", undefined, `${entry.label} (${entry.provider})`);
          option.value = entry.provider;
          select.append(option);
        }
        if (chosen !== null && chosen.id === group.id && typeof chosen.provider === "string") {
          select.value = chosen.provider;
        }
        selects.set(group.id, select);
        row.append(select);
      } else {
        row.append(domElement(documentRef, "span", "model-provider-name", group.providers[0]?.provider ?? "—"));
      }
      list.append(row);
    }
    if (visible.length === 0) list.append(domElement(documentRef, "p", "area-note", "nenhum modelo encontrado."));
  };

  const select = (id) => {
    if (!groups.some((group) => group.id === id)) return false;
    selectedId = id;
    const radio = radios.get(id);
    if (radio !== undefined) radio.checked = true;
    note.textContent = "";
    return true;
  };

  const apply = async () => {
    const group = groups.find((entry) => entry.id === selectedId) ?? groups[0];
    if (group === undefined) {
      note.textContent = "escolha um modelo.";
      return null;
    }
    const providerSelect = selects.get(group.id);
    const provider = providerSelect !== undefined ? providerSelect.value : group.providers[0]?.provider;
    if (typeof provider !== "string" || provider.length === 0) {
      note.textContent = "escolha um provedor.";
      return null;
    }
    const choice = { provider, modelId: group.id, makeDefault: defaultToggle.checked === true };
    note.textContent = "aplicando…";
    try {
      const result = typeof handlers.apply === "function" ? await handlers.apply(choice) : undefined;
      note.textContent = `modelo ${choice.provider}/${choice.modelId} aplicado${choice.makeDefault ? " e salvo como padrão" : ""}.`;
      return result ?? choice;
    } catch (error) {
      note.textContent = `falha ao aplicar: ${String(error)}`;
      return null;
    }
  };

  search.addEventListener("input", renderList);
  applyButton.addEventListener("click", () => {
    void apply();
  });
  renderList();
  container.append(search, list, footer, note);

  return { groups, select, apply };
}

/** "configurada · …1234" or "não configurada"; the full value is never available. */
export function keyStatus(provider) {
  if (provider !== null && typeof provider === "object" && provider.keyConfigured === true) {
    const hint = typeof provider.keyHint === "string" && provider.keyHint.length > 0 ? provider.keyHint : "…";
    return `configurada · ${hint}`;
  }
  return "não configurada";
}

/**
 * One provider row: status, password field and Salvar/Remover. After Salvar
 * the field is cleared and only the masked hint from the server is shown.
 */
export function renderKeyRow(provider, handlers = {}, documentRef) {
  let current =
    provider !== null && typeof provider === "object"
      ? provider
      : { id: "", label: "", keyConfigured: false, keyHint: null, env: null };
  const element = domElement(documentRef, "div", "key-row");
  const head = domElement(documentRef, "div", "key-head");
  const label =
    typeof current.label === "string" && current.label.length > 0 ? current.label : String(current.id ?? "");
  head.append(domElement(documentRef, "span", "key-provider", label));
  const status = domElement(documentRef, "span", "key-status", keyStatus(current));
  head.append(status);

  const input = domElement(documentRef, "input", "key-input");
  input.type = "password";
  input.autocomplete = "off";
  input.placeholder =
    typeof current.env === "string" && current.env.length > 0 ? `nova chave (${current.env})` : "nova chave";
  const save = domElement(documentRef, "button", "key-save", "Salvar");
  save.type = "button";
  const remove = domElement(documentRef, "button", "key-remove", "Remover");
  remove.type = "button";
  const note = domElement(documentRef, "p", "area-note", "");
  element.append(head, input, save, remove, note);

  const saveValue = async () => {
    const value = typeof input.value === "string" ? input.value : "";
    if (value.trim().length === 0) return null;
    save.disabled = true;
    note.textContent = "";
    try {
      const result = typeof handlers.save === "function" ? await handlers.save(String(current.id), value) : null;
      input.value = "";
      const hint =
        result !== null && typeof result === "object" && typeof result.keyHint === "string" ? result.keyHint : "…";
      current = { ...current, keyConfigured: true, keyHint: hint };
      status.textContent = keyStatus(current);
      return result;
    } catch (error) {
      note.textContent = `falha ao salvar: ${String(error)}`;
      return null;
    } finally {
      save.disabled = false;
    }
  };

  const removeValue = async () => {
    remove.disabled = true;
    note.textContent = "";
    try {
      const result = typeof handlers.remove === "function" ? await handlers.remove(String(current.id)) : null;
      input.value = "";
      current = { ...current, keyConfigured: false, keyHint: null };
      status.textContent = keyStatus(current);
      return result;
    } catch (error) {
      note.textContent = `falha ao remover: ${String(error)}`;
      return null;
    } finally {
      remove.disabled = false;
    }
  };

  save.addEventListener("click", () => {
    void saveValue();
  });
  remove.addEventListener("click", () => {
    void removeValue();
  });

  return { element, input, status, note, save: saveValue, remove: removeValue };
}

/**
 * The Configuração area: model picker, one key row per provider and the
 * optional feature toggles. Pure rendering; `boot()` supplies the fetch-backed
 * handlers. The key value only travels from the field to the handler.
 */
export function renderConfigArea(config, body, documentRef, handlers = {}) {
  body.replaceChildren();
  const providerList =
    config !== null && typeof config === "object" && Array.isArray(config.providers) ? config.providers : [];
  const featureList =
    config !== null && typeof config === "object" && Array.isArray(config.features) ? config.features : [];

  const modelSection = domElement(documentRef, "section", "area-group config-block");
  modelSection.append(domElement(documentRef, "h3", undefined, "Modelo do tutor"));
  const model = renderModelPicker(modelSection, config, documentRef, handlers.model ?? {});
  body.append(modelSection);

  const keySection = domElement(documentRef, "section", "area-group config-block");
  keySection.append(domElement(documentRef, "h3", undefined, "Chaves de API"));
  const keys = new Map();
  if (providerList.length === 0)
    keySection.append(domElement(documentRef, "p", "area-note", "nenhum provedor conhecido."));
  for (const provider of providerList) {
    const row = renderKeyRow(provider, handlers.key ?? {}, documentRef);
    keys.set(String(provider.id), row);
    keySection.append(row.element);
  }
  keySection.append(
    domElement(
      documentRef,
      "p",
      "area-note",
      "a chave é gravada apenas no auth.json local e nunca é exibida de volta.",
    ),
  );
  body.append(keySection);

  const featureSection = domElement(documentRef, "section", "area-group config-block");
  featureSection.append(domElement(documentRef, "h3", undefined, "Opcionais"));
  const toggles = new Map();
  if (featureList.length === 0) {
    featureSection.append(domElement(documentRef, "p", "area-note", "nenhum opcional disponível."));
  }
  for (const feature of featureList) {
    const row = domElement(documentRef, "label", "toggle");
    const checkbox = domElement(documentRef, "input", "toggle-input");
    checkbox.type = "checkbox";
    checkbox.checked = feature !== null && typeof feature === "object" && feature.enabled === true;
    checkbox.addEventListener("change", () => {
      const set = handlers.feature?.set;
      if (typeof set !== "function") return;
      Promise.resolve(set(String(feature.key), checkbox.checked === true)).catch(() => {
        checkbox.checked = !checkbox.checked;
      });
    });
    row.append(
      checkbox,
      domElement(
        documentRef,
        "span",
        "toggle-label",
        feature !== null && typeof feature === "object" && typeof feature.label === "string"
          ? feature.label
          : String(feature?.key ?? ""),
      ),
    );
    if (feature !== null && typeof feature === "object") toggles.set(String(feature.key), checkbox);
    featureSection.append(row);
  }
  body.append(featureSection);

  return { model, keys, toggles };
}

/** "modelo: provider/id" for the header chip, or "modelo: —" before the catalog arrives. */
export function modelChipLabel(catalog) {
  const chosen = chosenModel(catalog);
  if (chosen === null || typeof chosen.provider !== "string") return "modelo: —";
  return `modelo: ${chosen.provider}/${chosen.id}`;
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

  // S-132: the header shows the current model; clicking it opens the same
  // picker as the Configuração area.
  const modelChip = document.createElement("button");
  modelChip.type = "button";
  modelChip.id = "model-chip";
  modelChip.className = "model-chip";
  modelChip.textContent = "modelo: —";
  modelChip.title = "escolher modelo";
  modelChip.addEventListener("click", () => {
    void showArea("config");
  });
  const headerElement = document.querySelector("header");
  if (headerElement !== null) headerElement.insertBefore(modelChip, connection);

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
      const rendered = renderMessage(state.messages[index], document);
      conversation.append(rendered.element);
      lastElement = rendered.element;
      lastBody = rendered.body;
    }
    renderedMessages = state.messages.length;

    const last = state.messages[state.messages.length - 1];
    if (last !== undefined && lastBody !== null && lastElement !== null) {
      renderMessageBody(lastBody, last, document);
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

  const areasNav = document.createElement("nav");
  areasNav.id = "areas";
  areasNav.className = "areas";
  areasNav.setAttribute("aria-label", "áreas do Learning_OS");
  const areasHeading = document.createElement("h2");
  areasHeading.textContent = "Áreas";
  areasNav.append(areasHeading);

  const areaPanel = document.createElement("section");
  areaPanel.id = "area-view";
  areaPanel.className = "area-view";
  areaPanel.hidden = true;
  const areaHeading = document.createElement("h2");
  areaHeading.id = "area-title";
  const areaBody = document.createElement("div");
  areaBody.className = "area-body";
  const areaActions = document.createElement("div");
  areaActions.className = "area-actions";
  areaPanel.append(areaHeading, areaBody, areaActions);

  const main = document.querySelector("main");
  if (main !== null) {
    main.insertBefore(areasNav, main.firstChild);
    main.insertBefore(areaPanel, conversation);
  }

  const menuButtons = [];
  const activate = (id) => {
    for (const entry of menuButtons) entry.button.classList.toggle("active", entry.id === id);
  };

  const showConversation = () => {
    areaPanel.hidden = true;
    conversation.hidden = false;
    form.hidden = conversation.classList.contains("exam-active");
    activate("conversation");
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
      areaBody.replaceChildren(element("p", "toast error", `falha ao carregar a configuração: ${String(error)}`));
    }
  };

  /** S-133: the tab bar and every payload come from `/api/view/provas.<tab>`. */
  const showProvasArea = async (viewId, id) => {
    conversation.hidden = true;
    areaPanel.hidden = false;
    areaHeading.textContent = AREAS.find((entry) => entry.id === "provas")?.label ?? "Provas e concursos";
    areaBody.replaceChildren(element("p", "area-note", "carregando…"));
    areaActions.replaceChildren();
    activate("provas");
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
      areaBody.replaceChildren(element("p", "toast error", `falha ao carregar a área: ${String(error)}`));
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

  const showArea = async (area) => {
    const label = AREAS.find((entry) => entry.id === area)?.label ?? area;
    conversation.hidden = true;
    areaPanel.hidden = false;
    areaHeading.textContent = label;
    areaBody.replaceChildren(element("p", "area-note", "carregando…"));
    areaActions.replaceChildren();
    activate(area);
    if (area === "config") {
      await showConfigArea();
      return;
    }
    if (area === "provas") {
      await showProvasArea("provas.perfis");
      return;
    }
    try {
      const response = await fetch(`/api/view/${encodeURIComponent(area)}`, {
        headers: { "X-Learning-OS-Token": token },
      });
      if (!response.ok) throw new Error(`vista ${response.status}`);
      const view = await response.json();
      renderAreaView(view, areaBody, areaActions, (command) => void send(command), loadMap);
    } catch (error) {
      areaBody.replaceChildren(element("p", "toast error", `falha ao carregar a área: ${String(error)}`));
    }
  };

  const addMenuButton = (id, label) => {
    const button = document.createElement("button");
    button.type = "button";
    button.className = "area-button";
    button.textContent = label;
    button.addEventListener("click", () => {
      if (id === "conversation") showConversation();
      else void showArea(id);
    });
    menuButtons.push({ id, button });
    areasNav.append(button);
  };

  addMenuButton("conversation", "Conversa");
  for (const area of AREAS) addMenuButton(area.id, area.label);
  activate("conversation");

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
