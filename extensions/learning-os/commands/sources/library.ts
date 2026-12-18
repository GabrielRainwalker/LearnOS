/**
 * `/library` (S-59): import a PDF as a source corpus, or list the sources.
 *
 * Import never reveals text: it notifies page and block counts only. The
 * corpus itself is hidden and served by `source_read` according to the phase
 * the harness already owns. Import and listing are allowed in any phase.
 *
 * S-61 adds `/library figures <sourceId>`: ids, ADR-009 class labels and
 * locators only — never the image, in any phase.
 *
 * S-84 adds `/library classify <sourceId>`: the extraction helper proposes
 * catalog targets, which stay pending in the evidence store. `--model <p/m>`
 * stores the helper's model (setting `helper.classify`).
 *
 * S-85 adds `/library review <sourceId>`: the learner approves, edits or
 * rejects each pending proposal, one at a time.
 *
 * S-137 adds `/library chapters <fonte> [--auto | --set "1|título|1-18" …]`:
 * the chapter list is page-range metadata of the source, proposed from the PDF
 * outline or the table of contents, or set by hand, and never a copy of the PDF.
 *
 * S-139 adds `/library items <fonte> --chapter <n>`: the chapter's blocks go to
 * a helper as quoted data, every proposed item is checked (citation, give-away,
 * independent solve) and only the kept ones reach the EvidenceStore and the
 * reading overlay. The chapter text never enters the tutor's context.
 *
 * S-188 adds `/library reextract <fonte>`: the blocks are rebuilt from the PDF
 * with the bbox extractor (margin notes separated, hyphenation joined, controls
 * removed). An item whose quotes still match keeps its id; an item whose quote
 * no longer matches is listed for review and is never deleted.
 *
 * S-233 adds `/library chapters <fonte> --prune`: front and back matter chapters
 * left over from an old outline are removed after confirmation, their reading
 * items are retired (never deleted) and attempts stay untouched. No model call.
 *
 * S-242 adds `/library cover <fonte> page <n>` and `/library cover <fonte> simple`:
 * the per-material cover choice (`cover:<sourceId>` in the learner settings),
 * validated against the material's page count. The cover route and the shelf
 * read it.
 */
import { existsSync, writeFileSync } from "node:fs";
import { basename, join, resolve } from "node:path";

import type { ExtensionCommandContext } from "@earendil-works/pi-coding-agent";

import { isFrontOrBackMatter } from "../../../../src/core/chapters.ts";
import { type Chapter, parseChapterSpec, validateChapters } from "../../../../src/ingestion/chapters.ts";
import { type ImportReport, importPdf } from "../../../../src/ingestion/pdf-import.ts";
import { reconcileReadingItems } from "../../../../src/ingestion/pdf-layout.ts";
import { blocksFromExtraction, type ExtractedBlocks } from "../../../../src/ingestion/pdf-text.ts";
import { pdfPageCount, pdfToBboxLayout, pdfToText } from "../../../../src/ingestion/poppler.ts";
import { loadSourceCorpus } from "../../../../src/ingestion/source-pages.ts";
import type { FigureAsset, SqliteEvidenceStore } from "../../../../src/state/evidence-store.ts";
import { proposeChapters } from "../../chapters-helper.ts";
import { classifySource, parseHelperModel, writeHelperModel } from "../../classify-helper.ts";
import {
  READING_ITEMS_USAGE,
  READING_PREPARE_USAGE,
  runLibraryPrepare,
  runReadingItems,
} from "../../reading-generate.ts";
import type { LearningOsRuntime } from "../../runtime.ts";
import { formatFigureLines } from "./figure.ts";
import { handleReview, REVIEW_USAGE } from "./review.ts";

export const LIBRARY_COMMAND = "library";

export interface SourceSummary {
  sourceId: string;
  title?: string;
  edition?: string;
  pages?: number;
  blocks: number;
}

