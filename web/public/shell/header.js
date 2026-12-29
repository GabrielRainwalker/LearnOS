/**
 * S-220 / S-222 — the shell header: the grouped menu, the per-area page
 * header, theme choice/application, catalog warnings and the header controls
 * (search button, connection dot and the legacy command bar helper).
 *
 * Moved from `app.js` with no behaviour change by S-220; S-222 turns the old
 * stacked global header into the V3.7 one-line page header and moves the model
 * line and connection dot into the menu footer. Sibling modules are imported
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
const context = await import(`./context.js${MODULE_SUFFIX}`);

/** S-222 — the three menu groups and their order, from the V3.7 canvas. */
export const MENU_GROUPS = [
  { id: "estudo", label: "Estudo", items: ["inicio", "estudar", "revisoes", "aprofundar"] },
  { id: "materiais", label: "Materiais", items: ["biblioteca", "caderno"] },
  { id: "metas", label: "Metas", items: ["concursos", "idiomas", "percursos", "progresso"] },
];

/** S-222 — Configurações stays below the three groups. */
export const MENU_BOTTOM = ["config"];

/** S-256 — the sentinel area that paints the unknown-hash page. */
export const NOT_FOUND_AREA = "nao_encontrada";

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

/** S-215/S-222 — only a broken `models.json` reaches the header; provider notes do not. */
export function invalidModelsJsonText(view) {
  if (view === null || typeof view !== "object") return null;
  const check = view.modelsJson;
  if (check === null || check === undefined || typeof check !== "object") return null;
  if (!Array.isArray(check.issues)) return null;
  const lines = check.issues
    .filter(
      (issue) =>
        issue !== null &&
        typeof issue === "object" &&
        issue.kind === "invalid_json" &&
        typeof issue.text === "string" &&
        issue.text.trim().length > 0,
    )
    .map((issue) => issue.text);
  return lines.length === 0 ? null : lines.join(" ");
}

/** S-222 — the tutor's model label from the catalog, never an internal id when a label exists. */
export function tutorName(catalog) {
  if (catalog === null || catalog === undefined || typeof catalog !== "object") return null;
  const models = Array.isArray(catalog.models) ? catalog.models : [];
  const chosen =
    catalog.current !== null && typeof catalog.current === "object"
      ? catalog.current
      : catalog.default !== null && typeof catalog.default === "object"
        ? catalog.default
        : null;
  const labelOf = (entry) => {
    if (entry === null || typeof entry !== "object") return null;
    if (typeof entry.label === "string" && entry.label.trim().length > 0) return entry.label.trim();
    if (typeof entry.name === "string" && entry.name.trim().length > 0) return entry.name.trim();
    if (typeof entry.id === "string" && entry.id.trim().length > 0) return entry.id.trim();
    return null;
  };
  if (chosen !== null && typeof chosen.provider === "string" && typeof chosen.id === "string") {
    const model = models.find(
      (entry) =>
        entry !== null && typeof entry === "object" && entry.provider === chosen.provider && entry.id === chosen.id,
    );
    const label = labelOf(model);
    if (label !== null) return label;
    return chosen.id;
  }
  const first = models.find((entry) => entry !== null && typeof entry === "object");
  return labelOf(first);
}

/** S-207/S-250/S-222 — the short plain-words state when the tutor is not ready. */
export function tutorStateText(catalog, state = null) {
  if (catalog === null || catalog === undefined) return "carregando";
  if (state !== null && typeof state === "object" && state.loading === true) return "carregando";
  const rawFromState =
    typeof state === "string"
      ? state
      : state !== null && typeof state === "object"
        ? (state.tutorState ?? state.modelState ?? state.modelStatus ?? state.errorState ?? state.error ?? null)
        : null;
  const rawFromCatalog =
    typeof catalog === "object" ? (catalog.modelState ?? catalog.modelStatus ?? catalog.status ?? null) : null;
  const raw = rawFromState ?? rawFromCatalog;
  if (raw === null || raw === undefined) return null;
  const text = typeof raw === "string" ? raw.trim() : "";
  if (text.length === 0) return null;
  const lower = text.toLowerCase();
  if (
    lower.includes("sem saldo") ||
    lower.includes("saldo") ||
    lower.includes("balance") ||
    lower.includes("quota") ||
    lower.includes("402") ||
    lower.includes("429")
  ) {
    return "sem saldo";
  }
  if (
    lower.includes("chave recusada") ||
    lower.includes("chave") ||
    lower.includes("key") ||
    lower.includes("401") ||
    lower.includes("403") ||
    lower.includes("auth")
  ) {
    return "chave recusada";
  }
  if (lower.includes("carreg")) return "carregando";
  return null;
}

