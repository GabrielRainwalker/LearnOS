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
const { selectedDiscipline, disciplineHash, disciplineFilter } = await import(
  `../discipline-filter.js${FILTER_SUFFIX}`
);
const ui = await import(`../ui.js${FILTER_SUFFIX}`);

/** S-226 — the per-browser "Mostrar exemplos" switch. */
export const EXAMPLES_KEY = "learning-os.percursos.mostrar-exemplos";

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

/** S-197/S-200 — the command key the map spells, as `data-command`. */
function markCommand(node, command) {
  if (typeof command === "string" && command.trim().length > 0) {
    node.setAttribute("data-command", command.trim().replace(/^\/+/u, ""));
  }
  return node;
}

/** A control's `data-command` is the map key: the first token of its command. */
function markActionCommand(node, command) {
  if (typeof command === "string" && command.trim().length > 0) {
    const first = command.trim().replace(/^\/+/, "").split(/\s+/u)[0] ?? "";
    if (first.length > 0) node.setAttribute("data-command", first);
  }
  return node;
}

function storageOf(documentRef) {
  try {
    return documentRef?.defaultView?.localStorage ?? globalThis.window?.localStorage ?? globalThis.localStorage ?? null;
  } catch {
    return null;
  }
}

function readExamples(storage) {
  try {
    return storage?.getItem(EXAMPLES_KEY) === "1";
  } catch {
    return false;
  }
}

function writeExamples(storage, on) {
  try {
    storage?.setItem(EXAMPLES_KEY, on ? "1" : "0");
  } catch {
    // A browser with storage disabled still toggles for this render.
  }
}
const SVG_NS = "http://www.w3.org/2000/svg";
const MAP_MARK_GLYPH = { met: "✓", open: "·", gap: "⚠" };
const MAP_MARK_COLOR = { met: "var(--accent)", open: "var(--muted)", gap: "var(--warning)" };
const MAP_NODE_WIDTH = 190;
const MAP_NODE_HEIGHT = 56;
let mapArrowId = 0;

const ROUTE_PHASE_LABELS = {
  Target: "ler o material",
  Input: "responder a pergunta",
  ClosedAttempt: "responder a pergunta",
  Diagnose: "responder a pergunta",
  Intervene: "responder a pergunta",
  Vary: "tentar outra versão da pergunta",
  ModelSelect: "tentar outra versão da pergunta",
  Gate: "seguir para o próximo",
  Schedule: "revisar mais tarde",
  Advance: "seguir para o próximo objetivo",
  Prerequisite: "estudar o pré-requisito",
};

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

function markOf(line) {
  if (line?.mark === "met") return "met";
  if (line?.mark === "blocked" || typeof line?.blockedBy === "string") return "blocked";
  return "open";
}

function markLabelOf(line, mark) {
  if (typeof line?.markLabel === "string" && line.markLabel.trim().length > 0) return line.markLabel;
  if (mark === "met") return "cumprido";
  if (mark === "blocked") {
    const blockedBy = typeof line?.blockedBy === "string" ? line.blockedBy.trim() : "";
    return blockedBy.length > 0 ? `bloqueado por ${blockedBy}` : "bloqueado";
  }
  return "em andamento";
}

function fallbackTargetLine(raw) {
  const mark = markOf(raw);
  const targetId = typeof raw?.targetId === "string" ? raw.targetId : "";
  const actions =
    Array.isArray(raw?.actions) && raw.actions.length > 0
      ? raw.actions
      : targetId.length > 0
        ? [{ label: "estudar", command: `/study ${targetId}` }]
        : [];
  return {
    targetId,
    statement: typeof raw?.statement === "string" ? raw.statement : "",
    mark,
    markLabel: markLabelOf(raw, mark),
    blockedBy: typeof raw?.blockedBy === "string" ? raw.blockedBy : null,
    actions,
  };
}

function fallbackCard(raw, options = {}) {
  const targets = (Array.isArray(raw?.targets) ? raw.targets : []).map(fallbackTargetLine);
  const met = targets.filter((line) => line.mark === "met").length;
  const nextLine =
    targets.find((line) => line.mark === "open") ?? targets.find((line) => line.mark === "blocked") ?? null;
  return {
    courseId: String(raw?.courseId ?? ""),
    title: String(raw?.title ?? raw?.discipline ?? ""),
    discipline: String(raw?.discipline ?? ""),
    rawDiscipline: String(raw?.discipline ?? ""),
    demo: raw?.demo === true,
    materialPath: raw?.materialPath === true || options.materialPath === true,
    met,
    total: targets.length,
    nextTarget:
      nextLine === null ? null : { targetId: nextLine.targetId, statement: nextLine.statement, mark: nextLine.mark },
    targets,
    actions: Array.isArray(raw?.actions) ? raw.actions : [],
  };
}

