/**
 * S-203 — V3.4 in `uat:auto`: no commands and no terminal.
 *
 * The command map, every area's controls, the generic upload, the text-only
 * exam import, the shipped profile, backup/sync and the instance file are
 * real; Pi and the helper models are scripted. The human day itself is H15.
 */
import assert from "node:assert/strict";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { request as httpRequest, type IncomingHttpHeaders } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { after, before, describe, it } from "node:test";
import { fileURLToPath } from "node:url";
import { listBackups } from "../../src/state/backup.ts";
import { SqliteEvidenceStore } from "../../src/state/evidence-store.ts";
import { SqliteLearnerStore } from "../../src/state/learner-store.ts";
import { activeProfile, ensureProfile, listProfiles, profilePaths } from "../../src/state/profiles.ts";
import { COMMAND_MAP, commandKey } from "../../web/command-map.ts";
import { saveSyncSettings } from "../../web/config.ts";
import {
  instanceAlive,
  type RunningWebServer,
  readWebInstance,
  startWebServer,
  webInstancePath,
} from "../../web/server.ts";
import { pdfBuffer } from "../fixtures/pdf/make-pdf.ts";
import { createDom, type DomShim, installDom, type ShimElement, type ShimResponse } from "../web/dom-shim.ts";

const ROOT = fileURLToPath(new URL("../..", import.meta.url));
const PAGE_HREF = "http://127.0.0.1:9/?t=uat-v34";
const SENTINEL_ANSWER = "GABARITO-SENTINELA-2030";
const FAKE_PI = `#!/usr/bin/env node
process.stdin.resume();
process.stdin.on("data", () => {});
process.stdin.on("end", () => process.exit(0));
`;

// --- shared types -----------------------------------------------------------

interface DataPaths {
  dataDir: string;
  profile: string;
  dir: string;
  learnerDb: string;
  evidenceDb: string;
  sourcesDir: string;
  figuresDir: string;
  notesDir: string;
  backupsDir: string;
  catalogDir: string;
  profileLocked: boolean;
}

interface CommandDefinition {
  description?: string;
  handler(args: string | undefined, ctx: unknown): Promise<void>;
}

type HookHandler = (event: unknown, ctx: unknown) => Promise<unknown> | unknown;

interface FakeRuntime {
  pi: {
    registerCommand(name: string, definition: CommandDefinition): void;
    on(event: string, handler: HookHandler): void;
    sendUserMessage(text: string): void;
  };
  paths: DataPaths;
  store: SqliteLearnerStore;
  evidence: SqliteEvidenceStore;
  session: unknown;
  refreshUi(ctx: unknown): void;
}

interface StoresModule {
  resolveDataPaths(env: Record<string, string | undefined>): DataPaths;
  openStores(paths: DataPaths): { store: SqliteLearnerStore; evidence: SqliteEvidenceStore };
}

interface LaneModule {
  registerDataCommands?(rt: unknown): void;
  registerSourcesCommands?(rt: unknown): void;
  registerAdaptiveCommands?(rt: unknown): void;
}

interface RuntimeHandles {
  dir: string;
  rt: FakeRuntime;
  paths: DataPaths;
  commands: Map<string, CommandDefinition>;
  handlers: Map<string, HookHandler[]>;
  notifications: string[];
  ctx: unknown;
  close(): void;
}

interface JsonResponse {
  status: number;
  headers: IncomingHttpHeaders;
  body: Record<string, unknown>;
  text: string;
}

interface FakeFile {
  name: string;
  arrayBuffer(): Promise<ArrayBuffer>;
}

interface AreaModule {
  renderLibrary?(view: unknown, body: ShimElement, onCommand: (command: string) => void, options?: unknown): void;
  renderAprofundar?(view: unknown, body: ShimElement, onCommand: (command: string) => void, doc?: unknown): void;
  renderConcursosView?(view: unknown, body: ShimElement, actions: ShimElement, doc?: unknown, handlers?: unknown): void;
  renderExamCard?(container: ShimElement, view: unknown, doc?: unknown, handlers?: unknown): void;
  renderDisciplines?(view: unknown, body: ShimElement, onCommand: (command: string) => void, loadMap?: unknown): void;
  renderReviews?(view: unknown, body: ShimElement, onCommand: (command: string) => void): void;
  renderCaderno?(
    view: unknown,
    body: ShimElement,
    onCommand: (command: string) => void,
    doc?: unknown,
    options?: unknown,
  ): void;
  renderInicio?(
    view: unknown,
    body: ShimElement,
    onCommand: (command: string) => void,
    doc?: unknown,
    options?: unknown,
  ): void;
  renderConfigArea?(view: unknown, body: ShimElement, doc?: unknown, handlers?: unknown): void;
  renderBackupsSection?(view: unknown, container: ShimElement, doc?: unknown, handlers?: unknown): unknown;
  renderSyncSection?(view: unknown, container: ShimElement, doc?: unknown, handlers?: unknown): unknown;
  renderPinnedItem?(view: unknown, container: ShimElement, doc?: unknown, onCommand?: unknown): void;
  renderDiagnosticPinned?(
    view: unknown,
    container: ShimElement,
    doc?: unknown,
    onCommand?: unknown,
    handlers?: unknown,
  ): void;
  renderIdiomas?(view: unknown, body: ShimElement, onCommand: (command: string) => void, doc?: unknown): void;
  renderProgress?(view: unknown, body: ShimElement, onCommand: (command: string) => void, deps?: unknown): void;
}

