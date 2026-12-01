/**
 * S-147 — the Início area: greeting, today's plan, "Hoje é diferente", the
 * active concurso, where the learner stopped and the week strip.
 *
 * Every action is an existing command sent through `/api/input`; the page never
 * writes state itself. `renderInicio` is the pure renderer the tests drive;
 * `render` is the router hook and loads the read-only `inicio` view in a live
 * browser session. Outside one it keeps the S-142 placeholder.
 */
export const AREA_ID = "inicio";
export const PLACEHOLDER_SPEC = "S-147";

function element(documentRef, tag, className, text) {
  const node = documentRef.createElement(tag);
  if (className) node.className = className;
  if (text !== undefined) node.textContent = text;
  return node;
}

function button(documentRef, label, command, onCommand) {
  const node = element(documentRef, "button", "area-action", label);
  node.type = "button";
  node.addEventListener("click", () => onCommand(command));
  return node;
}

function formatMinutes(minutes) {
  if (typeof minutes !== "number" || !Number.isFinite(minutes) || minutes <= 0) return "—";
  const hours = Math.floor(minutes / 60);
  const rest = minutes % 60;
  if (hours === 0) return `${rest} min`;
  if (rest === 0) return `${hours} h`;
  return `${hours} h ${rest} min`;
}

function percent(value) {
  const bounded = typeof value === "number" && Number.isFinite(value) ? Math.max(0, Math.min(1, value)) : 0;
  return `${Math.round(bounded * 100)}%`;
}

function tokenOf(view) {
  try {
    return new URL(view.location.href).searchParams.get("t") ?? "";
  } catch {
    return "";
  }
}

function renderPlaceholder(body, documentRef) {
  body.replaceChildren();
  const section = element(documentRef, "section", "area-placeholder");
  section.append(
    element(documentRef, "h3", undefined, "em breve"),
    element(documentRef, "p", "area-note", `Esta área ainda não tem tela; a spec ${PLACEHOLDER_SPEC} a preenche.`),
  );
  body.append(section);
  return body;
}

/**
 * The router hook. With a live browser session it reads `/api/view/inicio` and
 * paints the screen; without one (no `document.defaultView`) it keeps the
 * placeholder so the shell tests and a bare module import still render.
 */
export function render(body, documentRef = globalThis.document) {
  const doc = documentRef ?? globalThis.document;
  const view = doc?.defaultView ?? null;
  const token = view === null ? "" : tokenOf(view);
  if (view === null || typeof view.fetch !== "function" || token === "") {
    return renderPlaceholder(body, doc);
  }

  body.replaceChildren();
  body.append(element(doc, "p", "area-note", "carregando…"));
  void loadView(doc, token)
    .then((payload) => {
      renderInicio(payload, body, (command) => void sendCommand(doc, token, command), doc);
    })
    .catch((error) => {
      body.replaceChildren(element(doc, "p", "toast error", `falha ao carregar a área: ${String(error)}`));
    });
  return body;
}

async function loadView(documentRef, token) {
  const response = await documentRef.defaultView.fetch("/api/view/inicio", {
    headers: { "X-Learning-OS-Token": token },
  });
  if (!response.ok) throw new Error(`vista ${response.status}`);
  return response.json();
}

async function sendCommand(documentRef, token, command) {
  await documentRef.defaultView.fetch("/api/input", {
    method: "POST",
    headers: { "Content-Type": "application/json", "X-Learning-OS-Token": token },
    body: JSON.stringify({ text: command }),
  });
}

/** Draws the `inicio` payload with `textContent` only. */
export function renderInicio(view, body, onCommand, documentRef = globalThis.document) {
  const doc = documentRef ?? globalThis.document;
  body.replaceChildren();

  const header = element(doc, "header", "inicio-header");
  header.append(
    element(doc, "h3", undefined, view.greeting ?? "Olá"),
    element(
      doc,
      "p",
      "area-note",
      `${view.dateLabel ?? view.date ?? ""} · rotina: ${view.routine?.label ?? "sem rotina"}`,
    ),
  );
  body.append(header);

  const today = element(doc, "section", "inicio-today");
  today.append(
    element(
      doc,
      "h3",
      undefined,
      view.plan?.length > 0 ? `Hoje · ${formatMinutes(view.plannedMinutes)} planejados` : "Hoje · nada planejado",
    ),
  );
  today.append(differentPanel(view, doc, onCommand));

  if (view.plan?.length > 0) {
    const list = element(doc, "ol", "inicio-plan");
    for (const block of view.plan) {
      const item = element(doc, "li", `inicio-block ${block.kind}`);
      item.append(
        element(doc, "span", "inicio-block-label", block.label),
        element(doc, "span", "inicio-block-minutes", `${block.minutes} min`),
        button(doc, "Abrir", block.command, onCommand),
      );
      list.append(item);
    }
    today.append(list);
    const first = view.plan.find((block) => block.kind === "review") ?? view.plan[0];
    today.append(button(doc, "Começar pela revisão", first.command, onCommand));
  }
  body.append(today);

  const concurso = concursoSection(view.concurso, doc, onCommand);
  if (concurso !== null) body.append(concurso);

  const resume = resumeSection(view.resume, doc, onCommand);
  if (resume !== null) body.append(resume);

  body.append(weekSection(view.week, doc));

  for (const action of view.actions ?? []) {
    if (action !== null && typeof action === "object" && typeof action.command === "string") {
      body.append(button(doc, action.label, action.command, onCommand));
    }
  }
  return body;
}