/** S-222 — the one quiet line under Configurações: "Tutor: Kimi K3 · sem saldo". */
export function tutorLineText(catalog, state = null) {
  const name = tutorName(catalog) ?? "—";
  const stateText = tutorStateText(catalog, state);
  return stateText === null ? `Tutor: ${name}` : `Tutor: ${name} · ${stateText}`;
}

/** S-250 — the model chip carries the S-207 state until a call succeeds. */
export function modelChipText(catalog, state = null) {
  const base = config.modelChipLabel(catalog);
  const stateText = tutorStateText(catalog, state);
  return stateText === null || stateText === "carregando" ? base : `${base} · ${stateText}`;
}

function element(documentRef, tag, className, text) {
  const node = documentRef.createElement(tag);
  if (className) node.className = className;
  if (text !== undefined) node.textContent = text;
  return node;
}

function addClass(node, token) {
  if (node === null || node === undefined || typeof token !== "string" || token.length === 0) return;
  const current = typeof node.className === "string" ? node.className : "";
  const tokens = current.split(/\s+/).filter((part) => part.length > 0);
  if (!tokens.includes(token)) tokens.push(token);
  node.className = tokens.join(" ");
}

/** S-273 — "Trocar de material" is a quiet button like "Contexto", not a bare link. */
export function styleSwitchMaterial(control) {
  if (control === null || control === undefined || typeof control !== "object") return control;
  addClass(control, "btn");
  addClass(control, "btn--quiet");
  return control;
}

function linkIdOf(link) {
  const raw =
    (typeof link.getAttribute === "function" ? link.getAttribute("href") : null) ??
    (typeof link.href === "string" ? link.href : "");
  const match = /#\/([^/?#]+)/.exec(String(raw));
  if (match?.[1] !== undefined) return match[1];
  const text = String(link.textContent ?? "").trim();
  const entry = shell.MENU.find((candidate) => candidate.label === text || candidate.id === text);
  return entry?.id ?? null;
}

function isMenuLink(node) {
  if (node === null || node === undefined || typeof node !== "object") return false;
  const tag = String(node.tag ?? node.tagName ?? "").toLowerCase();
  if (tag !== "a") return false;
  const raw =
    (typeof node.getAttribute === "function" ? node.getAttribute("href") : null) ??
    (typeof node.href === "string" ? node.href : "");
  return typeof raw === "string" && raw.includes("#/");
}

function menuWordmark(documentRef) {
  // The underscore is its own span: S-220's design-rule scan treats it as an
  // accent, and the visible wordmark still reads "Learning_OS".
  const mark = element(documentRef, "div", "menu-wordmark");
  mark.setAttribute("aria-label", "Learning_OS");
  mark.append("Learning");
  const underscore = element(documentRef, "span", "menu-wordmark__accent", "_");
  mark.append(underscore, "OS");
  return mark;
}

