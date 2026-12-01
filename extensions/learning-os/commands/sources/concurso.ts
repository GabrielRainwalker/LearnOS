/**
 * S-125 — `/concurso`: exam profiles (the edital) and their banks.
 *
 * `/concurso add <file.json> [--replace]` stores an edital's rules,
 * `/concurso list` lists them, `/concurso show <id>` prints sections, time,
 * knowledge objects and linked banks, and `/concurso link <profileId> <bankId>`
 * links one bank. `/bank import` may also link a bank through its top-level
 * `profileId`, and `/exam --profile <id>` composes the official format.
 */
import { readFileSync } from "node:fs";
import { resolve } from "node:path";

import type { ExtensionCommandContext } from "@earendil-works/pi-coding-agent";

import type { ExamProfile, ExamProfileSection } from "../../../../src/core/exam.ts";
import { parseProfileFile } from "../../../../src/ingestion/exam-profile.ts";
import { EvidenceError, type ExamRuleOrigin, type QuestionBankSummary } from "../../../../src/state/evidence-store.ts";
import { runFromEdital } from "../../bank-build.ts";
import { proposeExamRulesForProfile } from "../../exam-rules-propose.ts";
import type { LearningOsRuntime } from "../../runtime.ts";
import { tokenize } from "./library.ts";

export const CONCURSO_COMMAND = "concurso";

const USAGE =
  "Uso: /concurso add <arquivo.json> [--replace] — /concurso from-edital <pdf> [--id <perfil>] — " +
  "/concurso list — /concurso show <id> — /concurso link <perfil> <banco> — " +
  "/concurso rules propose <perfil> [notas] — /concurso rules confirm <perfil> [<regra> …] — " +
  "/concurso rules show <perfil>.";

const KIND_LABELS: Record<ExamProfileSection["kind"], string> = {
  multiple_choice: "múltipla escolha",
  discursive: "discursiva",
};

export function register(rt: LearningOsRuntime): void {
  rt.pi.registerCommand("concurso", {
    description:
      "Guarda o perfil de uma prova (seções, tempo, opções, objetos de conhecimento), lê um edital em PDF, " +
      "lista e mostra os perfis e liga bancos de questões a eles.",
    handler: async (args, ctx) => {
      const tokens = tokenize(args ?? "");
      if (tokens.length === 0 || tokens[0] === "list") {
        listProfiles(rt, ctx);
        return;
      }

      const [subcommand, ...rest] = tokens;
      if (subcommand === "add") {
        const parsed = parseAddArgs(rest);
        if (parsed.path === undefined || parsed.invalid) {
          ctx.ui.notify(USAGE, "error");
          return;
        }
        addProfile(rt, ctx, parsed.path, parsed.replace);
        return;
      }
      if (subcommand === "from-edital") {
        await runFromEdital(rt, ctx, rest);
        return;
      }
      if (subcommand === "show") {
        const profileId = onlyArgument(rest);
        if (profileId === undefined) {
          ctx.ui.notify(USAGE, "error");
          return;
        }
        showProfile(rt, ctx, profileId);
        return;
      }
      if (subcommand === "link") {
        if (rest.length !== 2) {
          ctx.ui.notify(USAGE, "error");
          return;
        }
        linkBank(rt, ctx, rest[0] ?? "", rest[1] ?? "");
        return;
      }
      if (subcommand === "rules") {
        await runRules(rt, ctx, rest);
        return;
      }
      ctx.ui.notify(USAGE, "error");
    },
  });
}

interface ParsedAdd {
  path: string | undefined;
  replace: boolean;
  invalid?: boolean;
}

