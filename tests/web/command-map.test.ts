/**
 * S-197 — the command map is complete and every `web` entry has a control.
 *
 * The registered commands are read from the extension with the S-189 Pi shim:
 * the test imports `extensions/learning-os/index.ts` with a fake Pi host and
 * collects every `registerCommand` name. Subcommands come from a command's
 * `getArgumentCompletions` or from the `/command <sub>` patterns in its usage
 * description.
 *
 * The second half renders every area through the S-178 DOM shim with fixture
 * views and checks that each `web` entry has an element carrying
 * `data-command="<command> <sub>"` in that area.
 */
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync } from "node:fs";
import { registerHooks } from "node:module";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, before, describe, it } from "node:test";
import { fileURLToPath, pathToFileURL } from "node:url";

import { COMMAND_MAP, commandKey } from "../../web/command-map.ts";
import { createDom, type DomShim, installDom, type ShimElement } from "./dom-shim.ts";

interface CommandDefinition {
  description?: string;
  getArgumentCompletions?(prefix: string): unknown;
}

interface FakePi {
  on(): void;
  registerTool(): void;
  registerCommand(name: string, definition: CommandDefinition): void;
  sendMessage(): void;
  sendUserMessage(): void;
  setModel(): void;
  getThinkingLevel(): string;
  setThinkingLevel(): void;
}

const ROOT = fileURLToPath(new URL("../..", import.meta.url));
const EXTENSION_URL = pathToFileURL(join(ROOT, "extensions", "learning-os", "index.ts")).href;
const STORES_URL = pathToFileURL(join(ROOT, "extensions", "learning-os", "stores.ts")).href;
const COMMANDS_DIR = join(ROOT, "extensions", "learning-os", "commands");
const PAGE_HREF = "http://127.0.0.1:9/?t=map-token";

/**
 * The extension opens the learner and evidence SQLite files while it loads,
 * and its default export does not hand the runtime back. The resolve hook in
 * `loadRegisteredCommands` redirects the extension's own `stores.ts` here so
 * every `openStores` call is recorded. The `after()` hook then closes each pair
 * the way `tests/runtime/*` does (`store.close()` + `evidence.close()`):
 * Windows cannot remove a directory that still holds an open database.
 */
const TRACKED_STORES_SOURCE = `
export * from ${JSON.stringify(STORES_URL)};
import { openStores as realOpenStores } from ${JSON.stringify(STORES_URL)};
export const trackedStores = [];
export function openStores(paths) {
  const opened = realOpenStores(paths);
  trackedStores.push(opened);
  return opened;
}
`;
const TRACKED_STORES_URL = `data:text/javascript,${encodeURIComponent(TRACKED_STORES_SOURCE)}`;

interface StoresHandle {
  store: { close(): void };
  evidence: { close(): void };
}

interface StoresShim {
  trackedStores: StoresHandle[];
}

/** Portuguese words that begin a sentence after the usage example, not a subcommand. */
const USAGE_STOPWORDS = new Set([
  "abre",
  "abrir",
  "adiciona",
  "compara",
  "define",
  "gera",
  "importa",
  "lista",
  "mostra",
  "mostrar",
  "reextrai",
  "revê",
  "rascunha",
]);

const registered = new Map<string, CommandDefinition>();
let dom: DomShim;
let dataDir = "";
let storesShim: StoresShim | null = null;
const previousEnv: Record<string, string | undefined> = {};

function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/gu, "\\$&");
}

function tokensOf(value: unknown): string[] {
  if (typeof value === "string") return [value];
  if (value !== null && typeof value === "object") {
    const entry = value as Record<string, unknown>;
    for (const field of ["value", "label", "name"]) {
      if (typeof entry[field] === "string") return [entry[field]];
    }
  }
  return [];
}

