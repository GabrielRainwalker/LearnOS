/**
 * Quantitative crystallography pack (V1 reference domain).
 *
 * Case: cubic d_hkl, Bragg's law, θ and 2θ. Tolerances from the Ponder fixture:
 * ±0.02 nm on d_hkl, ±0.05° on angles (docs/architecture/mastery-and-evaluation.md).
 *
 * This is NOT a general algebra system. It verifies three numbers.
 */
import type { ActionKind, HintLevel, SlotKind, Target, VerifyFieldResult, VerifyResult } from "../../core/types.ts";
import { asNumber, type DomainPack, type ParsedSubmission } from "../pack.ts";

export const CRYSTALLOGRAPHY_ID = "crystallography.cubic-bragg";
export const CRYSTALLOGRAPHY_VERSION = "1.0.0";

export const TOLERANCE_D_NM = 0.02;
export const TOLERANCE_DEG = 0.05;

export interface BraggParameters {
  a_nm: number;
  hkl: [number, number, number];
  wavelength_nm: number;
  order: number;
}

export function readParameters(p: Readonly<Record<string, unknown>>): BraggParameters {
  const a = asNumber(p["a_nm"]);
  const lambda = asNumber(p["wavelength_nm"]);
  const order = asNumber(p["order"]) ?? 1;
  const hkl = p["hkl"];
  if (a === undefined || lambda === undefined || !Array.isArray(hkl) || hkl.length !== 3)
    throw new Error("crystallography: publicParameters need a_nm, wavelength_nm, hkl[3]");
  const [h, k, l] = hkl.map((v) => asNumber(v));
  if (h === undefined || k === undefined || l === undefined) throw new Error("crystallography: hkl must be numeric");
  return { a_nm: a, hkl: [h, k, l], wavelength_nm: lambda, order };
}

export function expectedValues(p: BraggParameters): { dhkl_nm: number; theta_deg: number; two_theta_deg: number } {
  const [h, k, l] = p.hkl;
  const dhkl = p.a_nm / Math.sqrt(h * h + k * k + l * l);
  const sinTheta = (p.order * p.wavelength_nm) / (2 * dhkl);
  if (sinTheta > 1) throw new Error("crystallography: no diffraction (nλ > 2d)");
  const theta = (Math.asin(sinTheta) * 180) / Math.PI;
  return { dhkl_nm: dhkl, theta_deg: theta, two_theta_deg: 2 * theta };
}

/** FCC metals only: every hkl below satisfies the FCC reflection condition. */
const FCC_MATERIALS: ReadonlyArray<{ symbol: string; a_nm: number }> = [
  { symbol: "Cu", a_nm: 0.3615 },
  { symbol: "Al", a_nm: 0.4049 },
  { symbol: "Ni", a_nm: 0.3524 },
  { symbol: "Ag", a_nm: 0.4086 },
  { symbol: "Au", a_nm: 0.4078 },
  { symbol: "Pt", a_nm: 0.3924 },
];

const HKL_CHOICES: ReadonlyArray<readonly [number, number, number]> = [
  [1, 1, 1],
  [2, 0, 0],
  [2, 2, 0],
  [3, 1, 1],
  [2, 2, 2],
  [4, 0, 0],
];

const WAVELENGTHS_NM: readonly number[] = [0.1542, 0.179, 0.0711];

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

function sameCell(candidate: BraggParameters, base: BraggParameters): boolean {
  return (
    candidate.hkl[0] === base.hkl[0] &&
    candidate.hkl[1] === base.hkl[1] &&
    candidate.hkl[2] === base.hkl[2] &&
    Math.abs(candidate.a_nm - base.a_nm) < 1e-9
  );
}

function diffracts(p: BraggParameters): boolean {
  const [h, k, l] = p.hkl;
  const dhkl = p.a_nm / Math.sqrt(h * h + k * k + l * l);
  return p.order * p.wavelength_nm < 2 * dhkl;
}

