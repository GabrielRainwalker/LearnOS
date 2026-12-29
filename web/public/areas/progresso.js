/**
 * S-151 / S-258 — the Progresso area: Visão geral, Estudo, Concursos,
 * Padrões que se repetem, Mapa and Uso e custo.
 *
 * Every number comes from the read-only view payload (or from `/api/view/map`
 * for the drawing); the page never calls the model and never writes state. The
 * category progress is evidence, not a grade.
 */

const SESSION_TOKEN =
  typeof window === "undefined" || typeof window.location?.href !== "string"
    ? ""
    : (new URL(window.location.href).searchParams.get("t") ?? "");
const MODULE_SUFFIX = SESSION_TOKEN.length > 0 ? `?t=${encodeURIComponent(SESSION_TOKEN)}` : "";
const ui = await import(`../ui.js${MODULE_SUFFIX}`);

const TABS = [
  { id: "visao", label: "Visão geral", hash: "#/progresso" },
  { id: "estudo", label: "Estudo", hash: "#/progresso/estudo" },
  { id: "concursos", label: "Concursos", hash: "#/progresso/concursos" },
  { id: "padroes", label: "Padrões que se repetem", hash: "#/progresso/padroes" },
  { id: "mapa", label: "Mapa", hash: "#/progresso/mapa" },
  { id: "uso", label: "Uso e custo", hash: "#/progresso/uso" },
];

const LEGACY_TABS = new Set(["provas", "cobertura", "portfolio", "rubricas"]);

const MARK_GLYPH = { met: "✓", open: "·", gap: "⚠" };
const MARK_STATE = { met: "dominado", open: "não visto", gap: "lacuna" };

/** S-219 — the four diagnoses in the learner's own words (S-186). */
export const DIAGNOSIS_LABELS = {
  sem_modelo: "não sabia o conceito",
  sem_acesso: "não lembrei na hora",
  sem_execucao: "sabia, errei a execução",
  sem_selecao: "não reconheci o que a questão pedia",
};

/** S-219 — same output as S-80's formatUsd in src/core/budget.ts. */
export function formatUsd(value) {
  return value.toFixed(2).replace(".", ",");
}

/** S-219 — the portfolio keeps the codes; the page shows the plain label. */
function portfolioLabel(label) {
  const text = String(label ?? "");
  const prefix = "diagnósticos registrados: ";
  if (!text.startsWith(prefix)) return text;
  const code = text.slice(prefix.length);
  return Object.hasOwn(DIAGNOSIS_LABELS, code) ? `${prefix}${DIAGNOSIS_LABELS[code]}` : text;
}

function element(tag, className, text) {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text !== undefined) node.textContent = text;
  return node;
}

