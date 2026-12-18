/**
 * S-210 — the material's history.
 *
 * One source, its targets and the evidence those targets produced. Membership
 * is derived from `Target.sourceIds` and `lineage.from` (ADR-020 §1), so the
 * history of one material never lists another's attempts. The view is
 * read-only and the S-113 closure still rules: while the source is hidden,
 * reading prompts become the chapter label and no key, expected value or
 * hidden cue leaves the payload.
 */
import assert from "node:assert/strict";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, it } from "node:test";

import type { Attempt, ExerciseState, Target } from "../../src/core/types.ts";
import type { CatalogSet } from "../../src/packs/catalog.ts";
import { SqliteEvidenceStore } from "../../src/state/evidence-store.ts";
import { SqliteLearnerStore } from "../../src/state/learner-store.ts";
import { ensureProfile, type ProfilePaths, profilePaths } from "../../src/state/profiles.ts";
import type { MaterialSourceLine } from "../../web/views/biblioteca.ts";
import type { MaterialHistoryView, MaterialsView } from "../../web/views.ts";
import { loadView } from "../../web/views.ts";
import { createDom, installDom, type ShimElement } from "./dom-shim.ts";

const LIBRARY_URL = new URL("../../web/public/areas/biblioteca.js", import.meta.url).href;
const PAGE_HREF = "http://127.0.0.1:9/?t=s210-history";
const FIXED_NOW = new Date("2026-12-12T12:00:00.000Z");
const SOURCE_ID = "livro-a";
const OTHER_SOURCE_ID = "livro-b";

/** A key and a cue the view must never print (names avoid gitleaks keywords). */
const SENTINELA_RESPOSTA = "resposta-esperada-quarenta-e-dois";
const SENTINELA_ESCONDIDA = "marcador-escondido-do-aluno";

interface LibraryModule {
  renderLibrary(view: unknown, body: ShimElement, onCommand: (command: string) => void, options?: unknown): void;
}

let cached: Promise<LibraryModule> | null = null;

function loadLibrary(): Promise<LibraryModule> {
  cached = cached ?? (import(LIBRARY_URL) as Promise<LibraryModule>);
  return cached;
}

function setup(hash: string): ReturnType<typeof createDom> {
  const dom = createDom({ href: PAGE_HREF, hash });
  installDom(dom);
  return dom;
}

function allNodes(node: ShimElement): ShimElement[] {
  return [node, ...node.children.flatMap(allNodes)];
}

function nodesWithClass(root: ShimElement, className: string): ShimElement[] {
  return allNodes(root).filter((node) => node.classList.contains(className));
}

function target(overrides: Partial<Target> & Pick<Target, "targetId" | "statement">): Target {
  return {
    domainId: "test.crystallography",
    domainVersion: "1.0.0",
    retention: "consultar",
    requiredSlots: ["closed_production"],
    hiddenCues: [],
    publicParameters: {},
    ...overrides,
  };
}

function catalog(): CatalogSet {
  return {
    targets: [
      target({
        targetId: "livro-a-cap1-reconhecer",
        statement: "Reconhecer a lei de Bragg.",
        skills: ["lei-de-bragg"],
        sourceIds: [SOURCE_ID],
        publicParameters: { sourceId: SOURCE_ID, chapterOrd: 1 },
        hiddenCues: [SENTINELA_ESCONDIDA],
      }),
      target({
        targetId: "livro-a-cap2-reconhecer",
        statement: "Reconhecer o efeito do comprimento de onda.",
        skills: ["lei-de-bragg"],
        sourceIds: [SOURCE_ID],
        publicParameters: { sourceId: SOURCE_ID, chapterOrd: 2 },
      }),
      // The derived practice names no source: only `lineage.from` ties it to A.
      target({
        targetId: "livro-a-pratica",
        statement: "Aplicar a lei de Bragg a um novo cristal.",
        skills: ["lei-de-bragg"],
        lineage: { from: "livro-a-cap1-reconhecer" },
      }),
      target({
        targetId: "livro-b-cap1-reconhecer",
        statement: "Reconhecer a prosa do outro material.",
        skills: ["outra-habilidade"],
        sourceIds: [OTHER_SOURCE_ID],
        publicParameters: { sourceId: OTHER_SOURCE_ID, chapterOrd: 1 },
      }),
    ],
    courses: [],
  };
}

