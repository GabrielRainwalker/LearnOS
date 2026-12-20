/**
 * S-160 — `/deepen`: a comparative synthesis for a subject the learner already
 * masters (ADR-017 §6).
 *
 * `/deepen <target> [--sources a,b] [--model p/m]` drafts one synthesis over the
 * target's own sources plus the named comparison sources. Every claim must quote
 * a real block verbatim; claims that do not are dropped and listed
 * (`synthesis-compare.ts`, invariant 8). The survivors become an immutable
 * draft version through the S-87 store, reviewed and approved with
 * `/approve-synthesis` (S-89). A synthesis never fills a slot.
 *
 * `/deepen status [<target>]` shows the versions with every claim's locators
 * (ids and counts only while the source is closed). `/deepen practice [<target>]`
 * generates reading items (S-138/S-139) restricted to the blocks of the added
 * sources that the approved synthesis cites, for a closed-source attempt.
 */
import { randomUUID } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";

import type { ExtensionCommandContext } from "@earendil-works/pi-coding-agent";

import { formatUsd } from "../../../../src/core/budget.ts";
import { deepenUnlocked } from "../../../../src/core/deepen.ts";
import type { SlotKind, Target } from "../../../../src/core/types.ts";
import { costOf } from "../../../../src/core/usage.ts";
import { mergeIntoOverlay } from "../../../../src/ingestion/catalog-overlay.ts";
import type { SourceMeta } from "../../../../src/ingestion/classify.ts";
import {
  buildReadingItemsPrompt,
  chapterTargets,
  DEFAULT_READING_OPTIONS,
  type GeneratedItem,
  givesAway,
  normalizeReadingQuote,
  parseGeneratedItems,
  readingItemId,
} from "../../../../src/ingestion/reading-items.ts";
import { loadCatalogSet } from "../../../../src/packs/catalog.ts";
import { READING_ID } from "../../../../src/packs/reading/index.ts";
import type {
  EvidenceBlock,
  ReadingItemCategory,
  ReadingItemInput,
  SynthesisVersion,
} from "../../../../src/state/evidence-store.ts";
import { checkBudget, refusalNotice } from "../../budget-gate.ts";
import { parseHelperModel } from "../../classify-helper.ts";
import { completeWithLimits, HELPER_CUT_MESSAGE, messageOutcome } from "../../helper-call.ts";
import { action, notice, technical, usage } from "../../notice.ts";
import { blockPage } from "../../reading-generate.ts";
import type { LearningOsRuntime } from "../../runtime.ts";
import {
  buildComparePrompt,
  type CompareSource,
  type CompareStatement,
  parseCompareSynthesis,
} from "../../synthesis-compare.ts";
import { readSynthesisModel, writeSynthesisModel } from "../../synthesis-helper.ts";
import { tokenize } from "./library.ts";

export const DEEPEN_COMMAND = "deepen";

const USAGE = usage(
  "/deepen <alvo> [--sources a,b] [--model <provedor/modelo>] | /deepen status [<alvo>] | " +
    "/deepen practice [<alvo>] — a síntese comparada só abre para assuntos fluentes.",
);

const SLOT_LABELS: Record<SlotKind, string> = {
  closed_production: "responder sem o livro",
  distinction: "distinguir exemplos",
  new_item_execution: "aplicar em um caso novo",
  unlabelled_selection: "escolher o método",
  later_retrieval: "lembrar em outro dia",
};

type DeepenMode = "synthesize" | "status" | "practice";

interface DeepenArgs {
  mode: DeepenMode;
  targetId?: string;
  sources: string[];
  model?: string;
  invalid?: string;
}

export function register(rt: LearningOsRuntime): void {
  rt.pi.registerCommand("deepen", {
    description:
      "Compara o livro estudado com outras fontes: rascunha uma síntese com locais de cada fonte, " +
      "abre para aprovação e gera prática só sobre o que as fontes novas acrescentam.",
    handler: async (args, ctx) => {
      await handle(rt, ctx, tokenize(args ?? ""));
    },
  });
}

