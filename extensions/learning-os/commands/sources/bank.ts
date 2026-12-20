/**
 * `/bank` (S-103, S-123, S-124): import, inspect and manage question banks.
 *
 * A bank carries its origin (official or AI-generated), the board, the year and
 * the notice (edital). Import stores the answer keys in their own table; the
 * listing shows metadata and counts only, never a key. A generated question is
 * refused inside an official bank: it lives in a bank labelled `ai_generated`.
 *
 * S-123 adds `/bank show <id>`, `/bank remove <id>` and `/bank import <file>
 * --replace`. The show view never prints a key or a rubric descriptor; removal
 * asks for confirmation and is refused while a simulation uses the bank; a
 * duplicate import without `--replace` explains the flag.
 *
 * S-124 copies the figures a question needs (ADR-014) into
 * `<figuresDir>/banks/<bankId>/`, registers them as `original_source_figure`
 * assets of `bank:<bankId>` and links them to the question. Replace and remove
 * unlink them and delete the copied files of that bank.
 *
 * S-129 adds `/bank generate`: new questions in the style of a reference bank
 * or profile, imported as an `ai_generated` bank after an independent solve and
 * a copy check (see `bank-generate.ts`).
 */
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { basename, dirname, extname, isAbsolute, join, relative, resolve } from "node:path";

import type { ExtensionCommandContext } from "@earendil-works/pi-coding-agent";

import { readExamParameters } from "../../../../src/core/exam.ts";
import { parseBboxLayout } from "../../../../src/ingestion/pdf-layout.ts";
import { pdfCropToPng, pdfPageSize, pdfToBboxLayout } from "../../../../src/ingestion/poppler.ts";
import { type BankFile, parseBankFile } from "../../../../src/ingestion/question-bank.ts";
import {
  findQuestionRegions,
  type QuestionRegion,
  regionBox,
  regionCropAssetId,
} from "../../../../src/ingestion/question-regions.ts";
import { openDatabase } from "../../../../src/state/db.ts";
import {
  type BankQuestionFigureInput,
  EvidenceError,
  type FigureAssetInput,
  type QuestionBankInput,
  type QuestionBankSummary,
  type QuestionKind,
  type SourceInput,
} from "../../../../src/state/evidence-store.ts";
import { runBankBuild } from "../../bank-build.ts";
import { runBankGenerate } from "../../bank-generate.ts";
import { action, notice, technical, usage } from "../../notice.ts";
import type { LearningOsRuntime } from "../../runtime.ts";
import { tokenize } from "./library.ts";

export const BANK_COMMAND = "bank";

const USAGE = usage(
  "/bank import <arquivo.json> [--replace] — /bank show <id> — /bank remove <id> — " +
    "/bank regions <id> [--prova <pdf>] — " +
    "/bank build --prova <pdf> [--gabarito <pdf>] [--padrao <pdf>] [--profile <id>] — " +
    "/bank generate --like <banco|perfil> --n <n> — ou /bank para listar os bancos importados.",
);

const KIND_LABELS: Record<QuestionKind, string> = {
  multiple_choice: "múltipla escolha",
  short_answer: "resposta curta",
  discursive: "discursiva",
};

