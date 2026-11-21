/**
 * S-79 — derivation pack: the learner reconstructs a deduction in ordered
 * steps, the verifier accepts equivalent spellings and reports exactly the
 * failed and the missing steps, never why nor what the expected step is.
 *
 * Oracle: docs/specs/S-79.md.
 */
import assert from "node:assert/strict";
import { describe, it } from "node:test";

import { leaksHiddenCue, normalizeForCues } from "../../src/core/tutor-turn.ts";
import { ACTION_KINDS, HINT_LEVELS, type Target } from "../../src/core/types.ts";
import { loadCatalog } from "../../src/packs/catalog.ts";
import {
  acceptedSteps,
  contradictsItem,
  DERIVATION_HIDDEN_CUES,
  DERIVATION_ID,
  DERIVATION_KINDS,
  DERIVATION_VERSION,
  derivationPack,
  parseSubmission,
  readParameters,
  varyItem,
} from "../../src/packs/derivation/index.ts";

const target: Target = {
  targetId: "bragg-derivation",
  statement: "Reconstrua a dedução da Lei de Bragg em passos numerados, com a fonte fechada.",
  domainId: DERIVATION_ID,
  domainVersion: DERIVATION_VERSION,
  retention: "fluente",
  requiredSlots: derivationPack.defaultSlots("fluente"),
  hiddenCues: DERIVATION_HIDDEN_CUES,
  publicParameters: { derive: "bragg-condition", steps: 3 },
};

function item(derive: (typeof DERIVATION_KINDS)[number]): Target {
  return { ...target, publicParameters: { derive, steps: 3 } };
}

function numbered(steps: readonly string[]): string {
  return steps.map((step, index) => `${index + 1}. ${step}`).join("\n");
}

/** Every accepted form and every normalized right-hand cue of every step. */
function stepContent(): string[] {
  const content: string[] = [];
  for (const kind of DERIVATION_KINDS) {
    for (const forms of acceptedSteps(kind)) {
      for (const form of forms) content.push(normalizeForCues(form));
    }
  }
  return [...new Set(content), ...DERIVATION_HIDDEN_CUES];
}

