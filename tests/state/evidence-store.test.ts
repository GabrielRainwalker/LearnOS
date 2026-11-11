/**
 * S-04: the SQLite EvidenceStore. Acceptance tests named in docs/specs/S-04.md.
 *
 * Verbatim evidence is data with a locator; a ClaimEvidence link without an
 * anchor contained in the verbatim is invalid, and `common` requires two
 * independent sources (docs/architecture/source-ingestion-and-provenance.md).
 */
import assert from "node:assert/strict";
import { describe, it } from "node:test";

import { EvidenceError, SqliteEvidenceStore, type EvidenceBlockInput, type SourceInput } from "../../src/state/evidence-store.ts";

const sourceA: SourceInput = {
  sourceId: "source-a",
  hash: "sha256:aaa",
  role: "primary",
  authority: 1,
  lineage: "independent",
};

const sourceB: SourceInput = {
  sourceId: "source-b",
  hash: "sha256:bbb",
  role: "secondary",
  authority: 2,
  lineage: "derivative",
  lineageReason: "derived from source-a",
};

const sourceC: SourceInput = {
  sourceId: "source-c",
  hash: "sha256:ccc",
  role: "secondary",
  authority: 3,
  lineage: "independent",
};

const blocks: readonly EvidenceBlockInput[] = [
  {
    blockId: "b1",
    locator: "p. 12, §2",
    verbatim: "A relação cúbica é 1/d² = (h² + k² + l²)/a².",
    extractionConfidence: "high",
  },
  {
    blockId: "b2",
    locator: "p. 12, eq. 3",
    verbatim: "Para o cobre, a = 0,3615 nm.",
    extractionConfidence: "high",
  },
];

function open(): SqliteEvidenceStore {
  const store = new SqliteEvidenceStore(":memory:");
  store.addSource(sourceA);
  store.addBlocks("source-a", blocks);
  return store;
}

describe("SqliteEvidenceStore", () => {
  it("stores and returns a block with its locator", () => {
    const store = open();
    try {
      assert.deepEqual(store.getBlock("source-a", "b1"), {
        sourceId: "source-a",
        blockId: "b1",
        locator: "p. 12, §2",
        verbatim: "A relação cúbica é 1/d² = (h² + k² + l²)/a².",
        extractionConfidence: "high",
      });
      assert.deepEqual(
        store.listBlocks("source-a").map((block) => block.blockId),
        ["b1", "b2"],
      );
      assert.equal(store.getBlock("source-a", "missing"), null);
      assert.equal(store.getBlock("missing", "b1"), null);
    } finally {
      store.close();
    }
  });

  it("rejects a ClaimEvidence link whose anchor is not contained in the verbatim", () => {
    const store = open();
    try {
      store.addClaim({
        claimId: "claim-1",
        normalizedText: "O espaçamento interplanar cúbico depende de h, k, l e a.",
        supportStrength: "strong",
      });

      const base = {
        claimId: "claim-1",
        sourceId: "source-a",
        blockId: "b1",
        relation: "supports" as const,
        author: "rule" as const,
      };

      assert.throws(
        () => store.addClaimEvidence({ ...base, anchor: "2d sen θ = λ" }),
        (error: unknown) =>
          error instanceof EvidenceError && /anchor/i.test(error.message),
      );
      assert.throws(
        () => store.addClaimEvidence({ ...base, anchor: "" }),
        (error: unknown) =>
          error instanceof EvidenceError && /anchor/i.test(error.message),
      );
      assert.throws(
        () => store.addClaimEvidence({ ...base, blockId: "missing", anchor: "1/d²" }),
        (error: unknown) => error instanceof EvidenceError,
      );

      store.addClaimEvidence({ ...base, anchor: "1/d²" });
      assert.equal(store.listClaimEvidence("claim-1").length, 1);
    } finally {
      store.close();
    }
  });

  it("refuses support status 'common' without two independent sources", () => {
    const store = open();
    try {
      store.addClaim({ claimId: "single", normalizedText: "Uma única fonte sustenta a relação." });
      store.addClaimEvidence({
        claimId: "single",
        sourceId: "source-a",
        blockId: "b1",
        relation: "supports",
        anchor: "1/d²",
        author: "rule",
      });
      assert.throws(
        () => store.setSupportStatus("single", "common"),
        (error: unknown) => error instanceof EvidenceError && /common/i.test(error.message),
      );

      // Two supporting links that share one lineage are still not independent.
      store.addSource(sourceB);
      store.addBlocks("source-b", blocks);
      store.addClaim({ claimId: "derived", normalizedText: "Duas cópias da mesma fonte." });
      store.addClaimEvidence({
        claimId: "derived",
        sourceId: "source-a",
        blockId: "b1",
        relation: "supports",
        anchor: "1/d²",
        author: "rule",
      });
      store.addClaimEvidence({
        claimId: "derived",
        sourceId: "source-b",
        blockId: "b1",
        relation: "supports",
        anchor: "1/d²",
        author: "rule",
      });
      assert.throws(
        () => store.setSupportStatus("derived", "common"),
        (error: unknown) => error instanceof EvidenceError && /common/i.test(error.message),
      );

      // Two independent sources may support `common`.
      store.addSource(sourceC);
      store.addBlocks("source-c", blocks);
      store.addClaim({ claimId: "corroborated", normalizedText: "Duas fontes independentes sustentam a relação." });
      store.addClaimEvidence({
        claimId: "corroborated",
        sourceId: "source-a",
        blockId: "b1",
        relation: "supports",
        anchor: "1/d²",
        author: "rule",
      });
      store.addClaimEvidence({
        claimId: "corroborated",
        sourceId: "source-c",
        blockId: "b1",
        relation: "supports",
        anchor: "1/d²",
        author: "rule",
      });
      assert.equal(store.setSupportStatus("corroborated", "common").supportStatus, "common");
    } finally {
      store.close();
    }
  });
});