/** True only when the verifier would not accept the old answer on the new item. */
function differsEnough(candidate: BraggParameters, base: BraggParameters): boolean {
  if (!diffracts(candidate)) return false;
  if (!diffracts(base)) return true;
  const next = expectedValues(candidate);
  const original = expectedValues(base);
  return (
    Math.abs(next.dhkl_nm - original.dhkl_nm) > TOLERANCE_D_NM ||
    Math.abs(next.theta_deg - original.theta_deg) > TOLERANCE_DEG ||
    Math.abs(next.two_theta_deg - original.two_theta_deg) > TOLERANCE_DEG
  );
}

/**
 * An isomorphic cubic item: another material, plane or wavelength, chosen
 * deterministically from `seed`. Always a numerically different item (the old
 * answer no longer verifies) and always physical (nλ < 2d).
 */
export function varyItem(
  base: Readonly<Record<string, unknown>>,
  seed: number,
): { publicParameters: Record<string, unknown>; summary: string } {
  const baseParameters = readParameters(base);
  const total = FCC_MATERIALS.length * HKL_CHOICES.length * WAVELENGTHS_NM.length;
  const start = Math.floor(seeded(seed)() * total);

  for (let i = 0; i < total; i++) {
    const index = (start + i) % total;
    const lambdaIndex = index % WAVELENGTHS_NM.length;
    const hklIndex = Math.floor(index / WAVELENGTHS_NM.length) % HKL_CHOICES.length;
    const materialIndex = Math.floor(index / (WAVELENGTHS_NM.length * HKL_CHOICES.length)) % FCC_MATERIALS.length;

    const material = FCC_MATERIALS[materialIndex];
    const choice = HKL_CHOICES[hklIndex];
    const wavelength = WAVELENGTHS_NM[lambdaIndex];
    if (!material || !choice || wavelength === undefined) continue;

    const parameters: BraggParameters = {
      a_nm: material.a_nm,
      hkl: [choice[0], choice[1], choice[2]],
      wavelength_nm: wavelength,
      order: 1,
    };
    if (sameCell(parameters, baseParameters) || !differsEnough(parameters, baseParameters)) continue;

    const plane = parameters.hkl.join("");
    return {
      publicParameters: {
        material: material.symbol,
        structure: "CFC",
        a_nm: parameters.a_nm,
        hkl: parameters.hkl,
        wavelength_nm: parameters.wavelength_nm,
        order: parameters.order,
      },
      summary: `Novo item: difração cúbica de ${material.symbol} (CFC, plano ${plane}), a = ${parameters.a_nm} nm, λ = ${parameters.wavelength_nm} nm, n = 1. Calcule d_hkl, θ e 2θ com a fonte fechada.`,
    };
  }

  throw new Error("crystallography: no isomorphic item available");
}

/** A decimal token: both `0,3615` and `0.3615` count (S-44). */
const DECIMAL_TOKEN = /\d+(?:[.,]\d+)/g;
/** `(220)`, `d_200`, `d_{220}` and `d(220)` all name a plane. */
const MILLER_TOKEN = /(?:\(\s*(\d)\s*(\d)\s*(\d)\s*\)|d\s*_\s*\{?\s*\(?\s*(\d)\s*(\d)\s*(\d)\s*\)?\s*\}?)/g;
const PARAMETER_TOLERANCE_NM = 5e-5;

/** True when the decimal is a measured angle (`38,371°`, `θ = 38,371`, `38.371 deg`). */
function isDegree(text: string, start: number, end: number): boolean {
  if (/^\s*(?:°|º|deg\b|graus?\b)/i.test(text.slice(end))) return true;
  return /(?:2\s*)?(?:θ|theta)\s*[=≈:]?\s*$/i.test(text.slice(Math.max(0, start - 16), start));
}

/**
 * Every parameter-like value the instruction states must be the new item's:
 * a lattice parameter or a wavelength (decimal), or the Miller plane. Integers
 * outside the plane and degrees are ignored — the expected values are covered
 * by the leak check (S-44).
 */
