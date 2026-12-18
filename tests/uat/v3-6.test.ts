/**
 * S-235 — V3.6 in `uat:auto`: section 26 and H17.
 *
 * The area modules, the SQLite stores, the harness and the web server are
 * real; the model is scripted (or a fake Pi child) and every data dir is a
 * fresh temporary profile. The scenarios re-assert the V3.6 journey under the
 * exact names of this spec.
 */
import assert from "node:assert/strict";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { describe, it } from "node:test";

import { Harness } from "../../src/core/controller.ts";
import type { Attempt, ExerciseState, SlotKind, Target } from "../../src/core/types.ts";
import { type CatalogSet, loadCatalogSet } from "../../src/packs/catalog.ts";
import { crystallographyPack, expectedValues, readParameters } from "../../src/packs/crystallography/index.ts";
import { type ReadingItemInput, SqliteEvidenceStore } from "../../src/state/evidence-store.ts";
import { SqliteLearnerStore } from "../../src/state/learner-store.ts";
import { ensureProfile, type ProfilePaths, profilePaths } from "../../src/state/profiles.ts";
import { mergeCatalog } from "../../web/config.ts";
import { type RunningWebServer, startWebServer } from "../../web/server.ts";
import {
  type AprofundarView,
  type EstudarCapitulosView,
  type InicioView,
  loadView,
  type MaterialsView,
  type ProgressView,
  type ReviewsView,
} from "../../web/views.ts";
import { createDom, type DomShim, installDom, type ShimElement } from "../web/dom-shim.ts";
import { assertDesignRules } from "../web/helpers/design-rules.ts";

const PAGE_HREF = "http://127.0.0.1:9/?t=s235-v36";
/** The test installs the DOM shim's fetch later; keep Node's own for the real server. */
const nodeFetch = globalThis.fetch;
const NOW = new Date("2026-12-18T12:00:00.000Z");
const SOURCE = "livro-a";
const TITLE = "Biologia Geral";
const CHAPTER_TITLE = "Células";
const REAL_ID = "livro-a-cap1-aplicar";
const REAL_STATEMENT = "Aplicar os conceitos do capítulo 1: Células";
const REAL_PROMPT = "Qual é o pigmento que capta a luz?";
const ITEM_ID = "livro-a-cap1-aplicar-1";
const DEMO_ID = "adicao-tres-grupos";
const DEMO_DEEPEN_ID = "ponder-bragg-2theta";
const PROFILE_ID = "enade-ecomp-2026";
const PROFILE_TITLE = "ENADE 2026 — Engenharia de Computação";
const BANK_ID = "enade-2023";

interface AreaDom {
  dom: DomShim;
  document: DomShim["document"];
}

function setup(hash = "#/inicio"): AreaDom {
  const dom = createDom({ href: PAGE_HREF, hash });
  installDom(dom);
  return { dom, document: dom.document };
}

async function loadArea<T>(file: string): Promise<T> {
  const url = new URL(`../../web/public/areas/${file}`, import.meta.url).href;
  return (await import(url)) as T;
}

function allNodes(root: ShimElement): ShimElement[] {
  return [root, ...root.children.flatMap((child) => allNodes(child))];
}

function byClass(root: ShimElement, className: string): ShimElement[] {
  return allNodes(root).filter((node) => node.classList.contains(className));
}

function textOf(root: ShimElement): string {
  return root.textContent;
}

interface InicioModule {
  renderInicio(view: unknown, body: ShimElement, onCommand: (command: string) => void, doc?: unknown): void;
}

interface EstudarModule {
  renderCapitulos(view: unknown, container: ShimElement, doc: unknown, onCommand: (command: string) => void): void;
  renderContinue(
    view: unknown,
    container: ShimElement,
    doc: unknown,
    handlers?: { open?: (source: unknown) => void; concursos?: () => void },
  ): void;
}

interface BibliotecaModule {
  renderLibrary(view: unknown, body: ShimElement, onCommand: (command: string) => void, options?: unknown): void;
}

interface AprofundarModule {
  renderAprofundar(view: unknown, body: ShimElement, onCommand: (command: string) => void, doc?: unknown): void;
}

interface ConcursosModule {
  CONCURSO_TABS: { id: string; label: string; view: string }[];
  renderConcursosView(
    view: unknown,
    body: ShimElement,
    actions: ShimElement,
    doc: unknown,
    handlers?: { open?: (...args: unknown[]) => void; onCommand?: (command: string) => void },
  ): void;
}

interface IdiomasModule {
  renderIdiomas(view: unknown, body: ShimElement, onCommand: (command: string) => void, doc?: unknown): void;
}

interface CadernoModule {
  renderCaderno(
    view: unknown,
    body: ShimElement,
    onCommand: (command: string) => void,
    doc?: unknown,
    options?: unknown,
  ): void;
}

interface PercursosModule {
  EXAMPLES_KEY: string;
  renderDisciplines(view: unknown, body: ShimElement, onCommand: (command: string) => void, loadMap?: unknown): void;
}

interface RevisoesModule {
  renderReviews(view: unknown, body: ShimElement, onCommand: (command: string) => void): void;
}

interface ProgressoModule {
  renderProgress(view: unknown, body: ShimElement, onCommand?: (command: string) => void, deps?: unknown): void;
}

interface ConfigModule {
  renderConfigArea(config: unknown, body: ShimElement, doc: unknown, handlers?: unknown): unknown;
}

// --- Shared profile fixture ------------------------------------------------

function readingTarget(): Target {
  return {
    targetId: REAL_ID,
    statement: REAL_STATEMENT,
    domainId: "reading.generic",
    domainVersion: "1.0.0",
    retention: "fluente",
    requiredSlots: ["closed_production", "new_item_execution", "later_retrieval"],
    hiddenCues: [],
    publicParameters: {
      sourceId: SOURCE,
      chapterOrd: 1,
      category: "aplicar",
      itemId: ITEM_ID,
    },
    discipline: TITLE,
    sourceIds: [SOURCE],
    skills: ["fotossintese"],
  };
}

function attemptOf(attemptId: string, target: Target, sessionId: string, at: string): Attempt {
  return {
    attemptId,
    targetId: target.targetId,
    sessionId,
    phase: "ClosedAttempt",
    itemId: typeof target.publicParameters["itemId"] === "string" ? target.publicParameters["itemId"] : target.targetId,
    production: "resposta do aluno",
    values: {},
    sourceVisibility: "hidden",
    hintLevel: "none",
    createdAt: at,
  };
}

