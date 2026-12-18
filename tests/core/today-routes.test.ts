/**
 * S-243 — today's blocks carry the target's material and where Abrir goes.
 *
 * Study/continue/concurso-with-target blocks go to the material's study screen;
 * review blocks go to Revisões and name the material and chapter, never the
 * target id.
 */
import assert from "node:assert/strict";
import { describe, it } from "node:test";

import { planToday, type TodayInput } from "../../src/core/today.ts";

function input(overrides: Partial<TodayInput> = {}): TodayInput {
  return {
    date: "2026-12-14",
    minutesAvailable: 90,
    due: [],
    concurso: null,
    resume: null,
    ...overrides,
  };
}

describe("S-243 — today's block routes", () => {
  it("study blocks carry the target's material and route to estudar", () => {
    const plan = planToday(
      input({
        concurso: {
          profileId: "enade-2026",
          weakest: {
            label: "Complexidade",
            targetId: "alvo-concurso",
            sourceIds: ["livro-concurso", "livro-outro"],
          },
        },
        resume: {
          targetId: "alvo-continuar",
          label: "Capítulo 10",
          sourceIds: ["livro-continuar"],
        },
      }),
    );

    const concurso = plan.find((block) => block.kind === "concurso");
    const continuation = plan.find((block) => block.kind === "continue");
    assert.ok(concurso !== undefined && continuation !== undefined);
    assert.equal(concurso.sourceId, "livro-concurso", "the first sourceIds entry is the material");
    assert.equal(concurso.route, "estudar");
    assert.equal(continuation.sourceId, "livro-continuar");
    assert.equal(continuation.route, "estudar");

    const planWithoutTarget = planToday(
      input({
        concurso: { profileId: "enade-2026", weakest: { label: "Gestão", targetId: null } },
      }),
    );
    const block = planWithoutTarget.find((entry) => entry.kind === "concurso");
    assert.ok(block !== undefined);
    assert.equal(block.sourceId, null);
    assert.equal(block.route, "concursos", "a concurso block without a target goes to Concursos");
  });

  it("review blocks route to revisoes and never name a target id", () => {
    const targetId = "alvo-sentinela-revisao";
    const plan = planToday(
      input({
        due: [
          {
            targetId,
            estMin: 5,
            sourceIds: ["livro-biologia"],
            label: "Biologia Geral · Cap. 4 · Imperfeições nos Sólidos",
          },
        ],
      }),
    );

    const review = plan.find((block) => block.kind === "review");
    assert.ok(review !== undefined);
    assert.equal(review.sourceId, "livro-biologia");
    assert.equal(review.route, "revisoes");
    assert.match(review.label, /Biologia Geral/u);
    assert.match(review.label, /Cap\. 4/u);
    assert.match(review.label, /Imperfeições nos Sólidos/u);
    assert.equal(review.label.includes(targetId), false, "the review label never shows the target id");
  });
});