function parseAddArgs(tokens: readonly string[]): ParsedAdd {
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

function onlyArgument(tokens: readonly string[]): string | undefined {
  if (tokens.length !== 1) return undefined;
  const token = tokens[0];
  return token === undefined || token.startsWith("--") ? undefined : token;
}

function addProfile(rt: LearningOsRuntime, ctx: ExtensionCommandContext, path: string, replace: boolean): void {
  const absolute = resolve(path);
  let json: string;
  try {
    json = readFileSync(absolute, "utf8");
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    ctx.ui.notify(`Learning_OS: não foi possível ler '${path}' (${message}).`, "error");
    return;
  }

  const { profile, problems } = parseProfileFile(json);
  if (problems.length > 0) {
    ctx.ui.notify(
      `Learning_OS: perfil recusado — ${problems.length} problema(s):\n- ${problems.join("\n- ")}`,
      "error",
    );
    return;
  }

  try {
    const stored = replace ? rt.evidence.replaceProfile(profile) : rt.evidence.addProfile(profile);
    const sections = stored.sections.length === 1 ? "1 seção" : `${stored.sections.length} seções`;
    ctx.ui.notify(
      `Learning_OS: perfil '${stored.profileId}' ${replace ? "substituído" : "adicionado"} · ` +
        `${sections} · ${stored.durationMinutes} min.`,
      "info",
    );
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    if (!replace && error instanceof EvidenceError && error.code === "profile_exists") {
      ctx.ui.notify(`Learning_OS: perfil recusado (${message}). use --replace para substituir.`, "error");
      return;
    }
    ctx.ui.notify(`Learning_OS: perfil não guardado (${message}).`, "error");
  }
}

function listProfiles(rt: LearningOsRuntime, ctx: ExtensionCommandContext): void {
  const profiles = rt.evidence.listProfiles();
  if (profiles.length === 0) {
    ctx.ui.notify("Learning_OS: nenhum perfil de prova guardado.", "info");
    return;
  }
  const banks = rt.evidence.listBanks();
  const lines = profiles.map((profile) => {
    const linked = banks.filter((bank) => bank.profileId === profile.profileId).length;
    const questions = profile.sections.reduce((total, section) => total + section.count, 0);
    return (
      `${profile.profileId} · ${profile.title} · ${profile.board} ${profile.year} · ` +
      `${questions} questão(ões) · ${profile.durationMinutes} min · bancos: ${linked}`
    );
  });
  ctx.ui.notify(`Learning_OS: perfis de prova\n${lines.join("\n")}`, "info");
}

function showProfile(rt: LearningOsRuntime, ctx: ExtensionCommandContext, profileId: string): void {
  const profile = rt.evidence.getProfile(profileId);
  if (profile === null) {
    ctx.ui.notify(`Learning_OS: perfil '${profileId}' não existe. Use /concurso list.`, "error");
    return;
  }
  ctx.ui.notify(formatProfile(profile, rt.evidence.listBanks()), "info");
}

/** The `/concurso show` view: sections, time, knowledge objects and linked banks. */
export function formatProfile(profile: ExamProfile, banks: readonly QuestionBankSummary[]): string {
  const linked = banks.filter((bank) => bank.profileId === profile.profileId).map((bank) => bank.bankId);
  const lines = [
    `Learning_OS: perfil '${profile.profileId}' — ${profile.title}`,
    `Banca: ${profile.board} · Ano: ${profile.year}${profile.examDate === undefined ? "" : ` · Data: ${profile.examDate}`}`,
    `Tempo: ${profile.durationMinutes} min · Opções por questão: ${profile.optionsPerQuestion}`,
    "Seções:",
  ];
  for (const section of profile.sections) {
    const skills = (section.skills ?? []).join(", ");
    lines.push(
      `- ${section.id} · ${section.label} · ${KIND_LABELS[section.kind]} · ${section.count}` +
        (skills === "" ? "" : ` · habilidades: ${skills}`),
    );
  }
  lines.push("Conhecimento:");
  if (profile.knowledge.length === 0) lines.push("- —");
  for (const item of profile.knowledge) {
    lines.push(`- ${item.skill}: ${item.label}${item.description === undefined ? "" : ` — ${item.description}`}`);
  }
  lines.push(`Bancos ligados: ${linked.length === 0 ? "—" : linked.join(", ")}`);
  if (profile.scoringNotes !== undefined) lines.push(`Pontuação: ${profile.scoringNotes}`);
  return lines.join("\n");
}

/** `/concurso rules propose|confirm|show` (S-152). */
async function runRules(rt: LearningOsRuntime, ctx: ExtensionCommandContext, args: readonly string[]): Promise<void> {
  const [action, profileId, ...rest] = args;
  if (action === undefined || profileId === undefined) {
    ctx.ui.notify(USAGE, "error");
    return;
  }

  if (action === "propose") {
    const result = await proposeExamRulesForProfile(rt, ctx, profileId, rest.join(" "));
    ctx.ui.notify(`Learning_OS: ${result.message}`, result.kind === "ok" ? "info" : "error");
    return;
  }

  if (action === "confirm") {
    try {
      const confirmed = rt.evidence.confirmExamRules(profileId, rest);
      if (confirmed.length === 0) {
        ctx.ui.notify(`Learning_OS: nenhuma regra pendente para confirmar no perfil '${profileId}'.`, "info");
        return;
      }
      const drafts = rt.evidence.listExamRules(profileId, { status: "draft" }).length;
      const lines = [
        `Learning_OS: ${plural(confirmed.length, "regra confirmada", "regras confirmadas")} no perfil '${profileId}'` +
          (drafts === 0 ? " · simulado pode usar as regras." : ` · ${drafts} rascunho(s) restante(s).`),
        ...confirmed.map(
          (rule) => `- ${rule.key} = ${formatRuleValue(rule.value)} · origem: ${originLabel(rule.origin)}`,
        ),
      ];
      ctx.ui.notify(lines.join("\n"), "info");
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      ctx.ui.notify(`Learning_OS: regras não confirmadas (${message}).`, "error");
    }
    return;
  }

  if (action === "show") {
    showRules(rt, ctx, profileId);
    return;
  }

  ctx.ui.notify(USAGE, "error");
}

function showRules(rt: LearningOsRuntime, ctx: ExtensionCommandContext, profileId: string): void {
  if (rt.evidence.getProfile(profileId) === null) {
    ctx.ui.notify(`Learning_OS: perfil '${profileId}' não existe. Use /concurso list.`, "error");
    return;
  }
  const rules = rt.evidence.listExamRules(profileId);
  if (rules.length === 0) {
    ctx.ui.notify(
      `Learning_OS: nenhuma regra proposta para '${profileId}'. Use /concurso rules propose ${profileId}.`,
      "info",
    );
    return;
  }
  const confirmed = rules.filter((rule) => rule.status === "confirmed").length;
  const lines = [
    `Learning_OS: regras do perfil '${profileId}' — ${confirmed} confirmada(s), ` +
      `${rules.length - confirmed} rascunho(s)`,
    ...rules.map((rule) => {
      const status = rule.status === "confirmed" ? "confirmada" : "rascunho";
      return `- ${rule.key} = ${formatRuleValue(rule.value)} · origem: ${originLabel(rule.origin)} · ${status}`;
    }),
  ];
  ctx.ui.notify(lines.join("\n"), "info");
}

function originLabel(origin: ExamRuleOrigin): string {
  const kind = origin.kind === "edital" ? "edital" : origin.kind === "past_exam" ? "provas" : "aprendiz";
  return `${kind} "${origin.ref}"`;
}

function formatRuleValue(value: unknown): string {
  return typeof value === "string" ? value : JSON.stringify(value);
}

function plural(count: number, one: string, many: string): string {
  return `${count} ${count === 1 ? one : many}`;
}

function linkBank(rt: LearningOsRuntime, ctx: ExtensionCommandContext, profileId: string, bankId: string): void {
  try {
    rt.evidence.linkBank(profileId, bankId);
    ctx.ui.notify(`Learning_OS: banco '${bankId}' ligado ao perfil '${profileId}'.`, "info");
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    ctx.ui.notify(`Learning_OS: banco não ligado (${message}).`, "error");
  }
}
