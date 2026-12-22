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
    // S-187 — the two labels must not run together in the text stream.
    text.append(element(doc, "span", "sep", " "), element(doc, "span", "switch__description", description));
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
    // S-187 — title and description stay two blocks, never one run-on word.
    text.append(element(doc, "span", "sep", " "), element(doc, "span", "radio-card__description", description));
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
    // S-187 — a title and its muted subtitle keep a separator in the text stream.
    text.append(element(doc, "span", "sep", " "), element(doc, "span", "list-row__meta", meta));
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
  let placed = 0;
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
    // S-187 — an empty separator element between tabs keeps the text stream
    // from reading "HojeVocabulário"; the flex layout makes it invisible.
    if (placed > 0) nav.append(element(doc, "span", "sep", " "));
    nav.append(node);
    placed += 1;
  }
  return nav;
}

/**
 * S-187 — a combobox: one field shows the current choice, a click opens a
 * searchable list. Items are grouped and a group may be collapsed (the "outros
 * provedores" section). Every option is a button, so the whole row is the
 * target; the current value and the list are separate text nodes with a space
 * between them, never one run-on word.
 *
 * @returns {{ element: object, input: object, list: object, current: object,
 *   open(): void, close(): void, toggle(): void, isOpen(): boolean,
 *   setGroups(groups: object[]): void, setCurrent(label: string): void }}
 */
export function combobox(doc, options = {}) {
  const {
    label = "",
    currentLabel = "",
    placeholder = "buscar",
    groups = [],
    emptyLabel = "nada encontrado.",
    onSelect,
    onSearch,
    className = "",
    id,
  } = options;

  const listboxId = id ?? nextId("combobox-list");
  let currentGroups = Array.isArray(groups) ? groups : [];
  let opened = false;

  const root = element(doc, "div", ["combobox", className].filter(Boolean).join(" "));
  const current = button(doc, {
    label: currentLabel,
    kind: "secondary",
    className: "combobox__current",
  });
  setAttribute(current, "aria-haspopup", "listbox");
  setAttribute(current, "aria-expanded", "false");
  setAttribute(current, "aria-controls", listboxId);

  const panel = element(doc, "div", "combobox__panel");
  panel.hidden = true;

  const search = input(doc, {
    type: "search",
    className: "input combobox__search",
    placeholder,
    autocomplete: "off",
  });
  const list = element(doc, "div", "combobox__list");
  list.id = listboxId;
  setAttribute(list, "role", "listbox");

  const close = () => {
    opened = false;
    panel.hidden = true;
    setAttribute(current, "aria-expanded", "false");
  };
  const open = () => {
    opened = true;
    panel.hidden = false;
    setAttribute(current, "aria-expanded", "true");
    if (typeof search.focus === "function") search.focus();
  };
  const toggle = () => (opened ? close() : open());

  const choose = (group, item) => {
    if (typeof item?.onSelect === "function") item.onSelect(item, group);
    if (typeof onSelect === "function") onSelect(item, group);
    close();
  };

  const matches = (group, needle) => {
    if (needle.length === 0) return group.items.slice();
    return group.items.filter((item) => {
      const haystack = [item.id, item.label, item.detail].filter((part) => typeof part === "string").join(" ");
      return haystack.toLowerCase().includes(needle);
    });
  };

  const renderGroup = (group, items) => {
    if (items.length === 0) return null;
    const box =
      group.collapsed === true
        ? element(doc, "details", "combobox__others")
        : element(doc, "section", "combobox__group");
    if (group.collapsed === true) {
      const summary = element(doc, "summary", "combobox__group-title", group.label);
      box.append(summary);
      box.open = false;
    } else {
      box.append(element(doc, "h4", "combobox__group-title", group.label));
    }
    const body = element(doc, "div", "combobox__group-body");
    for (const item of items) {
      const option = button(doc, {
        label: item.label ?? "",
        kind: "quiet",
        className: "combobox__option",
        onClick: () => choose(group, item),
      });
      setAttribute(option, "role", "option");
      if (typeof item.detail === "string" && item.detail.length > 0) {
        // S-187 — a label and its detail never touch without a separator.
        option.append(element(doc, "span", "sep", " "), element(doc, "span", "combobox__option-detail", item.detail));
      }
      body.append(option);
    }
    box.append(body);
    return box;
  };

  const render = () => {
    list.replaceChildren();
    const needle = typeof search.value === "string" ? search.value.trim().toLowerCase() : "";
    let shown = 0;
    for (const group of currentGroups) {
      const items = matches(group, needle);
      const box = renderGroup(group, items);
      if (box === null) continue;
      // While searching, a collapsed group opens so the result is not hidden.
      if (group.collapsed === true && needle.length > 0) box.open = true;
      list.append(box);
      shown += items.length;
    }
    if (shown === 0) list.append(element(doc, "p", "area-note combobox__empty", emptyLabel));
  };

  const setGroups = (next) => {
    currentGroups = Array.isArray(next) ? next : [];
    render();
  };

  const setCurrent = (text) => {
    current.textContent = String(text ?? "");
  };

  current.addEventListener("click", toggle);
  if (typeof search.addEventListener === "function") {
    search.addEventListener("input", () => {
      render();
      if (typeof onSearch === "function") onSearch(search.value);
    });
    search.addEventListener("keydown", (event) => {
      if (event.key === "Escape") close();
    });
  }

  panel.append(search, list);
  if (typeof label === "string" && label.length > 0) {
    root.append(field(doc, { label, control: current, className: "combobox__field" }));
  } else {
    root.append(current);
  }
  root.append(panel);
  render();

  root.open = open;
  root.close = close;
  root.toggle = toggle;
  root.setGroups = setGroups;
  root.setCurrent = setCurrent;
  root.input = search;
  root.list = list;
  root.current = current;
  root.isOpen = () => opened;
  return root;
}

