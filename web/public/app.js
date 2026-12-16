/**
 * S-220 — the web page entry point.
 *
 * The screen itself lives in `web/public/shell/`: header, banners, palette,
 * stream, material, context and router. This module loads them with the session
 * token (S-173), re-exports every symbol the existing tests and pages import
 * (S-142) and keeps only `boot()` and the wiring.
 */

const SESSION_TOKEN =
  typeof window === "undefined" || typeof window.location?.href !== "string"
    ? ""
    : (new URL(window.location.href).searchParams.get("t") ?? "");
const MODULE_SUFFIX = SESSION_TOKEN.length > 0 ? `?t=${encodeURIComponent(SESSION_TOKEN)}` : "";

const shell = await import(`./shell.js${MODULE_SUFFIX}`);
const header = await import(`./shell/header.js${MODULE_SUFFIX}`);
const banners = await import(`./shell/banners.js${MODULE_SUFFIX}`);
const palette = await import(`./shell/palette.js${MODULE_SUFFIX}`);
const stream = await import(`./shell/stream.js${MODULE_SUFFIX}`);
const material = await import(`./shell/material.js${MODULE_SUFFIX}`);
const context = await import(`./shell/context.js${MODULE_SUFFIX}`);
const router = await import(`./shell/router.js${MODULE_SUFFIX}`);
const estudar = await import(`./areas/estudar.js${MODULE_SUFFIX}`);

export const { storedThemeChoice, applyInitialTheme, shortStatusText, headerStatusText } = header;
export const { versionBannerNotice, TOAST_TTL_MS, expireToasts } = banners;
export const {
  PALETTE_AREAS,
  PALETTE_COMMANDS,
  COMMAND_FOCUS_MS,
  paletteKey,
  commandControls,
  openCommandArea,
  attachAreaCommandPalette,
} = palette;
export const MENU = shell.MENU;
export const { initialState, reduce, visibleWidgetLines, dismissToast } = estudar;
export const {
  assistantError,
  errorHint,
  markdownBlocks,
  renderMarkdown,
  renderMessageBody,
  SOURCE_MASK,
  TECHNICAL_LABEL,
  renderedInstruction,
  carryMessageDetails,
  attemptNoticeText,
  scheduleNoticeText,
  noticesFromDetails,
  learnerTextWithoutNotices,
  learnerTranscript,
  transcriptText,
  roleLabel,
  renderMessage,
  renderPlainText,
  echoLearnerCommand,
  applyPiRecord,
  renderMessageWithLevel,
  collapseQuestionNotice,
} = stream;
export const {
  renderMapSvg,
  renderDisciplines,
  renderLibrary,
  renderProgress,
  renderReviews,
  PROVAS_TABS,
  provasTabFor,
  examCommand,
  renderExamForm,
  examRemainingMs,
  examClockText,
  examHeaderText,
  updateExamHeader,
  examLineCount,
  reviewPrompt,
  renderExamCard,
  renderExamReport,
  renderProvasView,
  modelGroups,
  filterModelGroups,
  renderModelPicker,
  keyStatus,
  renderKeyRow,
  renderConfigArea,
  modelChipLabel,
  renderAreaView,
  SESSION_HASH,
  CONCURSOS_HASH,
  isSessionHash,
  sessionLocation,
} = router;
export const {
  AREA_CONTEXT,
  contextForArea,
  SESSION_IDLE_MS,
  sessionIdle,
  idleSessionLines,
  idleSessionActions,
  plainContextForArea,
  renderContextColumn,
} = context;
export const {
  estudarMaterialId,
  estudarMaterialHash,
  estudarMaterialHeader,
  materialOpeningPlan,
  materialStream,
  storeMaterialStream,
  clearMaterialStream,
  applyMaterialRecord,
  materialTranscript,
} = material;

/** The old S-112 menu ids, kept for callers that still speak in view names. */
export const AREAS = [
  { id: "disciplines", label: "Disciplinas e percursos" },
  { id: "library", label: "Biblioteca" },
  { id: "provas", label: "Provas e concursos" },
  { id: "progress", label: "Progresso" },
  { id: "reviews", label: "Revisões" },
  { id: "config", label: "Configuração" },
];