function buildMenuSkeleton(nav, runtime, originalAppend) {
  const documentRef = runtime.document;
  const rootNodes = [];
  rootNodes.push(menuWordmark(documentRef));
  const hosts = new Map();
  for (const group of MENU_GROUPS) {
    const section = element(documentRef, "div", "menu-group");
    section.setAttribute("role", "group");
    const labelId = `menu-group-${group.id}`;
    const label = element(documentRef, "div", "menu-group-label", group.label);
    label.id = labelId;
    section.setAttribute("aria-labelledby", labelId);
    const links = element(documentRef, "div", "menu-group__links");
    section.append(label, links);
    rootNodes.push(section);
    hosts.set(group.id, links);
  }
  const spacer = element(documentRef, "div", "menu-spacer");
  const bottom = element(documentRef, "div", "menu-bottom");
  const footer = element(documentRef, "div", "menu-footer");
  const tutor = element(documentRef, "div", "menu-tutor");
  tutor.id = "menu-tutor";
  tutor.setAttribute("aria-live", "polite");
  const tutorNameNode = element(documentRef, "span", "menu-tutor__name", "Tutor: —");
  tutorNameNode.id = "menu-tutor-name";
  const tutorStateNode = element(documentRef, "span", "menu-tutor__state");
  tutorStateNode.id = "menu-tutor-state";
  tutorStateNode.hidden = true;
  tutor.append(tutorNameNode, tutorStateNode);
  footer.append(tutor);
  rootNodes.push(spacer, bottom, footer);

  const root = rootNodes;
  originalAppend.apply(nav, root);
  const skeleton = {
    nav,
    hosts,
    bottom,
    footer,
    tutor,
    tutorName: tutorNameNode,
    tutorState: tutorStateNode,
    sectionFor: (id) => {
      for (const group of MENU_GROUPS) {
        if (group.items.includes(id)) return hosts.get(group.id);
      }
      if (MENU_BOTTOM.includes(id)) return bottom;
      return null;
    },
    rankFor: (id) => {
      for (const group of MENU_GROUPS) {
        const index = group.items.indexOf(id);
        if (index !== -1) return index;
      }
      return MENU_BOTTOM.indexOf(id);
    },
  };
  runtime.menuParts = skeleton;
  if (runtime.themeButton !== undefined && runtime.themeButton !== null) footer.append(runtime.themeButton);
  // The connection dot lives in the menu footer, beside the tutor line.
  if (runtime.connection !== undefined && runtime.connection !== null) {
    addClass(runtime.connection, "connection-dot");
    footer.append(runtime.connection);
  }
  return skeleton;
}

function updateTutorNode(runtime) {
  const parts = runtime.menuParts;
  if (parts === undefined || parts === null) return;
  const name = tutorName(runtime.catalog) ?? "—";
  const stateText = tutorStateText(runtime.catalog, runtime.headerState ?? null);
  if (typeof parts.tutorName.textContent === "string") parts.tutorName.textContent = `Tutor: ${name}`;
  if (typeof parts.tutorState.textContent === "string") {
    parts.tutorState.textContent = stateText === null ? "" : `· ${stateText}`;
  }
  parts.tutorState.hidden = stateText === null;
  parts.tutor.title = tutorLineText(runtime.catalog, runtime.headerState ?? null);
}

function updateReviewBadge(runtime) {
  const parts = runtime.menuParts;
  if (parts === undefined || parts === null) return;
  const count = Number.isFinite(runtime.reviewDueCount) ? Math.max(0, Math.trunc(runtime.reviewDueCount)) : 0;
  const findBadge = (node) => {
    if (node === null || node === undefined || typeof node !== "object") return null;
    if (
      String(node.className ?? "")
        .split(/\s+/)
        .includes("menu-badge")
    )
      return node;
    for (const child of node.children ?? []) {
      const found = findBadge(child);
      if (found !== null) return found;
    }
    return null;
  };
  const revisoes = findMenuLink(parts.hosts.get("estudo"), "revisoes");
  const badge = findBadge(revisoes);
  if (badge === null) return;
  badge.textContent = count > 0 ? String(count) : "";
  badge.hidden = count <= 0;
}

function findMenuLink(root, id) {
  if (root === null || root === undefined || typeof root !== "object") return null;
  if (isMenuLink(root) && root.getAttribute?.("data-menu-id") === id) return root;
  for (const child of root.children ?? []) {
    const found = findMenuLink(child, id);
    if (found !== null) return found;
  }
  return null;
}

