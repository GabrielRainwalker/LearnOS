/**
 * S-108 — `/portfolio`: closed investigations, completed targets and counts.
 *
 * The command reads; it never writes pedagogical state. The counts come from
 * `src/core/portfolio.ts` and carry the ids of the rows that back them. A count
 * contested with `/contest --portfolio <countId>` is hidden while the host has
 * not decided, and permanently once upheld — the evidence rows stay.
 */
import { randomUUID } from "node:crypto";
import { objectiveMet } from "../../../../src/core/policy.ts";
import {
  type HabitCount,
  habitCounts,
  hiddenCountIds,
  PORTFOLIO_CONTEST_SCOPE,
  type PortfolioAttempt,
  type PortfolioContest,
  type PortfolioInput,
  type PortfolioReviewContest,
  portfolioContestAttemptId,
  portfolioCountIdFromContest,
} from "../../../../src/core/portfolio.ts";
import type { Contest, ContestDecision } from "../../../../src/core/reviews.ts";
import type { SlotRecord, Target } from "../../../../src/core/types.ts";
import type { LearningOsRuntime } from "../../runtime.ts";

export const PORTFOLIO_COMMAND = "portfolio";

export function register(rt: LearningOsRuntime): void {
  rt.pi.registerCommand("portfolio", {
    description:
      "Mostrar as investigações encerradas, os alvos concluídos e as contagens de hábitos observados, contestáveis — /portfolio",
    handler: async (_args, ctx) => {
      ctx.ui.notify(report(rt), "info");
    },
  });
}

/** The plain records `habitCounts` reads; every one comes from a store row. */
export function readPortfolioInput(rt: LearningOsRuntime): PortfolioInput {
  const investigations = rt.store.listInvestigations().map((investigation) => ({
    investigationId: investigation.investigationId,
    question: investigation.question,
    outcome: investigation.outcome,
    createdAt: investigation.createdAt,
    closedAt: investigation.closedAt,
    entries: rt.store.listInvestigationEntries(investigation.investigationId).map((entry) => ({
      kind: entry.kind,
      author: entry.author,
      text: entry.text,
      at: entry.at,
    })),
  }));

  const attempts: PortfolioAttempt[] = [];
  const contests: PortfolioReviewContest[] = [];
  for (const summary of rt.store.listSessions()) {
    const state = rt.store.load(summary.sessionId);
    if (!state) continue;
    for (const attempt of state.attempts) {
      attempts.push({ attemptId: attempt.attemptId, diagnosis: attempt.diagnosis ?? null });
    }
    for (const contest of rt.store.listContests(summary.sessionId)) {
      contests.push({ contestId: contest.contestId, outcome: contest.outcome });
    }
  }

  return { investigations, attempts, contests };
}

/** The current counts, before any display-time hiding. */
export function currentCounts(rt: LearningOsRuntime): HabitCount[] {
  return habitCounts(readPortfolioInput(rt));
}

/** The count contests stored apart from the session contests. */
export function portfolioCountContests(rt: LearningOsRuntime): PortfolioContest[] {
  const contests: PortfolioContest[] = [];
  for (const contest of rt.store.listContests(PORTFOLIO_CONTEST_SCOPE)) {
    const countId = portfolioCountIdFromContest(contest);
    if (countId === null) continue;
    contests.push({ contestId: contest.contestId, countId, outcome: contest.outcome });
  }
  return contests;
}

/** True when the count id is one the profile currently produces. */
export function isKnownCount(rt: LearningOsRuntime, countId: string): boolean {
  return currentCounts(rt).some((count) => count.countId === countId);
}

/**
 * Records the learner's contest of one count. It has no attempt and no
 * exercise, so it lives under the portfolio scope and is invisible to the
 * session contest log. The decision is the host's, exactly as for any contest.
 */
export function openPortfolioContest(rt: LearningOsRuntime, countId: string, justification: string): Contest {
  const text = justification.trim();
  if (!isKnownCount(rt, countId)) {
    throw new Error(`contagem desconhecida: '${countId}'`);
  }
  if (text.length === 0) {
    throw new Error("uma contestação precisa da justificativa do aprendiz");
  }

  const contest: Contest = {
    contestId: `portfolio-${randomUUID()}`,
    sessionId: PORTFOLIO_CONTEST_SCOPE,
    attemptId: portfolioContestAttemptId(countId),
    // A count is a judgment the harness recorded, so it uses the diagnosis
    // contest kind; the portfolio scope is what identifies the row.
    kind: "diagnosis",
    justification: text,
    outcome: "pending",
    rationale: null,
    openedAt: new Date().toISOString(),
    decidedAt: null,
  };
  rt.store.saveContest(contest);
  return contest;
}

