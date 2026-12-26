/**
 * S-227 — Aprofundar in the V3.7 editorial look: plain words for what unlocks
 * a subject, no demo or front-matter subjects, action-led help text, tokens and
 * components from S-253/S-222, and the design rules.
 */
import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { before, describe, it } from "node:test";

import type { ExerciseState, SlotKind, Target } from "../../src/core/types.ts";
import { SqliteLearnerStore } from "../../src/state/learner-store.ts";
import { ensureProfile, profilePaths } from "../../src/state/profiles.ts";
import { type AprofundarView, SLOT_UNLOCK_PHRASES } from "../../web/views/aprofundar.ts";
import { loadView } from "../../web/views.ts";
import { createDom, type DomShim, installDom, type ShimElement } from "./dom-shim.ts";
import { assertDesignRules } from "./helpers/design-rules.ts";

interface AprofundarModule {
  renderAprofundar(view: unknown, body: ShimElement, onCommand: (command: string) => void, doc?: unknown): void;
}

const AREA_CSS = new URL("../../web/public/areas/aprofundar.css", import.meta.url);
const APP_CSS = new URL("../../web/public/app.css", import.meta.url);
const COMPONENTS_CSS = new URL("../../web/public/components.css", import.meta.url);
const PAGE_HREF = "http://127.0.0.1:9/?t=aprofundar-v36";
const NOW = "2026-12-14T10:00:00.000Z";

let dom: DomShim;
let aprofundarModule: AprofundarModule;

before(async () => {
  dom = createDom({ href: PAGE_HREF, hash: "#/aprofundar" });
  installDom(dom);
  aprofundarModule = (await import(
    new URL("../../web/public/areas/aprofundar.js", import.meta.url).href
  )) as AprofundarModule;
});

function target(targetId: string, overrides: Partial<Target> = {}): Target {
  return {
    targetId,
    statement: "Reconhecer os conceitos do capítulo 1: Movimento",
    domainId: "reading.generic",
    domainVersion: "1.0.0",
    retention: "fluente",
    requiredSlots: ["closed_production", "new_item_execution", "later_retrieval"],
    hiddenCues: [],
    publicParameters: { sourceId: "manual", chapterOrd: 1, category: "reconhecer", itemId: `${targetId}-1` },
    discipline: "Cristalografia",
    sourceIds: ["manual"],
    ...overrides,
  };
}

function exercise(sessionId: string, state: Target, slots: readonly SlotKind[]): ExerciseState {
  return {
    sessionId,
    target: state,
    phase: "ClosedAttempt",
    sourceVisibility: "hidden",
    hintLevel: "none",
    currentItem: { itemId: state.targetId, publicParameters: state.publicParameters, kind: "original" },
    attempts: [],
    slots: slots.map((slot) => ({
      targetId: state.targetId,
      slot,
      attemptId: `${sessionId}-${slot}`,
      filledAt: NOW,
    })),
    violations: [],
    lastDiagnosis: null,
    schedule: null,
    itemTainted: false,
    retrievalSessionId: null,
    rejectionStreak: 0,
    mode: "study",
    deadlineAt: null,
    submittedAt: null,
  };
}

function viewWithFilled(
  targets: readonly Target[],
  fills: ReadonlyArray<{ target: Target; slots: readonly SlotKind[] }>,
): AprofundarView {
  const dataDir = mkdtempSync(join(tmpdir(), "learning-os-s227-aprofundar-"));
  try {
    const paths = profilePaths(dataDir, "default");
    ensureProfile(paths);
    const learner = new SqliteLearnerStore(paths.learnerDb);
    try {
      for (const [index, entry] of fills.entries()) {
        learner.save(exercise(`s227-${index}`, entry.target, entry.slots));
      }
    } finally {
      learner.close();
    }
    return loadView(paths, "aprofundar", { catalog: { targets: [...targets], courses: [] } }) as AprofundarView;
  } finally {
    rmSync(dataDir, { recursive: true, force: true });
  }
}

function allNodes(root: ShimElement): ShimElement[] {
  return [root, ...root.children.flatMap((child) => allNodes(child))];
}

function buttonsByText(root: ShimElement, label: string): ShimElement[] {
  return allNodes(root).filter((node) => node.tag.toLowerCase() === "button" && node.textContent.trim() === label);
}

