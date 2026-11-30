/**
 * S-133 — the "Provas e concursos" views.
 *
 * The views open the profile databases read-only and mirror the stores'
 * listing shapes. The question browser carries statements, options and figure
 * ids, never the key (`question_keys`) or a rubric descriptor. While a
 * simulation is running the browser is refused with `simulado em andamento`, so
 * it cannot be used to look ahead in the bank. The performance tab is exactly
 * the S-120 summary that `/progress` prints.
 */
import assert from "node:assert/strict";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, it } from "node:test";

import { formatProgress, summarizeProgress } from "../../src/core/progress.ts";
import { SqliteEvidenceStore } from "../../src/state/evidence-store.ts";
import { SqliteLearnerStore } from "../../src/state/learner-store.ts";
import { ensureProfile, type ProfilePaths, profilePaths } from "../../src/state/profiles.ts";
import {
  loadView,
  type ProvasBancosView,
  type ProvasBancoView,
  type ProvasDesempenhoView,
  type ProvasPerfisView,
  type ProvasSimuladosView,
  type ProvasSimuladoView,
} from "../../web/views.ts";

/** A fake key; readable on purpose, never random-looking (S-133 notes). */
const SENTINEL_ANSWER = "GABARITO-SENTINELA-8271";
const BANK_ID = "enade-2026";
const PROFILE_ID = "enade-ecomp-2026";

interface Fixture {
  dataDir: string;
  paths: ProfilePaths;
  cleanup(): void;
}

function makeFixture(): Fixture {
  const dataDir = mkdtempSync(join(tmpdir(), "learning-os-provas-views-"));
  const paths = profilePaths(dataDir, "default");
  ensureProfile(paths);
  writeFileSync(join(dataDir, "active-profile"), "default\n", "utf8");

  const evidence = new SqliteEvidenceStore(paths.evidenceDb);
  try {
    evidence.addProfile({
      profileId: PROFILE_ID,
      title: "ENADE 2026 — Engenharia de Computação",
      board: "INEP/ENADE",
      year: 2026,
      durationMinutes: 240,
      optionsPerQuestion: 5,
      sections: [
        { id: "fg", label: "Formação Geral", kind: "multiple_choice", count: 2, skills: ["fg_formacao_geral"] },
        { id: "ce-obj", label: "Componente Específico", kind: "multiple_choice", count: 1 },
      ],
      knowledge: [
        { skill: "fg_formacao_geral", label: "Formação Geral" },
        { skill: "ce_redes", label: "Redes de computadores" },
      ],
      scoringNotes: "Nota final = 80% objetivas + 20% discursiva.",
    });
    evidence.addSource({
      sourceId: `bank:${BANK_ID}`,
      hash: "sha256:banco-enade",
      role: "exercise",
      authority: 1,
      lineage: "independent",
      title: "Banco ENADE 2026",
    });
    evidence.addBank({
      bankId: BANK_ID,
      origin: "official",
      board: "INEP/ENADE",
      year: 2026,
      questions: [
        {
          questionId: "q-1",
          statement: "No circuito da figura, qual é a corrente no resistor?",
          kind: "multiple_choice",
          options: ["1 A", "2 A", "3 A", "4 A", "5 A"],
          key: SENTINEL_ANSWER,
          skills: ["ce_redes", "fg_formacao_geral"],
          figures: [{ assetId: "fig-q1", caption: "Circuito da questão 1" }],
        },
        {
          questionId: "q-2",
          statement: "Qual é a unidade de capacitância no SI?",
          kind: "multiple_choice",
          options: ["farad", "henry", "tesla", "weber", "ohm"],
          key: "A",
          skills: ["ce_redes"],
        },
      ],
    });
    evidence.linkBank(PROFILE_ID, BANK_ID);
    evidence.addAsset({
      assetId: "fig-q1",
      figureClass: "original_source_figure",
      file: `banks/${BANK_ID}/q1-circuito.png`,
      sha256: "f".repeat(64),
      sourceId: `bank:${BANK_ID}`,
      locator: "questão q-1",
    });
  } finally {
    evidence.close();
  }

  const learner = new SqliteLearnerStore(paths.learnerDb);
  try {
    learner.recordExamResult({
      examId: "exam-old",
      bankId: BANK_ID,
      profileId: PROFILE_ID,
      startedAt: "2026-11-20T10:00:00.000Z",
      submittedAt: "2026-11-20T12:00:00.000Z",
      minutes: 120,
      n: 2,
      skillsFilter: null,
      correct: 1,
      total: 2,
      pending: 0,
      items: [
        {
          questionId: "q-1",
          kind: "multiple_choice",
          skills: ["ce_redes", "fg_formacao_geral"],
          answer: "A",
          outcome: "correct",
          rubricScore: null,
          rubricMax: null,
          seconds: 60,
          section: "ce-obj",
        },
        {
          questionId: "q-2",
          kind: "multiple_choice",
          skills: ["ce_redes"],
          answer: "B",
          outcome: "wrong",
          rubricScore: null,
          rubricMax: null,
          seconds: 60,
          section: "ce-obj",
        },
      ],
      reportText: "RELATÓRIO ANTIGO · 1/2",
    });
    learner.recordExamResult({
      examId: "exam-new",
      bankId: BANK_ID,
      profileId: PROFILE_ID,
      startedAt: "2026-11-22T10:00:00.000Z",
      submittedAt: "2026-11-22T12:30:00.000Z",
      minutes: 150,
      n: 2,
      skillsFilter: null,
      correct: 2,
      total: 2,
      pending: 0,
      items: [
        {
          questionId: "q-1",
          kind: "multiple_choice",
          skills: ["fg_formacao_geral"],
          answer: "B",
          outcome: "correct",
          rubricScore: null,
          rubricMax: null,
          seconds: 60,
          section: "fg",
        },
        {
          questionId: "q-2",
          kind: "multiple_choice",
          skills: ["ce_redes"],
          answer: "A",
          outcome: "correct",
          rubricScore: null,
          rubricMax: null,
          seconds: 60,
          section: "ce-obj",
        },
      ],
      reportText: "RELATÓRIO NOVO · 2/2",
    });
  } finally {
    learner.close();
  }

  return {
    dataDir,
    paths,
    cleanup(): void {
      rmSync(dataDir, { recursive: true, force: true });
    },
  };
}

