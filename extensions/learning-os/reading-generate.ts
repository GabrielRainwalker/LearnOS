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
import { extname, join } from "node:path";

import type { ExtensionCommandContext } from "@earendil-works/pi-coding-agent";

import { formatUsd } from "../../src/core/budget.ts";
import { isFrontOrBackMatter } from "../../src/core/chapters.ts";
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
  type UncoveredSpan,
  uncoveredSpans,
} from "../../src/ingestion/reading-items.ts";
import { loadCatalogSet } from "../../src/packs/catalog.ts";
import { READING_CATEGORIES, READING_ID, type ReadingCategory } from "../../src/packs/reading/index.ts";
import type {
  EvidenceBlock,
  FigureAsset,
  ReadingItemInput,
  SqliteEvidenceStore,
} from "../../src/state/evidence-store.ts";
import { checkBudget, refusalNotice, unpricedModelNotice, warnUnpricedModelOnce } from "./budget-gate.ts";
import { parseHelperModel } from "./classify-helper.ts";
import {
  answerExcerpt,
  completeWithLimits,
  generationStartTokens,
  HELPER_CUT_MESSAGE,
  type HelperCallKind,
  HelperCancelled,
  helperCallsCancelled,
  messageOutcome,
  resetHelperCancel,
  retryMaxTokens,
} from "./helper-call.ts";
import { action, notice, technical, usage } from "./notice.ts";
import { resolveHelperModel } from "./rubric-helper.ts";
import type { LearningOsRuntime } from "./runtime.ts";

type Model = NonNullable<ExtensionCommandContext["model"]>;

export const READING_ITEMS_USAGE = usage(
  "/library items <fonte> --chapter <n> [--n 9] [--model <provedor/modelo>] [--max-usd 1].",
);

export const READING_PREPARE_USAGE = usage(
  "/library prepare <fonte> [--chapters 3-7] [--n 9] [--model <provedor/modelo>] [--max-usd 1].",
);

export interface ReadingItemsArgs {
  sourceId: string;
  chapterOrd: number;
  n: number;
  model?: string;
  maxUsd?: number;
}

export interface ReadingPrepareArgs {
  sourceId: string;
  n: number;
  chapters?: { start: number; end: number };
  model?: string;
  maxUsd?: number;
}

/** One page span of a chapter with text and no kept item, for the coverage top-up. */
export interface ChapterSpan {
  startPage: number;
  endPage: number;
}

/** S-247 — the default number of items asked for by a span top-up call. */
const SPAN_COVERAGE_ITEMS = 1;
/** Token estimate per helper call, for the confirmation line. */
const ESTIMATE_TOKENS_PER_CALL = 1500;

/** What one run kept and dropped, with one reason per dropped item. */
export interface ReadingItemsReport {
  kept: { itemId: string; prompt: string; promptFigure?: string }[];
  discarded: { prompt: string; reason: string; detail?: string }[];
  costUsd: number;
  /** True when at least one call ran on a model with no price metadata. */
  unpriced: boolean;
  modelCalls: number;
  stoppedForBudget: boolean;
}

/** S-196 — one figure of the chapter, as the generation and solve prompts see it. */
export interface ChapterFigure {
  assetId: string;
  page: number;
  caption: string | null;
  /** Path relative to the profile's figures directory, for the solver call. */
  file: string;
}

interface Completion {
  text: string;
  costUsd: number | null;
}

/** A generation that hit `maxTokens` and may still be retried (S-195). */
interface CutCompletion {
  cut: true;
  text: string;
  costUsd: number | null;
}

type Refusal = { refused: string; cancelled?: boolean };

/** One generation window: the chapter pages it covers and its blocks. */
interface ChapterWindow {
  chapter: Chapter;
  blocks: ChapterBlock[];
  count: number;
}

/** The windowed plan and whether the chapter crossed the context threshold. */
interface GenerationPlan {
  windows: ChapterWindow[];
  windowed: boolean;
}

/** The 60 % context threshold and 15-page window of S-195, in characters. */
const CONTEXT_CHARACTERS_PER_TOKEN = 4;
const CONTEXT_SHARE = 0.6;
const MAX_WINDOW_PAGES = 15;

/** Chapters currently generating, per source and chapter ordinal (S-195). */
const activeGeneration = new Set<string>();

/**
 * S-196 — the figures printed inside the chapter's pages. A reading item may
 * name one of them as `promptFigure` when the question is about that figure.
 * The caption comes from the store's locator; the figure itself is only read
 * from the learner's profile, never fetched.
 */
export function chapterFigureList(assets: readonly FigureAsset[], chapter: Chapter): ChapterFigure[] {
  const figures: ChapterFigure[] = [];
  for (const asset of assets) {
    if (asset.figureClass !== "original_source_figure") continue;
    const page = figurePage(asset.locator);
    if (page === null || page < chapter.startPage || page > chapter.endPage) continue;
    figures.push({ assetId: asset.assetId, page, caption: figureCaption(asset.locator), file: asset.file });
  }
  return figures;
}

/**
 * S-196 — while the source is hidden, only the figure the item's own prompt
 * names may be exposed; the chapter's other figures come from the hidden pages
 * and stay hidden (invariant 3). While it is visible, the chapter's figures are
 * ordinary material.
 */