export function register(rt: LearningOsRuntime): void {
  rt.pi.registerCommand("bank", {
    description:
      "Importa um banco de questões de um arquivo JSON (banca, ano, edital e gabarito à parte), " +
      "constrói um banco a partir dos PDFs de uma prova, gera questões novas no estilo de um banco " +
      "de referência, mostra ou remove um banco importado e lista os bancos com origem, banca, ano e " +
      "número de questões.",
    handler: async (args, ctx) => {
      const tokens = tokenize(args ?? "");
      if (tokens.length === 0) {
        listBanks(rt, ctx);
        return;
      }

      const [subcommand, ...rest] = tokens;
      if (subcommand === "import") {
        const parsed = parseImportArgs(rest);
        if (parsed.path === undefined || parsed.invalid) {
          ctx.ui.notify(USAGE, "error");
          return;
        }
        importBank(rt, ctx, parsed.path, parsed.replace);
        return;
      }
      if (subcommand === "build") {
        await runBankBuild(rt, ctx, rest);
        return;
      }
      if (subcommand === "generate") {
        await runBankGenerate(rt, ctx, rest);
        return;
      }
      if (subcommand === "show") {
        const bankId = onlyArgument(rest);
        if (bankId === undefined) {
          ctx.ui.notify(USAGE, "error");
          return;
        }
        showBank(rt, ctx, bankId);
        return;
      }
      if (subcommand === "regions") {
        await runBankRegions(rt, ctx, rest);
        return;
      }
      if (subcommand === "remove") {
        const bankId = onlyArgument(rest);
        if (bankId === undefined) {
          ctx.ui.notify(USAGE, "error");
          return;
        }
        await removeBank(rt, ctx, bankId);
        return;
      }
      ctx.ui.notify(USAGE, "error");
    },
  });
}

interface ParsedImport {
  path: string | undefined;
  replace: boolean;
  invalid?: boolean;
}

function parseImportArgs(tokens: readonly string[]): ParsedImport {
  let path: string | undefined;
  let replace = false;
  for (const token of tokens) {
    if (token === "--replace") {
      replace = true;
      continue;
    }
    if (token.startsWith("--") || path !== undefined) return { path, replace, invalid: true };
    path = token;
  }
  return { path, replace };
}

/** A subcommand that takes exactly one plain argument. */
function onlyArgument(tokens: readonly string[]): string | undefined {
  if (tokens.length !== 1) return undefined;
  const token = tokens[0];
  return token === undefined || token.startsWith("--") ? undefined : token;
}

function listBanks(rt: LearningOsRuntime, ctx: ExtensionCommandContext): void {
  const banks = rt.evidence.listBanks();
  if (banks.length === 0) {
    ctx.ui.notify("Nenhum banco de questões importado.", "info");
    return;
  }
  ctx.ui.notify(banks.map(formatBankLine).join("\n"), "info");
}

function importBank(rt: LearningOsRuntime, ctx: ExtensionCommandContext, path: string, replace: boolean): void {
  const bankPath = resolve(path);
  let json: string;
  try {
    json = readFileSync(bankPath, "utf8");
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    ctx.ui.notify(notice("Não consegui ler o arquivo do banco.", technical(`${path}: ${message}`)), "error");
    return;
  }

  const { bank, problems } = parseBankFile(json);
  if (problems.length > 0) {
    const count = bank.questions.length === 1 ? "1 questão lida" : `${bank.questions.length} questões lidas`;
    ctx.ui.notify(`banco recusado — ${count}, ${problems.length} problema(s):\n- ${problems.join("\n- ")}`, "error");
    return;
  }

  // S-124: figures are resolved, validated and copied only after the schema
  // accepted the whole bank; a bad path or caption therefore never imports half
  // a bank.
  const plan = planBankFigures(bank, bankPath, rt.paths?.figuresDir ?? "");
  if (plan.problems.length > 0) {
    ctx.ui.notify(
      `banco recusado — ${plan.problems.length} problema(s) nas figuras:\n- ${plan.problems.join("\n- ")}`,
      "error",
    );
    return;
  }

  // S-125: a bank may name the exam profile it belongs to; the link is refused
  // before anything is stored when the profile does not exist.
  const profileId = plan.bank.profileId;
  if (profileId !== undefined && rt.evidence.getProfile(profileId) === null) {
    ctx.ui.notify(
      notice(
        "Não encontrei esse concurso.",
        action("Ver concursos", "/concurso list"),
        technical(`concurso pedido: ${profileId}`),
      ),
      "error",
    );
    return;
  }

  try {
    const stored = replace ? rt.evidence.replaceBank(plan.bank) : rt.evidence.addBank(plan.bank);
    // S-125: the optional top-level `profileId` links the bank on import.
    if (profileId !== undefined) rt.evidence.linkBank(profileId, stored.bankId);
    if (plan.source !== null) {
      // Replace has already unlinked the old assets; the new ones are registered
      // and their copies written only after the bank itself is accepted.
      rt.evidence.addSource(plan.source);
      for (const asset of plan.assets) rt.evidence.addAsset(asset);
      writeBankFigureFiles(plan.files);
    } else if (replace && rt.paths?.figuresDir) {
      // A replacement without figures drops the copies of the old version.
      rmSync(bankFiguresDir(rt.paths.figuresDir, stored.bankId), { recursive: true, force: true });
    }
    const questions = stored.questionCount === 1 ? "1 questão" : `${stored.questionCount} questões`;
    const figures = plan.assets.length === 0 ? "" : ` · ${plan.assets.length} figura(s)`;
    const verb = replace ? "substituído" : "importado";
    ctx.ui.notify(`banco '${stored.bankId}' ${verb} · ${questions}${figures} · chaves guardadas à parte.`, "info");
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    if (!replace && error instanceof EvidenceError && error.code === "bank_exists") {
      ctx.ui.notify(`banco recusado (${message}). use --replace para substituir.`, "error");
      return;
    }
    ctx.ui.notify(`banco recusado (${message}).`, "error");
  }
}

