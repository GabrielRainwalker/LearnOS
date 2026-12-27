/**
 * S-220 — the router and area views: `renderAreaView`, the session location
 * helpers, the hash routing and the per-area stylesheet link. Moved from
 * `app.js` with no behaviour change.
 */

const SESSION_TOKEN =
  typeof window === "undefined" || typeof window.location?.href !== "string"
    ? ""
    : (new URL(window.location.href).searchParams.get("t") ?? "");
const MODULE_SUFFIX = SESSION_TOKEN.length > 0 ? `?t=${encodeURIComponent(SESSION_TOKEN)}` : "";

const shell = await import(`../shell.js${MODULE_SUFFIX}`);
const header = await import(`./header.js${MODULE_SUFFIX}`);
const material = await import(`./material.js${MODULE_SUFFIX}`);
const math = await import(`../math.js${MODULE_SUFFIX}`);
const ui = await import(`../ui.js${MODULE_SUFFIX}`);
const estudar = await import(`../areas/estudar.js${MODULE_SUFFIX}`);
const biblioteca = await import(`../areas/biblioteca.js${MODULE_SUFFIX}`);
const aprofundar = await import(`../areas/aprofundar.js${MODULE_SUFFIX}`);
const concursos = await import(`../areas/concursos.js${MODULE_SUFFIX}`);
const idiomas = await import(`../areas/idiomas.js${MODULE_SUFFIX}`);
const percursos = await import(`../areas/percursos.js${MODULE_SUFFIX}`);
const revisoes = await import(`../areas/revisoes.js${MODULE_SUFFIX}`);
const progresso = await import(`../areas/progresso.js${MODULE_SUFFIX}`);
const caderno = await import(`../areas/caderno.js${MODULE_SUFFIX}`);
const inicio = await import(`../areas/inicio.js${MODULE_SUFFIX}`);
const config = await import(`../areas/config.js${MODULE_SUFFIX}`);

// The area renderers, moved to one module per area.
export const renderMapSvg = percursos.renderMapSvg;
export const renderDisciplines = percursos.renderDisciplines;
export const renderLibrary = biblioteca.renderLibrary;
export const renderProgress = progresso.renderProgress;
export const renderReviews = revisoes.renderReviews;
export const PROVAS_TABS = concursos.PROVAS_TABS;

// Concursos, the exam card and the configuration page.
export const provasTabFor = concursos.provasTabFor;
export const examCommand = concursos.examCommand;
export const renderExamForm = concursos.renderExamForm;
export const examRemainingMs = concursos.examRemainingMs;
export const examClockText = concursos.examClockText;
export const examHeaderText = concursos.examHeaderText;
export const updateExamHeader = concursos.updateExamHeader;
export const examLineCount = concursos.examLineCount;
export const reviewPrompt = concursos.reviewPrompt;
export const renderExamCard = concursos.renderExamCard;
export const renderExamReport = concursos.renderExamReport;
export const renderProvasView = concursos.renderProvasView;
export const modelGroups = config.modelGroups;
export const filterModelGroups = config.filterModelGroups;
export const renderModelPicker = config.renderModelPicker;
export const keyStatus = config.keyStatus;
export const renderKeyRow = config.renderKeyRow;
export const renderConfigArea = config.renderConfigArea;
export const modelChipLabel = config.modelChipLabel;

/**
 * Areas with no screen yet: the router paints the module's "em breve"
 * placeholder instead of asking the server for a view it does not have.
 */
const PLACEHOLDERS = {
  inicio,
  aprofundar,
  idiomas,
  caderno,
};

/** Menu ids whose payload comes from `GET /api/view/<area>`. */
const AREA_VIEWS = {
  // S-209 — the area opens on the bookshelf, not the old one-column list.
  biblioteca: "materials",
  percursos: "disciplines",
  progresso: "progress",
  revisoes: "reviews",
};

/** The area-level "construir" button goes to a plain `<button>`. */
function element(tag, className, text) {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text !== undefined) node.textContent = text;
  return node;
}

/**
 * S-256 — the human labels of the Atalhos strip, keyed by command family.
 * An action whose family is not here is not painted.
 */
export const AREA_ACTION_LABELS = Object.freeze({
  next: "Ver o próximo passo",
  routine: "Abrir a rotina",
  library: "Abrir a Biblioteca",
  coverage: "Ver a cobertura",
});

function commandFamily(command) {
  return (
    String(command ?? "")
      .trim()
      .replace(/^\/+/, "")
      .split(/\s+/u)[0] ?? ""
  );
}

function collectCommandFamilies(root) {
  const families = new Set();
  const visit = (node, inheritedHidden) => {
    if (node === null || node === undefined || typeof node !== "object") return;
    const hidden =
      inheritedHidden === true ||
      node.hidden === true ||
      (typeof node.getAttribute === "function" && node.getAttribute("hidden") !== null);
    if (!hidden && typeof node.getAttribute === "function") {
      const raw = node.getAttribute("data-command");
      if (typeof raw === "string" && raw.trim().length > 0) {
        const family = commandFamily(raw);
        if (family.length > 0) families.add(family);
      }
    }
    const children = node.children;
    if (children !== undefined && children !== null) {
      for (const child of Array.from(children)) visit(child, hidden);
    }
  };
  visit(root, false);
  return families;
}

function clearAreaActions(actions) {
  if (actions === null || actions === undefined || typeof actions.replaceChildren !== "function") return;
  actions.replaceChildren();
  actions.hidden = true;
  if (typeof actions.setAttribute === "function") actions.setAttribute("hidden", "");
}

/**
 * S-256 — the strip only keeps actions the area body does not already offer,
 * labels them from the single family map, and hides itself when empty.
 */
function paintAreaActions(actions, body, viewActions, onCommand) {
  if (actions === null || actions === undefined || typeof actions.replaceChildren !== "function") return;
  actions.replaceChildren();
  const doc = actions.ownerDocument ?? (typeof document === "undefined" ? globalThis.document : document);
  const bodyFamilies = collectCommandFamilies(body);
  const buttons = [];
  for (const action of Array.isArray(viewActions) ? viewActions : []) {
    if (action === null || typeof action !== "object" || typeof action.command !== "string") continue;
    const family = commandFamily(action.command);
    if (family.length === 0 || bodyFamilies.has(family)) continue;
    const label = AREA_ACTION_LABELS[family];
    if (typeof label !== "string" || label.length === 0) continue;
    const button = ui.button(doc, {
      label,
      kind: "secondary",
      className: "area-action",
      onClick: () => {
        if (typeof onCommand === "function") onCommand(action.command);
      },
    });
    if (typeof button.setAttribute === "function") button.setAttribute("data-command", family);
    buttons.push(button);
  }
  if (buttons.length === 0) {
    actions.hidden = true;
    if (typeof actions.setAttribute === "function") actions.setAttribute("hidden", "");
    return;
  }
  actions.hidden = false;
  if (typeof actions.removeAttribute === "function") actions.removeAttribute("hidden");
  const caption = doc.createElement("p");
  caption.className = "area-actions__caption";
  caption.textContent = "Atalhos";
  actions.append(caption, ...buttons);
}

