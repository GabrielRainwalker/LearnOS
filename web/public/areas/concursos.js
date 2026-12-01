/**
 * S-142 — the Concursos area: "Provas e concursos" and the exam card.
 *
 * The four sub-tabs, the `/exam` form and the simulation card/report. Every
 * button only sends an existing command; the server remains the only reader.
 */

/**
 * S-133 — the four sub-tabs of "Provas e concursos". Each id is also the
 * `/api/view/provas.<id>` suffix; `banco` and `simulado` open one row.
 */
export const PROVAS_TABS = [
  { id: "perfis", label: "Perfis", view: "provas.perfis" },
  { id: "bancos", label: "Bancos", view: "provas.bancos" },
  { id: "simulados", label: "Simulados", view: "provas.simulados" },
  { id: "desempenho", label: "Desempenho", view: "provas.desempenho" },
];

function domElement(documentRef, tag, className, text) {
  const node = documentRef.createElement(tag);

  if (className) node.className = className;

  if (text !== undefined) node.textContent = text;

  return node;
}

function appendActions(container, actions, onCommand, documentRef) {
  const doc = documentRef ?? container.ownerDocument ?? globalThis.document;
  for (const action of actions ?? []) {
    if (action !== null && typeof action === "object" && typeof action.command === "string") {
      const button = domElement(doc, "button", "area-action", action.label);
      button.type = "button";
      button.addEventListener("click", () => onCommand(action.command));
      container.append(button);
    }
  }
}
/**
 * S-133 — builds the `/exam` text from the form. It only assembles the command:
 * the server sends it through `POST /api/input`, exactly as if typed.
 */
export function examCommand(choice = {}) {
  const parts = ["/exam"];
  const id = typeof choice.id === "string" ? choice.id.trim() : "";
  if (choice.source === "profile") {
    if (id.length > 0) parts.push("--profile", id);
  } else if (id.length > 0) {
    parts.push(id);
  }

  const n = choice.n === undefined || choice.n === null ? "" : String(choice.n).trim();
  if (/^\d+$/.test(n) && Number(n) > 0) parts.push("--n", n);
  const minutes = choice.minutes === undefined || choice.minutes === null ? "" : String(choice.minutes).trim();
  if (/^\d+$/.test(minutes) && Number(minutes) > 0) parts.push("--min", minutes);
  if (choice.kind === "objetiva" || choice.kind === "discursiva") parts.push("--kind", choice.kind);

  const raw = Array.isArray(choice.skills) ? choice.skills : String(choice.skills ?? "").split(",");
  const skills = raw.map((skill) => String(skill).trim()).filter((skill) => skill.length > 0);
  if (skills.length > 0) parts.push("--skills", skills.join(","));
  return parts.join(" ");
}

function commandButton(documentRef, label, command, onCommand, className = "area-action") {
  const button = domElement(documentRef, "button", className, label);
  button.type = "button";
  button.addEventListener("click", () => {
    if (typeof onCommand === "function") onCommand(command);
  });
  return button;
}

