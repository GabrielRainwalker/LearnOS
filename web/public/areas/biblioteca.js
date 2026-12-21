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
const noticeFormat = await import(`../shell/notice-format.js${FILTER_SUFFIX}`);
const { formatUsd } = await import(`./progresso.js${FILTER_SUFFIX}`);
// S-209 — the browser copy of the S-198 rule, so the material page folds the
// same entries the extension comments out in a chapter editor.
const { isFrontOrBackMatter } = await import(`../ui-dialog.js${FILTER_SUFFIX}`);

/** S-198 — the token of the page, read when a request is sent. */
function sessionToken() {
  try {
    return new URL(window.location.href).searchParams.get("t") ?? "";
  } catch {
    return "";
  }
}

/** The kind the generic upload route accepts, from the file name. */
export function uploadKindFor(name) {
  const lower = String(name ?? "").toLowerCase();
  if (lower.endsWith(".pdf")) return "pdf";
  if (lower.endsWith(".png") || lower.endsWith(".jpg") || lower.endsWith(".jpeg")) return "image";
  if (lower.endsWith(".json")) return "profile";
  if (lower.endsWith(".ics")) return "ics";
  return null;
}

/** A binary string for `btoa`, in chunks so a large file does not overflow. */
export function base64Of(bytes) {
  let binary = "";
  for (let offset = 0; offset < bytes.length; offset += 0x8000) {
    binary += String.fromCharCode(...bytes.subarray(offset, offset + 0x8000));
  }
  return btoa(binary);
}

/** S-198 — uploads one file to the generic route and returns its inbox path. */
export async function uploadInboxFile(file, kind) {
  const bytes = new Uint8Array(await file.arrayBuffer());
  const token = sessionToken();
  const response = await fetch("/api/upload", {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      ...(token.length > 0 ? { "X-Learning-OS-Token": token } : {}),
    },
    body: JSON.stringify({ name: file.name, kind, base64: base64Of(bytes) }),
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
    throw new Error(message);
  }
  return typeof payload?.path === "string" ? payload.path : "";
}

/** S-198 — the command a dropped PDF or image becomes. */
export function dropCommand(kind, path) {
  if (kind === "pdf") return `/library import "${path}"`;
  if (kind === "image") return `/scan "${path}"`;
  return null;
}

/** S-198 — "importando… página X de Y" when the extension reports it. */
export function importProgressText(statusText) {
  if (typeof statusText !== "string" || !/importando/iu.test(statusText)) return null;
  const pages = /p[áa]gina\s+(\d+)\s+de\s+(\d+)/iu.exec(statusText);
  if (pages === null) return "importando…";
  return `importando… página ${Number(pages[1])} de ${Number(pages[2])}`;
}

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

const LIBRARY_SUBCOMMANDS = [
  "import",
  "figures",
  "classify",
  "review",
  "chapters",
  "items",
  "prepare",
  "reextract",
  "cover",
];

/** S-247 — the prepare status line, read as chapter progress. */
export function prepareStatus(statusText) {
  if (typeof statusText !== "string" || !/Preparando o livro/iu.test(statusText)) return null;
  const chapter = /Preparando o livro:\s*capítulo\s+(\d+)\s+de\s+(\d+)/iu.exec(statusText);
  if (chapter === null) return null;
  const n = Number(chapter[1]);
  const of = Number(chapter[2]);
  if (!Number.isInteger(n) || !Number.isInteger(of) || n < 1 || of < 1) return null;
  const sourceMatch = /Preparando o livro:\s*capítulo\s+\d+\s+de\s+\d+\s*·\s*([^\s·]+)/u.exec(statusText);
  const candidate = sourceMatch?.[1] ?? null;
  const sourceId = candidate === null || candidate === "chamada" || candidate === "trecho" ? null : candidate;
  return { sourceId, chapter: n, total: of };
}

function formatUsdText(value) {
  const amount = Number(value);
  return Number.isFinite(amount) ? formatUsd(amount) : "—";
}

function prepareEstimateText(prepare) {
  const chapters = Number(prepare?.chapters ?? 0);
  const calls = Number(prepare?.calls ?? 0);
  const cost =
    typeof prepare?.estimateUsd === "number" && Number.isFinite(prepare.estimateUsd)
      ? ` · cerca de US$ ${formatUsdText(prepare.estimateUsd)}`
      : "";
  return `${chapters} ${chapters === 1 ? "capítulo" : "capítulos"} · ~${calls} chamadas ao modelo${cost}`;
}

function preparingFor(source, statusText) {
  const progress = prepareStatus(statusText);
  if (progress === null) return null;
  if (progress.sourceId !== null && progress.sourceId !== source?.sourceId) return null;
  return progress;
}

function prepareStateOf(source) {
  if (source?.prepare === null) return null;
  if (source?.prepare !== undefined && typeof source.prepare === "object") return source.prepare;
  if (Number(source?.itemCount ?? 0) !== 0) return null;
  const main = (Array.isArray(source?.chapters) ? source.chapters : []).filter((chapter) => !chapterMatter(chapter));
  if (main.length === 0) return null;
  return { chapters: main.length, calls: main.length * 11, estimateUsd: null };
}

function prepareControl(source, onCommand, options) {
  const preparing = preparingFor(source, options?.status);
  if (preparing !== null) {
    const wrapper = element("div", "library-prepare library-prepare-progress");
    const busy = ui.button(document, {
      label: "Preparando…",
      className: "area-action library-preparing-button",
      onClick: () => {},
    });
    busy.disabled = true;
    busy.setAttribute("aria-disabled", "true");
    wrapper.append(
      busy,
      element("span", "area-note library-prepare-chapters", `capítulo ${preparing.chapter} de ${preparing.total}`),
    );
    return wrapper;
  }
  const prepare = prepareStateOf(source);
  if (prepare === null) return null;
  const wrapper = element("div", "library-prepare");
  wrapper.append(
    actionButton({ label: "Preparar o livro", command: `/library prepare ${source.sourceId}` }, onCommand),
    element("span", "area-note library-prepare-estimate", prepareEstimateText(prepare)),
  );
  return wrapper;
}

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

/** S-243 — the material's study screen URL. */
export function estudarMaterialHash(sourceId) {
  return `#/estudar/${encodeURIComponent(String(sourceId ?? ""))}`;
}

/**
 * S-243 — Biblioteca buttons navigate to the material's study screen. The
 * router passes `options.openMaterial` so the S-211 plan opens the material;
 * a bare module render keeps the legacy callback for the old direct tests.
 */
function navigateEstudar(sourceId, command, onCommand, options, legacyCommand = command) {
  const id = typeof sourceId === "string" ? sourceId.trim() : "";
  if (id.length === 0) return;
  if (options !== null && typeof options === "object" && typeof options.openMaterial === "function") {
    options.openMaterial(id, typeof command === "string" && command.trim().length > 0 ? command : null);
    return;
  }
  const hash = estudarMaterialHash(id);
  try {
    const view = typeof window === "undefined" ? null : window;
    if (view?.location !== undefined && view?.location !== null) {
      view.location.hash = hash;
      if (typeof view.dispatchEvent === "function") view.dispatchEvent({ type: "hashchange" });
    }
  } catch {
    // The hash is display state; a disabled location leaves the page intact.
  }
  if (typeof legacyCommand === "string" && legacyCommand.trim().length > 0 && typeof onCommand === "function") {
    onCommand(legacyCommand);
  }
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
 * 7 itens · 1 de 3 objetivos". When the title already starts with its own chapter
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
    `${met} de ${total} objetivos`
  );
}

