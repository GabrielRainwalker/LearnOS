/** `/contest` and `/contest-decide`: the learner contests, the host decides. */
import {
  type ContestDecision,
  ContestError,
  type ContestKind,
  decide,
  openContest,
} from "../../../src/core/reviews.ts";
import type { LearningOsRuntime } from "../runtime.ts";
import { COMMANDS } from "./names.ts";

export function register(rt: LearningOsRuntime): void {
  rt.pi.registerCommand(COMMANDS.contest, {
    description:
      "Contestar a verificação ou o diagnóstico da última tentativa: /contest <justificativa> [--diagnosis]. A decisão é uma ação do host.",
    handler: async (args, ctx) => {
      if (!rt.session) return ctx.ui.notify("Sem alvo ativo. Use /study.", "error");
      const { justification, kind } = parseContestArgs(args ?? "");
      if (!justification) {
        return ctx.ui.notify("Uso: /contest <justificativa> [--diagnosis]", "error");
      }
      const s = rt.session.harness.snapshot();
      const last = s.attempts.at(-1);
      if (!last) return ctx.ui.notify("Nenhuma tentativa para contestar.", "error");
      try {
        const contest = openContest(last.attemptId, kind, justification, s, rt.store);
        rt.refreshUi(ctx);
        ctx.ui.notify(
          `Contestação de ${contest.kind} registrada (${contest.contestId}). A justificativa foi guardada; a decisão fica com o host.`,
          "info",
        );
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error);
        ctx.ui.notify(`Learning_OS: ${message}`, "error");
      }
    },
  });

  rt.pi.registerCommand(COMMANDS.contestDecide, {
    description:
      "Registrar a decisão do host sobre uma contestação: /contest-decide <contestId> upheld|rejected <rationale>.",
    handler: async (args, ctx) => {
      if (!rt.session) return ctx.ui.notify("Sem alvo ativo. Use /study.", "error");
      const parsed = parseContestDecisionArgs(args ?? "");
      if (!parsed) {
        return ctx.ui.notify("Uso: /contest-decide <contestId> upheld|rejected <rationale>", "error");
      }
      const session = rt.session;
      try {
        const result = decide(parsed.contestId, parsed.outcome, parsed.rationale, session.harness.snapshot(), rt.store);
        session.harness.adoptReviewedState(result.state);
        rt.refreshUi(ctx);
        ctx.ui.notify(
          `Contestação ${result.contest.contestId} decidida: ${result.contest.outcome}. ${result.contest.rationale}`,
          "info",
        );
      } catch (error) {
        if (error instanceof ContestError) {
          ctx.ui.notify(`Learning_OS: ${error.code}: ${error.message}`, "error");
          return;
        }
        const message = error instanceof Error ? error.message : String(error);
        ctx.ui.notify(`Learning_OS: ${message}`, "error");
      }
    },
  });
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

function parseContestArgs(args: string): { justification: string; kind: ContestKind } {
  let kind: ContestKind = "verification";
  const words: string[] = [];
  for (const token of args.trim().split(/\s+/)) {
    if (token === "--diagnosis" || token === "--diagnostico") kind = "diagnosis";
    else if (token) words.push(token);
  }
  return { justification: words.join(" "), kind };
}
