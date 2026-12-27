/**
 * S-146 / S-257 / S-270 — the shared discipline filter.
 *
 * The control is "Todas" first, then the disciplines the view offers: choice
 * chips for up to 7 disciplines and the shared listbox above that. The choice
 * lives in the URL hash as `?d=<discipline>`, so a reload, a bookmark or a
 * shared link keeps the same list. It is display state only: nothing is sent
 * to the server and nothing is stored.
 *
 * S-270 — a discipline that equals a source id is named by the material title
 * when the view gives one; otherwise it is grouped under "Sem disciplina".
 * The whole filter is hidden when there is at most one choice besides Todas.
 */

const SUFFIX = (() => {
  try {
    const token = new URL(import.meta.url).searchParams.get("t") ?? "";
    return token.length > 0 ? `?t=${encodeURIComponent(token)}` : "";
  } catch {
    return "";
  }
})();
const { choiceChips, listbox } = await import(`./ui.js${SUFFIX}`);

const SOURCE_ID_LIKE = /^[a-z0-9]+(?:[-_][a-z0-9]+)+$/u;
const NO_DISCIPLINE = "Sem disciplina";
const PLACEHOLDER_TITLES = new Set(["", "fonte", "material"]);

/** The discipline a hash selects, or null for "Todas". */
export function selectedDiscipline(hash) {
  if (typeof hash !== "string") return null;
  const index = hash.indexOf("?");
  if (index === -1) return null;
  const value = new URLSearchParams(hash.slice(index + 1)).get("d");
  const discipline = value === null ? "" : value.trim();
  return discipline === "" ? null : discipline;
}

/** The same hash with `d=<discipline>` (or without `d` when the choice is null). */
export function disciplineHash(hash, discipline) {
  const raw = typeof hash === "string" ? hash : "";
  const base = (raw.includes("?") ? raw.slice(0, raw.indexOf("?")) : raw) || "#/biblioteca";
  if (typeof discipline !== "string" || discipline.trim() === "") return base;
  return `${base}?d=${encodeURIComponent(discipline.trim())}`;
}

function cleanSourceTitle(title, sourceId) {
  if (typeof title !== "string") return "";
  const value = title.trim();
  if (value.length === 0) return "";
  if (PLACEHOLDER_TITLES.has(value.toLowerCase())) return "";
  if (sourceId !== undefined && value === sourceId) return "";
  return value;
}

function sourceTitleMap(options) {
  const titles = new Map();
  const add = (id, title) => {
    if (typeof id !== "string") return;
    const key = id.trim();
    if (key.length === 0) return;
    const clean = cleanSourceTitle(title, key);
    if (clean.length > 0) titles.set(key, clean);
    else if (!titles.has(key)) titles.set(key, "");
  };

  const addList = (list) => {
    for (const entry of Array.isArray(list) ? list : []) {
      if (entry === null || typeof entry !== "object") continue;
      add(
        entry.sourceId ?? entry.source_id ?? entry.id,
        entry.title ?? entry.materialTitle ?? entry.name ?? entry.label,
      );
    }
  };

  if (Array.isArray(options)) {
    addList(options);
    return titles;
  }
  if (options === null || typeof options !== "object") return titles;
  addList(options.sources ?? options.materials ?? options.disciplines);
  for (const id of Array.isArray(options.sourceIds) ? options.sourceIds : []) add(id, "");
  const declared = options.sourceTitles ?? options.titles ?? null;
  if (declared instanceof Map) {
    for (const [id, title] of declared) add(id, title);
  } else if (declared !== null && typeof declared === "object") {
    for (const [id, title] of Object.entries(declared)) add(id, title);
  }
  return titles;
}

/**
 * The label one discipline value gets. A source id uses the material title the
 * view supplied; without one (or when it looks like a source id) it becomes
 * "Sem disciplina".
 */
