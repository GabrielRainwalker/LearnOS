/**
 * S-52 — hidden-cue matching ignores spacing and notation (live L2 run 2).
 *
 * The tutor's `vary` restated the source's two formulas while the source was
 * hidden; the substring check passed because `h²+k²+l²` had no spaces and the
 * formula had been rearranged to `nλ/(2d)`. Text and cues are now compared
 * after NFKC, lower case, `^2` → `2`, `sin` → `sen`, and removal of whitespace
 * and the multiplication signs. The phase gate is unchanged.
 */
import assert from "node:assert/strict";
import { describe, it } from "node:test";

import { type Clock, Harness, MemoryStore, type TurnDecision } from "../../src/core/controller.ts";
import { leaksHiddenCue, normalizeForCues } from "../../src/core/tutor-turn.ts";
import type { Target } from "../../src/core/types.ts";
import { loadCatalog } from "../../src/packs/catalog.ts";
import { crystallographyPack } from "../../src/packs/crystallography/index.ts";

let tick = 0;
const clock: Clock = { now: () => new Date(Date.UTC(2026, 10, 16, 12, 0, tick++)), id: () => `id-${tick++}` };

/** The catalog target carries the real cues, including the two added by S-52. */
function catalogTarget(targetId = "ponder-bragg-2theta"): Target {
  const { targets } = loadCatalog(crystallographyPack.id);
  const target = targets.find((candidate) => candidate.targetId === targetId);
  assert.ok(target, `${targetId} is in the crystallography catalog`);
  return target;
}

const WRONG = "d = 0.2087; theta = 21.68; 2theta = 41.361";

/** begin → read → attempt: the source is closed and the target item is bound. */
function startClosedAttempt(target: Target = catalogTarget()): Harness {
  const h = Harness.begin(crystallographyPack, new MemoryStore(), `s-${tick}`, target, clock);
  assert.equal(
    h.acceptTurn({
      phase: "Input",
      actionKind: "read",
      instruction: "Leia o bloco indicado.",
      sourceVisibility: "visible",
      hintLevel: "none",
      diagnosis: null,
    }).status,
    "accepted",
  );
  assert.equal(
    h.acceptTurn({
      phase: "ClosedAttempt",
      actionKind: "attempt",
      instruction: "Apresente sua tentativa com a fonte fechada.",
      sourceVisibility: "visible",
      hintLevel: "none",
      diagnosis: null,
    }).status,
    "accepted",
  );
  const failed = h.submitAttempt(WRONG);
  assert.equal(failed.verification.ok, false);
  assert.equal(h.snapshot().sourceVisibility, "hidden");
  return h;
}

function rejectedViolation(decision: TurnDecision) {
  if (decision.status !== "rejected") assert.fail(`expected a rejection, got ${decision.status}`);
  return decision.violation;
}

/** The `vary` of the live L2 run 2, verbatim. */
const RUN_VARY =
  "Novo item, mesmo método: Ag (CFC), a = 0,4086 nm, plano (222), λ = 0,1790 nm, n = 1. Calcule d_222, θ e 2θ sem consultar a fonte, aplicando a mesma sequência: d = a/√(h²+k²+l²); sen θ = nλ/(2d); 2θ.";

describe("S-52 — hidden-cue matching normalizes spacing and notation", () => {
  it("the run's vary text with √(h²+k²+l²) and nλ/(2d) is hidden_cue_leaked while the source is hidden", () => {
    const h = startClosedAttempt();
    assert.equal(h.phase, "Diagnose");

    const violation = rejectedViolation(
      h.acceptTurn({
        phase: "Vary",
        actionKind: "vary",
        instruction: RUN_VARY,
        sourceVisibility: "visible",
        hintLevel: "none",
        diagnosis: "sem_execucao",
      }),
    );
    assert.equal(violation.code, "hidden_cue_leaked");
    assert.equal(h.snapshot().phase, "Diagnose", "a rejected vary changes no phase");
    assert.equal(h.snapshot().currentItem.kind, "original", "a rejected vary binds no item");
  });

  it("h^2 + k^2 + l^2 and sin θ spellings match their cues", () => {
    assert.equal(normalizeForCues("h² + k² + l²"), "h2+k2+l2");
    assert.equal(normalizeForCues("h^2 + k^2 + l^2"), "h2+k2+l2");
    assert.equal(normalizeForCues("2d sin θ"), normalizeForCues("2d sen θ"));
    assert.equal(normalizeForCues("2 · d"), "2d");

    const cues = catalogTarget().hiddenCues;
    assert.equal(leaksHiddenCue("h^2 + k^2 + l^2", cues), "h² + k² + l²");
    assert.equal(leaksHiddenCue("2d sin θ = nλ", cues), "2d sen");
    assert.equal(leaksHiddenCue("sen θ = n λ / (2 d)", cues), "λ/(2d)");
    assert.equal(leaksHiddenCue("sen θ = nλ/2d", cues), "λ/2d");
  });

  it("a vary that states only the new item's parameters is accepted", () => {
    const h = startClosedAttempt();
    const parameters = h.previewVariation("vary").publicParameters;
    const plane = (parameters["hkl"] as number[]).join("");
    const instruction =
      `Novo item: ${parameters["material"]} (${parameters["structure"]}, plano (${plane})), ` +
      `a = ${parameters["a_nm"]} nm, λ = ${parameters["wavelength_nm"]} nm, n = 1. ` +
      "Calcule d_hkl, θ e 2θ com a fonte fechada.";

    const decision = h.acceptTurn({
      phase: "Vary",
      actionKind: "vary",
      instruction,
      sourceVisibility: "visible",
      hintLevel: "none",
      diagnosis: "sem_execucao",
    });
    assert.equal(decision.status, "accepted");
    assert.equal(h.snapshot().phase, "Vary");
    assert.equal(h.snapshot().sourceVisibility, "hidden");
    assert.equal(h.snapshot().currentItem.kind, "isomorph");
  });

  it("a hint like '2θ é o dobro de θ' is accepted", () => {
    const h = startClosedAttempt();
    const decision = h.acceptTurn({
      phase: "Intervene",
      actionKind: "hint",
      instruction: "2θ é o dobro de θ.",
      sourceVisibility: "hidden",
      hintLevel: "H2",
      diagnosis: "sem_execucao",
    });
    assert.equal(decision.status, "accepted");
  });

  it("an orient turn in Target (source visible) may state the formula", () => {
    const h = Harness.begin(crystallographyPack, new MemoryStore(), `s-${tick}`, catalogTarget(), clock);
    const decision = h.acceptTurn({
      phase: "Target",
      actionKind: "orient",
      instruction: "d = a/√(h²+k²+l²) e sen θ = nλ/(2d).",
      sourceVisibility: "hidden",
      hintLevel: "none",
      diagnosis: null,
    });
    assert.equal(decision.status, "accepted");
    assert.equal(h.snapshot().sourceVisibility, "visible", "the harness derives visibility from the phase");
  });
});
