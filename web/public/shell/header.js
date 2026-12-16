/**
 * S-220 — the header: theme choice/application, the header status text and the
 * header controls (model chip, status, crumb, command bar and theme toggle).
 *
 * Moved from `app.js` with no behaviour change. Sibling modules are imported
 * dynamically with the session-token suffix (S-173).
 */

const SESSION_TOKEN =
  typeof window === "undefined" || typeof window.location?.href !== "string"
    ? ""
    : (new URL(window.location.href).searchParams.get("t") ?? "");
const MODULE_SUFFIX = SESSION_TOKEN.length > 0 ? `?t=${encodeURIComponent(SESSION_TOKEN)}` : "";

const shell = await import(`../shell.js${MODULE_SUFFIX}`);
const widgetCard = await import(`../widget-card.js${MODULE_SUFFIX}`);
const ui = await import(`../ui.js${MODULE_SUFFIX}`);
const config = await import(`../areas/config.js${MODULE_SUFFIX}`);

/** S-181 — the stored theme wins over the browser preference. */
export function storedThemeChoice(doc = globalThis.document) {
  return shell.storedThemeChoice(doc);
}

export function applyInitialTheme(doc = globalThis.document) {
  shell.migrateTheme(doc);
  const choice = storedThemeChoice(doc);
  shell.applyTheme(choice, doc);
  return choice;
}

/**
 * S-181 — the stored theme wins over the browser preference and is applied as
 * soon as this module runs, before the first paint. S-191 makes claro the
 * default and migrates the old `system` choice once, before the first read.
 */
if (typeof document !== "undefined") applyInitialTheme(document);

/**
 * S-195 — the header's short form of the S-181 status line, shown on every
 * area: the label and the call count, without the elapsed clock.
 */
export function shortStatusText(status) {
  if (typeof status !== "string") return null;
  const parts = status
    .split(" · ")
    .map((part) => part.trim())
    .filter((part) => part.length > 0);
  if (parts.length === 0) return null;
  return parts.slice(0, 2).join(" · ");
}

/**
 * S-207 — the header never repeats the engine's status line. A harness status
 * becomes plain words ("estudando · fonte fechada", "lendo · fonte aberta",
 * "treino em andamento"); the raw `fase=`/`fonte=` line stays in the technical
 * card. Any other status keeps the S-195 short form.
 */
export function headerStatusText(status, session = null) {
  if (session !== null && typeof session === "object" && session.mode === "diagnostic") {
    return "treino em andamento";
  }
  return widgetCard.headerStatusText(status) ?? shortStatusText(status);
}

function element(documentRef, tag, className, text) {
  const node = documentRef.createElement(tag);
  if (className) node.className = className;
  if (text !== undefined) node.textContent = text;
  return node;
}

/**
 * Mounts the header controls and returns the functions the rest of the page
 * calls on them. The DOM order is the S-142/S-194 one.
 */
