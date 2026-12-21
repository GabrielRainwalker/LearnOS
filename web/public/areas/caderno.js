/**
 * S-150 — the Caderno area: the learner's notebook (S-58), linked to a target
 * or chapter, with search, a new note and the Markdown export.
 *
 * The notebook counts as a source (ADR-017 §7). The route refuses with 423
 * while the source is hidden or a simulation runs, and the page then shows
 * "o caderno fecha junto com a fonte" instead of a note. The page never writes a
 * file: a new note is `/note <texto>` through `/api/input`, and the export is
 * the server's zip of the same daily Markdown files.
 *
 * Notes render math through S-143; `renderCaderno` is the pure renderer the
 * tests drive, and `render` is the router hook that loads `/api/view/caderno`.
 */
// S-173 — a static relative import carries no session token: the browser would
// ask for `math.js` without one and receive 401. Load the sibling dynamically
// with the same `?t=` suffix the shell uses, and load `module-suffix.js` the
// same way so it can build that suffix for the area.
const SESSION_TOKEN =
  typeof window === "undefined" || typeof window.location?.href !== "string"
    ? ""
    : (new URL(window.location.href).searchParams.get("t") ?? "");
const MODULE_SUFFIX = SESSION_TOKEN.length > 0 ? `?t=${encodeURIComponent(SESSION_TOKEN)}` : "";
const locationRef = typeof window === "undefined" ? undefined : window.location;
const { moduleSuffix } = await import(`../module-suffix.js${MODULE_SUFFIX}`);
const { renderMath } = await import(`../math.js${moduleSuffix(locationRef)}`);
const ui = await import(`../ui.js${moduleSuffix(locationRef)}`);
const noticeFormat = await import(`../shell/notice-format.js${moduleSuffix(locationRef)}`);

export const AREA_ID = "caderno";
export const PLACEHOLDER_SPEC = "S-150";
export const CLOSED_LABEL = "o caderno fecha junto com a fonte";
/** S-230 — the closed panel says why, when it reopens and where to go. */
export const CLOSED_WHY = "a fonte está fechada porque há uma tentativa (ou treino) em andamento";
export const CLOSED_WHEN = "volta quando você responder ou encerrar";
export const CLOSED_ACTION_LABEL = "ir para a tentativa";
export const CLOSED_DESTINATION_HREF = {
  estudar: "#/estudar",
  concursos: "#/concursos/treinar",
};

function element(documentRef, tag, className, text) {
  const node = documentRef.createElement(tag);
  if (className) node.className = className;
  if (text !== undefined) node.textContent = text;
  return node;
}

function button(documentRef, label, onClick, className = "area-action", dataCommand) {
  const node = ui.button(documentRef, { label, className, onClick });
  if (typeof dataCommand === "string" && dataCommand.trim().length > 0) {
    node.setAttribute("data-command", dataCommand.trim().replace(/^\/+/, ""));
  }
  return node;
}

function textOf(value) {
  return typeof value === "string" ? value : "";
}

function tokenOf(view) {
  try {
    return new URL(view.location.href).searchParams.get("t") ?? "";
  } catch {
    return "";
  }
}

function withToken(path, token) {
  if (typeof token !== "string" || token.length === 0) return path;
  return `${path}${path.includes("?") ? "&" : "?"}t=${encodeURIComponent(token)}`;
}

function noteKey(note) {
  return `${textOf(note.at)}\u0000${textOf(note.file)}`;
}

function noteTitle(note) {
  const firstLine = textOf(note.text)
    .split(/\r?\n/)
    .map((line) => line.trim())
    .find((line) => line.length > 0);
  if (firstLine === undefined) return "nota sem texto";
  return firstLine.length > 90 ? `${firstLine.slice(0, 87)}…` : firstLine;
}

function whenLabel(at) {
  const match = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})/.exec(textOf(at));
  return match === null ? textOf(at) : `${match[3]}/${match[2]} ${match[4]}:${match[5]}`;
}