/** S-256 — the not-found page is an unknown hash, never Estudar. */
function isKnownRoute(hash) {
  const raw = typeof hash === "string" ? hash : "";
  const withoutHash = raw.startsWith("#") ? raw.slice(1) : raw;
  const routePart = withoutHash.split("?")[0] ?? "";
  const parts = routePart.split("/").filter((part) => part.length > 0);
  const head = parts[0] ?? "";
  if (head.length === 0 || head === "provas") return true;
  return shell.MENU.some((entry) => entry.id === head);
}

/** Draws one `/api/view/<area>` payload with `textContent` only. */
export function renderAreaView(view, body, actions, onCommand, loadMap, options = {}) {
  body.replaceChildren();
  clearAreaActions(actions);
  if (view === null || typeof view !== "object") {
    body.append(element("p", "area-note", "vista indisponível."));
    return;
  }

  if (view.area === "disciplines") renderDisciplines(view, body, onCommand, loadMap);
  else if (view.area === "library" || view.area === "materials") renderLibrary(view, body, onCommand, options);
  else if (view.area === "progress") renderProgress(view, body, onCommand);
  else if (view.area === "reviews") renderReviews(view, body, onCommand);
  else body.append(element("p", "area-note", "vista desconhecida."));

  paintAreaActions(actions, body, view.actions, onCommand);
}

export const SESSION_HASH = "#/concursos/sessao";

/** S-194 — "voltar para Concursos" leaves the session running and shows its overview. */
export const CONCURSOS_HASH = "#/concursos";

/** True while the page is showing the session pane rather than an area. */
export function isSessionHash(hash) {
  return typeof hash === "string" && hash.startsWith(SESSION_HASH);
}

/**
 * S-194 — a diagnostic training and a simulated exam belong to Concursos, not
 * to Estudar. The conversation pane stays the one place turns happen; only the
 * menu highlight, the header and the hash change. A study session is Estudar.
 */
export function sessionLocation(view) {
  const mode = view !== null && typeof view === "object" ? view.mode : null;
  if (mode === "diagnostic") {
    return { area: "concursos", header: "Concursos › Treino diagnóstico", hash: SESSION_HASH };
  }
  if (mode === "simulation") {
    return { area: "concursos", header: "Concursos › Simulado", hash: SESSION_HASH };
  }
  return { area: "estudar", header: "Estudar", hash: "#/estudar" };
}

/** Inserts `node` immediately before `reference`, with or without `before()`. */
function placeBefore(reference, node) {
  if (typeof reference.before === "function") {
    reference.before(node);
    return;
  }
  const parent = reference.parentNode;
  if (parent !== null && parent !== undefined) {
    if (typeof parent.insertBefore === "function") parent.insertBefore(node, reference);
    else if (typeof parent.appendChild === "function") parent.appendChild(node);
  }
}

/** Creates the pinned-question host and the scan-card host before the form. */
export function mountStudyHosts(runtime) {
  const { document, form } = runtime;
  // S-184 — the pinned question (and the Gate summary) live above the input.
  const studyHost = document.createElement("section");
  studyHost.id = "study-current";
  studyHost.setAttribute("aria-label", "pergunta em aberto");
  studyHost.hidden = true;
  placeBefore(form, studyHost);

  // S-203 — the scanned transcription card lives beside the pinned question, so
  // the learner confirms, edits or discards it without typing a command.
  const scanHost = document.createElement("section");
  scanHost.id = "scan-pending";
  scanHost.className = "scan-pending";
  scanHost.setAttribute("aria-label", "transcrição digitalizada");
  scanHost.hidden = true;
  placeBefore(form, scanHost);

  runtime.studyHost = studyHost;
  runtime.scanHost = scanHost;
  return { studyHost, scanHost };
}

/**
 * Mounts the router: area panels, hash routing, session pane, exam card, study
 * refresh and the terminal's scan card. Returns the controller, or null when
 * the area skeleton is absent (as the old `boot()` did).
 */