async function handle(rt: LearningOsRuntime, ctx: ExtensionCommandContext, tokens: readonly string[]): Promise<void> {
  const parsed = parseDeepenArgs(tokens);
  if (parsed.invalid !== undefined) {
    ctx.ui.notify(notice(`Opção inválida: ${parsed.invalid}.`, USAGE), "error");
    return;
  }

  if (parsed.mode === "status") {
    showStatus(rt, ctx, parsed.targetId);
    return;
  }

  if (parsed.mode === "synthesize" && parsed.targetId === undefined && parsed.model !== undefined) {
    if (parseHelperModel(parsed.model) === null) {
      ctx.ui.notify(notice("Não entendi esse modelo.", technical(`modelo: ${parsed.model}`), USAGE), "error");
      return;
    }
    writeSynthesisModel(rt.paths.learnerDb, parsed.model);
    ctx.ui.notify(
      notice(
        "Modelo da síntese definido.",
        action("Aprofundar este objetivo", "/deepen <alvo>"),
        technical(`modelo: ${parsed.model}`),
      ),
      "info",
    );
    return;
  }

  const target = resolveTarget(rt, parsed.targetId);
  if (target === null) {
    ctx.ui.notify(
      parsed.targetId === undefined
        ? USAGE
        : notice("Não encontrei esse objetivo nos seus materiais.", technical(`objetivo pedido: ${parsed.targetId}`)),
      "error",
    );
    return;
  }

  if (parsed.model !== undefined) {
    if (parseHelperModel(parsed.model) === null) {
      ctx.ui.notify(notice("Não entendi esse modelo.", technical(`modelo: ${parsed.model}`), USAGE), "error");
      return;
    }
    writeSynthesisModel(rt.paths.learnerDb, parsed.model);
  }

  if (parsed.mode === "practice") {
    await runPractice(rt, ctx, target);
    return;
  }

  await runSynthesis(rt, ctx, target, parsed.sources);
}

/** `/deepen <target> [--sources a,b] [--model p/m] | status | practice`. */
export function parseDeepenArgs(tokens: readonly string[]): DeepenArgs {
  let mode: DeepenMode = "synthesize";
  let targetId: string | undefined;
  const sources: string[] = [];
  let model: string | undefined;

  const values = [...tokens];
  const first = values[0];
  if (first === "status" || first === "practice") {
    mode = first;
    values.shift();
  }

  for (let index = 0; index < values.length; index += 1) {
    const token = values[index];
    if (token === undefined) continue;

    if (token === "--sources" || token === "--model") {
      const value = values[index + 1];
      if (value === undefined || value.startsWith("--")) return { mode, sources, invalid: token };
      index += 1;
      if (token === "--model") {
        model = value;
      } else {
        for (const sourceId of value
          .split(",")
          .map((entry) => entry.trim())
          .filter(Boolean)) {
          if (!sources.includes(sourceId)) sources.push(sourceId);
        }
      }
      continue;
    }
    if (token.startsWith("--")) return { mode, sources, invalid: token };
    if (targetId !== undefined) return { mode, sources, invalid: token };
    targetId = token;
  }

  return {
    mode,
    sources,
    ...(targetId === undefined ? {} : { targetId }),
    ...(model === undefined ? {} : { model }),
  };
}

function resolveTarget(rt: LearningOsRuntime, targetId: string | undefined): Target | null {
  const requested = targetId ?? rt.session?.target.targetId;
  if (requested === undefined) return null;
  if (rt.session?.target.targetId === requested) return rt.session.target;
  try {
    return loadCatalogSet(rt.paths.catalogDir).targets.find((target) => target.targetId === requested) ?? null;
  } catch {
    return null;
  }
}

function filledSlots(rt: LearningOsRuntime, targetId: string): readonly SlotKind[] {
  return rt.store.filledSlotsByTarget().get(targetId) ?? [];
}

/** The refusal text names the retention or the missing steps, never a score. */
function lockReason(target: Target, filled: readonly SlotKind[]): string {
  if (target.retention !== "fluente") {
    return "assunto bloqueado: o Aprofundar só libera assuntos já fluentes.";
  }
  const missing = target.requiredSlots.filter((slot) => slot !== "later_retrieval" && !filled.includes(slot));
  if (missing.length > 0) {
    return `assunto bloqueado: faltam etapas para o assunto ficar fluente (${missing
      .map((slot) => SLOT_LABELS[slot])
      .join(", ")}).`;
  }
  return "assunto bloqueado: o assunto ainda não está fluente.";
}

