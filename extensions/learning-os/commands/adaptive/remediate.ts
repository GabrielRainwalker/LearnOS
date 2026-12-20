/** `/remediate`: a derived microlesson and a closed retest for one open gap (S-73). */
import type { ExtensionContext } from "@earendil-works/pi-coding-agent";

import type { Gap } from "../../../../src/core/gaps.ts";
import type { DerivedRemediationTarget } from "../../../../src/core/remediation.ts";
import { planRemediation } from "../../../../src/ingestion/remediation.ts";
import { loadCatalogSet } from "../../../../src/packs/catalog.ts";
import { examSimulationPack } from "../../../../src/packs/exam-simulation.ts";
import { getPack } from "../../../../src/packs/registry.ts";
import { syncGaps } from "../../gaps-sync.ts";
import { action, notice, technical } from "../../notice.ts";
import { type LearningOsRuntime, suspendIdleExercise } from "../../runtime.ts";
import { type MissedQuestionResolution, missedQuestionResolution, TUTOR_EXPLANATION_LABEL } from "./exam.ts";

export const REMEDIATE_COMMAND = "remediate";

export function register(rt: LearningOsRuntime): void {
  rt.pi.registerCommand("remediate", {
    description: "Abrir uma remediação derivada de uma lacuna aberta. O reteste é fechado e sem ajuda.",
    handler: async (args, ctx) => {
      suspendIdleExercise(rt, ctx);
      // Like /next: leaving a closed attempt is not a shortcut around closure.
      if (rt.session?.harness.phase === "ClosedAttempt") {
        ctx.ui.notify(
          "Ainda há uma tentativa aberta — termine ou feche a tentativa antes de seguir para outro alvo.",
          "error",
        );
        return;
      }

      try {
        const catalog = loadCatalogSet(rt.paths.catalogDir);
        const gaps = syncGaps(rt);
        if (gaps.length === 0) {
          ctx.ui.notify("Nenhuma lacuna aberta.", "info");
          return;
        }

        const requested = (args ?? "").trim();
        const gap = requested === "" ? onlyGap(gaps, ctx) : gaps.find((candidate) => candidate.skill === requested);
        if (!gap) {
          if (requested === "") return;
          ctx.ui.notify(
            notice("Não encontrei lacuna aberta nessa habilidade.", technical(`habilidade: ${requested}`)),
            "info",
          );
          return;
        }

        const original = catalog.targets.find((target) => target.skills?.includes(gap.skill) ?? false);
        if (!original) {
          // S-190 — a skill the catalog does not exercise is remediated on the
          // missed question itself, never on a dead end.
          const missed = missedQuestionResolution(rt, gap.skill);
          if (missed === null) {
            ctx.ui.notify(
              notice(
                "Não encontrei um conteúdo do catálogo nem uma questão diagnóstica para essa habilidade.",
                technical(`habilidade: ${gap.skill}`),
              ),
              "error",
            );
            return;
          }
          openQuestionRemediation(rt, ctx, gap, missed);
          return;
        }

        const pack = getPack(original.domainId);
        const previous = rt.store.listRemediations().filter((entry) => entry.fromTargetId === original.targetId);
        const plan = planRemediation(
          gap,
          catalog,
          pack.varyItem.bind(pack),
          new Set(rt.store.attemptedItemIds(original.targetId)),
          previous.length + 1,
        );

        // The same start routine as /study: one derived target, one session.
        // Imported here because `study.ts` imports the command-name registry,
        // which imports this lane: a static cycle would break that registry.
        const { startTarget } = await import("../study.ts");
        startTarget(rt, ctx, plan.derived);
        const sessionId = rt.session?.harness.snapshot().sessionId;
        if (sessionId === undefined) {
          ctx.ui.notify("Não consegui abrir a remediação.", "error");
          return;
        }

        rt.store.saveRemediation({
          ...plan,
          sessionId,
          status: "open",
          openedAt: new Date().toISOString(),
          closedAt: null,
        });
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error);
        ctx.ui.notify(notice("Não consegui abrir a remediação.", technical(message)), "error");
      }
    },
  });
}

/** The only open gap, or a listing when the choice is ambiguous. */
function onlyGap(gaps: readonly Gap[], ctx: ExtensionContext): Gap | undefined {
  if (gaps.length === 1) return gaps[0];

  const rows = gaps.map((gap) =>
    technical(`${gap.skill} · ${gap.diagnosis} · ${gap.attempts.length} tentativas em ${gap.sessions} sessões`),
  );
  const actions = gaps.map((gap, index) => action(`Remediar a lacuna ${index + 1}`, `/remediate ${gap.skill}`));
  ctx.ui.notify(notice("Várias lacunas abertas. Escolha uma para remediar.", ...actions, ...rows), "info");
  return undefined;
}

/**
 * S-190 — the remediation for a skill with no catalog target runs on the
 * missed question, in the diagnostic session already attached: it closes with
 * "entendi" from the learner and never fills a slot. Keeping that session is
 * what keeps the card's "Ir para o reteste" reachable afterwards.
 */
function openQuestionRemediation(
  rt: LearningOsRuntime,
  ctx: ExtensionContext,
  gap: Gap,
  missed: MissedQuestionResolution,
): void {
  const derived: DerivedRemediationTarget = {
    targetId: `remediation:${missed.questionId}`,
    statement: `Remediação da questão ${missed.questionId} — ${missed.statement}`,
    domainId: examSimulationPack.id,
    domainVersion: examSimulationPack.version,
    retention: "descartar",
    requiredSlots: [],
    hiddenCues: [],
    publicParameters: {
      questionId: missed.questionId,
      bankId: missed.bankId,
      skill: gap.skill,
      mode: "remediation",
      ...(missed.official === null ? {} : { officialResolution: missed.official }),
    },
    lineage: { from: missed.questionId },
    itemId: `${missed.questionId}-rem`,
    skills: [gap.skill],
  };

  const sessionId = rt.session?.harness.snapshot().sessionId ?? "";
  const previous = rt.store.listRemediations().length;
  rt.store.saveRemediation({
    remediationId: `rem-${missed.questionId}-${previous + 1}`,
    skill: gap.skill,
    diagnosis: gap.diagnosis,
    fromTargetId: missed.questionId,
    derived,
    gapAttemptIds: [...gap.attempts],
    sessionId,
    status: "open",
    openedAt: new Date().toISOString(),
    closedAt: null,
  });

  const lesson = questionRemediationText(missed, gap);
  ctx.ui.notify(lesson, "info");
  rt.pi.sendUserMessage(lesson);
}

function questionRemediationText(missed: MissedQuestionResolution, gap: Gap): string {
  const options = missed.options.map((option, index) => `${String.fromCharCode(65 + index)}) ${option}`).join(" ");
  const resolution =
    missed.official === null
      ? `Sem gabarito comentado oficial: conduza a resolução com a sua própria explicação, marcada "${TUTOR_EXPLANATION_LABEL}".`
      : `Resolução oficial (padrão de resposta): ${missed.official}. Percorra a resolução oficial passo a passo.`;
  return notice(
    "A remediação da questão está pronta.",
    `Questão que você errou: ${missed.statement}${options === "" ? "" : ` Alternativas: ${options}`}`,
    resolution,
    technical(`questão: ${missed.questionId}; habilidade: ${gap.skill}`),
    'Diga "entendi" quando terminar; esta remediação conta como prática, não como domínio.',
  );
}
