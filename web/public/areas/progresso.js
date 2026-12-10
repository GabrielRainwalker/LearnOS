/**
 * S-151 — the Progresso area: Tudo, Estudo, Concursos, Provas and Mapa.
 *
 * Tudo stacks the other four as collapsed `<details>`; each specialised tab
 * paints one of them. Every number comes from the read-only view payload (or
 * from `/api/view/map` for the drawing); the page never calls the model and
 * never writes state. The category progress is evidence, not a grade.
 */

const SESSION_TOKEN =
  typeof window === "undefined" || typeof window.location?.href !== "string"
    ? ""
    : (new URL(window.location.href).searchParams.get("t") ?? "");
const MODULE_SUFFIX = SESSION_TOKEN.length > 0 ? `?t=${encodeURIComponent(SESSION_TOKEN)}` : "";
const ui = await import(`../ui.js${MODULE_SUFFIX}`);

const TABS = [
  { id: "tudo", label: "Tudo", hash: "#/progresso" },
  { id: "estudo", label: "Estudo", hash: "#/progresso/estudo" },
  { id: "concursos", label: "Concursos", hash: "#/progresso/concursos" },
  { id: "provas", label: "Provas", hash: "#/progresso/provas" },
  { id: "mapa", label: "Mapa", hash: "#/progresso/mapa" },
];

const MARK_GLYPH = { met: "✓", open: "·", gap: "⚠" };
const MARK_STATE = { met: "dominado", open: "não visto", gap: "lacuna" };

function element(tag, className, text) {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text !== undefined) node.textContent = text;
  return node;
}

function appendList(title, lines) {
  const section = element("section", "area-group");
  section.append(element("h3", undefined, title));
  if (lines.length === 0) {
    section.append(element("p", "area-note", "nada registrado."));
    return section;
  }
  const list = element("ul", "area-list");
  for (const line of lines) list.append(element("li", undefined, line));
  section.append(list);
  return section;
}

function currentHash() {
  return typeof window === "undefined" ? "" : (window.location?.hash ?? "");
}

function queryParam(hash, name) {
  if (typeof hash !== "string") return null;
  const index = hash.indexOf("?");
  if (index === -1) return null;
  return new URLSearchParams(hash.slice(index + 1)).get(name);
}

/** `#/progresso/<tab>`; anything unknown is Tudo. */
function progressTab(hash) {
  const clean = typeof hash === "string" ? hash.split("?")[0] : "";
  const match = /^#\/progresso(?:\/([a-z]+))?$/.exec(clean);
  const tab = match?.[1] ?? "tudo";
  return TABS.some((entry) => entry.id === tab) ? tab : "tudo";
}

function percent(value) {
  const bounded = Number.isFinite(value) ? Math.max(0, Math.min(1, value)) : 0;
  return Math.round(bounded * 100);
}

function tabNav(active) {
  return ui.tabs(document, {
    items: TABS.map((tab) => ({ id: tab.id, label: tab.label, href: tab.hash, className: "progress-tab" })),
    active,
    ariaLabel: "Seções do progresso",
    className: "progress-tabs",
  });
}

function line(head, detail) {
  const row = element("li", "progress-line");
  row.append(element("span", "progress-line-head", head));
  // S-187 — head and detail must not run together ("Estudolivros").
  if (detail !== undefined) row.append(element("span", "sep", " "), element("span", "progress-line-detail", detail));
  return row;
}

function emptyNote(text) {
  return element("p", "area-note", text);
}

/* ---------------------------------------------------------------- Estudo -- */

function renderEstudo(books, container) {
  if (books.length === 0) {
    container.append(emptyNote("nenhum livro com capítulos."));
    return;
  }

  for (const book of books) {
    const card = element("article", "progress-book");
    card.append(element("h3", undefined, book.title ?? book.sourceId));
    const chapters = Array.isArray(book.chapters) ? book.chapters : [];
    card.append(element("p", "area-note", `${chapters.length} capítulos`));
    if (chapters.length === 0) {
      card.append(emptyNote("sem capítulos definidos."));
      container.append(card);
      continue;
    }

    const list = element("ul", "progress-chapters");
    for (const chapter of chapters) {
      const row = element("li", "progress-chapter");
      row.append(element("span", "chapter-title", `Cap. ${chapter.ord} · ${chapter.title}`));
      const categories = element("span", "chapter-categories");
      for (const category of ["reconhecer", "aplicar", "relacionar"]) {
        const progress = chapter.byCategory?.[category] ?? { met: 0, total: 0 };
        if (categories.children.length > 0) categories.append(element("span", "sep", " · "));
        categories.append(
          element("span", `chapter-category ${category}`, `${category} ${progress.met}/${progress.total}`),
        );
      }
      row.append(element("span", "sep", " "), categories);
      list.append(row);
    }
    card.append(list);
    container.append(card);
  }
}

