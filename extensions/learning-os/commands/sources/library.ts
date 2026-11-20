/**
 * `/library` (S-59): import a PDF as a source corpus, or list the sources.
 *
 * Import never reveals text: it notifies page and block counts only. The
 * corpus itself is hidden and served by `source_read` according to the phase
 * the harness already owns. Import and listing are allowed in any phase.
 *
 * S-61 adds `/library figures <sourceId>`: ids, ADR-009 class labels and
 * locators only — never the image, in any phase.
 */
import { resolve } from "node:path";

import { type ImportReport, importPdf } from "../../../../src/ingestion/pdf-import.ts";
import type { FigureAsset, SqliteEvidenceStore } from "../../../../src/state/evidence-store.ts";
import type { LearningOsRuntime } from "../../runtime.ts";
import { formatFigureLines } from "./figure.ts";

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

export function register(rt: LearningOsRuntime): void {
  rt.pi.registerCommand("library", {
    description:
      "Importa um PDF como fonte (blocos verbatim, páginas e hash), lista as fontes " +
      "ou lista as figuras de uma fonte: " +
      '/library [import <arquivo.pdf> [--id x] [--title "..."] [--edition "..."]] | /library figures <fonte>',
    handler: async (args, ctx) => {
      const tokens = tokenize(args ?? "");
      if (tokens.length === 0) {
        const lines = formatSourceLines(summarizeSources(rt.evidence));
        ctx.ui.notify(lines.length > 0 ? lines.join("\n") : "Nenhuma fonte importada.", "info");
        return;
      }

      const [subcommand, ...rest] = tokens;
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

      try {
        const report = importPdf(
          resolve(parsed.path),
          rt.paths.sourcesDir,
          rt.evidence,
          {
            ...(parsed.sourceId === undefined ? {} : { sourceId: parsed.sourceId }),
            ...(parsed.title === undefined ? {} : { title: parsed.title }),
            ...(parsed.edition === undefined ? {} : { edition: parsed.edition }),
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
  "/library figures <fonte> — ou /library para listar as fontes.";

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