async function runSynthesis(
  rt: LearningOsRuntime,
  ctx: ExtensionCommandContext,
  target: Target,
  requestedSources: readonly string[],
): Promise<void> {
  if (!deepenUnlocked(target, filledSlots(rt, target.targetId))) {
    ctx.ui.notify(lockReason(target, filledSlots(rt, target.targetId)), "error");
    return;
  }
  if (rt.session && rt.session.harness.snapshot().sourceVisibility === "hidden") {
    ctx.ui.notify(
      "fonte fechada — a síntese comparada lê blocos; reabra a fonte antes de continuar. Nada foi sintetizado.",
      "error",
    );
    return;
  }

  const gathered = gatherSources(rt, target, requestedSources);
  if (gathered.invalid !== undefined) {
    ctx.ui.notify(gathered.invalid, "error");
    return;
  }
  if (gathered.sources.length < 2) {
    ctx.ui.notify(
      notice(
        `Faltam fontes para comparar: este objetivo tem ${gathered.sources.length} fonte(s) com blocos.`,
        "Adicione outras com --sources a,b ou procure livros e artigos.",
        action("Procurar fontes", "/sources find"),
      ),
      "error",
    );
    return;
  }

  const setting = readSynthesisModel(rt.paths.learnerDb);
  if (setting === null) {
    ctx.ui.notify(noModelMessage(), "error");
    return;
  }
  const configured = parseHelperModel(setting);
  if (!configured) {
    ctx.ui.notify(noModelMessage(), "error");
    return;
  }
  const model = ctx.modelRegistry.find(configured.provider, configured.modelId);
  if (!model) {
    ctx.ui.notify(
      notice(
        "O modelo configurado não está disponível.",
        action("Definir outro modelo", "/deepen --model <provedor/modelo>"),
        technical(`modelo: ${setting}`),
      ),
      "error",
    );
    return;
  }

  const decision = checkBudget(rt, "synthesize");
  if (!decision.allowed) {
    ctx.ui.notify(`${refusalNotice(decision)} — nada foi sintetizado.`, "error");
    return;
  }

  const baseSourceId = baseSourceOf(target, gathered.sources);
  const prompt = buildComparePrompt(target, gathered.sources, { baseSourceId });

  let text: string;
  let costUsd = 0;
  try {
    const message = await completeWithLimits(
      ctx,
      model,
      {
        messages: [{ role: "user", content: prompt, timestamp: Date.now() }],
      },
      { label: "comparando fontes", step: { n: 1, of: 1 } },
    );
    const callCost = costOf(message.usage, model.cost);
    costUsd = callCost ?? 0;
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
    const outcome = messageOutcome(message);
    if (outcome.kind === "refused") {
      ctx.ui.notify(outcome.reason, "error");
      return;
    }
    if (outcome.kind === "length") {
      ctx.ui.notify(HELPER_CUT_MESSAGE, "error");
      return;
    }
    text = outcome.text;
  } catch (error) {
    ctx.ui.notify(notice("A síntese comparada parou.", technical(messageOf(error))), "error");
    return;
  }

  const parsed = parseCompareSynthesis(text, gathered.sources);
  const dropped = droppedSummary(parsed.dropped);

  if (parsed.statements.length === 0) {
    ctx.ui.notify(
      `Nenhuma afirmação válida: ${dropped.count} descartadas${dropped.text}, custo US$ ${formatUsd(costUsd)}. ` +
        "Nada foi armazenado.",
      "error",
    );
    return;
  }

  try {
    const statements = parsed.statements.map((statement) => ({
      claimId: `cmp-${statement.kind}-${randomUUID()}`,
      text: statement.text,
      evidence: statement.evidence,
    }));
    const draft = rt.evidence.addSynthesisDraft({
      targetId: target.targetId,
      statements,
      helperModel: `${configured.provider}/${configured.modelId}`,
    });
    ctx.ui.notify(
      notice(
        `Síntese comparada v${draft.version}: ${statements.length} afirmações ` +
          `(${countKinds(parsed.statements)}), ${dropped.count} descartadas${dropped.text}, ` +
          `custo US$ ${formatUsd(costUsd)}.`,
        action("Revisar o rascunho", `/approve-synthesis ${draft.synthesisId}`),
      ),
      "info",
    );
  } catch (error) {
    ctx.ui.notify(
      notice(`Não consegui guardar o rascunho — custo US$ ${formatUsd(costUsd)}.`, technical(messageOf(error))),
      "error",
    );
  }
}

interface GatheredSources {
  sources: CompareSource[];
  invalid?: string;
}