let fakePi = "";
let tempRoot = "";
let dom: DomShim;
let modules: Record<string, AreaModule>;

before(async () => {
  tempRoot = mkdtempSync(join(tmpdir(), "learning-os-s203-"));
  fakePi = join(tempRoot, "fake-pi.mjs");
  writeFileSync(fakePi, FAKE_PI, "utf8");
  chmodSync(fakePi, 0o755);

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
});

after(() => {
  rmSync(tempRoot, { recursive: true, force: true });
});

// --- helpers ----------------------------------------------------------------

function freshData(name: string): { dataDir: string; workspace: string } {
  const dataDir = join(tempRoot, `${name}-data`);
  const workspace = join(tempRoot, `${name}-workspace`);
  mkdirSync(dataDir, { recursive: true });
  mkdirSync(workspace, { recursive: true });
  return { dataDir, workspace };
}

function tick(): Promise<void> {
  return new Promise((resolve) => setImmediate(resolve));
}

async function settle(): Promise<void> {
  for (let step = 0; step < 12; step += 1) await tick();
}

function jsonRequest(
  origin: string,
  path: string,
  options: { method?: string; token?: string; body?: unknown } = {},
): Promise<JsonResponse> {
  return new Promise((resolve, reject) => {
    const headers: Record<string, string> = {};
    if (options.token !== undefined) headers["X-Learning-OS-Token"] = options.token;
    if (options.body !== undefined) headers["Content-Type"] = "application/json";
    const request = httpRequest(new URL(path, origin), { method: options.method ?? "GET", headers }, (response) => {
      const chunks: Buffer[] = [];
      response.on("data", (chunk: Buffer) => chunks.push(chunk));
      response.on("end", () => {
        const text = Buffer.concat(chunks).toString("utf8");
        let body: Record<string, unknown> = {};
        try {
          body = text.length > 0 ? (JSON.parse(text) as Record<string, unknown>) : {};
        } catch {
          body = {};
        }
        resolve({ status: response.statusCode ?? 0, headers: response.headers, body, text });
      });
    });
    request.setTimeout(10_000, () => request.destroy(new Error("request timed out")));
    request.on("error", reject);
    request.end(options.body === undefined ? undefined : JSON.stringify(options.body));
  });
}

async function waitFor(check: () => boolean, message: string, timeoutMs = 10_000): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (check()) return;
    await new Promise((resolve) => setTimeout(resolve, 25));
  }
  assert.fail(message);
}

function makeCtx(notifications: string[]): unknown {
  return {
    hasUI: true,
    cwd: ROOT,
    ui: {
      setStatus: () => {},
      setWidget: () => {},
      notify: (message: string) => {
        notifications.push(message);
      },
      input: async (_title: string, prefill: string) => prefill,
      editor: async (_title: string, prefill: string) => prefill,
      confirm: async () => true,
    },
  };
}