export function exposedFigureIds(
  sourceVisible: boolean,
  chapterFigures: readonly Pick<ChapterFigure, "assetId">[],
  promptFigure?: string,
): string[] {
  const ids = chapterFigures.map((figure) => figure.assetId);
  if (sourceVisible) return ids;
  return promptFigure !== undefined && ids.includes(promptFigure) ? [promptFigure] : [];
}

/**
 * S-196 — reads the `promptFigure` each candidate item named. The generation
 * reply keeps the field beside the prompt; `parseGeneratedItems` validates the
 * rest of the item and this map puts the figure back on the accepted candidate.
 */
export function promptFiguresFromReply(text: string): Map<string, string> {
  const figures = new Map<string, string>();
  const start = text.indexOf("{");
  const end = text.lastIndexOf("}");
  if (start === -1 || end <= start) return figures;
  try {
    const raw = JSON.parse(text.slice(start, end + 1)) as { items?: unknown };
    if (!Array.isArray(raw.items)) return figures;
    for (const item of raw.items) {
      if (typeof item !== "object" || item === null) continue;
      const record = item as Record<string, unknown>;
      const prompt = record["prompt"];
      const promptFigure = record["promptFigure"];
      if (typeof prompt !== "string" || prompt.trim() === "") continue;
      if (typeof promptFigure !== "string" || promptFigure.trim() === "") continue;
      figures.set(normalizeItemPrompt(prompt), promptFigure.trim());
    }
  } catch {
    return figures;
  }
  return figures;
}

/** The figure prompt line appended to the S-139 generation prompt. */
function figurePromptSection(figures: readonly ChapterFigure[]): string {
  const lines = [
    "Se o item for sobre uma figura do capítulo, cite-a em promptFigure com o id exato da lista.",
    "Só use ids desta lista; uma figura de outro capítulo invalida o item.",
  ];
  if (figures.length === 0) lines.push("Este capítulo não tem figuras.");
  else
    lines.push(
      "Figuras do capítulo:",
      ...figures.map(
        (figure) => `- ${figure.assetId} (p. ${figure.page})${figure.caption === null ? "" : ` — ${figure.caption}`}`,
      ),
    );
  return lines.join("\n");
}

/** The caption part of a locator: "p. 12 — Figura 3" keeps "Figura 3". */
function figureCaption(locator: string | undefined): string | null {
  if (locator === undefined) return null;
  const caption = locator.replace(/^p\.?\s*\d+\s*(?:[,;—–-]\s*)?/iu, "").trim();
  return caption === "" ? null : caption;
}

function figurePage(locator: string | undefined): number | null {
  if (locator === undefined) return null;
  const match = /^p\.?\s*(\d+)/iu.exec(locator.trim());
  return match?.[1] === undefined ? null : Number(match[1]);
}

const FIGURE_MIME: Readonly<Record<string, string>> = {
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".webp": "image/webp",
};

function figureExists(rt: LearningOsRuntime, figure: ChapterFigure): boolean {
  try {
    readFileSync(join(rt.paths.figuresDir, figure.file));
    return true;
  } catch {
    return false;
  }
}

/** The figure as one image block for the solver; null when the file cannot be read. */
function figureImage(rt: LearningOsRuntime, figure: ChapterFigure): { data: string; mimeType: string } | null {
  const mimeType = FIGURE_MIME[extname(figure.file).toLowerCase()];
  if (mimeType === undefined) return null;
  try {
    return { data: readFileSync(join(rt.paths.figuresDir, figure.file)).toString("base64"), mimeType };
  } catch {
    return null;
  }
}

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

interface CandidateItem {
  item: GeneratedItem & { promptFigure?: string };
  blocks: ChapterBlock[];
  chapter: Chapter;
}

interface ChapterGenerationOptions {
  resolvedModel?: Model;
  announce: boolean;
  progress?: { index: number; total: number };
}

export interface ChapterGenerationOutcome {
  status: "ok" | "empty" | "stopped" | "cancelled" | "error";
  report: ReadingItemsReport | null;
  reportText: string;
  refusal: string | null;
  stoppedForBudget: boolean;
  cancelled: boolean;
  questions: number;
  remainingUncovered: number;
  message: string | null;
}

function chapterOutcome(
  partial: Partial<ChapterGenerationOutcome> & Pick<ChapterGenerationOutcome, "status">,
): ChapterGenerationOutcome {
  return {
    report: null,
    reportText: "",
    refusal: null,
    stoppedForBudget: false,
    cancelled: false,
    questions: 0,
    remainingUncovered: 0,
    message: null,
    ...partial,
  };
}

