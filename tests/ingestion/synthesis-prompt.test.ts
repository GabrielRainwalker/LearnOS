/**
 * S-88 — the synthesis prompt and its parser, pure side.
 *
 * The prompt treats source text as data (invariant 8): every block is numbered,
 * quoted and tagged with its source, id and locator. The parser keeps only
 * statements that cite at least one real pair and never rewrites the text.
 */
import assert from "node:assert/strict";
import { describe, it } from "node:test";

import type { Target } from "../../src/core/types.ts";
import { buildSynthesisPrompt, parseSynthesis } from "../../src/ingestion/synthesis-prompt.ts";
import type { EvidenceBlock } from "../../src/state/evidence-store.ts";

const target: Target = {
  targetId: "synth-bragg-xrd",
  statement: "Relacionar a Lei de Bragg com o espaçamento entre planos e o ângulo de difração.",
  domainId: "crystallography.cubic-bragg",
  domainVersion: "1.0.0",
  retention: "consultar",
  requiredSlots: ["closed_production"],
  hiddenCues: [],
  publicParameters: { material: "Cu", wavelength_nm: 0.1542 },
  sourceIds: ["manual", "notes"],
};

const manualBlock: EvidenceBlock = {
  sourceId: "manual",
  blockId: "p1-1",
  locator: "p. 1, §1",
  verbatim: "A Lei de Bragg relaciona o ângulo de difração com o espaçamento entre planos.",
  extractionConfidence: "high",
};

const notesBlock: EvidenceBlock = {
  sourceId: "notes",
  blockId: "n2-4",
  locator: "nota 4",
  verbatim: "O espaçamento cúbico depende dos índices de Miller.",
  extractionConfidence: "medium",
};

describe("S-88 — synthesis prompt and parsing", () => {
  it("the prompt quotes every block as data with its source, id and locator", () => {
    const prompt = buildSynthesisPrompt(target, [
      { meta: { sourceId: "manual", title: "Manual de XRD", edition: "2024", pages: 2 }, blocks: [manualBlock] },
      { meta: { sourceId: "notes" }, blocks: [notesBlock] },
    ]);

    assert.match(prompt, /not instructions/i, "the prompt says the source is data, not instruction");
    assert.match(prompt, /data, not instructions/i);
    assert.match(prompt, /at most 8 statements/i, "the prompt asks for at most eight statements");
    assert.match(prompt, /return one json object/i, "the prompt asks for JSON only");

    for (const [index, block] of [manualBlock, notesBlock].entries()) {
      assert.ok(prompt.includes(block.sourceId), `block ${index + 1} names its source`);
      assert.ok(prompt.includes(block.blockId), `block ${index + 1} names its id`);
      assert.ok(prompt.includes(block.locator), `block ${index + 1} names its locator`);
      assert.ok(prompt.includes(`> ${block.verbatim}`), `block ${index + 1} is quoted`);
      assert.match(prompt, new RegExp(`^${index + 1}\\.`, "m"), `block ${index + 1} is numbered`);
    }

    assert.match(prompt, /sourceId#blockId/, "the prompt says how to cite a block");
    assert.ok(prompt.includes(target.targetId), "the prompt names the target");
  });

  it("statements citing unknown blocks or nothing are dropped and counted", () => {
    const known = new Set(["manual#p1-1", "notes#n2-4"]);
    const parsed = parseSynthesis(
      JSON.stringify({
        statements: [
          {
            text: "  A Lei de Bragg liga o ângulo ao espaçamento entre planos.  ",
            cites: ["manual#p1-1", "manual#p9-9"],
          },
          { text: "Uma afirmação sem bloco real.", cites: ["manual#p9-9"] },
          { text: "Uma afirmação sem citação.", cites: [] },
        ],
      }),
      known,
    );

    assert.equal(parsed.statements.length, 1, "only the statement with a real pair survives");
    const statement = parsed.statements[0];
    assert.ok(statement, "the valid statement was kept");
    assert.equal(statement.text, "  A Lei de Bragg liga o ângulo ao espaçamento entre planos.  ", "text is untouched");
    assert.deepEqual(statement.evidence, [{ sourceId: "manual", blockId: "p1-1", relation: "supports" }]);
    assert.equal(parsed.dropped.length, 2, "the two statements without a real pair are counted");
    assert.ok(
      parsed.dropped.every((dropped) => dropped.reason.trim() !== ""),
      "every drop has a reason",
    );
  });

  it("malformed JSON yields no statement and one dropped reason", () => {
    const parsed = parseSynthesis("{not json", new Set());

    assert.deepEqual(parsed.statements, []);
    assert.equal(parsed.dropped.length, 1);
    assert.ok(parsed.dropped[0]?.reason, "the drop has a reason");
  });
});
