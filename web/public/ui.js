/**
 * S-176 — the shared web components.
 *
 * Every area builds its controls with these helpers instead of native
 * `<button>`, `<input>`, `<select>` or `<textarea>` elements, so the same
 * sizes, labels and states come from `components.css`. The builders only use
 * `textContent`: no area ever turns a label into markup.
 *
 * A builder takes the document explicitly so the area modules and the
 * DOM-free tests share one implementation.
 */

let sequence = 0;

function nextId(prefix) {
  sequence += 1;
  return `${prefix}-${sequence}`;
}

function element(doc, tag, className, text) {
  const node = doc.createElement(tag);
  if (className) node.className = className;
  if (text !== undefined) node.textContent = text;
  return node;
}

function setAttribute(node, name, value) {
  if (typeof node.setAttribute === "function") node.setAttribute(name, value);
}

function listen(node, type, handler) {
  if (typeof handler === "function" && typeof node.addEventListener === "function") {
    node.addEventListener(type, handler);
  }
}

/** A button with one of the three weights of the design. */
export function button(doc, { label = "", kind = "secondary", className = "", onClick, type = "button" } = {}) {
  const weight = kind === "primary" || kind === "quiet" ? kind : "secondary";
  const node = element(doc, "button", ["btn", `btn--${weight}`, className].filter(Boolean).join(" "), label);
  node.type = type;
  listen(node, "click", onClick);
  return node;
}

/** A text-like control; classify it with `.field` for the visible label. */
export function input(doc, options = {}) {
  const {
    className = "input",
    type = "text",
    value,
    placeholder,
    name,
    id,
    checked,
    min,
    max,
    step,
    autocomplete,
    disabled,
    onInput,
    onChange,
  } = options;
  const node = element(doc, "input", className);
  node.type = type;
  if (value !== undefined && value !== null) node.value = String(value);
  if (placeholder !== undefined) node.placeholder = String(placeholder);
  if (name !== undefined) node.name = String(name);
  if (id !== undefined) node.id = String(id);
  if (min !== undefined) node.min = String(min);
  if (max !== undefined) node.max = String(max);
  if (step !== undefined) node.step = String(step);
  if (autocomplete !== undefined) node.autocomplete = String(autocomplete);
  if (checked !== undefined) node.checked = checked === true;
  if (disabled !== undefined) node.disabled = disabled === true;
  listen(node, "input", onInput);
  listen(node, "change", onChange);
  return node;
}

/** A select; the caller appends its options or passes `options`. */
export function select(doc, options = {}) {
  const { className = "select", options: items = [], value, name, id, disabled, ariaLabel, onChange } = options;
  const node = element(doc, "select", className);
  if (name !== undefined) node.name = String(name);
  if (id !== undefined) node.id = String(id);
  if (disabled !== undefined) node.disabled = disabled === true;
  if (ariaLabel !== undefined) setAttribute(node, "aria-label", String(ariaLabel));
  for (const item of items) {
    if (item === null || typeof item !== "object") continue;
    const option = element(doc, "option", "", item.label ?? "");
    if (item.value !== undefined) option.value = String(item.value);
    option.selected = item.selected === true;
    if (item.disabled === true) option.disabled = true;
    node.append(option);
  }
  if (value !== undefined && value !== null) node.value = String(value);
  listen(node, "change", onChange);
  return node;
}

/** A multi-line text control. */
export function textarea(doc, options = {}) {
  const { className = "textarea", value, placeholder, rows, ariaLabel, id, onInput, onChange } = options;
  const node = element(doc, "textarea", className);
  if (value !== undefined && value !== null) node.value = String(value);
  if (placeholder !== undefined) node.placeholder = String(placeholder);
  if (rows !== undefined) node.rows = Number(rows);
  if (id !== undefined) node.id = String(id);
  if (ariaLabel !== undefined) setAttribute(node, "aria-label", String(ariaLabel));
  listen(node, "input", onInput);
  listen(node, "change", onChange);
  return node;
}

/**
 * A visible label above the control and an optional hint below it. The label's
 * `for` and the hint's `id`/`aria-describedby` are wired here, once.
 */