describe("S-79 — derivation.bragg pack", () => {
  it("accepts a correct derivation written with sin, sen, spaces or swapped sides", () => {
    const bragg = parseSubmission(
      [
        "Segue a dedução, com a fonte fechada.",
        "1. diferença de percurso = 2 d sin θ",
        "2) interferência construtiva ⇔ diferença de percurso = n λ",
        "Passo 3: n λ = 2 d sen θ",
      ].join("\n"),
    );
    assert.equal(bragg.formatError, null);
    const braggVerification = derivationPack.verify(target, bragg.values);
    assert.equal(braggVerification.ok, true);
    assert.deepEqual(braggVerification.failedFields, []);

    const dSpacing = parseSubmission(numbered(["2d sinθ = nλ", "d sen θ = nλ/2", "d = nλ/(2senθ)"]));
    assert.equal(derivationPack.verify(item("d-spacing"), dSpacing.values).ok, true);

    const angle = parseSubmission(numbered(["2 d sen θ = n λ", "sen θ = nλ/2d", "θ = arcsen(nλ/(2d))"]));
    assert.equal(derivationPack.verify(item("angle"), angle.values).ok, true);
  });

  it("reports exactly the failed and the missing steps, in order", () => {
    const partial = parseSubmission(
      ["1. diferença de percurso = 2 d sen θ", "2. interferência destrutiva = 0"].join("\n"),
    );
    assert.equal(partial.formatError, null);
    const partialVerification = derivationPack.verify(target, partial.values);
    assert.equal(partialVerification.ok, false);
    assert.deepEqual(partialVerification.failedFields, ["step_2", "step_3"], "the missing step 3 fails");
    assert.deepEqual(
      partialVerification.fields.map((field) => field.field),
      ["step_1", "step_2", "step_3"],
      "fields are numbered in order",
    );

    // The same steps out of order still report numeric order, not submission order.
    const shuffled = parseSubmission(
      ["3. 2 d sen θ = n λ", "1. diferença de percurso = 2 d sen θ", "2. interferência destrutiva = 0"].join("\n"),
    );
    const shuffledVerification = derivationPack.verify(target, shuffled.values);
    assert.deepEqual(shuffledVerification.failedFields, ["step_2"]);
    assert.deepEqual(
      shuffledVerification.fields.map((field) => field.field),
      ["step_1", "step_2", "step_3"],
    );
    assert.equal(shuffledVerification.fields[2]?.ok, true, "step 3 is accepted even when written first");
  });

  it("parseSubmission reads numbered steps in the accepted formats and ignores other lines", () => {
    const parsed = parseSubmission(
      [
        "Dedução:",
        "1. diferença de percurso = 2 d sen θ",
        "2) interferência construtiva ⇔ diferença de percurso = n λ",
        "PASSO 3: 2 d sen θ = n λ",
        "2 d sen θ = n λ",
        "observação fora dos passos",
      ].join("\n"),
    );
    assert.equal(parsed.formatError, null);
    assert.deepEqual(parsed.values, {
      step_1: "diferença de percurso = 2 d sen θ",
      step_2: "interferência construtiva ⇔ diferença de percurso = n λ",
      step_3: "2 d sen θ = n λ",
    });

    const empty = parseSubmission("sem passos numerados");
    assert.notEqual(empty.formatError, null);
    assert.deepEqual(empty.values, {});
  });

  it("varyItem cycles the three derivation kinds", () => {
    for (const base of DERIVATION_KINDS) {
      const seen = new Set<string>();
      for (let seed = 0; seed < 6; seed++) {
        const varied = varyItem({ derive: base, steps: 3 }, seed);
        const parameters = readParameters(varied.publicParameters);
        assert.equal(parameters.steps, 3, "the step count is kept");
        assert.ok(DERIVATION_KINDS.includes(parameters.derive));
        assert.notEqual(parameters.derive, base, "a varied item never repeats the current kind");
        seen.add(parameters.derive);
        assert.deepEqual(varyItem({ derive: base, steps: 3 }, seed), varied, "deterministic for the same seed");
      }
      assert.deepEqual(
        [...seen].sort(),
        DERIVATION_KINDS.filter((kind) => kind !== base).sort(),
        "both other kinds are reachable",
      );
    }
  });

  it("no canonical instruction and no catalog field contains a step's content", () => {
    for (const action of ACTION_KINDS) {
      for (const hint of HINT_LEVELS) {
        const instruction = derivationPack.canonicalInstruction(action, hint);
        assert.equal(
          leaksHiddenCue(instruction, DERIVATION_HIDDEN_CUES),
          null,
          `${action}/${hint} leaks a hidden cue: ${instruction}`,
        );
        const normalized = normalizeForCues(instruction);
        for (const content of stepContent()) {
          assert.equal(
            normalized.includes(content),
            false,
            `${action}/${hint} contains a step's content '${content}': ${instruction}`,
          );
        }
      }
    }

    const { targets } = loadCatalog(DERIVATION_ID);
    assert.equal(targets.length, 1, "the pack has one catalog target");
    const catalogTarget = targets[0];
    assert.ok(catalogTarget, "the bragg-derivation target is in the catalog");
    assert.equal(catalogTarget.targetId, "bragg-derivation");
    assert.equal(catalogTarget.retention, "fluente");
    assert.equal(catalogTarget.discipline, "Cristalografia");
    assert.deepEqual(catalogTarget.skills, ["bragg-law", "derivation-reasoning"]);
    assert.deepEqual(catalogTarget.deps, []);
    assert.deepEqual(
      catalogTarget.hiddenCues,
      DERIVATION_HIDDEN_CUES,
      "hiddenCues is the leak registry: the normalized right-hand form of every step",
    );

    // hiddenCues is deliberately the leak list; every other field is visible to
    // the tutor and must stay free of step content.
    const visible = {
      targetId: catalogTarget.targetId,
      statement: catalogTarget.statement,
      domainId: catalogTarget.domainId,
      domainVersion: catalogTarget.domainVersion,
      retention: catalogTarget.retention,
      requiredSlots: catalogTarget.requiredSlots,
      discipline: catalogTarget.discipline,
      skills: catalogTarget.skills,
      deps: catalogTarget.deps,
      publicParameters: catalogTarget.publicParameters,
    };
    const text = normalizeForCues(JSON.stringify(visible));
    for (const content of stepContent()) {
      assert.equal(text.includes(content), false, `a visible catalog field contains a step's content '${content}'`);
    }
  });

  it("contradictsItem refuses a kind the item does not have", () => {
    const dSpacing = item("d-spacing").publicParameters;
    assert.notEqual(contradictsItem("Resolva o item para θ com a fonte fechada.", dSpacing), null);
    assert.notEqual(contradictsItem("Deduza a condição de Bragg para este item.", dSpacing), null);
    assert.equal(contradictsItem("Resolva o item para d com a fonte fechada.", dSpacing), null);
    assert.equal(contradictsItem("Resolva o novo item com a fonte fechada.", dSpacing), null);

    const angle = item("angle").publicParameters;
    assert.notEqual(contradictsItem("Resolva o item para d com a fonte fechada.", angle), null);
    assert.equal(contradictsItem("Resolva o item para θ com a fonte fechada.", angle), null);
  });
});
