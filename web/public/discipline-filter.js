/**
 * S-146 — the shared discipline filter.
 *
 * The control is a plain `<select>`: "Todas" first, then the disciplines the
 * view offers. The choice lives in the URL hash as `?d=<discipline>`, so a
 * reload, a bookmark or a shared link keeps the same list. It is display
 * state only: nothing is sent to the server and nothing is stored.
 */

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
 * null for "Todas". The returned element is the label, ready to append.
 */
export function disciplineFilter(doc, disciplines, selected, onChange) {
  const label = doc.createElement("label");
  label.className = "discipline-filter";

  const caption = doc.createElement("span");
  caption.className = "discipline-filter-caption";
  caption.textContent = "Disciplina";

  const select = doc.createElement("select");
  select.className = "discipline-filter-select";
  select.setAttribute("aria-label", "Disciplina");

  const all = doc.createElement("option");
  all.value = "";
  all.textContent = "Todas";
  select.append(all);

  const chosen = typeof selected === "string" && selected.trim() !== "" ? selected.trim() : null;
  for (const discipline of disciplines ?? []) {
    if (typeof discipline !== "string" || discipline.trim() === "") continue;
    const option = doc.createElement("option");
    option.value = discipline;
    option.textContent = discipline;
    option.selected = discipline === chosen;
    select.append(option);
  }

  all.selected = chosen === null;
  select.value = chosen ?? "";
  select.addEventListener("change", () => {
    const value = typeof select.value === "string" ? select.value.trim() : "";
    if (typeof onChange === "function") onChange(value === "" ? null : value);
  });

  label.append(caption, select);
  return label;
}