function boot() {
  const token = new URL(window.location.href).searchParams.get("t") ?? "";
  const conversation = document.getElementById("conversation");
  const widget = document.getElementById("widget");
  const toasts = document.getElementById("toasts");
  const connection = document.getElementById("connection");
  const form = document.getElementById("input-form");
  const field = document.getElementById("text");
  if (
    conversation === null ||
    widget === null ||
    toasts === null ||
    connection === null ||
    form === null ||
    field === null
  ) {
    return;
  }

  const runtime = {
    token,
    document,
    window,
    conversation,
    widget,
    toasts,
    connection,
    form,
    field,
    state: initialState(),
    showTechnical: false,
    currentArea: "estudar",
    studyMaterialId: null,
    materialStreams: new Map(),
    materialIndex: null,
    areaView: null,
    studyActive: false,
    examActive: false,
    activeSessionView: null,
    sessionDetached: false,
    idleSessionView: null,
    routed: null,
    catalog: null,
    studyHost: null,
    scanHost: null,
    contextHost: null,
    materialSideHost: null,
  };
  runtime.CONCURSOS_HASH = router.CONCURSOS_HASH;
  runtime.materialStream = material.materialStream;
  runtime.storeMaterialStream = material.storeMaterialStream;
  runtime.clearMaterialStream = material.clearMaterialStream;
  runtime.setConnection = (text) => {
    connection.textContent = text;
  };

  banners.mountVersionBanner(runtime);

  // S-175/S-197 — typing `/` opens Pi's command list with the Portuguese name,
  // the area and "abrir na área"; choosing still only completes the text.
  const fetchCommands = async () => {
    const response = await fetch("/api/commands", { headers: { "X-Learning-OS-Token": token } });
    if (!response.ok) return { commands: [] };
    return response.json();
  };
  const navigateToArea = async (area) => {
    if (runtime.currentArea !== area) {
      window.location.hash = `#/${area}`;
      await runtime.showArea(area);
    }
  };
  runtime.attachPalette = (textarea) => {
    palette.attachAreaCommandPalette(textarea, fetchCommands, document, { navigate: navigateToArea });
  };
  runtime.attachPalette(field);

  stream.mountChat(runtime);
  router.mountStudyHosts(runtime);

  const contextColumn = document.getElementById("context-column");
  let contextHost = document.getElementById("context-area-host");
  if (contextHost === null) {
    contextHost = document.createElement("section");
    contextHost.id = "context-area-host";
    contextHost.setAttribute("aria-label", "Contexto da área");
    contextColumn?.prepend(contextHost);
  }
  // S-211 — the material side column (last attempts, gaps, full history).
  let materialSideHost = document.getElementById("estudar-material-side");
  if (materialSideHost === null) {
    materialSideHost = document.createElement("section");
    materialSideHost.id = "estudar-material-side";
    materialSideHost.setAttribute("aria-label", "Este material");
    materialSideHost.hidden = true;
    contextColumn?.prepend(materialSideHost);
  }
  runtime.contextHost = contextHost;
  runtime.materialSideHost = materialSideHost;

  context.createSessionActivity(runtime);
  runtime.contextState = () => ({
    ...runtime.state,
    sessionActive: runtime.studyActive || runtime.examActive,
    sessionIdle: runtime.idleSessionView !== null,
    idleSession: runtime.idleSessionView,
    onCommand: (command) => void runtime.send(command),
  });
  runtime.renderContext = () => {
    context.renderContextColumn(runtime.contextHost, runtime.currentArea, runtime.contextState(), document);
  };

  stream.mountDialogs(runtime);
  header.mountHeader(runtime);
  banners.mountToasts(runtime);
  stream.mountInput(runtime);

  if (router.createRouter(runtime) === null) return;
  material.createMaterialController(runtime);

  runtime.render = () => {
    runtime.renderConversation();
    runtime.renderWidget();
    runtime.renderToasts();
    runtime.renderSources();
    runtime.renderContext();
    // S-211 — the home cards belong to Estudar with no session and no open
    // material; the side column belongs to the open material.
    const homeVisible =
      runtime.currentArea === "estudar" &&
      !runtime.conversation.hidden &&
      !runtime.studyActive &&
      !runtime.examActive &&
      runtime.studyMaterialId === null &&
      (runtime.activeSessionView === null || !runtime.sessionDetached);
    runtime.materialHomeHost.hidden = !homeVisible;
    runtime.materialSideHost.hidden =
      runtime.currentArea !== "estudar" || runtime.conversation.hidden || runtime.studyMaterialId === null;
    const headerText = headerStatusText(runtime.state.status, runtime.activeSessionView);
    runtime.header.headerStatus.textContent = headerText ?? "";
    runtime.header.headerStatus.hidden = headerText === null;
    runtime.repaintArea();
  };

  form.addEventListener("submit", (event) => {
    event.preventDefault();
    const text = field.value;
    if (text.trim().length === 0) return;
    field.value = "";
    void runtime.send(text);
  });

  field.addEventListener("keydown", (event) => {
    if (event.key === "Enter" && !event.shiftKey && !event.isComposing) {
      event.preventDefault();
      form.requestSubmit();
    }
  });

  const attached = stream.attachStream(runtime);
  runtime.setConnection("conectando…");
  runtime.render();
  runtime.route();
  void runtime.checkVersion();
  // The check is not a reason for a test process to stay alive (S-217).
  const versionTimer = setInterval(() => void runtime.checkVersion(), 60_000);
  if (versionTimer !== null && typeof versionTimer === "object" && typeof versionTimer.unref === "function") {
    versionTimer.unref();
  }
  void attached.loadWidget();
  void runtime.loadScanner();
  void runtime.header.refreshCatalog();
  void runtime.refreshExam();
  void runtime.refreshStudy();
}

if (typeof window !== "undefined" && typeof document !== "undefined") {
  if (document.readyState === "loading") {
    document.addEventListener("DOMContentLoaded", boot, { once: true });
  } else {
    boot();
  }
}
