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
    lines: ["Suas notas, ligadas ao assunto ou capítulo que você estuda."],
  },
  config: {
    title: "Configurações",
    lines: ["Modelo, chaves, rotina, lembretes, backups e limites de orçamento."],
  },
};

/**
 * S-245 — normalizes a state wrapper or a StudyCurrentView into the study view
 * the side column reads: `blocks`, `block` and `plan`.
 */
function studyViewOf(value) {
  if (value === null || typeof value !== "object") return null;
  if (Array.isArray(value.blocks) || (value.block !== null && typeof value.block === "object")) return value;
  for (const key of ["studyCurrent", "studyView", "study"]) {
    const candidate = value[key];
    if (candidate !== null && typeof candidate === "object") {
      if (Array.isArray(candidate.blocks) || (candidate.block !== null && typeof candidate.block === "object")) {
        return candidate;
      }
    }
  }
  return null;
}

function nodeWith(doc, tag, className, text) {
  const node = doc.createElement(tag);
  if (className) node.className = className;
  if (text !== undefined) node.textContent = text;
  return node;
}

function blockProgressText(line) {
  const questions = Math.max(0, Number(line?.questions) || 0);
  if (line?.state === "done") {
    const correct = Math.max(0, Number(line?.correct) || 0);
    return `${correct} de ${questions} ${questions === 1 ? "certa" : "certas"}`;
  }
  return `${questions} ${questions === 1 ? "pergunta" : "perguntas"}`;
}

function blockStateMark(state) {
  if (state === "done") return "✓";
  if (state === "current") return "→";
  return "○";
}

/**
 * S-245 — the side column's "Blocos deste capítulo" list. One row per block,
 * its state mark (✓/→/○), title or "Páginas X–Y", page range and progress,
 * the plan origin under the title, and the closing step last. Outline data
 * only; no prompt, key or source text.
 */
export function renderChapterBlocks(viewOrState, container, documentRef) {
  const doc = documentRef ?? container?.ownerDocument ?? globalThis.document;
  if (container === null || container === undefined || typeof container.replaceChildren !== "function") {
    return null;
  }
  container.replaceChildren();
  const view = studyViewOf(viewOrState);
  const lines = view !== null && Array.isArray(view.blocks) ? view.blocks : [];
  const block = view !== null && view.block !== null && typeof view.block === "object" ? view.block : null;
  if (view === null || (lines.length === 0 && block === null)) return null;

  const section = nodeWith(doc, "section", "study-blocks");
  section.append(nodeWith(doc, "h2", "study-blocks-title", "Blocos deste capítulo"));
  const plan = view.plan !== null && typeof view.plan === "object" ? view.plan : null;
  const origin = plan?.origin === "tutor" ? "Blocos definidos pelo tutor para você" : "Blocos do plano automático";
  section.append(nodeWith(doc, "p", "study-blocks-origin", origin));
  if (typeof plan?.reason === "string" && plan.reason.trim().length > 0) {
    section.append(nodeWith(doc, "p", "study-blocks-reason", plan.reason.trim()));
  }

  const list = nodeWith(doc, "ol", "study-blocks-list");
  let allDone = lines.length > 0;
  for (const line of lines) {
    if (line === null || typeof line !== "object") continue;
    const state = line.state === "done" ? "done" : line.state === "current" ? "current" : "next";
    if (state !== "done") allDone = false;
    const row = nodeWith(
      doc,
      "li",
      `study-block-row study-block-row--${state}${state === "current" ? " current" : ""}`,
    );
    if (state === "current") row.setAttribute("aria-current", "step");
    const mark = nodeWith(doc, "span", "study-block-mark", blockStateMark(state));
    mark.setAttribute("aria-hidden", "true");
    const text = nodeWith(doc, "span", "study-block-text");
    const startPage = Number(line.startPage);
    const endPage = Number(line.endPage);
    const rawTitle = typeof line.title === "string" ? line.title.trim() : "";
    const title = rawTitle.length > 0 ? rawTitle : `Páginas ${startPage}–${endPage}`;
    text.append(nodeWith(doc, "strong", "study-block-title", title));
    const meta = `pp. ${startPage}–${endPage} · ${blockProgressText(line)}`;
    text.append(nodeWith(doc, "span", "study-block-meta", meta));
    row.append(mark, text);
    list.append(row);
  }

  const alreadyClosing =
    lines.length > 0 &&
    (lines[lines.length - 1]?.closing === true ||
      (block !== null && lines[lines.length - 1]?.index >= block.count) ||
      String(lines[lines.length - 1]?.title ?? "").trim() === "Fechamento do capítulo");
  if (lines.length > 0 && !alreadyClosing) {
    const closingState = block?.closing === true || allDone ? "current" : "next";
    const row = nodeWith(
      doc,
      "li",
      `study-block-row study-block-row--${closingState}${closingState === "current" ? " current" : ""}`,
    );
    if (closingState === "current") row.setAttribute("aria-current", "step");
    const mark = nodeWith(doc, "span", "study-block-mark", blockStateMark(closingState));
    mark.setAttribute("aria-hidden", "true");
    const text = nodeWith(doc, "span", "study-block-text");
    text.append(nodeWith(doc, "strong", "study-block-title", "Fechamento do capítulo"));
    text.append(nodeWith(doc, "span", "study-block-meta", "perguntas que ligam os blocos"));
    row.append(mark, text);
    list.append(row);
  }
  section.append(list);
  container.append(section);
  return section;
}