function fixtureView(): AprofundarView {
  return {
    area: "aprofundar",
    closed: false,
    exploring: true,
    selected: "bragg-2theta",
    subjects: [
      {
        targetId: "bragg-2theta",
        statement: "Difração de Bragg",
        discipline: "Cristalografia",
        unlocked: true,
        reason: null,
        filledSlots: ["closed_production", "new_item_execution"],
        missingSlots: [],
        comparisonOpen: true,
        sourceIds: ["manual"],
        actions: [
          { label: "comparar", command: "/deepen bragg-2theta" },
          { label: "status", command: "/deepen status bragg-2theta" },
        ],
      },
      {
        targetId: "cmp-locked",
        statement: "Lei de Bragg",
        discipline: "Cristalografia",
        unlocked: false,
        reason: "para liberar: acertar sem ajuda, com a fonte fechada. Ao completar, o assunto fica fluente.",
        filledSlots: [],
        missingSlots: ["closed_production"],
        comparisonOpen: false,
        sourceIds: ["manual"],
        actions: [{ label: "estudar", command: "/study cmp-locked" }],
      },
    ],
    sources: [
      {
        sourceId: "manual",
        title: "Manual de XRD",
        role: "base",
        label: "o livro que você estudou",
        inSynthesis: true,
      },
    ],
    candidates: [
      {
        candidateId: "cand-1",
        title: "Artigo sobre difração",
        mode: "suggest",
        status: "proposed",
      },
    ],
    synthesis: {
      synthesisId: "syn-1",
      version: 1,
      status: "draft",
      sourceIds: ["manual"],
      statementCount: 1,
      sections: [
        {
          kind: "common",
          label: "O que você já sabe",
          statements: [
            {
              claimId: "cmp-common-1",
              text: "A Lei de Bragg relaciona o ângulo com o espaçamento entre planos.",
              supportStatus: "common",
              flagged: false,
              locators: [{ sourceId: "manual", title: "Manual de XRD", locator: "p. 1" }],
            },
          ],
        },
        { kind: "added", label: "O que as outras fontes acrescentam", statements: [] },
        { kind: "divergence", label: "Onde as fontes divergem", statements: [] },
      ],
    },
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
}

function renderFixture(): { body: ShimElement; sent: string[] } {
  const body = dom.document.createElement("div");
  const sent: string[] = [];
  aprofundarModule.renderAprofundar(
    fixtureView(),
    body,
    (command) => {
      sent.push(command);
    },
    dom.document,
  );
  return { body, sent };
}

describe("S-227 — Aprofundar in the V3.7 look", () => {
  it("the area follows the V3.7 tokens: serif page title, hairline lists, at most one primary button per block", () => {
    const areaCss = readFileSync(AREA_CSS, "utf8");
    const appCss = readFileSync(APP_CSS, "utf8");
    const componentsCss = readFileSync(COMPONENTS_CSS, "utf8");

    assert.match(
      appCss,
      /header h1\s*\{[^}]*font-family:\s*var\(--font-serif\)/s,
      "the S-222 page header uses the serif title token",
    );
    assert.match(
      componentsCss,
      /\.rule-list\s*>\s*\*\s*\{[^}]*border-top:\s*1px solid var\(--rule\)/s,
      "hairline lists come from the S-253 component",
    );
    assert.doesNotMatch(areaCss, /#[0-9a-fA-F]{3,8}\b|rgba?\(|hsla?\(/u, "the area stylesheet has no raw colours");
    assert.doesNotMatch(
      areaCss,
      /font-family:|font-size:|color:|background:|border:/u,
      "the area stylesheet holds layout only; type and colours come from the tokens",
    );
    assert.match(areaCss, /var\(--space-/u, "the layout uses the spacing tokens");

    const { body } = renderFixture();
    const nodes = allNodes(body);
    const ruleLists = nodes.filter((node) => node.classList.contains("rule-list"));
    assert.ok(ruleLists.length >= 4, "subjects, sources, drafts and claims use hairline lists");
    assert.ok(
      nodes.some((node) => node.classList.contains("kicker")),
      "labels use the kicker component",
    );
    assert.ok(
      nodes.some((node) => node.classList.contains("card__title")),
      "section titles use the serif title component",
    );

    for (const section of body.children) {
      const primaries = allNodes(section).filter(
        (node) =>
          node.classList.contains("btn--primary") ||
          node.classList.contains("button--primary") ||
          (node.classList.contains("area-action") && node.classList.contains("primary")),
      );
      assert.ok(
        primaries.length <= 1,
        `section '${section.className}' has at most one primary button (${primaries.length})`,
      );
    }
  });

  it("a locked subject lists what unlocks it in plain words", () => {
    assert.deepEqual(SLOT_UNLOCK_PHRASES, {
      closed_production: "acertar sem ajuda, com a fonte fechada",
      distinction: "distinguir o conceito de um exemplo parecido",
      new_item_execution: "acertar um item novo do mesmo tipo",
      unlabelled_selection: "escolher o modelo certo sem rótulo",
      later_retrieval: "lembrar dias depois",
    });

    const locked = target("livro-cap2-aplicar", {
      statement: "Aplicar a Lei de Bragg a um novo cristal.",
      requiredSlots: ["closed_production", "new_item_execution", "unlabelled_selection", "later_retrieval"],
    });
    const view = viewWithFilled([locked], []);
    const subject = view.subjects.find((entry) => entry.targetId === locked.targetId);
    assert.ok(subject, "the locked subject is listed");
    assert.equal(subject.unlocked, false);
    assert.match(subject.reason ?? "", /^para liberar: /u);
    assert.match(subject.reason ?? "", /acertar sem ajuda, com a fonte fechada/u);
    assert.match(subject.reason ?? "", /acertar um item novo do mesmo tipo/u);
    assert.match(subject.reason ?? "", /escolher o modelo certo sem rótulo/u);
    assert.doesNotMatch(
      subject.reason ?? "",
      /closed_production|new_item_execution|later_retrieval|unlabelled_selection/u,
      "the lock reason never shows a slot code",
    );
    assert.ok(
      subject.actions.some((action) => action.command === `/study ${locked.targetId}`),
      "the locked subject offers /study for its target",
    );

    const body = dom.document.createElement("div");
    const sent: string[] = [];
    aprofundarModule.renderAprofundar(
      view,
      body,
      (command) => {
        sent.push(command);
      },
      dom.document,
    );
    const text = body.textContent;
    assert.match(text, /Para liberar: acertar sem ajuda e com a fonte fechada, depois um item novo do mesmo tipo\./u);
    assert.doesNotMatch(text, /fluente/iu, "the internal retention word never reaches the learner");
    assert.doesNotMatch(text, /closed_production|new_item_execution|later_retrieval|unlabelled_selection/u);
    assert.deepEqual(buttonsByText(body, "Comparar fontes"), [], "a locked subject offers no comparison");
    const study = buttonsByText(body, "Estudar este");
    assert.equal(study.length, 1, "the locked subject offers 'Estudar este'");
    study[0]?.dispatchEvent({ type: "click" });
    assert.deepEqual(sent, [`/study ${locked.targetId}`]);
  });

  it("no front-matter or demo target is a subject", () => {
    const lockedReal = target("livro-cap2-aplicar", {
      statement: "Aplicar os conceitos do capítulo 2: Forças",
      requiredSlots: ["closed_production"],
      publicParameters: { sourceId: "manual", chapterOrd: 2, category: "aplicar", itemId: "manual-cap2-1" },
    });
    const unlockedReal = target("livro-cap1-reconhecer", {
      statement: "Reconhecer os conceitos do capítulo 1: Movimento",
      requiredSlots: ["closed_production"],
    });
    const demo = target("ponder-bragg-2theta", {
      statement: "Aplicar a lei de Bragg",
      requiredSlots: ["closed_production"],
    });
    const frontMatter = target("mechanics-cap4-reconhecer", {
      statement: "Reconhecer os conceitos do capítulo 4: LIST OF EXAMPLES",
      requiredSlots: ["closed_production"],
      publicParameters: {
        sourceId: "an-introduction-to-mechanics",
        chapterOrd: 4,
        category: "reconhecer",
        itemId: "mechanics-cap4-1",
      },
    });

    const view = viewWithFilled(
      [lockedReal, demo, frontMatter, unlockedReal],
      [
        { target: unlockedReal, slots: ["closed_production"] },
        { target: demo, slots: ["closed_production"] },
        { target: frontMatter, slots: ["closed_production"] },
      ],
    );
    assert.deepEqual(
      view.subjects.map((subject) => subject.targetId),
      [unlockedReal.targetId, lockedReal.targetId],
      "only learner targets are subjects and unlocked ones come first",
    );
    assert.equal(view.selected, unlockedReal.targetId, "an unlocked real subject opens by default");
  });

  it("help text names actions, not slash commands", () => {
    const { body } = renderFixture();
    const text = body.textContent;
    assert.match(text, /o botão Voltar ao tutor encerra a conversa livre/u);
    assert.doesNotMatch(text, /(?:^|\s)\/[a-z][a-z0-9-]*/iu, "no slash command appears in help text");
    assert.doesNotMatch(text, /\bslot\b/iu, "no internal slot word appears in help text");

    const back = buttonsByText(body, "Voltar ao tutor");
    assert.equal(back.length, 1);
    assert.equal(back[0]?.getAttribute("data-command"), "explore stop", "the command stays on the control");
  });

  it("Aprofundar passes the design rules", () => {
    const { body } = renderFixture();
    assert.doesNotThrow(() => assertDesignRules(body, { area: "aprofundar" }));
  });
});
