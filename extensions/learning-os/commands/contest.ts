/** `/contest` and `/contest-decide`: the learner contests, the host decides. */
import { openGaps } from "../../../src/core/gaps.ts";
import { PORTFOLIO_CONTEST_SCOPE, portfolioCountIdFromContest } from "../../../src/core/portfolio.ts";
import { recurring } from "../../../src/core/recurrence.ts";
import {
  type ContestDecision,
  ContestError,
  type ContestKind,
  decide,
  openContest,
} from "../../../src/core/reviews.ts";
import type { ExerciseState } from "../../../src/core/types.ts";
import { READING_ID } from "../../../src/packs/reading/index.ts";
import type { SqliteEvidenceStore } from "../../../src/state/evidence-store.ts";
import { type ContestGapEffect, syncGapsAfterContest } from "../gaps-sync.ts";
import { action, notice, technical, usage } from "../notice.ts";
import { installReadingResolver, type LearningOsRuntime } from "../runtime.ts";
import { decidePortfolioContest, openPortfolioContest } from "./adaptive/portfolio.ts";
import { COMMANDS } from "./names.ts";

const USE_CONTEST = usage("/contest <justificativa> [--diagnosis] | /contest <justificativa> --portfolio <countId>");

export function register(rt: LearningOsRuntime): void {
  // S-138: the reading pack resolves keys through the evidence store. The
  // runtime opens the stores before commands register, and the resolver reads
  // `rt.evidence` at call time, so a profile switch keeps it correct.
  installReadingResolver(rt);

  rt.pi.registerCommand(COMMANDS.contest, {
    description: "Contestar a verificação ou o diagnóstico da última tentativa. A decisão é uma ação do host.",
    handler: async (args, ctx) => {
      const { justification, kind, portfolioCountId } = parseContestArgs(args ?? "");
      if (!justification) {
        return ctx.ui.notify(USE_CONTEST, "error");
      }

      if (portfolioCountId !== null) {
        try {
          const contest = openPortfolioContest(rt, portfolioCountId, justification);
          ctx.ui.notify(
            notice(
              "Contestação da contagem registrada.",
              "A contagem fica oculta, sem valor, até a decisão do host.",
              technical(`contestação: ${contest.contestId} · contagem: ${portfolioCountId}`),
            ),
            "info",
          );
        } catch (error) {
          ctx.ui.notify(notice("Não consegui registrar a contestação.", technical((error as Error).message)), "error");
        }
        return;
      }

      if (!rt.session) {
        return ctx.ui.notify(notice("Sem alvo ativo.", action("Iniciar um estudo", "/study")), "error");
      }
      const s = rt.session.harness.snapshot();
      const last = s.attempts.at(-1);
      if (!last) return ctx.ui.notify("Nenhuma tentativa para contestar.", "error");
      try {
        const contest = openContest(last.attemptId, kind, justification, s, rt.store);
        rt.refreshUi(ctx);
        ctx.ui.notify(
          notice(
            "Contestação registrada.",
            "A justificativa foi guardada; a decisão fica com o host.",
            technical(`contestação: ${contest.contestId} · tipo: ${contest.kind}`),
          ),
          "info",
        );
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error);
        ctx.ui.notify(notice("Não consegui registrar a contestação.", technical(message)), "error");
      }
    },
  });

  rt.pi.registerCommand(COMMANDS.contestDecide, {
    description: "Registrar a decisão do host sobre uma contestação.",
    handler: async (args, ctx) => {
      const parsed = parseContestDecisionArgs(args ?? "");
      if (!parsed) {
        return ctx.ui.notify(usage("/contest-decide <contestId> upheld|rejected <rationale>"), "error");
      }

      const existing = rt.store.getContest(parsed.contestId);
      if (existing && existing.sessionId === PORTFOLIO_CONTEST_SCOPE) {
        try {
          const contest = decidePortfolioContest(rt, parsed.contestId, parsed.outcome, parsed.rationale);
          const countId = portfolioCountIdFromContest(contest) ?? "?";
          const effect =
            contest.outcome === "upheld"
              ? "A contagem continua oculta, sem valor; os registros que a sustentam permanecem."
              : "A contagem volta a aparecer com o seu valor.";
          ctx.ui.notify(
            notice(
              contest.outcome === "upheld" ? "Contestação da contagem aceita." : "Contestação da contagem recusada.",
              effect,
              `Justificativa: ${contest.rationale}`,
              technical(`contestação: ${contest.contestId} · contagem: ${countId}`),
            ),
            "info",
          );
        } catch (error) {
          ctx.ui.notify(notice("Não consegui registrar a decisão.", technical((error as Error).message)), "error");
        }
        return;
      }

      if (!rt.session) {
        return ctx.ui.notify(notice("Sem alvo ativo.", action("Iniciar um estudo", "/study")), "error");
      }
      const session = rt.session;
      try {
        // The contested attempt still counts before the decision: this is the
        // only snapshot from which S-74 can see what the upheld contest changed.
        const before = openGaps(recurring(rt.store.closedAttemptsForRecurrence()), rt.store.listGapEvents());
        const result = decide(parsed.contestId, parsed.outcome, parsed.rationale, session.harness.snapshot(), rt.store);
        session.harness.adoptReviewedState(result.state);
        if (result.contest.outcome === "upheld") {
          retireContestedReadingItem(rt.evidence, result.state, result.contest.attemptId);
        }
        const effect =
          result.contest.outcome === "upheld" ? syncGapsAfterContest(rt, before, result.contest.attemptId) : null;
        rt.refreshUi(ctx);
        const decision = result.contest.outcome === "upheld" ? "Contestação aceita." : "Contestação recusada.";
        ctx.ui.notify(
          [
            notice(
              decision,
              `Justificativa: ${result.contest.rationale}`,
              technical(`contestação: ${result.contest.contestId}`),
            ),
            ...contestEffectLines(effect),
          ].join("\n"),
          "info",
        );
      } catch (error) {
        if (error instanceof ContestError) {
          ctx.ui.notify(
            notice("Não consegui registrar a decisão.", technical(`${error.code}: ${error.message}`)),
            "error",
          );
          return;
        }
        const message = error instanceof Error ? error.message : String(error);
        ctx.ui.notify(notice("Não consegui registrar a decisão.", technical(message)), "error");
      }
    },
  });
}