/** A figure import plan: the bank with its links, the source, its assets and the bytes to write. */
export interface BankFigureImportPlan {
  /** The bank shaped for `addBank`/`replaceBank`, figure links included. */
  bank: QuestionBankInput;
  /** Registered once per bank that carries figures; null when it carries none. */
  source: SourceInput | null;
  assets: FigureAssetInput[];
  files: BankFigureFile[];
  problems: string[];
}

export interface BankFigureFile {
  /** Absolute destination under `<figuresDir>/banks/<bankId>/`. */
  path: string;
  bytes: Buffer;
}

const FIGURE_EXTENSIONS: ReadonlySet<string> = new Set([".png", ".jpg", ".jpeg", ".webp"]);
const MAX_FIGURE_BYTES = 5 * 1024 * 1024;

/** Where the figures of one bank live: `<figuresDir>/banks/<bankId>/`. */
export function bankFiguresDir(figuresDir: string, bankId: string): string {
  return join(figuresDir, "banks", safeSegment(bankId));
}

/**
 * S-124 — resolves the `figures` of a parsed bank against the bank file's
 * directory, refuses a path that leaves it and any file that is not a PNG, JPEG
 * or WebP up to 5 MB, and prepares one `original_source_figure` asset per
 * figure with `sourceId = bank:<bankId>` and a page (or question) locator.
 * Nothing is written here; the caller stores the bank first, then the assets.
 */
export function planBankFigures(bank: BankFile, bankPath: string, figuresDir: string): BankFigureImportPlan {
  const problems: string[] = [];
  const bankDir = dirname(bankPath);
  const sourceId = `bank:${bank.bankId}`;
  const assets: FigureAssetInput[] = [];
  const files: BankFigureFile[] = [];
  const questions: QuestionBankInput["questions"] = [];

  for (const question of bank.questions) {
    const links: BankQuestionFigureInput[] = [];
    for (const [ord, figure] of (question.figures ?? []).entries()) {
      const where = `questão '${question.questionId}', figura '${figure.file}'`;
      const absolute = resolve(bankDir, figure.file);
      if (!insideDirectory(bankDir, absolute)) {
        problems.push(`${where}: o caminho sai da pasta do banco`);
        continue;
      }

      let bytes: Buffer;
      try {
        bytes = readFileSync(absolute);
      } catch {
        problems.push(`${where}: arquivo não encontrado`);
        continue;
      }
      const extension = extname(absolute).toLowerCase();
      if (!FIGURE_EXTENSIONS.has(extension)) {
        problems.push(`${where}: apenas PNG, JPEG ou WebP`);
        continue;
      }
      if (bytes.byteLength > MAX_FIGURE_BYTES) {
        problems.push(`${where}: maior que 5 MB`);
        continue;
      }

      const assetId = `${safeSegment(bank.bankId)}-${safeSegment(question.questionId)}-f${ord + 1}`;
      const file = ["banks", safeSegment(bank.bankId), `${assetId}${extension}`].join("/");
      assets.push({
        assetId,
        figureClass: "original_source_figure",
        file,
        sha256: createHash("sha256").update(bytes).digest("hex"),
        sourceId,
        locator: figure.page === undefined ? `questão ${question.questionId}` : `p. ${figure.page}`,
      });
      files.push({ path: join(figuresDir, file), bytes });
      links.push(figure.caption === undefined ? { assetId, ord } : { assetId, ord, caption: figure.caption });
    }

    const { figures: _figures, ...fields } = question;
    questions.push(links.length === 0 ? fields : { ...fields, figures: links });
  }

  return {
    bank: { ...bank, questions },
    source: assets.length === 0 ? null : bankSource(bank, bankPath),
    assets,
    files,
    problems,
  };
}