function anchor(className, text, href) {
  const node = element("a", className, text);
  node.href = href;
  node.setAttribute("href", href);
  return node;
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

function decodePart(value) {
  try {
    return decodeURIComponent(value);
  } catch {
    return value;
  }
}

/**
 * S-258 — the route of a Progresso hash. `#/progresso` and `#/progresso/geral`
 * open Visão geral; `#/progresso/estudo/<sourceId>` opens one material; the old
 * pages keep their hashes and show a back link to Visão geral.
 */
function progressRoute(hash) {
  const clean = typeof hash === "string" ? hash.split("?")[0] : "";
  const match = /^#\/progresso(?:\/([^/]+))?(?:\/(.+))?$/.exec(clean);
  const part = match?.[1] === undefined ? "" : decodePart(match[1]);
  const rest = match?.[2] === undefined ? null : decodePart(match[2]);
  if (part === "" || part === "geral" || part === "tudo" || part === "visao") return { tab: "visao", sourceId: null };
  if (part === "estudo") return { tab: "estudo", sourceId: rest };
  if (TABS.some((entry) => entry.id === part) || LEGACY_TABS.has(part)) return { tab: part, sourceId: null };
  return { tab: "visao", sourceId: null };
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

/** S-200 — a button that sends the same command the "/" would. */
function commandButton(label, command, onCommand) {
  const node = ui.button(document, {
    label,
    className: "area-action",
    onClick: () => {
      if (typeof onCommand === "function") onCommand(command);
    },
  });
  node.setAttribute("data-command", command.trim().replace(/^\/+/, "").split(/\s+/u)[0] ?? command);
  return node;
}

function money(totals) {
  return `US$ ${formatUsd(Number(totals?.costUsd ?? 0))} · ${Number(totals?.requests ?? 0)} requisição(ões)`;
}

/* ------------------------------------------- S-212 Padrões que se repetem -- */

function patternsOf(view) {
  return Array.isArray(view?.patterns) ? view.patterns : [];
}

/** `2026-12-12T…` → `12/12/2026`, in the learner's calendar (UTC storage). */
function patternDate(iso) {
  const date = dateText(iso);
  return date;
}

function dateText(value) {
  if (typeof value !== "string" || value.length === 0) return "";
  const ms = Date.parse(value);
  if (!Number.isFinite(ms)) return "";
  return new Intl.DateTimeFormat("pt-BR", {
    day: "2-digit",
    month: "2-digit",
    year: "numeric",
    timeZone: "UTC",
  }).format(new Date(ms));
}

/** The only cross-material wording: "parece que…", never a label about the learner. */
function hypothesisOf(pattern) {
  return typeof pattern?.hypothesis === "string" && pattern.hypothesis.length > 0
    ? pattern.hypothesis
    : "parece que há um padrão";
}

function patternCounts(pattern) {
  const attempts = Number(pattern?.attempts ?? 0);
  const sessions = Number(pattern?.sessions ?? 0);
  return `${attempts} tentativa(s) em ${sessions} sessão(ões)`;
}

/**
 * S-212 — the materials a pattern appeared in, each linking to its own page.
 * Individual attempts and confirmed gaps never enter this list; they stay on
 * the material page's history.
 */
function patternMaterialLine(pattern) {
  const line = element("li", "progress-pattern-materials");
  line.append(element("span", "area-note", "aparece em"));
  const materials = Array.isArray(pattern?.materials) ? pattern.materials : [];
  if (materials.length === 0) {
    line.append(element("span", "sep", " "), element("span", "pattern-material-none", "nenhum material registrado"));
    return line;
  }
  materials.forEach((material, index) => {
    if (index > 0) line.append(element("span", "sep", ", "));
    else line.append(element("span", "sep", " "));
    const link = element("a", "pattern-material", String(material?.title ?? material?.sourceId ?? "material"));
    link.href = typeof material?.href === "string" ? material.href : `#/biblioteca/${material?.sourceId ?? ""}`;
    line.append(link);
  });
  return line;
}

function patternItem(pattern) {
  const item = element("li", "progress-pattern");
  item.append(element("span", "pattern-skill", String(pattern?.skillLabel ?? pattern?.skill ?? "")));
  item.append(element("p", "pattern-hypothesis", hypothesisOf(pattern)));
  item.append(element("p", "pattern-counts", patternCounts(pattern)));
  const last = patternDate(pattern?.lastAt);
  if (last.length > 0) item.append(element("p", "pattern-last", `última tentativa em ${last}`));
  item.append(patternMaterialLine(pattern));
  return item;
}

function renderPadroes(view, container, onCommand) {
  const section = element("section", "progress-command padroes progress-patterns");
  section.append(element("h3", undefined, "Padrões que se repetem"));
  section.append(
    commandButton("Ver o progresso", "/progress", onCommand),
    element(
      "p",
      "area-note",
      "só os padrões básicos cruzam materiais; lacunas, tentativas e sessões ficam na página de cada material.",
    ),
  );

  const patterns = patternsOf(view);
  if (patterns.length === 0) {
    section.append(emptyNote("nenhum padrão recorrente."));
    container.append(section);
    return;
  }

  const list = element("ul", "progress-pattern-list");
  for (const pattern of patterns) list.append(patternItem(pattern));
  section.append(list);
  container.append(section);
}

/* ------------------------------------------- S-200 Visão geral / uso / etc -- */

/* ------------------------------------------- S-258 Progresso em 3 níveis -- */

const CATEGORIES = ["reconhecer", "aplicar", "relacionar"];
const STAGE_LABELS = {
  sem_perguntas: "sem perguntas",
  nao_iniciado: "não iniciado",
  em_andamento: "em andamento",
  reconhecer: "em reconhecer",
  aplicar: "em aplicar",
  relacionar: "em relacionar",
};

function categoryProgressOf(chapter, category) {
  const progress = chapter?.byCategory?.[category];
  return {
    met: Number(progress?.met ?? 0),
    total: Number(progress?.total ?? 0),
  };
}

function chapterStageOf(chapter) {
  if (typeof chapter?.stage === "string") return chapter.stage;
  const progress = CATEGORIES.map((category) => categoryProgressOf(chapter, category));
  if (progress.every((entry) => entry.total === 0)) return "sem_perguntas";
  if (progress.every((entry) => entry.met === 0)) return "nao_iniciado";
  const complete = (entry) => entry.total > 0 && entry.met >= entry.total;
  if (progress.every(complete)) return "relacionar";
  if (complete(progress[0]) && complete(progress[1])) return "aplicar";
  if (complete(progress[0])) return "reconhecer";
  return "em_andamento";
}

function chapterNumber(chapter, index) {
  const number = Number(chapter?.number);
  return Number.isFinite(number) && number > 0 ? number : index + 1;
}

function chaptersOf(book) {
  return Array.isArray(book?.chapters) ? book.chapters : [];
}

function bookDue(book) {
  if (typeof book?.dueCount === "number" && Number.isFinite(book.dueCount)) return book.dueCount;
  return chaptersOf(book).reduce((total, chapter) => total + Number(chapter?.dueCount ?? 0), 0);
}

function advancedChapters(book) {
  return chaptersOf(book).filter((chapter) => {
    const stage = chapterStageOf(chapter);
    return stage === "aplicar" || stage === "relacionar";
  }).length;
}

function isConcluded(book) {
  const chapters = chaptersOf(book);
  return chapters.length > 0 && chapters.every((chapter) => chapterStageOf(chapter) === "relacionar");
}

function isNotStarted(book) {
  return chaptersOf(book).every((chapter) => {
    const stage = chapterStageOf(chapter);
    return stage === "nao_iniciado" || stage === "sem_perguntas";
  });
}

function titleOf(book) {
  return String(book?.title ?? book?.sourceId ?? "");
}

function sortBooks(books, sort) {
  const list = [...books];
  const byTitle = (left, right) => titleOf(left).localeCompare(titleOf(right), "pt-BR");
  if (sort === "relembrar") {
    list.sort((left, right) => bookDue(right) - bookDue(left) || byTitle(left, right));
  } else if (sort === "avanco") {
    list.sort(
      (left, right) =>
        advancedChapters(left) - advancedChapters(right) ||
        chaptersOf(left).length - chaptersOf(right).length ||
        byTitle(left, right),
    );
  } else {
    const time = (book) => {
      const parsed = typeof book?.lastStudiedAt === "string" ? Date.parse(book.lastStudiedAt) : Number.NaN;
      return Number.isFinite(parsed) ? parsed : Number.NEGATIVE_INFINITY;
    };
    list.sort((left, right) => time(right) - time(left) || byTitle(left, right));
  }
  return list;
}

function matchesFilter(book, filter) {
  if (filter === "concluidos") return isConcluded(book);
  if (filter === "nao_iniciados") return isNotStarted(book);
  if (filter === "andamento") return !isConcluded(book) && !isNotStarted(book);
  return true;
}

function stripCell(chapter, index) {
  const stage = chapterStageOf(chapter);
  const due = Number(chapter?.dueCount ?? 0);
  const classes = ["progress-strip-cell", `stage-${stage}`];
  if (due > 0) classes.push("due", "due-ring");
  const cell = element("span", classes.join(" "));
  cell.setAttribute("role", "listitem");
  const stageLabel = STAGE_LABELS[stage] ?? stage;
  const label = `Cap. ${chapterNumber(chapter, index)} · ${String(chapter?.title ?? "")} · ${stageLabel}${
    due > 0 ? ` · ${due} para relembrar` : ""
  }`;
  cell.title = label;
  cell.setAttribute("title", label);
  cell.setAttribute("aria-label", label);
  return cell;
}

function materialRow(book) {
  const row = element("article", "progress-material-row");
  const head = element("div", "progress-material-head");
  head.append(element("h3", "progress-material-title", titleOf(book)));
  const due = bookDue(book);
  if (due > 0) head.append(element("span", "progress-due-badge", `${due} para relembrar`));
  row.append(head);

  const chapters = chaptersOf(book);
  if (chapters.length === 0) {
    row.append(element("p", "area-note progress-material-empty", "sem capítulos ainda"));
  } else {
    const strip = element("div", "progress-chapter-strip");
    strip.setAttribute("role", "list");
    chapters.forEach((chapter, index) => {
      strip.append(stripCell(chapter, index));
    });
    row.append(strip);
    row.append(
      element(
        "p",
        "progress-material-count",
        `${advancedChapters(book)} de ${chapters.length} capítulos em aplicar ou além`,
      ),
    );
  }

  row.append(
    anchor(
      "btn btn--secondary progress-material-action",
      "Ver capítulos",
      `#/progresso/estudo/${encodeURIComponent(String(book?.sourceId ?? ""))}`,
    ),
  );
  return row;
}

function finishedDetails(books, open) {
  const details = element("details", "progress-finished");
  details.open = open === true;
  details.append(
    element(
      "summary",
      "progress-finished-summary",
      ui.plural(books.length, "material concluído", "materiais concluídos"),
    ),
  );
  for (const book of books) details.append(materialRow(book));
  return details;
}

function renderEstudo(books, container) {
  const section = element("section", "progress-study");
  if (books.length === 0) {
    section.append(emptyNote("nenhum material ainda."));
    container.append(section);
    return;
  }

  let sort = "recentes";
  let filter = "todos";
  const controls = element("div", "progress-controls");
  const rowsHost = element("div", "progress-material-rows");

  const paintRows = () => {
    rowsHost.replaceChildren();
    const filtered = sortBooks(books, sort).filter((book) => matchesFilter(book, filter));
    if (filter === "concluidos") {
      if (filtered.length === 0) rowsHost.append(emptyNote("nenhum material neste filtro."));
      else rowsHost.append(finishedDetails(filtered, true));
      return;
    }
    const active = filtered.filter((book) => !isConcluded(book));
    const finished = filtered.filter((book) => isConcluded(book));
    if (active.length === 0 && finished.length === 0) {
      rowsHost.append(emptyNote("nenhum material neste filtro."));
      return;
    }
    for (const book of active) rowsHost.append(materialRow(book));
    if (finished.length > 0) rowsHost.append(finishedDetails(finished, false));
  };

  const sortChips = ui.choiceChips(document, {
    ariaLabel: "Ordenar materiais",
    value: sort,
    items: [
      { value: "recentes", label: "Recentes" },
      { value: "relembrar", label: "Mais para relembrar" },
      { value: "avanco", label: "Menos avanço" },
    ],
    onChange: (value) => {
      sort = String(value);
      paintRows();
    },
  });
  const filterChips = ui.choiceChips(document, {
    ariaLabel: "Filtrar materiais",
    value: filter,
    items: [
      { value: "todos", label: "Todos" },
      { value: "andamento", label: "Em andamento" },
      { value: "nao_iniciados", label: "Não iniciados" },
      { value: "concluidos", label: "Concluídos" },
    ],
    onChange: (value) => {
      filter = String(value);
      paintRows();
    },
  });
  controls.append(sortChips.element, filterChips.element);
  section.append(
    controls,
    element(
      "p",
      "progress-legend",
      "Cada célula é um capítulo. Quanto mais escura, mais avançado: em andamento, reconhecer, aplicar, relacionar. Vazio: não iniciado. Pontilhado: sem perguntas. Anel: para relembrar.",
    ),
    rowsHost,
  );
  paintRows();
  container.append(section);
}

function renderMaterialDetail(view, sourceId, container) {
  const section = element("section", "progress-detail");
  const back = anchor("progress-back", "← Estudo", "#/progresso/estudo");
  section.append(back);

  const books = Array.isArray(view?.estudo) ? view.estudo : [];
  const book = books.find((entry) => String(entry?.sourceId ?? "") === sourceId);
  if (book === undefined) {
    section.append(element("p", "area-note", "Material não encontrado"));
    container.append(section);
    return;
  }

  section.append(element("h3", "progress-material-title", titleOf(book)));
  const chapters = chaptersOf(book);
  if (chapters.length === 0) {
    section.append(emptyNote("sem capítulos ainda"));
    container.append(section);
    return;
  }

  const list = element("div", "progress-detail-chapters");
  chapters.forEach((chapter, index) => {
    const row = element("article", "progress-detail-chapter");
    const main = element("div", "progress-detail-chapter-main");
    const head = element("div", "progress-detail-chapter-head");
    head.append(
      element("span", "progress-detail-chapter-number", `Cap. ${chapterNumber(chapter, index)}`),
      element("span", "sep", " "),
      element("span", "progress-detail-chapter-title", String(chapter?.title ?? "")),
    );
    main.append(head);

    if (chapterStageOf(chapter) === "sem_perguntas") {
      main.append(element("p", "area-note progress-detail-empty", "ainda sem perguntas"));
    } else {
      const bars = element("div", "progress-chapter-bars");
      for (const category of CATEGORIES) {
        const progress = categoryProgressOf(chapter, category);
        if (progress.total === 0) {
          const item = element("div", `progress-detail-category ${category}`);
          item.append(element("span", "progress__label", category), element("span", "progress-detail-dash", "—"));
          bars.append(item);
        } else {
          bars.append(
            ui.progressBar(document, {
              value: progress.total > 0 ? progress.met / progress.total : 0,
              label: category,
              detail: `${progress.met} de ${progress.total}`,
              className: `progress-chapter-bar ${category}`,
            }),
          );
        }
      }
      main.append(bars);
    }
    row.append(main);
    const due = Number(chapter?.dueCount ?? 0);
    if (due > 0) row.append(element("span", "progress-due-badge progress-detail-due", `${due} para relembrar`));
    list.append(row);
  });
  section.append(list);
  container.append(section);
}

function concursoTotals(concurso) {
  const objects = Array.isArray(concurso?.objects) ? concurso.objects : [];
  const complete = objects.filter((object) => {
    const total = Number(object?.total ?? 0);
    const met = Number(object?.met ?? 0);
    return total > 0 && met === total;
  }).length;
  return {
    met: complete,
    total: objects.length,
  };
}

function renderOtherRecords(view) {
  const box = element("section", "progress-other-records");
  box.append(element("h3", undefined, "Outros registros"));
  const provas = view?.provas ?? {};
  const examCount = Number(provas.examCount ?? 0);
  const coverage = view?.coverage ?? {};
  const coverageLines = Array.isArray(coverage.lines) ? coverage.lines : [];
  const portfolio = view?.portfolio ?? {};
  const counts = Array.isArray(portfolio.counts) ? portfolio.counts : [];
  const nonzero = counts.filter((count) => Number(count?.value ?? 0) !== 0);
  const rubrics = Array.isArray(view?.rubrics) ? view.rubrics : [];
  const entries = [
    [
      "Provas",
      "#/progresso/provas",
      examCount > 0 ? `${examCount} ${examCount === 1 ? "simulado" : "simulados"}` : "nada ainda",
    ],
    [
      "Cobertura",
      "#/progresso/cobertura",
      coverageLines.length > 0
        ? `${coverageLines.length} ${coverageLines.length === 1 ? "percurso" : "percursos"}`
        : "nada ainda",
    ],
    [
      "Portfólio",
      "#/progresso/portfolio",
      nonzero.length > 0
        ? nonzero.map((count) => `${portfolioLabel(count.label)}: ${count.value}`).join(" · ")
        : "nada ainda",
    ],
    [
      "Correções automáticas",
      "#/progresso/rubricas",
      rubrics.length > 0 ? `${rubrics.length} ${rubrics.length === 1 ? "correção" : "correções"}` : "nada ainda",
    ],
  ];
  const list = element("ul", "progress-other-list");
  for (const [label, href, detail] of entries) {
    const item = element("li", "progress-other-record");
    const link = anchor("progress-other-link", label, href);
    item.append(link, element("span", "sep", " "), element("span", "progress-other-detail", detail));
    list.append(item);
  }
  box.append(list);
  return box;
}

function renderVisaoGeral(view, container, onCommand) {
  const section = element("section", "progress-overview");
  const books = Array.isArray(view?.estudo) ? view.estudo : [];
  const advanced = books.reduce((total, book) => total + advancedChapters(book), 0);
  const due = books.reduce((total, book) => total + bookDue(book), 0);
  section.append(
    element(
      "p",
      "progress-overview-summary",
      `${ui.plural(books.length, "material", "materiais")} · ${advanced} ${
        advanced === 1 ? "capítulo" : "capítulos"
      } em aplicar ou além · ${due} para relembrar`,
    ),
  );
  if (typeof onCommand === "function") {
    const progressButton = commandButton("Ver o progresso", "/progress", onCommand);
    if (progressButton.style !== undefined) {
      progressButton.style.alignSelf = "flex-start";
      progressButton.style.width = "auto";
    }
    if (progressButton.classList !== undefined) progressButton.classList.add("progress-overview-action");
    section.append(progressButton);
  }

  const recent = sortBooks(books, "recentes").slice(0, 5);
  if (recent.length > 0) {
    const recentBox = element("div", "progress-overview-recent");
    for (const book of recent) recentBox.append(materialRow(book));
    section.append(recentBox);
  }
  const seeAll = anchor("progress-see-all", `Ver todos (${books.length})`, "#/progresso/estudo");
  section.append(seeAll);

  const concursos = Array.isArray(view?.concursos) ? view.concursos : [];
  if (concursos.length > 0) {
    const box = element("section", "progress-overview-concursos");
    box.append(element("h3", undefined, "Concursos"));
    const list = element("ul", "progress-concurso-lines");
    for (const concurso of concursos) {
      const totals = concursoTotals(concurso);
      const item = element("li", "progress-concurso-line");
      const link = anchor(
        "progress-concurso-link",
        `${String(concurso?.name ?? "")} · ${totals.met} de ${totals.total} objetos`,
        "#/concursos/progresso",
      );
      item.append(link);
      list.append(item);
    }
    box.append(list);
    section.append(box);
  }

  const patterns = patternsOf(view).slice(0, 3);
  if (patterns.length > 0) {
    const box = element("section", "progress-overview-patterns");
    box.append(element("h3", undefined, "Padrões que se repetem"));
    const list = element("ul", "progress-pattern-list");
    for (const pattern of patterns) list.append(patternItem(pattern));
    box.append(list);
    section.append(box);
  }

  section.append(renderOtherRecords(view));

  const monthCost = Number(view?.usage?.month?.costUsd ?? 0);
  const footer = element("p", "progress-cost-footer");
  const costLink = anchor(
    "progress-cost-link",
    `Uso do modelo neste mês: US$ ${formatUsd(monthCost)}`,
    "#/progresso/uso",
  );
  footer.append(costLink);
  section.append(footer);
  container.append(section);
}

function renderUso(view, container, onCommand) {
  const section = element("section", "progress-command uso");
  section.append(element("h3", undefined, "Uso e custo"));
  section.append(commandButton("Atualizar o uso", "/usage", onCommand));
  const usage = view?.usage ?? {};
  const list = element("ul", "progress-usage");
  for (const [label, totals] of [
    ["sessão", usage.session],
    ["hoje", usage.day],
    ["mês", usage.month],
  ]) {
    list.append(line(label, money(totals)));
  }
  section.append(list);
  section.append(element("p", "area-note", `fuso: ${usage.timeZone ?? "—"} · os números são os mesmos desta tela.`));
  container.append(section);
}

function renderCobertura(view, container, onCommand) {
  const section = element("section", "progress-command cobertura");
  section.append(element("h3", undefined, "Cobertura"));
  const coverage = view?.coverage ?? {};
  const courses = Array.isArray(coverage.courses) ? coverage.courses : [];
  const lines = Array.isArray(coverage.lines) ? coverage.lines : [];
  const select = ui.select(document, {
    className: "select progress-coverage-course",
    ariaLabel: "Percurso da cobertura",
  });
  const all = element("option", undefined, "todo o catálogo");
  all.value = "";
  all.selected = true;
  select.append(all);
  for (const course of courses) {
    const option = element("option", undefined, `${course.title} (${course.discipline})`);
    option.value = course.courseId;
    select.append(option);
  }
  section.append(ui.field(document, { label: "Percurso", control: select }));

  const reportBox = element("div", "progress-coverage-report");
  const paint = () => {
    reportBox.replaceChildren();
    const wanted = typeof select.value === "string" ? select.value : "";
    const chosen = lines.find((entry) => (entry.courseId ?? "") === wanted) ?? lines[0];
    if (chosen === undefined) {
      reportBox.append(emptyNote("sem dados de cobertura."));
      return;
    }
    reportBox.append(element("p", "area-note", `cobertura — ${chosen.label}`));
    const report = chosen.report ?? {};
    const pairs = (report.missingSources ?? []).map((pair) => `${pair.targetId} → ${pair.sourceId}`);
    const list = element("ul", "progress-coverage-lines");
    list.append(line("Objetivos sem fontes", joinList(report.targetsWithoutSources)));
    list.append(line("Fontes não importadas", joinList(pairs)));
    list.append(line("Habilidades sem cobertura", joinList(report.uncoveredSkills)));
    list.append(line("Fontes importadas sem uso", joinList(report.unusedSources)));
    reportBox.append(list);
  };
  select.addEventListener("change", paint);
  paint();

  section.append(
    commandButton("Ver a cobertura", "/coverage", (command) => {
      if (typeof onCommand !== "function") return;
      const wanted = typeof select.value === "string" ? select.value : "";
      onCommand(wanted === "" ? command : `/coverage --course ${wanted}`);
    }),
  );
  section.append(reportBox);
  container.append(section);
}

function joinList(values) {
  const list = Array.isArray(values) ? values.filter((value) => value !== undefined && value !== null) : [];
  return list.length > 0 ? list.join(", ") : "nenhum";
}

function renderPortfolio(view, container, onCommand) {
  const section = element("section", "progress-command portfolio");
  section.append(element("h3", undefined, "Portfólio"));
  section.append(commandButton("Ver o portfólio", "/portfolio", onCommand));
  const portfolio = view?.portfolio ?? {};
  const counts = (Array.isArray(portfolio.counts) ? portfolio.counts : []).filter(
    (count) => Number(count?.value ?? 0) !== 0,
  );
  const closed = Array.isArray(portfolio.closed) ? portfolio.closed : [];
  const list = element("ul", "progress-portfolio-lines");
  for (const count of counts) list.append(line(portfolioLabel(count.label), String(count.value)));
  for (const investigation of closed) {
    list.append(line(investigation.investigationId, investigation.outcome ?? "sem avaliação"));
  }
  section.append(list.children.length > 0 ? list : emptyNote("nada ainda"));
  container.append(section);
}

function renderRubricas(view, container, onCommand) {
  const section = element("section", "progress-command rubricas");
  section.append(element("h3", undefined, "Correções automáticas"));
  const rubrics = Array.isArray(view?.rubrics) ? view.rubrics : [];
  if (rubrics.length === 0) {
    section.append(emptyNote("nenhuma correção automática disponível."));
  }
  const list = element("ul", "progress-rubric-lines");
  for (const rubric of rubrics) {
    const row = element("li", "progress-rubric");
    row.append(element("span", "progress-rubric-title", rubric.official ? "Correção oficial" : "Correção formativa"));
    row.append(
      element("span", "sep", " "),
      element("span", "area-note", `critérios: ${(rubric.criteria ?? []).join(", ")}`),
    );
    row.append(commandButton("Avaliar a última resposta", `/rubric ${rubric.rubricId}`, onCommand));
    list.append(row);
  }
  section.append(list);

  const manual = ui.input(document, { className: "input progress-rubric-id", ariaLabel: "Correção" });
  section.append(ui.field(document, { label: "Outra correção", control: manual }));
  section.append(
    commandButton("Avaliar", "/rubric", (command) => {
      if (typeof onCommand !== "function") return;
      const value = typeof manual.value === "string" ? manual.value.trim() : "";
      onCommand(value === "" ? command : `/rubric ${value}`);
    }),
  );
  section.append(
    element(
      "p",
      "area-note",
      "a avaliação é formativa e não altera o que você já domina; o resultado aparece nesta seção.",
    ),
  );
  container.append(section);
}

/* ---------------------------------------------------------------- Estudo -- */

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
      for (const object of objects) list.append(line(object.label, `${object.met} de ${object.total}`));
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
        const date = dateText(String(simulation.submittedAt ?? "")) || "sem data";
        list.append(line(`${date} · ${simulation.bankId}`, `${simulation.correct} de ${simulation.total}`));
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
          `último ${last.correct} de ${last.total} · melhor ${best.correct} de ${best.total}`,
        ),
      );
    }
    banksSection.append(list);
  }
  container.append(banksSection);
  container.append(
    element("p", "area-note", `${Number(provas?.examCount ?? 0)} simulados · os mesmos números da visão de progresso.`),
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
        container.replaceChildren(emptyNote("Não consegui carregar o mapa. Tente de novo."));
      },
    );
    return;
  }
  fetchMap(course.courseId).then(
    (map) => {
      paintMap(container, map, view, null, onCommand);
    },
    () => {
      container.replaceChildren(emptyNote("Não consegui carregar o mapa. Tente de novo."));
    },
  );
}

