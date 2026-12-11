/**
 * S-151 — the Revisões area.
 *
 * Due retrievals and the routine, with the shared discipline filter and the
 * "Incluir revisões de concursos" switch. Both are display state in the URL
 * hash (`?d=` and `?concursos=1`); the schedule is never changed by this page.
 * Every action is an existing command.
 */

const SESSION_SUFFIX =
  typeof window === "undefined" || typeof window.location?.href !== "string"
    ? ""
    : (new URL(window.location.href).searchParams.get("t") ?? "");
const FILTER_SUFFIX = SESSION_SUFFIX.length > 0 ? `?t=${encodeURIComponent(SESSION_SUFFIX)}` : "";
const { disciplineFilter, selectedDiscipline } = await import(`../discipline-filter.js${FILTER_SUFFIX}`);
const ui = await import(`../ui.js${FILTER_SUFFIX}`);
const configArea = await import(`./config.js${FILTER_SUFFIX}`);

function element(tag, className, text) {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text !== undefined) node.textContent = text;
  return node;
}
function actionButton(action, onCommand) {
  const node = ui.button(document, {
    label: action.label,
    className: "area-action",
    onClick: () => onCommand(action.command),
  });
  if (typeof action.command === "string" && action.command.trim().length > 0) {
    const first = action.command.trim().replace(/^\/+/, "").split(/\s+/u)[0] ?? "";
    node.setAttribute("data-command", first);
  }
  return node;
}

function appendActions(container, actions, onCommand) {
  for (const action of actions ?? []) {
    if (action !== null && typeof action === "object" && typeof action.command === "string") {
      container.append(actionButton(action, onCommand));
    }
  }
}

function currentHash() {
  return typeof window === "undefined" ? "" : (window.location?.hash ?? "");
}

function hashParam(hash, name) {
  if (typeof hash !== "string") return null;
  const index = hash.indexOf("?");
  if (index === -1) return null;
  return new URLSearchParams(hash.slice(index + 1)).get(name);
}

/** Rewrites one hash parameter, keeping every other one (`d`, `concursos`, …). */
function withParam(hash, name, value) {
  const raw = typeof hash === "string" ? hash : "";
  const index = raw.indexOf("?");
  const base = (index === -1 ? raw : raw.slice(0, index)) || "#/revisoes";
  const params = new URLSearchParams(index === -1 ? "" : raw.slice(index + 1));
  if (value === null || value === "") params.delete(name);
  else params.set(name, value);
  const query = params.toString();
  return query.length === 0 ? base : `${base}?${query}`;
}

function setHash(hash) {
  if (typeof window !== "undefined" && window.location !== undefined) window.location.hash = hash;
}

function dueEntry(entry, onCommand) {
  const item = element("li", "target");
  item.append(element("span", "target-line", `${entry.targetId} · ${entry.question} · desde ${entry.dueAt}`));
  const buttons = element("span", "target-actions");
  appendActions(buttons, entry.actions, onCommand);
  item.append(buttons);
  return item;
}

function dueSection(title, entries, onCommand) {
  const section = element("section", "area-group");
  section.append(element("h3", undefined, title));
  if (entries.length === 0) {
    section.append(element("p", "area-note", "nenhuma recuperação devida."));
  } else {
    const list = element("ul", "target-list");
    for (const entry of entries) list.append(dueEntry(entry, onCommand));
    section.append(list);
  }
  return section;
}

function concursoGroups(entries) {
  const groups = new Map();
  for (const entry of entries) {
    if (entry.concurso === null || entry.concurso === undefined) continue;
    const key = entry.concurso.profileId;
    const group = groups.get(key) ?? { name: entry.concurso.name ?? key, entries: [] };
    group.entries.push(entry);
    groups.set(key, group);
  }
  return [...groups.values()];
}

function renderDue(view, container, selected, includeConcursos, onCommand) {
  container.replaceChildren();
  const due = (view.due ?? []).filter((entry) => selected === null || entry.discipline === selected);
  const study = due.filter((entry) => entry.concurso === null || entry.concurso === undefined);
  container.append(dueSection("Estudo · para hoje", study, onCommand));

  if (includeConcursos) {
    const groups = concursoGroups(due);
    for (const group of groups) {
      container.append(dueSection(`Concursos · ${group.name}`, group.entries, onCommand));
    }
    if (groups.length === 0) {
      container.append(dueSection("Concursos · para hoje", [], onCommand));
    }
  }
}

export function renderReviews(view, body, onCommand) {
  const disciplines =
    Array.isArray(view.disciplines) && view.disciplines.length > 0
      ? view.disciplines
      : [...new Set((view.due ?? []).map((entry) => entry.discipline).filter((name) => typeof name === "string"))];
  const wanted = selectedDiscipline(currentHash());
  let selected = wanted !== null && disciplines.includes(wanted) ? wanted : null;
  let includeConcursos = hashParam(currentHash(), "concursos") === "1";

  body.append(
    disciplineFilter(document, disciplines, selected, (choice) => {
      selected = choice;
      setHash(withParam(currentHash(), "d", choice));
      renderDue(view, dueContainer, selected, includeConcursos, onCommand);
    }),
  );

  const toggle = ui.switchControl(document, {
    label: "Incluir revisões de concursos",
    checked: includeConcursos,
    onChange: (checked) => {
      includeConcursos = checked === true;
      setHash(withParam(currentHash(), "concursos", includeConcursos ? "1" : null));
      renderDue(view, dueContainer, selected, includeConcursos, onCommand);
    },
  });
  body.append(toggle);

  const dueContainer = element("div", "reviews-due");
  body.append(dueContainer);
  renderDue(view, dueContainer, selected, includeConcursos, onCommand);

  const routine = view.routine;
  const routineSection = element("section", "area-group");
  routineSection.append(element("h3", undefined, "Rotina"));
  if (routine === null || routine === undefined) {
    routineSection.append(element("p", "area-note", "nenhuma rotina definida."));
  } else {
    const next = routine.next;
    routineSection.append(
      element(
        "p",
        "area-note",
        next
          ? `próximo bloco: ${next.date} · ${next.slot.start}-${next.slot.end} (${routine.timeZone})`
          : `sem bloco nas próximas duas semanas (${routine.timeZone}).`,
      ),
    );
  }
  body.append(routineSection);

  // S-201 — "Lembretes": the .ics download, the auto switch, the `/remind status`
  // line and the two phone sentences. The section is last so the concursos
  // switch above stays the first `role="switch"` on the page.
  const reminderSection = element("section", "area-group");
  reminderSection.append(element("h3", undefined, "Lembretes"));
  const reminderBody = element("div", "config-reminders");
  reminderSection.append(reminderBody);
  body.append(reminderSection);
  configArea.renderRemindersSection(view.reminders ?? null, reminderBody, document, { onCommand });
}