/** "Hoje é diferente": only today's time changes, never the routine. */
function differentPanel(view, doc, onCommand) {
  const panel = element(doc, "section", "inicio-different");
  panel.append(element(doc, "strong", undefined, "Hoje é diferente"));
  panel.append(element(doc, "p", "area-note", "Quanto tempo você tem hoje?"));

  const group = element(doc, "div", "inicio-times");
  group.setAttribute("role", "group");
  group.setAttribute("aria-label", "Tempo de hoje");
  for (const choice of [
    { label: "30 min", minutes: 30 },
    { label: "1 h", minutes: 60 },
    { label: "2 h", minutes: 120 },
  ]) {
    group.append(button(doc, choice.label, `/hoje ${choice.minutes}min`, onCommand));
  }
  if (typeof view.minutesAvailable === "number" && view.minutesAvailable > 0) {
    group.append(
      button(doc, `${formatMinutes(view.minutesAvailable)} (rotina)`, `/hoje ${view.minutesAvailable}min`, onCommand),
    );
  }

  const custom = element(doc, "input", "inicio-custom");
  custom.type = "number";
  custom.setAttribute("min", "1");
  custom.setAttribute("max", "1440");
  custom.setAttribute("aria-label", "minutos de hoje");
  const customButton = element(doc, "button", "area-action", "personalizado");
  customButton.type = "button";
  customButton.addEventListener("click", () => {
    const minutes = Number.parseInt(String(custom.value ?? ""), 10);
    if (Number.isInteger(minutes) && minutes > 0) onCommand(`/hoje ${minutes}min`);
  });
  group.append(custom, customButton, button(doc, "Hoje não vou estudar", "/hoje off", onCommand));

  panel.append(group);
  panel.append(element(doc, "p", "area-note", "Vale só para hoje. Amanhã volta a rotina. Pelo chat: /hoje 30min"));
  return panel;
}

function concursoSection(concurso, doc, onCommand) {
  if (concurso === null || concurso === undefined) return null;
  const section = element(doc, "section", "inicio-concurso");
  section.append(element(doc, "h3", undefined, "Concurso"));
  section.append(element(doc, "p", "inicio-concurso-title", concurso.title));

  const track = element(doc, "div", "inicio-progress");
  track.setAttribute("role", "img");
  track.setAttribute("aria-label", `${percent(concurso.percent)} do edital estudado`);
  const fill = element(doc, "span", "inicio-progress-fill");
  fill.setAttribute("style", `width: ${percent(concurso.percent)}`);
  track.append(fill);
  section.append(track);

  section.append(
    element(
      doc,
      "p",
      "area-note",
      `${concurso.studied} de ${concurso.total} objetos · mais fraco: ${concurso.weakest.label} ` +
        `(${percent(concurso.weakest.percent)})`,
    ),
  );
  for (const action of concurso.actions ?? []) {
    if (action !== null && typeof action === "object" && typeof action.command === "string") {
      section.append(button(doc, action.label, action.command, onCommand));
    }
  }
  return section;
}

function resumeSection(resume, doc, onCommand) {
  if (resume === null || resume === undefined) return null;
  const section = element(doc, "section", "inicio-resume");
  section.append(element(doc, "h3", undefined, "Continuar de onde parou"));
  section.append(element(doc, "p", "inicio-resume-title", resume.label));
  if (Array.isArray(resume.missing) && resume.missing.length > 0) {
    section.append(element(doc, "p", "area-note", `falta: ${resume.missing.join(" e ")}`));
  }
  section.append(button(doc, "Continuar", resume.command, onCommand));
  return section;
}

function weekSection(week, doc) {
  const section = element(doc, "section", "inicio-week");
  section.append(element(doc, "h3", undefined, "Esta semana"));

  const grid = element(doc, "div", "inicio-week-grid");
  for (const day of week ?? []) {
    const cell = element(doc, "span", day.exception ? "inicio-day exception" : "inicio-day");
    cell.append(element(doc, "span", "inicio-day-name", day.label));
    cell.append(element(doc, "strong", "inicio-day-minutes", formatMinutes(day.minutes)));
    grid.append(cell);
  }
  section.append(grid);

  for (const day of week ?? []) {
    if (day.note) section.append(element(doc, "p", "area-note", `${day.label}: ${day.note}`));
  }
  return section;
}