/** The data `/library` shows: metadata and counts, never source text. */
export function summarizeSources(store: SqliteEvidenceStore): SourceSummary[] {
  return store.listSources().map((source) => ({
    sourceId: source.sourceId,
    ...(source.title === undefined ? {} : { title: source.title }),
    ...(source.edition === undefined ? {} : { edition: source.edition }),
    ...(source.pages === undefined ? {} : { pages: source.pages }),
    blocks: store.listBlocks(source.sourceId).length,
  }));
}

export function formatSourceLines(summaries: readonly SourceSummary[]): string[] {
  return summaries.map(
    (source) =>
      `${source.sourceId} · título: ${source.title ?? "—"} · edição: ${source.edition ?? "—"} · ` +
      `${source.pages ?? "?"} páginas · ${source.blocks} blocos`,
  );
}

/** The figures of one source, as `/library figures` shows them. */
export function listSourceFigures(store: SqliteEvidenceStore, sourceId: string): FigureAsset[] {
  return store.listAssets(sourceId);
}

export function formatFigureList(assets: readonly FigureAsset[]): string {
  return assets.length > 0 ? formatFigureLines(assets).join("\n") : "Nenhuma figura nesta fonte.";
}

/** `/library chapters` prints `ord · título · página inicial-final · origem`. */
export function formatChapterLines(chapters: readonly Chapter[]): string[] {
  return chapters.map(
    (chapter) => `${chapter.ord} · ${chapter.title} · p. ${chapter.startPage}-${chapter.endPage} · ${chapter.origin}`,
  );
}

/** S-198 — the title of the chapter editor dialog. */
export const CHAPTERS_EDITOR_TITLE = "Capítulos desta fonte";

/**
 * S-198 — one `--set` line per proposed chapter. Front and back matter is
 * commented out, exactly as the S-194 outline list starts those entries
 * unchecked; the learner may uncomment one before saving.
 */
export function chapterEditorText(chapters: readonly Chapter[]): string {
  return chapters
    .map((chapter) => {
      const title = String(chapter.title ?? "")
        .replaceAll("|", " ")
        .replaceAll(/\s+/gu, " ")
        .trim();
      const spec = `${chapter.ord}|${title}|${chapter.startPage}-${chapter.endPage}`;
      return isFrontOrBackMatter(title) ? `# ${spec}` : spec;
    })
    .join("\n");
}

/** The result of reading an edited chapter list; `invalid` names the bad lines. */
export interface ChapterEditorParse {
  chapters: Omit<Chapter, "origin">[];
  invalid: string[];
}

/**
 * S-198 — reads the editor's text: blank and `#` lines are skipped, every other
 * line is one `parseChapterSpec`, and the order numbers are renumbered from 1.
 * Nothing is invented: a malformed line makes the whole save fail.
 */
export function parseChapterEditor(text: string): ChapterEditorParse {
  const parsed: Omit<Chapter, "origin">[] = [];
  const invalid: string[] = [];
  for (const raw of text.split(/\r?\n/u)) {
    const line = raw.trim();
    if (line === "" || line.startsWith("#")) continue;
    const chapter = parseChapterSpec(line);
    if (chapter === null) invalid.push(line);
    else parsed.push(chapter);
  }
  return {
    chapters: parsed.map((chapter, index) => ({ ...chapter, ord: index + 1 })),
    invalid,
  };
}

/** S-198 — the UI surface the chapter editor and import title need. */
interface EditorUi {
  editor?(title: string, text: string): Promise<string | null> | string | null;
  input?(title: string, prefill?: string): Promise<string | null> | string | null;
}

/**
 * S-198 — asks for the chapter list with `ctx.ui.editor` and returns the
 * chapters to save, or `null` when the editor was cancelled, the text had a
 * malformed line or nothing was left checked. A host without `editor` keeps the
 * S-137 confirm so the terminal/runtime path never regresses.
 */