/**
 * The subcommands a command advertises. `getArgumentCompletions` wins when it
 * exists; otherwise the usage description's `/command <sub>` patterns are read.
 * A token only counts when it is a plain word (flags, placeholders and prose
 * verbs are skipped).
 */
export function usageSubcommands(name: string, definition: CommandDefinition): string[] {
  const found = new Set<string>();
  if (typeof definition.getArgumentCompletions === "function") {
    const completions = definition.getArgumentCompletions("");
    for (const item of Array.isArray(completions) ? completions : []) {
      const first = tokensOf(item)[0]?.trim().split(/\s+/u)[0] ?? "";
      if (/^[a-z][a-z0-9-]*$/u.test(first) && !USAGE_STOPWORDS.has(first)) found.add(first);
    }
  }

  const description = typeof definition.description === "string" ? definition.description : "";
  const pattern = new RegExp(`/${escapeRegExp(name)}(?![A-Za-z0-9-])\\s+([^\\s,;|]+)`, "gu");
  for (const match of description.matchAll(pattern)) {
    const token = (match[1] ?? "").replace(/[.,;:|)\]]+$/gu, "");
    if (!/^[a-z][a-z0-9-]*$/u.test(token)) continue;
    if (USAGE_STOPWORDS.has(token)) continue;
    found.add(token);
  }
  return [...found].sort();
}

/**
 * Accepted verbs that no usage string names. They are the handler's own
 * verbs; the test checks them like the advertised ones, so a map entry that
 * names a subcommand no command accepts still fails (S-201 review).
 */
const UNDOCUMENTED_SUBCOMMANDS: Readonly<Record<string, readonly string[]>> = {
  // `commands/sources/sources.ts:77` accepts `list` as `candidates`.
  sources: ["list"],
  // `commands/adaptive/budget.ts:27` accepts `reset` with no argument.
  budget: ["reset"],
};

let commandSources: string[] | null = null;

function commandModuleSources(): string[] {
  if (commandSources !== null) return commandSources;
  const found: string[] = [];
  const visit = (directory: string): void => {
    for (const entry of readdirSync(directory)) {
      const path = join(directory, entry);
      if (statSync(path).isDirectory()) visit(path);
      else if (path.endsWith(".ts")) found.push(readFileSync(path, "utf8"));
    }
  };
  visit(COMMANDS_DIR);
  commandSources = found;
  return found;
}

/** Every `/command <sub>` a command module prints or registers. */
function moduleSubcommands(name: string): string[] {
  const found = new Set<string>();
  const pattern = new RegExp(`/${escapeRegExp(name)}(?![A-Za-z0-9-])\\s+([^\\s,;|]+)`, "gu");
  for (const source of commandModuleSources()) {
    for (const match of source.matchAll(pattern)) {
      const token = (match[1] ?? "").replace(/[.,;:|)\]]+$/gu, "");
      if (!/^[a-z][a-z0-9-]*$/u.test(token)) continue;
      if (USAGE_STOPWORDS.has(token)) continue;
      found.add(token);
    }
  }
  return [...found];
}

function acceptedSubcommands(name: string, definition: CommandDefinition): Set<string> {
  const accepted = new Set(usageSubcommands(name, definition));
  for (const sub of moduleSubcommands(name)) accepted.add(sub);
  for (const sub of UNDOCUMENTED_SUBCOMMANDS[name] ?? []) accepted.add(sub);
  return accepted;
}

function fakePi(): FakePi {
  return {
    on: () => {},
    registerTool: () => {},
    registerCommand: (name, definition) => {
      registered.set(name, definition);
    },
    sendMessage: () => {},
    sendUserMessage: () => {},
    setModel: () => {},
    getThinkingLevel: () => "off",
    setThinkingLevel: () => {},
  };
}

