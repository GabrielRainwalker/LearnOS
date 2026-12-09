/**
 * S-139 — `/library items <fonte> --chapter n`: generate validated reading
 * items from one chapter and write the chapter's catalog targets.
 *
 * Nothing generated here is trusted. One helper call proposes items from the
 * chapter's blocks, and every item is checked before it is stored:
 *
 *  - its citations are verbatim substrings of blocks inside the chapter;
 *  - its prompt does not give the answer away;
 *  - a second call, which never sees the key, solves it and agrees.
 *
 * The chapter text goes only to these helper completions, between data markers;
 * it never enters the tutor's context. The keys go only to the EvidenceStore
 * (S-138); a target carries the item id, never the answer (ADR-016 §3).
 *
 * The run is idempotent: prompts already stored in the chapter are skipped, the
 * new items are appended, and the overlay is merged with `mergeIntoOverlay`.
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

import type { ExtensionCommandContext } from "@earendil-works/pi-coding-agent";

import { formatUsd } from "../../src/core/budget.ts";
import type { Target } from "../../src/core/types.ts";
import { costOf, hasPrices } from "../../src/core/usage.ts";
import { mergeIntoOverlay } from "../../src/ingestion/catalog-overlay.ts";
import type { Chapter } from "../../src/ingestion/chapters.ts";
import {
  buildReadingItemsPrompt,
  buildReadingSolvePrompt,
  type ChapterBlock,
  categoryCounts,
  categoryCountsText,
  chapterTargetId,
  chapterTargets,
  citationProblem,
  DEFAULT_READING_ITEMS,
  DEFAULT_READING_OPTIONS,
  type GeneratedItem,
  givesAway,
  normalizeItemPrompt,
  parseGeneratedItems,
  readingItemId,
  solverAgrees,
  solverMismatchDetail,
} from "../../src/ingestion/reading-items.ts";
import { loadCatalogSet } from "../../src/packs/catalog.ts";
import { READING_CATEGORIES, READING_ID, type ReadingCategory } from "../../src/packs/reading/index.ts";
import type { EvidenceBlock, ReadingItemInput, SqliteEvidenceStore } from "../../src/state/evidence-store.ts";
import { checkBudget, refusalNotice, unpricedModelNotice, warnUnpricedModelOnce } from "./budget-gate.ts";
import { parseHelperModel } from "./classify-helper.ts";
import { completeWithLimits, type HelperCallKind, resetHelperCancel } from "./helper-call.ts";
import { resolveHelperModel } from "./rubric-helper.ts";
import type { LearningOsRuntime } from "./runtime.ts";

type Model = NonNullable<ExtensionCommandContext["model"]>;

export const READING_ITEMS_USAGE =
  "Uso: /library items <fonte> --chapter <n> [--n 9] [--model <provedor/modelo>] [--max-usd 1].";

export interface ReadingItemsArgs {
  sourceId: string;
  chapterOrd: number;
  n: number;
  model?: string;
  maxUsd?: number;
}

/** What one run kept and dropped, with one reason per dropped item. */
export interface ReadingItemsReport {
  kept: { itemId: string; prompt: string }[];
  discarded: { prompt: string; reason: string; detail?: string }[];
  costUsd: number;
  /** True when at least one call ran on a model with no price metadata. */
  unpriced: boolean;
  modelCalls: number;
  stoppedForBudget: boolean;
}

interface Completion {
  text: string;
  costUsd: number | null;
}

type Refusal = { refused: string };

