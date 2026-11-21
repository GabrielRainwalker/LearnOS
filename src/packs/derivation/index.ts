/**
 * Derivation pack (S-79): the learner reconstructs a deduction in ordered
 * steps. The verifier accepts alternative spellings of each step and reports
 * which steps failed, never why nor what the expected step is.
 *
 * It is not a computer algebra system: the accepted forms of every step live
 * here, in code the tutor cannot read, and a step is either one of them (or the
 * same equality with the sides swapped) or it fails.
 */
import { normalizeForCues } from "../../core/tutor-turn.ts";
import type { ActionKind, HintLevel, SlotKind, Target, VerifyFieldResult, VerifyResult } from "../../core/types.ts";
import { asNumber, type DomainPack, type ParsedSubmission } from "../pack.ts";

export const DERIVATION_ID = "derivation.bragg";
export const DERIVATION_VERSION = "1.0.0";

export type DerivationKind = "bragg-condition" | "d-spacing" | "angle";

export const DERIVATION_KINDS: readonly DerivationKind[] = ["bragg-condition", "d-spacing", "angle"];

export interface DerivationParameters {
  derive: DerivationKind;
  steps: number;
}

export function readParameters(publicParameters: Readonly<Record<string, unknown>>): DerivationParameters {
  const derive = publicParameters["derive"];
  if (typeof derive !== "string" || !(DERIVATION_KINDS as readonly string[]).includes(derive)) {
    throw new Error(`derivation: publicParameters need derive one of ${DERIVATION_KINDS.join(", ")}`);
  }
  const steps = asNumber(publicParameters["steps"]);
  if (steps === undefined || !Number.isInteger(steps) || steps < 1) {
    throw new Error("derivation: publicParameters need steps as a positive integer");
  }
  return { derive: derive as DerivationKind, steps };
}

/**
 * Accepted forms of each step, in order. The first form of a step is the
 * canonical one; the others are equivalent spellings. The catalog never sees
 * these strings, because it is visible to the tutor.
 */
const STEP_FORMS: Record<DerivationKind, readonly (readonly string[])[]> = {
  "bragg-condition": [
    ["diferença de percurso = 2 d sen θ", "diferença de caminho = 2 d sen θ", "path difference = 2 d sen θ"],
    [
      "interferência construtiva ⇔ diferença de percurso = n λ",
      "interferência construtiva ⇔ diferença de caminho = n λ",
      "interferência construtiva implica diferença de percurso = n λ",
      "constructive interference ⇔ path difference = n λ",
    ],
    ["2 d sen θ = n λ"],
  ],
  "d-spacing": [
    ["2 d sen θ = n λ"],
    ["d sen θ = n λ / 2", "d sen θ = nλ/2"],
    ["d = n λ / (2 sen θ)", "d = n λ / 2 sen θ"],
  ],
  angle: [
    ["2 d sen θ = n λ"],
    ["sen θ = n λ / (2 d)", "sen θ = nλ/2d"],
    ["θ = arcsen(n λ / (2 d))", "θ = arcsen(nλ/2d)", "θ = sen^-1(n λ / (2 d))"],
  ],
};

/** The accepted forms of every step of one derivation kind, in order. */
export function acceptedSteps(kind: DerivationKind): readonly (readonly string[])[] {
  return STEP_FORMS[kind];
}

/** Normalized right-hand side of a normalized equality. */
function rightSide(normalized: string): string {
  const separator = normalized.indexOf("=");
  return separator === -1 ? normalized : normalized.slice(separator + 1);
}

function unique(values: readonly string[]): string[] {
  return [...new Set(values)];
}

/**
 * The normalized right-hand form of every step of every kind. Items vary
 * across the three kinds, so all of them stay hidden: a hint that states any
 * step fails the existing cue check (invariant 4).
 */
export const DERIVATION_HIDDEN_CUES: readonly string[] = unique(
  DERIVATION_KINDS.flatMap((kind) => STEP_FORMS[kind].map((forms) => rightSide(normalizeForCues(forms[0] ?? "")))),
);

/**
 * Normalize one step: `normalizeForCues` (NFKC, `sin` → `sen`, `^2` → `2`, no
 * spaces or `·*×`) plus the terminal punctuation a numbered line often carries.
 */
function normalizeStep(raw: string): string {
  return normalizeForCues(raw).replace(/[.,;:]+$/, "");
}

/** Both sides of a normalized equality, or null when it is not a single equality. */
function sides(normalized: string): readonly [string, string] | null {
  const separator = normalized.indexOf("=");
  if (separator <= 0 || separator === normalized.length - 1) return null;
  if (normalized.indexOf("=", separator + 1) !== -1) return null;
  return [normalized.slice(0, separator), normalized.slice(separator + 1)];
}

function matchesAccepted(raw: string, forms: readonly string[]): boolean {
  const candidate = normalizeStep(raw);
  const candidateSides = sides(candidate);
  for (const form of forms) {
    const wanted = normalizeForCues(form);
    if (candidate === wanted) return true;
    const wantedSides = sides(wanted);
    if (candidateSides && wantedSides && candidateSides[0] === wantedSides[1] && candidateSides[1] === wantedSides[0]) {
      return true;
    }
  }
  return false;
}

/** `1.`, `1)`, `passo 1:`, case-insensitive; anything else on the line is the step. */
const STEP_LINE = /^\s*(?:passo\s+(\d+)\s*[:.)-]\s*|(\d+)\s*[.)]\s*)(.*)$/i;

/**
 * Splits a numbered production into `{ step_1, step_2, … }`. Lines outside a
 * numbered step are ignored; a missing step is simply absent from `values`, so
 * the verifier reports it as failed.
 */
