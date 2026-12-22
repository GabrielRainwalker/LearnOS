/**
 * S-255 — the list-shape guard for the served client.
 *
 * `children`, `childNodes`, `querySelectorAll(...)`, `options` and `elements`
 * are DOM collections, not arrays. Calling `.filter`/`.forEach`/... directly on
 * them throws in a real browser while the hand-made test shim stayed green.
 * The second rule catches the same class written as
 * `Array.isArray(node.children) ? node.children : []`: in a browser that
 * expression is always `[]` and walks no child at all.
 */
import assert from "node:assert/strict";
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join, relative, sep } from "node:path";
import { describe, it } from "node:test";
import { fileURLToPath } from "node:url";
import ts from "typescript";

type FindingKind = "array-method" | "isArray-fallback";

interface Finding {
  file: string;
  line: number;
  kind: FindingKind;
  snippet: string;
}

interface AllowlistEntry {
  file: string;
  line: number;
  kind: FindingKind;
  reason: string;
}

const REPO_ROOT = fileURLToPath(new URL("../../", import.meta.url));
const CLIENT_ROOT = join(REPO_ROOT, "web", "public");

const ARRAY_METHODS = new Set([
  "at",
  "concat",
  "copyWithin",
  "entries",
  "every",
  "fill",
  "filter",
  "find",
  "findIndex",
  "findLast",
  "findLastIndex",
  "flat",
  "flatMap",
  "forEach",
  "includes",
  "indexOf",
  "join",
  "keys",
  "lastIndexOf",
  "map",
  "pop",
  "push",
  "reduce",
  "reduceRight",
  "reverse",
  "shift",
  "slice",
  "some",
  "sort",
  "splice",
  "toReversed",
  "toSorted",
  "toSpliced",
  "unshift",
  "values",
  "with",
]);

const COLLECTION_PROPERTIES = new Set(["children", "childNodes", "options", "elements"]);
const CHILD_PROPERTIES = new Set(["children", "childNodes"]);

/**
 * Existing lines known to trip the guard. Only S-262's line is in another
 * spec's scope; the other two predate S-255 in files S-255 must not edit.
 */
const ALLOWLIST: readonly AllowlistEntry[] = [
  {
    file: "web/public/areas/revisoes.js",
    line: 344,
    kind: "isArray-fallback",
    // S-262 fixes dedupeCalendarLine to walk Array.from(node.children) and
    // removes this allowlist entry.
    reason: "S-262 fixes the Lembretes tree walk; S-262 removes this entry.",
  },
  {
    file: "web/public/shell.js",
    line: 58,
    kind: "isArray-fallback",
    reason: "Pre-existing markActiveMenu fallback outside S-255's files touched; follow-up.",
  },
  {
    file: "web/public/ui-dialog.js",
    line: 149,
    kind: "isArray-fallback",
    reason: "Pre-existing focusableNodes walk outside S-255's files touched; follow-up.",
  },
];

function normalizeText(node: ts.Node, sourceFile: ts.SourceFile): string {
  return node.getText(sourceFile).replace(/\?\./gu, ".").replace(/\s+/gu, " ").trim();
}

function isDomCollection(node: ts.Expression): boolean {
  if (ts.isPropertyAccessExpression(node)) return COLLECTION_PROPERTIES.has(node.name.text);
  if (
    ts.isCallExpression(node) &&
    ts.isPropertyAccessExpression(node.expression) &&
    node.expression.name.text === "querySelectorAll"
  ) {
    return true;
  }
  if (ts.isParenthesizedExpression(node) || ts.isNonNullExpression(node)) return isDomCollection(node.expression);
  if (
    ts.isBinaryExpression(node) &&
    (node.operatorToken.kind === ts.SyntaxKind.QuestionQuestionToken ||
      node.operatorToken.kind === ts.SyntaxKind.BarBarToken)
  ) {
    return isDomCollection(node.left) || isDomCollection(node.right);
  }
  return false;
}