export async function askChapterEditor(
  ctx: ExtensionCommandContext,
  chapters: readonly Chapter[],
): Promise<Chapter[] | null> {
  const ui = ctx.ui as ExtensionCommandContext["ui"] & EditorUi;
  if (ctx.hasUI !== false && typeof ui.editor === "function") {
    const text = await ui.editor(CHAPTERS_EDITOR_TITLE, chapterEditorText(chapters));
    if (text === null || text === undefined) return null;
    const parsed = parseChapterEditor(text);
    if (parsed.invalid.length > 0) {
      ctx.ui.notify(
        `Especificação inválida: '${parsed.invalid[0]}'. Use "n|título|página inicial-página final".`,
        "error",
      );
      return null;
    }
    if (parsed.chapters.length === 0) {
      ctx.ui.notify("Nenhum capítulo selecionado; nada foi salvo.", "info");
      return null;
    }
    const origin = chapters[0]?.origin ?? "manual";
    return parsed.chapters.map((chapter) => ({ ...chapter, origin }));
  }

  const list = formatChapterLines(chapters).join("\n");
  const confirmed = await ctx.ui.confirm("Salvar os capítulos desta fonte?", list);
  return confirmed ? [...chapters] : null;
}

/**
 * S-198 — the title a dropped file suggests: the inbox name without its
 * `yyyymmdd-hhmmss-` prefix and extension, with the sanitised hyphens read
 * back as spaces. The learner edits it in the S-180 input dialog.
 */
export function titleFromImportPath(path: string): string {
  return basename(path)
    .replace(/^\d{8}-\d{6}-/u, "")
    .replace(/\.[^.]+$/u, "")
    .replaceAll(/[-_]+/gu, " ")
    .trim();
}

/**
 * S-198 — asks for the source title before an import without `--title`.
 * Returns `null` when the learner cancels, `undefined` when there is no title
 * to apply, and the trimmed title otherwise.
 */
export async function askImportTitle(ctx: ExtensionCommandContext, path: string): Promise<string | null | undefined> {
  const ui = ctx.ui as ExtensionCommandContext["ui"] & EditorUi;
  if (ctx.hasUI === false || typeof ui.input !== "function") return undefined;
  const value = await ui.input("Título da fonte", titleFromImportPath(path));
  if (value === null || value === undefined) return null;
  const title = String(value).trim();
  return title === "" ? undefined : title;
}

