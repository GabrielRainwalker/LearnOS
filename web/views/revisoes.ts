/**
 * S-112/S-151 — Revisões: due retrievals, the routine and the discipline filter,
 * read-only.
 */
import type { DatabaseSync, SQLOutputValue } from "node:sqlite";

import { nextSlot, type Routine, type RoutineException } from "../../src/core/routine.ts";
import type { Target } from "../../src/core/types.ts";
import { loadCatalogSet } from "../../src/packs/catalog.ts";

import { readProfiles } from "./concursos.ts";
import type { DueLine, ReviewsView, RoutineView } from "./index.ts";
import type { ViewBuilder } from "./registry.ts";

type Row = Record<string, SQLOutputValue>;

function isString(value: string | null | undefined): value is string {
  return typeof value === "string" && value.length > 0;
}

export function reviewsView(
  learner: DatabaseSync | null,
  evidence: DatabaseSync | null,
  catalog: { targets: readonly Target[] },
  now: Date,
): ReviewsView {
  const due = learner === null ? [] : readDue(learner, evidence, now);
  const routine = readRoutine(learner, now);
  const disciplines = [
    ...new Set([
      ...catalog.targets.map((target) => target.discipline).filter(isString),
      ...due.map((entry) => entry.discipline).filter(isString),
    ]),
  ];

  return {
    area: "reviews",
    due,
    routine,
    disciplines,
    actions: [
      { label: "recuperar", command: "/retrieve" },
      { label: "rotina", command: "/routine" },
      { label: "próximo", command: "/next" },
    ],
  };
}

/**
 * S-151 — due retrievals carry the target's discipline and, when the target
 * names `publicParameters.profileId`, the edital it belongs to. The schedule
 * itself is untouched: the browser only filters what it shows.
 */
function readDue(learner: DatabaseSync, evidence: DatabaseSync | null, now: Date): DueLine[] {
  const rows = learner
    .prepare(
      "SELECT target_id, question, due_at, retrievals FROM schedule WHERE archived = 0 AND due_at <= ? ORDER BY due_at, target_id",
    )
    .all(now.toISOString()) as Row[];

  const targets = exerciseTargets(learner);
  const profiles = new Map(readProfiles(evidence).map((profile) => [profile.profileId, profile.title]));

  return rows.map((row) => {
    const targetId = String(row["target_id"]);
    const target = targets.get(targetId);
    const profileId = target?.publicParameters["profileId"];
    return {
      targetId,
      question: String(row["question"]),
      dueAt: String(row["due_at"]),
      retrievals: Number(row["retrievals"]),
      discipline: target?.discipline ?? null,
      concurso: typeof profileId === "string" ? { profileId, name: profiles.get(profileId) ?? profileId } : null,
      actions: [
        { label: "retomar", command: `/study ${targetId}` },
        { label: "recuperar", command: "/retrieve" },
      ],
    };
  });
}

/** The first stored row per target, enough to read discipline and public parameters. */
function exerciseTargets(learner: DatabaseSync): Map<string, Target> {
  const targets = new Map<string, Target>();
  const rows = learner.prepare("SELECT target_json FROM exercises ORDER BY rowid").all() as Row[];
  for (const row of rows) {
    const target = JSON.parse(String(row["target_json"])) as Target;
    if (!targets.has(target.targetId)) targets.set(target.targetId, target);
  }
  return targets;
}

function readRoutine(learner: DatabaseSync | null, now: Date): RoutineView | null {
  if (learner === null) return null;

  let routine: Routine;
  try {
    const row = learner.prepare("SELECT json FROM routine WHERE id = 1").get() as Row | undefined;
    if (row === undefined) return null;
    routine = JSON.parse(String(row["json"])) as Routine;
  } catch {
    return null;
  }

  const exceptions = (learner.prepare("SELECT date, json FROM routine_exceptions ORDER BY date").all() as Row[]).map(
    (row): RoutineException => {
      const stored = JSON.parse(String(row["json"])) as RoutineException;
      return { date: String(row["date"]), slots: stored.slots };
    },
  );

  let next: RoutineView["next"] = null;
  try {
    next = nextSlot(routine, exceptions, now);
  } catch {
    next = null;
  }

  return { week: routine.week, timeZone: routine.timeZone, next };
}

export const views: Record<string, ViewBuilder> = {
  reviews: ({ databases, options, now, paths }) =>
    reviewsView(databases.learner, databases.evidence, options.catalog ?? loadCatalogSet(paths.catalogDir), now),
};
