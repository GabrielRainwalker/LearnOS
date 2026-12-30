/**
 * S-220 — the S-211 per-material conversation helpers and the material screen
 * controller. Moved from `app.js` with no behaviour change.
 */

const SESSION_TOKEN =
  typeof window === "undefined" || typeof window.location?.href !== "string"
    ? ""
    : (new URL(window.location.href).searchParams.get("t") ?? "");
const MODULE_SUFFIX = SESSION_TOKEN.length > 0 ? `?t=${encodeURIComponent(SESSION_TOKEN)}` : "";

const estudar = await import(`../areas/estudar.js${MODULE_SUFFIX}`);
const stream = await import(`./stream.js${MODULE_SUFFIX}`);

const { applyPiRecord, learnerTranscript } = stream;
const initialState = estudar.initialState;

/** S-272 — the last tutor outcome says whether the tutor failed and has not answered since. */
function tutorUnavailableIn(state) {
  if (state === null || typeof state !== "object" || !Array.isArray(state.messages)) return false;
  const messages = state.messages;
  for (let index = messages.length - 1; index >= 0; index -= 1) {
    const message = messages[index];
    if (message === null || typeof message !== "object") continue;
    if (message.role === "tutor") {
      if (message.error !== null && message.error !== undefined) return true;
      if (message.streaming === true) return false;
      if (typeof message.text === "string" && message.text.trim().length > 0) return false;
    }
    if (message.role === "toolResult") {
      const rendered =
        message.details !== null && typeof message.details === "object" ? message.details.rendered : null;
      if (typeof rendered === "string" && rendered.trim().length > 0) return false;
    }
    if (
      message.role === "system" &&
      typeof message.text === "string" &&
      /ainda não está disponível|indisponível agora|sem saldo|chave recusada/iu.test(message.text)
    ) {
      return true;
    }
  }
  return false;
}

/**
 * S-211 — `#/estudar/<sourceId>` names one material; `#/estudar` is the picker.
 * The id is a route segment, never a query, so going from one material to
 * another repaints the screen instead of keeping the first one.
 */
export function estudarMaterialId(hash) {
  const raw = typeof hash === "string" ? hash : "";
  const match = /^#\/estudar\/([^/?#]+)/u.exec(raw);
  if (match === null || match[1] === undefined) return null;
  try {
    return decodeURIComponent(match[1]);
  } catch {
    return match[1];
  }
}

/** S-211 — the URL of one material's study screen. */
export function estudarMaterialHash(sourceId) {
  return `#/estudar/${encodeURIComponent(String(sourceId ?? ""))}`;
}

/** S-211 — the header reads "Estudar › <título>". */
export function estudarMaterialHeader(sourceId, title) {
  const name = typeof title === "string" && title.trim().length > 0 ? title.trim() : String(sourceId ?? "").trim();
  return name.length > 0 ? `Estudar › ${name}` : "Estudar";
}

/** S-243 — the last material opened in Biblioteca or Estudar. */
export const LAST_MATERIAL_KEY = "learning-os.lastMaterial";

function storageFrom(target) {
  if (
    target !== null &&
    target !== undefined &&
    typeof target.getItem === "function" &&
    typeof target.setItem === "function"
  ) {
    return target;
  }
  try {
    return (
      target?.window?.localStorage ??
      target?.localStorage ??
      globalThis.window?.localStorage ??
      globalThis.localStorage ??
      null
    );
  } catch {
    return null;
  }
}

/** S-243 — remembers the material; storage failures never break navigation. */
export function rememberLastMaterial(runtime, sourceId) {
  const value = typeof sourceId === "string" ? sourceId.trim() : "";
  if (value.length === 0) return;
  try {
    storageFrom(runtime)?.setItem(LAST_MATERIAL_KEY, value);
  } catch {
    // Private mode or disabled storage keeps the page working.
  }
}

/** S-243 — the last material id, or null when absent or storage throws. */
export function readLastMaterial(runtime) {
  try {
    const raw = storageFrom(runtime)?.getItem(LAST_MATERIAL_KEY);
    return typeof raw === "string" && raw.trim().length > 0 ? raw.trim() : null;
  } catch {
    return null;
  }
}