/** Old fixture payloads (disciplines/courses only) still render cards. */
function fallbackCards(view) {
  const cards = [];
  const courses = Array.isArray(view.courses) ? view.courses : [];
  for (const course of courses) cards.push(fallbackCard(course));
  if (cards.length === 0 && Array.isArray(view.disciplines)) {
    for (const group of view.disciplines) {
      const targets = Array.isArray(group?.targets) ? group.targets : [];
      if (targets.length === 0) continue;
      const label = String(group?.name ?? "");
      cards.push(
        fallbackCard(
          {
            courseId: label,
            title: label,
            discipline: label,
            targets,
            actions: [],
          },
          { materialPath: true },
        ),
      );
    }
  }
  return cards;
}

function renderCard(card, documentRef, onCommand, options = {}) {
  const article = element("article", "card percursos-card");
  const targets = (Array.isArray(card?.targets) ? card.targets : []).map(fallbackTargetLine);
  const met = Number.isFinite(Number(card?.met))
    ? Number(card.met)
    : targets.filter((line) => line.mark === "met").length;
  const total = Number.isFinite(Number(card?.total)) ? Number(card.total) : targets.length;

  const head = element("div", "card__head");
  head.append(element("h3", "card__title", String(card?.title ?? "")));
  if (options.example === true) {
    head.append(ui.chip(documentRef, { label: "exemplo", className: "percursos-example-tag" }));
  }
  article.append(head);

  const discipline = String(card?.discipline ?? "");
  if (discipline.length > 0 && discipline !== String(card?.title ?? "")) {
    article.append(element("p", "kicker percursos-card-discipline", discipline));
  }

  article.append(
    ui.progressBar(documentRef, {
      value: total > 0 ? met / total : 0,
      detail: `${met}/${total} objetivos`,
      className: "percursos-progress",
    }),
  );

  const next = card?.nextTarget ?? null;
  const nextStatement =
    typeof next?.statement === "string" && next.statement.trim().length > 0
      ? next.statement
      : total === 0
        ? "percurso sem objetivos definidos"
        : met === total
          ? "todos os objetivos cumpridos"
          : "próximo objetivo em andamento";
  const nextBlock = element("div", "percursos-next");
  nextBlock.append(
    element("span", "kicker percursos-next-label", "Próximo"),
    element("p", "percursos-next-statement", nextStatement),
  );

  const actions = element("div", "percursos-card-actions");
  const courseId = typeof card?.courseId === "string" ? card.courseId.trim() : "";
  const nextCommand = courseId.length > 0 ? `/next --course ${courseId}` : "/next";
  const primary = ui.button(documentRef, {
    label: "Começar o próximo",
    kind: "primary",
    className: "area-action percursos-next-action",
    onClick: () => {
      if (typeof onCommand === "function") onCommand(nextCommand);
    },
  });
  markActionCommand(primary, nextCommand);
  actions.append(primary);

  for (const action of Array.isArray(card?.actions) ? card.actions : []) {
    if (action === null || typeof action !== "object" || typeof action.command !== "string") continue;
    const node = ui.button(documentRef, {
      label: String(action.label ?? "abrir"),
      kind: "quiet",
      className: "area-action percursos-card-action",
      onClick: () => {
        if (typeof onCommand === "function") onCommand(action.command);
      },
    });
    markActionCommand(node, action.command);
    actions.append(node);
  }
  nextBlock.append(actions);
  article.append(nextBlock);

  const details = element("details", "percursos-targets");
  details.open = false;
  details.append(element("summary", undefined, "ver todos os objetivos"));
  const list = element("ul", "rule-list percursos-target-list");
  list.hidden = true;
  details.addEventListener("toggle", () => {
    list.hidden = details.open !== true;
  });
  for (const target of targets) {
    const item = element("li", "percursos-target");
    item.append(element("span", "percursos-target-statement", String(target.statement ?? "")));
    item.append(element("span", "sep", " "));
    item.append(element("span", `percursos-target-mark ${target.mark}`, String(target.markLabel ?? "")));
    item.append(element("span", "sep", " "));
    const studyAction = (Array.isArray(target.actions) ? target.actions : []).find(
      (action) => action !== null && typeof action === "object" && typeof action.command === "string",
    );
    const studyCommand =
      typeof studyAction?.command === "string" && studyAction.command.trim().length > 0
        ? studyAction.command
        : target.targetId.length > 0
          ? `/study ${target.targetId}`
          : "";
    const study = ui.button(documentRef, {
      label: "estudar",
      kind: "quiet",
      className: "area-action percursos-study-action",
      onClick: () => {
        if (typeof onCommand === "function" && studyCommand.length > 0) onCommand(studyCommand);
      },
    });
    markActionCommand(study, studyCommand);
    item.append(study);
    list.append(item);
  }
  details.append(list);
  article.append(details);

  const technical = element("details", "percursos-technical technical-entries");
  technical.open = false;
  technical.setAttribute("data-technical", "");
  technical.append(element("summary", undefined, "Detalhes técnicos"));
  for (const target of targets) {
    if (typeof target.targetId === "string" && target.targetId.trim().length > 0) {
      technical.append(element("span", "percursos-technical-id", target.targetId));
    }
  }
  article.append(technical);

  return article;
}

