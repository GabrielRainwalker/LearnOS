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

  const textDialog = (dialog, card, multiline) => {
    const control = multiline
      ? ui.textarea(doc, { value: dialog.prefill ?? "", rows: 6, className: "textarea ui-dialog__control" })
      : ui.input(doc, { placeholder: dialog.placeholder ?? "", className: "input ui-dialog__control" });
    const value = () => (typeof control.value === "string" ? control.value : "");
    control.addEventListener("keydown", (event) => {
      if (multiline || event?.key !== "Enter") return;
      if (typeof event.preventDefault === "function") event.preventDefault();
      settle({ value: value() });
    });
    card.append(control);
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

  const confirm = (_dialog, card) => {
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

    // The message keeps its line breaks: the chapter proposal is a list.
    const message = typeof dialog.message === "string" ? dialog.message : "";
    for (const line of message.split("\n")) {
      if (line.trim().length === 0) continue;
      card.append(element(doc, "p", "ui-dialog__message", line));
    }

    if (dialog.method === "confirm") confirm(dialog, card);
    else if (dialog.method === "select") choose(dialog, card);
    else textDialog(dialog, card, dialog.method === "editor");

    backdrop.append(card);
    container.replaceChildren(backdrop);

    const entry = { dialog, timer: null };
    active = entry;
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
    if (event?.key === "Escape" && active !== null) cancel();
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