async function loadRegisteredCommands(): Promise<void> {
  const typebox = "export const Type = new Proxy({}, { get: () => () => ({}) });";
  registerHooks({
    resolve(specifier, context, nextResolve) {
      if (specifier === "typebox") {
        return { url: `data:text/javascript,${encodeURIComponent(typebox)}`, shortCircuit: true };
      }
      const resolved = nextResolve(specifier, context);
      if (context.parentURL !== TRACKED_STORES_URL && resolved.url === STORES_URL) {
        return { url: TRACKED_STORES_URL, shortCircuit: true };
      }
      return resolved;
    },
  });
  const module = (await import(EXTENSION_URL)) as { default(pi: FakePi): void };
  module.default(fakePi());
}

/* ------------------------------------------------------------------ areas -- */

interface AreaModule {
  renderLibrary?: (view: unknown, body: ShimElement, onCommand: (command: string) => void, options?: unknown) => void;
  renderAprofundar?: (view: unknown, body: ShimElement, onCommand: (command: string) => void, doc?: unknown) => void;
  renderConcursosView?: (
    view: unknown,
    body: ShimElement,
    actions: ShimElement,
    doc?: unknown,
    handlers?: unknown,
  ) => void;
  renderExamCard?: (container: ShimElement, view: unknown, doc?: unknown, handlers?: unknown) => void;
  renderDisciplines?: (
    view: unknown,
    body: ShimElement,
    onCommand: (command: string) => void,
    loadMap?: unknown,
  ) => void;
  renderReviews?: (view: unknown, body: ShimElement, onCommand: (command: string) => void) => void;
  renderCaderno?: (
    view: unknown,
    body: ShimElement,
    onCommand: (command: string) => void,
    doc?: unknown,
    options?: unknown,
  ) => void;
  renderInicio?: (
    view: unknown,
    body: ShimElement,
    onCommand: (command: string) => void,
    doc?: unknown,
    options?: unknown,
  ) => void;
  renderConfigArea?: (view: unknown, body: ShimElement, doc?: unknown, handlers?: unknown) => void;
  renderPinnedItem?: (view: unknown, container: ShimElement, doc?: unknown, onCommand?: unknown) => void;
  renderDiagnosticPinned?: (
    view: unknown,
    container: ShimElement,
    doc?: unknown,
    onCommand?: unknown,
    handlers?: unknown,
  ) => void;
  renderProgress?: (view: unknown, body: ShimElement, onCommand: (command: string) => void, deps?: unknown) => void;
  renderIdiomas?: (view: unknown, body: ShimElement, onCommand: (command: string) => void, doc?: unknown) => void;
}

interface AreaModules {
  biblioteca: AreaModule;
  aprofundar: AreaModule;
  concursos: AreaModule;
  percursos: AreaModule;
  revisoes: AreaModule;
  caderno: AreaModule;
  inicio: AreaModule;
  config: AreaModule;
  estudar: AreaModule;
  idiomas: AreaModule;
  progresso: AreaModule;
}

let modules: AreaModules;
const renderedControls = new Map<string, ShimElement[]>();

function allWithDataCommand(root: ShimElement): ShimElement[] {
  const found: ShimElement[] = [];
  const visit = (node: ShimElement): void => {
    for (const child of node.children) {
      if (child.getAttribute("data-command") !== null) found.push(child);
      visit(child);
    }
  };
  visit(root);
  return found;
}

/** Exact match: a control's `data-command` is the map key it sends. */
function controlsFor(area: string, key: string): ShimElement[] {
  const nodes = renderedControls.get(area) ?? [];
  return nodes.filter((node) => node.getAttribute("data-command") === key);
}

function areaBody(): ShimElement {
  return dom.document.createElement("div");
}

function noop(): void {}

