/**
 * S-171 — `language.es`: Spanish vocabulary, reading, listening and writing in
 * the same format as `language.en` (S-98).
 *
 * The answers live in the pack, keyed by item id; the catalog carries prompts
 * only. Each reading item points at a passage stored as a JSON file and every
 * accepted answer and supporting quote is verbatim text from it. The writing
 * rubric is formative and is validated by the S-99 rubric core.
 *
 * Oracle: docs/specs/S-171.md.
 */
import assert from "node:assert/strict";
import { describe, it } from "node:test";

import { validateRubricResult } from "../../src/core/rubric.ts";
import { ACTION_KINDS, HINT_LEVELS, type Target } from "../../src/core/types.ts";
import { loadCatalog, loadCatalogSet } from "../../src/packs/catalog.ts";
import { languageEnPack } from "../../src/packs/language-en/index.ts";
import {
  LANGUAGE_ES_ID,
  LANGUAGE_ES_VERSION,
  languageEsPack,
  loadPassage,
  parseSubmission,
  READING_ITEMS,
  readingAccepted,
  readingParameters,
  readParameters,
  VOCABULARY_ITEMS,
  vocabularyAccepted,
  vocabularyParameters,
  writingB1Rubric,
} from "../../src/packs/language-es/index.ts";
import { idiomasView } from "../../web/views/idiomas.ts";

function vocabularyTarget(index: number): Target {
  const item = VOCABULARY_ITEMS[index] ?? assert.fail(`vocabulary item ${index}`);
  return {
    targetId: "es-vocab-science",
    statement: "Dizer em espanhol o termo que cada definição descreve, com a fonte fechada.",
    domainId: LANGUAGE_ES_ID,
    domainVersion: LANGUAGE_ES_VERSION,
    retention: "fluente",
    requiredSlots: languageEsPack.defaultSlots("fluente"),
    hiddenCues: [],
    publicParameters: vocabularyParameters(item),
  };
}

function readingTarget(index = 0): Target {
  const item = READING_ITEMS[index] ?? assert.fail(`reading item ${index}`);
  return {
    targetId: "es-reading-short",
    statement: "Responder, com a fonte fechada, às perguntas de compreensão do texto.",
    domainId: LANGUAGE_ES_ID,
    domainVersion: LANGUAGE_ES_VERSION,
    retention: "consultar",
    requiredSlots: languageEsPack.defaultSlots("consultar"),
    hiddenCues: [],
    publicParameters: readingParameters(item),
  };
}

