/**
 * S-142 — the Percursos area.
 *
 * The target lists per discipline, the courses and the prerequisite map. The
 * map SVG uses the design tokens (`var(--accent)`, `var(--muted)`, …) so it
 * follows the light/dark theme without a second palette.
 */

const SESSION_SUFFIX =
  typeof window === "undefined" || typeof window.location?.href !== "string"
    ? ""
    : (new URL(window.location.href).searchParams.get("t") ?? "");
const FILTER_SUFFIX = SESSION_SUFFIX.length > 0 ? `?t=${encodeURIComponent(SESSION_SUFFIX)}` : "";
const { disciplineFilter, selectedDiscipline, disciplineHash } = await import(
  `../discipline-filter.js${FILTER_SUFFIX}`
);
const ui = await import(`../ui.js${FILTER_SUFFIX}`);

function element(tag, className, text) {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text !== undefined) node.textContent = text;
  return node;
}

function currentHash() {
  return typeof window === "undefined" ? "" : (window.location?.hash ?? "");
}

function setHash(hash) {
  if (typeof window !== "undefined" && window.location !== undefined) window.location.hash = hash;
}

/** S-197/S-200 — the exact command the control sends, as the map spells it. */
function markCommand(node, command) {
  if (typeof command === "string" && command.trim().length > 0) {
    node.setAttribute("data-command", command.trim().replace(/^\/+/u, ""));
  }
  return node;
}

function commandButton(documentRef, label, command, onClick) {
  return markCommand(
    ui.button(documentRef, {
      label,
      className: "area-action",
      onClick,
    }),
    command,
  );
}

function actionButton(action, onCommand) {
  const node = ui.button(document, {
    label: action.label,
    className: "area-action",
    onClick: () => onCommand(action.command),
  });
  if (typeof action.command === "string" && action.command.trim().length > 0) {
    const first = action.command.trim().replace(/^\/+/, "").split(/\s+/u)[0] ?? "";
    node.setAttribute("data-command", first);
  }
  return node;
}

function appendActions(container, actions, onCommand) {
  for (const action of actions ?? []) {
    if (action !== null && typeof action === "object" && typeof action.command === "string") {
      container.append(actionButton(action, onCommand));
    }
  }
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

function renderGroups(view, container, selected, onCommand, loadMap) {
  const groups = (view.disciplines ?? []).filter((group) => selected === null || group.name === selected);
  for (const group of groups) {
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
    container.append(section);
  }

  const courses = (view.courses ?? []).filter((course) => selected === null || course.discipline === selected);
  if (courses.length > 0) {
    const section = element("section", "area-group");
    section.append(element("h3", undefined, "Percursos"));
    for (const course of courses) {
      const card = element("article", "course");
      card.append(element("div", "course-title", `${course.title} (${course.discipline})`));
      card.append(element("div", "area-note", course.targets.map((target) => target.targetId).join(" · ")));
      const buttons = element("span", "target-actions");
      appendActions(buttons, course.actions, onCommand);
      card.append(buttons);
      if (typeof loadMap === "function") {
        const holder = element("div", "course-map");
        holder.append(
          ui.loading(document, {
            label: "carregando mapa…",
            onRetry: () => void loadMap(course.courseId, holder, onCommand),
          }),
        );
        card.append(holder);
        void loadMap(course.courseId, holder, onCommand);
      }
      section.append(card);
    }
    container.append(section);
  }

  if (groups.length === 0 && courses.length === 0) {
    container.append(element("p", "area-note", "nenhum percurso nesta disciplina."));
  }
}

/**
 * S-200 — "Começar o próximo alvo" for the chosen course, plus the read-only
 * phase routes. `/route` stays terminal-only (S-197): no control sets a route.
 */
function renderCourseStart(view, body, onCommand, discipline = null, documentRef = globalThis.document) {
  const section = element("section", "percursos-start");
  section.append(element("h2", "area-section-title", "Começar"));

  const courses = (Array.isArray(view.courses) ? view.courses : []).filter(
    (course) => discipline === null || course.discipline === discipline,
  );
  const select = ui.select(documentRef, { className: "select percursos-course", ariaLabel: "Percurso" });
  for (const course of courses) {
    const option = element("option", undefined, `${course.title} (${course.discipline})`);
    option.value = course.courseId;
    select.append(option);
  }
  if (courses.length > 0) select.value = courses[0].courseId;
  section.append(ui.field(documentRef, { label: "Percurso", control: select }));
  section.append(
    commandButton(documentRef, "Começar o próximo alvo", "/next", () => {
      if (typeof onCommand !== "function") return;
      const courseId = typeof select.value === "string" ? select.value : "";
      onCommand(courseId === "" ? "/next" : `/next --course ${courseId}`);
    }),
  );

  const chosenDiscipline = selectedDiscipline(currentHash());
  section.append(
    commandButton(documentRef, "Sugerir relações", "/map suggest", () => {
      if (typeof onCommand !== "function") return;
      onCommand(chosenDiscipline === null ? "/map suggest" : `/map suggest ${chosenDiscipline}`);
    }),
  );
  section.append(
    commandButton(documentRef, "Relações aprovadas", "/map relations", () => {
      if (typeof onCommand === "function") onCommand("/map relations");
    }),
  );

  const routes = Array.isArray(view.routes) ? view.routes : [];
  if (routes.length > 0) {
    const details = element("details", "percursos-routes");
    details.append(element("summary", undefined, "Rota por fase (somente leitura)"));
    const list = element("ul", "percursos-route-list");
    for (const route of routes) {
      list.append(
        element(
          "li",
          "percursos-route",
          `${route.phase} → ${route.model}${route.thinking === null ? "" : ` (${route.thinking})`}`,
        ),
      );
    }
    details.append(list);
    section.append(details);
  }

  body.append(section);
}

export function renderDisciplines(view, body, onCommand, loadMap) {
  const disciplines = [...new Set((view.disciplines ?? []).map((group) => group.name))];
  const wanted = selectedDiscipline(currentHash());
  let selected = wanted !== null && disciplines.includes(wanted) ? wanted : null;
  const documentRef = body.ownerDocument ?? globalThis.document;

  const start = element("div", "percursos-start-host");
  const groups = element("div", "discipline-groups");
  const paint = () => {
    start.replaceChildren();
    renderCourseStart(view, start, onCommand, selected, documentRef);
    groups.replaceChildren();
    renderGroups(view, groups, selected, onCommand, loadMap);
  };

  body.append(
    disciplineFilter(document, disciplines, selected, (choice) => {
      selected = choice;
      setHash(disciplineHash(currentHash(), choice));
      paint();
    }),
  );
  body.append(start);
  body.append(groups);
  paint();
}