async function openRuntime(dataDir: string): Promise<RuntimeHandles> {
  const stores = (await import(
    new URL("../../extensions/learning-os/stores.ts", import.meta.url).href
  )) as StoresModule;
  const env: Record<string, string | undefined> = { ...process.env, LEARNING_OS_DATA_DIR: dataDir };
  delete env["LEARNING_OS_PROFILE_DIR"];
  const paths = stores.resolveDataPaths(env);
  const handles = stores.openStores(paths);

  const commands = new Map<string, CommandDefinition>();
  const handlers = new Map<string, HookHandler[]>();
  const rt: FakeRuntime = {
    pi: {
      registerCommand(name, definition) {
        commands.set(name, definition);
      },
      on(event, handler) {
        const list = handlers.get(event) ?? [];
        list.push(handler);
        handlers.set(event, list);
      },
      sendUserMessage: () => {},
    },
    paths,
    store: handles.store,
    evidence: handles.evidence,
    session: null,
    refreshUi: () => {},
  };

  const data = (await import(
    new URL("../../extensions/learning-os/commands/data/index.ts", import.meta.url).href
  )) as LaneModule;
  const sources = (await import(
    new URL("../../extensions/learning-os/commands/sources/index.ts", import.meta.url).href
  )) as LaneModule;
  const adaptive = (await import(
    new URL("../../extensions/learning-os/commands/adaptive/index.ts", import.meta.url).href
  )) as LaneModule;
  data.registerDataCommands?.(rt);
  sources.registerSourcesCommands?.(rt);
  adaptive.registerAdaptiveCommands?.(rt);

  const notifications: string[] = [];
  return {
    dir: dataDir,
    rt,
    paths,
    commands,
    handlers,
    notifications,
    ctx: makeCtx(notifications),
    close() {
      rt.store.close();
      rt.evidence.close();
    },
  };
}

function command(commands: Map<string, CommandDefinition>, name: string): CommandDefinition {
  const definition = commands.get(name);
  assert.ok(definition, `/${name} is registered`);
  return definition;
}

function lastNotification(runtime: RuntimeHandles): string {
  return runtime.notifications.at(-1) ?? "";
}

function fakeFile(name: string, bytes: Buffer): FakeFile {
  return {
    name,
    async arrayBuffer(): Promise<ArrayBuffer> {
      return bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) as ArrayBuffer;
    },
  };
}

function allNodes(node: ShimElement): ShimElement[] {
  return [node, ...node.children.flatMap(allNodes)];
}

function withDataCommand(root: ShimElement): ShimElement[] {
  return allNodes(root).filter((node) => node.getAttribute("data-command") !== null);
}

function byText(root: ShimElement, text: string): ShimElement | undefined {
  return allNodes(root).find((node) => node.tag.toLowerCase() === "button" && node.textContent === text);
}

function byClass(root: ShimElement, className: string): ShimElement[] {
  return allNodes(root).filter((node) => node.classList.contains(className));
}

function buttonByTextOrFail(root: ShimElement, text: string): ShimElement {
  const found = byText(root, text);
  assert.ok(found !== undefined, `missing button '${text}'`);
  return found;
}

// --- fixtures for 24.2 ------------------------------------------------------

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
    },
  ],
  gaps: [{ statement: "Lacuna", kind: "missing_source", origin: "catalog" }],
  syntheses: [],
  videoCount: 0,
  actions: [],
};

const APROFUNDAR = {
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
  actions: [],
};

const CONCURSOS = {
  area: "provas.bancos",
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
    },
  ],
  banks: [
    {
      bankId: "bank-1",
      origin: "official",
      board: "INEP",
      year: 2024,
      questionCount: 2,
      attemptCount: 0,
    },
  ],
  concursoProfiles: [{ profileId: "enade-2024", title: "ENADE 2024" }],
  selectedProfileId: "enade-2024",
  learnerProfiles: ["default", "gabriel"],
  activeLearnerProfile: "default",
  shippedProfiles: [{ profileId: "enade-ecomp-2026", title: "ENADE 2026 — Engenharia de Computação" }],
  buildEstimate: {
    callsPerPage: 3,
    tokensPerCall: 1500,
    model: "moonshot/kimi-k3",
    inputPerMTok: 3,
    outputPerMTok: 15,
  },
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
      pendingCandidates: 1,
      description: "",
      sourceLines: [{ title: "Manual", chapters: 1, imported: true }],
      candidateLines: [{ candidateId: "cand-1", title: "Artigo", author: "", locator: "", url: "" }],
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
  routes: [{ phase: "Target", model: "anthropic/claude", thinking: "low" }],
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
  reminders: {
    path: "/dados/learning-os.ics",
    assetUrl: "/api/figure/calendar-asset",
    settings: { icsAuto: false },
    status: "Lembretes\narquivo .ics: /dados/learning-os.ics (existe)\nreescrita automática: desligada",
  },
  actions: [],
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

// --- 24.1 ------------------------------------------------------------------