/** `bank:<bankId>` as the exam/exercise source of its figures. */
function bankSource(bank: BankFile, bankPath: string): SourceInput {
  const hash = createHash("sha256").update(readFileSync(bankPath)).digest("hex");
  return {
    sourceId: `bank:${bank.bankId}`,
    hash,
    role: "exercise",
    authority: 1,
    lineage: "independent",
    title: `Banco de questões ${bank.bankId}`,
    origin: basename(bankPath),
  };
}

/** Writes every planned copy and drops the files a replace no longer names. */
function writeBankFigureFiles(files: readonly BankFigureFile[]): void {
  if (files.length === 0) return;
  const directory = dirname(files[0]?.path ?? "");
  mkdirSync(directory, { recursive: true });
  const keep = new Set(files.map((file) => basename(file.path)));
  for (const entry of readdirSync(directory)) {
    if (!keep.has(entry)) rmSync(join(directory, entry), { recursive: true, force: true });
  }
  for (const file of files) writeFileSync(file.path, file.bytes);
}

function insideDirectory(directory: string, path: string): boolean {
  const rel = relative(directory, path);
  return rel !== "" && !rel.startsWith("..") && !isAbsolute(rel);
}

/** Bank and question ids may carry spaces or separators; file names stay plain. */
function safeSegment(value: string): string {
  return value.replaceAll(/[^A-Za-z0-9._-]+/g, "-") || "bank";
}

/** S-196 — 150 dpi is the crop resolution `/bank build` already uses (S-128). */
const REGION_CROP_DPI = 150;

interface RegionArgs {
  bankId?: string;
  prova?: string;
  invalid?: string;
}

function parseRegionArgs(tokens: readonly string[]): RegionArgs {
  const args: RegionArgs = {};
  for (let index = 0; index < tokens.length; index++) {
    const token = tokens[index];
    if (token === undefined) continue;
    if (token === "--prova") {
      const value = tokens[index + 1];
      if (value === undefined || value.startsWith("--")) return { ...args, invalid: token };
      args.prova = value;
      index += 1;
      continue;
    }
    if (token.startsWith("--") || args.bankId !== undefined) return { ...args, invalid: token };
    args.bankId = token;
  }
  return args;
}

/**
 * S-196 — `/bank regions <id>`: finds each question's region with the bbox
 * layout and renders one 150 dpi crop per region into the learner's figures
 * directory. No model call is made. The PDF comes from `--prova`, from the
 * build that produced the bank, or from the S-166 upload folder.
 */