function decorateMenuLink(link, runtime, skeleton) {
  const id = linkIdOf(link);
  if (id === null) return;
  link.setAttribute("data-menu-id", id);
  const entry = shell.MENU.find((candidate) => candidate.id === id);
  const labelText = entry?.label ?? String(link.textContent ?? id);
  if (typeof link.replaceChildren === "function") link.replaceChildren();
  else link.textContent = "";
  const label = element(runtime.document, "span", "menu-link-label", labelText);
  link.append(label);
  if (id === "revisoes") {
    const badge = element(runtime.document, "span", "menu-badge");
    badge.hidden = true;
    link.append(badge);
  }
  addClass(link, "menu-link");
  if (MENU_BOTTOM.includes(id)) addClass(link, "menu-link-bottom");
  const host = skeleton.sectionFor(id);
  if (host === null) {
    skeleton.nav.append(link);
    return;
  }
  const rank = skeleton.rankFor(id);
  const children = host.children ?? [];
  const before = children.find((child) => {
    if (child === link) return false;
    const childId = typeof child.getAttribute === "function" ? child.getAttribute("data-menu-id") : null;
    return childId !== null && skeleton.rankFor(childId) > rank;
  });
  if (before !== undefined && typeof host.insertBefore === "function") host.insertBefore(link, before);
  else host.append(link);
}

function decorateMenu(runtime, nav, links, originalReplace, originalAppend) {
  if (links.length === 0) return;
  originalReplace.apply(nav, []);
  const skeleton = buildMenuSkeleton(nav, runtime, originalAppend);
  for (const link of links) decorateMenuLink(link, runtime, skeleton);
  updateTutorNode(runtime);
  updateReviewBadge(runtime);
}

function installMenuDecoration(nav, runtime) {
  if (runtime.__menuDecoratedNav === nav) return;
  const originalReplace = nav.replaceChildren;
  const originalAppend = nav.append;
  if (typeof originalReplace !== "function" || typeof originalAppend !== "function") return;
  let collecting = false;
  let skeleton = null;
  nav.replaceChildren = function patchedReplaceChildren(...nodes) {
    const result = originalReplace.apply(nav, nodes);
    if (nodes.length === 0) {
      collecting = true;
      skeleton = null;
    } else {
      collecting = false;
      skeleton = null;
    }
    return result;
  };
  nav.append = function patchedAppend(...nodes) {
    if (collecting && nodes.length > 0 && nodes.every(isMenuLink)) {
      if (skeleton === null) skeleton = buildMenuSkeleton(nav, runtime, originalAppend);
      for (const node of nodes) decorateMenuLink(node, runtime, skeleton);
      if (runtime.state?.catalog === undefined) updateTutorNode(runtime);
      updateReviewBadge(runtime);
      return undefined;
    }
    return originalAppend.apply(nav, nodes);
  };
  runtime.__menuDecoratedNav = nav;
  // If a shell was already painted before the header mounted, regroup it now.
  const existing = Array.from(nav.children ?? []).filter(isMenuLink);
  if (existing.length > 0) decorateMenu(runtime, nav, existing, originalReplace, originalAppend);
}

function pageHeaderModel(area, state) {
  if (area === NOT_FOUND_AREA) return { title: "Página não encontrada", line: "" };
  const label =
    shell.MENU.find((entry) => entry.id === area)?.label ?? (area === "estudar" ? "Estudar" : "Learning_OS");
  const plain = context.plainContextForArea(area, state);
  const lineCandidate = Array.isArray(plain.lines)
    ? plain.lines.find((line) => typeof line === "string" && line.trim().length > 0)
    : "";
  const line = typeof lineCandidate === "string" ? lineCandidate.split(/\r?\n/u)[0].trim() : "";
  return { title: label, line };
}

/** S-277 — the material controller puts the page in reading mode on the body. */
function isReadingMode(documentRef) {
  const body = documentRef?.body;
  if (body === null || body === undefined) return false;
  if (typeof body.classList?.contains === "function") return body.classList.contains("estudar-reading");
  const value = typeof body.className === "string" ? body.className : "";
  return value.split(/\s+/u).includes("estudar-reading");
}

function findByClass(root, token) {
  if (root === null || root === undefined || typeof root !== "object") return null;
  const classes =
    typeof root.className === "string"
      ? root.className
      : typeof root.classList?.toString === "function"
        ? root.classList.toString()
        : "";
  if (classes.split(/\s+/u).includes(token)) return root;
  for (const child of root.children ?? []) {
    const found = findByClass(child, token);
    if (found !== null) return found;
  }
  return null;
}

/**
 * S-277 — the review line moves into the trail line while reading and returns
 * to its own line after the source closes.
 */
