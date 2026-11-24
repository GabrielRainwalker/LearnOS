/**
 * Learning_OS web page (S-111): view-model reducer, minimal markdown and the
 * browser wiring. It is a plain ES module with no build step and no framework.
 *
 * The page renders what Pi emits. It never computes pedagogical state: widget
 * lines and status come from the extension's `setWidget`/`setStatus` calls, and
 * message text is inserted with `textContent`, never as HTML.
 */

const MAX_TOASTS = 5;

/** The side menu (S-112). Each id is also the `/api/view/<area>` suffix. */
export const AREAS = [
  { id: "disciplines", label: "Disciplinas e percursos" },
  { id: "library", label: "Biblioteca" },
  { id: "progress", label: "Progresso" },
  { id: "reviews", label: "Revisões" },
];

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

function element(tag, className, text) {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text !== undefined) node.textContent = text;
  return node;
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

  const showArea = async (area) => {
    const label = AREAS.find((entry) => entry.id === area)?.label ?? area;
    conversation.hidden = true;
    areaPanel.hidden = false;
    areaHeading.textContent = label;
    areaBody.replaceChildren(element("p", "area-note", "carregando…"));
    areaActions.replaceChildren();
    activate(area);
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
