/**
 * S-144 — the Estudar area's read-only views.
 *
 * `estudar.capitulos` lists the books that already have chapters and, per
 * chapter, how many catalog targets it owns and how many are met.
 * `estudar.investigar` publishes the active investigation's question, stage and
 * the one of four assessment outcomes. `estudar.revisar` is an alias of the
 * Reviews view and has no builder here.
 *
 * Every builder is read-only: the caller owns the SQLite handles and this
 * module opens none. The investigation's expected solution lives only in the Pi
 * transcript, never in the LearnerStore, so no payload can carry it — and the
 * free-text entries are not exposed either, only their state.
 */
import type { DatabaseSync, SQLOutputValue } from "node:sqlite";

import {
  INVESTIGATION_OUTCOMES,
  type InvestigationOutcome,
  type InvestigationPhase,
} from "../../src/core/investigation.ts";
import { objectiveMet } from "../../src/core/policy.ts";
import type { SlotKind, Target } from "../../src/core/types.ts";

import type { HarnessState, ViewAction } from "./index.ts";

type Row = Record<string, SQLOutputValue>;

/** The three sub-tabs of Estudar; `revisar` reuses the reviews payload. */
export const ESTUDAR_VIEWS = ["estudar.capitulos", "estudar.revisar", "estudar.investigar"] as const;

export type EstudarViewArea = (typeof ESTUDAR_VIEWS)[number];

export function isEstudarView(value: string): value is EstudarViewArea {
  return (ESTUDAR_VIEWS as readonly string[]).includes(value);
}

/** One chapter of a book in progress, with its target count. */
export interface EstudarChapterLine {
  ord: number;
  title: string;
  startPage: number;
  endPage: number;
  /** Catalog targets bound to this source and chapter. */
  targets: number;
  /** The targets whose non-retrieval slots are all filled. */
  met: number;
}

/** One book in progress: only sources that already have chapters. */
export interface EstudarSourceLine {
  sourceId: string;
  title: string;
  chapters: EstudarChapterLine[];
}

/** The Capítulos sub-tab: read-only, no source text. */
export interface EstudarCapitulosView {
  area: "estudar.capitulos";
  sources: EstudarSourceLine[];
  actions: ViewAction[];
}

/** The active investigation, stripped to the state the tab may show. */
export interface EstudarInvestigationLine {
  investigationId: string;
  question: string;
  stage: InvestigationPhase;
  /** The four-state assessment, once the tutor has given it. */
  assessment: InvestigationOutcome | null;
}

/** One step of the investigate flow, marked from the active stage. */
export interface EstudarStageLine {
  phase: InvestigationPhase;
  done: boolean;
  current: boolean;
}

/**
 * The Investigar sub-tab. `unlocked` follows the existing `/investigate` rule:
 * an investigation may start only while no closed attempt is pending, so the
 * tab disappears while the harness hides the source of a live session.
 */
export interface EstudarInvestigarView {
  area: "estudar.investigar";
  unlocked: boolean;
  active: EstudarInvestigationLine | null;
  stages: EstudarStageLine[];
  outcomes: InvestigationOutcome[];
  actions: ViewAction[];
}

/** The five learner-visible steps; `closed` is history, not a tab stage. */
const INVESTIGATION_STAGES: readonly InvestigationPhase[] = [
  "formulate",
  "first_solution",
  "critique",
  "revision",
  "evaluation",
];

/**
 * Books in progress and their chapters. A target belongs to a chapter when its
 * public parameters name both `sourceId` and `chapterOrd` (S-139). A chapter
 * without targets reports `0 / 0`, never an invented denominator.
 */
export function estudarCapitulos(
  evidence: DatabaseSync | null,
  learner: DatabaseSync | null,
  targets: readonly Target[],
): EstudarCapitulosView {
  const actions: ViewAction[] = [{ label: "biblioteca", command: "/library" }];
  if (evidence === null) return { area: "estudar.capitulos", sources: [], actions };

  const rows = evidence
    .prepare(
      `SELECT sources.source_id AS source_id, sources.title AS title,
              source_chapters.ord AS ord, source_chapters.title AS chapter_title,
              source_chapters.start_page AS start_page, source_chapters.end_page AS end_page
         FROM sources
         JOIN source_chapters ON source_chapters.source_id = sources.source_id
        ORDER BY sources.source_id, source_chapters.ord`,
    )
    .all() as Row[];

  const filled = filledSlots(learner);
  const counts = chapterTargetCounts(targets, filled);
  const bySource = new Map<string, EstudarSourceLine>();
  const sources: EstudarSourceLine[] = [];

  for (const row of rows) {
    const sourceId = String(row["source_id"]);
    let source = bySource.get(sourceId);
    if (source === undefined) {
      source = {
        sourceId,
        title: typeof row["title"] === "string" ? row["title"] : sourceId,
        chapters: [],
      };
      bySource.set(sourceId, source);
      sources.push(source);
    }

    const ord = Number(row["ord"]);
    const count = counts.get(chapterKey(sourceId, ord)) ?? { targets: 0, met: 0 };
    source.chapters.push({
      ord,
      title: String(row["chapter_title"]),
      startPage: Number(row["start_page"]),
      endPage: Number(row["end_page"]),
      targets: count.targets,
      met: count.met,
    });
  }

  return { area: "estudar.capitulos", sources, actions };
}

