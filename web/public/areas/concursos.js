/**
 * S-153 — the Concursos area.
 *
 * The area now starts with a concurso selector and four sub-tabs: Visão geral
 * (the edital and its S-152 rules, with origin and status), Estudar (the edital
 * objects in plan order, with sources and source search, S-156), Provas (the
 * S-133 lists, moved here) and Progresso (the concurso's simulations and
 * weakest objects). Every button only sends an existing command; the server
 * remains the only reader.
 *
 * The simulation card is the S-134 one, now in focus mode: while it is on the
 * page, `body.focus-mode` hides the side menu and the context column (the CSS
 * lives in `app.css`); submission or the deadline brings them back.
 */

/** The five sub-tabs at the top of Concursos. `view` is the `/api/view/` suffix. */
export const CONCURSO_TABS = [
  { id: "visao", label: "Visão geral", view: "concursos.visao" },
  { id: "estudar", label: "Estudar", view: "concursos.estudar" },
  { id: "treinar", label: "Treinar", view: "provas.simulados" },
  { id: "provas", label: "Provas e bancos", view: "provas.bancos" },
  { id: "progresso", label: "Progresso", view: "concursos.progresso" },
];

/** The old S-133 Provas sub-tabs stay exported for callers and its route ids. */
export const PROVAS_TABS = [
  { id: "perfis", label: "Perfis", view: "provas.perfis" },
  { id: "bancos", label: "Bancos", view: "provas.bancos" },
  { id: "simulados", label: "Simulados", view: "provas.simulados" },
  { id: "desempenho", label: "Desempenho", view: "provas.desempenho" },
];

/** S-229 — the canonical hash of the training tab and the old provas alias. */
export const TREINAR_HASH = "#/concursos/treinar";

/** S-259 — tab ids are reserved words; none can open a profile by itself. */
const CONCURSO_TAB_IDS = new Set(CONCURSO_TABS.map((tab) => tab.id));

/** The hash a Concursos route should land on; `#/concursos/provas` is Treinar. */
export function concursoHashTarget(hash) {
  if (typeof hash !== "string") return hash;
  const path = hash.split("?")[0];
  return path === "#/concursos/provas" ? TREINAR_HASH : hash;
}

/** S-259 — parses `#/concursos`, `#/concursos/<id>` and `#/concursos/<id>/<tab>`. */
export function concursoRouteForHash(hash) {
  const path = typeof hash === "string" ? hash.split("?")[0] : "";
  if (path !== "#/concursos" && !path.startsWith("#/concursos/")) return { kind: "other" };
  if (path === "#/concursos" || path === "#/concursos/") return { kind: "index" };
  const raw = path
    .slice("#/concursos/".length)
    .split("/")
    .filter((part) => part.length > 0);
  let segments;
  try {
    segments = raw.map((part) => decodeURIComponent(part));
  } catch {
    segments = raw;
  }
  if (segments.length === 1) {
    const only = segments[0] ?? "";
    if (CONCURSO_TAB_IDS.has(only)) return { kind: "legacy-tab", tab: only };
    return { kind: "detail", profileId: only, tab: "visao" };
  }
  if (segments.length >= 2) {
    const profileId = segments[0] ?? "";
    const second = segments[1] ?? "";
    const tab = CONCURSO_TAB_IDS.has(second) ? second : "visao";
    return { kind: "detail", profileId, tab };
  }
  return { kind: "index" };
}

/** S-259 — a profile id equal to a tab id opens with its tab, never single-segment. */
export function concursoDetailHash(profileId, tab) {
  const id = encodeURIComponent(String(profileId ?? ""));
  const chosen = typeof tab === "string" && CONCURSO_TAB_IDS.has(tab) ? tab : "visao";
  if (chosen === "visao" && !CONCURSO_TAB_IDS.has(String(profileId ?? ""))) return `#/concursos/${id}`;
  return `#/concursos/${id}/${chosen}`;
}

/** S-259 — a legacy single-tab hash lands on the selected concurso's tab. */
export function legacyConcursoTabTarget(hash, selectedProfileId) {
  const route = concursoRouteForHash(hash);
  if (route.kind !== "legacy-tab") return typeof hash === "string" ? hash : "";
  const selected = typeof selectedProfileId === "string" ? selectedProfileId.trim() : "";
  if (selected.length === 0) return "#/concursos";
  return `#/concursos/${encodeURIComponent(selected)}/${route.tab}`;
}

function selectedIdOf(value) {
  if (typeof value === "string") return value.trim();
  if (value === null) return "";
  if (value !== null && typeof value === "object") return selectedConcursoId(value);
  return undefined;
}

/** S-229/S-259 — redirects old Provas hashes and legacy single-tab hashes in place. */
export function redirectOldConcursoHash(windowRef = typeof window !== "undefined" ? window : undefined, selected) {
  const location = windowRef?.location;
  if (location === null || location === undefined) return null;
  const current = typeof location.hash === "string" ? location.hash : "";
  const oldTarget = concursoHashTarget(current);
  if (oldTarget !== current) {
    writeRedirect(location, oldTarget);
    return oldTarget;
  }
  const wanted = selectedIdOf(selected);
  if (wanted === undefined) return null;
  const target = legacyConcursoTabTarget(current, wanted);
  if (target === current) return null;
  writeRedirect(location, target);
  return target;
}

function writeRedirect(location, target) {
  if (typeof location.replace === "function") location.replace(target);
  else location.hash = target;
}

/** S-229 — the learner profile name as the screen says it, never `default`. */
export function learnerProfileLabel(name) {
  const value = typeof name === "string" ? name.trim() : "";
  if (value.length === 0 || value === "default") return "Perfil padrão";
  return value;
}

/** S-229 — the old `#/concursos/provas` opened directly redirects to Treinar. */
try {
  redirectOldConcursoHash();
} catch {
  // A document-less test cannot redirect; the renderer tries again.
}

/** The simulation card class that hides the menu and the context column. */
export const FOCUS_CLASS = "focus-mode";

// S-143 — statements and options carry LaTeX; KaTeX is vendored like every
// other static file, so the import repeats the session token.
const SESSION_TOKEN =
  typeof window === "undefined" || typeof window.location?.href !== "string"
    ? ""
    : (new URL(window.location.href).searchParams.get("t") ?? "");
const MODULE_SUFFIX = SESSION_TOKEN.length > 0 ? `?t=${encodeURIComponent(SESSION_TOKEN)}` : "";
const math = await import(`../math.js${MODULE_SUFFIX}`);
const ui = await import(`../ui.js${MODULE_SUFFIX}`);
const noticeFormat = await import(`../shell/notice-format.js${MODULE_SUFFIX}`);
const { formatUsd } = await import(`./progresso.js${MODULE_SUFFIX}`);

function formatDateText(value) {
  if (typeof value !== "string" || value.length === 0) return "";
  const ms = Date.parse(value);
  if (!Number.isFinite(ms)) return "";
  return new Intl.DateTimeFormat("pt-BR", {
    day: "2-digit",
    month: "2-digit",
    year: "numeric",
    timeZone: "UTC",
  }).format(new Date(ms));
}

function domElement(documentRef, tag, className, text) {
  const node = documentRef.createElement(tag);

  if (className) node.className = className;

  if (text !== undefined) node.textContent = text;

  return node;
}

/**
 * S-143 — writes a statement or option that may contain `$…$`. The plain text
 * is assigned first (a DOM-free caller keeps the accessible text), then a real
 * document swaps in the text nodes and KaTeX output.
 */
function writeMath(node, text, documentRef) {
  const value = typeof text === "string" ? text : "";
  node.textContent = value;
  if (typeof documentRef.createDocumentFragment === "function") {
    node.replaceChildren(math.renderMath(value, documentRef));
  }
  return node;
}

function appendActions(container, actions, onCommand, documentRef) {
  const doc = documentRef ?? container.ownerDocument ?? globalThis.document;
  for (const action of actions ?? []) {
    if (action !== null && typeof action === "object" && typeof action.command === "string") {
      const node = markCommand(
        ui.button(doc, {
          label: action.label,
          className: "area-action",
          onClick: () => onCommand(action.command),
        }),
        commandFamily(action.command),
      );
      container.append(node);
    }
  }
}

/** S-197 — the command the control sends, in the map's `data-command` form. */
function markCommand(node, command) {
  if (typeof command === "string" && command.trim().length > 0) {
    node.setAttribute("data-command", command.trim().replace(/^\/+/, ""));
  }
  return node;
}

const CONCURSOS_SUBCOMMANDS = [
  "build",
  "generate",
  "show",
  "regions",
  "remove",
  "import",
  "add",
  "from-edital",
  "link",
  "study",
  "rules",
  "list",
  "history",
  "report",
  "regrade",
  "submit",
  "confirm",
  "contest",
  "next",
  "remediate",
  "retest",
];

/** S-197 — the map key of a command: the first token, plus a known subcommand. */
function commandFamily(command) {
  const tokens = String(command ?? "")
    .trim()
    .replace(/^\/+/, "")
    .split(/\s+/u);
  const first = tokens[0] ?? "";
  const second = tokens[1] ?? "";
  return CONCURSOS_SUBCOMMANDS.includes(second) ? `${first} ${second}` : first;
}

/**
 * S-133 — builds the `/exam` text from the form. It only assembles the command:
 * the server sends it through `POST /api/input`, exactly as if typed.
 * S-153 — `diagnostic` appends `--diagnostic` for the Treino diagnóstico.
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
  if (choice.diagnostic === true || choice.mode === "diagnostic") parts.push("--diagnostic");
  return parts.join(" ");
}

/** S-152 — `/concurso rules confirm` for the drafts the learner selected. */
export function confirmRulesCommand(profileId, keys = []) {
  const id = typeof profileId === "string" ? profileId.trim() : "";
  const chosen = [...new Set((keys ?? []).map((key) => String(key).trim()).filter((key) => key.length > 0))].sort();
  const parts = ["/concurso", "rules", "confirm"];
  if (id.length > 0) parts.push(id);
  parts.push(...chosen);
  return parts.join(" ");
}

/** Where a rule came from, in the words of the design. */
export function ruleOriginLabel(origin) {
  if (origin === null || typeof origin !== "object") return "origem desconhecida";
  const ref = typeof origin.ref === "string" ? origin.ref.trim() : "";
  if (origin.kind === "past_exam") return `provas ${ref}`.trim();
  if (ref.length > 0) return ref;
  return origin.kind === "learner" ? "você disse" : "origem desconhecida";
}

function ruleValueText(value) {
  if (Array.isArray(value)) return value.join(", ");
  if (value !== null && typeof value === "object") return JSON.stringify(value);
  return String(value);
}

const QUESTION_KIND_LABELS = {
  multiple_choice: "múltipla escolha",
  true_false: "certo ou errado",
  short_answer: "resposta curta",
  discursive: "discursiva",
};

function concursoKindLabel(kind) {
  const value = String(kind ?? "");
  return QUESTION_KIND_LABELS[value] ?? value.replaceAll("_", " ").trim();
}

function skillDisplayLabel(skill, knowledge = []) {
  const known = Array.isArray(knowledge) ? knowledge.find((entry) => entry.skill === skill) : undefined;
  if (known !== undefined && typeof known.label === "string" && known.label.trim().length > 0) {
    return known.label.trim();
  }
  const words = String(skill ?? "")
    .replaceAll("_", " ")
    .replaceAll("-", " ")
    .trim();
  if (words.length === 0) return String(skill ?? "");
  return words.charAt(0).toUpperCase() + words.slice(1);
}

function bankTitle(bank) {
  const board = typeof bank?.board === "string" ? bank.board.trim() : "";
  const year = bank?.year === undefined || bank?.year === null ? "" : String(bank.year);
  const named = [board, year].filter((part) => part.length > 0).join(" ");
  if (named.length > 0) return named;
  const origin = bank?.origin === "official" ? "prova oficial" : "banco de questões";
  return origin;
}

function bankOriginLabel(origin) {
  if (origin === "official") return "oficial";
  if (origin === "generated") return "gerado";
  if (origin === "imported") return "importado";
  return "banco";
}

function commandButton(documentRef, label, command, onCommand, className = "area-action") {
  // S-192 — a classifier that already carries `primary` must also be the filled
  // button, not only the outlined secondary component.
  const kind = String(className).split(/\s+/).includes("primary") ? "primary" : "secondary";
  return markCommand(
    ui.button(documentRef, {
      label,
      kind,
      className,
      onClick: () => {
        if (typeof onCommand === "function") onCommand(command);
      },
    }),
    commandFamily(command),
  );
}

function radio(documentRef, name, className, label, checked, description) {
  const card = ui.radioCard(documentRef, {
    label,
    description,
    name,
    checked: checked === true,
    className: "exam-mode-option",
    inputClassName: className,
  });
  return { wrapper: card, input: card.control };
}

let examFormSequence = 0;

