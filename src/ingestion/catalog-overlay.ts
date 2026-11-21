/**
 * S-85 — merge approved import targets into a profile overlay document.
 *
 * One overlay file per pack and source lives under `<perfil>/catalog/`. The
 * document keeps the same schema `loadCatalogSet` reads (`packId`, `version`,
 * `targets`, `courses`). This module is pure: it only merges targets by
 * `targetId` (adding new ones, replacing existing ones in place) and preserves
 * the courses already in the file. Reading, validating and writing the file is
 * the command's job.
 */
import type { Target } from "../core/types.ts";

interface OverlayDocument {
  packId: string;
  version: string;
  targets: Target[];
  courses: unknown[];
}

/**
 * Adds or replaces targets (by targetId) in an overlay document; creates
 * `{ packId, version, targets, courses: [] }` when absent. One file per pack
 * and source.
 */
export function mergeIntoOverlay(existing: string | null, packId: string, targets: readonly Target[]): string {
  const document = readExisting(existing);
  if (document !== null && document.packId !== packId) {
    throw new Error(`overlay packId '${document.packId}' does not match '${packId}'`);
  }

  const overlay: OverlayDocument = {
    packId,
    version: document?.version ?? versionOf(targets, packId),
    targets: mergeTargets(document?.targets ?? [], targets),
    courses: document?.courses ?? [],
  };
  return `${JSON.stringify(overlay, null, 2)}\n`;
}

function mergeTargets(existing: readonly Target[], incoming: readonly Target[]): Target[] {
  const merged = [...existing];
  for (const target of incoming) {
    const index = merged.findIndex((candidate) => candidate.targetId === target.targetId);
    if (index === -1) merged.push(target);
    else merged[index] = target;
  }
  return merged;
}

/** The pack version comes from an approved target of that pack. */
function versionOf(targets: readonly Target[], packId: string): string {
  const target = targets.find((candidate) => candidate.domainId === packId) ?? targets[0];
  if (target === undefined) {
    throw new Error(`cannot create an overlay for '${packId}' without an approved target`);
  }
  return target.domainVersion;
}

function readExisting(existing: string | null): OverlayDocument | null {
  if (existing === null || existing.trim() === "") return null;

  let raw: unknown;
  try {
    raw = JSON.parse(existing);
  } catch {
    throw new Error("overlay is not valid JSON");
  }
  if (typeof raw !== "object" || raw === null || Array.isArray(raw)) {
    throw new Error("overlay must be a JSON object");
  }

  const record = raw as Record<string, unknown>;
  const packId = record["packId"];
  const version = record["version"];
  if (typeof packId !== "string" || packId.trim() === "") {
    throw new Error("overlay: 'packId' must be a non-empty string");
  }
  if (typeof version !== "string" || version.trim() === "") {
    throw new Error("overlay: 'version' must be a non-empty string");
  }

  const rawTargets = record["targets"] ?? [];
  if (!Array.isArray(rawTargets)) throw new Error("overlay: 'targets' must be an array");

  const rawCourses = record["courses"] ?? [];
  if (!Array.isArray(rawCourses)) throw new Error("overlay: 'courses' must be an array");

  return { packId, version, targets: rawTargets as Target[], courses: rawCourses };
}
