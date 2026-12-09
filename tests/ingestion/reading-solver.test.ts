/**
 * S-182 — reading items that survive real books: the solver answers in the
 * item's format, the comparison is tolerant enough for real units and PDF
 * typography, and a discard says what the solver answered and which quote
 * failed.
 */
import assert from "node:assert/strict";
import { describe, it } from "node:test";

import type { Chapter } from "../../src/ingestion/chapters.ts";
import {
  citationProblem,
  citationsValid,
  type GeneratedItem,
  givesAway,
  numericValue,
  parseBooleanAnswer,
  solverAgrees,
  solverMismatchDetail,
} from "../../src/ingestion/reading-items.ts";

function chapter(overrides: Partial<Chapter> = {}): Chapter {
  return { ord: 1, title: "Estruturas cristalinas", startPage: 1, endPage: 10, origin: "manual", ...overrides };
}

function item(overrides: Partial<GeneratedItem> = {}): GeneratedItem {
  return {
    kind: "short",
    category: "reconhecer",
    prompt: "Qual é o defeito pontual mais simples?",
    key: { kind: "short", answer: "lacuna" },
    citations: [{ blockId: "b1", quote: "O defeito pontual mais simples é a lacuna" }],
    ...overrides,
  };
}

const BLOCKS = [
  {
    blockId: "b1",
    page: 3,
    text:
      "A microestrutura sofre defor-\nmação plástica. A relação é n = 2 ^ (G − 1). " +
      "A área é 10² mm² e a ampliação é 250×. A “lacuna” é um sítio vago na rede cris\u00ADtalina.",
  },
];

