/**
 * S-36 — pure tests of the UAT manifest, status rule, redaction, isolation and
 * report. No Pi, no model, no SQLite: this file is part of `npm test`.
 */
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { join } from "node:path";
import { describe, it } from "node:test";
import { fileURLToPath } from "node:url";
import { makeIsolatedDirs } from "../../scripts/uat/isolation.ts";
import { redact } from "../../scripts/uat/redact.ts";
import {
  buildReport,
  generateReport,
  type HumanAnswers,
  humanEvaluationStatus,
  humanItemsReport,
  overallHumanStatus,
  parseTap,
  renderMarkdown,
  reportExitCode,
  scenarioHumanAnswered,
  statusForScenario,
  type TestStatus,
} from "../../scripts/uat/report.ts";
import { buildChildEnv, resolveExitCode, summaryLine } from "../../scripts/uat/run-auto.ts";
import { HUMAN_ITEMS, SCENARIOS, type UatScenario } from "../../scripts/uat/scenarios.ts";
import { resolveDataDir } from "../../src/state/data-dir.ts";

function declaredTestNames(): Set<string> {
  const names = new Set<string>();
  const files: string[] = [];
  const collect = (dir: string): void => {
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      const path = join(dir, entry.name);
      if (entry.isDirectory()) collect(path);
      else if (entry.isFile() && entry.name.endsWith(".test.ts")) files.push(path);
    }
  };
  collect(fileURLToPath(new URL("../runtime", import.meta.url)));
  collect(fileURLToPath(new URL(".", import.meta.url)));

  for (const file of files) {
    const source = readFileSync(file, "utf8");
    for (const match of source.matchAll(/\bit\(\s*"((?:[^"\\]|\\.)*)"/g)) {
      const name = match[1]?.replace(/\\"/g, '"');
      if (name) names.add(name);
    }
  }
  return names;
}

function allPassed(scenario: UatScenario): Map<string, TestStatus> {
  return new Map(scenario.tests.map((name) => [name, "passed"]));
}

function answers(values: Readonly<Record<string, number>>): HumanAnswers {
  return Object.fromEntries(Object.entries(values).map(([id, nota]) => [id, { nota, obs: "ok" }]));
}