function exerciseOf(
  sessionId: string,
  target: Target,
  options: {
    attempts?: Attempt[];
    slots?: SlotKind[];
    schedule?: ExerciseState["schedule"];
  } = {},
): ExerciseState {
  const filledAt = "2026-12-17T09:00:00.000Z";
  return {
    sessionId,
    target,
    phase: "ClosedAttempt",
    sourceVisibility: "hidden",
    hintLevel: "none",
    currentItem: { itemId: target.targetId, publicParameters: target.publicParameters, kind: "original" },
    attempts: options.attempts ?? [],
    slots: (options.slots ?? []).map((slot) => ({
      targetId: target.targetId,
      slot,
      attemptId: `${sessionId}-${slot}`,
      filledAt,
    })),
    violations: [],
    lastDiagnosis: null,
    schedule: options.schedule ?? null,
    itemTainted: false,
    retrievalSessionId: null,
    rejectionStreak: 0,
    mode: "study",
    deadlineAt: null,
    submittedAt: null,
  };
}

function readingItem(itemId: string, chapterOrd: number, prompt: string): ReadingItemInput {
  return {
    itemId,
    sourceId: SOURCE,
    chapterOrd,
    kind: "short",
    category: "aplicar",
    prompt,
    key: { kind: "short", answer: "clorofila" },
    citations: [{ blockId: "b-1", quote: "texto da fonte" }],
    origin: "manual",
  };
}

interface ProfileFixture {
  dir: string;
  paths: ProfilePaths;
  catalog: CatalogSet;
  target: Target;
  demo: Target;
  cleanup(): void;
}

function makeProfileFixture(): ProfileFixture {
  const dir = mkdtempSync(join(tmpdir(), "learning-os-s235-"));
  const paths = profilePaths(dir, "default");
  ensureProfile(paths);
  const catalog = loadCatalogSet();
  const target = readingTarget();
  catalog.targets.push(target);
  const demo = catalog.targets.find((candidate) => candidate.targetId === DEMO_ID);
  const demoDeepen = catalog.targets.find((candidate) => candidate.targetId === DEMO_DEEPEN_ID);
  assert.ok(demo, "the catalog carries the arithmetic demo target");
  assert.ok(demoDeepen, "the catalog carries the crystallography demo target");

  const evidence = new SqliteEvidenceStore(paths.evidenceDb);
  try {
    evidence.addSource({
      sourceId: SOURCE,
      hash: "sha256:livro-a",
      role: "primary",
      authority: 1,
      lineage: "independent",
      title: TITLE,
      origin: "/entrada/biologia-geral.pdf",
      pages: 40,
    });
    evidence.setChapters(SOURCE, [{ ord: 1, title: CHAPTER_TITLE, startPage: 1, endPage: 20, origin: "manual" }]);
    evidence.addReadingItems([readingItem(ITEM_ID, 1, REAL_PROMPT)]);
    evidence.addProfile({
      profileId: PROFILE_ID,
      title: PROFILE_TITLE,
      board: "INEP/ENADE",
      year: 2026,
      durationMinutes: 240,
      optionsPerQuestion: 5,
      sections: [{ id: "fg", label: "Formação Geral", kind: "multiple_choice", count: 15, skills: ["fotossintese"] }],
      knowledge: [{ skill: "fotossintese", label: "Fotossíntese" }],
    });
    evidence.addSource({
      sourceId: `bank:${BANK_ID}`,
      hash: "sha256:banco-v36",
      role: "exercise",
      authority: 1,
      lineage: "independent",
      title: "Banco ENADE 2023",
    });
    evidence.addBank({
      bankId: BANK_ID,
      origin: "official",
      board: "INEP/ENADE",
      year: 2023,
      questions: [
        {
          questionId: "q-1",
          statement: "Qual organela realiza a fotossíntese?",
          kind: "multiple_choice",
          options: ["cloroplasto", "mitocôndria", "ribossomo", "núcleo", "lisossomo"],
          key: "A",
          skills: ["fotossintese"],
        },
      ],
    });
    evidence.linkBank(PROFILE_ID, BANK_ID);
    evidence.proposeExamRules([
      {
        profileId: PROFILE_ID,
        key: "optionsPerQuestion",
        value: 5,
        origin: { kind: "past_exam", ref: "2014–2023" },
      },
    ]);
  } finally {
    evidence.close();
  }

  const learner = new SqliteLearnerStore(paths.learnerDb);
  try {
    learner.save(
      exerciseOf("s-real", target, {
        attempts: [attemptOf("tentativa-real", target, "s-real", "2026-12-18T09:00:00.000Z")],
        slots: ["closed_production"],
        schedule: {
          targetId: REAL_ID,
          question: REAL_PROMPT,
          dueAt: "2026-12-18T09:00:00.000Z",
          retrievals: 0,
          archived: false,
        },
      }),
    );
    learner.save(
      exerciseOf("s-demo-deepen", demoDeepen, {
        slots: ["closed_production", "new_item_execution"],
      }),
    );
    learner.save(
      exerciseOf("s-demo-inicio", demo, {
        attempts: [attemptOf("tentativa-demo", demo, "s-demo-inicio", "2026-12-18T10:00:00.000Z")],
      }),
    );
    learner.recordExamResult({
      examId: "exam-2023",
      bankId: BANK_ID,
      profileId: PROFILE_ID,
      startedAt: "2026-12-10T10:00:00.000Z",
      submittedAt: "2026-12-10T11:00:00.000Z",
      minutes: 60,
      n: 1,
      skillsFilter: null,
      correct: 1,
      total: 1,
      pending: 0,
      items: [
        {
          questionId: "q-1",
          kind: "multiple_choice",
          skills: ["fotossintese"],
          answer: "A",
          outcome: "correct",
          rubricScore: null,
          rubricMax: null,
          seconds: 40,
          section: "fg",
        },
      ],
      reportText: "RELATÓRIO · 1/1",
    });
  } finally {
    learner.close();
  }

  return {
    dir,
    paths,
    catalog,
    target,
    demo,
    cleanup(): void {
      rmSync(dir, { recursive: true, force: true });
    },
  };
}

function viewOf<T>(fixture: ProfileFixture, area: string, options: Record<string, unknown> = {}): T {
  return loadView(fixture.paths, area as never, {
    catalog: fixture.catalog,
    now: NOW,
    timeZone: "UTC",
    ...options,
  }) as T;
}

