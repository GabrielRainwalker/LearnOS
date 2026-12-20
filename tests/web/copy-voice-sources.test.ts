/**
 * S-238 — the source commands speak plain pt-BR: no inline slash command in a
 * sentence, no internal term/date/dot money, and every next step is an action
 * line built with the S-236 notice helpers.
 */
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, it } from "node:test";
import ts from "typescript";

import { ACTION_MARK, DETAIL_MARK } from "../../extensions/learning-os/notice.ts";
import { type CopyFinding, REPO_ROOT, scanSource } from "./helpers/copy-voice.ts";

const NAMES_URL = new URL("../../extensions/learning-os/commands/names.ts", import.meta.url).href;
const { LEARNING_OS_COMMANDS } = (await import(NAMES_URL)) as { LEARNING_OS_COMMANDS: readonly string[] };

const SOURCE_FILES = [
  "extensions/learning-os/commands/sources/approve-synthesis.ts",
  "extensions/learning-os/commands/sources/bank.ts",
  "extensions/learning-os/commands/sources/concurso.ts",
  "extensions/learning-os/commands/sources/coverage.ts",
  "extensions/learning-os/commands/sources/deepen.ts",
  "extensions/learning-os/commands/sources/figure.ts",
  "extensions/learning-os/commands/sources/library.ts",
  "extensions/learning-os/commands/sources/listening.ts",
  "extensions/learning-os/commands/sources/review.ts",
  "extensions/learning-os/commands/sources/sources.ts",
  "extensions/learning-os/commands/sources/synthesis.ts",
  "extensions/learning-os/commands/sources/synthesize.ts",
  "extensions/learning-os/commands/sources/video.ts",
] as const;

function sourceText(path: string): string {
  return readFileSync(join(REPO_ROOT, ...path.split("/")), "utf8");
}

function findingsOf(kinds: readonly CopyFinding["kind"][]): Array<{ file: string; finding: CopyFinding }> {
  const found: Array<{ file: string; finding: CopyFinding }> = [];
  for (const path of SOURCE_FILES) {
    for (const finding of scanSource(path, sourceText(path))) {
      if (kinds.includes(finding.kind)) found.push({ file: path, finding });
    }
  }
  return found;
}

const COMMAND_PATTERN = new RegExp(
  `(?<![A-Za-z0-9_./-])/(?:${[...new Set(LEARNING_OS_COMMANDS)]
    .sort((left, right) => right.length - left.length)
    .map((name) => name.replace(/[.*+?^${}()|[\]\\]/gu, "\\$&"))
    .join("|")})(?![A-Za-z0-9_-])`,
  "u",
);

type Exempt = "action" | "technical" | "usage" | "console" | null;

function calleeName(expression: ts.Expression): string | null {
  if (ts.isIdentifier(expression)) return expression.text;
  if (ts.isPropertyAccessExpression(expression)) return expression.name.text;
  return null;
}

function literalText(node: ts.Expression): string | null {
  if (ts.isStringLiteral(node) || ts.isNoSubstitutionTemplateLiteral(node)) return node.text;
  if (ts.isTemplateExpression(node)) {
    const parts = [node.head.text];
    for (const span of node.templateSpans) parts.push(span.literal.text);
    return parts.join("");
  }
  return null;
}

function scanFile(path: string, source: string): string[] {
  const sourceFile = ts.createSourceFile(path, source, ts.ScriptTarget.Latest, true, ts.ScriptKind.TS);
  const problems: string[] = [];

  const markViolation = (node: ts.Node, text: string, message: string): void => {
    const position = sourceFile.getLineAndCharacterOfPosition(node.getStart(sourceFile));
    problems.push(`${path}:${position.line + 1}: ${message} (${JSON.stringify(text)})`);
  };

  const visit = (node: ts.Node, exempt: Exempt, inActionLabel: boolean): void => {
    if (ts.isCallExpression(node)) {
      const name = calleeName(node.expression);
      if (name === "action") {
        const [label, command] = node.arguments;
        assert.ok(label !== undefined && command !== undefined, `${path}: action needs a label and a command`);
        const labelText = literalText(label);
        if (labelText !== null) {
          assert.equal(COMMAND_PATTERN.test(labelText), false, `${path}: action label carries a command: ${labelText}`);
        }
        const commandText = literalText(command);
        if (commandText !== null) {
          assert.ok(
            commandText.startsWith("/"),
            `${path}: action command must start with a slash command: ${commandText}`,
          );
        }
      }
      const childExempt: Exempt =
        name === "action" || name === "technical" || name === "usage"
          ? name
          : name === "error" || name === "warn" || name === "log" || name === "info"
            ? "console"
            : null;
      visit(node.expression, exempt, inActionLabel);
      for (const typeArgument of node.typeArguments ?? []) visit(typeArgument, exempt, inActionLabel);
      for (const argument of node.arguments) {
        visit(argument, childExempt ?? exempt, name === "action" && argument === node.arguments[0]);
      }
      return;
    }

    if (ts.isStringLiteral(node) || ts.isNoSubstitutionTemplateLiteral(node) || ts.isTemplateExpression(node)) {
      if (exempt === null && !inActionLabel) {
        const text = literalText(node) ?? node.getText(sourceFile);
        if (COMMAND_PATTERN.test(text)) {
          markViolation(node, text, "a slash command outside an action/usage/technical line is not an action line");
        }
      }
      if (ts.isTemplateExpression(node)) {
        for (const span of node.templateSpans) visit(span.expression, exempt, inActionLabel);
      }
      return;
    }

    ts.forEachChild(node, (child) => visit(child, exempt, inActionLabel));
  };

  visit(sourceFile, null, false);
  return problems;
}

describe("S-238 — source commands copy voice", () => {
  it("sources files have no inline slash command in learner text", () => {
    assert.deepEqual(
      findingsOf(["command"]).map(({ file, finding }) => `${file}:${finding.line} ${finding.match}`),
      [],
    );
  });

  it("sources files have no internal term, ISO date or dot money in learner text", () => {
    assert.deepEqual(
      findingsOf(["internal", "date", "money", "prefix"]).map(
        ({ file, finding }) => `${file}:${finding.line} ${finding.kind} ${finding.match}`,
      ),
      [],
    );
  });

  it("sources notices that offer a next step carry it as an action line", () => {
    const problems: string[] = [];
    let actions = 0;
    for (const path of SOURCE_FILES) {
      const source = sourceText(path);
      assert.equal(source.includes(ACTION_MARK), false, `${path} writes the action mark by hand`);
      assert.equal(source.includes(DETAIL_MARK), false, `${path} writes the detail mark by hand`);
      problems.push(...scanFile(path, source));
      actions += (source.match(/\baction\(/gu) ?? []).length;
    }
    assert.deepEqual(problems, []);
    assert.ok(actions > 0, "the source commands offer next steps through action lines");
  });
});
