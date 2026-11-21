/**
 * S-78 — pure cost computation and period keys.
 *
 * Pi reports `usage.input`, `usage.output`, `usage.cacheRead`,
 * `usage.cacheWrite` and, when it has one, `usage.cost.total`. Model prices
 * (`model.cost`) are USD per million tokens. Day and month follow the learner's
 * zone, never UTC.
 */
import assert from "node:assert/strict";
import { describe, it } from "node:test";

import { costOf, dayKey, monthKey } from "../../src/core/usage.ts";

describe("S-78 — usage cost and period keys", () => {
  it("costOf prefers the message's own cost, then model prices, then null", () => {
    const prices = { input: 3, output: 15, cacheRead: 0.3, cacheWrite: 3.75 };
    const usage = {
      input: 1_000_000,
      output: 100_000,
      cacheRead: 2_000_000,
      cacheWrite: 0,
    };

    // The provider's billed total wins over the catalog estimate.
    assert.equal(costOf({ ...usage, cost: { total: 0.42 } }, prices), 0.42);

    // Otherwise tokens × prices, in USD per million tokens.
    assert.equal(costOf(usage, prices), 3 + 1.5 + 0.6);

    // No message cost and no model prices: unpriced, not zero.
    assert.equal(costOf(usage), null);
    assert.equal(costOf(usage, {}), null);
  });

  it("day and month keys follow the learner's time zone, not UTC", () => {
    const lateNight = "2026-11-21T02:30:00.000Z";

    assert.equal(dayKey(lateNight, "America/Sao_Paulo"), "2026-11-20");
    assert.equal(dayKey(lateNight, "UTC"), "2026-11-21");
    assert.equal(dayKey(lateNight, "Asia/Tokyo"), "2026-11-21");

    const monthBoundary = "2026-11-01T02:30:00.000Z";
    assert.equal(monthKey(monthBoundary, "America/Sao_Paulo"), "2026-10");
    assert.equal(monthKey(monthBoundary, "UTC"), "2026-11");
  });
});
