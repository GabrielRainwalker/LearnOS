/**
 * Invariant 4: hints never contain the expected value of a failed field, nor a
 * hidden cue. These functions are pure and dependency-free so the controller can
 * enforce the invariant without a runtime (AGENTS.md, "Invariants").
 */
import type { VerifyResult } from "./types.ts";

const NUMBER_TOKEN = /-?\d+(?:[.,]\d+)?/g;

/** Number tokens in free text: "14", "43,36", "43.361", "-2", "0,2087" → numbers. */
export function numbersIn(text: string): number[] {
  const numbers: number[] = [];
  for (const match of text.matchAll(NUMBER_TOKEN)) {
    const value = Number(match[0].replace(",", "."));
    if (Number.isFinite(value)) numbers.push(value);
  }
  return numbers;
}

/**
 * Name of the first failed field whose expected value appears in `instruction`
 * (a number token within that field's tolerance; tolerance 0 means equality),
 * else null.
 */
export function revealsExpectedValue(instruction: string, verification: VerifyResult | undefined): string | null {
  if (!verification) return null;
  const numbers = numbersIn(instruction);
  for (const field of verification.fields) {
    if (field.ok) continue;
    if (numbers.some((value) => Math.abs(value - field.expected) <= field.tolerance)) return field.field;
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
