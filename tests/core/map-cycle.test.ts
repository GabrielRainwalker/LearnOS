/**
 * S-169 — the cycle guard for an approved prerequisite relation.
 *
 * A relation is read exactly like a `deps` entry: `from` must be studied before
 * `to`, so approving it adds `from` to `deps[to]`. The guard answers before the
 * store writes anything, so a cycle never reaches the catalog.
 */
import assert from "node:assert/strict";
import { describe, it } from "node:test";

import { wouldCycle } from "../../src/core/map.ts";

function deps(entries: Record<string, string[]>): Map<string, string[]> {
  return new Map(Object.entries(entries));
}

describe("S-169 — prerequisite cycles", () => {
  it("detects a direct and an indirect cycle", () => {
    // Direct: b is already a prerequisite of a; adding a before b closes it.
    assert.equal(wouldCycle(deps({ a: ["b"] }), "a", "b"), true);

    // Indirect: c is already a prerequisite of b and b of a; adding a before c closes it.
    assert.equal(wouldCycle(deps({ a: ["b"], b: ["c"] }), "a", "c"), true);

    // A self-relation is the smallest cycle.
    assert.equal(wouldCycle(deps({}), "a", "a"), true);

    // A fresh prerequisite, and a repeated one, do not cycle.
    assert.equal(wouldCycle(deps({ a: ["b"] }), "c", "a"), false);
    assert.equal(wouldCycle(deps({ a: ["b"] }), "b", "a"), false);
  });
});