function writeHarnessState(paths: ProfilePaths, sessionId: string | null, phase = "Intervene"): void {
  writeFileSync(
    join(paths.dir, ".web-state.json"),
    JSON.stringify({
      phase,
      sourceVisibility: "hidden",
      sessionId,
      targetId: "exam:banco",
      updatedAt: new Date().toISOString(),
    }),
    "utf8",
  );
}

/** An exam session is active while its mode is `exam_simulation` and it is unsubmitted. */
function startSimulation(paths: ProfilePaths, sessionId: string, submittedAt: string | null = null): void {
  const learner = new SqliteLearnerStore(paths.learnerDb);
  try {
    learner.save({
      sessionId,
      target: {
        targetId: "exam:banco",
        statement: "ENADE — 2 questões · 30 min",
        domainId: "exam",
        domainVersion: "1",
        retention: "descartar",
        requiredSlots: [],
        hiddenCues: [],
        publicParameters: {
          bankId: BANK_ID,
          seed: 1,
          n: 2,
          allowGenerated: true,
          startedAt: "2026-11-24T10:00:00.000Z",
          profileId: PROFILE_ID,
          questionIds: ["q-1", "q-2"],
          sections: { "q-1": "fg", "q-2": "ce-obj" },
        },
      },
      phase: "ClosedAttempt",
      sourceVisibility: "hidden",
      hintLevel: "none",
      currentItem: { itemId: "q-1", publicParameters: {}, kind: "original" },
      attempts: [],
      slots: [],
      violations: [],
      lastDiagnosis: null,
      schedule: null,
      itemTainted: false,
      retrievalSessionId: null,
      rejectionStreak: 0,
      mode: "exam_simulation",
      deadlineAt: "2026-11-24T10:30:00.000Z",
      submittedAt,
    });
  } finally {
    learner.close();
  }
}

