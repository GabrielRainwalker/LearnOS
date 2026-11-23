/**
 * S-108 — the portfolio's reasoning profile is made of counts, nothing more.
 *
 * Every count is backed by ids of recorded events, and every label states an
 * observed event rather than a trait of the person. The blocklist is pinned
 * here so widening or narrowing it is a visible decision.
 */
import assert from "node:assert/strict";
import { describe, it } from "node:test";

import {
  assertNeutral,
  type HabitCount,
  habitCounts,
  hiddenCountIds,
  NEUTRALITY_BLOCKLIST,
  type PortfolioContest,
  type PortfolioInput,
} from "../../src/core/portfolio.ts";

const AT = "2026-11-23T12:00:00.000Z";

function entry(
  kind: PortfolioInput["investigations"][number]["entries"][number]["kind"],
  author: "learner" | "tutor",
  text: string,
): PortfolioInput["investigations"][number]["entries"][number] {
  return { kind, author, text, at: AT };
}

function investigation(
  investigationId: string,
  outcome: PortfolioInput["investigations"][number]["outcome"],
  kinds: Array<PortfolioInput["investigations"][number]["entries"][number]["kind"]>,
): PortfolioInput["investigations"][number] {
  return {
    investigationId,
    question: `Pergunta ${investigationId}`,
    outcome,
    createdAt: AT,
    closedAt: outcome === null ? null : AT,
    entries: kinds.map((kind) =>
      entry(
        kind,
        kind === "question" || kind === "first_solution" || kind === "revision" ? "learner" : "tutor",
        `${kind} ${investigationId}`,
      ),
    ),
  };
}

const INPUT: PortfolioInput = {
  investigations: [
    // First solution revised after critique: counts once per investigation.
    investigation("inv-a", "inconclusiva", [
      "question",
      "first_solution",
      "critique",
      "revision",
      "revision",
      "evaluation",
    ]),
    // A revision without a prior critique is not the observed habit.
    investigation("inv-b", "sustentada", ["question", "first_solution", "revision", "evaluation"]),
    // A critique without a revision is not the observed habit either.
    investigation("inv-c", "refutada", ["question", "first_solution", "critique", "evaluation"]),
    // A second inconclusive investigation, revised after critique.
    investigation("inv-d", "inconclusiva", ["question", "first_solution", "critique", "revision", "evaluation"]),
  ],
  attempts: [
    { attemptId: "a-1", diagnosis: "sem_modelo" },
    { attemptId: "a-2", diagnosis: "sem_execucao" },
    { attemptId: "a-3", diagnosis: "sem_modelo" },
    { attemptId: "a-4", diagnosis: null },
  ],
  contests: [
    { contestId: "c-1", outcome: "upheld" },
    { contestId: "c-2", outcome: "rejected" },
    { contestId: "c-3", outcome: "pending" },
  ],
};

function counts(): HabitCount[] {
  return habitCounts(INPUT);
}

function byId(countId: string): HabitCount {
  const count = counts().find((candidate) => candidate.countId === countId);
  assert.ok(count, `count '${countId}' is produced`);
  return count;
}

describe("S-108 — portfolio counts", () => {
  it("every count is backed by evidence ids from recorded events", () => {
    const recorded = new Set<string>([
      ...INPUT.investigations.map((item) => item.investigationId),
      ...INPUT.attempts.map((item) => item.attemptId),
      ...INPUT.contests.map((item) => item.contestId),
    ]);

    const produced = counts();
    assert.equal(new Set(produced.map((count) => count.countId)).size, produced.length, "count ids are unique");

    for (const count of produced) {
      assert.ok(Number.isInteger(count.value) && count.value >= 0, `${count.countId} has a whole, non-negative value`);
      assert.equal(count.evidence.length, count.value, `${count.countId}: one evidence id per observed event`);
      assert.equal(new Set(count.evidence).size, count.evidence.length, `${count.countId}: evidence ids are unique`);
      for (const id of count.evidence) assert.ok(recorded.has(id), `${count.countId}: '${id}' is a recorded event`);
    }

    assert.deepEqual(byId("revised-after-critique").evidence, ["inv-a", "inv-d"]);
    assert.deepEqual(byId("inconclusive-investigations").evidence, ["inv-a", "inv-d"]);
    assert.deepEqual(byId("diagnosis:sem_modelo").evidence, ["a-1", "a-3"]);
    assert.deepEqual(byId("diagnosis:sem_execucao").evidence, ["a-2"]);
    assert.deepEqual(byId("diagnosis:sem_acesso").evidence, []);
    assert.deepEqual(byId("diagnosis:sem_selecao").evidence, []);
    assert.deepEqual(byId("upheld-contests").evidence, ["c-1"], "a rejected or pending contest was not upheld");

    // A diagnosis with no recorded event keeps the count at zero, never hidden.
    assert.equal(byId("diagnosis:sem_acesso").value, 0);
  });

  it("labels are neutral; personal judgments are refused", () => {
    // The list is pinned: adding or removing a word is a deliberate change.
    assert.deepEqual(
      [...NEUTRALITY_BLOCKLIST],
      [
        "você é",
        "tu és",
        "tem dificuldade",
        "dificuldade em aprender",
        "preguiçoso",
        "preguiçosa",
        "preguiça",
        "inteligente",
        "burro",
        "burra",
        "incapaz",
        "desatento",
        "desatenta",
        "desorganizado",
        "desorganizada",
        "ansioso",
        "ansiosa",
        "fraco",
        "fraca",
        "não consegue",
        "sem jeito",
        "pouco esforçado",
        "pouco esforçada",
        "esforçado",
        "esforçada",
        "personalidade",
        "perfil psicológico",
        "trauma",
        "medo de",
      ],
    );

    for (const word of NEUTRALITY_BLOCKLIST) {
      assert.throws(() => assertNeutral(word), /recorded events/, `'${word}' judges the person`);
    }
    assert.throws(() => assertNeutral("PREGUIÇOSO"), /recorded events/, "the check ignores case");
    assert.throws(() => assertNeutral("  "), /recorded events/, "an empty label says nothing observable");

    for (const count of counts()) {
      assert.doesNotThrow(() => assertNeutral(count.label), `'${count.label}' is an observed event`);
    }
    assert.doesNotThrow(() => assertNeutral("primeiras soluções revisadas após crítica"));
  });

  it("a contested count is hidden while pending and stays hidden when upheld", () => {
    const contests: PortfolioContest[] = [
      { contestId: "p-1", countId: "inconclusive-investigations", outcome: "pending" },
    ];
    assert.deepEqual([...hiddenCountIds(contests)], ["inconclusive-investigations"]);

    // A rejected contest no longer hides the count.
    assert.deepEqual(
      [...hiddenCountIds([{ ...contests[0]!, outcome: "rejected" }])],
      [],
      "a rejected contest reveals the count again",
    );

    // An upheld contest hides it permanently, even after the decision.
    assert.deepEqual(
      [...hiddenCountIds([{ ...contests[0]!, outcome: "upheld" }])],
      ["inconclusive-investigations"],
      "an upheld contest keeps the count hidden",
    );
    assert.deepEqual(hiddenCountIds([]), new Set());
  });
});