const NOTE_PHASE_LABELS = {
  Target: "lendo",
  Input: "respondendo",
  ClosedAttempt: "respondendo",
  Diagnose: "treinando",
  Intervene: "respondendo",
  Vary: "respondendo",
  ModelSelect: "respondendo",
  Gate: "revisando",
  Schedule: "revisando",
  Advance: "seguindo",
  Prerequisite: "estudando o pré-requisito",
};

/** `[Livro] · cap. 2 · ENADE · hoje` — the link the note carries. */
export function noteMeta(note) {
  const parts = [];
  const target = note?.target ?? null;
  if (target !== null && typeof target === "object") {
    if (typeof target.sourceTitle === "string" && target.sourceTitle.length > 0) {
      parts.push(`[${target.sourceTitle}]`);
    }
    if (typeof target.chapterOrd === "number" && target.chapterOrd >= 1) {
      parts.push(`cap. ${target.chapterOrd}`);
    } else if (typeof target.discipline === "string" && target.discipline.length > 0) {
      parts.push(target.discipline);
    }
    if (typeof target.chapterTitle === "string" && target.chapterTitle.length > 0) {
      parts.push(target.chapterTitle);
    }
  }
  if (typeof note?.phase === "string" && note.phase.length > 0) {
    const phase = NOTE_PHASE_LABELS[note.phase];
    if (typeof phase === "string") parts.push(phase);
  }
  parts.push(whenLabel(note?.at ?? ""));
  return parts.join(" · ");
}

/** The command a new note always is; it never writes the file from the page. */
export function noteCommand(text) {
  return `/note ${textOf(text).trim()}`;
}

/**
 * S-203 — the command a scanned answer card sends. `/scan edit` carries the
 * learner's replacement text; confirm and discard take no argument.
 */
export function scanCommand(verb, text = "") {
  if (verb === "edit") {
    const value = textOf(text).trim();
    return value.length === 0 ? "" : `/scan edit ${value}`;
  }
  return `/scan ${verb}`;
}

/**
 * S-203 — the card after "Digitalizar": the transcription is shown as it came,
 * with Confirmar, Editar (a prefilled dialog) and Descartar. The learner never
 * has to type the command itself.
 */
export function renderScanCard(container, pending, documentRef, onCommand) {
  const doc = documentRef ?? globalThis.document;
  const text = textOf(pending?.transcription ?? pending?.text).trim();
  container.replaceChildren();
  if (text.length === 0) {
    container.hidden = true;
    return container;
  }
  container.hidden = false;
  const command = typeof onCommand === "function" ? onCommand : () => {};

  const section = element(doc, "section", "caderno-scan-card");
  section.append(element(doc, "h3", undefined, "Confira a transcrição"));
  section.append(element(doc, "blockquote", "caderno-scan-text", text));

  const editor = element(doc, "div", "caderno-scan-editor");
  editor.hidden = true;
  editor.setAttribute("role", "dialog");
  editor.setAttribute("aria-label", "Editar a transcrição");
  const transcript = ui.textarea(doc, {
    className: "textarea caderno-scan-edit",
    ariaLabel: "Editar a transcrição",
    value: text,
  });
  const editorActions = element(doc, "div", "caderno-scan-edit-actions");
  editorActions.append(
    button(
      doc,
      "Salvar edição",
      () => {
        const edited = scanCommand("edit", transcript.value);
        if (edited.length > 0) command(edited);
      },
      "area-action",
      "scan edit",
    ),
    button(doc, "Cancelar", () => {
      editor.hidden = true;
    }),
  );
  editor.append(ui.field(doc, { label: "Transcrição", control: transcript }), editorActions);

  const actions = element(doc, "div", "caderno-scan-actions");
  actions.append(
    button(doc, "Confirmar", () => command("/scan confirm"), "area-action", "scan confirm"),
    button(
      doc,
      "Editar",
      () => {
        editor.hidden = !editor.hidden;
        if (editor.hidden === false && typeof transcript.focus === "function") transcript.focus();
      },
      "area-action",
      "scan edit",
    ),
    button(doc, "Descartar", () => command("/scan discard"), "area-action", "scan discard"),
  );

  section.append(actions, editor);
  container.append(section);
  return container;
}