/** S-243 — the material of an active study session, or null. */
export function materialSourceIdOfStudy(view) {
  if (view === null || typeof view !== "object") return null;
  const sourceId = view.source?.sourceId;
  return typeof sourceId === "string" && sourceId.trim().length > 0 ? sourceId.trim() : null;
}

/** S-243 — the first unfinished study/continue/concurso block with a material. */
export function todayOpeningBlock(plan) {
  if (!Array.isArray(plan)) return null;
  for (const block of plan) {
    if (block === null || typeof block !== "object") continue;
    if (block.kind === "review") continue;
    const inferred = typeof block.route === "string" ? block.route : "estudar";
    if (inferred !== "estudar") continue;
    const sourceId = typeof block.sourceId === "string" ? block.sourceId.trim() : "";
    if (sourceId.length === 0) continue;
    if (block.done === true || block.completed === true || block.state === "done") continue;
    return { ...block, sourceId };
  }
  return null;
}

/**
 * S-211 — what opening a material does. A stored session with an unfinished
 * exercise is resumed for that session; otherwise the visible stream starts
 * empty and `/study <sourceId>` opens it. Pi's RPC `new_session` has no
 * passthrough in this web bridge, so the fallback ADR-020 §4 allows is used:
 * one Pi session, a visible conversation keyed by material, and the history
 * read from the LearnerStore.
 */
export function materialOpeningPlan(source) {
  const sourceId = typeof source?.sourceId === "string" ? source.sourceId : "";
  const candidate = source?.resumeSessionId ?? source?.sessionId ?? null;
  const sessionId = typeof candidate === "string" && candidate.length > 0 ? candidate : null;
  const hash = estudarMaterialHash(sourceId);
  const header = estudarMaterialHeader(sourceId, source?.title);
  if (sessionId !== null) {
    return {
      sourceId,
      sessionId,
      hash,
      header,
      newSession: false,
      clearStream: false,
      conversation: "resume",
      command: `/study-resume ${sessionId}`,
    };
  }
  return {
    sourceId,
    sessionId: null,
    hash,
    header,
    newSession: false,
    clearStream: true,
    conversation: "fresh",
    command: `/study ${sourceId}`,
  };
}

/** S-211 — the conversation of one material, or null when it has none yet. */
export function materialStream(streams, sourceId) {
  if (!(streams instanceof Map) || typeof sourceId !== "string" || sourceId.length === 0) return null;
  return streams.get(sourceId) ?? null;
}

/** S-211 — stores one material's conversation without touching the others. */
export function storeMaterialStream(streams, sourceId, next) {
  const map = streams instanceof Map ? new Map(streams) : new Map();
  if (typeof sourceId === "string" && sourceId.length > 0) map.set(sourceId, next);
  return map;
}

/** S-211 — a material opened without a stored session starts with an empty stream. */
export function clearMaterialStream(streams, sourceId) {
  return storeMaterialStream(streams, sourceId, initialState());
}

/** S-211 — appends one Pi record to one material; another material is untouched. */
export function applyMaterialRecord(streams, sourceId, record, session = null) {
  const stream = materialStream(streams, sourceId) ?? initialState();
  return storeMaterialStream(streams, sourceId, applyPiRecord(stream, record, session));
}

/** S-211 — the visible messages of one material, never of another. */
export function materialTranscript(streams, sourceId) {
  const stream = materialStream(streams, sourceId);
  return stream === null ? [] : learnerTranscript(stream).visible;
}

/**
 * The S-211 material screen: index, side column, continue cards, opening a
 * material and resolving `#/estudar/<sourceId>`.
 */
