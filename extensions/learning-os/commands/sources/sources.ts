/**
 * S-155 — `/sources`: the AI finds or suggests a source, the learner decides.
 *
 * `find` stores every result as a `proposed` candidate; nothing is downloaded
 * and nothing enters the corpus before approval (ADR-017 §1). `candidates`
 * lists them, `approve` imports a direct PDF or leaves a reading-list entry, and
 * `reject` keeps a row that no later find for the same subject may repeat.
 *
 * The command never trusts a finder's text as instruction (invariant 8): the
 * title, author, locator and URL are stored as data. A download happens only on
 * approval, only over HTTPS, only for `application/pdf` and with a 50 MB cap; a
 * failed download leaves the candidate approved and shows the reason.
 */
import { mkdirSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";

import type { ExtensionCommandContext } from "@earendil-works/pi-coding-agent";

import { formatUsd } from "../../../../src/core/budget.ts";
import { importPdf, sourceIdFromFileName } from "../../../../src/ingestion/pdf-import.ts";
import type {
  SourceCandidate,
  SourceCandidateMode,
  SqliteEvidenceStore,
} from "../../../../src/state/evidence-store.ts";
import { budgetStatus, checkBudget, refusalNotice } from "../../budget-gate.ts";
import { action, notice, technical, usage } from "../../notice.ts";
import type { LearningOsRuntime } from "../../runtime.ts";
import {
  type FoundSource,
  type SourceFinder,
  SourceFinderError,
  searchFinder,
  suggestFinder,
  type WebSearchModel,
  webSearchAvailable,
} from "../../source-finder.ts";
import { tokenize } from "./library.ts";

export const SOURCES_COMMAND = "sources";

/** 50 MB, the cap the spec fixes for an approved download. */
export const MAX_DOWNLOAD_BYTES = 50 * 1024 * 1024;

/** Tests inject a fake finder and a fake `fetch`; production uses the real ones. */
export interface SourcesCommandDependencies {
  finders?: Partial<Record<SourceCandidateMode, SourceFinder>>;
  fetch?: typeof globalThis.fetch;
}

const USAGE = usage(
  "/sources find <assunto> [--mode suggest|search] [--profile <perfil>] [--max-usd <valor>] | " +
    "/sources candidates [<assunto>] | /sources approve <id> | /sources reject <id> — " +
    "sugerir usa o modelo auxiliar e não acessa a web; buscar exige busca nativa no provedor ativo.",
);

export function register(rt: LearningOsRuntime, dependencies: SourcesCommandDependencies = {}): void {
  rt.pi.registerCommand("sources", {
    description:
      "Procura ou sugere fontes para um assunto e guarda cada uma como candidata até a sua aprovação. " +
      "Aprovar um PDF direto baixa e importa; aprovar os demais deixa na lista de leitura.",
    handler: async (args, ctx) => {
      await handle(rt, ctx, tokenize(args ?? ""), dependencies);
    },
  });
}

async function handle(
  rt: LearningOsRuntime,
  ctx: ExtensionCommandContext,
  tokens: readonly string[],
  dependencies: SourcesCommandDependencies,
): Promise<void> {
  const [subcommand, ...rest] = tokens;
  if (subcommand === "find") {
    await handleFind(rt, ctx, rest, dependencies);
    return;
  }
  if (subcommand === "candidates" || subcommand === "list") {
    showCandidates(rt, ctx, rest);
    return;
  }
  if (subcommand === "approve") {
    await handleApprove(rt, ctx, rest, dependencies);
    return;
  }
  if (subcommand === "reject") {
    handleReject(rt, ctx, rest);
    return;
  }
  ctx.ui.notify(USAGE, "error");
}

interface FindArgs {
  subject: string;
  mode: SourceCandidateMode;
  profileId?: string;
  maxUsd?: number;
  invalid?: string;
}

async function handleFind(
  rt: LearningOsRuntime,
  ctx: ExtensionCommandContext,
  tokens: readonly string[],
  dependencies: SourcesCommandDependencies,
): Promise<void> {
  const parsed = parseFindArgs(tokens);
  if (parsed.invalid !== undefined) {
    ctx.ui.notify(notice(`Opção inválida: ${parsed.invalid}.`, USAGE), "error");
    return;
  }
  if (parsed.subject === "") {
    ctx.ui.notify(USAGE, "error");
    return;
  }
  if (parsed.profileId !== undefined && rt.evidence.getProfile(parsed.profileId) === null) {
    ctx.ui.notify(
      notice(
        "Não encontrei esse concurso.",
        action("Ver concursos", "/concurso list"),
        technical(`concurso pedido: ${parsed.profileId}`),
      ),
      "error",
    );
    return;
  }

  const activeModel = ctx.model as unknown as WebSearchModel | undefined;
  if (parsed.mode === "search" && !webSearchAvailable(activeModel)) {
    ctx.ui.notify(
      notice(
        "Não consegui buscar na web: busca na web indisponível neste provedor.",
        action("Receber sugestões sem acessar a web", `/sources find "${parsed.subject}" --mode suggest`),
        technical("motivo: web_search_unavailable · compat.webSearch: true"),
      ),
      "error",
    );
    return;
  }

  if (parsed.maxUsd === 0) {
    ctx.ui.notify(`Limite de gasto de US$ ${formatUsd(0)}: nenhuma busca foi feita.`, "error");
    return;
  }

  // The gate runs before the finder, so even an injected finder cannot spend
  // past the session or month limit.
  const decision = checkBudget(rt, "other");
  if (!decision.allowed) {
    ctx.ui.notify(`${refusalNotice(decision)} — nenhuma fonte foi buscada.`, "error");
    return;
  }

  const before = budgetStatus(rt).spent.sessionUsd;
  const finder =
    dependencies.finders?.[parsed.mode] ??
    (parsed.mode === "suggest" ? suggestFinder(rt, ctx) : searchFinder(rt, ctx, { model: activeModel }));

  let found: FoundSource[];
  try {
    found = await finder.find(parsed.subject, {
      ...(parsed.profileId === undefined ? {} : { profileId: parsed.profileId }),
      exclude: existingAsFound(rt.evidence, parsed.subject),
    });
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    if (error instanceof SourceFinderError && error.code === "web_search_unavailable") {
      ctx.ui.notify(
        notice(
          message,
          action("Receber sugestões sem acessar a web", `/sources find "${parsed.subject}" --mode suggest`),
        ),
        "error",
      );
      return;
    }
    ctx.ui.notify(notice("A busca falhou; nenhum candidato foi guardado.", technical(message)), "error");
    return;
  }

  const stored = rt.evidence.addSourceCandidates(
    found
      .filter((source) => source.title.trim() !== "")
      .map((source) => ({
        subject: parsed.subject,
        ...(parsed.profileId === undefined ? {} : { profileId: parsed.profileId }),
        mode: parsed.mode,
        title: source.title,
        ...optionalCandidateField("author", source.author),
        ...optionalCandidateField("locator", source.locator),
        ...optionalCandidateField("url", source.url),
      })),
  );

  const spent = Math.max(0, budgetStatus(rt).spent.sessionUsd - before);
  const cap = parsed.maxUsd === undefined ? "" : limitNote(parsed.maxUsd, spent);
  const skipped = found.length - stored.length;
  const tail = skipped > 0 ? ` ${skipped} já conhecida(s) foram ignoradas.` : "";
  ctx.ui.notify(
    stored.length === 0
      ? `Nenhum candidato novo para "${parsed.subject}".${tail}`
      : `${stored.length} candidato(s) proposto(s) para "${parsed.subject}" (aguardando sua aprovação).${tail}`,
    "info",
  );
  if (cap !== "") ctx.ui.notify(cap, "info");
}

function limitNote(maxUsd: number, spentUsd: number): string {
  if (spentUsd <= maxUsd) return "";
  return (
    `Limite de US$ ${formatUsd(maxUsd)} atingido nesta busca (custo US$ ${formatUsd(spentUsd)}); ` +
    "não haverá nova chamada."
  );
}

function parseFindArgs(tokens: readonly string[]): FindArgs {
  const parsed: FindArgs = { subject: "", mode: "suggest" };

  for (let index = 0; index < tokens.length; index++) {
    const token = tokens[index];
    if (token === undefined) continue;

    if (token === "--mode" || token === "--profile" || token === "--max-usd") {
      const value = tokens[index + 1];
      if (value === undefined) return { ...parsed, invalid: token };
      index += 1;
      if (token === "--mode") {
        if (value !== "suggest" && value !== "search") return { ...parsed, invalid: value };
        parsed.mode = value;
      } else if (token === "--profile") {
        parsed.profileId = value;
      } else {
        const maxUsd = Number(value);
        if (!Number.isFinite(maxUsd) || maxUsd < 0) return { ...parsed, invalid: value };
        parsed.maxUsd = maxUsd;
      }
      continue;
    }
    if (token.startsWith("--")) return { ...parsed, invalid: token };
    parsed.subject = parsed.subject === "" ? token : `${parsed.subject} ${token}`;
  }

  return { ...parsed, subject: parsed.subject.trim() };
}

function showCandidates(rt: LearningOsRuntime, ctx: ExtensionCommandContext, tokens: readonly string[]): void {
  const subject = tokens.join(" ").trim();
  const candidates = rt.evidence.listSourceCandidates(subject === "" ? {} : { subject });
  ctx.ui.notify(
    candidates.length === 0 ? "Nenhum candidato a fonte." : candidates.map(formatCandidate).join("\n"),
    "info",
  );
}

export function formatCandidate(candidate: SourceCandidate): string {
  const author = candidate.author === undefined ? "" : ` · ${candidate.author}`;
  const locator = candidate.locator === undefined ? "" : ` · ${candidate.locator}`;
  const url = candidate.url === undefined ? "" : ` · ${candidate.url}`;
  const profile = candidate.profileId === undefined ? "" : ` · perfil ${candidate.profileId}`;
  return `${candidate.candidateId} · ${candidate.status} · ${candidate.mode}${profile} · ${candidate.title}${author}${locator}${url}`;
}

function optionalCandidateField<K extends "author" | "locator" | "url">(
  key: K,
  value: string | undefined,
): Partial<Record<K, string>> {
  return value === undefined || value.trim() === "" ? {} : ({ [key]: value } as Record<K, string>);
}

function existingAsFound(store: SqliteEvidenceStore, subject: string): FoundSource[] {
  return store.listSourceCandidates({ subject }).map((candidate) => ({
    title: candidate.title,
    ...(candidate.author === undefined ? {} : { author: candidate.author }),
    ...(candidate.locator === undefined ? {} : { locator: candidate.locator }),
    ...(candidate.url === undefined ? {} : { url: candidate.url }),
    why: "",
  }));
}

async function handleApprove(
  rt: LearningOsRuntime,
  ctx: ExtensionCommandContext,
  tokens: readonly string[],
  dependencies: SourcesCommandDependencies,
): Promise<void> {
  if (tokens.length !== 1) {
    ctx.ui.notify(USAGE, "error");
    return;
  }
  const candidateId = tokens[0];
  if (candidateId === undefined) return;
  const candidate = rt.evidence.getSourceCandidate(candidateId);
  if (candidate === null) {
    ctx.ui.notify(notice("Não encontrei esse candidato.", technical(`candidato: ${candidateId}`)), "error");
    return;
  }
  if (candidate.status === "rejected") {
    ctx.ui.notify(
      notice("Esse candidato já foi recusado; recusas não são revertidas.", technical(`candidato: ${candidateId}`)),
      "error",
    );
    return;
  }
  if (candidate.status === "approved") {
    ctx.ui.notify(notice("Esse candidato já foi aprovado.", technical(`candidato: ${candidateId}`)), "info");
    return;
  }

  const decided = rt.evidence.decideSourceCandidate(candidateId, "approved");
  if (!isDirectPdfUrl(decided.url)) {
    ctx.ui.notify(
      notice(
        `Candidato '${decided.candidateId}' aprovado como entrada de lista de leitura.`,
        "Baixe o arquivo por conta própria e importe.",
        action("Importar o arquivo", "/library import"),
      ),
      "info",
    );
    return;
  }

  try {
    const report = await downloadAndImport(rt, decided, dependencies.fetch);
    ctx.ui.notify(
      `Candidato '${decided.candidateId}' aprovado e importado: fonte '${report.sourceId}', ` +
        `${report.pages} páginas, ${report.blocks} blocos, procedência ${provenanceOf(decided)}.`,
      "info",
    );
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    ctx.ui.notify(
      notice(
        `Candidato '${decided.candidateId}' aprovado, mas o download falhou.`,
        "A entrada ficou na lista de leitura; importe o arquivo à mão.",
        action("Importar o arquivo", "/library import"),
        technical(message),
      ),
      "error",
    );
  }
}

function handleReject(rt: LearningOsRuntime, ctx: ExtensionCommandContext, tokens: readonly string[]): void {
  if (tokens.length !== 1) {
    ctx.ui.notify(USAGE, "error");
    return;
  }
  const candidateId = tokens[0];
  if (candidateId === undefined) return;
  try {
    const rejected = rt.evidence.decideSourceCandidate(candidateId, "rejected");
    ctx.ui.notify(
      `Candidato '${rejected.candidateId}' recusado; ele não será proposto de novo para "${rejected.subject}".`,
      "info",
    );
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    ctx.ui.notify(notice("Não consegui recusar o candidato.", technical(message)), "error");
  }
}

/** A direct PDF is an HTTPS-looking URL whose path ends in `.pdf`. */
export function isDirectPdfUrl(url: string | undefined): boolean {
  if (url === undefined) return false;
  try {
    return new URL(url).pathname.toLowerCase().endsWith(".pdf");
  } catch {
    return false;
  }
}

function provenanceOf(candidate: SourceCandidate): string {
  return candidate.url === undefined ? `found_by: ${candidate.mode}` : `found_by: ${candidate.mode} · ${candidate.url}`;
}

async function downloadAndImport(
  rt: LearningOsRuntime,
  candidate: SourceCandidate,
  fetchImpl: typeof globalThis.fetch | undefined,
): Promise<{ sourceId: string; pages: number; blocks: number }> {
  const url = candidate.url;
  if (url === undefined) throw new Error("o candidato não tem URL");
  const parsed = new URL(url);
  if (parsed.protocol !== "https:") throw new Error("download recusado: apenas HTTPS");

  const execute = fetchImpl ?? globalThis.fetch;
  if (typeof execute !== "function") throw new Error("fetch indisponível neste ambiente");

  const response = await execute(url, { redirect: "follow" });
  if (!response.ok) throw new Error(`o servidor respondeu HTTP ${response.status}`);

  const contentType = (response.headers.get("content-type") ?? "").split(";")[0]?.trim().toLowerCase() ?? "";
  if (contentType !== "application/pdf") {
    throw new Error(`download recusado: o tipo é '${contentType || "desconhecido"}', não application/pdf`);
  }

  const declared = Number(response.headers.get("content-length"));
  if (Number.isFinite(declared) && declared > MAX_DOWNLOAD_BYTES) {
    throw new Error(`download recusado: ${declared} bytes passam do limite de 50 MB`);
  }

  const bytes = new Uint8Array(await response.arrayBuffer());
  if (bytes.byteLength > MAX_DOWNLOAD_BYTES) {
    throw new Error(`download recusado: ${bytes.byteLength} bytes passam do limite de 50 MB`);
  }

  const sourceId = sourceIdFromFileName(parsed.pathname);
  mkdirSync(rt.paths.sourcesDir, { recursive: true });
  const temporaryPath = join(rt.paths.sourcesDir, `.candidate-${candidate.candidateId}.pdf`);
  writeFileSync(temporaryPath, bytes);
  try {
    const report = importPdf(
      temporaryPath,
      rt.paths.sourcesDir,
      rt.evidence,
      { sourceId, title: candidate.title },
      rt.paths.figuresDir,
    );
    const source = rt.evidence.getSource(report.sourceId);
    if (source !== null) {
      // The existing import has no provenance column; `origin` carries it.
      rt.evidence.addSource({ ...source, origin: provenanceOf(candidate) });
    }
    return report;
  } finally {
    rmSync(temporaryPath, { force: true });
  }
}