/** The "iniciar simulado" form: bank or profile, N, minutes, kind and skills. */
export function renderExamForm(container, documentRef, onCommand, preset = {}) {
  const form = domElement(documentRef, "div", "exam-form");
  const source = domElement(documentRef, "select", "exam-source");
  for (const [value, label] of [
    ["bank", "banco"],
    ["profile", "perfil"],
  ]) {
    const option = domElement(documentRef, "option", undefined, label);
    option.value = value;
    source.append(option);
  }
  source.value = preset.source === "profile" ? "profile" : "bank";

  const id = domElement(documentRef, "input", "exam-id");
  id.type = "text";
  id.placeholder = "id do banco ou perfil";
  id.value = typeof preset.id === "string" ? preset.id : "";
  id.autocomplete = "off";

  const n = domElement(documentRef, "input", "exam-n");
  n.type = "number";
  n.min = "1";
  n.placeholder = "N";
  if (preset.n !== undefined) n.value = String(preset.n);

  const minutes = domElement(documentRef, "input", "exam-minutes");
  minutes.type = "number";
  minutes.min = "1";
  minutes.placeholder = "minutos";
  if (preset.minutes !== undefined) minutes.value = String(preset.minutes);

  const kind = domElement(documentRef, "select", "exam-kind");
  for (const [value, label] of [
    ["todas", "todas"],
    ["objetiva", "objetiva"],
    ["discursiva", "discursiva"],
  ]) {
    const option = domElement(documentRef, "option", undefined, label);
    option.value = value;
    kind.append(option);
  }
  kind.value = "todas";

  const skills = domElement(documentRef, "input", "exam-skills");
  skills.type = "text";
  skills.placeholder = "habilidades (separadas por vírgula)";
  skills.autocomplete = "off";

  const start = domElement(documentRef, "button", "area-action exam-start", "iniciar simulado");
  start.type = "button";
  start.addEventListener("click", () => {
    if (typeof onCommand !== "function") return;
    onCommand(
      examCommand({
        source: source.value,
        id: id.value,
        n: n.value,
        minutes: minutes.value,
        kind: kind.value,
        skills: skills.value,
      }),
    );
  });

  form.append(source, id, n, minutes, kind, skills, start);
  container.append(form);
  return { element: form, source, id, n, minutes, kind, skills, start };
}

/** S-134 — the ENADE line limit on a discursive answer. */
const EXAM_LINE_LIMIT = 15;

/** Milliseconds until `deadlineAt`, or zero when absent/invalid/passed. */
export function examRemainingMs(deadlineAt, now = Date.now()) {
  if (typeof deadlineAt !== "string" || deadlineAt.length === 0) return 0;
  const deadline = Date.parse(deadlineAt);
  if (!Number.isFinite(deadline)) return 0;
  return Math.max(0, deadline - now);
}

/** `mm:ss`; invalid or negative values become `00:00`. */
export function examClockText(milliseconds) {
  const totalSeconds = Math.max(0, Math.floor((Number.isFinite(milliseconds) ? milliseconds : 0) / 1000));
  const minutes = Math.floor(totalSeconds / 60);
  const seconds = totalSeconds % 60;
  return `${String(minutes).padStart(2, "0")}:${String(seconds).padStart(2, "0")}`;
}

/** Header of the card: `questão i/n · mm:ss restantes`, or the timeout notice. */
export function examHeaderText(view, now = Date.now()) {
  const remaining = examRemainingMs(view?.deadlineAt, now);
  const clock = examClockText(remaining);
  if (remaining <= 0) return `questão ${view.index}/${view.total} · tempo esgotado`;
  return `questão ${view.index}/${view.total} · ${clock} restantes`;
}

/** Updates only the clock line, so typing in the answer area is never lost. */
export function updateExamHeader(record, view, now = Date.now()) {
  if (record !== null && typeof record === "object" && record.header !== null && record.header !== undefined) {
    record.header.textContent = examHeaderText(view, now);
  }
}

/** Line counter for the discursive answer; above 15 lines follows the ENADE warning. */
export function examLineCount(text) {
  const value = typeof text === "string" ? text : "";
  return value.length === 0 ? 0 : value.split("\n").length;
}

function askConfirmation(handlers, text) {
  if (typeof handlers?.confirm === "function") return handlers.confirm(text) === true;
  const confirmFn = typeof globalThis === "object" ? globalThis.confirm : undefined;
  return typeof confirmFn === "function" ? confirmFn(text) === true : false;
}

/**
 * S-134 — the question card shown in the conversation area while a simulation
 * runs. Every answer goes through the same `POST /api/input` as typing:
 * an option button sends its letter, the discursive button sends the text and
 * "Entregar simulado" sends `/exam submit` after a confirmation.
 */
