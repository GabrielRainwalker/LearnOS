/**
 * S-160 — the `aprofundar` view: subjects, comparison sources and the
 * comparative synthesis.
 *
 * Read-only, like every view: the caller owns the read-only databases and this
 * builder opens no handle. A subject opens only when `deepenUnlocked` says so —
 * the schedule's rule (invariant 5), never a second one. While the harness hides
 * source material the view lists ids and counts only: no source title, no
 * statement text and no locator, the same rule as `biblioteca.lista` and the
 * S-89 review.
 *
 * The synthesis is only displayed here; approving it is `/approve-synthesis`
 * and drafting a new version is `/deepen`. The view never fills a slot.
 */
import type { DatabaseSync, SQLOutputValue } from "node:sqlite";

import { deepenUnlocked } from "../../src/core/deepen.ts";
import type { SlotKind, Target } from "../../src/core/types.ts";
import { type CatalogSet, loadCatalogSet } from "../../src/packs/catalog.ts";
import type { SynthesisStatus } from "../../src/state/evidence-store.ts";

import type { HarnessState, ViewAction } from "./index.ts";
import { learnerTargets } from "./learner-filter.ts";
import type { ViewBuilder } from "./registry.ts";

type Row = Record<string, SQLOutputValue>;

export const COMPARE_SECTION_LABELS = {
  common: "O que você já sabe",
  added: "O que as outras fontes acrescentam",
  divergence: "Onde as fontes divergem",
} as const;

export type CompareSectionKind = keyof typeof COMPARE_SECTION_LABELS;

export interface AprofundarSubject {
  targetId: string;
  statement: string;
  discipline: string | null;
  unlocked: boolean;
  /** Why the subject is locked; null when it is unlocked. */
  reason: string | null;
  filledSlots: SlotKind[];
  missingSlots: SlotKind[];
  /** Only an unlocked subject can open a comparison (ADR-017 §6). */
  comparisonOpen: boolean;
  sourceIds: string[];
  actions: ViewAction[];
}

export interface AprofundarSourceLine {
  sourceId: string;
  /** Visible only: source metadata is source material. */
  title?: string;
  role: "base" | "comparison";
  label: string;
  inSynthesis: boolean;
}

export interface AprofundarCandidateLine {
  candidateId: string;
  status: string;
  mode: string;
  /** Visible only. */
  title?: string;
  author?: string;
  url?: string;
}

export interface AprofundarLocator {
  sourceId: string;
  /** Visible only. */
  title?: string;
  locator: string;
}

export interface AprofundarStatement {
  claimId: string;
  /** Visible only: empty while the source is closed. */
  text: string;
  supportStatus: string;
  flagged: boolean;
  locators: AprofundarLocator[];
}

export interface AprofundarSection {
  kind: CompareSectionKind;
  label: string;
  statements: AprofundarStatement[];
}

export interface AprofundarSynthesis {
  synthesisId: string;
  version: number;
  status: SynthesisStatus;
  sourceIds: string[];
  statementCount: number;
  sections: AprofundarSection[];
}

/** The open investigation the card shows while `/investigate` is active. */
export interface AprofundarInvestigation {
  investigationId: string;
  question: string;
  phase: string;
  outcome: string | null;
  entryCount: number;
  lastEntry: { kind: string; text: string } | null;
}

/** One draft version the Sínteses section lists for approval or rejection. */
export interface AprofundarDraft {
  synthesisId: string;
  targetId: string;
  version: number;
  statementCount: number;
  flaggedCount: number;
}

export interface AprofundarView {
  area: "aprofundar";
  /** True while the harness hides source material. */
  closed: boolean;
  /** True while free conversation is active; the router reads the Pi status line. */
  exploring: boolean;
  selected: string | null;
  subjects: AprofundarSubject[];
  sources: AprofundarSourceLine[];
  candidates: AprofundarCandidateLine[];
  synthesis: AprofundarSynthesis | null;
  /** Drafts of every subject, so rejecting one never needs a command first. */
  drafts: AprofundarDraft[];
  /** The investigation whose card is open, or null. */
  investigation: AprofundarInvestigation | null;
  actions: ViewAction[];
}