/** The authenticated POST /api/input the "Nova nota" button performs. */
export function sendNote(documentRef, token, text) {
  return documentRef.defaultView.fetch("/api/input", {
    method: "POST",
    headers: { "Content-Type": "application/json", "X-Learning-OS-Token": token },
    body: JSON.stringify({ text: noteCommand(text) }),
  });
}

/** S-170 — the command "Editar" sends; the id is the one in the Markdown header. */
export function editCommand(id, text) {
  return `/note edit ${textOf(id)} ${textOf(text).trim()}`;
}

/** S-170 — the command "Apagar" sends after confirmation. */
export function deleteCommand(id) {
  return `/note delete ${textOf(id)}`;
}

function noteId(note) {
  return textOf(note?.id);
}

function confirmDelete(documentRef, title) {
  const view = documentRef?.defaultView;
  if (view === null || view === undefined || typeof view.confirm !== "function") return true;
  return view.confirm(`Apagar "${title}"? Uma cópia fica na lixeira por 30 dias.`);
}

/**
 * S-230 — the closed Caderno is a quiet panel: why it is closed, when it
 * reopens and the single way back to the attempt. S-150 keeps the note list
 * (and its learner-written titles) hidden while closed.
 */
export function renderCadernoClosed(body, documentRef = globalThis.document, destination = "estudar") {
  const doc = documentRef ?? globalThis.document;
  const where = destination === "concursos" ? "concursos" : "estudar";
  body.replaceChildren();

  const panel = element(doc, "section", "caderno-closed notice notice--info");
  panel.append(element(doc, "strong", "notice__title", CLOSED_LABEL));
  panel.append(element(doc, "p", "notice__text caderno-closed-why", CLOSED_WHY));
  panel.append(element(doc, "p", "notice__text caderno-closed-when", CLOSED_WHEN));

  const action = element(doc, "a", "btn btn--secondary caderno-closed-action", CLOSED_ACTION_LABEL);
  action.href = CLOSED_DESTINATION_HREF[where];
  action.setAttribute("data-destination", where);
  action.setAttribute(
    "aria-label",
    where === "concursos" ? `${CLOSED_ACTION_LABEL} em Concursos › Treinar` : `${CLOSED_ACTION_LABEL} em Estudar`,
  );
  panel.append(action);
  body.append(panel);
  return body;
}

/** S-230 — a training or simulation goes to Concursos › Treinar; anything else to Estudar. */
async function closedDestination(documentRef, token) {
  try {
    const response = await documentRef.defaultView.fetch(withToken("/api/view/exam.current", token), {
      headers: { "X-Learning-OS-Token": token },
    });
    if (!response.ok) return "estudar";
    const payload = await response.json();
    if (
      payload !== null &&
      typeof payload === "object" &&
      (payload.mode === "simulation" || payload.mode === "diagnostic" || typeof payload.examId === "string")
    ) {
      return "concursos";
    }
  } catch {
    // A missing live-session view means no training is open.
  }
  return "estudar";
}

/**
 * Draws the `caderno` payload with `textContent` only. `options.token` adds the
 * session token to the export link; `options.onScan` uses the existing `/scan`
 * flow (S-115) behind "Anexar foto ou scan".
 */