export function renderExamCard(container, view, documentRef, handlers = {}) {
  container.replaceChildren();
  const card = domElement(documentRef, "section", "exam-card");
  const header = domElement(documentRef, "div", "exam-card-header", examHeaderText(view));
  card.append(header);

  if (typeof view?.statement === "string" && view.statement.length > 0) {
    card.append(domElement(documentRef, "p", "question-statement", view.statement));
  }

  const figures = Array.isArray(view?.figureIds) ? view.figureIds : [];
  for (const assetId of figures) {
    const image = domElement(documentRef, "img", "question-figure");
    image.src =
      typeof handlers.figureUrl === "function"
        ? handlers.figureUrl(assetId)
        : `/api/figure/${encodeURIComponent(assetId)}`;
    image.alt = `figura ${assetId}`;
    card.append(image);
  }

  const options = Array.isArray(view?.options) ? view.options : [];
  if (view?.kind === "multiple_choice" && options.length > 0) {
    const list = domElement(documentRef, "div", "exam-options");
    options.forEach((option, index) => {
      const letter = String.fromCharCode(65 + index);
      const button = domElement(documentRef, "button", "area-action exam-option", `${letter}) ${option}`);
      button.type = "button";
      button.addEventListener("click", () => {
        if (typeof handlers.onInput === "function") handlers.onInput(letter);
      });
      list.append(button);
    });
    card.append(list);
  } else if (view?.statement !== null && view?.statement !== undefined) {
    const answer = domElement(documentRef, "textarea", "exam-answer");
    answer.rows = 8;
    answer.placeholder = "resposta discursiva";
    const counter = domElement(documentRef, "div", "exam-line-counter");
    const update = () => {
      const lines = examLineCount(answer.value);
      counter.textContent =
        lines > EXAM_LINE_LIMIT
          ? `${lines} linhas · acima de ${EXAM_LINE_LIMIT} linhas (limite ENADE)`
          : `${lines} linha(s)`;
      counter.className = lines > EXAM_LINE_LIMIT ? "exam-line-counter warning" : "exam-line-counter";
    };
    answer.addEventListener("input", update);
    update();
    const send = domElement(documentRef, "button", "area-action exam-answer-submit", "registrar resposta");
    send.type = "button";
    send.addEventListener("click", () => {
      if (answer.value.trim().length === 0) return;
      if (typeof handlers.onInput === "function") handlers.onInput(answer.value);
    });
    card.append(answer, counter, send);
  }

  const footer = domElement(documentRef, "div", "exam-card-footer");
  const submit = domElement(documentRef, "button", "area-action exam-submit", "Entregar simulado");
  submit.type = "button";
  submit.addEventListener("click", () => {
    if (!askConfirmation(handlers, "Entregar o simulado agora?")) return;
    if (typeof handlers.onInput === "function") handlers.onInput("/exam submit");
  });
  footer.append(submit);
  card.append(footer);

  container.append(card);
  return { element: card, header, submit };
}

/** The natural review prompt the "Explicar a questão X" buttons send. */
export function reviewPrompt(index) {
  return `Explique a questão ${index} do simulado.`;
}

/**
 * S-134 — after submission the same card area shows the stored report, a link
 * to Provas › Simulados and one review button per question.
 */
export function renderExamReport(container, report, documentRef, handlers = {}) {
  container.replaceChildren();
  const card = domElement(documentRef, "section", "exam-card exam-report");
  card.append(domElement(documentRef, "h3", undefined, `Relatório · ${report.examId}`));
  const text = domElement(documentRef, "pre", "report-text");
  text.textContent = typeof report.reportText === "string" ? report.reportText : "";
  card.append(text);

  const actions = domElement(documentRef, "div", "exam-report-actions");
  const items = Array.isArray(report.items) ? report.items : [];
  items.forEach((_item, index) => {
    const button = domElement(documentRef, "button", "area-action exam-explain", `Explicar a questão ${index + 1}`);
    button.type = "button";
    button.addEventListener("click", () => {
      if (typeof handlers.onInput === "function") handlers.onInput(reviewPrompt(index + 1));
    });
    actions.append(button);
  });

  const open = domElement(documentRef, "button", "area-action exam-report-link", "Provas › Simulados");
  open.type = "button";
  open.addEventListener("click", () => {
    if (typeof handlers.open === "function") handlers.open("provas.simulados");
  });
  actions.append(open);
  card.append(actions);

  container.append(card);
  return { element: card };
}