export function register(rt: LearningOsRuntime): void {
  rt.pi.registerCommand("library", {
    description:
      "Importa um PDF como fonte (blocos verbatim, páginas e hash), lista as fontes, " +
      "lista as figuras de uma fonte, classifica uma fonte em propostas pendentes, " +
      "revê essas propostas uma a uma, define os capítulos de uma fonte, gera os itens " +
      "de um capítulo, prepara o livro inteiro ou reextrai o texto de uma fonte já importada: " +
      '/library [import <arquivo.pdf> [--id x] [--title "..."] [--edition "..."]] | ' +
      "/library figures <fonte> | /library classify <fonte> [--model <provedor/modelo>] | " +
      "/library review <fonte> [approve | reject [motivo] | edit <campo> <valor>] | " +
      '/library chapters <fonte> [--auto | --set "1|título|1-18" ... | --prune] | ' +
      "/library items <fonte> --chapter <n> [--n 12] [--model <provedor/modelo>] [--max-usd 1] | " +
      "/library prepare <fonte> [--chapters 3-7] [--n 12] [--model <provedor/modelo>] [--max-usd 1] | " +
      "/library reextract <fonte> | /library cover <fonte> page <n> | /library cover <fonte> simple",
    handler: async (args, ctx) => {
      const tokens = tokenize(args ?? "");
      if (tokens.length === 0) {
        const lines = formatSourceLines(summarizeSources(rt.evidence));
        ctx.ui.notify(lines.length > 0 ? lines.join("\n") : "Nenhuma fonte importada.", "info");
        return;
      }

      const [subcommand, ...rest] = tokens;
      if (subcommand === "classify") {
        await handleClassify(rt, ctx, rest);
        return;
      }
      if (subcommand === "review") {
        handleReview(rt, ctx, rest);
        return;
      }
      if (subcommand === "chapters") {
        await handleChapters(rt, ctx, rest);
        return;
      }
      if (subcommand === "items") {
        await runReadingItems(rt, ctx, rest);
        return;
      }
      if (subcommand === "prepare") {
        await runLibraryPrepare(rt, ctx, rest);
        return;
      }
      if (subcommand === "reextract") {
        handleReextract(rt, ctx, rest);
        return;
      }
      if (subcommand === "cover") {
        handleCover(rt, ctx, rest);
        return;
      }
      if (subcommand === "figures") {
        const sourceId = rest[0];
        if (!sourceId) {
          ctx.ui.notify(USAGE, "error");
          return;
        }
        ctx.ui.notify(formatFigureList(listSourceFigures(rt.evidence, sourceId)), "info");
        return;
      }
      if (subcommand !== "import") {
        ctx.ui.notify(USAGE, "error");
        return;
      }

      const parsed = parseImportArgs(rest);
      if (parsed.path === null) {
        ctx.ui.notify(USAGE, "error");
        return;
      }
      if (parsed.invalid !== undefined) {
        ctx.ui.notify(`Opção inválida: ${parsed.invalid}\n${USAGE}`, "error");
        return;
      }

      // S-198 — the web drops a file without typing a command. The title is
      // asked here, prefilled from the file name, in the same S-180 input
      // dialog the rest of the page uses. Without a UI (runtime/tests) the
      // import proceeds exactly as before.
      const title = parsed.title ?? (await askImportTitle(ctx, parsed.path));
      if (title === null) {
        ctx.ui.notify("Importação cancelada.", "info");
        return;
      }

      try {
        const report = importPdf(
          resolve(parsed.path),
          rt.paths.sourcesDir,
          rt.evidence,
          {
            ...(parsed.sourceId === undefined ? {} : { sourceId: parsed.sourceId }),
            ...(parsed.edition === undefined ? {} : { edition: parsed.edition }),
            ...(title === undefined ? {} : { title }),
          },
          rt.paths.figuresDir,
        );
        ctx.ui.notify(reportMessage(report), "info");
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error);
        ctx.ui.notify(`Learning_OS: ${message}`, "error");
      }
    },
  });
}

const USAGE =
  'Uso: /library import <arquivo.pdf> [--id x] [--title "..."] [--edition "..."] | ' +
  "/library figures <fonte> | /library classify <fonte> [--model <provedor/modelo>] | " +
  '/library chapters <fonte> [--auto | --set "1|título|1-18" ... | --prune] | ' +
  "/library prepare <fonte> [--chapters 3-7] | " +
  "/library reextract <fonte> | /library cover <fonte> page <n> | /library cover <fonte> simple — " +
  "ou /library para listar as fontes.\n" +
  REVIEW_USAGE +
  `\n${READING_ITEMS_USAGE}\n${READING_PREPARE_USAGE}`;

/**
 * S-242 — `/library cover <fonte> page <n>` or `simple`. The page is checked
 * against the imported page count (or `pdfinfo` when the metadata is absent);
 * an out-of-range page is refused and the previous choice stays.
 */
function handleCover(rt: LearningOsRuntime, ctx: ExtensionCommandContext, tokens: readonly string[]): void {
  const [sourceId, mode, pageToken, ...extra] = tokens;
  if (sourceId === undefined) {
    ctx.ui.notify(USAGE, "error");
    return;
  }
  const source = rt.evidence.getSource(sourceId);
  if (!source) {
    ctx.ui.notify(`fonte '${sourceId}' não encontrada no acervo.`, "error");
    return;
  }

  if (mode === "simple" && pageToken === undefined && extra.length === 0) {
    rt.store.setCoverChoice(sourceId, "simple");
    ctx.ui.notify(`Capa de '${sourceId}' definida: capa simples.`, "info");
    return;
  }

  if (mode === "page" && pageToken !== undefined && extra.length === 0) {
    const page = Number(pageToken);
    const pageCount = sourcePageCount(rt, sourceId, source.pages, []);
    if (!Number.isInteger(page) || page < 1 || page > pageCount) {
      ctx.ui.notify(`Página fora do material '${sourceId}': ${pageToken} (1-${pageCount}).`, "error");
      return;
    }
    rt.store.setCoverChoice(sourceId, `page:${page}`);
    ctx.ui.notify(`Capa de '${sourceId}' definida: página ${page}.`, "info");
    return;
  }

  ctx.ui.notify(USAGE, "error");
}

