/**
 * S-271 — "Continuar rodando quando eu fechar o navegador" is a store-managed
 * feature toggle, off by default and accepted through `setFeatureToggle`.
 */
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, it } from "node:test";

import { SqliteLearnerStore } from "../../src/state/learner-store.ts";

const KEEP_RUNNING_FEATURE = "feature.keepRunningOnClose";

function withStore(run: (store: SqliteLearnerStore) => void): void {
  const dir = mkdtempSync(join(tmpdir(), "learnos-s271-features-"));
  const store = new SqliteLearnerStore(join(dir, "learner.sqlite"));
  try {
    run(store);
  } finally {
    store.close();
    rmSync(dir, { recursive: true, force: true });
  }
}

describe("S-271 — keepRunningOnClose feature toggle", () => {
  it("lists the opt-out key with its label, off by default", () => {
    withStore((store) => {
      const listed = store.listFeatureToggles().find((feature) => feature.key === KEEP_RUNNING_FEATURE);
      assert.ok(listed, "the feature list includes keepRunningOnClose");
      assert.equal(listed.label, "Continuar rodando quando eu fechar o navegador");
      assert.equal(listed.enabled, false);
    });
  });

  it("setFeatureToggle accepts the opt-out key and persists the change", () => {
    withStore((store) => {
      assert.equal(store.setFeatureToggle(KEEP_RUNNING_FEATURE, true), true);
      const enabled = store.listFeatureToggles().find((feature) => feature.key === KEEP_RUNNING_FEATURE);
      assert.equal(enabled?.enabled, true);

      assert.equal(store.setFeatureToggle(KEEP_RUNNING_FEATURE, false), true);
      const disabled = store.listFeatureToggles().find((feature) => feature.key === KEEP_RUNNING_FEATURE);
      assert.equal(disabled?.enabled, false);
    });
  });
});
