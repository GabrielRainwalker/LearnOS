/**
 * S-106 — `/investigate`: an investigation (PBL) as its own small session.
 *
 *   /investigate <pergunta>   starts an investigation
 *   /investigate status       shows the open investigation
 *   /investigate close        closes it
 *   /investigate prediction   after close, shows the tutor's predicted solution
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

import { action, notice, technical, usage } from "../../notice.ts";
import type { LearningOsRuntime } from "../../runtime.ts";
import { endExploration } from "./explore.ts";

export const INVESTIGATE_COMMAND = "investigate";

const USAGE = usage("/investigate <pergunta> | /investigate status | /investigate close | /investigate prediction");

interface SessionMessage {
  role?: unknown;
  toolName?: unknown;
  content?: unknown;
  details?: unknown;
}

interface SessionEntry {
  type?: unknown;
  message?: SessionMessage;
}

interface SessionManagerLike {
  getEntries?(): readonly SessionEntry[];
}

interface NoteDetailsShape {
  learningOsHidden?: { kind?: unknown };
  investigationId?: unknown;
  prediction?: unknown;
}

function noteDetailsOf(details: unknown): NoteDetailsShape | null {
  if (typeof details !== "object" || details === null) return null;
  return details as NoteDetailsShape;
}

function textOfMessage(message: SessionMessage): string {
  if (!Array.isArray(message.content)) return "";
  return message.content
    .map((part) => {
      if (typeof part !== "object" || part === null) return "";
      const text = (part as { text?: unknown }).text;
      return typeof text === "string" ? text : "";
    })
    .join("\n")
    .trim();
}

/**
 * S-107: the prediction stored for `investigationId`, or null. Reads the
 * session transcript, where the tagged `investigation_note` result lives; the
 * same text the `context` hook hides during the evaluation. The last matching
 * note wins (a note is written once; older branches may still carry one).
 */
export function readExpectedSolutionNote(ctx: ExtensionContext | undefined, investigationId: string): string | null {
  const manager = (ctx as unknown as { sessionManager?: SessionManagerLike } | undefined)?.sessionManager;
  const entries = manager?.getEntries?.() ?? [];
  let found: string | null = null;
  for (const entry of entries) {
    if (entry.type !== "message") continue;
    const message = entry.message;
    if (message === undefined || message.role !== "toolResult" || message.toolName !== "investigation_note") continue;
    const details = noteDetailsOf(message.details);
    if (details?.learningOsHidden?.kind !== "expected_solution") continue;
    if (details.investigationId !== undefined && details.investigationId !== investigationId) continue;
    const prediction =
      typeof details.prediction === "string" && details.prediction.length > 0
        ? details.prediction
        : textOfMessage(message);
    if (prediction.length > 0) found = prediction;
  }
  return found;
}

export function register(rt: LearningOsRuntime): void {
  rt.pi.registerCommand("investigate", {
    description:
      "Investigação guiada: pergunta, primeira solução antes da crítica, crítica, revisão e avaliação. " +
      "Conta como prática, não como domínio.",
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
      if (requested === "prediction") {
        showPrediction(rt, ctx);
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
    ctx.ui.notify("Ainda há uma tentativa aberta — termine ou feche a tentativa antes de investigar.", "error");
    return;
  }

  const active = rt.store.activeInvestigation();
  if (active) {
    ctx.ui.notify(
      notice(
        "Já há uma investigação aberta.",
        `Investigação em aberto: ${active.question}`,
        action("Ver a investigação", "/investigate status"),
        action("Encerrar a investigação", "/investigate close"),
      ),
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
      notice("Investigação aberta.", investigation.question, "Escreva sua primeira solução quando estiver pronto."),
      "info",
    );
  } catch (error) {
    ctx.ui.notify(notice("Não consegui abrir a investigação.", technical((error as Error).message)), "error");
  }
}

function show(rt: LearningOsRuntime, ctx: ExtensionContext): void {
  const investigation = rt.store.activeInvestigation();
  if (!investigation) {
    ctx.ui.notify("Nenhuma investigação aberta.", "info");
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
    ctx.ui.notify("Nenhuma investigação aberta.", "info");
    return;
  }

  const result = rt.store.closeInvestigation(investigation.investigationId, new Date().toISOString());
  if (!result.ok) {
    ctx.ui.notify(notice("Não consegui encerrar a investigação.", technical(result.errors.join("; "))), "error");
    return;
  }
  rt.refreshUi(ctx);
  ctx.ui.notify("Investigação encerrada.", "info");
}

/**
 * S-107: the tutor's predicted solution is hidden while the investigation runs
 * (and unreadable until it closes), then shown as it was written. Read from the
 * session transcript, where the tagged `investigation_note` result lives.
 */
function showPrediction(rt: LearningOsRuntime, ctx: ExtensionContext): void {
  if (rt.store.activeInvestigation()) {
    ctx.ui.notify(
      notice(
        "A previsão do tutor fica oculta enquanto a investigação corre.",
        "Encerre a investigação para lê-la.",
        action("Encerrar a investigação", "/investigate close"),
      ),
      "error",
    );
    return;
  }

  const closed = rt.store
    .listInvestigations()
    .filter((investigation) => investigation.phase === "closed")
    .reverse();
  if (closed.length === 0) {
    ctx.ui.notify("Nenhuma investigação encerrada.", "info");
    return;
  }

  for (const investigation of closed) {
    const prediction = readExpectedSolutionNote(ctx, investigation.investigationId);
    if (prediction === null) continue;
    ctx.ui.notify(
      notice("Previsão do tutor:", prediction, technical(`investigação: ${investigation.investigationId}`)),
      "info",
    );
    return;
  }
  ctx.ui.notify("Nenhuma previsão registrada nesta investigação.", "info");
}