export function field(doc, { label = "", hint, control, className = "", id } = {}) {
  const controlId = id ?? control?.id ?? nextId("field");
  if (control !== undefined && control !== null && control.id !== controlId) control.id = controlId;

  const wrapper = element(doc, "div", ["field", className].filter(Boolean).join(" "));
  const caption = element(doc, "label", "field__label", label);
  caption.htmlFor = controlId;
  wrapper.append(caption);
  if (control !== undefined && control !== null) wrapper.append(control);

  if (typeof hint === "string" && hint.length > 0) {
    const hintId = `${controlId}-hint`;
    const note = element(doc, "p", "field__hint", hint);
    note.id = hintId;
    setAttribute(control, "aria-describedby", hintId);
    wrapper.append(note);
  }

  wrapper.control = control;
  return wrapper;
}

/** An on/off option; the clickable row is the label, the input is the switch. */
export function switchControl(
  doc,
  { label = "", description, checked = false, onChange, className = "", inputClassName = "", name, value, id } = {},
) {
  const wrapper = element(doc, "label", ["switch", className].filter(Boolean).join(" "));
  const control = input(doc, {
    type: "checkbox",
    className: ["switch__input", inputClassName].filter(Boolean).join(" "),
    checked,
    name,
    value,
    id,
    onChange: () => {
      if (typeof onChange === "function") onChange(control.checked);
    },
  });
  setAttribute(control, "role", "switch");
  const text = element(doc, "span", "switch__text");
  text.append(element(doc, "span", "switch__label", label));
  if (typeof description === "string" && description.length > 0) {
    text.append(element(doc, "span", "switch__description", description));
  }
  wrapper.append(control, text);
  Object.defineProperty(wrapper, "control", { value: control }); // label.control is a getter: assigning it throws
  wrapper.input = control;
  return wrapper;
}

/** A choice with a description; the whole card is clickable. */
export function radioCard(
  doc,
  {
    label = "",
    description,
    name,
    value,
    checked = false,
    disabled = false,
    onChange,
    className = "",
    inputClassName = "",
  } = {},
) {
  const wrapper = element(doc, "label", ["radio-card", className].filter(Boolean).join(" "));
  const control = input(doc, {
    type: "radio",
    className: ["radio-card__input", inputClassName].filter(Boolean).join(" "),
    name,
    value,
    checked,
    disabled,
    onChange: () => {
      if (typeof onChange === "function") onChange(control.checked);
    },
  });
  const text = element(doc, "span", "radio-card__text");
  text.append(element(doc, "span", "radio-card__label", label));
  if (typeof description === "string" && description.length > 0) {
    text.append(element(doc, "span", "radio-card__description", description));
  }
  wrapper.append(control, text);
  Object.defineProperty(wrapper, "control", { value: control }); // label.control is a getter: assigning it throws
  wrapper.input = control;
  return wrapper;
}

/** A surface with an optional title; areas keep their own class as a modifier. */
export function card(doc, { title, className = "", body, headerAction } = {}) {
  const node = element(doc, "article", ["card", className].filter(Boolean).join(" "));
  if (typeof title === "string" && title.length > 0) {
    const head = element(doc, "div", "card__head");
    head.append(element(doc, "h3", "card__title", title));
    if (headerAction !== undefined) head.append(headerAction);
    node.append(head);
  }
  if (body !== undefined) node.append(body);
  return node;
}

/** One row with a title, metadata and the action at the right edge. */
export function listRow(doc, { title = "", meta, action, className = "" } = {}) {
  const node = element(doc, "div", ["list-row", className].filter(Boolean).join(" "));
  const text = element(doc, "div", "list-row__text");
  text.append(element(doc, "span", "list-row__title", title));
  if (typeof meta === "string" && meta.length > 0) {
    text.append(element(doc, "span", "list-row__meta", meta));
  }
  node.append(text);
  if (action !== undefined && action !== null) node.append(action);
  return node;
}

/** An inline message: information or a warning that needs attention. */
export function notice(doc, { kind = "info", title, text, action, className = "" } = {}) {
  const level = kind === "warning" || kind === "error" ? "warning" : "info";
  const node = element(doc, "div", ["notice", `notice--${level}`, className].filter(Boolean).join(" "));
  if (typeof title === "string" && title.length > 0) node.append(element(doc, "strong", "notice__title", title));
  if (typeof text === "string" && text.length > 0) node.append(element(doc, "p", "notice__text", text));
  if (action !== undefined && action !== null) node.append(action);
  return node;
}