export async function runBankRegions(
  rt: LearningOsRuntime,
  ctx: ExtensionCommandContext,
  tokens: readonly string[],
): Promise<void> {
  const args = parseRegionArgs(tokens);
  if (args.invalid !== undefined || args.bankId === undefined) {
    ctx.ui.notify(USAGE, "error");
    return;
  }
  const bankId = args.bankId;
  const bank = rt.evidence.getBank(bankId);
  if (bank === null) {
    ctx.ui.notify(`banco '${bankId}' não existe.`, "error");
    return;
  }

  const pdfPath = resolveBankPdf(rt, bankId, args.prova);
  if (pdfPath === null) {
    ctx.ui.notify(
      notice(
        `Não encontrei o PDF da prova de '${bankId}'.`,
        "Envie o arquivo pela tela do edital ou indique o caminho.",
        action("Gerar recortes", `/bank regions ${bankId} --prova <arquivo>`),
      ),
      "error",
    );
    return;
  }

  let entries: ReturnType<typeof findQuestionRegions>;
  try {
    entries = findQuestionRegions(parseBboxLayout(pdfToBboxLayout(pdfPath)));
  } catch (error) {
    ctx.ui.notify(notice("Não consegui ler o PDF da prova.", technical(messageOf(error))), "error");
    return;
  }

  const byNumber = new Map<number, QuestionRegion[][]>();
  for (const entry of entries) {
    const list = byNumber.get(entry.number) ?? [];
    list.push(entry.regions);
    byNumber.set(entry.number, list);
  }

  const regions: [string, QuestionRegion[]][] = [];
  const questions = rt.evidence.listQuestions(bankId);
  for (const question of questions) {
    const number = questionNumber(question.questionId);
    if (number === null) continue;
    const found = byNumber.get(number)?.shift();
    if (found !== undefined && found.length > 0) regions.push([question.questionId, found]);
  }
  if (regions.length === 0) {
    ctx.ui.notify(
      `Nenhum cabeçalho de questão foi encontrado no PDF de '${bankId}'; nenhum recorte foi gerado.`,
      "error",
    );
    return;
  }

  ensureBankSource(rt, bankId);
  const assets: FigureAssetInput[] = [];
  for (const [questionId, questionRegions] of regions) {
    questionRegions.forEach((region, index) => {
      const assetId = regionCropAssetId(bankId, questionId, index + 1);
      const file = ["banks", safeSegment(bankId), `${assetId}.png`].join("/");
      const absolute = join(rt.paths.figuresDir, file);
      const page = pdfPageSize(pdfPath, region.page);
      mkdirSync(dirname(absolute), { recursive: true });
      pdfCropToPng(pdfPath, region.page, regionBox(region, page), absolute, REGION_CROP_DPI);
      const bytes = readFileSync(absolute);
      assets.push({
        assetId,
        figureClass: "original_source_figure",
        file,
        sha256: createHash("sha256").update(bytes).digest("hex"),
        sourceId: `bank:${bankId}`,
        locator: `p. ${region.page}`,
      });
    });
  }

  try {
    for (const asset of assets) rt.evidence.addAsset(asset);
  } catch (error) {
    ctx.ui.notify(
      notice("Os recortes foram gerados, mas não consegui registrá-los.", technical(messageOf(error))),
      "error",
    );
    return;
  }
  writeBankRegionsJson(rt, bankId, regions);
  const count = assets.length === 1 ? "1 recorte" : `${assets.length} recortes`;
  ctx.ui.notify(`banco '${bankId}' · ${count} gerado(s) no perfil · nenhuma chamada ao modelo.`, "info");
}

/** `--prova`, the build's `args_json.prova`, or the S-166 upload folder. */
function resolveBankPdf(rt: LearningOsRuntime, bankId: string, explicit: string | undefined): string | null {
  if (explicit !== undefined) {
    const path = resolve(explicit);
    return existsSync(path) ? path : null;
  }
  const built = buildPdfPath(rt, bankId);
  if (built !== null && existsSync(built)) return built;
  for (const extension of [".pdf", ".PDF"]) {
    const uploaded = join(rt.paths.dataDir, "editais", `${safeSegment(bankId)}${extension}`);
    if (existsSync(uploaded)) return uploaded;
  }
  return null;
}

