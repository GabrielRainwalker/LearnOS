/**
 * S-186 — the diagnostic training and the exam rules on screen.
 *
 * `exam.current` exposes a diagnostic session with its step and question; the
 * Estudar pin then offers the four diagnoses as plain-words buttons (one sends
 * `/exam confirm`, the others `/exam contest <diagnóstico>`). Visão geral lists
 * every rule with its origin and draft/confirmed status.
 */
import assert from "node:assert/strict";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, it } from "node:test";

import type { Diagnosis } from "../../src/core/types.ts";
import { SqliteEvidenceStore } from "../../src/state/evidence-store.ts";
import { SqliteLearnerStore } from "../../src/state/learner-store.ts";
import { ensureProfile, type ProfilePaths, profilePaths } from "../../src/state/profiles.ts";
import { type ConcursosVisaoView, type ExamCurrentView, loadView } from "../../web/views.ts";

/** Readable fakes; never random-looking (S-103/S-131 notes). */
const SENTINEL_ANSWER = "GABARITO-SENTINELA-1860";
const BANK_ID = "enade-ecomp-2019";
const PROFILE_ID = "enade-ecomp-2026";
const SESSION_ID = "diagnostic-session";
const SKILL = "ce_banco_dados";
const NOW = new Date("2026-12-09T15:00:00.000Z");

interface FakeClassList {
  add(name: string): void;
  remove(name: string): void;
  contains(name: string): boolean;
  toggle(name: string, force?: boolean): void;
}

interface FakeNode {
  tag: string;
  className: string;
  textContent: string;
  value: string;
  type: string;
  checked: boolean;
  hidden: boolean;
  attrs: Record<string, string>;
  children: FakeNode[];
  listeners: Record<string, ((event?: Record<string, unknown>) => void)[]>;
  classList: FakeClassList;
  append(...nodes: FakeNode[]): void;
  replaceChildren(...nodes: FakeNode[]): void;
  setAttribute(name: string, value: string): void;
  addEventListener(type: string, listener: (event?: Record<string, unknown>) => void): void;
  dispatch(type: string, event?: Record<string, unknown>): void;
}

interface FakeDocument {
  createElement(tag: string): FakeNode;
}

function fakeNode(tag: string): FakeNode {
  const node: FakeNode = {
    tag,
    className: "",
    textContent: "",
    value: "",
    type: "",
    checked: false,
    hidden: false,
    attrs: {},
    children: [],
    listeners: {},
    classList: {
      add(name: string): void {
        const names = new Set(node.className.split(/\s+/).filter((entry) => entry.length > 0));
        names.add(name);
        node.className = [...names].join(" ");
      },
      remove(name: string): void {
        node.className = node.className
          .split(/\s+/)
          .filter((entry) => entry.length > 0 && entry !== name)
          .join(" ");
      },
      contains(name: string): boolean {
        return node.className.split(/\s+/).includes(name);
      },
      toggle(name: string, force?: boolean): void {
        const present = node.classList.contains(name);
        const next = force === undefined ? !present : force;
        if (next) node.classList.add(name);
        else node.classList.remove(name);
      },
    },
    append(...nodes: FakeNode[]): void {
      node.children.push(...nodes);
    },
    replaceChildren(...nodes: FakeNode[]): void {
      node.children = nodes;
    },
    setAttribute(name: string, value: string): void {
      node.attrs[name] = value;
    },
    addEventListener(type: string, listener: (event?: Record<string, unknown>) => void): void {
      const list = node.listeners[type] ?? [];
      list.push(listener);
      node.listeners[type] = list;
    },
    dispatch(type: string, event: Record<string, unknown> = {}): void {
      for (const listener of node.listeners[type] ?? []) listener(event);
    },
  };
  return node;
}

function fakeDocument(): FakeDocument {
  return { createElement: (tag) => fakeNode(tag) };
}

function descendants(node: FakeNode, predicate: (candidate: FakeNode) => boolean): FakeNode[] {
  const found: FakeNode[] = [];
  for (const child of node.children) {
    if (predicate(child)) found.push(child);
    found.push(...descendants(child, predicate));
  }
  return found;
}

const ESTUDAR_URL = new URL("../../web/public/areas/estudar.js", import.meta.url).href;
const CONCURSOS_URL = new URL("../../web/public/areas/concursos.js", import.meta.url).href;

interface EstudarModule {
  DIAGNOSIS_LABELS: Record<Diagnosis, string>;
  diagnosisButtons(proposed: Diagnosis | null): { diagnosis: Diagnosis; label: string; command: string }[];
  renderDiagnosticPinned(
    view: Record<string, unknown>,
    container: FakeNode,
    documentRef: FakeDocument,
    onCommand: (command: string) => void,
  ): void;
}

interface ConcursosModule {
  renderConcursosView(
    view: Record<string, unknown>,
    body: FakeNode,
    actions: FakeNode,
    documentRef: FakeDocument,
    handlers: Record<string, unknown>,
  ): void;
}

async function loadEstudar(): Promise<EstudarModule> {
  return (await import(ESTUDAR_URL)) as EstudarModule;
}