const BIBLIOTECA = {
  area: "library",
  closed: false,
  disciplines: ["Cristalografia"],
  sources: [
    {
      sourceId: "manual",
      title: "Manual de Cristalografia",
      pages: 120,
      chapterCount: 1,
      itemCount: 4,
      figureCount: 2,
      figureList: [
        {
          assetId: "fig-1",
          figureClass: "original_source_figure",
          file: "fig-1.png",
          locator: "p. 10",
          approved: false,
        },
        {
          assetId: "fig-2",
          figureClass: "original_source_figure",
          file: "fig-2.png",
          locator: "p. 11",
          approved: true,
        },
      ],
      reviewItems: [
        { proposalId: "prop-1", targetId: "t-1", statement: "Lei de Bragg", skills: [], uncertainty: "low" },
      ],
      progress: { met: 1, total: 3 },
      chapters: [
        {
          ord: 1,
          title: "Introdução",
          startPage: 1,
          endPage: 18,
          itemCount: 4,
          targetCount: 3,
          met: 1,
          targetId: "bragg-2theta",
        },
      ],
      actions: [
        { label: "biblioteca", command: "/library" },
        { label: "revisar", command: "/library review manual" },
      ],
    },
  ],
  gaps: [{ statement: "Lacuna", kind: "missing_source", origin: "catalog" }],
  syntheses: [],
  videoCount: 0,
  actions: [{ label: "biblioteca", command: "/library" }],
};

const APROFUNDAR_DRAFT = {
  selected: "bragg-2theta",
  closed: false,
  exploring: true,
  subjects: [{ targetId: "bragg-2theta", statement: "Difração de Bragg", comparisonOpen: true }],
  sources: [{ sourceId: "manual", title: "Manual", role: "base", label: "livro base", inSynthesis: true }],
  candidates: [{ candidateId: "cand-1", title: "Artigo", mode: "suggest", status: "proposed" }],
  synthesis: { synthesisId: "syn-1", version: 1, status: "draft", statementCount: 1, sections: [] },
  drafts: [{ synthesisId: "syn-1", targetId: "bragg-2theta", version: 1, statementCount: 1, flaggedCount: 0 }],
  investigation: {
    investigationId: "inv-1",
    question: "Por que o céu é azul?",
    phase: "first_solution",
    outcome: null,
    entryCount: 1,
    lastEntry: { kind: "question", text: "Por que o céu é azul?" },
  },
  actions: [
    { label: "Procurar livros e artigos", command: "/sources find bragg-2theta --mode suggest" },
    { label: "Abrir e aprovar", command: "/approve-synthesis syn-1" },
  ],
};

const APROFUNDAR_APPROVED = {
  ...APROFUNDAR_DRAFT,
  synthesis: { synthesisId: "syn-1", version: 1, status: "approved", statementCount: 1, sections: [] },
  actions: [{ label: "Praticar o que é novo", command: "/deepen practice bragg-2theta" }],
};

const APROFUNDAR_IDLE = { ...APROFUNDAR_DRAFT, investigation: null, drafts: [] };

const CONCURSOS = {
  area: "provas.perfis",
  profiles: [
    {
      profileId: "enade-2024",
      title: "ENADE 2024",
      board: "INEP",
      year: 2024,
      durationMinutes: 240,
      optionsPerQuestion: 5,
      sections: [],
      knowledge: [],
      banks: [{ bankId: "bank-1", questionCount: 2 }],
      actions: [
        { label: "criar banco", command: "/bank build" },
        { label: "gerar questões", command: "/bank generate" },
        { label: "adicionar concurso", command: "/concurso add" },
        { label: "corrigir simulado", command: "/exam regrade" },
        { label: "histórico", command: "/exam history" },
        { label: "edital", command: "/concurso show enade-2024" },
        { label: "aceitar", command: "/concurso from-edital accept 1" },
        { label: "propor regras", command: "/concurso rules propose enade-2024" },
        { label: "ver questões", command: "/bank show bank-1" },
        { label: "recortes", command: "/bank regions bank-1" },
        { label: "relatório", command: "/exam report exam-1" },
      ],
    },
  ],
  concursoProfiles: [{ profileId: "enade-2024", title: "ENADE 2024" }],
  selectedProfileId: "enade-2024",
  actions: [],
};