function buildPdfPath(rt: LearningOsRuntime, bankId: string): string | null {
  let db: ReturnType<typeof openDatabase> | null = null;
  try {
    db = openDatabase(rt.paths.evidenceDb, "evidence");
    const row = db.prepare("SELECT args_json FROM bank_builds WHERE bank_id = ?").get(bankId);
    if (row === undefined) return null;
    const args = JSON.parse(String(row.args_json)) as { prova?: unknown };
    return typeof args.prova === "string" && args.prova.trim() !== "" ? resolve(args.prova) : null;
  } catch {
    return null;
  } finally {
    db?.close();
  }
}

/** The number in `<bank>-q12` or `<bank>-d3`; null for any other id. */
function questionNumber(questionId: string): number | null {
  const match = /-[qd](\d+)$/u.exec(questionId);
  if (match?.[1] === undefined) return null;
  const number = Number(match[1]);
  return Number.isInteger(number) && number > 0 ? number : null;
}

function ensureBankSource(rt: LearningOsRuntime, bankId: string): void {
  const sourceId = `bank:${bankId}`;
  if (rt.evidence.getSource(sourceId) !== null) return;
  rt.evidence.addSource({
    sourceId,
    hash: createHash("sha256").update(bankId).digest("hex"),
    role: "exercise",
    authority: 1,
    lineage: "independent",
    title: `Banco de questões ${bankId}`,
  });
}

/** Adds the regions to the bank JSON beside the source PDF, when it exists. */
function writeBankRegionsJson(
  rt: LearningOsRuntime,
  bankId: string,
  regions: readonly [string, QuestionRegion[]][],
): void {
  const path = bankJsonPath(rt, bankId);
  if (path === null) return;
  try {
    const parsed = JSON.parse(readFileSync(path, "utf8")) as BankFile;
    if (!Array.isArray(parsed.questions)) return;
    const byId = new Map(regions);
    for (const question of parsed.questions) {
      const found = byId.get(question.questionId);
      if (found !== undefined) {
        (question as BankFile["questions"][number] & { region?: QuestionRegion[] }).region = found.map((region) => ({
          ...region,
        }));
      }
    }
    writeFileSync(path, `${JSON.stringify(parsed, null, 2)}\n`, "utf8");
  } catch {
    // The crops are already registered; a missing bank file is not fatal.
  }
}

function bankJsonPath(rt: LearningOsRuntime, bankId: string): string | null {
  const built = buildPdfPath(rt, bankId);
  const candidates = [
    ...(built === null ? [] : [join(dirname(built), `${bankId}.json`)]),
    join(rt.paths.dataDir, "editais", `${bankId}.json`),
  ];
  return candidates.find((candidate) => existsSync(candidate)) ?? null;
}

/**
 * The header (origin, board, year, notice), the counts and one line per
 * question: `id · tipo · habilidades · primeiros 60 caracteres`. Keys and
 * rubric descriptors never appear.
 */
function showBank(rt: LearningOsRuntime, ctx: ExtensionCommandContext, bankId: string): void {
  const bank = rt.evidence.getBank(bankId);
  if (bank === null) {
    ctx.ui.notify(`banco '${bankId}' não existe.`, "error");
    return;
  }

  const stats = rt.evidence.bankStats(bankId);
  const questions = rt.evidence.listQuestions(bankId);
  const profile = bank.profileId === undefined ? null : rt.evidence.getProfile(bank.profileId);
  // S-125: a linked bank shows its skills through the profile's labels.
  const skillLabel = (skill: string): string => profile?.knowledge.find((item) => item.skill === skill)?.label ?? skill;
  const lines = [
    formatBankLine(bank),
    `Total: ${stats.total} · sem gabarito: ${stats.withoutKey} · com figuras: ${stats.withFigures}`,
  ];
  if (bank.profileId !== undefined) lines.push(`Perfil: ${bank.profileId}`);
  lines.push(`Por tipo: ${formatCounts(stats.byKind, kindOrder, (kind) => KIND_LABELS[kind as QuestionKind] ?? kind)}`);
  lines.push(`Por habilidade: ${formatCounts(stats.bySkill, (skill) => skill, skillLabel)}`);
  for (const question of questions) {
    const skills = (question.skills ?? []).map(skillLabel).join(", ") || "—";
    lines.push(
      `${question.questionId} · ${KIND_LABELS[question.kind]} · ${skills} · ${truncate(question.statement, 60)}`,
    );
  }
  ctx.ui.notify(lines.join("\n"), "info");
}