function gatherSources(rt: LearningOsRuntime, target: Target, requested: readonly string[]): GatheredSources {
  const ids: string[] = [];
  for (const sourceId of [...(target.sourceIds ?? []), ...requested]) {
    if (!ids.includes(sourceId)) ids.push(sourceId);
  }

  const sources: CompareSource[] = [];
  for (const sourceId of ids) {
    const stored = rt.evidence.getSource(sourceId);
    if (stored === null) {
      return {
        sources,
        invalid: notice("Não encontrei essa fonte no acervo.", technical(`fonte: ${sourceId}`)),
      };
    }
    const blocks = rt.evidence.listBlocks(sourceId);
    if (blocks.length === 0) continue;
    const meta: SourceMeta = {
      sourceId: stored.sourceId,
      ...(stored.title === undefined ? {} : { title: stored.title }),
      ...(stored.edition === undefined ? {} : { edition: stored.edition }),
      ...(stored.pages === undefined ? {} : { pages: stored.pages }),
    };
    sources.push({ meta, blocks });
  }
  return { sources };
}

/** The studied book: the first target source present in the comparison. */
function baseSourceOf(target: Target, sources: readonly CompareSource[]): string {
  const present = new Set(sources.map((source) => source.meta.sourceId));
  for (const sourceId of target.sourceIds ?? []) {
    if (present.has(sourceId)) return sourceId;
  }
  return sources[0]?.meta.sourceId ?? "";
}

function showStatus(rt: LearningOsRuntime, ctx: ExtensionCommandContext, requested: string | undefined): void {
  const target = resolveTarget(rt, requested);
  if (target === null) {
    ctx.ui.notify(
      requested === undefined
        ? notice("Nenhum exercício atual.", action("Ver o andamento", "/deepen status <alvo>"))
        : notice("Não encontrei esse objetivo nos seus materiais.", technical(`objetivo pedido: ${requested}`)),
      "error",
    );
    return;
  }

  const versions = rt.evidence.listSyntheses(target.targetId);
  if (versions.length === 0) {
    ctx.ui.notify(
      notice(
        `Ainda não há síntese comparada para '${target.targetId}'.`,
        action("Criar a síntese comparada", `/deepen ${target.targetId}`),
      ),
      "info",
    );
    return;
  }

  const hidden = rt.session?.harness.snapshot().sourceVisibility === "hidden";
  const lines: string[] = [`Síntese comparada · ${target.targetId}`];

  for (const version of versions) {
    const statuses = new Map(rt.evidence.statementStatuses(version).map((status) => [status.claimId, status]));
    const flagged = [...statuses.values()].filter((status) => status.flagged).length;
    lines.push(
      `v${version.version} · ${synthesisStatusLabel(version.status)}${flagged > 0 ? ` · ${flagged} marcada(s)` : ""} · ` +
        `${version.statements.length} afirmações · ${version.synthesisId}`,
    );
    if (hidden) {
      lines.push("  abra a fonte para ver o texto e os locais.");
      continue;
    }
    version.statements.forEach((statement, index) => {
      const status = statuses.get(statement.claimId)?.supportStatus ?? "—";
      const locators = statement.evidence.map((reference) => locatorOf(rt, reference.sourceId, reference.blockId));
      const kind = compareKindOf(statement.claimId);
      lines.push(`  ${index + 1}. [${kind}] ${statement.text} — ${status} · ${locators.join("; ") || "—"}`);
    });
    if (version.status === "draft") {
      lines.push(action("Aprovar a síntese", `/approve-synthesis ${version.synthesisId} --confirm`));
      lines.push(action("Revisar o rascunho", `/approve-synthesis ${version.synthesisId}`));
    }
  }

  lines.push(action("Refazer com as fontes novas", `/deepen ${target.targetId}`));
  lines.push(action("Praticar o que é novo", `/deepen practice ${target.targetId}`));
  ctx.ui.notify(lines.join("\n"), "info");
}

