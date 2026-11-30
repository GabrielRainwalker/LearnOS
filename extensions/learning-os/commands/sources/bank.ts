/**
 * `/bank` (S-103, S-123): import, inspect and manage question banks.
 *
 * A bank carries its origin (official or AI-generated), the board, the year and
 * the notice (edital). Import stores the answer keys in their own table; the
 * listing shows metadata and counts only, never a key. A generated question is
 * refused inside an official bank: it lives in a bank labelled `ai_generated`.
 *
 * S-123 adds `/bank show <id>`, `/bank remove <id>` and `/bank import <file>
 * --replace`. The show view never prints a key or a rubric descriptor; removal
 * asks for confirmation and is refused while a simulation uses the bank; a
 * duplicate import without `--replace` explains the flag.
 */
import { readFileSync } from "node:fs";
import { resolve } from "node:path";

import type { ExtensionCommandContext } from "@earendil-works/pi-coding-agent";

import { readExamParameters } from "../../../../src/core/exam.ts";
import { parseBankFile } from "../../../../src/ingestion/question-bank.ts";
import { EvidenceError, type QuestionBankSummary, type QuestionKind } from "../../../../src/state/evidence-store.ts";
import type { LearningOsRuntime } from "../../runtime.ts";
import { tokenize } from "./library.ts";

export const BANK_COMMAND = "bank";

const USAGE =
  "Uso: /bank import <arquivo.json> [--replace] — /bank show <id> — /bank remove <id> — " +
  "ou /bank para listar os bancos importados.";

const KIND_LABELS: Record<QuestionKind, string> = {
  multiple_choice: "múltipla escolha",
  short_answer: "resposta curta",
  discursive: "discursiva",
};

export function register(rt: LearningOsRuntime): void {
  rt.pi.registerCommand("bank", {
    description:
      "Importa um banco de questões de um arquivo JSON (banca, ano, edital e gabarito à parte), " +
      "mostra ou remove um banco importado e lista os bancos com origem, banca, ano e número de questões.",
    handler: async (args, ctx) => {
      const tokens = tokenize(args ?? "");
      if (tokens.length === 0) {
        listBanks(rt, ctx);
        return;
      }

      const [subcommand, ...rest] = tokens;
      if (subcommand === "import") {
        const parsed = parseImportArgs(rest);
        if (parsed.path === undefined || parsed.invalid) {
          ctx.ui.notify(USAGE, "error");
          return;
        }
        importBank(rt, ctx, parsed.path, parsed.replace);
        return;
      }
      if (subcommand === "show") {
        const bankId = onlyArgument(rest);
        if (bankId === undefined) {
          ctx.ui.notify(USAGE, "error");
          return;
        }
        showBank(rt, ctx, bankId);
        return;
      }
      if (subcommand === "remove") {
        const bankId = onlyArgument(rest);
        if (bankId === undefined) {
          ctx.ui.notify(USAGE, "error");
          return;
        }
        await removeBank(rt, ctx, bankId);
        return;
      }
      ctx.ui.notify(USAGE, "error");
    },
  });
}

interface ParsedImport {
  path: string | undefined;
  replace: boolean;
  invalid?: boolean;
}

function parseImportArgs(tokens: readonly string[]): ParsedImport {
  let path: string | undefined;
  let replace = false;
  for (const token of tokens) {
    if (token === "--replace") {
      replace = true;
      continue;
    }
    if (token.startsWith("--") || path !== undefined) return { path, replace, invalid: true };
    path = token;
  }
  return { path, replace };
}

/** A subcommand that takes exactly one plain argument. */
function onlyArgument(tokens: readonly string[]): string | undefined {
  if (tokens.length !== 1) return undefined;
  const token = tokens[0];
  return token === undefined || token.startsWith("--") ? undefined : token;
}

function listBanks(rt: LearningOsRuntime, ctx: ExtensionCommandContext): void {
  const banks = rt.evidence.listBanks();
  if (banks.length === 0) {
    ctx.ui.notify("Learning_OS: nenhum banco de questões importado.", "info");
    return;
  }
  ctx.ui.notify(banks.map(formatBankLine).join("\n"), "info");
}

