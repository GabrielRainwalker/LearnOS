/**
 * S-150 — the `caderno` view: the learner's own notes (S-58), linked to a
 * target or a chapter, with search and the export folder.
 *
 * The notebook counts as a source (ADR-017 §7): while the harness hides the
 * source or a simulation is active, the view refuses with 423 and the page
 * explains why, when it reopens and where to go. It never lists a note while
 * closed.
 *
 * Read-only, like every view: the caller owns the read-only databases and this
 * builder opens no handle. New notes are `/note <texto>` through `/api/input`;
 * this module never writes a file.
 */
import type { DatabaseSync, SQLOutputValue } from "node:sqlite";

import type { Target } from "../../src/core/types.ts";
import { type CatalogSet, loadCatalogSet } from "../../src/packs/catalog.ts";
import { readNotes, type StoredNote } from "../../src/state/notebook.ts";

import { simulationState } from "./concursos.ts";
import type { HarnessState } from "./index.ts";
import type { ViewBuilder } from "./registry.ts";

type Row = Record<string, SQLOutputValue>;

/** Raised while the notebook must be closed; the server answers 423. */
export class CadernoClosedError extends Error {
  readonly status = 423;
  /** S-230 — where "ir para a tentativa" goes: a study session or a training. */
  readonly destination: CadernoClosedDestination;

  constructor(message = "o caderno fecha junto com a fonte", destination: CadernoClosedDestination = "estudar") {
    super(message);
    this.name = "CadernoClosedError";
    this.destination = destination;
  }
}

/** S-230 — the three facts the closed Caderno shows, never a note title. */
export const CADERNO_CLOSED_WHY = "a fonte está fechada porque há uma tentativa (ou treino) em andamento";
export const CADERNO_CLOSED_WHEN = "volta quando você responder ou encerrar";
export const CADERNO_CLOSED_ACTION_LABEL = "ir para a tentativa";
export type CadernoClosedDestination = "estudar" | "concursos";

/** The target and chapter a note points at, already read from the catalog. */
export interface CadernoTargetInfo {
  targetId: string;
  statement: string;
  discipline: string | null;
  sourceId: string | null;
  sourceTitle: string | null;
  chapterOrd: number | null;
  chapterTitle: string | null;
}

/** One note as the page renders it. */
export interface CadernoNoteLine {
  at: string;
  text: string;
  targetId: string | null;
  phase: string | null;
  file: string;
  target: CadernoTargetInfo | null;
}

/** One choice in "ligar a um assunto". */
export interface CadernoTargetLine {
  targetId: string;
  statement: string;
  discipline: string | null;
}

export interface CadernoView {
  area: "caderno";
  notes: CadernoNoteLine[];
  /** The search that produced `notes`; empty means the recent list. */
  query: string;
  targetId: string | null;
  total: number;
  /** The folder that holds the daily Markdown files (export offers it). */
  folder: string;
  /** Same closure as the source view; the page downloads a zip here. */
  exportPath: string;
  targets: CadernoTargetLine[];
  actions: { label: string; command: string }[];
}

export interface CadernoOptions {
  query?: string | undefined;
  targetId?: string | undefined;
  limit?: number | undefined;
}

const DEFAULT_LIMIT = 50;

/**
 * The closure is the source view's: a fresh `.web-state.json` with a session,
 * visible source, and no active simulation. `simulationActive` is computed by
 * the caller from the same databases (`simulationState`), never trusted from a
 * request.
 */
export function caderno(
  notesDir: string,
  evidence: DatabaseSync | null,
  catalog: CatalogSet,
  harness: HarnessState,
  simulationActive: boolean,
  options: CadernoOptions = {},
): CadernoView {
  if (harness.sourceVisibility !== "visible" || harness.sessionId === null || simulationActive) {
    // S-150 — the notebook never lists a note (nor its title) while closed.
    // S-230 — a simulation or training sends the learner to Concursos › Treinar.
    throw new CadernoClosedError(undefined, simulationActive ? "concursos" : "estudar");
  }

  const query = options.query?.trim() ?? "";
  const targetId = options.targetId?.trim() ?? "";
  const notes = readNotes(notesDir, {
    ...(query.length === 0 ? {} : { query }),
    ...(targetId.length === 0 ? {} : { targetId }),
    limit: options.limit ?? DEFAULT_LIMIT,
  });
  const byId = new Map(catalog.targets.map((target) => [target.targetId, target]));

  return {
    area: "caderno",
    notes: notes.map((note) => noteLine(note, byId.get(note.targetId ?? "") ?? null, evidence)),
    query,
    targetId: targetId.length === 0 ? null : targetId,
    total: notes.length,
    folder: notesDir,
    exportPath: "/api/notebook/export",
    targets: catalog.targets.map((target) => ({
      targetId: target.targetId,
      statement: target.statement,
      discipline: target.discipline ?? null,
    })),
    actions: [{ label: "nota de hoje", command: "/note" }],
  };
}

function noteLine(note: StoredNote, target: Target | null, evidence: DatabaseSync | null): CadernoNoteLine {
  return {
    at: note.at,
    text: note.text,
    targetId: note.targetId ?? null,
    phase: note.phase ?? null,
    file: note.file,
    target: target === null ? null : targetInfo(target, evidence),
  };
}

function targetInfo(target: Target, evidence: DatabaseSync | null): CadernoTargetInfo {
  const sourceId = publicString(target.publicParameters["sourceId"]);
  const chapterOrd = positiveInteger(target.publicParameters["chapterOrd"]);
  const sourceTitle = sourceId === null ? null : readSourceTitle(evidence, sourceId);
  const chapterTitle =
    sourceId === null || chapterOrd === null ? null : readChapterTitle(evidence, sourceId, chapterOrd);

  return {
    targetId: target.targetId,
    statement: target.statement,
    discipline: target.discipline ?? null,
    sourceId,
    sourceTitle,
    chapterOrd,
    chapterTitle,
  };
}

function publicString(value: unknown): string | null {
  return typeof value === "string" && value.length > 0 ? value : null;
}

function positiveInteger(value: unknown): number | null {
  return typeof value === "number" && Number.isInteger(value) && value >= 1 ? value : null;
}

function readSourceTitle(evidence: DatabaseSync | null, sourceId: string): string | null {
  if (evidence === null) return null;
  const row = evidence.prepare("SELECT title FROM sources WHERE source_id = ?").get(sourceId) as Row | undefined;
  return typeof row?.["title"] === "string" ? String(row["title"]) : null;
}

function readChapterTitle(evidence: DatabaseSync | null, sourceId: string, ord: number): string | null {
  if (evidence === null) return null;
  const row = evidence
    .prepare("SELECT title FROM source_chapters WHERE source_id = ? AND ord = ?")
    .get(sourceId, ord) as Row | undefined;
  return typeof row?.["title"] === "string" ? String(row["title"]) : null;
}

export const views: Record<string, ViewBuilder> = {
  caderno: ({ databases, harness, options, paths }) => {
    const catalog = options.catalog ?? loadCatalogSet(paths.catalogDir);
    return caderno(
      paths.notesDir,
      databases.evidence,
      catalog,
      harness,
      simulationState(databases.learner, databases.evidence, harness.sessionId).active,
      {
        ...(options.query === undefined ? {} : { query: options.query }),
        ...(options.targetId === undefined ? {} : { targetId: options.targetId }),
      },
    );
  },
};
