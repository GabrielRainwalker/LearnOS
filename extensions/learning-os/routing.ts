/**
 * S-83 — reads the stored routing and applies it on a phase change.
 *
 * The routing lives in the learner `settings` table under the key `routing`
 * (S-62), next to the S-80 limits and the S-84 helper model. Nothing here is
 * pedagogical state: a failure to switch models never touches the exercise.
 *
 * A manual `/model` change holds until the next phase change. The module keeps
 * the last phase it saw per runtime and only switches when the phase changes;
 * the widget calls `routingLine` to mark a diverging model as `(manual)`.
 */
import type { ExtensionContext } from "@earendil-works/pi-coding-agent";

import {
  isThinkingLevel,
  parseModelId,
  parseRouting,
  type Route,
  type Routing,
  routeFor,
  type ThinkingLevel,
} from "../../src/core/routing.ts";
import type { Phase } from "../../src/core/types.ts";
import { openDatabase } from "../../src/state/db.ts";
import { notice, technical } from "./notice.ts";
import type { LearningOsRuntime } from "./runtime.ts";

/** Setting key in the learner `settings` table (JSON). */
export const ROUTING_SETTING = "routing";

interface AppliedRoute {
  model: string;
  thinking: ThinkingLevel | null;
}

interface RoutingMemory {
  /** The last phase the route hook saw; a switch happens only when it changes. */
  phase: Phase | null;
  /** The route applied in `phase`, or null when none was applied. */
  applied: AppliedRoute | null;
}

const memories = new WeakMap<LearningOsRuntime, RoutingMemory>();

function memoryOf(rt: LearningOsRuntime): RoutingMemory {
  const existing = memories.get(rt);
  if (existing !== undefined) return existing;
  const created: RoutingMemory = { phase: null, applied: null };
  memories.set(rt, created);
  return created;
}

/** The stored routing; a missing or unreadable setting means no routes. */
export function readRouting(learnerDb: string): Routing {
  const db = openDatabase(learnerDb, "learner");
  try {
    const row = db.prepare("SELECT value FROM settings WHERE key = ?").get(ROUTING_SETTING);
    if (row === undefined) return {};
    const value = String(row.value ?? "").trim();
    if (value === "") return {};
    try {
      return parseRouting(value);
    } catch {
      // A corrupted setting must never break a turn: it simply routes nothing.
      return {};
    }
  } finally {
    db.close();
  }
}

/** Replaces the whole routing setting. */
export function writeRouting(learnerDb: string, routing: Routing): void {
  const db = openDatabase(learnerDb, "learner");
  try {
    db.prepare(
      `INSERT INTO settings (key, value) VALUES (?, ?)
       ON CONFLICT(key) DO UPDATE SET value = excluded.value`,
    ).run(ROUTING_SETTING, JSON.stringify(routing));
  } finally {
    db.close();
  }
}

/**
 * Applies the current phase's route before the agent runs. It switches only on
 * a phase change: a manual `/model` in the same phase stays until the next
 * change, and a phase without a route keeps the model the previous phase left.
 */
export async function applyPhaseRoute(rt: LearningOsRuntime, ctx: ExtensionContext): Promise<Route | null> {
  if (!rt.session) return null;
  const memory = memoryOf(rt);
  const phase = rt.session.harness.snapshot().phase;
  const previous = memory.phase;
  memory.phase = phase;

  const route = routeFor(readRouting(rt.paths.learnerDb), phase);
  if (route === null) {
    memory.applied = null;
    return null;
  }
  if (previous === phase) return route;

  const ref = parseModelId(route.model);
  if (!ref) {
    memory.applied = null;
    ctx.ui.notify(
      notice(
        "Não consegui aplicar o caminho de modelos desta etapa.",
        technical(`etapa: ${phase} · rota inválida: ${route.model}`),
      ),
      "error",
    );
    return route;
  }
  const model = ctx.modelRegistry.find(ref.provider, ref.modelId);
  if (!model) {
    memory.applied = null;
    ctx.ui.notify(
      notice(
        "O modelo configurado para esta etapa não está disponível.",
        technical(`etapa: ${phase} · modelo: ${route.model}`),
      ),
      "error",
    );
    return route;
  }

  const activeModel = ctx.model ? `${ctx.model.provider}/${ctx.model.id}` : null;
  const sameModel = activeModel === route.model;
  const sameThinking = route.thinking === undefined || thinkingOf(rt) === route.thinking;
  if (sameModel && sameThinking) {
    memory.applied = { model: route.model, thinking: route.thinking ?? null };
    return route;
  }

  try {
    const switched = await rt.pi.setModel(model);
    if (!switched) {
      memory.applied = null;
      ctx.ui.notify(
        notice("Não consegui trocar o modelo desta etapa.", technical(`etapa: ${phase} · modelo: ${route.model}`)),
        "error",
      );
      return route;
    }
    if (route.thinking !== undefined) rt.pi.setThinkingLevel(route.thinking);
    memory.applied = { model: route.model, thinking: route.thinking ?? null };
    const thinking = route.thinking === undefined ? "" : ` (${route.thinking})`;
    ctx.ui.notify(`modelo desta fase: ${route.model}${thinking}`, "info");
  } catch (error) {
    memory.applied = null;
    const message = error instanceof Error ? error.message : String(error);
    ctx.ui.notify(
      notice("Não consegui trocar de modelo nesta etapa.", technical(`etapa: ${phase} · ${message}`)),
      "error",
    );
  }
  return route;
}

/**
 * The widget line for the current phase's route; null when the phase has none.
 * `(manual)` marks a model that diverged in the same phase, until the next
 * phase change makes the route apply again.
 */
export function routingLine(rt: LearningOsRuntime, ctx: ExtensionContext): string | null {
  if (!rt.session || !rt.paths.learnerDb) return null;
  const phase = rt.session.harness.snapshot().phase;
  const route = routeFor(readRouting(rt.paths.learnerDb), phase);
  if (route === null) return null;

  const label = `modelo: ${route.model}${route.thinking === undefined ? "" : ` (${route.thinking})`}`;
  const memory = memories.get(rt);
  if (!ctx.model || memory === undefined || memory.phase !== phase || memory.applied === null) return label;

  const activeModel = `${ctx.model.provider}/${ctx.model.id}`;
  const manual = activeModel !== route.model || (route.thinking !== undefined && thinkingOf(rt) !== route.thinking);
  return manual ? `${label} (manual)` : label;
}

function thinkingOf(rt: LearningOsRuntime): ThinkingLevel | null {
  try {
    const level = rt.pi.getThinkingLevel();
    return isThinkingLevel(level) ? level : null;
  } catch {
    return null;
  }
}
