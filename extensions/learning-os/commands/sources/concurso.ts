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
import { objectiveMet } from "../../../../src/core/policy.ts";
import type { Target } from "../../../../src/core/types.ts";
import { parseProfileFile } from "../../../../src/ingestion/exam-profile.ts";
import { loadCatalogSet } from "../../../../src/packs/catalog.ts";
import { READING_CATEGORIES, READING_ID, type ReadingCategory } from "../../../../src/packs/reading/index.ts";
import { EvidenceError, type ExamRuleOrigin, type QuestionBankSummary } from "../../../../src/state/evidence-store.ts";
import { runFromEdital } from "../../bank-build.ts";
import { proposeExamRulesForProfile } from "../../exam-rules-propose.ts";
import { action, notice, technical, usage } from "../../notice.ts";
import type { LearningOsRuntime } from "../../runtime.ts";
import { tokenize } from "./library.ts";

export const CONCURSO_COMMAND = "concurso";

const USAGE = usage(
  "/concurso add <arquivo.json> [--replace] — /concurso from-edital <pdf> [--id <perfil>] — " +
    "/concurso from-edital review <id> — /concurso from-edital accept <id> [--remove <skill>] — " +
    "/concurso list — /concurso show <id> — /concurso link <perfil> <banco> — " +
    "/concurso study <perfil> <skill> — " +
    "/concurso rules propose <perfil> [notas] — /concurso rules confirm <perfil> [<regra> …] — " +
    "/concurso rules show <perfil>.",
);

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
      if (subcommand === "study") {
        await concursoStudy(rt, ctx, rest);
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
    ctx.ui.notify(notice("Não consegui ler o arquivo do concurso.", technical(`${path}: ${message}`)), "error");
    return;
  }

  const { profile, problems } = parseProfileFile(json);
  if (problems.length > 0) {
    ctx.ui.notify(`perfil recusado — ${problems.length} problema(s):\n- ${problems.join("\n- ")}`, "error");
    return;
  }

  try {
    const stored = replace ? rt.evidence.replaceProfile(profile) : rt.evidence.addProfile(profile);
    const sections = stored.sections.length === 1 ? "1 seção" : `${stored.sections.length} seções`;
    ctx.ui.notify(
      notice(
        `Perfil de prova ${replace ? "substituído" : "adicionado"} · ${sections} · ${stored.durationMinutes} min.`,
        technical(`perfil: ${stored.profileId}`),
      ),
      "info",
    );
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    if (!replace && error instanceof EvidenceError && error.code === "profile_exists") {
      ctx.ui.notify(`perfil recusado (${message}). use --replace para substituir.`, "error");
      return;
    }
    ctx.ui.notify(notice("Não consegui guardar o perfil de prova.", technical(message)), "error");
  }
}