export function renderCaderno(view, body, onCommand, documentRef = globalThis.document, options = {}) {
  const doc = documentRef ?? globalThis.document;
  const command = typeof onCommand === "function" ? onCommand : () => {};
  const notes = Array.isArray(view?.notes) ? view.notes : [];
  let query = textOf(view?.query);
  let targetFilter = textOf(view?.targetId);
  let selectedKey = notes[0] === undefined ? "" : noteKey(notes[0]);
  let editingKey = "";
  let composerTextarea = null;

  const visibleNotes = () => {
    const wanted = query.trim().toLocaleLowerCase();
    return notes.filter((note) => {
      if (wanted.length > 0 && !textOf(note.text).toLocaleLowerCase().includes(wanted)) return false;
      if (targetFilter.length > 0 && textOf(note.targetId) !== targetFilter) return false;
      return true;
    });
  };

  const paint = () => {
    body.replaceChildren();

    const header = element(doc, "header", "caderno-header");
    header.append(
      element(doc, "h3", undefined, "Caderno"),
      element(doc, "p", "area-note", "suas anotações, ligadas ao que você estuda"),
    );
    const search = ui.input(doc, {
      type: "search",
      className: "input caderno-search",
      placeholder: "buscar",
      ariaLabel: "Buscar no caderno",
      value: query,
      onInput: () => {
        query = textOf(search.value);
        paint();
      },
    });
    header.append(ui.field(doc, { label: "Buscar no caderno", control: search }));
    header.append(
      targetFilterSelect(doc, view, targetFilter, (value) => {
        targetFilter = value;
        paint();
      }),
    );
    body.append(header);

    const scanCard = element(doc, "div", "caderno-scan-host");
    renderScanCard(scanCard, view?.pendingScan ?? options?.pendingScan, doc, command);
    body.append(scanCard);

    const layout = element(doc, "div", "caderno-layout");
    layout.append(
      notesSection(
        doc,
        visibleNotes(),
        selectedKey,
        (note) => {
          selectedKey = noteKey(note);
          paint();
        },
        () => {
          query = "";
          targetFilter = "";
          paint();
          if (composerTextarea !== null && typeof composerTextarea.focus === "function") composerTextarea.focus();
        },
      ),
    );
    layout.append(
      noteSection(
        doc,
        notes,
        selectedKey,
        view,
        command,
        options,
        targetFilter,
        (value) => {
          targetFilter = value;
          paint();
        },
        {
          editingKey,
          onEdit: (note) => {
            editingKey = noteKey(note);
            paint();
          },
          onCancel: () => {
            editingKey = "";
            paint();
          },
          onSave: (note, text) => {
            const id = noteId(note);
            const value = textOf(text).trim();
            if (id.length === 0 || value.length === 0) return;
            editingKey = "";
            command(editCommand(id, value));
          },
          onDelete: (note) => {
            const id = noteId(note);
            if (id.length === 0) return;
            if (confirmDelete(doc, noteTitle(note))) command(deleteCommand(id));
          },
          onComposer: (field) => {
            composerTextarea = field;
          },
        },
      ),
    );
    body.append(layout);

    if (notes.length === 0) {
      body.append(element(doc, "p", "area-note", "Ainda não há notas. Escreva a primeira acima."));
    }
    body.append(
      element(
        doc,
        "p",
        "caderno-closure-note",
        "O caderno conta como fonte: durante uma tentativa com a fonte fechada ou um simulado, ele fecha também.",
      ),
    );
  };

  paint();
  return body;
}

function targetFilterSelect(doc, view, current, onChange) {
  const select = ui.select(doc, { className: "select caderno-filter-target", ariaLabel: "Filtrar por assunto" });
  const all = element(doc, "option", undefined, "todos os assuntos");
  all.value = "";
  select.append(all);
  for (const target of Array.isArray(view?.targets) ? view.targets : []) {
    const option = element(doc, "option", undefined, target.statement || target.targetId);
    option.value = target.targetId;
    select.append(option);
  }
  select.value = current;
  select.addEventListener("change", () => onChange(textOf(select.value)));
  return ui.field(doc, { label: "Filtrar por assunto", control: select });
}