const CONCURSOS_ESTUDAR = {
  area: "concursos.estudar",
  profile: { profileId: "enade-2024", title: "ENADE 2024" },
  objects: [
    {
      skill: "ce_redes",
      label: "Redes",
      pastQuestions: 2,
      accuracy: null,
      sources: 1,
      pendingCandidates: 0,
      description: "",
      sourceLines: [{ title: "Manual", chapters: 1, imported: true }],
      candidateLines: [],
    },
  ],
  search: { available: false, reason: null },
  actions: [],
};

const PERCURSOS = {
  area: "disciplines",
  disciplines: [
    {
      name: "Cristalografia",
      targets: [
        {
          glyph: "✓",
          targetId: "bragg-2theta",
          statement: "Lei de Bragg",
          actions: [{ label: "estudar", command: "/study bragg-2theta" }],
        },
      ],
    },
  ],
  courses: [
    {
      courseId: "cristalografia",
      title: "Cristalografia",
      targets: [],
      actions: [{ label: "mapa", command: "/map --course cristalografia" }],
    },
  ],
  actions: [{ label: "próximo", command: "/next" }],
};

const REVISOES = {
  area: "reviews",
  disciplines: ["Cristalografia"],
  due: [
    {
      targetId: "bragg-2theta",
      question: "Lei de Bragg",
      dueAt: "2026-12-10T10:00:00.000Z",
      retrievals: 1,
      actions: [{ label: "recuperar", command: "/retrieve" }],
    },
  ],
  routine: null,
};

const CADERNO = {
  notes: [{ noteId: "n1", id: "n1", text: "Nota de Bragg", targetId: "bragg-2theta", createdAt: "2026-12-10" }],
  targets: [{ targetId: "bragg-2theta", statement: "Lei de Bragg" }],
  query: "",
  targetId: "",
  pendingScan: { text: "transcrição de teste" },
};

const INICIO = {
  greeting: "Olá, Gabriel",
  dateLabel: "quarta, 9 de dezembro",
  routine: { label: "Rotina padrão" },
  plannedMinutes: 25,
  plan: [{ kind: "review", label: "Revisão de Bragg", minutes: 25, command: "/retrieve" }],
  onboarding: { dismissed: true, steps: [] },
  actions: [
    { label: "hoje", command: "/hoje" },
    { label: "estudar", command: "/study bragg-2theta" },
    { label: "recuperar", command: "/retrieve" },
  ],
  week: [],
};

const CONFIG = {
  providers: [],
  models: [],
  features: [],
  routine: {
    timeZone: "UTC",
    weeklyMinutes: 0,
    days: [],
    exceptions: [],
    actions: [{ label: "rotina no terminal", command: "/routine" }],
  },
  reminders: { path: "learning-os.ics", settings: { icsAuto: false }, actions: [] },
  backups: {
    folder: "/dados",
    last: null,
    records: [{ backupId: "b-1", kind: "auto", bytes: 120, createdAt: "2026-12-10", reason: "sessão" }],
    actions: [{ label: "Fazer backup agora", command: "/backup" }],
  },
  sync: {
    deviceName: "este computador",
    folder: "",
    autoExport: false,
    lastSync: null,
    status: "no_folder",
    statusText: "pasta de sync não configurada",
    actions: [
      { label: "Exportar agora", command: "/sync export" },
      { label: "Importar agora", command: "/sync import" },
    ],
  },
  budget: { limits: { sessionUsd: 0.5, monthUsd: 10 }, defaults: { sessionUsd: 0.5, monthUsd: 10 } },
  profiles: { profiles: [{ name: "gabriel", active: false }] },
  theme: "light",
  actions: [
    { label: "rotina", command: "/routine" },
    { label: "orçamento", command: "/budget" },
    { label: "perfis", command: "/profile" },
    { label: "backup", command: "/backup" },
  ],
};