function renderMapa(view, container, deps, onCommand) {
  mountMap(container, view, deps, onCommand);
}

/* ----------------------------------------------------------- entry point -- */

function legacyPage(tab, view, container, onCommand) {
  const section = element("section", `progress-command ${tab} progress-legacy`);
  const back = anchor("progress-back", "← Visão geral", "#/progresso");
  section.append(back);
  if (tab === "provas") renderProvas(view?.provas ?? {}, section);
  else if (tab === "cobertura") renderCobertura(view ?? {}, section, onCommand);
  else if (tab === "portfolio") renderPortfolio(view ?? {}, section, onCommand);
  else if (tab === "rubricas") renderRubricas(view ?? {}, section, onCommand);
  container.append(section);
}

export function renderProgress(view, body, onCommand, deps = {}) {
  if (typeof body.replaceChildren === "function") body.replaceChildren();

  const route = progressRoute(currentHash());
  const active = TABS.some((entry) => entry.id === route.tab) ? route.tab : null;
  body.append(tabNav(active));

  const container = element("div", `progress-tab-content ${route.tab}`);
  if (route.tab === "visao") renderVisaoGeral(view ?? {}, container, onCommand);
  else if (route.tab === "estudo") {
    if (typeof route.sourceId === "string" && route.sourceId.length > 0) {
      renderMaterialDetail(view ?? {}, route.sourceId, container);
    } else {
      renderEstudo(Array.isArray(view?.estudo) ? view.estudo : [], container);
    }
  } else if (route.tab === "concursos")
    renderConcursos(Array.isArray(view?.concursos) ? view.concursos : [], container);
  else if (route.tab === "padroes") renderPadroes(view ?? {}, container, onCommand);
  else if (route.tab === "mapa") renderMapa(view ?? {}, container, deps, onCommand);
  else if (route.tab === "uso") renderUso(view ?? {}, container, onCommand);
  else if (LEGACY_TABS.has(route.tab)) legacyPage(route.tab, view ?? {}, container, onCommand);
  body.append(container);

  // S-200 — each command section stays in the DOM so its control is always
  // reachable (the palette can open the area). S-258 shows the active page
  // above; these hidden copies keep every command control in the area.
  const commandSections = element("div", "progress-command-sections");
  const commands = [
    ["uso", (wrapper) => renderUso(view ?? {}, wrapper, onCommand)],
    ["cobertura", (wrapper) => renderCobertura(view ?? {}, wrapper, onCommand)],
    ["portfolio", (wrapper) => renderPortfolio(view ?? {}, wrapper, onCommand)],
    ["rubricas", (wrapper) => renderRubricas(view ?? {}, wrapper, onCommand)],
  ];
  for (const [id, render] of commands) {
    const wrapper = element("div", `progress-command-section ${id}`);
    wrapper.hidden = true;
    render(wrapper);
    commandSections.append(wrapper);
  }
  body.append(commandSections);
}