function notesSection(doc, notes, selectedKey, onSelect, onFirstNote) {
  const section = element(doc, "section", "caderno-recent");
  section.append(element(doc, "h3", undefined, "Notas recentes"));

  if (notes.length === 0) {
    const empty = element(doc, "div", "caderno-empty");
    empty.append(element(doc, "p", "area-note caderno-empty-text", "Nenhuma nota encontrada."));
    empty.append(
      button(
        doc,
        "escrever a primeira nota",
        () => {
          if (typeof onFirstNote === "function") onFirstNote();
        },
        "area-action quiet caderno-first-action",
      ),
    );
    section.append(empty);
    return section;
  }

  const list = element(doc, "div", "caderno-notes-list");
  for (const note of notes) {
    const item = ui.button(doc, {
      label: "",
      className: noteKey(note) === selectedKey ? "caderno-note selected" : "caderno-note",
      onClick: () => onSelect(note),
    });
    item.append(element(doc, "strong", "caderno-note-title", noteTitle(note)));
    item.append(element(doc, "span", "caderno-note-meta", noteMeta(note)));
    list.append(item);
  }
  section.append(list);
  return section;
}

function noteSection(doc, notes, selectedKey, view, onCommand, options, targetFilter, onTarget, edit = {}) {
  const section = element(doc, "section", "caderno-note-panel");
  const selected = notes.find((note) => noteKey(note) === selectedKey) ?? notes[0] ?? null;

  if (selected !== null) {
    section.append(element(doc, "strong", "caderno-note-heading", noteTitle(selected)));
    section.append(element(doc, "span", "caderno-note-meta", noteMeta(selected)));

    const canEdit = noteId(selected).length > 0;
    if (canEdit && edit.editingKey === noteKey(selected)) {
      const textarea = ui.textarea(doc, {
        className: "textarea caderno-edit-text",
        ariaLabel: "Editar a nota",
        value: textOf(selected.text),
      });
      section.append(ui.field(doc, { label: "Editar a nota", control: textarea }));

      const actions = element(doc, "div", "caderno-note-actions");
      actions.append(
        button(
          doc,
          "Salvar",
          () => {
            if (typeof edit.onSave === "function") edit.onSave(selected, textarea.value);
          },
          "area-action",
          "note edit",
        ),
        button(doc, "Cancelar", () => {
          if (typeof edit.onCancel === "function") edit.onCancel();
        }),
      );
      section.append(actions);
    } else {
      const text = element(doc, "div", "caderno-note-text");
      if (typeof renderMath === "function") text.append(renderMath(textOf(selected.text), doc));
      else text.textContent = textOf(selected.text);
      section.append(text);

      if (canEdit) {
        const actions = element(doc, "div", "caderno-note-actions");
        actions.append(
          button(
            doc,
            "Editar",
            () => {
              if (typeof edit.onEdit === "function") edit.onEdit(selected);
            },
            "area-action",
            "note edit",
          ),
          button(
            doc,
            "Apagar",
            () => {
              if (typeof edit.onDelete === "function") edit.onDelete(selected);
            },
            "area-action",
            "note delete",
          ),
        );
        section.append(actions);
      }
    }
  }

  const composer = element(doc, "div", "caderno-composer");
  composer.append(element(doc, "h3", undefined, "Nova nota"));

  const link = ui.select(doc, { className: "select caderno-new-target", ariaLabel: "Ligar a um assunto" });
  const none = element(doc, "option", undefined, "sem assunto");
  none.value = "";
  link.append(none);
  for (const target of Array.isArray(view?.targets) ? view.targets : []) {
    const option = element(doc, "option", undefined, target.statement || target.targetId);
    option.value = target.targetId;
    link.append(option);
  }
  link.value = textOf(targetFilter);
  link.addEventListener("change", () => {
    if (typeof onTarget === "function") onTarget(textOf(link.value));
  });
  composer.append(ui.field(doc, { label: "Ligar a um assunto", control: link }));

  const textarea = ui.textarea(doc, {
    className: "textarea caderno-new-text",
    ariaLabel: "Texto da nova nota",
    placeholder: "escreva aqui; fórmulas com $…$",
  });
  if (typeof edit.onComposer === "function") edit.onComposer(textarea);
  composer.append(ui.field(doc, { label: "Texto da nova nota", control: textarea }));

  composer.append(
    button(
      doc,
      "Nova nota",
      () => {
        const value = textOf(textarea.value).trim();
        if (value.length === 0) return;
        onCommand(noteCommand(value));
        textarea.value = "";
      },
      "area-action",
      "note",
    ),
  );

  composer.append(
    button(
      doc,
      "Anexar foto ou scan",
      () => {
        if (typeof options?.onScan === "function") void options.onScan();
      },
      "area-action caderno-scan",
      "scan",
    ),
  );

  const exportLink = element(doc, "a", "btn btn--secondary area-action caderno-export", "Exportar (Markdown)");
  exportLink.href = withToken(textOf(view?.exportPath) || "/api/notebook/export", options?.token);
  exportLink.setAttribute("download", "caderno.zip");
  composer.append(exportLink);
  composer.append(element(doc, "p", "caderno-folder", `pasta: ${textOf(view?.folder)}`));

  section.append(composer);
  return section;
}