/** Parses `/library items`; every value is validated before any paid call. */
export function parseReadingItemsArgs(tokens: readonly string[]): { args: ReadingItemsArgs | null; invalid?: string } {
  const values = new Map<string, string>();
  const known = new Set(["chapter", "n", "model", "max-usd"]);
  let sourceId: string | undefined;

  for (let index = 0; index < tokens.length; index += 1) {
    const token = tokens[index];
    if (token === undefined) continue;
    if (!token.startsWith("--")) {
      if (sourceId !== undefined) return { args: null, invalid: token };
      sourceId = token;
      continue;
    }

    const key = token.slice(2);
    if (!known.has(key)) return { args: null, invalid: token };
    const value = tokens[index + 1];
    if (value === undefined || value.startsWith("--")) return { args: null, invalid: token };
    values.set(key, value);
    index += 1;
  }

  if (sourceId === undefined) return { args: null, invalid: "<fonte>" };

  const chapterRaw = values.get("chapter");
  const chapterOrd = Number(chapterRaw);
  if (chapterRaw === undefined || !Number.isInteger(chapterOrd) || chapterOrd < 1) {
    return { args: null, invalid: "--chapter" };
  }

  const nRaw = values.get("n");
  const n = nRaw === undefined ? DEFAULT_READING_ITEMS : Number(nRaw);
  if (!Number.isInteger(n) || n < 1) return { args: null, invalid: "--n" };

  const args: ReadingItemsArgs = { sourceId, chapterOrd, n };

  const model = values.get("model");
  if (model !== undefined) {
    if (parseHelperModel(model) === null) return { args, invalid: "--model" };
    args.model = model;
  }

  const maxUsdRaw = values.get("max-usd");
  if (maxUsdRaw !== undefined) {
    const parsed = Number(maxUsdRaw.replace(",", "."));
    if (!Number.isFinite(parsed) || parsed < 0) return { args, invalid: "--max-usd" };
    args.maxUsd = parsed;
  }

  return { args };
}

