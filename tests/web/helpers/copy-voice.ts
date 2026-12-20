/**
 * S-236 — the copy lint for learner-facing pt-BR strings.
 *
 * It parses TypeScript and JavaScript with the compiler's AST (so comments are
 * never scanned and `action`/`technical`/`usage` arguments are easy to exempt)
 * and returns one finding per slash command, internal term, ISO date, dot
 * money or `Learning_OS: ` prefix found in a pt-BR literal.
 */
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join, relative, sep } from "node:path";
import { fileURLToPath } from "node:url";
import ts from "typescript";

interface NamesModule {
  readonly LEARNING_OS_COMMANDS: readonly string[];
}

const NAMES_URL = new URL("../../../extensions/learning-os/commands/names.ts", import.meta.url).href;
const namesModule = (await import(NAMES_URL)) as NamesModule;
const LEARNING_OS_COMMANDS = namesModule.LEARNING_OS_COMMANDS;

export const REPO_ROOT = fileURLToPath(new URL("../../../", import.meta.url));
export const ALLOWLIST_DIR = join(REPO_ROOT, "tests", "web", "copy-voice-allowlist");

const SCAN_ROOTS: readonly { dir: string; extension: string }[] = [
  { dir: "extensions/learning-os", extension: ".ts" },
  { dir: "web/public", extension: ".js" },
  { dir: "web/views", extension: ".ts" },
];

const EXEMPT_CALLS = new Set(["action", "technical", "usage"]);

const PT_BR_WORDS = /\b(?:não|use|para|com|sem|seu|sua|ainda|foi|está)\b/iu;
const ACCENTED_LETTER = /[áàâãäéèêëíìîïóòôõöúùûüç]/iu;

const INTERNAL_EXACT = [
  "sem_modelo",
  "sem_acesso",
  "sem_execucao",
  "sem_selecao",
  "targetId",
  "hintLevel",
  "sourceVisibility",
  "closed_production",
  "new_item_execution",
  "later_retrieval",
  "ponder-bragg-2theta",
  "draft-3f2a",
];
const INTERNAL_WORDS = ["helper", "slot", "rubric", "setting", "phase"];
const INTERNAL_EXACT_PATTERN = new RegExp(`\\b(?:${INTERNAL_EXACT.map(escapeRegExp).join("|")})\\b`, "gu");
const INTERNAL_WORD_PATTERN = new RegExp(`\\b(?:${INTERNAL_WORDS.join("|")})\\b`, "giu");
const PROVIDER_PATTERN =
  /\b(?:moonshotai|moonshot|openai|anthropic|google|deepseek|openrouter)\/[a-z0-9][a-z0-9._-]*\b/gu;
const ISO_DATE_PATTERN = /\d{4}-\d{2}-\d{2}/gu;
const DOT_MONEY_PATTERN = /US\$ ?\d+\.\d+/gu;
const PREFIX = "Learning_OS: ";

export type CopyFindingKind = "command" | "internal" | "date" | "money" | "prefix";

export interface CopyFinding {
  file: string;
  line: number;
  kind: CopyFindingKind;
  match: string;
  text: string;
}

export interface AllowlistEntry {
  group: string;
  path: string;
  count: number;
}

function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/gu, "\\$&");
}

function normalizePath(path: string): string {
  return path.split(sep).join("/");
}

function isTestFile(name: string): boolean {
  return /\.(?:test|spec)\.[cm]?[jt]sx?$/u.test(name) || name.startsWith(".");
}

/** S-236 — the two-part heuristic for "looks like pt-BR learner text". */
export function isLearnerText(text: string): boolean {
  return typeof text === "string" && text.length >= 12 && (ACCENTED_LETTER.test(text) || PT_BR_WORDS.test(text));
}

function buildCommandPattern(commandNames: readonly string[]): RegExp | null {
  const names = [...new Set(commandNames.filter((name) => typeof name === "string" && name.length > 0))].sort(
    (left, right) => right.length - left.length,
  );
  if (names.length === 0) return null;
  return new RegExp(`(?<![A-Za-z0-9_./-])/(?:${names.map(escapeRegExp).join("|")})(?![A-Za-z0-9_-])`, "gu");
}

