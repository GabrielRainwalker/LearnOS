/**
 * S-106 — `/investigate`: an investigation (PBL) as its own small session.
 *
 *   /investigate <pergunta>   starts an investigation
 *   /investigate status       shows the open investigation
 *   /investigate close        closes it
 *
 * The state lives in the LearnerStore (invariant 6), so it survives a restart.
 * This module only writes what the learner produced: the question at start, then
 * the next message as the first solution and every later message as a new
 * revision. The tutor's critique, revision request and evaluation go through
 * `tutor_turn`; the store refuses a critique until the first solution exists.
 *
 * Investigations fill no mastery slot, exactly like `/explore`: starting one
 * detaches the loaded exercise, which stays in SQLite for `/study-resume`.
 */
import type { ExtensionContext } from "@earendil-works/pi-coding-agent";

import type { LearningOsRuntime } from "../../runtime.ts";
import { endExploration } from "./explore.ts";

export const INVESTIGATE_COMMAND = "investigate";

const USAGE =
  "Uso: /investigate <pergunta> | /investigate status | /investigate close. A investigação não preenche slot.";

export function register(rt: LearningOsRuntime): void {
  rt.pi.registerCommand("investigate", {
    description:
      "Investigação (PBL): pergunta, primeira solução antes de qualquer crítica, crítica, revisão e avaliação em quatro estados. " +
      "Não preenche slot. /investigate <pergunta> | status | close.",
    handler: async (args, ctx) => {
      const requested = (args ?? "").trim();
      if (requested === "status") {
        show(rt, ctx);
        return;
      }
      if (requested === "close") {
        close(rt, ctx);
        return;
      }
      if (requested === "") {
        ctx.ui.notify(USAGE, "info");
        return;
      }
      start(rt, ctx, requested);
    },
  });
}

function start(rt: LearningOsRuntime, ctx: ExtensionContext, question: string): void {
  // The same closure rule as /explore: an investigation is not a way around a
  // pending closed attempt.
  if (rt.session && rt.session.harness.snapshot().sourceVisibility === "hidden") {
    ctx.ui.notify("Learning_OS: termine ou feche a tentativa antes de investigar.", "error");
    return;
  }

  const active = rt.store.activeInvestigation();
  if (active) {
    ctx.ui.notify(
      `Learning_OS: já há uma investigação aberta (${active.question}); use /investigate status ou /investigate close.`,
      "error",
    );
    return;
  }

  try {
    const investigation = rt.store.openInvestigation(question, new Date().toISOString());
    // The exercise stays in SQLite; /study-resume brings it back with its phase,
    // hint and slots, exactly as /explore does. Free exploration ends: an
    // investigation is now the active session.
    rt.session = null;
    endExploration(rt);
    rt.refreshUi(ctx);
    ctx.ui.notify(
      `Learning_OS: investigação aberta — ${investigation.question}\nEscreva sua primeira solução quando estiver pronto.`,
      "info",
    );
  } catch (error) {
    ctx.ui.notify(`Learning_OS: ${(error as Error).message}`, "error");
  }
}

function show(rt: LearningOsRuntime, ctx: ExtensionContext): void {
  const investigation = rt.store.activeInvestigation();
  if (!investigation) {
    ctx.ui.notify("Learning_OS: nenhuma investigação aberta.", "info");
    return;
  }
  const entries = rt.store.listInvestigationEntries(investigation.investigationId);
  const lines = [
    `Investigação ${investigation.investigationId}`,
    `pergunta: ${investigation.question}`,
    `fase: ${investigation.phase}`,
    `resultado: ${investigation.outcome ?? "—"}`,
    "entradas:",
  ];
  for (const entry of entries) {
    lines.push(`- ${entry.position + 1}. ${entry.kind} (${entry.author}): ${entry.text}`);
  }
  ctx.ui.notify(lines.join("\n"), "info");
}

function close(rt: LearningOsRuntime, ctx: ExtensionContext): void {
  const investigation = rt.store.activeInvestigation();
  if (!investigation) {
    ctx.ui.notify("Learning_OS: nenhuma investigação aberta.", "info");
    return;
  }

  const result = rt.store.closeInvestigation(investigation.investigationId, new Date().toISOString());
  if (!result.ok) {
    ctx.ui.notify(`Learning_OS: ${result.errors.join("; ")}`, "error");
    return;
  }
  rt.refreshUi(ctx);
  ctx.ui.notify("Learning_OS: investigação encerrada.", "info");
}