/* ------------------------------------------------------------- Concursos -- */

function renderConcursos(concursos, container) {
  if (concursos.length === 0) {
    container.append(emptyNote("nenhum concurso cadastrado."));
    return;
  }

  for (const concurso of concursos) {
    const card = element("article", "progress-concurso");
    const head = element("div", "progress-concurso-head");
    head.append(element("h3", undefined, concurso.name ?? concurso.profileId));
    const detail = element("a", "progress-detail", "detalhar");
    detail.href = "#/concursos/progresso";
    head.append(detail);
    card.append(head);

    const objects = Array.isArray(concurso.objects) ? concurso.objects : [];
    const objectsSection = element("section", "progress-objects");
    objectsSection.append(element("h4", undefined, "Objetos do edital"));
    if (objects.length === 0) {
      objectsSection.append(emptyNote("edital sem objetos."));
    } else {
      const list = element("ul", "progress-object-list");
      for (const object of objects) list.append(line(object.label, `${object.met}/${object.total}`));
      objectsSection.append(list);
    }
    card.append(objectsSection);

    const simulations = Array.isArray(concurso.simulations) ? concurso.simulations : [];
    const simSection = element("section", "progress-simulations");
    simSection.append(element("h4", undefined, "Simulados"));
    if (simulations.length === 0) {
      simSection.append(emptyNote("nenhum simulado deste concurso."));
    } else {
      const list = element("ul", "progress-simulation-list");
      for (const simulation of simulations) {
        const date = String(simulation.submittedAt ?? "").slice(0, 10);
        list.append(line(`${date} · ${simulation.bankId}`, `${simulation.correct}/${simulation.total}`));
      }
      simSection.append(list);
    }
    card.append(simSection);
    container.append(card);
  }
}

/* ---------------------------------------------------------------- Provas -- */

function renderProvas(provas, container) {
  const skills = Array.isArray(provas?.skills) ? provas.skills : [];
  const banks = Array.isArray(provas?.banks) ? provas.banks : [];

  const skillsSection = element("section", "progress-skills");
  skillsSection.append(element("h3", undefined, "Desempenho em simulados por habilidade"));
  if (skills.length === 0) {
    skillsSection.append(emptyNote("sem questões de simulado respondidas."));
  } else {
    const list = element("ul", "progress-skill-list");
    for (const skill of skills) {
      const row = element("li", "progress-skill");
      row.append(element("span", "skill-name", skill.skill));
      row.append(element("span", "sep", " "), element("span", "skill-accuracy", `${percent(skill.accuracy)}%`));
      row.append(element("span", "sep", " "), element("span", "skill-answered", `${skill.answered} questões`));
      row.append(
        element("span", "sep", " "),
        element("span", "skill-trend", (skill.lastThree ?? []).map((value) => `${percent(value)}%`).join(" · ")),
      );
      list.append(row);
    }
    skillsSection.append(list);
  }
  container.append(skillsSection);

  const banksSection = element("section", "progress-banks");
  banksSection.append(element("h3", undefined, "Por banco"));
  if (banks.length === 0) {
    banksSection.append(emptyNote("sem simulados registrados."));
  } else {
    const list = element("ul", "progress-bank-list");
    for (const bank of banks) {
      const last = bank.last ?? { correct: 0, total: 0, at: "" };
      const best = bank.best ?? { correct: 0, total: 0 };
      list.append(
        line(
          `${bank.bankId} · ${bank.exams} simulados`,
          `último ${last.correct}/${last.total} · melhor ${best.correct}/${best.total}`,
        ),
      );
    }
    banksSection.append(list);
  }
  container.append(banksSection);
  container.append(
    element("p", "area-note", `${Number(provas?.examCount ?? 0)} simulados · mesmos números de /progress.`),
  );
}

