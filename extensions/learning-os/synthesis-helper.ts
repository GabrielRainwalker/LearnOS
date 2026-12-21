/**
 * S-88 — the synthesis helper behind `/synthesize <targetId>`.
 *
 * The helper is not a tutor (invariant 10): one completion, no tools, no
 * conversation, and its output is only a draft. It reads the blocks of the
 * target's `sourceIds`, asks for a short synthesis whose statements cite real
 * blocks, drops statements that cite nothing real and stores the survivors as
 * a `draft` version (S-87). Nothing reaches the tutor before approval.
 *
 * The call is gated by `checkBudget` (S-80) and recorded in the S-78 ledger with
 * `task: "synthesize"`. The model comes from the `helper.synthesize` setting
 * (`provider/id`), written like `helper.classify`. With no setting, the helper
 * makes no call and explains `/synthesize --model <p/m>`.
 */
import { randomUUID } from "node:crypto";

import type { ExtensionContext } from "@earendil-works/pi-coding-agent";

import { formatUsd } from "../../src/core/budget.ts";
import type { Target } from "../../src/core/types.ts";
import { costOf } from "../../src/core/usage.ts";
import type { SourceMeta } from "../../src/ingestion/classify.ts";
import { buildSynthesisPrompt, parseSynthesis, type SynthesisSource } from "../../src/ingestion/synthesis-prompt.ts";
import { loadCatalogSet } from "../../src/packs/catalog.ts";
import { openDatabase } from "../../src/state/db.ts";
import { checkBudget, refusalNotice } from "./budget-gate.ts";
import { parseHelperModel } from "./classify-helper.ts";
import { completeWithLimits } from "./helper-call.ts";
import { action, notice, technical } from "./notice.ts";
import type { LearningOsRuntime } from "./runtime.ts";

/** Setting key (`provider/id`), in the learner `settings` table with S-80's limits. */
export const HELPER_SYNTHESIS_MODEL_SETTING = "helper.synthesize";

/** Blocks above this total are cut to the first ones in source order (S-88). */
export const SYNTHESIS_BLOCK_LIMIT = 120;

export type SynthesisKind =
  | "ok"
  | "no_model"
  | "no_target"
  | "no_sources"
  | "unknown_model"
  | "closed"
  | "budget"
  | "error";

/** What one `/synthesize` did. The command only prints `message`. */
export interface SynthesisOutcome {
  kind: SynthesisKind;
  message: string;
  synthesisId: string | null;
  statements: number;
  dropped: number;
  costUsd: number;
}

/** The stored setting, or null when the learner has not chosen a helper model. */
export function readSynthesisModel(learnerDb: string): string | null {
  const db = openDatabase(learnerDb, "learner");
  try {
    const row = db.prepare("SELECT value FROM settings WHERE key = ?").get(HELPER_SYNTHESIS_MODEL_SETTING);
    if (row === undefined) return null;
    const value = String(row.value).trim();
    return value === "" ? null : value;
  } finally {
    db.close();
  }
}

/** `/synthesize --model <p/m>` stores the setting before any call. */
export function writeSynthesisModel(learnerDb: string, value: string): void {
  const db = openDatabase(learnerDb, "learner");
  try {
    db.prepare(
      `INSERT INTO settings (key, value) VALUES (?, ?)
       ON CONFLICT(key) DO UPDATE SET value = excluded.value`,
    ).run(HELPER_SYNTHESIS_MODEL_SETTING, value.trim());
  } finally {
    db.close();
  }
}