function attempt(input: {
  attemptId: string;
  target: Target;
  sessionId: string;
  itemId?: string;
  at: string;
  ok?: boolean;
  diagnosis?: Attempt["diagnosis"];
  hintLevel?: Attempt["hintLevel"];
}): Attempt {
  return {
    attemptId: input.attemptId,
    targetId: input.target.targetId,
    sessionId: input.sessionId,
    phase: "ClosedAttempt",
    itemId: input.itemId ?? input.target.targetId,
    production: "produção do aluno",
    values: {},
    sourceVisibility: "hidden",
    hintLevel: input.hintLevel ?? "none",
    ...(input.ok === undefined
      ? {}
      : {
          verification: {
            ok: input.ok,
            fields: [
              { field: "theta", expected: 3.14159, observed: input.ok ? 3.14159 : 2.5, tolerance: 0.01, ok: input.ok },
            ],
            failedFields: input.ok ? [] : ["theta"],
          },
        }),
    ...(input.diagnosis === undefined ? {} : { diagnosis: input.diagnosis }),
    itemTaintedAtProduction: false,
    createdAt: input.at,
  };
}

function exercise(
  sessionId: string,
  sessionTarget: Target,
  phase: ExerciseState["phase"],
  attempts: Attempt[],
  slots: ExerciseState["slots"] = [],
  schedule: ExerciseState["schedule"] = null,
): ExerciseState {
  return {
    sessionId,
    target: sessionTarget,
    phase,
    sourceVisibility: "hidden",
    hintLevel: "none",
    currentItem: { itemId: sessionTarget.targetId, publicParameters: sessionTarget.publicParameters, kind: "original" },
    attempts,
    slots,
    violations: [],
    lastDiagnosis: attempts[0]?.diagnosis ?? null,
    schedule,
    itemTainted: false,
    retrievalSessionId: null,
    rejectionStreak: 0,
    mode: "study",
    deadlineAt: null,
    submittedAt: null,
  };
}

interface Fixture {
  paths: ProfilePaths;
  catalog: CatalogSet;
  cleanup(): void;
}

