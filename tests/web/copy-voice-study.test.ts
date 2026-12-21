/**
 * S-240 — the study commands (and data and course commands) speak plain
 * pt-BR: no slash commands inline, no internal terms, ISO dates, dot money or
 * `Learning_OS: ` prefix in learner text, and every next step offered by a
 * notice is an action line built with the S-236 notice helpers.
 */
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, it } from "node:test";
import ts from "typescript";

import { ACTION_MARK, DETAIL_MARK } from "../../extensions/learning-os/notice.ts";
import { type CopyFinding, REPO_ROOT, scanSource } from "./helpers/copy-voice.ts";

const STUDY_FILES = [
  "extensions/learning-os/commands/close.ts",
  "extensions/learning-os/commands/contest.ts",
  "extensions/learning-os/commands/retrieve.ts",
  "extensions/learning-os/commands/status.ts",
  "extensions/learning-os/commands/study-resume.ts",
  "extensions/learning-os/commands/study.ts",
  "extensions/learning-os/commands/data/backup.ts",
  "extensions/learning-os/commands/data/note.ts",
  "extensions/learning-os/commands/data/profile.ts",
  "extensions/learning-os/commands/data/remind.ts",
  "extensions/learning-os/commands/data/routine.ts",
  "extensions/learning-os/commands/data/scan.ts",
  "extensions/learning-os/commands/data/sync.ts",
  "extensions/learning-os/commands/data/today.ts",
  "extensions/learning-os/commands/course/next.ts",
] as const;

function sourceOf(path: string): string {
  return readFileSync(join(REPO_ROOT, ...path.split("/")), "utf8");
}

function findingsOf(path: string): CopyFinding[] {
  return scanSource(path, sourceOf(path));
}

function findingsWithKinds(kinds: readonly CopyFinding["kind"][]): string[] {
  const found: string[] = [];
  for (const path of STUDY_FILES) {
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

describe("S-240 — study copy voice", () => {
  it("study files have no inline slash command in learner text", () => {
    assert.deepEqual(findingsWithKinds(["command"]), []);
  });

  it("study files have no internal term, ISO date or dot money in learner text", () => {
    assert.deepEqual(findingsWithKinds(["internal", "date", "money", "prefix"]), []);
  });

  it("study notices that offer a next step carry it as an action line", () => {
    const problems: string[] = [];
    let actions = 0;
    for (const path of STUDY_FILES) {
      const source = sourceOf(path);
      assert.equal(source.includes(ACTION_MARK), false, `${path} writes the action mark by hand`);
      assert.equal(source.includes(DETAIL_MARK), false, `${path} writes the detail mark by hand`);
      problems.push(...scanActionCalls(path, source));
      actions += (source.match(/\baction\(/gu) ?? []).length;
    }
    assert.deepEqual(problems, []);
    assert.ok(actions > 0, "study notices offer next steps through action lines");

    const study = sourceOf("extensions/learning-os/commands/study.ts");
    assert.match(study, /action\("Abrir a remediação", "\/remediate"\)/u);
    assert.match(study, /action\("Gerar os itens", `\/library items \$\{sourceId\} --chapter \$\{chapter\.ord\}`\)/u);

    const close = sourceOf("extensions/learning-os/commands/close.ts");
    assert.match(close, /action\("Iniciar um estudo", "\/study"\)/u);

    const note = sourceOf("extensions/learning-os/commands/data/note.ts");
    assert.match(note, /action\("Editar uma entrada", "\/note edit <id> <texto>"\)/u);
    assert.match(note, /action\("Apagar uma entrada", "\/note delete <id>"\)/u);

    const routine = sourceOf("extensions/learning-os/commands/data/routine.ts");
    assert.match(routine, /action\("Configurar a rotina", "\/routine set <dia> <HH:MM-HH:MM>"\)/u);

    const sync = sourceOf("extensions/learning-os/commands/data/sync.ts");
    assert.match(sync, /action\("Trazer o progresso", "\/sync import"\)/u);
    assert.match(sync, /action\("Fechar o exercício", "\/close"\)/u);

    const next = sourceOf("extensions/learning-os/commands/course/next.ts");
    assert.match(next, /action\("Escolher um percurso", "\/next --course <id>"\)/u);
  });
});
