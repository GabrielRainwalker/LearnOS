/**
 * S-175 — the command palette for the web chat input.
 *
 * Typing `/` at the start of the composer opens the commands Pi reports through
 * `get_commands` (extension commands, prompt templates and skills). The list
 * filters as the learner types and only completes text: choosing a command
 * never submits the form, so Enter after the completion is what sends it.
 *
 * The module has no sibling imports (S-173): `app.js` loads it dynamically with
 * the session-token suffix.
 */

let nextPaletteId = 0;

/** A command as `get_commands` returns it, with the three fields the palette uses. */
function asCommand(command) {
  if (command === null || typeof command !== "object") return null;
  if (typeof command.name !== "string" || command.name.trim().length === 0) return null;
  return {
    name: command.name,
    description: typeof command.description === "string" ? command.description : "",
    source: typeof command.source === "string" ? command.source : "",
  };
}

/**
 * Filters `commands` by what the learner typed after `/`. A name that starts
 * with the query comes first, then a name that merely contains it; comparison
 * is case-insensitive. The query may arrive with or without the leading slash.
 */
export function filterCommands(commands, typed) {
  const available = Array.isArray(commands) ? commands.map(asCommand).filter((command) => command !== null) : [];
  const text = typeof typed === "string" ? typed : "";
  const query = (text.startsWith("/") ? text.slice(1) : text).toLowerCase();
  const prefix = [];
  const substring = [];
  for (const command of available) {
    const name = command.name.toLowerCase();
    if (name.startsWith(query)) prefix.push(command);
    else if (name.includes(query)) substring.push(command);
  }
  return [...prefix, ...substring];
}

/** `append` when the fake/real node has it, `appendChild` otherwise. */
function append(host, ...children) {
  if (typeof host.append === "function") {
    host.append(...children);
    return;
  }
  for (const child of children) host.appendChild(child);
}

function clear(host) {
  if (typeof host.replaceChildren === "function") {
    host.replaceChildren();
    return;
  }
  host.textContent = "";
}

function setAttribute(node, name, value) {
  if (typeof node.setAttribute === "function") node.setAttribute(name, value);
}

function removeAttribute(node, name) {
  if (typeof node.removeAttribute === "function") node.removeAttribute(name);
}

/**
 * The first line of an extension command's usage, when the description carries
 * one (`"Ver o orçamento: /budget …"` → `"/budget …"`). Prompt templates and
 * skills do not use this extra line.
 */
function usageOf(command) {
  if (command.source !== "extension" || command.description.length === 0) return "";
  const firstLine = (command.description.split(/\r?\n/, 1)[0] ?? "").trim();
  const marker = `/${command.name}`;
  const at = firstLine.indexOf(marker);
  return at === -1 ? "" : firstLine.slice(at).trim();
}

/**
 * Attaches the palette to one textarea and returns the detach function.
 * `fetchCommands` may return the array itself or the `{ commands }` body of
 * `GET /api/commands`; a failed call simply leaves the list closed.
 */
