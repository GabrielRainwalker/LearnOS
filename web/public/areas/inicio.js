/**
 * S-147 — the Início area: greeting, today's plan, "Hoje é diferente", the
 * active concurso, where the learner stopped and the week strip.
 *
 * S-149 adds the guided first use: when a step is still open, the four-step
 * guide replaces the plan. Completion is derived from the payload (Pi's model
 * config and the learner/evidence stores); the page stores only the display
 * preference "dismissed" in `localStorage`.
 *
 * Every action is an existing command sent through `/api/input`; the page never
 * writes state itself. `renderInicio` is the pure renderer the tests drive;
 * `render` is the router hook and loads the read-only views in a live browser
 * session. Outside one it keeps the S-142 placeholder.
 */
// S-173 — a static relative import carries no session token: the browser would
// ask for `config.js` without one and receive 401. Load the sibling dynamically
// with the same `?t=` suffix the shell uses, and load `module-suffix.js` the
// same way so it can build that suffix for the area.
const SESSION_TOKEN =
  typeof window === "undefined" || typeof window.location?.href !== "string"
    ? ""
    : (new URL(window.location.href).searchParams.get("t") ?? "");
const MODULE_SUFFIX = SESSION_TOKEN.length > 0 ? `?t=${encodeURIComponent(SESSION_TOKEN)}` : "";
const locationRef = typeof window === "undefined" ? undefined : window.location;
const { moduleSuffix } = await import(`../module-suffix.js${MODULE_SUFFIX}`);
const ui = await import(`../ui.js${moduleSuffix(locationRef)}`);
const { renderKeyRow, renderModelPicker, renderRoutineSection } = await import(
  `./config.js${moduleSuffix(locationRef)}`
);
const noticeFormat = await import(`../shell/notice-format.js${moduleSuffix(locationRef)}`);

export const AREA_ID = "inicio";
export const PLACEHOLDER_SPEC = "S-147";

/** S-149 — the only client-side preference of the guide. */
export const ONBOARDING_DISMISSED_KEY = "learning-os.onboarding.dismissed";

const ONBOARDING_STEPS = {
  model: {
    label: "Modelo e chave",
    title: "Escolha o modelo do tutor",
    note: "O tutor usa este modelo em todas as sessões. A chave fica só no auth.json local.",
  },
  routine: {
    label: "Sua rotina",
    title: "Quando você costuma estudar?",
    note: "O plano do dia, as revisões e o plano dos concursos usam estes horários.",
  },
  source: {
    label: "Primeiro material",
    title: "Importe seu primeiro PDF",
    note: "Importe seu primeiro PDF pela Biblioteca. O livro entra na estante.",
  },
  chapter: {
    label: "Pronto",
    title: "Divida em capítulos e comece o primeiro",
    note: "Na Biblioteca, divida o livro em capítulos e abra o primeiro para estudar.",
  },
};

function element(documentRef, tag, className, text) {
  const node = documentRef.createElement(tag);
  if (className) node.className = className;
  if (text !== undefined) node.textContent = text;
  return node;
}

function markCommand(node, command) {
  if (typeof command === "string" && command.trim().length > 0) {
    const first = command.trim().replace(/^\/+/, "").split(/\s+/u)[0] ?? "";
    if (typeof node.setAttribute === "function") node.setAttribute("data-command", first);
  }
  return node;
}

function button(documentRef, label, command, onCommand, options = {}) {
  const kind = options.kind ?? "secondary";
  const className = [
    "area-action",
    kind === "primary" ? "primary" : "",
    kind === "quiet" ? "quiet" : "",
    options.className ?? "",
  ]
    .filter(Boolean)
    .join(" ");
  const node = ui.button(documentRef, {
    label,
    kind,
    className,
    onClick: () => onCommand(command),
  });
  return markCommand(node, command);
}

/** S-243 — where a today block's Abrir navigates, never the command itself. */
export function planBlockHref(block) {
  if (block === null || typeof block !== "object") return "#/estudar";
  if (block.route === "revisoes" || block.kind === "review") return "#/revisoes";
  if (block.route === "concursos") return "#/concursos";
  const sourceId =
    typeof block.sourceId === "string" && block.sourceId.trim().length > 0 ? block.sourceId.trim() : null;
  if (sourceId !== null && (block.route === "estudar" || block.kind === "continue" || block.kind === "concurso")) {
    return `#/estudar/${encodeURIComponent(sourceId)}`;
  }
  if (block.kind === "concurso") return "#/concursos";
  return "#/estudar";
}