async function runPractice(rt: LearningOsRuntime, ctx: ExtensionCommandContext, target: Target): Promise<void> {
  const version = rt.evidence.latestApproved(target.targetId);
  if (version === null) {
    ctx.ui.notify(
      notice(
        `Ainda não há síntese aprovada para '${target.targetId}'.`,
        "Aprove a síntese comparada antes de praticar.",
      ),
      "error",
    );
    return;
  }

  const base = baseSourceOf(
    target,
    version.sourceIds.map((sourceId) => sourceMetaOf(rt, sourceId)),
  );
  const added = version.sourceIds.filter((sourceId) => sourceId !== base);
  if (added.length === 0) {
    ctx.ui.notify(
      "A síntese aprovada não tem fontes novas — nada novo para praticar. " +
        "Adicione fontes com --sources e refaça a síntese.",
      "info",
    );
    return;
  }

  const cited = citedAddedBlocks(rt, version, new Set(added));
  if (cited.length === 0) {
    ctx.ui.notify("A síntese aprovada não cita blocos das fontes novas; nada foi gerado.", "error");
    return;
  }

  const setting = readSynthesisModel(rt.paths.learnerDb);
  const configured = setting === null ? null : parseHelperModel(setting);
  if (configured === null) {
    ctx.ui.notify(noModelMessage(), "error");
    return;
  }
  const model = ctx.modelRegistry.find(configured.provider, configured.modelId);
  if (!model) {
    ctx.ui.notify(
      notice(
        "O modelo configurado não está disponível.",
        action("Definir outro modelo", "/deepen --model <provedor/modelo>"),
        technical(`modelo: ${setting}`),
      ),
      "error",
    );
    return;
  }

  const decision = checkBudget(rt, "other");
  if (!decision.allowed) {
    ctx.ui.notify(`${refusalNotice(decision)} — nada foi gerado.`, "error");
    return;
  }

  const chapterOrd = practiceChapterOrd(version.version);
  const blocks = cited.map((entry) => ({
    blockId: `${entry.sourceId}#${entry.blockId}`,
    page: blockPage(entry.block) ?? 1,
    text: entry.block.verbatim,
  }));
  const count = Math.min(6, Math.max(2, blocks.length));
  const prompt = buildReadingItemsPrompt(
    target.statement,
    { ord: chapterOrd, title: "o que as fontes novas acrescentam", startPage: 1, endPage: 9999, origin: "manual" },
    blocks,
    count,
    DEFAULT_READING_OPTIONS,
  );

  let text: string;
  let costUsd = 0;
  try {
    const message = await completeWithLimits(
      ctx,
      model,
      {
        messages: [{ role: "user", content: prompt, timestamp: Date.now() }],
      },
      { label: "gerando prática", step: { n: 1, of: 1 } },
    );
    const callCost = costOf(message.usage, model.cost);
    costUsd = callCost ?? 0;
    rt.store.recordModelUsage({
      at: new Date().toISOString(),
      sessionId: rt.session?.harness.snapshot().sessionId ?? null,
      task: "other",
      provider: model.provider,
      model: model.id,
      inputTokens: message.usage.input,
      outputTokens: message.usage.output,
      cacheReadTokens: message.usage.cacheRead,
      cacheWriteTokens: message.usage.cacheWrite,
      costUsd: callCost,
    });
    const outcome = messageOutcome(message);
    if (outcome.kind === "refused") {
      ctx.ui.notify(outcome.reason, "error");
      return;
    }
    if (outcome.kind === "length") {
      ctx.ui.notify(HELPER_CUT_MESSAGE, "error");
      return;
    }
    text = outcome.text;
  } catch (error) {
    ctx.ui.notify(`a geração da prática parou (${messageOf(error)}).`, "error");
    return;
  }

  const allowed = new Map(cited.map((entry) => [`${entry.sourceId}#${entry.blockId}`, entry]));
  const parsed = parseGeneratedItems(text, DEFAULT_READING_OPTIONS);
  const existing = new Map<string, Set<string>>();
  const nextIndex = new Map<string, number>();
  const accepted: { input: ReadingItemInput; generated: GeneratedItem }[] = [];
  const discarded: { prompt: string; reason: string }[] = [];

  for (const item of parsed.items) {
    const checked = practiceCitations(item, allowed);
    if (checked === null) {
      discarded.push({ prompt: item.prompt, reason: "invalid_citation" });
      continue;
    }
    if (givesAway(item)) {
      discarded.push({ prompt: item.prompt, reason: "give_away" });
      continue;
    }

    const seen =
      existing.get(checked.sourceId) ??
      new Set(
        rt.evidence
          .readingItems({ sourceId: checked.sourceId, chapterOrd })
          .map((stored) => normalizeReadingQuote(stored.prompt)),
      );
    existing.set(checked.sourceId, seen);
    const promptKey = normalizeReadingQuote(item.prompt);
    if (seen.has(promptKey)) {
      discarded.push({ prompt: item.prompt, reason: "duplicate" });
      continue;
    }
    seen.add(promptKey);

    const category = item.category;
    const key = `${checked.sourceId}:${category}`;
    const index = nextIndex.get(key) ?? nextPracticeIndex(rt, checked.sourceId, chapterOrd, category);
    nextIndex.set(key, index + 1);
    const itemId = readingItemId(checked.sourceId, chapterOrd, category, index);

    accepted.push({
      input: {
        itemId,
        sourceId: checked.sourceId,
        chapterOrd,
        kind: item.kind,
        category,
        prompt: item.prompt,
        ...(item.options === undefined ? {} : { options: item.options }),
        key: item.key,
        citations: checked.citations,
        origin: "deepen",
      },
      generated: item,
    });
  }

  for (let index = 0; index < parsed.invalid; index += 1) {
    discarded.push({ prompt: "(resposta ilegível do modelo)", reason: "invalid" });
  }

  if (accepted.length === 0) {
    ctx.ui.notify(
      `Prática: nenhum item válido — ${discarded.length} descartados${droppedSummary(discarded).text}, ` +
        `custo US$ ${formatUsd(costUsd)}.`,
      "error",
    );
    return;
  }

  try {
    rt.evidence.addReadingItems(accepted.map((entry) => entry.input));
  } catch (error) {
    ctx.ui.notify(`não foi possível gravar a prática (${messageOf(error)}).`, "error");
    return;
  }

  const targets = writePracticeTargets(rt, chapterOrd, accepted, cited);
  const dropped = droppedSummary(discarded);
  const targetNote =
    targets.length === 0
      ? "Os itens ficaram gravados; ainda não há objetivos de prática para estudar."
      : action("Estudar o que é novo", `/study ${targets[0]}`);
  ctx.ui.notify(
    notice(
      `Prática: ${accepted.length} item(ns) só sobre o que as fontes novas acrescentam, ` +
        `${discarded.length} descartados${dropped.text}, custo US$ ${formatUsd(costUsd)}.`,
      targetNote,
      "A fonte fica fechada durante a tentativa.",
    ),
    "info",
  );
}