/** `/library items ...` — generate, validate, store and write the overlay. */
export async function runReadingItems(
  rt: LearningOsRuntime,
  ctx: ExtensionCommandContext,
  tokens: readonly string[],
): Promise<void> {
  const parsed = parseReadingItemsArgs(tokens);
  if (parsed.invalid !== undefined || parsed.args === null) {
    ctx.ui.notify(READING_ITEMS_USAGE, "error");
    return;
  }
  const args = parsed.args;
  resetHelperCancel();

  const source = rt.evidence.getSource(args.sourceId);
  if (source === null) {
    ctx.ui.notify(`Learning_OS: fonte '${args.sourceId}' não encontrada no acervo.`, "error");
    return;
  }

  const chapters = rt.evidence.chapters(args.sourceId);
  if (chapters.length === 0) {
    ctx.ui.notify(
      `Learning_OS: a fonte '${args.sourceId}' ainda não tem capítulos. ` +
        `Defina a lista com /library chapters ${args.sourceId} --auto (ou --set) e repita o comando.`,
      "error",
    );
    return;
  }

  const chapter = chapters.find((candidate) => candidate.ord === args.chapterOrd);
  if (chapter === undefined) {
    ctx.ui.notify(
      `Learning_OS: o capítulo ${args.chapterOrd} não existe em '${args.sourceId}'; ` +
        `capítulos: ${chapters.map((candidate) => candidate.ord).join(", ")}. ` +
        `Use /library chapters ${args.sourceId} para ver a lista.`,
      "error",
    );
    return;
  }

  const blocks = chapterBlocks(rt.evidence, args.sourceId, chapter);
  if (blocks.length === 0) {
    ctx.ui.notify(
      `Learning_OS: o capítulo ${chapter.ord} de '${args.sourceId}' não tem blocos nas páginas ` +
        `${chapter.startPage}-${chapter.endPage}; nada foi gerado.`,
      "error",
    );
    return;
  }

  const resolved = resolveReadingModel(ctx, args.model);
  if (resolved === null) {
    ctx.ui.notify("Learning_OS: nenhum modelo disponível para gerar itens de leitura.", "error");
    return;
  }

  const unpricedModel = !hasPrices(resolved.model.cost);
  if (unpricedModel && args.maxUsd !== undefined) {
    ctx.ui.notify(
      `Learning_OS: ${unpricedModelNotice(resolved.model)}; --max-usd não pode ser aplicado. ` +
        "Configure o preço do modelo em models.json e repita.",
      "error",
    );
    return;
  }
  if (unpricedModel) warnUnpricedModelOnce(rt, ctx, resolved.model);

  // S-181 — a long command says what it is about to do before the first call.
  // One generation call plus one solver call per candidate item.
  const estimatedCalls = args.n + 2;
  ctx.ui.notify(
    `Learning_OS: vou gerar ${args.n} item(ns) do capítulo ${chapter.ord} de '${args.sourceId}': ` +
      `~${estimatedCalls} chamadas ao modelo.`,
    "info",
  );

  const report: ReadingItemsReport = {
    kept: [],
    discarded: [],
    costUsd: 0,
    unpriced: unpricedModel,
    modelCalls: 0,
    stoppedForBudget: false,
  };

  const generationPrompt = buildReadingItemsPrompt(
    source.title ?? args.sourceId,
    chapter,
    blocks,
    args.n,
    DEFAULT_READING_OPTIONS,
  );
  if (overCap(args.maxUsd, report.costUsd)) {
    report.stoppedForBudget = true;
    ctx.ui.notify(
      `${reportText(args.sourceId, chapter, report, null, categoryState(rt, args.sourceId, chapter.ord))}\n` +
        "Nenhum item foi gravado.",
      "error",
    );
    return;
  }
  const generated = await completeText(rt, ctx, resolved.model, generationPrompt, {
    label: "gerando itens",
    step: { n: 1, of: estimatedCalls },
    kind: "generate",
  });
  if ("refused" in generated) {
    notifyRefusal(ctx, generated.refused, report);
    return;
  }
  report.costUsd += generated.costUsd ?? 0;
  if (generated.costUsd === null) report.unpriced = true;
  report.modelCalls += 1;

  const parsedItems = parseGeneratedItems(generated.text, DEFAULT_READING_OPTIONS);
  const existing = rt.evidence.readingItems({ sourceId: args.sourceId, chapterOrd: chapter.ord });
  const seen = new Set(existing.map((item) => normalizeItemPrompt(item.prompt)));
  const nextIndex = nextItemIndexes(
    args.sourceId,
    chapter.ord,
    existing.map((item) => item.itemId),
  );
  const accepted: { item: GeneratedItem; itemId: string }[] = [];
  let refusal: string | null = null;

  for (const item of parsedItems.items) {
    if (accepted.length >= args.n) break;
    if (overCap(args.maxUsd, report.costUsd)) {
      report.stoppedForBudget = true;
      break;
    }

    const citation = citationProblem(item, blocks, chapter);
    if (citation !== null) {
      report.discarded.push({ prompt: item.prompt, reason: "invalid_citation", detail: citation });
      continue;
    }
    if (givesAway(item)) {
      report.discarded.push({ prompt: item.prompt, reason: "give_away" });
      continue;
    }
    const promptKey = normalizeItemPrompt(item.prompt);
    if (seen.has(promptKey)) {
      report.discarded.push({ prompt: item.prompt, reason: "duplicate" });
      continue;
    }

    const solved = await completeText(rt, ctx, resolved.model, buildReadingSolvePrompt(item, blocks), {
      label: "conferindo itens",
      step: { n: report.modelCalls + 1, of: estimatedCalls },
      kind: "solve",
    });
    if ("refused" in solved) {
      refusal = solved.refused;
      report.stoppedForBudget = true;
      break;
    }
    report.costUsd += solved.costUsd ?? 0;
    if (solved.costUsd === null) report.unpriced = true;
    report.modelCalls += 1;

    if (!solverAgrees(item, solved.text)) {
      report.discarded.push({
        prompt: item.prompt,
        reason: "solver_disagreed",
        detail: solverMismatchDetail(item, solved.text),
      });
      continue;
    }

    const index = nextIndex.get(item.category) ?? 1;
    nextIndex.set(item.category, index + 1);
    const itemId = readingItemId(args.sourceId, chapter.ord, item.category, index);
    seen.add(promptKey);
    accepted.push({ item, itemId });
  }

  for (let index = 0; index < parsedItems.invalid; index += 1) {
    report.discarded.push({ prompt: "(resposta ilegível do helper)", reason: "invalid" });
  }

  if (accepted.length === 0) {
    ctx.ui.notify(
      `${reportText(args.sourceId, chapter, report, refusal, categoryState(rt, args.sourceId, chapter.ord))}\n` +
        "Nenhum item foi gravado.",
      "error",
    );
    return;
  }

  const inputs: ReadingItemInput[] = accepted.map(({ item, itemId }) => ({
    itemId,
    sourceId: args.sourceId,
    chapterOrd: chapter.ord,
    kind: item.kind,
    category: item.category,
    prompt: item.prompt,
    ...(item.options === undefined ? {} : { options: item.options }),
    key: item.key,
    citations: item.citations,
    origin: "ai",
  }));

  try {
    rt.evidence.addReadingItems(inputs);
  } catch (error) {
    ctx.ui.notify(`Learning_OS: não foi possível gravar os itens (${messageOf(error)}).`, "error");
    return;
  }

  for (const { itemId, item } of accepted) {
    report.kept.push({ itemId, prompt: item.prompt });
  }

  const chapterItems = activeChapterItems(rt.evidence, args.sourceId, chapter.ord);

  try {
    writeChapterOverlay(rt, args.sourceId, source.title ?? args.sourceId, chapter, chapterItems);
  } catch (error) {
    ctx.ui.notify(
      `${reportText(args.sourceId, chapter, report, refusal, categoryState(rt, args.sourceId, chapter.ord))}\n` +
        `Os itens foram gravados, mas o overlay de alvos não (${messageOf(error)}).`,
      "error",
    );
    return;
  }

  ctx.ui.notify(
    reportText(args.sourceId, chapter, report, refusal, categoryState(rt, args.sourceId, chapter.ord)),
    "info",
  );
}