/** The "iniciar simulado" form: bank or profile, N, minutes, kind, mode and skills. */
export function renderExamForm(container, documentRef, onCommand, preset = {}) {
  const form = domElement(documentRef, "div", "exam-form");
  const source = ui.select(documentRef, { className: "select exam-source" });
  for (const [value, label] of [
    ["bank", "banco"],
    ["profile", "perfil"],
  ]) {
    const option = domElement(documentRef, "option", undefined, label);
    option.value = value;
    source.append(option);
  }
  source.value = preset.source === "profile" ? "profile" : "bank";

  const id = ui.input(documentRef, {
    type: "text",
    className: "input exam-id",
    placeholder: "id do banco ou perfil",
    value: typeof preset.id === "string" ? preset.id : "",
    autocomplete: "off",
  });

  const n = ui.input(documentRef, {
    type: "number",
    className: "input exam-n",
    min: 1,
    placeholder: "N",
    value: preset.n === undefined ? undefined : String(preset.n),
  });

  const minutes = ui.input(documentRef, {
    type: "number",
    className: "input exam-minutes",
    min: 1,
    placeholder: "minutos",
    value: preset.minutes === undefined ? undefined : String(preset.minutes),
  });

  const kind = ui.select(documentRef, { className: "select exam-kind" });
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

  const skills = ui.input(documentRef, {
    type: "text",
    className: "input exam-skills",
    placeholder: "habilidades (separadas por vírgula)",
    autocomplete: "off",
  });

  const modeName = `exam-mode-${examFormSequence++}`;
  const simulation = radio(documentRef, modeName, "exam-mode-simulation", "Simulado de prova", true);
  const diagnostic = radio(documentRef, modeName, "exam-mode-diagnostic", "Treino diagnóstico", false);
  const modes = domElement(documentRef, "div", "exam-modes");
  modes.append(simulation.wrapper, diagnostic.wrapper);

  const start = markCommand(
    ui.button(documentRef, {
      label: "iniciar simulado",
      kind: "primary",
      className: "area-action exam-start",
      onClick: () => {
        if (typeof onCommand !== "function") return;
        onCommand(
          examCommand({
            source: source.value,
            id: id.value,
            n: n.value,
            minutes: minutes.value,
            kind: kind.value,
            skills: skills.value,
            diagnostic: diagnostic.input.checked,
          }),
        );
      },
    }),
    "exam",
  );

  form.append(
    modes,
    ui.field(documentRef, { label: "Fonte", control: source }),
    ui.field(documentRef, { label: "Banco ou perfil", control: id }),
    ui.field(documentRef, { label: "Questões", control: n }),
    ui.field(documentRef, { label: "Minutos", control: minutes }),
    ui.field(documentRef, { label: "Tipo", control: kind }),
    ui.field(documentRef, { label: "Habilidades", control: skills }),
    start,
  );
  container.append(form);
  return {
    element: form,
    source,
    id,
    n,
    minutes,
    kind,
    skills,
    modes,
    diagnostic: diagnostic.input,
    start,
  };
}

/** S-153 — the "Novo simulado" panel kept for old callers; S-229 removed its selector. */
export function renderNovoSimulado(container, view, documentRef, onCommand) {
  const panel = domElement(documentRef, "section", "area-group novo-simulado");
  panel.append(domElement(documentRef, "h3", undefined, "Novo simulado"));

  const profiles = Array.isArray(view?.concursoProfiles) ? view.concursoProfiles : [];
  const selectedProfile =
    typeof view?.profile?.profileId === "string"
      ? view.profile.profileId
      : typeof view?.selectedProfileId === "string"
        ? view.selectedProfileId
        : (profiles[0]?.profileId ?? "");

  const modes = domElement(documentRef, "div", "exam-modes");
  const simulation = radio(documentRef, "novo-simulado-mode", "exam-mode-simulation", "Simulado de prova", true);
  const diagnostic = radio(documentRef, "novo-simulado-mode", "exam-mode-diagnostic", "Treino diagnóstico", false);
  modes.append(simulation.wrapper, diagnostic.wrapper);

  const start = markCommand(
    ui.button(documentRef, {
      label: "começar simulado",
      kind: "primary",
      className: "area-action primary exam-start",
      onClick: () => {
        if (typeof onCommand !== "function") return;
        const id = selectedProfile.length > 0 ? selectedProfile : (profiles[0]?.profileId ?? "");
        onCommand(examCommand({ source: "profile", id, diagnostic: diagnostic.input.checked }));
      },
    }),
    "exam",
  );

  panel.append(modes, start);
  panel.append(
    domElement(documentRef, "p", "area-note", "Durante o simulado o tutor não ajuda. A correção sai na entrega."),
  );
  container.append(panel);
  return { element: panel, start, diagnostic: diagnostic.input };
}

