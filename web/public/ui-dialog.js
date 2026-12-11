/**
 * S-180 — the dialogs extension commands ask for, answered from the web.
 *
 * In RPC mode `ctx.ui.confirm`, `select`, `input` and `editor` emit an
 * `extension_ui_request` and block Pi until an `extension_ui_response` with the
 * same id arrives. The server forwards the request over SSE and keeps it in
 * memory; this module shows one modal at a time, in arrival order, and calls
 * `respond(id, payload)` with the documented shape:
 *
 *   confirm -> { confirmed: boolean }
 *   select  -> { value: string }
 *   input   -> { value: string }
 *   editor  -> { value: string }
 *   any     -> { cancelled: true }        (Esc, "Cancelar")
 *
 * S-194 — a chapter `select` may list objects instead of strings; the modal then
 * draws one checkbox per entry and answers with the checked ids joined by commas.
 * The prefill and the message are `textContent` only. The controls come from
 * the S-176 builders (`ui.js`), which the caller passes in so this module never
 * performs a static import that would lose the session token (S-173).
 */

export const DIALOG_METHODS = ["confirm", "select", "input", "editor"];

/** Only the four blocking methods open a modal; notifications stay toasts. */
export function isDialogRequest(request) {
  return (
    request !== null &&
    typeof request === "object" &&
    request.type === "extension_ui_request" &&
    typeof request.id === "string" &&
    DIALOG_METHODS.includes(request.method)
  );
}

/**
 * S-194 — front and back matter of a book outline, in pt-BR and English. A
 * chapter whose title matches one of these starts unchecked; the learner can
 * still tick it and save it.
 */
const FRONT_BACK_MATTER_PATTERNS = [
  /\bcontents?\b/iu,
  /\bsum[áa]rio\b/iu,
  /\bpref[áa]cio\b/iu,
  /\bpreface\b/iu,
  /\b[íi]ndice\b/iu,
  /\bindex\b/iu,
  /\bap[êe]ndice\b/iu,
  /\bappendix\b/iu,
  /\bto the teacher\b/iu,
  /\blist of\b/iu,
  /\bbibliografia\b/iu,
  /\breferences?\b/iu,
  /\banswers?\b/iu,
  /\brespostas?\b/iu,
  /\balfabeto\b/iu,
  /\balphabet\b/iu,
  /\bprefix(?:es|os)?\b/iu,
  /\bhints?\b/iu,
  /\bmiscel[âa]nea\b/iu,
  /\bmiscellaneous\b/iu,
];

/** True when an outline entry is front or back matter, not a chapter to study. */
export function isFrontOrBackMatter(title) {
  const text = typeof title === "string" ? title : "";
  return FRONT_BACK_MATTER_PATTERNS.some((pattern) => pattern.test(text));
}

/**
 * S-198 — a chapter editor prefill is one `n|título|a-b` line per chapter, with
 * front/back matter commented as `# n|título|a-b`. `src/core/chapters.ts` is
 * the same rule on the extension side; this copy is the browser's, since the
 * static server only serves `web/public/`.
 */
const CHAPTER_EDITOR_LINE = /^#?\s*\d+\|.+\|\d+-\d+$/u;

/** The prefill lines when they are a chapter list, null for any other editor. */
export function chapterEditorLines(prefill) {
  if (typeof prefill !== "string") return null;
  const lines = prefill.split(/\r?\n/u).filter((line) => line.trim().length > 0);
  if (lines.length === 0) return null;
  if (!lines.every((line) => CHAPTER_EDITOR_LINE.test(line.trim()))) return null;
  return lines;
}

/** `# 3|Contents|1-8` → the checkbox view; the `# ` prefix means unchecked. */
export function chapterEditorChoices(lines) {
  return lines.map((line, index) => {
    const commented = line.trimStart().startsWith("#");
    const body = commented ? line.trimStart().slice(1).trimStart() : line.trim();
    const match = /^(\d+)\|(.+)\|(\d+)-(\d+)$/u.exec(body);
    const ord = match?.[1] ?? String(index + 1);
    const title = match?.[2] ?? body;
    const range = match === null ? "" : ` · p. ${match[3]}-${match[4]}`;
    return {
      id: String(index),
      title,
      label: `${ord} · ${title}${range}`,
      checked: !commented,
      line: body,
    };
  });
}

