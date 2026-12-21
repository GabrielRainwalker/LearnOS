/**
 * S-84 — the extraction helper behind `/library classify`.
 *
 * The helper is not a tutor (invariant 10): one completion, no tools, no
 * conversation, and its output is only a set of proposals. Each call is gated
 * by `checkBudget` first and recorded in the S-78 ledger with `task:
 * "classify"`. Large sources are split into chunks of at most 40 blocks; when
 * the budget runs out the run stops cleanly and keeps what it has.
 *
 * The model comes from the `helper.classify` setting (`provider/id`), stored in
 * the learner `settings` table next to the S-80 limits. With no setting the
 * command explains how to set one and makes no call.
 */
import type { ExtensionContext } from "@earendil-works/pi-coding-agent";

import { formatUsd } from "../../src/core/budget.ts";
import { costOf } from "../../src/core/usage.ts";
import {
  buildClassifyPrompt,
  type PackSummary,
  parseProposals,
  type SourceMeta,
  type TargetProposal,
  type ValidationContext,
} from "../../src/ingestion/classify.ts";
import { loadCatalog, loadCatalogSet } from "../../src/packs/catalog.ts";
import { registeredPacks } from "../../src/packs/registry.ts";
import { openDatabase } from "../../src/state/db.ts";
import type { EvidenceBlock } from "../../src/state/evidence-store.ts";
import { checkBudget, refusalNotice } from "./budget-gate.ts";
import { completeWithLimits } from "./helper-call.ts";
import { action, notice, technical } from "./notice.ts";
import type { LearningOsRuntime } from "./runtime.ts";

/** Setting key (`provider/id`), in the learner `settings` table with S-80's limits. */
export const HELPER_MODEL_SETTING = "helper.classify";

/** The helper reads at most this many blocks per model call (S-84). */
export const CLASSIFY_CHUNK_SIZE = 40;

export type ClassifyKind = "ok" | "no_model" | "no_source" | "closed" | "unknown_model" | "budget" | "error";

/** What one `/library classify` did. The command only prints `message`. */
export interface ClassifyOutcome {
  kind: ClassifyKind;
  message: string;
  pending: number;
  dropped: number;
  costUsd: number;
  /** Chunks not classified because the run stopped (budget, error). */
  chunksRemaining: number;
}

export interface HelperModel {
  provider: string;
  modelId: string;
}

/** `provider/id` split at the first `/`; null when either side is empty. */
export function parseHelperModel(value: string): HelperModel | null {
  const text = value.trim();
  const separator = text.indexOf("/");
  if (separator <= 0 || separator === text.length - 1) return null;
  const provider = text.slice(0, separator).trim();
  const modelId = text.slice(separator + 1).trim();
  if (provider === "" || modelId === "") return null;
  return { provider, modelId };
}

/** The stored setting, or null when the learner has not chosen a helper model. */
export function readHelperModel(learnerDb: string): string | null {
  const db = openDatabase(learnerDb, "learner");
  try {
    const row = db.prepare("SELECT value FROM settings WHERE key = ?").get(HELPER_MODEL_SETTING);
    if (row === undefined) return null;
    const value = String(row.value).trim();
    return value === "" ? null : value;
  } finally {
    db.close();
  }
}

/** `/library classify --model <p/m>` stores the setting before any call. */
export function writeHelperModel(learnerDb: string, value: string): void {
  const db = openDatabase(learnerDb, "learner");
  try {
    db.prepare(
      `INSERT INTO settings (key, value) VALUES (?, ?)
       ON CONFLICT(key) DO UPDATE SET value = excluded.value`,
    ).run(HELPER_MODEL_SETTING, value.trim());
  } finally {
    db.close();
  }
}

