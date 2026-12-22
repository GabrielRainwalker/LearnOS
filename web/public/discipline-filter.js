/**
 * S-146 / S-257 — the shared discipline filter.
 *
 * The control is "Todas" first, then the disciplines the view offers: choice
 * chips for up to 7 disciplines and the shared listbox above that. The choice
 * lives in the URL hash as `?d=<discipline>`, so a reload, a bookmark or a
 * shared link keeps the same list. It is display state only: nothing is sent
 * to the server and nothing is stored.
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

/**
 * Builds the filter control. `onChange` receives the chosen discipline, or
 * null for "Todas". The returned element is ready to append.
 */
export function disciplineFilter(doc, disciplines, selected, onChange) {
  const names = [];
  for (const discipline of Array.isArray(disciplines) ? disciplines : []) {
    if (typeof discipline !== "string" || discipline.trim() === "") continue;
    names.push(discipline);
  }
  const chosen = typeof selected === "string" && selected.trim() !== "" ? selected.trim() : null;
  const items = [{ value: "", label: "Todas" }, ...names.map((name) => ({ value: name, label: name }))];
  const notify = (value) => {
    if (typeof onChange !== "function") return;
    onChange(value === "" ? null : value);
  };

  const wrapper = doc.createElement("div");
  wrapper.className = "discipline-filter";
  if (names.length > 7) {
    const control = listbox(doc, {
      label: "Disciplina",
      items,
      value: chosen ?? "",
      onChange: notify,
      className: "discipline-filter-listbox",
    });
    wrapper.append(control.element);
    return wrapper;
  }

  const caption = doc.createElement("span");
  caption.className = "discipline-filter-caption";
  caption.textContent = "Disciplina";
  const control = choiceChips(doc, {
    items,
    value: chosen ?? "",
    ariaLabel: "Disciplina",
    onChange: notify,
    className: "discipline-filter-chips",
  });
  wrapper.append(caption, control.element);
  return wrapper;
}