/* ----------------------------------------------------------------- Mapa -- */

function treeStatement(nodes, targetId) {
  for (const node of Array.isArray(nodes) ? nodes : []) {
    if (node?.targetId === targetId) return node.statement ?? targetId;
    const found = treeStatement(node?.children, targetId);
    if (found !== null) return found;
  }
  return null;
}

function layoutPrerequisite(layout, targetId) {
  const edges = Array.isArray(layout?.edges) ? layout.edges : [];
  const parents = edges.filter((edge) => edge.kind === "prerequisite" && edge.to === targetId).map((edge) => edge.from);
  if (parents.length === 0) return null;
  const nodes = Array.isArray(layout?.nodes) ? layout.nodes : [];
  return parents.find((parent) => nodes.find((node) => node.targetId === parent)?.mark === "gap") ?? parents[0];
}

/**
 * The map panel for one selected concept: its state, the gaps the server listed
 * for it and the prerequisite to study first. A target that blocks mastery is
 * marked `gap` by the same rules `/map` uses.
 */
function renderConceptPanel(map, concept, layout, targetId) {
  const aside = element("aside", "concept-panel");
  aside.append(element("div", "concept-caption", "Conceito selecionado"));
  aside.append(element("h3", "concept-title", targetId));

  const node = (Array.isArray(layout?.nodes) ? layout.nodes : []).find((entry) => entry?.targetId === targetId);
  const mark = concept?.mark ?? node?.mark ?? "open";
  const state = MARK_STATE[mark] ?? MARK_STATE.open;
  const statement = concept?.statement ?? treeStatement(map?.tree, targetId);
  if (typeof statement === "string" && statement.length > 0) aside.append(element("p", "concept-statement", statement));
  aside.append(element("p", "concept-state", `estado: ${state}`));

  const gaps = Array.isArray(concept?.gaps) ? concept.gaps : [];
  if (gaps.length === 0) {
    aside.append(element("p", "area-note", "sem lacunas registradas."));
  } else {
    const list = element("ul", "concept-gaps");
    for (const gap of gaps) list.append(element("li", undefined, `${gap.skill} · ${gap.diagnosis}`));
    aside.append(element("h4", undefined, "Lacunas"), list);
  }

  const prerequisite = concept?.prerequisite ?? layoutPrerequisite(layout, targetId);
  if (typeof prerequisite === "string" && prerequisite.length > 0) {
    const link = element("a", "area-action primary", `Estudar ${prerequisite} primeiro`);
    link.href = "#/estudar";
    aside.append(link);
  }
  return aside;
}

function renderMapNodes(layout, selectedId, onSelect) {
  const container = element("div", "concept-map");
  container.setAttribute("role", "group");
  container.setAttribute("aria-label", "mapa de conceitos");

  const nodes = Array.isArray(layout?.nodes) ? layout.nodes : [];
  for (const node of nodes) {
    const item = ui.button(document, {
      label: `${MARK_GLYPH[node.mark] ?? MARK_GLYPH.open} ${node.targetId}`,
      className: `concept-node ${node.mark}${node.targetId === selectedId ? " selected" : ""}`,
      onClick: () => onSelect(node.targetId),
    });
    item.setAttribute("data-target", node.targetId);
    item.setAttribute("aria-pressed", String(node.targetId === selectedId));
    item.setAttribute("style", `left: ${Number(node.x ?? 0)}px; top: ${Number(node.y ?? 0)}px`);
    container.append(item);
  }
  if (nodes.length === 0) container.append(emptyNote("mapa sem conceitos."));
  return container;
}

const RELATION_KIND_LABEL = {
  prerequisite: "pré-requisito",
  deepening: "aprofundamento",
  application: "aplicação",
};

/** Top-level `relations` plus the ones a concept may carry; one line per id. */
function gatherRelations(view) {
  const direct = Array.isArray(view?.relations) ? view.relations : [];
  const nested = Array.isArray(view?.concepts)
    ? view.concepts.flatMap((concept) => (Array.isArray(concept?.relations) ? concept.relations : []))
    : [];
  const byId = new Map();
  for (const relation of [...direct, ...nested]) {
    if (relation?.relationId !== undefined && !byId.has(relation.relationId)) byId.set(relation.relationId, relation);
  }
  return [...byId.values()].filter(
    (relation) => relation.status === undefined || relation.status === "proposed" || relation.status === "approved",
  );
}

