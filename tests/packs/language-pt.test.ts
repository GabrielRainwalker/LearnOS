/**
 * S-159 — `language.pt`: interpretation of real texts, critical reading and the
 * weekly writing by rubric.
 *
 * The reading keys live behind the S-138 resolver, so this pack only delegates:
 * a missing item or a missing key never passes. The writing grade comes from
 * `validateRubricResult` and is always formative — a rubric grade is feedback,
 * never a verification and never a slot.
 */
import assert from "node:assert/strict";
import { afterEach, beforeEach, describe, it } from "node:test";

import { Harness, MemoryStore } from "../../src/core/controller.ts";
import type { Rubric } from "../../src/core/rubric.ts";
import type { Target } from "../../src/core/types.ts";
import {
  FORMATIVE_NOTE,
  gradeWriting,
  LANGUAGE_PT_ID,
  LANGUAGE_PT_VERSION,
  languagePtPack,
  setEssayRuleResolver,
  WRITING_MAX_LINES,
  writingOpinionRubric,
} from "../../src/packs/language-pt/index.ts";
import {
  type ReadingCategory,
  type ReadingKey,
  type ReadingResolver,
  setReadingResolver,
} from "../../src/packs/reading/index.ts";

const SOURCE = "opiniao-cidade";
const SOURCE_TEXT = "O ruído da cidade cresceu junto com o comércio. Os moradores não foram ouvidos.";

interface FixtureItem {
  itemId: string;
  category: ReadingCategory;
  prompt: string;
  options?: string[];
  key: ReadingKey;
}

const ITEMS: readonly FixtureItem[] = [
  {
    itemId: "i-problema",
    category: "reconhecer",
    prompt: "Qual é o problema que o texto descreve no parágrafo 1?",
    key: { kind: "short", answer: "o ruído da cidade" },
  },
  {
    itemId: "i-quem",
    category: "reconhecer",
    prompt: "Quem o texto diz que não foi ouvido?",
    options: ["A prefeitura", "Os moradores", "As empresas"],
    key: { kind: "multiple_choice", answer: "Os moradores" },
  },
  {
    itemId: "i-causa",
    category: "reconhecer",
    prompt: "O texto atribui o aumento do ruído ao comércio.",
    key: { kind: "true_false", answer: true },
  },
  {
    itemId: "i-efeito",
    category: "reconhecer",
    prompt: "Que efeito o texto espera de uma política de ruído?",
    key: { kind: "short", answer: "reduzir o barulho" },
  },
  {
    itemId: "i-critica",
    category: "reconhecer",
    prompt: "Qual é a tese do texto e qual argumento é mais fraco?",
    options: [
      "A tese é limitar o ruído; o argumento mais fraco é o dado de comércio, que não é citado.",
      "O texto não tem tese; só descreve a cidade.",
      "A tese é ampliar o comércio; o argumento mais fraco é a voz dos moradores.",
    ],
    key: {
      kind: "multiple_choice",
      answer: "A tese é limitar o ruído; o argumento mais fraco é o dado de comércio, que não é citado.",
    },
  },
];

const resolver: ReadingResolver = {
  key(itemId) {
    return ITEMS.find((item) => item.itemId === itemId)?.key ?? null;
  },
  pool(sourceId, chapterOrd, category) {
    if (sourceId !== SOURCE || chapterOrd !== 1) return [];
    return ITEMS.filter((item) => item.category === category).map((item) => item.itemId);
  },
  prompt(itemId) {
    const item = ITEMS.find((candidate) => candidate.itemId === itemId);
    if (!item) return null;
    return item.options === undefined ? { text: item.prompt } : { text: item.prompt, options: item.options };
  },
};

function interpretationTarget(): Target {
  return {
    targetId: "pt-interpretacao-opiniao-cidade",
    statement: "Responder, com o texto fechado, às perguntas de interpretação e à de leitura crítica.",
    domainId: LANGUAGE_PT_ID,
    domainVersion: LANGUAGE_PT_VERSION,
    retention: "consultar",
    requiredSlots: ["closed_production"],
    hiddenCues: [SOURCE_TEXT],
    publicParameters: {
      kind: "interpretation",
      sourceId: SOURCE,
      chapterOrd: 1,
      category: "reconhecer",
      itemIds: ["i-problema", "i-quem", "i-causa", "i-efeito"],
      criticalItemId: "i-critica",
    },
  };
}

function criticalTarget(itemId = "i-critica"): Target {
  return {
    targetId: `pt-critica-${itemId}`,
    statement: "Identificar a tese e o argumento mais fraco do texto.",
    domainId: LANGUAGE_PT_ID,
    domainVersion: LANGUAGE_PT_VERSION,
    retention: "consultar",
    requiredSlots: ["closed_production"],
    hiddenCues: [],
    publicParameters: { kind: "critical_reading", sourceId: SOURCE, chapterOrd: 1, category: "reconhecer", itemId },
  };
}