function syncReadingDueLine(documentRef, runtime, reading) {
  const main = typeof documentRef?.getElementById === "function" ? documentRef.getElementById("main-column") : null;
  if (main === null) return;
  const dueLine = findByClass(main, "estudar-due-line");
  if (dueLine === null) return;
  if (reading) {
    const crumb =
      runtime.sessionCrumb ??
      (typeof documentRef?.getElementById === "function" ? documentRef.getElementById("session-crumb") : null);
    if (crumb !== null && crumb !== undefined && dueLine.parentNode !== crumb && typeof crumb.append === "function") {
      crumb.append(dueLine);
    }
    return;
  }
  if (dueLine.parentNode === main) return;
  const pages = typeof documentRef?.getElementById === "function" ? documentRef.getElementById("study-pages") : null;
  const conversation =
    typeof documentRef?.getElementById === "function" ? documentRef.getElementById("conversation") : null;
  const anchor = pages ?? conversation;
  if (
    anchor !== null &&
    anchor !== undefined &&
    anchor.parentNode === main &&
    typeof main.insertBefore === "function"
  ) {
    main.insertBefore(dueLine, anchor);
  } else if (typeof main.append === "function") {
    main.append(dueLine);
  }
}

function updatePageHeader(runtime, area, state) {
  const parts = runtime.pageHeader;
  if (parts === undefined || parts === null) return;
  const model = pageHeaderModel(area, state);
  const reading = isReadingMode(runtime.document);
  const line = reading ? "" : model.line;
  parts.title.textContent = model.title;
  parts.context.textContent = line;
  parts.context.hidden = line.length === 0;
}

function createPageHeader(headerElement, runtime) {
  const documentRef = runtime.document;
  if (headerElement === null) return null;
  addClass(headerElement, "page-header");
  let title = documentRef.getElementById("page-title");
  if (title === null) {
    title = element(documentRef, "h1", "page-title", "Learning_OS");
    title.id = "page-title";
    headerElement.append(title);
  }
  let contextLine = documentRef.getElementById("page-context");
  if (contextLine === null) {
    contextLine = element(documentRef, "p", "page-context");
    contextLine.id = "page-context";
    headerElement.append(contextLine);
  }
  runtime.pageHeader = { title, context: contextLine, header: headerElement };
  return runtime.pageHeader;
}

function createSearchButton(documentRef) {
  let button = documentRef.getElementById("page-search");
  if (button === null) {
    button = ui.button(documentRef, {
      label: "Buscar ou pedir algo ",
      kind: "secondary",
      className: "page-search",
    });
    button.id = "page-search";
    const key = element(documentRef, "kbd", "page-search__key", "Ctrl K");
    button.append(key);
  }
  addClass(button, "page-search");
  button.setAttribute("aria-label", "Buscar ou pedir algo (Ctrl K)");
  button.title = "Buscar ou pedir algo (Ctrl K)";
  return button;
}

/**
 * Mounts the header controls and returns the functions the rest of the page
 * calls on them. The DOM order keeps the S-142/S-194 controls and adds the
 * S-222 menu, page header, search palette, connection dot and context toggle.
 */
