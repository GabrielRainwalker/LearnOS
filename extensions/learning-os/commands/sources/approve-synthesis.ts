/**
 * S-89 — `/approve-synthesis` and `/reject-synthesis`: the learner reviews a
 * draft version and decides it.
 *
 * The review shows every statement with the support status the store computed
 * and the locator of each block it cites. It never shows block text: the learner
 * reads that in the source. Statements are not source blocks, so the review is
 * allowed in any phase; while the harness keeps the source hidden (decision F2)
 * the statement text is hidden too and only ids and counts remain.
 *
 * Approval decides the whole version and freezes it (`decideSynthesis`); a
 * version carrying flagged statements (F1) needs `--accept-flagged`. Rejection
 * stores the learner's reason in the notebook as a note — never as a status.
 */
import type { ExtensionCommandContext } from "@earendil-works/pi-coding-agent";
import { loadCatalogSet } from "../../../../src/packs/catalog.ts";
import type { SynthesisStatementStatus, SynthesisVersion } from "../../../../src/state/evidence-store.ts";
import { EvidenceError } from "../../../../src/state/evidence-store.ts";
import { appendNote } from "../../../../src/state/notebook.ts";
import { action, notice, technical, usage } from "../../notice.ts";
import type { LearningOsRuntime } from "../../runtime.ts";
import { tokenize } from "./library.ts";

export const APPROVE_SYNTHESIS_COMMAND = "approve-synthesis";
export const REJECT_SYNTHESIS_COMMAND = "reject-synthesis";

const FLAGGED_REFUSAL = "a versão tem afirmações marcadas; revise e use --accept-flagged";

const USAGE = usage(
  "/approve-synthesis [<síntese> [--confirm [--accept-flagged]]] | " +
    "/reject-synthesis <síntese> <motivo> — " +
    "sem id lista os rascunhos; com id mostra as afirmações (texto, status e locais); " +
    "--confirm aprova a versão inteira e a congela.",
);

export function register(rt: LearningOsRuntime): void {
  rt.pi.registerCommand("approve-synthesis", {
    description:
      "Revê um rascunho de síntese afirmação por afirmação e aprova ou rejeita a versão inteira. " +
      "Afirmações marcadas exigem --accept-flagged. Sem id, lista os rascunhos.",
    handler: async (args, ctx) => {
      await handleApprove(rt, ctx, tokenize(args ?? ""));
    },
  });

  rt.pi.registerCommand("reject-synthesis", {
    description: "Rejeita um rascunho de síntese com um motivo, que fica anotado; a versão fica congelada.",
    handler: async (args, ctx) => {
      await handleReject(rt, ctx, tokenize(args ?? ""));
    },
  });
}

interface ApproveArgs {
  synthesisId?: string;
  confirm: boolean;
  acceptFlagged: boolean;
  invalid?: string;
}

async function handleApprove(
  rt: LearningOsRuntime,
  ctx: ExtensionCommandContext,
  tokens: readonly string[],
): Promise<void> {
  const parsed = parseApproveArgs(tokens);
  if (parsed.invalid !== undefined) {
    ctx.ui.notify(notice(`Opção inválida: ${parsed.invalid}.`, USAGE), "error");
    return;
  }

  if (parsed.synthesisId === undefined) {
    if (parsed.confirm || parsed.acceptFlagged) {
      ctx.ui.notify(USAGE, "error");
      return;
    }
    showDrafts(rt, ctx);
    return;
  }

  if (parsed.acceptFlagged && !parsed.confirm) {
    ctx.ui.notify(notice("--accept-flagged só vale com --confirm.", USAGE), "error");
    return;
  }

  if (parsed.confirm) {
    approve(rt, ctx, parsed.synthesisId, parsed.acceptFlagged);
    return;
  }

  showVersion(rt, ctx, parsed.synthesisId);
}

function parseApproveArgs(tokens: readonly string[]): ApproveArgs {
  const parsed: ApproveArgs = { confirm: false, acceptFlagged: false };

  for (const token of tokens) {
    if (token === "--confirm") {
      parsed.confirm = true;
      continue;
    }
    if (token === "--accept-flagged") {
      parsed.acceptFlagged = true;
      continue;
    }
    if (token.startsWith("--")) return { ...parsed, invalid: token };
    if (parsed.synthesisId !== undefined) return { ...parsed, invalid: token };
    parsed.synthesisId = token;
  }

  return parsed;
}

