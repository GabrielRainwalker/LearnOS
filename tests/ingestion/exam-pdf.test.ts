/**
 * S-126 — exam PDF pages, pure side.
 *
 * Page quality decides whether the text layer is usable. Chunking keeps the
 * statement, options and discursive sub-items together by question header, even
 * when a line starts with "A partir" — the V1 bug that dropped options.
 */
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { describe, it } from "node:test";

import { chunkQuestions, type DraftQuestion, pageQuality, validateDraft } from "../../src/ingestion/exam-pdf.ts";

function fixture(name: string): string {
  return readFileSync(new URL(`../fixtures/exam-pdf/${name}`, import.meta.url), "utf8");
}

describe("S-126 exam-pdf", () => {
  it("pageQuality flags the broken-font page as garbled and a normal page as ok", () => {
    assert.equal(pageQuality(fixture("mojibake.txt")), "garbled");
    assert.equal(pageQuality(fixture("two-column.txt")), "ok");
    assert.equal(pageQuality("  \n\t\n"), "empty");
  });

  it("chunkQuestions keeps a stem line starting with 'A partir' inside the statement", () => {
    const chunks = chunkQuestions([{ page: 1, text: fixture("a-partir.txt") }]);

    assert.equal(chunks.length, 1, "the stem line does not start a question of its own");
    const chunk = chunks[0];
    assert.ok(chunk);
    assert.equal(chunk.number, 1);
    assert.equal(chunk.discursive, true);
    assert.match(chunk.text, /^A partir dos dados da tabela, responda aos itens\./);
    assert.match(chunk.text, /a\) Explique por que o primeiro pico aparece em 2θ ≈ 29°\./);
    assert.match(chunk.text, /b\) Calcule o espaçamento interplanar correspondente\./);
  });

  it("chunkQuestions numbers discursive and objective questions separately", () => {
    const chunks = chunkQuestions([
      { page: 1, text: "QUESTÃO 1\nObjetiva um.\nQUESTÃO 2\nObjetiva dois." },
      { page: 2, text: "QUESTÃO DISCURSIVA 1\nDiscursiva um.\nQUESTÃO DISCURSIVA 2\nDiscursiva dois." },
    ]);

    assert.deepEqual(
      chunks.map((chunk) => ({ number: chunk.number, discursive: chunk.discursive })),
      [
        { number: 1, discursive: false },
        { number: 2, discursive: false },
        { number: 1, discursive: true },
        { number: 2, discursive: true },
      ],
    );
    assert.deepEqual(
      chunks.map((chunk) => chunk.page),
      [1, 1, 2, 2],
    );
  });

  it("running headers repeated on most pages are removed", () => {
    const pages = [1, 2, 3].map((page) => ({
      page,
      text: `EXAME NACIONAL 2026 — PROVA\nQUESTÃO ${page}\nTexto da questão ${page}.\nENADE 2026`,
    }));

    const chunks = chunkQuestions(pages);

    assert.equal(chunks.length, 3);
    for (const [index, chunk] of chunks.entries()) {
      assert.ok(!chunk.text.includes("EXAME NACIONAL"), "the running header is gone");
      assert.ok(!chunk.text.includes("ENADE 2026"), "the running footer is gone");
      assert.ok(chunk.text.includes(`Texto da questão ${index + 1}.`), "the question itself is kept");
    }
  });

  it("validateDraft reports duplicate options and a wrong option count", () => {
    const draft: DraftQuestion = {
      number: 4,
      discursive: false,
      page: 2,
      statement: "Qual é o espaçamento interplanar?",
      options: ["0,2087 nm", "0,1808 nm", "0,2087 nm", "0,2500 nm"],
      items: [],
      needsFigure: false,
      problems: [],
    };

    const problems = validateDraft(draft, 5);

    assert.ok(problems.includes("duplicate options"));
    assert.ok(problems.includes("4 options, expected 5"));
    assert.deepEqual(draft.problems, problems, "the draft carries the problems it was validated against");
  });
});