const IDIOMAS = {
  area: "idiomas",
  selected: "en",
  languages: [{ id: "en", label: "Inglês", available: true }],
  addLanguageLabel: "+ adicionar idioma",
  session: [],
  minutes: 20,
  noLookup: true,
  streakDays: 0,
  vocabulary: { due: 0, words: [] },
  readings: [],
  listening: null,
  listeningSegments: [
    {
      segmentId: "listening-1",
      title: "Tidal power",
      lang: "en",
      startSec: 45,
      endSec: 150,
      url: "https://www.youtube.com/watch?v=abc123",
      level: "B1",
      itemCount: 2,
    },
  ],
  videos: [
    {
      segmentId: "video-1",
      title: "Tidal power",
      url: "https://www.youtube.com/watch?v=abc123",
      startSec: 45,
      endSec: 150,
      provenance: "palestra",
      targetIds: [],
    },
  ],
  actions: [],
};

const PROGRESSO = {
  area: "progress",
  recurrences: [],
  gaps: [],
  portfolio: { counts: [], closed: [] },
  usage: {
    timeZone: "UTC",
    sessionId: null,
    session: { requests: 0, inputTokens: 0, outputTokens: 0, costUsd: 0, unpricedRequests: 0 },
    day: { requests: 0, inputTokens: 0, outputTokens: 0, costUsd: 0, unpricedRequests: 0 },
    month: { requests: 0, inputTokens: 0, outputTokens: 0, costUsd: 0, unpricedRequests: 0 },
  },
  estudo: [],
  concursos: [],
  provas: { skills: [], banks: [], examCount: 0, text: "" },
  concepts: [],
  relations: [],
  coverage: { courses: [], lines: [] },
  rubrics: [{ rubricId: "writing-basic", official: false, criteria: ["tese"] }],
  mapCourses: [],
  actions: [],
};

const EXAM_CARD = {
  mode: "simulation",
  examId: "exam-1",
  index: 1,
  total: 1,
  kind: "multiple_choice",
  statement: "Questão",
  options: ["A", "B"],
  startedAt: "2026-12-10T10:00:00.000Z",
  deadlineAt: "2026-12-10T12:00:00.000Z",
};