/** No id: the drafts of the current target, or of every known target. */
function showDrafts(rt: LearningOsRuntime, ctx: ExtensionCommandContext): void {
  const versions: SynthesisVersion[] = [];
  for (const targetId of draftTargetIds(rt)) {
    for (const version of rt.evidence.listSyntheses(targetId)) {
      if (version.status === "draft") versions.push(version);
    }
  }

  if (versions.length === 0) {
    ctx.ui.notify("nenhum rascunho de síntese para revisar.", "info");
    return;
  }

  const lines = ["Rascunhos de síntese:"];
  for (const version of versions) {
    const marked = flaggedCount(rt, version);
    lines.push(
      `${version.synthesisId} — ${version.targetId} v${version.version} · ` +
        `${version.statements.length} ${version.statements.length === 1 ? "afirmação" : "afirmações"} · ` +
        `${marked} ${marked === 1 ? "marcada" : "marcadas"}`,
    );
  }
  if (sourceHidden(rt)) lines.push("A fonte está fechada: abra a fonte para revisar.");

  const first = versions[0];
  if (first) lines.push(action("Revisar o rascunho", `/approve-synthesis ${first.synthesisId}`));
  ctx.ui.notify(lines.join("\n"), "info");
}

function draftTargetIds(rt: LearningOsRuntime): string[] {
  if (rt.session) return [rt.session.target.targetId];

  const ids: string[] = [];
  const add = (targetId: string) => {
    if (!ids.includes(targetId)) ids.push(targetId);
  };

  try {
    for (const target of loadCatalogSet(rt.paths.catalogDir).targets) add(target.targetId);
  } catch {
    // An unreadable or absent catalog has no targets to offer; drafts of the
    // learner's past exercises are still covered by the sessions below.
  }
  for (const session of rt.store.listSessions()) add(session.targetId);
  return ids;
}

function showVersion(rt: LearningOsRuntime, ctx: ExtensionCommandContext, synthesisId: string): void {
  const version = rt.evidence.getSynthesis(synthesisId);
  if (version === null) {
    ctx.ui.notify(notice("Não encontrei essa síntese.", technical(`síntese: ${synthesisId}`)), "error");
    return;
  }

  const statuses = statusesByClaim(rt, version);
  const hidden = sourceHidden(rt);
  const marked = countFlagged(statuses);

  const lines = [
    `Síntese ${synthesisId} (v${version.version}, objetivo ${version.targetId}) — ` +
      `${synthesisStatusLabel(version.status)}, ${version.statements.length} ` +
      `${version.statements.length === 1 ? "afirmação" : "afirmações"} ` +
      `(${marked} ${marked === 1 ? "marcada" : "marcadas"}).`,
  ];

  if (hidden) {
    version.statements.forEach((statement, index) => {
      lines.push(`${index + 1}. ${statement.claimId} — ${blockCount(statement)} ${blockLabel(statement)}`);
    });
    lines.push("A fonte está fechada: abra a fonte para revisar.");
  } else {
    version.statements.forEach((statement, index) => {
      const status = statuses.get(statement.claimId);
      const mark = status?.flagged === true ? " ⚠" : "";
      lines.push(
        `${index + 1}. ${statement.text} — ${status?.supportStatus ?? "—"} · ` +
          `${formatLocators(rt, statement)}${mark}`,
      );
    });
  }

  if (version.status === "draft") {
    lines.push("Decidir a versão inteira:");
    lines.push(action("Aprovar a versão", `/approve-synthesis ${synthesisId} --confirm`));
    if (marked > 0) {
      lines.push(action("Aprovar mesmo com marcações", `/approve-synthesis ${synthesisId} --confirm --accept-flagged`));
    }
    lines.push(action("Rejeitar a versão", `/reject-synthesis ${synthesisId} <motivo>`));
  } else {
    lines.push(`Esta versão já foi decidida (${synthesisStatusLabel(version.status)}) e está congelada.`);
  }

  ctx.ui.notify(lines.join("\n"), "info");
}

function approve(
  rt: LearningOsRuntime,
  ctx: ExtensionCommandContext,
  synthesisId: string,
  acceptFlagged: boolean,
): void {
  const version = rt.evidence.getSynthesis(synthesisId);
  if (version === null) {
    ctx.ui.notify(notice("Não encontrei essa síntese.", technical(`síntese: ${synthesisId}`)), "error");
    return;
  }
  if (version.status !== "draft") {
    ctx.ui.notify("a versão já foi decidida e não muda mais.", "error");
    return;
  }

  const marked = countFlagged(statusesByClaim(rt, version));
  if (marked > 0 && !acceptFlagged) {
    ctx.ui.notify(FLAGGED_REFUSAL, "error");
    return;
  }

  try {
    const decided = rt.evidence.decideSynthesis(synthesisId, "approved", { acceptFlagged });
    ctx.ui.notify(`síntese ${decided.synthesisId} aprovada e congelada (v${decided.version}).`, "info");
  } catch (error) {
    ctx.ui.notify(decisionMessage(error, synthesisId), "error");
  }
}

