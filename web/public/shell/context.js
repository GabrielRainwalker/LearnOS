/**
 * S-220 — the context column, the per-area context copy and the S-192 idle
 * session helpers. Moved from `app.js` with no behaviour change.
 */

const SESSION_TOKEN =
  typeof window === "undefined" || typeof window.location?.href !== "string"
    ? ""
    : (new URL(window.location.href).searchParams.get("t") ?? "");
const MODULE_SUFFIX = SESSION_TOKEN.length > 0 ? `?t=${encodeURIComponent(SESSION_TOKEN)}` : "";

const widgetCard = await import(`../widget-card.js${MODULE_SUFFIX}`);
const ui = await import(`../ui.js${MODULE_SUFFIX}`);

export const AREA_CONTEXT = {
  inicio: {
    title: "Início",
    lines: ["O plano de hoje, a rotina e o que está mais perto de vencer."],
  },
  estudar: { title: "Estudar", lines: [] },
  biblioteca: {
    title: "Biblioteca",
    lines: ["Seus livros e capítulos, as sínteses e o que ainda falta importar."],
  },
  aprofundar: {
    title: "Aprofundar",
    lines: ["Comparar fontes de um assunto já fluente e revisar a síntese."],
  },
  concursos: {
    title: "Concursos",
    lines: ["Edital, objetos de conhecimento, provas e simulados do concurso escolhido."],
  },
  idiomas: {
    title: "Idiomas",
    lines: ["A sessão de hoje, o vocabulário e a escuta com legenda escondida."],
  },
  percursos: {
    title: "Percursos",
    lines: ["Alvos por disciplina, percursos e o mapa de pré-requisitos."],
  },
  revisoes: {
    title: "Revisões",
    lines: ["As recuperações devidas e a rotina da semana."],
  },
  progresso: {
    title: "Progresso",
    lines: ["Evidência por capítulo, por concurso e por habilidade."],
  },
  caderno: {
    title: "Caderno",
    lines: ["Suas notas, ligadas ao alvo ou capítulo que você estuda."],
  },
  config: {
    title: "Configurações",
    lines: ["Modelo, chaves, rotina, lembretes, backups e limites de orçamento."],
  },
};

/**
 * The context the design shows while a target is open: the harness status (phase,
 * visibility, hint and slots) plus the widget lines (target and chapter). Every
 * other area gets a short explanation, so the column is never empty.
 */
export function contextForArea(area, state = {}) {
  // S-187 — the harness card belongs to Estudar or to an active session. On
  // Início, a finished exam's "fase Target" never leaks into the column.
  const status = state !== null && typeof state === "object" ? state.status : null;
  const widget = state !== null && typeof state === "object" && Array.isArray(state.widget) ? state.widget : [];
  const studyLines = [];
  if (typeof status === "string" && status.trim().length > 0) studyLines.push(status);
  for (const line of widget) {
    if (typeof line === "string" && line.trim().length > 0) studyLines.push(line);
  }
  if (area === "estudar" || (state?.sessionActive === true && studyLines.length > 0)) {
    const lines = studyLines.length > 0 ? studyLines : [];
    if (lines.length === 0) {
      lines.push("Nenhum alvo em aberto. Abra um capítulo na Biblioteca ou envie /study <alvo>.");
    }
    return { title: "Estudar", lines };
  }
  if (trainingInProgress(state)) {
    return { title: "Treino em andamento", lines: [TRAINING_IN_PROGRESS_LINE], actions: trainingActions() };
  }
  const known = AREA_CONTEXT[area];
  if (known !== undefined) return { title: known.title, lines: known.lines.slice() };
  return {
    title: "Área",
    lines: ["Esta área ainda não tem contexto próprio; o tutor mostra o estado no chat."],
  };
}

/**
 * S-192 — a diagnostic or exam session with no activity for 12 h is not "being
 * studied now": the side panel offers to resume or close it instead. Activity
 * older than this (or never recorded, which is the same absence of evidence)
 * means the page must not claim the learner is studying.
 */
export const SESSION_IDLE_MS = 12 * 60 * 60 * 1000;

/** True when the last recorded activity is older than 12 h (or unknown). */
export function sessionIdle(lastActivityAt, now = Date.now()) {
  if (typeof lastActivityAt !== "number" || !Number.isFinite(lastActivityAt)) return true;
  return now - lastActivityAt > SESSION_IDLE_MS;
}

/** S-192 — the plain sentence the side panel shows for a stale session. */
export function idleSessionLines(view = {}) {
  const kind = view?.mode === "diagnostic" ? "treino diagnóstico" : "simulado";
  return [`Há um ${kind} sem atividade há mais de 12 h.`, "retomar para continuar ou encerrar para fechar a sessão."];
}

/** S-192 — the two existing commands that resume or close the stale session. */
export function idleSessionActions() {
  return [
    { label: "retomar", command: "/exam next" },
    { label: "encerrar", command: "/exam submit" },
  ];
}

/** S-222 — a training running under Concursos with no study session open. */
export const TRAINING_IN_PROGRESS_LINE = "há um treino em andamento em Concursos";