function renderAreas(): void {
  const bibliotecaBody = areaBody();
  modules.biblioteca.renderLibrary?.(BIBLIOTECA, bibliotecaBody, noop, {});
  renderedControls.set("biblioteca", allWithDataCommand(bibliotecaBody));

  const aprofundarNodes: ShimElement[] = [];
  for (const view of [APROFUNDAR_DRAFT, APROFUNDAR_APPROVED, APROFUNDAR_IDLE]) {
    const body = areaBody();
    modules.aprofundar.renderAprofundar?.(view, body, noop, dom.document);
    aprofundarNodes.push(...allWithDataCommand(body));
  }
  renderedControls.set("aprofundar", aprofundarNodes);

  const concursosNodes: ShimElement[] = [];
  const concursosBody = areaBody();
  const actions = areaBody();
  modules.concursos.renderConcursosView?.(CONCURSOS, concursosBody, actions, dom.document, {
    onCommand: noop,
    open: noop,
  });
  concursosNodes.push(...allWithDataCommand(concursosBody), ...allWithDataCommand(actions));
  const estudarBody = areaBody();
  const estudarActions = areaBody();
  modules.concursos.renderConcursosView?.(CONCURSOS_ESTUDAR, estudarBody, estudarActions, dom.document, {
    onCommand: noop,
    open: noop,
  });
  concursosNodes.push(...allWithDataCommand(estudarBody), ...allWithDataCommand(estudarActions));
  const examBody = areaBody();
  modules.concursos.renderExamCard?.(examBody, EXAM_CARD, dom.document, { onInput: noop });
  concursosNodes.push(...allWithDataCommand(examBody));
  renderedControls.set("concursos", concursosNodes);

  const percursosBody = areaBody();
  modules.percursos.renderDisciplines?.(PERCURSOS, percursosBody, noop, noop);
  renderedControls.set("percursos", allWithDataCommand(percursosBody));

  const revisoesBody = areaBody();
  modules.revisoes.renderReviews?.(REVISOES, revisoesBody, noop);
  renderedControls.set("revisoes", allWithDataCommand(revisoesBody));

  const cadernoBody = areaBody();
  modules.caderno.renderCaderno?.(CADERNO, cadernoBody, noop, dom.document, {});
  renderedControls.set("caderno", allWithDataCommand(cadernoBody));

  const inicioBody = areaBody();
  modules.inicio.renderInicio?.(INICIO, inicioBody, noop, dom.document, {});
  renderedControls.set("inicio", allWithDataCommand(inicioBody));

  const configBody = areaBody();
  modules.config.renderConfigArea?.(CONFIG, configBody, dom.document, { onCommand: noop });
  renderedControls.set("config", allWithDataCommand(configBody));

  const estudarNodes: ShimElement[] = [];
  const pinned = areaBody();
  modules.estudar.renderPinnedItem?.(
    { phase: "ClosedAttempt", item: { prompt: "Pergunta", options: ["A"] } },
    pinned,
    dom.document,
    noop,
  );
  estudarNodes.push(...allWithDataCommand(pinned));
  for (const step of ["diagnose", "remediate"]) {
    const diagnostic = areaBody();
    modules.estudar.renderDiagnosticPinned?.(
      { mode: "diagnostic", step, examId: "exam-1", index: 1, total: 1, diagnosis: "sem_execucao" },
      diagnostic,
      dom.document,
      noop,
      {},
    );
    estudarNodes.push(...allWithDataCommand(diagnostic));
  }
  renderedControls.set("estudar", estudarNodes);

  const idiomasBody = areaBody();
  modules.idiomas.renderIdiomas?.(IDIOMAS, idiomasBody, noop, dom.document);
  renderedControls.set("idiomas", allWithDataCommand(idiomasBody));

  const progressoBody = areaBody();
  modules.progresso.renderProgress?.(PROGRESSO, progressoBody, noop);
  renderedControls.set("progresso", allWithDataCommand(progressoBody));
}

before(async () => {
  for (const name of ["LEARNING_OS_DATA_DIR", "LEARNING_OS_PROFILE_DIR"]) previousEnv[name] = process.env[name];
  dataDir = mkdtempSync(join(tmpdir(), "learnos-command-map-"));
  const profileDir = join(dataDir, "profile");
  mkdirSync(profileDir, { recursive: true });
  process.env["LEARNING_OS_DATA_DIR"] = dataDir;
  process.env["LEARNING_OS_PROFILE_DIR"] = profileDir;

  await loadRegisteredCommands();
  storesShim = (await import(TRACKED_STORES_URL)) as StoresShim;
  assert.ok(storesShim.trackedStores.length > 0, "the extension opened the learner and evidence stores");

  dom = createDom({ href: PAGE_HREF, hash: "#/estudar" });
  installDom(dom);
  modules = {
    biblioteca: (await import(new URL("../../web/public/areas/biblioteca.js", import.meta.url).href)) as AreaModule,
    aprofundar: (await import(new URL("../../web/public/areas/aprofundar.js", import.meta.url).href)) as AreaModule,
    concursos: (await import(new URL("../../web/public/areas/concursos.js", import.meta.url).href)) as AreaModule,
    percursos: (await import(new URL("../../web/public/areas/percursos.js", import.meta.url).href)) as AreaModule,
    revisoes: (await import(new URL("../../web/public/areas/revisoes.js", import.meta.url).href)) as AreaModule,
    caderno: (await import(new URL("../../web/public/areas/caderno.js", import.meta.url).href)) as AreaModule,
    inicio: (await import(new URL("../../web/public/areas/inicio.js", import.meta.url).href)) as AreaModule,
    config: (await import(new URL("../../web/public/areas/config.js", import.meta.url).href)) as AreaModule,
    estudar: (await import(new URL("../../web/public/areas/estudar.js", import.meta.url).href)) as AreaModule,
    idiomas: (await import(new URL("../../web/public/areas/idiomas.js", import.meta.url).href)) as AreaModule,
    progresso: (await import(new URL("../../web/public/areas/progresso.js", import.meta.url).href)) as AreaModule,
  };
  renderAreas();
});