export function aprofundar(
  evidence: DatabaseSync | null,
  learner: DatabaseSync | null,
  catalog: CatalogSet,
  harness: HarnessState,
  selectedId?: string,
): AprofundarView {
  const closed = harness.sourceVisibility !== "visible";
  const filled = filledSlots(learner);
  const subjects = subjectsOf(catalog.targets, filled, closed);
  const selected =
    subjects.find((subject) => subject.targetId === selectedId)?.targetId ??
    subjects.find((subject) => subject.unlocked)?.targetId ??
    subjects[0]?.targetId ??
    null;

  const investigation = readInvestigation(learner);
  const drafts = readDrafts(evidence);

  if (selected === null) {
    return {
      area: "aprofundar",
      closed,
      exploring: false,
      selected: null,
      subjects,
      sources: [],
      candidates: [],
      synthesis: null,
      drafts,
      investigation,
      actions: [{ label: "biblioteca", command: "/library" }],
    };
  }

  const target = catalog.targets.find((candidate) => candidate.targetId === selected) ?? null;
  const synthesis = readSynthesis(evidence, selected, closed);
  const synthesisSources = new Set(synthesis?.sourceIds ?? []);
  const sources = readSources(evidence, target, closed, synthesisSources);
  const candidates = readCandidates(evidence, target, closed);
  const subject = subjects.find((candidate) => candidate.targetId === selected);

  const actions: ViewAction[] = [{ label: "biblioteca", command: "/library" }];
  if (subject?.comparisonOpen === true) {
    actions.push({ label: "Procurar livros e artigos", command: `/sources find ${selected} --mode suggest` });
    actions.push({ label: "Refazer com as fontes novas", command: `/deepen ${selected}` });
    if (synthesis?.status === "draft") {
      actions.push({ label: "Abrir e aprovar", command: `/approve-synthesis ${synthesis.synthesisId}` });
    }
    if (synthesis?.status === "approved") {
      actions.push({ label: "Praticar o que é novo", command: `/deepen practice ${selected}` });
    }
  }

  return {
    area: "aprofundar",
    closed,
    exploring: false,
    selected,
    subjects,
    sources,
    candidates,
    synthesis,
    drafts,
    investigation,
    actions,
  };
}

/** The open investigation, if any: the command writes it, the card only reads it. */
function readInvestigation(learner: DatabaseSync | null): AprofundarInvestigation | null {
  if (learner === null || !hasTable(learner, "investigations")) return null;
  const row = learner
    .prepare(
      `SELECT id, question, phase, outcome FROM investigations
        WHERE closed_at IS NULL ORDER BY created_at DESC, rowid DESC LIMIT 1`,
    )
    .get() as Row | undefined;
  if (row === undefined) return null;

  const investigationId = String(row["id"]);
  const entries = learner
    .prepare("SELECT kind, text FROM investigation_entries WHERE investigation_id = ? ORDER BY position")
    .all(investigationId) as Row[];
  const last = entries[entries.length - 1];
  return {
    investigationId,
    question: String(row["question"]),
    phase: String(row["phase"]),
    outcome: row["outcome"] === null ? null : String(row["outcome"]),
    entryCount: entries.length,
    lastEntry: last === undefined ? null : { kind: String(last["kind"]), text: String(last["text"]) },
  };
}

/** Every draft of every subject, newest first; approved and rejected versions are frozen. */
function readDrafts(evidence: DatabaseSync | null): AprofundarDraft[] {
  if (
    evidence === null ||
    !hasTable(evidence, "syntheses") ||
    !hasTable(evidence, "synthesis_statements") ||
    !hasTable(evidence, "claims")
  ) {
    return [];
  }
  const rows = evidence
    .prepare(
      `SELECT syntheses.synthesis_id AS synthesis_id, syntheses.target_id AS target_id,
              syntheses.version AS version,
              COUNT(statements.claim_id) AS statements,
              SUM(CASE WHEN claims.support_status IN ('conflict', 'ambiguous', 'source_suspect') THEN 1 ELSE 0 END)
                AS flagged
         FROM syntheses
         LEFT JOIN synthesis_statements AS statements ON statements.synthesis_id = syntheses.synthesis_id
         LEFT JOIN claims ON claims.claim_id = statements.claim_id
        WHERE syntheses.status = 'draft'
        GROUP BY syntheses.synthesis_id
        ORDER BY syntheses.created_at DESC, syntheses.rowid DESC`,
    )
    .all() as Row[];
  return rows.map((row) => ({
    synthesisId: String(row["synthesis_id"]),
    targetId: String(row["target_id"]),
    version: Number(row["version"]),
    statementCount: Number(row["statements"]),
    flaggedCount: Number(row["flagged"] ?? 0),
  }));
}