export function parseSubmission(raw: string): ParsedSubmission {
  const values: Record<string, unknown> = {};
  for (const line of raw.split(/\r?\n/)) {
    const match = STEP_LINE.exec(line);
    if (!match) continue;
    const number = match[1] ?? match[2];
    if (number === undefined) continue;
    const key = `step_${Number(number)}`;
    if (values[key] === undefined) values[key] = (match[3] ?? "").trim();
  }
  const formatError = Object.keys(values).length === 0 ? "no numbered steps found" : null;
  return { production: raw, values, formatError };
}

export function verify(target: Target, values: Readonly<Record<string, unknown>>): VerifyResult {
  const parameters = readParameters(target.publicParameters);
  const accepted = acceptedSteps(parameters.derive);
  const fields: VerifyFieldResult[] = [];

  for (let index = 1; index <= parameters.steps; index++) {
    const raw = values[`step_${index}`];
    const forms = accepted[index - 1] ?? [];
    const ok = typeof raw === "string" && matchesAccepted(raw, forms);
    // A verification field is numeric by contract. The step text is never
    // stored here: a failed step uses -1, which no step number or expected
    // value can accidentally match in the leak check.
    fields.push({
      field: `step_${index}`,
      expected: ok ? 0 : -1,
      observed: ok ? 0 : -1,
      tolerance: 0,
      ok,
    });
  }

  const failedFields = fields.filter((field) => !field.ok).map((field) => field.field);
  return { ok: failedFields.length === 0, fields, failedFields };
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
  none: "Pense de novo na dedução.",
  H0: "Pense de novo na dedução.",
  H1: "Reveja a relação entre o percurso e o ângulo.",
  H2: "Compare a mesma grandeza em duas direções vizinhas.",
  H3: "Observe quantas vezes o mesmo percurso entra na diferença.",
  H4: "Reorganize a última igualdade em torno do termo pedido.",
  reveal: "Solução revelada.",
};

export function canonicalInstruction(action: ActionKind, hint: HintLevel): string {
  switch (action) {
    case "hint":
      return HINT_TEMPLATES[hint];
    case "retry":
      return "Apresente sua nova dedução, em passos numerados.";
    case "attempt":
      return "Reconstrua a dedução em passos numerados, com a fonte fechada.";
    case "vary":
      return "Resolva o novo item com a fonte fechada.";
    case "select_model":
      return "Decida qual método se aplica e justifique antes de resolver.";
    case "read":
      return "Leia o bloco indicado até conseguir esboçar o alvo.";
    case "orient":
      return "Escreva o alvo em uma frase com verbo e escolha a retenção.";
    case "stop":
      return "Encerre esta tentativa.";
    case "advance":
      return "Pode avançar para o próximo alvo.";
  }
}

const KIND_LABELS: Record<DerivationKind, string> = {
  "bragg-condition": "condição de Bragg a partir da diferença de percurso",
  "d-spacing": "Lei de Bragg isolando d",
  angle: "Lei de Bragg isolando θ",
};

/** The next kind is always one of the other two, chosen deterministically. */
export function varyItem(
  base: Readonly<Record<string, unknown>>,
  seed: number,
): { publicParameters: Record<string, unknown>; summary: string } {
  const parameters = readParameters(base);
  const position = DERIVATION_KINDS.indexOf(parameters.derive);
  const offset = 1 + (Math.abs(Math.floor(Number.isFinite(seed) ? seed : 0)) % (DERIVATION_KINDS.length - 1));
  const derive = DERIVATION_KINDS[(position + offset) % DERIVATION_KINDS.length] ?? "bragg-condition";
  return {
    publicParameters: { derive, steps: parameters.steps },
    summary: `Novo item: reconstrua a dedução (${KIND_LABELS[derive]}).`,
  };
}

const KIND_PATTERNS: Record<DerivationKind, RegExp> = {
  "bragg-condition": /\b(?:condição\s+de\s+bragg|dedu\w*\s+(?:d[ae]\s+)?(?:lei|condição))\b/i,
  "d-spacing":
    /(?:\b(?:isol\w*|resolv\w*|calcul\w*|determin\w*|encontr\w*)\s+(?:o\s+)?(?:valor\s+de\s+)?d\b|\bpara\s+d\b|d_?hkl\b)/i,
  angle:
    /(?:(?:isol\w*|resolv\w*|calcul\w*|determin\w*|encontr\w*)\s+(?:o\s+)?(?:valor\s+de\s+)?(?:θ|theta|ângulo)|\bpara\s+(?:θ|theta|ângulo)|(?:θ|theta)\s*=)/i,
};

/**
 * The instruction may omit the kind, but every kind it names must be the
 * current item's. Naming another derivation would make the learner solve an
 * item the verifier does not check.
 */
export function contradictsItem(
  instruction: string,
  publicParameters: Readonly<Record<string, unknown>>,
): string | null {
  const parameters = readParameters(publicParameters);
  for (const kind of DERIVATION_KINDS) {
    if (kind === parameters.derive) continue;
    if (KIND_PATTERNS[kind].test(instruction)) {
      return `the instruction asks for '${kind}', the item is '${parameters.derive}'`;
    }
  }
  return null;
}

export const derivationPack: DomainPack = {
  id: DERIVATION_ID,
  version: DERIVATION_VERSION,
  label: "Dedução da Lei de Bragg reconstruída em passos numerados",
  parseSubmission,
  verify,
  defaultSlots,
  canonicalInstruction,
  varyItem,
  contradictsItem,
};