function resolveReadingModel(ctx: ExtensionCommandContext, requested: string | undefined): { model: Model } | null {
  if (requested !== undefined) {
    const parsed = parseHelperModel(requested);
    if (parsed === null) return null;
    const found = ctx.modelRegistry.find(parsed.provider, parsed.modelId);
    return found === undefined ? null : { model: found };
  }
  const resolved = resolveHelperModel(ctx, null);
  return resolved === null ? null : { model: resolved.model };
}

/**
 * The chapter's blocks with their page. PDF blocks carry `p. 12, §3` in the
 * locator and `p12-3` as id; anything else is not part of a chapter.
 */
function chapterBlocks(store: SqliteEvidenceStore, sourceId: string, chapter: Chapter): ChapterBlock[] {
  const blocks: ChapterBlock[] = [];
  for (const block of store.listBlocks(sourceId)) {
    const page = blockPage(block);
    if (page === null || page < chapter.startPage || page > chapter.endPage) continue;
    blocks.push({ blockId: block.blockId, page, text: block.verbatim });
  }
  return blocks;
}

/** Reads the page of one evidence block without trusting an arbitrary locator. */
export function blockPage(block: Pick<EvidenceBlock, "blockId" | "locator">): number | null {
  const locator = /^p\.?\s*(\d+)/i.exec(block.locator.trim());
  if (locator?.[1] !== undefined) return Number(locator[1]);
  const id = /^p(\d+)(?:[-_.]|$)/i.exec(block.blockId.trim());
  if (id?.[1] !== undefined) return Number(id[1]);
  return null;
}

/** The chapter's active items, old and new, as the target builder counts them. */
function activeChapterItems(store: SqliteEvidenceStore, sourceId: string, chapterOrd: number): GeneratedItem[] {
  return store.readingItems({ sourceId, chapterOrd, status: "active" }).map((item) => ({
    kind: item.kind,
    category: item.category,
    prompt: item.prompt,
    ...(item.options === undefined ? {} : { options: item.options }),
    key: item.key,
    citations: item.citations,
  }));
}

/**
 * S-183 — the chapter's active items per category, against the two-item
 * threshold. One item per category still leaves the chapter without targets,
 * so the report says which categories are short instead of staying silent.
 */
function categoryState(rt: LearningOsRuntime, sourceId: string, chapterOrd: number): string {
  const counts = categoryCounts(activeChapterItems(rt.evidence, sourceId, chapterOrd));
  const line = categoryCountsText(counts);
  return counts.some((entry) => entry.count < entry.threshold)
    ? `${line}: faltam itens para virar alvo; rode de novo para completar`
    : `${line}: cada categoria já virou alvo`;
}

/**
 * The next free item index per category, so a second run appends instead of
 * overwriting the first run's items.
 */
function nextItemIndexes(
  sourceId: string,
  chapterOrd: number,
  itemIds: readonly string[],
): Map<ReadingCategory, number> {
  const next = new Map<ReadingCategory, number>();
  for (const category of READING_CATEGORIES) {
    const prefix = `${chapterTargetId(sourceId, chapterOrd, category)}-`;
    let highest = 1;
    for (const itemId of itemIds) {
      if (!itemId.startsWith(prefix)) continue;
      const suffix = Number(itemId.slice(prefix.length));
      if (Number.isInteger(suffix) && suffix >= highest) highest = suffix + 1;
    }
    next.set(category, highest);
  }
  return next;
}

