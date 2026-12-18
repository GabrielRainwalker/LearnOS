/**
 * The Domain Pack contract (S-76): core owns the interface so `src/core` can
 * name a pack without importing `src/packs` (AGENTS.md, dependency rule).
 *
 * A Domain Pack is policy + tools, never another agent (ADR-001).
 *
 * It contributes: the valid attempt format, a deterministic verifier when the
 * domain has one, the slots a target type requires, the cues hints must not
 * reveal, and canonical instruction templates used when the model fails twice.
 */
import type { ActionKind, HintLevel, SlotKind, Target, VerifyResult } from "./types.ts";

export interface ParsedSubmission {
  production: string;
  values: Record<string, unknown>;
  /** Null when the format of the domain was respected; otherwise why not. */
  formatError: string | null;
}

export interface DomainPack {
  readonly id: string;
  readonly version: string;
  /** Short description shown to the tutor via the matching skill, not here. */
  readonly label: string;

  /** Extract structured values from the learner's free text. Never judges correctness. */
  parseSubmission(raw: string): ParsedSubmission;

  /** Deterministic check of `values` against the target's public parameters. */
  verify(target: Target, values: Readonly<Record<string, unknown>>): VerifyResult;

  /** Slots a target of this kind requires (the Target may narrow, never widen). */
  defaultSlots(retention: Target["retention"]): readonly SlotKind[];

  /** Instruction used when the model fails the single-order rule twice. */
  canonicalInstruction(action: ActionKind, hint: HintLevel, parameters?: Readonly<Record<string, unknown>>): string;

  /**
   * Produce an isomorphic item from the current one. The pack owns the
   * parameters, so the verifier can check the new item and the harness can
   * refuse to trust the model's idea of "another exercise".
   */
  varyItem(
    base: Readonly<Record<string, unknown>>,
    seed: number,
  ): { publicParameters: Record<string, unknown>; summary: string };

  /** Optional unlabelled set for `select_model` (sem_selecao). */
  selectionSet?(
    base: Readonly<Record<string, unknown>>,
    seed: number,
  ): Array<{ publicParameters: Record<string, unknown>; hiddenCues: string[] }>;

  /**
   * Null when the instruction is consistent with these public parameters;
   * otherwise a short reason. An instruction may omit parameters, but every
   * parameter-like value it states must be the item's.
   */
  contradictsItem?(instruction: string, publicParameters: Readonly<Record<string, unknown>>): string | null;
}

/** Numeric helper shared by quantitative packs. */
export function within(expected: number, observed: unknown, tolerance: number): boolean {
  return typeof observed === "number" && Number.isFinite(observed) && Math.abs(observed - expected) <= tolerance;
}

export function asNumber(x: unknown): number | undefined {
  if (typeof x === "number" && Number.isFinite(x)) return x;
  if (typeof x === "string") {
    const n = Number(x.replace(",", "."));
    return Number.isFinite(n) ? n : undefined;
  }
  return undefined;
}