/** A clean Progresso fixture: no raw ids, no empty note without an action, comma money. */
function progressFixture(): ProgressView {
  return {
    area: "progress",
    estudo: [],
    concursos: [],
    provas: { examCount: 0, skills: [], banks: [], text: "" },
    recurrences: [],
    gaps: [],
    patterns: [
      {
        skill: "fotossintese",
        skillLabel: "Fotossíntese",
        hypothesis: "parece que o conceito se repete entre materiais",
        attempts: 2,
        sessions: 2,
        lastAt: "2026-12-18T10:00:00.000Z",
        materials: [{ sourceId: SOURCE, title: TITLE, href: `#/biblioteca/${SOURCE}` }],
      },
    ],
    portfolio: {
      counts: [{ label: "diagnósticos registrados: sem_modelo", value: 0 }],
      closed: [],
    },
    coverage: {
      courses: [],
      lines: [
        {
          courseId: null,
          label: "todo o catálogo",
          report: {
            targetsWithoutSources: ["Todos os alvos têm fonte"],
            missingSources: [{ targetId: "Alvo coberto", sourceId: "Fonte importada" }],
            uncoveredSkills: ["Habilidades cobertas"],
            unusedSources: ["Fontes usadas"],
          },
        },
      ],
    },
    usage: {
      timeZone: "UTC",
      session: { costUsd: 1.25, requests: 2 },
      day: { costUsd: 1.25, requests: 2 },
      month: { costUsd: 1.25, requests: 2 },
    },
    rubrics: [],
    mapCourses: [],
    concepts: [],
    relations: [],
    actions: [],
  } as unknown as ProgressView;
}

// --- Configurações fixture -------------------------------------------------

function provider(id: string, label: string, keyConfigured = false) {
  return {
    id,
    label,
    keyConfigured,
    keyHint: keyConfigured ? "…4417" : null,
    env: `${id.toUpperCase().replaceAll("-", "_")}_API_KEY`,
  };
}

function configFixture(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    providers: [
      provider("moonshot", "Moonshot AI", true),
      provider("opencode-go", "OpenCode Go"),
      provider("openai", "OpenAI"),
    ],
    models: [
      {
        provider: "moonshot",
        id: "kimi-k3",
        label: "Kimi K3",
        reasoning: true,
        input: ["text", "image"],
        cost: { input: 3, output: 15 },
      },
    ],
    current: { provider: "moonshot", id: "kimi-k3" },
    default: { provider: "moonshot", id: "kimi-k3" },
    features: [{ key: "feature.videoOnDemand", label: "Vídeo sob demanda", enabled: false }],
    routine: {
      area: "config.rotina",
      timeZone: "UTC",
      weeklyMinutes: 60,
      days: [
        {
          weekday: 1,
          key: "seg",
          label: "segunda",
          minutes: 60,
          slots: [{ start: "19:00", end: "20:00" }],
          start: "19:00",
          end: "20:00",
          text: "19:00–20:00",
        },
        { weekday: 2, key: "ter", label: "terça", minutes: 0, slots: [], start: null, end: null, text: "—" },
      ],
      exceptions: [],
      actions: [],
    },
    reminders: {
      path: "learning-os.ics",
      settings: { icsAuto: false },
      status: "reescrita automática: desligada",
      actions: [],
    },
    backups: {
      area: "config.backups",
      folder: "/home/learner/LearningOS",
      last: null,
      records: [
        {
          backupId: "manual",
          kind: "learner",
          file: "/home/learner/LearningOS/backups/manual.sqlite",
          sha256: "0".repeat(64),
          bytes: 4096,
          createdAt: "2026-12-10T12:00:00.000Z",
          reason: "manual",
        },
      ],
      actions: [],
    },
    sync: {
      area: "config.sync",
      deviceName: "PC do Learner",
      folder: "",
      autoExport: false,
      lastSync: null,
      status: "no_folder",
      statusText: "pasta de sync não configurada",
      conflict: null,
      error: null,
      actions: [],
    },
    budget: {
      area: "config.orcamento",
      limits: { sessionUsd: 0.5, monthUsd: 10 },
      defaults: { sessionUsd: 0.5, monthUsd: 10 },
      usage: { sessionUsd: 0.25, dayUsd: 1.1, monthUsd: 4.3 },
      actions: [],
    },
    profiles: {
      area: "config.perfis",
      active: "default",
      profiles: [{ name: "default", active: true }],
      actions: [],
    },
    theme: "light",
    sobre: {
      version: "3.6.0-dev",
      commit: "abc1234def5678",
      dataFolder: "/home/learner/LearningOS",
      piVersion: "1.5.2",
      nodeVersion: "v22.13.0",
      links: [
        { label: "Plano V3.6", href: "https://example.com/docs/plans/learning-os-v3.6.md" },
        { label: "Guia de voz", href: "https://example.com/docs/design/v3.7/voz.md" },
      ],
    },
    modelsJson: {
      path: "/home/learner/.pi/agent/models.json",
      providers: ["opencode-go", "openai"],
      issues: [],
    },
    ...overrides,
  };
}