/** Plausible aliases for callers naming the blocks list after the area. */
export const renderStudyBlocks = renderChapterBlocks;
export const renderBlocksList = renderChapterBlocks;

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
      lines.push("Nenhum alvo em aberto. Abra um capítulo na Biblioteca para começar.");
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
    const study = studyViewOf(state);
    if (study !== null && Array.isArray(study.blocks) && study.blocks.length > 0) {
      const plan = study.plan !== null && typeof study.plan === "object" ? study.plan : null;
      const lines = [
        "Blocos deste capítulo",
        plan?.origin === "tutor" ? "Blocos definidos pelo tutor para você" : "Blocos do plano automático",
      ];
      if (typeof plan?.reason === "string" && plan.reason.trim().length > 0) lines.push(plan.reason.trim());
      for (const line of study.blocks) {
        if (line === null || typeof line !== "object") continue;
        const rawTitle = typeof line.title === "string" ? line.title.trim() : "";
        const title = rawTitle.length > 0 ? rawTitle : `Páginas ${Number(line.startPage)}–${Number(line.endPage)}`;
        const mark = blockStateMark(line.state);
        const stateLine = line.state === "done" || line.state === "current" ? ` · ${blockProgressText(line)}` : "";
        lines.push(`${mark} ${title} · pp. ${Number(line.startPage)}–${Number(line.endPage)}${stateLine}`);
      }
      return { title: "Blocos deste capítulo", lines };
    }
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

function materialSideOpen(container, state) {
  if (state !== null && typeof state === "object") {
    if (state.materialOpen === true || state.hasMaterial === true || state.materialSide === true) return true;
    if (typeof state.studyMaterialId === "string" && state.studyMaterialId.trim().length > 0) return true;
  }
  const doc = container?.ownerDocument ?? globalThis.document;
  const side = typeof doc?.getElementById === "function" ? doc.getElementById("estudar-material-side") : null;
  return side !== null && side !== undefined && side.hidden !== true;
}

/**
 * S-273 — "Próximo passo" moves under the material title when it still says
 * something the reading card does not. The reading card already says "ler o
 * material", so that line is dropped.
 */
function materialNextStepLine(state) {
  const plain = plainContextForArea("estudar", state);
  const lines = Array.isArray(plain?.lines) ? plain.lines : [];
  const line = lines.find((entry) => typeof entry === "string" && entry.startsWith("Próximo passo:"));
  if (typeof line !== "string") return null;
  const step = line.replace(/^Próximo passo:\s*/u, "").trim();
  if (step.length === 0 || step === "ler o material") return null;
  return line;
}