function percentBar(documentRef, label, value, detail) {
  const row = domElement(documentRef, "div", "performance-row");
  row.append(domElement(documentRef, "span", "performance-label", label));
  const bar = domElement(documentRef, "div", "performance-bar");
  const bounded = Number.isFinite(value) ? Math.max(0, Math.min(1, value)) : 0;
  const fill = domElement(documentRef, "span", "performance-fill");
  fill.style.width = `${Math.round(bounded * 100)}%`;
  bar.append(fill);
  row.append(bar, domElement(documentRef, "span", "performance-value", detail));
  return row;
}

function renderProvasPerfis(view, body, documentRef, handlers) {
  for (const profile of view.profiles ?? []) {
    const card = domElement(documentRef, "article", "profile-card");
    card.append(
      domElement(documentRef, "h3", undefined, `${profile.title} · ${profile.profileId}`),
      domElement(
        documentRef,
        "p",
        "area-note",
        `${profile.board} · ${profile.year} · ${profile.durationMinutes} min · ${profile.optionsPerQuestion} alternativas`,
      ),
    );
    const sectionList = domElement(documentRef, "ul", "area-list");
    for (const section of profile.sections ?? []) {
      sectionList.append(
        domElement(
          documentRef,
          "li",
          undefined,
          `${section.label} · ${section.kind} · ${section.count} questão(ões)` +
            (Array.isArray(section.skills) && section.skills.length > 0 ? ` · ${section.skills.join(", ")}` : ""),
        ),
      );
    }
    card.append(sectionList);
    if (Array.isArray(profile.knowledge) && profile.knowledge.length > 0) {
      card.append(
        domElement(
          documentRef,
          "p",
          "area-note",
          `objetos de conhecimento: ${profile.knowledge.map((entry) => entry.label ?? entry.skill).join(" · ")}`,
        ),
      );
    }
    if (typeof profile.scoringNotes === "string" && profile.scoringNotes.length > 0) {
      card.append(domElement(documentRef, "p", "area-note", profile.scoringNotes));
    }
    const banks = domElement(documentRef, "div", "profile-banks");
    banks.append(domElement(documentRef, "span", "area-note", "bancos ligados:"));
    for (const bank of profile.banks ?? []) {
      banks.append(
        commandButton(
          documentRef,
          `${bank.bankId} (${bank.questionCount})`,
          `/bank show ${bank.bankId}`,
          handlers.onCommand,
        ),
      );
    }
    if ((profile.banks ?? []).length === 0) banks.append(domElement(documentRef, "span", "area-note", "nenhum."));
    card.append(banks);
    const buttons = domElement(documentRef, "span", "target-actions");
    appendActions(buttons, profile.actions ?? [], handlers.onCommand, documentRef);
    card.append(buttons);
    renderExamForm(card, documentRef, handlers.onCommand, { source: "profile", id: profile.profileId });
    body.append(card);
  }
}