/**
 * `/library classify`: without `--model` it uses the stored setting; without a
 * stored setting it explains how to set one and makes no call. The helper does
 * the rest (closed-source refusal, budget, chunks, proposals).
 */
async function handleClassify(
  rt: LearningOsRuntime,
  ctx: ExtensionCommandContext,
  tokens: readonly string[],
): Promise<void> {
  let sourceId: string | undefined;
  let model: string | undefined;

  for (let index = 0; index < tokens.length; index++) {
    const token = tokens[index];
    if (token === undefined) continue;
    if (token === "--model") {
      const value = tokens[index + 1];
      if (value === undefined) {
        ctx.ui.notify(USAGE, "error");
        return;
      }
      index += 1;
      model = value;
      continue;
    }
    if (token.startsWith("--")) {
      ctx.ui.notify(`Opção inválida: ${token}\n${USAGE}`, "error");
      return;
    }
    if (sourceId !== undefined) {
      ctx.ui.notify(USAGE, "error");
      return;
    }
    sourceId = token;
  }

  if (model !== undefined) {
    if (parseHelperModel(model) === null) {
      ctx.ui.notify(`Modelo inválido: '${model}'. Use <provedor/modelo>.\n${USAGE}`, "error");
      return;
    }
    writeHelperModel(rt.paths.learnerDb, model);
    if (sourceId === undefined) {
      ctx.ui.notify(`Modelo do helper de classificação definido: ${model}. Use /library classify <fonte>.`, "info");
      return;
    }
  }

  if (sourceId === undefined) {
    ctx.ui.notify(USAGE, "error");
    return;
  }

  const result = await classifySource(rt, ctx, sourceId);
  ctx.ui.notify(result.message, result.kind === "ok" ? "info" : "error");
}

/**
 * `/library chapters <fonte>` shows the list; `--auto` proposes it from the PDF
 * outline or the table of contents and asks before saving; `--set` replaces it
 * by hand in one transaction; `--prune` removes front/back matter chapters
 * after an S-180 confirm. The list is outline metadata: it is readable whether
 * the source is open or closed and carries no source text.
 */
async function handleChapters(
  rt: LearningOsRuntime,
  ctx: ExtensionCommandContext,
  tokens: readonly string[],
): Promise<void> {
  let sourceId: string | undefined;
  let auto = false;
  let manual = false;
  let prune = false;
  const specs: string[] = [];

  for (let index = 0; index < tokens.length; index++) {
    const token = tokens[index];
    if (token === undefined) continue;
    if (token === "--auto") {
      auto = true;
      continue;
    }
    if (token === "--prune") {
      prune = true;
      continue;
    }
    if (token === "--set") {
      manual = true;
      specs.push(...tokens.slice(index + 1));
      break;
    }
    if (token.startsWith("--")) {
      ctx.ui.notify(`Opção inválida: ${token}\n${USAGE}`, "error");
      return;
    }
    if (sourceId !== undefined) {
      ctx.ui.notify(USAGE, "error");
      return;
    }
    sourceId = token;
  }

  const modes = [auto, manual, prune].filter(Boolean).length;
  if (sourceId === undefined || modes > 1) {
    ctx.ui.notify(USAGE, "error");
    return;
  }

  const source = rt.evidence.getSource(sourceId);
  if (!source) {
    ctx.ui.notify(`fonte '${sourceId}' não encontrada no acervo.`, "error");
    return;
  }

  if (manual) {
    applyManualChapters(rt, ctx, sourceId, source.pages, specs);
    return;
  }

  if (auto) {
    await applyProposedChapters(rt, ctx, sourceId);
    return;
  }

  if (prune) {
    await applyPrunedChapters(rt, ctx, sourceId);
    return;
  }

  const chapters = rt.evidence.chapters(sourceId);
  ctx.ui.notify(
    chapters.length > 0 ? formatChapterLines(chapters).join("\n") : "Nenhum capítulo registrado nesta fonte.",
    "info",
  );
}