function listProfiles(rt: LearningOsRuntime, ctx: ExtensionCommandContext): void {
  const profiles = rt.evidence.listProfiles();
  if (profiles.length === 0) {
    ctx.ui.notify("Nenhum perfil de prova guardado.", "info");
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
  ctx.ui.notify(`Perfis de prova\n${lines.join("\n")}`, "info");
}

function missingProfile(profileId: string): string {
  return notice(
    "Não encontrei esse concurso.",
    action("Ver concursos", "/concurso list"),
    technical(`concurso pedido: ${profileId}`),
  );
}

function showProfile(rt: LearningOsRuntime, ctx: ExtensionCommandContext, profileId: string): void {
  const profile = rt.evidence.getProfile(profileId);
  if (profile === null) {
    ctx.ui.notify(missingProfile(profileId), "error");
    return;
  }
  ctx.ui.notify(formatProfile(profile, rt.evidence.listBanks()), "info");
}

/** The `/concurso show` view: sections, time, knowledge objects and linked banks. */
export function formatProfile(profile: ExamProfile, banks: readonly QuestionBankSummary[]): string {
  const linked = banks.filter((bank) => bank.profileId === profile.profileId).map((bank) => bank.bankId);
  const lines = [
    `Perfil de prova — ${profile.title}`,
    technical(`perfil: ${profile.profileId}`),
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
  const [step, profileId, ...rest] = args;
  if (step === undefined || profileId === undefined) {
    ctx.ui.notify(USAGE, "error");
    return;
  }

  if (step === "propose") {
    const result = await proposeExamRulesForProfile(rt, ctx, profileId, rest.join(" "));
    ctx.ui.notify(result.message, result.kind === "ok" ? "info" : "error");
    return;
  }

  if (step === "confirm") {
    try {
      const confirmed = rt.evidence.confirmExamRules(profileId, rest);
      if (confirmed.length === 0) {
        ctx.ui.notify(
          notice("Nenhuma regra pendente para confirmar neste concurso.", technical(`concurso: ${profileId}`)),
          "info",
        );
        return;
      }
      const drafts = rt.evidence.listExamRules(profileId, { status: "draft" }).length;
      const lines = [
        `${capitalize(plural(confirmed.length, "regra confirmada", "regras confirmadas"))} neste concurso` +
          (drafts === 0 ? " · o simulado pode usar as regras." : ` · ${drafts} rascunho(s) restante(s).`),
        technical(`concurso: ${profileId}`),
        ...confirmed.map(
          (rule) => `- ${rule.key} = ${formatRuleValue(rule.value)} · origem: ${originLabel(rule.origin)}`,
        ),
      ];
      ctx.ui.notify(lines.join("\n"), "info");
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      ctx.ui.notify(notice("Não consegui confirmar as regras.", technical(message)), "error");
    }
    return;
  }

  if (step === "show") {
    showRules(rt, ctx, profileId);
    return;
  }

  ctx.ui.notify(USAGE, "error");
}

function showRules(rt: LearningOsRuntime, ctx: ExtensionCommandContext, profileId: string): void {
  if (rt.evidence.getProfile(profileId) === null) {
    ctx.ui.notify(missingProfile(profileId), "error");
    return;
  }
  const rules = rt.evidence.listExamRules(profileId);
  if (rules.length === 0) {
    ctx.ui.notify(
      notice(
        "Ainda não há regras propostas para este concurso.",
        action("Propor regras", `/concurso rules propose ${profileId}`),
        technical(`concurso: ${profileId}`),
      ),
      "info",
    );
    return;
  }
  const confirmed = rules.filter((rule) => rule.status === "confirmed").length;
  const lines = [
    `Regras do concurso — ${confirmed} confirmada(s), ${rules.length - confirmed} rascunho(s)`,
    technical(`concurso: ${profileId}`),
    ...rules.map((rule) => {
      const status = rule.status === "confirmed" ? "confirmada" : "rascunho";
      return `- ${rule.key} = ${formatRuleValue(rule.value)} · origem: ${originLabel(rule.origin)} · ${status}`;
    }),
  ];
  ctx.ui.notify(lines.join("\n"), "info");
}

function capitalize(text: string): string {
  return text.length === 0 ? text : `${text[0]?.toUpperCase() ?? ""}${text.slice(1)}`;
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

/**
 * S-156 — `/concurso study <perfil> <skill>`.
 *
 * The edital object is studied as ordinary study: the same pack, slots and
 * source visibility. What is new is the binding: the chapter target chosen from
 * an approved source (S-155) carries `publicParameters.profileId` and `skill`,
 * which is what keeps concurso targets apart from ordinary study (S-151) and
 * lets the tutor follow the edital's description of the object.
 *
 * Without reading items covering the skill nothing is bound; the command names
 * the two legitimate next steps: generate the items or find a source.
 */
export async function concursoStudy(
  rt: LearningOsRuntime,
  ctx: ExtensionCommandContext,
  tokens: readonly string[],
): Promise<void> {
  if (tokens.length !== 2) {
    ctx.ui.notify(USAGE, "error");
    return;
  }
  const profileId = tokens[0] ?? "";
  const skill = tokens[1] ?? "";

  const profile = rt.evidence.getProfile(profileId);
  if (profile === null) {
    ctx.ui.notify(missingProfile(profileId), "error");
    return;
  }
  const knowledge = profile.knowledge.find((object) => object.skill === skill);
  if (knowledge === undefined) {
    const known = profile.knowledge.map((object) => object.skill).join(", ");
    ctx.ui.notify(
      notice(
        "Esse assunto não faz parte deste concurso.",
        technical(`concurso: ${profileId} · assunto: ${skill} · objetos: ${known === "" ? "—" : known}`),
      ),
      "error",
    );
    return;
  }

  const catalog = loadCatalogSet(rt.paths.catalogDir);
  const coverage = readingSourcesForSkill(rt, skill, catalog.targets);
  const targets = readingTargets(catalog.targets, coverage);
  const filled = rt.store.filledSlotsByTarget();
  const chosen = targets.find(
    (target) =>
      !objectiveMet(
        target,
        (filled.get(target.targetId) ?? []).map((slot) => ({ slot })),
      ),
  );

  if (chosen === undefined) {
    ctx.ui.notify(studySuggestions(profile, knowledge.skill, coverage), "info");
    return;
  }

  // The stored target is a copy: the catalog overlay stays shared, and the
  // exercise row is what marks this attempt as concurso study. The import is
  // dynamic because `study.ts` reaches this lane through `commands/names.ts`.
  const bound: Target = {
    ...chosen,
    statement: `${chosen.statement} — ${profile.title}: ${knowledge.label}`,
    publicParameters: {
      ...chosen.publicParameters,
      profileId: profile.profileId,
      skill: knowledge.skill,
    },
  };
  const { startTarget } = await import("../study.ts");
  startTarget(rt, ctx, bound);
}

interface SkillReadingSource {
  sourceId: string;
  title: string;
  chapters: number[];
}

/** Approved sources for one skill, with the chapters that already have active items. */
function readingSourcesForSkill(
  rt: LearningOsRuntime,
  skill: string,
  targets: readonly Target[],
): SkillReadingSource[] {
  const sources = rt.evidence.listSources();
  const sourceIds = new Set<string>();

  for (const candidate of rt.evidence.listSourceCandidates({ subject: skill, status: "approved" })) {
    const title = candidate.title.trim().toLowerCase();
    const match = sources.find(
      (source) =>
        source.title?.trim().toLowerCase() === title ||
        (candidate.url !== undefined && source.origin !== undefined && source.origin.includes(candidate.url)),
    );
    if (match !== undefined) sourceIds.add(match.sourceId);
  }

  // A concurso target already naming the skill covers the object through its
  // own source ids, even when no S-155 candidate was recorded.
  for (const target of targets) {
    if (!namesSkill(target, skill)) continue;
    for (const sourceId of target.sourceIds ?? []) sourceIds.add(sourceId);
  }

  const coverage: SkillReadingSource[] = [];
  for (const source of sources) {
    if (!sourceIds.has(source.sourceId)) continue;
    const itemChapters = [
      ...new Set(
        rt.evidence.readingItems({ sourceId: source.sourceId, status: "active" }).map((item) => item.chapterOrd),
      ),
    ].sort((left, right) => left - right);
    const chapters =
      itemChapters.length > 0
        ? itemChapters
        : rt.evidence
            .chapters(source.sourceId)
            .map((chapter) => chapter.ord)
            .sort((left, right) => left - right);
    if (chapters.length === 0) continue;
    coverage.push({ sourceId: source.sourceId, title: source.title ?? source.sourceId, chapters });
  }
  return coverage;
}

/** The S-139 chapter targets of the covered chapters, in category order. */
function readingTargets(targets: readonly Target[], coverage: readonly SkillReadingSource[]): Target[] {
  const covered = new Set(coverage.flatMap((source) => source.chapters.map((ord) => `${source.sourceId}\u0000${ord}`)));
  const rank = new Map<ReadingCategory, number>(READING_CATEGORIES.map((category, index) => [category, index]));

  return targets
    .filter((target) => {
      if (target.domainId !== READING_ID) return false;
      const sourceId = target.publicParameters["sourceId"];
      const chapterOrd = target.publicParameters["chapterOrd"];
      return (
        typeof sourceId === "string" && typeof chapterOrd === "number" && covered.has(`${sourceId}\u0000${chapterOrd}`)
      );
    })
    .sort((left, right) => categoryRank(left, rank) - categoryRank(right, rank));
}

function categoryRank(target: Target, rank: ReadonlyMap<ReadingCategory, number>): number {
  const category = target.publicParameters["category"];
  return typeof category === "string" && rank.has(category as ReadingCategory)
    ? (rank.get(category as ReadingCategory) ?? READING_CATEGORIES.length)
    : READING_CATEGORIES.length;
}

function namesSkill(target: Target, skill: string): boolean {
  const named = target.publicParameters["skill"];
  if (typeof named === "string") return named === skill;
  return target.skills?.includes(skill) ?? false;
}

/** The two next steps when nothing covers the object, in the learner's words. */
function studySuggestions(profile: ExamProfile, skill: string, coverage: readonly SkillReadingSource[]): string {
  if (coverage.length === 0) {
    return notice(
      `Nenhuma fonte aprovada cobre '${skill}' ainda.`,
      action("Procurar uma fonte", `/sources find "${skill}" --profile ${profile.profileId} --mode suggest`),
      action("Buscar na web", `/sources find "${skill}" --profile ${profile.profileId} --mode search`),
      technical(`concurso: ${profile.profileId}`),
    );
  }

  const first = coverage[0];
  const chapters = first?.chapters.join(", ") ?? "1";
  return notice(
    `Nenhum item de leitura cobre '${skill}' ainda.`,
    action(
      "Gerar os itens do capítulo",
      `/library items ${first?.sourceId ?? ""} --chapter ${first?.chapters[0] ?? 1}`,
    ),
    action("Procurar outra fonte", `/sources find "${skill}" --profile ${profile.profileId}`),
    technical(`capítulos: ${chapters} · concurso: ${profile.profileId}`),
  );
}

function linkBank(rt: LearningOsRuntime, ctx: ExtensionCommandContext, profileId: string, bankId: string): void {
  try {
    rt.evidence.linkBank(profileId, bankId);
    ctx.ui.notify(notice("Banco ligado ao concurso.", technical(`banco: ${bankId} · concurso: ${profileId}`)), "info");
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    ctx.ui.notify(notice("Não consegui ligar o banco.", technical(message)), "error");
  }
}