interface LiteralFinding {
  kind: CopyFindingKind;
  match: string;
  index: number;
}

/** Findings inside one literal, without file or line metadata. */
export function findLiteralFindings(
  text: string,
  commandNames: readonly string[] = LEARNING_OS_COMMANDS,
): LiteralFinding[] {
  if (!isLearnerText(text)) return [];
  const found: LiteralFinding[] = [];
  const commandPattern = buildCommandPattern(commandNames);
  if (commandPattern !== null) {
    for (const match of text.matchAll(commandPattern)) {
      found.push({ kind: "command", match: match[0], index: match.index ?? 0 });
    }
  }
  for (const match of text.matchAll(new RegExp(INTERNAL_EXACT_PATTERN.source, INTERNAL_EXACT_PATTERN.flags))) {
    found.push({ kind: "internal", match: match[0], index: match.index ?? 0 });
  }
  for (const match of text.matchAll(new RegExp(INTERNAL_WORD_PATTERN.source, INTERNAL_WORD_PATTERN.flags))) {
    found.push({ kind: "internal", match: match[0], index: match.index ?? 0 });
  }
  for (const match of text.matchAll(new RegExp(PROVIDER_PATTERN.source, PROVIDER_PATTERN.flags))) {
    found.push({ kind: "internal", match: match[0], index: match.index ?? 0 });
  }
  for (const match of text.matchAll(new RegExp(ISO_DATE_PATTERN.source, ISO_DATE_PATTERN.flags))) {
    found.push({ kind: "date", match: match[0], index: match.index ?? 0 });
  }
  for (const match of text.matchAll(new RegExp(DOT_MONEY_PATTERN.source, DOT_MONEY_PATTERN.flags))) {
    found.push({ kind: "money", match: match[0], index: match.index ?? 0 });
  }
  if (text.startsWith(PREFIX)) found.push({ kind: "prefix", match: PREFIX, index: 0 });
  return found.sort((left, right) => left.index - right.index);
}

/** Counts the findings in a single literal (used by the focused acceptance tests). */
export function countLiteralFindings(text: string, commandNames: readonly string[] = LEARNING_OS_COMMANDS): number {
  return findLiteralFindings(text, commandNames).length;
}

function isExemptCallee(expression: ts.Expression): boolean {
  if (ts.isIdentifier(expression)) return EXEMPT_CALLS.has(expression.text);
  if (ts.isPropertyAccessExpression(expression)) return EXEMPT_CALLS.has(expression.name.text);
  return false;
}

function isConsoleCallee(expression: ts.Expression): boolean {
  if (ts.isPropertyAccessExpression(expression)) {
    if (ts.isIdentifier(expression.expression) && expression.expression.text === "console") return true;
    return isConsoleCallee(expression.expression);
  }
  if (ts.isElementAccessExpression(expression)) {
    if (ts.isIdentifier(expression.expression) && expression.expression.text === "console") return true;
    return isConsoleCallee(expression.expression);
  }
  return false;
}

function isExemptCall(node: ts.CallExpression): boolean {
  return isExemptCallee(node.expression) || isConsoleCallee(node.expression);
}

function templateLiteralText(node: ts.TemplateExpression): string {
  const parts = [node.head.text];
  for (const span of node.templateSpans) parts.push(span.literal.text);
  return parts.join("");
}

function scriptKindFor(filePath: string): ts.ScriptKind {
  if (filePath.endsWith(".tsx")) return ts.ScriptKind.TSX;
  if (filePath.endsWith(".ts")) return ts.ScriptKind.TS;
  if (filePath.endsWith(".jsx")) return ts.ScriptKind.JSX;
  return ts.ScriptKind.JS;
}

