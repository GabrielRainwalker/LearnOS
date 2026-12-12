/**
 * S-87 — synthesis versions in the evidence store.
 *
 * A synthesis is an immutable, numbered version of a short text about one
 * target. Each statement is a `Claim` linked by `ClaimEvidence` to the real
 * blocks it rests on; the support status is read from the store's own claim
 * rules, never supplied by whoever wrote the text. A decided version never
 * changes again; a change is a new version.
 */
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { describe, it } from "node:test";

import type { SynthesisStatement } from "../../src/ingestion/synthesis.ts";
import { loadMigrations } from "../../src/state/db.ts";
import {
  type EvidenceBlockInput,
  EvidenceError,
  type SourceInput,
  SqliteEvidenceStore,
} from "../../src/state/evidence-store.ts";

const TARGET_ID = "ponder-bragg-2theta";
const OTHER_TARGET_ID = "cubic-dhkl";
const HELPER_MODEL = "openai/gpt-6.1-sol";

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
  lineage: "independent",
};

const blockA: EvidenceBlockInput = {
  blockId: "b1",
  locator: "p. 12, §2",
  verbatim: "A relação cúbica é 1/d² = (h² + k² + l²)/a².",
  extractionConfidence: "high",
};

const blockB: EvidenceBlockInput = {
  blockId: "b2",
  locator: "p. 30, eq. 4",
  verbatim: "Para o cobre, a = 0,3615 nm.",
  extractionConfidence: "high",
};

function openStore(): SqliteEvidenceStore {
  const store = new SqliteEvidenceStore(":memory:");
  store.addSource(sourceA);
  store.addBlocks("source-a", [blockA]);
  store.addSource(sourceB);
  store.addBlocks("source-b", [blockB]);
  return store;
}

function statement(
  claimId: string,
  text: string,
  evidence: SynthesisStatement["evidence"] = [{ sourceId: "source-a", blockId: "b1", relation: "supports" }],
): SynthesisStatement {
  return { claimId, text, evidence };
}