/**
 * S-216 — the material page's chapter line: the outline position, the book's
 * own number and sentence-case title, then only the counts that exist.
 * "Cap. 5 · 1 Vectors and kinematics · p. 81–120 · 4 itens · 2 de 3 objetivos".
 */
export function materialChapterLabel(chapter) {
  const number = Number(chapter?.number ?? chapter?.ord ?? 0);
  const title = String(chapter?.title ?? "").trim();
  const start = chapter?.startPage ?? "?";
  const end = chapter?.endPage ?? "?";
  const items = Number(chapter?.itemCount ?? 0);
  const total = Number(chapter?.targetCount ?? 0);
  const met = Number(chapter?.met ?? 0);

  const parts = [`Cap. ${number}`];
  if (title.length > 0) parts.push(title);
  parts.push(`p. ${start}–${end}`, items > 0 ? `${items} itens` : "sem perguntas");
  if (total > 0) parts.push(`${met} de ${total} objetivos`);
  return parts.join(" · ");
}

function chapterRow(chapter, sourceId, onCommand, statusText, onCancel, label = chapterLabel, options = {}) {
  const row = element("li", "library-chapter");
  const ord = Number(chapter?.ord ?? 0);
  const generation = generationFor(statusText, sourceId, ord);
  row.append(element("span", "library-chapter-line", label(chapter)));

  const buttons = element("span", "target-actions");
  buttons.append(element("span", "sep", " "));
  if (typeof chapter?.targetId === "string" && chapter.targetId.length > 0) {
    const studyCommand = `/study ${chapter.targetId}`;
    buttons.append(
      markCommand(
        ui.button(document, {
          label: "Estudar",
          kind: "primary",
          className: "area-action primary",
          onClick: () => navigateEstudar(sourceId, studyCommand, onCommand, options),
        }),
        commandFamily(studyCommand, LIBRARY_SUBCOMMANDS),
      ),
    );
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
function figureGrid(source, figureUrl, onCommand) {
  const figures = Array.isArray(source?.figureList) ? source.figureList : [];
  if (figures.length === 0) return null;

  const details = element("details", "library-figures");
  details.append(element("summary", "library-figures-title", `${figures.length} figuras`));
  const grid = element("div", "library-figure-grid");
  figures.forEach((figure, index) => {
    const card = element("figure", "library-figure");
    const image = document.createElement("img");
    image.className = "library-figure-thumb";
    image.src = figureUrl(figure.assetId);
    image.alt = `figura ${index + 1} de ${source.title ?? "fonte"}`;
    image.loading = "lazy";
    card.append(image);

    // S-198 — each figure offers "abrir" and the one stimulus action it can
    // take now: approve when it is not approved, revoke when it is.
    const actions = element("div", "library-figure-actions");
    actions.append(
      markCommand(
        ui.button(document, {
          label: "abrir",
          className: "area-action library-figure-open",
          onClick: () => onCommand(`/figure ${figure.assetId}`),
        }),
        "figure",
      ),
    );
    const approve = figure.approved === true;
    actions.append(
      markCommand(
        ui.button(document, {
          label: approve ? "retirar" : "usar como estímulo",
          className: "area-action library-figure-stimulus",
          onClick: () => onCommand(approve ? `/figure revoke ${figure.assetId}` : `/figure approve ${figure.assetId}`),
        }),
        approve ? "figure revoke" : "figure approve",
      ),
    );
    card.append(actions);
    grid.append(card);
  });
  details.append(grid);
  return details;
}

/** S-198 — one command argument, quoted; the library tokenizer has no escapes. */
function commandArgument(value) {
  return `"${String(value ?? "")
    .replaceAll('"', "'")
    .replaceAll(/\s+/gu, " ")
    .trim()}"`;
}

/** S-198 — the pending proposals of one source and the three decisions. */
function reviewPanel(source, onCommand) {
  const panel = element("section", "library-review");
  panel.hidden = true;
  const items = Array.isArray(source?.reviewItems) ? source.reviewItems : [];
  panel.append(element("h4", undefined, "Revisar itens"));
  if (items.length === 0) {
    panel.append(element("p", "area-note", "nenhuma proposta pendente."));
    return panel;
  }

  for (const item of items) {
    const row = element("div", "library-review-item");
    row.append(element("p", "area-note", String(item.statement ?? item.targetId ?? "")));
    const statement = ui.input(document, {
      className: "input library-review-edit",
      ariaLabel: "Enunciado do item",
      value: String(item.statement ?? ""),
    });
    const reason = ui.input(document, {
      className: "input library-review-reason",
      placeholder: "motivo (opcional)",
      ariaLabel: "Motivo da rejeição",
    });
    const actions = element("span", "area-actions");
    actions.append(
      markCommand(
        ui.button(document, {
          label: "aprovar",
          kind: "primary",
          className: "area-action primary",
          onClick: () => onCommand(`/library review ${source.sourceId} approve`),
        }),
        "library review",
      ),
      markCommand(
        ui.button(document, {
          label: "editar",
          className: "area-action",
          onClick: () =>
            onCommand(`/library review ${source.sourceId} edit statement ${commandArgument(statement.value)}`),
        }),
        "library review",
      ),
      markCommand(
        ui.button(document, {
          label: "rejeitar",
          className: "area-action",
          onClick: () =>
            onCommand(
              `/library review ${source.sourceId} reject${reason.value.trim() === "" ? "" : ` ${commandArgument(reason.value)}`}`,
            ),
        }),
        "library review",
      ),
    );
    row.append(ui.field(document, { label: "Enunciado", control: statement }), reason, actions);
    panel.append(row);
  }
  return panel;
}

/**
 * S-198 — the "⋯" menu of one source. Every entry sends an existing command:
 * reextract, figures, classify and review. Removal has no command yet, so no
 * button is invented; `web/command-map.ts` has no entry for it.
 */
function sourceMenu(source, onCommand, onShowFigures, onShowReview) {
  const wrapper = element("span", "library-menu");
  const panel = element("div", "library-menu-panel");
  panel.hidden = true;
  const toggle = ui.button(document, {
    label: "⋯",
    className: "area-action library-menu-toggle",
    onClick: () => {
      panel.hidden = !panel.hidden;
    },
  });
  toggle.setAttribute("aria-label", "Menu da fonte");

  const confirmFn =
    typeof window !== "undefined" && typeof window.confirm === "function" ? window.confirm.bind(window) : () => true;

  panel.append(
    markCommand(
      ui.button(document, {
        label: "Reprocessar texto",
        className: "area-action",
        onClick: () => {
          if (!confirmFn("Os itens são mantidos; só o texto é reconstruído. Reprocessar?")) return;
          onCommand(`/library reextract ${source.sourceId}`);
        },
      }),
      "library reextract",
    ),
    markCommand(
      ui.button(document, {
        label: "Figuras",
        className: "area-action",
        onClick: () => {
          onShowFigures();
          onCommand(`/library figures ${source.sourceId}`);
        },
      }),
      "library figures",
    ),
    markCommand(
      ui.button(document, {
        label: "Classificar",
        className: "area-action",
        onClick: () => onCommand(`/library classify ${source.sourceId}`),
      }),
      "library classify",
    ),
    markCommand(
      ui.button(document, {
        label: "Preparar o livro",
        className: "area-action",
        onClick: () => onCommand(`/library prepare ${source.sourceId}`),
      }),
      "library prepare",
    ),
  );
  panel.append(
    markCommand(
      ui.button(document, {
        label: "Revisar itens",
        className: "area-action",
        onClick: () => {
          onShowReview();
          onCommand(`/library review ${source.sourceId}`);
        },
      }),
      "library review",
    ),
  );
  // S-233 — only sources that still have contents/index-like chapters offer
  // the cleanup; the command itself asks for confirmation.
  const hasMatter = (Array.isArray(source?.chapters) ? source.chapters : []).some((chapter) => chapterMatter(chapter));
  if (hasMatter) {
    panel.append(
      markCommand(
        ui.button(document, {
          label: "Limpar seções de sumário e índice",
          className: "area-action",
          onClick: () => onCommand(`/library chapters ${source.sourceId} --prune`),
        }),
        "library chapters",
      ),
    );
  }

  wrapper.append(toggle, panel);
  return wrapper;
}

/** S-198 — the top of the Biblioteca: drop a file or pick one, no command. */
function uploadArea(onCommand, options) {
  const section = element("section", "library-drop");
  section.append(
    element("p", "library-drop-title", "Solte aqui um PDF ou fotos de páginas"),
    element("p", "area-note", "os arquivos ficam na pasta de dados; nada entra no repositório."),
  );

  // S-207 — the native picker stays in the DOM (clickable, focusable and
  // announced) but never paints a second "Escolher arquivos" control.
  const input = ui.input(document, { type: "file", className: "input library-file-input visually-hidden" });
  input.multiple = true;
  input.accept = ".pdf,.png,.jpg,.jpeg,.json,.ics";
  const open = markCommand(
    ui.button(document, {
      label: "Abrir arquivo",
      kind: "primary",
      className: "area-action primary library-file-open",
      onClick: () => input.click(),
    }),
    "library import",
  );
  const progress = element("p", "area-note library-import-progress", "");
  progress.hidden = true;

  const report = (message, error = false) => {
    progress.hidden = false;
    progress.className = error ? "toast error library-import-progress" : "area-note library-import-progress";
    progress.textContent = message;
  };

  const handleFiles = async (files) => {
    for (const file of Array.from(files ?? [])) {
      const kind = uploadKindFor(file.name);
      if (kind === null) {
        report("Não aceito esse tipo de arquivo. Envie PDF, imagem, JSON ou calendário (.ics).", true);
        continue;
      }
      const startedAt = Date.now();
      report(`importando… ${clockText(0)}`);
      let handedOff = false;
      try {
        const path = await uploadInboxFile(file, kind);
        const command = dropCommand(kind, path);
        if (command !== null) {
          onCommand(command);
          handedOff = true;
          progress.hidden = true;
        } else report(`arquivo enviado: ${path}`);
      } catch (error) {
        report(noticeFormat.clientErrorNotice("Não consegui enviar o arquivo. Tente de novo.", error), true);
      } finally {
        const elapsed = Date.now() - startedAt;
        if (!handedOff && progress.textContent.startsWith("importando")) {
          report(`importando… ${clockText(elapsed)}`);
        }
      }
    }
  };

  input.addEventListener("change", () => void handleFiles(input.files));
  section.addEventListener("dragover", (event) => {
    if (typeof event?.preventDefault === "function") event.preventDefault();
    section.classList.add("library-drop-active");
  });
  section.addEventListener("dragleave", () => section.classList.remove("library-drop-active"));
  section.addEventListener("drop", (event) => {
    if (typeof event?.preventDefault === "function") event.preventDefault();
    section.classList.remove("library-drop-active");
    void handleFiles(event?.dataTransfer?.files);
  });

  const status = importProgressText(options?.status);
  if (status !== null) report(status);

  section.append(open, input, progress);
  return section;
}

function clockText(elapsedMs) {
  const total = Math.max(0, Math.floor(Number(elapsedMs) / 1000));
  return `${Math.floor(total / 60)}:${String(total % 60).padStart(2, "0")}`;
}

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

function sourceCard(source, onCommand, figureUrl, statusText, onCancel, options = {}) {
  const card = element("article", "library-source");
  // S-191 — the title is not source text: the learner always sees it. Only the
  // blocks (edition, figures, page text) stay closed with the source.
  const heading = typeof source?.title === "string" && source.title.length > 0 ? source.title : "fonte";
  const titleRow = element("div", "library-source-head");
  titleRow.append(element("h3", undefined, String(heading)));

  const chapters = Array.isArray(source.chapters) ? source.chapters : [];
  const chapterCount = typeof source.chapterCount === "number" ? source.chapterCount : chapters.length;
  const pages = typeof source.pages === "number" ? `${source.pages} páginas · ` : "";
  const total = Number(source.progress?.total ?? 0);
  const met = Number(source.progress?.met ?? 0);
  titleRow.append(
    element(
      "p",
      "area-note",
      `${pages}${chapterCount > 0 ? `${chapterCount} capítulos` : "capítulos não definidos"} · ` +
        `${Number(source.itemCount ?? 0)} itens · ${met}/${total} objetivos`,
    ),
  );
  card.append(titleRow);

  const figures = figureGrid(source, figureUrl, onCommand);
  const review = reviewPanel(source, onCommand);
  const menu = sourceMenu(
    source,
    onCommand,
    () => {
      if (figures !== null) figures.open = true;
    },
    () => {
      review.hidden = false;
    },
  );
  titleRow.append(menu);
  // S-242 — the legacy library list keeps the cover choice control too.
  titleRow.append(coverMenu(source, coverChoiceOf(source), onCommand));

  if (chapters.length > 0) {
    const list = element("ol", "library-chapters");
    for (const chapter of chapters) {
      list.append(chapterRow(chapter, source.sourceId, onCommand, statusText, onCancel, chapterLabel, options));
    }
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

  if (figures !== null) card.append(figures);
  card.append(review);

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

/** S-209 — the kind in the learner's language; `other` is the safe default. */
const MATERIAL_KIND_LABELS = { book: "livro", apostila: "apostila", other: "outro" };

export function materialKindLabel(kind) {
  return MATERIAL_KIND_LABELS[kind] ?? MATERIAL_KIND_LABELS.other;
}

/** S-209 — the source id `#/biblioteca/<sourceId>` names, or null for the shelf. */
export function materialIdFromHash(hash) {
  const raw = typeof hash === "string" ? hash : "";
  const match = /^#\/biblioteca\/([^/?#]+)/u.exec(raw);
  if (match === null || match[1] === undefined) return null;
  try {
    return decodeURIComponent(match[1]);
  } catch {
    return match[1];
  }
}

function materialHash(sourceId) {
  return `#/biblioteca/${encodeURIComponent(String(sourceId ?? ""))}`;
}

/** S-209 — default order: last studied (newest first), then title. */
export function sortMaterials(sources) {
  return [...(Array.isArray(sources) ? sources : [])].sort((left, right) => {
    const leftTime = left?.lastStudiedAt ? Date.parse(left.lastStudiedAt) : Number.NaN;
    const rightTime = right?.lastStudiedAt ? Date.parse(right.lastStudiedAt) : Number.NaN;
    const leftStudied = Number.isFinite(leftTime);
    const rightStudied = Number.isFinite(rightTime);
    if (leftStudied && rightStudied && leftTime !== rightTime) return rightTime - leftTime;
    if (leftStudied !== rightStudied) return leftStudied ? -1 : 1;
    return String(left?.title ?? left?.sourceId ?? "").localeCompare(
      String(right?.title ?? right?.sourceId ?? ""),
      "pt-BR",
    );
  });
}

/** `2026-12-12T…` → `12/12/2026`, in the learner's calendar (UTC storage). */
export function studyDateText(iso) {
  if (typeof iso !== "string" || iso.length === 0) return null;
  const ms = Date.parse(iso);
  if (!Number.isFinite(ms)) return null;
  return new Intl.DateTimeFormat("pt-BR", {
    day: "2-digit",
    month: "2-digit",
    year: "numeric",
    timeZone: "UTC",
  }).format(new Date(ms));
}

function withToken(path) {
  if (typeof path !== "string" || path.length === 0) return path;
  const token = sessionToken();
  return token.length > 0 ? `${path}${path.includes("?") ? "&" : "?"}t=${encodeURIComponent(token)}` : path;
}

/** S-216 — words that do not contribute an initial to a placeholder cover. */
const INITIAL_STOPWORDS = new Set([
  "a",
  "an",
  "as",
  "da",
  "das",
  "de",
  "do",
  "dos",
  "e",
  "em",
  "o",
  "os",
  "of",
  "para",
  "the",
  "to",
  "and",
]);

/** S-216 — "Estruturas de dados" → "ED"; at most two initials, never "sem capa". */
export function materialInitials(title) {
  const words = String(title ?? "")
    .trim()
    .split(/\s+/u)
    .filter((word) => word.length > 0);
  const meaningful = words.filter((word) => !INITIAL_STOPWORDS.has(word.toLocaleLowerCase("pt-BR")));
  const chosen = meaningful.length > 0 ? meaningful : words;
  const initials = chosen
    .slice(0, 2)
    .map((word) => [...word][0] ?? "")
    .join("")
    .toLocaleUpperCase("pt-BR");
  return initials.length > 0 ? initials : "?";
}

/** S-242 — the fixed six-colour palette of the simple cover. */
export const COVER_PALETTE = ["#2f4858", "#33658a", "#5b4b8a", "#7a3e65", "#8a4b2f", "#3f6b4a"];

/** S-242 — stable FNV-1a hash of the source id, picking one of the six colours. */
export function materialCoverColor(sourceId) {
  const text = String(sourceId ?? "");
  let hash = 2166136261;
  for (let index = 0; index < text.length; index += 1) {
    hash ^= text.charCodeAt(index);
    hash = Math.imul(hash, 16777619);
  }
  return COVER_PALETTE[(hash >>> 0) % COVER_PALETTE.length];
}

function coverChoiceOf(source) {
  const cover = source?.cover;
  const sourceId = String(source?.sourceId ?? "");
  const fallbackUrl = `/api/source/${encodeURIComponent(sourceId)}/cover.png`;
  if (cover !== null && typeof cover === "object" && (cover.kind === "page" || cover.kind === "simple")) {
    const page = Number(cover.page);
    return {
      kind: cover.kind,
      page: Number.isSafeInteger(page) && page >= 1 ? page : 1,
      url: typeof cover.url === "string" && cover.url.length > 0 ? cover.url : fallbackUrl,
    };
  }
  // S-209 fixtures may still carry the old `coverUrl`; the page route moved to
  // the cover route in S-242 and a missing cover defaults to page 1.
  if (typeof source?.coverUrl === "string" && source.coverUrl.length > 0) {
    return { kind: "page", page: 1, url: source.coverUrl };
  }
  return { kind: "page", page: 1, url: fallbackUrl };
}

function simpleCover(source) {
  const cover = element("div", "library-card-cover library-card-cover-simple");
  cover.style.backgroundColor = materialCoverColor(source?.sourceId);
  cover.style.color = "#ffffff";
  cover.style.boxSizing = "border-box";
  cover.style.display = "flex";
  cover.style.flexDirection = "column";
  cover.style.gap = "0.35rem";
  cover.style.justifyContent = "center";
  cover.style.padding = "0.75rem";
  cover.setAttribute("aria-label", `capa de ${source?.title ?? "material"}`);

  const title = element(
    "span",
    "library-card-cover-simple-title",
    String(source?.title ?? source?.sourceId ?? "material"),
  );
  title.style.fontFamily = "var(--font-serif)";
  title.style.fontSize = "1.05rem";
  title.style.fontWeight = "600";
  title.style.lineHeight = "1.25";
  cover.append(title);

  const author = typeof source?.author === "string" ? source.author.trim() : "";
  if (author.length > 0) {
    const line = element("span", "library-card-cover-simple-author", author);
    line.style.fontFamily = "var(--font-serif)";
    line.style.fontSize = "0.85rem";
    line.style.fontStyle = "italic";
    line.style.opacity = "0.9";
    cover.append(line);
  }
  return cover;
}

function coverMenu(source, choice, onCommand) {
  const menu = element("div", "library-cover-menu");
  const panel = element("div", "library-cover-menu-panel");
  panel.hidden = true;
  panel.setAttribute("role", "menu");
  panel.append(element("p", "library-cover-menu-title", "Capa"));

  const toggle = ui.button(document, {
    label: "⋯",
    className: "area-action library-cover-toggle",
    onClick: () => {
      panel.hidden = !panel.hidden;
    },
  });
  toggle.setAttribute("aria-label", "Opções da capa");

  const close = () => {
    panel.hidden = true;
  };
  const markSelected = (button, selected) => {
    button.setAttribute("aria-pressed", selected ? "true" : "false");
    if (selected) {
      button.setAttribute("aria-checked", "true");
      button.className = `${String(button.className ?? "")} selected`.trim();
    }
    return button;
  };

  const pageOne = markSelected(
    ui.button(document, {
      label: "Página 1 do PDF",
      className: "area-action library-cover-choice",
      onClick: () => {
        close();
        onCommand(`/library cover ${source.sourceId} page 1`);
      },
    }),
    choice.kind === "page" && choice.page === 1,
  );
  const simple = markSelected(
    ui.button(document, {
      label: "Capa simples",
      className: "area-action library-cover-choice",
      onClick: () => {
        close();
        onCommand(`/library cover ${source.sourceId} simple`);
      },
    }),
    choice.kind === "simple",
  );
  const otherPage = markSelected(
    ui.button(document, {
      label: "Usar outra página…",
      className: "area-action library-cover-choice",
      onClick: () => {
        close();
        const pages = Number(source?.pages);
        if (!Number.isSafeInteger(pages) || pages < 1) return;
        const ask = typeof window !== "undefined" && typeof window.prompt === "function" ? window.prompt : null;
        if (ask === null) return;
        const raw = ask.call(window, `Página da capa (1-${pages})`, String(choice.page));
        if (raw === null || raw === undefined) return;
        const page = Number(String(raw).trim());
        if (!Number.isSafeInteger(page) || page < 1 || page > pages) return;
        onCommand(`/library cover ${source.sourceId} page ${page}`);
      },
    }),
    choice.kind === "page" && choice.page !== 1,
  );
  for (const entry of [pageOne, simple, otherPage]) markCommand(entry, "library cover");
  panel.append(pageOne, simple, otherPage);
  menu.append(toggle, panel);
  return menu;
}

function materialCover(source, onCommand) {
  const choice = coverChoiceOf(source);
  const wrapper = element("div", "library-cover");
  wrapper.style.position = "relative";
  const host = element("div", "library-cover-host");
  let notice = null;

  const useSimple = (withNotice) => {
    host.replaceChildren(simpleCover(source));
    if (withNotice && notice === null) {
      notice = element(
        "p",
        "area-note library-card-cover-notice",
        "Não consegui ler a página 1, então usei a capa simples.",
      );
      wrapper.append(notice);
    }
  };

  if (choice.kind === "simple") {
    useSimple(false);
  } else {
    const image = document.createElement("img");
    image.className = "library-card-cover";
    image.src = withToken(choice.url);
    image.alt = `capa de ${source?.title ?? "material"}`;
    image.loading = "lazy";
    image.addEventListener("error", () => useSimple(true));
    host.append(image);
  }

  const menu = coverMenu(source, choice, onCommand);
  const toggle = menu.children[0];
  toggle.style.position = "absolute";
  toggle.style.right = "0.35rem";
  toggle.style.top = "0.35rem";
  wrapper.append(host, menu);
  return wrapper;
}

function materialProgress(source) {
  const met = Number(source?.progress?.met ?? 0);
  const total = Number(source?.progress?.total ?? 0);
  return ui.progressBar(document, {
    value: total > 0 ? met / total : 0,
    detail: `${met}/${total} objetivos`,
    className: "library-card-progress",
  });
}

/** S-209 — one shelf card: cover, title, kind, progress, last study and "⋯". */
function materialCard(source, onCommand, options = {}) {
  const card = element("article", "library-card");
  const head = element("div", "library-card-head");
  const title = element("a", "library-card-title", String(source?.title ?? source?.sourceId ?? "material"));
  title.href = materialHash(source?.sourceId);
  head.append(
    title,
    sourceMenu(
      source,
      onCommand,
      () => {},
      () => {},
    ),
  );

  const chapters = Number(source?.chapterCount ?? 0);
  const pages = typeof source?.pages === "number" ? `${source.pages} páginas · ` : "";
  const meta = element(
    "p",
    "area-note library-card-meta",
    `${materialKindLabel(source?.kind)} · ${pages}${chapters > 0 ? `${chapters} capítulos` : "sem capítulos"} · ` +
      `${Number(source?.itemCount ?? 0)} itens`,
  );
  const studied = studyDateText(source?.lastStudiedAt);
  card.append(
    materialCover(source, onCommand),
    head,
    meta,
    materialProgress(source),
    element("p", "area-note library-card-last", studied === null ? "nunca estudado" : `último estudo ${studied}`),
  );
  const prepare = prepareControl(source, onCommand, options);
  if (prepare !== null) card.append(prepare);
  return card;
}

/** The discipline combobox is the S-191 one; the choice stays in the hash. */
function disciplinePicker(disciplines, selected, onSelect) {
  const items = [
    { id: "", label: "Todas" },
    ...disciplines.map((discipline) => ({ id: discipline, label: discipline })),
  ];
  let picker = null;
  picker = ui.combobox(document, {
    label: "Disciplina",
    currentLabel: selected ?? "Todas",
    placeholder: "buscar disciplina",
    className: "discipline-filter",
    groups: [{ id: "disciplines", label: "Disciplinas", items }],
    onSelect: (item) => {
      const choice = String(item.id);
      onSelect(choice === "" ? null : choice);
      picker.setCurrent(String(item.label));
    },
  });
  return picker;
}

/**
 * S-216 — under the shelf the gaps are one collapsed section. Catalog demos are
 * already out (the view marks them `demo`), and edital objects belong to their
 * concurso: they appear as a single count per edital, with the link to
 * Concursos, never as one row each.
 */
function libraryGapsSection(gaps) {
  const catalog = [];
  const editais = new Map();
  for (const gap of gaps) {
    if (gap?.demo === true) continue;
    if (gap?.origin === "edital") {
      const key = String(gap.profileId ?? gap.profileTitle ?? "edital");
      const entry = editais.get(key) ?? { title: String(gap.profileTitle ?? "concurso"), count: 0 };
      entry.count += 1;
      editais.set(key, entry);
      continue;
    }
    catalog.push(gap);
  }
  const groups = [...editais.values()];
  const total = catalog.length + groups.reduce((sum, group) => sum + group.count, 0);
  if (total === 0) return null;

  const section = element("details", "library-gaps");
  section.open = false;
  section.append(element("summary", "library-gaps-title", `O que ainda falta na biblioteca (${total})`));

  const list = element("ul", "gap-list");
  for (const gap of catalog) {
    const item = element("li", "library-gap list-row");
    const kind = gap.kind === "thin_source" ? "fonte rasa" : "sem fonte";
    item.append(element("span", "gap-line list-row__title", `${gap.statement ?? gap.label} · ${kind}`));
    item.append(element("span", "sep", " "));
    item.append(
      markCommand(
        ui.button(document, {
          label: "ver cobertura",
          className: "area-action list-row__action",
          onClick: () => onCommand("/coverage"),
        }),
        "/coverage",
      ),
    );
    list.append(item);
  }
  for (const group of groups) {
    const item = element("li", "library-gap library-gap-edital list-row");
    const noun = group.count === 1 ? "objeto" : "objetos";
    item.append(element("span", "gap-line list-row__title", `${group.count} ${noun} do ${group.title} sem fonte`));
    item.append(element("span", "sep", " "));
    const link = element("a", "gap-link list-row__action", "→ Concursos");
    link.href = "#/concursos/estudar";
    item.append(link);
    list.append(item);
  }
  section.append(list);
  return section;
}

function appendLibraryExtras(body, view, onCommand) {
  const gaps = Array.isArray(view.gaps) ? view.gaps : [];
  const gapsSection = libraryGapsSection(gaps);
  if (gapsSection !== null) body.append(gapsSection);

  const synthesisLines = (view.syntheses ?? []).map((synthesis) => {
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

/** S-209 — the shelf: upload zone, filter and one card per material. */
function renderShelf(view, body, onCommand, options) {
  body.append(uploadArea(onCommand, options));

  const disciplines = Array.isArray(view.disciplines) ? view.disciplines : [];
  const wanted = selectedDiscipline(currentHash());
  let selected = wanted !== null && disciplines.includes(wanted) ? wanted : null;

  const grid = element("section", "library-shelf");
  const renderCards = () => {
    grid.replaceChildren();
    for (const source of sortMaterials(view.sources)) {
      if (selected !== null && source.discipline !== selected) continue;
      grid.append(materialCard(source, onCommand, options));
    }
    if (grid.children.length === 0) grid.append(element("p", "area-note", "nenhuma fonte nesta disciplina."));
  };

  const picker = disciplinePicker(disciplines, selected, (choice) => {
    selected = choice;
    setHash(disciplineHash(currentHash(), selected));
    renderCards();
  });
  body.append(picker, grid);
  renderCards();
  appendLibraryExtras(body, view, onCommand);
}

function chapterMatter(chapter) {
  if (chapter?.matter === true) return true;
  return isFrontOrBackMatter(String(chapter?.title ?? ""));
}

/** S-209 — Capítulos: main chapters, front and back matter folded away. */
function materialChaptersPanel(source, onCommand, options) {
  const panel = element("div", "library-material-chapters");
  const chapters = Array.isArray(source?.chapters) ? source.chapters : [];
  const main = chapters.filter((chapter) => !chapterMatter(chapter));
  const other = chapters.filter((chapter) => chapterMatter(chapter));

  if (main.length === 0) {
    panel.append(element("p", "area-note", "Sem capítulos: divida o PDF para estudar por capítulo."));
  } else {
    const list = element("ol", "library-chapters");
    for (const chapter of main) {
      list.append(
        chapterRow(
          chapter,
          source.sourceId,
          onCommand,
          options?.status,
          options?.onCancel,
          materialChapterLabel,
          options,
        ),
      );
    }
    panel.append(list);
  }

  if (other.length > 0) {
    const details = element("details", "library-other-sections");
    details.open = false;
    details.append(element("summary", "library-other-sections-title", `outras seções (${other.length})`));
    const list = element("ol", "library-chapters library-other-sections-list");
    for (const chapter of other) {
      list.append(
        chapterRow(
          chapter,
          source.sourceId,
          onCommand,
          options?.status,
          options?.onCancel,
          materialChapterLabel,
          options,
        ),
      );
    }
    details.append(list);
    panel.append(details);
  }
  return panel;
}

/** S-209 — Perguntas: the items each chapter has, then the S-198 review list. */
function materialQuestionsPanel(source, onCommand) {
  const panel = element("section", "library-material-questions");
  panel.append(element("h3", undefined, "Perguntas por capítulo"));
  const chapters = Array.isArray(source?.chapters) ? source.chapters : [];
  if (chapters.length === 0) {
    panel.append(element("p", "area-note", "nenhum capítulo com perguntas."));
  } else {
    const list = element("ul", "area-list library-question-list");
    for (const chapter of chapters) {
      const items = Number(chapter?.itemCount ?? 0);
      list.append(
        element(
          "li",
          "library-question-chapter",
          `${String(chapter?.title ?? "seção")} · ${items > 0 ? `${items} itens` : "sem perguntas"}`,
        ),
      );
    }
    panel.append(list);
  }
  const review = reviewPanel(source, onCommand);
  review.hidden = false;
  panel.append(review);
  return panel;
}

/** S-209 — Figuras: the S-198 gallery; hidden sources have no figure list. */
function materialFiguresPanel(source, onCommand, options) {
  const figureUrl =
    typeof options?.figureUrl === "function"
      ? options.figureUrl
      : (assetId) => withToken(`/api/figure/${encodeURIComponent(assetId)}`);
  const gallery = figureGrid(source, figureUrl, onCommand);
  const panel = element("section", "library-material-figures");
  panel.append(gallery ?? element("p", "area-note", "nenhuma figura."));
  return panel;
}

/** `2026-12-12T…` → `12/12/2026`, the same date text the shelf uses (S-209). */
function patternDateText(iso) {
  return studyDateText(iso) ?? "";
}

/**
 * S-212 — the "padrões que tocam este material" strip. It lists only the
 * recurrences whose supporting attempts include this material's targets; gaps,
 * individual attempts and sessions stay in the history itself (S-210).
 */
function materialPatternsStrip(source) {
  const strip = element("section", "library-material-patterns");
  strip.append(element("h4", undefined, "padrões que tocam este material"));
  const patterns = Array.isArray(source?.patterns) ? source.patterns : [];
  if (patterns.length === 0) {
    strip.append(element("p", "area-note", "nenhum padrão toca este material."));
    return strip;
  }

  const list = element("ul", "area-list library-material-pattern-list");
  for (const pattern of patterns) {
    const item = element("li", "library-material-pattern");
    item.append(element("span", "pattern-skill", String(pattern?.skillLabel ?? pattern?.skill ?? "")));
    item.append(element("span", "sep", " "));
    item.append(
      element(
        "span",
        "pattern-hypothesis",
        typeof pattern?.hypothesis === "string" && pattern.hypothesis.length > 0
          ? pattern.hypothesis
          : "parece que há um padrão",
      ),
    );
    item.append(element("span", "sep", " "));
    item.append(
      element(
        "span",
        "pattern-detail",
        `${Number(pattern?.attempts ?? 0)} tentativa(s) em ${Number(pattern?.sessions ?? 0)} sessão(ões)`,
      ),
    );
    const last = patternDateText(pattern?.lastAt);
    if (last.length > 0) {
      item.append(element("span", "sep", " "), element("span", "pattern-last", `última em ${last}`));
    }
    list.append(item);
  }
  strip.append(list);
  return strip;
}

/* — S-210: the material's history — */

const HISTORY_LIMIT = 30;
const HISTORY_RESULT_LABELS = { certo: "certo", errado: "errado", pendente: "pendente" };

/** `2026-12-12T…` → "12/12/2026", or a neutral placeholder. */
function historyDate(iso) {
  return studyDateText(iso) ?? "sem data";
}

function historyChapterText(chapter) {
  return typeof chapter === "number" && Number.isInteger(chapter) && chapter >= 1
    ? `capítulo ${chapter}`
    : "sem capítulo";
}

function historyEndLabel(state) {
  return state === "completed" ? "concluída" : "em andamento";
}

/** A skill id is not a label: underscores and hyphens never reach the screen. */
function historySkillText(skill) {
  const words = String(skill ?? "")
    .replaceAll("_", " ")
    .replaceAll("-", " ")
    .trim();
  return words.length === 0 ? "habilidade" : words;
}

/** S-210 — the tab sends its cursor as `q`; the server forwards that one field. */
function historyCursorUrl(sourceId, chapter, before) {
  const cursor = { sourceId, limit: HISTORY_LIMIT };
  if (typeof chapter === "number" && Number.isInteger(chapter) && chapter >= 1) cursor.chapter = chapter;
  if (typeof before === "string" && before.length > 0) cursor.before = before;
  return withToken(`/api/view/material.history?q=${encodeURIComponent(JSON.stringify(cursor))}`);
}

async function fetchHistory(url) {
  const response = await fetch(url, { headers: { "X-Learning-OS-Token": sessionToken() } });
  if (!response.ok) throw new Error(`histórico indisponível (${response.status})`);
  return response.json();
}

function historySummaryText(history) {
  const summary = history?.summary ?? {};
  const accuracy = Math.round(Number(summary.accuracy ?? 0) * 100);
  return `${Number(summary.sessions ?? 0)} sessões · ${Number(summary.attempts ?? 0)} tentativas · ${accuracy}% de acerto · ${Number(summary.openGaps ?? 0)} lacunas abertas`;
}

const HISTORY_HINT_LABELS = {
  none: "sem ajuda",
  H0: "sem ajuda",
  H1: "primeira",
  H2: "segunda",
  H3: "terceira",
  H4: "quarta",
  reveal: "com a resposta revelada",
};

/** One attempt row: prompt, result, hint and the diagnosis in plain words. */
function historyAttemptRow(attempt) {
  const row = element("li", `library-history-attempt result-${String(attempt?.result ?? "pendente")}`);
  row.append(element("span", "library-history-date", historyDate(attempt?.at)));
  row.append(element("span", "library-history-prompt", String(attempt?.prompt ?? "pergunta")));
  row.append(element("span", "library-history-result", HISTORY_RESULT_LABELS[attempt?.result] ?? "pendente"));
  const hint = String(attempt?.hintLevel ?? "none");
  if (hint !== "none") {
    const label = HISTORY_HINT_LABELS[hint];
    row.append(element("span", "library-history-hint", typeof label === "string" ? `dica ${label}` : "dica"));
  }
  const diagnosisLabel = attempt?.diagnosisLabel ?? attempt?.diagnosis;
  if (typeof diagnosisLabel === "string" && diagnosisLabel.length > 0) {
    row.append(element("span", "library-history-diagnosis", diagnosisLabel));
  }
  return row;
}

/** Sessions grouped and collapsible; their attempts live inside the group. */
function historySessionGroups(history) {
  const sessions = Array.isArray(history?.sessions) ? history.sessions : [];
  const attempts = Array.isArray(history?.attempts) ? history.attempts : [];
  if (sessions.length === 0) return [element("p", "area-note", "nenhuma sessão deste material.")];

  return sessions.map((session) => {
    const details = element("details", "library-history-session");
    details.open = false;
    const head = element("summary", "library-history-session-head");
    head.append(element("span", "library-history-date", historyDate(session.at)));
    head.append(element("span", "library-history-chapter", historyChapterText(session.chapter)));
    head.append(element("span", "library-history-target", String(session.targetStatement ?? "objetivo")));
    const slots = Array.isArray(session.slotsFilled) ? session.slotsFilled.length : 0;
    head.append(
      element(
        "span",
        "library-history-counts",
        `${Number(session.attempts ?? 0)} tentativas · ${slots} etapas preenchidas · ${historyEndLabel(session.endState)}`,
      ),
    );
    details.append(head);

    const list = element("ul", "area-list library-history-attempts");
    for (const attempt of attempts.filter((candidate) => candidate?.sessionId === session.sessionId)) {
      list.append(historyAttemptRow(attempt));
    }
    details.append(list);
    return details;
  });
}

function historyGapsSection(gaps) {
  const section = element("section", "library-history-gaps");
  if (!Array.isArray(gaps) || gaps.length === 0) return section;
  section.append(element("h4", undefined, "Lacunas abertas"));
  const list = element("ul", "area-list library-history-gap-list");
  for (const gap of gaps) {
    const label = String(gap?.diagnosisLabel ?? gap?.diagnosis ?? "sem diagnóstico");
    list.append(
      element(
        "li",
        "library-history-gap",
        `${historySkillText(gap?.skill)} · ${label} · ${Number(gap?.attempts ?? 0)} tentativas em ${Number(gap?.sessions ?? 0)} sessões`,
      ),
    );
  }
  section.append(list);
  return section;
}

function historyReviewsSection(reviews) {
  const section = element("section", "library-history-reviews");
  if (!Array.isArray(reviews) || reviews.length === 0) return section;
  section.append(element("h4", undefined, "Revisões agendadas"));
  const list = element("ul", "area-list library-history-review-list");
  for (const review of reviews) {
    list.append(
      element(
        "li",
        "library-history-review",
        `${historyDate(review?.dueAt)} · ${String(review?.question ?? review?.targetStatement ?? "revisão")}`,
      ),
    );
  }
  section.append(list);
  return section;
}

/** Keeps the already loaded sessions and appends the next page. */
function mergeHistory(current, page) {
  const sessions = [...(current?.sessions ?? [])];
  const seenSessions = new Set(sessions.map((session) => session.sessionId));
  for (const session of page?.sessions ?? []) {
    if (!seenSessions.has(session.sessionId)) sessions.push(session);
  }
  const attempts = [...(current?.attempts ?? [])];
  const seenAttempts = new Set(attempts.map((attempt) => attempt.attemptId));
  for (const attempt of page?.attempts ?? []) {
    if (!seenAttempts.has(attempt.attemptId)) attempts.push(attempt);
  }
  return { ...page, sessions, attempts };
}

/** Filters an already loaded payload, for a page that has no fetch to ask. */
function filterHistory(history, chapter) {
  const sessions = (history?.sessions ?? []).filter((session) => chapter === null || session.chapter === chapter);
  const kept = new Set(sessions.map((session) => session.sessionId));
  const attempts = (history?.attempts ?? []).filter(
    (attempt) => kept.has(attempt.sessionId) && (chapter === null || attempt.chapter === chapter),
  );
  return {
    ...history,
    chapter,
    sessions,
    attempts,
    summary: historySummary(attempts, history?.summary?.openGaps),
  };
}

function historySummary(attempts, openGaps) {
  const correct = attempts.filter((attempt) => attempt.result === "certo").length;
  const wrong = attempts.filter((attempt) => attempt.result === "errado").length;
  const pending = attempts.filter((attempt) => attempt.result === "pendente").length;
  const judged = correct + wrong;
  return {
    sessions: new Set(attempts.map((attempt) => attempt.sessionId)).size,
    attempts: attempts.length,
    correct,
    wrong,
    pending,
    accuracy: judged === 0 ? 0 : Math.round((correct / judged) * 100) / 100,
    openGaps: Number(openGaps ?? 0),
  };
}

/** S-210 — Histórico: summary, chapter filter, collapsible sessions, more. */
function materialHistoryPanel(source, options) {
  const panel = element("section", "library-material-history");
  panel.append(element("h3", undefined, "Histórico do material"));

  const sourceId = String(source?.sourceId ?? "");
  const provided =
    options?.history !== null && typeof options?.history === "object" && options.history.sourceId === sourceId
      ? options.history
      : null;
  let state = provided;
  let chapter =
    typeof state?.chapter === "number" && Number.isInteger(state.chapter) && state.chapter >= 1 ? state.chapter : null;

  const status = element("p", "area-note library-history-status", state === null ? "carregando histórico…" : "");
  const summary = element("p", "area-note library-history-summary");
  const sessionHost = element("div", "library-history-sessions");
  const gapsHost = element("section", "library-history-gaps");
  const reviewsHost = element("section", "library-history-reviews");

  const filter = ui.select(document, {
    className: "select library-history-chapter",
    ariaLabel: "Filtrar por capítulo",
    options: [
      { value: "", label: "Todos os capítulos" },
      ...(Array.isArray(state?.chapters) ? state.chapters : []).map((entry) => ({
        value: String(entry.ord),
        label: `Capítulo ${entry.ord} · ${String(entry.title ?? "")}`,
      })),
    ],
    value: chapter === null ? "" : String(chapter),
    onChange: () => {
      chapter = filter.value === "" ? null : Number(filter.value);
      if (Number.isNaN(chapter)) chapter = null;
      void load(null);
    },
  });

  const more = ui.button(document, {
    label: "carregar mais",
    kind: "secondary",
    className: "area-action library-history-more",
    onClick: () => void load(state?.next ?? null),
  });
  more.hidden = true;

  const paint = (payload) => {
    state = payload;
    summary.textContent = historySummaryText(state);
    sessionHost.replaceChildren(...historySessionGroups(state));
    gapsHost.replaceChildren(...historyGapsSection(state?.gaps).childNodes);
    reviewsHost.replaceChildren(...historyReviewsSection(state?.reviews).childNodes);
    more.hidden = typeof state?.next !== "string" || state.next.length === 0;
  };

  const load = async (before) => {
    if (sourceId === "") return;
    status.textContent = "carregando histórico…";
    try {
      let payload = null;
      if (provided !== null && typeof options?.loadHistory !== "function") {
        payload = filterHistory(provided, chapter);
      } else if (typeof options?.loadHistory === "function") {
        payload = await options.loadHistory({ sourceId, chapter, before });
      } else {
        payload = await fetchHistory(historyCursorUrl(sourceId, chapter, before));
      }
      if (payload !== null && typeof payload === "object") {
        paint(before === null || state === null ? payload : mergeHistory(state, payload));
      }
      status.textContent = "";
    } catch (error) {
      status.textContent = noticeFormat.clientErrorNotice("Não consegui carregar o histórico. Tente de novo.", error);
    }
  };

  panel.append(materialPatternsStrip(source), status, summary, filter, sessionHost, gapsHost, reviewsHost, more);
  if (state !== null) paint(state);
  else void load(null);
  return panel;
}

/** S-209 — header, tabs and content of `#/biblioteca/<sourceId>`. */
function renderMaterialPage(source, body, onCommand, options) {
  const page = element("section", "library-material");

  const back = element("a", "area-action library-material-back", "Voltar à estante");
  back.href = "#/biblioteca";
  const heading = element("h2", "library-material-title", String(source?.title ?? source?.sourceId ?? "material"));
  const met = Number(source?.progress?.met ?? 0);
  const total = Number(source?.progress?.total ?? 0);
  const meta = element(
    "p",
    "area-note library-material-meta",
    `${materialKindLabel(source?.kind)} · ${met}/${total} objetivos · ${Number(source?.chapterCount ?? 0)} capítulos`,
  );

  const header = element("header", "library-material-head");
  const actions = element("div", "library-material-actions");
  const materialStudyCommand = `/study ${source.sourceId}`;
  actions.append(
    markCommand(
      ui.button(document, {
        label: "Estudar este material",
        kind: "primary",
        className: "area-action primary",
        onClick: () => navigateEstudar(source.sourceId, null, onCommand, options, materialStudyCommand),
      }),
      commandFamily(materialStudyCommand, LIBRARY_SUBCOMMANDS),
    ),
    sourceMenu(
      source,
      onCommand,
      () => select("figuras"),
      () => select("perguntas"),
    ),
  );
  const prepare = prepareControl(source, onCommand, options);
  if (prepare !== null && !prepare.classList.contains("library-prepare-progress")) actions.append(prepare);
  header.append(back, heading, meta, actions);
  if (prepare !== null && prepare.classList.contains("library-prepare-progress")) header.append(prepare);

  const tabsHost = element("div", "library-material-tabs-host");
  const content = element("div", "library-material-tab-body");
  const tabs = [
    { id: "capitulos", label: "Capítulos" },
    { id: "perguntas", label: "Perguntas" },
    { id: "figuras", label: "Figuras" },
    { id: "historico", label: "Histórico" },
  ];
  let active = "capitulos";

  const paint = () => {
    tabsHost.replaceChildren(
      ui.tabs(document, {
        items: tabs,
        active,
        ariaLabel: "Seções do material",
        className: "library-material-tabs",
        onSelect: (id) => {
          if (typeof id === "string") select(id);
        },
      }),
    );
    content.replaceChildren();
    if (active === "perguntas") content.append(materialQuestionsPanel(source, onCommand));
    else if (active === "figuras") content.append(materialFiguresPanel(source, onCommand, options));
    else if (active === "historico") content.append(materialHistoryPanel(source, options));
    else content.append(materialChaptersPanel(source, onCommand, options));
  };
  const select = (tab) => {
    active = tab;
    paint();
  };

  page.append(header, tabsHost, content);
  body.append(page);
  paint();
}

/** S-209 — a material id that no longer exists still offers the way back. */
function missingMaterial(body, sourceId) {
  const page = element("section", "library-material library-material-missing");
  const back = element("a", "area-action library-material-back", "Voltar à estante");
  back.href = "#/biblioteca";
  page.append(
    back,
    element("h2", "library-material-title", "material não encontrado"),
    element("p", "area-note", `nenhuma fonte com o id ${sourceId}.`),
  );
  body.append(page);
}

/** S-209 — the bookshelf itself (`#/biblioteca`). */
function renderMaterials(view, body, onCommand, options) {
  const closed = view.closed === true;
  body.append(
    element(
      "p",
      "area-note",
      closed ? "fonte fechada: títulos, datas e contagens." : "fonte visível: material completo.",
    ),
  );

  const materialId =
    typeof options?.materialId === "string" && options.materialId.length > 0
      ? options.materialId
      : materialIdFromHash(currentHash());
  if (materialId !== null) {
    const source = (Array.isArray(view.sources) ? view.sources : []).find(
      (candidate) => candidate?.sourceId === materialId,
    );
    if (source === undefined) missingMaterial(body, materialId);
    else renderMaterialPage(source, body, onCommand, options);
    return;
  }
  renderShelf(view, body, onCommand, options);
}

/**
 * S-209 — `materials` paints the shelf or one material page; the historical
 * `library` payload keeps the S-146 chapter list for the old screens.
 */
export function renderLibrary(view, body, onCommand, options = {}) {
  if (view?.area === "materials") {
    renderMaterials(view, body, onCommand, options);
    return;
  }
  renderLegacyLibrary(view, body, onCommand, options);
}

function renderLegacyLibrary(view, body, onCommand, options = {}) {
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
  body.append(uploadArea(onCommand, options));

  const disciplines = Array.isArray(view.disciplines) ? view.disciplines : [];
  const wanted = selectedDiscipline(currentHash());
  let selected = wanted !== null && disciplines.includes(wanted) ? wanted : null;

  const list = element("section", "library-sources");
  const renderSources = () => {
    list.replaceChildren();
    for (const source of view.sources ?? []) {
      if (selected !== null && source.discipline !== selected) continue;
      list.append(sourceCard(source, onCommand, figureUrl, statusText, onCancel, options));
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