export function disciplineDisplayLabel(value, options) {
  if (typeof value !== "string") return "";
  const raw = value.trim();
  if (raw.length === 0) return "";
  const titles = sourceTitleMap(options);
  if (titles.has(raw)) {
    const title = titles.get(raw);
    return typeof title === "string" && title.length > 0 ? title : NO_DISCIPLINE;
  }
  if (SOURCE_ID_LIKE.test(raw)) return NO_DISCIPLINE;
  return raw;
}

function buildChoices(disciplines, options) {
  const titles = sourceTitleMap(options);
  const byLabel = new Map();
  const choices = [];

  const addChoice = (raw, label) => {
    const existing = byLabel.get(label);
    if (existing !== undefined) {
      if (!existing.raws.includes(raw)) existing.raws.push(raw);
      return;
    }
    const choice = { label, raws: [raw], value: raw };
    byLabel.set(label, choice);
    choices.push(choice);
  };

  for (const entry of Array.isArray(disciplines) ? disciplines : []) {
    if (typeof entry === "string") {
      const raw = entry.trim();
      if (raw.length === 0) continue;
      const title = titles.get(raw);
      let label;
      if (titles.has(raw)) {
        label = typeof title === "string" && title.length > 0 ? title : NO_DISCIPLINE;
      } else if (SOURCE_ID_LIKE.test(raw)) {
        label = NO_DISCIPLINE;
      } else {
        label = raw;
      }
      addChoice(raw, label);
      continue;
    }
    if (entry === null || typeof entry !== "object") continue;
    const rawValue = entry.value ?? entry.id ?? entry.discipline ?? entry.sourceId ?? entry.label;
    if (typeof rawValue !== "string" || rawValue.trim().length === 0) continue;
    const raw = rawValue.trim();
    const givenTitle = cleanSourceTitle(entry.title ?? entry.materialTitle, raw);
    const label = givenTitle.length > 0 ? givenTitle : disciplineDisplayLabel(raw, options);
    addChoice(raw, label);
  }

  for (const choice of choices) {
    if (choice.label === NO_DISCIPLINE && choice.raws.length > 0) choice.value = choice.raws[0];
    else choice.value = choice.label;
  }
  return choices;
}

/**
 * Builds the filter control. `onChange` receives the chosen discipline, or
 * null for "Todas". The returned element is ready to append.
 */
export function disciplineFilter(doc, disciplines, selected, onChange, options = {}) {
  const choices = buildChoices(disciplines, options);
  const chosen = typeof selected === "string" && selected.trim() !== "" ? selected.trim() : null;
  let chosenValue = "";
  if (chosen !== null) {
    const match = choices.find(
      (choice) => choice.value === chosen || choice.label === chosen || choice.raws.includes(chosen),
    );
    if (match !== undefined) chosenValue = match.value;
  }
  const items = [
    { value: "", label: "Todas" },
    ...choices.map((choice) => ({ value: choice.value, label: choice.label })),
  ];
  const notify = (value) => {
    if (typeof onChange !== "function") return;
    if (value === "") {
      onChange(null);
      return;
    }
    const choice = choices.find((entry) => entry.value === value) ?? choices.find((entry) => entry.label === value);
    onChange(choice === undefined ? value : choice.value);
  };

  const wrapper = doc.createElement("div");
  wrapper.className = "discipline-filter";
  if (choices.length > 7) {
    const control = listbox(doc, {
      label: "Disciplina",
      items,
      value: chosenValue,
      onChange: notify,
      className: "discipline-filter-listbox",
    });
    wrapper.append(control.element);
  } else {
    const caption = doc.createElement("span");
    caption.className = "discipline-filter-caption";
    caption.textContent = "Disciplina";
    const control = choiceChips(doc, {
      items,
      value: chosenValue,
      ariaLabel: "Disciplina",
      onChange: notify,
      className: "discipline-filter-chips",
    });
    wrapper.append(caption, control.element);
  }

  if (choices.length <= 1) {
    wrapper.hidden = true;
    if (wrapper.style !== undefined) wrapper.style.display = "none";
  }
  return wrapper;
}
