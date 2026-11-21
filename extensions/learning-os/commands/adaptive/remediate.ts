/** `/remediate`: a derived microlesson and a closed retest for one open gap (S-73). */
import type { ExtensionContext } from "@earendil-works/pi-coding-agent";

import type { Gap } from "../../../../src/core/gaps.ts";
import { planRemediation } from "../../../../src/ingestion/remediation.ts";
import { loadCatalogSet } from "../../../../src/packs/catalog.ts";
import { getPack } from "../../../../src/packs/registry.ts";
import { syncGaps } from "../../gaps-sync.ts";
import type { LearningOsRuntime } from "../../runtime.ts";

export const REMEDIATE_COMMAND = "remediate";

export function register(rt: LearningOsRuntime): void {
  rt.pi.registerCommand("remediate", {
    description:
      "Abrir uma remediação derivada de uma lacuna aberta: /remediate [skill]. O reteste é fechado e sem ajuda.",
    handler: async (args, ctx) => {
      // Like /next: leaving a closed attempt is not a shortcut around closure.
      if (rt.session?.harness.phase === "ClosedAttempt") {
        ctx.ui.notify("Learning_OS: termine ou feche a tentativa antes de seguir para outro alvo.", "error");
        return;
      }

      try {
        const catalog = loadCatalogSet(rt.paths.catalogDir);
        const gaps = syncGaps(rt);
        if (gaps.length === 0) {
          ctx.ui.notify("Learning_OS: nenhuma lacuna aberta.", "info");
          return;
        }

        const requested = (args ?? "").trim();
        const gap = requested === "" ? onlyGap(gaps, ctx) : gaps.find((candidate) => candidate.skill === requested);
        if (!gap) {
          if (requested === "") return;
          ctx.ui.notify(`Learning_OS: nenhuma lacuna aberta em ${requested}.`, "info");
          return;
        }

        const original = catalog.targets.find((target) => target.skills?.includes(gap.skill) ?? false);
        if (!original) {
          ctx.ui.notify(`Learning_OS: nenhum alvo do catálogo exercita ${gap.skill}.`, "error");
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
          ctx.ui.notify("Learning_OS: não foi possível abrir a remediação.", "error");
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
        ctx.ui.notify(`Learning_OS: ${message}`, "error");
      }
    },
  });
}

/** The only open gap, or a listing when the choice is ambiguous. */
function onlyGap(gaps: readonly Gap[], ctx: ExtensionContext): Gap | undefined {
  if (gaps.length === 1) return gaps[0];

  const rows = gaps.map(
    (gap) => `  ${gap.skill} · ${gap.diagnosis} · ${gap.attempts.length} tentativas em ${gap.sessions} sessões`,
  );
  ctx.ui.notify(`Learning_OS: várias lacunas abertas — use /remediate <skill>:\n${rows.join("\n")}`, "info");
  return undefined;
}
