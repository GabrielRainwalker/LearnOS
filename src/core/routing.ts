/**
 * S-83 — per-phase model routing, pure.
 *
 * The learner chooses one route per phase: a `provider/id` model and an
 * optional thinking level. A route is data, never a pedagogical decision: the
 * harness only applies it, and a phase with no route keeps whatever model is
 * active. Stored as JSON under the `routing` key of the S-62 settings table.
 */

import type { Phase } from "./types.ts";

/** The thinking levels a route may pin. A subset of Pi's own levels. */
export type ThinkingLevel = "off" | "minimal" | "low" | "medium" | "high";

export const THINKING_LEVELS: readonly ThinkingLevel[] = ["off", "minimal", "low", "medium", "high"];

/** Every phase, in the controller's order. */
export const PHASES: readonly Phase[] = [
  "Target",
  "Input",
  "ClosedAttempt",
  "Diagnose",
  "Intervene",
  "Vary",
  "ModelSelect",
  "Gate",
  "Schedule",
  "Advance",
  "Prerequisite",
];

export interface Route {
  /** "provider/id", exactly as Pi's model registry names it. */
  model: string;
  thinking?: ThinkingLevel;
}

export type Routing = Partial<Record<Phase, Route>>;

export interface ModelRef {
  provider: string;
  modelId: string;
}

/**
 * Parses the stored `routing` JSON. Refuses unknown phases, a model id that is
 * not `provider/id`, and a thinking level outside `ThinkingLevel`.
 */
export function parseRouting(json: string): Routing {
  let raw: unknown;
  try {
    raw = JSON.parse(json);
  } catch {
    throw new Error("routing: invalid JSON");
  }
  if (raw === null || typeof raw !== "object" || Array.isArray(raw)) {
    throw new Error("routing: expected an object of phase → route");
  }

  const routing: Routing = {};
  for (const [phase, value] of Object.entries(raw as Record<string, unknown>)) {
    if (!isPhase(phase)) throw new Error(`routing: unknown phase '${phase}'`);
    if (value === null || typeof value !== "object" || Array.isArray(value)) {
      throw new Error(`routing: route for '${phase}' must be an object`);
    }
    const route = value as Record<string, unknown>;
    const model = route.model;
    if (typeof model !== "string" || parseModelId(model) === null) {
      throw new Error(`routing: route for '${phase}' needs a model id as 'provider/model'`);
    }
    const thinking = route.thinking;
    if (thinking !== undefined && !isThinkingLevel(thinking)) {
      throw new Error(`routing: unknown thinking level for '${phase}'`);
    }
    const normalized = model.trim();
    routing[phase] = thinking === undefined ? { model: normalized } : { model: normalized, thinking };
  }
  return routing;
}

/** The route for `phase`, or null when that phase has none. */
export function routeFor(routing: Routing, phase: Phase): Route | null {
  return routing[phase] ?? null;
}

/** `provider/model` split at the first slash; null when either side is empty. */
export function parseModelId(value: string): ModelRef | null {
  const text = value.trim();
  const separator = text.indexOf("/");
  if (separator <= 0 || separator === text.length - 1) return null;
  const provider = text.slice(0, separator).trim();
  const modelId = text.slice(separator + 1).trim();
  if (provider === "" || modelId === "") return null;
  if (!/^[^\s/]+$/.test(provider)) return null;
  if (!/^\S+$/.test(modelId)) return null;
  return { provider, modelId };
}

export function isPhase(value: unknown): value is Phase {
  return typeof value === "string" && (PHASES as readonly string[]).includes(value);
}

export function isThinkingLevel(value: unknown): value is ThinkingLevel {
  return typeof value === "string" && (THINKING_LEVELS as readonly string[]).includes(value);
}