/** A tiny label for a tag or a state. */
export function chip(doc, { label = "", className = "", tone } = {}) {
  const node = element(doc, "span", ["chip", tone ? `chip--${tone}` : "", className].filter(Boolean).join(" "), label);
  return node;
}

/** A rounded state label. */
export function pill(doc, { label = "", className = "", tone } = {}) {
  return element(doc, "span", ["pill", tone ? `pill--${tone}` : "", className].filter(Boolean).join(" "), label);
}

/** A progress bar with an accessible value. */
export function progressBar(doc, { value = 0, label, detail, className = "" } = {}) {
  const bounded = Number.isFinite(value) ? Math.max(0, Math.min(1, value)) : 0;
  const node = element(doc, "div", ["progress", className].filter(Boolean).join(" "));
  if (typeof label === "string" && label.length > 0) node.append(element(doc, "span", "progress__label", label));
  const bar = element(doc, "div", "progress-bar");
  setAttribute(bar, "role", "progressbar");
  setAttribute(bar, "aria-valuemin", "0");
  setAttribute(bar, "aria-valuemax", "100");
  setAttribute(bar, "aria-valuenow", String(Math.round(bounded * 100)));
  const fill = element(doc, "span", "progress-bar__fill");
  if (fill.style !== undefined && fill.style !== null && typeof fill.style === "object") {
    fill.style.width = `${Math.round(bounded * 100)}%`;
  } else {
    setAttribute(fill, "style", `width: ${Math.round(bounded * 100)}%`);
  }
  bar.append(fill);
  node.append(bar);
  if (typeof detail === "string" && detail.length > 0) node.append(element(doc, "span", "progress__value", detail));
  return node;
}

/**
 * A tab bar. An item with `href` is a link (the Progresso tabs); without one it
 * is a button with `onClick` (the Concursos and Estudos tabs).
 */
export function tabs(doc, { items = [], active = null, ariaLabel, className = "", onSelect } = {}) {
  const nav = element(doc, "nav", ["tabs", className].filter(Boolean).join(" "));
  if (typeof ariaLabel === "string" && ariaLabel.length > 0) setAttribute(nav, "aria-label", ariaLabel);
  for (const item of items) {
    if (item === null || typeof item !== "object") continue;
    const selected = item.id !== undefined && item.id === active;
    const node =
      typeof item.href === "string"
        ? element(
            doc,
            "a",
            ["tab", selected ? "active" : "", item.className ?? ""].filter(Boolean).join(" "),
            item.label,
          )
        : button(doc, {
            label: item.label ?? "",
            kind: "quiet",
            className: ["tab", selected ? "active" : "", item.className ?? ""].filter(Boolean).join(" "),
            onClick: () => {
              if (typeof item.onClick === "function") item.onClick();
              if (typeof onSelect === "function") onSelect(item.id);
            },
          });
    if (typeof item.href === "string") node.href = item.href;
    if (selected) setAttribute(node, "aria-current", "page");
    nav.append(node);
  }
  return nav;
}

/**
 * The one loading state: `carregando…` that either settles or, after ten
 * seconds, becomes an error with "tentar de novo".
 */
export const LOADING_TIMEOUT_MS = 10_000;

export function loading(doc, { label = "carregando…", onRetry, timeoutMs = LOADING_TIMEOUT_MS } = {}) {
  const host = element(doc, "div", "loading");
  host.append(element(doc, "p", "area-note loading__text", label));

  const timer = globalThis.setTimeout(() => {
    const retry = button(doc, {
      label: "tentar de novo",
      kind: "primary",
      onClick: () => {
        if (typeof onRetry === "function") onRetry();
      },
    });
    host.replaceChildren(
      notice(doc, {
        kind: "warning",
        title: "não carregou",
        text: "a área demorou mais de 10 segundos para responder.",
        action: retry,
      }),
    );
  }, timeoutMs);
  if (timer !== null && typeof timer === "object" && typeof timer.unref === "function") timer.unref();

  host.settle = () => globalThis.clearTimeout(timer);
  return host;
}