describe("S-36 UAT report — manifest, status, redaction, isolation", () => {
  it("every checklist step from 0 to 6 has at least one scenario in SCENARIOS", () => {
    for (const step of ["0", "1", "2", "3", "4", "5", "6"]) {
      assert.ok(
        SCENARIOS.some((scenario) => scenario.id === step || scenario.id.startsWith(`${step}.`)),
        `checklist step ${step} has a scenario`,
      );
    }
  });

  it("every test name in SCENARIOS is declared in tests/runtime or tests/uat", () => {
    const declared = declaredTestNames();
    for (const scenario of SCENARIOS) {
      for (const name of scenario.tests) {
        assert.ok(declared.has(name), `${scenario.id}: '${name}' is declared in tests/runtime or tests/uat`);
      }
    }
  });

  it("a skipped or missing mapped test makes the scenario bloqueado, never aprovado", () => {
    const scenario: UatScenario = { id: "x", title: "x", tests: ["passes", "optional"] };

    const skipped = new Map<string, TestStatus>([
      ["passes", "passed"],
      ["optional", "skipped"],
    ]);
    assert.equal(statusForScenario(scenario, skipped, true), "bloqueado");

    const missing = new Map<string, TestStatus>([["passes", "passed"]]);
    assert.equal(statusForScenario(scenario, missing, true), "bloqueado");

    const todo = new Map<string, TestStatus>([
      ["passes", "passed"],
      ["optional", "todo"],
    ]);
    assert.equal(statusForScenario(scenario, todo, true), "bloqueado");

    const cancelled = new Map<string, TestStatus>([
      ["passes", "passed"],
      ["optional", "cancelled"],
    ]);
    assert.equal(statusForScenario(scenario, cancelled, true), "bloqueado");

    const failed = new Map<string, TestStatus>([
      ["passes", "passed"],
      ["optional", "failed"],
    ]);
    assert.equal(statusForScenario(scenario, failed, true), "falhou");

    assert.equal(
      statusForScenario(
        scenario,
        new Map([
          ["passes", "passed"],
          ["optional", "passed"],
        ]),
        true,
      ),
      "aprovado",
    );

    // The TAP syntax is where "skipped" and "cancelled" come from.
    const tap = parseTap(
      ["ok 1 - passes", "ok 2 - optional # SKIP runtime disabled", "not ok 3 - cancelled # CANCELLED"].join("\n"),
    );
    assert.equal(tap.get("optional"), "skipped");
    assert.equal(tap.get("cancelled"), "cancelled");
  });

  it("a scenario with a human item is pendente_humano until human.json answers it", () => {
    const scenario = SCENARIOS.find((candidate) => candidate.human !== undefined);
    assert.ok(scenario, "the manifest has at least one human item");
    assert.ok(scenario.human, "the human item is named");

    const tap = allPassed(scenario);
    assert.equal(statusForScenario(scenario, tap, scenarioHumanAnswered(scenario, {}, false)), "pendente_humano");

    const answeredByScenario: HumanAnswers = { [scenario.id]: { nota: 4, obs: "ok" } };
    assert.equal(
      statusForScenario(scenario, tap, scenarioHumanAnswered(scenario, answeredByScenario, false)),
      "aprovado",
    );

    const answeredByItem: HumanAnswers = { [scenario.human]: { nota: 5 } };
    assert.equal(statusForScenario(scenario, tap, scenarioHumanAnswered(scenario, answeredByItem, false)), "aprovado");
  });

  it("the overall human UAT line stays pendente while any human item is unanswered", () => {
    const allButLast = answers({ H1: 4, H2: 5, H3: 4 });
    assert.equal(overallHumanStatus(allButLast, true), "pendente");

    const all = answers({
      H1: 4,
      H2: 5,
      H3: 4,
      H4: 5,
      H5: 3,
      H6: 4,
      H7: 4,
      H8: 4,
      H9: 4,
      H10: 4,
      H11: 4,
      H12: 4,
      H13: 4,
      H14: 4,
      H15: 4,
      H16: 4,
      H17: 4,
    });
    assert.equal(humanEvaluationStatus(all, true), "concluida");
    assert.equal(overallHumanStatus(all, true), "pendente", "scores alone never approve");
    assert.equal(overallHumanStatus(all, true, { resultado: "aprovado" }), "aprovado");

    // H1–H3 need the live transcripts of S-37, even when human.json has notes.
    assert.equal(overallHumanStatus(all, false), "pendente");
    assert.equal(humanItemsReport(all, false).find((item) => item.id === "H1")?.note, "rode `npm run uat:live`");

    const report = buildReport({ tap: new Map(), answers: allButLast, liveAvailable: true });
    assert.match(renderMarkdown(report), /UAT humana: pendente/);

    assert.deepEqual(
      HUMAN_ITEMS.map((item) => item.id),
      ["H1", "H2", "H3", "H4", "H5", "H6", "H7", "H8", "H9", "H10", "H11", "H12", "H13", "H14", "H15", "H16", "H17"],
      "the human block holds every item",
    );
  });

  it("the report lists H5 and stays pendente_humano until H5 is answered", () => {
    const h5 = HUMAN_ITEMS.find((item) => item.id === "H5");
    assert.ok(h5, "the human block lists H5");
    assert.equal(h5.title, "Um dia de estudo real com um PDF próprio no TUI");
    assert.equal(h5.requiresLive, false, "a real study day is read in the TUI, not in a uat:live transcript");

    const scenario = SCENARIOS.find((candidate) => candidate.id === "9.3");
    assert.ok(scenario, "the V2.1 checklist has its end-to-end study-day scenario");
    assert.equal(scenario.human, "H5", "a real day with the learner's own PDF closes the V2.1 report");

    // Every other human item is scored, H5 is not: the evaluation is still open.
    const withoutH5 = buildReport({
      tap: allPassed(scenario),
      answers: answers({ H1: 4, H2: 4, H3: 4, H4: 4 }),
      liveAvailable: true,
    });
    const item = withoutH5.human.find((candidate) => candidate.id === "H5");
    assert.ok(item);
    assert.equal(item.status, "pendente_humano");
    assert.equal(item.note, "preencha `uat-results/human.json`");
    assert.equal(withoutH5.humanEvaluation, "pendente");
    assert.equal(withoutH5.humanOverall, "pendente");
    assert.equal(
      statusForScenario(scenario, allPassed(scenario), scenarioHumanAnswered(scenario, answers({ H1: 4 }), true)),
      "pendente_humano",
    );
    assert.match(renderMarkdown(withoutH5), /\(H5\) Um dia de estudo real com um PDF próprio no TUI/);

    // Answering H5 completes the evaluation; approval still needs the decision.
    const withH5 = answers({
      H1: 4,
      H2: 4,
      H3: 4,
      H4: 4,
      H5: 4,
      H6: 4,
      H7: 4,
      H8: 4,
      H9: 4,
      H10: 4,
      H11: 4,
      H12: 4,
      H13: 4,
      H14: 4,
      H15: 4,
      H16: 4,
      H17: 4,
    });
    assert.equal(scenarioHumanAnswered(scenario, withH5, true), true);
    assert.equal(statusForScenario(scenario, allPassed(scenario), true), "aprovado");
    const complete = buildReport({ tap: allPassed(scenario), answers: withH5, liveAvailable: true });
    assert.equal(complete.humanEvaluation, "concluida");
    assert.equal(complete.humanOverall, "pendente", "scores alone never approve");
  });

  it("the report lists H6 and stays pendente_humano until H6 is answered", () => {
    const h6 = HUMAN_ITEMS.find((item) => item.id === "H6");
    assert.ok(h6, "the human block lists H6");
    assert.equal(h6.title, "Ciclo adaptativo com erros reais: lacuna, bloqueio, remediação e contestação");
    assert.equal(h6.requiresLive, false, "the adaptive cycle is read in the TUI, not in a uat:live transcript");

    const scenario = SCENARIOS.find((candidate) => candidate.id === "12.3");
    assert.ok(scenario, "the V2.2 checklist has its end-to-end adaptive-cycle scenario");
    assert.equal(scenario.human, "H6", "the adaptive cycle with real errors closes the V2.2 report");

    // Every other human item is scored, H6 is not: the evaluation is still open.
    const withoutH6 = buildReport({
      tap: allPassed(scenario),
      answers: answers({ H1: 4, H2: 4, H3: 4, H4: 4, H5: 4 }),
      liveAvailable: true,
    });
    const item = withoutH6.human.find((candidate) => candidate.id === "H6");
    assert.ok(item);
    assert.equal(item.status, "pendente_humano");
    assert.equal(item.note, "preencha `uat-results/human.json`");
    assert.equal(withoutH6.humanEvaluation, "pendente");
    assert.equal(withoutH6.humanOverall, "pendente");
    assert.equal(
      statusForScenario(scenario, allPassed(scenario), scenarioHumanAnswered(scenario, answers({ H1: 4 }), true)),
      "pendente_humano",
    );
    assert.match(renderMarkdown(withoutH6), /\(H6\) Ciclo adaptativo com erros reais/);

    // Answering H6 completes the evaluation; approval still needs the decision.
    const withH6 = answers({
      H1: 4,
      H2: 4,
      H3: 4,
      H4: 4,
      H5: 4,
      H6: 4,
      H7: 4,
      H8: 4,
      H9: 4,
      H10: 4,
      H11: 4,
      H12: 4,
      H13: 4,
      H14: 4,
      H15: 4,
      H16: 4,
      H17: 4,
    });
    assert.equal(scenarioHumanAnswered(scenario, withH6, true), true);
    assert.equal(statusForScenario(scenario, allPassed(scenario), true), "aprovado");
    const complete = buildReport({ tap: allPassed(scenario), answers: withH6, liveAvailable: true });
    assert.equal(complete.humanEvaluation, "concluida");
    assert.equal(complete.humanOverall, "pendente", "scores alone never approve");
  });

  it("the report lists H7 as requiring a live run and stays pendente_humano until H7 is answered", () => {
    const h7 = HUMAN_ITEMS.find((item) => item.id === "H7");
    assert.ok(h7, "the human block lists H7");
    assert.equal(
      h7.title,
      "Bancada real (Kimi K3, GLM e outro) e um dia de estudo com o roteamento escolhido e o orçamento padrão",
    );
    assert.equal(h7.requiresLive, true, "the real bakeoff is read in a uat:live transcript");

    const scenario = SCENARIOS.find((candidate) => candidate.id === "15.3");
    assert.ok(scenario, "the V2.3 checklist has its end-to-end budgeted-day scenario");
    assert.equal(scenario.human, "H7", "the real bakeoff and the budgeted day close the V2.3 report");

    // Every other human item is scored, H7 is not: the evaluation is still open.
    const withoutH7 = buildReport({
      tap: allPassed(scenario),
      answers: answers({ H1: 4, H2: 4, H3: 4, H4: 4, H5: 4, H6: 4 }),
      liveAvailable: true,
    });
    const item = withoutH7.human.find((candidate) => candidate.id === "H7");
    assert.ok(item);
    assert.equal(item.status, "pendente_humano");
    assert.equal(item.note, "rode `npm run uat:live`");
    assert.equal(withoutH7.humanEvaluation, "pendente");
    assert.equal(withoutH7.humanOverall, "pendente");
    assert.equal(
      statusForScenario(scenario, allPassed(scenario), scenarioHumanAnswered(scenario, answers({ H1: 4 }), true)),
      "pendente_humano",
    );
    assert.match(renderMarkdown(withoutH7), /\(H7\) Bancada real \(Kimi K3, GLM e outro\)/);

    // Without the live transcripts the answer alone never approves H7.
    const withH7 = answers({
      H1: 4,
      H2: 4,
      H3: 4,
      H4: 4,
      H5: 4,
      H6: 4,
      H7: 4,
      H8: 4,
      H9: 4,
      H10: 4,
      H11: 4,
      H12: 4,
      H13: 4,
      H14: 4,
      H15: 4,
      H16: 4,
      H17: 4,
    });
    assert.equal(scenarioHumanAnswered(scenario, withH7, false), false);
    assert.equal(scenarioHumanAnswered(scenario, withH7, true), true);
    assert.equal(statusForScenario(scenario, allPassed(scenario), true), "aprovado");
    const complete = buildReport({ tap: allPassed(scenario), answers: withH7, liveAvailable: true });
    assert.equal(complete.humanEvaluation, "concluida");
    assert.equal(complete.humanOverall, "pendente", "scores alone never approve");
  });

  it("the report lists H8 as requiring a live run and stays pendente_humano until H8 is answered", () => {
    const h8 = HUMAN_ITEMS.find((item) => item.id === "H8");
    assert.ok(h8, "the human block lists H8");
    assert.equal(h8.title, "Síntese real e resposta manuscrita real com GPT-6.1 Sol");
    assert.equal(h8.requiresLive, true, "the real synthesis and manuscript are read in a uat:live transcript");

    const scenario = SCENARIOS.find((candidate) => candidate.id === "17.3");
    assert.ok(scenario, "the V2.3.1 checklist has its end-to-end synthesis + scan scenario");
    assert.equal(scenario.human, "H8", "the real synthesis and handwritten answer close the V2.3.1 report");

    // Every other human item is scored, H8 is not: the evaluation is still open.
    const withoutH8 = buildReport({
      tap: allPassed(scenario),
      answers: answers({ H1: 4, H2: 4, H3: 4, H4: 4, H5: 4, H6: 4, H7: 4 }),
      liveAvailable: true,
    });
    const item = withoutH8.human.find((candidate) => candidate.id === "H8");
    assert.ok(item);
    assert.equal(item.status, "pendente_humano");
    assert.equal(item.note, "rode `npm run uat:live`");
    assert.equal(withoutH8.humanEvaluation, "pendente");
    assert.equal(withoutH8.humanOverall, "pendente");
    assert.equal(
      statusForScenario(scenario, allPassed(scenario), scenarioHumanAnswered(scenario, answers({ H1: 4 }), true)),
      "pendente_humano",
    );
    assert.match(renderMarkdown(withoutH8), /\(H8\) Síntese real e resposta manuscrita real com GPT-6\.1 Sol/);

    // Without the live transcripts the answer alone never approves H8.
    const withH8 = answers({
      H1: 4,
      H2: 4,
      H3: 4,
      H4: 4,
      H5: 4,
      H6: 4,
      H7: 4,
      H8: 4,
      H9: 4,
      H10: 4,
      H11: 4,
      H12: 4,
      H13: 4,
      H14: 4,
      H15: 4,
      H16: 4,
      H17: 4,
    });
    assert.equal(scenarioHumanAnswered(scenario, withH8, false), false);
    assert.equal(scenarioHumanAnswered(scenario, withH8, true), true);
    assert.equal(statusForScenario(scenario, allPassed(scenario), true), "aprovado");
    const complete = buildReport({ tap: allPassed(scenario), answers: withH8, liveAvailable: true });
    assert.equal(complete.humanEvaluation, "concluida");
    assert.equal(complete.humanOverall, "pendente", "scores alone never approve");
  });

  it("the report lists H9 and stays pendente_humano until H9 is answered", () => {
    const h9 = HUMAN_ITEMS.find((item) => item.id === "H9");
    assert.ok(h9, "the human block lists H9");
    assert.equal(h9.title, "Conectar o Google Agenda, sincronizar duas vezes sem duplicar, e um dia seguindo a rotina");
    assert.equal(h9.requiresLive, true, "the real connection and the routine day are read in a uat:live transcript");

    const scenario = SCENARIOS.find((candidate) => candidate.id === "18.7");
    assert.ok(scenario, "the V2.4 checklist has its end-to-end routine-day scenario");
    assert.equal(scenario.human, "H9", "the real Google connection and the routine day close the V2.4 report");

    // Every other human item is scored, H9 is not: the evaluation is still open.
    const withoutH9 = buildReport({
      tap: allPassed(scenario),
      answers: answers({ H1: 4, H2: 4, H3: 4, H4: 4, H5: 4, H6: 4, H7: 4, H8: 4 }),
      liveAvailable: true,
    });
    const item = withoutH9.human.find((candidate) => candidate.id === "H9");
    assert.ok(item);
    assert.equal(item.status, "pendente_humano");
    assert.equal(item.note, "rode `npm run uat:live`");
    assert.equal(withoutH9.humanEvaluation, "pendente");
    assert.equal(withoutH9.humanOverall, "pendente");
    assert.equal(
      statusForScenario(scenario, allPassed(scenario), scenarioHumanAnswered(scenario, answers({ H1: 4 }), true)),
      "pendente_humano",
    );
    assert.match(renderMarkdown(withoutH9), /\(H9\) Conectar o Google Agenda/);

    // Without the live transcripts the answer alone never approves H9.
    const withH9 = answers({
      H1: 4,
      H2: 4,
      H3: 4,
      H4: 4,
      H5: 4,
      H6: 4,
      H7: 4,
      H8: 4,
      H9: 4,
      H10: 4,
      H11: 4,
      H12: 4,
      H13: 4,
      H14: 4,
      H15: 4,
      H16: 4,
      H17: 4,
    });
    assert.equal(scenarioHumanAnswered(scenario, withH9, false), false);
    assert.equal(scenarioHumanAnswered(scenario, withH9, true), true);
    assert.equal(statusForScenario(scenario, allPassed(scenario), true), "aprovado");
    const complete = buildReport({ tap: allPassed(scenario), answers: withH9, liveAvailable: true });
    assert.equal(complete.humanEvaluation, "concluida");
    assert.equal(complete.humanOverall, "pendente", "scores alone never approve");
  });

  it("the report lists H10 and stays pendente_humano until H10 is answered", () => {
    const h10 = HUMAN_ITEMS.find((item) => item.id === "H10");
    assert.ok(h10, "the human block lists H10");
    assert.equal(h10.title, "Simulado real com um banco seu e uma investigação PBL completa");
    assert.equal(h10.requiresLive, true, "the real exam and the investigation are read in a uat:live transcript");

    const scenario = SCENARIOS.find((candidate) => candidate.id === "19.8");
    assert.ok(scenario, "the V2.5 checklist has its end-to-end exam + investigation scenario");
    assert.equal(scenario.human, "H10", "the real exam and the investigation close the V2.5 report");

    // Every other human item is scored, H10 is not: the evaluation is still open.
    const withoutH10 = buildReport({
      tap: allPassed(scenario),
      answers: answers({ H1: 4, H2: 4, H3: 4, H4: 4, H5: 4, H6: 4, H7: 4, H8: 4, H9: 4 }),
      liveAvailable: true,
    });
    const item = withoutH10.human.find((candidate) => candidate.id === "H10");
    assert.ok(item);
    assert.equal(item.status, "pendente_humano");
    assert.equal(item.note, "rode `npm run uat:live`");
    assert.equal(withoutH10.humanEvaluation, "pendente");
    assert.equal(withoutH10.humanOverall, "pendente");
    assert.equal(
      statusForScenario(scenario, allPassed(scenario), scenarioHumanAnswered(scenario, answers({ H1: 4 }), true)),
      "pendente_humano",
    );
    assert.match(renderMarkdown(withoutH10), /\(H10\) Simulado real com um banco seu/);

    // Without the live transcripts the answer alone never approves H10.
    const withH10 = answers({
      H1: 4,
      H2: 4,
      H3: 4,
      H4: 4,
      H5: 4,
      H6: 4,
      H7: 4,
      H8: 4,
      H9: 4,
      H10: 4,
      H11: 4,
      H12: 4,
      H13: 4,
      H14: 4,
      H15: 4,
      H16: 4,
      H17: 4,
    });
    assert.equal(scenarioHumanAnswered(scenario, withH10, false), false);
    assert.equal(scenarioHumanAnswered(scenario, withH10, true), true);
    assert.equal(statusForScenario(scenario, allPassed(scenario), true), "aprovado");
    const complete = buildReport({ tap: allPassed(scenario), answers: withH10, liveAvailable: true });
    assert.equal(complete.humanEvaluation, "concluida");
    assert.equal(complete.humanOverall, "pendente", "scores alone never approve");
  });

  it("the report lists H11 and stays pendente_humano until H11 is answered", () => {
    const h11 = HUMAN_ITEMS.find((item) => item.id === "H11");
    assert.ok(h11, "the human block lists H11");
    assert.equal(
      h11.title,
      "Um dia de estudo pela UI web, visualizador fechando com a fonte e scanner com a HP PSC 1510",
    );
    assert.equal(h11.requiresLive, true, "the real web day and the HP PSC 1510 scan are read in a uat:live transcript");

    const scenario = SCENARIOS.find((candidate) => candidate.id === "20.8");
    assert.ok(scenario, "trilha W has its end-to-end web-day scenario");
    assert.equal(scenario.human, "H11", "the real web day closes the trilha W report");

    // Every other human item is scored, H11 is not: the evaluation is still open.
    const withoutH11 = buildReport({
      tap: allPassed(scenario),
      answers: answers({ H1: 4, H2: 4, H3: 4, H4: 4, H5: 4, H6: 4, H7: 4, H8: 4, H9: 4, H10: 4 }),
      liveAvailable: true,
    });
    const item = withoutH11.human.find((candidate) => candidate.id === "H11");
    assert.ok(item);
    assert.equal(item.status, "pendente_humano");
    assert.equal(item.note, "rode `npm run uat:live`");
    assert.equal(withoutH11.humanEvaluation, "pendente");
    assert.equal(withoutH11.humanOverall, "pendente");
    assert.equal(
      statusForScenario(scenario, allPassed(scenario), scenarioHumanAnswered(scenario, answers({ H1: 4 }), true)),
      "pendente_humano",
    );
    assert.match(renderMarkdown(withoutH11), /\(H11\) Um dia de estudo pela UI web/);

    // Without the live transcripts the answer alone never approves H11.
    const withH11 = answers({
      H1: 4,
      H2: 4,
      H3: 4,
      H4: 4,
      H5: 4,
      H6: 4,
      H7: 4,
      H8: 4,
      H9: 4,
      H10: 4,
      H11: 4,
      H12: 4,
      H13: 4,
      H14: 4,
      H15: 4,
      H16: 4,
      H17: 4,
    });
    assert.equal(scenarioHumanAnswered(scenario, withH11, false), false);
    assert.equal(scenarioHumanAnswered(scenario, withH11, true), true);
    assert.equal(statusForScenario(scenario, allPassed(scenario), true), "aprovado");
    const complete = buildReport({ tap: allPassed(scenario), answers: withH11, liveAvailable: true });
    assert.equal(complete.humanEvaluation, "concluida");
    assert.equal(complete.humanOverall, "pendente", "scores alone never approve");
  });

  it("the report lists H12 and stays pendente_humano until H12 is answered", () => {
    const h12 = HUMAN_ITEMS.find((item) => item.id === "H12");
    assert.ok(h12, "the human block lists H12");
    assert.equal(
      h12.title,
      "Banco montado com /bank build de uma prova real, simulado pelo site com figura, histórico em Provas › Simulados, troca de modelo e chave em Configuração, retomada após fechar o terminal",
    );
    assert.equal(
      h12.requiresLive,
      true,
      "the real bank, the web simulation and the config change are read in a uat:live transcript",
    );

    // Every other human item is scored, H12 is not: the evaluation is still open.
    const withoutH12 = buildReport({
      tap: new Map(),
      answers: answers({ H1: 4, H2: 4, H3: 4, H4: 4, H5: 4, H6: 4, H7: 4, H8: 4, H9: 4, H10: 4, H11: 4 }),
      liveAvailable: true,
    });
    const item = withoutH12.human.find((candidate) => candidate.id === "H12");
    assert.ok(item);
    assert.equal(item.status, "pendente_humano");
    assert.equal(item.note, "rode `npm run uat:live`");
    assert.equal(withoutH12.humanEvaluation, "pendente");
    assert.equal(withoutH12.humanOverall, "pendente");
    assert.match(renderMarkdown(withoutH12), /\(H12\) Banco montado com \/bank build/);

    // Without the live transcripts the answer alone never approves H12.
    const withH12 = answers({
      H1: 4,
      H2: 4,
      H3: 4,
      H4: 4,
      H5: 4,
      H6: 4,
      H7: 4,
      H8: 4,
      H9: 4,
      H10: 4,
      H11: 4,
      H12: 4,
      H13: 4,
      H14: 4,
      H15: 4,
      H16: 4,
      H17: 4,
    });
    assert.equal(
      humanItemsReport(withH12, false).find((candidate) => candidate.id === "H12")?.status,
      "pendente_humano",
    );
    assert.equal(humanEvaluationStatus(withH12, true), "concluida");
    assert.equal(overallHumanStatus(withH12, true), "pendente", "scores alone never approve");
  });

  it("the report lists H13 and stays pendente_humano until H13 is answered", () => {
    const h13 = HUMAN_ITEMS.find((item) => item.id === "H13");
    assert.ok(h13, "the human block lists H13");
    assert.equal(
      h13.title,
      "Livro real importado, capítulos pela IA conferidos, itens de um capítulo gerados, estudo pelo site até a primeira pergunta e a tela de fim, treino diagnóstico de 10 questões do ENADE e regras da prova confirmadas",
    );
    assert.equal(h13.requiresLive, true, "the real book and the ENADE diagnostic are read in a uat:live transcript");

    // Every other human item is scored, H13 is not: the evaluation is still open.
    const withoutH13 = buildReport({
      tap: new Map(),
      answers: answers({
        H1: 4,
        H2: 4,
        H3: 4,
        H4: 4,
        H5: 4,
        H6: 4,
        H7: 4,
        H8: 4,
        H9: 4,
        H10: 4,
        H11: 4,
        H12: 4,
      }),
      liveAvailable: true,
    });
    const item = withoutH13.human.find((candidate) => candidate.id === "H13");
    assert.ok(item);
    assert.equal(item.status, "pendente_humano");
    assert.equal(item.note, "rode `npm run uat:live`");
    assert.equal(withoutH13.humanEvaluation, "pendente");
    assert.equal(withoutH13.humanOverall, "pendente");
    assert.match(renderMarkdown(withoutH13), /\(H13\) Livro real importado, capítulos pela IA conferidos/);

    // Without the live transcripts the answer alone never approves H13.
    const withH13 = answers({
      H1: 4,
      H2: 4,
      H3: 4,
      H4: 4,
      H5: 4,
      H6: 4,
      H7: 4,
      H8: 4,
      H9: 4,
      H10: 4,
      H11: 4,
      H12: 4,
      H13: 4,
      H14: 4,
      H15: 4,
      H16: 4,
      H17: 4,
    });
    assert.equal(
      humanItemsReport(withH13, false).find((candidate) => candidate.id === "H13")?.status,
      "pendente_humano",
    );
    assert.equal(humanEvaluationStatus(withH13, true), "concluida");
    assert.equal(overallHumanStatus(withH13, true), "pendente", "scores alone never approve");
  });

  it("the report lists H14 and stays pendente_humano until H14 is answered", () => {
    const h14 = HUMAN_ITEMS.find((item) => item.id === "H14");
    assert.ok(h14, "the human block lists H14");
    assert.equal(
      h14.title,
      "Estudo no PC, troca para o notebook pela pasta sincronizada e continuação do ponto exato; busca de fontes pelo Kimi com links que abrem; edital real virando concurso revisado; lembrete no calendário do celular",
    );
    assert.equal(h14.requiresLive, true, "the two-computer day is read in a uat:live transcript");

    // Every other human item is scored, H14 is not: the evaluation is still open.
    const withoutH14 = buildReport({
      tap: new Map(),
      answers: answers({
        H1: 4,
        H2: 4,
        H3: 4,
        H4: 4,
        H5: 4,
        H6: 4,
        H7: 4,
        H8: 4,
        H9: 4,
        H10: 4,
        H11: 4,
        H12: 4,
        H13: 4,
      }),
      liveAvailable: true,
    });
    const item = withoutH14.human.find((candidate) => candidate.id === "H14");
    assert.ok(item);
    assert.equal(item.status, "pendente_humano");
    assert.equal(item.note, "rode `npm run uat:live`");
    assert.equal(withoutH14.humanEvaluation, "pendente");
    assert.equal(withoutH14.humanOverall, "pendente");
    assert.match(renderMarkdown(withoutH14), /\(H14\) Estudo no PC, troca para o notebook/);

    // Without the live transcripts the answer alone never approves H14.
    const withH14 = answers({
      H1: 4,
      H2: 4,
      H3: 4,
      H4: 4,
      H5: 4,
      H6: 4,
      H7: 4,
      H8: 4,
      H9: 4,
      H10: 4,
      H11: 4,
      H12: 4,
      H13: 4,
      H14: 4,
      H15: 4,
      H16: 4,
      H17: 4,
    });
    assert.equal(
      humanItemsReport(withH14, false).find((candidate) => candidate.id === "H14")?.status,
      "pendente_humano",
    );
    assert.equal(humanEvaluationStatus(withH14, true), "concluida");
    assert.equal(overallHumanStatus(withH14, true), "pendente", "scores alone never approve");
  });

  it("H15 is listed and requires live", () => {
    const h15 = HUMAN_ITEMS.find((item) => item.id === "H15");
    assert.ok(h15, "the human block lists H15");
    assert.equal(
      h15.title,
      "Um dia de uso sem digitar / e sem abrir terminal: abrir pelo atalho, importar livro e prova arrastando, capítulos, perguntas, estudo, treino, .ics, backup, exportar para o notebook e encerrar pela bandeja",
    );
    assert.equal(h15.requiresLive, true, "the no-commands day is read in a uat:live transcript");

    // Without the live transcripts the answer alone never approves H15.
    const withoutH15 = buildReport({ tap: new Map(), answers: answers({ H1: 4 }), liveAvailable: true });
    const item = withoutH15.human.find((candidate) => candidate.id === "H15");
    assert.ok(item);
    assert.equal(item.status, "pendente_humano");
    assert.equal(item.note, "rode `npm run uat:live`");
    assert.equal(withoutH15.humanEvaluation, "pendente");
    assert.match(renderMarkdown(withoutH15), /\(H15\) Um dia de uso sem digitar/);

    const withH15 = answers({
      H1: 4,
      H2: 4,
      H3: 4,
      H4: 4,
      H5: 4,
      H6: 4,
      H7: 4,
      H8: 4,
      H9: 4,
      H10: 4,
      H11: 4,
      H12: 4,
      H13: 4,
      H14: 4,
      H15: 4,
      H16: 4,
      H17: 4,
    });
    assert.equal(
      humanItemsReport(withH15, false).find((candidate) => candidate.id === "H15")?.status,
      "pendente_humano",
    );
    assert.equal(humanEvaluationStatus(withH15, true), "concluida");
    assert.equal(overallHumanStatus(withH15, true), "pendente", "scores alone never approve");
  });

  it("H16 is listed and requires live", () => {
    const h16 = HUMAN_ITEMS.find((item) => item.id === "H16");
    assert.ok(h16, "the human block lists H16");
    assert.equal(
      h16.title,
      "Dois livros e um concurso no mesmo dia: estante, página de cada material, histórico separado, Estudar continua cada um do seu ponto, padrões básicos juntos em Progresso",
    );
    assert.equal(h16.requiresLive, true, "the two-books day is read in a uat:live transcript");

    // Without the live transcripts the answer alone never approves H16.
    const withoutH16 = buildReport({ tap: new Map(), answers: answers({ H1: 4 }), liveAvailable: true });
    const item = withoutH16.human.find((candidate) => candidate.id === "H16");
    assert.ok(item);
    assert.equal(item.status, "pendente_humano");
    assert.equal(item.note, "rode `npm run uat:live`");
    assert.equal(withoutH16.humanEvaluation, "pendente");
    assert.match(renderMarkdown(withoutH16), /\(H16\) Dois livros e um concurso no mesmo dia/);

    const withH16 = answers({
      H1: 4,
      H2: 4,
      H3: 4,
      H4: 4,
      H5: 4,
      H6: 4,
      H7: 4,
      H8: 4,
      H9: 4,
      H10: 4,
      H11: 4,
      H12: 4,
      H13: 4,
      H14: 4,
      H15: 4,
      H16: 4,
      H17: 4,
    });
    assert.equal(
      humanItemsReport(withH16, false).find((candidate) => candidate.id === "H16")?.status,
      "pendente_humano",
    );
    assert.equal(humanEvaluationStatus(withH16, true), "concluida");
    assert.equal(overallHumanStatus(withH16, true), "pendente", "scores alone never approve");
  });

  it("H17 is listed and requires live", () => {
    const h17 = HUMAN_ITEMS.find((item) => item.id === "H17");
    assert.ok(h17, "the human block lists H17");
    assert.equal(
      h17.title,
      "Um dia com a V3.6: cabeçalho de uma linha, Início com um próximo passo claro, Revisões e Percursos sem códigos, Configurações por seções com preço do modelo, treino parado suspenso sozinho, trocar de livro sem misturar a conversa",
    );
    assert.equal(h17.requiresLive, true, "the V3.6 day is read in a uat:live transcript");

    // Without the live transcripts the answer alone never approves H17.
    const withoutH17 = buildReport({ tap: new Map(), answers: answers({ H1: 4 }), liveAvailable: true });
    const item = withoutH17.human.find((candidate) => candidate.id === "H17");
    assert.ok(item);
    assert.equal(item.status, "pendente_humano");
    assert.equal(item.note, "rode `npm run uat:live`");
    assert.equal(withoutH17.humanEvaluation, "pendente");
    assert.match(renderMarkdown(withoutH17), /\(H17\) Um dia com a V3\.6/);

    const withH17 = answers({
      H1: 4,
      H2: 4,
      H3: 4,
      H4: 4,
      H5: 4,
      H6: 4,
      H7: 4,
      H8: 4,
      H9: 4,
      H10: 4,
      H11: 4,
      H12: 4,
      H13: 4,
      H14: 4,
      H15: 4,
      H16: 4,
      H17: 4,
    });
    assert.equal(
      humanItemsReport(withH17, false).find((candidate) => candidate.id === "H17")?.status,
      "pendente_humano",
    );
    assert.equal(humanEvaluationStatus(withH17, true), "concluida");
    assert.equal(overallHumanStatus(withH17, true), "pendente", "scores alone never approve");
  });

  it("a complete evaluation is not an approval: only an explicit human decision approves, whatever the scores", () => {
    const humanScenario = SCENARIOS.find((candidate) => candidate.human !== undefined);
    assert.ok(humanScenario?.human, "the manifest has a human scenario");
    const tap = new Map<string, TestStatus>(
      SCENARIOS.flatMap((scenario) => scenario.tests).map((name) => [name, "passed"]),
    );
    const statusOfHumanScenario = (report: ReturnType<typeof buildReport>): string | undefined =>
      report.scenarios.find((scenario) => scenario.id === humanScenario.id)?.status;

    // Every item scored 1/5: the evaluation is complete, the human UAT is still pendente.
    const worst = answers({
      H1: 1,
      H2: 1,
      H3: 1,
      H4: 1,
      H5: 1,
      H6: 1,
      H7: 1,
      H8: 1,
      H9: 1,
      H10: 1,
      H11: 1,
      H12: 1,
      H13: 1,
      H14: 1,
      H15: 1,
      H16: 1,
      H17: 1,
    });
    assert.equal(humanEvaluationStatus(worst, true), "concluida");
    assert.equal(overallHumanStatus(worst, true), "pendente");
    const undecided = buildReport({ tap, answers: worst, liveAvailable: true });
    assert.equal(undecided.humanEvaluation, "concluida");
    assert.equal(undecided.humanDecision, null);
    assert.equal(undecided.humanOverall, "pendente");
    assert.equal(statusOfHumanScenario(undecided), "pendente_humano", "a 1/5 never approves the scenario");
    assert.deepEqual(undecided.humanWarnings, [
      "H1: nota 1/5",
      "H2: nota 1/5",
      "H3: nota 1/5",
      "H4: nota 1/5",
      "H5: nota 1/5",
      "H6: nota 1/5",
      "H7: nota 1/5",
      "H8: nota 1/5",
      "H9: nota 1/5",
      "H10: nota 1/5",
      "H11: nota 1/5",
      "H12: nota 1/5",
      "H13: nota 1/5",
      "H14: nota 1/5",
      "H15: nota 1/5",
      "H16: nota 1/5",
      "H17: nota 1/5",
    ]);
    assert.match(renderMarkdown(undecided), /UAT humana: pendente/);
    assert.match(renderMarkdown(undecided), /notas não aprovam/);

    // 5/5 everywhere is not an approval either.
    const best = answers({
      H1: 5,
      H2: 5,
      H3: 5,
      H4: 5,
      H5: 5,
      H6: 5,
      H7: 5,
      H8: 5,
      H9: 5,
      H10: 5,
      H11: 5,
      H12: 5,
      H13: 5,
      H14: 5,
      H15: 5,
      H16: 5,
      H17: 5,
    });
    assert.equal(buildReport({ tap, answers: best, liveAvailable: true }).humanOverall, "pendente");

    // A recorded decision is what counts; it is shown next to the warnings, never derived from them.
    const approved = buildReport({
      tap,
      answers: worst,
      liveAvailable: true,
      decision: { resultado: "aprovado", obs: "aceito com ressalvas" },
    });
    assert.equal(approved.humanOverall, "aprovado");
    assert.equal(statusOfHumanScenario(approved), "aprovado");
    assert.ok(approved.humanWarnings.length > 0, "low scores stay visible beside the decision");
    assert.match(renderMarkdown(approved), /Decisão final \(humana\):\*\* aprovado/);

    const rejected = buildReport({ tap, answers: best, liveAvailable: true, decision: { resultado: "reprovado" } });
    assert.equal(rejected.humanOverall, "reprovado");
    assert.equal(statusOfHumanScenario(rejected), "falhou");
    assert.equal(reportExitCode(rejected), 1);

    // A decision written before the evaluation is complete is ignored.
    const early = buildReport({
      tap,
      answers: answers({ H1: 5 }),
      liveAvailable: true,
      decision: { resultado: "aprovado" },
    });
    assert.equal(early.humanEvaluation, "pendente");
    assert.equal(early.humanOverall, "pendente");
    assert.equal(statusOfHumanScenario(early), "pendente_humano");
    assert.match(renderMarkdown(early), /decisão registrada foi ignorada/);

    // Without the live transcripts H1-H3 stay pendente, so no decision can approve.
    assert.equal(overallHumanStatus(best, false, { resultado: "aprovado" }), "pendente");
  });

  it("human.json carries the decision under `decisao`; a bare score file never approves", () => {
    const dir = mkdtempSync(join(tmpdir(), "uat-human-"));
    try {
      const resultsDir = join(dir, "uat-results", "run");
      mkdirSync(join(resultsDir, "live"), { recursive: true });
      writeFileSync(join(resultsDir, "live", "transcript.md"), "# live\n", "utf8");
      writeFileSync(join(resultsDir, "meta.json"), JSON.stringify({ exitCode: 0 }), "utf8");
      writeFileSync(join(resultsDir, "tap.txt"), "", "utf8");
      const notes = {
        H1: { nota: 2 },
        H2: { nota: 2 },
        H3: { nota: 2 },
        H4: { nota: 2 },
        H5: { nota: 2 },
        H6: { nota: 2 },
        H7: { nota: 2 },
        H8: { nota: 2 },
        H9: { nota: 2 },
        H10: { nota: 2 },
        H11: { nota: 2 },
        H12: { nota: 2 },
        H13: { nota: 2 },
        H14: { nota: 2 },
        H15: { nota: 2 },
        H16: { nota: 2 },
        H17: { nota: 2 },
      };

      writeFileSync(join(dir, "uat-results", "human.json"), JSON.stringify(notes), "utf8");
      const scored = generateReport({ dir: resultsDir, cwd: dir, env: {} });
      assert.equal(scored.humanEvaluation, "concluida");
      assert.equal(scored.humanOverall, "pendente");

      writeFileSync(
        join(dir, "uat-results", "human.json"),
        JSON.stringify({ ...notes, decisao: { resultado: "aprovado", obs: "ok" } }),
        "utf8",
      );
      const decided = generateReport({ dir: resultsDir, cwd: dir, env: {} });
      assert.equal(decided.humanOverall, "aprovado");
      assert.deepEqual(decided.humanDecision, { resultado: "aprovado", obs: "ok" });

      writeFileSync(
        join(dir, "uat-results", "human.json"),
        JSON.stringify({ ...notes, decisao: { resultado: "talvez" } }),
        "utf8",
      );
      assert.equal(generateReport({ dir: resultsDir, cwd: dir, env: {} }).humanOverall, "pendente");
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("a non-zero exit code of the test subprocess fails uat:auto even when every mapped test passed", () => {
    const tap = new Map<string, TestStatus>(
      SCENARIOS.flatMap((scenario) => scenario.tests).map((name) => [name, "passed"]),
    );
    const clean = buildReport({ tap, meta: { exitCode: 1 } });
    assert.equal(
      clean.scenarios.filter((scenario) => scenario.status === "falhou" || scenario.status === "bloqueado").length,
      0,
      "the report alone sees no failure",
    );
    assert.equal(reportExitCode(clean), 0);

    assert.equal(resolveExitCode(0, clean), 0, "exit 0 and a clean report succeeds");
    assert.equal(resolveExitCode(1, clean), 1, "exit 1 fails despite a clean report");
    assert.equal(resolveExitCode(7, clean), 1, "any non-zero code fails");
    assert.equal(resolveExitCode(null, clean), 1, "a killed or unspawnable subprocess fails");

    const failed = buildReport({ tap: new Map() });
    assert.equal(resolveExitCode(0, failed), 1, "exit 0 with a failing report still fails");
  });

  it("the summary never says sem falhas when a test outside the scenarios failed or was cancelled", () => {
    const tap = new Map<string, TestStatus>(
      SCENARIOS.flatMap((scenario) => scenario.tests).map((name) => [name, "passed"]),
    );
    const clean = buildReport({ tap, meta: { exitCode: 1 } });
    const unmapped = "after new_item_execution is filled the model request carries no next_item_if_vary";
    const withCancelled = new Map<string, TestStatus>([...tap, [unmapped, "failed"]]);

    const line = summaryLine(clean, 1, withCancelled);
    assert.ok(!line.includes("sem falhas"), "a failing subprocess is never reported as sem falhas");
    assert.match(line, /NÃO aprovada/);
    assert.ok(line.includes(unmapped), "the failing test outside the scenarios is named");
    assert.match(summaryLine(clean, 0, tap), /^UAT automática sem falhas/);
  });

  it("redact removes env secrets and bearer tokens from logs and evidence", () => {
    // Fake secrets are assembled at runtime so the repository scanner never sees a literal key.
    const fakeKey = ["sk", "live", "abcdef1234567890"].join("-");
    const fakeToken = ["token", "value", "123456"].join("-");
    const fakePassword = ["hunter2", "hunter2"].join("");
    const env = {
      OPENAI_API_KEY: fakeKey,
      PROVIDER_TOKEN: fakeToken,
      LEARNOS_PASSWORD: fakePassword,
      PUBLIC_SETTING: "not-a-secret",
    };
    const text =
      `key=${fakeKey} bearer=Bearer ${["abc", "def", "ghi"].join(".")} provider=${fakeToken} ` +
      `password=${fakePassword} public=not-a-secret`;

    const redacted = redact(text, env);
    assert.ok(!redacted.includes(fakeKey), "the sk- key is gone");
    assert.ok(!redacted.includes(fakeToken), "the env token is gone");
    assert.ok(!redacted.includes(fakePassword), "the password is gone");
    assert.ok(!redacted.includes(`Bearer ${["abc", "def", "ghi"].join(".")}`), "the bearer token is gone");
    assert.ok(redacted.includes("[REDACTED]"), "the replacement marker is present");
    assert.ok(redacted.includes("not-a-secret"), "public values are untouched");
  });

  it("the subprocess env drops credentials and NODE_OPTIONS and keeps what the runtime tests need", () => {
    // Fake credentials are assembled at runtime so the repository scanner never sees a literal.
    const fake = (name: string): string => [name, "fake", "value", "0123456789"].join("-");
    const parent: NodeJS.ProcessEnv = {
      GH_TOKEN: fake("gh"),
      GITHUB_TOKEN: fake("github"),
      ANTHROPIC_API_KEY: fake("anthropic"),
      OPENAI_API_KEY: fake("openai"),
      OPENCODE_API_KEY: fake("opencode"),
      AWS_SECRET_ACCESS_KEY: fake("aws"),
      DB_PASSWORD: fake("db"),
      NODE_OPTIONS: "--require ./preload.js",
      LEARNING_OS_DATA_DIR: "/real/learner/data",
      PI_CODING_AGENT_DIR: "/real/home/.pi/agent",
      Path: "/usr/bin",
      SystemRoot: "C:/Windows",
      TEMP: "/tmp",
      HOME: "/home/learner",
      UNRELATED_SETTING: "dropped-too",
    };
    const child = buildChildEnv(parent, {
      dataDir: "/tmp/uat/data",
      agentDir: "/tmp/uat/agent",
      evidenceDir: "/tmp/uat/ev",
    });

    for (const name of [
      "GH_TOKEN",
      "GITHUB_TOKEN",
      "ANTHROPIC_API_KEY",
      "OPENAI_API_KEY",
      "OPENCODE_API_KEY",
      "AWS_SECRET_ACCESS_KEY",
      "DB_PASSWORD",
      "NODE_OPTIONS",
      "UNRELATED_SETTING",
    ]) {
      assert.equal(child[name], undefined, `${name} must not reach the subprocess`);
    }
    const serialised = JSON.stringify(child);
    for (const [name, value] of Object.entries(parent)) {
      if (/KEY|TOKEN|SECRET|PASSWORD/i.test(name)) assert.ok(!serialised.includes(value ?? ""), `${name} value leaked`);
    }

    assert.equal(child["Path"], "/usr/bin", "PATH keeps the parent's own spelling");
    assert.equal(child["SystemRoot"], "C:/Windows");
    assert.equal(child["TEMP"], "/tmp");
    assert.equal(child["HOME"], "/home/learner");
    assert.equal(child["LEARNING_OS_RUNTIME_TESTS"], "1");
    assert.equal(child["LEARNING_OS_DATA_DIR"], "/tmp/uat/data", "the isolated dir overrides the parent's");
    assert.equal(child["PI_CODING_AGENT_DIR"], "/tmp/uat/agent");
    assert.equal(child["LEARNING_OS_UAT_EVIDENCE"], "/tmp/uat/ev");
  });

  it("makeIsolatedDirs refuses the learner's real data dir and ~/.pi/agent", () => {
    assert.throws(
      () => makeIsolatedDirs({ ...process.env, LEARNING_OS_DATA_DIR: resolveDataDir({}) }),
      /learner data|outside/i,
    );
    assert.throws(
      () => makeIsolatedDirs({ ...process.env, PI_CODING_AGENT_DIR: join(homedir(), ".pi", "agent") }),
      /learner data|outside/i,
    );
    assert.throws(
      () => makeIsolatedDirs({ ...process.env, LEARNING_OS_DATA_DIR: join(homedir(), "learner-notes") }),
      /learner data|outside/i,
    );

    const clean = { ...process.env };
    delete clean.LEARNING_OS_DATA_DIR;
    delete clean.PI_CODING_AGENT_DIR;
    const dirs = makeIsolatedDirs(clean);
    try {
      const root = dirs.root;
      assert.ok(dirs.dataDir.startsWith(root), "the data dir is inside the temp root");
      assert.ok(dirs.agentDir.startsWith(root), "the agent dir is inside the temp root");
      assert.ok(root.startsWith(tmpdir()), "the temp root is under os.tmpdir()");
    } finally {
      rmSync(dirs.root, { recursive: true, force: true });
    }
  });
});
