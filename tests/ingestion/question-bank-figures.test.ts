/**
 * S-124 ingestion — `figures` in a bank file.
 *
 * A figure path is resolved relative to the bank file and may not leave that
 * directory; a caption is statement text and may not repeat the key or a hidden
 * cue (invariant 4). The import registers each kept image as an
 * `original_source_figure` of the bank source and links it to its question.
 */
import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, it } from "node:test";
import { fileURLToPath } from "node:url";
import { type BankFile, parseBankFile } from "../../src/ingestion/question-bank.ts";
import {
  type FigureAssetInput,
  type QuestionBankInput,
  type SourceInput,
  SqliteEvidenceStore,
} from "../../src/state/evidence-store.ts";

const FIXTURE = fileURLToPath(new URL("../fixtures/banks/figures/banco-figuras.json", import.meta.url));

/** The import planner lives in the extension, which needs Pi's types; load it by URL. */
interface BankFigureImportPlan {
  bank: QuestionBankInput;
  source: SourceInput | null;
  assets: FigureAssetInput[];
  problems: string[];
}

interface BankFigureModule {
  planBankFigures(bank: BankFile, bankPath: string, figuresDir: string): BankFigureImportPlan;
}

const BANK_MODULE = new URL("../../extensions/learning-os/commands/sources/bank.ts", import.meta.url).href;

async function loadPlanner(): Promise<BankFigureModule> {
  return (await import(BANK_MODULE)) as BankFigureModule;
}

const RAW_BANK = {
  bankId: "banco-figuras",
  origin: "official",
  questions: [
    {
      questionId: "q-circuito",
      statement: "No circuito da figura, qual é a corrente?",
      kind: "short_answer",
      key: "2 A",
      figures: [{ file: "fig/q1-circuito.png", caption: "Circuito da questão 1", page: 14 }],
    },
  ],
};

function withTempDir(run: (dir: string) => void): void {
  const dir = mkdtempSync(join(tmpdir(), "learnos-s124-bank-"));
  try {
    run(dir);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

describe("S-124 — figures in bank files", () => {
  it("a figure path escaping the bank directory is refused", () => {
    const { problems } = parseBankFile(
      JSON.stringify({
        ...RAW_BANK,
        questions: [
          {
            ...RAW_BANK.questions[0],
            figures: [
              { file: "../fora.png", caption: "Fora da pasta" },
              { file: "/etc/passwd", caption: "Absoluto" },
            ],
          },
        ],
      }),
    );

    assert.equal(problems.length, 2);
    assert.ok(problems.some((problem) => problem.includes("../fora.png") && problem.includes("inside")));
    assert.ok(problems.some((problem) => problem.includes("/etc/passwd") && problem.includes("inside")));
  });

  it("a caption containing the key is refused", () => {
    const { problems } = parseBankFile(
      JSON.stringify({
        ...RAW_BANK,
        questions: [
          {
            ...RAW_BANK.questions[0],
            key: "0,2087 nm",
            figures: [{ file: "fig/q1-circuito.png", caption: "O pico está em 0,2087 nm." }],
          },
        ],
      }),
    );

    assert.equal(problems.length, 1);
    assert.match(problems[0] ?? "", /caption repeats the question's key/);
  });

  it("imported figures are registered as original_source_figure of bank:<id>", async () => {
    const { planBankFigures } = await loadPlanner();
    withTempDir((dir) => {
      const figuresDir = join(dir, "figures");
      const { bank, problems } = parseBankFile(readFileSync(FIXTURE, "utf8"));
      assert.deepEqual(problems, []);

      const plan = planBankFigures(bank, FIXTURE, figuresDir);
      assert.deepEqual(plan.problems, []);
      assert.equal(plan.source?.sourceId, "bank:banco-figuras");
      assert.equal(plan.assets.length, 2);
      assert.deepEqual(
        plan.assets.map((asset) => asset.figureClass),
        ["original_source_figure", "original_source_figure"],
      );

      const store = new SqliteEvidenceStore(":memory:");
      try {
        store.addBank(plan.bank);
        assert.ok(plan.source, "the bank source was planned");
        store.addSource(plan.source);
        for (const asset of plan.assets) store.addAsset(asset);

        const linked = store.questionFigures("q-circuito");
        assert.equal(linked.length, 1);
        const figure = linked[0];
        assert.ok(figure);
        assert.equal(figure.caption, "Circuito da questão 1");
        assert.equal(figure.ord, 0);

        const asset = store.getAsset(figure.assetId);
        assert.ok(asset, "the figure asset exists");
        assert.equal(asset.figureClass, "original_source_figure");
        assert.equal(asset.sourceId, "bank:banco-figuras");
        assert.equal(asset.locator, "p. 14");
        assert.match(asset.file, /^banks\/banco-figuras\//);
        assert.equal(store.questionFigures("q-grafico").length, 1);
        assert.equal(store.bankStats("banco-figuras").withFigures, 2);

        // The second figure carries its page locator too.
        const other = store.getAsset(store.questionFigures("q-grafico")[0]?.assetId ?? "");
        assert.equal(other?.locator, "p. 15");
      } finally {
        store.close();
      }
    });
  });
});