function updateMaterialNextStep(container, state) {
  const doc = container?.ownerDocument ?? globalThis.document;
  const host = typeof doc?.getElementById === "function" ? doc.getElementById("estudar-material-side") : null;
  if (host === null || host === undefined) return;
  const line = materialNextStepLine(state);
  if (line === null) {
    if (typeof host.removeAttribute === "function") host.removeAttribute("data-next-step");
  } else if (typeof host.setAttribute === "function") {
    host.setAttribute("data-next-step", line);
  }
  const existing = typeof host.querySelector === "function" ? host.querySelector(".estudar-material-next") : null;
  if (existing !== null && existing !== undefined) {
    if (line === null) {
      if (typeof existing.remove === "function") existing.remove();
    } else {
      existing.textContent = line;
    }
  }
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
  const documentRef = doc ?? globalThis.document;
  const materialOpen = area === "estudar" && materialSideOpen(container, state);
  if (materialOpen) updateMaterialNextStep(container, state);
  // S-245/S-272 — the reading loop's side column lists the chapter's blocks
  // whenever they exist, even when no block is bound yet.
  if (area === "estudar" && state?.sessionActive !== true) {
    const study = studyViewOf(state);
    if (study !== null && Array.isArray(study.blocks) && study.blocks.length > 0) {
      const section = renderChapterBlocks(study, container, documentRef);
      if (section !== null) return container;
    }
  }
  if (state?.sessionActive === true) {
    const study = area === "estudar" ? studyViewOf(state) : null;
    if (study !== null && Array.isArray(study.blocks) && study.blocks.length > 0) {
      const section = renderChapterBlocks(study, container, documentRef);
      if (section !== null) return container;
    }
    return container;
  }
  // S-273 — with a material open the material side panel says each thing
  // once; the generic Estudar card is not repeated below it.
  if (materialOpen) return container;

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

/**
 * S-256/S-268 — the side column only appears by default when the area context
 * has more than the description already shown under the page title: Estudar's
 * next step (and its blocks), a running session, or another real context line.
 * The raw widget snapshot is always present while Pi runs, so it is not by
 * itself evidence that an area has its own content.
 */
export function contextColumnUseful(area, state = {}) {
  if (state === null || typeof state !== "object") return false;
  if (state.sessionActive === true || state.sessionIdle === true) return true;
  if (trainingInProgress(state)) return true;
  if (area === "estudar") {
    if (state.materialOpen === true || state.hasMaterial === true || state.materialSide === true) return true;
    if (typeof state.studyMaterialId === "string" && state.studyMaterialId.trim().length > 0) return true;
  }
  if (state.contextUseful === true || state.hasContext === true) return true;
  if (Array.isArray(state.contextLines) && state.contextLines.length > 0) return true;
  const plain = plainContextForArea(area, state);
  const lines = Array.isArray(plain.lines)
    ? plain.lines.filter((line) => typeof line === "string" && line.trim().length > 0)
    : [];
  return lines.length > 1;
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
  const technical = doc?.getElementById?.("context-technical") ?? null;
  if (technical !== null && technical !== undefined) {
    const technicalVisible = area === "estudar";
    technical.hidden = !technicalVisible;
    if (typeof technical.setAttribute === "function") {
      technical.setAttribute("aria-hidden", String(!technicalVisible));
    }
  }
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
 * S-273 — moves "Detalhes técnicos" out of the conversation and into a closed
 * disclosure at the end of the side column. Opening it toggles the same
 * technical transcript, which is moved behind the disclosure when shown.
 */
function installTechnicalDisclosure(runtime, doc, column) {
  if (column === null || column === undefined || typeof doc?.createElement !== "function") return null;
  if (typeof doc.getElementById === "function" && doc.getElementById("context-technical") !== null) return null;
  const legacyToggle = typeof doc.getElementById === "function" ? doc.getElementById("details-toggle") : null;
  if (legacyToggle !== null && typeof legacyToggle.remove === "function") {
    legacyToggle.remove();
  } else if (
    legacyToggle !== null &&
    legacyToggle.parentNode !== null &&
    legacyToggle.parentNode !== undefined &&
    typeof legacyToggle.parentNode.removeChild === "function"
  ) {
    legacyToggle.parentNode.removeChild(legacyToggle);
  }
  const details = doc.createElement("details");
  details.id = "context-technical";
  details.className = "context-technical";
  details.open = false;
  const summary = doc.createElement("summary");
  summary.className = "context-technical__summary";
  summary.textContent = "Detalhes técnicos";
  const slot = doc.createElement("div");
  slot.className = "study-technical-slot";
  details.append(summary, slot);
  column.append(details);
  details.addEventListener("toggle", () => {
    const open = details.open === true;
    if (runtime.showTechnical === open) return;
    runtime.showTechnical = open;
    if (typeof runtime.renderConversation === "function") runtime.renderConversation();
    if (typeof runtime.renderWidget === "function") runtime.renderWidget();
  });
  const baseRenderConversation = runtime.renderConversation;
  if (typeof baseRenderConversation === "function") {
    runtime.renderConversation = () => {
      if (typeof slot.replaceChildren === "function") slot.replaceChildren();
      baseRenderConversation();
      const host =
        runtime.messagesHost ??
        (typeof doc.getElementById === "function" ? doc.getElementById("conversation-messages") : null);
      const entries =
        host !== null && host !== undefined && typeof host.querySelector === "function"
          ? host.querySelector(".technical-entries")
          : null;
      if (entries !== null && entries !== undefined) {
        if (typeof entries.remove === "function") {
          entries.remove();
        } else if (
          entries.parentNode !== null &&
          entries.parentNode !== undefined &&
          typeof entries.parentNode.removeChild === "function"
        ) {
          entries.parentNode.removeChild(entries);
        }
        slot.append(entries);
      }
      details.open = runtime.showTechnical === true;
    };
  }
  return details;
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
  let blocksHost = null;
  let blocksColumn = null;
  let blocksRequest = 0;
  let blocksInFlight = false;
  let blocksAgain = false;
  try {
    const doc = runtime?.document ?? globalThis.document;
    const column = typeof doc?.getElementById === "function" ? doc.getElementById("context-column") : null;
    blocksColumn = column ?? null;
    if (column !== null && column !== undefined && typeof doc?.createElement === "function") {
      installTechnicalDisclosure(runtime, doc, column);
      blocksHost = typeof doc.getElementById === "function" ? doc.getElementById("study-blocks-host") : null;
      if (blocksHost === null) {
        blocksHost = doc.createElement("section");
        blocksHost.id = "study-blocks-host";
        blocksHost.className = "study-blocks-host";
        blocksHost.setAttribute("aria-label", "Blocos deste capítulo");
        blocksHost.hidden = true;
        if (typeof column.prepend === "function") column.prepend(blocksHost);
        else if (typeof column.insertBefore === "function") column.insertBefore(blocksHost, column.firstChild ?? null);
        else column.append(blocksHost);
      }
    }
  } catch {
    blocksHost = null;
  }
  const hideBlocks = () => {
    if (blocksHost === null) return;
    blocksHost.hidden = true;
    if (typeof blocksHost.replaceChildren === "function") blocksHost.replaceChildren();
  };
  const loadBlocks = async () => {
    if (
      blocksHost === null ||
      runtime?.currentArea !== "estudar" ||
      runtime?.studyMaterialId === null ||
      runtime?.studyMaterialId === undefined
    ) {
      hideBlocks();
      return;
    }
    if (blocksInFlight) {
      blocksAgain = true;
      return;
    }
    blocksInFlight = true;
    const requestId = ++blocksRequest;
    try {
      const request = typeof runtime.fetch === "function" ? runtime.fetch : fetch;
      const headers = {};
      if (typeof runtime.token === "string" && runtime.token.length > 0) headers["X-Learning-OS-Token"] = runtime.token;
      const response = await request("/api/view/study.current", { headers });
      if (requestId !== blocksRequest) return;
      if (!response.ok) {
        hideBlocks();
        return;
      }
      const view = await response.json();
      if (requestId !== blocksRequest) return;
      const study = studyViewOf(view);
      if (study !== null && Array.isArray(study.blocks) && study.blocks.length > 0) {
        const section = renderChapterBlocks(study, blocksHost, runtime?.document ?? globalThis.document);
        blocksHost.hidden = section === null;
        if (section !== null && blocksColumn !== null) {
          const storedChoice = readContextColumnChoice(contextStorage(runtime), "estudar");
          if (storedChoice !== false) blocksColumn.hidden = false;
        }
      } else {
        hideBlocks();
      }
    } catch {
      hideBlocks();
    } finally {
      blocksInFlight = false;
      if (blocksAgain) {
        blocksAgain = false;
        void loadBlocks();
      }
    }
  };
  runtime.refreshChapterBlocks = loadBlocks;
  if (typeof runtime.renderContext === "function") {
    const baseRenderContext = runtime.renderContext;
    runtime.renderContext = () => {
      baseRenderContext();
      void loadBlocks();
    };
  }

  const controller = { apply, toggle, resetChoice, area: () => area, refreshBlocks: loadBlocks };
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
