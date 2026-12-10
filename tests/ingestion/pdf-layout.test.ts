/**
 * S-188 — the bbox layout of a real textbook page becomes clean blocks.
 *
 * The fixture is invented text with the layout traits Gabriel saw in the
 * Callister import: a side glossary merged into the body line, words split by
 * a line-break hyphen, a C0 control inside a heading and a ligature. No book
 * text is committed; nothing here runs Poppler.
 */
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { describe, it } from "node:test";

import {
  cleanText,
  joinDehyphenated,
  layoutPagesToBlocks,
  parseBboxLayout,
  reconcileReadingItems,
} from "../../src/ingestion/pdf-layout.ts";

function fixture(): string {
  return readFileSync(new URL("../fixtures/pdf-layout/callister-like.xhtml", import.meta.url), "utf8");
}

function pageText(xhtml: string): string {
  return parseBboxLayout(xhtml)
    .flatMap((page) => page.blocks)
    .map((block) => block.text)
    .join("\n");
}

describe("S-188 pdf-layout", () => {
  it("a margin term becomes its own block and leaves the sentence intact", () => {
    const [page] = parseBboxLayout(fixture());
    assert.ok(page);

    const margin = page.blocks.filter((block) => block.kind === "margin");
    const body = page.blocks.filter((block) => block.kind === "body");
    assert.equal(margin.length, 1);
    assert.equal(margin[0]?.text, "imperfeição");
    assert.deepEqual(
      page.blocks.map((block) => block.kind),
      ["body", "body", "body", "body", "body", "margin"],
      "the margin term never lands inside the body text",
    );

    assert.equal(body[0]?.text, "Todos os materiais contêm defeitos na rede cristalina.");
    assert.equal(
      body.some((block) => block.text.includes("imperfeição")),
      false,
      "the glossary term stays out of every body block",
    );
  });

  it("line-break hyphenation is joined and real compounds are kept", () => {
    const text = pageText(fixture());

    assert.match(text, /A ordenação dos átomos muda\./u);
    assert.match(text, /A mudança ocorre deliberadamente\./u);
    assert.match(text, /O resultado é bem-sucedido\./u);
    assert.doesNotMatch(text, /orde-\s/u);
    assert.doesNotMatch(text, /delibe-\s/u);
    assert.equal(joinDehyphenated(["A orde\u00AD", "nação muda."]), "A ordenação muda.");
  });

  it("control characters are removed and ligatures expanded", () => {
    const text = pageText(fixture());

    assert.equal(text.includes("\u0007"), false);
    assert.match(text, /Capítulo 5 Difusão e a figura 5\.1\./u);

    const raw = "Capítulo 5 \u0007Difusão e a \uFB01gura";
    const cleaned = cleanText(raw);
    assert.equal(cleaned.text, "Capítulo 5 Difusão e a figura");
    assert.equal(cleaned.map.length, cleaned.text.length + 1);
    assert.equal(cleaned.map.at(-1), raw.length, "the map keeps the offset back into the stored bytes");
  });

  it("two-column pages are read column by column", () => {
    const xhtml = `<html><body><doc>
      <page width="612.000000" height="792.000000"><flow>
        <block xMin="72" yMin="300" xMax="290" yMax="320">
          <line><word>Left</word><word>bottom.</word></line>
        </block>
        <block xMin="320" yMin="72" xMax="540" yMax="92">
          <line><word>Right</word><word>top.</word></line>
        </block>
        <block xMin="72" yMin="72" xMax="290" yMax="92">
          <line><word>Left</word><word>top.</word></line>
        </block>
      </flow></page>
    </doc></body></html>`;

    const [page] = parseBboxLayout(xhtml);
    assert.ok(page);
    assert.deepEqual(
      page.blocks.map((block) => block.text),
      ["Left top.", "Left bottom.", "Right top."],
    );
  });

  it("reextract keeps items whose citations still match and lists the others", () => {
    const { blocks } = layoutPagesToBlocks(parseBboxLayout(fixture()));

    const report = reconcileReadingItems(
      [
        {
          itemId: "item-1",
          citations: [
            { blockId: "old-1", quote: "Todos os materiais contêm defeitos na rede cristalina." },
            // The stored quote still carries the C0 control; the cleanup lets it match.
            { blockId: "old-5", quote: "Capítulo 5 \u0007Difusão" },
          ],
        },
        {
          itemId: "item-2",
          citations: [{ blockId: "old-2", quote: "imperfeição na superfície do grão" }],
        },
        {
          itemId: "item-3",
          citations: [
            { blockId: "old-2", quote: "ordenação dos átomos" },
            { blockId: "old-3", quote: "trecho que não existe mais" },
          ],
        },
      ],
      blocks,
    );

    assert.deepEqual(
      report.kept.map((item) => item.itemId),
      ["item-1"],
    );
    assert.deepEqual(
      report.kept[0]?.citations.map((citation) => citation.blockId),
      ["p1-1", "p1-5"],
      "a matching citation is repointed at the rebuilt block and keeps its id",
    );
    assert.deepEqual(
      report.review.map((item) => item.itemId),
      ["item-2", "item-3"],
      "items whose quotes no longer match are listed, never deleted",
    );
    assert.deepEqual(report.review[1]?.missing, ["trecho que não existe mais"]);
  });
});
