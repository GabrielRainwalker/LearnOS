/**
 * S-84 — prompt building and proposal parsing, without a model or a database.
 *
 * The prompt quotes every block as data (invariant 8). The parser accepts only
 * proposals that bind to a registered pack, pass that pack's catalog checks,
 * cite an existing block and carry an uncertainty; everything else is dropped
 * and counted.
 */
import assert from "node:assert/strict";
import { describe, it } from "node:test";

import {
  buildClassifyPrompt,
  type PackSummary,
  parseProposals,
  type SourceMeta,
  type ValidationContext,
} from "../../src/ingestion/classify.ts";
import type { EvidenceBlock } from "../../src/state/evidence-store.ts";

const SOURCE: SourceMeta = {
  sourceId: "manual",
  title: "Manual de XRD",
  edition: "2024",
  pages: 2,
};

const BLOCKS: readonly EvidenceBlock[] = [
  {
    sourceId: "manual",
    blockId: "p1-1",
    locator: "p. 1, §1",
    verbatim: "A rede cúbica tem espaçamento 1/d² = (h² + k² + l²)/a².",
    extractionConfidence: "high",
  },
  {
    sourceId: "manual",
    blockId: "p2-1",
    locator: "p. 2, §1",
    verbatim: "A Lei de Bragg relaciona o ângulo com o espaçamento.",
    extractionConfidence: "medium",
  },
];

const CRYSTALLOGRAPHY: PackSummary = {
  packId: "crystallography.cubic-bragg",
  version: "1.0.0",
  label: "Cristalografia",
  targetIds: ["ponder-bragg-2theta"],
  slots: {
    descartar: [],
    consultar: ["closed_production"],
    fluente: ["closed_production", "new_item_execution", "later_retrieval"],
  },
};

function context(): ValidationContext {
  return {
    sourceId: SOURCE.sourceId,
    packs: [CRYSTALLOGRAPHY],
    blocks: BLOCKS,
    knownTargetIds: ["ponder-bragg-2theta"],
  };
}

function proposal(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    targetId: "proposed-nickel-222",
    statement: "Calcular d_hkl, θ e 2θ do Ni (222) pela Lei de Bragg",
    packId: CRYSTALLOGRAPHY.packId,
    retention: "fluente",
    requiredSlots: ["closed_production", "new_item_execution", "later_retrieval"],
    hiddenCues: ["Bragg"],
    publicParameters: { material: "Ni", a_nm: 0.3524, hkl: [2, 2, 2], wavelength_nm: 0.1542, order: 1 },
    discipline: "Cristalografia",
    skills: ["dhkl-cubic", "bragg-law"],
    deps: ["ponder-bragg-2theta"],
    sourceIds: [SOURCE.sourceId],
    fromBlocks: ["p1-1"],
    uncertainty: "medium",
    rationale: "O bloco enuncia a lei para uma célula cúbica.",
    ...overrides,
  };
}

describe("S-84 — classification prompt", () => {
  it("the prompt wraps every block as quoted data with its id and states it is not instruction", () => {
    const prompt = buildClassifyPrompt(SOURCE, BLOCKS, [CRYSTALLOGRAPHY]);

    assert.match(prompt, /not instructions/i, "the prompt says the text is data, not instruction");

    BLOCKS.forEach((block, index) => {
      assert.ok(prompt.includes(block.blockId), `the prompt carries the id of ${block.blockId}`);
      assert.ok(prompt.includes(`> ${block.verbatim}`), `the verbatim of ${block.blockId} is quoted as data`);
      assert.ok(prompt.includes(`${index + 1}. [${block.blockId}`), `${block.blockId} is numbered as data`);
    });

    assert.ok(
      prompt.indexOf("not instructions") < prompt.indexOf(BLOCKS[0]?.blockId ?? ""),
      "the data rule is stated before the source text",
    );
    assert.match(prompt, new RegExp(CRYSTALLOGRAPHY.packId.replace(/\./g, "\\.")));
  });
});

describe("S-84 — proposals", () => {
  it("proposals that bind to an unknown pack, fail pack validation or cite no existing block are dropped and counted", () => {
    const json = JSON.stringify({
      proposals: [
        proposal(),
        proposal({ targetId: "unknown-pack-target", packId: "no.such-pack" }),
        proposal({ targetId: "invalid-slot-target", requiredSlots: ["closed_production", "made_up_slot"] }),
        proposal({ targetId: "unknown-block-target", fromBlocks: ["p9-9"] }),
      ],
    });

    const parsed = parseProposals(json, context());

    assert.equal(parsed.proposals.length, 1, "only the valid proposal survives");
    assert.equal(parsed.dropped.length, 3, "each invalid proposal is counted once");
    assert.deepEqual(
      parsed.proposals.map((entry) => entry.target.targetId),
      ["proposed-nickel-222"],
    );
    assert.ok(parsed.dropped.some((entry) => entry.reason.startsWith("unknown_pack:no.such-pack")));
    assert.ok(parsed.dropped.some((entry) => entry.reason.startsWith("invalid_required_slots")));
    assert.ok(parsed.dropped.some((entry) => entry.reason.startsWith("unknown_block:p9-9")));
  });

  it("every accepted proposal carries an uncertainty and its source blocks", () => {
    const parsed = parseProposals(JSON.stringify({ proposals: [proposal()] }), context());

    assert.equal(parsed.dropped.length, 0);
    assert.equal(parsed.proposals.length, 1);
    const accepted = parsed.proposals[0];
    assert.ok(accepted, "the proposal was accepted");

    assert.ok(["low", "medium", "high"].includes(accepted.uncertainty), "uncertainty is explicit");
    assert.ok(accepted.fromBlocks.length > 0, "the proposal cites at least one block");
    for (const blockId of accepted.fromBlocks) {
      assert.ok(
        BLOCKS.some((block) => block.sourceId === SOURCE.sourceId && block.blockId === blockId),
        `cited block ${blockId} exists`,
      );
    }
    assert.equal(accepted.sourceId, SOURCE.sourceId);
    assert.ok(accepted.proposalId.length > 0, "the proposal has a stable id");
    assert.equal(accepted.target.domainId, CRYSTALLOGRAPHY.packId);
    assert.deepEqual(accepted.target.sourceIds, [SOURCE.sourceId]);
    assert.deepEqual(accepted.target.deps, ["ponder-bragg-2theta"]);
    assert.equal(accepted.rationale.trim().length > 0, true, "rationale is present");
  });
});