export function trainingInProgress(state = {}) {
  if (state === null || typeof state !== "object") return false;
  if (state.trainingInProgress === true || state.trainingActive === true) return true;
  const view = state.activeSessionView;
  const diagnostic = view !== null && typeof view === "object" && view.mode === "diagnostic";
  if (!diagnostic) return false;
  if (state.sessionActive === true || state.studyActive === true) {
    if (state.sessionDetached === true) return true;
    if (typeof state.currentArea === "string" && state.currentArea !== "concursos" && state.currentArea !== "estudar") {
      return true;
    }
    return false;
  }
  return true;
}

/** S-222 — "continuar treino" resumes it; S-192's "encerrar" submits it. */
export function trainingActions() {
  return [
    { label: "continuar treino", command: "/exam next" },
    { label: "encerrar", command: "/exam submit" },
  ];
}

/**
 * S-191 — the same context in the learner's words. The engine's phase, visibility
 * tokens and allowed actions stay in `contextForArea` (the technical record);
 * the right column only shows what is happening and what to do next.
 */
export function plainContextForArea(area, state = {}) {
  // S-192 — a stale session is offered on every area, never drawn as "Estudando".
  if (state !== null && typeof state === "object" && state.sessionIdle === true) {
    return { title: "Sessão parada", lines: idleSessionLines(state.idleSession ?? {}) };
  }
  // S-222 — a training in progress and no study session points to Concursos.
  if (trainingInProgress(state)) {
    return {
      title: "Treino em andamento",
      lines: [TRAINING_IN_PROGRESS_LINE],
      actions: trainingActions(),
    };
  }
  if (area === "estudar") {
    const lines = widgetCard
      .plainPanel(state)
      .lines.map((line) =>
        typeof line === "string" && line.startsWith("Nenhum alvo em aberto")
          ? "Escolha um capítulo na Biblioteca ou retome de onde parou."
          : line,
      );
    return { title: "Estudar", lines };
  }
  const known = AREA_CONTEXT[area];
  if (known !== undefined) return { title: known.title, lines: known.lines.slice() };
  return {
    title: "Área",
    lines: ["Esta área ainda não tem contexto próprio; o tutor mostra o estado no chat."],
  };
}

/**
 * Paints the context column for `area`, following the live state. While a
 * session runs the widget card above is the single session card, so this host
 * stays empty; every other area gets one plain-language card.
 */
export function renderContextColumn(container, area, state = {}, doc = globalThis.document) {
  if (container === null || container === undefined || typeof container.replaceChildren !== "function") {
    return container;
  }
  container.replaceChildren();
  if (state?.sessionActive === true) return container;

  const documentRef = doc ?? globalThis.document;
  const context = plainContextForArea(area, state);
  const card = ui.card(documentRef, { title: context.title, className: "context-area" });
  for (const line of context.lines) {
    const row = documentRef.createElement("p");
    row.className = "context-area__line";
    row.textContent = line;
    card.append(row);
  }
  // S-192 — resuming or closing a stale session is one click from any area.
  // S-222 — a detached training offers "continuar treino" and "encerrar".
  const actions = Array.isArray(context.actions)
    ? context.actions
    : state?.sessionIdle === true
      ? idleSessionActions()
      : [];
  for (const action of actions) {
    if (action === null || typeof action !== "object" || typeof action.label !== "string") continue;
    const primary = action.label === "retomar" || action.label === "continuar treino";
    card.append(
      ui.button(documentRef, {
        label: action.label,
        kind: primary ? "primary" : "secondary",
        className: "area-action context-area__action",
        onClick: () => {
          if (typeof state.onCommand === "function") state.onCommand(action.command);
        },
      }),
    );
  }
  container.append(card);
  return container;
}

/** S-222 — the per-area storage key of the side-column choice. */
export const CONTEXT_COLUMN_PREFIX = "learning-os.context-column.";

export function contextColumnKey(area) {
  const name = typeof area === "string" && area.length > 0 ? area : "estudar";
  return `${CONTEXT_COLUMN_PREFIX}${name}`;
}

/** True when the area actually has something for the side column. */
export function contextColumnUseful(_area, state = {}) {
  if (state === null || typeof state !== "object") return false;
  if (state.sessionActive === true || state.sessionIdle === true) return true;
  if (trainingInProgress(state)) return true;
  if (state.contextUseful === true || state.hasContext === true) return true;
  if (Array.isArray(state.contextLines) && state.contextLines.length > 0) return true;
  if (Array.isArray(state.widget) && state.widget.length > 0) return true;
  return false;
}

function contextStorage(runtime) {
  try {
    return runtime?.window?.localStorage ?? globalThis.localStorage ?? null;
  } catch {
    return null;
  }
}

/** Reads `"visible"`/`"hidden"` for one area; any malformed or throwing storage is null. */
export function readContextColumnChoice(storage, area) {
  try {
    const raw = storage?.getItem(contextColumnKey(area));
    if (raw === "visible") return true;
    if (raw === "hidden") return false;
    return null;
  } catch {
    return null;
  }
}