function renderProvasBancos(view, body, documentRef, handlers) {
  for (const bank of view.banks ?? []) {
    const card = domElement(documentRef, "article", "bank-card");
    card.append(domElement(documentRef, "h3", undefined, `${bank.bankId} · ${bank.origin}`));
    const stats = bank.stats ?? {};
    const kinds = Object.entries(stats.byKind ?? {})
      .map(([kind, count]) => `${kind}: ${count}`)
      .join(" · ");
    const skills = Object.entries(stats.bySkill ?? {})
      .map(([skill, count]) => `${skill}: ${count}`)
      .join(" · ");
    card.append(
      domElement(
        documentRef,
        "p",
        "area-note",
        `${stats.total ?? bank.questionCount} questões · ${stats.withFigures ?? 0} com figura` +
          (kinds.length > 0 ? ` · ${kinds}` : "") +
          (skills.length > 0 ? ` · ${skills}` : ""),
      ),
    );
    const buttons = domElement(documentRef, "span", "target-actions");
    const open = domElement(documentRef, "button", "area-action", "abrir questões");
    open.type = "button";
    open.addEventListener("click", () => handlers.open?.("provas.banco", bank.bankId));
    buttons.append(open);
    appendActions(buttons, [{ label: "simulado", command: `/exam ${bank.bankId}` }], handlers.onCommand, documentRef);
    card.append(buttons);
    renderExamForm(card, documentRef, handlers.onCommand, { source: "bank", id: bank.bankId });
    body.append(card);
  }
}

function renderProvasBanco(view, body, documentRef, handlers) {
  if (view.blocked === true) {
    body.append(domElement(documentRef, "p", "area-note blocked", view.message ?? "simulado em andamento"));
    return;
  }
  if (view.bank === null || view.bank === undefined) {
    body.append(domElement(documentRef, "p", "area-note", "banco não encontrado."));
    return;
  }
  body.append(
    domElement(
      documentRef,
      "p",
      "area-note",
      `${view.bank.bankId} · ${view.bank.origin} · ${view.questions?.length ?? 0} questões`,
    ),
  );
  for (const question of view.questions ?? []) {
    const card = domElement(documentRef, "article", "question");
    card.append(domElement(documentRef, "h3", undefined, `${question.questionId} · ${question.kind}`));
    card.append(domElement(documentRef, "p", "question-statement", question.statement));
    if (Array.isArray(question.options) && question.options.length > 0) {
      const list = domElement(documentRef, "ol", "question-options");
      question.options.forEach((option, index) => {
        const letter = String.fromCharCode(65 + index);
        list.append(domElement(documentRef, "li", undefined, `${letter}) ${option}`));
      });
      card.append(list);
    }
    for (const figure of question.figures ?? []) {
      const image = domElement(documentRef, "img", "question-figure");
      image.src = typeof handlers.figureUrl === "function" ? handlers.figureUrl(figure.assetId) : "";
      image.alt = figure.caption ?? `figura ${figure.assetId}`;
      card.append(image);
      if (typeof figure.caption === "string" && figure.caption.length > 0) {
        card.append(domElement(documentRef, "p", "area-note", figure.caption));
      }
    }
    body.append(card);
  }
}

function renderProvasSimulados(view, body, documentRef, handlers) {
  const results = view.results ?? [];
  if (results.length === 0) {
    body.append(domElement(documentRef, "p", "area-note", "nenhum simulado registrado."));
    return;
  }
  for (const result of results) {
    const card = domElement(documentRef, "article", "simulado");
    card.append(
      domElement(
        documentRef,
        "h3",
        undefined,
        `${String(result.submittedAt ?? "").slice(0, 10)} · ${result.bankId} · ${result.correct}/${result.total}`,
      ),
    );
    card.append(
      domElement(
        documentRef,
        "p",
        "area-note",
        `${result.minutes} min · pendentes: ${result.pending} · ${result.examId}`,
      ),
    );
    const buttons = domElement(documentRef, "span", "target-actions");
    const open = domElement(documentRef, "button", "area-action", "abrir relatório");
    open.type = "button";
    open.addEventListener("click", () => handlers.open?.("provas.simulado", result.examId));
    buttons.append(open);
    appendActions(buttons, result.actions ?? [], handlers.onCommand, documentRef);
    card.append(buttons);
    body.append(card);
  }
}