interface CitedBlock {
  sourceId: string;
  blockId: string;
  block: EvidenceBlock;
}

function citedAddedBlocks(rt: LearningOsRuntime, version: SynthesisVersion, added: ReadonlySet<string>): CitedBlock[] {
  const cited: CitedBlock[] = [];
  const seen = new Set<string>();
  for (const statement of version.statements) {
    for (const reference of statement.evidence) {
      if (!added.has(reference.sourceId)) continue;
      const key = `${reference.sourceId}#${reference.blockId}`;
      if (seen.has(key)) continue;
      const block = rt.evidence.getBlock(reference.sourceId, reference.blockId);
      if (block === null) continue;
      seen.add(key);
      cited.push({ sourceId: reference.sourceId, blockId: reference.blockId, block });
    }
  }
  return cited;
}

/** Every citation must map to a cited block of an added source and quote it verbatim. */
function practiceCitations(
  item: GeneratedItem,
  allowed: ReadonlyMap<string, CitedBlock>,
): { sourceId: string; citations: { blockId: string; quote: string }[] } | null {
  if (item.citations.length === 0) return null;
  const citations: { blockId: string; quote: string }[] = [];
  const sources = new Set<string>();

  for (const citation of item.citations) {
    const entry = allowed.get(citation.blockId);
    if (entry === undefined) return null;
    const quote = normalizeReadingQuote(citation.quote);
    if (quote === "" || !normalizeReadingQuote(entry.block.verbatim).includes(quote)) return null;
    sources.add(entry.sourceId);
    citations.push({ blockId: entry.blockId, quote: citation.quote });
  }

  if (sources.size !== 1) return null;
  const sourceId = [...sources][0];
  return sourceId === undefined ? null : { sourceId, citations };
}

function nextPracticeIndex(
  rt: LearningOsRuntime,
  sourceId: string,
  chapterOrd: number,
  category: ReadingItemCategory,
): number {
  const prefix = `${readingItemId(sourceId, chapterOrd, category, 0)}`.slice(0, -1);
  let highest = 1;
  for (const item of rt.evidence.readingItems({ sourceId, chapterOrd })) {
    if (!item.itemId.startsWith(prefix)) continue;
    const suffix = Number(item.itemId.slice(prefix.length));
    if (Number.isInteger(suffix) && suffix >= highest) highest = suffix + 1;
  }
  return highest;
}