/** Drafts one synthesis of `targetId` from the blocks of its sources. */
export async function synthesizeTarget(
  rt: LearningOsRuntime,
  ctx: ExtensionContext,
  targetId: string,
): Promise<SynthesisOutcome> {
  if (rt.session && rt.session.harness.snapshot().sourceVisibility === "hidden") {
    return outcome(
      "closed",
      notice(
        "A fonte está fechada; abra a fonte para ler os blocos da síntese.",
        action("Rascunhar a síntese", `/synthesize ${targetId}`),
      ),
    );
  }

  const target = resolveTarget(rt, targetId);
  if (target === null) {
    return outcome(
      "no_target",
      notice("Não encontrei esse conteúdo nos seus materiais.", technical(`id: ${targetId}`)),
    );
  }
  if (target instanceof Error) return outcome("error", `não foi possível ler o catálogo (${messageOf(target)}).`);

  const gathered = gatherSources(rt, target);
  if (gathered.length === 0) return outcome("no_sources", "o alvo não tem fontes importadas.");
  const setting = readSynthesisModel(rt.paths.learnerDb);
  if (setting === null) return outcome("no_model", noModelMessage());
  const configured = parseHelperModel(setting);
  if (!configured) return outcome("no_model", noModelMessage());

  const model = ctx.modelRegistry.find(configured.provider, configured.modelId);
  if (!model) {
    return outcome(
      "unknown_model",
      notice(
        "O modelo configurado para a síntese não está disponível.",
        action("Definir outro modelo", "/synthesize --model <provedor/modelo>"),
        technical(`modelo: ${setting}`),
      ),
    );
  }

  // A source full of blocks must never grow the prompt without a bound. The
  // notice says the prompt was cut, so the learner can judge the draft.
  const limited = limitBlocks(gathered, SYNTHESIS_BLOCK_LIMIT);
  const known = knownPairs(gathered);

  const decision = checkBudget(rt, "synthesize");
  if (!decision.allowed) {
    return outcome("budget", notice(refusalNotice(decision), "Nada foi sintetizado."));
  }

  const prompt = buildSynthesisPrompt(target, limited.sources);
  let text: string;
  let costUsd = 0;
  try {
    const message = await completeWithLimits(
      ctx,
      model,
      {
        messages: [{ role: "user", content: prompt, timestamp: Date.now() }],
      },
      { label: "sintetizando", step: { n: 1, of: 1 } },
    );
    text = assistantText(message.content);
    const callCost = costOf(message.usage, model.cost);
    costUsd += callCost ?? 0;
    rt.store.recordModelUsage({
      at: new Date().toISOString(),
      sessionId: rt.session?.harness.snapshot().sessionId ?? null,
      task: "synthesize",
      provider: model.provider,
      model: model.id,
      inputTokens: message.usage.input,
      outputTokens: message.usage.output,
      cacheReadTokens: message.usage.cacheRead,
      cacheWriteTokens: message.usage.cacheWrite,
      costUsd: callCost,
    });
  } catch (error) {
    return {
      kind: "error",
      message: `a síntese parou (${messageOf(error)}).`,
      synthesisId: null,
      statements: 0,
      dropped: 0,
      costUsd,
    };
  }

  const parsed = parseSynthesis(text, known);
  const helperModel = `${configured.provider}/${configured.modelId}`;
  const truncated = truncatedNote(limited.total, SYNTHESIS_BLOCK_LIMIT);

  if (parsed.statements.length === 0) {
    return {
      kind: "error",
      message:
        `nenhuma afirmação válida: ${parsed.dropped.length} descartadas, ` +
        `custo US$ ${formatUsd(costUsd)}${truncated}. Nada foi armazenado.`,
      synthesisId: null,
      statements: 0,
      dropped: parsed.dropped.length,
      costUsd,
    };
  }

  try {
    // Every run writes new claims: an earlier version never reuses a claim id
    // (S-87 refuses that), so a second `/synthesize` opens version 2.
    const statements = parsed.statements.map((statement) => ({
      ...statement,
      claimId: `synth-${randomUUID()}`,
    }));
    const draft = rt.evidence.addSynthesisDraft({
      targetId: target.targetId,
      statements,
      helperModel,
    });
    return {
      kind: "ok",
      message: notice(
        `Rascunho v${draft.version}: ${parsed.statements.length} afirmações, ` +
          `${parsed.dropped.length} descartadas, custo US$ ${formatUsd(costUsd)}${truncated}.`,
        action("Revisar o rascunho", `/approve-synthesis ${draft.synthesisId}`),
      ),
      synthesisId: draft.synthesisId,
      statements: parsed.statements.length,
      dropped: parsed.dropped.length,
      costUsd,
    };
  } catch (error) {
    return {
      kind: "error",
      message:
        `não foi possível armazenar o rascunho (${messageOf(error)}) — ` +
        `${parsed.dropped.length} descartadas, custo US$ ${formatUsd(costUsd)}${truncated}.`,
      synthesisId: null,
      statements: 0,
      dropped: parsed.dropped.length,
      costUsd,
    };
  }
}