/**
 * S-194 — the checkbox list of a chapter outline. `ord`/`title` and the page
 * range become the visible label; front and back matter start unchecked.
 */
export function chapterChoiceList(chapters) {
  const list = Array.isArray(chapters) ? chapters : [];
  return list.map((chapter, index) => {
    const entry = chapter !== null && typeof chapter === "object" ? chapter : {};
    const id = String(entry.id ?? entry.ord ?? index + 1);
    const title = typeof entry.title === "string" ? entry.title : String(entry.label ?? "");
    const ord = entry.ord === undefined ? id : entry.ord;
    const range =
      Number.isFinite(entry.startPage) && Number.isFinite(entry.endPage)
        ? ` · p. ${entry.startPage}-${entry.endPage}`
        : "";
    return {
      id,
      title,
      label: `${ord} · ${title}${range}`,
      checked: !isFrontOrBackMatter(title),
    };
  });
}

function element(doc, tag, className, text) {
  const node = doc.createElement(tag);
  if (className) node.className = className;
  if (text !== undefined) node.textContent = text;
  return node;
}

function dialogTitle(dialog) {
  if (typeof dialog.title === "string" && dialog.title.trim().length > 0) return dialog.title;
  if (dialog.method === "select") return "Escolha uma opção";
  if (dialog.method === "editor") return "Editar";
  if (dialog.method === "input") return "Digite";
  return "Confirmar?";
}

/** Every control Tab may land on, in document order. */
function focusableNodes(root) {
  const found = [];
  const walk = (node) => {
    const children = Array.isArray(node?.children) ? node.children : [];
    for (const child of children) {
      const tag = typeof child?.tag === "string" ? child.tag.toLowerCase() : "";
      if ((tag === "button" || tag === "input" || tag === "textarea" || tag === "select") && child.disabled !== true) {
        found.push(child);
      }
      walk(child);
    }
  };
  walk(root);
  return found;
}

function checkedIds(nodes) {
  return nodes.filter((node) => node.checked === true).map((node) => String(node.value ?? ""));
}

/**
 * Creates the modal queue. `container` is the page's dedicated host; `respond`
 * is called once per answered dialog. `close()` drops everything without
 * answering (Pi exited, so the requests are already dead).
 */