function hasTable(db: DatabaseSync, name: string): boolean {
  return db.prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = ?").get(name) !== undefined;
}

function subjectsOf(
  targets: readonly Target[],
  filled: ReadonlyMap<string, readonly SlotKind[]>,
  closed: boolean,
): AprofundarSubject[] {
  const lines: AprofundarSubject[] = [];

  for (const target of learnerTargets(targets)) {
    const slots = [...(filled.get(target.targetId) ?? [])];
    const unlocked = deepenUnlocked(target, slots);
    const hasSources = (target.sourceIds ?? []).length > 0;
    if (!hasSources && !unlocked) continue;

    const missing = target.requiredSlots.filter((slot) => slot !== "later_retrieval" && !slots.includes(slot));
    const reason = unlocked ? null : lockReason(target, missing);

    lines.push({
      targetId: target.targetId,
      statement: target.statement,
      discipline: target.discipline ?? null,
      unlocked,
      reason,
      filledSlots: slots,
      missingSlots: missing,
      comparisonOpen: unlocked,
      sourceIds: [...(target.sourceIds ?? [])],
      actions: unlocked
        ? [
            { label: "comparar", command: `/deepen ${target.targetId}` },
            ...(closed ? [] : [{ label: "status", command: `/deepen status ${target.targetId}` }]),
          ]
        : [{ label: "estudar", command: `/study ${target.targetId}` }],
    });
  }

  return [...lines.filter((subject) => subject.unlocked), ...lines.filter((subject) => !subject.unlocked)];
}

/** S-227 — what each missing slot asks for, in the learner's words. */
export const SLOT_UNLOCK_PHRASES: Record<SlotKind, string> = {
  closed_production: "acertar sem ajuda, com a fonte fechada",
  distinction: "distinguir o conceito de um exemplo parecido",
  new_item_execution: "acertar um item novo do mesmo tipo",
  unlabelled_selection: "escolher o modelo certo sem rótulo",
  later_retrieval: "lembrar dias depois",
};

function lockReason(target: Target, missing: readonly SlotKind[]): string {
  if (target.retention !== "fluente") {
    const pending = missing.map((slot) => SLOT_UNLOCK_PHRASES[slot]);
    return pending.length > 0
      ? `para liberar: ${pending.join(" · ")} · ficar fluente neste assunto`
      : "para liberar: ficar fluente neste assunto";
  }
  if (missing.length > 0) {
    const phrases = missing.map((slot) => SLOT_UNLOCK_PHRASES[slot]).join(" · ");
    return `para liberar: ${phrases}. Ao completar, o assunto fica fluente.`;
  }
  return "para liberar: ficar fluente neste assunto";
}

function readSources(
  evidence: DatabaseSync | null,
  target: Target | null,
  closed: boolean,
  inSynthesis: ReadonlySet<string>,
): AprofundarSourceLine[] {
  if (target === null) return [];

  return (target.sourceIds ?? []).map((sourceId, index): AprofundarSourceLine => {
    const row =
      evidence === null
        ? undefined
        : (evidence.prepare("SELECT title FROM sources WHERE source_id = ?").get(sourceId) as Row | undefined);
    const title = row?.["title"];
    return {
      sourceId,
      ...(closed || typeof title !== "string" ? {} : { title }),
      role: index === 0 ? "base" : "comparison",
      label: index === 0 ? "o livro que você estudou" : "fonte da comparação",
      inSynthesis: inSynthesis.has(sourceId),
    };
  });
}