/** Merges the practice chapter's targets so `/study` can bind them. */
function writePracticeTargets(
  rt: LearningOsRuntime,
  chapterOrd: number,
  accepted: readonly { input: ReadingItemInput; generated: GeneratedItem }[],
  cited: readonly CitedBlock[],
): string[] {
  const previous = loadCatalogSet(rt.paths.catalogDir).targets.map((candidate) => candidate.targetId);
  const chapter = { ord: chapterOrd, title: "o que as fontes novas acrescentam", startPage: 1, endPage: 9999 };
  const targetIds: string[] = [];

  const bySource = new Map<string, GeneratedItem[]>();
  for (const entry of accepted) {
    const list = bySource.get(entry.input.sourceId) ?? [];
    list.push(entry.generated);
    bySource.set(entry.input.sourceId, list);
  }

  for (const [sourceId, kept] of bySource) {
    const stored = rt.evidence.getSource(sourceId);
    const sourceTitle = stored?.title ?? sourceId;
    const targets = chapterTargets(sourceId, sourceTitle, { ...chapter, origin: "manual" }, kept, previous);
    if (targets.length === 0) continue;
    targetIds.push(...targets.map((candidate) => candidate.targetId));

    const fileName = `${sourceId}.${READING_ID}.json`;
    const filePath = join(rt.paths.catalogDir, fileName);
    const existing = existsSync(filePath) ? readFileSync(filePath, "utf8") : null;
    try {
      const merged = mergeIntoOverlay(existing, READING_ID, targets);
      mkdirSync(rt.paths.catalogDir, { recursive: true });
      writeFileSync(filePath, merged, "utf8");
    } catch {
      // The items are already stored; a failed overlay only means /study has
      // no target yet, which the message says.
    }
  }

  const hasPracticeBlocks = accepted.some((entry) => cited.some((block) => block.sourceId === entry.input.sourceId));
  return hasPracticeBlocks ? targetIds : [];
}

function practiceChapterOrd(version: number): number {
  return 1000 + Math.max(1, version);
}

function sourceMetaOf(rt: LearningOsRuntime, sourceId: string): CompareSource {
  const stored = rt.evidence.getSource(sourceId);
  const meta: SourceMeta = {
    sourceId,
    ...(stored?.title === undefined ? {} : { title: stored.title }),
    ...(stored?.edition === undefined ? {} : { edition: stored.edition }),
    ...(stored?.pages === undefined ? {} : { pages: stored.pages }),
  };
  return { meta, blocks: rt.evidence.listBlocks(sourceId) };
}

function locatorOf(rt: LearningOsRuntime, sourceId: string, blockId: string): string {
  const block = rt.evidence.getBlock(sourceId, blockId);
  return block === null ? `${sourceId}#${blockId}` : `${sourceId} ${block.locator}`;
}

function compareKindOf(claimId: string): string {
  if (claimId.startsWith("cmp-added-")) return "added";
  if (claimId.startsWith("cmp-divergence-")) return "divergence";
  return "common";
}

function countKinds(statements: readonly CompareStatement[]): string {
  return COMPARE_KIND_LABELS.map(([kind, label]) => {
    const count = statements.filter((statement) => statement.kind === kind).length;
    return `${count} ${label}`;
  }).join(", ");
}

const COMPARE_KIND_LABELS: readonly [CompareStatement["kind"], string][] = [
  ["common", "comuns"],
  ["added", "novas"],
  ["divergence", "divergências"],
];

function droppedSummary(dropped: readonly { reason: string }[]): { count: number; text: string } {
  if (dropped.length === 0) return { count: 0, text: "" };
  const reasons = new Map<string, number>();
  for (const entry of dropped) reasons.set(entry.reason, (reasons.get(entry.reason) ?? 0) + 1);
  const text = [...reasons.entries()].map(([reason, count]) => `${reason}: ${count}`).join(" · ");
  return { count: dropped.length, text: ` (${text})` };
}

function noModelMessage(): string {
  return notice(
    "Nenhum modelo de síntese configurado.",
    action("Definir o modelo", "/deepen --model <provedor/modelo>"),
    technical("configuração: helper.synthesize"),
    "Nenhuma chamada foi feita.",
  );
}

function synthesisStatusLabel(status: SynthesisVersion["status"]): string {
  if (status === "draft") return "rascunho";
  if (status === "approved") return "aprovada";
  return "rejeitada";
}

function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}
