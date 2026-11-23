/**
 * S-106 — the investigation state machine is pure and small.
 *
 * The first solution is recorded, and frozen, before any critique; the
 * evaluation has exactly four outcomes, `inconclusiva` included; a revision is
 * a new entry and never an edit of an earlier one.
 */
import assert from "node:assert/strict";
import { describe, it } from "node:test";

import {
  allowedInvestigationActions,
  INVESTIGATION_OUTCOMES,
  type InvestigationEntry,
  type InvestigationSnapshot,
  isInvestigationOutcome,
  recordLearnerText,
  takeInvestigationAction,
} from "../../src/core/investigation.ts";

const AT = "2026-11-23T12:00:00.000Z";

function entry(
  kind: InvestigationEntry["kind"],
  author: InvestigationEntry["author"],
  text: string,
): InvestigationEntry {
  return { kind, author, text, at: AT };
}

function snapshot(
  phase: InvestigationSnapshot["phase"],
  entries: readonly InvestigationEntry[],
  outcome: InvestigationSnapshot["outcome"] = null,
): InvestigationSnapshot {
  return { phase, outcome, entries };
}

const QUESTION = entry("question", "learner", "Por que a difração de raios X depende do espaçamento?");
const FIRST_SOLUTION = entry("first_solution", "learner", "Porque a diferença de caminho muda a fase.");
const CRITIQUE = entry("critique", "tutor", "A diferença de caminho precisa aparecer na conta.");
const REVISION = entry("revision", "learner", "Δ = 2d senθ, então a condição é 2d senθ = nλ.");

describe("S-106 — investigation state machine", () => {
  it("critique is not allowed before the first solution is recorded", () => {
    assert.deepEqual(allowedInvestigationActions("formulate", false), ["ask_question", "close"]);
    assert.deepEqual(allowedInvestigationActions("first_solution", false), ["close"]);
    assert.ok(!allowedInvestigationActions("formulate", false).includes("critique"));
    assert.ok(!allowedInvestigationActions("first_solution", false).includes("critique"));

    const refused = takeInvestigationAction(snapshot("formulate", [QUESTION]), {
      action: "critique",
      text: "Sua solução está incompleta.",
      at: AT,
    });
    assert.equal(refused.ok, false);
    if (!refused.ok) assert.match(refused.errors.join(" "), /first solution/);

    // Once the learner's message is stored, critique becomes allowed.
    const stored = recordLearnerText(snapshot("formulate", [QUESTION]), FIRST_SOLUTION.text, AT);
    assert.equal(stored.ok, true);
    if (!stored.ok || stored.entry === null) return assert.fail("the first solution is recorded");
    assert.equal(stored.entry.kind, "first_solution");
    assert.equal(stored.entry.author, "learner");

    const after = snapshot(stored.phase, [QUESTION, stored.entry]);
    assert.deepEqual(allowedInvestigationActions(after.phase, true), [
      "critique",
      "request_revision",
      "evaluate",
      "close",
    ]);
    assert.equal(
      takeInvestigationAction(after, { action: "critique", text: "Falta a condição de Bragg.", at: AT }).ok,
      true,
    );
  });

  it("the evaluation accepts exactly the four outcomes, inconclusiva included", () => {
    assert.deepEqual([...INVESTIGATION_OUTCOMES], ["sustentada", "promissora", "refutada", "inconclusiva"]);

    const ready = snapshot("revision", [QUESTION, FIRST_SOLUTION, CRITIQUE, REVISION]);
    for (const outcome of INVESTIGATION_OUTCOMES) {
      assert.equal(isInvestigationOutcome(outcome), true);
      const decision = takeInvestigationAction(ready, {
        action: "evaluate",
        outcome,
        text: "A revisão responde à crítica.",
        at: AT,
      });
      assert.equal(decision.ok, true, `${outcome} is a legitimate evaluation`);
      if (decision.ok) {
        assert.equal(decision.outcome, outcome);
        assert.equal(decision.phase, "evaluation");
        assert.equal(decision.entry?.kind, "evaluation");
      }
    }
    assert.equal(isInvestigationOutcome("falhou"), false);

    const refused = takeInvestigationAction(ready, {
      action: "evaluate",
      outcome: "falhou" as never,
      text: "A revisão falhou.",
      at: AT,
    });
    assert.equal(refused.ok, false);
    if (!refused.ok) assert.match(refused.errors.join(" "), /sustentada, promissora, refutada, inconclusiva/);

    // `evaluate` needs a revision, unless the learner explicitly skips it.
    const noRevision = snapshot("critique", [QUESTION, FIRST_SOLUTION, CRITIQUE]);
    assert.equal(
      takeInvestigationAction(noRevision, { action: "evaluate", outcome: "inconclusiva", text: "…", at: AT }).ok,
      false,
    );
    assert.equal(
      takeInvestigationAction(noRevision, {
        action: "evaluate",
        outcome: "inconclusiva",
        text: "Não deu para concluir.",
        skipRevision: true,
        at: AT,
      }).ok,
      true,
    );

    // A critique is still required even when the revision is skipped.
    const noCritique = snapshot("critique", [QUESTION, FIRST_SOLUTION]);
    assert.equal(
      takeInvestigationAction(noCritique, {
        action: "evaluate",
        outcome: "inconclusiva",
        text: "…",
        skipRevision: true,
        at: AT,
      }).ok,
      false,
    );
  });

  it("revisions add entries and never edit earlier ones", () => {
    const entries: readonly InvestigationEntry[] = Object.freeze([QUESTION, FIRST_SOLUTION, CRITIQUE, REVISION]);
    const before = [...entries];
    const state = snapshot("revision", entries);

    const firstRevision = recordLearnerText(state, "Revisão 2: explicito o fator n.", AT);
    assert.equal(firstRevision.ok, true);
    if (!firstRevision.ok || firstRevision.entry === null) return assert.fail("a revision is an entry");
    assert.equal(firstRevision.entry.kind, "revision");
    assert.equal(firstRevision.entry.author, "learner");
    assert.equal(firstRevision.entry.text, "Revisão 2: explicito o fator n.");

    const afterFirst = snapshot(firstRevision.phase, [...entries, firstRevision.entry]);
    const secondRevision = recordLearnerText(afterFirst, "Revisão 3: confiro a ordem 1.", AT);
    assert.equal(secondRevision.ok, true);
    if (!secondRevision.ok || secondRevision.entry === null) return assert.fail("a revision is an entry");

    const afterSecond = [...entries, firstRevision.entry, secondRevision.entry];
    assert.deepEqual(afterSecond.slice(0, before.length), before, "earlier entries are untouched");
    assert.deepEqual(
      afterSecond.map((item) => item.kind),
      ["question", "first_solution", "critique", "revision", "revision", "revision"],
    );
    assert.equal(new Set(afterSecond.map((item) => item.text)).size, afterSecond.length, "every revision is a new row");

    // The first solution is immutable: a second one is refused.
    const repeated = recordLearnerText(snapshot("formulate", [QUESTION, FIRST_SOLUTION]), "outra solução", AT);
    assert.equal(repeated.ok, false);
  });
});