/** Parses `/library prepare`; every value is validated before any paid call. */
export function parseReadingPrepareArgs(tokens: readonly string[]): {
  args: ReadingPrepareArgs | null;
  invalid?: string;
} {
  const values = new Map<string, string>();
  const known = new Set(["chapters", "n", "model", "max-usd"]);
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

  const nRaw = values.get("n");
  const n = nRaw === undefined ? DEFAULT_READING_ITEMS : Number(nRaw);
  if (!Number.isInteger(n) || n < 1) return { args: null, invalid: "--n" };

  const args: ReadingPrepareArgs = { sourceId, n };

  const chaptersRaw = values.get("chapters");
  if (chaptersRaw !== undefined) {
    const match = /^(\d+)(?:-(\d+))?$/u.exec(chaptersRaw.trim());
    if (match?.[1] === undefined) return { args, invalid: "--chapters" };
    const start = Number(match[1]);
    const end = match[2] === undefined ? start : Number(match[2]);
    if (!Number.isInteger(start) || !Number.isInteger(end) || start < 1 || end < start) {
      return { args, invalid: "--chapters" };
    }
    args.chapters = { start, end };
  }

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
    ctx.ui.notify(
      notice("Não encontrei essa fonte nos seus materiais.", technical(`fonte: ${args.sourceId}`)),
      "error",
    );
    return;
  }

  const chapters = rt.evidence.chapters(args.sourceId);
  if (chapters.length === 0) {
    ctx.ui.notify(
      notice(
        "Esta fonte ainda não tem capítulos.",
        action("Propor os capítulos", `/library chapters ${args.sourceId} --auto`),
        technical(`fonte: ${args.sourceId} · uso: /library chapters ${args.sourceId} --set`),
      ),
      "error",
    );
    return;
  }

  const chapter = chapters.find((candidate) => candidate.ord === args.chapterOrd);
  if (chapter === undefined) {
    ctx.ui.notify(
      notice(
        `O capítulo ${args.chapterOrd} não existe nesta fonte.`,
        action("Ver os capítulos", `/library chapters ${args.sourceId}`),
        technical(`fonte: ${args.sourceId} · capítulos: ${chapters.map((candidate) => candidate.ord).join(", ")}`),
      ),
      "error",
    );
    return;
  }

  const lockKey = `${args.sourceId}:${chapter.ord}`;
  if (activeGeneration.has(lockKey)) {
    ctx.ui.notify(`Já estou gerando perguntas do capítulo ${chapter.ord}; aguarde ou cancele.`, "error");
    return;
  }
  activeGeneration.add(lockKey);
  try {
    await generateChapterItems(rt, ctx, args, source.title ?? args.sourceId, chapter, { announce: true });
  } finally {
    activeGeneration.delete(lockKey);
  }
}

function prepareEstimate(
  rt: LearningOsRuntime,
  sourceId: string,
  chapters: readonly Chapter[],
  n: number,
  model: Model,
): { calls: number; costUsd: number | null } {
  let calls = 0;
  for (const chapter of chapters) {
    const blocks = chapterBlocks(rt.evidence, sourceId, chapter);
    const plan = generationPlan(chapter, blocks, n, model);
    calls += plan.windows.length + 1 + n;
  }
  const price = model.cost;
  if (!hasPrices(price)) return { calls, costUsd: null };
  const input = price?.input ?? 0;
  const output = price?.output ?? 0;
  const costUsd = (calls * ESTIMATE_TOKENS_PER_CALL * (input + output)) / 1_000_000;
  return { calls, costUsd };
}