function isArrayIsArrayCall(expression: ts.Expression, argumentText: string, sourceFile: ts.SourceFile): boolean {
  if (!ts.isCallExpression(expression) || !ts.isPropertyAccessExpression(expression.expression)) return false;
  const callee = expression.expression;
  if (callee.expression.getText(sourceFile) !== "Array" || callee.name.text !== "isArray") return false;
  const argument = expression.arguments[0];
  return argument !== undefined && normalizeText(argument, sourceFile) === argumentText;
}

function conditionGuards(expression: ts.Expression, argumentText: string, sourceFile: ts.SourceFile): boolean {
  if (isArrayIsArrayCall(expression, argumentText, sourceFile)) return true;
  if (ts.isBinaryExpression(expression) && expression.operatorToken.kind === ts.SyntaxKind.AmpersandAmpersandToken) {
    return (
      conditionGuards(expression.left, argumentText, sourceFile) ||
      conditionGuards(expression.right, argumentText, sourceFile)
    );
  }
  return false;
}

function isWithin(container: ts.Node, node: ts.Node): boolean {
  return node.getStart() >= container.getStart() && node.getEnd() <= container.getEnd();
}

/**
 * `if (Array.isArray(x.options)) x.options.forEach(...)` only operates on an
 * actual array; it is not a DOM collection call. The ternary fallback with
 * `: []` is handled separately because in a browser it silently hides child
 * nodes instead of throwing.
 */
function guardedByArrayIsArray(node: ts.CallExpression, receiver: ts.Expression, sourceFile: ts.SourceFile): boolean {
  const argumentText = normalizeText(receiver, sourceFile);
  let current: ts.Node | undefined = node.parent;
  while (current !== undefined) {
    if (
      ts.isConditionalExpression(current) &&
      isWithin(current.whenTrue, node) &&
      conditionGuards(current.condition, argumentText, sourceFile)
    ) {
      return true;
    }
    if (
      ts.isIfStatement(current) &&
      isWithin(current.thenStatement, node) &&
      conditionGuards(current.expression, argumentText, sourceFile)
    ) {
      return true;
    }
    current = current.parent;
  }
  return false;
}

function collectionArgumentOf(condition: ts.Expression, sourceFile: ts.SourceFile): ts.PropertyAccessExpression | null {
  if (!ts.isCallExpression(condition) || !ts.isPropertyAccessExpression(condition.expression)) return null;
  const callee = condition.expression;
  if (callee.expression.getText(sourceFile) !== "Array" || callee.name.text !== "isArray") return null;
  const argument = condition.arguments[0];
  if (argument === undefined || !ts.isPropertyAccessExpression(argument) || !CHILD_PROPERTIES.has(argument.name.text)) {
    return null;
  }
  return argument;
}

function sameCollection(
  candidate: ts.Expression,
  collection: ts.PropertyAccessExpression,
  sourceFile: ts.SourceFile,
): boolean {
  if (!ts.isPropertyAccessExpression(candidate)) return false;
  if (candidate.name.text !== collection.name.text) return false;
  return normalizeText(candidate.expression, sourceFile) === normalizeText(collection.expression, sourceFile);
}

function scanSource(source: string, fileName: string): Finding[] {
  const sourceFile = ts.createSourceFile(fileName, source, ts.ScriptTarget.Latest, true, ts.ScriptKind.JS);
  const findings: Finding[] = [];
  const report = (node: ts.Node, kind: FindingKind): void => {
    const { line } = sourceFile.getLineAndCharacterOfPosition(node.getStart(sourceFile));
    findings.push({
      file: fileName,
      line: line + 1,
      kind,
      snippet: node.getText(sourceFile).replace(/\s+/gu, " ").trim().slice(0, 140),
    });
  };
  const visit = (node: ts.Node): void => {
    if (
      ts.isCallExpression(node) &&
      ts.isPropertyAccessExpression(node.expression) &&
      ARRAY_METHODS.has(node.expression.name.text) &&
      isDomCollection(node.expression.expression) &&
      !guardedByArrayIsArray(node, node.expression.expression, sourceFile)
    ) {
      report(node, "array-method");
    }
    if (ts.isConditionalExpression(node)) {
      const collection = collectionArgumentOf(node.condition, sourceFile);
      if (collection !== null && ts.isArrayLiteralExpression(node.whenFalse) && node.whenFalse.elements.length === 0) {
        const trueBranch = node.whenTrue;
        const direct = sameCollection(trueBranch, collection, sourceFile);
        const methodCall =
          ts.isCallExpression(trueBranch) &&
          ts.isPropertyAccessExpression(trueBranch.expression) &&
          ARRAY_METHODS.has(trueBranch.expression.name.text) &&
          sameCollection(trueBranch.expression.expression, collection, sourceFile);
        if (direct || methodCall) report(node, "isArray-fallback");
      }
    }
    ts.forEachChild(node, visit);
  };
  visit(sourceFile);
  return findings;
}

