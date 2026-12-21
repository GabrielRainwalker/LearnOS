/**
 * S-239 — background jobs, hooks, widget and tutor tools speak plain pt-BR: no
 * slash commands inline, no internal terms, ISO dates, dot money or the
 * `Learning_OS: ` prefix in learner text, and every next step offered by a
 * notice is an action line built with the S-236 notice helpers.
 */
import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, it } from "node:test";
import ts from "typescript";

import { ACTION_MARK, DETAIL_MARK } from "../../extensions/learning-os/notice.ts";
import { type CopyFinding, REPO_ROOT, scanSource } from "./helpers/copy-voice.ts";

const BACKGROUND_FILES = [
  "extensions/learning-os/bank-build.ts",
  "extensions/learning-os/bank-generate.ts",
  "extensions/learning-os/budget-gate.ts",
  "extensions/learning-os/chapters-helper.ts",
  "extensions/learning-os/classify-helper.ts",
  "extensions/learning-os/edital-draft.ts",
  "extensions/learning-os/extract-helper.ts",
  "extensions/learning-os/gaps-sync.ts",
  "extensions/learning-os/helper-call.ts",
  "extensions/learning-os/hooks.ts",
  "extensions/learning-os/library-gaps.ts",
  "extensions/learning-os/link-check.ts",
  "extensions/learning-os/reading-generate.ts",
  "extensions/learning-os/relations-suggest.ts",
  "extensions/learning-os/routing.ts",
  "extensions/learning-os/rubric-helper.ts",
  "extensions/learning-os/search-moonshot.ts",
  "extensions/learning-os/source-finder.ts",
  "extensions/learning-os/sync-notice.ts",
  "extensions/learning-os/synthesis-compare.ts",
  "extensions/learning-os/synthesis-helper.ts",
  "extensions/learning-os/video-suggest.ts",
  "extensions/learning-os/vision-helper.ts",
  "extensions/learning-os/widget.ts",
  "extensions/learning-os/tools/investigation-note.ts",
  "extensions/learning-os/tools/source-outline.ts",
  "extensions/learning-os/tools/source-read.ts",
  "extensions/learning-os/tools/study-status.ts",
  "extensions/learning-os/tools/synthesis-read.ts",
  "extensions/learning-os/tools/tutor-turn.ts",
  "extensions/learning-os/runtime.ts",
  "extensions/learning-os/stores.ts",
  "extensions/learning-os/usage.ts",
  "web/public/shell/context.js",
] as const;

function sourceOf(path: string): string {
  return readFileSync(join(REPO_ROOT, ...path.split("/")), "utf8");
}

function findingsOf(path: string): CopyFinding[] {
  return scanSource(path, sourceOf(path));
}

function findingsWithKinds(kinds: readonly CopyFinding["kind"][]): string[] {
  const found: string[] = [];
  for (const path of BACKGROUND_FILES) {
    for (const finding of findingsOf(path)) {
      if (kinds.includes(finding.kind)) {
        found.push(`${path}:${finding.line} ${finding.kind} ${finding.match}`);
      }
    }
  }
  return found;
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

function calleeName(expression: ts.Expression): string | null {
  if (ts.isIdentifier(expression)) return expression.text;
  if (ts.isPropertyAccessExpression(expression)) return expression.name.text;
  return null;
}

/** Every action line has a short label and a slash command; no mark is typed by hand. */
function scanActionCalls(path: string, source: string): string[] {
  const sourceFile = ts.createSourceFile(path, source, ts.ScriptTarget.Latest, true, ts.ScriptKind.TS);
  const problems: string[] = [];
  const visit = (node: ts.Node): void => {
    if (ts.isCallExpression(node) && calleeName(node.expression) === "action") {
      const [label, command] = node.arguments;
      assert.ok(label !== undefined && command !== undefined, `${path}: action needs a label and a command`);
      const labelText = literalText(label);
      if (labelText !== null && /(?:^|\s)\/[a-z]/u.test(labelText)) {
        problems.push(`${path}: action label carries a command: ${labelText}`);
      }
      const commandText = literalText(command);
      if (commandText !== null && !commandText.startsWith("/")) {
        problems.push(`${path}: action command must start with a slash: ${commandText}`);
      }
    }
    ts.forEachChild(node, visit);
  };
  visit(sourceFile);
  return problems;
}

describe("S-239 — background copy voice", () => {
  it("background files have no inline slash command in learner text", () => {
    assert.deepEqual(findingsWithKinds(["command"]), []);
  });

  it("background files have no internal term, ISO date or dot money in learner text", () => {
    assert.deepEqual(findingsWithKinds(["internal", "date", "money", "prefix"]), []);
    assert.equal(
      existsSync(join(REPO_ROOT, "tests", "web", "copy-voice-allowlist", "background.json")),
      false,
      "the background allowlist is gone once its files have no findings",
    );
  });

  it("background notices that offer a next step carry it as an action line", () => {
    const problems: string[] = [];
    let actions = 0;
    for (const path of BACKGROUND_FILES) {
      const source = sourceOf(path);
      assert.equal(source.includes(ACTION_MARK), false, `${path} writes the action mark by hand`);
      assert.equal(source.includes(DETAIL_MARK), false, `${path} writes the detail mark by hand`);
      problems.push(...scanActionCalls(path, source));
      actions += (source.match(/\baction\(/gu) ?? []).length;
    }
    assert.deepEqual(problems, []);
    assert.ok(actions > 0, "background notices offer next steps through action lines");

    const widget = sourceOf("extensions/learning-os/widget.ts");
    assert.match(widget, /action\("Confirmar a transcrição", "\/scan confirm"\)/u);
    assert.match(widget, /action\("Editar a transcrição", "\/scan edit"\)/u);

    const budget = sourceOf("extensions/learning-os/budget-gate.ts");
    assert.match(budget, /action\("Ver o limite", "\/budget"\)/u);

    const hooks = sourceOf("extensions/learning-os/hooks.ts");
    assert.match(hooks, /action\("Continuar a sessão", "\/study-resume"\)/u);

    const sync = sourceOf("extensions/learning-os/sync-notice.ts");
    assert.match(sync, /action\("Trazer", "\/sync import"\)/u);
  });
});