export function createMaterialController(runtime) {
  const { document, window, token } = runtime;
  const conversation =
    runtime.conversation ??
    (document !== undefined && document !== null && typeof document.getElementById === "function"
      ? document.getElementById("conversation")
      : null);
  const conversationParent = conversation?.parentNode ?? null;

  /**
   * S-249 — the chapter pages live in the main column, above the conversation.
   * The 300 px side column is too narrow to read a page, so it is never used.
   */
  let studyPagesHost = null;
  if (
    document !== undefined &&
    document !== null &&
    typeof document.createElement === "function" &&
    conversationParent !== null
  ) {
    studyPagesHost = typeof document.getElementById === "function" ? document.getElementById("study-pages") : null;
    if (studyPagesHost === null) {
      studyPagesHost = document.createElement("section");
      studyPagesHost.id = "study-pages";
      studyPagesHost.className = "study-pages-column";
      studyPagesHost.setAttribute("aria-label", "páginas do capítulo");
      studyPagesHost.hidden = true;
      if (typeof conversationParent.insertBefore === "function") {
        conversationParent.insertBefore(studyPagesHost, conversation);
      } else {
        conversationParent.append(studyPagesHost);
      }
    }
  }
  runtime.studyPagesHost = studyPagesHost;

  let studyCurrent = null;
  let studyPagesKey = null;
  let loadStudyRequest = 0;
  let observedVisibility = runtime.state?.sourceVisibility ?? null;
  let readingMode = false;
  // S-279 — Pi records that arrive between opening a material and the server's
  // answer keep showing live in the conversation on screen. The snapshot lets
  // the answer settle which of them stay in the previous conversation and
  // which move to the material being opened.
  let pendingOpen = null;
  const conversationSnapshot = (materialId) => {
    if (materialId !== null && materialId !== undefined) {
      return { ...(materialStream(runtime.materialStreams, materialId) ?? initialState()) };
    }
    return runtime.state !== null && typeof runtime.state === "object" ? { ...runtime.state } : initialState();
  };
  runtime.capturePiRecordForMaterialOpen = (record) => {
    if (pendingOpen === null) return false;
    if (pendingOpen.before === null) {
      pendingOpen.before = conversationSnapshot(pendingOpen.previousMaterialId);
    }
    pendingOpen.records.push(record);
    return true;
  };

  const setReadingMode = (next) => {
    const reading = next === true;
    const changed = reading !== readingMode;
    readingMode = reading;
    const body = document?.body;
    if (body !== null && body !== undefined) {
      if (typeof body.classList?.toggle === "function") {
        body.classList.toggle("estudar-reading", reading);
      } else {
        const tokens = String(body.className ?? "")
          .split(/\s+/u)
          .filter((token) => token.length > 0 && token !== "estudar-reading");
        if (reading) tokens.push("estudar-reading");
        body.className = tokens.join(" ");
      }
    }
    if (!changed) return;
    if (reading && typeof runtime.hideCancelForReading === "function") runtime.hideCancelForReading();
    if (typeof runtime.updateHeaderChrome === "function") runtime.updateHeaderChrome();
  };

  /**
   * S-249 — paints the S-144 source column on the material screen. The render
   * is keyed by the view it draws, so repeated conversation renders do not
   * reload every page image; a closed source, another material or another
   * screen replaces the column with nothing in the same render.
   */
  const renderStudyPages = () => {
    if (studyPagesHost === null) return;
    const currentVisibility = runtime.state?.sourceVisibility ?? null;
    if (
      studyCurrent !== null &&
      typeof studyCurrent === "object" &&
      studyCurrent.sourceVisible === true &&
      observedVisibility === "visible" &&
      currentVisibility === "hidden"
    ) {
      studyCurrent = { ...studyCurrent, sourceVisible: false };
    }
    observedVisibility = currentVisibility;

    const sourceId =
      typeof runtime.studyMaterialId === "string" && runtime.studyMaterialId.length > 0
        ? runtime.studyMaterialId
        : typeof runtime.window?.location?.hash === "string"
          ? estudarMaterialId(runtime.window.location.hash)
          : null;
    const inMaterial =
      runtime.currentArea === "estudar" &&
      sourceId !== null &&
      !(conversation !== null && conversation.hidden === true);
    const view = studyCurrent;
    const source = view !== null && typeof view === "object" ? view.source : null;
    const chapter = view !== null && typeof view === "object" ? view.chapter : null;
    const usable =
      inMaterial &&
      view !== null &&
      typeof view === "object" &&
      source !== null &&
      typeof source === "object" &&
      chapter !== null &&
      typeof chapter === "object" &&
      (typeof source.sourceId !== "string" || sourceId === null || source.sourceId === sourceId);
    const reading = usable && view.sourceVisible === true && currentVisibility === "visible";
    setReadingMode(reading);

    const block =
      view !== null && typeof view === "object" && view.block !== null && typeof view.block === "object"
        ? view.block
        : null;
    const currentLine =
      view !== null && typeof view === "object" && block === null && Array.isArray(view.blocks)
        ? (view.blocks.find((line) => line !== null && typeof line === "object" && line.state === "current") ?? null)
        : null;
    const streamState =
      sourceId !== null && typeof sourceId === "string"
        ? (materialStream(runtime.materialStreams, sourceId) ?? runtime.state)
        : runtime.state;
    const tutorUnavailable = tutorUnavailableIn(streamState);
    const key = usable
      ? JSON.stringify([
          source.sourceId,
          source.title ?? "",
          chapter.ord,
          chapter.startPage,
          chapter.endPage,
          view.sourceVisible === true,
          block?.index ?? null,
          block?.startPage ?? null,
          block?.endPage ?? null,
          currentLine?.index ?? null,
          currentLine?.startPage ?? null,
          currentLine?.endPage ?? null,
          tutorUnavailable,
        ])
      : "hidden";
    if (key === studyPagesKey) return;
    studyPagesKey = key;

    if (!usable) {
      studyPagesHost.hidden = true;
      studyPagesHost.replaceChildren();
      return;
    }

    studyPagesHost.hidden = false;
    const pageUrl = (id, page) => {
      const path = estudar.sourcePageUrl(id, page);
      if (typeof runtime.sourceUrl === "function") return runtime.sourceUrl(path);
      return token.length > 0 ? `${path}?t=${encodeURIComponent(token)}` : path;
    };
    estudar.renderSourceColumn(view, studyPagesHost, document, {
      pageUrl,
      closedNote: "Livro fechado",
      tutorUnavailable,
    });
  };
  runtime.renderStudyPages = renderStudyPages;

  /** S-249 — reads `study.current` for the material screen's page column. */
  const loadStudyCurrent = async () => {
    if (studyPagesHost === null) return;
    const requestId = ++loadStudyRequest;
    try {
      const request = typeof runtime.fetch === "function" ? runtime.fetch : fetch;
      const response = await request("/api/view/study.current", {
        headers: { "X-Learning-OS-Token": token },
      });
      if (requestId !== loadStudyRequest) return;
      if (!response.ok) {
        studyCurrent = null;
        renderStudyPages();
        return;
      }
      const view = await response.json();
      if (requestId !== loadStudyRequest) return;
      studyCurrent = view !== null && typeof view === "object" ? view : null;
      renderStudyPages();
    } catch {
      // A dropped refresh keeps the last view; the visibility event still clears pages.
    }
  };
  runtime.refreshStudyPages = loadStudyCurrent;

  // S-249 — every path that can change the study screen repaints the pages:
  // the stream's visibility event (renderSources), the router's refresh, and
  // the area/context repaint when moving between screens.
  if (typeof runtime.refreshStudy === "function") {
    const refreshStudy = runtime.refreshStudy;
    runtime.refreshStudy = async (...args) => {
      const result = await refreshStudy.apply(runtime, args);
      await loadStudyCurrent();
      return result;
    };
  }
  if (typeof runtime.renderSources === "function") {
    const renderSources = runtime.renderSources;
    runtime.renderSources = () => {
      renderSources();
      renderStudyPages();
    };
  }
  if (typeof runtime.renderContext === "function") {
    const renderContext = runtime.renderContext;
    runtime.renderContext = () => {
      renderContext();
      renderStudyPages();
    };
  }
  if (typeof runtime.showConversation === "function") {
    const showConversation = runtime.showConversation;
    runtime.showConversation = () => {
      showConversation();
      renderStudyPages();
    };
  }

  // S-243 — an open material with no session widget lines must not show the
  // empty-session sentence "Nenhum alvo em aberto" from the S-224 card.
  if (typeof runtime.renderWidget === "function") {
    const renderWidgetBase = runtime.renderWidget;
    runtime.renderWidget = () => {
      renderWidgetBase();
      if (runtime.studyMaterialId === null) return;
      const state = runtime.state;
      const lines =
        state !== null && typeof state === "object" && Array.isArray(state.widget)
          ? state.widget.filter((line) => typeof line === "string" && line.trim().length > 0)
          : [];
      const hasTarget = lines.some((line) => /^NOW\s/u.test(line.trim()));
      if (hasTarget) return;
      if (
        runtime.widget !== null &&
        runtime.widget !== undefined &&
        typeof runtime.widget.replaceChildren === "function"
      ) {
        runtime.widget.replaceChildren();
      }
      const section =
        runtime.widget !== null && runtime.widget !== undefined && typeof runtime.widget.closest === "function"
          ? runtime.widget.closest(".widget")
          : null;
      if (section !== null && section !== undefined) section.hidden = true;
    };
  }

  /** S-211 — the conversation of the material on screen, or the global one. */
  const activeMaterialState = () => {
    if (runtime.studyMaterialId === null) return runtime.state;
    return materialStream(runtime.materialStreams, runtime.studyMaterialId) ?? runtime.state;
  };

  /** S-211 — the continue cards and the shelf come from `estudar.capitulos`. */
  const loadMaterialIndex = async () => {
    try {
      const response = await fetch("/api/view/estudar.capitulos", {
        headers: { "X-Learning-OS-Token": token },
      });
      if (!response.ok) throw new Error(`vista ${response.status}`);
      const view = await response.json();
      runtime.materialIndex = view !== null && typeof view === "object" ? view : null;
    } catch {
      runtime.materialIndex = { area: "estudar.capitulos", sources: [], continueCards: [], concursosInProgress: 0 };
    }
    return runtime.materialIndex;
  };

  /** S-211 — the side column reads the S-210 history of this material only. */
  const refreshMaterialSide = async () => {
    if (runtime.studyMaterialId === null || runtime.currentArea !== "estudar" || runtime.conversation.hidden) {
      runtime.materialSideHost.hidden = true;
      runtime.materialSideHost.replaceChildren();
      return;
    }
    const sourceId = runtime.studyMaterialId;
    runtime.materialSideHost.hidden = false;
    runtime.materialSideHost.replaceChildren();
    try {
      const query = JSON.stringify({ sourceId, limit: 5 });
      const response = await fetch(`/api/view/material.history?q=${encodeURIComponent(query)}`, {
        headers: { "X-Learning-OS-Token": token },
      });
      if (!response.ok) throw new Error(`histórico ${response.status}`);
      const history = await response.json();
      if (runtime.studyMaterialId !== sourceId) return;
      estudar.renderMaterialSide(history, runtime.materialSideHost, document);
    } catch {
      if (runtime.studyMaterialId === sourceId) runtime.materialSideHost.hidden = true;
    }
  };

  /** S-211 — "Continuar de onde parou": cards, shelf and the Concursos card. */
  const refreshEstudarHome = async () => {
    const visible = () =>
      runtime.currentArea === "estudar" &&
      !runtime.conversation.hidden &&
      !runtime.studyActive &&
      !runtime.examActive &&
      runtime.studyMaterialId === null &&
      (runtime.activeSessionView === null || !runtime.sessionDetached);
    if (!visible()) {
      runtime.materialHomeHost.hidden = true;
      return;
    }
    const view = await loadMaterialIndex();
    if (!visible()) {
      runtime.materialHomeHost.hidden = true;
      return;
    }
    estudar.renderContinue(view, runtime.materialHomeHost, document, {
      open: (source) => void openMaterial(source),
      concursos: () => {
        window.location.hash = runtime.CONCURSOS_HASH;
        void runtime.showArea("concursos");
      },
    });
    runtime.materialHomeHost.hidden = false;
  };

  // S-243 — the plan chip and "Trocar de material" link of the Estudar header.
  let planChip = null;
  let switchMaterialLink = null;
  if (document !== null && document !== undefined && typeof document.createElement === "function") {
    planChip = document.createElement("span");
    planChip.className = "estudar-plan-chip";
    planChip.hidden = true;
    switchMaterialLink = document.createElement("a");
    switchMaterialLink.className = "estudar-switch-material";
    switchMaterialLink.textContent = "Trocar de material";
    switchMaterialLink.href = "#/estudar?escolher=1";
    if (typeof switchMaterialLink.setAttribute === "function") {
      switchMaterialLink.setAttribute("href", "#/estudar?escolher=1");
    }
    switchMaterialLink.hidden = true;
    const crumb = runtime.sessionCrumb;
    if (crumb !== null && crumb !== undefined && typeof crumb.append === "function") {
      crumb.append(planChip, switchMaterialLink);
    }
  }
  const setPlanChip = (visible) => {
    if (planChip === null) return;
    planChip.hidden = visible !== true;
    planChip.textContent = visible === true ? "Do seu plano de hoje" : "";
  };
  const setSwitchMaterialVisible = (visible) => {
    if (switchMaterialLink !== null) switchMaterialLink.hidden = visible !== true;
  };
  runtime.estudarPlanChip = planChip;
  runtime.estudarSwitchMaterial = switchMaterialLink;
  runtime.setEstudarPlanChip = setPlanChip;
  runtime.setSwitchMaterialVisible = setSwitchMaterialVisible;

  const locationWindow = () => runtime.window ?? (typeof window === "undefined" ? null : window);
  if (switchMaterialLink !== null && typeof switchMaterialLink.addEventListener === "function") {
    switchMaterialLink.addEventListener("click", () => {
      try {
        const win = locationWindow();
        if (win !== null && win !== undefined && win.location !== undefined && win.location !== null) {
          if (win.location.hash !== "#/estudar?escolher=1") {
            win.location.hash = "#/estudar?escolher=1";
            if (typeof win.dispatchEvent === "function") win.dispatchEvent({ type: "hashchange" });
          }
        }
      } catch {
        // The link keeps its href when dispatch is unavailable.
      }
    });
  }

  const requestViewJson = async (path) => {
    const request = typeof runtime.fetch === "function" ? runtime.fetch : fetch;
    try {
      const response = await request(path, {
        headers: token.length > 0 ? { "X-Learning-OS-Token": token } : {},
      });
      if (!response.ok) return null;
      return await response.json();
    } catch {
      return null;
    }
  };

  /** S-243 — shows the active session's material without restarting the session. */
  const adoptActiveMaterial = async (view) => {
    const sourceId = materialSourceIdOfStudy(view);
    if (sourceId === null) return false;
    const sourceTitle =
      typeof view?.source?.title === "string" && view.source.title.trim().length > 0
        ? view.source.title.trim()
        : sourceId;
    const alreadyStreamed = materialStream(runtime.materialStreams, sourceId) !== null;
    runtime.studyMaterialId = sourceId;
    if (!alreadyStreamed && runtime.state !== null && runtime.state !== undefined) {
      runtime.materialStreams = storeMaterialStream(runtime.materialStreams, sourceId, runtime.state);
    }
    runtime.routed = `estudar/${sourceId}`;
    const hash = estudarMaterialHash(sourceId);
    const win = locationWindow();
    if (win !== null && win !== undefined && win.location !== undefined && win.location.hash !== hash) {
      win.location.hash = hash;
    }
    runtime.showConversation();
    if (runtime.sessionCrumbLabel !== null && runtime.sessionCrumbLabel !== undefined) {
      runtime.sessionCrumbLabel.textContent = estudarMaterialHeader(sourceId, sourceTitle);
    }
    if (runtime.sessionCrumb !== null && runtime.sessionCrumb !== undefined) runtime.sessionCrumb.hidden = false;
    if (runtime.backToConcursos !== null && runtime.backToConcursos !== undefined) {
      runtime.backToConcursos.hidden = true;
    }
    setPlanChip(false);
    setSwitchMaterialVisible(true);
    runtime.render();
    renderStudyPages();
    rememberLastMaterial(runtime, sourceId);
    try {
      await runtime.refreshStudy();
    } catch {
      // The material screen still stands even when the session refresh fails.
    }
    return true;
  };

  /** S-243 — opens the picker with no material open. */
  const showEstudarPicker = () => {
    runtime.studyMaterialId = null;
    setPlanChip(false);
    setSwitchMaterialVisible(false);
    runtime.showConversation();
    runtime.render();
  };

  /** S-243 — the opening rule of `#/estudar`: session, today's plan, last material, picker. */
  const resolveEstudarOpening = async () => {
    const study = await requestViewJson("/api/view/study.current");
    if (materialSourceIdOfStudy(study) !== null) {
      if (await adoptActiveMaterial(study)) return "session";
    }
    const inicio = await requestViewJson("/api/view/inicio");
    if (inicio !== null && typeof inicio === "object") {
      if (typeof runtime.setEstudarDueCount === "function" && Number.isFinite(inicio.dueCount)) {
        runtime.setEstudarDueCount(inicio.dueCount);
      }
      const block = todayOpeningBlock(inicio.plan);
      if (block !== null) {
        await openMaterialId(block.sourceId, { plan: true });
        return "plan";
      }
    }
    const last = readLastMaterial(runtime);
    if (last !== null) {
      await openMaterialId(last);
      return "last";
    }
    showEstudarPicker();
    return "picker";
  };

  /** S-232 — the brace shown when a Pi session switch is cancelled. */
  const SWITCH_CANCELLED_NOTICE = "termine ou encerre a tentativa antes de trocar de material";

  /**
   * S-232 — asks the server to bind the Pi conversation to this material.
   * The server tracks the current material; the client only names the target.
   */
  const requestMaterialSession = async (sourceId) => {
    const request = typeof runtime.fetch === "function" ? runtime.fetch : fetch;
    try {
      const response = await request("/api/session/new", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "X-Learning-OS-Token": token,
        },
        body: JSON.stringify({ sourceId }),
      });
      const body = await response.json().catch(() => null);
      if (response.status === 503) runtime.setConnection?.("Pi encerrou");
      if (body !== null && typeof body === "object" && body.cancelled === true) {
        return {
          cancelled: true,
          newSession: false,
          notice: typeof body.error === "string" ? body.error : SWITCH_CANCELLED_NOTICE,
        };
      }
      if (!response.ok) {
        return {
          cancelled: false,
          newSession: false,
          notice:
            body !== null && typeof body === "object" && typeof body.error === "string"
              ? body.error
              : `não foi possível trocar de material (${response.status})`,
        };
      }
      return {
        cancelled: false,
        newSession: body !== null && typeof body === "object" && body.newSession === true,
        notice: null,
      };
    } catch (error) {
      return { cancelled: false, newSession: false, notice: `falha ao trocar de material: ${String(error)}` };
    }
  };

  /** S-211/S-232/S-243 — opening a material resumes its stored session or starts a fresh one. */
  const openMaterial = async (source, options = {}) => {
    const plan = materialOpeningPlan(source);
    if (plan.sourceId.length === 0) return;
    const previousMaterialId = runtime.studyMaterialId;
    const opening = { sourceId: plan.sourceId, previousMaterialId, records: [], before: null };
    pendingOpen = opening;
    let session;
    try {
      session = await requestMaterialSession(plan.sourceId);
    } finally {
      if (pendingOpen === opening) pendingOpen = null;
    }
    if (session.cancelled || session.notice !== null) {
      // S-279 — a cancelled or failed switch keeps the records live in the
      // conversation that was already open.
      const notice = session.notice ?? SWITCH_CANCELLED_NOTICE;
      if (typeof runtime.notifyLocally === "function") runtime.notifyLocally(notice, "error");
      // S-232 — the cancelled switch stays on the current material's screen.
      if (session.cancelled && previousMaterialId !== null) {
        const previousHash = estudarMaterialHash(previousMaterialId);
        runtime.routed = `estudar/${previousMaterialId}`;
        const win = locationWindow();
        if (win !== null && win !== undefined && win.location !== undefined && win.location.hash !== previousHash) {
          win.location.hash = previousHash;
        }
      }
      if (typeof runtime.render === "function") runtime.render();
      return;
    }
    // S-279 — the records were shown live in the previous conversation while
    // the request was pending. The answer settles their final conversation.
    // With newSession true, records up to and including the last agent_settled
    // remain in the material that was open; later records belong to the new one.
    const records = Array.isArray(opening.records) ? opening.records.slice() : [];
    let keptCount = 0;
    if (session.newSession === true) {
      let lastSettled = -1;
      for (let index = 0; index < records.length; index += 1) {
        const record = records[index];
        if (record !== null && typeof record === "object" && record.type === "agent_settled") {
          lastSettled = index;
        }
      }
      keptCount = lastSettled + 1;
    }
    const kept = records.slice(0, keptCount);
    const moved = records.slice(keptCount);
    const applyRecords = (base, list) => {
      let next = base !== null && typeof base === "object" ? base : initialState();
      for (const record of list) next = applyPiRecord(next, record, runtime.activeSessionView);
      return next;
    };
    const switchedSource = runtime.studyMaterialId !== plan.sourceId;
    runtime.studyMaterialId = plan.sourceId;
    runtime.materialIndex = null;
    if (switchedSource) {
      const loadedSourceId =
        studyCurrent !== null && typeof studyCurrent === "object" && typeof studyCurrent.source?.sourceId === "string"
          ? studyCurrent.source.sourceId
          : null;
      if (loadedSourceId !== plan.sourceId) {
        studyCurrent = null;
        studyPagesKey = null;
        loadStudyRequest += 1;
      }
    }
    const sameConversation =
      previousMaterialId !== null && previousMaterialId !== undefined && previousMaterialId === plan.sourceId;
    if (!sameConversation && records.length > 0) {
      const restoredPrevious = applyRecords(opening.before ?? initialState(), kept);
      if (previousMaterialId !== null && previousMaterialId !== undefined) {
        runtime.materialStreams = storeMaterialStream(runtime.materialStreams, previousMaterialId, restoredPrevious);
      } else if (runtime.state !== null && typeof runtime.state === "object") {
        runtime.state = {
          ...runtime.state,
          messages: Array.isArray(restoredPrevious.messages) ? restoredPrevious.messages : [],
        };
      } else {
        runtime.state = restoredPrevious;
      }
    }
    if (plan.clearStream || materialStream(runtime.materialStreams, plan.sourceId) === null) {
      runtime.materialStreams = clearMaterialStream(runtime.materialStreams, plan.sourceId);
    }
    if (sameConversation) {
      if (plan.clearStream && records.length > 0) {
        runtime.materialStreams = storeMaterialStream(
          runtime.materialStreams,
          plan.sourceId,
          applyRecords(initialState(), records),
        );
      }
    } else if (moved.length > 0) {
      const existingTarget = materialStream(runtime.materialStreams, plan.sourceId);
      const targetBase = plan.clearStream || existingTarget === null ? initialState() : existingTarget;
      runtime.materialStreams = storeMaterialStream(
        runtime.materialStreams,
        plan.sourceId,
        applyRecords(targetBase, moved),
      );
    }
    // The hash change this call causes is already routed; the picker must not
    // open the same material a second time.
    runtime.routed = `estudar/${plan.sourceId}`;
    const win = locationWindow();
    if (win !== null && win !== undefined && win.location !== undefined && win.location.hash !== plan.hash) {
      win.location.hash = plan.hash;
    }
    runtime.showConversation();
    // S-211 — the header names the material: "Estudar › <título>".
    if (runtime.sessionCrumbLabel !== null && runtime.sessionCrumbLabel !== undefined) {
      runtime.sessionCrumbLabel.textContent = plan.header;
    }
    if (runtime.backToConcursos !== null && runtime.backToConcursos !== undefined) {
      runtime.backToConcursos.hidden = true;
    }
    if (runtime.sessionCrumb !== null && runtime.sessionCrumb !== undefined) runtime.sessionCrumb.hidden = false;
    setPlanChip(options?.plan === true);
    setSwitchMaterialVisible(true);
    rememberLastMaterial(runtime, plan.sourceId);
    runtime.render();
    renderStudyPages();
    await runtime.send(plan.command);
    await loadStudyCurrent();
  };

  /** S-211 — a URL that names a material opens it with the shelf's own data. */
  const openMaterialId = async (sourceId, options = {}) => {
    const view = runtime.materialIndex ?? (await loadMaterialIndex());
    const sources = view !== null && typeof view === "object" && Array.isArray(view.sources) ? view.sources : [];
    const source = sources.find((candidate) => candidate?.sourceId === sourceId) ?? {
      sourceId,
      title: sourceId,
      resumeSessionId: null,
    };
    await openMaterial(source, options);
  };

  runtime.activeMaterialState = activeMaterialState;
  runtime.loadMaterialIndex = loadMaterialIndex;
  runtime.refreshMaterialSide = refreshMaterialSide;
  runtime.refreshEstudarHome = refreshEstudarHome;
  runtime.openMaterial = openMaterial;
  runtime.openMaterialId = openMaterialId;
  runtime.adoptActiveMaterial = adoptActiveMaterial;
  runtime.showEstudarPicker = showEstudarPicker;
  runtime.resolveEstudarOpening = resolveEstudarOpening;
  return {
    activeMaterialState,
    loadMaterialIndex,
    refreshMaterialSide,
    refreshEstudarHome,
    openMaterial,
    openMaterialId,
    adoptActiveMaterial,
    showEstudarPicker,
    resolveEstudarOpening,
  };
}
