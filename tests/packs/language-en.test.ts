/**
 * S-98 — `language.en` pack: vocabulary and reading, verified deterministically.
 *
 * The answers live in pack code, keyed by item id (the catalog names the prompt
 * or the passage + question ids); the catalog only carries prompts, so a tutor
 * that reads it learns no answer. Every answer is still a hidden cue, so a hint
 * cannot state it (invariant 4).
 *
 * Oracle: docs/specs/S-98.md.
 */
import assert from "node:assert/strict";
import { describe, it } from "node:test";

import { normalizeForCues } from "../../src/core/tutor-turn.ts";
import type { Target } from "../../src/core/types.ts";
import { loadCatalog } from "../../src/packs/catalog.ts";
import {
  LANGUAGE_EN_ID,
  LANGUAGE_EN_VERSION,
  languageEnPack,
  normalizeAnswer,
  parseSubmission,
  READING_ITEMS,
  readingAccepted,
  readingParameters,
  readParameters,
  VOCABULARY_ITEMS,
  varyItem,
  vocabularyAccepted,
  vocabularyParameters,
} from "../../src/packs/language-en/index.ts";

const vocabTarget: Target = {
  targetId: "en-vocab-science",
  statement: "Dizer em inglês o termo que cada definição descreve, com a fonte fechada.",
  domainId: LANGUAGE_EN_ID,
  domainVersion: LANGUAGE_EN_VERSION,
  retention: "fluente",
  requiredSlots: languageEnPack.defaultSlots("fluente"),
  hiddenCues: [],
  publicParameters: vocabularyParameters(VOCABULARY_ITEMS[0] ?? assert.fail("photosynthesis item")),
};

const readingTarget: Target = {
  targetId: "en-reading-short",
  statement: "Responder, com a fonte fechada, às perguntas de compreensão do texto.",
  domainId: LANGUAGE_EN_ID,
  domainVersion: LANGUAGE_EN_VERSION,
  retention: "consultar",
  requiredSlots: languageEnPack.defaultSlots("consultar"),
  hiddenCues: [],
  publicParameters: readingParameters(READING_ITEMS[0] ?? assert.fail("tidal-energy passage")),
};

function item(prompt: string): Target {
  const found = VOCABULARY_ITEMS.find((candidate) => candidate.prompt === prompt);
  assert.ok(found, `no vocabulary item for '${prompt}'`);
  return { ...vocabTarget, publicParameters: vocabularyParameters(found) };
}

/** The visible half of a target: every catalog field except the leak registry. */
function visible(target: Target): string {
  return JSON.stringify({
    targetId: target.targetId,
    statement: target.statement,
    domainId: target.domainId,
    domainVersion: target.domainVersion,
    retention: target.retention,
    requiredSlots: target.requiredSlots,
    discipline: target.discipline,
    skills: target.skills,
    deps: target.deps,
    publicParameters: target.publicParameters,
  });
}

function answerInAnswers(answer: string, answers: readonly string[]): boolean {
  const wanted = normalizeForCues(answer);
  return answers.some((candidate) => normalizeForCues(candidate) === wanted);
}