describe("S-203 — V3.4 in uat:auto", () => {
  it("24.1 the command map is complete and no entry is planned", () => {
    assert.ok(COMMAND_MAP.length > 0, "the map has entries");
    assert.deepEqual(
      COMMAND_MAP.filter((entry) => entry.status === "planned").map(commandKey),
      [],
      "no entry is left as planned",
    );
    for (const entry of COMMAND_MAP) {
      assert.ok(entry.control.trim().length > 0, `/${commandKey(entry)} names its control`);
      if (entry.status === "terminalOnly") {
        assert.ok(
          typeof entry.reason === "string" && entry.reason.trim().length > 0,
          `/${commandKey(entry)} explains why it stays in the terminal`,
        );
      }
    }
  });

  // --- 24.2 ----------------------------------------------------------------

  it("24.2 every area sends the exact command its control names", async () => {
    const sent = new Map<string, string[]>();
    const commandsFor = (area: string): string[] => {
      const list = sent.get(area) ?? [];
      sent.set(area, list);
      return list;
    };
    const page = createDom({
      href: PAGE_HREF,
      hash: "#/estudar",
      fetch: async (input): Promise<ShimResponse> => {
        const url = String(input);
        if (url.startsWith("/api/concurso/profile")) {
          return {
            ok: true,
            status: 200,
            json: async () => ({ path: join(ROOT, "tests", "fixtures", "profiles", "enade-ecomp-2026.json") }),
            text: async () => "",
          };
        }
        if (url.startsWith("/api/upload")) {
          return {
            ok: true,
            status: 200,
            json: async () => ({ path: "/dados/inbox/pagina.pdf" }),
            text: async () => "",
          };
        }
        return { ok: false, status: 404, json: async () => ({}), text: async () => "" };
      },
    });
    installDom(page);
    page.window.confirm = () => true;

    const body = (): ShimElement => page.document.createElement("div");
    const record = (area: string) => (value: string) => commandsFor(area).push(value);
    const areas: { area: string; body: ShimElement }[] = [];

    {
      const node = body();
      const recordCommand = record("biblioteca");
      modules.biblioteca?.renderLibrary?.(BIBLIOTECA, node, recordCommand, { onScan: () => recordCommand("/scan") });
      areas.push({ area: "biblioteca", body: node });
    }
    {
      const node = body();
      modules.aprofundar?.renderAprofundar?.(APROFUNDAR, node, record("aprofundar"), page.document);
      areas.push({ area: "aprofundar", body: node });
    }
    {
      const recordCommand = record("concursos");
      for (const view of [CONCURSOS, CONCURSOS_ESTUDAR]) {
        const node = body();
        const actions = body();
        modules.concursos?.renderConcursosView?.(view, node, actions, page.document, {
          onCommand: recordCommand,
          open: () => {},
        });
        areas.push({ area: "concursos", body: node });
      }
      const examBody = body();
      modules.concursos?.renderExamCard?.(
        examBody,
        {
          mode: "simulation",
          examId: "exam-1",
          index: 1,
          total: 1,
          kind: "multiple_choice",
          statement: "Questão",
          options: ["A", "B"],
          startedAt: "2026-12-10T10:00:00.000Z",
          deadlineAt: "2026-12-10T12:00:00.000Z",
        },
        page.document,
        { onInput: recordCommand },
      );
      areas.push({ area: "concursos", body: examBody });
    }
    {
      const node = body();
      modules.percursos?.renderDisciplines?.(PERCURSOS, node, record("percursos"), () => {});
      areas.push({ area: "percursos", body: node });
    }
    {
      const node = body();
      modules.revisoes?.renderReviews?.(REVISOES, node, record("revisoes"));
      areas.push({ area: "revisoes", body: node });
    }
    {
      const node = body();
      modules.caderno?.renderCaderno?.(CADERNO, node, record("caderno"), page.document, {
        onScan: () => record("caderno")("/scan"),
      });
      const composer = byClass(node, "caderno-new-text")[0];
      if (composer !== undefined) composer.value = "minha nota";
      areas.push({ area: "caderno", body: node });
    }
    {
      const node = body();
      modules.inicio?.renderInicio?.(INICIO, node, record("inicio"), page.document, {});
      areas.push({ area: "inicio", body: node });
    }
    {
      const node = body();
      modules.config?.renderConfigArea?.(CONFIG, node, page.document, { onCommand: record("config") });
      for (const minutes of byClass(node, "routine-minutes")) minutes.value = "60";
      const exception = byClass(node, "exception-date")[0];
      if (exception !== undefined) exception.value = "2026-12-20";
      areas.push({ area: "config", body: node });
    }
    {
      const node = body();
      const recordCommand = record("estudar");
      modules.estudar?.renderPinnedItem?.(
        { phase: "ClosedAttempt", item: { prompt: "Pergunta", options: ["A"] } },
        node,
        page.document,
        recordCommand,
      );
      for (const step of ["diagnose", "remediate"]) {
        const diagnosticBody = body();
        modules.estudar?.renderDiagnosticPinned?.(
          { mode: "diagnostic", step, examId: "exam-1", index: 1, total: 1, diagnosis: "sem_execucao" },
          diagnosticBody,
          page.document,
          recordCommand,
          {},
        );
        areas.push({ area: "estudar", body: diagnosticBody });
      }
    }
    {
      const node = body();
      modules.idiomas?.renderIdiomas?.(IDIOMAS, node, record("idiomas"), page.document);
      areas.push({ area: "idiomas", body: node });
    }
    {
      const node = body();
      modules.progresso?.renderProgress?.(PROGRESSO, node, record("progresso"));
      areas.push({ area: "progresso", body: node });
    }

    let clicked = 0;
    for (const { area, body: areaBody } of areas) {
      const controls = withDataCommand(areaBody);
      assert.ok(controls.length > 0, `${area} renders at least one data-command control`);
      // The native file pickers cannot be clicked in the shim; make the button
      // behave as if a file had been chosen so the import path is exercised.
      for (const input of allNodes(areaBody).filter(
        (node) => node.tag.toLowerCase() === "input" && node.type === "file",
      )) {
        (input as unknown as { click(): void }).click = () => {
          (input as unknown as { files: FakeFile[] }).files = [fakeFile("pagina.pdf", pdfBuffer([["Texto"]]))];
          input.dispatchEvent({ type: "change" });
        };
      }
      for (const control of controls) {
        const key = control.getAttribute("data-command") ?? "";
        const before = commandsFor(area).length;
        clicked += 1;
        if (control.tag.toLowerCase() === "input" || control.tag.toLowerCase() === "select") {
          if (control.tag.toLowerCase() === "select") {
            const option = allNodes(control).find((node) => node.tag.toLowerCase() === "option" && node.value !== "");
            if (option !== undefined) control.value = option.value;
          } else if (control.type === "checkbox" || control.type === "radio") {
            control.checked = true;
          } else if (key === "routine set") {
            control.value = control.classList.contains("routine-minutes") ? "60" : "19:00";
          }
          control.dispatchEvent({ type: "change" });
        } else {
          control.dispatchEvent({ type: "click" });
          if (key === "note edit" && control.textContent.trim() === "Editar") {
            const save = byText(areaBody, "Salvar");
            if (save !== undefined) save.dispatchEvent({ type: "click" });
          }
        }
        await settle();
        for (const value of commandsFor(area).slice(before)) {
          assert.ok(
            value === `/${key}` || value.startsWith(`/${key} `),
            `${area}: '${key}' sent '${value}', outside its command line`,
          );
        }
      }
    }
    assert.ok(clicked > 60, "every area control was clicked");

    const list = (area: string): string[] => sent.get(area) ?? [];
    for (const expected of [
      "/library reextract manual",
      "/library items manual --chapter 1",
      "/figure approve fig-1",
      "/library chapters manual --auto",
    ]) {
      assert.ok(list("biblioteca").includes(expected), `biblioteca sends '${expected}'`);
    }
    for (const expected of ["/explore stop", "/investigate status", "/sources candidates bragg-2theta"]) {
      assert.ok(list("aprofundar").includes(expected), `aprofundar sends '${expected}'`);
    }
    assert.ok(list("concursos").includes("/bank"), "concursos sends /bank");
    assert.ok(
      list("concursos").some((value) => value.startsWith("/concurso study enade-2024")),
      "concursos sends /concurso study",
    );
    assert.ok(list("percursos").includes("/next --course cristalografia"), "percursos sends /next");
    for (const expected of ["/remind ics", "/remind status"]) {
      assert.ok(list("revisoes").includes(expected), `revisoes sends '${expected}'`);
    }
    assert.ok(list("caderno").includes("/scan"), "caderno sends /scan");
    assert.ok(list("inicio").includes("/hoje 30min"), "inicio sends /hoje");
    for (const expected of ["/backup", "/backup list", "/sync export"]) {
      assert.ok(list("config").includes(expected), `config sends '${expected}'`);
    }
    assert.ok(list("estudar").includes("/exam confirm"), "estudar sends /exam confirm");
    assert.ok(list("idiomas").includes("/listening"), "idiomas sends /listening");
    for (const expected of ["/progress", "/usage", "/coverage", "/portfolio"]) {
      assert.ok(list("progresso").includes(expected), `progresso sends '${expected}'`);
    }
  });

  // --- 24.3 ----------------------------------------------------------------

  it("24.3 a dropped PDF becomes a source and a wrong kind is refused", async () => {
    const { dataDir, workspace } = freshData("upload");
    const running = await startWebServer({ port: 0, workspace, dataDir, piBin: fakePi });
    const runtime = await openRuntime(dataDir);
    try {
      const origin = `http://127.0.0.1:${running.port}`;
      const pdf = pdfBuffer([["Rede cúbica de corpo centrado."], ["Lei de Bragg."]]);
      const uploaded = await jsonRequest(origin, "/api/upload", {
        method: "POST",
        token: running.token,
        body: { name: "Meu Livro.pdf", kind: "pdf", base64: pdf.toString("base64") },
      });
      assert.equal(uploaded.status, 200);
      const path = String(uploaded.body["path"] ?? "");
      assert.ok(path.startsWith(join(dataDir, "inbox")), "the PDF is in the data inbox");
      assert.ok(existsSync(path), "the uploaded bytes reached the inbox");

      const refused = await jsonRequest(origin, "/api/upload", {
        method: "POST",
        token: running.token,
        body: { name: "programa.exe", kind: "exe", base64: Buffer.from("MZ").toString("base64") },
      });
      assert.equal(refused.status, 415, "a wrong kind is refused");
      assert.equal(refused.body["error"], "tipo de arquivo não aceito");

      await command(runtime.commands, "library").handler(`import "${path}" --title "Meu Livro"`, runtime.ctx);
      assert.match(lastNotification(runtime), /importada/u, "the PDF was imported as a source");

      const view = await jsonRequest(origin, "/api/view/library", { token: running.token });
      assert.equal(view.status, 200);
      assert.match(view.text, /Meu Livro/u, "the source appears in the Biblioteca view");
    } finally {
      runtime.close();
      await running.close();
    }
  });

  // --- 24.4 ----------------------------------------------------------------

  it("24.4 an exam imported with só texto starts a diagnostic training", async () => {
    const { dataDir } = freshData("exam");
    const runtime = await openRuntime(dataDir);
    try {
      const bank = {
        bankId: "enade-2030",
        origin: "official",
        board: "INEP",
        year: 2030,
        questions: [
          {
            questionId: "q-2030-a",
            statement: "Qual é a lei de Bragg?",
            kind: "multiple_choice",
            options: ["nλ = 2d sen θ", "E = mc²", "F = ma", "PV = nRT", "v = λf"],
            key: "A",
            skills: ["bragg-law"],
          },
          {
            questionId: "q-2030-b",
            statement: "O que é um plano cristalino?",
            kind: "short_answer",
            key: SENTINEL_ANSWER,
            skills: ["plane"],
          },
        ],
      };
      const page = createDom({
        href: PAGE_HREF,
        hash: "#/concursos/provas",
        fetch: async (input): Promise<ShimResponse> => {
          if (String(input).startsWith("/api/upload")) {
            return {
              ok: true,
              status: 200,
              json: async () => ({ path: join(dataDir, "inbox", "enade-2030-prova.pdf") }),
              text: async () => "",
            };
          }
          return { ok: false, status: 404, json: async () => ({}), text: async () => "" };
        },
      });
      installDom(page);
      page.window.confirm = () => true;

      const body = page.document.createElement("div");
      const actions = page.document.createElement("div");
      const sent: string[] = [];
      modules.concursos?.renderConcursosView?.(
        { ...CONCURSOS, area: "provas.bancos", banks: [] },
        body,
        actions,
        page.document,
        { onCommand: (value: string) => sent.push(value), open: () => {} },
      );
      const drop = byClass(body, "provas-drop")[0];
      assert.ok(drop !== undefined, "Provas renders the drop zone");
      drop.dispatchEvent({
        type: "drop",
        preventDefault: () => undefined,
        dataTransfer: { files: [fakeFile("enade-2030-prova.pdf", Buffer.from(JSON.stringify(bank), "utf8"))] },
      } as never);
      await settle();
      buttonByTextOrFail(body, "Só texto (sem custo)").dispatchEvent({ type: "click" });
      await settle();

      const importCommand = sent.find((value) => value.startsWith("/bank import "));
      assert.ok(importCommand, "Só texto sends /bank import with the uploaded path");
      assert.equal(
        importCommand,
        '/bank import "' + join(dataDir, "inbox", "enade-2030-prova.pdf") + '"',
        "the exact command line names the inbox path",
      );

      // The inbox path is a bank file, because the upload route only carries
      // bytes; the command reads it as text, exactly like a real PDF's text.
      mkdirSync(join(dataDir, "inbox"), { recursive: true });
      writeFileSync(join(dataDir, "inbox", "enade-2030-prova.pdf"), JSON.stringify(bank), "utf8");
      await command(runtime.commands, "bank").handler(importCommand.slice("/bank ".length), runtime.ctx);
      assert.match(lastNotification(runtime), /banco 'enade-2030' importado/u, "the bank appears");

      await command(runtime.commands, "exam").handler("enade-2030 --n 2 --diagnostic", runtime.ctx);
      const session = runtime.rt.session as { harness: { snapshot(): { mode: string } } } | null;
      assert.ok(session, "the diagnostic training started");
      assert.equal(session.harness.snapshot().mode, "diagnostic_training");
      assert.match(runtime.notifications.join("\n"), /treino diagnóstico/u);
    } finally {
      runtime.close();
    }
  });

  // --- 24.5 ----------------------------------------------------------------

  it("24.5 a shipped profile is added by name and switched to", async () => {
    const { dataDir } = freshData("profile");
    const runtime = await openRuntime(dataDir);
    try {
      const shipped = join(ROOT, "tests", "fixtures", "profiles", "enade-ecomp-2026.json");
      const page = createDom({
        href: PAGE_HREF,
        hash: "#/concursos/provas",
        fetch: async (): Promise<ShimResponse> => ({
          ok: true,
          status: 200,
          json: async () => ({ path: shipped }),
          text: async () => "",
        }),
      });
      installDom(page);

      const body = page.document.createElement("div");
      const actions = page.document.createElement("div");
      const sent: string[] = [];
      modules.concursos?.renderConcursosView?.(
        {
          ...CONCURSOS,
          learnerProfiles: listProfiles(dataDir),
          activeLearnerProfile: activeProfile(dataDir),
          shippedProfiles: [{ profileId: "enade-ecomp-2026", title: "ENADE 2026 — Engenharia de Computação" }],
        },
        body,
        actions,
        page.document,
        { onCommand: (value: string) => sent.push(value), open: () => {} },
      );

      buttonByTextOrFail(body, "ENADE 2026 — Engenharia de Computação").dispatchEvent({ type: "click" });
      await settle();
      assert.deepEqual(
        sent,
        [`/concurso add "${shipped}"`],
        "the shipped profile is sent by name, not by path typed by the learner",
      );

      await command(runtime.commands, "concurso").handler(`add "${shipped}"`, runtime.ctx);
      assert.ok(runtime.rt.evidence.getProfile("enade-ecomp-2026"), "the shipped profile reached the catalog");

      const select = byClass(body, "provas-profile-select")[0];
      assert.ok(select !== undefined, "the Provas top has a learner profile selector");
      select.value = "gabriel";
      select.dispatchEvent({ type: "change" });
      await settle();
      assert.ok(sent.includes("/profile gabriel"), "the selector sends /profile with the chosen name");

      await command(runtime.commands, "profile").handler("gabriel", runtime.ctx);
      assert.equal(activeProfile(dataDir), "gabriel", "the active profile switched without a restart");
      assert.equal(runtime.rt.paths.profile, "gabriel");
    } finally {
      runtime.close();
    }
  });

  // --- 24.6 ----------------------------------------------------------------

  it("24.6 backup is created and verified and the sync export runs", async () => {
    const { dataDir } = freshData("backup");
    const folder = join(tempRoot, "sync-folder");
    mkdirSync(folder, { recursive: true });
    const runtime = await openRuntime(dataDir);
    const previousSync = process.env["LEARNING_OS_SYNC_DIR"];
    process.env["LEARNING_OS_SYNC_DIR"] = folder;
    try {
      const backupsBody = dom.document.createElement("div");
      const sent: string[] = [];
      const initial = {
        area: "config.backups",
        folder: dataDir,
        last: null,
        records: [],
        actions: [
          { label: "Fazer backup agora", command: "/backup" },
          { label: "Listar backups", command: "/backup list" },
        ],
      };
      modules.config?.renderBackupsSection?.(initial, backupsBody, dom.document, {
        onCommand: (value: string) => sent.push(value),
      });
      buttonByTextOrFail(backupsBody, "Fazer backup agora").dispatchEvent({ type: "click" });
      await settle();
      assert.ok(sent.includes("/backup"), "the Configurações control sends /backup");

      await command(runtime.commands, "backup").handler("", runtime.ctx);
      const records = listBackups(runtime.paths.backupsDir);
      assert.ok(records.length > 0, "the backup exists on disk");

      const verifyBody = dom.document.createElement("div");
      modules.config?.renderBackupsSection?.(
        {
          area: "config.backups",
          folder: dataDir,
          last: records[0] ?? null,
          records,
          actions: [],
        },
        verifyBody,
        dom.document,
        { onCommand: (value: string) => sent.push(value) },
      );
      buttonByTextOrFail(verifyBody, "Verificar").dispatchEvent({ type: "click" });
      await settle();
      const verifyCommand = sent.find((value) => value.startsWith("/backup verify "));
      assert.ok(verifyCommand, "the verify control sends /backup verify <id>");

      await command(runtime.commands, "backup").handler(verifyCommand.slice("/backup ".length), runtime.ctx);
      assert.match(lastNotification(runtime), /verificado/u, "the backup verifies");

      const syncBody = dom.document.createElement("div");
      modules.config?.renderSyncSection?.(
        {
          area: "config.sync",
          deviceName: "este computador",
          folder,
          autoExport: false,
          lastSync: null,
          status: "no_bundle",
          statusText: "nenhum pacote",
          conflict: null,
          error: null,
          actions: [{ label: "Exportar agora", command: `/sync export "${folder}"` }],
        },
        syncBody,
        dom.document,
        { onCommand: (value: string) => sent.push(value) },
      );
      buttonByTextOrFail(syncBody, "Exportar agora").dispatchEvent({ type: "click" });
      await settle();
      const exportCommand = sent.find((value) => value.startsWith("/sync export"));
      assert.ok(exportCommand, "the Exportar agora control sends /sync export");

      await command(runtime.commands, "sync").handler(exportCommand.slice("/sync ".length), runtime.ctx);
      assert.ok(existsSync(join(folder, "learning-os-sync", "default", "manifest.json")), "the sync bundle is on disk");
      assert.match(lastNotification(runtime), /Pacote exportado/u);
    } finally {
      if (previousSync === undefined) delete process.env["LEARNING_OS_SYNC_DIR"];
      else process.env["LEARNING_OS_SYNC_DIR"] = previousSync;
      runtime.close();
    }
  });

  // --- 24.7 ----------------------------------------------------------------

  it("24.7 a second open reuses the live instance and shutdown exports and removes it", async () => {
    const { dataDir, workspace } = freshData("instance");
    const folder = join(tempRoot, "shutdown-sync");
    mkdirSync(folder, { recursive: true });
    const paths = profilePaths(dataDir, "default");
    ensureProfile(paths);
    new SqliteLearnerStore(paths.learnerDb).close();
    new SqliteEvidenceStore(paths.evidenceDb).close();
    const db = new DatabaseSync(paths.learnerDb);
    try {
      saveSyncSettings(db, { folder, autoExport: true });
    } finally {
      db.close();
    }

    const running: RunningWebServer = await startWebServer({
      port: 0,
      workspace,
      dataDir,
      profileDir: paths.dir,
      piBin: fakePi,
    });
    try {
      const instance = readWebInstance(dataDir);
      assert.ok(instance, "the running server publishes its instance");
      assert.equal(instance.port, running.port);
      assert.equal(instance.token, running.token);
      assert.ok(instanceAlive(instance), "the recorded pid is alive");

      // The launcher's second click checks the live instance before it starts
      // anything: this is the `--open` reuse the tray relies on.
      const launcher = readFileSync(join(ROOT, "launcher", "learning-os.ps1"), "utf8");
      const reuse = launcher.indexOf("if (Test-Live $current)");
      const start = launcher.indexOf("web/server.ts", reuse);
      assert.ok(reuse >= 0 && start > reuse, "the launcher tests the live instance before starting a server");
      const reuseBlock = launcher.slice(reuse, start);
      assert.match(reuseBlock, /Start-Browser \$current/u, "a second open goes to the live instance");
      assert.match(reuseBlock, /exit 0/u, "and exits without starting another server");

      const refused = await jsonRequest(`http://127.0.0.1:${running.port}`, "/api/shutdown", { method: "POST" });
      assert.equal(refused.status, 401, "shutdown without the token is refused");
      assert.ok(existsSync(webInstancePath(dataDir)), "a refused shutdown keeps the instance");

      const accepted = await jsonRequest(`http://127.0.0.1:${running.port}`, "/api/shutdown", {
        method: "POST",
        token: running.token,
      });
      assert.equal(accepted.status, 200);
      assert.equal(accepted.body["exported"], true, "export-on-exit ran before the server stopped");
      assert.ok(
        existsSync(join(folder, "learning-os-sync", "default", "manifest.json")),
        "the bundle is on disk before the reply",
      );
      await waitFor(
        () => !existsSync(webInstancePath(dataDir)),
        "the instance file is removed once the server shuts down",
      );
    } finally {
      await running.close();
    }
  });
});