/** Scans one source string and returns every copy-voice finding in it. */
export function scanSource(
  filePath: string,
  source: string,
  commandNames: readonly string[] = LEARNING_OS_COMMANDS,
): CopyFinding[] {
  const sourceFile = ts.createSourceFile(filePath, source, ts.ScriptTarget.Latest, true, scriptKindFor(filePath));
  const findings: CopyFinding[] = [];

  const processLiteral = (text: string, node: ts.Node): void => {
    const position = sourceFile.getLineAndCharacterOfPosition(node.getStart(sourceFile));
    for (const finding of findLiteralFindings(text, commandNames)) {
      findings.push({
        file: normalizePath(filePath),
        line: position.line + 1,
        kind: finding.kind,
        match: finding.match,
        text,
      });
    }
  };

  const visit = (node: ts.Node, exempt: boolean): void => {
    if (ts.isCallExpression(node)) {
      const skip = isExemptCall(node);
      visit(node.expression, exempt);
      for (const typeArgument of node.typeArguments ?? []) visit(typeArgument, exempt);
      for (const argument of node.arguments) visit(argument, exempt || skip);
      return;
    }
    if (ts.isTemplateExpression(node)) {
      if (!exempt) processLiteral(templateLiteralText(node), node);
      for (const span of node.templateSpans) visit(span.expression, exempt);
      return;
    }
    if (ts.isStringLiteral(node) || ts.isNoSubstitutionTemplateLiteral(node)) {
      if (!exempt) processLiteral(node.text, node);
      return;
    }
    ts.forEachChild(node, (child) => visit(child, exempt));
  };

  visit(sourceFile, false);
  return findings;
}

/** Every scanned path, relative to `rootDir` and in POSIX form. */
export function listScannedFiles(rootDir: string = REPO_ROOT): string[] {
  const files: string[] = [];

  const walk = (absoluteDir: string, extension: string): void => {
    if (!existsSync(absoluteDir)) return;
    for (const entry of readdirSync(absoluteDir, { withFileTypes: true })) {
      const absolute = join(absoluteDir, entry.name);
      if (entry.isDirectory()) {
        if (entry.name === "node_modules" || entry.name === ".git" || entry.name === "__tests__") continue;
        walk(absolute, extension);
        continue;
      }
      if (!entry.isFile()) continue;
      if (!entry.name.endsWith(extension)) continue;
      if (entry.name === "notice.ts" || isTestFile(entry.name)) continue;
      files.push(normalizePath(relative(rootDir, absolute)));
    }
  };

  for (const root of SCAN_ROOTS) walk(join(rootDir, ...root.dir.split("/")), root.extension);
  return files.sort();
}

/** Scans every file under the three lint roots. */
export function scanRepository(
  rootDir: string = REPO_ROOT,
  commandNames: readonly string[] = LEARNING_OS_COMMANDS,
): Record<string, CopyFinding[]> {
  const result: Record<string, CopyFinding[]> = {};
  for (const path of listScannedFiles(rootDir)) {
    const absolute = join(rootDir, ...path.split("/"));
    result[path] = scanSource(path, readFileSync(absolute, "utf8"), commandNames);
  }
  return result;
}

/** Reads every existing allowlist JSON, as `{ group, path, count }` entries. */
export function readAllowlists(rootDir: string = REPO_ROOT): AllowlistEntry[] {
  const directory = join(rootDir, "tests", "web", "copy-voice-allowlist");
  if (!existsSync(directory)) return [];
  const entries: AllowlistEntry[] = [];
  const files = readdirSync(directory)
    .filter((name) => name.endsWith(".json"))
    .sort();
  for (const name of files) {
    const parsed = JSON.parse(readFileSync(join(directory, name), "utf8")) as unknown;
    if (parsed === null || typeof parsed !== "object" || Array.isArray(parsed)) continue;
    for (const [path, rawCount] of Object.entries(parsed as Record<string, unknown>)) {
      entries.push({ group: name.replace(/\.json$/u, ""), path: normalizePath(path), count: Number(rawCount) });
    }
  }
  return entries;
}