async function loadConcursos(): Promise<ConcursosModule> {
  return (await import(CONCURSOS_URL)) as ConcursosModule;
}

interface Fixture {
  dataDir: string;
  paths: ProfilePaths;
  cleanup(): void;
}

function makeFixture(): Fixture {
  const dataDir = mkdtempSync(join(tmpdir(), "learning-os-s186-web-"));
  const paths = profilePaths(dataDir, "default");
  ensureProfile(paths);
  writeFileSync(join(dataDir, "active-profile"), "default\n", "utf8");

  const evidence = new SqliteEvidenceStore(paths.evidenceDb);
  try {
    evidence.addSource({
      sourceId: `bank:${BANK_ID}`,
      hash: "sha256:banco-enade-ecomp-2019",
      role: "exercise",
      authority: 1,
      lineage: "independent",
      title: "Banco ENADE Computação 2019",
    });
    evidence.addBank({
      bankId: BANK_ID,
      origin: "official",
      board: "INEP/ENADE",
      year: 2019,
      questions: [
        {
          questionId: "q-banco",
          statement: "Em um banco de dados relacional, o que a chave primária garante?",
          kind: "multiple_choice",
          options: ["unicidade da linha", "ausência de índices", "ordem física", "redundância"],
          key: SENTINEL_ANSWER,
          skills: [SKILL],
        },
        {
          questionId: "q-demux",
          statement: "Qual a função de um DEMUX?",
          kind: "multiple_choice",
          options: ["selecionar uma saída", "somar bits", "guardar estado", "converter tensão"],
          key: "A",
          skills: ["ce_circuitos"],
        },
      ],
    });
    evidence.addProfile({
      profileId: PROFILE_ID,
      title: "ENADE 2026 — Engenharia de Computação",
      board: "INEP/ENADE",
      year: 2026,
      durationMinutes: 240,
      optionsPerQuestion: 4,
      sections: [{ id: "ce-obj", label: "Componente Específico", kind: "multiple_choice", count: 10 }],
      knowledge: [{ skill: SKILL, label: "Banco de dados" }],
    });
    evidence.proposeExamRules([
      {
        profileId: PROFILE_ID,
        key: "optionsPerQuestion",
        value: 4,
        origin: { kind: "learner", ref: "a prova tem quatro alternativas" },
      },
      {
        profileId: PROFILE_ID,
        key: "wrongPenalty",
        value: 0.25,
        origin: { kind: "past_exam", ref: "ENADE 2019" },
      },
    ]);
    evidence.confirmExamRules(PROFILE_ID, ["optionsPerQuestion"]);
  } finally {
    evidence.close();
  }

  return {
    dataDir,
    paths,
    cleanup(): void {
      rmSync(dataDir, { recursive: true, force: true });
    },
  };
}

function writeHarnessState(paths: ProfilePaths): void {
  writeFileSync(
    join(paths.dir, ".web-state.json"),
    JSON.stringify({
      phase: "Diagnose",
      sourceVisibility: "hidden",
      sessionId: SESSION_ID,
      targetId: "diagnostic:banco",
      updatedAt: NOW.toISOString(),
    }),
    "utf8",
  );
}

interface DiagnosticSeed {
  phase: "ask" | "diagnose" | "remediate" | "retest";
  current: string | null;
  answered?: Record<string, boolean | null>;
  proposed?: Diagnosis;
  gaps?: { questionId: string; skill: string; diagnosis: Diagnosis }[];
}

function startDiagnostic(paths: ProfilePaths, seed: DiagnosticSeed): void {
  const learner = new SqliteLearnerStore(paths.learnerDb);
  try {
    learner.save({
      sessionId: SESSION_ID,
      target: {
        targetId: "diagnostic:banco",
        statement: "ENADE 2019 — treino diagnóstico · 2 questão(ões)",
        domainId: "exam",
        domainVersion: "1",
        retention: "descartar",
        requiredSlots: [],
        hiddenCues: [],
        publicParameters: {
          bankId: BANK_ID,
          seed: 1,
          n: 2,
          allowGenerated: false,
          startedAt: "2026-12-09T14:50:00.000Z",
          mode: "diagnostic",
          diagnostic: {
            drawn: ["q-banco", "q-demux"],
            answered: seed.answered ?? {},
            phase: seed.phase,
            current: seed.current,
            asked: seed.answered === undefined ? [] : Object.keys(seed.answered),
            gaps: (seed.gaps ?? []).map((gap) => ({
              ...gap,
              retestQuestionId: null,
              retestOk: null,
            })),
            ...(seed.proposed === undefined ? {} : { proposed: seed.proposed }),
          },
        },
      },
      phase: "Diagnose",
      sourceVisibility: "hidden",
      hintLevel: "none",
      currentItem: { itemId: seed.current ?? "q-banco", publicParameters: {}, kind: "original" },
      attempts: [],
      slots: [],
      violations: [],
      lastDiagnosis: null,
      schedule: null,
      itemTainted: false,
      retrievalSessionId: null,
      rejectionStreak: 0,
      mode: "diagnostic_training",
      deadlineAt: null,
      submittedAt: null,
    });
  } finally {
    learner.close();
  }
}