function clientFiles(directory: string): string[] {
  const files: string[] = [];
  for (const entry of readdirSync(directory)) {
    const full = join(directory, entry);
    if (statSync(full).isDirectory()) files.push(...clientFiles(full));
    else if (full.endsWith(".js")) files.push(full);
  }
  return files;
}

function scanClientTree(): Finding[] {
  const findings: Finding[] = [];
  for (const file of clientFiles(CLIENT_ROOT)) {
    const relativePath = relative(REPO_ROOT, file).split(sep).join("/");
    findings.push(...scanSource(readFileSync(file, "utf8"), relativePath));
  }
  return findings;
}

function isAllowlisted(finding: Finding): boolean {
  return ALLOWLIST.some(
    (entry) => entry.file === finding.file && entry.line === finding.line && entry.kind === finding.kind,
  );
}

describe("S-255 — DOM collection list-shape guard", () => {
  it("client code never calls array methods on DOM collections directly", () => {
    const preFix = scanSource("const existing = (nav.children ?? []).filter(isMenuLink);", "sample.js");
    assert.ok(
      preFix.some((finding) => finding.kind === "array-method"),
      "the pre-055b3f0 line (nav.children ?? []).filter(...) must be rejected",
    );
    for (const sample of [
      'const ids = document.querySelectorAll("a").map((node) => node.id);',
      "node.childNodes.forEach((child) => walk(child));",
      "const shown = select.options.filter((option) => option.selected);",
      "const first = form.elements.slice(0);",
    ]) {
      assert.ok(
        scanSource(sample, "sample.js").some((finding) => finding.kind === "array-method"),
        `must reject ${sample}`,
      );
    }
    for (const safe of [
      'const links = Array.from(document.querySelectorAll("a")).filter(Boolean);',
      "const children = [...node.children].filter((child) => child.nodeType === 1);",
    ]) {
      assert.deepEqual(
        scanSource(safe, "safe.js").filter((finding) => finding.kind === "array-method"),
        [],
        `must accept ${safe}`,
      );
    }

    const unexpected = scanClientTree().filter((finding) => finding.kind === "array-method" && !isAllowlisted(finding));
    assert.deepEqual(
      unexpected,
      [],
      "client code calls an array method directly on a DOM collection; wrap it with Array.from or a spread",
    );
  });

  it("client code never reads children through Array.isArray with an empty fallback", () => {
    for (const sample of [
      "const children = Array.isArray(node.children) ? node.children : [];",
      "const children = Array.isArray(node.childNodes) ? node.childNodes : [];",
    ]) {
      assert.ok(
        scanSource(sample, "sample.js").some((finding) => finding.kind === "isArray-fallback"),
        `must reject ${sample}`,
      );
    }
    assert.deepEqual(
      scanSource("const children = Array.from(node.children ?? []);", "safe.js").filter(
        (finding) => finding.kind === "isArray-fallback",
      ),
      [],
    );

    const unexpected = scanClientTree().filter(
      (finding) => finding.kind === "isArray-fallback" && !isAllowlisted(finding),
    );
    assert.deepEqual(
      unexpected,
      [],
      "client code treats Array.isArray(x.children) ? x.children : [] as a child list; use Array.from(x.children ?? [])",
    );
  });
});