function navigate(doc, href) {
  try {
    const view = doc?.defaultView ?? (typeof window === "undefined" ? null : window);
    if (view === null || view === undefined || view.location === undefined || view.location === null) return;
    if (view.location.hash === href) return;
    view.location.hash = href;
    if (typeof view.dispatchEvent === "function") view.dispatchEvent({ type: "hashchange" });
  } catch {
    // Navigation failure keeps the current screen; no command is sent.
  }
}

function link(documentRef, label, href, className = "area-action") {
  const node = element(documentRef, "a", className, label);
  node.href = href;
  if (typeof node.setAttribute === "function") node.setAttribute("href", href);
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

function storageOf(documentRef) {
  try {
    return documentRef?.defaultView?.localStorage ?? globalThis.localStorage ?? null;
  } catch {
    return null;
  }
}

function readDismissed(documentRef) {
  try {
    return storageOf(documentRef)?.getItem(ONBOARDING_DISMISSED_KEY) === "1";
  } catch {
    return false;
  }
}

function writeDismissed(documentRef) {
  try {
    storageOf(documentRef)?.setItem(ONBOARDING_DISMISSED_KEY, "1");
  } catch {
    // A browser with storage disabled still dismisses for this render.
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
 * The router hook. With a live browser session it reads `/api/view/inicio`,
 * the S-132 model catalog and the S-148 routine grid, then paints the screen;
 * without one (no `document.defaultView`) it keeps the placeholder so the
 * shell tests and a bare module import still render.
 */
export function render(body, documentRef = globalThis.document) {
  const doc = documentRef ?? globalThis.document;
  const view = doc?.defaultView ?? null;
  const token = view === null ? "" : tokenOf(view);
  if (view === null || typeof view.fetch !== "function" || token === "") {
    return renderPlaceholder(body, doc);
  }

  body.replaceChildren();
  body.append(ui.loading(doc, { onRetry: () => void reload() }));

  const reload = async () => {
    const page = await loadPage(doc, token);
    renderInicio(withCatalogModel(page.view, page.catalog), body, onCommand, doc, {
      catalog: page.catalog,
      routine: page.routine,
      model: {
        apply: async (choice) => {
          const result = await postJson(doc, token, "/api/config/model", choice);
          await reload();
          return result;
        },
      },
      key: {
        save: async (provider, value) => {
          const result = await postJson(doc, token, "/api/config/key", { provider, key: value });
          void reload();
          return result;
        },
        remove: async (provider) => {
          const result = await deleteJson(doc, token, "/api/config/key", { provider });
          void reload();
          return result;
        },
      },
    });
  };

  // Every guide action is an existing command; reloading after it keeps the
  // derived steps honest without a second source of truth.
  const onCommand = (command) => {
    void sendCommand(doc, token, command).then(() => reload());
  };

  void reload().catch((error) => {
    body.replaceChildren(
      element(
        doc,
        "p",
        "toast error",
        noticeFormat.clientErrorNotice("Não consegui carregar a área. Tente de novo.", error),
      ),
    );
  });
  return body;
}

async function loadPage(documentRef, token) {
  const [view, catalog, routine] = await Promise.all([
    requestJson(documentRef, token, "/api/view/inicio"),
    requestJson(documentRef, token, "/api/config/models").catch(() => null),
    requestJson(documentRef, token, "/api/view/config.rotina").catch(() => null),
  ]);
  return { view, catalog, routine };
}

async function requestJson(documentRef, token, path, init = {}) {
  const response = await documentRef.defaultView.fetch(path, {
    ...init,
    headers: { ...(init.headers ?? {}), "X-Learning-OS-Token": token },
  });
  if (!response.ok) {
    let message = `resposta ${response.status}`;
    try {
      const body = await response.json();
      if (body !== null && typeof body === "object" && typeof body.error === "string") message = body.error;
    } catch {
      // Keep the status message when the body is not JSON.
    }
    throw new Error(message);
  }
  return response.json();
}

function postJson(documentRef, token, path, value) {
  return requestJson(documentRef, token, path, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(value),
  });
}

function deleteJson(documentRef, token, path, value) {
  return requestJson(documentRef, token, path, {
    method: "DELETE",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(value),
  });
}

async function sendCommand(documentRef, token, command) {
  await documentRef.defaultView.fetch("/api/input", {
    method: "POST",
    headers: { "Content-Type": "application/json", "X-Learning-OS-Token": token },
    body: JSON.stringify({ text: command }),
  });
}

/**
 * S-149 — an authenticated model is active when the chosen (current or default)
 * model's provider has a credential in the S-132 catalog. Exported because the
 * page and the tests share exactly this rule.
 */
export function catalogModelActive(catalog) {
  if (catalog === null || typeof catalog !== "object") return false;
  const chosen = catalog.current ?? catalog.default;
  if (chosen === null || typeof chosen !== "object" || typeof chosen.provider !== "string") return false;
  const providers = Array.isArray(catalog.providers) ? catalog.providers : [];
  const provider = providers.find(
    (entry) => entry !== null && typeof entry === "object" && entry.id === chosen.provider,
  );
  if (provider === undefined) return true;
  return provider.keyConfigured === true;
}

/** The live catalog can see Pi's current model; the server view cannot. */
function withCatalogModel(view, catalog) {
  if (view === null || typeof view !== "object") return view;
  const onboarding = view.onboarding;
  if (onboarding === null || typeof onboarding !== "object" || !Array.isArray(onboarding.steps)) return view;
  return {
    ...view,
    onboarding: {
      ...onboarding,
      steps: onboarding.steps.map((step) =>
        step !== null && typeof step === "object" && step.id === "model"
          ? { ...step, done: step.done === true || catalogModelActive(catalog) }
          : step,
      ),
    },
  };
}

/** Draws the `inicio` payload with `textContent` only. */
export function renderInicio(view, body, onCommand, documentRef = globalThis.document, options = {}) {
  const doc = documentRef ?? globalThis.document;
  const command = typeof onCommand === "function" ? onCommand : () => {};
  const skipped = new Set();
  const steps = Array.isArray(view.onboarding?.steps) ? view.onboarding.steps : [];
  let dismissed = view.onboarding?.dismissed === true || readDismissed(doc);

  const currentStep = () => steps.find((step) => step.done !== true && !skipped.has(step.id)) ?? null;
  const guideVisible = () => steps.length > 0 && currentStep() !== null && !dismissed;

  const paint = () => {
    body.replaceChildren();
    paintHeader(view, body, doc);
    // S-179 — a missing PDF reader is a startup warning, not a hidden error.
    paintPopplerWarning(view, body, doc);
    // S-165 — the synced-folder notice comes before the plan and the guide.
    paintSyncNotice(view, body, doc, command);
    if (guideVisible()) {
      paintOnboarding(view, body, doc, command, options, currentStep(), {
        skipped,
        paint,
        dismiss: () => {
          dismissed = true;
          writeDismissed(doc);
          paint();
        },
      });
    } else {
      paintHome(view, body, doc, command);
    }
    paintActions(view, body, doc, command);
  };

  paint();
  return body;
}

function dateLabelOf(view) {
  if (typeof view?.dateLabel === "string" && view.dateLabel.length > 0) return view.dateLabel;
  const value = typeof view?.date === "string" ? view.date : "";
  const match = /^(\d{4})-(\d{2})-(\d{2})$/u.exec(value);
  if (match === null) return value;
  const date = new Date(Date.UTC(Number(match[1]), Number(match[2]) - 1, Number(match[3])));
  return new Intl.DateTimeFormat("pt-BR", {
    weekday: "long",
    day: "numeric",
    month: "long",
    timeZone: "UTC",
  }).format(date);
}

function paintHeader(view, body, doc) {
  const header = element(doc, "header", "inicio-header");
  header.append(
    element(doc, "h3", undefined, view.greeting ?? "Olá"),
    element(doc, "p", "area-note", `${dateLabelOf(view)} · rotina: ${view.routine?.label ?? "sem rotina"}`),
  );
  body.append(header);
}

/**
 * S-179 — "Leitor de PDF (Poppler)" with the install steps for the learner's
 * OS. The view only carries the notice when `pdftotext` or `pdftoppm` is missing.
 */
function paintPopplerWarning(view, body, doc) {
  const notice = view.poppler;
  if (notice === null || typeof notice !== "object" || typeof notice.message !== "string") return;
  const section = element(doc, "section", "inicio-poppler");
  section.append(element(doc, "h3", undefined, "Leitor de PDF (Poppler)"));
  section.append(element(doc, "p", "area-note", notice.message));
  body.append(section);
}

/**
 * S-165 — "Há progresso mais novo do <aparelho>". "Trazer" sends the command
 * the learner chose; "Agora não" only dismisses this render, never a state.
 */
function paintSyncNotice(view, body, doc, onCommand) {
  const notice = view.sync;
  if (notice === null || typeof notice !== "object" || typeof notice.message !== "string") return;

  const section = element(doc, "section", "inicio-sync");
  section.append(element(doc, "h3", undefined, "Dois computadores"));
  section.append(element(doc, "p", "inicio-sync-message", notice.message));

  const actions = element(doc, "div", "inicio-sync-actions");
  for (const action of Array.isArray(notice.actions) ? notice.actions : []) {
    if (action === null || typeof action !== "object" || typeof action.command !== "string") continue;
    actions.append(button(doc, action.label, action.command, onCommand));
  }
  const later = ui.button(doc, {
    label: "Agora não",
    className: "area-action",
    onClick: () => {
      if (typeof section.remove === "function") section.remove();
      else section.hidden = true;
    },
  });
  actions.append(later);
  section.append(actions);
  body.append(section);
}

function hasRoutine(view) {
  return view !== null && typeof view === "object" && view.routine !== null && view.routine !== undefined;
}

/**
 * S-224 — the one primary action of the Agora card, in priority order:
 * a running training/simulation, due reviews, the last material with work
 * left, then the library. Exported so the rule is tested without the DOM.
 */
export function agoraAction(view) {
  if (view !== null && typeof view === "object") {
    if (view.trainingInProgress === true) {
      return { kind: "training", label: "continuar treino", command: "/exam next" };
    }
    const dueCount = Number.isFinite(view.dueCount) ? Math.max(0, Math.trunc(view.dueCount)) : 0;
    if (dueCount > 0) {
      return { kind: "reviews", label: `fazer as revisões (${dueCount})`, href: "#/revisoes" };
    }
    const material = view.lastMaterial ?? null;
    if (
      material !== null &&
      typeof material === "object" &&
      typeof material.sourceId === "string" &&
      material.sourceId.length > 0
    ) {
      const title =
        typeof material.title === "string" && material.title.trim().length > 0
          ? material.title.trim()
          : material.sourceId;
      const ord = material.chapter?.ord;
      const suffix = Number.isInteger(ord) && ord > 0 ? ` · cap. ${ord}` : "";
      return {
        kind: "material",
        label: `continuar ${title}${suffix}`,
        href: `#/estudar/${encodeURIComponent(material.sourceId)}`,
      };
    }
  }
  return { kind: "library", label: "escolher o que estudar", href: "#/biblioteca" };
}

function paintAgora(view, doc, onCommand) {
  const section = element(doc, "section", "card inicio-agora");
  section.append(element(doc, "p", "kicker inicio-agora-kicker", "Agora"));
  const action = agoraAction(view);
  section.setAttribute("data-agora", action.kind);

  const primaryRow = element(doc, "div", "inicio-agora-actions");
  let primary;
  if (typeof action.href === "string") {
    primary = link(doc, action.label, action.href, "btn btn--primary area-action primary inicio-agora-primary");
  } else {
    primary = button(doc, action.label, action.command, onCommand, {
      kind: "primary",
      className: "inicio-agora-primary",
    });
  }
  primaryRow.append(primary);
  section.append(primaryRow);

  const secondary = [];
  if (action.kind !== "reviews") secondary.push({ label: "ver revisões", href: "#/revisoes" });
  if (action.kind !== "library") secondary.push({ label: "escolher na biblioteca", href: "#/biblioteca" });
  if (!hasRoutine(view) && secondary.length < 2) secondary.push({ label: "definir rotina", href: "#/config/rotina" });
  if (secondary.length > 0) {
    const row = element(doc, "div", "inicio-agora-secondary");
    for (const item of secondary.slice(0, 2)) {
      row.append(link(doc, item.label, item.href, "btn btn--quiet inicio-secondary-link"));
    }
    section.append(row);
  }
  return section;
}

function routineInvitation(doc) {
  const section = element(doc, "section", "card inicio-routine-invite");
  section.append(element(doc, "p", "inicio-routine-invite-text", "Defina sua rotina para eu planejar o dia"));
  section.append(link(doc, "Definir rotina", "#/config/rotina", "btn btn--secondary inicio-routine-link"));
  return section;
}

function paintHome(view, body, doc, onCommand) {
  const home = element(doc, "div", "inicio-home");
  home.append(paintAgora(view, doc, onCommand));

  const layout = element(doc, "div", "inicio-layout");
  const context = element(doc, "div", "inicio-context");
  if (hasRoutine(view)) {
    layout.append(paintPlan(view, doc, onCommand));
    context.append(differentPanel(view, doc, onCommand));
  } else {
    // S-264 — no routine: the invitation takes the left column's place instead
    // of an empty "Hoje · sem plano" card, and the right column never repeats it.
    layout.append(routineInvitation(doc));
  }
  const concurso = concursoSection(view.concurso, doc, onCommand);
  if (concurso !== null) context.append(concurso);
  context.append(weekSection(view.week, doc, view.date));
  layout.append(context);

  home.append(layout);
  body.append(home);
}

function paintPlan(view, doc, onCommand) {
  const section = element(doc, "section", "inicio-today");
  const plan = Array.isArray(view.plan) ? view.plan.filter((block) => block !== null && block.demo !== true) : [];
  const planned =
    typeof view.plannedMinutes === "number" && Number.isFinite(view.plannedMinutes)
      ? view.plannedMinutes
      : plan.reduce((total, block) => total + (typeof block.minutes === "number" ? block.minutes : 0), 0);
  section.append(
    element(
      doc,
      "h3",
      "inicio-today-title",
      plan.length > 0 ? `Hoje · ${formatMinutes(planned)} planejados` : "Hoje · sem plano",
    ),
  );
  if (plan.length > 0) {
    const list = element(doc, "ol", "inicio-plan rule-list");
    for (const block of plan) {
      const item = element(doc, "li", `inicio-block ${block.kind}`);
      item.append(
        element(doc, "span", "inicio-block-label", block.label),
        element(doc, "span", "sep", " "),
        element(doc, "span", "inicio-block-minutes", `${block.minutes} min`),
      );
      const href = planBlockHref(block);
      const open = markCommand(
        ui.button(doc, {
          label: "Abrir",
          className: "area-action inicio-block-open",
          onClick: () => navigate(doc, href),
        }),
        block.command,
      );
      open.href = href;
      item.append(open);
      list.append(item);
    }
    section.append(list);
  }
  return section;
}

function paintActions(view, body, doc, onCommand) {
  for (const action of view.actions ?? []) {
    if (action !== null && typeof action === "object" && typeof action.command === "string") {
      body.append(button(doc, action.label, action.command, onCommand));
    }
  }
}

/** S-149 — the four-step guide that replaces the plan while a step is open. */
function paintOnboarding(view, body, doc, onCommand, options, current, state) {
  const meta = ONBOARDING_STEPS[current.id] ?? ONBOARDING_STEPS.model;
  const section = element(doc, "section", "inicio-onboarding");
  const position = view.onboarding.steps.indexOf(current) + 1;
  section.append(element(doc, "p", "area-note", `Primeiro uso · passo ${position} de ${view.onboarding.steps.length}`));
  section.append(element(doc, "h3", undefined, meta.title));

  const list = element(doc, "ol", "onboarding-steps");
  list.setAttribute("aria-label", "Passos");
  view.onboarding.steps.forEach((step, index) => {
    const stepMeta = ONBOARDING_STEPS[step.id] ?? ONBOARDING_STEPS.model;
    const item = element(
      doc,
      "li",
      step.done === true
        ? "onboarding-step done"
        : step.id === current.id
          ? "onboarding-step current"
          : "onboarding-step",
    );
    item.append(element(doc, "span", "onboarding-step-number", step.done === true ? "✓" : String(index + 1)));
    item.append(element(doc, "span", "sep", " "), element(doc, "span", "onboarding-step-label", stepMeta.label));
    if (step.done === true) {
      item.append(element(doc, "span", "sep", " "), element(doc, "span", "onboarding-step-state", "concluído"));
    } else if (step.id === current.id) {
      item.append(element(doc, "span", "sep", " "), element(doc, "span", "onboarding-step-state", "agora"));
    }
    list.append(item);
  });
  // S-179 — the guide names the PDF reader before the first import can need it.
  if (view.poppler !== null && typeof view.poppler === "object" && typeof view.poppler.message === "string") {
    const popplerStep = element(doc, "li", "onboarding-step poppler");
    popplerStep.append(
      element(doc, "span", "onboarding-step-number", "!"),
      element(doc, "span", "sep", " "),
      element(doc, "span", "onboarding-step-label", "Leitor de PDF (Poppler)"),
      element(doc, "span", "sep", " "),
      element(doc, "span", "onboarding-step-state", "falta instalar"),
    );
    list.append(popplerStep);
  }
  section.append(list);
  section.append(element(doc, "p", "area-note", meta.note));
  if (view.poppler !== null && typeof view.poppler === "object" && typeof view.poppler.message === "string") {
    section.append(element(doc, "p", "area-note onboarding-poppler", view.poppler.message));
  }
  section.append(onboardingStepBody(current, doc, onCommand, options));

  const footer = element(doc, "div", "onboarding-footer");
  const skip = ui.button(doc, {
    label: "Pular por enquanto",
    className: "area-action",
    onClick: () => {
      state.skipped.add(current.id);
      state.paint();
    },
  });
  const dismiss = ui.button(doc, {
    label: "Dispensar guia",
    className: "area-action",
    onClick: () => state.dismiss(),
  });
  footer.append(skip, dismiss);
  section.append(footer);
  body.append(section);
}

/** Each step reuses the screen the learner already knows. */
function onboardingStepBody(step, doc, onCommand, options) {
  const box = element(doc, "div", `onboarding-step-body ${step.id}`);

  if (step.id === "model") {
    if (options.catalog !== null && options.catalog !== undefined) {
      const picker = element(doc, "div", "onboarding-model-picker");
      box.append(picker);
      renderModelPicker(picker, options.catalog, doc, options.model ?? {});
      for (const provider of onboardingProviders(options.catalog)) {
        box.append(renderKeyRow(provider, options.key ?? {}, doc).element);
      }
    } else {
      box.append(element(doc, "p", "area-note", "Escolha o modelo e a chave em Configurações."));
    }
    box.append(link(doc, "Abrir Configurações", "#/config"));
    return box;
  }

  if (step.id === "routine") {
    if (options.routine !== null && options.routine !== undefined) {
      const grid = element(doc, "div", "onboarding-routine");
      box.append(grid);
      renderRoutineSection(options.routine, grid, doc, { onCommand });
    } else {
      box.append(element(doc, "p", "area-note", "A rotina fica em Configurações, na grade da semana."));
    }
    box.append(link(doc, "Abrir rotina", "#/config"));
    return box;
  }

  if (step.id === "source") {
    box.append(element(doc, "p", "area-note", "Aceita PDF, EPUB ou digitação. A importação usa o tutor."));
    box.append(link(doc, "Abrir Biblioteca", "#/biblioteca"));
    return box;
  }

  box.append(element(doc, "p", "area-note", "Cada capítulo vira um objetivo de estudo com páginas e itens."));
  box.append(link(doc, "Ver capítulos", "#/biblioteca"));
  return box;
}

/** Providers worth showing in the guide: those with a model or a saved key. */
function onboardingProviders(catalog) {
  const providers = Array.isArray(catalog?.providers) ? catalog.providers : [];
  const offered = new Set((Array.isArray(catalog?.models) ? catalog.models : []).map((model) => model.provider));
  return providers.filter(
    (provider) =>
      provider !== null &&
      typeof provider === "object" &&
      (provider.keyConfigured === true || offered.has(provider.id)),
  );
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

  const custom = ui.input(doc, {
    type: "number",
    className: "input inicio-custom",
    min: 1,
    max: 1440,
    ariaLabel: "minutos de hoje",
  });
  const customButton = ui.button(doc, {
    label: "personalizado",
    className: "area-action",
    onClick: () => {
      const minutes = Number.parseInt(String(custom.value ?? ""), 10);
      if (Number.isInteger(minutes) && minutes > 0) onCommand(`/hoje ${minutes}min`);
    },
  });
  group.append(
    ui.field(doc, { label: "Minutos de hoje", control: custom }),
    customButton,
    button(doc, "Hoje não vou estudar", "/hoje off", onCommand),
  );

  panel.append(group);
  panel.append(element(doc, "p", "area-note", "Vale só para hoje. Amanhã volta a rotina."));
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
    element(doc, "p", "inicio-concurso-studied area-note", `${concurso.studied} de ${concurso.total} objetos`),
  );
  section.append(
    element(
      doc,
      "p",
      "inicio-concurso-weakest area-note",
      `Mais fraco: ${concurso.weakest.label} (${percent(concurso.weakest.percent)})`,
    ),
  );
  const actions = element(doc, "div", "inicio-concurso-actions");
  for (const action of concurso.actions ?? []) {
    if (action !== null && typeof action === "object" && typeof action.command === "string") {
      const mapped = concursoActionLabel(action.label);
      actions.append(
        button(doc, mapped.label, action.command, onCommand, {
          kind: mapped.kind,
          className: "inicio-concurso-action",
        }),
      );
    }
  }
  section.append(actions);
  return section;
}

function concursoActionLabel(label) {
  const lower = String(label ?? "").toLowerCase();
  if (lower.includes("estudar")) return { label: "Estudar o mais fraco", kind: "primary" };
  if (lower.includes("treinar")) return { label: "Treinar", kind: "secondary" };
  if (lower.includes("edital")) return { label: "Ver edital", kind: "secondary" };
  return { label: String(label ?? ""), kind: "secondary" };
}

function weekSection(week, doc, todayDate) {
  const section = element(doc, "section", "inicio-week");
  section.append(element(doc, "h3", undefined, "Esta semana"));

  const grid = element(doc, "div", "inicio-week-grid");
  const days = Array.isArray(week) ? week : [];
  for (const day of days) {
    if (day === null || typeof day !== "object") continue;
    const isToday =
      day.isToday === true || (typeof day.date === "string" && typeof todayDate === "string" && day.date === todayDate);
    const cell = element(
      doc,
      "span",
      ["inicio-day", day.exception ? "exception" : "", isToday ? "today" : ""].filter(Boolean).join(" "),
    );
    if (typeof day.date === "string") cell.setAttribute("data-date", day.date);
    if (isToday) cell.setAttribute("aria-current", "date");
    cell.append(element(doc, "span", "inicio-day-name", day.label ?? ""));
    const minutes = typeof day.minutes === "number" && Number.isFinite(day.minutes) ? day.minutes : 0;
    const attempts = typeof day.attempts === "number" && Number.isFinite(day.attempts) ? day.attempts : 0;
    if (minutes > 0) {
      cell.append(
        element(doc, "span", "sep", " "),
        element(doc, "strong", "inicio-day-minutes", formatMinutes(minutes)),
      );
    } else {
      cell.append(element(doc, "span", "sep", " "), element(doc, "span", "inicio-day-dot", ""));
    }
    if (attempts > 0) {
      cell.append(
        element(doc, "span", "sep", " "),
        element(doc, "span", "inicio-day-attempts", `${attempts} ${attempts === 1 ? "tentativa" : "tentativas"}`),
      );
    }
    if (day.reviewsDone === true) {
      const dot = element(doc, "span", "inicio-day-review-dot", "");
      dot.setAttribute("aria-label", "revisão feita");
      dot.title = "revisão feita";
      cell.append(element(doc, "span", "sep", " "), dot);
    }
    grid.append(cell);
  }
  section.append(grid);

  for (const day of days) {
    if (day !== null && typeof day === "object" && day.note) {
      section.append(element(doc, "p", "area-note", `${day.label}: ${day.note}`));
    }
  }
  return section;
}