/** Records the host's decision on a portfolio contest; no exercise state changes. */
export function decidePortfolioContest(
  rt: LearningOsRuntime,
  contestId: string,
  outcome: ContestDecision,
  rationale: string,
): Contest {
  const existing = rt.store.getContest(contestId);
  if (!existing || existing.sessionId !== PORTFOLIO_CONTEST_SCOPE) {
    throw new Error(`contestação de portfólio desconhecida: '${contestId}'`);
  }
  if (existing.outcome !== "pending") {
    throw new Error(`contestação já decidida: ${existing.outcome}`);
  }
  const text = rationale.trim();
  if (text.length === 0) {
    throw new Error("uma decisão precisa de justificativa");
  }

  const decided: Contest = {
    ...existing,
    outcome,
    rationale: text,
    decidedAt: new Date().toISOString(),
  };
  rt.store.saveContest(decided);
  return decided;
}

interface CompletedTarget {
  target: Target;
  slots: SlotRecord[];
}

/**
 * Targets whose objective is met by filled slots. Slots of the same target are
 * unioned across sessions, exactly as `/map` and `/study` read them.
 */
function completedTargets(rt: LearningOsRuntime): CompletedTarget[] {
  const byTarget = new Map<string, CompletedTarget>();
  for (const summary of rt.store.listSessions()) {
    const state = rt.store.load(summary.sessionId);
    if (!state) continue;
    const current = byTarget.get(state.target.targetId) ?? { target: state.target, slots: [] };
    for (const slot of state.slots) {
      if (!current.slots.some((candidate) => candidate.slot === slot.slot)) current.slots.push(slot);
    }
    byTarget.set(state.target.targetId, current);
  }
  return [...byTarget.values()]
    .filter((candidate) => objectiveMet(candidate.target, candidate.slots))
    .sort((left, right) => left.target.targetId.localeCompare(right.target.targetId));
}

/** Evidence-store rows attached to a target, plus the slots that completed it. */
function evidenceRecords(rt: LearningOsRuntime, completed: CompletedTarget): string[] {
  const records = completed.slots.map((slot) => `${slot.slot}@${slot.attemptId} (${slot.filledAt})`);
  for (const synthesis of rt.evidence.listSyntheses(completed.target.targetId)) {
    if (synthesis.status === "approved") {
      records.push(`síntese ${synthesis.version} (${synthesis.synthesisId})`);
    }
  }
  for (const segment of rt.evidence.listVideoSegments(completed.target.targetId)) {
    records.push(`vídeo ${segment.segmentId}`);
  }
  return records;
}

/** The whole `/portfolio` text, assembled from records only. */
export function report(rt: LearningOsRuntime): string {
  const lines: string[] = ["Investigações encerradas"];
  const closed = rt.store.listInvestigations().filter((investigation) => investigation.phase === "closed");
  if (closed.length === 0) {
    lines.push("nenhuma investigação encerrada.");
  } else {
    for (const investigation of closed) {
      const revisions = rt.store
        .listInvestigationEntries(investigation.investigationId)
        .filter((entry) => entry.kind === "revision").length;
      lines.push(
        `- ${investigation.question} · investigação: ${investigation.investigationId} · resultado: ${
          investigation.outcome ?? "—"
        } · revisões: ${revisions} · aberta: ${investigation.createdAt} · encerrada: ${investigation.closedAt ?? "—"}`,
      );
    }
  }

  lines.push("", "Alvos concluídos");
  const completed = completedTargets(rt);
  if (completed.length === 0) {
    lines.push("nenhum alvo concluído.");
  } else {
    for (const candidate of completed) {
      const records = evidenceRecords(rt, candidate);
      lines.push(`- ${candidate.target.targetId} · evidências: ${records.join("; ") || "—"}`);
    }
  }

  lines.push("", "Perfil de raciocínio (contagens de eventos registrados)");
  const hidden = hiddenCountIds(portfolioCountContests(rt));
  for (const count of currentCounts(rt)) {
    if (hidden.has(count.countId)) {
      lines.push(`- ${count.label}: (contestado)`);
      continue;
    }
    lines.push(`- ${count.label}: ${count.value} [evidências: ${count.evidence.join(", ") || "—"}]`);
  }

  return lines.join("\n");
}
