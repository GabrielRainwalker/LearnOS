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

    const key = usable
      ? JSON.stringify([
          source.sourceId,
          source.title ?? "",
          chapter.ord,
          chapter.startPage,
          chapter.endPage,
          view.sourceVisible === true,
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
          notice: typeof body.error === "string" ? body.error : SWITCH_CANCELLED_NOTICE,
        };
      }
      if (!response.ok) {
        return {
          cancelled: false,
          notice:
            body !== null && typeof body === "object" && typeof body.error === "string"
              ? body.error
              : `não foi possível trocar de material (${response.status})`,
        };
      }
      return { cancelled: false, notice: null };
    } catch (error) {
      return { cancelled: false, notice: `falha ao trocar de material: ${String(error)}` };
    }
  };

  /** S-211/S-232 — opening a material resumes its stored session or starts a fresh one. */
  const openMaterial = async (source) => {
    const plan = materialOpeningPlan(source);
    if (plan.sourceId.length === 0) return;
    const previousMaterialId = runtime.studyMaterialId;
    const session = await requestMaterialSession(plan.sourceId);
    if (session.cancelled || session.notice !== null) {
      const notice = session.notice ?? SWITCH_CANCELLED_NOTICE;
      if (typeof runtime.notifyLocally === "function") runtime.notifyLocally(notice, "error");
      // S-232 — the cancelled switch stays on the current material's screen.
      if (session.cancelled && previousMaterialId !== null) {
        const previousHash = estudarMaterialHash(previousMaterialId);
        runtime.routed = `estudar/${previousMaterialId}`;
        if (window.location.hash !== previousHash) window.location.hash = previousHash;
      }
      if (typeof runtime.render === "function") runtime.render();
      return;
    }
    const switchedSource = runtime.studyMaterialId !== plan.sourceId;
    runtime.studyMaterialId = plan.sourceId;
    runtime.materialIndex = null;
    if (switchedSource) {
      studyCurrent = null;
      studyPagesKey = null;
      loadStudyRequest += 1;
    }
    if (plan.clearStream || materialStream(runtime.materialStreams, plan.sourceId) === null) {
      runtime.materialStreams = clearMaterialStream(runtime.materialStreams, plan.sourceId);
    }
    // The hash change this call causes is already routed; the picker must not
    // open the same material a second time.
    runtime.routed = `estudar/${plan.sourceId}`;
    if (window.location.hash !== plan.hash) window.location.hash = plan.hash;
    runtime.showConversation();
    // S-211 — the header names the material: "Estudar › <título>".
    runtime.sessionCrumbLabel.textContent = plan.header;
    runtime.backToConcursos.hidden = true;
    runtime.sessionCrumb.hidden = false;
    runtime.render();
    renderStudyPages();
    await runtime.send(plan.command);
    await loadStudyCurrent();
  };

  /** S-211 — a URL that names a material opens it with the shelf's own data. */
  const openMaterialId = async (sourceId) => {
    const view = runtime.materialIndex ?? (await loadMaterialIndex());
    const sources = view !== null && typeof view === "object" && Array.isArray(view.sources) ? view.sources : [];
    const source = sources.find((candidate) => candidate?.sourceId === sourceId) ?? {
      sourceId,
      title: sourceId,
      resumeSessionId: null,
    };
    await openMaterial(source);
  };

  runtime.activeMaterialState = activeMaterialState;
  runtime.loadMaterialIndex = loadMaterialIndex;
  runtime.refreshMaterialSide = refreshMaterialSide;
  runtime.refreshEstudarHome = refreshEstudarHome;
  runtime.openMaterial = openMaterial;
  runtime.openMaterialId = openMaterialId;
  return {
    activeMaterialState,
    loadMaterialIndex,
    refreshMaterialSide,
    refreshEstudarHome,
    openMaterial,
    openMaterialId,
  };
}