/** Saves the per-area choice, wrapped so private mode never breaks the page. */
export function writeContextColumnChoice(storage, area, visible) {
  try {
    storage?.setItem(contextColumnKey(area), visible === true ? "visible" : "hidden");
    return true;
  } catch {
    return false;
  }
}

/**
 * S-222 — applies the column's visibility for `area`: the stored choice wins,
 * otherwise only an area with something to show keeps the 300 px column.
 */
export function applyContextColumnVisibility(runtime, area, state = {}, documentRef = runtime?.document) {
  const doc = documentRef ?? globalThis.document;
  const column = doc?.getElementById?.("context-column") ?? null;
  if (column === null) return true;
  const storage = contextStorage(runtime);
  const stored = readContextColumnChoice(storage, area);
  const visible = stored === null ? contextColumnUseful(area, state) : stored;
  column.hidden = !visible;
  if (typeof column.setAttribute === "function") column.setAttribute("aria-hidden", String(!visible));
  const body = doc?.body ?? null;
  if (body !== null) {
    if (body.classList !== undefined && typeof body.classList?.toggle === "function") {
      body.classList.toggle("context-hidden", !visible);
    }
    if (typeof body.setAttribute === "function") {
      body.setAttribute("data-context", visible ? "visible" : "hidden");
    }
  }
  const toggle = runtime?.contextToggle ?? null;
  if (toggle !== null && toggle !== undefined) {
    toggle.setAttribute("aria-expanded", String(visible));
    toggle.title = visible ? "ocultar o contexto da área" : "mostrar o contexto da área";
    toggle.setAttribute("aria-label", visible ? "ocultar o contexto da área" : "mostrar o contexto da área");
  }
  return visible;
}

/**
 * S-222 — binds the header toggle and remembers each area's choice.
 */
export function createContextColumnController(runtime) {
  let area = typeof runtime?.currentArea === "string" ? runtime.currentArea : "estudar";
  const stateOf = () => (typeof runtime?.contextState === "function" ? runtime.contextState() : (runtime?.state ?? {}));
  const apply = (nextArea = null) => {
    area = typeof nextArea === "string" && nextArea.length > 0 ? nextArea : (runtime?.currentArea ?? area);
    return applyContextColumnVisibility(runtime, area, stateOf(), runtime?.document);
  };
  const toggle = () => {
    const visible = apply();
    writeContextColumnChoice(contextStorage(runtime), area, !visible);
    return apply();
  };
  const resetChoice = () => {
    try {
      contextStorage(runtime)?.removeItem?.(contextColumnKey(area));
    } catch {
      // Storage disabled: nothing to clear.
    }
    return apply();
  };
  const controller = { apply, toggle, resetChoice, area: () => area };
  runtime.contextColumn = controller;
  return controller;
}

/**
 * S-192 — remembers the session's last activity in localStorage (display only)
 * and decides whether a diagnostic/exam session is idle.
 */
export function createSessionActivity(runtime) {
  const { window } = runtime;
  // S-192 — a stale diagnostic/exam session is offered, not claimed as current.
  // `null` activity means no evidence of activity: treated as idle, never as
  // "Estudando" (the review found a day-old diagnostic pinned on every area).
  const SESSION_ACTIVITY_KEY = "learning-os.session-activity";
  const storedSessionActivity = () => {
    try {
      const raw = window.localStorage?.getItem(SESSION_ACTIVITY_KEY);
      const parsed = raw === undefined || raw === null ? null : JSON.parse(raw);
      if (
        parsed !== null &&
        typeof parsed === "object" &&
        typeof parsed.key === "string" &&
        typeof parsed.marker === "string" &&
        typeof parsed.at === "number"
      ) {
        return parsed;
      }
    } catch {
      // A malformed record is the same as no record.
    }
    return null;
  };
  let sessionActivity = storedSessionActivity();
  const sessionKeyOf = (view) => `${view?.mode ?? "simulation"}:${view?.examId ?? ""}`;
  const sessionMarkerOf = (view) => `${sessionKeyOf(view)}:${view?.index ?? 0}:${view?.step ?? ""}`;
  const rememberSession = (view) => {
    sessionActivity = { key: sessionKeyOf(view), marker: sessionMarkerOf(view), at: Date.now() };
    runtime.idleSessionView = null;
    try {
      window.localStorage?.setItem(SESSION_ACTIVITY_KEY, JSON.stringify(sessionActivity));
    } catch {
      // Display only: storage full or disabled keeps the in-memory record.
    }
  };
  /** Activity for this very session, or null when this page never saw it move. */
  const sessionActivityFor = (view) => {
    if (sessionActivity === null || sessionActivity.key !== sessionKeyOf(view)) return null;
    return sessionActivity.at;
  };
  const sessionIsIdle = (view) => sessionIdle(sessionActivityFor(view));
  /** Records movement of the session the page is looking at. */
  const observeSession = (view) => {
    const key = sessionKeyOf(view);
    if (sessionActivity === null || sessionActivity.key !== key) return;
    if (sessionActivity.marker !== sessionMarkerOf(view)) rememberSession(view);
  };
  const session = { rememberSession, sessionActivityFor, sessionIsIdle, observeSession };
  runtime.session = session;
  return session;
}
