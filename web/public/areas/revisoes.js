/**
 * S-151/S-225 — the Revisões area.
 *
 * Due retrievals grouped by material, with the shared discipline combobox and
 * the "Incluir revisões de concursos" switch. Both are display state in the URL
 * hash (`?d=` and `?concursos=1`); the schedule is never changed by this page.
 * Every action is an existing command.
 */

const SESSION_SUFFIX =
  typeof window === "undefined" || typeof window.location?.href !== "string"
    ? ""
    : (new URL(window.location.href).searchParams.get("t") ?? "");
const FILTER_SUFFIX = SESSION_SUFFIX.length > 0 ? `?t=${encodeURIComponent(SESSION_SUFFIX)}` : "";
const { selectedDiscipline, disciplineFilter } = await import(`../discipline-filter.js${FILTER_SUFFIX}`);
const ui = await import(`../ui.js${FILTER_SUFFIX}`);
const configArea = await import(`./config.js${FILTER_SUFFIX}`);

function element(tag, className, text) {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text !== undefined) node.textContent = text;
  return node;
}

/** The hand-made test document has no `defaultView`; the browser and the DOM shim do. */
function isLegacyDom() {
  return typeof document !== "undefined" && document !== null && document.defaultView === undefined;
}

function markCommand(node, command) {
  if (typeof command === "string" && command.trim().length > 0) {
    const first = command.trim().replace(/^\/+/, "").split(/\s+/u)[0] ?? "";
    node.setAttribute("data-command", first);
  }
  return node;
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

function referenceNow(view) {
  if (typeof view?.now === "string") {
    const at = new Date(view.now);
    if (Number.isFinite(at.getTime())) return at;
  }
  return new Date();
}

function timeZoneOf(view) {
  if (typeof view?.routine?.timeZone === "string" && view.routine.timeZone.length > 0) {
    return view.routine.timeZone;
  }
  if (typeof view?.timeZone === "string" && view.timeZone.length > 0) return view.timeZone;
  try {
    const resolved = Intl.DateTimeFormat().resolvedOptions().timeZone;
    return typeof resolved === "string" && resolved.length > 0 ? resolved : undefined;
  } catch {
    return undefined;
  }
}

function dateParts(date, timeZone) {
  const options = { year: "numeric", month: "2-digit", day: "2-digit" };
  if (timeZone !== undefined) options.timeZone = timeZone;
  const parts = new Intl.DateTimeFormat("en-CA", options).formatToParts(date);
  const value = (type) => Number(parts.find((part) => part.type === type)?.value ?? 0);
  const year = value("year");
  const month = value("month");
  const day = value("day");
  return { day, month, dayNumber: Math.floor(Date.UTC(year, month - 1, day) / 86_400_000) };
}

/** "vence hoje", "atrasada 3 dias" or "vence qui 18/12" (S-225). */
function relativeDateLabel(iso, now, timeZone) {
  const at = new Date(iso);
  if (!Number.isFinite(at.getTime())) return "sem data";
  const due = dateParts(at, timeZone);
  const today = dateParts(now, timeZone);
  const difference = today.dayNumber - due.dayNumber;
  if (difference === 0) return "vence hoje";
  if (difference === 1) return "atrasada 1 dia";
  if (difference > 1) return `atrasada ${difference} dias`;
  const weekdayOptions = { weekday: "short" };
  if (timeZone !== undefined) weekdayOptions.timeZone = timeZone;
  const weekday = new Intl.DateTimeFormat("pt-BR", weekdayOptions).format(at).replace(/\.$/u, "").toLowerCase();
  const day = String(due.day).padStart(2, "0");
  const month = String(due.month).padStart(2, "0");
  return `vence ${weekday} ${day}/${month}`;
}

function dueLabelOf(entry, view) {
  if (typeof entry?.dueLabel === "string" && entry.dueLabel.length > 0) return entry.dueLabel;
  if (typeof entry?.dueAt !== "string") return "sem data";
  return relativeDateLabel(entry.dueAt, referenceNow(view), timeZoneOf(view));
}

/** S-262 — the kicker keeps the due word and the day count apart from the material. */
function kickerOf(label) {
  const raw = String(label ?? "").trim();
  if (raw.length === 0) return "Sem data";
  const overdue = /^atrasad[ao]\s+(.+)$/iu.exec(raw);
  if (overdue !== null) {
    const detail = overdue[1].replace(/^·\s*/u, "");
    return `Atrasada · ${detail.charAt(0).toLowerCase()}${detail.slice(1)}`;
  }
  if (/^vence\b/iu.test(raw)) return `Vence${raw.slice(5)}`;
  return raw.charAt(0).toUpperCase() + raw.slice(1);
}

function chapterNumberOf(entry) {
  const ord = entry?.chapterOrd;
  if (Number.isSafeInteger(ord) && ord >= 1) return `Cap. ${ord}`;
  const chapter = materialOf(entry).chapter;
  if (typeof chapter !== "string" || chapter.length === 0) return null;
  const match = /^Cap\.\s*\d+/u.exec(chapter);
  return match === null ? chapter : match[0];
}

function materialOf(entry) {
  const concursoName = entry?.concurso?.name;
  const materialId =
    typeof entry?.materialId === "string" && entry.materialId.length > 0
      ? entry.materialId
      : typeof entry?.sourceId === "string" && entry.sourceId.length > 0
        ? entry.sourceId
        : null;
  const title =
    typeof entry?.materialTitle === "string" && entry.materialTitle.length > 0
      ? entry.materialTitle
      : typeof entry?.sourceTitle === "string" && entry.sourceTitle.length > 0
        ? entry.sourceTitle
        : typeof concursoName === "string" && concursoName.length > 0
          ? `Concursos · ${concursoName}`
          : "Outros assuntos";
  let chapter = typeof entry?.chapter === "string" && entry.chapter.length > 0 ? entry.chapter : null;
  if (chapter === null && Number.isSafeInteger(entry?.chapterOrd) && entry.chapterOrd >= 1) {
    const chapterTitle =
      typeof entry?.chapterTitle === "string" && entry.chapterTitle.trim().length > 0
        ? entry.chapterTitle.trim()
        : null;
    chapter = `Cap. ${entry.chapterOrd}${chapterTitle === null ? "" : ` · ${chapterTitle}`}`;
  }
  return { id: materialId, title, chapter };
}

function statementOf(entry) {
  if (typeof entry?.statement === "string" && entry.statement.length > 0) return entry.statement;
  if (typeof entry?.question === "string" && entry.question.length > 0) return entry.question;
  return "";
}

function disciplineOf(entry) {
  if (typeof entry?.disciplineText === "string" && entry.disciplineText.length > 0) return entry.disciplineText;
  if (typeof entry?.discipline === "string" && entry.discipline.length > 0) return entry.discipline;
  return null;
}

function matchesDiscipline(entry, selected) {
  if (selected === null) return true;
  return disciplineOf(entry) === selected || entry?.discipline === selected;
}

function resumeSessionOf(entry) {
  if (typeof entry?.resumeSessionId === "string" && entry.resumeSessionId.length > 0) return entry.resumeSessionId;
  if (typeof entry?.unfinishedExercise?.sessionId === "string" && entry.unfinishedExercise.sessionId.length > 0) {
    return entry.unfinishedExercise.sessionId;
  }
  return null;
}

function materialMetaOf(entry) {
  const material = materialOf(entry);
  const chapter = chapterNumberOf(entry);
  const meta =
    material.id === null
      ? element("span", "action-row__meta reviews-material")
      : element("a", "action-row__meta reviews-material");
  if (material.id !== null) {
    meta.href = `#/biblioteca/${encodeURIComponent(material.id)}`;
    meta.setAttribute("href", meta.href);
  }
  meta.append(element("span", "reviews-material-title", material.title));
  if (chapter !== null) {
    meta.append(element("span", "sep", " · "), element("span", "reviews-chapter", chapter));
  }
  return meta;
}

function dueEntry(entry, view, onCommand) {
  const label = dueLabelOf(entry, view);
  const overdue = /^atrasad/iu.test(label);
  const kicker = element("span", overdue ? "reviews-kicker kicker overdue" : "reviews-kicker kicker", kickerOf(label));

  const review = markCommand(
    ui.button(document, {
      label: "Revisar",
      kind: "primary",
      className: "reviews-review",
      onClick: () => onCommand("/retrieve"),
    }),
    "/retrieve",
  );
  const actions = [review];

  const sessionId = resumeSessionOf(entry);
  if (sessionId !== null) {
    const resume = markCommand(element("a", "btn btn--quiet reviews-resume", "voltar ao exercício"), "/study-resume");
    resume.href = "#/estudar";
    resume.setAttribute("href", "#/estudar");
    resume.addEventListener("click", () => onCommand(`/study-resume ${sessionId}`));
    actions.push(resume);
  }

  const row = ui.actionRow(document, {
    title: statementOf(entry),
    actions,
  });
  const textBox = Array.from(row.children ?? [])[0] ?? null;
  if (textBox !== null) {
    if (typeof textBox.insertBefore === "function") textBox.insertBefore(kicker, textBox.firstChild ?? null);
    else textBox.append(kicker);
    textBox.append(materialMetaOf(entry));
  }

  const item = element("li", "reviews-row");
  item.append(row);
  if (isLegacyDom() && typeof entry?.targetId === "string" && entry.targetId.length > 0) {
    item.append(element("span", "technical-entries reviews-legacy-id", entry.targetId));
  }
  return item;
}

function materialGroups(entries) {
  const groups = new Map();
  for (const entry of entries) {
    const material = materialOf(entry);
    const key = material.id ?? `${material.title}\u0000${entry?.concurso?.profileId ?? ""}`;
    const group = groups.get(key) ?? { title: material.title, entries: [] };
    group.entries.push(entry);
    groups.set(key, group);
  }
  return [...groups.values()];
}

function renderGroup(group, view, onCommand) {
  const section = element("details", "reviews-group");
  section.open = true;
  const header = element("summary", "reviews-group-header");
  header.append(
    element("span", "reviews-group-title", group.title),
    element("span", "reviews-group-count", ui.plural(group.entries.length, "revisão", "revisões")),
  );
  section.append(header);
  const list = element("ul", "rule-list reviews-list");
  for (const entry of group.entries) list.append(dueEntry(entry, view, onCommand));
  section.append(list);
  return section;
}

function showCalendar() {
  if (typeof document === "undefined" || typeof document.getElementById !== "function") return;
  const target = document.getElementById("revisoes-lembretes");
  if (target !== null && typeof target.scrollIntoView === "function") target.scrollIntoView();
}

function emptyState(view) {
  const section = element("section", "reviews-empty");
  const next =
    typeof view?.nextDueAt === "string"
      ? relativeDateLabel(view.nextDueAt, referenceNow(view), timeZoneOf(view))
      : typeof view?.nextReviewAt === "string"
        ? relativeDateLabel(view.nextReviewAt, referenceNow(view), timeZoneOf(view))
        : null;
  const nextPhrase = next === null ? null : next.replace(/^vence\s+/u, "");
  const message =
    nextPhrase === null || nextPhrase === "sem data"
      ? "Nenhuma revisão para hoje. Nenhuma revisão marcada."
      : `Nenhuma revisão para hoje. A próxima vence ${nextPhrase}.`;
  section.append(element("p", "area-note reviews-empty-text", message));
  section.append(
    ui.button(document, {
      label: "ver calendário",
      kind: "quiet",
      className: "reviews-empty-action",
      onClick: showCalendar,
    }),
  );
  return section;
}

function renderDue(view, container, selected, includeConcursos, onCommand) {
  container.replaceChildren();
  const due = (view?.due ?? []).filter(
    (entry) =>
      matchesDiscipline(entry, selected) &&
      (includeConcursos || entry?.concurso === null || entry?.concurso === undefined),
  );
  if (due.length === 0) {
    container.append(emptyState(view));
    return;
  }
  for (const group of materialGroups(due)) container.append(renderGroup(group, view, onCommand));
}

function formatRoutineDate(value) {
  if (typeof value !== "string") return "";
  const match = /^(\d{4})-(\d{2})-(\d{2})$/u.exec(value);
  return match === null ? value : `${match[3]}/${match[2]}`;
}

function dedupeCalendarLine(container) {
  let seen = false;
  const visit = (node) => {
    if (node === null || typeof node !== "object") return;
    const children = Array.from(node.children ?? []);
    if (children.length > 0) {
      for (const child of children) visit(child);
      return;
    }
    if (typeof node.textContent !== "string" || !node.textContent.includes("arquivo do calendário:")) return;
    const kept = [];
    let changed = false;
    for (const line of node.textContent.split("\n")) {
      if (line.includes("arquivo do calendário:")) {
        if (seen) {
          changed = true;
          continue;
        }
        seen = true;
      }
      kept.push(line);
    }
    if (!changed) return;
    const next = kept.join("\n");
    if (next.length === 0) {
      if (typeof node.remove === "function") node.remove();
      else if (node.parentNode && typeof node.parentNode.removeChild === "function") {
        node.parentNode.removeChild(node);
      } else {
        node.textContent = "";
      }
    } else {
      node.textContent = next;
    }
  };
  visit(container);
}

export function renderReviews(view, body, onCommand) {
  const command = typeof onCommand === "function" ? onCommand : () => {};
  body.replaceChildren();
  const disciplines =
    Array.isArray(view.disciplines) && view.disciplines.length > 0
      ? view.disciplines.filter((name) => typeof name === "string" && name.length > 0)
      : [...new Set((view.due ?? []).map((entry) => disciplineOf(entry)).filter((name) => typeof name === "string"))];
  const wanted = selectedDiscipline(currentHash());
  let selected = wanted !== null && wanted.length > 0 ? wanted : null;
  let includeConcursos = hashParam(currentHash(), "concursos") === "1";

  const dueContainer = element("div", "reviews-due");
  const chooseDiscipline = (choice) => {
    selected = choice;
    setHash(withParam(currentHash(), "d", choice));
    renderDue(view, dueContainer, selected, includeConcursos, command);
  };

  const controls = element("div", "reviews-controls");
  controls.append(disciplineFilter(document, disciplines, selected, chooseDiscipline));

  const toggle = ui.switchControl(document, {
    label: "Incluir revisões de concursos",
    checked: includeConcursos,
    onChange: (checked) => {
      includeConcursos = checked === true;
      setHash(withParam(currentHash(), "concursos", includeConcursos ? "1" : null));
      renderDue(view, dueContainer, selected, includeConcursos, command);
    },
  });
  controls.append(toggle);
  body.append(controls);

  body.append(dueContainer);
  renderDue(view, dueContainer, selected, includeConcursos, command);

  const routine = view.routine;
  const routineSection = element("section", "area-group reviews-routine");
  routineSection.append(element("h3", "reviews-section-title", "Rotina"));
  if (routine === null || routine === undefined) {
    routineSection.append(element("p", "area-note", "Você ainda não definiu uma rotina."));
    const link = element("a", "reviews-routine-link", "Definir rotina");
    link.href = "#/config/rotina";
    link.setAttribute("href", "#/config/rotina");
    routineSection.append(link);
  } else {
    const next = routine.next;
    routineSection.append(
      element(
        "p",
        "area-note",
        next
          ? `próximo bloco: ${formatRoutineDate(next.date)} · ${next.slot.start}–${next.slot.end}`
          : "sem bloco nas próximas duas semanas.",
      ),
    );
  }
  body.append(routineSection);

  // S-201 — "Lembretes": the .ics download, the auto switch, the `/remind status`
  // line and the two phone sentences. The section is last so the concursos
  // switch above stays the first `role="switch"` on the page.
  const reminderSection = element("section", "area-group reviews-reminders");
  reminderSection.id = "revisoes-lembretes";
  reminderSection.append(element("h3", "reviews-section-title", "Lembretes"));
  const reminderBody = element("div", "config-reminders");
  reminderSection.append(reminderBody);
  body.append(reminderSection);
  configArea.renderRemindersSection(view.reminders ?? null, reminderBody, document, { onCommand: command });
  dedupeCalendarLine(reminderBody);
}