const IDIOMAS_VIEW = {
  area: "idiomas",
  selected: "en",
  languages: [
    { id: "en", label: "Inglês", available: true },
    { id: "pt", label: "Português", available: true },
  ],
  addLanguageLabel: "+ adicionar idioma",
  session: [
    { kind: "vocabulary", label: "Vocabulário", detail: "2 cartões vencidos · 6 min", command: null },
    {
      kind: "listening",
      label: "Escuta",
      detail: "Tidal power · 2 perguntas · 7 min",
      command: "/listening items listening-1",
    },
  ],
  minutes: 20,
  noLookup: true,
  streakDays: 2,
  vocabulary: {
    due: 1,
    words: [{ text: "turbine", origin: "mistake", segmentTitle: "Tidal power" }],
  },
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

const CADERNO_VIEW = {
  area: "caderno",
  notes: [
    {
      at: "2026-03-04T09:05",
      text: "Lei de Bragg: os planos difratam o feixe.",
      targetId: "bragg",
      phase: null,
      file: "/tmp/notas/2026-03-04.md",
      target: {
        targetId: "bragg",
        statement: "Demonstre a Lei de Bragg.",
        discipline: "Física",
        sourceId: "manual",
        sourceTitle: "Cristalografia",
        chapterOrd: 2,
        chapterTitle: "Difração",
      },
    },
  ],
  query: "",
  targetId: null,
  total: 1,
  folder: "/tmp/notas",
  exportPath: "/api/notebook/export",
  targets: [{ targetId: "bragg", statement: "Demonstre a Lei de Bragg.", discipline: "Física" }],
  actions: [],
};

// --- 26.1 ------------------------------------------------------------------

describe("S-235 — V3.6 in uat:auto", () => {
  it("26.1 every area renders with fixture views and passes the design rules", async () => {
    const fixture = makeProfileFixture();
    try {
      const check = (area: string, body: ShimElement): void => {
        assert.doesNotThrow(() => assertDesignRules(body, { area }), `${area} passes the design rules`);
      };

      // Início
      {
        const { document } = setup("#/inicio");
        const module = await loadArea<InicioModule>("inicio.js");
        const view = viewOf<InicioView>(fixture, "inicio");
        const body = document.createElement("div");
        module.renderInicio(view, body, () => {}, document);
        check("início", body);
      }

      // Estudar (capítulos and continue cards)
      {
        const { document } = setup("#/estudar");
        const module = await loadArea<EstudarModule>("estudar.js");
        const view = viewOf<EstudarCapitulosView>(fixture, "estudar.capitulos");
        const chapters = document.createElement("div");
        module.renderCapitulos(view, chapters, document, () => {});
        check("estudar capítulos", chapters);
        const cards = document.createElement("div");
        module.renderContinue(view, cards, document, { open: () => {}, concursos: () => {} });
        check("estudar continuar", cards);
      }

      // Biblioteca
      {
        const { document } = setup("#/biblioteca");
        const module = await loadArea<BibliotecaModule>("biblioteca.js");
        const view = viewOf<MaterialsView>(fixture, "materials");
        if (view.syntheses.length === 0) {
          view.syntheses.push({
            synthesisId: "syn-1",
            targetId: REAL_ID,
            targetStatement: REAL_STATEMENT,
            version: 1,
            status: "approved",
            sourceIds: [SOURCE],
            statementCount: 1,
            statementList: [{ claimId: "claim-1", text: "As células captam luz com clorofila." }],
          });
        }
        const body = document.createElement("div");
        module.renderLibrary(view, body, () => {});
        check("biblioteca", body);
      }

      // Aprofundar
      {
        const { document } = setup("#/aprofundar");
        const module = await loadArea<AprofundarModule>("aprofundar.js");
        const view = viewOf<AprofundarView>(fixture, "aprofundar");
        const body = document.createElement("div");
        module.renderAprofundar(view, body, () => {}, document);
        check("aprofundar", body);
      }

      // Concursos: every tab
      {
        const { document } = setup("#/concursos");
        const module = await loadArea<ConcursosModule>("concursos.js");
        for (const tab of module.CONCURSO_TABS) {
          const view = loadView(fixture.paths, tab.view as never, { id: PROFILE_ID });
          const body = document.createElement("div");
          const actions = document.createElement("div");
          module.renderConcursosView(view, body, actions, document, {
            open: () => {},
            onCommand: () => {},
          });
          check(`concursos ${tab.id}`, body);
          check(`concursos ${tab.id} ações`, actions);
        }
      }

      // Idiomas
      {
        const { document } = setup("#/idiomas");
        const module = await loadArea<IdiomasModule>("idiomas.js");
        const body = document.createElement("div");
        module.renderIdiomas(IDIOMAS_VIEW, body, () => {}, document);
        check("idiomas", body);
      }

      // Percursos
      {
        const { document } = setup("#/percursos");
        const module = await loadArea<PercursosModule>("percursos.js");
        const view = viewOf(fixture, "disciplines");
        const body = document.createElement("div");
        module.renderDisciplines(view, body, () => {});
        check("percursos", body);
      }

      // Revisões
      {
        const { document } = setup("#/revisoes");
        const module = await loadArea<RevisoesModule>("revisoes.js");
        const view = viewOf<ReviewsView>(fixture, "reviews");
        const body = document.createElement("div");
        module.renderReviews(view, body, () => {});
        check("revisões", body);
      }

      // Progresso (Uso e custo: comma money, no dot-decimal)
      {
        const { document } = setup("#/progresso/uso");
        const module = await loadArea<ProgressoModule>("progresso.js");
        const view = progressFixture();
        const body = document.createElement("div");
        module.renderProgress(view, body, () => {});
        // The area keeps the other sub-tabs in the DOM with `hidden`; the design
        // rules apply to what is visible on the active tab.
        for (const node of allNodes(body)) {
          if (node !== body && node.hidden) node.remove();
        }
        check("progresso", body);
        assert.match(textOf(body), /US\$ 1,25/, "money uses a comma decimal");
        assert.doesNotMatch(textOf(body), /US\$ ?\d+\.\d/);
      }

      // Caderno
      {
        const { document } = setup("#/caderno");
        const module = await loadArea<CadernoModule>("caderno.js");
        const body = document.createElement("div");
        module.renderCaderno(CADERNO_VIEW, body, () => {}, document, { token: "s235-v36" });
        check("caderno", body);
      }

      // Configurações
      {
        const { document } = setup("#/config/modelo");
        const module = await loadArea<ConfigModule>("config.js");
        const body = document.createElement("div");
        module.renderConfigArea(configFixture(), body, document);
        check("configurações", body);
      }
    } finally {
      fixture.cleanup();
    }
  });

  // --- 26.2 ----------------------------------------------------------------

  it("26.2 no demo target appears in Início, Percursos, Revisões and Aprofundar unless Mostrar exemplos is on", async () => {
    const fixture = makeProfileFixture();
    try {
      const demoStatement = fixture.demo.statement;
      const demoDiscipline = fixture.demo.discipline ?? "Aritmética";

      // Início
      {
        const { document } = setup("#/inicio");
        const module = await loadArea<InicioModule>("inicio.js");
        const view = viewOf<InicioView>(fixture, "inicio");
        assert.equal(view.resume?.targetId, REAL_ID, "Início continues the real material, not the demo");
        assert.notEqual(view.resume?.targetId, DEMO_ID);
        const serialized = JSON.stringify(view);
        assert.equal(serialized.includes(DEMO_ID), false, "no demo target in the Início view");
        assert.equal(serialized.includes(demoStatement), false);
        const body = document.createElement("div");
        module.renderInicio(view, body, () => {}, document);
        const text = textOf(body);
        assert.equal(text.includes(demoStatement), false, "no demo target on the rendered Início");
        assert.equal(text.includes("fósforos"), false);
      }

      // Revisões
      {
        const { document } = setup("#/revisoes");
        const module = await loadArea<RevisoesModule>("revisoes.js");
        const view = viewOf<ReviewsView>(fixture, "reviews");
        assert.equal(
          view.due.some((entry) => entry.targetId === DEMO_ID),
          false,
          "no demo target in the due reviews",
        );
        assert.equal(view.disciplines.includes(demoDiscipline), false, "no demo discipline in the filter");
        const body = document.createElement("div");
        module.renderReviews(view, body, () => {});
        const text = textOf(body);
        assert.equal(text.includes(demoStatement), false, "no demo target on the rendered Revisões");
        assert.equal(text.includes(demoDiscipline), false);
      }

      // Aprofundar
      {
        const { document } = setup("#/aprofundar");
        const module = await loadArea<AprofundarModule>("aprofundar.js");
        const view = viewOf<AprofundarView>(fixture, "aprofundar");
        assert.deepEqual(
          view.subjects.map((subject) => subject.targetId),
          [REAL_ID],
          "only the real subject is listed; the unlocked demo target stays out",
        );
        const body = document.createElement("div");
        module.renderAprofundar(view, body, () => {}, document);
        const text = textOf(body);
        assert.equal(text.includes("Bragg para Cu"), false, "no demo target on the rendered Aprofundar");
      }

      // Percursos: hidden by default, shown by "Mostrar exemplos"
      {
        const { document, dom } = setup("#/percursos");
        const module = await loadArea<PercursosModule>("percursos.js");
        const view = viewOf(fixture, "disciplines");
        const body = document.createElement("div");
        module.renderDisciplines(view, body, () => {});
        const cardsHost = byClass(body, "percursos-cards")[0];
        assert.ok(cardsHost, "the course cards host is painted");
        const cardText = byClass(cardsHost, "percursos-card").map(textOf).join(" ");
        assert.equal(cardText.includes("Adição de três grupos"), false, "demo course hidden by default");
        assert.equal(cardText.includes(DEMO_ID), false);
        assert.equal(cardText.includes(fixture.demo.statement), false);

        const toggle = allNodes(body).find(
          (node) => node.tag.toLowerCase() === "input" && node.getAttribute("role") === "switch",
        );
        assert.ok(toggle, "the Mostrar exemplos switch exists");
        assert.equal(toggle.checked, false, "Mostrar exemplos starts off");
        toggle.checked = true;
        toggle.dispatchEvent({ type: "change" });
        assert.match(textOf(cardsHost), /Adição de três grupos/, "the demo course appears when Mostrar exemplos is on");
        assert.match(textOf(cardsHost), /exemplo/);
        assert.equal(dom.window.localStorage.getItem(module.EXAMPLES_KEY), "1");
      }
    } finally {
      fixture.cleanup();
    }
  });

  // --- 26.3 ----------------------------------------------------------------

  it("26.3 a closed attempt idle for 13 h is suspended at session start and resuming taints the item so a correct answer fills no slot", async () => {
    const dir = mkdtempSync(join(tmpdir(), "learning-os-s235-idle-"));
    const path = join(dir, "learner.sqlite");
    try {
      const first = await openSuspensionRuntime(dir, path);
      let sessionId: string;
      try {
        const harness = Harness.begin(crystallographyPack, first.rt.store, "s-idle-13h", CHARGE_TARGET);
        assert.equal(
          harness.acceptTurn({
            phase: "Target",
            actionKind: "attempt",
            instruction: "Apresente a conta com a fonte fechada.",
            sourceVisibility: "visible",
            hintLevel: "none",
            diagnosis: null,
          }).status,
          "accepted",
        );
        sessionId = harness.snapshot().sessionId;
        setUpdatedAt(path, sessionId, new Date(Date.now() - 13 * 60 * 60 * 1000).toISOString());
      } finally {
        first.close();
      }

      const second = await openSuspensionRuntime(dir, path);
      try {
        await runSessionStart(second.handlers, second.ui.ctx);
        assert.equal(second.rt.session, null, "the idle exercise is detached at session start");
        assert.ok(suspendedAtOf(second.rt.store, sessionId), "suspended_at is recorded");
        assert.match(
          second.ui.notifications.join("\n"),
          /a sessão de .* estava parada há mais de 12 h e foi suspensa; retome quando quiser/,
        );

        const webState = JSON.parse(readFileSync(join(dir, ".web-state.json"), "utf8")) as {
          sessionId: unknown;
          phase: unknown;
        };
        assert.equal(webState.sessionId, null, "the web state has no active exercise");
        assert.equal(webState.phase, null);
        const toolCall = second.handlers.get("tool_call")?.[0];
        assert.ok(toolCall);
        const decision = (await toolCall({ toolName: "source_read" }, second.ui.ctx)) as
          | { block?: boolean }
          | undefined;
        assert.equal(decision, undefined, "the source is visible again while suspended");

        const resume = command(second.commands, "study-resume");
        await resume.handler("", second.ui.ctx);
        const attached = attachedSession(second.rt);
        assert.ok(attached, "the suspended closed attempt resumes");
        const resumed = attached.harness.snapshot();
        assert.equal(resumed.itemTainted, true, "resuming a suspended closed attempt taints the item");
        assert.equal(resumed.phase, "ClosedAttempt");
        assert.equal(suspendedAtOf(second.rt.store, sessionId), undefined, "the suspension mark is cleared");

        const answer = answerFor(resumed.currentItem.publicParameters);
        const transformed = await submitText(second.handlers, answer, second.ui.ctx);
        assert.ok(transformed !== null, "the correct answer reaches the tutor");
        const after = attached.harness.snapshot();
        const last = after.attempts.at(-1);
        assert.equal(last?.verification?.ok, true, "the answer itself is correct");
        assert.equal(last?.hintLevel, "none", "the attempt is unaided");
        assert.equal(after.itemTainted, true, "the taint stays on the item");
        assert.deepEqual(after.slots, [], "the tainted item fills no slot");
      } finally {
        second.close();
      }
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  // --- 26.4 ----------------------------------------------------------------

  it("26.4 opening material A then B calls new_session once and B's tutor request carries no A messages", async () => {
    const dir = mkdtempSync(join(tmpdir(), "learning-os-s235-session-"));
    const workspace = join(dir, "workspace");
    const profileDir = join(dir, "profile");
    mkdirSync(workspace, { recursive: true });
    mkdirSync(profileDir, { recursive: true });
    const logPath = join(dir, "pi-commands.log");
    const cancelPath = join(dir, "cancel-new-session");
    const fakePi = join(dir, "fake-pi.mjs");
    writeFileSync(fakePi, fakePiScript({ logPath, cancelPath }), "utf8");
    chmodSync(fakePi, 0o755);
    let server: RunningWebServer | null = null;
    try {
      server = await startWebServer({
        port: 0,
        workspace,
        dataDir: dir,
        profileDir,
        piBin: fakePi,
      });
      const runtime = createMaterialRuntime(server, "#/estudar");
      const material = (await import(new URL("../../web/public/shell/material.js", import.meta.url).href)) as {
        createMaterialController(runtime: MaterialRuntime): { openMaterial(source: unknown): Promise<void> };
      };
      const controller = material.createMaterialController(runtime);

      await controller.openMaterial({ sourceId: "livro-a", title: TITLE, resumeSessionId: null });
      await waitForCommand(logPath, (entry) => entry.type === "prompt" && entry.message === "/study livro-a");
      await runtime.send("MENSAGEM DO MATERIAL A");
      await waitForCommand(logPath, (entry) => entry.type === "prompt" && entry.message === "MENSAGEM DO MATERIAL A");
      await delay(50);

      await controller.openMaterial({ sourceId: "livro-b", title: "Física Básica", resumeSessionId: null });
      await waitForCommand(logPath, (entry) => entry.type === "prompt" && entry.message === "/study livro-b");
      await runtime.send("MENSAGEM DO MATERIAL B");
      await waitForCommand(logPath, (entry) => entry.type === "prompt" && entry.message === "MENSAGEM DO MATERIAL B");
      await delay(50);

      const commands = readPiLog(logPath);
      assert.equal(
        commands.filter((entry) => entry.type === "new_session").length,
        1,
        "opening A then B asks Pi for one fresh session",
      );
      const studyA = commands.find((entry) => entry.type === "prompt" && entry.message === "/study livro-a");
      const messageA = commands.find((entry) => entry.type === "prompt" && entry.message === "MENSAGEM DO MATERIAL A");
      const studyB = commands.find((entry) => entry.type === "prompt" && entry.message === "/study livro-b");
      const messageB = commands.find((entry) => entry.type === "prompt" && entry.message === "MENSAGEM DO MATERIAL B");
      assert.ok(studyA && messageA && studyB && messageB, "both materials sent their commands and messages");
      assert.notEqual(studyB.sessionId, studyA.sessionId, "B lives in a fresh Pi session");
      assert.equal(studyB.history.length, 0, "B's first request starts with no A history");
      assert.notEqual(messageB.sessionId, messageA.sessionId);
      const requestText = JSON.stringify(messageB);
      assert.equal(requestText.includes("MENSAGEM DO MATERIAL A"), false, "B's request carries none of A's messages");
      assert.equal(requestText.includes("/study livro-a"), false, "and none of A's study command");
      assert.equal(runtime.notices.length, 0, "no switch notice is shown");
    } finally {
      if (server !== null) await server.close();
      rmSync(dir, { recursive: true, force: true });
    }
  });

  // --- 26.5 ----------------------------------------------------------------

  it("26.5 Configurações shows the price of a models.json model with cost", async () => {
    const merged = mergeCatalog([], [], {
      providers: {
        moonshot: {
          name: "Moonshot AI",
          models: [
            {
              id: "kimi-k3",
              name: "Kimi K3",
              input: ["text", "image"],
              cost: { input: 3, output: 15 },
            },
          ],
        },
      },
    });
    const model = merged.models.find((entry) => entry.provider === "moonshot" && entry.id === "kimi-k3");
    assert.ok(model, "the models.json model reaches the catalog");
    assert.deepEqual(model.cost, { input: 3, output: 15 }, "cost survives mergeCatalog");

    const { document } = setup("#/config/modelo");
    const module = await loadArea<ConfigModule>("config.js");
    const body = document.createElement("div");
    module.renderConfigArea(
      configFixture({ models: merged.models, providers: merged.providers, modelsJson: undefined }),
      body,
      document,
    );
    const price = byClass(body, "model-price")[0];
    assert.ok(price, "the model card shows its price line");
    assert.match(price.textContent, /US\$ 3 \/ US\$ 15 por 1M/, "price comes from the models.json cost");
    assert.doesNotMatch(textOf(body), /sem preço/);
  });

  // --- 26.6 ----------------------------------------------------------------

  it("26.6 prune removes front-matter chapters and retires their items while attempts stay", async () => {
    const dir = mkdtempSync(join(tmpdir(), "learning-os-s235-prune-"));
    const paths = profilePaths(dir, "default");
    ensureProfile(paths);
    const store = new SqliteLearnerStore(paths.learnerDb);
    const evidence = new SqliteEvidenceStore(paths.evidenceDb);
    try {
      const source = "livro";
      const session = "s-front-matter";
      evidence.addSource({
        sourceId: source,
        hash: "sha256:livro",
        role: "primary",
        authority: 1,
        lineage: "independent",
        title: "An Introduction to Mechanics",
        pages: 120,
      });
      evidence.setChapters(source, [
        { ord: 1, title: "CONTENTS", startPage: 1, endPage: 6, origin: "outline" },
        { ord: 2, title: "PREFACE", startPage: 7, endPage: 10, origin: "outline" },
        { ord: 3, title: "1 Vectors and kinematics", startPage: 11, endPage: 50, origin: "outline" },
        { ord: 4, title: "2 Newton's laws", startPage: 51, endPage: 110, origin: "outline" },
        { ord: 5, title: "INDEX", startPage: 111, endPage: 120, origin: "outline" },
      ]);
      const item = (itemId: string, chapterOrd: number, prompt: string): ReadingItemInput => ({
        itemId,
        sourceId: source,
        chapterOrd,
        kind: "short",
        category: "reconhecer",
        prompt,
        key: { kind: "short", answer: "resposta" },
        citations: [{ blockId: "b-1", quote: "texto da fonte" }],
        origin: "ai",
      });
      evidence.addReadingItems([
        item("livro-cap1-reconhecer-1", 1, "Qual é o título do Exemplo 4.18?"),
        item("livro-cap2-reconhecer-1", 2, "O que diz o prefácio?"),
        item("livro-cap3-reconhecer-1", 3, "O que é um vetor?"),
        item("livro-cap5-reconhecer-1", 5, "Qual é a página do índice?"),
      ]);
      const target: Target = {
        targetId: "livro-cap1-reconhecer",
        statement: "Reconhecer os conceitos do capítulo 1: CONTENTS",
        domainId: "reading.generic",
        domainVersion: "1",
        retention: "fluente",
        requiredSlots: ["closed_production"],
        hiddenCues: [],
        publicParameters: {
          sourceId: source,
          chapterOrd: 1,
          category: "reconhecer",
          itemId: "livro-cap1-reconhecer-1",
        },
      };
      const attempt: Attempt = {
        attemptId: "a-front-matter-1",
        targetId: target.targetId,
        sessionId: session,
        phase: "ClosedAttempt",
        itemId: "livro-cap1-reconhecer-1",
        production: "exemplo 4.18",
        values: {},
        sourceVisibility: "hidden",
        hintLevel: "none",
        createdAt: "2026-12-01T12:00:00.000Z",
      };
      store.save(
        exerciseOf(session, target, {
          attempts: [attempt],
        }),
      );
      const beforeAttempts = store.load(session)?.attempts;

      const commands = new Map<string, PruneCommand>();
      const rt = {
        pi: {
          registerCommand(name: string, definition: PruneCommand) {
            commands.set(name, definition);
          },
          sendUserMessage: () => {},
        },
        paths,
        store,
        evidence,
        session: null,
        refreshUi: () => {},
      };
      const module = (await import(
        new URL("../../extensions/learning-os/commands/sources/library.ts", import.meta.url).href
      )) as { register(runtime: unknown): void };
      module.register(rt);
      const library = commands.get("library");
      assert.ok(library, "/library is registered");

      const confirms: string[] = [];
      const notifications: string[] = [];
      let modelCalls = 0;
      const ctx = {
        hasUI: true,
        cwd: process.cwd(),
        ui: {
          setStatus: () => {},
          setWidget: () => {},
          notify: (message: string) => {
            notifications.push(message);
          },
          confirm: async (_title: string, message?: string) => {
            confirms.push(message ?? "");
            return true;
          },
        },
        modelRegistry: {
          async complete() {
            modelCalls += 1;
            throw new Error("prune must not call the model");
          },
        },
      };
      await library.handler(`chapters ${source} --prune`, ctx);

      assert.equal(confirms.length, 1, "the learner confirms before anything changes");
      assert.match(confirms[0] ?? "", /CONTENTS/);
      assert.match(confirms[0] ?? "", /PREFACE/);
      assert.match(confirms[0] ?? "", /INDEX/);
      assert.equal(modelCalls, 0, "prune makes no model call");

      assert.deepEqual(
        evidence.chapters(source).map((chapter) => chapter.title),
        ["1 Vectors and kinematics", "2 Newton's laws"],
        "only the front/back matter chapters are removed",
      );
      assert.equal(evidence.chapters(source)[0]?.ord, 3, "the remaining chapters keep their ord");
      for (const itemId of ["livro-cap1-reconhecer-1", "livro-cap2-reconhecer-1", "livro-cap5-reconhecer-1"]) {
        assert.equal(evidence.readingItem(itemId)?.status, "retired", `${itemId} is retired, not deleted`);
      }
      assert.equal(
        evidence.readingItem("livro-cap3-reconhecer-1")?.status,
        "active",
        "a real chapter's item stays active",
      );
      const stored = store.load(session);
      assert.deepEqual(stored?.attempts, beforeAttempts, "attempts stay untouched");
      assert.equal(store.listSessions()[0]?.sessionId, session, "the session stays in history");
      assert.match(notifications.join("\n"), /Seções removidas/);
    } finally {
      store.close();
      evidence.close();
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

// --- 26.3 runtime helpers --------------------------------------------------

const CHARGE_TARGET: Target = {
  targetId: "s-235-charge",
  statement: "Sessão de teste S-235",
  domainId: crystallographyPack.id,
  domainVersion: crystallographyPack.version,
  retention: "fluente",
  requiredSlots: ["closed_production", "new_item_execution", "later_retrieval"],
  hiddenCues: [],
  publicParameters: { a_nm: 0.3615, hkl: [1, 1, 1], wavelength_nm: 0.1542, order: 1 },
};

interface SuspensionPaths extends ProfilePaths {
  dataDir: string;
  profileLocked: boolean;
}

interface SuspensionCommand {
  description?: string;
  handler(args: string | undefined, ctx: unknown): Promise<void>;
}

type SuspensionHook = (event: unknown, ctx: unknown) => Promise<unknown> | unknown;

interface SuspensionRuntime {
  pi: {
    registerCommand(name: string, definition: SuspensionCommand): void;
    on(event: string, handler: SuspensionHook): void;
    sendUserMessage(text: string): void;
    sendMessage(message: unknown, options?: unknown): void;
  };
  paths: SuspensionPaths;
  store: SqliteLearnerStore;
  evidence: SqliteEvidenceStore;
  session: { harness: Harness; target: Target } | null;
  exploring: { since: string; topic?: string } | null;
  refreshUi(ctx: unknown): void;
}

interface SuspensionHandles {
  rt: SuspensionRuntime;
  commands: Map<string, SuspensionCommand>;
  handlers: Map<string, SuspensionHook[]>;
  ui: { ctx: unknown; notifications: string[] };
  close(): void;
}

function suspensionPaths(dir: string): SuspensionPaths {
  return {
    dataDir: dir,
    profile: "default",
    dir,
    learnerDb: join(dir, "learner.sqlite"),
    evidenceDb: join(dir, "evidence.sqlite"),
    sourcesDir: join(dir, "sources"),
    figuresDir: join(dir, "figures"),
    notesDir: join(dir, "notes"),
    backupsDir: join(dir, "backups"),
    catalogDir: join(dir, "catalog"),
    profileLocked: true,
  };
}

async function openSuspensionRuntime(dir: string, path: string): Promise<SuspensionHandles> {
  const store = new SqliteLearnerStore(path);
  const evidence = new SqliteEvidenceStore(":memory:");
  const commands = new Map<string, SuspensionCommand>();
  const handlers = new Map<string, SuspensionHook[]>();
  const widget = (await import(new URL("../../extensions/learning-os/widget.ts", import.meta.url).href)) as {
    refreshUi(rt: SuspensionRuntime, ctx: unknown): void;
  };
  const rt: SuspensionRuntime = {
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
      sendMessage: () => {},
    },
    paths: suspensionPaths(dir),
    store,
    evidence,
    session: null,
    exploring: null,
    refreshUi: (ctx) => widget.refreshUi(rt, ctx),
  };
  const loadRegister = async (file: string): Promise<{ register(runtime: unknown): void }> =>
    (await import(new URL(`../../extensions/learning-os/${file}`, import.meta.url).href)) as {
      register(runtime: unknown): void;
    };
  (await loadRegister("hooks.ts")).register(rt);
  (await loadRegister("commands/study-resume.ts")).register(rt);

  const notifications: string[] = [];
  const ctx = {
    hasUI: true,
    cwd: process.cwd(),
    ui: {
      setStatus: () => {},
      setWidget: () => {},
      notify: (message: string) => {
        notifications.push(message);
      },
    },
  };
  return {
    rt,
    commands,
    handlers,
    ui: { ctx, notifications },
    close(): void {
      store.close();
      evidence.close();
    },
  };
}

function command(commands: Map<string, SuspensionCommand>, name: string): SuspensionCommand {
  const definition = commands.get(name);
  assert.ok(definition, `/${name} is registered`);
  return definition;
}

function attachedSession(rt: SuspensionRuntime): { harness: Harness; target: Target } | null {
  return rt.session;
}

async function runSessionStart(handlers: Map<string, SuspensionHook[]>, ctx: unknown): Promise<void> {
  for (const handler of handlers.get("session_start") ?? []) await handler({}, ctx);
}

async function submitText(handlers: Map<string, SuspensionHook[]>, text: string, ctx: unknown): Promise<string | null> {
  let current = text;
  for (const handler of handlers.get("input") ?? []) {
    const result = (await handler({ text: current }, ctx)) as { action?: string; text?: string } | undefined;
    if (result?.action === "handled") return null;
    if (result?.action === "transform") current = result.text ?? current;
  }
  return current;
}

function setUpdatedAt(path: string, sessionId: string, updatedAt: string): void {
  const db = new DatabaseSync(path);
  try {
    db.prepare("UPDATE exercises SET updated_at = ? WHERE session_id = ?").run(updatedAt, sessionId);
  } finally {
    db.close();
  }
}

function suspendedAtOf(store: SqliteLearnerStore, sessionId: string): string | undefined {
  const state = store.load(sessionId) as { suspendedAt?: string } | null;
  return state?.suspendedAt;
}

function answerFor(parameters: Readonly<Record<string, unknown>>): string {
  const expected = expectedValues(readParameters(parameters));
  return `d = ${expected.dhkl_nm.toFixed(4)} nm; theta = ${expected.theta_deg.toFixed(3)}; 2theta = ${expected.two_theta_deg.toFixed(3)}`;
}

// --- 26.4 fake Pi helpers --------------------------------------------------

interface PiLogEntry {
  type: string;
  message: string | null;
  sessionId: number;
  history: unknown[];
}

interface MaterialRuntime {
  token: string;
  studyMaterialId: string | null;
  materialStreams: Map<string, unknown>;
  materialIndex: unknown;
  routed: string | null;
  window: { location: { hash: string } };
  sessionCrumbLabel: { textContent: string };
  sessionCrumb: { hidden: boolean };
  backToConcursos: { hidden: boolean };
  materialHomeHost: { hidden: boolean };
  materialSideHost: { hidden: boolean; replaceChildren(): void };
  sent: string[];
  notices: { message: string; type: string }[];
  fetch(input: string | URL, init?: Record<string, unknown>): Promise<Response>;
  showConversation(): void;
  render(): void;
  send(text: string): Promise<void>;
  notifyLocally(message: string, type: string): void;
}

function fakePiScript(options: { logPath: string; cancelPath: string }): string {
  return `#!/usr/bin/env node
// Fake Pi 1.5.2 RPC endpoint for tests/uat/v3-6.test.ts.
import { appendFileSync, existsSync } from "node:fs";
const logPath = ${JSON.stringify(options.logPath)};
const cancelPath = ${JSON.stringify(options.cancelPath)};
let sessionId = 1;
let messages = [];
let buffer = "";
process.stdin.setEncoding("utf8");
process.stdin.on("data", (chunk) => {
  buffer += chunk;
  let newline = buffer.indexOf("\\n");
  while (newline !== -1) {
    const line = buffer.slice(0, newline);
    buffer = buffer.slice(newline + 1);
    if (line.trim().length > 0) handle(line);
    newline = buffer.indexOf("\\n");
  }
});
process.stdin.on("end", () => process.exit(0));

function write(record) {
  process.stdout.write(JSON.stringify(record) + "\\n");
}

function log(record) {
  appendFileSync(logPath, JSON.stringify(record) + "\\n");
}

function respond(command, data) {
  write({ id: command.id, type: "response", command: command.type, success: true, data });
}

function handle(line) {
  const command = JSON.parse(line);
  log({
    type: command.type,
    message: typeof command.message === "string" ? command.message : null,
    sessionId,
    history: messages.slice(),
  });
  if (command.type === "get_state") {
    respond(command, { sessionId: "fake-" + sessionId, sessionFile: null });
    return;
  }
  if (command.type === "get_available_models") {
    respond(command, { models: [] });
    return;
  }
  if (command.type === "get_commands") {
    respond(command, { commands: [] });
    return;
  }
  if (command.type === "abort") {
    write({ id: command.id, type: "response", command: "abort", success: true });
    return;
  }
  if (command.type === "new_session") {
    const cancelled = existsSync(cancelPath);
    if (!cancelled) {
      sessionId += 1;
      messages = [];
    }
    respond(command, { cancelled });
    return;
  }
  if (command.type === "prompt") {
    messages.push({ role: "user", content: command.message });
    respond(command, { disposition: "started" });
    setTimeout(() => {
      messages.push({ role: "assistant", content: "resposta do tutor" });
      write({ type: "agent_settled" });
    }, 25);
  }
}
`;
}

function readPiLog(logPath: string): PiLogEntry[] {
  if (!existsSync(logPath)) return [];
  return readFileSync(logPath, "utf8")
    .split("\n")
    .filter((line) => line.trim().length > 0)
    .map((line) => JSON.parse(line) as PiLogEntry);
}

function delay(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

async function waitForCommand(logPath: string, predicate: (entry: PiLogEntry) => boolean): Promise<void> {
  const deadline = Date.now() + 2_000;
  while (Date.now() < deadline) {
    if (readPiLog(logPath).some(predicate)) return;
    await delay(10);
  }
  assert.fail("timed out waiting for fake Pi command");
}

function createMaterialRuntime(server: RunningWebServer, hash = "#/estudar"): MaterialRuntime {
  const origin = `http://127.0.0.1:${server.port}`;
  const nativeFetch = nodeFetch;
  const location = { hash };
  const runtime: MaterialRuntime = {
    token: server.token,
    studyMaterialId: null,
    materialStreams: new Map(),
    materialIndex: null,
    routed: null,
    window: { location },
    sessionCrumbLabel: { textContent: "" },
    sessionCrumb: { hidden: true },
    backToConcursos: { hidden: true },
    materialHomeHost: { hidden: true },
    materialSideHost: { hidden: true, replaceChildren: () => undefined },
    sent: [],
    notices: [],
    fetch: (input, init) => nativeFetch(new URL(typeof input === "string" ? input : input.href, origin), init),
    showConversation: () => undefined,
    render: () => undefined,
    async send(text: string): Promise<void> {
      runtime.sent.push(text);
      const response = await nativeFetch(new URL("/api/input", origin), {
        method: "POST",
        headers: { "Content-Type": "application/json", "X-Learning-OS-Token": server.token },
        body: JSON.stringify({ text }),
      });
      assert.ok(response.ok, "the study command reaches Pi");
    },
    notifyLocally(message: string, type: string): void {
      runtime.notices.push({ message, type });
    },
  };
  return runtime;
}

// --- 26.6 prune helper type ------------------------------------------------

interface PruneCommand {
  handler(args: string | undefined, ctx: unknown): Promise<void>;
}