function writingTarget(): Target {
  return {
    targetId: "pt-escrita-semana",
    statement: "Escrever, em até 30 linhas, um texto de opinião sobre a leitura da semana.",
    domainId: LANGUAGE_PT_ID,
    domainVersion: LANGUAGE_PT_VERSION,
    retention: "consultar",
    requiredSlots: [],
    hiddenCues: [],
    publicParameters: { kind: "writing", maxLines: WRITING_MAX_LINES },
  };
}

const CORRECT = "1. o ruído da cidade\n2. b\n3. v\n4. reduzir o barulho\n5. a\n";

const EDITAL_RUBRIC: Rubric = {
  rubricId: "edital-redacao-enade",
  official: true,
  criteria: [
    {
      id: "tese",
      title: "Tese",
      levels: [
        { score: 0, descriptor: "Sem tese." },
        { score: 2, descriptor: "Tese explícita." },
      ],
    },
    {
      id: "repertorio",
      title: "Repertório",
      levels: [
        { score: 0, descriptor: "Sem repertório." },
        { score: 2, descriptor: "Repertório pertinente." },
      ],
    },
  ],
};

function perfectProposal(rubric: Rubric): unknown {
  return {
    rubricId: rubric.rubricId,
    scores: rubric.criteria.map((criterion) => ({
      criterionId: criterion.id,
      score: Math.max(...criterion.levels.map((level) => level.score)),
      justification: "Atende ao critério.",
    })),
  };
}

beforeEach(() => setReadingResolver(resolver));
afterEach(() => {
  setReadingResolver(null);
  setEssayRuleResolver(null);
});