function importBank(rt: LearningOsRuntime, ctx: ExtensionCommandContext, path: string, replace: boolean): void {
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
    const stored = replace ? rt.evidence.replaceBank(bank) : rt.evidence.addBank(bank);
    const questions = stored.questionCount === 1 ? "1 questão" : `${stored.questionCount} questões`;
    const verb = replace ? "substituído" : "importado";
    ctx.ui.notify(`Learning_OS: banco '${stored.bankId}' ${verb} · ${questions} · chaves guardadas à parte.`, "info");
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    if (!replace && error instanceof EvidenceError && error.code === "bank_exists") {
      ctx.ui.notify(`Learning_OS: banco recusado (${message}). use --replace para substituir.`, "error");
      return;
    }
    ctx.ui.notify(`Learning_OS: banco recusado (${message}).`, "error");
  }
}

/**
 * The header (origin, board, year, notice), the counts and one line per
 * question: `id · tipo · habilidades · primeiros 60 caracteres`. Keys and
 * rubric descriptors never appear.
 */
function showBank(rt: LearningOsRuntime, ctx: ExtensionCommandContext, bankId: string): void {
  const bank = rt.evidence.getBank(bankId);
  if (bank === null) {
    ctx.ui.notify(`Learning_OS: banco '${bankId}' não existe.`, "error");
    return;
  }

  const stats = rt.evidence.bankStats(bankId);
  const questions = rt.evidence.listQuestions(bankId);
  const lines = [
    formatBankLine(bank),
    `Total: ${stats.total} · sem gabarito: ${stats.withoutKey} · com figuras: ${stats.withFigures}`,
  ];
  lines.push(`Por tipo: ${formatCounts(stats.byKind, kindOrder, (kind) => KIND_LABELS[kind as QuestionKind] ?? kind)}`);
  lines.push(
    `Por habilidade: ${formatCounts(
      stats.bySkill,
      (skill) => skill,
      (skill) => skill,
    )}`,
  );
  for (const question of questions) {
    const skills = (question.skills ?? []).join(", ") || "—";
    lines.push(
      `${question.questionId} · ${KIND_LABELS[question.kind]} · ${skills} · ${truncate(question.statement, 60)}`,
    );
  }
  ctx.ui.notify(lines.join("\n"), "info");
}

async function removeBank(rt: LearningOsRuntime, ctx: ExtensionCommandContext, bankId: string): Promise<void> {
  const bank = rt.evidence.getBank(bankId);
  if (bank === null) {
    ctx.ui.notify(`Learning_OS: banco '${bankId}' não existe.`, "error");
    return;
  }
  if (activeSimulationUsesBank(rt, bankId)) {
    ctx.ui.notify(
      `Learning_OS: o banco '${bankId}' está em uso por um simulado em andamento — entregue o simulado antes de removê-lo.`,
      "error",
    );
    return;
  }

  const confirmed = await ctx.ui.confirm(
    `Remover o banco '${bankId}'?`,
    "As questões, os gabaritos e as rubricas deste banco serão apagados. " +
      "Os simulados já registrados continuam legíveis.",
  );
  if (!confirmed) {
    ctx.ui.notify("Learning_OS: remoção cancelada.", "info");
    return;
  }

  try {
    const removed = rt.evidence.removeBank(bankId);
    const questions = removed.questions === 1 ? "1 questão" : `${removed.questions} questões`;
    ctx.ui.notify(`Learning_OS: banco '${bankId}' removido · ${questions}.`, "info");
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    ctx.ui.notify(`Learning_OS: banco não removido (${message}).`, "error");
  }
}

/** Only a running simulation of this bank blocks removal (S-121 state). */
function activeSimulationUsesBank(rt: LearningOsRuntime, bankId: string): boolean {
  const session = rt.session;
  if (session === null) return false;
  const snapshot = session.harness.snapshot();
  if (snapshot.mode !== "exam_simulation" || snapshot.submittedAt !== null) return false;
  return readExamParameters(session.target.publicParameters)?.bankId === bankId;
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

function kindOrder(kind: string): number {
  const order = ["multiple_choice", "short_answer", "discursive"];
  const index = order.indexOf(kind);
  return index === -1 ? order.length : index;
}

function formatCounts(
  counts: Record<string, number>,
  order: (key: string) => string | number,
  label: (key: string) => string,
): string {
  const entries = Object.entries(counts).sort(([left], [right]) => {
    const a = order(left);
    const b = order(right);
    if (typeof a === "number" && typeof b === "number") return a - b;
    return String(a).localeCompare(String(b), "pt-BR");
  });
  if (entries.length === 0) return "—";
  return entries.map(([key, count]) => `${label(key)}: ${count}`).join(" · ");
}

function truncate(text: string, limit: number): string {
  return text.length <= limit ? text : text.slice(0, limit);
}