async function removeBank(rt: LearningOsRuntime, ctx: ExtensionCommandContext, bankId: string): Promise<void> {
  const bank = rt.evidence.getBank(bankId);
  if (bank === null) {
    ctx.ui.notify(`banco '${bankId}' não existe.`, "error");
    return;
  }
  if (activeSimulationUsesBank(rt, bankId)) {
    ctx.ui.notify(
      `o banco '${bankId}' está em uso por um simulado em andamento — entregue o simulado antes de removê-lo.`,
      "error",
    );
    return;
  }

  const confirmed = await ctx.ui.confirm(
    `Remover o banco '${bankId}'?`,
    "As questões, os gabaritos e as rubricas deste banco serão apagados. " +
      "Os simulados já registrados continuam legíveis.",
  );
  if (!confirmed) {
    ctx.ui.notify("Remoção cancelada.", "info");
    return;
  }

  try {
    const removed = rt.evidence.removeBank(bankId);
    // S-124: the copied figures belonged to the bank; unlink and delete them.
    if (rt.paths?.figuresDir) rmSync(bankFiguresDir(rt.paths.figuresDir, bankId), { recursive: true, force: true });
    const questions = removed.questions === 1 ? "1 questão" : `${removed.questions} questões`;
    ctx.ui.notify(`banco '${bankId}' removido · ${questions}.`, "info");
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    ctx.ui.notify(notice("Não consegui remover o banco.", technical(message)), "error");
  }
}

/** Only a running simulation of this bank blocks removal (S-121 state). */
function activeSimulationUsesBank(rt: LearningOsRuntime, bankId: string): boolean {
  const session = rt.session;
  if (session === null) return false;
  const snapshot = session.harness.snapshot();
  if (snapshot.mode !== "exam_simulation" || snapshot.submittedAt !== null) return false;
  return readExamParameters(session.target.publicParameters)?.bankId === bankId;
}

/** One `/bank` line: origin, board, year, question count and notice, no key. */
export function formatBankLine(bank: QuestionBankSummary): string {
  const origin = bank.origin === "official" ? "oficial" : "gerada por IA";
  const notice = bank.notice === undefined ? "" : ` · edital: ${bank.notice.title}`;
  const questions = bank.questionCount === 1 ? "1 questão" : `${bank.questionCount} questões`;
  return (
    `${bank.bankId} · origem: ${origin} · banca: ${bank.board ?? "—"} · ` +
    `ano: ${bank.year ?? "—"} · ${questions}${notice}`
  );
}

function kindOrder(kind: string): number {
  const order = ["multiple_choice", "short_answer", "discursive"];
  const index = order.indexOf(kind);
  return index === -1 ? order.length : index;
}

function formatCounts(
  counts: Record<string, number>,
  order: (key: string) => string | number,
  label: (key: string) => string,
): string {
  const entries = Object.entries(counts).sort(([left], [right]) => {
    const a = order(left);
    const b = order(right);
    if (typeof a === "number" && typeof b === "number") return a - b;
    return String(a).localeCompare(String(b), "pt-BR");
  });
  if (entries.length === 0) return "—";
  return entries.map(([key, count]) => `${label(key)}: ${count}`).join(" · ");
}

function truncate(text: string, limit: number): string {
  return text.length <= limit ? text : text.slice(0, limit);
}

function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}
