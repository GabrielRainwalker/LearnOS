/**
 * `/synthesis <targetId>` (S-90): show the latest approved synthesis of a
 * target to the learner.
 *
 * The text is source-derived material, so the harness refuses the command while
 * the source is closed (decision F2) — the same rule that vetoes
 * `synthesis_read`. Every successful read appends one exposure row, bound to the
 * study session; drafts are never readable.
 */
import type { ExtensionCommandContext } from "@earendil-works/pi-coding-agent";

import type { SynthesisVersion } from "../../../../src/state/evidence-store.ts";
import { action, notice, technical, usage } from "../../notice.ts";
import type { LearningOsRuntime } from "../../runtime.ts";

export const SYNTHESIS_COMMAND = "synthesis";

const USAGE = usage(
  "/synthesis [<alvo>] — mostra a versão aprovada mais recente da síntese; a fonte precisa estar aberta.",
);

export function register(rt: LearningOsRuntime): void {
  rt.pi.registerCommand("synthesis", {
    description:
      "Mostra a versão aprovada mais recente da síntese de um objetivo, com status e locais; " +
      "recusada enquanto a fonte está fechada. Sem objetivo, usa o exercício atual.",
    handler: async (args, ctx) => {
      await handleSynthesis(rt, ctx, tokenize(args ?? ""));
    },
  });
}

/**
 * The text both `synthesis_read` and `/synthesis` show: each statement with its
 * support status and the locators of the blocks it cites, never block text.
 */
export function synthesisText(rt: LearningOsRuntime, version: SynthesisVersion): string {
  const statuses = new Map(
    rt.evidence.statementStatuses(version).map((status) => [status.claimId, status.supportStatus]),
  );
  const lines = [`Síntese ${version.synthesisId} (v${version.version}, objetivo ${version.targetId}) — aprovada.`];
  version.statements.forEach((statement, index) => {
    const locators = statement.evidence.map((reference) => {
      const block = rt.evidence.getBlock(reference.sourceId, reference.blockId);
      return block === null ? `${reference.sourceId}#${reference.blockId}` : `${reference.sourceId} ${block.locator}`;
    });
    lines.push(
      `${index + 1}. ${statement.text} — ${statuses.get(statement.claimId) ?? "—"} · ${locators.join("; ") || "—"}`,
    );
  });
  return lines.join("\n");
}

function tokenize(args: string): string[] {
  return args.trim().split(/\s+/).filter(Boolean);
}

async function handleSynthesis(
  rt: LearningOsRuntime,
  ctx: ExtensionCommandContext,
  tokens: readonly string[],
): Promise<void> {
  if (tokens.length > 1 || (tokens[0]?.startsWith("--") ?? false)) {
    ctx.ui.notify(USAGE, "error");
    return;
  }
  if (!rt.session) {
    ctx.ui.notify(notice("Não há sessão de estudo ativa.", action("Abrir um objetivo", "/study")), "error");
    return;
  }

  const state = rt.session.harness.snapshot();
  if (state.sourceVisibility === "hidden") {
    ctx.ui.notify(
      notice(
        "A fonte está fechada nesta etapa da sessão; abra a fonte para ler a síntese aprovada.",
        technical(`etapa: ${state.phase}`),
      ),
      "error",
    );
    return;
  }

  const targetId = tokens[0] ?? state.target.targetId;
  const version = rt.evidence.latestApproved(targetId);
  if (version === null) {
    ctx.ui.notify("Nenhuma síntese aprovada.", "info");
    return;
  }

  rt.store.recordSynthesisExposure({
    sessionId: state.sessionId,
    synthesisId: version.synthesisId,
    version: version.version,
    via: "command",
  });
  ctx.ui.notify(synthesisText(rt, version), "info");
}