function withTempDir(prefix: string, run: (dir: string) => void): void {
  const dir = mkdtempSync(join(tmpdir(), prefix));
  try {
    run(dir);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

function versions(db: DatabaseSync, table: string): number[] {
  return db
    .prepare(`SELECT version FROM ${table} ORDER BY version`)
    .all()
    .map((row) => Number(row["version"]));
}

function isEvidenceError(code: string) {
  return (error: unknown): boolean => error instanceof EvidenceError && error.code === code;
}

/** Builds the schema of evidence version 4 and one row in each older table. */
function buildVersion4(path: string): void {
  const legacy = new DatabaseSync(path);
  try {
    legacy.exec("CREATE TABLE evidence_migrations (version INTEGER PRIMARY KEY)");
    for (const migration of loadMigrations("evidence").slice(0, 4)) {
      legacy.exec(migration.sql);
      legacy.prepare("INSERT INTO evidence_migrations (version) VALUES (?)").run(migration.version);
    }
    legacy
      .prepare(
        `INSERT INTO sources (source_id, hash, role, authority, lineage, lineage_reason)
         VALUES (?, ?, ?, ?, ?, ?)`,
      )
      .run("source-old", "sha256:old", "primary", 1, "independent", null);
    legacy
      .prepare(
        `INSERT INTO evidence (source_id, block_id, locator, verbatim, extraction_confidence)
         VALUES (?, ?, ?, ?, ?)`,
      )
      .run("source-old", "b-old", "p. 7, §1", "A rede cúbica tem espaçamento 1/d² = (h² + k² + l²)/a².", "high");
    legacy
      .prepare(
        `INSERT INTO assets (asset_id, figure_class, file, sha256, source_id, locator)
         VALUES (?, ?, ?, ?, ?, ?)`,
      )
      .run("asset-old", "original_source_figure", "figures/old.png", "sha256:figure", "source-old", "p. 7, fig. 1");
    legacy
      .prepare(
        `INSERT INTO proposals
           (proposal_id, source_id, kind, payload_json, from_blocks_json,
            uncertainty, rationale, status, created_at, decided_at, helper_model)
         VALUES (?, ?, 'target', ?, ?, ?, ?, 'pending', ?, NULL, ?)`,
      )
      .run(
        "proposal-old",
        "source-old",
        JSON.stringify({ targetId: "legacy-target", statement: "Alvo antigo", publicParameters: {} }),
        JSON.stringify(["b-old"]),
        "medium",
        "proposta anterior à migração 5",
        "2026-11-20T12:00:00.000Z",
        HELPER_MODEL,
      );
  } finally {
    legacy.close();
  }
}

describe("S-87 — synthesis versions", () => {
  it("a draft gets the next version number and never replaces an earlier version", () => {
    const store = openStore();
    try {
      const first = store.addSynthesisDraft({
        targetId: TARGET_ID,
        helperModel: HELPER_MODEL,
        statements: [statement("claim-v1", "O espaçamento interplanar cúbico depende de h, k, l e a.")],
      });
      assert.equal(first.version, 1);
      assert.equal(first.targetId, TARGET_ID);
      assert.equal(first.status, "draft");
      assert.equal(first.decidedAt, null);
      assert.equal(first.helperModel, HELPER_MODEL);

      const second = store.addSynthesisDraft({
        targetId: TARGET_ID,
        helperModel: null,
        statements: [
          statement("claim-v2", "Uma segunda redação sobre o mesmo alvo.", [
            { sourceId: "source-b", blockId: "b2", relation: "mentions" },
          ]),
        ],
      });
      assert.equal(second.version, 2);
      assert.notEqual(second.synthesisId, first.synthesisId);

      const reloaded = store.getSynthesis(first.synthesisId);
      assert.ok(reloaded);
      assert.deepEqual(reloaded, first, "the first version is stored untouched");
      assert.deepEqual(
        store.listSyntheses(TARGET_ID).map((version) => version.version),
        [2, 1],
        "newest first",
      );
      assert.deepEqual(store.listSyntheses(OTHER_TARGET_ID), []);

      const otherTarget = store.addSynthesisDraft({
        targetId: OTHER_TARGET_ID,
        helperModel: null,
        statements: [
          statement("claim-other", "Outro alvo começa na versão 1.", [
            { sourceId: "source-a", blockId: "b1", relation: "supports" },
          ]),
        ],
      });
      assert.equal(otherTarget.version, 1, "versions are numbered per target");
    } finally {
      store.close();
    }
  });

  it("every statement becomes a claim linked to real blocks; an unknown block refuses the whole draft", () => {
    const store = openStore();
    try {
      const draft = store.addSynthesisDraft({
        targetId: TARGET_ID,
        helperModel: HELPER_MODEL,
        statements: [
          statement("claim-1", "O espaçamento interplanar cúbico depende de h, k, l e a."),
          statement("claim-2", "Para o cobre, a aresta da célula é 0,3615 nm.", [
            { sourceId: "source-b", blockId: "b2", relation: "supports" },
            { sourceId: "source-a", blockId: "b1", relation: "mentions" },
          ]),
        ],
      });

      const claim = store.getClaim("claim-1");
      assert.ok(claim);
      assert.equal(claim.normalizedText, "O espaçamento interplanar cúbico depende de h, k, l e a.");

      const links = store.listClaimEvidence("claim-1");
      assert.equal(links.length, 1);
      assert.equal(links[0]?.sourceId, "source-a");
      assert.equal(links[0]?.blockId, "b1");
      assert.equal(links[0]?.relation, "supports");
      assert.equal(links[0]?.anchor, blockA.verbatim, "the link anchors the block's verbatim");
      assert.equal(links[0]?.author, "model");

      assert.deepEqual(draft.statements[1]?.evidence, [
        { sourceId: "source-b", blockId: "b2", relation: "supports" },
        { sourceId: "source-a", blockId: "b1", relation: "mentions" },
      ]);
      assert.deepEqual(draft.sourceIds, ["source-a", "source-b"]);
      assert.deepEqual(store.getSynthesis(draft.synthesisId), draft, "statements and evidence round-trip");

      assert.throws(
        () =>
          store.addSynthesisDraft({
            targetId: TARGET_ID,
            helperModel: null,
            statements: [
              statement("claim-refused-ok", "Esta afirmação seria gravada antes da falha."),
              statement("claim-refused-bad", "Esta afirmação cita um bloco inexistente.", [
                { sourceId: "source-a", blockId: "missing", relation: "supports" },
              ]),
            ],
          }),
        isEvidenceError("unknown_block"),
      );
      assert.equal(store.getClaim("claim-refused-ok"), null, "no claim from the refused draft survives");
      assert.equal(store.getClaim("claim-refused-bad"), null);
      assert.deepEqual(
        store.listSyntheses(TARGET_ID).map((version) => version.version),
        [1],
        "the refused draft consumed no version",
      );
      assert.equal(store.getBlock("source-a", "missing"), null);
    } finally {
      store.close();
    }
  });

  it("statement support is computed by the store and is never common for single-source prose", () => {
    const store = openStore();
    try {
      const draft = store.addSynthesisDraft({
        targetId: TARGET_ID,
        helperModel: HELPER_MODEL,
        statements: [
          statement("claim-single", "Uma única fonte sustenta a relação cúbica."),
          statement("claim-two-sources", "Duas fontes independentes repetem a relação cúbica.", [
            { sourceId: "source-a", blockId: "b1", relation: "supports" },
            { sourceId: "source-b", blockId: "b2", relation: "supports" },
          ]),
        ],
      });

      assert.deepEqual(store.statementStatuses(draft), [
        { claimId: "claim-single", supportStatus: "single_source", flagged: false },
        { claimId: "claim-two-sources", supportStatus: "single_source", flagged: false },
      ]);

      assert.throws(
        () => store.setSupportStatus("claim-single", "common"),
        isEvidenceError("support_not_common"),
        "one source can never become common, even through the store's own setter",
      );
      assert.deepEqual(store.statementStatuses(store.getSynthesis(draft.synthesisId) ?? draft), [
        { claimId: "claim-single", supportStatus: "single_source", flagged: false },
        { claimId: "claim-two-sources", supportStatus: "single_source", flagged: false },
      ]);
    } finally {
      store.close();
    }
  });

  it("approving a draft with flagged statements needs acceptFlagged", () => {
    const store = openStore();
    try {
      const clean = store.addSynthesisDraft({
        targetId: TARGET_ID,
        helperModel: HELPER_MODEL,
        statements: [statement("claim-clean", "Uma afirmação sem marcação.")],
      });
      const approvedClean = store.decideSynthesis(clean.synthesisId, "approved");
      assert.equal(approvedClean.status, "approved");
      assert.equal(approvedClean.flaggedAccepted, false);

      const draft = store.addSynthesisDraft({
        targetId: TARGET_ID,
        helperModel: HELPER_MODEL,
        statements: [statement("claim-flagged", "Uma afirmação marcada pela store.")],
      });
      store.setSupportStatus("claim-flagged", "conflict");
      assert.equal(store.statementStatuses(draft)[0]?.flagged, true);

      assert.throws(
        () => store.decideSynthesis(draft.synthesisId, "approved"),
        isEvidenceError("flagged_requires_accept"),
      );
      assert.equal(store.getSynthesis(draft.synthesisId)?.status, "draft", "a refused approval decides nothing");

      const approved = store.decideSynthesis(draft.synthesisId, "approved", { acceptFlagged: true });
      assert.equal(approved.status, "approved");
      assert.equal(approved.flaggedAccepted, true);
      assert.ok(approved.decidedAt);
    } finally {
      store.close();
    }
  });

  it("a decided version cannot be decided again or edited", () => {
    const store = openStore();
    try {
      const draft = store.addSynthesisDraft({
        targetId: TARGET_ID,
        helperModel: HELPER_MODEL,
        statements: [statement("claim-1", "A versão aprovada fica congelada.")],
      });
      store.decideSynthesis(draft.synthesisId, "approved");
      const snapshot = store.getSynthesis(draft.synthesisId);
      assert.ok(snapshot);

      assert.throws(() => store.decideSynthesis(draft.synthesisId, "rejected"), isEvidenceError("synthesis_decided"));
      assert.throws(() => store.decideSynthesis(draft.synthesisId, "approved"), isEvidenceError("synthesis_decided"));

      assert.throws(
        () =>
          store.addSynthesisDraft({
            targetId: TARGET_ID,
            helperModel: null,
            statements: [statement("claim-1", "Um texto novo sobre a claim já gravada.")],
          }),
        isEvidenceError("claim_in_synthesis"),
        "a claim of a stored version cannot be rewritten",
      );
      assert.deepEqual(store.getSynthesis(draft.synthesisId), snapshot, "the decided version is untouched");

      const next = store.addSynthesisDraft({
        targetId: TARGET_ID,
        helperModel: null,
        statements: [statement("claim-2", "A mudança é uma nova versão.")],
      });
      assert.equal(next.version, 2);
      assert.deepEqual(store.getSynthesis(draft.synthesisId), snapshot, "a new version never rewrites the old one");

      const rejectedDraft = store.addSynthesisDraft({
        targetId: OTHER_TARGET_ID,
        helperModel: null,
        statements: [statement("claim-3", "Uma versão rejeitada também é final.")],
      });
      store.decideSynthesis(rejectedDraft.synthesisId, "rejected");
      assert.throws(
        () => store.decideSynthesis(rejectedDraft.synthesisId, "approved"),
        isEvidenceError("synthesis_decided"),
      );
    } finally {
      store.close();
    }
  });

  it("latestApproved returns the newest approved version, skipping drafts and rejected ones", () => {
    const store = openStore();
    try {
      assert.equal(store.latestApproved(TARGET_ID), null);

      const v1 = store.addSynthesisDraft({
        targetId: TARGET_ID,
        helperModel: null,
        statements: [statement("claim-v1", "Primeira versão aprovada.")],
      });
      store.decideSynthesis(v1.synthesisId, "approved");

      store.addSynthesisDraft({
        targetId: TARGET_ID,
        helperModel: null,
        statements: [statement("claim-v2", "Segunda versão ainda em rascunho.")],
      });
      assert.equal(store.latestApproved(TARGET_ID)?.synthesisId, v1.synthesisId);

      const v3 = store.addSynthesisDraft({
        targetId: TARGET_ID,
        helperModel: null,
        statements: [statement("claim-v3", "Terceira versão rejeitada.")],
      });
      store.decideSynthesis(v3.synthesisId, "rejected");
      assert.equal(store.latestApproved(TARGET_ID)?.version, 1);

      const v4 = store.addSynthesisDraft({
        targetId: TARGET_ID,
        helperModel: null,
        statements: [statement("claim-v4", "Quarta versão aprovada.")],
      });
      store.decideSynthesis(v4.synthesisId, "approved");
      assert.equal(store.latestApproved(TARGET_ID)?.version, 4);
      assert.equal(store.latestApproved(OTHER_TARGET_ID), null);
    } finally {
      store.close();
    }
  });

  it("an evidence database at version 4 migrates to 5 without losing sources, assets or proposals", () => {
    withTempDir("learnos-syntheses-migration-", (dir) => {
      const path = join(dir, "evidence.sqlite");
      buildVersion4(path);

      const store = new SqliteEvidenceStore(path);
      try {
        assert.deepEqual(
          store.listSources().map((source) => source.sourceId),
          ["source-old"],
        );
        assert.deepEqual(
          store.listBlocks("source-old").map((block) => block.blockId),
          ["b-old"],
        );
        assert.deepEqual(
          store.listAssets().map((asset) => asset.assetId),
          ["asset-old"],
        );
        const proposals = store.listProposals();
        assert.equal(proposals.length, 1);
        assert.equal(proposals[0]?.proposalId, "proposal-old");
        assert.equal(proposals[0]?.status, "pending");

        const draft = store.addSynthesisDraft({
          targetId: TARGET_ID,
          helperModel: HELPER_MODEL,
          statements: [
            statement("claim-after-migration", "A síntese usa um bloco anterior à migração.", [
              { sourceId: "source-old", blockId: "b-old", relation: "supports" },
            ]),
          ],
        });
        assert.equal(draft.version, 1);
        assert.deepEqual(draft.sourceIds, ["source-old"]);
      } finally {
        store.close();
      }

      const check = new DatabaseSync(path);
      try {
        assert.deepEqual(
          versions(check, "evidence_migrations"),
          [1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15, 16, 17, 18, 19, 20],
        );
        const tables = check
          .prepare("SELECT name FROM sqlite_master WHERE type = 'table' ORDER BY name")
          .all()
          .map((row) => String(row["name"]));
        assert.ok(tables.includes("syntheses"));
        assert.ok(tables.includes("synthesis_statements"));
      } finally {
        check.close();
      }
    });
  });
});