/**
 * S-233 — removes front/back matter chapters after an S-180 confirm and retires
 * their active reading items. Chapter rows keep their `ord` because reading
 * items and generated targets are keyed by it; `removeChapters` deletes exactly
 * the selected rows and retires their items in one transaction, leaving every
 * other `ord` untouched. Attempts and history are never touched, and there is
 * no model call.
 */
async function applyPrunedChapters(
  rt: LearningOsRuntime,
  ctx: ExtensionCommandContext,
  sourceId: string,
): Promise<void> {
  const chapters = rt.evidence.chapters(sourceId);
  const matter = chapters.filter((chapter) => isFrontOrBackMatter(chapter.title));
  if (matter.length === 0) {
    ctx.ui.notify("Nenhuma seção de sumário ou índice nesta fonte.", "info");
    return;
  }

  const matterOrds = new Set(matter.map((chapter) => chapter.ord));
  const activeItems = rt.evidence
    .readingItems({ sourceId, status: "active" })
    .filter((item) => matterOrds.has(item.chapterOrd));
  const itemCounts = new Map<number, number>();
  for (const item of activeItems) {
    itemCounts.set(item.chapterOrd, (itemCounts.get(item.chapterOrd) ?? 0) + 1);
  }

  const lines = matter.map((chapter) => {
    const count = itemCounts.get(chapter.ord) ?? 0;
    return `${chapter.ord} · ${chapter.title} · ${count} ${count === 1 ? "pergunta" : "perguntas"}`;
  });
  const summary =
    `remover ${matter.length} ${matter.length === 1 ? "seção" : "seções"} de sumário/índice ` +
    `(${activeItems.length} ${activeItems.length === 1 ? "pergunta será aposentada" : "perguntas serão aposentadas"})`;
  const confirmed = await ctx.ui.confirm("Limpar seções de sumário e índice?", [...lines, summary].join("\n"));
  if (!confirmed) {
    ctx.ui.notify("Limpeza de seções cancelada.", "info");
    return;
  }

  try {
    const result = rt.evidence.removeChapters(
      sourceId,
      matter.map((chapter) => chapter.ord),
    );
    ctx.ui.notify(
      `Seções removidas: ${result.chaptersRemoved}. Perguntas aposentadas: ${result.itemsRetired}.`,
      "info",
    );
  } catch (error) {
    ctx.ui.notify(`Learning_OS: ${errorMessage(error)}`, "error");
  }
}

/** `--set`: parse, sort by `ord`, validate against the page count, replace once. */
function applyManualChapters(
  rt: LearningOsRuntime,
  ctx: ExtensionCommandContext,
  sourceId: string,
  pages: number | undefined,
  specs: readonly string[],
): void {
  if (specs.length === 0) {
    ctx.ui.notify(USAGE, "error");
    return;
  }

  const parsed: Omit<Chapter, "origin">[] = [];
  for (const spec of specs) {
    const chapter = parseChapterSpec(spec);
    if (chapter === null) {
      ctx.ui.notify(`Especificação inválida: '${spec}'. Use "n|título|página inicial-página final".`, "error");
      return;
    }
    parsed.push(chapter);
  }

  const chapters: Chapter[] = parsed
    .sort((left, right) => left.ord - right.ord)
    .map((chapter) => ({ ...chapter, origin: "manual" }));
  const pageCount = sourcePageCount(rt, sourceId, pages, chapters);
  const problems = validateChapters(chapters, pageCount);
  if (problems.length > 0) {
    ctx.ui.notify(`Lista de capítulos inválida:\n- ${problems.join("\n- ")}`, "error");
    return;
  }

  saveChapters(rt, ctx, sourceId, chapters, `Capítulos de '${sourceId}' definidos: ${chapters.length}.`);
}