function makeFixture(): Fixture {
  const dataDir = mkdtempSync(join(tmpdir(), "learning-os-material-history-"));
  const paths = profilePaths(dataDir, "default");
  ensureProfile(paths);
  const set = catalog();
  const byId = new Map(set.targets.map((target) => [target.targetId, target]));
  const cap1 = byId.get("livro-a-cap1-reconhecer");
  const cap2 = byId.get("livro-a-cap2-reconhecer");
  const practice = byId.get("livro-a-pratica");
  const other = byId.get("livro-b-cap1-reconhecer");
  assert.ok(cap1 && cap2 && practice && other, "the fixture targets exist");

  const evidence = new SqliteEvidenceStore(paths.evidenceDb);
  try {
    evidence.addSource({
      sourceId: SOURCE_ID,
      hash: "hash-livro-a",
      role: "primary",
      authority: 1,
      lineage: "independent",
      title: "Cristalografia",
      pages: 60,
    });
    evidence.addSource({
      sourceId: OTHER_SOURCE_ID,
      hash: "hash-livro-b",
      role: "primary",
      authority: 1,
      lineage: "independent",
      title: "Mecânica",
      pages: 40,
    });
    evidence.setChapters(SOURCE_ID, [
      { ord: 1, title: "1. A lei de Bragg", startPage: 1, endPage: 20, origin: "manual" },
      { ord: 2, title: "2. Comprimento de onda", startPage: 21, endPage: 40, origin: "manual" },
    ]);
    evidence.addReadingItems([
      {
        itemId: "livro-a-cap1-item-1",
        sourceId: SOURCE_ID,
        chapterOrd: 1,
        kind: "short",
        category: "reconhecer",
        prompt: "Qual é o espaçamento entre os planos?",
        key: { kind: "short", answer: SENTINELA_RESPOSTA },
        citations: [{ blockId: "b-1", quote: "texto da fonte" }],
        origin: "manual",
      },
      {
        itemId: "livro-a-cap1-item-2",
        sourceId: SOURCE_ID,
        chapterOrd: 1,
        kind: "numeric",
        category: "aplicar",
        prompt: "Qual é o ângulo de difração?",
        key: { kind: "numeric", answer: 2.5, tolerance: 0.01 },
        citations: [{ blockId: "b-1", quote: "texto da fonte" }],
        origin: "manual",
      },
      {
        itemId: "livro-a-cap2-item-3",
        sourceId: SOURCE_ID,
        chapterOrd: 2,
        kind: "short",
        category: "relacionar",
        prompt: "O que acontece com o pico ao aumentar o comprimento de onda?",
        key: { kind: "short", answer: "o pico se desloca" },
        citations: [{ blockId: "b-2", quote: "texto da fonte" }],
        origin: "manual",
      },
      {
        itemId: "livro-b-cap1-item-1",
        sourceId: OTHER_SOURCE_ID,
        chapterOrd: 1,
        kind: "short",
        category: "reconhecer",
        prompt: "Pergunta do outro material.",
        key: { kind: "short", answer: "resposta do outro material" },
        citations: [{ blockId: "b-3", quote: "texto do outro livro" }],
        origin: "manual",
      },
    ]);
  } finally {
    evidence.close();
  }

  const learner = new SqliteLearnerStore(paths.learnerDb);
  try {
    learner.save(
      exercise(
        "sessao-a1",
        cap1,
        "Gate",
        [
          attempt({
            attemptId: "a-1",
            target: cap1,
            sessionId: "sessao-a1",
            itemId: "livro-a-cap1-item-1",
            at: "2026-12-01T10:00:00.000Z",
            ok: true,
          }),
          attempt({
            attemptId: "a-2",
            target: cap1,
            sessionId: "sessao-a1",
            itemId: "livro-a-cap1-item-2",
            at: "2026-12-01T10:05:00.000Z",
            ok: false,
            diagnosis: "sem_execucao",
            hintLevel: "H1",
          }),
        ],
        [
          {
            targetId: cap1.targetId,
            slot: "closed_production",
            attemptId: "a-1",
            filledAt: "2026-12-01T10:00:00.000Z",
          },
        ],
        {
          targetId: cap1.targetId,
          question: "Enunciar a lei de Bragg sem a fonte.",
          dueAt: "2026-12-20T09:00:00.000Z",
          retrievals: 1,
          archived: false,
        },
      ),
    );
    learner.save(
      exercise("sessao-a2", cap2, "ClosedAttempt", [
        attempt({
          attemptId: "a-3",
          target: cap2,
          sessionId: "sessao-a2",
          itemId: "livro-a-cap2-item-3",
          at: "2026-12-03T10:00:00.000Z",
          ok: false,
          diagnosis: "sem_modelo",
        }),
      ]),
    );
    learner.save(
      exercise("sessao-derivada", practice, "ClosedAttempt", [
        attempt({
          attemptId: "a-4",
          target: practice,
          sessionId: "sessao-derivada",
          at: "2026-12-05T10:00:00.000Z",
          diagnosis: "sem_modelo",
        }),
      ]),
    );
    learner.save(
      exercise(
        "sessao-b1",
        other,
        "Gate",
        [
          attempt({
            attemptId: "b-1",
            target: other,
            sessionId: "sessao-b1",
            itemId: "livro-b-cap1-item-1",
            at: "2026-12-06T10:00:00.000Z",
            ok: true,
          }),
        ],
        [],
        {
          targetId: other.targetId,
          question: "Pergunta do outro material, para revisão.",
          dueAt: "2026-12-18T09:00:00.000Z",
          retrievals: 0,
          archived: false,
        },
      ),
    );
  } finally {
    learner.close();
  }

  writeHarnessState(paths, "visible");
  return {
    paths,
    catalog: set,
    cleanup(): void {
      rmSync(dataDir, { recursive: true, force: true });
    },
  };
}

function writeHarnessState(paths: ProfilePaths, visibility: "visible" | "hidden"): void {
  writeFileSync(
    join(paths.dir, ".web-state.json"),
    `${JSON.stringify({
      phase: "ClosedAttempt",
      sourceVisibility: visibility,
      sessionId: "sessao-a1",
      targetId: "livro-a-cap1-reconhecer",
      updatedAt: FIXED_NOW.toISOString(),
    })}\n`,
  );
}

function history(
  fixture: Fixture,
  options: { sourceId?: string; chapter?: number; before?: string; limit?: number } = {},
): MaterialHistoryView {
  return loadView(fixture.paths, "material.history", {
    catalog: fixture.catalog,
    now: FIXED_NOW,
    ...options,
  }) as MaterialHistoryView;
}

function materialSource(): MaterialSourceLine {
  return {
    sourceId: SOURCE_ID,
    title: "Cristalografia",
    kind: "book",
    chapterCount: 2,
    itemCount: 4,
    progress: { met: 0, total: 3 },
    lastStudiedAt: "2026-12-05T10:00:00.000Z",
    cover: { kind: "page", page: 1, url: "/api/source/livro-a/cover.png" },
    discipline: null,
    chapters: [],
    reviewItems: [],
    actions: [],
  };
}

