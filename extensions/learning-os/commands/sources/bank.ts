/**
 * `/bank` (S-103): import question banks from JSON and list them.
 *
 * A bank carries its origin (official or AI-generated), the board, the year and
 * the notice (edital). Import stores the answer keys in their own table; the
 * listing shows metadata and counts only, never a key. A generated question is
 * refused inside an official bank: it lives in a bank labelled `ai_generated`.
 */
import { readFileSync } from "node:fs";
import { resolve } from "node:path";

import type { ExtensionCommandContext } from "@earendil-works/pi-coding-agent";

import { parseBankFile } from "../../../../src/ingestion/question-bank.ts";
import type { QuestionBankSummary } from "../../../../src/state/evidence-store.ts";
import type { LearningOsRuntime } from "../../runtime.ts";
import { tokenize } from "./library.ts";

export const BANK_COMMAND = "bank";

const USAGE = "Uso: /bank import <arquivo.json> — ou /bank para listar os bancos importados.";

export function register(rt: LearningOsRuntime): void {
  rt.pi.registerCommand("bank", {
    description:
      "Importa um banco de questões de um arquivo JSON (banca, ano, edital e gabarito à parte) " +
      "e lista os bancos com origem, banca, ano e número de questões.",
    handler: async (args, ctx) => {
      const tokens = tokenize(args ?? "");
      if (tokens.length === 0) {
        listBanks(rt, ctx);
        return;
      }

      const [subcommand, ...rest] = tokens;
      if (subcommand !== "import" || rest.length !== 1) {
        ctx.ui.notify(USAGE, "error");
        return;
      }
      const path = rest[0];
      if (path === undefined) {
        ctx.ui.notify(USAGE, "error");
        return;
      }
      importBank(rt, ctx, path);
    },
  });
}

function listBanks(rt: LearningOsRuntime, ctx: ExtensionCommandContext): void {
  const banks = rt.evidence.listBanks();
  if (banks.length === 0) {
    ctx.ui.notify("Learning_OS: nenhum banco de questões importado.", "info");
    return;
  }
  ctx.ui.notify(banks.map(formatBankLine).join("\n"), "info");
}

function importBank(rt: LearningOsRuntime, ctx: ExtensionCommandContext, path: string): void {
  let json: string;
  try {
    json = readFileSync(resolve(path), "utf8");
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    ctx.ui.notify(`Learning_OS: não foi possível ler '${path}' (${message}).`, "error");
    return;
  }

  const { bank, problems } = parseBankFile(json);
  if (problems.length > 0) {
    const count = bank.questions.length === 1 ? "1 questão lida" : `${bank.questions.length} questões lidas`;
    ctx.ui.notify(
      `Learning_OS: banco recusado — ${count}, ${problems.length} problema(s):\n- ${problems.join("\n- ")}`,
      "error",
    );
    return;
  }

  try {
    const stored = rt.evidence.addBank(bank);
    const questions = stored.questionCount === 1 ? "1 questão" : `${stored.questionCount} questões`;
    ctx.ui.notify(`Learning_OS: banco '${stored.bankId}' importado · ${questions} · chaves guardadas à parte.`, "info");
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    ctx.ui.notify(`Learning_OS: banco recusado (${message}).`, "error");
  }
}

/** One `/bank` line: origin, board, year, question count and notice, no key. */
export function formatBankLine(bank: QuestionBankSummary): string {
  const origin = bank.origin === "official" ? "oficial" : "gerada por IA";
  const notice = bank.notice === undefined ? "" : ` · edital: ${bank.notice.title}`;
  const questions = bank.questionCount === 1 ? "1 questão" : `${bank.questionCount} questões`;
  return (
    `${bank.bankId} · origem: ${origin} · banca: ${bank.board ?? "—"} · ` +
    `ano: ${bank.year ?? "—"} · ${questions}${notice}`
  );
}