/** The bound exercise wins when it has the requested target; otherwise the catalog. */
function resolveTarget(rt: LearningOsRuntime, targetId: string): Target | Error | null {
  if (rt.session?.target.targetId === targetId) return rt.session.target;
  try {
    return loadCatalogSet(rt.paths.catalogDir).targets.find((target) => target.targetId === targetId) ?? null;
  } catch (error) {
    return error instanceof Error ? error : new Error(String(error));
  }
}

interface GatheredSources {
  sources: SynthesisSource[];
  total: number;
}

/** Sources in the target's order, skipping ids the evidence store does not know. */
function gatherSources(rt: LearningOsRuntime, target: Target): SynthesisSource[] {
  const sources: SynthesisSource[] = [];
  for (const sourceId of target.sourceIds ?? []) {
    const source = rt.evidence.getSource(sourceId);
    if (!source) continue;
    const blocks = rt.evidence.listBlocks(sourceId);
    if (blocks.length === 0) continue;
    const meta: SourceMeta = {
      sourceId: source.sourceId,
      ...(source.title === undefined ? {} : { title: source.title }),
      ...(source.edition === undefined ? {} : { edition: source.edition }),
      ...(source.pages === undefined ? {} : { pages: source.pages }),
    };
    sources.push({ meta, blocks });
  }
  return sources;
}

/** Cuts the prompt to the first `limit` blocks in source order. */
function limitBlocks(sources: readonly SynthesisSource[], limit: number): GatheredSources {
  const kept: SynthesisSource[] = [];
  let total = 0;
  let remaining = limit;
  for (const source of sources) {
    total += source.blocks.length;
    if (remaining <= 0) continue;
    const blocks = source.blocks.slice(0, remaining);
    remaining -= blocks.length;
    if (blocks.length > 0) kept.push({ meta: source.meta, blocks });
  }
  return { sources: kept, total };
}

/**
 * Every pair the target's sources actually have, including blocks beyond the
 * prompt cut: a citation is accepted when the block exists, not when it fit.
 */
function knownPairs(sources: readonly SynthesisSource[]): ReadonlySet<string> {
  const known = new Set<string>();
  for (const source of sources) {
    for (const block of source.blocks) known.add(`${block.sourceId}#${block.blockId}`);
  }
  return known;
}

function truncatedNote(total: number, limit: number): string {
  if (total <= limit) return "";
  return ` (blocos limitados aos primeiros ${limit} de ${total})`;
}

function outcome(kind: SynthesisKind, message: string): SynthesisOutcome {
  return { kind, message, synthesisId: null, statements: 0, dropped: 0, costUsd: 0 };
}

function noModelMessage(): string {
  return notice(
    "Nenhum modelo de síntese configurado; nenhuma chamada foi feita.",
    action("Definir um modelo", "/synthesize --model <provedor/modelo>"),
    technical("configuração: helper.synthesize"),
  );
}

function assistantText(content: readonly { type: string; text?: string }[]): string {
  return content
    .filter((block) => block.type === "text")
    .map((block) => block.text ?? "")
    .join("");
}

function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}
