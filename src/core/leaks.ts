/**
 * Invariant 4: hints never contain the expected value of a failed field, nor a
 * hidden cue. These functions are pure and dependency-free so the controller can
 * enforce the invariant without a runtime (AGENTS.md, "Invariants").
 */
import type { VerifyResult } from "./types.ts";

const NUMBER_PATTERN = String.raw`-?\d+(?:[.,]\d+)?`;
const UNIT_PATTERN = String.raw`(?:°|º|nm|Å)?`;
const OPERATOR_PATTERN = String.raw`[×xX*·/+−\-]`;

const NUMBER_TOKEN = /-?\d+(?:[.,]\d+)?/g;

/** A worked binary expression: `a × b`, `a x b`, `a * b`, `a · b`, `a / b`, `a + b`, `a - b` / `a − b`. */
const DERIVED_EXPRESSION = new RegExp(
  String.raw`(${NUMBER_PATTERN})\s*${UNIT_PATTERN}\s*(${OPERATOR_PATTERN})\s*(${NUMBER_PATTERN})\s*${UNIT_PATTERN}`,
  "g",
);

/** Closed numeric windows: "entre A e B", "A a B", "A até B", "A–B", "A-B". */
const INTERVAL_PATTERNS: readonly RegExp[] = [
  new RegExp(
    String.raw`entre\s+(${NUMBER_PATTERN})\s*${UNIT_PATTERN}\s+e\s+(${NUMBER_PATTERN})\s*${UNIT_PATTERN}`,
    "gi",
  ),
  new RegExp(
    String.raw`(${NUMBER_PATTERN})\s*${UNIT_PATTERN}\s*(?:até|ate|a|to)\s+(${NUMBER_PATTERN})\s*${UNIT_PATTERN}`,
    "gi",
  ),
  new RegExp(String.raw`(${NUMBER_PATTERN})\s*${UNIT_PATTERN}\s*[–—-]\s*(${NUMBER_PATTERN})\s*${UNIT_PATTERN}`, "g"),
];

function tokenValue(token: string | undefined): number | undefined {
  if (token === undefined) return undefined;
  const value = Number(token.replace(",", "."));
  return Number.isFinite(value) ? value : undefined;
}

/** Number tokens in free text: "14", "43,36", "43.361", "-2", "0,2087" → numbers. */
export function numbersIn(text: string): number[] {
  const numbers: number[] = [];
  for (const match of text.matchAll(NUMBER_TOKEN)) {
    const value = tokenValue(match[0]);
    if (value !== undefined) numbers.push(value);
  }
  return numbers;
}

function applyOperator(operator: string, left: number, right: number): number | undefined {
  switch (operator) {
    case "×":
    case "x":
    case "X":
    case "*":
    case "·":
      return left * right;
    case "/":
      return right === 0 ? undefined : left / right;
    case "+":
      return left + right;
    case "-":
    case "−":
      return left - right;
    default:
      return undefined;
  }
}

/**
 * Values of simple worked binary expressions in free text: `a × b`, `a x b`,
 * `a * b`, `a · b`, `a / b`, `a + b`, `a - b` / `a − b`, with operands as in
 * `numbersIn` and an optional unit (°, nm, Å). Only one binary operation
 * between two literals is read; roots and functions are out of scope.
 */
export function derivedNumbers(text: string): number[] {
  const values: number[] = [];
  for (const match of text.matchAll(DERIVED_EXPRESSION)) {
    const left = tokenValue(match[1]);
    const right = tokenValue(match[3]);
    const operator = match[2];
    if (left === undefined || right === undefined || operator === undefined) continue;
    const value = applyOperator(operator, left, right);
    if (value !== undefined && Number.isFinite(value)) values.push(value);
  }
  return values;
}

/**
 * Closed numeric windows in free text: "entre A e B", "A a B", "A até B",
 * "A–B", "A-B" (pt-BR and en dashes). Each pair is returned low-to-high.
 */
export function narrowIntervals(text: string): Array<[number, number]> {
  const windows: Array<[number, number]> = [];
  for (const pattern of INTERVAL_PATTERNS) {
    for (const match of text.matchAll(pattern)) {
      const first = tokenValue(match[1]);
      const second = tokenValue(match[2]);
      if (first === undefined || second === undefined) continue;
      windows.push([Math.min(first, second), Math.max(first, second)]);
    }
  }
  return windows;
}

/** True when a window contains `expected` and pins it to at most 10 % of its magnitude. */
function windowLeaks(expected: number, windows: ReadonlyArray<[number, number]>): boolean {
  return windows.some(([low, high]) => expected >= low && expected <= high && high - low <= 0.1 * Math.abs(expected));
}

/**
 * Name of the first failed field whose expected value appears in `instruction`,
 * else null. A value is stated when a number token or a worked binary expression
 * is within that field's tolerance, or when a narrow window pins it. Fields that
 * passed verification are never checked.
 */
export function revealsExpectedValue(instruction: string, verification: VerifyResult | undefined): string | null {
  if (!verification) return null;
  const numbers = numbersIn(instruction);
  const derived = derivedNumbers(instruction);
  const windows = narrowIntervals(instruction);
  for (const field of verification.fields) {
    if (field.ok) continue;
    if (numbers.some((value) => Math.abs(value - field.expected) <= field.tolerance)) return field.field;
    if (derived.some((value) => Math.abs(value - field.expected) <= field.tolerance)) return field.field;
    if (windowLeaks(field.expected, windows)) return field.field;
  }
  return null;
}

/** What the model may see of a verification: which fields failed, never the expected values. */
export function publicVerification(v: VerifyResult): {
  ok: boolean;
  failedFields: readonly string[];
  fields: ReadonlyArray<{ field: string; ok: boolean }>;
} {
  return {
    ok: v.ok,
    failedFields: [...v.failedFields],
    fields: v.fields.map((field) => ({ field: field.field, ok: field.ok })),
  };
}
