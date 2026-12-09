/**
 * S-179 — the context column's formatted widget card.
 *
 * The extension publishes its panel as keyed monospace lines (`NOW`, `GAP`,
 * `NEXT`, `LATER`) plus the status line. Printing them as they arrive made the
 * right column look like a terminal. This module parses the same data and
 * paints one card with the target, the phase and the budget; it is display only
 * and never writes learner state.
 */

const KEYED_LINE = /^([A-Z]{2,})\s+(.*)$/;
const BUDGET_LINE = /^or[çc]amento:\s*(.*)$/i;
const PHASE_VALUE = /(?:^|[·\s])fase=([^\s·]+)/i;

/**
 * Reads `{ status, lines }` into the fields the card shows. A line without a
 * known key stays in `notes`, so nothing the extension said is dropped.
 */
export function parseWidgetPanel(state) {
  const status =
    state !== null && typeof state === "object" && typeof state.status === "string" ? state.status.trim() : "";
  const lines =
    state !== null && typeof state === "object" && Array.isArray(state.lines)
      ? state.lines.filter((line) => typeof line === "string" && line.trim().length > 0)
      : [];

  const panel = {
    target: null,
    phase: phaseOf(status) ?? phaseOf(lines.join(" · ")),
    budget: null,
    gap: null,
    next: null,
    later: null,
    status: status.length > 0 && phaseOf(status) === null ? status : null,
    notes: [],
  };

  for (const line of lines) {
    const budget = BUDGET_LINE.exec(line.trim());
    if (budget !== null) {
      panel.budget = (budget[1] ?? "").trim();
      continue;
    }
    const keyed = KEYED_LINE.exec(line.trim());
    if (keyed === null) {
      panel.notes.push(line.trim());
      continue;
    }
    const key = keyed[1] ?? "";
    const value = (keyed[2] ?? "").trim();
    if (key === "NOW") panel.target = value;
    else if (key === "GAP") panel.gap = value === "—" ? null : value;
    else if (key === "NEXT") panel.next = value;
    else if (key === "LATER") panel.later = value;
    else panel.notes.push(`${key} ${value}`);
  }

  return panel;
}

function phaseOf(text) {
  const match = PHASE_VALUE.exec(text);
  return match?.[1] ?? null;
}

function element(documentRef, tag, className, text) {
  const node = documentRef.createElement(tag);
  if (className) node.className = className;
  if (text !== undefined) node.textContent = text;
  return node;
}

function row(documentRef, label, value) {
  if (typeof value !== "string" || value.length === 0) return null;
  const line = element(documentRef, "div", "widget-card-row");
  line.append(
    element(documentRef, "span", "widget-card-label", label),
    element(documentRef, "span", "widget-card-value", value),
  );
  return line;
}

/** Paints the card in `container` and returns it; an empty panel never throws. */
export function renderWidgetCard(container, state, documentRef = globalThis.document) {
  const doc = documentRef ?? globalThis.document;
  const panel = parseWidgetPanel(state);
  container.replaceChildren();

  const card = element(doc, "div", "widget-card");
  card.setAttribute("aria-label", "Estado do estudo");

  const rows = [
    row(doc, "Alvo", panel.target),
    row(doc, "Fase", panel.phase),
    row(doc, "Lacuna", panel.gap),
    row(doc, "Próximo", panel.next),
    row(doc, "Depois", panel.later),
    row(doc, "Orçamento", panel.budget),
    row(doc, "Estado", panel.status),
  ].filter((entry) => entry !== null);

  for (const note of panel.notes) {
    const line = row(doc, "Nota", note);
    if (line !== null) rows.push(line);
  }

  if (rows.length === 0) {
    card.append(element(doc, "p", "area-note", "sem alvo ativo."));
  } else {
    card.append(...rows);
  }
  container.append(card);
  return card;
}
