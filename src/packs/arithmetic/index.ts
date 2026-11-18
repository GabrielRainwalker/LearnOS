/**
 * Arithmetic pack (V1 UAT): exact integer addition of three groups.
 *
 * Case: "5 + 7 + 2 = 14" from Kiselev. The verifier accepts one exact integer
 * sum and refuses an off-by-one answer. It is not a general algebra system and
 * it never delegates verification to a model.
 */
import type { ActionKind, HintLevel, SlotKind, Target, VerifyResult } from "../../core/types.ts";
import { asNumber, type DomainPack, type ParsedSubmission } from "../pack.ts";

export const ARITHMETIC_ID = "arithmetic.integer-addition";
export const ARITHMETIC_VERSION = "1.0.0";

export interface AdditionParameters {
  addends: [number, number, number];
}

export function readParameters(publicParameters: Readonly<Record<string, unknown>>): AdditionParameters {
  const raw = publicParameters["addends"];
  if (!Array.isArray(raw) || raw.length !== 3) {
    throw new Error("arithmetic: publicParameters need addends[3]");
  }
  const [first, second, third] = raw.map((value) => asNumber(value));
  if (
    first === undefined ||
    second === undefined ||
    third === undefined ||
    !Number.isInteger(first) ||
    !Number.isInteger(second) ||
    !Number.isInteger(third)
  ) {
    throw new Error("arithmetic: addends must be integers");
  }
  return { addends: [first, second, third] };
}

export function sumAddends(addends: readonly number[]): number {
  return addends.reduce((total, addend) => total + addend, 0);
}

const VALUE_PATTERNS: readonly RegExp[] = [
  /(?:soma|total|resultado)\s*[=:≈]\s*(-?\d+)/i,
  /[=≈]\s*(-?\d+)/,
  /^\s*(-?\d+)\s*$/,
];

/** Pulls the total out of "soma = 14", "5 + 7 + 2 = 14" or a bare "14". */
export function parseSubmission(raw: string): ParsedSubmission {
  let value: number | undefined;
  for (const pattern of VALUE_PATTERNS) {
    const match = raw.match(pattern);
    if (match?.[1] !== undefined) {
      value = asNumber(match[1]);
      break;
    }
  }
  // A free-standing total ("14 unidades") is still a total; an expression
  // without "=" is incomplete rather than an operand mistaken for the answer.
  if (value === undefined && !raw.includes("+")) {
    const bare = raw.match(/-?\d+/);
    if (bare) value = asNumber(bare[0]);
  }
  if (value === undefined) {
    return { production: raw, values: {}, formatError: "no integer sum found" };
  }
  return { production: raw, values: { sum: value }, formatError: null };
}

export function verify(target: Target, values: Readonly<Record<string, unknown>>): VerifyResult {
  const expected = sumAddends(readParameters(target.publicParameters).addends);
  const observed = asNumber(values["sum"] ?? values["total"]);
  const ok = observed !== undefined && Number.isInteger(observed) && observed === expected;
  return {
    ok,
    fields: [{ field: "sum", expected, observed, tolerance: 0, ok }],
    failedFields: ok ? [] : ["sum"],
  };
}

/** Deterministic PRNG (mulberry32): the same seed always yields the same item. */
function seeded(seed: number): () => number {
  let s = (Number.isFinite(seed) ? Math.floor(seed) : 0) >>> 0;
  return () => {
    s = (s + 0x6d2b79f5) >>> 0;
    let t = s;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const ADDEND_MIN = 1;
const ADDEND_MAX = 9;

/**
 * An isomorphic arithmetic item: three new groups in the same range. The old
 * answer never verifies on the new item because the total is required to differ.
 */
export function varyItem(
  base: Readonly<Record<string, unknown>>,
  seed: number,
): { publicParameters: Record<string, unknown>; summary: string } {
  const originalSum = sumAddends(readParameters(base).addends);
  const random = seeded(seed);
  const roll = () => ADDEND_MIN + Math.floor(random() * (ADDEND_MAX - ADDEND_MIN + 1));
  let addends: [number, number, number] = [roll(), roll(), roll()];
  if (sumAddends(addends) === originalSum) {
    addends = [addends[0] === ADDEND_MAX ? ADDEND_MIN : addends[0] + 1, addends[1], addends[2]];
  }
  return {
    publicParameters: { addends },
    summary: `Novo item: some ${addends.join(" + ")}.`,
  };
}

/**
 * Every integer the instruction states must be one of the new item's addends.
 * The total is the expected value and is already refused as a leak (S-44).
 */
export function contradictsItem(
  instruction: string,
  publicParameters: Readonly<Record<string, unknown>>,
): string | null {
  const { addends } = readParameters(publicParameters);
  for (const match of instruction.matchAll(/-?\d+(?:[.,]\d+)?/g)) {
    // A decimal is not an integer: the addends are integers.
    if (/[.,]/.test(match[0])) continue;
    const stated = Number(match[0]);
    if (!addends.includes(stated)) {
      return `${match[0]} is not one of the item's addends (${addends.join(" + ")})`;
    }
  }
  return null;
}

export function defaultSlots(retention: Target["retention"]): readonly SlotKind[] {
  switch (retention) {
    case "descartar":
      return [];
    case "consultar":
      return ["closed_production"];
    case "fluente":
      return ["closed_production", "new_item_execution", "later_retrieval"];
  }
}

const HINT_TEMPLATES: Record<HintLevel, string> = {
  none: "Pense de novo na soma.",
  H0: "Pense de novo na soma.",
  H1: "Confira a soma, considerando um grupo de cada vez.",
  H2: "Some em ordem, mantendo o total parcial de um grupo para o seguinte.",
  H3: "Recomece pelo primeiro grupo e acrescente um grupo por vez.",
  H4: "Conte o primeiro grupo, depois acrescente o segundo e o terceiro.",
  reveal: "Solução revelada.",
};

export function canonicalInstruction(action: ActionKind, hint: HintLevel): string {
  switch (action) {
    case "hint":
      return HINT_TEMPLATES[hint];
    case "retry":
      return "Apresente sua nova soma.";
    case "attempt":
      return "Registre a soma dos três grupos e o resultado, no formato de uma igualdade.";
    case "vary":
      return "Resolva o novo item com a fonte fechada.";
    case "select_model":
      return "Decida qual método se aplica e justifique antes de resolver.";
    case "read":
      return "Leia o bloco indicado até conseguir esboçar o alvo.";
    case "orient":
      return "Escreva o alvo em uma frase com verbo e decida: fluente ou consultável?";
    case "stop":
      return "Encerre esta tentativa.";
    case "advance":
      return "Pode avançar para o próximo alvo.";
  }
}

export const arithmeticPack: DomainPack = {
  id: ARITHMETIC_ID,
  version: ARITHMETIC_VERSION,
  label: "Aritmética: adição exata de três grupos inteiros",
  parseSubmission,
  verify,
  defaultSlots,
  canonicalInstruction,
  varyItem,
  contradictsItem,
};
