/**
 * S-142 — the Biblioteca area. S-146 adds chapters, the chapter split screen,
 * the shared discipline filter and the gaps notice.
 *
 * Source list, syntheses and videos, all with `textContent`: the server decides
 * what is visible, the page never reconstructs source material. Buttons only
 * send existing commands through `POST /api/input`; the page never writes.
 *
 * The area is loaded by `app.js` with the session token as a query suffix, and
 * native imports do not inherit it. The shared filter is therefore imported
 * dynamically with the same suffix.
 */

const SESSION_SUFFIX =
  typeof window === "undefined" || typeof window.location?.href !== "string"
    ? ""
    : (new URL(window.location.href).searchParams.get("t") ?? "");
const FILTER_SUFFIX = SESSION_SUFFIX.length > 0 ? `?t=${encodeURIComponent(SESSION_SUFFIX)}` : "";
const { selectedDiscipline, disciplineHash } = await import(`../discipline-filter.js${FILTER_SUFFIX}`);
const ui = await import(`../ui.js${FILTER_SUFFIX}`);

function element(tag, className, text) {
  const node = document.createElement(tag);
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

/** S-197 — the map key of a command: the first token, plus a known subcommand. */
function commandFamily(command, subcommands) {
  const tokens = String(command ?? "")
    .trim()
    .replace(/^\/+/, "")
    .split(/\s+/u);
  const first = tokens[0] ?? "";
  const second = tokens[1] ?? "";
  return subcommands.includes(second) ? `${first} ${second}` : first;
}

const LIBRARY_SUBCOMMANDS = ["import", "figures", "classify", "review", "chapters", "items", "reextract", "language"];

function actionButton(action, onCommand, primary = false) {
  return markCommand(
    ui.button(document, {
      label: action.label,
      kind: primary ? "primary" : "secondary",
      className: primary ? "area-action primary" : "area-action",
      onClick: () => onCommand(action.command),
    }),
    commandFamily(action.command, LIBRARY_SUBCOMMANDS),
  );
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

function currentHash() {
  return typeof window === "undefined" ? "" : (window.location?.hash ?? "");
}

function setHash(hash) {
  if (typeof window !== "undefined" && window.location !== undefined) window.location.hash = hash;
}

/** "1|Introdução|1-18" — the title cannot carry the separators. */
function chapterSpec(ord, title, startPage, endPage) {
  const safeTitle = String(title ?? "")
    .replaceAll("|", " ")
    .replaceAll('"', " ")
    .trim();
  return `${ord}|${safeTitle}|${String(startPage ?? "").trim()}-${String(endPage ?? "").trim()}`;
}

/**
 * S-187 — one number, one line: "Cap. 4 · Imperfeições nos Sólidos · p. 1–32 ·
 * 7 itens · 1 de 3 alvos". When the title already starts with its own chapter
 * number, that number wins and the order never appears beside it.
 */
export function chapterLabel(chapter) {
  const ord = Number(chapter?.ord ?? 0);
  const title = String(chapter?.title ?? "").trim();
  const own = /^(\d+)\s*[.)\-–]\s+(.*)$/u.exec(title);
  const given = Number(chapter?.number);
  const number = own !== null ? own[1] : Number.isSafeInteger(given) && given > 0 ? String(given) : String(ord);
  const clean = own !== null ? own[2].trim() : title;
  const start = chapter?.startPage ?? "?";
  const end = chapter?.endPage ?? "?";
  const items = Number(chapter?.itemCount ?? 0);
  const total = Number(chapter?.targetCount ?? 0);
  const met = Number(chapter?.met ?? 0);
  return (
    `Cap. ${number} · ${clean} · p. ${start}–${end} · ${items > 0 ? `${items} itens` : "sem itens"} · ` +
    `${met} de ${total} alvos`
  );
}

function chapterRow(chapter, sourceId, onCommand, statusText, onCancel) {
  const row = element("li", "library-chapter");
  const ord = Number(chapter?.ord ?? 0);
  const generation = generationFor(statusText, sourceId, ord);
  row.append(element("span", "library-chapter-line", chapterLabel(chapter)));

  const buttons = element("span", "target-actions");
  buttons.append(element("span", "sep", " "));
  if (typeof chapter?.targetId === "string" && chapter.targetId.length > 0) {
    buttons.append(actionButton({ label: "Estudar", command: `/study ${chapter.targetId}` }, onCommand, true));
  }
  if (generation !== null) {
    const busy = ui.button(document, {
      label: GENERATING_BUTTON,
      className: "area-action library-generating",
      onClick: () => {},
    });
    busy.disabled = true;
    busy.setAttribute("aria-disabled", "true");
    buttons.append(busy);
  } else {
    buttons.append(
      actionButton({ label: "Gerar perguntas", command: `/library items ${sourceId} --chapter ${ord}` }, onCommand),
    );
  }
  row.append(buttons);
  if (generation !== null) row.append(generationCard(statusText, onCancel));
  return row;
}

/** S-195 — the button label while that chapter is generating. */
export const GENERATING_BUTTON = "gerando…";
/** S-195 — before the first call ends, one call is estimated as 25 s. */
export const CALL_ESTIMATE_MS = 25_000;

/**
 * S-195 — the S-181 status line, read as progress. The label carries the source
 * and chapter ("gerando itens · livro capítulo 5 · chamada 2 de ~11 · 0:12"),
 * so the library marks exactly the chapter that is running.
 */
export function generationStatus(statusText) {
  if (typeof statusText !== "string" || statusText.length === 0) return null;
  if (!statusText.includes("gerando itens")) return null;
  const chapter = /([^\s·]+)\s+capítulo\s+(\d+)/u.exec(statusText);
  const call = /chamada\s+(\d+)\s+de\s+~?(\d+)/u.exec(statusText);
  const clock = /(\d+):(\d{2})\s*$/u.exec(statusText);
  if (call === null) return null;
  const n = Number(call[1]);
  const of = Number(call[2]);
  if (!Number.isInteger(n) || !Number.isInteger(of) || n < 1 || of < 1) return null;
  return {
    sourceId: chapter?.[1] ?? null,
    chapterOrd: chapter === null ? null : Number(chapter[2]),
    n,
    of,
    elapsedMs: clock === null ? 0 : Number(clock[1]) * 60_000 + Number(clock[2]) * 1000,
  };
}

/** "chamada 1 de ~11 · 0:12 · ~2 min restantes" (S-195). */
export function generationProgressText(statusText) {
  const progress = generationStatus(statusText);
  if (progress === null) return null;
  const average = progress.n > 1 ? progress.elapsedMs / (progress.n - 1) : CALL_ESTIMATE_MS;
  const remainingMs = Math.max(0, progress.of - progress.n) * average;
  const minutes = Math.max(1, Math.ceil(remainingMs / 60_000));
  const clock = `${Math.floor(progress.elapsedMs / 60_000)}:${String(
    Math.floor((progress.elapsedMs % 60_000) / 1000),
  ).padStart(2, "0")}`;
  return `chamada ${progress.n} de ~${progress.of} · ${clock} · ~${minutes} min restantes`;
}

/** The running generation that belongs to this source and chapter, or null. */
function generationFor(statusText, sourceId, chapterOrd) {
  const progress = generationStatus(statusText);
  if (progress === null) return null;
  if (progress.sourceId !== null && progress.sourceId !== sourceId) return null;
  if (progress.chapterOrd !== null && progress.chapterOrd !== chapterOrd) return null;
  return progress;
}

/** The card under the running chapter, with the S-181 cancel as its only action. */
function generationCard(statusText, onCancel) {
  const card = element("div", "library-generation");
  card.setAttribute("role", "status");
  card.append(element("span", "library-generation-text", generationProgressText(statusText) ?? ""));
  const cancel = ui.button(document, {
    label: "cancelar",
    className: "area-action library-generation-cancel",
    onClick: () => {
      if (typeof onCancel === "function") onCancel();
    },
  });
  card.append(cancel);
  return card;
}

/** S-187 — the figures are thumbnails; internal ids stay in "detalhes técnicos". */
function figureGrid(source, figureUrl) {
  const figures = Array.isArray(source?.figureList) ? source.figureList : [];
  if (figures.length === 0) return null;

  const details = element("details", "library-figures");
  details.append(element("summary", "library-figures-title", `${figures.length} figuras`));
  const grid = element("div", "library-figure-grid");
  figures.forEach((figure, index) => {
    const image = document.createElement("img");
    image.className = "library-figure-thumb";
    image.src = figureUrl(figure.assetId);
    image.alt = `figura ${index + 1} de ${source.title ?? "fonte"}`;
    image.loading = "lazy";
    grid.append(image);
  });
  details.append(grid);
  return details;
}

/** S-187 — the language is editable here; the choice is an existing command. */
function languageField(source, onCommand) {
  const select = markCommand(
    ui.select(document, {
      className: "select library-language",
      ariaLabel: "Idioma da fonte",
      value: typeof source?.language === "string" ? source.language : "",
      options: [
        { value: "", label: "não identificado" },
        { value: "pt", label: "português" },
        { value: "en", label: "inglês" },
        { value: "es", label: "espanhol" },
      ],
      onChange: () => {
        if (select.value === "") return;
        onCommand(`/library language ${source.sourceId} ${select.value}`);
      },
    }),
    "library language",
  );
  return ui.field(document, { label: "Idioma", control: select, className: "library-language-field" });
}

/**
 * The editable chapter list. The same panel is the AI proposal (shown after
 * "Dividir pela IA", for confirmation) and the manual split ("Dividir à mão").
 */
function chapterEditor(source, heading, note, onCommand) {
  const panel = element("section", "library-chapter-editor");
  panel.hidden = true;
  const head = element("div", "editor-head");
  head.append(element("h4", undefined, heading));
  if (note !== undefined) head.append(element("span", "editor-note", note));
  panel.append(head);

  const rows = element("div", "editor-rows");
  const inputs = [];

  const addRow = (chapter) => {
    const row = element("div", "editor-row");
    const titleInput = ui.input(document, {
      type: "text",
      className: "input editor-input",
      value: String(chapter?.title ?? ""),
    });
    const startInput = ui.input(document, {
      type: "number",
      className: "input editor-input",
      min: 1,
      value: String(chapter?.startPage ?? 1),
    });
    const endInput = ui.input(document, {
      type: "number",
      className: "input editor-input",
      min: 1,
      value: String(chapter?.endPage ?? 1),
    });

    const remove = ui.button(document, {
      label: "remover",
      className: "area-action",
      onClick: () => {
        const index = inputs.indexOf(entry);
        if (index !== -1) inputs.splice(index, 1);
        row.remove();
      },
    });
    remove.setAttribute("aria-label", `Remover capítulo ${inputs.length + 1}`);

    const entry = { title: titleInput, start: startInput, end: endInput };
    inputs.push(entry);
    row.append(
      ui.field(document, { label: "Título", control: titleInput, className: "editor-title" }),
      ui.field(document, { label: "Início", control: startInput, className: "editor-start" }),
      ui.field(document, { label: "Fim", control: endInput, className: "editor-end" }),
      remove,
    );
    rows.append(row);
  };

  const chapters = Array.isArray(source?.chapters) ? source.chapters : [];
  for (const chapter of chapters) addRow(chapter);
  if (inputs.length === 0) addRow({ title: "", startPage: 1, endPage: 1 });
  panel.append(rows);

  const actions = element("div", "editor-actions");
  const save = markCommand(
    ui.button(document, {
      label: "Salvar divisão",
      kind: "primary",
      className: "area-action primary",
      onClick: () => {
        const specs = inputs.map(
          (row, index) => `"${chapterSpec(index + 1, row.title.value, row.start.value, row.end.value)}"`,
        );
        onCommand(`/library chapters ${source.sourceId} --set ${specs.join(" ")}`);
      },
    }),
    "library chapters",
  );

  const add = ui.button(document, {
    label: "Adicionar capítulo",
    className: "area-action",
    onClick: () => addRow({ title: "", startPage: 1, endPage: 1 }),
  });

  actions.append(save, add);
  panel.append(actions);
  return panel;
}

function sourceCard(source, onCommand, figureUrl, closed, statusText, onCancel) {
  const card = element("article", "library-source");
  // S-191 — the title is not source text: the learner always sees it. Only the
  // blocks (edition, figures, page text) stay closed with the source.
  const heading = typeof source?.title === "string" && source.title.length > 0 ? source.title : "fonte";
  card.append(element("h3", undefined, String(heading)));

  const chapters = Array.isArray(source.chapters) ? source.chapters : [];
  const chapterCount = typeof source.chapterCount === "number" ? source.chapterCount : chapters.length;
  const pages = typeof source.pages === "number" ? `${source.pages} páginas · ` : "";
  const total = Number(source.progress?.total ?? 0);
  const met = Number(source.progress?.met ?? 0);
  card.append(
    element(
      "p",
      "area-note",
      `${pages}${chapterCount > 0 ? `${chapterCount} capítulos` : "capítulos não definidos"} · ` +
        `${Number(source.itemCount ?? 0)} itens · ${met}/${total} alvos`,
    ),
  );

  if (!closed) card.append(languageField(source, onCommand));

  if (chapters.length > 0) {
    const list = element("ol", "library-chapters");
    for (const chapter of chapters) list.append(chapterRow(chapter, source.sourceId, onCommand, statusText, onCancel));
    card.append(list);
  } else {
    card.append(element("p", "area-note", "Sem capítulos: divida o PDF para estudar por capítulo."));
  }

  const buttons = element("span", "target-actions");
  buttons.append(element("span", "sep", " "));
  const proposal = chapterEditor(source, "Proposta da IA", "confira antes de salvar", onCommand);
  const manual = chapterEditor(source, "Dividir à mão", "título e páginas de cada capítulo", onCommand);

  const autoButton = actionButton(
    { label: "Dividir pela IA", command: `/library chapters ${source.sourceId} --auto` },
    onCommand,
  );
  // The auto command goes out first; the current list is shown as the proposal
  // the learner confirms before saving.
  autoButton.addEventListener("click", () => {
    proposal.hidden = false;
  });
  buttons.append(autoButton);

  const manualButton = ui.button(document, {
    label: "Dividir à mão",
    className: "area-action",
    onClick: () => {
      manual.hidden = !manual.hidden;
    },
  });
  buttons.append(manualButton);

  const figures = figureGrid(source, figureUrl);
  if (figures !== null) card.append(figures);

  appendActions(buttons, source.actions, onCommand);
  card.append(buttons, proposal, manual);
  return card;
}

function gapsNotice(gaps, onCommand) {
  const aside = element("aside", "library-gaps");
  aside.append(element("h3", undefined, "Lacunas da biblioteca"));

  const list = element("ul", "gap-list");
  for (const gap of gaps) {
    // S-191 — catalog fixtures stay out of the learner's list; a real gap is
    // named by the target's statement, never by its id.
    if (gap.demo === true) continue;
    const item = element("li", "library-gap list-row");
    const kind = gap.kind === "thin_source" ? "fonte rasa" : "sem fonte";
    item.append(element("span", "gap-line list-row__title", `${gap.statement ?? gap.label} · ${kind}`));
    // S-191 — an inline link after the line needs its own space, or the text
    // runs together ("sem fonteprocurar fontes").
    item.append(element("span", "sep", " "));
    if (gap.origin === "edital") {
      const link = element("a", "gap-link list-row__action", "procurar fontes");
      link.href = "#/concursos/estudar";
      item.append(link);
    } else {
      const node = markCommand(
        ui.button(document, {
          label: "ver cobertura",
          className: "area-action list-row__action",
          onClick: () => onCommand("/coverage"),
        }),
        "/coverage",
      );
      item.append(node);
    }
    list.append(item);
  }
  aside.append(list);
  return aside;
}

export function renderLibrary(view, body, onCommand, options = {}) {
  const closed = view.closed === true;
  const statusText = typeof options.status === "string" ? options.status : null;
  const onCancel = typeof options.onCancel === "function" ? options.onCancel : null;
  const figureUrl =
    typeof options.figureUrl === "function"
      ? options.figureUrl
      : (assetId) => `/api/figure/${encodeURIComponent(assetId)}`;
  body.append(
    element(
      "p",
      "area-note",
      closed ? "fonte fechada: apenas títulos e contagens." : "fonte visível: material completo.",
    ),
  );

  const disciplines = Array.isArray(view.disciplines) ? view.disciplines : [];
  const wanted = selectedDiscipline(currentHash());
  let selected = wanted !== null && disciplines.includes(wanted) ? wanted : null;

  const list = element("section", "library-sources");
  const renderSources = () => {
    list.replaceChildren();
    for (const source of view.sources ?? []) {
      if (selected !== null && source.discipline !== selected) continue;
      list.append(sourceCard(source, onCommand, figureUrl, closed, statusText, onCancel));
    }
    if (list.children.length === 0) list.append(element("p", "area-note", "nenhuma fonte nesta disciplina."));
  };

  // S-191 — the S-187 combobox, not the native select. The choice lives in the
  // URL hash, so a reload or a shared link keeps the same list.
  const disciplineItems = [
    { id: "", label: "Todas" },
    ...disciplines.map((discipline) => ({ id: discipline, label: discipline })),
  ];
  let picker = null;
  picker = ui.combobox(document, {
    label: "Disciplina",
    currentLabel: selected ?? "Todas",
    placeholder: "buscar disciplina",
    className: "discipline-filter",
    groups: [{ id: "disciplines", label: "Disciplinas", items: disciplineItems }],
    onSelect: (item) => {
      const choice = String(item.id);
      selected = choice === "" ? null : choice;
      setHash(disciplineHash(currentHash(), selected));
      picker.setCurrent(String(item.label));
      renderSources();
    },
  });
  body.append(picker);
  body.append(list);
  renderSources();

  const gaps = Array.isArray(view.gaps) ? view.gaps : [];
  if (gaps.length > 0) body.append(gapsNotice(gaps, onCommand));

  const synthesisLines = (view.syntheses ?? []).map((synthesis) => {
    // S-191 — the synthesis is named by its target's statement, not by ids.
    const head = `${synthesis.targetStatement ?? "síntese"} · v${synthesis.version} · ${synthesis.status} · ${synthesis.statementCount} afirmações`;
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
