/**
 * S-121 — the exam simulation pack, moved out of the `/exam` command module.
 *
 * A simulation is not a domain exercise: the pack only lets the harness record
 * the raw answer as an attempt. Correctness is decided later, with the bank key,
 * after submission (S-104/S-119). Keeping the pack in the registry lets
 * `Harness.resume` and `/study-resume` rebuild a session that outlived a restart
 * (invariant 6). It imports nothing outside `src/core/` (AGENTS.md).
 */
import type { DomainPack } from "../core/pack.ts";

export const EXAM_SIMULATION_ID = "exam.simulation";
export const EXAM_SIMULATION_VERSION = "1.0.0";

export const examSimulationPack: DomainPack = {
  id: EXAM_SIMULATION_ID,
  version: EXAM_SIMULATION_VERSION,
  label: "Simulado cronometrado",
  parseSubmission(raw: string) {
    return { production: raw, values: { answer: raw }, formatError: null };
  },
  verify() {
    return { ok: false, fields: [], failedFields: [] };
  },
  defaultSlots() {
    return [];
  },
  canonicalInstruction() {
    return "Registre a resposta da questão atual.";
  },
  varyItem(base) {
    return { publicParameters: { ...base }, summary: "" };
  },
};