/**
 * S-187 — the one-line command bar other areas open from the header. It is
 * closed by default; the caller attaches the S-175 palette to `input`.
 */
export function commandBar(doc, options = {}) {
  const { onSubmit, placeholder = "comando (/study …)", ariaLabel = "comando", className = "" } = options;
  const form = element(doc, "form", ["command-bar", className].filter(Boolean).join(" "));
  form.hidden = true;
  const control = input(doc, {
    type: "text",
    className: "input command-bar__input",
    placeholder,
    ariaLabel,
    autocomplete: "off",
  });
  const closeButton = button(doc, { label: "×", kind: "quiet", className: "command-bar__close" });
  closeButton.setAttribute("aria-label", "fechar barra de comando");

  const close = () => {
    form.hidden = true;
    if (typeof control.blur === "function") control.blur();
  };
  const open = () => {
    form.hidden = false;
    if (typeof control.focus === "function") control.focus();
  };
  const toggle = () => (form.hidden === true ? open() : close());

  closeButton.addEventListener("click", close);
  listen(form, "submit", (event) => {
    if (typeof event.preventDefault === "function") event.preventDefault();
    const text = typeof control.value === "string" ? control.value.trim() : "";
    if (text.length === 0) return;
    control.value = "";
    close();
    if (typeof onSubmit === "function") onSubmit(text);
  });
  listen(control, "keydown", (event) => {
    if (event.key === "Escape") close();
  });

  form.append(control, closeButton);
  form.open = open;
  form.close = close;
  form.toggle = toggle;
  form.input = control;
  form.isOpen = () => form.hidden !== true;
  return form;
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

/* — S-257: shared controls and pt-BR formatters — */

function eventKey(event) {
  return typeof event?.key === "string" ? event.key : "";
}

function preventEvent(event) {
  if (typeof event?.preventDefault === "function") event.preventDefault();
}

function focusNode(node) {
  if (node !== undefined && node !== null && typeof node.focus === "function") node.focus();
}

function markEvent(seen) {
  return (event) => {
    if (event === null || typeof event !== "object" || seen === null) return false;
    if (seen.has(event)) return true;
    seen.add(event);
    return false;
  };
}

/**
 * A single-choice group of chips. For 2–7 options: a radiogroup with roving
 * focus; arrows move the focus, Space/Enter select.
 */
export function choiceChips(doc, options = {}) {
  const { items: rawItems = [], value, ariaLabel, onChange, className = "" } = options;
  const items = (Array.isArray(rawItems) ? rawItems : []).filter((item) => item !== null && typeof item === "object");
  const root = element(doc, "div", ["choice-chips", className].filter(Boolean).join(" "));
  setAttribute(root, "role", "radiogroup");
  if (ariaLabel !== undefined && ariaLabel !== null && String(ariaLabel).length > 0) {
    setAttribute(root, "aria-label", String(ariaLabel));
  }

  let selectedIndex = items.findIndex((item) => String(item.value ?? "") === String(value ?? ""));
  if (selectedIndex === -1 && items.length > 0) selectedIndex = 0;
  let activeIndex = selectedIndex;
  const chips = [];

  const refresh = () => {
    chips.forEach((chip, index) => {
      const selected = index === selectedIndex;
      const active = index === activeIndex;
      setAttribute(chip, "aria-checked", selected ? "true" : "false");
      chip.className = ["choice-chip", selected ? "choice-chip--selected" : ""].filter(Boolean).join(" ");
      chip.tabIndex = active ? 0 : -1;
      setAttribute(chip, "tabindex", active ? "0" : "-1");
    });
  };

  const choose = (index, notify) => {
    if (index < 0 || index >= items.length) return;
    selectedIndex = index;
    activeIndex = index;
    refresh();
    if (notify && typeof onChange === "function") onChange(items[index].value);
  };

  const move = (index, moveFocus) => {
    if (items.length === 0) return;
    activeIndex = ((index % items.length) + items.length) % items.length;
    refresh();
    if (moveFocus) focusNode(chips[activeIndex]);
  };

  const onKeyDown = (index) => (event) => {
    const key = eventKey(event);
    if (key === "ArrowRight" || key === "ArrowDown") {
      preventEvent(event);
      move((activeIndex === -1 ? index : activeIndex) + 1, true);
    } else if (key === "ArrowLeft" || key === "ArrowUp") {
      preventEvent(event);
      move((activeIndex === -1 ? index : activeIndex) - 1, true);
    } else if (key === "Home") {
      preventEvent(event);
      move(0, true);
    } else if (key === "End") {
      preventEvent(event);
      move(items.length - 1, true);
    } else if (key === " " || key === "Spacebar" || key === "Enter") {
      preventEvent(event);
      choose(activeIndex === -1 ? index : activeIndex, true);
    }
  };

  items.forEach((item, index) => {
    const chip = element(doc, "button", "choice-chip");
    chip.type = "button";
    setAttribute(chip, "role", "radio");
    chip.append(element(doc, "span", "choice-chip__label", String(item.label ?? item.value ?? "")));
    if (item.count !== undefined && item.count !== null) {
      chip.append(element(doc, "span", "sep", " "), element(doc, "span", "choice-chip__count", String(item.count)));
    }
    listen(chip, "click", () => choose(index, true));
    listen(chip, "focus", () => {
      activeIndex = index;
      refresh();
    });
    listen(chip, "keydown", onKeyDown(index));
    chips.push(chip);
    root.append(chip);
  });

  refresh();
  return {
    element: root,
    setValue(next) {
      const index = items.findIndex((item) => String(item.value ?? "") === String(next ?? ""));
      if (index !== -1) choose(index, false);
    },
    value() {
      return selectedIndex >= 0 ? items[selectedIndex].value : undefined;
    },
  };
}

/**
 * A button showing the current label that opens a grouped list of options.
 * Used where a native select would have more than 7 options.
 */
export function listbox(doc, options = {}) {
  const { label = "", items: rawItems = [], value, onChange, className = "", id } = options;
  const items = (Array.isArray(rawItems) ? rawItems : []).filter((item) => item !== null && typeof item === "object");
  const controlId = id !== undefined && id !== null && String(id).length > 0 ? String(id) : nextId("listbox");
  const listId = `${controlId}-list`;

  const trigger = button(doc, {
    label: "",
    kind: "secondary",
    className: "listbox__button",
  });
  setAttribute(trigger, "aria-haspopup", "listbox");
  setAttribute(trigger, "aria-expanded", "false");
  setAttribute(trigger, "aria-controls", listId);

  let root;
  if (typeof label === "string" && label.length > 0) {
    root = field(doc, {
      label,
      control: trigger,
      className: ["listbox", className].filter(Boolean).join(" "),
      id: controlId,
    });
  } else {
    trigger.id = controlId;
    root = element(doc, "div", ["listbox", className].filter(Boolean).join(" "));
    root.append(trigger);
  }

  const panel = element(doc, "div", "listbox__panel");
  panel.id = listId;
  panel.hidden = true;
  setAttribute(panel, "role", "listbox");
  if (typeof label === "string" && label.length > 0) setAttribute(panel, "aria-label", label);

  let selectedIndex = items.findIndex((item) => String(item.value ?? "") === String(value ?? ""));
  if (selectedIndex === -1 && items.length > 0) selectedIndex = 0;
  let activeIndex = selectedIndex;
  let opened = false;
  let outsideAttached = false;
  const optionNodes = [];

  const refresh = () => {
    const current = selectedIndex >= 0 ? items[selectedIndex] : null;
    trigger.textContent = current !== null ? String(current.label ?? current.value ?? "") : "";
    optionNodes.forEach((node, index) => {
      const selected = index === selectedIndex;
      const active = index === activeIndex;
      setAttribute(node, "aria-selected", selected ? "true" : "false");
      node.className = [
        "listbox__option",
        active ? "listbox__option--active" : "",
        selected ? "listbox__option--selected" : "",
      ]
        .filter(Boolean)
        .join(" ");
    });
    if (opened && optionNodes[activeIndex] !== undefined) {
      setAttribute(trigger, "aria-activedescendant", optionNodes[activeIndex].id);
    } else if (typeof trigger.removeAttribute === "function") {
      trigger.removeAttribute("aria-activedescendant");
    } else {
      setAttribute(trigger, "aria-activedescendant", "");
    }
  };

  const onDocumentClick = (event) => {
    const target = event?.target;
    if (target !== undefined && target !== null) {
      if (target === root || (typeof root.contains === "function" && root.contains(target))) return;
    }
    hide(false);
  };

  const attachOutside = () => {
    if (outsideAttached || typeof doc.addEventListener !== "function") return;
    doc.addEventListener("click", onDocumentClick);
    outsideAttached = true;
  };

  const detachOutside = () => {
    if (!outsideAttached) return;
    if (typeof doc.removeEventListener === "function") doc.removeEventListener("click", onDocumentClick);
    outsideAttached = false;
  };

  const hide = (restoreFocus) => {
    opened = false;
    panel.hidden = true;
    setAttribute(trigger, "aria-expanded", "false");
    detachOutside();
    refresh();
    if (restoreFocus) focusNode(trigger);
  };

  const show = () => {
    if (opened) return;
    opened = true;
    panel.hidden = false;
    setAttribute(trigger, "aria-expanded", "true");
    activeIndex = Math.max(selectedIndex, 0);
    refresh();
    attachOutside();
    focusNode(trigger);
  };

  const choose = (index) => {
    if (index < 0 || index >= items.length) return;
    selectedIndex = index;
    activeIndex = index;
    refresh();
    hide(true);
    if (typeof onChange === "function") onChange(items[index].value);
  };

  const moveActive = (nextIndex) => {
    if (items.length === 0) return;
    activeIndex = ((nextIndex % items.length) + items.length) % items.length;
    refresh();
    const active = optionNodes[activeIndex];
    if (active !== undefined && typeof active.scrollIntoView === "function")
      active.scrollIntoView({ block: "nearest" });
  };

  const findLetter = (letter) => {
    if (items.length === 0) return -1;
    const needle = letter.toLocaleLowerCase("pt-BR");
    const plainNeedle = needle.normalize("NFD").replace(/\p{Diacritic}/gu, "");
    for (let offset = 1; offset <= items.length; offset += 1) {
      const index = ((((activeIndex === -1 ? 0 : activeIndex) + offset) % items.length) + items.length) % items.length;
      const label = String(items[index].label ?? items[index].value ?? "").toLocaleLowerCase("pt-BR");
      const plainLabel = label.normalize("NFD").replace(/\p{Diacritic}/gu, "");
      if (label.startsWith(needle) || plainLabel.startsWith(plainNeedle)) return index;
    }
    return -1;
  };

  const handledKeys = typeof WeakSet === "function" ? new WeakSet() : null;
  const alreadyHandled = markEvent(handledKeys);
  const onKeyDown = (event) => {
    if (alreadyHandled(event)) return;
    const key = eventKey(event);
    if (key === "Escape") {
      if (opened) {
        preventEvent(event);
        hide(true);
      }
      return;
    }
    if (key === "ArrowDown" || key === "ArrowUp") {
      preventEvent(event);
      if (!opened) {
        show();
        return;
      }
      moveActive(activeIndex + (key === "ArrowDown" ? 1 : -1));
      return;
    }
    if (key === "Home" || key === "End") {
      if (!opened) return;
      preventEvent(event);
      moveActive(key === "Home" ? 0 : items.length - 1);
      return;
    }
    if (key === "Enter" || key === " " || key === "Spacebar") {
      preventEvent(event);
      if (!opened) {
        show();
        return;
      }
      choose(activeIndex);
      return;
    }
    const plainKey = key.length === 1 && !event?.ctrlKey && !event?.metaKey && !event?.altKey;
    if (plainKey) {
      if (!opened) show();
      const found = findLetter(key);
      if (found !== -1) {
        preventEvent(event);
        moveActive(found);
      }
    }
  };

  let lastGroup = null;
  items.forEach((item, index) => {
    const group = item.group === undefined || item.group === null ? null : String(item.group);
    if (group !== null && group !== lastGroup) {
      const heading = element(doc, "div", "listbox__group-title", group);
      setAttribute(heading, "role", "presentation");
      panel.append(heading);
    }
    lastGroup = group;
    const option = element(doc, "button", "listbox__option");
    option.type = "button";
    option.tabIndex = -1;
    option.id = `${controlId}-option-${index}`;
    setAttribute(option, "role", "option");
    option.append(element(doc, "span", "listbox__option-label", String(item.label ?? item.value ?? "")));
    if (typeof item.detail === "string" && item.detail.length > 0) {
      option.append(element(doc, "span", "sep", " "), element(doc, "span", "listbox__option-detail", item.detail));
    }
    listen(option, "click", () => choose(index));
    optionNodes.push(option);
    panel.append(option);
  });

  listen(trigger, "click", () => (opened ? hide(true) : show()));
  for (const node of [trigger, panel, ...optionNodes]) listen(node, "keydown", onKeyDown);
  root.append(panel);
  refresh();

  return {
    element: root,
    setValue(next) {
      const index = items.findIndex((item) => String(item.value ?? "") === String(next ?? ""));
      if (index === -1) return;
      selectedIndex = index;
      activeIndex = index;
      refresh();
    },
    value() {
      return selectedIndex >= 0 ? items[selectedIndex].value : undefined;
    },
    open() {
      show();
    },
    close() {
      hide(true);
    },
  };
}

/** A small pill with a dot; the tone also changes the marker, not just colour. */
export function statusChip(doc, { label = "", tone = "muted" } = {}) {
  const safeTone = tone === "ok" || tone === "warn" || tone === "error" ? tone : "muted";
  const glyphs = { ok: "✓", warn: "!", error: "×", muted: "–" };
  const node = element(doc, "span", `status-chip status-chip--${safeTone}`);
  const dot = element(doc, "span", "status-chip__dot", glyphs[safeTone]);
  setAttribute(dot, "aria-hidden", "true");
  node.append(dot, element(doc, "span", "status-chip__label", String(label ?? "")));
  return node;
}

/** A "⋯" menu button and its menu of action buttons. */
export function overflowMenu(doc, options = {}) {
  const { label = "Mais ações", items: rawItems = [] } = options;
  const items = (Array.isArray(rawItems) ? rawItems : []).filter((item) => item !== null && typeof item === "object");
  const root = element(doc, "div", "overflow-menu");
  const trigger = element(doc, "button", "overflow-menu__trigger", "⋯");
  trigger.type = "button";
  setAttribute(trigger, "aria-label", String(label));
  setAttribute(trigger, "aria-haspopup", "menu");
  setAttribute(trigger, "aria-expanded", "false");

  const menu = element(doc, "div", "overflow-menu__menu");
  menu.hidden = true;
  setAttribute(menu, "role", "menu");
  setAttribute(menu, "aria-label", String(label));

  let opened = false;
  let outsideAttached = false;
  let activeItem = -1;
  const itemButtons = [];

  const onDocumentClick = (event) => {
    const target = event?.target;
    if (target !== undefined && target !== null) {
      if (target === root || (typeof root.contains === "function" && root.contains(target))) return;
    }
    hide(false);
  };

  const attachOutside = () => {
    if (outsideAttached || typeof doc.addEventListener !== "function") return;
    doc.addEventListener("click", onDocumentClick);
    outsideAttached = true;
  };

  const detachOutside = () => {
    if (!outsideAttached) return;
    if (typeof doc.removeEventListener === "function") doc.removeEventListener("click", onDocumentClick);
    outsideAttached = false;
  };

  const hide = (restoreFocus) => {
    opened = false;
    menu.hidden = true;
    setAttribute(trigger, "aria-expanded", "false");
    detachOutside();
    if (restoreFocus) focusNode(trigger);
  };

  const show = () => {
    if (opened) return;
    opened = true;
    menu.hidden = false;
    setAttribute(trigger, "aria-expanded", "true");
    activeItem = itemButtons.length > 0 ? 0 : -1;
    attachOutside();
    if (itemButtons.length > 0) focusNode(itemButtons[0]);
    else focusNode(trigger);
  };

  const focusItem = (index) => {
    if (itemButtons.length === 0) return;
    activeItem = ((index % itemButtons.length) + itemButtons.length) % itemButtons.length;
    focusNode(itemButtons[activeItem]);
  };

  const handledKeys = typeof WeakSet === "function" ? new WeakSet() : null;
  const alreadyHandled = markEvent(handledKeys);
  const onKeyDown = (event) => {
    if (alreadyHandled(event)) return;
    const key = eventKey(event);
    if (key === "Escape") {
      if (!opened) return;
      preventEvent(event);
      hide(true);
      return;
    }
    if (!opened) return;
    if (key === "ArrowDown") {
      preventEvent(event);
      focusItem(activeItem + 1);
    } else if (key === "ArrowUp") {
      preventEvent(event);
      focusItem(activeItem - 1);
    } else if (key === "Home") {
      preventEvent(event);
      focusItem(0);
    } else if (key === "End") {
      preventEvent(event);
      focusItem(itemButtons.length - 1);
    }
  };

  listen(trigger, "click", () => (opened ? hide(true) : show()));
  items.forEach((item, index) => {
    const itemButton = element(
      doc,
      "button",
      ["overflow-menu__item", item.danger === true ? "overflow-menu__item--danger" : ""].filter(Boolean).join(" "),
    );
    itemButton.type = "button";
    itemButton.textContent = String(item.label ?? "");
    setAttribute(itemButton, "role", "menuitem");
    listen(itemButton, "focus", () => {
      activeItem = index;
    });
    listen(itemButton, "click", () => {
      hide(false);
      if (typeof item.onClick === "function") item.onClick();
    });
    itemButtons.push(itemButton);
    menu.append(itemButton);
  });

  for (const node of [root, trigger, menu, ...itemButtons]) listen(node, "keydown", onKeyDown);
  root.append(trigger, menu);
  root.button = trigger;
  root.menu = menu;
  root.open = show;
  root.close = () => hide(true);
  root.isOpen = () => opened;
  return root;
}

/** One row with the text on the left and its actions right-aligned beside it. */
export function actionRow(doc, { title = "", meta, value, actions = [] } = {}) {
  const row = element(doc, "div", "action-row");
  const text = element(doc, "div", "action-row__text");
  text.append(element(doc, "span", "action-row__title", String(title ?? "")));
  if (typeof meta === "string" && meta.length > 0) {
    text.append(element(doc, "span", "sep", " "), element(doc, "span", "action-row__meta", meta));
  }
  if (typeof value === "string" && value.length > 0) {
    text.append(element(doc, "span", "sep", " "), element(doc, "span", "action-row__value", value));
  }
  const actionsBox = element(doc, "div", "action-row__actions");
  for (const action of Array.isArray(actions) ? actions : []) {
    if (action !== undefined && action !== null) actionsBox.append(action);
  }
  row.append(text, actionsBox);
  return row;
}

const BYTE_UNITS = ["B", "KB", "MB", "GB", "TB", "PB"];

/** Human-readable bytes in pt-BR: `284 KB`, `1,2 MB`. */
export function formatBytes(value) {
  const number = Number(value);
  if (!Number.isFinite(number)) return "0 B";
  const sign = number < 0 ? "-" : "";
  let size = Math.abs(number);
  let unit = 0;
  while (size >= 1024 && unit < BYTE_UNITS.length - 1) {
    size /= 1024;
    unit += 1;
  }
  if (unit === 0) return `${sign}${Math.round(size)} B`;
  const rounded = Math.round(size * 10) / 10;
  const text = Number.isInteger(rounded) ? String(rounded) : rounded.toFixed(1).replace(".", ",");
  return `${sign}${text} ${BYTE_UNITS[unit]}`;
}

function asDate(value) {
  if (value instanceof Date) return Number.isNaN(value.getTime()) ? null : value;
  if (typeof value === "string" || typeof value === "number") {
    const date = new Date(value);
    return Number.isNaN(date.getTime()) ? null : date;
  }
  return null;
}

function zonedParts(date, timeZone) {
  const formatter = new Intl.DateTimeFormat("pt-BR", {
    timeZone,
    weekday: "short",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  });
  const parts = {};
  for (const part of formatter.formatToParts(date)) {
    if (part.type !== "literal") parts[part.type] = part.value;
  }
  return {
    year: Number(parts.year),
    month: Number(parts.month),
    day: Number(parts.day),
    weekday: String(parts.weekday ?? "").replace(/\.$/u, ""),
  };
}

/** `hoje`, `ontem`, `anteontem`, then `seg 15/12` or `15/12/2025`. */
export function formatRelativeDay(iso, now = new Date(), timeZone = "UTC") {
  const date = asDate(iso);
  const reference = asDate(now);
  if (date === null || reference === null) return "";
  const zone = typeof timeZone === "string" && timeZone.length > 0 ? timeZone : "UTC";
  let target;
  let current;
  try {
    target = zonedParts(date, zone);
    current = zonedParts(reference, zone);
  } catch {
    return "";
  }
  const dayTarget = Date.UTC(target.year, target.month - 1, target.day);
  const dayCurrent = Date.UTC(current.year, current.month - 1, current.day);
  const difference = Math.round((dayCurrent - dayTarget) / 86_400_000);
  if (difference === 0) return "hoje";
  if (difference === 1) return "ontem";
  if (difference === 2) return "anteontem";
  const day = String(target.day).padStart(2, "0");
  const month = String(target.month).padStart(2, "0");
  if (target.year !== current.year) return `${day}/${month}/${target.year}`;
  return `${target.weekday} ${day}/${month}`;
}

/** The time of day in the given zone: `20:10`. */
export function formatTime(iso, timeZone = "UTC") {
  const date = asDate(iso);
  if (date === null) return "";
  const zone = typeof timeZone === "string" && timeZone.length > 0 ? timeZone : "UTC";
  try {
    const formatter = new Intl.DateTimeFormat("pt-BR", {
      timeZone: zone,
      hour: "2-digit",
      minute: "2-digit",
      hourCycle: "h23",
    });
    const parts = {};
    for (const part of formatter.formatToParts(date)) {
      if (part.type !== "literal") parts[part.type] = part.value;
    }
    let hour = String(parts.hour ?? "00").padStart(2, "0");
    if (hour === "24") hour = "00";
    const minute = String(parts.minute ?? "00").padStart(2, "0");
    return `${hour}:${minute}`;
  } catch {
    return "";
  }
}

/** `1 questão`, `15 questões`, `0 cartões`. */
export function plural(n, singular, pluralForm) {
  const count = Number(n);
  const shown = Number.isFinite(count) ? count : n;
  return `${shown} ${count === 1 ? singular : pluralForm}`;
}