function renderProvasSimulado(view, body, documentRef, handlers) {
  if (view.result === null || view.result === undefined) {
    body.append(domElement(documentRef, "p", "area-note", "relatório não encontrado."));
    return;
  }
  body.append(domElement(documentRef, "h3", undefined, `Relatório · ${view.result.examId}`));
  const report = domElement(documentRef, "pre", "report-text");
  report.textContent = view.result.reportText;
  body.append(report);
  const buttons = domElement(documentRef, "span", "target-actions");
  appendActions(buttons, view.actions ?? [], handlers.onCommand, documentRef);
  body.append(buttons);
}

function renderProvasDesempenho(view, body, documentRef) {
  const skills = domElement(documentRef, "section", "area-group");
  skills.append(domElement(documentRef, "h3", undefined, "Por habilidade"));
  if ((view.skills ?? []).length === 0) {
    skills.append(domElement(documentRef, "p", "area-note", "sem questões de simulado respondidas."));
  }
  for (const skill of view.skills ?? []) {
    skills.append(
      percentBar(
        documentRef,
        skill.skill,
        skill.accuracy,
        `${Math.round(skill.accuracy * 100)}% · ${skill.answered} questão(ões)`,
      ),
    );
  }
  body.append(skills);

  const banks = domElement(documentRef, "section", "area-group");
  banks.append(domElement(documentRef, "h3", undefined, "Por banco"));
  if ((view.banks ?? []).length === 0) {
    banks.append(domElement(documentRef, "p", "area-note", "sem simulados registrados."));
  }
  for (const bank of view.banks ?? []) {
    const accuracy = bank.last.total > 0 ? bank.last.correct / bank.last.total : 0;
    banks.append(
      percentBar(
        documentRef,
        bank.bankId,
        accuracy,
        `último ${bank.last.correct}/${bank.last.total} · melhor ${bank.best.correct}/${bank.best.total}`,
      ),
    );
  }
  body.append(banks);
}

/** The sub-tab a detail view belongs to; the tab bar stays highlighted. */
export function provasTabFor(area) {
  if (area === "provas.banco") return "bancos";
  if (area === "provas.simulado") return "simulados";
  return typeof area === "string" && area.startsWith("provas.") ? area.slice("provas.".length) : "perfis";
}

/**
 * The "Provas e concursos" area: the four sub-tabs plus the current payload.
 * Reading is the server's job; every button only sends an existing command.
 */
export function renderProvasView(view, body, actions, documentRef, handlers = {}) {
  body.replaceChildren();
  actions.replaceChildren();
  const active = provasTabFor(view !== null && typeof view === "object" ? view.area : "");

  const tabs = domElement(documentRef, "nav", "provas-tabs");
  tabs.setAttribute("aria-label", "Provas e concursos");
  for (const tab of PROVAS_TABS) {
    const button = domElement(documentRef, "button", `provas-tab${tab.id === active ? " active" : ""}`, tab.label);
    button.type = "button";
    button.addEventListener("click", () => handlers.open?.(tab.view));
    tabs.append(button);
  }
  body.append(tabs);

  if (view === null || typeof view !== "object") {
    body.append(domElement(documentRef, "p", "area-note", "vista indisponível."));
    return;
  }

  if (view.area === "provas.perfis") renderProvasPerfis(view, body, documentRef, handlers);
  else if (view.area === "provas.bancos") renderProvasBancos(view, body, documentRef, handlers);
  else if (view.area === "provas.banco") renderProvasBanco(view, body, documentRef, handlers);
  else if (view.area === "provas.simulados") renderProvasSimulados(view, body, documentRef, handlers);
  else if (view.area === "provas.simulado") renderProvasSimulado(view, body, documentRef, handlers);
  else if (view.area === "provas.desempenho") renderProvasDesempenho(view, body, documentRef);
  else body.append(domElement(documentRef, "p", "area-note", "vista desconhecida."));

  appendActions(actions, view.actions, handlers.onCommand, documentRef);
}