export function contradictsItem(
  instruction: string,
  publicParameters: Readonly<Record<string, unknown>>,
): string | null {
  const parameters = readParameters(publicParameters);

  for (const match of instruction.matchAll(MILLER_TOKEN)) {
    const digits = match.slice(1).filter((group): group is string => group !== undefined);
    if (digits.length !== 3) continue;
    const stated = digits.map(Number);
    const [h, k, l] = parameters.hkl;
    if (stated[0] !== h || stated[1] !== k || stated[2] !== l) {
      return `the instruction states plane (${stated.join("")}), the item is (${parameters.hkl.join("")})`;
    }
  }

  for (const match of instruction.matchAll(DECIMAL_TOKEN)) {
    const start = match.index ?? 0;
    const end = start + match[0].length;
    if (isDegree(instruction, start, end)) continue;
    const value = asNumber(match[0]);
    if (value === undefined) continue;
    if (Math.abs(value - parameters.a_nm) <= PARAMETER_TOLERANCE_NM) continue;
    if (Math.abs(value - parameters.wavelength_nm) <= PARAMETER_TOLERANCE_NM) continue;
    return `${match[0]} is neither the item's a_nm (${parameters.a_nm}) nor its wavelength_nm (${parameters.wavelength_nm})`;
  }

  return null;
}

const FIELD_PATTERNS: Array<{ field: "dhkl_nm" | "theta_deg" | "two_theta_deg"; re: RegExp }> = [
  { field: "two_theta_deg", re: /(?:2\s*θ|2\s*theta|2θ|two[_\s-]?theta)\s*[=≈:]\s*(-?\d+(?:[.,]\d+)?)/i },
  { field: "theta_deg", re: /(?<![0-9]\s*)(?:θ|theta)\s*[=≈:]\s*(-?\d+(?:[.,]\d+)?)/i },
  { field: "dhkl_nm", re: /(?:d\s*_?\s*(?:hkl|111|\{?\(?\d{3}\)?\}?)?|d)\s*[=≈:]\s*(-?\d+(?:[.,]\d+)?)/i },
];

/** Pulls d, θ and 2θ out of free text like "d = 0,2087 nm; θ = 21,68°; 2θ = 43,36°". */
export function parseSubmission(raw: string): ParsedSubmission {
  const values: Record<string, unknown> = {};
  let rest = raw;
  for (const { field, re } of FIELD_PATTERNS) {
    const m = rest.match(re);
    if (m && m[1] !== undefined) {
      values[field] = asNumber(m[1]);
      rest = rest.replace(m[0], " ");
    }
  }
  const formatError = Object.keys(values).length === 0 ? "no numeric values for d, θ or 2θ found" : null;
  return { production: raw, values, formatError };
}

export function verify(target: Target, values: Readonly<Record<string, unknown>>): VerifyResult {
  const expected = expectedValues(readParameters(target.publicParameters));
  const fields: VerifyFieldResult[] = (
    [
      ["dhkl_nm", expected.dhkl_nm, TOLERANCE_D_NM],
      ["theta_deg", expected.theta_deg, TOLERANCE_DEG],
      ["two_theta_deg", expected.two_theta_deg, TOLERANCE_DEG],
    ] as const
  ).map(([field, exp, tol]) => {
    const observed = asNumber(values[field]);
    const ok = observed !== undefined && Math.abs(observed - exp) <= tol;
    return { field, expected: exp, observed, tolerance: tol, ok };
  });
  const failedFields = fields.filter((f) => !f.ok).map((f) => f.field);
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
  none: "Pense de novo.",
  H0: "Pense de novo.",
  H1: "Considere a relação entre os ângulos envolvidos.",
  H2: "Use a relação entre θ e o ângulo que o difratômetro reporta.",
  H3: "Recalcule o dobro de θ.",
  H4: "Refaça a multiplicação de θ por dois.",
  reveal: "Solução revelada.",
};

export function canonicalInstruction(action: ActionKind, hint: HintLevel): string {
  switch (action) {
    case "hint":
      return HINT_TEMPLATES[hint];
    case "retry":
      return "Apresente sua nova conta.";
    case "attempt":
      return "Apresente sua tentativa com as fórmulas e a conta, com a fonte fechada.";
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

export const crystallographyPack: DomainPack = {
  id: CRYSTALLOGRAPHY_ID,
  version: CRYSTALLOGRAPHY_VERSION,
  label: "Cristalografia quantitativa: d_hkl cúbico, Lei de Bragg, θ e 2θ",
  parseSubmission,
  verify,
  defaultSlots,
  canonicalInstruction,
  varyItem,
  contradictsItem,
};