/** `--auto`: show the proposal, ask with the chapter editor, then store it. */
async function applyProposedChapters(
  rt: LearningOsRuntime,
  ctx: ExtensionCommandContext,
  sourceId: string,
): Promise<void> {
  const result = await proposeChapters(rt, ctx, sourceId);
  if (result.kind !== "outline" && result.kind !== "proposal") {
    ctx.ui.notify(result.message, "error");
    return;
  }

  // S-198 — the same editor in the terminal and in the web: one line per
  // chapter, front/back matter commented out. Cancelling or emptying it saves
  // nothing; the store keeps the previous list.
  const chapters = await askChapterEditor(ctx, result.chapters);
  if (chapters === null) {
    ctx.ui.notify("Capítulos não salvos.", "info");
    return;
  }

  const list = formatChapterLines(chapters).join("\n");
  saveChapters(rt, ctx, sourceId, chapters, `${result.message}\n${list}`);
}

function saveChapters(
  rt: LearningOsRuntime,
  ctx: ExtensionCommandContext,
  sourceId: string,
  chapters: readonly Chapter[],
  message: string,
): void {
  try {
    rt.evidence.setChapters(sourceId, chapters);
  } catch (error) {
    ctx.ui.notify(`Learning_OS: ${error instanceof Error ? error.message : String(error)}`, "error");
    return;
  }
  ctx.ui.notify(message, "info");
}

/**
 * The page count a manual list is checked against: the imported metadata, else
 * `pdfinfo`, else the last page the learner named (so the range itself is still
 * checked when the PDF is absent).
 */
function sourcePageCount(
  rt: LearningOsRuntime,
  sourceId: string,
  pages: number | undefined,
  chapters: readonly Chapter[],
): number {
  if (pages !== undefined) return pages;
  const pdfPath = join(rt.paths.sourcesDir, sourceId, "original.pdf");
  if (existsSync(pdfPath)) {
    try {
      return pdfPageCount(pdfPath);
    } catch {
      // A missing Poppler must not block a manual list.
    }
  }
  return chapters.reduce((highest, chapter) => Math.max(highest, chapter.endPage), 1);
}

/**
 * S-188 — `/library reextract <fonte>` rebuilds the blocks with the bbox
 * extractor (`-bbox-layout`, `-layout` as fallback) and writes them to the
 * corpus file and the store. Reading items are reconciled afterwards: an item
 * whose quotes all still exist keeps its id (only the citation block is
 * repointed); an item whose quote no longer matches is listed for review and is
 * never deleted or retired here.
 */