export function createDialogQueue({ document: doc, ui, respond, container }) {
  const queue = [];
  const seen = new Set();
  let active = null;

  const answer = (id, payload) => {
    try {
      const result = respond(id, payload);
      if (result !== null && typeof result === "object" && typeof result.catch === "function") {
        result.catch(() => undefined);
      }
    } catch {
      // The modal still closes: a failed POST leaves Pi's own timeout in charge.
    }
  };

  const forgetActive = () => {
    const entry = active;
    if (entry === null) return;
    active = null;
    if (entry.timer !== null) clearTimeout(entry.timer);
    container.replaceChildren();
  };

  const settle = (payload) => {
    const entry = active;
    if (entry === null) return;
    forgetActive();
    answer(entry.dialog.id, payload);
    showNext();
  };

  const cancel = () => settle({ cancelled: true });

  const actions = (doc, buttons) => {
    const row = element(doc, "div", "ui-dialog__actions");
    for (const button of buttons) row.append(button);
    return row;
  };

  const cancelButton = (doc) => ui.button(doc, { label: "Cancelar", kind: "secondary", onClick: cancel });

  const choiceOptions = (dialog) => {
    const options = Array.isArray(dialog.options) ? dialog.options : [];
    return options.filter((option) => option !== null && typeof option === "object" && typeof option.id === "string");
  };

  const choose = (dialog, card) => {
    const options = Array.isArray(dialog.options) ? dialog.options : [];
    const buttons = options
      .filter((option) => typeof option === "string")
      .map((option) =>
        ui.button(doc, {
          label: option,
          kind: "primary",
          className: "ui-dialog__option",
          onClick: () => settle({ value: option }),
        }),
      );
    card.append(actions(doc, [...buttons, cancelButton(doc)]));
  };

  /** S-194 — one checkbox per chapter; Confirmar answers only the checked ids. */
  const chooseMany = (dialog, body, card) => {
    const list = element(doc, "div", "ui-dialog__choices");
    const boxes = [];
    for (const option of choiceOptions(dialog)) {
      const label = element(doc, "label", "ui-dialog__choice");
      const box = ui.input(doc, {
        type: "checkbox",
        className: "ui-dialog__checkbox",
        value: option.id,
        checked: option.checked !== false,
      });
      box.value = option.id;
      box.checked = option.checked !== false;
      label.append(box, element(doc, "span", "ui-dialog__choice-label", String(option.label ?? option.id)));
      list.append(label);
      boxes.push(box);
    }
    body.append(list);
    card.append(
      actions(doc, [
        ui.button(doc, {
          label: "Confirmar",
          kind: "primary",
          onClick: () => settle({ value: checkedIds(boxes).join(",") }),
        }),
        cancelButton(doc),
      ]),
    );
  };

  /**
   * S-198 — a chapter editor is drawn as the S-194 checkbox list. Each box
   * carries the line it represents, so Confirmar answers the rebuilt text with
   * only the checked lines, in order.
   */
  const chapterEditor = (dialog, body, card) => {
    const lines = chapterEditorLines(dialog.prefill) ?? [];
    const list = element(doc, "div", "ui-dialog__choices");
    const boxes = [];
    for (const choice of chapterEditorChoices(lines)) {
      const label = element(doc, "label", "ui-dialog__choice");
      const box = ui.input(doc, {
        type: "checkbox",
        className: "ui-dialog__checkbox",
        value: choice.id,
        checked: choice.checked,
      });
      box.value = choice.id;
      box.checked = choice.checked;
      box.chapterLine = choice.line;
      label.append(box, element(doc, "span", "ui-dialog__choice-label", String(choice.label)));
      list.append(label);
      boxes.push(box);
    }
    body.append(list);
    card.append(
      actions(doc, [
        ui.button(doc, {
          label: "Confirmar",
          kind: "primary",
          onClick: () =>
            settle({
              value: boxes
                .filter((box) => box.checked === true)
                .map((box) => String(box.chapterLine ?? ""))
                .filter((line) => line.length > 0)
                .join("\n"),
            }),
        }),
        cancelButton(doc),
      ]),
    );
  };

  const textDialog = (dialog, body, card, multiline) => {
    const control = multiline
      ? ui.textarea(doc, { value: dialog.prefill ?? "", rows: 6, className: "textarea ui-dialog__control" })
      : ui.input(doc, {
          value: dialog.prefill ?? "",
          placeholder: dialog.placeholder ?? "",
          className: "input ui-dialog__control",
        });
    const value = () => (typeof control.value === "string" ? control.value : "");
    control.addEventListener("keydown", (event) => {
      if (multiline || event?.key !== "Enter") return;
      if (typeof event.preventDefault === "function") event.preventDefault();
      settle({ value: value() });
    });
    body.append(control);
    card.append(
      actions(doc, [
        ui.button(doc, {
          label: multiline ? "Salvar" : "Enviar",
          kind: "primary",
          onClick: () => settle({ value: value() }),
        }),
        cancelButton(doc),
      ]),
    );
  };

  const confirm = (_dialog, _body, card) => {
    card.append(
      actions(doc, [
        ui.button(doc, { label: "Confirmar", kind: "primary", onClick: () => settle({ confirmed: true }) }),
        cancelButton(doc),
      ]),
    );
  };

  function showNext() {
    if (active !== null) return;
    const dialog = queue.shift();
    if (dialog === undefined) return;

    const backdrop = element(doc, "div", "ui-dialog-backdrop");
    backdrop.setAttribute("role", "dialog");
    backdrop.setAttribute("aria-modal", "true");
    const card = ui.card(doc, { title: dialogTitle(dialog), className: "ui-dialog" });
    // S-194 — the body scrolls; the actions row stays at the bottom of the card.
    const body = element(doc, "div", "ui-dialog__body");

    // The message keeps its line breaks: the chapter proposal is a list.
    const message = typeof dialog.message === "string" ? dialog.message : "";
    for (const line of message.split("\n")) {
      if (line.trim().length === 0) continue;
      body.append(element(doc, "p", "ui-dialog__message", line));
    }

    if (dialog.method === "confirm") {
      card.append(body);
      confirm(dialog, body, card);
    } else if (dialog.method === "select" && choiceOptions(dialog).length > 0) {
      card.append(body);
      chooseMany(dialog, body, card);
    } else if (dialog.method === "select") {
      card.append(body);
      choose(dialog, card);
    } else if (dialog.method === "editor" && chapterEditorLines(dialog.prefill) !== null) {
      card.append(body);
      chapterEditor(dialog, body, card);
    } else {
      card.append(body);
      textDialog(dialog, body, card, dialog.method === "editor");
    }

    backdrop.append(card);
    container.replaceChildren(backdrop);

    const entry = { dialog, timer: null, card };
    active = entry;
    // Focus moves to the first control and the Tab order is trapped in the card.
    const controls = focusableNodes(card);
    if (controls.length > 0 && typeof controls[0]?.focus === "function") controls[0].focus();
    if (typeof dialog.timeout === "number" && Number.isFinite(dialog.timeout) && dialog.timeout > 0) {
      // Pi auto-resolves a timed dialog; the modal only has to get out of the way.
      entry.timer = setTimeout(() => {
        if (active !== entry) return;
        forgetActive();
        showNext();
      }, dialog.timeout);
    }
  }

  doc.addEventListener("keydown", (event) => {
    if (active === null) return;
    if (event?.key === "Escape") {
      cancel();
      return;
    }
    if (event?.key !== "Tab") return;
    const controls = focusableNodes(active.card);
    if (controls.length === 0) return;
    const current = typeof doc.activeElement === "object" ? doc.activeElement : null;
    const position = controls.indexOf(current);
    const step = event.shiftKey === true ? -1 : 1;
    const next = position === -1 ? 0 : (position + step + controls.length) % controls.length;
    if (typeof event.preventDefault === "function") event.preventDefault();
    if (typeof controls[next]?.focus === "function") controls[next].focus();
  });

  return {
    /** Queues one Pi request; a repeated id (SSE + `/api/ui-pending`) is ignored. */
    enqueue(request) {
      if (!isDialogRequest(request) || seen.has(request.id)) return false;
      seen.add(request.id);
      queue.push({
        id: request.id,
        method: request.method,
        ...(typeof request.title === "string" ? { title: request.title } : {}),
        ...(typeof request.message === "string" ? { message: request.message } : {}),
        ...(Array.isArray(request.options) ? { options: request.options } : {}),
        ...(typeof request.multiSelect === "boolean" ? { multiSelect: request.multiSelect } : {}),
        ...(typeof request.placeholder === "string" ? { placeholder: request.placeholder } : {}),
        ...(typeof request.prefill === "string" ? { prefill: request.prefill } : {}),
        ...(typeof request.timeout === "number" ? { timeout: request.timeout } : {}),
      });
      showNext();
      return true;
    },
    /** The dialogs still waiting in this page, oldest first. */
    pending() {
      return [...(active === null ? [] : [active.dialog]), ...queue];
    },
    /** Drops the queue without answering; only an exited Pi leaves requests dead. */
    close() {
      queue.length = 0;
      seen.clear();
      forgetActive();
    },
  };
}