/** `/library prepare <fonte>` — generate questions for every main chapter without them. */
export async function runLibraryPrepare(
  rt: LearningOsRuntime,
  ctx: ExtensionCommandContext,
  tokens: readonly string[],
): Promise<void> {
  const parsed = parseReadingPrepareArgs(tokens);
  if (parsed.invalid !== undefined || parsed.args === null) {
    ctx.ui.notify(`${parsed.invalid === undefined ? "" : `${parsed.invalid}\n`}${READING_PREPARE_USAGE}`, "error");
    return;
  }
  const args = parsed.args;
  resetHelperCancel();

  const source = rt.evidence.getSource(args.sourceId);
  if (source === null) {
    ctx.ui.notify(
      notice("Não encontrei essa fonte nos seus materiais.", technical(`fonte: ${args.sourceId}`)),
      "error",
    );
    return;
  }
  const chapters = rt.evidence.chapters(args.sourceId);
  if (chapters.length === 0) {
    ctx.ui.notify(
      notice(
        "Esta fonte ainda não tem capítulos.",
        action("Propor os capítulos", `/library chapters ${args.sourceId} --auto`),
        technical(`fonte: ${args.sourceId} · uso: /library chapters ${args.sourceId} --set`),
      ),
      "error",
    );
    return;
  }

  const main = chapters.filter((chapter) => !isFrontOrBackMatter(chapter.title));
  const inRange =
    args.chapters === undefined
      ? main
      : main.filter(
          (chapter) => chapter.ord >= (args.chapters?.start ?? 1) && chapter.ord <= (args.chapters?.end ?? chapter.ord),
        );
  const pending = inRange.filter(
    (chapter) =>
      rt.evidence.readingItems({ sourceId: args.sourceId, chapterOrd: chapter.ord, status: "active" }).length === 0,
  );
  if (pending.length === 0) {
    ctx.ui.notify(
      notice("Nenhum capítulo desta fonte está sem perguntas para preparar.", technical(`fonte: ${args.sourceId}`)),
      "info",
    );
    return;
  }

  const resolved = resolveReadingModel(ctx, args.model);
  if (resolved === null) {
    ctx.ui.notify("Nenhum modelo disponível para gerar itens de leitura.", "error");
    return;
  }
  const model = resolved.model;
  const unpricedModel = !hasPrices(model.cost);
  if (unpricedModel && args.maxUsd !== undefined) {
    ctx.ui.notify(
      notice(
        "O modelo configurado ainda não tem preço; --max-usd não pode ser aplicado. Configure o preço em models.json e repita.",
        technical(unpricedModelNotice(model)),
      ),
      "error",
    );
    return;
  }
  if (unpricedModel) warnUnpricedModelOnce(rt, ctx, model);

  const estimate = prepareEstimate(rt, args.sourceId, pending, args.n, model);
  const costText = estimate.costUsd === null ? "" : ` · cerca de US$ ${formatUsd(estimate.costUsd)}`;
  const estimateText = notice(
    `Vou preparar o livro '${args.sourceId}': ${pending.length} ` +
      `${pending.length === 1 ? "capítulo" : "capítulos"} · ~${estimate.calls} chamadas ao modelo${costText}.`,
  );
  ctx.ui.notify(estimateText, "info");
  const confirmed = await ctx.ui.confirm("Preparar o livro?", estimateText);
  if (!confirmed) {
    ctx.ui.notify("Preparação cancelada.", "info");
    return;
  }

  const lockKey = `prepare:${args.sourceId}`;
  if (activeGeneration.has(lockKey)) {
    ctx.ui.notify(`Já estou preparando o livro '${args.sourceId}'; aguarde ou cancele.`, "error");
    return;
  }
  activeGeneration.add(lockKey);
  try {
    let questions = 0;
    let readOnlySpans = 0;
    const reports: string[] = [];
    let stopped = false;
    let cancelled = false;
    const sourceTitle = source.title ?? args.sourceId;

    for (const chapter of pending) {
      if (helperCallsCancelled()) {
        cancelled = true;
        stopped = true;
        break;
      }
      const chapterLock = `${args.sourceId}:${chapter.ord}`;
      if (activeGeneration.has(chapterLock)) {
        ctx.ui.notify(`Já estou gerando perguntas do capítulo ${chapter.ord}; aguarde ou cancele.`, "error");
        stopped = true;
        break;
      }
      const position = main.findIndex((entry) => entry.ord === chapter.ord) + 1;
      activeGeneration.add(chapterLock);
      let outcome: ChapterGenerationOutcome;
      try {
        outcome = await generateChapterItems(
          rt,
          ctx,
          {
            sourceId: args.sourceId,
            chapterOrd: chapter.ord,
            n: args.n,
            ...(args.model === undefined ? {} : { model: args.model }),
            ...(args.maxUsd === undefined ? {} : { maxUsd: args.maxUsd }),
          },
          sourceTitle,
          chapter,
          {
            resolvedModel: model,
            announce: false,
            progress: { index: position > 0 ? position : pending.indexOf(chapter) + 1, total: main.length },
          },
        );
      } finally {
        activeGeneration.delete(chapterLock);
      }

      if (outcome.cancelled || outcome.status === "cancelled") {
        cancelled = true;
        stopped = true;
        break;
      }
      if (outcome.report !== null) {
        reports.push(outcome.reportText);
        questions += outcome.questions;
        readOnlySpans += outcome.remainingUncovered;
      }
      if (outcome.status === "stopped") {
        if (outcome.refusal !== null) {
          ctx.ui.notify(notice(outcome.refusal, "Preparação interrompida."), "error");
        }
        stopped = true;
        break;
      }
      if (outcome.status === "error") {
        if (outcome.message !== null) ctx.ui.notify(outcome.message, "error");
        stopped = true;
        break;
      }
    }

    if (stopped) {
      if (cancelled) {
        ctx.ui.notify(
          "Preparação interrompida. Rode o mesmo comando para continuar do primeiro capítulo sem perguntas.",
          "info",
        );
      }
      return;
    }

    const questionNoun = questions === 1 ? "pergunta" : "perguntas";
    const chapterNoun = pending.length === 1 ? "capítulo" : "capítulos";
    const readOnlyText =
      readOnlySpans > 0
        ? ` ${readOnlySpans} ${readOnlySpans === 1 ? "trecho ficou" : "trechos ficaram"} só para leitura.`
        : "";
    const header = `Livro pronto: ${questions} ${questionNoun} em ${pending.length} ${chapterNoun}.${readOnlyText}`;
    const details = reports.length > 0 ? `\n\nDetalhes técnicos\n${reports.join("\n\n")}` : "";
    ctx.ui.notify(`${header}${details}`, "info");
  } finally {
    activeGeneration.delete(lockKey);
  }
}