function emptyState() {
  const wrapper = element("div", "percursos-empty");
  wrapper.append(element("p", "area-note", "nenhum percurso nesta disciplina."));
  const link = element("a", "area-action percursos-empty-action", "abrir biblioteca");
  link.href = "#/biblioteca";
  link.setAttribute("href", "#/biblioteca");
  wrapper.append(link);
  return wrapper;
}

const RELATION_KIND_LABEL = {
  prerequisite: "pré-requisito",
  deepening: "aprofundamento",
  application: "aplicação",
};

function relationActions(documentRef, onCommand, selectedNow) {
  const actions = element("div", "percursos-relation-actions");
  const suggest = ui.button(documentRef, {
    label: "Sugerir relações",
    className: "area-action",
    onClick: () => {
      if (typeof onCommand !== "function") return;
      const selected = selectedNow();
      onCommand(selected === null ? "/map suggest" : `/map suggest ${selected}`);
    },
  });
  markCommand(suggest, "/map suggest");
  const relations = ui.button(documentRef, {
    label: "Relações aprovadas",
    className: "area-action",
    onClick: () => {
      if (typeof onCommand === "function") onCommand("/map relations");
    },
  });
  markCommand(relations, "/map relations");
  actions.append(suggest, relations);
  return actions;
}

function relationsSection(documentRef, onCommand, selectedNow, rawRelations, examplesSwitch) {
  const switchHost = element("div", "percursos-examples");
  switchHost.append(examplesSwitch);
  const relations = (Array.isArray(rawRelations) ? rawRelations : []).filter(
    (relation) =>
      relation !== null &&
      typeof relation === "object" &&
      (relation.status === undefined || relation.status === "proposed" || relation.status === "approved"),
  );

  if (relations.length === 0) {
    const hidden = element("div", "percursos-relations-empty");
    hidden.hidden = true;
    hidden.append(switchHost, relationActions(documentRef, onCommand, selectedNow));
    return hidden;
  }

  const section = element("section", "percursos-relations");
  const heading = element("div", "percursos-relations-heading");
  heading.append(element("h2", "card__title percursos-relations-title", "Relações entre conceitos"), switchHost);
  section.append(heading);

  const list = element("ul", "rule-list percursos-relations-list");
  for (const relation of relations) {
    const item = element("li", "percursos-relation");
    const from = String(relation.fromStatement ?? relation.fromLabel ?? relation.from ?? "");
    const to = String(relation.toStatement ?? relation.toLabel ?? relation.to ?? "");
    item.append(element("span", "percursos-relation-path", `${from} → ${to}`));
    if (typeof relation.kind === "string" && relation.kind.length > 0) {
      item.append(
        element("span", "sep", " · "),
        element("span", "percursos-relation-kind", RELATION_KIND_LABEL[relation.kind] ?? relation.kind),
      );
    }
    if (typeof relation.justification === "string" && relation.justification.length > 0) {
      item.append(
        element("span", "sep", " · "),
        element("span", "percursos-relation-justification", relation.justification),
      );
    }
    list.append(item);
  }
  section.append(list, relationActions(documentRef, onCommand, selectedNow));
  return section;
}

function routesSection(view) {
  const routes = Array.isArray(view.routes) ? view.routes : [];
  if (routes.length === 0) return null;
  const details = element("details", "percursos-routes");
  details.open = false;
  details.append(element("summary", undefined, "Rota por etapa da sessão (somente leitura)"));
  const list = element("ul", "percursos-route-list");
  for (const route of routes) {
    const phase = ROUTE_PHASE_LABELS[route.phase] ?? "etapa da sessão";
    list.append(
      element(
        "li",
        "percursos-route",
        `${phase} → ${route.model}${route.thinking === null || route.thinking === undefined ? "" : ` (${route.thinking})`}`,
      ),
    );
  }
  details.append(list);
  return details;
}