describe("S-182 — the solver answers in the item's format", () => {
  it("true_false accepts certo, errado and an answer that starts with Falso.", () => {
    assert.equal(parseBooleanAnswer("certo"), true);
    assert.equal(parseBooleanAnswer("errado"), false);
    assert.equal(parseBooleanAnswer("C"), true);
    assert.equal(parseBooleanAnswer("E"), false);
    assert.equal(parseBooleanAnswer("verdadeira"), true);
    assert.equal(parseBooleanAnswer("falsa"), false);
    assert.equal(parseBooleanAnswer("Falso. A energia aumenta com a temperatura."), false);
    assert.equal(parseBooleanAnswer("Certo, a lacuna é um defeito pontual."), true);

    const trueFalse = item({
      kind: "true_false",
      prompt: "Aumentar as discordâncias reduz o limite de escoamento.",
      key: { kind: "true_false", answer: false },
    });
    assert.equal(solverAgrees(trueFalse, '{"answer":"Falso. O limite de escoamento aumenta."}'), true);
  });

  it("numeric reads 32 grãos, 250×, 1.234,5 and applies 0.5% relative tolerance by default", () => {
    assert.equal(numericValue("32 grãos"), 32);
    assert.equal(numericValue("250×"), 250);
    assert.equal(numericValue("1.234,5"), 1234.5);
    assert.equal(numericValue("cerca de 2 × 10² grãos"), 2);

    const numeric = (answer: number, tolerance?: number): GeneratedItem =>
      item({
        kind: "numeric",
        prompt: "Qual é o número de grãos?",
        key: {
          kind: "numeric",
          answer,
          ...(tolerance === undefined ? {} : { tolerance }),
        },
      });

    assert.equal(solverAgrees(numeric(32), '{"answer":"32 grãos"}'), true);
    assert.equal(solverAgrees(numeric(250), '{"answer":"250×"}'), true);
    assert.equal(solverAgrees(numeric(1234.5), '{"answer":"1.234,5 mm²"}'), true);

    // 0.5 % of 100 is 0.5: 100.4 agrees, 101 does not.
    assert.equal(solverAgrees(numeric(100), '{"answer":"100,4"}'), true);
    assert.equal(solverAgrees(numeric(100), '{"answer":"101"}'), false);
  });

  it("short matches lacuna inside uma lacuna (vacância) but not a three-letter fragment", () => {
    const short = (answer: string): GeneratedItem =>
      item({ kind: "short", prompt: "Qual é o defeito pontual mais simples?", key: { kind: "short", answer } });

    assert.equal(solverAgrees(short("lacuna"), '{"answer":"uma lacuna (vacância)"}'), true);
    assert.equal(solverAgrees(short("vacância"), '{"answer":"uma lacuna (vacância)"}'), true);
    assert.equal(solverAgrees(short("lac"), '{"answer":"lacuna"}'), false, "three letters are too short to contain");
    assert.equal(
      solverAgrees(short("lacuna"), '{"answer":"lac"}'),
      false,
      "three letters are too short to be contained",
    );
  });

  it("quotes match across hyphenation, math spacing and superscripts", () => {
    const quoteOk = (quote: string): boolean =>
      citationsValid(item({ citations: [{ blockId: "b1", quote }] }), BLOCKS, chapter());

    assert.equal(quoteOk("A microestrutura sofre deformação plástica"), true, "line-break hyphenation disappears");
    assert.equal(quoteOk("A relação é n=2^(G-1)"), true, "spaces around math signs do not count");
    assert.equal(quoteOk("A área é 102 mm² e a ampliação é 250x"), true, "superscript and ×/x are unified");
    assert.equal(quoteOk('A "lacuna" é um sítio vago'), true, "curly quotes match straight quotes");
    assert.equal(quoteOk('A "lacuna" é um sítio vago na rede cristalina'), true, "a soft hyphen disappears");
    assert.equal(quoteOk("A microestrutura sofre deformação elástica"), false, "a paraphrase still fails");
  });

  it("a discard lists the solver answer and the failed quote", () => {
    const numeric = item({
      kind: "numeric",
      prompt: "Qual é o número de grãos por polegada quadrada?",
      key: { kind: "numeric", answer: 32 },
    });
    assert.equal(solverMismatchDetail(numeric, '{"answer":"32 grãos"}'), "solver: 32 grãos · chave: 32");

    const badQuote = item({ citations: [{ blockId: "b1", quote: "a energia total do cristal" }] });
    const problem = citationProblem(badQuote, BLOCKS, chapter());
    assert.ok(problem !== null, "an absent quote is a citation problem");
    assert.match(problem, /citação não encontrada/);
    assert.match(problem, /a energia total do cristal/, "the report shows the quote that failed");
  });

  it("the Callister fixture keeps the six items of the 2026-12-09 run", () => {
    const blocks = [
      {
        blockId: "c1",
        page: 2,
        text:
          "O defeito pontual mais simples é a lacuna, um sítio vago na rede cristalina. " +
          "A vacância pode migrar por difusão térmica.",
      },
      {
        blockId: "c2",
        page: 3,
        text:
          "O número de grãos por polegada quadrada, N, relaciona-se com G por N = 2^(G−1), " +
          "em que G é o número de grãos por polegada.",
      },
      {
        blockId: "c3",
        page: 4,
        text:
          "A barra de escala da figura indica 250× de ampliação. " + "A área medida é 1.234,5 mm² de grãos equiaxiais.",
      },
      {
        blockId: "c4",
        page: 5,
        text:
          "Aumentar o número de discordâncias eleva o limite de escoamento; " +
          "por isso o encruamento endurece o metal.",
      },
    ];

    const fixture: { item: GeneratedItem; solver: string }[] = [
      {
        item: item({
          prompt: "Qual é o defeito pontual mais simples na rede cristalina?",
          key: { kind: "short", answer: "lacuna", accepted: ["vacância"] },
          citations: [{ blockId: "c1", quote: "O defeito pontual mais simples é a lacuna" }],
        }),
        solver: '{"answer":"uma lacuna (vacância)"}',
      },
      {
        item: item({
          kind: "true_false",
          category: "reconhecer",
          prompt: "Aumentar o número de discordâncias reduz o limite de escoamento.",
          key: { kind: "true_false", answer: false },
          citations: [{ blockId: "c4", quote: "Aumentar o número de discordâncias eleva o limite de escoamento" }],
        }),
        solver: '{"answer":"Falso. Aumentar o número de discordâncias eleva o limite."}',
      },
      {
        item: item({
          kind: "multiple_choice",
          category: "aplicar",
          prompt: "Com G = 6, quantos grãos por polegada quadrada a relação de Callister prevê?",
          options: ["16", "24", "32", "48", "64"],
          key: { kind: "multiple_choice", answer: "32" },
          citations: [{ blockId: "c2", quote: "N = 2^(G−1)" }],
        }),
        solver: '{"answer":"C"}',
      },
      {
        item: item({
          kind: "numeric",
          category: "aplicar",
          prompt: "Com G = 6, qual é o número de grãos por polegada quadrada, N?",
          key: { kind: "numeric", answer: 32 },
          citations: [{ blockId: "c2", quote: "N = 2^(G−1), em que G é o número de grãos por polegada" }],
        }),
        solver: '{"answer":"32 grãos"}',
      },
      {
        item: item({
          kind: "numeric",
          category: "aplicar",
          prompt: "Qual é a ampliação indicada pela barra de escala da figura?",
          key: { kind: "numeric", answer: 250 },
          citations: [{ blockId: "c3", quote: "A barra de escala da figura indica 250× de ampliação" }],
        }),
        solver: '{"answer":"250×"}',
      },
      {
        item: item({
          kind: "numeric",
          category: "relacionar",
          prompt: "Qual é a área de grãos equiaxiais medida no texto, em mm²?",
          key: { kind: "numeric", answer: 1234.5 },
          citations: [{ blockId: "c3", quote: "A área medida é 1.234,5 mm² de grãos equiaxiais" }],
        }),
        solver: '{"answer":"1.234,5"}',
      },
    ];

    let kept = 0;
    for (const entry of fixture) {
      assert.equal(citationsValid(entry.item, blocks, chapter()), true, `citation of ${entry.item.prompt}`);
      assert.equal(givesAway(entry.item), false, `give-away check of ${entry.item.prompt}`);
      assert.equal(solverAgrees(entry.item, entry.solver), true, `solver check of ${entry.item.prompt}`);
      kept += 1;
    }
    assert.equal(kept, 6, "all six items of the 2026-12-09 run survive the checks");
  });
});
