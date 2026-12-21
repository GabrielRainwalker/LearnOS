/**
 * S-137 — the chapter helper behind `/library chapters <fonte> --auto`.
 *
 * It is not a tutor (invariant 10): one completion, no tools, no conversation,
 * and its output is only a proposal the learner confirms. The PDF outline wins
 * without a model call; otherwise the first pages go to the helper as quoted
 * data and the harness turns its table of contents into page ranges.
 *
 * Every model call is gated by `checkBudget` first and recorded in the S-78
 * ledger. The model is `ctx.model` through `resolveHelperModel`, so a session
 * without a configured helper model still has a fallback.
 */
import { existsSync } from "node:fs";
import { join } from "node:path";

import type { ExtensionContext } from "@earendil-works/pi-coding-agent";

import { formatUsd } from "../../src/core/budget.ts";
import { costOf } from "../../src/core/usage.ts";
import {
  buildChaptersPrompt,
  CHAPTERS_TOC_PAGES,
  type Chapter,
  chaptersFromOutline,
  chaptersFromToc,
  pageOffset,
  parseChapterProposal,
  validateChapters,
} from "../../src/ingestion/chapters.ts";
import { pdfOutline, pdfPageCount, pdfToTextPages } from "../../src/ingestion/poppler.ts";
import { checkBudget, refusalNotice } from "./budget-gate.ts";
import { completeWithLimits } from "./helper-call.ts";
import { action, notice, technical } from "./notice.ts";
import { resolveHelperModel } from "./rubric-helper.ts";
import type { LearningOsRuntime } from "./runtime.ts";

export type ChaptersKind =
  | "outline"
  | "proposal"
  | "no_source"
  | "no_pdf"
  | "no_model"
  | "budget"
  | "offset"
  | "invalid"
  | "error";

/**
 * What one `--auto` run found. `chapters` is a proposal: the command shows it
 * and only `setChapters` after `ctx.ui.confirm` stores it.
 */
export interface ChaptersOutcome {
  kind: ChaptersKind;
  message: string;
  chapters: Chapter[];
  costUsd: number;
  modelCalls: number;
  usedDefaultModel: boolean;
}

/**
 * Proposes a chapter list for one imported source. The outline path makes no
 * model call; the table-of-contents path calls the helper once, computes the
 * printed→PDF offset and validates the resulting ranges.
 */
export async function proposeChapters(
  rt: LearningOsRuntime,
  ctx: ExtensionContext,
  sourceId: string,
): Promise<ChaptersOutcome> {
  const source = rt.evidence.getSource(sourceId);
  if (!source) return outcome("no_source", `fonte '${sourceId}' não encontrada no acervo.`);

  const pdfPath = join(rt.paths.sourcesDir, sourceId, "original.pdf");
  if (!existsSync(pdfPath)) {
    return outcome(
      "no_pdf",
      notice(
        `A fonte '${sourceId}' ainda não tem o PDF importado.`,
        action("Propor os capítulos do PDF", `/library chapters ${sourceId} --auto`),
      ),
    );
  }

  let pageTexts: string[];
  let pageCount: number;
  try {
    const outline = pdfOutline(pdfPath);
    pageCount = source.pages ?? pdfPageCount(pdfPath);
    if (outline !== null) {
      const chapters = chaptersFromOutline(outline, pageCount);
      if (chapters.length === 0) {
        return invalidOutcome("o sumário do PDF não aponta nenhum capítulo dentro do documento; nada foi salvo.");
      }
      const problems = validateChapters(chapters, pageCount);
      if (problems.length > 0) {
        return invalidOutcome(`o sumário do PDF não virou uma lista válida: ${problems.join("; ")}`);
      }
      return {
        kind: "outline",
        message: `${chapters.length} capítulos vieram do sumário do PDF; nenhuma chamada de modelo foi feita.`,
        chapters,
        costUsd: 0,
        modelCalls: 0,
        usedDefaultModel: false,
      };
    }
  } catch (error) {
    return outcome("error", `não foi possível ler o PDF de '${sourceId}' (${messageOf(error)}).`);
  }

  const resolved = resolveHelperModel(ctx, null);
  if (resolved === null) {
    return outcome(
      "no_model",
      "nenhum modelo disponível para propor capítulos; escolha um modelo na sessão e tente de novo.",
    );
  }

  const decision = checkBudget(rt, "other");
  if (!decision.allowed) {
    return outcome("budget", notice(refusalNotice(decision), "Os capítulos não foram alterados."));
  }

  try {
    pageTexts = pdfToTextPages(pdfPath);
  } catch (error) {
    return outcome("error", `não foi possível ler o texto do PDF (${messageOf(error)}).`);
  }

  const prompt = buildChaptersPrompt(pageTexts.slice(0, CHAPTERS_TOC_PAGES));
  let text: string;
  let costUsd = 0;
  try {
    const message = await completeWithLimits(
      ctx,
      resolved.model,
      {
        messages: [{ role: "user", content: prompt, timestamp: Date.now() }],
      },
      { label: "propondo capítulos", step: { n: 1, of: 1 } },
    );
    text = assistantText(message.content);
    const callCost = costOf(message.usage, resolved.model.cost);
    costUsd = callCost ?? 0;
    rt.store.recordModelUsage({
      at: new Date().toISOString(),
      sessionId: rt.session?.harness.snapshot().sessionId ?? null,
      task: "other",
      provider: resolved.model.provider,
      model: resolved.model.id,
      inputTokens: message.usage.input,
      outputTokens: message.usage.output,
      cacheReadTokens: message.usage.cacheRead,
      cacheWriteTokens: message.usage.cacheWrite,
      costUsd: callCost,
    });
  } catch (error) {
    return outcome("error", `a proposta de capítulos falhou (${messageOf(error)}); nada foi salvo.`);
  }

  const entries = parseChapterProposal(text);
  if (entries.length === 0) {
    return invalidOutcome(
      notice(
        "A leitura do PDF não devolveu um sumário legível desta vez; nada foi salvo.",
        technical("o helper não devolveu um sumário legível"),
      ),
    );
  }

  const offset = pageOffset(entries, pageTexts);
  if (offset === null) {
    return {
      ...outcome(
        "offset",
        "não consegui casar os títulos do sumário com as páginas do PDF; nenhum capítulo foi salvo.",
      ),
      costUsd,
      modelCalls: 1,
      usedDefaultModel: resolved.usedDefault,
    };
  }

  const chapters = chaptersFromToc(entries, offset, pageCount);
  if (chapters.length === 0) {
    return {
      ...invalidOutcome("o sumário não aponta nenhum capítulo dentro do documento; nada foi salvo."),
      costUsd,
      modelCalls: 1,
      usedDefaultModel: resolved.usedDefault,
    };
  }
  const problems = validateChapters(chapters, pageCount);
  if (problems.length > 0) {
    return {
      ...invalidOutcome(`a proposta não virou uma lista válida: ${problems.join("; ")}`),
      costUsd,
      modelCalls: 1,
      usedDefaultModel: resolved.usedDefault,
    };
  }

  return {
    kind: "proposal",
    message: `${chapters.length} capítulos sugeridos pela leitura do PDF (custo US$ ${formatUsd(costUsd)}).`,
    chapters,
    costUsd,
    modelCalls: 1,
    usedDefaultModel: resolved.usedDefault,
  };
}

function outcome(kind: ChaptersKind, message: string): ChaptersOutcome {
  return { kind, message, chapters: [], costUsd: 0, modelCalls: 0, usedDefaultModel: false };
}

function invalidOutcome(message: string): ChaptersOutcome {
  return outcome("invalid", message);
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