async function handleReject(
  rt: LearningOsRuntime,
  ctx: ExtensionCommandContext,
  tokens: readonly string[],
): Promise<void> {
  const [synthesisId, ...reasonTokens] = tokens;
  const reason = reasonTokens.join(" ").trim();
  if (synthesisId === undefined || synthesisId.startsWith("--") || reason === "") {
    ctx.ui.notify(USAGE, "error");
    return;
  }

  const version = rt.evidence.getSynthesis(synthesisId);
  if (version === null) {
    ctx.ui.notify(notice("Não encontrei essa síntese.", technical(`síntese: ${synthesisId}`)), "error");
    return;
  }
  if (version.status !== "draft") {
    ctx.ui.notify("a versão já foi decidida e não muda mais.", "error");
    return;
  }

  let decided: SynthesisVersion;
  try {
    decided = rt.evidence.decideSynthesis(synthesisId, "rejected");
  } catch (error) {
    ctx.ui.notify(decisionMessage(error, synthesisId), "error");
    return;
  }

  // The reason is the learner's note about this version, not a status: it goes
  // to the notebook with the version id, next to the frozen decision.
  try {
    appendNote(rt.paths.notesDir, {
      at: new Date(),
      text: `Síntese ${decided.synthesisId} (v${decided.version}, objetivo ${decided.targetId}) rejeitada: ${reason}`,
      targetId: decided.targetId,
      ...(rt.session ? { phase: rt.session.harness.phase } : {}),
    });
    ctx.ui.notify(`síntese ${synthesisId} rejeitada; o motivo ficou anotado.`, "info");
  } catch (error) {
    ctx.ui.notify(`síntese ${synthesisId} rejeitada; não foi possível anotar o motivo (${messageOf(error)}).`, "error");
  }
}

function statusesByClaim(rt: LearningOsRuntime, version: SynthesisVersion): Map<string, SynthesisStatementStatus> {
  return new Map(rt.evidence.statementStatuses(version).map((status) => [status.claimId, status]));
}

function countFlagged(statuses: ReadonlyMap<string, SynthesisStatementStatus>): number {
  let marked = 0;
  for (const status of statuses.values()) if (status.flagged) marked += 1;
  return marked;
}

function flaggedCount(rt: LearningOsRuntime, version: SynthesisVersion): number {
  return rt.evidence.statementStatuses(version).filter((status) => status.flagged).length;
}

/** The locators of the cited blocks, in statement order; never their text. */
function formatLocators(rt: LearningOsRuntime, statement: SynthesisVersion["statements"][number]): string {
  const locators = statement.evidence.map((reference) => {
    const block = rt.evidence.getBlock(reference.sourceId, reference.blockId);
    return block === null ? `${reference.sourceId}#${reference.blockId}` : `${reference.sourceId} ${block.locator}`;
  });
  return locators.length > 0 ? locators.join("; ") : "—";
}

function blockCount(statement: SynthesisVersion["statements"][number]): number {
  return statement.evidence.length;
}

function blockLabel(statement: SynthesisVersion["statements"][number]): string {
  return statement.evidence.length === 1 ? "bloco" : "blocos";
}

function sourceHidden(rt: LearningOsRuntime): boolean {
  return rt.session !== null && rt.session.harness.snapshot().sourceVisibility === "hidden";
}

function decisionMessage(error: unknown, synthesisId: string): string {
  if (error instanceof EvidenceError) {
    if (error.code === "unknown_synthesis") {
      return notice("Não encontrei essa síntese.", technical(`síntese: ${synthesisId}`));
    }
    if (error.code === "synthesis_decided") return "a versão já foi decidida e não muda mais.";
    if (error.code === "flagged_requires_accept") return FLAGGED_REFUSAL;
  }
  return notice("Não consegui decidir a síntese.", technical(messageOf(error)));
}

function synthesisStatusLabel(status: SynthesisVersion["status"]): string {
  if (status === "draft") return "rascunho";
  if (status === "approved") return "aprovada";
  return "rejeitada";
}

function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}
