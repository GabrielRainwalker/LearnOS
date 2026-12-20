/**
 * `/progress`: simulation performance per skill and per bank (S-120), then the
 * S-70 recurring diagnoses as revisable hypotheses.
 *
 * With no stored simulation this keeps the S-70 behaviour: only the recurrence
 * lines (or "nenhum padrão de erro recorrente"). Once a simulation exists the
 * three sections are always printed, so `/progress` can no longer claim there is
 * no pattern after an exam.
 */
import type { ExtensionContext } from "@earendil-works/pi-coding-agent";

import { type ExamGap, type ExamItemResult, type ExamResult, rulesFrom } from "../../../../src/core/exam.ts";
import { formatPaceReport, paceReport } from "../../../../src/core/pace.ts";
import { formatProgress, summarizeProgress } from "../../../../src/core/progress.ts";
import { type Recurrence, recurring } from "../../../../src/core/recurrence.ts";
import { notice, technical, usage } from "../../notice.ts";
import type { LearningOsRuntime } from "../../runtime.ts";

export const PROGRESS_COMMAND = "progress";

const USAGE_SYNOPSIS = "/progress [--skill <id>] [--bank <id>]";

interface ParsedProgress {
  skill: string | null;
  bankId: string | null;
  error: string | null;
}

export function register(rt: LearningOsRuntime): void {
  rt.pi.registerCommand("progress", {
    description:
      "Mostra o desempenho nos simulados por habilidade e por banco e os diagnósticos recorrentes como hipóteses.",
    handler: async (args, ctx) => {
      const parsed = parseProgressArgs(args ?? "");
      if (parsed.error !== null) {
        ctx.ui.notify(parsed.error, "error");
        return;
      }

      const summaries = rt.store.listExamResults(parsed.bankId === null ? {} : { bankId: parsed.bankId });
      const results: ExamResult[] = [];
      for (const summary of summaries) {
        const stored = rt.store.getExamResult(summary.examId);
        if (stored !== null) results.push(stored);
      }
      // A bank filter may empty the summary while simulations exist elsewhere;
      // the old "nenhum padrão" wording is only correct when nothing is stored.
      const hasStoredResult =
        parsed.bankId === null ? summaries.length > 0 : rt.store.listExamResults({ limit: 1 }).length > 0;

      if (parsed.skill !== null) {
        showSkillItems(
          ctx,
          results.filter((result) => result.mode !== "diagnostic"),
          parsed.skill,
        );
        return;
      }

      // S-154: a diagnostic training is listed apart; it never enters the
      // simulation averages.
      const diagnostics = results.filter((result) => result.mode === "diagnostic");
      const simulations = results.filter((result) => result.mode !== "diagnostic");
      const summary = summarizeProgress(simulations, recurring(rt.store.closedAttemptsForRecurrence()));
      const diagnosticSection = diagnosticLines(diagnostics);
      const paceSection = simulationPaceLines(rt, simulations);
      if (summary.examCount === 0) {
        // Preserve S-70 exactly while there is no stored simulation: an empty
        // recurrence list keeps its original wording.
        if (!hasStoredResult && summary.recurring.length === 0) {
          ctx.ui.notify("nenhum padrão de erro recorrente", "info");
          return;
        }
        if (!hasStoredResult) {
          ctx.ui.notify(recurrenceLines(summary.recurring), "info");
          return;
        }
        if (diagnosticSection.length === 0 && summary.recurring.length > 0) {
          ctx.ui.notify(recurrenceLines(summary.recurring), "info");
          return;
        }
      }
      ctx.ui.notify([formatProgress(summary), ...paceSection, ...diagnosticSection].join("\n"), "info");
    },
  });
}

/** `/progress --skill <id>`: the last ten items that exercised the skill. */
function showSkillItems(ctx: ExtensionContext, results: readonly ExamResult[], skill: string): void {
  const ordered = [...results].sort((left, right) => {
    if (left.submittedAt < right.submittedAt) return 1;
    if (left.submittedAt > right.submittedAt) return -1;
    if (left.examId < right.examId) return 1;
    if (left.examId > right.examId) return -1;
    return 0;
  });

  const lines: string[] = [];
  for (const result of ordered) {
    for (const item of [...result.items].reverse()) {
      if (!item.skills.includes(skill)) continue;
      lines.push(`${result.submittedAt.slice(0, 10)} · ${item.questionId} · ${itemResult(item)}`);
      if (lines.length === 10) break;
    }
    if (lines.length === 10) break;
  }

  if (lines.length === 0) {
    ctx.ui.notify(
      notice("Nenhuma questão de simulado para essa habilidade.", technical(`habilidade: ${skill}`)),
      "info",
    );
    return;
  }
  ctx.ui.notify(lines.join("\n"), "info");
}

