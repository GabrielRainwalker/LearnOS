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
};