/**
 * S-169 — proposed relations are dashed and carry Aceitar/Recusar; approved
 * prerequisites are solid. A relation without a quote says "sem citação".
 */
function renderRelations(relations, onCommand) {
  if (relations.length === 0) return null;

  const section = element("section", "concept-relations");
  section.append(element("h3", undefined, "Relações"));
  const list = element("ul", "relation-list");

  for (const relation of relations) {
    const status = relation.status === "approved" ? "approved" : "proposed";
    const line = element("li", `concept-relation ${status} ${status === "proposed" ? "dashed" : "solid"}`);
    line.setAttribute("data-relation", relation.relationId);
    line.setAttribute("data-status", status);
    line.setAttribute("style", `border-style: ${status === "proposed" ? "dashed" : "solid"}`);
    if (line.style !== undefined) line.style.borderStyle = status === "proposed" ? "dashed" : "solid";

    line.append(element("span", "relation-path", `${relation.from} → ${relation.to}`));
    line.append(
      element("span", "sep", " "),
      element("span", "relation-kind", RELATION_KIND_LABEL[relation.kind] ?? relation.kind),
    );
    line.append(element("span", "sep", " "), element("span", "relation-justification", relation.justification ?? ""));
    if (typeof relation.quote === "string" && relation.quote.length > 0) {
      const locator = typeof relation.locator === "string" ? ` (${relation.locator})` : "";
      line.append(element("span", "sep", " "), element("span", "relation-quote", `«${relation.quote}»${locator}`));
    } else {
      line.append(element("span", "sep", " "), element("span", "relation-quote", "sem citação"));
    }

    if (status === "proposed" && typeof onCommand === "function") {
      const accept = ui.button(document, {
        label: "Aceitar",
        className: "relation-action accept",
        onClick: () => onCommand(`/map relations approve ${relation.relationId}`),
      });
      const reject = ui.button(document, {
        label: "Recusar",
        className: "relation-action reject",
        onClick: () => onCommand(`/map relations reject ${relation.relationId}`),
      });
      line.append(accept, reject);
    }
    list.append(line);
  }

  section.append(list);
  return section;
}

function paintMap(container, map, view, selected, onCommand) {
  container.replaceChildren();
  const layout = map?.layout ?? { nodes: [], edges: [] };
  const concepts = Array.isArray(view?.concepts) ? view.concepts : [];
  let selectedId = selected;

  const paint = () => {
    container.replaceChildren();
    const wrap = element("div", "concept-map-wrap");
    const mapColumn = element("section", "concept-map-column");
    mapColumn.append(
      renderMapNodes(layout, selectedId, (targetId) => {
        selectedId = targetId;
        paint();
      }),
    );
    wrap.append(mapColumn);

    if (selectedId !== null) {
      const concept = concepts.find((entry) => entry.targetId === selectedId);
      wrap.append(renderConceptPanel(map, concept, layout, selectedId));
    } else {
      const aside = element("aside", "concept-panel");
      aside.append(element("p", "area-note", "selecione um conceito para ver o estado, as lacunas e o pré-requisito."));
      wrap.append(aside);
    }

    const relations = renderRelations(gatherRelations(view), onCommand);
    if (relations !== null) wrap.append(relations);
    container.append(wrap);
  };
  paint();
}

async function fetchMap(courseId) {
  const response = await fetch(`/api/view/map?course=${encodeURIComponent(courseId)}`, {
    headers: { "X-Learning-OS-Token": SESSION_TOKEN },
  });
  if (!response.ok) throw new Error(`mapa ${response.status}`);
  return response.json();
}

function mountMap(container, view, deps, onCommand) {
  if (deps?.map !== undefined) {
    paintMap(container, deps.map, view, deps.selected ?? null, onCommand);
    return;
  }
  const courses = Array.isArray(view?.mapCourses) ? view.mapCourses : [];
  if (courses.length === 0) {
    container.append(emptyNote("nenhum percurso no catálogo para desenhar o mapa."));
    return;
  }
  const requested = queryParam(currentHash(), "course");
  const course = courses.find((entry) => entry.courseId === requested) ?? courses[0];
  container.append(
    ui.loading(document, { label: "carregando mapa…", onRetry: () => mountMap(container, view, deps, onCommand) }),
  );
  if (typeof deps?.loadMap === "function") {
    deps.loadMap(course.courseId).then(
      (map) => {
        paintMap(container, map, view, null, onCommand);
      },
      () => {
        container.replaceChildren(emptyNote("mapa indisponível."));
      },
    );
    return;
  }
  fetchMap(course.courseId).then(
    (map) => {
      paintMap(container, map, view, null, onCommand);
    },
    () => {
      container.replaceChildren(emptyNote("mapa indisponível."));
    },
  );
}