describe("S-133 — Provas e concursos views", () => {
  it("the bank browser lists statements, options and figures but never a key", () => {
    const fixture = makeFixture();
    try {
      writeHarnessState(fixture.paths, null);
      const view = loadView(fixture.paths, "provas.banco", { id: BANK_ID }) as ProvasBancoView;

      assert.equal(view.area, "provas.banco");
      assert.equal(view.blocked, false);
      assert.equal(view.bank?.bankId, BANK_ID);
      assert.equal(view.questions.length, 2);
      const first = view.questions.find((question) => question.questionId === "q-1");
      assert.ok(first, "the first question is listed");
      assert.equal(first.statement, "No circuito da figura, qual é a corrente no resistor?");
      assert.deepEqual(first.options, ["1 A", "2 A", "3 A", "4 A", "5 A"]);
      assert.deepEqual(first.skills, ["ce_redes", "fg_formacao_geral"]);
      assert.deepEqual(
        first.figures.map((figure) => [figure.assetId, figure.caption]),
        [["fig-q1", "Circuito da questão 1"]],
      );

      const payload = JSON.stringify(view);
      assert.ok(!payload.includes(SENTINEL_ANSWER), "the key never reaches the browser");
      assert.ok(!payload.includes('"key"'), "the payload has no key field");
      assert.ok(!payload.includes("rubric"), "the browser carries no rubric descriptor");

      // The bank listing carries counts by kind and skill and the figure count.
      const banks = loadView(fixture.paths, "provas.bancos") as ProvasBancosView;
      const bank = banks.banks.find((entry) => entry.bankId === BANK_ID);
      assert.ok(bank, "the bank is listed");
      assert.equal(bank.origin, "official");
      assert.deepEqual(bank.stats.byKind, { multiple_choice: 2 });
      assert.deepEqual(bank.stats.bySkill, { ce_redes: 2, fg_formacao_geral: 1 });
      assert.equal(bank.stats.withFigures, 1);
      assert.equal(bank.stats.total, 2);
      assert.ok(!JSON.stringify(banks).includes(SENTINEL_ANSWER));
    } finally {
      fixture.cleanup();
    }
  });

  it("the profiles tab lists the edital and its linked banks", () => {
    const fixture = makeFixture();
    try {
      const view = loadView(fixture.paths, "provas.perfis") as ProvasPerfisView;
      const profile = view.profiles.find((entry) => entry.profileId === PROFILE_ID);
      assert.ok(profile, "the profile is listed");
      assert.equal(profile.board, "INEP/ENADE");
      assert.equal(profile.year, 2026);
      assert.equal(profile.durationMinutes, 240);
      assert.equal(profile.optionsPerQuestion, 5);
      assert.deepEqual(
        profile.sections.map((section) => [section.id, section.kind, section.count]),
        [
          ["fg", "multiple_choice", 2],
          ["ce-obj", "multiple_choice", 1],
        ],
      );
      assert.deepEqual(
        profile.knowledge.map((entry) => entry.skill),
        ["fg_formacao_geral", "ce_redes"],
      );
      assert.deepEqual(
        profile.banks.map((bank) => bank.bankId),
        [BANK_ID],
        "the bank linked to the profile belongs to it",
      );
    } finally {
      fixture.cleanup();
    }
  });

  it("the bank browser is refused during an active simulation", () => {
    const fixture = makeFixture();
    try {
      startSimulation(fixture.paths, "exam-active");
      writeHarnessState(fixture.paths, "exam-active", "ClosedAttempt");

      const blocked = loadView(fixture.paths, "provas.banco", { id: BANK_ID }) as ProvasBancoView;
      assert.equal(blocked.blocked, true);
      assert.equal(blocked.message, "simulado em andamento");
      assert.equal(blocked.questions.length, 0, "no statement is served while a simulation runs");
      const payload = JSON.stringify(blocked);
      assert.ok(!payload.includes("No circuito da figura"), "the statement is not leaked");
      assert.ok(!payload.includes("fig-q1"), "the figures are not leaked");

      // After submission the browser opens again: the report is the review path.
      startSimulation(fixture.paths, "exam-active", "2026-11-24T10:30:00.000Z");
      const open = loadView(fixture.paths, "provas.banco", { id: BANK_ID }) as ProvasBancoView;
      assert.equal(open.blocked, false);
      assert.equal(open.questions.length, 2);
    } finally {
      fixture.cleanup();
    }
  });

  it("the simulations tab lists stored results newest first and opens the stored report", () => {
    const fixture = makeFixture();
    try {
      const view = loadView(fixture.paths, "provas.simulados") as ProvasSimuladosView;
      assert.deepEqual(
        view.results.map((result) => result.examId),
        ["exam-new", "exam-old"],
        "newest submission first",
      );
      const newest = view.results[0];
      assert.ok(newest);
      assert.equal(newest.correct, 2);
      assert.equal(newest.total, 2);
      assert.ok(newest.actions.some((action) => action.command === "/exam report exam-new"));

      const detail = loadView(fixture.paths, "provas.simulado", { id: "exam-old" }) as ProvasSimuladoView;
      assert.equal(detail.examId, "exam-old");
      assert.equal(detail.result?.reportText, "RELATÓRIO ANTIGO · 1/2");
      assert.ok(detail.actions.some((action) => action.command === "/exam report exam-old"));
    } finally {
      fixture.cleanup();
    }
  });

  it("the performance tab shows the same numbers as /progress", () => {
    const fixture = makeFixture();
    try {
      const learner = new SqliteLearnerStore(fixture.paths.learnerDb);
      let summary: ReturnType<typeof summarizeProgress>;
      try {
        const results = learner
          .listExamResults()
          .map((entry) => learner.getExamResult(entry.examId))
          .filter((result): result is NonNullable<typeof result> => result !== null);
        summary = summarizeProgress(results, []);
      } finally {
        learner.close();
      }

      const view = loadView(fixture.paths, "provas.desempenho") as ProvasDesempenhoView;
      assert.equal(view.examCount, 2);
      assert.deepEqual(view.skills, summary.skills, "per-skill numbers match /progress");
      assert.deepEqual(view.banks, summary.banks, "per-bank numbers match /progress");
      assert.equal(view.text, formatProgress(summary));

      const networks = view.skills.find((skill) => skill.skill === "ce_redes");
      assert.ok(networks, "the skill is listed");
      assert.equal(networks.answered, 3, "q-1 and q-2 of the old exam and q-2 of the new one");
      assert.ok(view.banks.some((bank) => bank.bankId === BANK_ID && bank.exams === 2));
    } finally {
      fixture.cleanup();
    }
  });
});