/** Merges the chapter's targets into the source's reading overlay and validates it. */
function writeChapterOverlay(
  rt: LearningOsRuntime,
  sourceId: string,
  sourceTitle: string,
  chapter: Chapter,
  kept: readonly GeneratedItem[],
): void {
  const previous = loadCatalogSet(rt.paths.catalogDir).targets.map((target) => target.targetId);
  const targets: Target[] = chapterTargets(sourceId, sourceTitle, chapter, kept, previous);
  if (targets.length === 0) return;

  const fileName = `${sourceId}.${READING_ID}.json`;
  const filePath = join(rt.paths.catalogDir, fileName);
  const existing = existsSync(filePath) ? readFileSync(filePath, "utf8") : null;
  const candidate = mergeIntoOverlay(existing, READING_ID, targets);
  validationProblem(rt.paths.catalogDir, fileName, candidate);

  mkdirSync(rt.paths.catalogDir, { recursive: true });
  writeFileSync(filePath, candidate, "utf8");
}

/** Validates the candidate against the other overlays in a throwaway directory. */
function validationProblem(catalogDir: string, fileName: string, candidate: string): void {
  const dir = mkdtempSync(join(tmpdir(), "learning-os-overlay-"));
  try {
    for (const name of overlayFiles(catalogDir)) {
      if (name === fileName) continue;
      copyFileSync(join(catalogDir, name), join(dir, name));
    }
    writeFileSync(join(dir, fileName), candidate, "utf8");
    loadCatalogSet(dir);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

function overlayFiles(catalogDir: string): string[] {
  if (!existsSync(catalogDir)) return [];
  return readdirSync(catalogDir).filter((name) => name.endsWith(".json"));
}

async function completeText(
  rt: LearningOsRuntime,
  ctx: ExtensionCommandContext,
  model: Model,
  prompt: string,
  call: { label: string; step: { n: number; of: number }; kind: HelperCallKind },
): Promise<Completion | Refusal> {
  const decision = checkBudget(rt, "other");
  if (!decision.allowed) return { refused: refusalNotice(decision) };

  try {
    const message = await completeWithLimits(
      ctx,
      model,
      {
        messages: [{ role: "user", content: prompt, timestamp: Date.now() }],
      },
      call,
    );
    const costUsd = costOf(message.usage, model.cost);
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
      costUsd,
    });
    return { text: assistantText(message.content), costUsd };
  } catch (error) {
    return { refused: `a chamada ao modelo falhou (${messageOf(error)})` };
  }
}

function overCap(maxUsd: number | undefined, costUsd: number): boolean {
  return maxUsd !== undefined && costUsd >= maxUsd;
}

function notifyRefusal(ctx: ExtensionCommandContext, refusal: string, report: ReadingItemsReport): void {
  report.stoppedForBudget = true;
  ctx.ui.notify(`Learning_OS: ${refusal} — geração interrompida.`, "error");
}

function reportText(
  sourceId: string,
  chapter: Chapter,
  report: ReadingItemsReport,
  refusal: string | null,
  categoryLine: string,
): string {
  const reasons = new Map<string, number>();
  for (const discarded of report.discarded) {
    reasons.set(discarded.reason, (reasons.get(discarded.reason) ?? 0) + 1);
  }
  const summary = [...reasons.entries()].map(([reason, count]) => `${reason}: ${count}`).join(" · ") || "—";

  const lines = [
    `Learning_OS: ${report.kept.length} item(ns) mantido(s) no capítulo ${chapter.ord} de '${sourceId}' · ` +
      `capítulo: '${chapter.title}' · custo ${
        report.unpriced ? "sem preço (modelo sem preço configurado)" : `US$ ${formatUsd(report.costUsd)}`
      }`,
    `Descartados: ${summary}`,
  ];
  for (const kept of report.kept) lines.push(`+ ${kept.itemId}: ${kept.prompt}`);
  for (const discarded of report.discarded) {
    lines.push(
      `- ${discarded.prompt} — ${discarded.reason}${discarded.detail === undefined ? "" : ` (${discarded.detail})`}`,
    );
  }
  if (refusal !== null) lines.push(`Learning_OS: ${refusal}`);
  if (report.stoppedForBudget) {
    lines.push("Parou no limite de orçamento; os itens já validados foram guardados.");
  }
  lines.push(categoryLine);
  return lines.join("\n");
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