/**
 * S-226 — one card per course or material path, the relations section, the
 * read-only routes and the "Mostrar exemplos" switch kept in localStorage.
 */
export function renderDisciplines(view, body, onCommand, loadMap) {
  const documentRef = body.ownerDocument ?? globalThis.document;
  const storage = storageOf(documentRef);
  let examplesOn = readExamples(storage);

  const disciplineNames = [
    ...new Set(
      [
        ...(Array.isArray(view.disciplines) ? view.disciplines : []).map((group) => group?.name),
        ...(Array.isArray(view.cards) ? view.cards : []).map((card) => card?.discipline),
        ...(Array.isArray(view.examples) ? view.examples : []).map((card) => card?.discipline),
        ...(Array.isArray(view.courses) ? view.courses : []).map((course) => course?.discipline),
      ].filter((name) => typeof name === "string" && name.trim().length > 0),
    ),
  ];

  const wanted = selectedDiscipline(currentHash());
  let selected = wanted !== null && disciplineNames.includes(wanted) ? wanted : null;

  const filterHost = element("div", "percursos-filter");
  filterHost.append(
    disciplineFilter(documentRef, disciplineNames, selected, (value) => {
      selected = value === null ? null : value;
      setHash(disciplineHash(currentHash(), selected));
      paint();
    }),
  );

  const cardsHost = element("div", "percursos-cards");
  const routes = routesSection(view);

  const examplesSwitch = ui.switchControl(documentRef, {
    label: "Mostrar exemplos",
    checked: examplesOn,
    className: "percursos-examples-switch",
    onChange: (checked) => {
      examplesOn = checked === true;
      writeExamples(storage, examplesOn);
      paint();
    },
  });
  const relations = relationsSection(
    documentRef,
    onCommand,
    () => selected,
    Array.isArray(view.relations) ? view.relations : [],
    examplesSwitch,
  );

  const matches = (card) => selected === null || card?.discipline === selected || card?.rawDiscipline === selected;

  const paint = () => {
    cardsHost.replaceChildren();
    const baseCards = Array.isArray(view.cards) ? view.cards : fallbackCards(view);
    const realCards = baseCards.filter(matches);
    const examples = examplesOn ? (Array.isArray(view.examples) ? view.examples : []).filter(matches) : [];
    for (const card of realCards) cardsHost.append(renderCard(card, documentRef, onCommand));
    for (const card of examples) {
      cardsHost.append(renderCard(card, documentRef, onCommand, { example: true }));
    }
    if (realCards.length === 0 && examples.length === 0) {
      cardsHost.append(emptyState());
    }
  };

  body.append(filterHost, cardsHost, relations);
  if (routes !== null) body.append(routes);

  // S-200/S-265 — the old course selector stays hidden as an accessible
  // fallback; it uses the same chips/listbox controls, never a native select.
  const courses = Array.isArray(view.courses) ? view.courses : [];
  if (courses.length > 0) {
    const legacy = element("div", "percursos-legacy");
    legacy.hidden = true;
    let chosenCourseId = String(courses[0]?.courseId ?? "");
    const courseItems = courses.map((course) => ({
      value: String(course?.courseId ?? ""),
      label: String(course?.title ?? ""),
    }));
    if (courseItems.length > 7) {
      const control = ui.listbox(documentRef, {
        label: "Percurso",
        items: courseItems,
        value: chosenCourseId,
        className: "percursos-course",
        onChange: (value) => {
          chosenCourseId = String(value ?? "");
        },
      });
      legacy.append(control.element);
    } else {
      const control = ui.choiceChips(documentRef, {
        items: courseItems,
        value: chosenCourseId,
        ariaLabel: "Percurso",
        className: "percursos-course",
        onChange: (value) => {
          chosenCourseId = String(value ?? "");
        },
      });
      legacy.append(element("span", "percursos-course-caption", "Percurso"), control.element);
    }
    const oldNext = ui.button(documentRef, {
      label: "Começar o próximo objetivo",
      className: "area-action percursos-legacy-next",
      onClick: () => {
        if (typeof onCommand !== "function") return;
        onCommand(chosenCourseId === "" ? "/next" : `/next --course ${chosenCourseId}`);
      },
    });
    markActionCommand(oldNext, "/next");
    legacy.append(oldNext);
    body.append(legacy);
  }

  paint();
  void loadMap;
}