describe("S-98 — language.en pack", () => {
  it("vocabulary accepts listed forms after normalization and nothing else", () => {
    const photosynthesis = item("Processo pelo qual as plantas transformam luz em energia química.");

    for (const written of [
      "photosynthesis",
      "  Photosynthesis  ",
      "PHOTOSYNTHESIS",
      // NFKC turns full-width letters into ASCII ones before the comparison.
      "ｐｈｏｔｏｓｙｎｔｈｅｓｉｓ",
    ]) {
      const parsed = parseSubmission(written);
      assert.equal(parsed.formatError, null, `${written} is an answer`);
      const result = languageEnPack.verify(photosynthesis, parsed.values);
      assert.equal(result.ok, true, `'${written}' should verify`);
      assert.deepEqual(result.failedFields, []);
      assert.deepEqual(
        result.fields.map((field) => field.field),
        ["answer"],
        "vocabulary has exactly one field",
      );
    }

    for (const wrong of ["photosynthesi", "photosynthesis.", "photosynthesises", "fotossíntese", "evaporation"]) {
      const result = languageEnPack.verify(photosynthesis, parseSubmission(wrong).values);
      assert.equal(result.ok, false, `'${wrong}' must not verify`);
      assert.deepEqual(result.failedFields, ["answer"]);
    }

    // Each prompt knows its own answer, and only that one.
    const evaporation = item("Passagem da água líquida para o vapor, sem ferver necessariamente.");
    assert.equal(languageEnPack.verify(evaporation, parseSubmission("evaporation").values).ok, true);
    assert.equal(languageEnPack.verify(evaporation, parseSubmission("photosynthesis").values).ok, false);

    // A prompt the pack does not know has no accepted form: it never verifies.
    const unknown = {
      ...vocabTarget,
      publicParameters: { kind: "vocabulary", prompt: "Outra definição.", lang: "pt" },
    };
    assert.equal(languageEnPack.verify(unknown, parseSubmission("photosynthesis").values).ok, false);

    // A production with nothing to answer is a format error, not a wrong answer.
    assert.notEqual(parseSubmission("   \n  ").formatError, null);
  });

  it("reading reports exactly the wrong questions", () => {
    const tidal = readingTarget;
    assert.deepEqual(readParameters(tidal.publicParameters).kind, "reading");

    const allRight = parseSubmission(["1. moving water", "2. twice a day", "3. the moon and the sun"].join("\n"));
    const right = languageEnPack.verify(tidal, allRight.values);
    assert.equal(right.ok, true);
    assert.deepEqual(right.failedFields, []);
    assert.deepEqual(
      right.fields.map((field) => field.field),
      ["q1", "q2", "q3"],
      "one field per question, in order",
    );

    const oneWrong = languageEnPack.verify(
      tidal,
      parseSubmission(["1. moving water", "2. once a day", "3. the moon and the sun"].join("\n")).values,
    );
    assert.equal(oneWrong.ok, false);
    assert.deepEqual(oneWrong.failedFields, ["q2"], "only the wrong question fails");

    const missing = languageEnPack.verify(
      tidal,
      parseSubmission(["1. moving water", "3. the moon and the sun"].join("\n")).values,
    );
    assert.deepEqual(missing.failedFields, ["q2"], "a skipped question fails; the later one still counts");

    const twoWrong = languageEnPack.verify(tidal, parseSubmission("1. water\n2. once a day\n3. gravity").values);
    assert.deepEqual(twoWrong.failedFields, ["q2", "q3"], "failed fields stay in question order");

    // The other passage is known to the same verifier.
    const urban = {
      ...readingTarget,
      publicParameters: readingParameters(READING_ITEMS[1] ?? assert.fail("urban-trees passage")),
    };
    assert.equal(
      languageEnPack.verify(
        urban,
        parseSubmission(
          ["1. concrete and asphalt", "2. help rain soak into the ground", "3. the shade it will give"].join("\n"),
        ).values,
      ).ok,
      true,
    );

    // With options, the answer is the letter; the correct option's text decides it.
    const parameters = readParameters(tidal.publicParameters);
    if (parameters.kind !== "reading") assert.fail("tidal-energy is a reading item");
    const withOptions = {
      ...tidal,
      publicParameters: {
        ...tidal.publicParameters,
        questions: parameters.questions.map((question, index) =>
          index === 0 ? { ...question, options: ["Wind", "Moving water", "Coal"] } : question,
        ),
      },
    };
    assert.equal(
      languageEnPack.verify(
        withOptions,
        parseSubmission(["1. B", "2. twice a day", "3. the moon and the sun"].join("\n")).values,
      ).ok,
      true,
      "the letter of the correct option verifies",
    );
    const wrongOption = languageEnPack.verify(
      withOptions,
      parseSubmission(["1. c", "2. twice a day", "3. the moon and the sun"].join("\n")).values,
    );
    assert.deepEqual(wrongOption.failedFields, ["q1"]);
    const optionText = languageEnPack.verify(
      withOptions,
      parseSubmission(["1. Moving water", "2. twice a day", "3. the moon and the sun"].join("\n")).values,
    );
    assert.deepEqual(optionText.failedFields, ["q1"], "an item with options is answered by letter");

    // A passage the pack does not know never verifies.
    const unknown = {
      ...tidal,
      publicParameters: { ...tidal.publicParameters, passageSourceId: "missing-passage" },
    };
    assert.equal(languageEnPack.verify(unknown, allRight.values).ok, false);
  });

  it("varyItem cycles the item list of the same kind, deterministically", () => {
    const base = vocabularyParameters(VOCABULARY_ITEMS[0] ?? assert.fail("photosynthesis item"));
    const seen = new Set<string>();
    for (let seed = 0; seed < VOCABULARY_ITEMS.length - 1; seed++) {
      const varied = varyItem(base, seed);
      const parameters = readParameters(varied.publicParameters);
      assert.equal(parameters.kind, "vocabulary", "a vocabulary item varies into another vocabulary item");
      if (parameters.kind !== "vocabulary") assert.fail("vocabulary item expected");
      assert.notEqual(parameters.prompt, VOCABULARY_ITEMS[0]?.prompt, "a varied item never repeats the current one");
      seen.add(parameters.prompt);
      assert.deepEqual(varyItem(base, seed), varied, "the same seed yields the same item");
    }
    assert.equal(seen.size, VOCABULARY_ITEMS.length - 1, "every other vocabulary item is reachable");

    const readingBase = readingParameters(READING_ITEMS[0] ?? assert.fail("tidal-energy passage"));
    const other = readParameters(varyItem(readingBase, 0).publicParameters);
    assert.equal(other.kind, "reading");
    if (other.kind !== "reading") assert.fail("reading item expected");
    assert.equal(other.passageSourceId, READING_ITEMS[1]?.itemId);
    const back = readParameters(varyItem(other, 0).publicParameters);
    if (back.kind !== "reading") assert.fail("reading item expected");
    assert.equal(back.passageSourceId, READING_ITEMS[0]?.itemId);
  });

  it("no catalog field contains an answer; every answer is a hidden cue", () => {
    const { targets } = loadCatalog(LANGUAGE_EN_ID);
    const vocab = targets.find((target) => target.targetId === "en-vocab-science");
    const reading = targets.find((target) => target.targetId === "en-reading-short");
    assert.ok(vocab, "en-vocab-science is in the catalog");
    assert.ok(reading, "en-reading-short is in the catalog");

    assert.equal(vocab.retention, "fluente");
    assert.equal(reading.retention, "consultar");
    assert.deepEqual(vocab.skills, ["en-vocabulary"]);
    assert.deepEqual(reading.skills, ["en-reading"]);
    assert.equal(vocab.discipline, "Inglês");
    assert.equal(reading.discipline, "Inglês");
    assert.equal(VOCABULARY_ITEMS.length, 12, "the vocabulary target owns 12 items");
    assert.equal(READING_ITEMS.length, 2, "the reading target owns 2 passages");

    const vocabularyAnswers = VOCABULARY_ITEMS.flatMap((candidate) => vocabularyAccepted(candidate.prompt));
    const readingAnswers = READING_ITEMS.flatMap((passage) =>
      passage.questions.flatMap((question) => readingAccepted(passage.itemId, question.id)),
    );

    for (const [target, answers] of [
      [vocab, vocabularyAnswers],
      [reading, readingAnswers],
    ] as const) {
      const json = normalizeForCues(visible(target));
      for (const answer of answers) {
        assert.equal(
          json.includes(normalizeForCues(answer)),
          false,
          `a visible catalog field of ${target.targetId} contains the answer '${answer}'`,
        );
        assert.ok(
          answerInAnswers(answer, target.hiddenCues),
          `'${answer}' of ${target.targetId} is a hidden cue, so a hint cannot state it`,
        );
      }
    }

    // The catalog states the first item of each target exactly as the pack does.
    assert.deepEqual(vocab.publicParameters, vocabularyParameters(VOCABULARY_ITEMS[0] ?? assert.fail("item")));
    assert.deepEqual(reading.publicParameters, readingParameters(READING_ITEMS[0] ?? assert.fail("passage")));
    assert.equal(normalizeAnswer("  TIDES "), "tides");
  });
});