function current(paths: ProfilePaths): ExamCurrentView {
  return loadView(paths, "exam.current", { now: NOW }) as ExamCurrentView;
}

describe("S-186 — diagnostic training on the web", () => {
  it("exam.current exposes a diagnostic session with its step and question", () => {
    const fixture = makeFixture();
    try {
      writeHarnessState(fixture.paths);
      startDiagnostic(fixture.paths, { phase: "ask", current: "q-banco" });

      const view = current(fixture.paths);
      assert.equal(view.area, "exam.current");
      assert.equal(view.examId, SESSION_ID);
      assert.equal(view.mode, "diagnostic");
      assert.equal(view.step, "ask");
      assert.equal(view.index, 1);
      assert.equal(view.total, 2);
      assert.equal(view.kind, "multiple_choice");
      assert.equal(view.statement, "Em um banco de dados relacional, o que a chave primária garante?");
      assert.deepEqual(view.options, ["unicidade da linha", "ausência de índices", "ordem física", "redundância"]);
      assert.equal(view.skill, SKILL);
      assert.equal(view.deadlineAt, null, "the diagnostic training has no clock");
      assert.ok(!JSON.stringify(view).includes(SENTINEL_ANSWER), "the key never reaches the browser");
    } finally {
      fixture.cleanup();
    }
  });

  it("the diagnose step shows four diagnosis buttons that send confirm or contest", async () => {
    const fixture = makeFixture();
    try {
      writeHarnessState(fixture.paths);
      startDiagnostic(fixture.paths, {
        phase: "diagnose",
        current: "q-banco",
        answered: { "q-banco": false },
        proposed: "sem_modelo",
        gaps: [{ questionId: "q-banco", skill: SKILL, diagnosis: "sem_modelo" }],
      });

      const view = current(fixture.paths);
      assert.equal(view.mode, "diagnostic");
      assert.equal(view.step, "diagnose");
      assert.equal(view.diagnosis, "sem_modelo");

      const estudar = await loadEstudar();
      const documentRef = fakeDocument();
      const container = fakeNode("section");
      const sent: string[] = [];
      estudar.renderDiagnosticPinned(view as unknown as Record<string, unknown>, container, documentRef, (command) =>
        sent.push(command),
      );

      const buttons = descendants(container, (node) => node.tag === "button");
      assert.equal(buttons.length, 4, "one button per diagnosis");
      const labels = buttons.map((button) => button.textContent);
      assert.deepEqual(labels, [
        "não sabia o conceito",
        "não lembrei na hora",
        "sabia, errei a execução",
        "não reconheci o que a questão pedia",
      ]);

      for (const button of buttons) button.dispatch("click");
      assert.equal(sent.filter((command) => command === "/exam confirm").length, 1, "only the proposal confirms");
      assert.deepEqual(sent.filter((command) => command !== "/exam confirm").sort(), [
        "/exam contest sem_acesso",
        "/exam contest sem_execucao",
        "/exam contest sem_selecao",
      ]);
      assert.ok(sent.includes("/exam contest sem_selecao"), "the labels are the plain words, the command is the enum");
    } finally {
      fixture.cleanup();
    }
  });

  it("Visão geral lists each rule with origin and status", async () => {
    const fixture = makeFixture();
    try {
      const view = loadView(fixture.paths, "concursos.visao", { id: PROFILE_ID }) as ConcursosVisaoView;
      assert.equal(view.profile?.profileId, PROFILE_ID);
      assert.equal(view.rules.length, 2);

      const concursos = await loadConcursos();
      const documentRef = fakeDocument();
      const body = fakeNode("div");
      concursos.renderConcursosView(view as unknown as Record<string, unknown>, body, fakeNode("div"), documentRef, {
        onCommand: () => {},
        open: () => {},
      });

      const rows = descendants(body, (node) => node.className.split(/\s+/).includes("concurso-rule"));
      assert.equal(rows.length, 2, "one row per rule");

      const textOf = (node: FakeNode): string =>
        [node.textContent, ...node.children.map(textOf)].join(" ").replace(/\s+/g, " ").trim();

      const coordinates = rows.find((row) => textOf(row).includes("optionsPerQuestion"));
      assert.ok(coordinates, "the confirmed rule has a row");
      assert.match(textOf(coordinates), /a prova tem quatro alternativas/, "the learner's own words are the origin");
      assert.match(textOf(coordinates), /confirmada/, "the confirmed badge");

      const penalty = rows.find((row) => textOf(row).includes("wrongPenalty"));
      assert.ok(penalty, "the draft rule has a row");
      assert.match(textOf(penalty), /provas ENADE 2019/, "a past-exam origin names the exams");
      assert.match(textOf(penalty), /rascunho/, "the draft badge");
      assert.ok(
        descendants(penalty, (node) => node.tag === "button" || node.attrs["role"] === "switch").length > 0,
        "a draft offers the confirm control",
      );
    } finally {
      fixture.cleanup();
    }
  });
});