function renderPlaceholder(body, documentRef) {
  body.replaceChildren();
  const section = element(documentRef, "section", "area-placeholder");
  section.append(
    element(documentRef, "h3", undefined, "em breve"),
    element(documentRef, "p", "area-note", `Esta área ainda não tem tela; a spec ${PLACEHOLDER_SPEC} a preenche.`),
  );
  body.append(section);
  return body;
}

async function requestJson(documentRef, token, path) {
  const response = await documentRef.defaultView.fetch(withToken(path, token), {
    headers: { "X-Learning-OS-Token": token },
  });
  let payload = null;
  try {
    payload = await response.json();
  } catch {
    payload = null;
  }
  if (!response.ok) {
    const message =
      payload !== null && typeof payload === "object" && typeof payload.error === "string"
        ? payload.error
        : `resposta ${response.status}`;
    const error = new Error(message);
    error.status = response.status;
    throw error;
  }
  return payload;
}

/** The router hook. Without a live browser session it keeps the placeholder. */
export function render(body, documentRef = globalThis.document, options = {}) {
  const doc = documentRef ?? globalThis.document;
  const view = doc?.defaultView ?? null;
  const token = view === null ? "" : tokenOf(view);
  if (view === null || typeof view.fetch !== "function" || token === "") {
    return renderPlaceholder(body, doc);
  }

  body.replaceChildren(ui.loading(doc, { onRetry: () => void reload() }));

  const reload = async () => {
    try {
      const payload = await requestJson(doc, token, "/api/view/caderno");
      renderCaderno(payload, body, onCommand, doc, { token, onScan });
    } catch (error) {
      if (error !== null && typeof error === "object" && error.status === 423) {
        const destination = await closedDestination(doc, token);
        renderCadernoClosed(body, doc, destination);
        return;
      }
      body.replaceChildren(
        element(
          doc,
          "p",
          "toast error",
          noticeFormat.clientErrorNotice("Não consegui carregar a área. Tente de novo.", error),
        ),
      );
    }
  };

  const onCommand = (command) => {
    void sendCommand(doc, token, command).then(() => reload());
  };

  // S-203 — the page's own scan flow also shows the transcription card, so the
  // caller may hand in the composer's scan handler instead.
  const onScan =
    typeof options?.onScan === "function"
      ? () => options.onScan()
      : async () => {
          try {
            await doc.defaultView.fetch("/api/scan", {
              method: "POST",
              headers: { "X-Learning-OS-Token": token },
            });
          } finally {
            await reload();
          }
        };

  void reload();
  return body;
}

async function sendCommand(documentRef, token, command) {
  await documentRef.defaultView.fetch("/api/input", {
    method: "POST",
    headers: { "Content-Type": "application/json", "X-Learning-OS-Token": token },
    body: JSON.stringify({ text: command }),
  });
}