export function createRouter(runtime) {
  const { document, window, token } = runtime;
  const form = runtime.form;

  // S-250 — one coalesced poll per state change: concurrent refreshes share the
  // in-flight study.current / exam.current answer, and a 409 on exam.current is
  // remembered as "no exam" until an exam event arrives.
  const baseFetchForViews =
    typeof runtime.fetch === "function" ? runtime.fetch.bind(runtime) : (input, init) => fetch(input, init);
  const tokenHeaders = { headers: { "X-Learning-OS-Token": token } };
  const responseFacade = (promise) =>
    Promise.resolve(promise).then((response) => {
      let jsonPromise = null;
      let textPromise = null;
      return {
        ok: response?.ok === true,
        status: Number(response?.status) || 0,
        json: () => {
          if (jsonPromise === null) {
            jsonPromise = Promise.resolve().then(() => (typeof response?.json === "function" ? response.json() : null));
          }
          return jsonPromise;
        },
        text: () => {
          if (textPromise === null) {
            textPromise = Promise.resolve().then(() =>
              typeof response?.text === "function" ? response.text() : JSON.stringify({}),
            );
          }
          return textPromise;
        },
      };
    });
  let sharedStudyInFlight = null;
  let sharedExamInFlight = null;
  let examNoExam = false;
  const syntheticResponse = (status, payload) =>
    responseFacade(
      Promise.resolve({
        ok: false,
        status,
        json: async () => payload,
        text: async () => JSON.stringify(payload),
      }),
    );
  const requestStudyCurrent = (input = "/api/view/study.current", init = tokenHeaders) => {
    if (sharedStudyInFlight !== null) return sharedStudyInFlight;
    sharedStudyInFlight = responseFacade(baseFetchForViews(input, init)).finally(() => {
      sharedStudyInFlight = null;
    });
    return sharedStudyInFlight;
  };
  const requestExamCurrent = () => {
    if (examNoExam) return syntheticResponse(409, {});
    if (sharedExamInFlight !== null) return sharedExamInFlight;
    sharedExamInFlight = responseFacade(baseFetchForViews("/api/view/exam.current", tokenHeaders))
      .then((response) => {
        if (response.status === 409) examNoExam = true;
        return response;
      })
      .finally(() => {
        sharedExamInFlight = null;
      });
    return sharedExamInFlight;
  };
  const noteExamEvent = () => {
    examNoExam = false;
  };
  runtime.noteExamEvent = noteExamEvent;
  runtime.fetch = (input, init) => {
    const rawUrl =
      typeof input === "string"
        ? input
        : typeof input?.url === "string"
          ? input.url
          : typeof input?.href === "string"
            ? input.href
            : "";
    let path = rawUrl;
    try {
      path = new URL(rawUrl, "http://127.0.0.1").pathname;
    } catch {
      // Keep the raw string when it is not a parseable URL.
    }
    if (path === "/api/view/study.current") return requestStudyCurrent(input, init);
    return baseFetchForViews(input, init);
  };

  let lastExamId = null;
  let examQuestionIndex = 0;
  let examClockTimer = null;
  let examRecord = null;
  let examReportShown = false;

  runtime.scanning = false;
  runtime.awaitingScan = false;
  runtime.scanAreaHost = null;

  // S-243 — one quiet line under the Estudar screen when reviews are due.
  let dueLineHost = null;
  let dueCount = 0;
  let dueRequest = 0;
  if (document !== null && document !== undefined && typeof document.createElement === "function") {
    dueLineHost = document.createElement("p");
    dueLineHost.className = "estudar-due-line";
    dueLineHost.hidden = true;
    const parent = runtime.conversation?.parentNode ?? null;
    if (parent !== null && typeof parent.insertBefore === "function") {
      parent.insertBefore(dueLineHost, runtime.conversation);
    } else if (parent !== null && typeof parent.append === "function") {
      parent.append(dueLineHost);
    }
  }
  const renderDueLine = () => {
    if (dueLineHost === null) return;
    const visible =
      runtime.currentArea === "estudar" &&
      dueCount > 0 &&
      runtime.conversation !== null &&
      runtime.conversation !== undefined &&
      runtime.conversation.hidden !== true;
    dueLineHost.hidden = !visible;
    if (typeof dueLineHost.replaceChildren === "function") dueLineHost.replaceChildren();
    if (!visible) return;
    const text = document.createElement("span");
    text.className = "estudar-due-text";
    text.textContent = dueCount === 1 ? "1 revisão esperando" : `${dueCount} revisões esperando`;
    const sep = document.createElement("span");
    sep.className = "sep";
    sep.textContent = " · ";
    const link = document.createElement("a");
    link.className = "estudar-due-link";
    link.textContent = "ver revisões";
    link.href = "#/revisoes";
    if (typeof link.setAttribute === "function") link.setAttribute("href", "#/revisoes");
    if (typeof link.addEventListener === "function") {
      link.addEventListener("click", () => {
        try {
          if (window.location.hash !== "#/revisoes") {
            window.location.hash = "#/revisoes";
            if (typeof window.dispatchEvent === "function") window.dispatchEvent({ type: "hashchange" });
          }
        } catch {
          // The link keeps its href even when dispatch is unavailable.
        }
      });
    }
    if (typeof dueLineHost.append === "function") dueLineHost.append(text, sep, link);
  };
  const setDueCount = (value) => {
    const number = typeof value === "number" && Number.isFinite(value) ? Math.max(0, Math.trunc(value)) : 0;
    dueCount = number;
    renderDueLine();
  };
  runtime.setEstudarDueCount = setDueCount;
  const refreshDueReviews = async () => {
    const request = ++dueRequest;
    try {
      const response = await fetch("/api/view/reviews", {
        headers: { "X-Learning-OS-Token": token },
      });
      if (request !== dueRequest || !response.ok) return;
      const view = await response.json();
      if (request !== dueRequest) return;
      if (view !== null && typeof view === "object" && Array.isArray(view.due)) setDueCount(view.due.length);
    } catch {
      // The line is optional; a failed request never blocks Estudar.
    }
  };
  runtime.refreshEstudarDue = refreshDueReviews;

  const showScanCard = (text) => {
    const mount = runtime.currentArea === "caderno" ? document.createElement("section") : runtime.scanHost;
    if (runtime.currentArea === "caderno") {
      if (runtime.scanAreaHost !== null && typeof runtime.scanAreaHost.remove === "function") {
        runtime.scanAreaHost.remove();
      }
      runtime.scanAreaHost = mount;
      mount.className = "scan-pending caderno-scan-pending";
      runtime.areaBody.prepend(mount);
    }
    caderno.renderScanCard(mount, { text }, document, (command) => {
      mount.replaceChildren();
      mount.hidden = true;
      void runtime.send(command);
    });
    mount.hidden = false;
  };
  runtime.showScanCard = showScanCard;

  const scan = async () => {
    if (runtime.scanning) return;
    runtime.scanning = true;
    runtime.awaitingScan = true;
    try {
      const response = await fetch("/api/scan", {
        method: "POST",
        headers: { "X-Learning-OS-Token": token },
      });
      if (!response.ok) {
        runtime.awaitingScan = false;
        const body = await response.json().catch(() => null);
        const detail =
          body !== null && typeof body === "object" && typeof body.error === "string"
            ? body.error
            : `digitalização ${response.status}`;
        if (response.status === 503) runtime.setConnection("Pi encerrou");
        runtime.notifyLocally(detail, "error");
        return;
      }
      runtime.notifyLocally("página digitalizada; confira a transcrição abaixo", "info");
    } catch (error) {
      runtime.awaitingScan = false;
      runtime.notifyLocally(`falha ao digitalizar: ${String(error)}`, "error");
    } finally {
      runtime.scanning = false;
    }
  };

  const composerExtras = estudar.renderComposerExtras(document, { onScan: () => void scan() });
  const submitNode = typeof form.querySelector === "function" ? form.querySelector("button") : null;
  if (submitNode !== null && typeof form.insertBefore === "function") {
    form.insertBefore(composerExtras.element, submitNode);
  } else {
    form.append(composerExtras.element);
  }

  const loadScanner = async () => {
    try {
      const response = await fetch("/api/scan", { headers: { "X-Learning-OS-Token": token } });
      composerExtras.setScanEnabled(response.ok);
    } catch {
      composerExtras.setScanEnabled(false);
    }
  };
  runtime.loadScanner = loadScanner;

  // S-142 — the menu and the area panel already exist in index.html; the
  // router only paints them. The three columns are CSS, not DOM creation.
  const menu = document.getElementById("menu");
  const areaPanel = document.getElementById("area-view");
  const areaHeading = document.getElementById("area-title");
  const areaBody = document.getElementById("area-body");
  const areaActions = document.getElementById("area-actions");
  if (areaPanel === null || areaHeading === null || areaBody === null || areaActions === null) return null;
  if (menu !== null) shell.markActiveMenu(menu, null);

  runtime.menu = menu;
  runtime.areaPanel = areaPanel;
  runtime.areaHeading = areaHeading;
  runtime.areaBody = areaBody;
  runtime.areaActions = areaActions;

  /** S-268 — re-apply the side column rule once the area body is painted. */
  const applyContextVisibility = (area = runtime.currentArea) => {
    if (typeof runtime.contextColumn?.apply === "function") runtime.contextColumn.apply(area);
  };

  // S-220 — the area's optional stylesheet is a tokenised `<link>`; the link is
  // removed when another area opens. Probing the URL keeps a missing file from
  // leaving a broken stylesheet in the head.
  let areaStyleRequest = 0;
  let areaStyleArea = null;
  let areaStyleLink = null;

  const removeAreaStylesheet = () => {
    if (areaStyleLink === null) return;
    if (typeof areaStyleLink.remove === "function") areaStyleLink.remove();
    else if (areaStyleLink.parentNode !== null && areaStyleLink.parentNode !== undefined) {
      areaStyleLink.parentNode.removeChild?.(areaStyleLink);
    }
    areaStyleLink = null;
  };

  const setAreaStylesheet = (area) => {
    if (area === areaStyleArea) return;
    areaStyleArea = area;
    const request = ++areaStyleRequest;
    removeAreaStylesheet();
    if (typeof area !== "string" || area.length === 0) return;
    const href = `/areas/${encodeURIComponent(area)}.css?t=${encodeURIComponent(token)}`;
    void (async () => {
      try {
        const response = await fetch(href);
        if (!response.ok || request !== areaStyleRequest) return;
        const link = document.createElement("link");
        link.rel = "stylesheet";
        link.href = href;
        link.setAttribute("rel", "stylesheet");
        link.setAttribute("href", href);
        link.setAttribute("data-area", area);
        if (typeof link.addEventListener === "function") {
          link.addEventListener("error", () => {
            if (areaStyleLink === link) removeAreaStylesheet();
          });
        }
        const head = document.head ?? document.documentElement;
        head.append(link);
        areaStyleLink = link;
      } catch {
        // A missing stylesheet is optional: the area keeps the shared styles.
      }
    })();
  };
  runtime.setAreaStylesheet = setAreaStylesheet;

  const showConversation = () => {
    setAreaStylesheet("estudar");
    areaPanel.hidden = true;
    runtime.conversation.hidden = false;
    form.hidden = runtime.conversation.classList.contains("exam-active");
    if (runtime.footerElement !== null && runtime.footerElement !== undefined) runtime.footerElement.hidden = false;
    runtime.commandToggle.hidden = true;
    runtime.commandBar.close();
    runtime.commandToggle.setAttribute("aria-expanded", "false");
    if (menu !== null) shell.markActiveMenu(menu, "estudar");
    runtime.currentArea = "estudar";
    runtime.sessionCrumb.hidden = true;
    runtime.backToConcursos.hidden = false;
    // S-194 — a training keeps running under Concursos; Estudar offers the card.
    if (runtime.activeSessionView !== null) showContinueTraining(runtime.activeSessionView);
    runtime.renderWidget();
    runtime.renderContext();
    // S-211 — the picker when nothing is open, the side column when a material is.
    if (runtime.studyMaterialId === null) {
      runtime.materialSideHost.hidden = true;
      runtime.materialSideHost.replaceChildren();
      void runtime.refreshEstudarHome();
    } else {
      runtime.materialHomeHost.hidden = true;
      void runtime.refreshMaterialSide();
    }
    if (typeof runtime.setSwitchMaterialVisible === "function") {
      runtime.setSwitchMaterialVisible(runtime.studyMaterialId !== null);
    }
    if (runtime.studyMaterialId === null && typeof runtime.setEstudarPlanChip === "function") {
      runtime.setEstudarPlanChip(false);
    }
    renderDueLine();
    void refreshDueReviews();
    applyContextVisibility("estudar");
    runtime.setConnection("conectado");
  };
  runtime.showConversation = showConversation;

  /**
   * S-194 — the session pane: the same conversation column, but Concursos owns
   * the menu highlight, the header and the hash. Turns still happen here.
   */
  const showSessionChrome = (view) => {
    const location = sessionLocation(view);
    setAreaStylesheet(location.area);
    areaPanel.hidden = true;
    runtime.conversation.hidden = false;
    form.hidden = view.mode === "simulation" || runtime.conversation.classList.contains("exam-active");
    if (runtime.footerElement !== null && runtime.footerElement !== undefined) runtime.footerElement.hidden = false;
    runtime.commandToggle.hidden = true;
    runtime.commandBar.close();
    runtime.commandToggle.setAttribute("aria-expanded", "false");
    if (menu !== null) shell.markActiveMenu(menu, location.area);
    runtime.currentArea = location.area;
    renderDueLine();
    runtime.sessionCrumbLabel.textContent = location.header;
    runtime.backToConcursos.hidden = false;
    runtime.sessionCrumb.hidden = false;
    runtime.renderWidget();
    runtime.renderContext();
    runtime.setConnection("conectado");
    applyContextVisibility(location.area);
    if (window.location.hash !== location.hash && !runtime.sessionDetached) window.location.hash = location.hash;
  };
  runtime.showSessionChrome = showSessionChrome;

  /** S-194 — back to the session pane, keeping the session running. */
  const resumeSession = (view) => {
    runtime.sessionDetached = false;
    window.location.hash = SESSION_HASH;
    showSessionChrome(view);
    noteExamEvent();
    void refreshStudy();
    void refreshExam();
  };

  /** S-194 — the card that keeps the session reachable after it was left. */
  const showContinueTraining = (view) => {
    if (view === null || typeof view !== "object") return;
    concursos.renderContinueTraining(view, runtime.studyHost, document, {
      resume: () => resumeSession(view),
    });
    runtime.studyHost.hidden = false;
  };

  /**
   * S-184 — the page reads `study.current` after every change. During a closed
   * attempt (or `Vary`) the item is pinned with its options; at `Gate` the
   * S-145 end screen replaces it. A reading error only hides the host: the
   * chat keeps working with whatever Pi already sent.
   */
  let studyRefreshPromise = null;
  const performStudyRefresh = async () => {
    const hasPages = typeof runtime.refreshStudyPages === "function";
    const studyPromise = hasPages ? requestStudyCurrent() : null;
    if (studyPromise !== null) void studyPromise.catch(() => undefined);
    const pagesPromise = hasPages ? Promise.resolve().then(() => runtime.refreshStudyPages()) : Promise.resolve();
    const core = (async () => {
      try {
        // S-186: a diagnostic training is pinned here too, like an S-184 item.
        const diagnosticResponse = await requestExamCurrent();
        if (diagnosticResponse.ok) {
          const diagnosticView = await diagnosticResponse.json();
          if (
            diagnosticView !== null &&
            typeof diagnosticView === "object" &&
            diagnosticView.mode === "diagnostic" &&
            typeof diagnosticView.examId === "string"
          ) {
            runtime.session.observeSession(diagnosticView);
            if (runtime.session.sessionIsIdle(diagnosticView)) {
              // S-192 — a day-old training is not "being studied" on every area:
              // the side panel offers retomar/encerrar instead of a pinned prompt.
              runtime.idleSessionView = diagnosticView;
              runtime.activeSessionView = null;
              runtime.studyActive = false;
              runtime.studyHost.hidden = true;
              runtime.studyHost.replaceChildren();
              runtime.render();
              return;
            }
            if (runtime.idleSessionView !== null) {
              runtime.idleSessionView = null;
              runtime.renderContext();
            }
            // S-194 — a training belongs to Concursos. Estudar and the overview
            // show the "continuar treino" card instead of the pinned question.
            runtime.activeSessionView = diagnosticView;
            if (runtime.sessionDetached) {
              runtime.studyActive = false;
              showContinueTraining(diagnosticView);
              runtime.renderWidget();
              return;
            }
            showSessionChrome(diagnosticView);
            estudar.renderDiagnosticPinned(
              diagnosticView,
              runtime.studyHost,
              document,
              (command) => void runtime.send(command),
              {
                figureUrl: (assetId) => runtime.sourceUrl(`/api/figure/${encodeURIComponent(assetId)}`),
                pageUrl: (sourceId, page) =>
                  runtime.sourceUrl(`/api/source/${encodeURIComponent(sourceId)}/page/${encodeURIComponent(page)}.png`),
              },
            );
            runtime.studyHost.hidden = false;
            runtime.studyActive = true;
            runtime.renderWidget();
            return;
          }
        }
        if (runtime.activeSessionView !== null && runtime.activeSessionView.mode === "diagnostic") {
          runtime.activeSessionView = null;
          runtime.sessionDetached = false;
        }
        const response = studyPromise !== null ? await studyPromise : await requestStudyCurrent();
        if (!response.ok) {
          runtime.studyActive = false;
          runtime.studyHost.hidden = true;
          runtime.studyHost.replaceChildren();
          runtime.renderWidget();
          return;
        }
        const view = await response.json();
        if (runtime.idleSessionView !== null) {
          runtime.idleSessionView = null;
          runtime.renderContext();
        }
        if (view !== null && typeof view === "object" && view.phase === "Gate" && view.fim !== null) {
          if (view.fim.visible === true) {
            estudar.renderFim(view.fim, runtime.studyHost, document, (command) => void runtime.send(command));
            runtime.studyHost.hidden = false;
            runtime.studyActive = false;
            runtime.renderWidget();
            return;
          }
        }
        if (view !== null && typeof view === "object" && (view.phase === "ClosedAttempt" || view.phase === "Vary")) {
          estudar.renderPinnedItem(view, runtime.studyHost, document, (letter) => void runtime.send(letter));
          runtime.studyActive = true;
          runtime.renderWidget();
          for (const node of runtime.studyHost.querySelectorAll(".study-pinned-prompt, .study-option")) {
            const text = node.textContent;
            if (typeof text === "string" && text.includes("$")) {
              node.replaceChildren(math.renderMath(text, document));
            }
          }
          return;
        }
        runtime.studyActive = false;
        runtime.studyHost.hidden = true;
        runtime.studyHost.replaceChildren();
        runtime.renderWidget();
      } catch {
        runtime.studyActive = false;
        runtime.studyHost.hidden = true;
        runtime.studyHost.replaceChildren();
        runtime.renderWidget();
      }
    })();
    try {
      await core;
    } finally {
      try {
        await pagesPromise;
      } catch {
        // The optional page column never blocks the conversation refresh.
      }
    }
  };
  const refreshStudy = () => {
    if (studyRefreshPromise !== null) return studyRefreshPromise;
    studyRefreshPromise = performStudyRefresh().finally(() => {
      studyRefreshPromise = null;
    });
    return studyRefreshPromise;
  };
  runtime.refreshStudy = refreshStudy;
  runtime.refreshStudyCore = refreshStudy;

  const loadMap = async (courseId, container, onCommand) => {
    try {
      const response = await fetch(`/api/view/map?course=${encodeURIComponent(courseId)}`, {
        headers: { "X-Learning-OS-Token": token },
      });
      if (!response.ok) throw new Error(`mapa ${response.status}`);
      const payload = await response.json();
      container.replaceChildren(renderMapSvg(payload.layout, document, onCommand));
    } catch (error) {
      container.replaceChildren(element("p", "area-note", `mapa indisponível: ${String(error)}`));
    }
  };

  /** S-132: the Configuração area is client-side; `/api/view` has no `config`. */
  const showConfigArea = async () => {
    try {
      const [catalogView, featuresView] = await Promise.all([
        runtime.header.loadCatalog(),
        runtime.header.loadFeatures(),
      ]);
      runtime.catalog = catalogView;
      runtime.header.updateModelChip();
      renderConfigArea(
        {
          ...catalogView,
          features: Array.isArray(featuresView.features) ? featuresView.features : [],
        },
        runtime.areaBody,
        document,
        {
          model: {
            apply: async (choice) => {
              const result = await runtime.header.configRequest("/api/config/model", "POST", choice);
              await runtime.header.refreshCatalog();
              return result;
            },
          },
          key: {
            save: (provider, value) =>
              runtime.header.configRequest("/api/config/key", "POST", { provider, key: value }),
            remove: (provider) => runtime.header.configRequest("/api/config/key", "DELETE", { provider }),
          },
          feature: {
            set: (feature, enabled) =>
              runtime.header.configRequest("/api/config/features", "POST", { key: feature, enabled }),
          },
        },
      );
    } catch (error) {
      runtime.areaBody.replaceChildren(
        areaError(`falha ao carregar a configuração: ${String(error)}`, () => void showArea("config")),
      );
    }
  };

  /** S-133: the tab bar and every payload come from `/api/view/provas.<tab>`. */
  const showProvasArea = async (viewId, id) => {
    setAreaStylesheet("concursos");
    runtime.conversation.hidden = true;
    runtime.areaPanel.hidden = false;
    runtime.areaHeading.textContent = "Concursos";
    runtime.areaBody.replaceChildren(loadingFor(() => void showProvasArea(viewId, id)));
    clearAreaActions(runtime.areaActions);
    if (menu !== null) shell.markActiveMenu(menu, "concursos");
    runtime.currentArea = "concursos";
    runtime.renderContext();
    const query = typeof id === "string" && id.length > 0 ? `?id=${encodeURIComponent(id)}` : "";
    try {
      const response = await fetch(`/api/view/${encodeURIComponent(viewId)}${query}`, {
        headers: { "X-Learning-OS-Token": token },
      });
      if (!response.ok) throw new Error(`vista ${response.status}`);
      const view = await response.json();
      const scratchActions = document.createElement("div");
      renderProvasView(view, runtime.areaBody, scratchActions, document, {
        open: (nextView, nextId) => void showProvasArea(nextView, nextId),
        onCommand: (command) => void runtime.send(command),
        figureUrl: (assetId) => runtime.sourceUrl(`/api/figure/${encodeURIComponent(assetId)}`),
      });
      // S-194 — a running session stays reachable from the overview.
      if (runtime.activeSessionView !== null) {
        const cardHost = document.createElement("div");
        cardHost.className = "continue-training-host";
        concursos.renderContinueTraining(runtime.activeSessionView, cardHost, document, {
          resume: () => resumeSession(runtime.activeSessionView),
        });
        runtime.areaBody.prepend(cardHost);
      }
      paintAreaActions(runtime.areaActions, runtime.areaBody, view?.actions, (command) => void runtime.send(command));
    } catch (error) {
      runtime.areaBody.replaceChildren(
        areaError(`falha ao carregar a área: ${String(error)}`, () => void showProvasArea(viewId, id)),
      );
    } finally {
      applyContextVisibility("concursos");
    }
  };

  /**
   * S-134 — the conversation area follows the live exam. Every SSE update and
   * the local clock refresh from `/api/view/exam.current`; after submission the
   * route answers 409 and the same host shows the stored report.
   */
  const clearExamClock = () => {
    if (examClockTimer !== null) clearInterval(examClockTimer);
    examClockTimer = null;
  };

  const hideExamCard = () => {
    clearExamClock();
    examRecord = null;
    runtime.examActive = false;
    runtime.examHost.replaceChildren();
    runtime.examHost.hidden = true;
    runtime.conversation.classList.remove("exam-active");
    form.hidden = runtime.currentArea !== "estudar";
    runtime.renderWidget();
  };

  const showExamCard = (view) => {
    // S-186 — a diagnostic training is pinned by Estudar, not drawn as a
    // timed simulation card.
    if (view.mode === "diagnostic") {
      hideExamCard();
      return;
    }
    // S-192 — an exam with no activity for 12 h is a leftover, not a running
    // simulation; the side panel offers retomar/encerrar instead.
    runtime.session.observeSession(view);
    if (runtime.session.sessionIsIdle(view)) {
      runtime.idleSessionView = view;
      hideExamCard();
      runtime.render();
      return;
    }
    if (runtime.idleSessionView !== null) {
      runtime.idleSessionView = null;
      runtime.renderContext();
    }
    // A refresh for the same question must not replace the card: the learner
    // may be halfway through a discursive answer.
    if (examRecord !== null && lastExamId === view.examId && examQuestionIndex === view.index) {
      updateExamHeader(examRecord, view);
      return;
    }
    lastExamId = view.examId;
    examQuestionIndex = view.index;
    examReportShown = false;
    runtime.examActive = true;
    runtime.examHost.hidden = false;
    runtime.conversation.classList.add("exam-active");
    form.hidden = true;
    runtime.renderWidget();
    examRecord = renderExamCard(runtime.examHost, view, document, {
      onInput: (text) => {
        void runtime.send(text);
        // The harness records the answer asynchronously; one delayed refresh
        // moves the card to the next question even if no SSE frame arrives.
        setTimeout(() => void refreshExam(), 400);
      },
      confirm: (text) => window.confirm(text),
      figureUrl: (assetId) => runtime.sourceUrl(`/api/figure/${encodeURIComponent(assetId)}`),
    });
    clearExamClock();
    const tick = () => updateExamHeader(examRecord, view);
    examClockTimer = setInterval(tick, 1000);
    tick();
  };

  const showExamReport = (report) => {
    clearExamClock();
    examRecord = null;
    examReportShown = true;
    runtime.examActive = false;
    runtime.examHost.hidden = false;
    runtime.conversation.classList.remove("exam-active");
    form.hidden = runtime.currentArea !== "estudar";
    renderExamReport(runtime.examHost, report, document, {
      onInput: (text) => void runtime.send(text),
      open: (viewId) => void showProvasArea(viewId),
    });
  };

  let examRefreshPromise = null;
  const performExamRefresh = async () => {
    try {
      const response = await requestExamCurrent();
      if (response.ok) {
        const view = await response.json();
        if (view !== null && typeof view === "object" && typeof view.examId === "string") {
          // S-194 — a simulation lives under Concursos; the overview and Estudar
          // offer "continuar treino" instead of the timed card.
          if (view.mode === "simulation") {
            runtime.activeSessionView = view;
            if (runtime.sessionDetached) {
              hideExamCard();
              showContinueTraining(view);
              return;
            }
            showSessionChrome(view);
          }
          showExamCard(view);
          return;
        }
        if (runtime.activeSessionView !== null && runtime.activeSessionView.mode === "simulation") {
          runtime.activeSessionView = null;
          runtime.sessionDetached = false;
        }
        hideExamCard();
        return;
      }
      if (response.status === 409 && lastExamId !== null) {
        if (examReportShown) return;
        const stored = await fetch(`/api/view/provas.simulado?id=${encodeURIComponent(lastExamId)}`, {
          headers: { "X-Learning-OS-Token": token },
        });
        if (stored.ok) {
          const payload = await stored.json();
          if (
            payload !== null &&
            typeof payload === "object" &&
            payload.result !== null &&
            payload.result !== undefined
          ) {
            showExamReport(payload.result);
            return;
          }
        }
      }
      hideExamCard();
    } catch {
      hideExamCard();
    }
  };
  const refreshExam = (options = null) => {
    if (options === true || (options !== null && typeof options === "object" && options.examEvent === true)) {
      noteExamEvent();
    }
    if (examRefreshPromise !== null) return examRefreshPromise;
    examRefreshPromise = performExamRefresh().finally(() => {
      examRefreshPromise = null;
    });
    return examRefreshPromise;
  };
  runtime.refreshExam = refreshExam;

  /** The loading row every area starts with; it becomes an error with retry. */
  const loadingFor = (retry) => ui.loading(document, { onRetry: retry });

  /** A failed area keeps a retry button instead of only an error string. */
  const areaError = (message, retry) => {
    const again = ui.button(document, { label: "tentar de novo", kind: "primary", onClick: retry });
    return ui.notice(document, {
      kind: "warning",
      title: "falha ao carregar a área",
      text: message,
      action: again,
    });
  };

  /**
   * S-209 — `#/biblioteca` asks for the `materials` shelf. A server built before
   * that view only knows `library`, so the fallback keeps the area usable.
   */
  const fetchView = async (viewArea) => {
    const response = await fetch(`/api/view/${encodeURIComponent(viewArea)}`, {
      headers: { "X-Learning-OS-Token": token },
    });
    if (response.status !== 404 || viewArea !== "materials") return response;
    return fetch("/api/view/library", { headers: { "X-Learning-OS-Token": token } });
  };

  /** S-243 — Biblioteca's Estudar buttons open the material through S-211 then send the chapter command. */
  const openFromBiblioteca = (sourceId, command) => {
    void (async () => {
      if (typeof runtime.openMaterialId === "function") {
        await runtime.openMaterialId(sourceId);
        if (typeof command === "string" && command.trim().length > 0) await runtime.send(command);
        return;
      }
      try {
        window.location.hash = `#/estudar/${encodeURIComponent(String(sourceId ?? ""))}`;
      } catch {
        // Navigation is display state only.
      }
    })();
  };

  const showArea = async (area) => {
    // S-203 — the scanned transcription card belongs to the area that asked for
    // it; leaving that area drops it.
    if (area !== "caderno" && runtime.scanAreaHost !== null) {
      if (typeof runtime.scanAreaHost.remove === "function") runtime.scanAreaHost.remove();
      runtime.scanAreaHost = null;
    }
    // S-211 — the home cards, the material side column and its header crumb are
    // Estudar's.
    if (area !== "estudar") {
      runtime.materialHomeHost.hidden = true;
      runtime.materialSideHost.hidden = true;
      runtime.sessionCrumb.hidden = true;
      runtime.backToConcursos.hidden = false;
      if (typeof runtime.setSwitchMaterialVisible === "function") runtime.setSwitchMaterialVisible(false);
      if (typeof runtime.setEstudarPlanChip === "function") runtime.setEstudarPlanChip(false);
    }
    // S-194 — leaving the session pane for an area keeps the session running
    // behind the "continuar treino" card.
    if (runtime.activeSessionView !== null && !isSessionHash(window.location.hash)) runtime.sessionDetached = true;
    if (area === "estudar") {
      showConversation();
      return;
    }
    setAreaStylesheet(area);
    const label = shell.MENU.find((entry) => entry.id === area)?.label ?? area;
    runtime.areaView = null;
    runtime.conversation.hidden = true;
    runtime.areaPanel.hidden = false;
    // S-187 — the composer is Estudar's; other areas ask for a command only
    // through the header's "/" button.
    form.hidden = true;
    if (runtime.footerElement !== null && runtime.footerElement !== undefined) runtime.footerElement.hidden = true;
    runtime.commandToggle.hidden = true;
    runtime.commandBar.close();
    runtime.commandToggle.setAttribute("aria-expanded", "false");
    runtime.areaHeading.textContent = label;
    runtime.areaBody.replaceChildren(loadingFor(() => void showArea(area)));
    clearAreaActions(runtime.areaActions);
    if (menu !== null) shell.markActiveMenu(menu, area);
    runtime.currentArea = area;
    renderDueLine();
    runtime.renderWidget();
    runtime.renderContext();
    if (area === "config") {
      await showConfigArea();
      applyContextVisibility("config");
      return;
    }
    if (area === "concursos") {
      await showProvasArea("provas.perfis");
      return;
    }
    if (area === "caderno") {
      // S-203 — the page's scan button uses the same card and transcript flow as
      // the Estudar composer, so the area cannot end in a command hint.
      caderno.render(runtime.areaBody, document, { onScan: () => void scan() });
      applyContextVisibility("caderno");
      return;
    }
    const placeholder = PLACEHOLDERS[area];
    if (placeholder !== undefined) {
      placeholder.render(runtime.areaBody, document);
      applyContextVisibility(area);
      return;
    }
    const viewArea = AREA_VIEWS[area] ?? area;
    try {
      const response = await fetchView(viewArea);
      if (!response.ok) throw new Error(`vista ${response.status}`);
      const view = await response.json();
      runtime.areaView = view;
      renderAreaView(view, runtime.areaBody, runtime.areaActions, (command) => void runtime.send(command), loadMap, {
        status: runtime.state.status,
        onCancel: () => void runtime.abortRun(),
        // S-209 — `#/biblioteca/<sourceId>` opens that material's page.
        materialId: biblioteca.materialIdFromHash(window.location.hash),
        figureUrl: (assetId) => runtime.sourceUrl(`/api/figure/${encodeURIComponent(assetId)}`),
        openMaterial: openFromBiblioteca,
      });
    } catch (error) {
      runtime.areaBody.replaceChildren(areaError(String(error), () => void showArea(area)));
    } finally {
      applyContextVisibility(area);
    }
  };
  runtime.showArea = showArea;

  /** S-256 — an unknown hash paints a not-found page instead of falling into Estudar. */
  const paintNotFound = () => {
    setAreaStylesheet("");
    runtime.areaView = null;
    runtime.conversation.hidden = true;
    runtime.areaPanel.hidden = false;
    form.hidden = true;
    if (runtime.footerElement !== null && runtime.footerElement !== undefined) runtime.footerElement.hidden = true;
    if (runtime.commandBar !== null && runtime.commandBar !== undefined) runtime.commandBar.close();
    if (runtime.commandToggle !== null && runtime.commandToggle !== undefined) {
      runtime.commandToggle.hidden = true;
      runtime.commandToggle.setAttribute("aria-expanded", "false");
    }
    if (runtime.materialHomeHost !== null && runtime.materialHomeHost !== undefined)
      runtime.materialHomeHost.hidden = true;
    if (runtime.materialSideHost !== null && runtime.materialSideHost !== undefined)
      runtime.materialSideHost.hidden = true;
    if (runtime.sessionCrumb !== null && runtime.sessionCrumb !== undefined) runtime.sessionCrumb.hidden = true;
    if (runtime.backToConcursos !== null && runtime.backToConcursos !== undefined)
      runtime.backToConcursos.hidden = true;
    if (typeof runtime.setSwitchMaterialVisible === "function") runtime.setSwitchMaterialVisible(false);
    if (typeof runtime.setEstudarPlanChip === "function") runtime.setEstudarPlanChip(false);
    runtime.areaHeading.textContent = "Página não encontrada";
    clearAreaActions(runtime.areaActions);

    const section = document.createElement("section");
    section.className = "not-found";
    const sentence = document.createElement("p");
    sentence.className = "not-found__text";
    sentence.textContent = "Esse endereço não existe no Learning_OS.";
    const link = document.createElement("a");
    link.className = "area-action not-found__link";
    link.href = "#/inicio";
    link.setAttribute("href", "#/inicio");
    link.textContent = "Ir para o Início";
    link.addEventListener("click", (event) => {
      if (typeof event?.preventDefault === "function") event.preventDefault();
      try {
        if (window.location.hash !== "#/inicio") {
          window.location.hash = "#/inicio";
        }
      } catch {
        // The anchor still keeps its href when navigation is unavailable.
      }
    });
    section.append(sentence, link);
    runtime.areaBody.replaceChildren(section);
    if (menu !== null) shell.markActiveMenu(menu, null);
    runtime.currentArea = "nao_encontrada";
    renderDueLine();
    runtime.renderWidget();
    runtime.renderContext();
    applyContextVisibility("nao_encontrada");
  };

  /** `#/provas/...` is the old hash; it now lives under Concursos. */
  const canonicalHash = (hash) =>
    hash.startsWith("#/provas") ? `#/concursos/provas${hash.slice("#/provas".length)}` : hash;

  const sessionKeyOf = (view) => `${view?.mode ?? "simulation"}:${view?.examId ?? ""}`;

  let routeSerial = 0;
  const route = () => {
    routeSerial += 1;
    const serial = routeSerial;
    // S-187 — the stored theme is display state, not a one-time first paint:
    // navigating back to a screen keeps "claro" even when the system is dark.
    header.applyInitialTheme(document);
    const hash = window.location.hash;
    const canonical = canonicalHash(hash);
    if (canonical !== hash) {
      window.location.replace(canonical);
      void showArea("concursos");
      return;
    }
    if (!isKnownRoute(hash)) {
      const key = `nao-encontrada/${hash}`;
      if (key === runtime.routed) return;
      runtime.routed = key;
      paintNotFound();
      return;
    }
    // The discipline filter appends `?d=…` to the hash; the query is display
    // state, not a route segment. S-243 adds `?escolher=1` for the picker.
    const queryIndex = hash.indexOf("?");
    const routeHash = queryIndex === -1 ? hash : hash.slice(0, queryIndex);
    const query = queryIndex === -1 ? "" : hash.slice(queryIndex + 1);
    const escolher = new URLSearchParams(query).get("escolher") === "1";
    const next = shell.routeFor(routeHash);
    // S-194 — `#/concursos/sessao` is the live training/simulation pane.
    if (isSessionHash(hash) && runtime.activeSessionView !== null) {
      const sessionKey = `sessao/${sessionKeyOf(runtime.activeSessionView)}`;
      if (sessionKey === runtime.routed) return;
      runtime.routed = sessionKey;
      resumeSession(runtime.activeSessionView);
      return;
    }
    // S-209 — `#/biblioteca/<sourceId>` is a page of the Biblioteca area; the
    // source id is part of the route, so going from one material to another
    // repaints the page instead of keeping the first one on screen.
    // S-211 — `#/estudar/<sourceId>` is the same idea for the study screen.
    const materialId = next.area === "biblioteca" ? biblioteca.materialIdFromHash(routeHash) : null;
    if (materialId !== null) material.rememberLastMaterial(runtime, materialId);
    const studiedId = next.area === "estudar" ? material.estudarMaterialId(routeHash) : null;
    if (studiedId !== null) material.rememberLastMaterial(runtime, studiedId);
    const key =
      next.area === "biblioteca"
        ? `biblioteca/${materialId ?? ""}`
        : next.area === "estudar"
          ? `estudar/${studiedId ?? ""}${studiedId === null && escolher ? "?escolher=1" : ""}`
          : `${next.area}/${next.tab ?? ""}`;
    if (key === runtime.routed) return;
    runtime.routed = key;
    if (next.area === "estudar") {
      if (studiedId !== null) {
        void runtime.openMaterialId(studiedId);
        return;
      }
      if (escolher) {
        if (typeof runtime.showEstudarPicker === "function") runtime.showEstudarPicker();
        else {
          runtime.studyMaterialId = null;
          void showArea("estudar");
        }
        return;
      }
      // S-243 — no id: active session, today's plan, last material, or picker.
      if (typeof runtime.resolveEstudarOpening === "function") {
        void runtime.resolveEstudarOpening().then(() => {
          if (serial === routeSerial) renderDueLine();
        });
      } else {
        runtime.studyMaterialId = null;
        void showArea("estudar");
      }
      return;
    }
    void showArea(next.area);
  };
  runtime.route = route;
  window.addEventListener("hashchange", route);
  window.addEventListener("pageshow", () => header.applyInitialTheme(document));

  runtime.repaintArea = () => {
    if (runtime.currentArea === "biblioteca" && runtime.areaView !== null) {
      renderAreaView(
        runtime.areaView,
        runtime.areaBody,
        runtime.areaActions,
        (command) => void runtime.send(command),
        loadMap,
        {
          status: runtime.state.status,
          onCancel: () => void runtime.abortRun(),
          openMaterial: openFromBiblioteca,
        },
      );
    }
  };

  return {
    showArea,
    showConversation,
    showSessionChrome,
    resumeSession,
    showContinueTraining,
    refreshStudy,
    refreshExam,
    noteExamEvent,
    route,
    scan,
    showScanCard,
    loadScanner,
    showProvasArea,
    showConfigArea,
  };
}