function renderMapa(view, container, deps, onCommand) {
  mountMap(container, view, deps, onCommand);
}

/* -------------------------------------------------------------- Tudo -- */

function section(title, detail, render) {
  const box = element("details", "progress-section");
  box.open = false;
  const summary = element("summary", "progress-section-summary");
  const heading = element("span", "progress-section-heading");
  heading.append(element("span", "progress-section-title", title));
  // S-187 — a title and a muted subtitle, never "Estudolivros e capítulos".
  if (detail !== undefined)
    heading.append(element("span", "sep", " "), element("span", "progress-section-detail", detail));
  summary.append(heading);
  box.append(summary);
  const content = element("div", "progress-section-body");
  render(content);
  box.append(content);
  return box;
}

function renderTudo(view, body, deps, onCommand) {
  const estudo = Array.isArray(view.estudo) ? view.estudo : [];
  const concursos = Array.isArray(view.concursos) ? view.concursos : [];

  body.append(
    section("Estudo", "livros e capítulos", (content) => {
      renderEstudo(estudo, content);
    }),
  );
  body.append(
    section("Concursos", "simulados e objetos do edital", (content) => {
      renderConcursos(concursos, content);
    }),
  );
  body.append(
    section("Provas", "acerto por assunto", (content) => {
      renderProvas(view.provas ?? {}, content);
    }),
  );
  body.append(
    section("Mapa", "mapa de conceitos", (content) => {
      renderMapa(view, content, deps, onCommand);
    }),
  );
}

/* ----------------------------------------------------------- entry point -- */

export function renderProgress(view, body, onCommand, deps = {}) {
  if (typeof body.replaceChildren === "function") body.replaceChildren();

  const tab = progressTab(currentHash());
  body.append(tabNav(tab));

  const container = element("div", `progress-tab-content ${tab}`);
  if (tab === "tudo") renderTudo(view ?? {}, container, deps, onCommand);
  else if (tab === "estudo") renderEstudo(Array.isArray(view?.estudo) ? view.estudo : [], container);
  else if (tab === "concursos") renderConcursos(Array.isArray(view?.concursos) ? view.concursos : [], container);
  else if (tab === "provas") renderProvas(view?.provas ?? {}, container);
  else if (tab === "mapa") renderMapa(view ?? {}, container, deps, onCommand);
  body.append(container);

  // The S-112 registries stay available at the bottom of the area.
  const recurrences = (view?.recurrences ?? []).map(
    (entry) => `${entry.skill} · ${entry.diagnosis} · ${entry.attempts} tentativas · ${entry.sessions} sessões`,
  );
  const gaps = (view?.gaps ?? []).map(
    (entry) => `${entry.skill} · ${entry.diagnosis} · ${entry.attempts} tentativas · aberta em ${entry.openedAt}`,
  );
  const portfolio = view?.portfolio ?? {};
  const counts = (portfolio.counts ?? []).map((count) => `${count.label}: ${count.value}`);
  const closed = (portfolio.closed ?? []).map(
    (investigation) =>
      `${investigation.investigationId} · ${investigation.question} · ${investigation.outcome ?? "sem avaliação"}`,
  );
  const usage = view?.usage ?? {};
  const money = (totals) => `US$ ${Number(totals?.costUsd ?? 0).toFixed(2)} · ${totals?.requests ?? 0} requisições`;

  const registries = element("div", "progress-registries");
  registries.append(appendList("Recorrências", recurrences));
  registries.append(appendList("Lacunas", gaps));
  registries.append(appendList("Portfólio", [...counts, ...closed]));
  registries.append(
    appendList("Uso", [`sessão: ${money(usage.session)}`, `hoje: ${money(usage.day)}`, `mês: ${money(usage.month)}`]),
  );
  body.append(registries);
}