function handleReextract(rt: LearningOsRuntime, ctx: ExtensionCommandContext, tokens: readonly string[]): void {
  const sourceId = tokens[0];
  if (sourceId === undefined || tokens.length > 1) {
    ctx.ui.notify(USAGE, "error");
    return;
  }

  const source = rt.evidence.getSource(sourceId);
  if (!source) {
    ctx.ui.notify(`fonte '${sourceId}' não encontrada no acervo.`, "error");
    return;
  }

  const pdfPath = join(rt.paths.sourcesDir, sourceId, "original.pdf");
  if (!existsSync(pdfPath)) {
    ctx.ui.notify(`A fonte '${sourceId}' não tem PDF guardado para reextrair.`, "error");
    return;
  }

  let extracted: ExtractedBlocks;
  try {
    let layout: string | null = null;
    try {
      layout = pdfToBboxLayout(pdfPath);
    } catch {
      // A host without the bbox mode still gets the `-layout` extraction.
      layout = null;
    }
    extracted = blocksFromExtraction(layout, () => pdfToText(pdfPath));
  } catch (error) {
    ctx.ui.notify(`Learning_OS: ${errorMessage(error)}`, "error");
    return;
  }

  if (extracted.blocks.length === 0) {
    ctx.ui.notify(`Nenhum texto extraível em '${sourceId}'; nada foi reescrito.`, "error");
    return;
  }

  const items = rt.evidence.readingItems({ sourceId });
  const report = reconcileReadingItems(items, extracted.blocks);

  try {
    const corpus = loadSourceCorpus(sourceId, rt.paths.sourcesDir);
    writeFileSync(
      join(rt.paths.sourcesDir, sourceId, "blocks.json"),
      `${JSON.stringify({ source: corpus.source, blocks: extracted.blocks }, null, 2)}\n`,
      "utf8",
    );
    rt.evidence.addBlocks(sourceId, extracted.blocks);

    const citations = new Map(report.kept.map((item) => [item.itemId, item.citations]));
    const keptItems = items
      .filter((item) => citations.has(item.itemId))
      .map((item) => ({ ...item, citations: citations.get(item.itemId) ?? item.citations }));
    if (keptItems.length > 0) rt.evidence.addReadingItems(keptItems);
  } catch (error) {
    ctx.ui.notify(`Learning_OS: ${errorMessage(error)}`, "error");
    return;
  }

  const lines = [`Fonte '${sourceId}' reextraída: ${extracted.pages} páginas, ${extracted.blocks.length} blocos.`];
  if (extracted.pagesWithoutText.length > 0) {
    lines.push(`Páginas sem texto: ${extracted.pagesWithoutText.join(", ")}.`);
  }
  if (report.kept.length > 0) lines.push(`Itens mantidos: ${report.kept.length}.`);
  if (report.review.length > 0) {
    lines.push(`Itens para revisão (citação não encontrada): ${report.review.map((item) => item.itemId).join(", ")}.`);
  }
  ctx.ui.notify(lines.join("\n"), "info");
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

interface ImportArgs {
  path: string | null;
  sourceId?: string;
  title?: string;
  edition?: string;
  invalid?: string;
}

/** Accepts quotes so a path with spaces stays one argument. */
export function tokenize(args: string): string[] {
  const tokens: string[] = [];
  for (const match of args.matchAll(/"([^"]*)"|'([^']*)'|(\S+)/g)) {
    tokens.push(match[1] ?? match[2] ?? match[3] ?? "");
  }
  return tokens;
}

function parseImportArgs(tokens: readonly string[]): ImportArgs {
  let path: string | null = null;
  const options: Omit<ImportArgs, "path"> = {};

  for (let index = 0; index < tokens.length; index++) {
    const token = tokens[index];
    if (token === undefined) continue;

    if (token === "--id" || token === "--title" || token === "--edition") {
      const value = tokens[index + 1];
      if (value === undefined) return { path, invalid: token };
      index += 1;
      if (token === "--id") options.sourceId = value;
      else if (token === "--title") options.title = value;
      else options.edition = value;
      continue;
    }
    if (token.startsWith("--")) return { path, invalid: token };
    if (path !== null) return { path, invalid: token };
    path = token;
  }

  return { path, ...options };
}

function reportMessage(report: ImportReport): string {
  const figures = `${report.figures} ${report.figures === 1 ? "figura" : "figuras"}`;
  const skipped = report.skippedFigures > 0 ? ` Imagens pequenas ignoradas: ${report.skippedFigures}.` : "";
  if (report.alreadyImported) {
    return (
      `Fonte '${report.sourceId}' já estava importada (mesmo hash); ` +
      `nada do texto foi reescrito. ${figures}.${skipped}`
    );
  }
  const missing =
    report.pagesWithoutText.length > 0 ? ` Páginas sem texto: ${report.pagesWithoutText.join(", ")}.` : "";
  return (
    `Fonte '${report.sourceId}' importada: ${report.pages} páginas, ${report.blocks} blocos, ` +
    `${figures}.${missing}${skipped}`
  );
}