/**
 * ADR-016 §5 — an upheld contest on a reading item retires it for good: the
 * credit follows the existing `reapply` rule, and the item leaves the draw pool.
 * The attempt names the harness item, not the stored key; the key id lives in
 * the bound item's public parameters, so it is only retired while that item is
 * still the one the session holds.
 */
function retireContestedReadingItem(evidence: SqliteEvidenceStore, state: ExerciseState, attemptId: string): void {
  if (state.target.domainId !== READING_ID) return;
  const attempt = state.attempts.find((candidate) => candidate.attemptId === attemptId);
  if (!attempt || attempt.itemId !== state.currentItem.itemId) return;
  const itemId = state.currentItem.publicParameters["itemId"];
  if (typeof itemId !== "string" || itemId.trim() === "") return;
  if (evidence.readingItem(itemId) !== null) evidence.retireReadingItem(itemId);
}

/** pt-BR lines the notification adds for the gaps the contest re-evaluated. */
function contestEffectLines(effect: ContestGapEffect | null): string[] {
  if (!effect) return [];
  const lines: string[] = [];
  for (const { gap, remaining } of effect.closed) {
    lines.push(`lacuna em ${gap.skill} reavaliada: ${remaining} tentativas restantes, abaixo do limiar — desbloqueado`);
  }
  for (const { gap, remaining } of effect.stillOpen) {
    lines.push(`lacuna em ${gap.skill} continua aberta (${remaining} tentativas)`);
  }
  return lines;
}

function parseContestDecisionArgs(
  args: string,
): { contestId: string; outcome: ContestDecision; rationale: string } | null {
  const [contestId, outcome, ...words] = args.trim().split(/\s+/);
  if (!contestId || (outcome !== "upheld" && outcome !== "rejected")) return null;
  const rationale = words.join(" ").trim();
  if (!rationale) return null;
  return { contestId, outcome, rationale };
}

function parseContestArgs(args: string): {
  justification: string;
  kind: ContestKind;
  portfolioCountId: string | null;
} {
  let kind: ContestKind = "verification";
  let portfolioCountId: string | null = null;
  const words: string[] = [];
  const tokens = args.trim().split(/\s+/);
  for (let index = 0; index < tokens.length; index += 1) {
    const token = tokens[index];
    if (token === "--diagnosis" || token === "--diagnostico") kind = "diagnosis";
    else if (token === "--portfolio") {
      const value = tokens[index + 1];
      if (value !== undefined && !value.startsWith("--")) {
        portfolioCountId = value;
        index += 1;
      } else {
        portfolioCountId = "";
      }
    } else if (token) words.push(token);
  }
  return { justification: words.join(" "), kind, portfolioCountId };
}