export function mountHeader(runtime) {
  const { document, window, token, connection, form } = runtime;
  const headerElement = document.querySelector("header");

  // S-132: the header shows the current model; clicking it opens the same
  // picker as the Configuração area.
  const modelChip = ui.button(document, {
    label: "modelo: —",
    kind: "quiet",
    className: "model-chip",
    onClick: () => {
      void runtime.showArea("config");
    },
  });
  modelChip.id = "model-chip";
  modelChip.title = "escolher modelo";
  const headerStatus = element(document, "span", "header-status");
  headerStatus.id = "header-status";
  headerStatus.hidden = true;
  // S-215 — a broken models.json is a warning in the header until it parses.
  const modelsJsonWarning = element(document, "span", "models-json-warning");
  modelsJsonWarning.id = "models-json-warning";
  modelsJsonWarning.hidden = true;
  modelsJsonWarning.setAttribute("role", "alert");
  if (headerElement !== null) headerElement.insertBefore(modelChip, connection);
  if (headerElement !== null) headerElement.insertBefore(headerStatus, connection);
  if (headerElement !== null) headerElement.insertBefore(modelsJsonWarning, connection);

  // S-194 — while a diagnostic training or a simulation runs, the header says
  // where the learner is and offers the way back to the Concursos overview.
  const sessionCrumbLabel = document.createElement("span");
  sessionCrumbLabel.className = "session-crumb__label";
  const sessionCrumb = document.createElement("span");
  sessionCrumb.id = "session-crumb";
  sessionCrumb.className = "session-crumb";
  sessionCrumb.hidden = true;
  const backToConcursos = ui.button(document, {
    label: "voltar para Concursos",
    kind: "quiet",
    className: "session-back",
    onClick: () => {
      runtime.sessionDetached = true;
      window.location.hash = runtime.CONCURSOS_HASH;
      void runtime.showArea("concursos");
    },
  });
  sessionCrumb.append(sessionCrumbLabel, backToConcursos);
  if (headerElement !== null) headerElement.insertBefore(sessionCrumb, connection);

  // S-187 — the composer lives in Estudar only. Every other area gets a small
  // "/" button in the header; the one-line command bar stays closed by default.
  const commandToggle = ui.button(document, {
    label: "/",
    kind: "quiet",
    className: "command-toggle",
    onClick: () => commandBar.toggle(),
  });
  commandToggle.setAttribute("aria-label", "abrir barra de comando");
  commandToggle.setAttribute("aria-expanded", "false");
  const commandBar = ui.commandBar(document, {
    onSubmit: (text) => {
      commandToggle.setAttribute("aria-expanded", "false");
      void runtime.send(text);
    },
  });
  if (typeof runtime.attachPalette === "function") runtime.attachPalette(commandBar.input);
  if (headerElement !== null) headerElement.append(commandToggle, commandBar);
  commandToggle.addEventListener("click", () => {
    commandToggle.setAttribute("aria-expanded", String(commandBar.isOpen()));
  });

  // S-187 — the footer is the Estudar composer; every other area hides it.
  const footerElement = typeof form.closest === "function" ? form.closest("footer") : form.parentElement;

  // S-142 — theme: light, dark or the same as the system. Display only.
  const themeLabel = { light: "claro", dark: "escuro", system: "sistema" };
  const readThemeChoice = () => shell.storedThemeChoice(document);
  let themeChoice = readThemeChoice();
  const themeButton = ui.button(document, {
    label: "",
    kind: "quiet",
    className: "theme-toggle",
    onClick: () => {
      themeChoice = shell.THEMES[(shell.THEMES.indexOf(themeChoice) + 1) % shell.THEMES.length] ?? "system";
      shell.applyTheme(themeChoice);
      paintThemeLabel();
    },
  });
  themeButton.id = "theme-toggle";
  themeButton.title = "escolher tema";
  const paintThemeLabel = () => {
    themeButton.textContent = `tema: ${themeLabel[themeChoice] ?? "sistema"}`;
  };
  shell.applyTheme(themeChoice);
  paintThemeLabel();
  if (headerElement !== null) headerElement.append(themeButton);

  /** S-215 — the header repeats the card's sentence while models.json is broken. */
  const modelsJsonWarningTextOf = (view) => {
    if (view === null || typeof view !== "object") return null;
    const check = view.modelsJson;
    if (check === null || check === undefined || typeof check !== "object") return null;
    if (!Array.isArray(check.issues)) return null;
    const lines = check.issues
      .filter((issue) => issue !== null && typeof issue === "object" && typeof issue.text === "string")
      .map((issue) => issue.text);
    return lines.length === 0 ? null : lines.join(" ");
  };

  const updateModelsJsonWarning = () => {
    const text = modelsJsonWarningTextOf(runtime.catalog);
    modelsJsonWarning.textContent = text ?? "";
    modelsJsonWarning.hidden = text === null;
    modelsJsonWarning.title = text ?? "";
  };

  const updateModelChip = () => {
    modelChip.textContent = config.modelChipLabel(runtime.catalog);
    updateModelsJsonWarning();
  };

  const configRequest = async (path, method, payload) => {
    const response = await fetch(path, {
      method,
      headers: { "Content-Type": "application/json", "X-Learning-OS-Token": token },
      body: JSON.stringify(payload),
    });
    const result = await response.json().catch(() => null);
    if (!response.ok) {
      const detail =
        result !== null && typeof result === "object" && typeof result.error === "string"
          ? result.error
          : `configuração ${response.status}`;
      throw new Error(detail);
    }
    return result;
  };

  const loadCatalog = async () => {
    const response = await fetch("/api/config/models", { headers: { "X-Learning-OS-Token": token } });
    if (!response.ok) throw new Error(`catálogo ${response.status}`);
    return response.json();
  };

  const loadFeatures = async () => {
    const response = await fetch("/api/config/features", { headers: { "X-Learning-OS-Token": token } });
    if (!response.ok) throw new Error(`opcionais ${response.status}`);
    return response.json();
  };

  const refreshCatalog = async () => {
    try {
      runtime.catalog = await loadCatalog();
    } catch {
      runtime.catalog = null;
    }
    updateModelChip();
  };

  const header = {
    modelChip,
    headerStatus,
    modelsJsonWarning,
    sessionCrumb,
    sessionCrumbLabel,
    backToConcursos,
    commandToggle,
    commandBar,
    themeButton,
    footerElement,
    updateModelsJsonWarning,
    updateModelChip,
    configRequest,
    loadCatalog,
    loadFeatures,
    refreshCatalog,
  };
  runtime.header = header;
  runtime.footerElement = footerElement;
  runtime.commandToggle = commandToggle;
  runtime.commandBar = commandBar;
  runtime.sessionCrumb = sessionCrumb;
  runtime.sessionCrumbLabel = sessionCrumbLabel;
  runtime.backToConcursos = backToConcursos;
  return header;
}
