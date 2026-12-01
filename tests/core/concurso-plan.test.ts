import assert from "node:assert/strict";
import { describe, it } from "node:test";

import { concursoPlan, type ObjectStanding } from "../../src/core/concurso-plan.ts";

function standing(overrides: Partial<ObjectStanding> & Pick<ObjectStanding, "skill" | "label">): ObjectStanding {
  return {
    pastQuestions: 0,
    accuracy: null,
    sources: 0,
    pendingCandidates: 0,
    ...overrides,
  };
}

describe("S-156 — concurso study plan", () => {
  it("orders by weakest accuracy, then frequency in past exams", () => {
    const plan = concursoPlan([
      standing({ skill: "redes", label: "Redes de computadores", accuracy: 0.5, pastQuestions: 8 }),
      standing({ skill: "algoritmos", label: "Algoritmos", accuracy: 0.5, pastQuestions: 20 }),
      standing({ skill: "so", label: "Sistemas operacionais", accuracy: 0.2, pastQuestions: 4 }),
    ]);

    assert.deepEqual(
      plan.map((object) => object.skill),
      ["so", "algoritmos", "redes"],
      "the weakest object comes first; a tie goes to the one that falls most in past exams",
    );
  });

  it("never-tried objects come after the weakest tried ones", () => {
    const plan = concursoPlan([
      standing({ skill: "dados", label: "Ciência de dados", accuracy: null, pastQuestions: 100 }),
      standing({ skill: "fraca", label: "A mais fraca", accuracy: 0.1, pastQuestions: 1 }),
      standing({ skill: "circuitos", label: "Circuitos", accuracy: null, pastQuestions: 30 }),
      standing({ skill: "media", label: "Média", accuracy: 0.6, pastQuestions: 2 }),
      standing({ skill: "outra", label: "Outra nunca vista", accuracy: null, pastQuestions: 30 }),
    ]);

    assert.deepEqual(
      plan.map((object) => object.skill),
      ["fraca", "media", "dados", "circuitos", "outra"],
      "an unknown accuracy never outranks a tried object; among never-tried ones frequency still orders",
    );
  });
});