async function generateChapterItems(
  rt: LearningOsRuntime,
  ctx: ExtensionCommandContext,
  args: ReadingItemsArgs,
  sourceTitle: string,
  chapter: Chapter,
  options: ChapterGenerationOptions = { announce: true },
): Promise<ChapterGenerationOutcome> {
  const announce = options.announce;
  const progressLabel =
    options.progress === undefined
      ? null
      : `Preparando o livro: capítulo ${options.progress.index} de ${options.progress.total}`;

  const blocks = chapterBlocks(rt.evidence, args.sourceId, chapter);
  if (blocks.length === 0) {
    const message = notice(
      `O capítulo ${chapter.ord} não tem blocos nas páginas ${chapter.startPage}-${chapter.endPage}; nada foi gerado.`,
      technical(`fonte: ${args.sourceId}`),
    );
    if (announce) ctx.ui.notify(message, "error");
    return chapterOutcome({ status: "error", message });
  }
  const figures = chapterFigureList(rt.evidence.listAssets(args.sourceId), chapter);

  const resolved =
    options.resolvedModel === undefined ? resolveReadingModel(ctx, args.model) : { model: options.resolvedModel };
  if (resolved === null) {
    const message = "Nenhum modelo disponível para gerar itens de leitura.";
    if (announce) ctx.ui.notify(message, "error");
    return chapterOutcome({ status: "error", message });
  }
  const model = resolved.model;

  const unpricedModel = !hasPrices(model.cost);
  if (unpricedModel && args.maxUsd !== undefined) {
    const message = notice(
      "O modelo configurado ainda não tem preço; --max-usd não pode ser aplicado. Configure o preço em models.json e repita.",
      technical(unpricedModelNotice(model)),
    );
    if (announce) ctx.ui.notify(message, "error");
    return chapterOutcome({ status: "error", message });
  }
  if (unpricedModel) warnUnpricedModelOnce(rt, ctx, model);

  // S-195 — a chapter beyond 60 % of the context window is generated one page
  // window at a time; each window's candidates still go through the solver.
  const plan = generationPlan(chapter, blocks, args.n, model);
  // S-181 — a long command says what it is about to do before the first call.
  // One generation call per window (plus one possible retry) and one solver
  // call per candidate item.
  const estimatedCalls = plan.windows.length + 1 + args.n;
  if (announce) {
    ctx.ui.notify(
      `Vou gerar ${args.n} item(ns) do capítulo ${chapter.ord} de '${args.sourceId}': ` +
        `~${estimatedCalls} chamadas ao modelo${plan.windowed ? `, em ${plan.windows.length} partes` : ""}.`,
      "info",
    );
  }

  const report: ReadingItemsReport = {
    kept: [],
    discarded: [],
    costUsd: 0,
    unpriced: unpricedModel,
    modelCalls: 0,
    stoppedForBudget: false,
  };
  const modelLabel = `${model.provider}/${model.id}`;
  const currentCategoryState = (): string => categoryState(rt, args.sourceId, chapter.ord);

  if (overCap(args.maxUsd, report.costUsd)) {
    report.stoppedForBudget = true;
    const text = reportText(args.sourceId, chapter, report, null, currentCategoryState(), modelLabel);
    if (announce) ctx.ui.notify(`${text}\nNenhum item foi gravado.`, "error");
    return chapterOutcome({
      status: "stopped",
      report,
      reportText: text,
      stoppedForBudget: true,
      message: `${text}\nNenhum item foi gravado.`,
    });
  }

  const existing = rt.evidence.readingItems({ sourceId: args.sourceId, chapterOrd: chapter.ord });
  const seen = new Set(existing.map((item) => normalizeItemPrompt(item.prompt)));
  const nextIndex = nextItemIndexes(
    args.sourceId,
    chapter.ord,
    existing.map((item) => item.itemId),
  );
  const accepted: { item: GeneratedItem & { promptFigure?: string }; itemId: string }[] = [];
  let refusal: string | null = null;
  let cancelled = false;
  const invalidAnswers: string[] = [];
  const candidates: CandidateItem[] = [];

  for (const [index, window] of plan.windows.entries()) {
    const part = plan.windowed ? ` · parte ${index + 1} de ${plan.windows.length}` : "";
    const label =
      progressLabel === null
        ? `gerando itens · ${args.sourceId} capítulo ${chapter.ord}${part}`
        : `${progressLabel}${part}`;
    const buildPrompt = (count: number): string =>
      `${buildReadingItemsPrompt(sourceTitle, window.chapter, window.blocks, count, DEFAULT_READING_OPTIONS)}\n\n` +
      figurePromptSection(figures);
    const generated = await generateWithRetry(rt, ctx, model, buildPrompt, window.count, {
      label,
      step: { n: report.modelCalls + 1, of: estimatedCalls },
      kind: "generate",
    });
    if ("refused" in generated) {
      refusal = generated.refused;
      cancelled = generated.cancelled === true;
      if (cancelled) report.stoppedForBudget = false;
      else report.stoppedForBudget = true;
      if (announce) notifyRefusal(ctx, generated.refused, report);
      return chapterOutcome({
        status: cancelled ? "cancelled" : "stopped",
        report,
        refusal,
        stoppedForBudget: report.stoppedForBudget,
        cancelled,
        message: notice(generated.refused, "Geração interrompida."),
      });
    }
    report.costUsd += generated.costUsd ?? 0;
    if (generated.costUsd === null) report.unpriced = true;
    report.modelCalls += generated.calls;

    const parsed = parseGeneratedItems(generated.text, DEFAULT_READING_OPTIONS);
    const promptFigures = promptFiguresFromReply(generated.text);
    for (const item of parsed.items) {
      const promptFigure = promptFigures.get(normalizeItemPrompt(item.prompt));
      const candidate = promptFigure === undefined ? item : { ...item, promptFigure };
      candidates.push({ item: candidate, blocks: window.blocks, chapter: window.chapter });
    }
    for (let invalid = 0; invalid < parsed.invalid; invalid += 1) {
      invalidAnswers.push(answerExcerpt(generated.text));
    }
  }

  const acceptCandidates = async (batch: readonly CandidateItem[], limit: number): Promise<Refusal | null> => {
    for (const candidate of batch) {
      if (accepted.length >= limit) break;
      if (overCap(args.maxUsd, report.costUsd)) {
        report.stoppedForBudget = true;
        break;
      }
      const { item } = candidate;
      const itemFigure =
        item.promptFigure === undefined ? undefined : figures.find((figure) => figure.assetId === item.promptFigure);
      if (item.promptFigure !== undefined && itemFigure === undefined) {
        report.discarded.push({ prompt: item.prompt, reason: "invalid_figure", detail: item.promptFigure });
        continue;
      }
      if (itemFigure !== undefined && !figureExists(rt, itemFigure)) {
        report.discarded.push({ prompt: item.prompt, reason: "invalid_figure", detail: itemFigure.assetId });
        continue;
      }
      const itemImage = itemFigure === undefined ? null : figureImage(rt, itemFigure);
      if (itemFigure !== undefined && itemImage === null) {
        report.discarded.push({ prompt: item.prompt, reason: "invalid_figure", detail: itemFigure.assetId });
        continue;
      }

      const citation = citationProblem(item, candidate.blocks, candidate.chapter);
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

      const solved = await completeText(
        rt,
        ctx,
        model,
        itemFigure === undefined
          ? buildReadingSolvePrompt(item, candidate.blocks)
          : `${buildReadingSolvePrompt(item, candidate.blocks)}\nA figura da questão está na imagem anexa.`,
        {
          label: progressLabel ?? "conferindo itens",
          step: { n: report.modelCalls + 1, of: estimatedCalls },
          kind: "solve",
        },
        itemFigure === undefined ? {} : { image: itemImage },
      );
      if ("refused" in solved) {
        if (solved.cancelled === true) report.stoppedForBudget = false;
        else report.stoppedForBudget = true;
        return solved;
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
    return null;
  };

  const initialRefusal = await acceptCandidates(candidates, args.n);
  if (initialRefusal !== null) {
    refusal = initialRefusal.refused;
    cancelled = initialRefusal.cancelled === true;
  }

  let storedCount = 0;
  const storeAccepted = (
    entries: readonly { item: GeneratedItem & { promptFigure?: string }; itemId: string }[],
  ): string | null => {
    if (entries.length === 0) return null;
    const inputs: ReadingItemInput[] = entries.map(({ item, itemId }) => ({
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
      ...(item.promptFigure === undefined ? {} : { promptFigure: item.promptFigure }),
    }));
    try {
      rt.evidence.addReadingItems(inputs);
    } catch (error) {
      return notice("Não consegui gravar os itens.", technical(messageOf(error)));
    }
    for (const { itemId, item } of entries) {
      report.kept.push({
        itemId,
        prompt: item.prompt,
        ...(item.promptFigure === undefined ? {} : { promptFigure: item.promptFigure }),
      });
    }
    return null;
  };

  if (accepted.length > 0) {
    const error = storeAccepted(accepted);
    if (error !== null) {
      if (announce) ctx.ui.notify(error, "error");
      return chapterOutcome({ status: "error", report, refusal, cancelled, message: error });
    }
    storedCount = accepted.length;
  }

  const textPages = new Set<number>();
  for (const block of blocks) {
    if (block.text.trim() !== "") textPages.add(block.page);
  }
  let remainingUncovered = uncoveredSpans(
    chapter,
    activeChapterItems(rt.evidence, args.sourceId, chapter.ord),
    textPages,
  );

  if ((accepted.length > 0 || progressLabel !== null) && !cancelled && !report.stoppedForBudget && refusal === null) {
    const spans: UncoveredSpan[] = [...remainingUncovered];
    for (const span of spans) {
      if (cancelled || report.stoppedForBudget) break;
      if (overCap(args.maxUsd, report.costUsd)) {
        report.stoppedForBudget = true;
        break;
      }
      if (helperCallsCancelled()) {
        cancelled = true;
        break;
      }
      const spanBlocks = blocks.filter(
        (block) => block.page >= span.startPage && block.page <= span.endPage && block.text.trim() !== "",
      );
      if (spanBlocks.length === 0) continue;
      const spanChapter: Chapter = { ...chapter, startPage: span.startPage, endPage: span.endPage };
      const spanLabelBase = progressLabel ?? `gerando itens · ${args.sourceId} capítulo ${chapter.ord}`;
      const label = `${spanLabelBase} · trecho p. ${span.startPage}-${span.endPage}`;
      const buildPrompt = (count: number): string =>
        `${buildReadingItemsPrompt(sourceTitle, spanChapter, spanBlocks, count, DEFAULT_READING_OPTIONS)}\n\n` +
        figurePromptSection(figures);
      const generated = await generateWithRetry(rt, ctx, model, buildPrompt, SPAN_COVERAGE_ITEMS, {
        label,
        step: { n: report.modelCalls + 1, of: estimatedCalls },
        kind: "generate",
      });
      if ("refused" in generated) {
        refusal = generated.refused;
        cancelled = generated.cancelled === true;
        if (!cancelled) report.stoppedForBudget = true;
        break;
      }
      report.costUsd += generated.costUsd ?? 0;
      if (generated.costUsd === null) report.unpriced = true;
      report.modelCalls += generated.calls;

      const parsed = parseGeneratedItems(generated.text, DEFAULT_READING_OPTIONS);
      const promptFigures = promptFiguresFromReply(generated.text);
      const spanCandidates: CandidateItem[] = [];
      for (const item of parsed.items) {
        const promptFigure = promptFigures.get(normalizeItemPrompt(item.prompt));
        const candidate = promptFigure === undefined ? item : { ...item, promptFigure };
        spanCandidates.push({ item: candidate, blocks: spanBlocks, chapter: spanChapter });
      }
      for (let invalid = 0; invalid < parsed.invalid; invalid += 1) {
        invalidAnswers.push(answerExcerpt(generated.text));
      }
      if (spanCandidates.length > 0) {
        const spanRefusal = await acceptCandidates(spanCandidates, accepted.length + 1);
        if (spanRefusal !== null) {
          refusal = spanRefusal.refused;
          cancelled = spanRefusal.cancelled === true;
          break;
        }
        const newly = accepted.slice(storedCount);
        if (newly.length > 0) {
          const error = storeAccepted(newly);
          if (error !== null) {
            if (announce) ctx.ui.notify(error, "error");
            return chapterOutcome({ status: "error", report, refusal, cancelled, message: error });
          }
          storedCount = accepted.length;
        }
      }
    }
  }

  for (const detail of invalidAnswers) {
    report.discarded.push({
      prompt: "(resposta ilegível)",
      reason: "invalid",
      detail: `resposta: ${detail}`,
    });
  }

  remainingUncovered = uncoveredSpans(chapter, activeChapterItems(rt.evidence, args.sourceId, chapter.ord), textPages);

  const baseStatus: ChapterGenerationOutcome["status"] = cancelled
    ? "cancelled"
    : report.stoppedForBudget
      ? "stopped"
      : accepted.length === 0
        ? "empty"
        : "ok";

  if (accepted.length === 0) {
    const text = reportText(args.sourceId, chapter, report, refusal, currentCategoryState(), modelLabel);
    if (announce) ctx.ui.notify(`${text}\nNenhum item foi gravado.`, "error");
    return chapterOutcome({
      status: baseStatus,
      report,
      reportText: text,
      refusal,
      stoppedForBudget: report.stoppedForBudget,
      cancelled,
      questions: report.kept.length,
      remainingUncovered: remainingUncovered.length,
      message: `${text}\nNenhum item foi gravado.`,
    });
  }

  const chapterItems = activeChapterItems(rt.evidence, args.sourceId, chapter.ord);
  try {
    writeChapterOverlay(rt, args.sourceId, sourceTitle, chapter, chapterItems);
  } catch (error) {
    const text =
      `${reportText(args.sourceId, chapter, report, refusal, currentCategoryState(), modelLabel)}\n` +
      `Os itens foram gravados, mas o overlay de alvos não (${messageOf(error)}).`;
    if (announce) ctx.ui.notify(text, "error");
    return chapterOutcome({
      status: "error",
      report,
      reportText: text,
      refusal,
      stoppedForBudget: report.stoppedForBudget,
      cancelled,
      questions: report.kept.length,
      remainingUncovered: remainingUncovered.length,
      message: text,
    });
  }

  const text = reportText(args.sourceId, chapter, report, refusal, currentCategoryState(), modelLabel);
  if (announce) ctx.ui.notify(text, "info");
  return chapterOutcome({
    status: baseStatus,
    report,
    reportText: text,
    refusal,
    stoppedForBudget: report.stoppedForBudget,
    cancelled,
    questions: report.kept.length,
    remainingUncovered: remainingUncovered.length,
  });
}

/**
 * S-195 — one generation call, with the single cut retry: more tokens (capped
 * at the model) and half the items. The first attempt's cost is kept even when
 * the retry succeeds or refuses.
 */
async function generateWithRetry(
  rt: LearningOsRuntime,
  ctx: ExtensionCommandContext,
  model: Model,
  buildPrompt: (count: number) => string,
  count: number,
  call: { label: string; step: { n: number; of: number }; kind: HelperCallKind },
): Promise<{ text: string; costUsd: number | null; calls: number } | Refusal> {
  let costUsd: number | null = 0;
  let calls = 0;

  const first = await completeText(rt, ctx, model, buildPrompt(count), call, {
    maxTokens: generationStartTokens(model),
  });
  calls += 1;
  if ("refused" in first) return first;
  costUsd = addCost(costUsd, first.costUsd);
  if (!("cut" in first)) return { text: first.text, costUsd, calls };

  const retry = await completeText(
    rt,
    ctx,
    model,
    buildPrompt(Math.max(1, Math.floor(count / 2))),
    { ...call, step: { n: call.step.n + calls, of: call.step.of } },
    { maxTokens: retryMaxTokens(model, { maxTokens: generationStartTokens(model) }) },
  );
  calls += 1;
  if ("refused" in retry) return retry;
  costUsd = addCost(costUsd, retry.costUsd);
  if ("cut" in retry) return { refused: HELPER_CUT_MESSAGE };
  return { text: retry.text, costUsd, calls };
}

function addCost(left: number | null, right: number | null): number | null {
  if (left === null || right === null) return null;
  return left + right;
}

/**
 * S-195 — the page windows of a large chapter. Under 60 % of the model's
 * context window the whole chapter stays one window; above it, each window is
 * at most 15 pages and every window gets a share of the requested items.
 */
function generationPlan(
  chapter: Chapter,
  blocks: readonly ChapterBlock[],
  count: number,
  model: Model,
): GenerationPlan {
  const characters = blocks.reduce((total, block) => total + block.text.length, 0);
  const contextWindow = typeof model.contextWindow === "number" && model.contextWindow > 0 ? model.contextWindow : 0;
  const threshold = contextWindow * CONTEXT_SHARE * CONTEXT_CHARACTERS_PER_TOKEN;
  if (contextWindow === 0 || characters <= threshold) {
    return { windows: [{ chapter, blocks: [...blocks], count }], windowed: false };
  }

  const windows: ChapterWindow[] = [];
  const lastPage = Math.max(chapter.endPage, chapter.startPage, ...blocks.map((block) => block.page));
  for (let start = chapter.startPage; start <= lastPage; start += MAX_WINDOW_PAGES) {
    const end = Math.min(lastPage, start + MAX_WINDOW_PAGES - 1);
    const pageBlocks = blocks.filter((block) => block.page >= start && block.page <= end);
    if (pageBlocks.length === 0) continue;
    windows.push({
      chapter: {
        ...chapter,
        title: `${chapter.title} (p. ${start}-${end})`,
        startPage: start,
        endPage: end,
      },
      blocks: pageBlocks,
      count: 1,
    });
  }
  if (windows.length === 0) return { windows: [{ chapter, blocks: [...blocks], count }], windowed: false };

  const perWindow = Math.max(1, Math.ceil(count / windows.length));
  for (const window of windows) window.count = perWindow;
  return { windows, windowed: windows.length > 1 };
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
  limits: { maxTokens?: number | undefined; image?: { data: string; mimeType: string } | null } = {},
): Promise<Completion | CutCompletion | Refusal> {
  const decision = checkBudget(rt, "other");
  if (!decision.allowed) return { refused: refusalNotice(decision) };

  const content = limits.image
    ? [
        { type: "image", data: limits.image.data, mimeType: limits.image.mimeType },
        { type: "text", text: prompt },
      ]
    : prompt;

  try {
    const message = await completeWithLimits(
      ctx,
      model,
      {
        messages: [{ role: "user", content, timestamp: Date.now() }],
        ...(limits.maxTokens === undefined ? {} : { maxTokens: limits.maxTokens }),
      } as Parameters<ExtensionCommandContext["modelRegistry"]["complete"]>[1],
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
    const outcome = messageOutcome(message);
    if (outcome.kind === "refused") return { refused: outcome.reason };
    if (outcome.kind === "length") return { cut: true, text: outcome.text, costUsd };
    return { text: outcome.text, costUsd };
  } catch (error) {
    if (error instanceof HelperCancelled) {
      return { refused: "a chamada ao modelo foi cancelada", cancelled: true };
    }
    return { refused: `a chamada ao modelo falhou: ${messageOf(error)}` };
  }
}

function overCap(maxUsd: number | undefined, costUsd: number): boolean {
  return maxUsd !== undefined && costUsd >= maxUsd;
}

function notifyRefusal(ctx: ExtensionCommandContext, refusal: string, report: ReadingItemsReport): void {
  report.stoppedForBudget = true;
  ctx.ui.notify(notice(refusal, "Geração interrompida."), "error");
}

function reportText(
  sourceId: string,
  chapter: Chapter,
  report: ReadingItemsReport,
  refusal: string | null,
  categoryLine: string,
  modelLabel: string,
): string {
  const reasons = new Map<string, number>();
  for (const discarded of report.discarded) {
    reasons.set(discarded.reason, (reasons.get(discarded.reason) ?? 0) + 1);
  }
  const summary = [...reasons.entries()].map(([reason, count]) => `${reason}: ${count}`).join(" · ") || "—";

  const cost = report.unpriced
    ? "custo desconhecido (modelo sem preço em models.json)"
    : `custo US$ ${formatUsd(report.costUsd)}`;
  const lines = [
    `${report.kept.length} item(ns) mantido(s) no capítulo ${chapter.ord} de '${sourceId}' · ` +
      `capítulo: '${chapter.title}' · modelo ${modelLabel} · ${cost}`,
    `Descartados: ${summary}`,
  ];
  for (const kept of report.kept) lines.push(`+ ${kept.itemId}: ${kept.prompt}`);
  for (const discarded of report.discarded) {
    lines.push(
      `- ${discarded.prompt} — ${discarded.reason}${discarded.detail === undefined ? "" : ` (${discarded.detail})`}`,
    );
  }
  if (refusal !== null) lines.push(refusal);
  if (report.stoppedForBudget) {
    lines.push("Parou no limite de orçamento; os itens já validados foram guardados.");
  }
  lines.push(categoryLine);
  return lines.join("\n");
}

function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}
