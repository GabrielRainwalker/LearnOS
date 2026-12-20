/**
 * S-85 — `/library review <sourceId>`: the learner decides each pending
 * proposal of one source, one at a time.
 *
 * Approval merges the target into `<catalogDir>/<sourceId>.<packId>.json` and
 * validates the whole catalog set with `loadCatalogSet` before the real file is
 * replaced; a failed validation writes nothing and the proposal stays pending.
 * Rejection keeps the reason appended to the proposal's rationale. Editing
 * changes the pending payload and shows it again.
 *
 * The listing shows the proposal's statement, pack, skills, deps, source blocks
 * by locator, uncertainty and rationale. It never shows block text: the learner
 * reads that in the PDF. The command is allowed in any phase because it never
 * reads the blocks.
 */
import {
  copyFileSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import type { ExtensionContext } from "@earendil-works/pi-coding-agent";

import type { Target } from "../../../../src/core/types.ts";
import { mergeIntoOverlay } from "../../../../src/ingestion/catalog-overlay.ts";
import { loadCatalogSet } from "../../../../src/packs/catalog.ts";
import type { ProposalRecord } from "../../../../src/state/evidence-store.ts";
import { notice, technical, usage } from "../../notice.ts";
import type { LearningOsRuntime } from "../../runtime.ts";

export const REVIEW_USAGE = usage(
  "/library review <fonte> | /library review <fonte> approve | " +
    "/library review <fonte> reject [motivo] | " +
    "/library review <fonte> edit <statement|skills|deps|discipline> <valor>",
);

const EDITABLE_FIELDS = ["statement", "skills", "deps", "discipline"] as const;
type EditableField = (typeof EDITABLE_FIELDS)[number];

/** Handles the tokens after `/library review`: `<sourceId> [acção …]`. */
export function handleReview(rt: LearningOsRuntime, ctx: ExtensionContext, tokens: readonly string[]): void {
  const [sourceId, action, ...rest] = tokens;
  if (sourceId === undefined) {
    ctx.ui.notify(REVIEW_USAGE, "error");
    return;
  }

  if (rt.evidence.getSource(sourceId) === null) {
    ctx.ui.notify(notice("Não encontrei essa fonte no acervo.", technical(`fonte: ${sourceId}`)), "error");
    return;
  }

  if (action === undefined) {
    showNext(rt, ctx, sourceId);
    return;
  }

  const proposal = firstPending(rt, sourceId);
  if (proposal === null) {
    ctx.ui.notify("nenhuma proposta pendente", "info");
    return;
  }

  if (action === "approve") {
    approve(rt, ctx, proposal);
    return;
  }
  if (action === "reject") {
    reject(rt, ctx, proposal, rest);
    return;
  }
  if (action === "edit") {
    edit(rt, ctx, proposal, rest);
    return;
  }

  ctx.ui.notify(REVIEW_USAGE, "error");
}

function firstPending(rt: LearningOsRuntime, sourceId: string): ProposalRecord | null {
  return rt.evidence.listProposals({ sourceId, status: "pending" })[0] ?? null;
}

/** Shows the first pending proposal, or says there is none. */
function showNext(rt: LearningOsRuntime, ctx: ExtensionContext, sourceId: string): void {
  const proposal = firstPending(rt, sourceId);
  if (proposal === null) {
    ctx.ui.notify("nenhuma proposta pendente", "info");
    return;
  }
  showProposal(rt, ctx, proposal);
}

function showProposal(rt: LearningOsRuntime, ctx: ExtensionContext, proposal: ProposalRecord): void {
  const target = proposal.target;
  const blocks = proposal.fromBlocks
    .map((blockId) => {
      const block = rt.evidence.getBlock(proposal.sourceId, blockId);
      return block === null ? blockId : `${block.blockId} (${block.locator})`;
    })
    .join(", ");

  const lines = [
    `Proposta pendente: ${target.targetId}`,
    `Enunciado: ${target.statement}`,
    `Pacote: ${target.domainId}@${target.domainVersion}`,
    `Habilidades: ${target.skills?.join(", ") || "—"}`,
    `Dependências: ${target.deps?.join(", ") || "—"}`,
    `Blocos: ${blocks || "—"}`,
    `Incerteza: ${proposal.uncertainty}`,
    `Justificativa: ${proposal.rationale}`,
  ];
  ctx.ui.notify(lines.join("\n"), "info");
}

/**
 * Writes the approved target into the profile overlay and validates the whole
 * set first. The current file is only replaced after `loadCatalogSet` accepts
 * the candidate set; on failure the proposal stays `pending`.
 */
function approve(rt: LearningOsRuntime, ctx: ExtensionContext, proposal: ProposalRecord): void {
  const target = proposal.target;
  const fileName = `${proposal.sourceId}.${target.domainId}.json`;
  const filePath = join(rt.paths.catalogDir, fileName);

  let candidate: string;
  try {
    const existing = existsSync(filePath) ? readFileSync(filePath, "utf8") : null;
    candidate = mergeIntoOverlay(existing, target.domainId, [target]);
  } catch (error) {
    ctx.ui.notify(notice("Não consegui aprovar a proposta.", technical(messageOf(error))), "error");
    return;
  }

  const problem = validationProblem(rt.paths.catalogDir, fileName, candidate);
  if (problem !== null) {
    ctx.ui.notify(
      notice(
        "Não consegui aprovar: o catálogo ficou inválido. Nada foi escrito; a proposta continua pendente.",
        technical(problem),
      ),
      "error",
    );
    return;
  }

  try {
    mkdirSync(rt.paths.catalogDir, { recursive: true });
    writeFileSync(filePath, candidate, "utf8");
  } catch (error) {
    ctx.ui.notify(
      notice("Não consegui escrever o arquivo do catálogo.", technical(`${filePath}: ${messageOf(error)}`)),
      "error",
    );
    return;
  }

  rt.evidence.setProposalStatus(proposal.proposalId, "approved");
  ctx.ui.notify(notice("Proposta aprovada.", technical(`objetivo: ${target.targetId} · arquivo: ${fileName}`)), "info");
  showNext(rt, ctx, proposal.sourceId);
}

/**
 * Validates the candidate overlay against every other overlay file in a
 * throwaway directory, so `loadCatalogSet` sees the exact set the real write
 * would produce without touching the profile.
 */
function validationProblem(catalogDir: string, fileName: string, candidate: string): string | null {
  const dir = mkdtempSync(join(tmpdir(), "learning-os-overlay-"));
  try {
    for (const name of overlayFiles(catalogDir)) {
      if (name === fileName) continue;
      copyFileSync(join(catalogDir, name), join(dir, name));
    }
    writeFileSync(join(dir, fileName), candidate, "utf8");
    loadCatalogSet(dir);
    return null;
  } catch (error) {
    return messageOf(error);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

function overlayFiles(catalogDir: string): string[] {
  if (!existsSync(catalogDir)) return [];
  return readdirSync(catalogDir).filter((name) => name.endsWith(".json"));
}

/** Rejecting keeps the decision time and appends the reason; it never replaces it. */
function reject(
  rt: LearningOsRuntime,
  ctx: ExtensionContext,
  proposal: ProposalRecord,
  reasonTokens: readonly string[],
): void {
  const reason = reasonTokens.join(" ").trim();
  if (reason !== "") {
    rt.evidence.addProposal({
      proposalId: proposal.proposalId,
      sourceId: proposal.sourceId,
      fromBlocks: proposal.fromBlocks,
      target: proposal.target,
      uncertainty: proposal.uncertainty,
      rationale: `${proposal.rationale}\nMotivo da rejeição: ${reason}`,
      helperModel: proposal.helperModel,
    });
  }

  rt.evidence.setProposalStatus(proposal.proposalId, "rejected");
  ctx.ui.notify(notice("Proposta rejeitada.", technical(`objetivo: ${proposal.target.targetId}`)), "info");
  showNext(rt, ctx, proposal.sourceId);
}

/** Changes the pending payload, then shows the proposal again. */
function edit(rt: LearningOsRuntime, ctx: ExtensionContext, proposal: ProposalRecord, tokens: readonly string[]): void {
  const [field, ...valueTokens] = tokens;
  if (!isEditableField(field)) {
    ctx.ui.notify(REVIEW_USAGE, "error");
    return;
  }

  const value = valueTokens.join(" ").trim();
  if (value === "") {
    ctx.ui.notify(REVIEW_USAGE, "error");
    return;
  }

  const edited = editTarget(proposal.target, field, value);
  const updated = rt.evidence.addProposal({
    proposalId: proposal.proposalId,
    sourceId: proposal.sourceId,
    fromBlocks: proposal.fromBlocks,
    target: edited,
    uncertainty: proposal.uncertainty,
    rationale: proposal.rationale,
    helperModel: proposal.helperModel,
  });
  showProposal(rt, ctx, updated);
}

function isEditableField(value: string | undefined): value is EditableField {
  return typeof value === "string" && (EDITABLE_FIELDS as readonly string[]).includes(value);
}

function editTarget(target: Target, field: EditableField, value: string): Target {
  switch (field) {
    case "statement":
      return { ...target, statement: value };
    case "discipline":
      return { ...target, discipline: value };
    case "skills":
      return { ...target, skills: commaList(value) };
    case "deps":
      return { ...target, deps: commaList(value) };
  }
}

function commaList(value: string): string[] {
  return value
    .split(",")
    .map((item) => item.trim())
    .filter((item) => item !== "");
}

function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}
