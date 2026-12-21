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
const VISIBILITY_VALUE = /(?:^|[·\s])fonte=([^\s·]+)/i;
const SLOTS_VALUE = /(?:^|[·\s])slots=(\d+)\/(\d+)/i;

/** The phase in the learner's words; engine phases never reach the plain card. */
const NEXT_STEP = {
  Target: "ler o material",
  Input: "responder a pergunta",
  ClosedAttempt: "responder a pergunta",
  Diagnose: "responder a pergunta",
  Intervene: "responder a pergunta",
  Vary: "tentar outra versão da pergunta",
  ModelSelect: "tentar outra versão da pergunta",
  Gate: "seguir para o próximo",
  Schedule: "revisar mais tarde",
  Advance: "seguir para o próximo objetivo",
  Prerequisite: "estudar o pré-requisito",
};

/** `NOW   original: …` and varied items carry engine prefixes; the statement wins. */
const ITEM_KIND = /^(?:original|isomorph|selection)\s*:/i;

function plainNextStep(phase) {
  return NEXT_STEP[phase] ?? "responder a pergunta";
}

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
    visibility: visibilityOf(status) ?? visibilityOf(lines.join(" · ")),
    slots: slotsOf(status) ?? slotsOf(lines.join(" · ")),
    budget: null,
    gap: null,
    next: null,
    later: null,
    // S-207 — the raw engine line (`fase=… · fonte=…`) stays available: it is
    // the card's "Estado" row under detalhes técnicos, never the header.
    status: status.length > 0 ? status : null,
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

function visibilityOf(text) {
  const match = VISIBILITY_VALUE.exec(text);
  return match?.[1] ?? null;
}

function slotsOf(text) {
  const match = SLOTS_VALUE.exec(text);
  if (match === null) return null;
  const filled = Number(match[1]);
  const total = Number(match[2]);
  if (!Number.isSafeInteger(filled) || !Number.isSafeInteger(total) || total <= 0) return null;
  return { filled, total };
}

/**
 * S-191 — the same state in plain words. The engine's vocabulary (phase names,
 * allowed actions, `hidden`) stays out of this shape; only the statement, the
 * visibility, the open slots, the next step and the budget reach the learner.
 */
export function plainPanel(state) {
  const panel = parseWidgetPanel(state);
  const studying = typeof panel.target === "string" && panel.target.trim().length > 0 ? panel.target.trim() : null;
  const statement = studying === null ? null : studying.replace(ITEM_KIND, "").trim();

  const facts = [];
  if (panel.visibility === "hidden") facts.push("fonte fechada");
  else if (panel.visibility === "visible") facts.push("fonte aberta");
  if (panel.slots !== null) facts.push(`${panel.slots.filled} de ${panel.slots.total} etapas`);

  const lines = [];
  if (statement !== null && statement.length > 0) {
    lines.push(`Estudando: ${[statement, ...facts].join(" · ")}`);
  } else {
    lines.push("Nenhum alvo em aberto. Escolha um capítulo na Biblioteca para começar.");
  }
  lines.push(`Próximo passo: ${plainNextStep(panel.phase)}`);
  if (panel.budget !== null) lines.push(`Orçamento: ${panel.budget}`);
  return { lines };
}

/**
 * S-207 — the header in the learner's words. The engine's `fase=` and `fonte=`
 * tokens never reach the header; they stay in the technical card. Returns null
 * when the status is not the harness line, so the caller keeps its own text.
 */
export function headerStatusText(status) {
  if (typeof status !== "string") return null;
  const panel = parseWidgetPanel({ status });
  if (panel.phase === null && panel.visibility === null) return null;
  if (panel.phase === "Diagnose") return "treino em andamento";
  if (panel.visibility === "visible" || (panel.visibility === null && panel.phase === "Target")) {
    return "lendo · fonte aberta";
  }
  return "estudando · fonte fechada";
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
export function renderWidgetCard(container, state, documentRef = globalThis.document, options = {}) {
  const doc = documentRef ?? globalThis.document;
  const panel = parseWidgetPanel(state);
  container.replaceChildren();

  // S-191 — the session card is plain by default; the parsed engine rows only
  // appear when "detalhes técnicos" is open.
  if (options.technical === false) {
    const plain = plainPanel(state);
    const card = element(doc, "div", "widget-card widget-card--plain");
    card.setAttribute("aria-label", "Estado do estudo");
    for (const line of plain.lines) card.append(element(doc, "p", "widget-card-plain-line", line));
    container.append(card);
    return card;
  }

  const card = element(doc, "div", "widget-card");
  card.setAttribute("aria-label", "Estado do estudo");

  const rows = [
    row(doc, "Objetivo", panel.target),
    row(doc, "Etapa", panel.phase),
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
    card.append(element(doc, "p", "area-note", "sem objetivo ativo."));
  } else {
    card.append(...rows);
  }
  container.append(card);
  return card;
}