export function attachCommandPalette(textarea, fetchCommands, doc = document) {
  if (textarea === null || typeof textarea !== "object" || typeof textarea.addEventListener !== "function") {
    return () => undefined;
  }
  const documentRef = doc ?? (typeof document === "undefined" ? null : document);
  if (documentRef === null || typeof documentRef.createElement !== "function") return () => undefined;

  nextPaletteId += 1;
  const listboxId = `command-palette-${nextPaletteId}`;
  const listbox = documentRef.createElement("div");
  listbox.className = "command-palette";
  listbox.id = listboxId;
  listbox.hidden = true;
  setAttribute(listbox, "role", "listbox");
  setAttribute(listbox, "aria-label", "comandos disponíveis");

  const host =
    textarea.parentElement ?? (documentRef.body !== undefined && documentRef.body !== null ? documentRef.body : null);
  if (host !== null && typeof host.appendChild === "function") host.appendChild(listbox);
  else if (typeof textarea.appendChild === "function") textarea.appendChild(listbox);

  setAttribute(textarea, "aria-controls", listboxId);
  setAttribute(textarea, "aria-expanded", "false");
  setAttribute(textarea, "aria-autocomplete", "list");
  setAttribute(textarea, "aria-haspopup", "listbox");

  let cachedCommands = null;
  let loading = false;
  let matches = [];
  let activeIndex = 0;
  let isOpen = false;
  let generation = 0;
  let optionNodes = [];

  const textValue = () => (typeof textarea.value === "string" ? textarea.value : "");

  /** The palette only completes the first token, right after a leading `/`. */
  const eligible = () => {
    const value = textValue();
    return value.startsWith("/") && !/[\s\r\n\t]/.test(value.slice(1));
  };

  const loadCommands = async () => {
    if (cachedCommands !== null) return cachedCommands;
    if (loading || typeof fetchCommands !== "function") return [];
    loading = true;
    try {
      const result = await fetchCommands();
      const list = Array.isArray(result)
        ? result
        : result !== null && typeof result === "object" && Array.isArray(result.commands)
          ? result.commands
          : [];
      cachedCommands = list.map(asCommand).filter((command) => command !== null);
    } catch {
      cachedCommands = [];
    } finally {
      loading = false;
    }
    return cachedCommands ?? [];
  };

  const close = () => {
    isOpen = false;
    matches = [];
    activeIndex = 0;
    optionNodes = [];
    listbox.hidden = true;
    clear(listbox);
    setAttribute(textarea, "aria-expanded", "false");
    removeAttribute(textarea, "aria-activedescendant");
    removeAttribute(listbox, "aria-activedescendant");
  };

  const markActive = () => {
    const active = optionNodes[activeIndex];
    optionNodes.forEach((option, index) => {
      setAttribute(option, "aria-selected", index === activeIndex ? "true" : "false");
    });
    if (active === undefined) {
      removeAttribute(textarea, "aria-activedescendant");
      removeAttribute(listbox, "aria-activedescendant");
      return;
    }
    setAttribute(textarea, "aria-activedescendant", active.id);
    setAttribute(listbox, "aria-activedescendant", active.id);
    if (typeof active.scrollIntoView === "function") active.scrollIntoView({ block: "nearest" });
  };

  const render = () => {
    clear(listbox);
    optionNodes = matches.map((command, index) => {
      const option = documentRef.createElement("div");
      option.className = "command-option";
      option.id = `${listboxId}-option-${index}`;
      setAttribute(option, "role", "option");
      setAttribute(option, "aria-selected", "false");

      const name = documentRef.createElement("span");
      name.className = "command-name";
      name.textContent = `/${command.name.replace(/^\/+/, "")}`;
      append(option, name);

      if (command.description.length > 0) {
        const description = documentRef.createElement("span");
        description.className = "command-description";
        description.textContent = command.description;
        append(option, description);
      }

      const usage = usageOf(command);
      if (usage.length > 0 && usage !== command.description) {
        const usageLine = documentRef.createElement("span");
        usageLine.className = "command-usage";
        usageLine.textContent = usage;
        append(option, usageLine);
      }

      return option;
    });
    append(listbox, ...optionNodes);
    markActive();
    listbox.hidden = false;
    isOpen = true;
    setAttribute(textarea, "aria-expanded", "true");
  };

  const refresh = async () => {
    generation += 1;
    const request = generation;
    if (!eligible()) {
      close();
      return;
    }
    const available = await loadCommands();
    if (request !== generation || !eligible()) return;
    matches = filterCommands(available, textValue());
    if (matches.length === 0) {
      close();
      return;
    }
    activeIndex = 0;
    render();
  };

  const choose = () => {
    const command = matches[activeIndex];
    if (command === undefined) return;
    const next = `/${command.name.replace(/^\/+/, "")} `;
    textarea.value = next;
    if (typeof textarea.setSelectionRange === "function") textarea.setSelectionRange(next.length, next.length);
    close();
  };

  const stop = (event) => {
    if (typeof event.preventDefault === "function") event.preventDefault();
    if (typeof event.stopPropagation === "function") event.stopPropagation();
    if (typeof event.stopImmediatePropagation === "function") event.stopImmediatePropagation();
  };

  const onKeyDown = (event) => {
    if (!isOpen) return;
    if (event.key === "ArrowDown" || event.key === "ArrowUp") {
      stop(event);
      const step = event.key === "ArrowDown" ? 1 : -1;
      activeIndex = (activeIndex + step + matches.length) % matches.length;
      markActive();
      return;
    }
    if (event.key === "Enter" || (event.key === "Tab" && !event.shiftKey)) {
      stop(event);
      choose();
      return;
    }
    if (event.key === "Escape") {
      stop(event);
      close();
    }
  };

  const onInput = () => {
    void refresh();
  };
  const onFocus = () => {
    void refresh();
  };
  const onClick = () => {
    void refresh();
  };
  const onBlur = () => {
    close();
  };

  // Capture runs before the composer's own Enter handler, so choosing a command
  // never submits the form.
  textarea.addEventListener("keydown", onKeyDown, true);
  textarea.addEventListener("input", onInput);
  textarea.addEventListener("focus", onFocus);
  textarea.addEventListener("click", onClick);
  textarea.addEventListener("blur", onBlur);

  return () => {
    textarea.removeEventListener("keydown", onKeyDown, true);
    textarea.removeEventListener("input", onInput);
    textarea.removeEventListener("focus", onFocus);
    textarea.removeEventListener("click", onClick);
    textarea.removeEventListener("blur", onBlur);
    close();
    removeAttribute(textarea, "aria-controls");
    removeAttribute(textarea, "aria-expanded");
    removeAttribute(textarea, "aria-autocomplete");
    removeAttribute(textarea, "aria-haspopup");
    if (typeof listbox.remove === "function") listbox.remove();
    else if (listbox.parentNode !== undefined && listbox.parentNode !== null) {
      if (typeof listbox.parentNode.removeChild === "function") listbox.parentNode.removeChild(listbox);
    }
  };
}