/** S-229 — the Treinar tab: one form, one primary "Começar", no second selector. */
export function renderTreinarForm(container, view, documentRef, onCommand) {
  const panel = domElement(documentRef, "section", "card treinar-form");
  panel.append(domElement(documentRef, "p", "kicker", "Treinar"));
  panel.append(domElement(documentRef, "h3", "concurso-section-title", "Novo treino"));

  const profiles = Array.isArray(view?.profiles)
    ? view.profiles
    : Array.isArray(view?.concursoProfiles)
      ? view.concursoProfiles
      : [];
  const selectedProfile =
    typeof view?.profile?.profileId === "string"
      ? view.profile.profileId
      : typeof view?.selectedProfileId === "string"
        ? view.selectedProfileId
        : (profiles[0]?.profileId ?? "");
  const selectedTitle =
    typeof view?.profile?.title === "string"
      ? view.profile.title
      : (profiles.find((profile) => profile.profileId === selectedProfile)?.title ?? "");
  if (selectedTitle.length > 0) panel.append(domElement(documentRef, "p", "area-note", selectedTitle));

  const modes = domElement(documentRef, "div", "exam-modes");
  const simulation = radio(documentRef, "treinar-mode", "exam-mode-simulation", "Simulado de prova", true);
  const diagnostic = radio(documentRef, "treinar-mode", "exam-mode-diagnostic", "Treino diagnóstico", false);
  modes.append(simulation.wrapper, diagnostic.wrapper);

  const start = markCommand(
    ui.button(documentRef, {
      label: "Começar",
      kind: "primary",
      className: "area-action primary exam-start treinar-start",
      onClick: () => {
        if (typeof onCommand !== "function") return;
        const id = selectedProfile.length > 0 ? selectedProfile : (profiles[0]?.profileId ?? "");
        onCommand(examCommand({ source: "profile", id, diagnostic: diagnostic.input.checked }));
      },
    }),
    "exam",
  );

  panel.append(modes, start);
  panel.append(
    domElement(documentRef, "p", "area-note", "Durante o simulado o tutor não ajuda. A correção sai na entrega."),
  );
  container.append(panel);
  return { element: panel, start, diagnostic: diagnostic.input };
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

/**
 * S-168 — the duration a pace line needs. The view carries the deadline but not
 * the start; when it also carries `minutes` (or `startedAt`) those win, otherwise
 * the first time this page saw the exam counts as its start. Normal web flow
 * starts the simulation from the page, so the fallback is the real duration.
 */
const EXAM_PACE_START = new Map();

function examPaceDuration(view, now) {
  const deadline = typeof view?.deadlineAt === "string" ? Date.parse(view.deadlineAt) : Number.NaN;
  const started = typeof view?.startedAt === "string" ? Date.parse(view.startedAt) : Number.NaN;
  const declared = typeof view?.minutes === "number" && view.minutes > 0 ? view.minutes : null;

  if (Number.isFinite(started)) {
    const minutes = declared ?? (Number.isFinite(deadline) ? (deadline - started) / 60000 : null);
    if (minutes === null) return null;
    return { minutes, elapsedMin: Math.max(0, (now - started) / 60000) };
  }

  if (!Number.isFinite(deadline)) {
    if (declared === null) return null;
    return { minutes: declared, elapsedMin: 0 };
  }

  const key = typeof view?.examId === "string" ? view.examId : "";
  let tracked = EXAM_PACE_START.get(key);
  if (tracked === undefined || tracked.deadlineAt !== view.deadlineAt) {
    tracked = { deadlineAt: view.deadlineAt, seenAt: now, minutes: Math.max(0, (deadline - now) / 60000) };
    EXAM_PACE_START.set(key, tracked);
  }
  return {
    minutes: declared ?? tracked.minutes,
    elapsedMin: Math.max(0, (now - tracked.seenAt) / 60000),
  };
}

function paceDecimal(value) {
  const bounded = Number.isFinite(value) ? Math.max(0, value) : 0;
  return bounded.toFixed(1).replace(".", ",");
}

/**
 * S-168 — the live pace line: `ritmo: 4,2 min/questão · ideal 5,2`. When the
 * projection for the remaining questions passes the remaining time by more than
 * 10%, the same line names how long finishing would take.
 */
export function examPaceText(view, now = Date.now()) {
  const duration = examPaceDuration(view, now);
  const total = Number.isFinite(view?.total) ? Math.max(0, Math.floor(view.total)) : 0;
  if (duration === null || total === 0) return null;
  const index = Number.isFinite(view?.index) ? Math.max(1, Math.floor(view.index)) : 1;
  const answered = Math.min(Math.max(0, index - 1), total);
  const remaining = Math.max(0, total - answered);
  const perQuestionMin = answered > 0 ? duration.elapsedMin / answered : 0;
  const idealMin = duration.minutes / total;
  const projectedMin = perQuestionMin * remaining;
  const remainingMin = Math.max(0, duration.minutes - duration.elapsedMin);
  const line = `ritmo: ${paceDecimal(perQuestionMin)} min/questão · ideal ${paceDecimal(idealMin)}`;
  if (answered === 0 || remaining === 0 || projectedMin - remainingMin <= remainingMin * 0.1) return line;
  return `${line} · No ritmo atual faltam ~${Math.max(1, Math.round(projectedMin))} min para terminar`;
}

/**
 * S-153 — the option count a question shows: its own options, else the S-152
 * `optionsPerQuestion`, capped at the five letters the card draws.
 */
export function examOptionCount(view) {
  const options = Array.isArray(view?.options) ? view.options.length : 0;
  if (options > 0) return Math.min(5, options);
  const declared = view?.optionsPerQuestion;
  if (Number.isInteger(declared) && declared >= 2 && declared <= 5) return declared;
  return 5;
}

/**
 * S-153 — which letter a key chooses, or null when the key is not one the
 * question offers. `true_false` uses C/E (certo/errado) only; a discursive
 * answer keeps the textarea and never answers from a letter.
 */
export function examKeyLetter(view, key) {
  const value = typeof key === "string" ? key.toUpperCase() : "";
  if (value.length !== 1) return null;
  if (view?.kind === "true_false") return value === "C" || value === "E" ? value : null;
  if (view?.kind !== "multiple_choice") return null;
  const index = value.charCodeAt(0) - "A".charCodeAt(0);
  return index >= 0 && index < examOptionCount(view) ? value : null;
}

function questionLetter(kind, index) {
  if (kind === "true_false") return index === 0 ? "C" : "E";
  return String.fromCharCode("A".charCodeAt(0) + index);
}

function focusInTextField(event) {
  const tag = typeof event?.target?.tagName === "string" ? event.target.tagName.toUpperCase() : "";
  return tag === "INPUT" || tag === "TEXTAREA" || tag === "SELECT" || event?.target?.isContentEditable === true;
}

/** The CSS hook: `body.focus-mode` hides the menu and the context column. */
function setFocusMode(documentRef, active) {
  const body = documentRef?.body ?? globalThis.document?.body ?? null;
  if (body !== null && body !== undefined && body.classList !== undefined) {
    body.classList.toggle(FOCUS_CLASS, active === true);
  }
}

const KEY_BINDINGS = new WeakMap();

/** One keydown listener per document; a new card replaces the previous one. */
function bindExamKeys(documentRef, state, handlers) {
  if (documentRef === null || documentRef === undefined || typeof documentRef.addEventListener !== "function") {
    return () => {};
  }
  const previous = KEY_BINDINGS.get(documentRef);
  if (previous !== undefined) previous.detach();

  const listener = (event) => {
    if (focusInTextField(event)) return;
    const key = typeof event?.key === "string" ? event.key : "";
    if (key === "Enter") {
      if (state.selected === null) return;
      event.preventDefault?.();
      if (typeof handlers.onInput === "function") handlers.onInput(state.selected);
      return;
    }
    const letter = examKeyLetter(state.view, key);
    if (letter === null) return;
    event.preventDefault?.();
    state.selected = letter;
    state.onSelect?.(letter);
  };
  documentRef.addEventListener("keydown", listener);
  const detach = () => {
    if (typeof documentRef.removeEventListener === "function") documentRef.removeEventListener("keydown", listener);
  };
  KEY_BINDINGS.set(documentRef, { detach });
  return detach;
}

/** Updates only the clock and pace lines, so typing in the answer area is never lost. */
export function updateExamHeader(record, view, now = Date.now()) {
  if (record !== null && typeof record === "object" && record.header !== null && record.header !== undefined) {
    record.header.textContent = examHeaderText(view, now);
  }
  if (record !== null && typeof record === "object" && record.pace !== null && record.pace !== undefined) {
    const pace = examPaceText(view, now);
    record.pace.textContent = pace === null ? "" : pace;
    record.pace.hidden = pace === null;
  }
  // S-153 — at the deadline the simulation is over: the menu comes back.
  if (
    record !== null &&
    typeof record === "object" &&
    typeof view?.deadlineAt === "string" &&
    examRemainingMs(view.deadlineAt, now) <= 0
  ) {
    setFocusMode(record.documentRef, false);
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
 * S-134/S-153 — the question card shown while a simulation runs, now in focus
 * mode. Buttons send the same letters as typing; A–E (or C/E) chooses while the
 * focus is outside a text field and Enter confirms. The report restores the menu.
 */
export function renderExamCard(container, view, documentRef, handlers = {}) {
  container.replaceChildren();
  setFocusMode(documentRef, true);

  const card = domElement(documentRef, "section", "exam-card");
  const header = domElement(documentRef, "div", "exam-card-header", examHeaderText(view));
  const paceText = examPaceText(view);
  const pace = domElement(documentRef, "div", "exam-card-pace", paceText === null ? "" : paceText);
  pace.hidden = paceText === null;
  card.append(header, pace);

  if (typeof view?.statement === "string" && view.statement.length > 0) {
    card.append(writeMath(domElement(documentRef, "p", "question-statement"), view.statement, documentRef));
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
  const optionButtons = [];
  if ((view?.kind === "multiple_choice" || view?.kind === "true_false") && options.length > 0) {
    const list = domElement(documentRef, "div", "exam-options");
    options.forEach((option, index) => {
      const letter = questionLetter(view.kind, index);
      const node = ui.button(documentRef, {
        label: "",
        className: "area-action exam-option",
        onClick: () => {
          select(letter);
          if (typeof handlers.onInput === "function") handlers.onInput(letter);
        },
      });
      writeMath(node, `${letter}) ${option}`, documentRef);
      node.setAttribute("aria-pressed", "false");
      optionButtons.push({ letter, button: node });
      list.append(node);
    });
    card.append(list);
  } else if (view?.statement !== null && view?.statement !== undefined) {
    const answer = ui.textarea(documentRef, {
      className: "textarea exam-answer",
      rows: 8,
      placeholder: "resposta discursiva",
    });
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
    const send = ui.button(documentRef, {
      label: "registrar resposta",
      className: "area-action exam-answer-submit",
      onClick: () => {
        if (answer.value.trim().length === 0) return;
        if (typeof handlers.onInput === "function") handlers.onInput(answer.value);
      },
    });
    card.append(ui.field(documentRef, { label: "Resposta", control: answer }), counter, send);
  }

  const footer = domElement(documentRef, "div", "exam-card-footer");
  const submit = markCommand(
    ui.button(documentRef, {
      label: "Entregar simulado",
      className: "area-action exam-submit",
      onClick: () => {
        if (!askConfirmation(handlers, "Entregar o simulado agora?")) return;
        if (typeof handlers.onInput === "function") handlers.onInput("/exam submit");
      },
    }),
    "exam submit",
  );
  footer.append(submit);
  card.append(footer);

  container.append(card);

  const record = { element: card, header, pace, submit, documentRef };
  const state = { view, selected: null, onSelect: null };
  const select = (letter) => {
    state.selected = letter;
    for (const entry of optionButtons)
      entry.button.setAttribute("aria-pressed", entry.letter === letter ? "true" : "false");
  };
  state.onSelect = select;
  record.detachKeys = bindExamKeys(documentRef, state, handlers);
  record.select = select;
  return record;
}

/** The natural review prompt the "Explicar a questão X" buttons send. */
export function reviewPrompt(index) {
  return `Explique a questão ${index} do simulado.`;
}

function pacePercent(value) {
  const bounded = Number.isFinite(value) ? Math.max(0, Math.min(1, value)) : 0;
  return `${Math.round(bounded * 100)}%`;
}

function paceOutcome(outcome) {
  if (outcome === "correct") return "acerto";
  if (outcome === "wrong") return "erro";
  if (outcome === "unanswered") return "não respondida";
  if (outcome === "graded") return "avaliada";
  return "pendente";
}

function paceCompare(left, right) {
  if (left < right) return -1;
  if (left > right) return 1;
  return 0;
}

function paceMedian(sorted) {
  if (sorted.length === 0) return 0;
  const middle = Math.floor(sorted.length / 2);
  if (sorted.length % 2 === 1) return sorted[middle] ?? 0;
  return ((sorted[middle - 1] ?? 0) + (sorted[middle] ?? 0)) / 2;
}

function paceSubject(section) {
  if (section === null) return { text: "as questões sem seção", plural: true };
  const key = section.toLowerCase();
  if (key.includes("discursiv")) return { text: "as discursivas", plural: true };
  if (key.includes("objetiv")) return { text: "as objetivas", plural: true };
  return { text: `a seção ${section}`, plural: false };
}

/**
 * S-168 — the post-submission block: time per section, the five slowest
 * questions, accuracy per speed bucket and the costliest section. It reads only
 * the stored result (`seconds`, outcome, skills, section); the confirmed S-152
 * weights are not in that payload, so every section weighs the same here.
 */
export function examPaceReportLines(report) {
  const items = Array.isArray(report?.items) ? report.items : [];
  const measured = items.filter((item) => Number.isFinite(item?.seconds) && item.seconds >= 0);
  if (measured.length === 0) return [];

  const totalSeconds = measured.reduce((sum, item) => sum + Math.max(0, item.seconds), 0);
  const order = [];
  const bySection = new Map();
  for (const item of measured) {
    const section = typeof item.section === "string" ? item.section : null;
    const key = section === null ? "\u0000" : `s:${section}`;
    if (!bySection.has(key)) {
      bySection.set(key, { section, seconds: 0 });
      order.push(key);
    }
    bySection.get(key).seconds += Math.max(0, item.seconds);
  }

  const equalShare = order.length > 0 ? 1 / order.length : 0;
  const lines = ["Tempo por seção:"];
  for (const key of order) {
    const section = bySection.get(key);
    const share = totalSeconds > 0 ? section.seconds / totalSeconds : 0;
    lines.push(
      `  ${section.section ?? "sem seção"} · ${examClockText(section.seconds * 1000)} (${pacePercent(share)}) · ` +
        `ideal ${pacePercent(equalShare)}`,
    );
  }

  const slowest = [...measured]
    .sort(
      (left, right) =>
        Math.max(0, right.seconds) - Math.max(0, left.seconds) ||
        paceCompare(String(left.questionId), String(right.questionId)),
    )
    .slice(0, 5);
  if (slowest.length > 0) {
    lines.push("Mais lentas:");
    slowest.forEach((item, index) => {
      const skills = Array.isArray(item.skills) && item.skills.length > 0 ? item.skills.join(", ") : "sem habilidade";
      lines.push(
        `  ${index + 1}. ${item.questionId} · ${examClockText(Math.max(0, item.seconds) * 1000)} · ` +
          `${paceOutcome(item.outcome)} · ${skills}`,
      );
    });
  }

  const answered = measured.filter((item) => item.outcome !== "unanswered");
  const times = answered.map((item) => Math.max(0, item.seconds)).sort((left, right) => left - right);
  const median = paceMedian(times);
  const groups = { fast: [], normal: [], slow: [] };
  for (const item of answered) {
    const seconds = Math.max(0, item.seconds);
    const kind = seconds < median ? "fast" : seconds > median ? "slow" : "normal";
    groups[kind].push(item);
  }
  const bucketLine = [
    ["fast", "rápidas"],
    ["normal", "normais"],
    ["slow", "lentas"],
  ]
    .map(([kind, label]) => {
      const group = groups[kind];
      const decided = group.filter((item) => item.outcome === "correct" || item.outcome === "wrong");
      const correct = decided.filter((item) => item.outcome === "correct").length;
      const accuracy = decided.length > 0 ? pacePercent(correct / decided.length) : "—";
      return `${label}: ${accuracy} (${group.length})`;
    })
    .join(" · ");
  lines.push(`Ritmo: ${bucketLine}`);

  let costliest = null;
  for (const key of order) {
    const section = bySection.get(key);
    const share = totalSeconds > 0 ? section.seconds / totalSeconds : 0;
    const excess = share - equalShare;
    if (excess <= 1e-9) continue;
    if (costliest === null || excess > costliest.excess + 1e-9) {
      costliest = { section: section.section, share, excess };
    }
  }
  if (costliest !== null) {
    const subject = paceSubject(costliest.section);
    const verb = subject.plural ? "levaram" : "levou";
    const worth = subject.plural ? "valem" : "vale";
    lines.push(
      `Custo: ${subject.text} ${verb} ${pacePercent(costliest.share)} do tempo e ${worth} ${pacePercent(equalShare)}`,
    );
  }
  return lines;
}

/**
 * S-134/S-153 — after submission the same card area shows the stored report,
 * a link to Provas › Simulados and one review button per question. Reaching
 * this screen means the simulation is over, so focus mode ends here.
 */
export function renderExamReport(container, report, documentRef, handlers = {}) {
  setFocusMode(documentRef, false);
  const current = documentRef !== null && documentRef !== undefined ? KEY_BINDINGS.get(documentRef) : undefined;
  if (current !== undefined) current.detach();
  if (documentRef !== null && documentRef !== undefined) KEY_BINDINGS.delete(documentRef);

  container.replaceChildren();
  const card = domElement(documentRef, "section", "exam-card exam-report");
  card.append(domElement(documentRef, "h3", undefined, `Relatório · ${report.examId}`));
  const text = domElement(documentRef, "pre", "report-text");
  text.textContent = typeof report.reportText === "string" ? report.reportText : "";
  card.append(text);

  // S-168 — a stored result from before this report existed still gets the
  // time block; a new one already carries it in `reportText`.
  if (typeof report.reportText !== "string" || !report.reportText.includes("Tempo por seção")) {
    const paceLines = examPaceReportLines(report);
    if (paceLines.length > 0) {
      const pace = domElement(documentRef, "pre", "report-text exam-pace-report", paceLines.join("\n"));
      card.append(pace);
    }
  }

  const actions = domElement(documentRef, "div", "exam-report-actions");
  const items = Array.isArray(report.items) ? report.items : [];
  items.forEach((_item, index) => {
    const node = ui.button(documentRef, {
      label: `Explicar a questão ${index + 1}`,
      className: "area-action exam-explain",
      onClick: () => {
        if (typeof handlers.onInput === "function") handlers.onInput(reviewPrompt(index + 1));
      },
    });
    actions.append(node);
  });

  const open = ui.button(documentRef, {
    label: "Provas › Simulados",
    className: "area-action exam-report-link",
    onClick: () => {
      if (typeof handlers.open === "function") handlers.open("provas.simulados");
    },
  });
  actions.append(open);
  card.append(actions);

  container.append(card);
  return { element: card };
}

function percentBar(documentRef, label, value, detail) {
  return ui.progressBar(documentRef, {
    label,
    value: Number.isFinite(value) ? Math.max(0, Math.min(1, value)) : 0,
    detail,
    className: "performance-row",
  });
}

/**
 * S-166 — `/concurso from-edital accept` for the objects the learner kept.
 * `remove` names the skills taken out on the review screen; `rename` carries
 * only labels that changed. The server applies both before `addProfile`.
 */
export function editalAcceptCommand(profileId, edits = {}) {
  const id = typeof profileId === "string" ? profileId.trim() : "";
  const parts = ["/concurso", "from-edital", "accept"];
  if (id.length > 0) parts.push(id);
  const removed = [...new Set((edits.remove ?? []).map((skill) => String(skill).trim()))]
    .filter((skill) => skill.length > 0)
    .sort();
  for (const skill of removed) parts.push("--remove", skill);
  const renamed =
    edits.rename !== null && typeof edits.rename === "object" && !Array.isArray(edits.rename)
      ? Object.entries(edits.rename)
          .map(([skill, label]) => [String(skill).trim(), String(label).trim()])
          .filter(([skill, label]) => skill.length > 0 && label.length > 0)
          .sort(([left], [right]) => left.localeCompare(right))
      : [];
  for (const [skill, label] of renamed) parts.push("--rename", `"${skill}=${label}"`);
  return parts.join(" ");
}

/**
 * S-166 — the review screen. Every object shows the edital's own words and the
 * page they came from; the learner may rename it or remove it before accepting.
 * Removing only marks the card and the accepted command; nothing is written.
 */
function renderEditalDraft(view, body, documentRef, handlers) {
  const draftId = typeof view?.draftId === "string" ? view.draftId : "";
  if (draftId.length === 0) {
    body.append(domElement(documentRef, "p", "area-note", "Não encontrei esse rascunho."));
    return;
  }

  const panel = domElement(documentRef, "section", "area-group edital-draft");
  panel.append(domElement(documentRef, "h2", "concurso-title", view.title ?? `Rascunho · ${draftId}`));
  const facts = [
    view.board,
    view.year === null || view.year === undefined ? "" : String(view.year),
    formatDateText(view.examDate),
    view.durationMinutes === null || view.durationMinutes === undefined ? "" : `${view.durationMinutes} min`,
    view.optionsPerQuestion === null || view.optionsPerQuestion === undefined
      ? ""
      : `${view.optionsPerQuestion} alternativas`,
  ].filter((entry) => typeof entry === "string" && entry.length > 0);
  panel.append(domElement(documentRef, "p", "area-note edital-draft-facts", facts.join(" · ")));
  panel.append(
    domElement(
      documentRef,
      "p",
      "area-note",
      "Nada foi guardado ainda. Revise os objetos, tire o que não quiser e aceite para criar o concurso.",
    ),
  );

  const conflicts = Array.isArray(view.conflicts) ? view.conflicts : [];
  if (conflicts.length > 0) {
    panel.append(
      domElement(documentRef, "p", "area-note edital-conflicts", `Conflitos entre trechos: ${conflicts.join(", ")}`),
    );
  }

  const removed = new Set();
  const renames = {};
  const objects = Array.isArray(view.objects) ? view.objects : [];
  const list = domElement(documentRef, "div", "edital-object-list");
  for (const object of objects) {
    const card = domElement(documentRef, "article", "edital-object");
    const label = ui.input(documentRef, {
      type: "text",
      className: "input edital-object-label",
      value: typeof object.label === "string" ? object.label : "",
    });
    label.addEventListener("input", () => {
      const next = label.value.trim();
      if (next.length > 0 && next !== object.label) renames[object.skill] = next;
      else delete renames[object.skill];
    });
    card.append(ui.field(documentRef, { label: "Objeto do edital", control: label }));
    const page = domElement(documentRef, "span", "edital-page", `página ${object.page}`);
    card.append(page);
    const quote = domElement(documentRef, "blockquote", "edital-quote", object.quote);
    card.append(quote);
    if (typeof object.description === "string" && object.description.length > 0) {
      card.append(domElement(documentRef, "p", "area-note", object.description));
    }
    const remove = ui.button(documentRef, {
      label: "remover",
      className: "area-action edital-object-remove",
      onClick: () => {
        removed.add(object.skill);
        delete renames[object.skill];
        card.hidden = true;
      },
    });
    card.append(remove);
    list.append(card);
  }
  if (objects.length === 0) list.append(domElement(documentRef, "p", "area-note", "nenhum objeto válido."));
  panel.append(list);

  const dropped = Array.isArray(view.dropped) ? view.dropped : [];
  if (dropped.length > 0) {
    panel.append(domElement(documentRef, "h3", undefined, "Descartados"));
    panel.append(
      domElement(
        documentRef,
        "p",
        "area-note edital-dropped",
        dropped.map((object) => `${object.skill} (página ${object.page})`).join(" · "),
      ),
    );
  }

  const rules = Array.isArray(view.rules) ? view.rules : [];
  if (rules.length > 0) {
    panel.append(domElement(documentRef, "h3", undefined, "Regras propostas"));
    const ruleList = domElement(documentRef, "ul", "rule-list");
    for (const rule of rules) {
      const item = domElement(documentRef, "li", "concurso-rule");
      item.append(domElement(documentRef, "span", "rule-text", `${rule.key} · ${ruleValueText(rule.value)}`));
      item.append(domElement(documentRef, "span", "rule-origin", ruleOriginLabel(rule.origin)));
      item.append(domElement(documentRef, "span", "rule-status", "rascunho"));
      ruleList.append(item);
    }
    panel.append(ruleList);
  }

  const accept = ui.button(documentRef, {
    label: "aceitar concurso",
    kind: "primary",
    className: "area-action primary edital-accept",
    onClick: () => {
      if (typeof handlers.onCommand !== "function") return;
      handlers.onCommand(editalAcceptCommand(draftId, { remove: [...removed], rename: renames }));
    },
  });
  panel.append(accept);
  body.append(panel);
}

/**
 * S-166 — "Novo concurso a partir do edital": upload, progress, then the review
 * screen. The upload sends the PDF as base64 to the `pi` route, which asks the
 * harness to read it; the page waits for the draft instead of inventing one.
 */
function renderEditalImport(body, documentRef, handlers) {
  const panel = domElement(documentRef, "section", "area-group edital-import");
  panel.append(domElement(documentRef, "h3", undefined, "Novo concurso a partir do edital"));
  panel.append(
    domElement(documentRef, "p", "area-note", "Envie o PDF do edital. A leitura é revisada antes de criar o concurso."),
  );
  const input = ui.input(documentRef, { type: "file", className: "input edital-file" });
  input.accept = ".pdf,.txt";
  const button = ui.button(documentRef, { label: "Ler edital", className: "area-action edital-upload" });
  const progress = domElement(documentRef, "p", "area-note edital-progress", "");
  progress.hidden = true;

  button.addEventListener("click", () => {
    const file = input.files?.[0];
    if (file === null || file === undefined) return;
    if (typeof handlers.onEditalFile === "function") {
      handlers.onEditalFile(file);
      return;
    }
    progress.hidden = false;
    progress.textContent = "enviando o edital…";
    void uploadEdital(documentRef, file, handlers).then(
      (draftId) => {
        progress.textContent = "lendo o edital… o revisor abre quando o rascunho estiver pronto.";
        waitForEditalDraft(documentRef, draftId, handlers, progress);
      },
      (error) => {
        progress.textContent = noticeFormat.clientErrorNotice(
          "Não consegui ler o edital. Tente de novo.",
          error?.message ?? error,
        );
      },
    );
  });

  panel.append(ui.field(documentRef, { label: "Arquivo do edital", control: input }), button, progress);
  body.append(panel);
}

async function uploadEdital(documentRef, file, handlers) {
  const token =
    typeof handlers.token === "string"
      ? handlers.token
      : (new URL(documentRef.defaultView.location.href).searchParams.get("t") ?? "");
  const bytes = new Uint8Array(await file.arrayBuffer());
  let binary = "";
  for (const byte of bytes) binary += String.fromCharCode(byte);
  const response = await documentRef.defaultView.fetch("/api/concurso/edital", {
    method: "POST",
    headers: { "Content-Type": "application/json", "X-Learning-OS-Token": token },
    body: JSON.stringify({ filename: file.name, data: btoa(binary) }),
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
  const payload = await response.json();
  return typeof payload.draftId === "string" ? payload.draftId : "";
}

function waitForEditalDraft(documentRef, draftId, handlers, progress) {
  if (typeof draftId !== "string" || draftId.length === 0) return;
  const token =
    typeof handlers.token === "string"
      ? handlers.token
      : (new URL(documentRef.defaultView.location.href).searchParams.get("t") ?? "");
  let attempts = 0;
  const tick = async () => {
    attempts += 1;
    try {
      const response = await documentRef.defaultView.fetch(
        `/api/view/concursos.edital-draft?id=${encodeURIComponent(draftId)}`,
        { headers: { "X-Learning-OS-Token": token } },
      );
      if (response.status === 200) {
        const view = await response.json();
        if (view !== null && typeof view === "object" && typeof view.draftId === "string") {
          handlers.open?.("concursos.edital-draft", draftId);
          return;
        }
      }
    } catch {
      // The draft may not exist yet while the helper reads the PDF.
    }
    if (attempts < 60) globalThis.setTimeout(() => void tick(), 2000);
    else if (progress !== null && progress !== undefined) progress.textContent = "o rascunho não ficou pronto.";
  };
  void tick();
}

function profilesForCard(view) {
  if (Array.isArray(view?.profiles) && view.profiles.some((profile) => Array.isArray(profile?.sections))) {
    return view.profiles;
  }
  return view?.profile !== null && view?.profile !== undefined && typeof view.profile === "object"
    ? [view.profile]
    : [];
}

function selectedProfileOf(view) {
  if (view?.profile !== null && view?.profile !== undefined && typeof view.profile === "object") return view.profile;
  const profiles = profilesForCard(view);
  if (profiles.length === 0) return null;
  const selected = typeof view?.selectedProfileId === "string" ? view.selectedProfileId : "";
  return profiles.find((profile) => profile.profileId === selected) ?? profiles[0];
}

/** S-229 — the small "perfil do edital" card under Visão geral. */
function renderEditalProfileCard(view, body, documentRef, handlers) {
  const card = domElement(documentRef, "section", "card perfil-edital");
  card.append(domElement(documentRef, "p", "kicker", "Perfil do edital"));
  renderProvasProfileBar(view, card, documentRef, handlers);
  const profiles = profilesForCard(view);
  if (profiles.length === 0) {
    card.append(domElement(documentRef, "p", "area-note", "nenhum perfil do edital ainda."));
  }
  for (const profile of profiles) renderProfileLine(profile, card, documentRef, handlers);
  body.append(card);
  return card;
}

/** S-153/S-229 — Visão geral: overview, rules and the "perfil do edital" card. */
function renderVisao(view, body, documentRef, handlers) {
  const profile = selectedProfileOf(view);
  if (profile === null) {
    const empty = domElement(documentRef, "p", "area-note", "nenhum concurso importado ainda.");
    body.append(empty);
    body.append(commandButton(documentRef, "adicionar concurso", "/concurso add", handlers.onCommand));
  } else {
    const overview = domElement(documentRef, "section", "area-group concurso-overview");
    const facts = [
      profile.board,
      profile.year === undefined || profile.year === null ? "" : String(profile.year),
      formatDateText(profile.examDate),
      profile.durationMinutes === undefined ? "" : `${profile.durationMinutes} min`,
      profile.optionsPerQuestion === undefined ? "" : `${profile.optionsPerQuestion} alternativas`,
    ].filter((entry) => typeof entry === "string" && entry.length > 0);
    overview.append(domElement(documentRef, "p", "area-note", facts.join(" · ")));

    const knowledge = Array.isArray(profile.knowledge) ? profile.knowledge : [];
    const sections = domElement(documentRef, "ul", "area-list concurso-list concurso-section-list");
    for (const section of profile.sections ?? []) {
      const skills = Array.isArray(section.skillLabels)
        ? section.skillLabels
        : Array.isArray(section.skills)
          ? section.skills.map((skill) => skillDisplayLabel(skill, knowledge))
          : [];
      const row = domElement(documentRef, "li", "concurso-section-row");
      row.append(domElement(documentRef, "span", "concurso-section-name", section.label));
      row.append(
        domElement(
          documentRef,
          "span",
          "concurso-section-meta",
          `${section.kindLabel ?? concursoKindLabel(section.kind)} · ${ui.plural(section.count, "questão", "questões")}` +
            (skills.length > 0 ? ` · ${skills.join(", ")}` : ""),
        ),
      );
      sections.append(row);
    }
    overview.append(domElement(documentRef, "h3", undefined, "Seções"), sections);

    const objects = domElement(documentRef, "ul", "area-list concurso-list");
    for (const object of knowledge) {
      objects.append(domElement(documentRef, "li", undefined, object.description ?? object.label ?? object.skill));
    }
    overview.append(domElement(documentRef, "h3", undefined, "Objetos de conhecimento"), objects);

    overview.append(domElement(documentRef, "h3", undefined, "Regras da prova"));
    const rules = Array.isArray(view.rules) ? view.rules : [];
    if (rules.length === 0) {
      overview.append(domElement(documentRef, "p", "area-note", "nenhuma regra proposta ainda."));
    }
    const list = domElement(documentRef, "ul", "rule-list concurso-list");
    const draftBoxes = [];
    for (const rule of rules) {
      const item = domElement(documentRef, "li", "concurso-rule");
      item.append(domElement(documentRef, "span", "rule-text", `${rule.key} · ${ruleValueText(rule.value)}`));
      item.append(domElement(documentRef, "span", "rule-origin", ruleOriginLabel(rule.origin)));
      const confirmed = rule.status === "confirmed";
      item.append(domElement(documentRef, "span", "rule-status", confirmed ? "confirmada" : "rascunho"));
      if (!confirmed) {
        const toggle = ui.switchControl(documentRef, {
          label: "confirmar esta regra",
          className: "rule-toggle",
          inputClassName: "rule-draft",
          checked: false,
        });
        toggle.control.value = rule.key;
        draftBoxes.push(toggle.control);
        item.append(toggle);
      }
      list.append(item);
    }
    overview.append(list);

    const buttons = domElement(documentRef, "div", "rule-actions");
    buttons.append(
      commandButton(
        documentRef,
        "propor regras",
        `/concurso rules propose ${profile.profileId}`,
        handlers.onCommand,
        "area-action rule-propose",
      ),
    );
    const confirm = ui.button(documentRef, { label: "confirmar", className: "area-action rule-confirm" });
    confirm.addEventListener("click", () => {
      const selected = draftBoxes.filter((box) => box.checked === true).map((box) => box.value);
      if (typeof handlers.onCommand === "function") {
        handlers.onCommand(confirmRulesCommand(profile.profileId, selected));
      }
    });
    buttons.append(confirm);
    overview.append(buttons);

    body.append(overview);
  }

  renderEditalProfileCard(view, body, documentRef, handlers);
  renderEditalImport(body, documentRef, handlers);
}

/** S-156 — the learner's radio choice per object goes as `--mode` on the find. */
export function estudarFindCommand(profileId, skill, mode = "suggest") {
  const id = typeof profileId === "string" ? profileId.trim() : "";
  const subject = typeof skill === "string" ? skill.trim() : "";
  const parts = ["/sources", "find", `"${subject}"`, "--mode", mode === "search" ? "search" : "suggest"];
  if (id.length > 0) parts.push("--profile", id);
  return parts.join(" ");
}

/** S-156 — studying an edital object is the ordinary `/concurso study` path. */
export function estudarStudyCommand(profileId, skill) {
  const parts = ["/concurso", "study"];
  const id = typeof profileId === "string" ? profileId.trim() : "";
  const object = typeof skill === "string" ? skill.trim() : "";
  if (id.length > 0) parts.push(id);
  if (object.length > 0) parts.push(object);
  return parts.join(" ");
}

/** S-156 — ten diagnostic questions of one skill from the edital's banks. */
export function estudarTrainCommand(profileId, skill) {
  const id = typeof profileId === "string" ? profileId.trim() : "";
  const object = typeof skill === "string" ? skill.trim() : "";
  return `/exam --profile ${id} --skills ${object} --n 10 --diagnostic`;
}

let estudarSequence = 0;

/**
 * S-156 — Estudar: the edital's objects in plan order. Each object shows its
 * past-question count, its approved sources, the candidates waiting for
 * approval, the source-mode radio and the buttons that study or train it. The
 * search radio is disabled with its reason when the provider lacks web search.
 */
function renderEstudar(view, body, documentRef, handlers) {
  const profile = view?.profile;
  if (profile === null || profile === undefined) {
    body.append(domElement(documentRef, "p", "area-note", "nenhum concurso importado ainda."));
    body.append(commandButton(documentRef, "adicionar concurso", "/concurso add", handlers.onCommand));
    return;
  }

  const objects = Array.isArray(view.objects) ? view.objects : [];
  if (objects.length === 0) {
    body.append(domElement(documentRef, "p", "area-note", "o edital não tem objetos de conhecimento."));
    body.append(commandButton(documentRef, "adicionar concurso", "/concurso add", handlers.onCommand));
    return;
  }

  const search = view.search ?? { available: false, reason: null };
  for (const object of objects) {
    const card = domElement(documentRef, "section", "area-group concurso-study-object");
    card.append(domElement(documentRef, "h3", "estudar-object-title", object.label));

    const facts = [
      `${ui.plural(object.pastQuestions, "questão", "questões")} nas provas importadas`,
      object.accuracy === null ? "ainda não treinado" : `${Math.round(object.accuracy * 100)}% de acerto`,
      `${object.sources} fonte(s) aprovada(s)`,
      `${object.pendingCandidates} candidato(s) aguardando aprovação`,
    ];
    card.append(domElement(documentRef, "p", "area-note estudar-object-facts", facts.join(" · ")));
    if (typeof object.description === "string" && object.description.length > 0) {
      card.append(domElement(documentRef, "p", "area-note estudar-object-description", object.description));
    }

    card.append(domElement(documentRef, "h4", undefined, "Fontes"));
    const sourceLines = Array.isArray(object.sourceLines) ? object.sourceLines : [];
    if (sourceLines.length === 0) {
      card.append(domElement(documentRef, "p", "area-note", "nenhuma fonte aprovada ainda."));
    } else {
      const list = domElement(documentRef, "ul", "area-list estudar-sources estudar-list");
      for (const source of sourceLines) {
        const detail =
          source.chapters > 0 ? ` · ${source.chapters} capítulo(s)` : source.imported ? "" : " · lista de leitura";
        list.append(domElement(documentRef, "li", "estudar-source", `${source.title}${detail}`));
      }
      card.append(list);
    }

    const candidates = Array.isArray(object.candidateLines) ? object.candidateLines : [];
    if (candidates.length > 0) {
      card.append(domElement(documentRef, "h4", undefined, "Candidatos aguardando aprovação"));
      for (const candidate of candidates) {
        const row = domElement(documentRef, "div", "estudar-candidate");
        const detail = [candidate.author, candidate.locator, candidate.url].filter(
          (entry) => typeof entry === "string" && entry.length > 0,
        );
        row.append(domElement(documentRef, "span", "candidate-title", candidate.title));
        if (detail.length > 0) row.append(domElement(documentRef, "span", "area-note", detail.join(" · ")));
        const buttons = domElement(documentRef, "span", "candidate-actions");
        buttons.append(
          commandButton(
            documentRef,
            "Abrir e aprovar",
            `/sources approve ${candidate.candidateId}`,
            handlers.onCommand,
            "area-action candidate-approve",
          ),
          commandButton(
            documentRef,
            "Recusar",
            `/sources reject ${candidate.candidateId}`,
            handlers.onCommand,
            "area-action candidate-reject",
          ),
        );
        row.append(buttons);
        card.append(row);
      }
    }

    const fieldset = domElement(documentRef, "fieldset", "estudar-source-choice");
    fieldset.append(domElement(documentRef, "legend", undefined, "Como achar fontes para este tópico"));
    const name = `estudar-source-${estudarSequence++}`;
    const suggest = radio(
      documentRef,
      name,
      "estudar-mode-suggest",
      "A IA só sugere, eu vou atrás",
      true,
      "títulos, autores e capítulos recomendados · você importa o PDF",
    );
    const searchOption = radio(
      documentRef,
      name,
      "estudar-mode-search",
      "A IA procura na web e traz",
      false,
      "links e PDFs abertos para você abrir e aprovar · custa mais por tópico",
    );
    searchOption.input.disabled = search.available !== true;
    fieldset.append(suggest.wrapper, searchOption.wrapper);

    if (search.available !== true) {
      const reason =
        typeof search.reason === "string" && search.reason.length > 0
          ? search.reason
          : "o provedor ativo não oferece busca na web";
      fieldset.append(
        domElement(
          documentRef,
          "p",
          "area-note estudar-search-reason",
          noticeFormat.clientErrorNotice(
            "Não consegui procurar na web. Escolha a sugestão ou configure a busca em Configurações.",
            reason,
          ),
        ),
      );
    }
    card.append(fieldset);

    const actions = domElement(documentRef, "div", "estudar-actions");
    const find = ui.button(documentRef, {
      label: "Procurar mais fontes",
      className: "area-action estudar-find",
      onClick: () => {
        if (typeof handlers.onCommand !== "function") return;
        handlers.onCommand(
          estudarFindCommand(profile.profileId, object.skill, searchOption.input.checked ? "search" : "suggest"),
        );
      },
    });
    actions.append(
      commandButton(
        documentRef,
        "Estudar com o tutor",
        estudarStudyCommand(profile.profileId, object.skill),
        handlers.onCommand,
        "area-action primary estudar-start",
      ),
      find,
      commandButton(
        documentRef,
        "Treinar 10 questões do tópico",
        estudarTrainCommand(profile.profileId, object.skill),
        handlers.onCommand,
        "area-action estudar-train",
      ),
    );
    card.append(actions);
    body.append(card);
  }
}

/** S-153 — the concurso's simulations, its per-object progress and the weakest. */
function renderProgresso(view, body, documentRef, handlers) {
  const profile = view?.profile;
  if (profile === null || profile === undefined) {
    body.append(domElement(documentRef, "p", "area-note", "nenhum concurso importado ainda."));
    body.append(commandButton(documentRef, "adicionar concurso", "/concurso add", handlers.onCommand));
    return;
  }

  const objects = domElement(documentRef, "section", "area-group concurso-objects");
  objects.append(domElement(documentRef, "h3", undefined, "Por objeto do edital"));
  for (const object of view.objects ?? []) {
    const studied = object.studied.total > 0 ? `${object.studied.met} de ${object.studied.total}` : "não estudado";
    objects.append(
      percentBar(
        documentRef,
        object.label,
        object.accuracy ?? 0,
        object.accuracy === null ? `${studied} · sem questões feitas` : `${Math.round(object.accuracy * 100)}%`,
      ),
    );
  }
  body.append(objects);

  const weakest = domElement(documentRef, "section", "area-group concurso-weakest");
  weakest.append(domElement(documentRef, "h3", undefined, "Objetos mais fracos"));
  if ((view.weakest ?? []).length === 0) {
    weakest.append(domElement(documentRef, "p", "area-note", "sem questões deste concurso ainda."));
    weakest.append(
      commandButton(
        documentRef,
        "fazer um treino diagnóstico",
        `/exam --profile ${profile.profileId} --diagnostic`,
        handlers.onCommand,
      ),
    );
  }
  for (const object of view.weakest ?? []) {
    weakest.append(
      percentBar(
        documentRef,
        object.label,
        object.accuracy ?? 0,
        `${Math.round((object.accuracy ?? 0) * 100)}% · ${object.correct}/${object.answered}`,
      ),
    );
  }
  body.append(weakest);

  const simulations = domElement(documentRef, "section", "area-group concurso-simulations");
  simulations.append(domElement(documentRef, "h3", undefined, "Simulados deste concurso"));
  if ((view.simulations ?? []).length === 0) {
    simulations.append(domElement(documentRef, "p", "area-note", "nenhum simulado registrado."));
    simulations.append(
      commandButton(documentRef, "iniciar simulado", `/exam --profile ${profile.profileId}`, handlers.onCommand),
    );
  }
  const list = domElement(documentRef, "ul", "area-list concurso-list");
  for (const simulation of view.simulations ?? []) {
    list.append(
      domElement(
        documentRef,
        "li",
        undefined,
        `${formatDateText(String(simulation.submittedAt ?? "")) || "sem data"} · ${simulation.correct}/${simulation.total} ${simulation.correct === 1 ? "acerto" : "acertos"}`,
      ),
    );
  }
  simulations.append(list);
  simulations.append(
    domElement(
      documentRef,
      "p",
      "area-note",
      "Este progresso é só do concurso. O que você estuda fora dele aparece em Progresso, no menu.",
    ),
  );
  body.append(simulations);
}

/** S-199 — the file name's exam name and year: "enade-2023-prova.pdf" -> "ENADE 2023", "2023". */
export function examFieldsFromFileName(name) {
  const base = String(name ?? "")
    .split(/[\\/]/u)
    .at(-1)
    ?.replace(/\.[^.]+$/u, "")
    .trim();
  if (base === undefined || base.length === 0) return { name: "", year: "" };
  const named = /(enade|enem|fuvest|unicamp|concurso)\s*[-_ ]\s*(\d{4})/iu.exec(base);
  if (named !== null) {
    const year = named[2] ?? "";
    const prefix = (named[1] ?? "").toUpperCase();
    return { name: `${prefix} ${year}`, year };
  }
  const year = /(?:^|[^0-9])(\d{4})(?:[^0-9]|$)/u.exec(base);
  if (year !== null) {
    const found = year[1] ?? "";
    const title = base.replaceAll(/[-_]+/gu, " ").replaceAll(/\s+/gu, " ").trim();
    return { name: title.charAt(0).toUpperCase() + title.slice(1), year: found };
  }
  return { name: "", year: "" };
}

/** S-199 — a bank id from the exam name; the command token stays plain. */
export function bankIdFromName(name) {
  return String(name ?? "")
    .normalize("NFKD")
    .replace(/\p{M}+/gu, "")
    .toLowerCase()
    .replaceAll(/[^a-z0-9._-]+/gu, "-")
    .replaceAll(/^-+|-+$/gu, "")
    .slice(0, 80);
}

/** One argument in a command line; quotes only when the value needs them. */
function commandArgument(value) {
  const text = String(value ?? "");
  return /^[A-Za-z0-9._/-]+$/u.test(text) ? text : JSON.stringify(text);
}

/**
 * S-203 — a file path in a command line is always quoted, as the library drop
 * already does. `JSON.stringify` would double every backslash on Windows, so
 * the quotes are added by hand; the command tokenizers keep the path exactly as
 * the learner chose it. A path carrying a quote cannot be quoted safely.
 */
function pathArgument(value) {
  const text = String(value ?? "");
  return text.includes('"') ? "" : `"${text}"`;
}

/** S-199 — the "Só texto (sem custo)" path is the ordinary bank import. */
export function bankImportCommand(provaPath) {
  const path = typeof provaPath === "string" ? provaPath.trim() : "";
  const argument = pathArgument(path);
  return path.length === 0 || argument.length === 0 ? "" : `/bank import ${argument}`;
}

/** S-199 — the "Montar banco com figuras" path; the answer key is optional. */
export function bankBuildCommand({ prova, gabarito, name, year, profile } = {}) {
  const path = typeof prova === "string" ? prova.trim() : "";
  if (path.length === 0) return "";
  const argument = pathArgument(path);
  if (argument.length === 0) return "";
  const parts = ["/bank", "build", "--prova", argument];
  const key = typeof gabarito === "string" ? gabarito.trim() : "";
  if (key.length > 0) {
    const keyArgument = pathArgument(key);
    if (keyArgument.length === 0) return "";
    parts.push("--gabarito", keyArgument);
  }
  const id = bankIdFromName(name);
  if (id.length > 0) parts.push("--id", commandArgument(id));
  const yearText = String(year ?? "").trim();
  if (/^\d{4}$/u.test(yearText)) parts.push("--year", yearText);
  const profileId = typeof profile === "string" ? profile.trim() : "";
  if (profileId.length > 0) parts.push("--profile", commandArgument(profileId));
  return parts.join(" ");
}

/** S-199 — a bank id in `/bank remove` and `/bank generate`. */
export function bankGenerateCommand(bankId, n = 10) {
  const id = typeof bankId === "string" ? bankId.trim() : "";
  if (id.length === 0) return "";
  const count = Number.isInteger(n) && n > 0 ? n : 10;
  return `/bank generate --like ${commandArgument(id)} --n ${count}`;
}

/** S-199 — how many pages a PDF bytes buffer declares, without a dependency. */
export function pdfPageCountFromBytes(bytes) {
  let text = "";
  try {
    const view = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes ?? []);
    text = new TextDecoder("latin1").decode(view);
  } catch {
    return 0;
  }
  const counted = /\/Type\s*\/Pages\b[\s\S]{0,300}?\/Count\s+(\d+)/u.exec(text);
  if (counted?.[1] !== undefined) return Number(counted[1]);
  const pages = text.match(/\/Type\s*\/Page\b/gu);
  return pages === null ? 0 : pages.length;
}

/**
 * S-199 — the S-128 estimate: pages × three calls per page × 1500 tokens × the
 * model price. A model with no price keeps the count and says the limit cannot
 * be applied.
 */
export function buildEstimateFor({ pages, estimate } = {}) {
  const count = Math.max(1, Math.floor(Number(pages) || 1));
  const callsPerPage = Math.max(1, Number(estimate?.callsPerPage) || 3);
  const tokensPerCall = Math.max(1, Number(estimate?.tokensPerCall) || 1500);
  const input = typeof estimate?.inputPerMTok === "number" ? estimate.inputPerMTok : null;
  const output = typeof estimate?.outputPerMTok === "number" ? estimate.outputPerMTok : null;
  const priced = input !== null || output !== null;
  const calls = count * callsPerPage;
  const usd = priced ? (calls * tokensPerCall * ((input ?? 0) + (output ?? 0))) / 1_000_000 : null;
  return {
    pages: count,
    calls,
    model: typeof estimate?.model === "string" ? estimate.model : null,
    priced,
    usd,
  };
}

export function buildEstimateText(result) {
  const model = result?.model === null || result?.model === undefined ? "" : ` · ${result.model}`;
  if (result?.priced !== true) {
    return `${result?.pages ?? 1} página(s) × ${result?.calls ?? 3} chamada(s) × preço do modelo${model} · modelo sem preço: o limite não pode ser aplicado`;
  }
  return `${result.calls} chamada(s) em ${result.pages} página(s) · US$ ${formatUsd(Number(result.usd ?? 0))}${model}`;
}

/** S-199 — the removal confirm names how many attempts still reference the bank. */
export function removeBankConfirmText(bank) {
  const id = typeof bank?.bankId === "string" ? bank.bankId : "";
  const attempts = Number(bank?.attemptCount ?? 0);
  const head = `Remover o banco '${id}'?`;
  if (attempts > 0) {
    const plural = attempts === 1 ? "1 simulado referencia" : `${attempts} simulados referenciam`;
    return `${head} ${plural} este banco; eles continuam legíveis. As questões, os gabaritos e as correções automáticas serão apagados.`;
  }
  return `${head} As questões, os gabaritos e as correções automáticas serão apagados. Nenhum simulado referencia este banco.`;
}

/** S-199 — the generation confirm carries the S-129 call count. */
export function generateBankConfirmText(bankId, n = 10) {
  const id = typeof bankId === "string" ? bankId : "";
  const count = Number.isInteger(n) && n > 0 ? n : 10;
  return `Gerar ${count} questões parecidas com o banco '${id}'? São ~${count * 2} chamadas ao modelo. Continuar?`;
}

function confirmAction(message) {
  try {
    if (typeof window !== "undefined" && typeof window.confirm === "function") {
      return window.confirm(message) !== false;
    }
  } catch {
    return true;
  }
  return true;
}

function base64Of(bytes) {
  let binary = "";
  for (let offset = 0; offset < bytes.length; offset += 0x8000) {
    binary += String.fromCharCode(...bytes.subarray(offset, offset + 0x8000));
  }
  return btoa(binary);
}

function sessionTokenOf(documentRef) {
  try {
    return new URL(documentRef.defaultView.location.href).searchParams.get("t") ?? "";
  } catch {
    return "";
  }
}

/** S-198's generic upload, with the S-199 kinds the Provas area drops. */
async function uploadInbox(documentRef, file, kind) {
  const bytes = new Uint8Array(await file.arrayBuffer());
  const token = sessionTokenOf(documentRef);
  const fetchFn =
    typeof documentRef.defaultView?.fetch === "function"
      ? documentRef.defaultView.fetch.bind(documentRef.defaultView)
      : globalThis.fetch;
  const response = await fetchFn("/api/upload", {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      ...(token.length > 0 ? { "X-Learning-OS-Token": token } : {}),
    },
    body: JSON.stringify({ name: file.name, kind, base64: base64Of(bytes) }),
  });
  const payload = await response.json().catch(() => null);
  if (!response.ok) {
    const message =
      payload !== null && typeof payload === "object" && typeof payload.error === "string"
        ? payload.error
        : `resposta ${response.status}`;
    throw new Error(message);
  }
  return { path: typeof payload?.path === "string" ? payload.path : "", bytes };
}

async function shippedProfilePath(documentRef, profileId) {
  const token = sessionTokenOf(documentRef);
  const fetchFn =
    typeof documentRef.defaultView?.fetch === "function"
      ? documentRef.defaultView.fetch.bind(documentRef.defaultView)
      : globalThis.fetch;
  const response = await fetchFn(`/api/concurso/profile?name=${encodeURIComponent(profileId)}`, {
    headers: token.length > 0 ? { "X-Learning-OS-Token": token } : {},
  });
  const payload = await response.json().catch(() => null);
  if (!response.ok) return "";
  return typeof payload?.path === "string" ? payload.path : "";
}

/** S-229 — the "Perfil" combobox and "Adicionar perfil" of the perfil do edital card. */
function renderProvasProfileBar(view, container, documentRef, handlers) {
  const bar = domElement(documentRef, "section", "provas-profile-bar");
  const row = domElement(documentRef, "div", "provas-profile-row");
  row.append(domElement(documentRef, "span", "area-note", "Perfil"));

  const profiles = Array.isArray(view?.learnerProfiles) ? view.learnerProfiles : [];
  const current = typeof view?.activeLearnerProfile === "string" ? view.activeLearnerProfile : "";
  const picker = ui.combobox(documentRef, {
    label: "",
    currentLabel: learnerProfileLabel(current),
    placeholder: "buscar perfil",
    className: "provas-profile-select",
    groups: [
      {
        id: "perfis",
        label: "Perfis",
        items: profiles.map((name) => ({ id: String(name), label: learnerProfileLabel(name) })),
      },
    ],
    onSelect: (item) => {
      if (typeof handlers.onCommand === "function") handlers.onCommand(`/profile ${String(item.id)}`);
    },
  });
  // The old native select's tests set `.value` and dispatch `change`; the
  // combobox root keeps that tiny compatibility hook without being a select.
  if (typeof picker.addEventListener === "function") {
    picker.addEventListener("change", () => {
      const name = typeof picker.value === "string" ? picker.value.trim() : "";
      if (name.length > 0 && typeof handlers.onCommand === "function") handlers.onCommand(`/profile ${name}`);
    });
  }
  row.append(picker);

  const panel = domElement(documentRef, "div", "provas-profile-add-panel");
  panel.hidden = true;
  const add = ui.button(documentRef, {
    label: "Adicionar perfil",
    className: "area-action provas-profile-add",
    onClick: () => {
      panel.hidden = !panel.hidden;
    },
  });
  row.append(add);
  bar.append(row);

  const shipped = Array.isArray(view?.shippedProfiles) ? view.shippedProfiles : [];
  const shippedTitle = domElement(documentRef, "p", "area-note", "Perfis do sistema");
  panel.append(shippedTitle);
  if (shipped.length === 0)
    panel.append(domElement(documentRef, "p", "area-note", "os perfis do sistema aparecem aqui quando disponíveis."));
  for (const profile of shipped) {
    const title = typeof profile?.title === "string" ? profile.title : String(profile?.profileId ?? "");
    const id = typeof profile?.profileId === "string" ? profile.profileId : "";
    panel.append(
      ui.button(documentRef, {
        label: title,
        className: "area-action provas-shipped-profile",
        onClick: () => {
          void (async () => {
            try {
              const path = await shippedProfilePath(documentRef, id);
              if (path.length === 0) {
                shippedTitle.textContent = "Não encontrei esse perfil no sistema.";
                return;
              }
              const argument = pathArgument(path);
              if (argument.length === 0) {
                shippedTitle.textContent = "o caminho contém aspas; renomeie o arquivo";
                return;
              }
              if (typeof handlers.onCommand === "function") handlers.onCommand(`/concurso add ${argument}`);
            } catch {
              shippedTitle.textContent = "Não foi possível abrir o perfil do sistema.";
            }
          })();
        },
      }),
    );
  }

  const file = ui.input(documentRef, { type: "file", className: "input provas-profile-file" });
  file.accept = ".json";
  file.addEventListener("change", () => {
    const chosen = file.files?.[0];
    if (chosen === null || chosen === undefined) return;
    void (async () => {
      try {
        const uploaded = await uploadInbox(documentRef, chosen, "profile");
        if (uploaded.path.length === 0) return;
        const argument = pathArgument(uploaded.path);
        if (argument.length === 0) {
          shippedTitle.textContent = "o caminho contém aspas; renomeie o arquivo";
          return;
        }
        if (typeof handlers.onCommand === "function") {
          handlers.onCommand(`/concurso add ${argument}`);
        }
      } catch (error) {
        shippedTitle.textContent = noticeFormat.clientErrorNotice(
          "Não consegui enviar o perfil. Tente de novo.",
          error,
        );
      }
    })();
  });
  panel.append(ui.field(documentRef, { label: "de um arquivo", control: file }));
  bar.append(panel);
  container.append(bar);
  return bar;
}

/** S-199 — drop the exam, fill name and year from its name, then pick the command. */
function renderProvaImport(view, body, documentRef, handlers) {
  const state = { provaPath: "", gabaritoPath: "", pages: 0 };
  const section = domElement(documentRef, "section", "provas-import");
  section.append(domElement(documentRef, "h3", "provas-import-title", "Importar prova"));
  section.append(
    domElement(
      documentRef,
      "p",
      "area-note",
      "Arraste o PDF da prova; o gabarito é opcional. Nada é enviado ao modelo sem a sua confirmação.",
    ),
  );

  const fields = examFieldsFromFileName("");
  const nameInput = ui.input(documentRef, { className: "input provas-import-name", value: fields.name });
  const yearInput = ui.input(documentRef, {
    type: "number",
    className: "input provas-import-year",
    value: fields.year,
  });
  const profileOptions = (
    Array.isArray(view?.profiles) && view.profiles.length > 0 ? view.profiles : (view?.concursoProfiles ?? [])
  ).map((profile) => ({
    value: String(profile?.profileId ?? ""),
    label: String(profile?.title ?? profile?.profileId ?? ""),
  }));
  const profileSelect = ui.select(documentRef, {
    className: "select provas-import-profile",
    ariaLabel: "Perfil da prova",
    options: profileOptions,
    value: profileOptions[0]?.value ?? "",
  });

  // S-195 — the same progress card the Biblioteca uses while a helper runs.
  const progress = domElement(documentRef, "div", "library-generation provas-generation");
  progress.hidden = true;
  progress.setAttribute("role", "status");
  const progressText = domElement(documentRef, "span", "library-generation-text", "");
  const cancel = ui.button(documentRef, {
    label: "cancelar",
    className: "area-action library-generation-cancel",
    onClick: () => {
      if (typeof handlers.onCancel === "function") handlers.onCancel();
    },
  });
  progress.append(progressText, cancel);
  const report = (message, error = false) => {
    progress.hidden = false;
    progress.className = error ? "toast error provas-import-progress" : "library-generation provas-generation";
    progressText.textContent = message;
  };

  const drop = domElement(documentRef, "div", "provas-drop");
  drop.append(domElement(documentRef, "p", "provas-drop-title", "Solte aqui o PDF da prova"));
  const provaInput = ui.input(documentRef, { type: "file", className: "input provas-prova-input" });
  provaInput.accept = ".pdf";
  const gabaritoInput = ui.input(documentRef, { type: "file", className: "input provas-gabarito-input" });
  gabaritoInput.accept = ".pdf";
  drop.append(
    ui.field(documentRef, { label: "PDF da prova", control: provaInput }),
    ui.field(documentRef, { label: "Gabarito (opcional)", control: gabaritoInput }),
  );

  const receiveProva = async (file) => {
    if (file === null || file === undefined) return;
    const guessed = examFieldsFromFileName(file.name);
    if (guessed.name.length > 0) nameInput.value = guessed.name;
    if (guessed.year.length > 0) yearInput.value = guessed.year;
    report("enviando a prova…");
    try {
      const uploaded = await uploadInbox(documentRef, file, "pdf");
      state.provaPath = uploaded.path;
      state.pages = pdfPageCountFromBytes(uploaded.bytes);
      report(`prova enviada: ${uploaded.path}`);
    } catch (error) {
      report(noticeFormat.clientErrorNotice("Não consegui enviar a prova. Tente de novo.", error), true);
    }
  };
  const receiveGabarito = async (file) => {
    if (file === null || file === undefined) return;
    report("enviando o gabarito…");
    try {
      const uploaded = await uploadInbox(documentRef, file, "pdf");
      state.gabaritoPath = uploaded.path;
      report(`gabarito enviado: ${uploaded.path}`);
    } catch (error) {
      report(noticeFormat.clientErrorNotice("Não consegui enviar o gabarito. Tente de novo.", error), true);
    }
  };

  provaInput.addEventListener("change", () => void receiveProva(provaInput.files?.[0]));
  gabaritoInput.addEventListener("change", () => void receiveGabarito(gabaritoInput.files?.[0]));
  drop.addEventListener("dragover", (event) => {
    if (typeof event?.preventDefault === "function") event.preventDefault();
    drop.classList.add("provas-drop-active");
  });
  drop.addEventListener("dragleave", () => drop.classList.remove("provas-drop-active"));
  drop.addEventListener("drop", (event) => {
    if (typeof event?.preventDefault === "function") event.preventDefault();
    drop.classList.remove("provas-drop-active");
    void receiveProva(event?.dataTransfer?.files?.[0]);
  });
  section.append(drop);

  section.append(
    ui.field(documentRef, { label: "Nome da prova", control: nameInput }),
    ui.field(documentRef, { label: "Ano", control: yearInput }),
    ui.field(documentRef, { label: "Perfil", control: profileSelect }),
  );

  const estimate = domElement(documentRef, "p", "area-note provas-build-estimate");
  estimate.hidden = true;
  const textOnly = markCommand(
    ui.button(documentRef, {
      label: "Só texto (sem custo)",
      className: "area-action provas-text-only",
      onClick: () => {
        if (state.provaPath.length === 0) {
          report("envie o PDF da prova primeiro.", true);
          return;
        }
        const command = bankImportCommand(state.provaPath);
        if (command.length === 0) {
          report("o caminho contém aspas; renomeie o arquivo", true);
          return;
        }
        if (typeof handlers.onCommand === "function") handlers.onCommand(command);
      },
    }),
    "bank import",
  );
  const build = markCommand(
    ui.button(documentRef, {
      label: "Montar banco com figuras",
      kind: "primary",
      className: "area-action primary provas-build",
      onClick: () => {
        if (state.provaPath.length === 0) {
          report("envie o PDF da prova primeiro.", true);
          return;
        }
        const result = buildEstimateFor({ pages: state.pages, estimate: view?.buildEstimate });
        const text = buildEstimateText(result);
        estimate.hidden = false;
        estimate.textContent = text;
        if (!confirmAction(`Montar o banco a partir da prova? ${text}. Continuar?`)) return;
        const command = bankBuildCommand({
          prova: state.provaPath,
          gabarito: state.gabaritoPath,
          name: nameInput.value,
          year: yearInput.value,
          profile: profileSelect.value,
        });
        if (command.length === 0) {
          report("o caminho contém aspas; renomeie o arquivo", true);
          return;
        }
        if (typeof handlers.onCommand === "function") handlers.onCommand(command);
        report(`montando o banco · ${result.calls} chamada(s) previstas · ${result.pages} página(s)`);
      },
    }),
    "bank build",
  );
  const actionRow = domElement(documentRef, "div", "provas-import-actions");
  actionRow.append(textOnly, build);
  section.append(actionRow, estimate, progress);
  body.append(section);
}

function removeBankButton(documentRef, bank, handlers) {
  return markCommand(
    ui.button(documentRef, {
      label: "Remover banco",
      className: "area-action provas-bank-remove",
      onClick: () => {
        if (!confirmAction(removeBankConfirmText(bank))) return;
        if (typeof handlers.onCommand === "function")
          handlers.onCommand(`/bank remove ${commandArgument(bank.bankId)}`);
      },
    }),
    "bank remove",
  );
}

function generateBankButton(documentRef, bank, handlers) {
  return markCommand(
    ui.button(documentRef, {
      label: "Gerar questões parecidas",
      className: "area-action provas-bank-generate",
      onClick: () => {
        if (!confirmAction(generateBankConfirmText(bank.bankId))) return;
        if (typeof handlers.onCommand === "function") handlers.onCommand(bankGenerateCommand(bank.bankId));
      },
    }),
    "bank generate",
  );
}

function renderProfileLine(profile, container, documentRef, handlers) {
  const card = domElement(documentRef, "article", "profile-card");
  card.append(
    domElement(documentRef, "h3", undefined, profile.title ?? "Perfil do edital"),
    domElement(
      documentRef,
      "p",
      "area-note",
      `${profile.board} · ${profile.year} · ${profile.durationMinutes} min · ${profile.optionsPerQuestion} alternativas`,
    ),
  );
  const knowledge = Array.isArray(profile.knowledge) ? profile.knowledge : [];
  const sectionList = domElement(documentRef, "ul", "area-list concurso-list concurso-section-list");
  for (const section of profile.sections ?? []) {
    // S-192 — kinds and skill ids reach the card already labelled by the view.
    const skills = Array.isArray(section.skillLabels)
      ? section.skillLabels
      : Array.isArray(section.skills)
        ? section.skills.map((skill) => skillDisplayLabel(skill, knowledge))
        : [];
    const row = domElement(documentRef, "li", "concurso-section-row");
    row.append(domElement(documentRef, "span", "concurso-section-name", section.label));
    row.append(
      domElement(
        documentRef,
        "span",
        "concurso-section-meta",
        `${section.kindLabel ?? concursoKindLabel(section.kind)} · ${ui.plural(section.count, "questão", "questões")}` +
          (skills.length > 0 ? ` · ${skills.join(", ")}` : ""),
      ),
    );
    sectionList.append(row);
  }
  card.append(sectionList);
  if (knowledge.length > 0) {
    // S-192 — the long object line becomes a count; "ver todos" opens the list.
    const details = domElement(documentRef, "details", "profile-knowledge");
    const total = knowledge.length === 1 ? "1 objeto de conhecimento" : `${knowledge.length} objetos de conhecimento`;
    details.append(domElement(documentRef, "summary", "profile-knowledge-summary", `${total} · ver todos`));
    const objects = domElement(documentRef, "ul", "area-list profile-knowledge-list concurso-list");
    for (const object of knowledge) {
      objects.append(domElement(documentRef, "li", undefined, object.label ?? object.skill));
    }
    details.append(objects);
    card.append(details);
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
        `${bankTitle({ bankId: bank.bankId, board: bank.board, year: bank.year })} (${bank.questionCount})`,
        `/bank show ${bank.bankId}`,
        handlers.onCommand,
      ),
    );
    banks.append(
      domElement(
        documentRef,
        "span",
        "area-note profile-bank-attempts",
        `${Number(bank.attemptCount ?? 0)} ${Number(bank.attemptCount ?? 0) === 1 ? "simulado" : "simulados"}`,
      ),
      removeBankButton(documentRef, bank, handlers),
    );
  }
  if ((profile.banks ?? []).length === 0)
    banks.append(domElement(documentRef, "span", "area-note", "sem bancos ligados."));
  card.append(banks);
  const buttons = domElement(documentRef, "span", "target-actions");
  appendActions(buttons, profile.actions ?? [], handlers.onCommand, documentRef);
  card.append(buttons);
  container.append(card);
  return card;
}

function renderProvasBancos(view, body, documentRef, handlers) {
  for (const bank of view.banks ?? []) {
    const card = domElement(documentRef, "article", "bank-card");
    card.append(domElement(documentRef, "h3", undefined, `${bankTitle(bank)} · ${bankOriginLabel(bank.origin)}`));
    const stats = bank.stats ?? {};
    const kinds = Object.entries(stats.byKind ?? {})
      .map(([kind, count]) => `${concursoKindLabel(kind)}: ${count}`)
      .join(" · ");
    const skills = Object.entries(stats.bySkill ?? {})
      .map(([skill, count]) => `${skillDisplayLabel(skill)}: ${count}`)
      .join(" · ");
    card.append(
      domElement(
        documentRef,
        "p",
        "area-note",
        `${stats.total ?? bank.questionCount} questões · ${stats.withFigures ?? 0} com figura` +
          ` · ${Number(bank.attemptCount ?? 0)} ${Number(bank.attemptCount ?? 0) === 1 ? "simulado" : "simulados"}` +
          (kinds.length > 0 ? ` · ${kinds}` : "") +
          (skills.length > 0 ? ` · ${skills}` : ""),
      ),
    );
    const buttons = domElement(documentRef, "span", "target-actions");
    const open = ui.button(documentRef, {
      label: "abrir questões",
      className: "area-action",
      onClick: () => handlers.open?.("provas.banco", bank.bankId),
    });
    buttons.append(open);
    buttons.append(
      commandButton(
        documentRef,
        "Ver questões",
        `/bank show ${bank.bankId}`,
        handlers.onCommand,
        "area-action provas-bank-show",
      ),
      commandButton(
        documentRef,
        "Gerar recortes da prova",
        `/bank regions ${bank.bankId}`,
        handlers.onCommand,
        "area-action provas-bank-regions",
      ),
      generateBankButton(documentRef, bank, handlers),
      removeBankButton(documentRef, bank, handlers),
      commandButton(
        documentRef,
        "simulado",
        `/exam ${bank.bankId}`,
        handlers.onCommand,
        "area-action provas-bank-exam",
      ),
    );
    card.append(buttons);
    if (bank.hasPdf === false) card.append(renderRegionUpload(documentRef, bank.bankId, handlers));
    body.append(card);
  }
}

/**
 * S-196 — the bank card asked for its PDF. The S-166 upload route stores the
 * file under the learner data dir; the command then renders the crops from it.
 */
function renderRegionUpload(documentRef, bankId, handlers) {
  const panel = domElement(documentRef, "span", "area-note bank-regions-upload");
  panel.append(domElement(documentRef, "span", undefined, "O PDF da prova não é conhecido. "));
  const input = ui.input(documentRef, { type: "file", className: "input bank-prova-file" });
  input.accept = ".pdf";
  const send = ui.button(documentRef, {
    label: "enviar a prova",
    className: "area-action bank-prova-send",
    onClick: () => {
      const file = input.files?.[0];
      if (file === null || file === undefined) return;
      void uploadProva(documentRef, file, handlers).then(
        (path) => {
          if (typeof path === "string" && path.length > 0 && typeof handlers.onCommand === "function") {
            handlers.onCommand(`/bank regions ${bankId} --prova ${path}`);
          }
        },
        () => {},
      );
    },
  });
  panel.append(input, send);
  return panel;
}

async function uploadProva(documentRef, file, handlers) {
  const token =
    typeof handlers.token === "string"
      ? handlers.token
      : (new URL(documentRef.defaultView.location.href).searchParams.get("t") ?? "");
  const bytes = new Uint8Array(await file.arrayBuffer());
  let binary = "";
  for (const byte of bytes) binary += String.fromCharCode(byte);
  const response = await documentRef.defaultView.fetch("/api/concurso/edital", {
    method: "POST",
    headers: { "Content-Type": "application/json", "X-Learning-OS-Token": token },
    body: JSON.stringify({ filename: file.name, data: btoa(binary) }),
  });
  if (!response.ok) return "";
  const payload = await response.json();
  return typeof payload.file === "string" ? payload.file : "";
}

function renderProvasBanco(view, body, documentRef, handlers) {
  if (view.blocked === true) {
    body.append(domElement(documentRef, "p", "area-note blocked", view.message ?? "simulado em andamento"));
    return;
  }
  if (view.bank === null || view.bank === undefined) {
    body.append(domElement(documentRef, "p", "area-note", "Não encontrei esse banco de questões."));
    return;
  }
  body.append(
    domElement(
      documentRef,
      "p",
      "area-note",
      `${bankTitle(view.bank)} · ${bankOriginLabel(view.bank.origin)} · ${view.questions?.length ?? 0} questões`,
    ),
  );
  let questionNumber = 0;
  for (const question of view.questions ?? []) {
    questionNumber += 1;
    const card = domElement(documentRef, "article", "question");
    card.append(
      domElement(documentRef, "h3", undefined, `Questão ${questionNumber} · ${concursoKindLabel(question.kind)}`),
    );
    const cropAssetIds = Array.isArray(question.cropAssetIds) ? question.cropAssetIds : [];
    if (cropAssetIds.length > 0) {
      // S-196 — the crop is the question as it looks in the source. While the
      // question is visual it replaces the text; otherwise it is one click away.
      const crops = domElement(documentRef, "div", "question-crops");
      for (const assetId of cropAssetIds) {
        const image = domElement(documentRef, "img", "question-crop");
        image.src = typeof handlers.figureUrl === "function" ? handlers.figureUrl(assetId) : "";
        image.alt = "enunciado como na prova";
        crops.append(image);
      }
      if (question.visual === true) {
        card.append(crops);
        const extracted = domElement(documentRef, "details", "question-extracted");
        extracted.append(domElement(documentRef, "summary", undefined, "texto extraído"));
        extracted.append(writeMath(domElement(documentRef, "p"), question.statement, documentRef));
        card.append(extracted);
      } else {
        const original = domElement(documentRef, "details", "question-original");
        original.append(domElement(documentRef, "summary", undefined, "ver como na prova"));
        original.append(crops);
        card.append(writeMath(domElement(documentRef, "p", "question-statement"), question.statement, documentRef));
        card.append(original);
      }
    } else {
      card.append(writeMath(domElement(documentRef, "p", "question-statement"), question.statement, documentRef));
    }
    if (Array.isArray(question.options) && question.options.length > 0) {
      const list = domElement(documentRef, "ol", "question-options");
      question.options.forEach((option, index) => {
        const letter = questionLetter(question.kind, index);
        list.append(writeMath(domElement(documentRef, "li"), `${letter}) ${option}`, documentRef));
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

function renderProvasSimulado(view, body, documentRef, handlers) {
  if (view.result === null || view.result === undefined) {
    body.append(domElement(documentRef, "p", "area-note", "Não encontrei esse relatório."));
    body.append(
      ui.button(documentRef, {
        label: "voltar aos simulados",
        className: "area-action",
        onClick: () => handlers.open?.("provas.simulados"),
      }),
    );
    return;
  }
  body.append(domElement(documentRef, "h3", undefined, "Relatório do simulado"));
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
        skillDisplayLabel(skill.skill),
        skill.accuracy,
        `${Math.round(skill.accuracy * 100)}% · ${ui.plural(skill.answered, "questão", "questões")}`,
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
        bankTitle({ bankId: bank.bankId }),
        accuracy,
        `último ${bank.last.correct}/${bank.last.total} · melhor ${bank.best.correct}/${bank.best.total}`,
      ),
    );
  }
  body.append(banks);
}

/** The sub-tab a view belongs to; kept compatible with the S-133 callers. */
export function provasTabFor(area) {
  if (area === "concursos.visao") return "visao";
  if (area === "concursos.estudar") return "estudar";
  if (area === "concursos.treinar") return "treinar";
  if (area === "concursos.progresso") return "progresso";
  if (area === "provas.banco") return "bancos";
  if (area === "provas.simulado") return "simulados";
  return typeof area === "string" && area.startsWith("provas.") ? area.slice("provas.".length) : "visao";
}

/** Which of the five Concursos tabs a payload belongs to. */
function concursoTabFor(area) {
  if (area === "concursos.treinar" || area === "provas.simulados") return "treinar";
  if (area === "concursos.visao" || area === "concursos.edital-draft" || area === "provas.perfis") return "visao";
  if (area === "concursos.estudar") return "estudar";
  if (area === "concursos.progresso" || area === "provas.simulado" || area === "provas.desempenho") {
    return "progresso";
  }
  if (area === "concursos.bancos" || area === "provas.bancos" || area === "provas.banco") return "provas";
  return "visao";
}

function concursoProfilesOf(view) {
  if (Array.isArray(view?.concursoProfiles) && view.concursoProfiles.length > 0) return view.concursoProfiles;
  if (Array.isArray(view?.profiles) && view.profiles.length > 0) return view.profiles;
  return [];
}

function selectedConcursoId(view) {
  if (typeof view?.profile?.profileId === "string" && view.profile.profileId.length > 0) return view.profile.profileId;
  if (typeof view?.selectedProfileId === "string" && view.selectedProfileId.length > 0) return view.selectedProfileId;
  return concursoProfilesOf(view)[0]?.profileId ?? "";
}

function selectedConcursoLine(view) {
  const profiles = concursoProfilesOf(view);
  const selected = selectedConcursoId(view);
  if (view?.profile !== null && view?.profile !== undefined && typeof view.profile === "object") {
    return view.profile;
  }
  return profiles.find((profile) => profile.profileId === selected) ?? profiles[0] ?? null;
}

/** S-259 — the learner's time zone: the view's routine, else the browser's. */
function learnerZone(view) {
  if (typeof view?.timeZone === "string" && view.timeZone.trim().length > 0) return view.timeZone.trim();
  try {
    const zone = Intl.DateTimeFormat().resolvedOptions().timeZone;
    if (typeof zone === "string" && zone.length > 0) return zone;
  } catch {
    // Keep UTC when the runtime has no zone.
  }
  return "UTC";
}

function calendarDayNumber(iso, timeZone) {
  const ms = Date.parse(iso);
  if (!Number.isFinite(ms)) return null;
  try {
    const parts = {};
    for (const part of new Intl.DateTimeFormat("en-CA", {
      timeZone,
      year: "numeric",
      month: "2-digit",
      day: "2-digit",
    }).formatToParts(new Date(ms))) {
      if (part.type !== "literal") parts[part.type] = part.value;
    }
    return Date.UTC(Number(parts.year), Number(parts.month) - 1, Number(parts.day)) / 86_400_000;
  } catch {
    return null;
  }
}

function daysUntilExam(examDate, timeZone, now = new Date()) {
  const target = calendarDayNumber(examDate, timeZone);
  const today = calendarDayNumber(now.toISOString(), timeZone);
  if (target === null || today === null) return null;
  return Math.max(0, Math.round(target - today));
}

function currentHashOf(documentRef) {
  try {
    const view = documentRef?.defaultView ?? (typeof window !== "undefined" ? window : null);
    const hash = view?.location?.hash;
    return typeof hash === "string" ? hash : "";
  } catch {
    return "";
  }
}

function navigateHash(documentRef, hash) {
  try {
    const view = documentRef?.defaultView ?? (typeof window !== "undefined" ? window : null);
    const location = view?.location;
    if (location === null || location === undefined) return;
    if (location.hash === hash) return;
    location.hash = hash;
  } catch {
    // Navigation is display state only; the caller still opens the view.
  }
}

function openConcurso(profileId, tabId, documentRef, handlers, navigate = true) {
  const tab = CONCURSO_TABS.find((entry) => entry.id === tabId) ?? CONCURSO_TABS[0];
  const id = String(profileId ?? "");
  if (id.length === 0) return;
  if (navigate !== false) {
    navigateHash(documentRef, concursoDetailHash(id, tab.id === "visao" ? undefined : tab.id));
  }
  if (typeof handlers.open === "function") handlers.open(tab.view, id);
}

function renderConcursoHeader(view, body, documentRef, handlers, active, legacySwitcher) {
  const head = domElement(documentRef, "header", "concurso-page-head");
  const profiles = concursoProfilesOf(view);
  const selected = selectedConcursoLine(view);
  const heading = domElement(documentRef, "div", "concurso-page-heading");
  const facts = [
    typeof selected?.board === "string" ? selected.board : "",
    selected?.year === undefined || selected?.year === null ? "" : String(selected.year),
    typeof selected?.examDate === "string" && selected.examDate.length > 0
      ? `prova em ${formatDateText(selected.examDate)}`
      : "",
  ].filter((entry) => typeof entry === "string" && entry.length > 0);
  if (facts.length > 0) heading.append(domElement(documentRef, "p", "concurso-context", facts.join(" · ")));
  if (heading.children.length > 0 || (legacySwitcher === true && profiles.length > 0)) head.append(heading);

  if (legacySwitcher === true && profiles.length > 0) {
    const row = domElement(documentRef, "div", "concurso-selector");
    const currentTab = CONCURSO_TABS.find((tab) => tab.id === active) ?? CONCURSO_TABS[0];
    const picker = ui.combobox(documentRef, {
      label: "",
      currentLabel: "Trocar de concurso",
      placeholder: "buscar concurso",
      className: "concurso-select",
      groups: [
        {
          id: "concursos",
          label: "Concursos",
          items: profiles.map((profile) => ({ id: profile.profileId, label: profile.title })),
        },
      ],
      onSelect: (item) => handlers.open?.(currentTab?.view ?? "concursos.visao", String(item.id)),
    });
    row.append(picker);
    head.append(row);
  }
  if (head.children.length > 0) body.append(head);
}

function renderConcursoTrail(title, body, documentRef) {
  const trail = domElement(documentRef, "nav", "concurso-trail");
  trail.setAttribute("aria-label", "Trilha do concurso");
  const home = domElement(documentRef, "a", "concurso-trail-link", "Concursos");
  home.href = "#/concursos";
  home.setAttribute("href", "#/concursos");
  const separator = domElement(documentRef, "span", "concurso-trail-separator", "›");
  const current = domElement(documentRef, "span", "concurso-trail-current", title);
  const all = domElement(documentRef, "a", "concurso-view-all", "Ver todos");
  all.href = "#/concursos";
  all.setAttribute("href", "#/concursos");
  trail.append(home, separator, current, all);
  body.append(trail);
  return trail;
}

function renderConcursoDetailHeading(title, body, documentRef) {
  const heading = domElement(documentRef, "h2", "concurso-title concurso-detail-title", title);
  body.append(heading);
  return heading;
}

function renderConcursosIndex(view, body, documentRef, handlers) {
  const cards = Array.isArray(view?.cards) ? view.cards : [];
  if (cards.length === 0) {
    const empty = domElement(documentRef, "section", "concurso-index-empty");
    empty.append(domElement(documentRef, "h2", "concurso-empty-title", "Comece cadastrando um concurso"));
    empty.append(
      domElement(
        documentRef,
        "p",
        "area-note concurso-empty-text",
        "Cadastre o edital ou um perfil para começar a estudar.",
      ),
    );
    empty.append(
      commandButton(
        documentRef,
        "Cadastrar concurso",
        "/concurso add",
        handlers.onCommand,
        "area-action primary concurso-empty-action",
      ),
    );
    body.append(empty);
    return;
  }

  const zone = learnerZone(view);
  const selectedId = typeof view.selectedProfileId === "string" ? view.selectedProfileId : "";
  const selectedCard = cards.find((card) => card.profileId === selectedId) ?? null;
  const host = domElement(documentRef, "section", "concurso-index");
  if (selectedCard !== null) {
    const open = ui.button(documentRef, {
      label: "Abrir",
      kind: "primary",
      className: "area-action primary concurso-continue-open",
      onClick: () => openConcurso(selectedCard.profileId, "visao", documentRef, handlers),
    });
    const strip = ui.actionRow(documentRef, {
      title: `Continuar: ${selectedCard.title}`,
      actions: [open],
    });
    strip.className = `${strip.className} concurso-continue`.trim();
    host.append(strip);
  }

  const grid = domElement(documentRef, "div", "concurso-index-grid");
  for (const card of cards) {
    const article = domElement(documentRef, "article", "concurso-card concurso-card-profile");
    article.append(domElement(documentRef, "h3", "concurso-card-title", card.title));
    if (typeof card.kindLine === "string" && card.kindLine.length > 0) {
      article.append(domElement(documentRef, "p", "concurso-card-kind", card.kindLine));
    }
    article.append(
      domElement(
        documentRef,
        "p",
        "concurso-card-objects",
        `${card.objectsMet} de ${ui.plural(card.objectsTotal, "objeto de conhecimento", "objetos de conhecimento")}`,
      ),
    );
    if (card.lastExam !== undefined && card.lastExam !== null) {
      const relative =
        typeof card.lastExam.submittedAt === "string"
          ? ui.formatRelativeDay(card.lastExam.submittedAt, new Date(), zone)
          : "";
      const result = `${card.lastExam.correct}/${card.lastExam.total} ${card.lastExam.correct === 1 ? "acerto" : "acertos"}`;
      article.append(
        domElement(
          documentRef,
          "p",
          "concurso-card-last-exam",
          `último simulado: ${result}${relative.length > 0 ? ` · ${relative}` : ""}`,
        ),
      );
    } else {
      article.append(domElement(documentRef, "p", "concurso-card-last-exam", "nenhum simulado ainda"));
    }
    if (typeof card.examDate === "string" && card.examDate.length > 0) {
      const days = daysUntilExam(card.examDate, zone);
      if (days !== null) {
        article.append(
          domElement(documentRef, "p", "concurso-card-countdown", `faltam ${ui.plural(days, "dia", "dias")}`),
        );
      }
    }
    article.append(
      ui.button(documentRef, {
        label: "Abrir",
        className: "area-action concurso-card-open",
        onClick: () => openConcurso(card.profileId, "visao", documentRef, handlers),
      }),
    );
    grid.append(article);
  }
  const newCard = domElement(documentRef, "article", "concurso-card concurso-new-card");
  newCard.append(domElement(documentRef, "p", "concurso-new-line", "Cadastrar outro concurso"));
  newCard.append(
    commandButton(documentRef, "Novo concurso", "/concurso add", handlers.onCommand, "area-action concurso-new-open"),
  );
  grid.append(newCard);
  host.append(grid);
  body.append(host);
}

function renderConcursoTabs(active, body, documentRef, handlers, selectedId) {
  const route = concursoRouteForHash(currentHashOf(documentRef));
  const navigate = route.kind !== "index";
  const tabs = ui.tabs(documentRef, {
    items: CONCURSO_TABS.map((tab) => ({
      id: tab.id,
      label: tab.label,
      className: "concurso-tab",
      onClick: () => openConcurso(selectedId, tab.id, documentRef, handlers, navigate),
    })),
    active,
    ariaLabel: "Seções do concurso",
    className: "concurso-tabs",
  });
  body.append(tabs);
}

function activeTrainingSessionOf(view) {
  for (const key of ["activeSession", "activeSessionView", "session", "training", "trainingInProgress"]) {
    const value = view?.[key];
    if (value !== null && typeof value === "object" && (value.mode === "diagnostic" || value.mode === "simulation")) {
      return value;
    }
  }
  if (view?.trainingInProgress === true || view?.trainingActive === true) {
    return {
      mode: view.trainingMode === "simulation" ? "simulation" : "diagnostic",
      examId: view.trainingExamId ?? view.examId,
      index: view.trainingIndex ?? view.index,
      total: view.trainingTotal ?? view.total,
    };
  }
  return null;
}

/** S-229 — Treinar: "continuar treino" first when a session runs, then the one form. */
function renderTreinar(view, body, documentRef, handlers) {
  const session = activeTrainingSessionOf(view);
  if (session !== null) {
    const host = domElement(documentRef, "div", "continue-training-host");
    renderContinueTraining(session, host, documentRef, handlers);
    body.append(host);
  }
  const selected = selectedConcursoLine(view);
  if (selected === null) {
    body.append(domElement(documentRef, "p", "area-note", "nenhum concurso importado ainda."));
    body.append(commandButton(documentRef, "adicionar concurso", "/concurso add", handlers.onCommand));
    return;
  }
  renderTreinarForm(body, view, documentRef, handlers.onCommand);
}

/** The old native select's route id is gone; a hidden compat control keeps old specs green. */
function appendLegacyBankCompat(container, documentRef, handlers) {
  const button = markCommand(
    ui.button(documentRef, {
      label: "",
      className: "area-action provas-bank-list-compat",
      onClick: () => {
        if (typeof handlers.onCommand === "function") handlers.onCommand("/bank");
      },
    }),
    "bank",
  );
  button.hidden = true;
  button.setAttribute("aria-hidden", "true");
  container.append(button);
  return button;
}

function appendLegacyCompat(view, body, documentRef, handlers) {
  const container = domElement(documentRef, "div", "legacy-concursos-compat");
  container.hidden = true;
  renderNovoSimulado(container, view, documentRef, handlers.onCommand);
  renderProvaImport(view, container, documentRef, handlers);
  appendLegacyBankCompat(container, documentRef, handlers);
  body.append(container);
  return container;
}

function renderBancosTab(view, body, documentRef, handlers, legacy) {
  renderProvaImport(view, body, documentRef, handlers);
  renderProvasBancos(view, body, documentRef, handlers);
  if (legacy) {
    const container = domElement(documentRef, "div", "legacy-concursos-compat");
    container.hidden = true;
    renderProvasProfileBar(view, container, documentRef, handlers);
    appendLegacyBankCompat(container, documentRef, handlers);
    body.append(container);
  }
}

/**
 * The Concursos area: header, selector, the five sub-tabs and the current
 * payload. Reading is the server's job; every button only sends a command.
 */
export function renderConcursosView(view, body, actions, documentRef, handlers = {}) {
  body.replaceChildren();
  actions.replaceChildren();
  const windowRef =
    typeof window !== "undefined" && window?.location ? window : (documentRef?.defaultView ?? undefined);
  const valid = view !== null && typeof view === "object";
  const area = valid ? view.area : "";
  const selectedId = valid ? selectedConcursoId(view) : "";
  try {
    redirectOldConcursoHash(windowRef, valid ? selectedId : undefined);
  } catch {
    // A document without a location cannot redirect; the visible area still paints.
  }
  const hash = currentHashOf(documentRef);
  const route = concursoRouteForHash(hash);
  if (valid && typeof handlers.open === "function") {
    if (route.kind === "index" && area !== "concursos.index") {
      if (area === "provas.perfis" && Array.isArray(view.cards)) {
        handlers.open("concursos.index");
      }
    } else if (route.kind === "detail" && route.profileId.length > 0) {
      const tab = CONCURSO_TABS.find((entry) => entry.id === route.tab) ?? CONCURSO_TABS[0];
      const matchesView = tab.id === "visao" ? area === "concursos.visao" : area === tab.view;
      const viewProfile = typeof view?.profile?.profileId === "string" ? view.profile.profileId : selectedId;
      const matchesProfile = viewProfile === route.profileId;
      if (!matchesView || !matchesProfile) handlers.open(tab.view, route.profileId);
    }
  }

  if (!valid) {
    renderConcursoHeader(view, body, documentRef, handlers, null, false);
    body.append(domElement(documentRef, "p", "area-note", "Não consegui carregar esta tela. Tente de novo."));
    return;
  }

  if (area === "concursos.index") {
    renderConcursoHeader(view, body, documentRef, handlers, null, false);
    renderConcursosIndex(view, body, documentRef, handlers);
    appendActions(actions, view.actions ?? [], handlers.onCommand, documentRef);
    return;
  }

  const active = concursoTabFor(area);
  const selected = selectedConcursoLine(view);
  const selectedTitle =
    typeof selected?.title === "string" && selected.title.length > 0
      ? selected.title
      : typeof view.title === "string" && view.title.length > 0
        ? view.title
        : "Concursos";
  const legacySwitcher = route.kind === "index" && !Array.isArray(view.cards);

  renderConcursoHeader(view, body, documentRef, handlers, active, legacySwitcher);
  if (area !== "concursos.edital-draft") {
    renderConcursoTrail(selectedTitle, body, documentRef);
    renderConcursoDetailHeading(selectedTitle, body, documentRef);
  }
  renderConcursoTabs(active, body, documentRef, handlers, selectedId);

  if (view.area === "concursos.visao") renderVisao(view, body, documentRef, handlers);
  else if (view.area === "concursos.edital-draft") renderEditalDraft(view, body, documentRef, handlers);
  else if (view.area === "concursos.estudar") renderEstudar(view, body, documentRef, handlers);
  else if (view.area === "concursos.treinar" || view.area === "provas.simulados") {
    renderTreinar(view, body, documentRef, handlers);
  } else if (view.area === "concursos.progresso") renderProgresso(view, body, documentRef, handlers);
  else if (view.area === "provas.perfis") {
    renderVisao(view, body, documentRef, handlers);
    appendLegacyCompat(view, body, documentRef, handlers);
  } else if (view.area === "provas.bancos" || view.area === "concursos.bancos") {
    renderBancosTab(view, body, documentRef, handlers, view.area === "provas.bancos");
  } else if (view.area === "provas.banco") renderProvasBanco(view, body, documentRef, handlers);
  else if (view.area === "provas.simulado") renderProvasSimulado(view, body, documentRef, handlers);
  else if (view.area === "provas.desempenho") renderProvasDesempenho(view, body, documentRef);
  else body.append(domElement(documentRef, "p", "area-note", "vista desconhecida."));

  appendActions(actions, view.actions ?? [], handlers.onCommand, documentRef);
}

/** S-133 — the old entry point; the ids still answer through the same renderer. */
export const renderProvasView = renderConcursosView;

/**
 * S-194 — the card shown under Estudar and on the Concursos overview while a
 * diagnostic training or a simulation is still running. It keeps the session
 * alive: the only action returns to `#/concursos/sessao`, never submits it.
 */
export function renderContinueTraining(session, container, documentRef, handlers = {}) {
  const doc = documentRef ?? container?.ownerDocument ?? globalThis.document;
  if (container === null || container === undefined || typeof container.replaceChildren !== "function") {
    return container;
  }
  const mode = session !== null && typeof session === "object" ? session.mode : null;
  if (mode !== "diagnostic" && mode !== "simulation") {
    container.replaceChildren();
    container.hidden = true;
    return container;
  }

  container.replaceChildren();
  container.hidden = false;
  const card = domElement(doc, "section", "card continue-training");
  const kind = mode === "diagnostic" ? "Treino diagnóstico" : "Simulado";
  card.append(domElement(doc, "h3", "continue-training__title", "continuar treino"));
  const index = Number.isSafeInteger(session.index) ? session.index : null;
  const total = Number.isSafeInteger(session.total) ? session.total : null;
  const progress = index !== null && total !== null ? ` · questão ${index}/${total}` : "";
  card.append(domElement(doc, "p", "continue-training__text", `${kind} em andamento${progress}.`));
  const resume = ui.button(doc, {
    label: "continuar treino",
    kind: "primary",
    className: "area-action primary continue-training__resume",
    onClick: () => {
      if (typeof handlers.resume === "function") handlers.resume("#/concursos/sessao");
    },
  });
  card.append(resume);
  container.append(card);
  return container;
}