function readCandidates(
  evidence: DatabaseSync | null,
  target: Target | null,
  closed: boolean,
): AprofundarCandidateLine[] {
  if (evidence === null || target === null) return [];

  const rows = evidence
    .prepare(
      `SELECT candidate_id, status, mode, title, author, url
         FROM source_candidates
        WHERE subject = ? OR subject = ?
        ORDER BY created_at, candidate_id`,
    )
    .all(target.targetId, target.statement) as Row[];

  return rows.map((row): AprofundarCandidateLine => {
    const title = row["title"];
    const author = row["author"];
    const url = row["url"];
    return {
      candidateId: String(row["candidate_id"]),
      status: String(row["status"]),
      mode: String(row["mode"]),
      ...(closed || typeof title !== "string" ? {} : { title }),
      ...(closed || typeof author !== "string" ? {} : { author }),
      ...(closed || typeof url !== "string" ? {} : { url }),
    };
  });
}

/** The newest version of the target, draft or approved; versions are never edited. */
function readSynthesis(evidence: DatabaseSync | null, targetId: string, closed: boolean): AprofundarSynthesis | null {
  if (evidence === null) return null;

  const versionRow = evidence
    .prepare(
      `SELECT synthesis_id, version, status, source_ids_json
         FROM syntheses
        WHERE target_id = ?
        ORDER BY version DESC
        LIMIT 1`,
    )
    .get(targetId) as Row | undefined;
  if (versionRow === undefined) return null;

  const synthesisId = String(versionRow["synthesis_id"]);
  const sections = new Map<CompareSectionKind, AprofundarStatement[]>(
    (Object.keys(COMPARE_SECTION_LABELS) as CompareSectionKind[]).map((kind) => [kind, []]),
  );

  const statementRows = evidence
    .prepare(
      `SELECT statements.claim_id AS claim_id, statements.text AS text,
              claims.support_status AS support_status
         FROM synthesis_statements AS statements
         JOIN claims ON claims.claim_id = statements.claim_id
        WHERE statements.synthesis_id = ?
        ORDER BY statements.position`,
    )
    .all(synthesisId) as Row[];

  for (const row of statementRows) {
    const claimId = String(row["claim_id"]);
    const kind = sectionOf(claimId);
    const statement: AprofundarStatement = {
      claimId,
      text: closed ? "" : String(row["text"]),
      supportStatus: String(row["support_status"]),
      flagged: isFlagged(String(row["support_status"])),
      locators: closed ? [] : readLocators(evidence, claimId),
    };
    sections.get(kind)?.push(statement);
  }

  const statementCount = statementRows.length;
  return {
    synthesisId,
    version: Number(versionRow["version"]),
    status: String(versionRow["status"]) as SynthesisStatus,
    sourceIds: JSON.parse(String(versionRow["source_ids_json"])) as string[],
    statementCount,
    sections: (Object.keys(COMPARE_SECTION_LABELS) as CompareSectionKind[]).map((kind) => ({
      kind,
      label: COMPARE_SECTION_LABELS[kind],
      statements: sections.get(kind) ?? [],
    })),
  };
}

function readLocators(evidence: DatabaseSync, claimId: string): AprofundarLocator[] {
  const rows = evidence
    .prepare(
      `SELECT links.source_id AS source_id, blocks.locator AS locator, sources.title AS title
         FROM claim_evidence AS links
         JOIN evidence AS blocks ON blocks.source_id = links.source_id AND blocks.block_id = links.block_id
         LEFT JOIN sources ON sources.source_id = links.source_id
        WHERE links.claim_id = ?
        ORDER BY links.id`,
    )
    .all(claimId) as Row[];

  return rows.map((row): AprofundarLocator => {
    const title = row["title"];
    return {
      sourceId: String(row["source_id"]),
      ...(typeof title === "string" ? { title } : {}),
      locator: String(row["locator"]),
    };
  });
}

function sectionOf(claimId: string): CompareSectionKind {
  if (claimId.startsWith("cmp-added-")) return "added";
  if (claimId.startsWith("cmp-divergence-")) return "divergence";
  return "common";
}

function isFlagged(status: string): boolean {
  return status === "conflict" || status === "ambiguous" || status === "source_suspect";
}

/** The union of filled slots across the learner's stored sessions. */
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

export const views: Record<string, ViewBuilder> = {
  aprofundar: ({ databases, harness, options, paths }) =>
    aprofundar(
      databases.evidence,
      databases.learner,
      options.catalog ?? loadCatalogSet(paths.catalogDir),
      harness,
      options.id,
    ),
};