describe("S-171 — language.es pack", () => {
  it("the pack validates like language.en", () => {
    assert.equal(languageEsPack.id, LANGUAGE_ES_ID);
    assert.equal(languageEsPack.version, LANGUAGE_ES_VERSION);

    assert.deepEqual(languageEsPack.defaultSlots("fluente"), [
      "closed_production",
      "new_item_execution",
      "later_retrieval",
    ]);
    assert.deepEqual(languageEsPack.defaultSlots("consultar"), ["closed_production"]);
    assert.deepEqual(languageEsPack.defaultSlots("descartar"), []);

    // The retention policy and the instruction surface are exactly English's:
    // the Spanish pack mirrors `language.en`, it does not invent a behaviour.
    for (const retention of ["fluente", "consultar", "descartar"] as const) {
      assert.deepEqual(
        languageEsPack.defaultSlots(retention),
        languageEnPack.defaultSlots(retention),
        `${retention} grants the same slots as language.en`,
      );
    }
    for (const action of ACTION_KINDS) {
      for (const hint of HINT_LEVELS) {
        assert.ok(
          languageEsPack.canonicalInstruction(action, hint).trim() !== "",
          `${action}/${hint} has a canonical instruction`,
        );
      }
    }

    const { targets } = loadCatalog(LANGUAGE_ES_ID);
    assert.equal(targets.length, 4, "vocabulary, reading, listening and writing targets");

    const kinds = targets.map((target) => readParameters(target.publicParameters).kind).sort();
    assert.deepEqual(kinds, ["listening", "reading", "vocabulary", "writing"]);

    for (const target of targets) {
      assert.equal(target.domainId, LANGUAGE_ES_ID);
      assert.equal(target.domainVersion, LANGUAGE_ES_VERSION);
      assert.equal(target.discipline, "Espanhol");
      assert.ok(target.statement.trim() !== "");
      const allowed = languageEsPack.defaultSlots(target.retention);
      for (const slot of target.requiredSlots) {
        assert.ok(allowed.includes(slot), `${target.targetId} asks for a slot its retention grants`);
      }
    }

    const vocab = targets.find((target) => target.targetId === "es-vocab-science");
    const reading = targets.find((target) => target.targetId === "es-reading-short");
    assert.ok(vocab, "es-vocab-science is in the catalog");
    assert.ok(reading, "es-reading-short is in the catalog");
    assert.equal(vocab.retention, "fluente");
    assert.equal(reading.retention, "consultar");
    assert.deepEqual(vocab.skills, ["es-vocabulary"]);
    assert.deepEqual(reading.skills, ["es-reading"]);
    assert.equal(VOCABULARY_ITEMS.length, 12, "the vocabulary target owns 12 items");
    assert.equal(READING_ITEMS.length, 2, "the reading target owns 2 passages");

    // The catalog states the first item of each target exactly as the pack does.
    assert.deepEqual(vocab.publicParameters, vocabularyParameters(VOCABULARY_ITEMS[0] ?? assert.fail("item")));
    assert.deepEqual(reading.publicParameters, readingParameters(READING_ITEMS[0] ?? assert.fail("passage")));

    // The submission format is the one language.en established.
    assert.deepEqual(parseSubmission("1. primera\n2. segunda").values, { q1: "primera", q2: "segunda" });
    assert.deepEqual(parseSubmission("respuesta: fotosíntesis").values, { answer: "fotosíntesis" });
    assert.notEqual(parseSubmission("   \n  ").formatError, null);
  });

  it("reading answers are verified by the stored key", () => {
    for (const [index, item] of READING_ITEMS.entries()) {
      const target = readingTarget(index);
      assert.equal(readParameters(target.publicParameters).kind, "reading");

      const correct = parseSubmission(
        item.questions.map((question, position) => `${position + 1}. ${question.accepted[0]}`).join("\n"),
      );
      assert.equal(correct.formatError, null, `${item.itemId} answers are a production`);
      const verified = languageEsPack.verify(target, correct.values);
      assert.equal(verified.ok, true, `${item.itemId} verifies against its stored answers`);
      assert.deepEqual(verified.failedFields, []);
      assert.deepEqual(
        verified.fields.map((field) => field.field),
        item.questions.map((_question, position) => `q${position + 1}`),
        "one field per question, in order",
      );

      assert.deepEqual(
        readingAccepted(item.itemId, item.questions[0]?.id ?? ""),
        item.questions[0]?.accepted ?? [],
        "the accepted forms come from the pack's stored answers",
      );
      assert.deepEqual(readingAccepted(item.itemId, "missing-question"), []);
    }

    // Only the wrong questions fail, and the failed fields stay in question order.
    const target = readingTarget(0);
    const wrong = parseSubmission(
      READING_ITEMS[0]?.questions
        .map((question, position) =>
          position === 1 ? `${position + 1}. una respuesta equivocada` : `${position + 1}. ${question.accepted[0]}`,
        )
        .join("\n") ?? "",
    );
    const failed = languageEsPack.verify(target, wrong.values);
    assert.equal(failed.ok, false);
    assert.deepEqual(failed.failedFields, ["q2"]);

    // A passage the pack does not know never verifies.
    const unknown = {
      ...target,
      publicParameters: { ...target.publicParameters, passageSourceId: "missing-passage" },
    };
    const allRight = parseSubmission(
      READING_ITEMS[0]?.questions.map((question, position) => `${position + 1}. ${question.accepted[0]}`).join("\n") ??
        "",
    );
    assert.equal(languageEsPack.verify(unknown, allRight.values).ok, false);

    // Vocabulary uses the same normalization on its single answer.
    const photosynthesis = vocabularyTarget(0);
    assert.equal(languageEsPack.verify(photosynthesis, parseSubmission("  FOTOSÍNTESIS ").values).ok, true);
    assert.equal(languageEsPack.verify(photosynthesis, parseSubmission("fotosintesis").values).ok, true);
    assert.equal(languageEsPack.verify(photosynthesis, parseSubmission("evaporación").values).ok, false);
    assert.deepEqual(vocabularyAccepted(VOCABULARY_ITEMS[0]?.prompt ?? ""), VOCABULARY_ITEMS[0]?.accepted ?? []);
    assert.deepEqual(vocabularyAccepted("Definição que o pack não conhece."), []);
  });

  it("every passage item quotes its passage verbatim", () => {
    for (const item of READING_ITEMS) {
      const passage = loadPassage(item.itemId);
      assert.equal(passage.sourceId, item.itemId, `${item.itemId} loads its own passage file`);
      assert.ok(passage.blocks.length > 0, `${item.itemId} has blocks`);
      const text = passage.blocks.map((block) => block.verbatim).join("\n");

      for (const question of item.questions) {
        assert.ok(question.quote.trim() !== "", `${question.id} carries a supporting quote`);
        assert.ok(
          text.includes(question.quote),
          `${question.id} quotes '${question.quote}' verbatim from ${item.itemId}`,
        );
        for (const answer of question.accepted) {
          assert.ok(text.includes(answer), `the accepted answer '${answer}' is verbatim in ${item.itemId}`);
        }
      }
    }

    assert.throws(() => loadPassage("missing-passage"), /language\.es/);
  });

  it("the writing rubric validates with validateRubricResult", () => {
    const rubric = writingB1Rubric();
    assert.equal(rubric.rubricId, "writing-b1");
    assert.equal(rubric.official, false);
    assert.ok(rubric.criteria.length > 0);

    const proposal = {
      rubricId: rubric.rubricId,
      scores: rubric.criteria.map((criterion) => ({
        criterionId: criterion.id,
        score: Math.max(...criterion.levels.map((level) => level.score)),
        justification: "Atende ao critério.",
      })),
    };

    const result = validateRubricResult(rubric, proposal);
    assert.equal(result.total, result.max, "every criterion at its top level");
    assert.equal(result.label, "formativa");
    assert.deepEqual(
      result.scores.map((score) => score.criterionId),
      rubric.criteria.map((criterion) => criterion.id),
    );

    assert.throws(
      () =>
        validateRubricResult(rubric, {
          rubricId: rubric.rubricId,
          scores: proposal.scores.slice(0, -1),
        }),
      /faltam critérios/,
    );
    assert.throws(
      () =>
        validateRubricResult(rubric, {
          rubricId: rubric.rubricId,
          scores: proposal.scores.map((score, index) => (index === 0 ? { ...score, score: 99 } : score)),
        }),
      /fora dos níveis/,
    );

    // A writing target is never verified: the rubric is feedback, not a slot.
    const writing: Target = {
      targetId: "es-writing",
      statement: "Escrever, em até 20 linhas, um pequeno texto em espanhol.",
      domainId: LANGUAGE_ES_ID,
      domainVersion: LANGUAGE_ES_VERSION,
      retention: "consultar",
      requiredSlots: [],
      hiddenCues: [],
      publicParameters: { kind: "writing", maxLines: 20 },
    };
    assert.equal(languageEsPack.verify(writing, parseSubmission("Un texto.").values).ok, false);
  });

  it("Idiomas lists Espanhol", () => {
    const catalog = loadCatalogSet();
    const view = idiomasView(null, null, catalog, new Date("2026-12-03T00:00:00Z"));
    const spanish = view.languages.find((language) => language.id === "es");
    assert.ok(spanish, "the Idiomas language list has es");
    assert.equal(spanish.label, "Espanhol");
    assert.equal(spanish.available, true, "the language is available because its pack has targets");
  });
});