describe("S-159 — language.pt pack", () => {
  it("interpretation answers are verified by the stored key", () => {
    const parsed = languagePtPack.parseSubmission(CORRECT);
    assert.equal(parsed.formatError, null);

    const verified = languagePtPack.verify(interpretationTarget(), parsed.values);
    assert.equal(verified.ok, true, "every answer matches the stored key");
    assert.deepEqual(
      verified.fields.map((field) => field.field),
      ["q1", "q2", "q3", "q4", "q5"],
    );

    const wrong = languagePtPack.parseSubmission(CORRECT.replace("2. b", "2. c"));
    const failed = languagePtPack.verify(interpretationTarget(), wrong.values);
    assert.equal(failed.ok, false, "a wrong option never passes");
    assert.deepEqual(failed.failedFields, ["q2"], "only the wrong question is reported");

    const unknown = interpretationTarget();
    const unknownItem = {
      ...unknown,
      publicParameters: { ...unknown.publicParameters, criticalItemId: "i-inexistente" },
    };
    assert.equal(languagePtPack.verify(unknownItem, parsed.values).ok, false, "an unknown item never passes");

    assert.equal(
      languagePtPack.verify(interpretationTarget(), parsed.values).ok,
      true,
      "the resolver, not the model, decides",
    );
  });

  it("the critical-reading question has a stored key and no model grading", () => {
    // The correct letter resolves through the stored key's option text.
    assert.equal(languagePtPack.parseSubmission("b").values["answer"], "b");
    assert.equal(languagePtPack.verify(criticalTarget(), { answer: "a" }).ok, true);
    assert.equal(languagePtPack.verify(criticalTarget(), { answer: "(A)" }).ok, true);
    assert.equal(languagePtPack.verify(criticalTarget(), { answer: "b" }).ok, false);

    // A model score is not an answer: it never turns a wrong letter into a pass
    // and it never changes the verdict of a right one.
    const withModelScore = { answer: "c", score: 10, grade: "excelente", fluency: "fluente" };
    assert.equal(languagePtPack.verify(criticalTarget(), withModelScore).ok, false);
    assert.equal(languagePtPack.verify(criticalTarget(), { ...withModelScore, answer: "a" }).ok, true);

    // An item whose key the resolver does not hold never passes, whatever the prose.
    assert.equal(languagePtPack.verify(criticalTarget("i-sem-chave"), { answer: "a", score: 10 }).ok, false);
    assert.deepEqual(languagePtPack.parseSubmission("b").values, { answer: "b" });
  });

  it("the opinion text is hidden while answering", () => {
    const harness = Harness.begin(languagePtPack, new MemoryStore(), "s159-texto", interpretationTarget());
    assert.equal(harness.snapshot().sourceVisibility, "visible", "reading first: the text is visible");

    const decision = harness.acceptTurn({
      phase: "Target",
      actionKind: "attempt",
      instruction: "Responda com o texto fechado.",
      // The model claims the text stays visible; the harness overrides it.
      sourceVisibility: "visible",
      hintLevel: "none",
      diagnosis: null,
    });
    assert.equal(decision.status, "accepted");
    assert.equal(harness.snapshot().phase, "ClosedAttempt");
    assert.equal(harness.snapshot().sourceVisibility, "hidden", "the harness, not the turn, hides the source");

    const outcome = harness.submitAttempt(CORRECT);
    assert.equal(outcome.verification.ok, true);
    assert.equal(outcome.attempt.sourceVisibility, "hidden", "the attempt is recorded with the text closed");

    const params = JSON.stringify(interpretationTarget().publicParameters);
    assert.equal(params.includes(SOURCE_TEXT), false, "the text itself is a source, never an item parameter");
  });

  it("an essay with a confirmed concurso rule uses the edital rubric", () => {
    setEssayRuleResolver({
      activeEssayRule: () => ({ confirmed: true, rubric: EDITAL_RUBRIC }),
    });

    const grade = gradeWriting(perfectProposal(EDITAL_RUBRIC));
    assert.equal(grade.rubricId, "edital-redacao-enade", "the edital's rubric is the one applied");
    assert.deepEqual(
      grade.scores.map((score) => score.criterionId),
      ["tese", "repertorio"],
      "the edital's criteria, not the pack's",
    );
    assert.equal(grade.rubricSource, "edital");
    assert.equal(grade.label, "formativa", "the weekly writing is never an official grade");
    assert.equal(grade.formative, true);
    assert.equal(grade.note, FORMATIVE_NOTE);

    // A proposal the edital rubric does not authorize is still refused.
    assert.throws(
      () =>
        gradeWriting({
          rubricId: "edital-redacao-enade",
          scores: [{ criterionId: "tese", score: 1, justification: "Meio caminho." }],
        }),
      /fora dos níveis|faltam critérios/,
    );

    // An unconfirmed rule never selects an edital rubric.
    setEssayRuleResolver({
      activeEssayRule: () => ({ confirmed: false, rubric: EDITAL_RUBRIC }),
    });
    const draft = gradeWriting(perfectProposal(writingOpinionRubric()));
    assert.equal(draft.rubricSource, "pack");
    assert.equal(draft.rubricId, "writing-opinion");

    // A confirmed rule without a notice rubric keeps the pack's rubric too.
    setEssayRuleResolver({ activeEssayRule: () => ({ confirmed: true, rubric: null }) });
    assert.equal(gradeWriting(perfectProposal(writingOpinionRubric())).rubricSource, "pack");
  });

  it("a writing grade is formative and fills no reading slot", () => {
    const rubric = writingOpinionRubric();
    const grade = gradeWriting(perfectProposal(rubric));
    assert.equal(grade.label, "formativa");
    assert.equal(grade.total, grade.max, "every criterion at its top level");
    assert.equal(grade.note, FORMATIVE_NOTE);

    // A writing target is never verified: the rubric grade is feedback, not a slot.
    const writingVerification = languagePtPack.verify(writingTarget(), { answer: "Texto da semana." });
    assert.equal(writingVerification.ok, false);
    assert.deepEqual(writingVerification.failedFields, ["rubrica"]);

    const writing = Harness.begin(languagePtPack, new MemoryStore(), "s159-escrita", writingTarget());
    writing.acceptTurn({
      phase: "Target",
      actionKind: "attempt",
      instruction: "Escreva o texto da semana com a fonte fechada.",
      sourceVisibility: "hidden",
      hintLevel: "none",
      diagnosis: null,
    });
    const written = writing.submitAttempt("A cidade precisa de uma política de ruído.\n\nO comércio cresceu.");
    assert.equal(written.verification.ok, false);
    assert.equal(written.slotFilled, null, "a writing answer fills no slot");
    assert.deepEqual(writing.snapshot().slots, []);
    assert.equal(gradeWriting(perfectProposal(rubric)).formative, true, "grading still changes no slot");

    // A reading slot filled by a reading answer is untouched by the writing grade.
    const reading = Harness.begin(languagePtPack, new MemoryStore(), "s159-leitura", criticalTarget());
    reading.acceptTurn({
      phase: "Target",
      actionKind: "attempt",
      instruction: "Identifique a tese e o argumento mais fraco com o texto fechado.",
      sourceVisibility: "hidden",
      hintLevel: "none",
      diagnosis: null,
    });
    const answered = reading.submitAttempt("a");
    assert.equal(answered.verification.ok, true);
    assert.equal(answered.slotFilled, "closed_production");
    gradeWriting(perfectProposal(rubric));
    assert.deepEqual(
      reading.snapshot().slots.map((slot) => slot.slot),
      ["closed_production"],
      "the writing grade never adds a reading slot",
    );
  });
});
