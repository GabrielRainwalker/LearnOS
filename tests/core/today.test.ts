/**
 * S-147 — the pure "today" plan.
 *
 * `planToday` is a display heuristic: it fills the minutes the learner has in
 * priority order (due retrievals, the concurso's weakest object, then where the
 * learner stopped) and never plans more time than was offered. It reads no
 * store and writes nothing; the schedule itself is untouched.
 */
import assert from "node:assert/strict";
import { describe, it } from "node:test";

import { planToday, type TodayBlock, type TodayInput } from "../../src/core/today.ts";

function input(overrides: Partial<TodayInput> = {}): TodayInput {
  return {
    date: "2026-11-30",
    minutesAvailable: 60,
    due: [
      { targetId: "revisao-a", estMin: 5 },
      { targetId: "revisao-b", estMin: 5 },
    ],
    concurso: {
      profileId: "enade-2026",
      weakest: { label: "algoritmos", targetId: "algoritmos-1" },
    },
    resume: { targetId: "livro-a-cap2-aplicar", label: "[Livro A] · cap. 2" },
    ...overrides,
  };
}

function planned(plan: readonly TodayBlock[]): number {
  return plan.reduce((total, block) => total + block.minutes, 0);
}

describe("S-147 — today's plan", () => {
  it("fills the minutes in order review, concurso, continue", () => {
    const plan = planToday(input({ minutesAvailable: 60 }));

    assert.deepEqual(
      plan.map((block) => block.kind),
      ["review", "review", "concurso", "continue"],
      "due retrievals come first, then the weakest concurso object, then the continuation",
    );
    assert.equal(plan[0]?.label.includes("revisao-a"), true);
    assert.equal(plan[1]?.label.includes("revisao-b"), true);
    assert.equal(plan[2]?.command, "/study algoritmos-1");
    assert.equal(plan[3]?.command, "/study livro-a-cap2-aplicar");
    assert.equal(planned(plan), 60, "the plan uses every minute offered");
  });

  it("never plans more minutes than available", () => {
    const plan = planToday(
      input({
        minutesAvailable: 12,
        due: [
          { targetId: "revisao-a", estMin: 5 },
          { targetId: "revisao-b", estMin: 5 },
          { targetId: "revisao-c", estMin: 5 },
        ],
      }),
    );

    assert.deepEqual(
      plan.map((block) => block.minutes),
      [5, 5, 2],
      "the last due retrieval takes only the minutes that remain",
    );
    assert.ok(planned(plan) <= 12);
    assert.equal(planned(plan), 12);
  });

  it("zero minutes gives an empty plan", () => {
    assert.deepEqual(planToday(input({ minutesAvailable: 0 })), []);
    assert.deepEqual(planToday(input({ minutesAvailable: -30 })), [], "a negative offer is still no time");
  });
});
