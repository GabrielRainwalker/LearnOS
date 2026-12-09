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
function actionButton(action, onCommand) {
  return ui.button(document, {
    label: action.label,
    className: "area-action",
    onClick: () => onCommand(action.command),
  });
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

function chapterRow(chapter, sourceId, onCommand) {
  const row = element("li", "library-chapter");
  const ord = Number(chapter?.ord ?? 0);
  row.append(element("span", "chapter-title", `${ord}. ${chapter?.title ?? ""}`));
  row.append(element("span", "chapter-pages", `${chapter?.startPage ?? "?"}–${chapter?.endPage ?? "?"}`));

  const items = Number(chapter?.itemCount ?? 0);
  row.append(element("span", "chapter-items", items > 0 ? `${items} itens` : "sem itens"));
  const total = Number(chapter?.targetCount ?? 0);
  const met = Number(chapter?.met ?? 0);
  row.append(element("span", "chapter-progress", `${met}/${total} alvos`));

  const buttons = element("span", "target-actions");
  if (typeof chapter?.targetId === "string" && chapter.targetId.length > 0) {
    buttons.append(actionButton({ label: "Estudar", command: `/study ${chapter.targetId}` }, onCommand));
  }
  buttons.append(
    actionButton({ label: "Gerar perguntas", command: `/library items ${sourceId} --chapter ${ord}` }, onCommand),
  );
  row.append(buttons);
  return row;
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
  const save = ui.button(document, {
    label: "Salvar divisão",
    kind: "primary",
    className: "area-action primary",
    onClick: () => {
      const specs = inputs.map(
        (row, index) => `"${chapterSpec(index + 1, row.title.value, row.start.value, row.end.value)}"`,
      );
      onCommand(`/library chapters ${source.sourceId} --set ${specs.join(" ")}`);
    },
  });

  const add = ui.button(document, {
    label: "Adicionar capítulo",
    className: "area-action",
    onClick: () => addRow({ title: "", startPage: 1, endPage: 1 }),
  });

  actions.append(save, add);
  panel.append(actions);
  return panel;
}

function sourceCard(source, onCommand) {
  const closed = source?.title === undefined;
  const card = element("article", "library-source");
  const title = closed ? "" : ` · ${source.title}`;
  card.append(element("h3", undefined, `${source.sourceId}${title}`));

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

  if (chapters.length > 0) {
    const list = element("ol", "library-chapters");
    for (const chapter of chapters) list.append(chapterRow(chapter, source.sourceId, onCommand));
    card.append(list);
  } else {
    card.append(element("p", "area-note", "Sem capítulos: divida o PDF para estudar por capítulo."));
  }

  const buttons = element("span", "target-actions");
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

  if (Array.isArray(source.figureList) && source.figureList.length > 0) {
    const figures = element("ul", "area-list");
    for (const figure of source.figureList) {
      figures.append(element("li", undefined, `${figure.assetId} · ${figure.figureClass} · ${figure.locator ?? "—"}`));
    }
    card.append(figures);
  }

  appendActions(buttons, source.actions, onCommand);
  card.append(buttons, proposal, manual);
  return card;
}

function gapsNotice(gaps, onCommand) {
  const aside = element("aside", "library-gaps");
  aside.append(element("h3", undefined, "Lacunas da biblioteca"));

  const list = element("ul", "gap-list");
  for (const gap of gaps) {
    const item = element("li", "library-gap");
    const kind = gap.kind === "thin_source" ? "fonte rasa" : "sem fonte";
    item.append(element("span", "gap-line", `${gap.label} · ${kind}`));
    if (gap.origin === "edital") {
      const link = element("a", "gap-link", "procurar fontes");
      link.href = "#/concursos/estudar";
      item.append(link);
    } else {
      const node = ui.button(document, {
        label: "ver cobertura",
        className: "area-action",
        onClick: () => onCommand("/coverage"),
      });
      item.append(node);
    }
    list.append(item);
  }
  aside.append(list);
  return aside;
}

export function renderLibrary(view, body, onCommand) {
  const closed = view.closed === true;
  body.append(
    element("p", "area-note", closed ? "fonte fechada: apenas ids e contagens." : "fonte visível: material completo."),
  );

  const disciplines = Array.isArray(view.disciplines) ? view.disciplines : [];
  const wanted = selectedDiscipline(currentHash());
  let selected = wanted !== null && disciplines.includes(wanted) ? wanted : null;

  const list = element("section", "library-sources");
  const renderSources = () => {
    list.replaceChildren();
    for (const source of view.sources ?? []) {
      if (selected !== null && source.discipline !== selected) continue;
      list.append(sourceCard(source, onCommand));
    }
    if (list.children.length === 0) list.append(element("p", "area-note", "nenhuma fonte nesta disciplina."));
  };

  body.append(
    disciplineFilter(document, disciplines, selected, (choice) => {
      selected = choice;
      setHash(disciplineHash(currentHash(), choice));
      renderSources();
    }),
  );
  body.append(list);
  renderSources();

  const gaps = Array.isArray(view.gaps) ? view.gaps : [];
  if (gaps.length > 0) body.append(gapsNotice(gaps, onCommand));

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