after(() => {
  // Close the SQLite handles the extension opened (the same calls the runtime
  // helpers make) before removing the temp dir. An open handle is the bug;
  // Windows refuses to unlink the file, so this must not be swallowed.
  for (const opened of storesShim?.trackedStores ?? []) {
    opened.store.close();
    opened.evidence.close();
  }
  for (const [name, value] of Object.entries(previousEnv)) {
    if (value === undefined) delete process.env[name];
    else process.env[name] = value;
  }
  rmSync(dataDir, { recursive: true, force: true });
});

describe("S-197 — the command map", () => {
  it("every registered command and subcommand is in the map", () => {
    assert.ok(registered.size > 0, "the extension registers at least one command");

    const keys = new Set<string>();
    for (const entry of COMMAND_MAP) {
      const key = commandKey(entry);
      assert.equal(keys.has(key), false, `${key} appears twice in COMMAND_MAP`);
      keys.add(key);
    }
    for (const [name, definition] of registered) {
      assert.ok(keys.has(name), `/${name} is missing from COMMAND_MAP`);
      for (const sub of usageSubcommands(name, definition)) {
        const key = `${name} ${sub}`;
        assert.ok(keys.has(key), `/${name} ${sub} is missing from COMMAND_MAP`);
      }
    }
    for (const entry of COMMAND_MAP.filter((candidate) => candidate.status === "planned")) {
      assert.match(String(entry.reason ?? ""), /^S-\d{3}$/u, `/${commandKey(entry)} names no spec`);
    }
  });

  it("every map entry names a registered command and subcommand", () => {
    const phantom: string[] = [];
    for (const entry of COMMAND_MAP) {
      const definition = registered.get(entry.command);
      if (definition === undefined) {
        phantom.push(`/${commandKey(entry)} (no such command)`);
        continue;
      }
      if (entry.sub === "") continue;
      if (!acceptedSubcommands(entry.command, definition).has(entry.sub)) {
        phantom.push(`/${commandKey(entry)}`);
      }
    }
    assert.deepEqual(phantom, [], `map entries without a real command: ${phantom.join(", ")}`);
  });

  it("every web entry has a control with data-command in its area", () => {
    const missing: string[] = [];
    for (const entry of COMMAND_MAP.filter((candidate) => candidate.status === "web")) {
      const key = commandKey(entry);
      if (controlsFor(entry.area, key).length === 0) missing.push(`${key} (${entry.area})`);
    }
    assert.deepEqual(missing, [], `web entries without a control: ${missing.join(", ")}`);
  });

  it("terminalOnly entries carry a reason", () => {
    const operatorEntries = COMMAND_MAP.filter((entry) => entry.status === "terminalOnly");
    assert.ok(operatorEntries.length > 0, "the operator commands of the plan are in the map");
    for (const entry of operatorEntries) {
      assert.ok(
        typeof entry.reason === "string" && entry.reason.trim().length > 0,
        `/${commandKey(entry)} has no reason`,
      );
    }
  });

  it("no planned entries remain", () => {
    const planned = COMMAND_MAP.filter((entry) => entry.status === "planned");
    assert.deepEqual(planned.map(commandKey), [], "every command now lives in the web or stays in the terminal");
  });
});
