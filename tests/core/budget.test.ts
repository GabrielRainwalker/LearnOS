/**
 * S-80 — the pure budget rule.
 *
 * Spent amounts come from the S-78 ledger. A zero limit disables its period;
 * an unpriced request contributes zero and therefore never refuses a call.
 */
import assert from "node:assert/strict";
import { describe, it } from "node:test";

import { DEFAULT_LIMITS, decide, formatLimit, formatUsd } from "../../src/core/budget.ts";

describe("S-80 — budget decisions", () => {
  it("refuses at the limit, warns at 80 percent and allows below", () => {
    const limits = { sessionUsd: 0.5, monthUsd: 10 };

    assert.deepEqual(decide(limits, { sessionUsd: 0.1, monthUsd: 1 }), { allowed: true, warn: null });
    assert.deepEqual(decide(limits, { sessionUsd: 0.4, monthUsd: 1 }), { allowed: true, warn: "session_80" });
    assert.deepEqual(decide(limits, { sessionUsd: 0.1, monthUsd: 8 }), { allowed: true, warn: "month_80" });
    assert.deepEqual(decide(limits, { sessionUsd: 0.5, monthUsd: 1 }), {
      allowed: false,
      period: "session",
      spentUsd: 0.5,
      limitUsd: 0.5,
    });
    assert.deepEqual(decide(limits, { sessionUsd: 0.1, monthUsd: 10 }), {
      allowed: false,
      period: "month",
      spentUsd: 10,
      limitUsd: 10,
    });
  });

  it("a zero limit means no limit for that period", () => {
    assert.deepEqual(decide({ sessionUsd: 0, monthUsd: 10 }, { sessionUsd: 999, monthUsd: 1 }), {
      allowed: true,
      warn: null,
    });
    assert.deepEqual(decide({ sessionUsd: 0.5, monthUsd: 0 }, { sessionUsd: 0.1, monthUsd: 999 }), {
      allowed: true,
      warn: null,
    });
    assert.deepEqual(decide({ sessionUsd: 0, monthUsd: 0 }, { sessionUsd: 999, monthUsd: 999 }), {
      allowed: true,
      warn: null,
    });
  });

  it("unpriced requests never block", () => {
    // An unpriced request is a zero in the spent amounts the ledger reports, so
    // even with default limits and no priced call the decision is allowed.
    assert.deepEqual(decide(DEFAULT_LIMITS, { sessionUsd: 0, monthUsd: 0 }), {
      allowed: true,
      warn: null,
    });
    // It takes a priced amount at the limit to refuse; unpriced rows cannot
    // supply it.
    assert.equal(decide(DEFAULT_LIMITS, { sessionUsd: DEFAULT_LIMITS.sessionUsd, monthUsd: 0 }).allowed, false);
  });

  it("formats US dollars in the learner's notation", () => {
    assert.equal(formatUsd(0.12), "0,12");
    assert.equal(formatUsd(3.4), "3,40");
    assert.equal(formatLimit(10), "10");
    assert.equal(formatLimit(0.5), "0,50");
  });
});
