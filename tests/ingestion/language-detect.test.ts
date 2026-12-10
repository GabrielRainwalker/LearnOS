/**
 * S-187 — the language of an imported source.
 *
 * The detector is a stopword-ratio heuristic over the text itself, so a short
 * sample of a Portuguese, English or Spanish book is enough. The Idiomas area
 * then lists only the sources written in the language the learner selected:
 * an English "Leitura" must never offer a Portuguese physics book.
 */
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, it } from "node:test";

import { detectLanguage, detectSourceLanguage, languageScores } from "../../src/ingestion/language-detect.ts";
import { SqliteEvidenceStore } from "../../src/state/evidence-store.ts";
import { ensureProfile, profilePaths } from "../../src/state/profiles.ts";
import type { IdiomasView } from "../../web/views/idiomas.ts";
import { loadView } from "../../web/views.ts";

const PORTUGUESE = "O mar é profundo e a noite é longa quando o vento passa sobre a costa.";
const ENGLISH = "The sea is deep and the night is long when the wind moves over the coast.";
const SPANISH = "El mar es profundo y la noche es larga cuando el viento pasa sobre la costa.";

describe("S-187 — source language", () => {
  it("detects pt, en and es on short samples", () => {
    assert.equal(detectLanguage(PORTUGUESE), "pt");
    assert.equal(detectLanguage(ENGLISH), "en");
    assert.equal(detectLanguage(SPANISH), "es");

    // The three samples are close in meaning, so the decision comes from the
    // function words; each gets the best ratio and a clear margin.
    const pt = languageScores(PORTUGUESE);
    assert.ok(pt.pt > pt.en, "portuguese wins over english");
    assert.ok(pt.pt > pt.es, "portuguese wins over spanish");
    const en = languageScores(ENGLISH);
    assert.ok(en.en > en.pt && en.en > en.es, "english wins");
    const es = languageScores(SPANISH);
    assert.ok(es.es > es.pt && es.es > es.en, "spanish wins");

    // A table, a formula or a list of names says nothing about language.
    assert.equal(detectLanguage("12 48 91 3.14"), null);
    assert.equal(detectLanguage(""), null);
  });

  it("Idiomas lists only sources in the selected language", () => {
    const dataDir = mkdtempSync(join(tmpdir(), "learning-os-s187-language-"));
    try {
      const paths = profilePaths(dataDir, "default");
      ensureProfile(paths);
      const evidence = new SqliteEvidenceStore(paths.evidenceDb);
      try {
        addReadingSource(evidence, {
          sourceId: "callister",
          title: "Callister — Ciência e Engenharia de Materiais",
          language: "pt",
          quote: "As imperfeições nos sólidos alteram as propriedades do material.",
        });
        addReadingSource(evidence, {
          sourceId: "tidal",
          title: "Tidal power",
          language: "en",
          quote: "Tidal turbines stand on the sea floor and turn with the moving water.",
        });
        addReadingSource(evidence, {
          sourceId: "unknown",
          title: "Tabela de constantes",
          language: null,
          quote: "c 299792458 h 6.62607015",
        });
      } finally {
        evidence.close();
      }

      const view = loadView(paths, "idiomas") as unknown as IdiomasView;
      assert.equal(view.selected, "en");
      assert.deepEqual(
        view.readings.map((reading) => reading.sourceId),
        ["tidal"],
        "only the English source is offered under English",
      );
      assert.equal(
        view.session.some((block) => block.detail.includes("Callister")),
        false,
      );
    } finally {
      rmSync(dataDir, { recursive: true, force: true });
    }
  });
});

function addReadingSource(
  evidence: SqliteEvidenceStore,
  input: { sourceId: string; title: string; language: "pt" | "en" | null; quote: string },
): void {
  const blockId = `${input.sourceId}-b1`;
  evidence.addSource({
    sourceId: input.sourceId,
    hash: `hash-${input.sourceId}`,
    role: "primary",
    authority: 1,
    lineage: "independent",
    title: input.title,
    ...(input.language === null ? {} : { language: input.language }),
  });
  evidence.addBlocks(input.sourceId, [
    { blockId, locator: "p. 1", verbatim: input.quote, extractionConfidence: "high" },
  ]);
  evidence.addReadingItems([
    {
      itemId: `${input.sourceId}-item`,
      sourceId: input.sourceId,
      chapterOrd: 1,
      kind: "short",
      category: "reconhecer",
      prompt: `O que diz o texto de ${input.title}?`,
      key: { kind: "short", answer: "resposta" },
      citations: [{ blockId, quote: input.quote }],
      origin: "manual",
    },
  ]);
}

describe("S-187 — source-language detector helpers", () => {
  it("detectSourceLanguage reads the title and the first blocks", () => {
    assert.equal(detectSourceLanguage("Mecânica dos sólidos", [PORTUGUESE]), "pt");
    assert.equal(detectSourceLanguage(undefined, [ENGLISH]), "en");
  });
});