/**
 * The active investigation and the flow around it. The expected solution is not
 * in the LearnerStore, and the entry texts are deliberately left out: only the
 * question, the stage and the outcome cross into the browser.
 */
export function estudarInvestigar(learner: DatabaseSync | null, harness: HarnessState): EstudarInvestigarView {
  const unlocked = harness.sessionId === null || harness.sourceVisibility === "visible";
  const row =
    learner === null
      ? undefined
      : (learner
          .prepare(
            `SELECT id, question, phase, outcome
               FROM investigations
              WHERE phase != 'closed'
              ORDER BY created_at DESC, id DESC
              LIMIT 1`,
          )
          .get() as Row | undefined);

  const active: EstudarInvestigationLine | null =
    row === undefined
      ? null
      : {
          investigationId: String(row["id"]),
          question: String(row["question"]),
          stage: String(row["phase"]) as InvestigationPhase,
          assessment: row["outcome"] === null ? null : (String(row["outcome"]) as InvestigationOutcome),
        };

  const index = active === null ? -1 : stageIndex(active.stage);
  return {
    area: "estudar.investigar",
    unlocked,
    active,
    stages: INVESTIGATION_STAGES.map((phase, position) => ({
      phase,
      done: index > position,
      current: index === position,
    })),
    outcomes: [...INVESTIGATION_OUTCOMES],
    actions:
      active === null
        ? []
        : [
            { label: "status", command: "/investigate status" },
            { label: "encerrar", command: "/investigate close" },
          ],
  };
}

function chapterKey(sourceId: string, ord: number): string {
  return `${sourceId}\u0000${ord}`;
}

/** Catalog targets per chapter, with how many already meet their objective. */
function chapterTargetCounts(
  targets: readonly Target[],
  filled: ReadonlyMap<string, readonly SlotKind[]>,
): Map<string, { targets: number; met: number }> {
  const counts = new Map<string, { targets: number; met: number }>();
  for (const target of targets) {
    const sourceId = target.publicParameters["sourceId"];
    const ord = target.publicParameters["chapterOrd"];
    if (typeof sourceId !== "string" || !isPositiveInteger(ord)) continue;

    const key = chapterKey(sourceId, ord);
    const count = counts.get(key) ?? { targets: 0, met: 0 };
    count.targets += 1;
    if (
      objectiveMet(
        target,
        (filled.get(target.targetId) ?? []).map((slot) => ({ slot })),
      )
    ) {
      count.met += 1;
    }
    counts.set(key, count);
  }
  return counts;
}

function isPositiveInteger(value: unknown): value is number {
  return typeof value === "number" && Number.isInteger(value) && value >= 1;
}

/** The last stage of the flow is `evaluation`; `closed` marks them all done. */
function stageIndex(phase: InvestigationPhase): number {
  const index = INVESTIGATION_STAGES.indexOf(phase);
  return index === -1 ? INVESTIGATION_STAGES.length : index;
}

function filledSlots(learner: DatabaseSync | null): Map<string, SlotKind[]> {
  const byTarget = new Map<string, SlotKind[]>();
  if (learner === null) return byTarget;

  const rows = learner
    .prepare(
      `SELECT exercises.target_json AS target_json, slots.slot AS slot
         FROM exercises
         JOIN slots ON slots.session_id = exercises.session_id
        ORDER BY exercises.rowid, slots.rowid`,
    )
    .all() as Row[];

  for (const row of rows) {
    const target = JSON.parse(String(row["target_json"])) as Target;
    const slots = byTarget.get(target.targetId) ?? [];
    const slot = String(row["slot"]) as SlotKind;
    if (!slots.includes(slot)) slots.push(slot);
    byTarget.set(target.targetId, slots);
  }
  return byTarget;
}
