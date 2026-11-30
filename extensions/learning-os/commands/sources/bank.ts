/**
 * `/bank` (S-103): import question banks from JSON, list them, inspect one and
 * remove or replace it (S-123).
 *
 * A bank carries its origin (official or AI-generated), the board, the year and
 * the notice (edital). Import stores the answer keys in their own table; the
 * listing and `/bank show` show metadata, counts and question excerpts only,
 * never a key or a rubric descriptor. A generated question is refused inside an
 * official bank: it lives in a bank labelled `ai_generated`.
 *
 * `/bank remove` asks for confirmation and is refused while an active
 * simulation uses the bank. `/bank import --replace` corrects a bank in place,
 * reusing its id, without starting a new profile.
 */
import { readFileSync } from "node:fs";
import { resolve } from "node:path";

import type { ExtensionCommandContext } from "@earendil-works/pi-coding-agent";

import { readExamParameters } from "../../../../src/core/exam.ts";
import { parseBankFile } from "../../../../src/ingestion/question-bank.ts";
import {
  type BankStats,
  EvidenceError,
  type QuestionBankSummary,
  type QuestionKind,
  type QuestionMeta,
} from "../../../../src/state/evidence-store.ts";
import type { LearningOsRuntime } from "../../runtime.ts";
import { tokenize } from "./library.ts";

export const BANK_COMMAND = "bank";

const USAGE = "Uso: /bank | /bank import <arquivo.json> [--replace] | /bank show <id> | /bank remove <id>.";

const KIND_LABELS: Record<QuestionKind, string> = {
  multiple_choice: "múltipla escolha",
  short_answer: "resposta curta",
  discursive: "discursiva",
};

export function register(rt: LearningOsRuntime): void {
  rt.pi.registerCommand("bank", {
    description:
      "Importa um banco de questões de um arquivo JSON (banca, ano, edital e gabarito à parte), " +
      "lista os bancos, mostra um banco sem o gabarito, remove um banco com confirmação " +
      "ou substitui um banco por um arquivo corrigido.",
    handler: async (args, ctx) => {
      const tokens = tokenize(args ?? "");
      if (tokens.length === 0) {
        listBanks(rt, ctx);
        return;
      }

      const [subcommand, ...rest] = tokens;
      if (subcommand === "import") {
        const parsed = parseImportArgs(rest);
        if (parsed === null) {
          ctx.ui.notify(USAGE, "error");
          return;
        }
        importBank(rt, ctx, parsed.path, parsed.replace);
        return;
      }
      if (subcommand === "show") {
        const bankId = onlyBankId(rest);
        if (bankId === null) {
          ctx.ui.notify(USAGE, "error");
          return;
        }
        showBank(rt, ctx, bankId);
        return;
      }
      if (subcommand === "remove") {
        const bankId = onlyBankId(rest);
        if (bankId === null) {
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

function onlyBankId(rest: readonly string[]): string | null {
  if (rest.length !== 1) return null;
  const bankId = rest[0];
  return bankId === undefined || bankId.startsWith("--") ? null : bankId;
}

function parseImportArgs(rest: readonly string[]): { path: string; replace: boolean } | null {
  let path: string | null = null;
  let replace = false;

  for (const token of rest) {
    if (token === "--replace") {
      if (replace) return null;
      replace = true;
      continue;
    }
    if (token.startsWith("--") || path !== null) return null;
    path = token;
  }
  return path === null ? null : { path, replace };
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
    if (!replace && error instanceof EvidenceError && error.code === "bank_exists") {
      ctx.ui.notify(
        `Learning_OS: banco '${bank.bankId}' já existe — importação recusada; use --replace para substituir.`,
        "error",
      );
      return;
    }
    const message = error instanceof Error ? error.message : String(error);
    ctx.ui.notify(`Learning_OS: banco recusado (${message}).`, "error");
  }
}

function showBank(rt: LearningOsRuntime, ctx: ExtensionCommandContext, bankId: string): void {
  const bank = rt.evidence.getBank(bankId);
  if (bank === null) {
    ctx.ui.notify(`Learning_OS: banco '${bankId}' não existe.`, "error");
    return;
  }

  const stats = rt.evidence.bankStats(bankId);
  const questions = rt.evidence.listQuestions(bankId);
  const lines = [
    `Learning_OS: ${formatBankLine(bank)}`,
    formatStatsLine(stats),
    formatSkillsLine(stats),
    ...questions.map(formatQuestionLine),
  ];
  ctx.ui.notify(lines.join("\n"), "info");
}

async function removeBank(rt: LearningOsRuntime, ctx: ExtensionCommandContext, bankId: string): Promise<void> {
  const bank = rt.evidence.getBank(bankId);
  if (bank === null) {
    ctx.ui.notify(`Learning_OS: banco '${bankId}' não existe.`, "error");
    return;
  }

  if (activeExamBankId(rt) === bankId) {
    ctx.ui.notify(
      `Learning_OS: o banco '${bankId}' está em uso por um simulado em andamento — entregue ou encerre o simulado antes de removê-lo.`,
      "error",
    );
    return;
  }

  const confirmed = await ctx.ui.confirm(
    "Remover banco",
    `Remover o banco '${bankId}' e as suas ${bank.questionCount} questão(ões)? O histórico já registrado permanece.`,
  );
  if (!confirmed) {
    ctx.ui.notify(`Learning_OS: banco '${bankId}' mantido.`, "info");
    return;
  }

  const removed = rt.evidence.removeBank(bankId);
  const questions = removed.questions === 1 ? "1 questão" : `${removed.questions} questões`;
  ctx.ui.notify(`Learning_OS: banco '${bankId}' removido · ${questions}.`, "info");
}

/** The bank an unsubmitted simulation is drawing from, or null. */
function activeExamBankId(rt: LearningOsRuntime): string | null {
  const session = rt.session;
  if (session === null) return null;
  const snapshot = session.harness.snapshot();
  if (snapshot.mode !== "exam_simulation" || snapshot.submittedAt !== null) return null;
  return readExamParameters(session.target.publicParameters)?.bankId ?? null;
}

function formatStatsLine(stats: BankStats): string {
  const kinds = (Object.keys(KIND_LABELS) as QuestionKind[])
    .map((kind) => `${KIND_LABELS[kind]}: ${stats.byKind[kind] ?? 0}`)
    .join(" · ");
  return `questões: ${stats.total} · ${kinds} · sem chave: ${stats.withoutKey}`;
}

function formatSkillsLine(stats: BankStats): string {
  const skills = Object.entries(stats.bySkill)
    .sort(([left], [right]) => left.localeCompare(right))
    .map(([skill, count]) => `${skill}: ${count}`);
  return `habilidades: ${skills.length === 0 ? "—" : skills.join(" · ")}`;
}

/** `id · tipo · habilidades · primeiros 60 caracteres`; never a key or a rubric. */
function formatQuestionLine(question: QuestionMeta): string {
  const skills = question.skills === undefined ? "—" : question.skills.join(", ");
  const excerpt = question.statement.replace(/\s+/g, " ").trim().slice(0, 60);
  return `${question.questionId} · ${KIND_LABELS[question.kind]} · ${skills} · ${excerpt}`;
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