function materialsView(): MaterialsView {
  return {
    area: "materials",
    closed: false,
    disciplines: [],
    sources: [materialSource()],
    gaps: [],
    videoCount: 0,
    syntheses: [],
    actions: [],
  };
}

describe("S-210 — the material's history", () => {
  it("lists sessions and attempts of the material's targets only", () => {
    const fixture = makeFixture();
    try {
      const view = history(fixture, { sourceId: SOURCE_ID });

      assert.deepEqual(
        view.sessions.map((session) => session.sessionId),
        ["sessao-derivada", "sessao-a2", "sessao-a1"],
        "newest first, and only this material's sessions",
      );
      assert.ok(
        view.attempts.every((line) => !line.targetId.includes("livro-b")),
        "no attempt of the other material is listed",
      );
      assert.ok(
        !view.attempts.some((line) => line.prompt.includes("outro material")),
        "not even the other material's prompt",
      );
      assert.deepEqual(
        view.reviews.map((review) => review.targetId),
        ["livro-a-cap1-reconhecer"],
        "only this material's scheduled reviews",
      );
      assert.ok(
        view.gaps.every((gap) => gap.skill === "lei-de-bragg"),
        "gaps stay on this material's targets",
      );
      assert.equal(view.summary.sessions, 3);
      assert.equal(view.summary.attempts, 4);

      const first = view.sessions.find((session) => session.sessionId === "sessao-a1");
      assert.ok(first, "the first session is listed");
      assert.deepEqual(first.slotsFilled, ["closed_production"]);
      assert.equal(first.endState, "completed");
      assert.equal(first.chapter, 1);
    } finally {
      fixture.cleanup();
    }
  });

  it("a derived target counts for the material of its lineage", () => {
    const fixture = makeFixture();
    try {
      const practice = fixture.catalog.targets.find((entry) => entry.targetId === "livro-a-pratica");
      assert.ok(practice, "the derived target exists");
      assert.equal(practice.sourceIds, undefined, "the fixture names no source on the derived target");
      assert.equal(practice.publicParameters["sourceId"], undefined, "and no source parameter");

      const view = history(fixture, { sourceId: SOURCE_ID });
      assert.ok(
        view.sessions.some((session) => session.sessionId === "sessao-derivada"),
        "a session of the derived practice is this material's session",
      );
      assert.ok(
        view.attempts.some((line) => line.targetId === "livro-a-pratica"),
        "and its attempt is this material's attempt",
      );

      const other = history(fixture, { sourceId: OTHER_SOURCE_ID });
      assert.ok(
        !other.attempts.some((line) => line.targetId === "livro-a-pratica"),
        "the other material never lists the derived practice",
      );
    } finally {
      fixture.cleanup();
    }
  });

  it("never exposes keys, expected values or hidden cues", () => {
    const fixture = makeFixture();
    try {
      const view = history(fixture, { sourceId: SOURCE_ID });
      const serialized = JSON.stringify(view);

      assert.ok(!serialized.includes(SENTINELA_RESPOSTA), "the item key never leaves the evidence database");
      assert.ok(!serialized.includes("3.14159"), "the verifier's expected value is never printed");
      assert.ok(!serialized.includes(SENTINELA_ESCONDIDA), "the target's hidden cue is never printed");
      assert.ok(!serialized.includes("values_json"), "raw verifier payloads are not part of the view");
      assert.ok(
        view.attempts.some((line) => line.prompt === "Qual é o espaçamento entre os planos?"),
        "while the source is visible the learner sees the stored prompt",
      );
    } finally {
      fixture.cleanup();
    }
  });

  it("while the source is hidden reading prompts are replaced by the chapter label", () => {
    const fixture = makeFixture();
    try {
      const visible = history(fixture, { sourceId: SOURCE_ID });

      writeHarnessState(fixture.paths, "hidden");
      const hidden = history(fixture, { sourceId: SOURCE_ID });

      assert.equal(hidden.closed, true);
      assert.equal(
        hidden.attempts.find((line) => line.attemptId === "a-1")?.prompt,
        "pergunta do capítulo 1",
        "a chapter-1 reading item is named by its chapter",
      );
      assert.equal(
        hidden.attempts.find((line) => line.attemptId === "a-3")?.prompt,
        "pergunta do capítulo 2",
        "a chapter-2 reading item is named by its chapter",
      );
      assert.ok(
        !hidden.attempts.some((line) => line.prompt.includes("espaçamento")),
        "no stored prompt survives the closure",
      );
      assert.deepEqual(hidden.summary, visible.summary, "counts and accuracy stay");
      assert.deepEqual(
        hidden.attempts.map((line) => line.result),
        visible.attempts.map((line) => line.result),
        "results stay",
      );
      assert.deepEqual(
        hidden.attempts.map((line) => line.at),
        visible.attempts.map((line) => line.at),
        "dates stay",
      );
      assert.deepEqual(
        hidden.attempts.map((line) => line.diagnosisLabel),
        visible.attempts.map((line) => line.diagnosisLabel),
        "diagnoses stay, in pt-BR",
      );
      assert.ok(
        hidden.chapters.some((chapter) => chapter.ord === 2),
        "chapter titles are outline metadata and stay",
      );
    } finally {
      fixture.cleanup();
    }
  });

  it("pages with before and limit", () => {
    const fixture = makeFixture();
    try {
      const first = history(fixture, { sourceId: SOURCE_ID, limit: 2 });
      assert.deepEqual(
        first.sessions.map((session) => session.sessionId),
        ["sessao-derivada", "sessao-a2"],
        "the newest two sessions",
      );
      const cursor = first.next;
      assert.ok(cursor !== null, "a cursor points at the next page");
      assert.equal(cursor, "2026-12-03T10:00:00.000Z", "the oldest returned session dates the cursor");

      const second = history(fixture, { sourceId: SOURCE_ID, limit: 2, before: cursor });
      assert.deepEqual(
        second.sessions.map((session) => session.sessionId),
        ["sessao-a1"],
        "the page after the cursor",
      );
      assert.equal(second.next, null, "nothing remains");

      const chapter = history(fixture, { sourceId: SOURCE_ID, chapter: 2 });
      assert.deepEqual(
        chapter.sessions.map((session) => session.sessionId),
        ["sessao-a2"],
        "the chapter filter narrows the history",
      );
      assert.deepEqual(
        chapter.attempts.map((line) => line.attemptId),
        ["a-3"],
        "to that chapter's attempts",
      );
    } finally {
      fixture.cleanup();
    }
  });

  it("the Histórico tab groups sessions, filters by chapter and loads more", async () => {
    const fixture = makeFixture();
    try {
      const first = history(fixture, { sourceId: SOURCE_ID, limit: 2 });
      const dom = setup("#/biblioteca/livro-a");
      const library = await loadLibrary();
      const body = dom.document.createElement("div");

      library.renderLibrary(materialsView(), body, () => {}, {
        materialId: SOURCE_ID,
        history: first,
        loadHistory: async ({ before }: { before: string | null }) =>
          history(fixture, { sourceId: SOURCE_ID, limit: 2, ...(before === null ? {} : { before }) }),
      });

      const tab = allNodes(body).find((node) => node.tag === "button" && node.textContent === "Histórico");
      assert.ok(tab !== undefined, "the material page keeps the Histórico tab");
      tab.dispatchEvent({ type: "click" });

      assert.match(
        body.textContent,
        /3 sessões · 4 tentativas · 33% de acerto · 1 lacunas abertas/,
        "the summary sits at the top",
      );
      const groups = nodesWithClass(body, "library-history-session");
      assert.equal(groups.length, 2, "the first page groups two sessions");
      assert.ok(
        groups.every((group) => group.tag === "details" && group.open === false),
        "each session is collapsible and starts closed",
      );
      assert.equal(nodesWithClass(body, "library-history-attempt").length, 2, "attempts live inside their group");

      const filter = nodesWithClass(body, "library-history-chapter")[0];
      assert.ok(filter !== undefined, "the chapter filter exists");
      assert.ok(filter.textContent.includes("Capítulo 2"), "and offers the material's chapters");

      const more = allNodes(body).find((node) => node.tag === "button" && node.textContent === "carregar mais");
      assert.ok(more !== undefined, "the tab offers carregar mais");
      assert.equal(more.hidden, false, "the first page has a next cursor");
      more.dispatchEvent({ type: "click" });
      await new Promise((resolve) => setTimeout(resolve, 0));

      assert.equal(nodesWithClass(body, "library-history-session").length, 3, "the next page is appended");
      assert.equal(
        allNodes(body).find((node) => node.tag === "button" && node.textContent === "carregar mais")?.hidden,
        true,
        "and the button retires when nothing remains",
      );
    } finally {
      fixture.cleanup();
    }
  });
});