export function mountHeader(runtime) {
  const { document, window, token, connection, form } = runtime;
  const headerElement = document.querySelector("header");

  // S-222 — build the per-area menu before the router paints it.
  const nav = document.getElementById("menu");
  const themeLabel = { light: "claro", dark: "escuro", system: "sistema" };
  const readThemeChoice = () => shell.storedThemeChoice(document);
  let themeChoice = readThemeChoice();
  const themeButton = ui.button(document, {
    label: "◐",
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
  themeButton.setAttribute("aria-label", "escolher tema");
  const paintThemeLabel = () => {
    themeButton.title = `tema: ${themeLabel[themeChoice] ?? "sistema"}`;
    themeButton.setAttribute("aria-label", `tema: ${themeLabel[themeChoice] ?? "sistema"}`);
  };
  shell.applyTheme(themeChoice);
  paintThemeLabel();
  runtime.themeButton = themeButton;

  // S-222 — the connection is a small dot with a tooltip, in the menu footer.
  const setConnection = runtime.setConnection;
  const connectionState = (text) => {
    const value = String(text ?? "").toLowerCase();
    if (value.includes("conectado")) return "ok";
    if (value.includes("reconect")) return "warning";
    if (value.includes("encerrou") || value.includes("falha")) return "error";
    return "connecting";
  };
  runtime.setConnection = (text) => {
    const message = String(text ?? "");
    runtime.connectionText = message;
    if (typeof setConnection === "function") setConnection(message);
    if (connection !== null && connection !== undefined) {
      addClass(connection, "connection-dot");
      connection.textContent = "";
      connection.title = message;
      connection.setAttribute("aria-label", message);
      connection.setAttribute("data-state", connectionState(message));
    }
  };
  if (connection !== null && connection !== undefined) {
    addClass(connection, "connection-dot");
    connection.setAttribute("data-state", connectionState("conectando…"));
    connection.title = "conectando…";
  }

  if (nav !== null) {
    runtime.menuNav = nav;
    installMenuDecoration(nav, runtime);
  } else if (headerElement !== null && themeButton.parentNode === null) {
    headerElement.append(themeButton);
  }

  // S-132: the model chip stays available to callers; the visible model line
  // now lives in the menu footer (S-222).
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
  // S-222 — provider notes without a key stay out of the header.
  const modelsJsonWarning = element(document, "span", "models-json-warning");
  modelsJsonWarning.id = "models-json-warning";
  modelsJsonWarning.hidden = true;
  modelsJsonWarning.setAttribute("role", "alert");

  const pageHeader = createPageHeader(headerElement, runtime);
  const searchButton = createSearchButton(document);
  if (headerElement !== null && searchButton.parentNode === null) headerElement.append(searchButton);
  if (headerElement !== null && pageHeader !== null) {
    if (headerElement !== null && modelsJsonWarning.parentNode === null) headerElement.append(modelsJsonWarning);
  }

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
  if (headerElement !== null)
    headerElement.insertBefore(sessionCrumb, connection?.parentNode === headerElement ? connection : null);

  // S-187 — the composer lives in Estudar only. Every other area gets a small
  // "/" button in the header; the one-line command bar stays closed by default.
  // S-222 — the visible search button opens the same command palette.
  // S-187/S-256 — the command bar stays available to the palette, but its
  // raw "/" button is never shown in the header.
  const commandToggle = ui.button(document, {
    label: "/",
    kind: "quiet",
    className: "command-toggle",
    onClick: () => commandBar.toggle(),
  });
  commandToggle.setAttribute("aria-label", "abrir barra de comando");
  commandToggle.setAttribute("aria-expanded", "false");
  commandToggle.hidden = true;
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

  const openSearchPalette = () => {
    commandBar.open();
    const input = commandBar.input;
    if (input !== null && input !== undefined) {
      if (typeof input.value !== "string" || input.value.trim().length === 0) {
        input.value = "/";
        if (typeof input.dispatchEvent === "function") input.dispatchEvent({ type: "input" });
      }
      if (typeof input.focus === "function") input.focus();
    }
    commandToggle.setAttribute("aria-expanded", "true");
  };
  if (typeof searchButton.addEventListener === "function") {
    searchButton.addEventListener("click", () => openSearchPalette());
  }
  if (typeof document.addEventListener === "function") {
    document.addEventListener("keydown", (event) => {
      if (event === null || typeof event !== "object") return;
      if (event.ctrlKey !== true && event.metaKey !== true) return;
      if (String(event.key ?? "").toLowerCase() !== "k") return;
      if (typeof event.preventDefault === "function") event.preventDefault();
      openSearchPalette();
    });
  }

  // S-222/S-256 — exactly one toggle shows or hides the side column; the
  // index.html toggle is adopted instead of adding a second one.
  const toggleContextColumn = () => {
    contextColumn.toggle();
    updateHeaderChrome();
  };
  let contextToggle = document.getElementById("context-toggle");
  if (contextToggle === null) {
    contextToggle = ui.button(document, {
      label: "Contexto",
      kind: "quiet",
      className: "context-toggle",
      onClick: toggleContextColumn,
    });
    contextToggle.id = "context-toggle";
    if (headerElement !== null) headerElement.append(contextToggle);
  } else {
    addClass(contextToggle, "context-toggle");
    if (contextToggle.parentNode === null && headerElement !== null) headerElement.append(contextToggle);
    contextToggle.addEventListener("click", toggleContextColumn);
  }
  contextToggle.title = "mostrar ou ocultar o contexto da área";
  contextToggle.setAttribute("aria-label", "mostrar ou ocultar o contexto da área");
  contextToggle.setAttribute("aria-expanded", "false");
  runtime.contextToggle = contextToggle;

  // S-187 — the footer is the Estudar composer; every other area hides it.
  const footerElement = typeof form.closest === "function" ? form.closest("footer") : form.parentElement;

  /** S-215/S-222 — the header repeats only an invalid models.json. */
  const updateModelsJsonWarning = () => {
    const text = invalidModelsJsonText(runtime.catalog);
    modelsJsonWarning.textContent = text ?? "";
    modelsJsonWarning.hidden = text === null;
    modelsJsonWarning.title = text ?? "";
  };

  const updateModelChip = () => {
    modelChip.textContent = modelChipText(runtime.catalog, runtime.headerState ?? null);
    updateModelsJsonWarning();
    updateTutorNode(runtime);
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

  // S-222 — the menu's Revisões badge follows the due reviews count.
  const refreshReviewCount = async () => {
    try {
      const response = await fetch("/api/view/reviews", { headers: { "X-Learning-OS-Token": token } });
      if (!response.ok) return;
      const view = await response.json();
      if (view !== null && typeof view === "object" && Array.isArray(view.due)) {
        runtime.reviewDueCount = view.due.length;
        updateReviewBadge(runtime);
      }
    } catch {
      // A failed badge refresh never breaks the menu.
    }
  };

  // S-222 — wrap the context state so the side column sees a detached training.
  const originalContextState = runtime.contextState;
  runtime.contextState = () => {
    const base =
      typeof originalContextState === "function"
        ? originalContextState()
        : { ...(runtime.state ?? {}), onCommand: (command) => void runtime.send?.(command) };
    const active = runtime.activeSessionView ?? null;
    const training =
      active !== null &&
      typeof active === "object" &&
      active.mode === "diagnostic" &&
      (runtime.studyActive !== true ||
        runtime.sessionDetached === true ||
        (runtime.currentArea !== "concursos" && runtime.currentArea !== "estudar"));
    const detachedTraining = training || base.trainingInProgress === true;
    return {
      ...base,
      sessionActive: detachedTraining ? false : base.sessionActive,
      activeSessionView: active,
      currentArea: runtime.currentArea,
      sessionDetached: runtime.sessionDetached === true,
      studyMaterialId: runtime.studyMaterialId ?? base.studyMaterialId ?? null,
      trainingInProgress: detachedTraining,
    };
  };

  const contextColumn = context.createContextColumnController(runtime);

  const updateHeaderChrome = () => {
    const area =
      typeof runtime.currentArea === "string" && runtime.currentArea.length > 0 ? runtime.currentArea : "estudar";
    const state = runtime.contextState();
    contextColumn.apply(area);
    updatePageHeader(runtime, area, state);
    syncReadingDueLine(document, runtime, isReadingMode(document));
    styleSwitchMaterial(runtime.estudarSwitchMaterial ?? null);
    updateTutorNode(runtime);
    if (
      runtime.areaView !== null &&
      typeof runtime.areaView === "object" &&
      runtime.areaView.area === "reviews" &&
      Array.isArray(runtime.areaView.due)
    ) {
      runtime.reviewDueCount = runtime.areaView.due.length;
    }
    updateReviewBadge(runtime);
  };
  runtime.updateHeaderChrome = updateHeaderChrome;

  const originalRenderContext = runtime.renderContext;
  runtime.renderContext = () => {
    if (typeof originalRenderContext === "function") originalRenderContext();
    updateHeaderChrome();
  };

  updateModelChip();
  if (typeof runtime.renderContext === "function") {
    // Paint the initial page header/menu line without requiring another render.
    updateHeaderChrome();
  }
  void refreshReviewCount();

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
    contextToggle,
    pageHeader,
    searchButton,
    footerElement,
    updateModelsJsonWarning,
    updateModelChip,
    updateHeaderChrome,
    refreshReviewCount,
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