function itemResult(item: ExamItemResult): string {
  if (item.outcome === "correct") return "acerto";
  if (item.outcome === "wrong") return "erro";
  if (item.outcome === "unanswered") return "não respondida";
  if (item.outcome === "graded" && item.rubricScore !== null && item.rubricMax !== null) {
    return `${item.rubricScore}/${item.rubricMax}`;
  }
  return "pendente";
}

function recurrenceLines(recurrences: readonly Recurrence[]): string {
  return recurrences
    .map(
      (entry) =>
        `${entry.skill} · ${entry.diagnosis} · ${entry.attempts.length} tentativas em ${entry.sessions} sessões (hipótese)`,
    )
    .join("\n");
}

/**
 * S-168 — the pace block of the newest simulation: time per section, slowest
 * questions, accuracy per speed bucket and the costliest section. Its confirmed
 * S-152 weights, when the profile has them, give the ideal share.
 */
function simulationPaceLines(rt: LearningOsRuntime, results: readonly ExamResult[]): string[] {
  const newest = [...results].sort((left, right) => {
    if (left.submittedAt < right.submittedAt) return 1;
    if (left.submittedAt > right.submittedAt) return -1;
    if (left.examId < right.examId) return 1;
    if (left.examId > right.examId) return -1;
    return 0;
  })[0];
  if (newest === undefined) return [];

  const weights = sectionWeightsOf(rt, newest.profileId);
  const report = paceReport(newest, weights);
  return [`Ritmo do último simulado (${newest.submittedAt.slice(0, 10)}):`, ...formatPaceReport(report)];
}

/** The confirmed S-152 section weights of a profile, or undefined when it has none. */
function sectionWeightsOf(rt: LearningOsRuntime, profileId: string | null): Record<string, number> | undefined {
  if (profileId === null) return undefined;
  const confirmed = rt.evidence
    .listExamRules(profileId, { status: "confirmed" })
    .filter((rule) => rule.key !== "allowNegative" || rule.origin.kind === "edital");
  const weights = rulesFrom(confirmed.map((rule) => ({ key: rule.key, value: rule.value }))).sectionWeights;
  return Object.keys(weights).length === 0 ? undefined : weights;
}

/** S-154 — the diagnostic trainings, apart from the simulation averages. */
function diagnosticLines(results: readonly ExamResult[]): string[] {
  if (results.length === 0) return [];
  const lines: string[] = ["Treino diagnóstico"];
  for (const result of [...results].sort((left, right) => (left.submittedAt < right.submittedAt ? 1 : -1))) {
    const answered = result.total === 1 ? "questão respondida" : "questões respondidas";
    lines.push(
      `${result.submittedAt.slice(0, 10)} · ${result.examId.slice(0, 8)} · ` +
        `${result.correct}/${result.total} ${answered}`,
    );
    for (const gap of result.gaps ?? [])
      lines.push(`  ${gap.skill} · ${gap.diagnosis} · reteste: ${retestOutcome(gap)}`);
  }
  return lines;
}

function retestOutcome(gap: ExamGap): string {
  if (gap.retestQuestionId === null) return "sem outra questão da habilidade";
  if (gap.retestOk === true) return "acertou";
  if (gap.retestOk === false) return "errou";
  return "pendente";
}

function parseProgressArgs(args: string): ParsedProgress {
  const tokens = args.split(/\s+/).filter((token) => token !== "");
  let skill: string | null = null;
  let bankId: string | null = null;

  for (let index = 0; index < tokens.length; index++) {
    const token = tokens[index] ?? "";
    if (token === "--skill") {
      const value = (tokens[++index] ?? "").trim();
      if (value === "") return { skill, bankId, error: usage("/progress --skill <id>") };
      skill = value;
      continue;
    }
    if (token === "--bank") {
      const value = (tokens[++index] ?? "").trim();
      if (value === "") return { skill, bankId, error: usage("/progress --bank <id>") };
      bankId = value;
      continue;
    }
    return {
      skill,
      bankId,
      error: notice("Não reconheci essa opção.", technical(`opção: ${token}`), usage(USAGE_SYNOPSIS)),
    };
  }

  return { skill, bankId, error: null };
}