/** Runs the helper over `sourceId`, one chunk at a time. */
export async function classifySource(
  rt: LearningOsRuntime,
  ctx: ExtensionContext,
  sourceId: string,
): Promise<ClassifyOutcome> {
  if (rt.session && rt.session.harness.snapshot().sourceVisibility === "hidden") {
    return outcome(
      "closed",
      notice(
        "A fonte está fechada; abra a fonte para classificar os blocos.",
        action("Classificar a fonte", `/library classify ${sourceId}`),
      ),
    );
  }

  const source = rt.evidence.getSource(sourceId);
  if (!source) return outcome("no_source", `fonte '${sourceId}' não encontrada no acervo.`);
  const blocks = rt.evidence.listBlocks(sourceId);
  if (blocks.length === 0) return outcome("no_source", `fonte '${sourceId}' não tem blocos para classificar.`);

  const setting = readHelperModel(rt.paths.learnerDb);
  if (setting === null) return outcome("no_model", noModelMessage());
  const configured = parseHelperModel(setting);
  if (!configured) return outcome("no_model", noModelMessage());

  const model = ctx.modelRegistry.find(configured.provider, configured.modelId);
  if (!model) {
    return outcome(
      "unknown_model",
      notice(
        "O modelo configurado para a classificação não está disponível.",
        action("Definir outro modelo", "/library classify --model <provedor/modelo>"),
        technical(`modelo: ${setting}`),
      ),
    );
  }

  let packs: PackSummary[];
  let knownTargetIds: string[];
  try {
    packs = packSummaries();
    knownTargetIds = loadCatalogSet(rt.paths.catalogDir).targets.map((target) => target.targetId);
  } catch (error) {
    return outcome("error", `não foi possível ler o catálogo (${messageOf(error)}).`);
  }

  const meta: SourceMeta = {
    sourceId: source.sourceId,
    ...(source.title === undefined ? {} : { title: source.title }),
    ...(source.edition === undefined ? {} : { edition: source.edition }),
    ...(source.pages === undefined ? {} : { pages: source.pages }),
  };

  const chunks = chunkBlocks(blocks, CLASSIFY_CHUNK_SIZE);
  let dropped = 0;
  let costUsd = 0;
  let classified = 0;
  const helperModel = `${configured.provider}/${configured.modelId}`;

  for (let index = 0; index < chunks.length; index++) {
    const decision = checkBudget(rt, "classify");
    if (!decision.allowed) {
      const pending = pendingFor(rt, sourceId);
      return {
        kind: "budget",
        message: notice(
          refusalNotice(decision),
          `${report(pending, dropped, costUsd)} ${remainingNote(chunks.length - index)}`,
        ),
        pending,
        dropped,
        costUsd,
        chunksRemaining: chunks.length - index,
      };
    }

    const chunk = chunks[index] ?? [];
    const prompt = buildClassifyPrompt(meta, chunk, packs);
    let text: string;
    try {
      const message = await completeWithLimits(
        ctx,
        model,
        {
          messages: [{ role: "user", content: prompt, timestamp: Date.now() }],
        },
        { label: "classificando trechos", step: { n: index + 1, of: chunks.length } },
      );
      text = assistantText(message.content);
      const callCost = costOf(message.usage, model.cost);
      costUsd += callCost ?? 0;
      rt.store.recordModelUsage({
        at: new Date().toISOString(),
        sessionId: rt.session?.harness.snapshot().sessionId ?? null,
        task: "classify",
        provider: model.provider,
        model: model.id,
        inputTokens: message.usage.input,
        outputTokens: message.usage.output,
        cacheReadTokens: message.usage.cacheRead,
        cacheWriteTokens: message.usage.cacheWrite,
        costUsd: callCost,
      });
    } catch (error) {
      const pending = pendingFor(rt, sourceId);
      return {
        kind: "error",
        message: `a classificação parou (${messageOf(error)}) — ${report(pending, dropped, costUsd)} ${remainingNote(chunks.length - index)}`,
        pending,
        dropped,
        costUsd,
        chunksRemaining: chunks.length - index,
      };
    }

    const validation: ValidationContext = {
      sourceId,
      packs,
      blocks: chunk,
      knownTargetIds: [...knownTargetIds, ...storedTargetIds(rt, sourceId)],
    };
    const parsed = parseProposals(text, validation);
    dropped += parsed.dropped.length;
    for (const proposal of parsed.proposals) {
      storeProposal(rt, proposal, helperModel);
      knownTargetIds.push(proposal.target.targetId);
    }
    classified += 1;
  }

  const pending = pendingFor(rt, sourceId);
  const remaining = chunks.length - classified;
  return {
    kind: "ok",
    message:
      remaining > 0
        ? `${report(pending, dropped, costUsd)} ${remainingNote(remaining)}`
        : report(pending, dropped, costUsd),
    pending,
    dropped,
    costUsd,
    chunksRemaining: remaining,
  };
}

function storeProposal(rt: LearningOsRuntime, proposal: TargetProposal, helperModel: string): void {
  rt.evidence.addProposal({
    proposalId: proposal.proposalId,
    sourceId: proposal.sourceId,
    fromBlocks: proposal.fromBlocks,
    target: proposal.target,
    uncertainty: proposal.uncertainty,
    rationale: proposal.rationale,
    helperModel,
  });
}

/** Pending proposals already stored for this source count toward the report. */
function pendingFor(rt: LearningOsRuntime, sourceId: string): number {
  return rt.evidence.listProposals({ sourceId, status: "pending" }).length;
}

/** Target ids already proposed (and not rejected) are valid `deps` later in the same run. */
function storedTargetIds(rt: LearningOsRuntime, sourceId: string): string[] {
  return rt.evidence
    .listProposals({ sourceId })
    .filter((proposal) => proposal.status !== "rejected")
    .map((proposal) => proposal.target.targetId);
}

function report(pending: number, dropped: number, costUsd: number): string {
  return `${pending} propostas pendentes, ${dropped} descartadas, custo US$ ${formatUsd(costUsd)}`;
}

function remainingNote(remaining: number): string {
  return `${remaining} ${remaining === 1 ? "lote não classificado" : "lotes não classificados"}.`;
}

function noModelMessage(): string {
  return notice(
    "Nenhum modelo de classificação configurado; nenhuma chamada foi feita.",
    action("Definir um modelo", "/library classify --model <provedor/modelo>"),
    technical("configuração: helper.classify"),
  );
}

function chunkBlocks(blocks: readonly EvidenceBlock[], size: number): EvidenceBlock[][] {
  const chunks: EvidenceBlock[][] = [];
  for (let index = 0; index < blocks.length; index += size) chunks.push(blocks.slice(index, index + size));
  return chunks;
}

function packSummaries(): PackSummary[] {
  return registeredPacks().map((pack) => ({
    packId: pack.id,
    version: pack.version,
    label: pack.label,
    targetIds: loadCatalog(pack.id).targets.map((target) => target.targetId),
    slots: {
      descartar: pack.defaultSlots("descartar"),
      consultar: pack.defaultSlots("consultar"),
      fluente: pack.defaultSlots("fluente"),
    },
  }));
}

function assistantText(content: readonly { type: string; text?: string }[]): string {
  return content
    .filter((block) => block.type === "text")
    .map((block) => block.text ?? "")
    .join("");
}

function outcome(kind: ClassifyKind, message: string): ClassifyOutcome {
  return { kind, message, pending: 0, dropped: 0, costUsd: 0, chunksRemaining: 0 };
}

function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}
