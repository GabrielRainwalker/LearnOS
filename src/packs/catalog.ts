/**
 * Versioned exercise catalog (S-05), disciplines, courses and the profile
 * overlay (S-62).
 *
 * Targets and their items are data files next to the pack that owns them:
 * `src/packs/<pack>/catalog.json`. The loader validates the file against the
 * registered pack id/version and refuses a target that asks for slots the pack
 * does not grant for its retention. A profile adds its own targets and courses
 * in `<profile>/catalog/`; those files keep the same schema and must name a
 * registered pack, because a pack is code and is never authored by the
 * learner. `src/packs` may import `src/core` only.
 */
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { type ConceptRelation, wouldCycle } from "../core/map.ts";
import type { Course, RelationKind, Retention, SlotKind, Target, TargetRelation } from "../core/types.ts";
import type { DomainPack } from "./pack.ts";
import { getPack, registeredPacks } from "./registry.ts";

const RETENTIONS: readonly Retention[] = ["descartar", "consultar", "fluente"];

const SLOT_KINDS: readonly SlotKind[] = [
  "closed_production",
  "distinction",
  "new_item_execution",
  "unlabelled_selection",
  "later_retrieval",
];

const RELATION_KINDS: readonly RelationKind[] = ["deepening", "application"];

/** Skill ids are lowercase, dash-separated and at most 48 characters (S-69). */
const SKILL_ID = /^[a-z0-9][a-z0-9-]{0,47}$/;

/** Everything the catalog knows: repository packs plus one profile overlay. */
export interface CatalogSet {
  targets: Target[];
  courses: Course[];
}

/** Every target that names `skill`, in catalog order (S-69). */
export function targetsWithSkill(set: CatalogSet, skill: string): Target[] {
  return set.targets.filter((target) => target.skills?.includes(skill) ?? false);
}

/**
 * The catalog directory is the pack's family name: `crystallography.cubic-bragg`
 * lives in `src/packs/crystallography/catalog.json`. A pack id without a dot is
 * also accepted as a directory name.
 */
function catalogDirectory(packId: string): string {
  const separator = packId.indexOf(".");
  return separator === -1 ? packId : packId.slice(0, separator);
}

/**
 * Where the pack's code and catalog live. Normally the family folder; a pack
 * whose folder is named after the whole id (`language.en` lives in
 * `language-en/`, S-98) keeps the catalog next to its code instead.
 */
function catalogLocation(packId: string): { url: URL; label: string } {
  const family = catalogDirectory(packId);
  const named = packId.replaceAll(".", "-");
  const directory =
    named !== family && existsSync(new URL(`./${named}/catalog.json`, import.meta.url)) ? named : family;
  return { url: new URL(`./${directory}/catalog.json`, import.meta.url), label: `${directory}/catalog.json` };
}

function asRecord(value: unknown, where: string): Record<string, unknown> {
  if (typeof value !== "object" || value === null || Array.isArray(value)) {
    throw new Error(`${where}: expected an object`);
  }
  return value as Record<string, unknown>;
}

function requireString(record: Record<string, unknown>, key: string, where: string): string {
  const value = record[key];
  if (typeof value !== "string" || value.trim() === "") {
    throw new Error(`${where}: '${key}' must be a non-empty string`);
  }
  return value;
}

function optionalStringArray(record: Record<string, unknown>, key: string, where: string): string[] | undefined {
  const value = record[key];
  if (value === undefined) return undefined;
  if (!Array.isArray(value)) throw new Error(`${where}: '${key}' must be an array of strings`);
  return value.map((item, index) => {
    if (typeof item !== "string" || item.trim() === "") {
      throw new Error(`${where}: '${key}[${index}]' must be a non-empty string`);
    }
    return item;
  });
}

function isRetention(value: unknown): value is Retention {
  return typeof value === "string" && (RETENTIONS as readonly string[]).includes(value);
}

function isSlotKind(value: unknown): value is SlotKind {
  return typeof value === "string" && (SLOT_KINDS as readonly string[]).includes(value);
}

/** One parsed catalog file, before targets and courses are bound to the set. */
interface CatalogDocument {
  pack: DomainPack;
  targets: readonly Record<string, unknown>[];
  courses: readonly Record<string, unknown>[];
  /** Human-readable origin used in every refusal: a catalog path or an overlay file. */
  where: string;
}

interface OverlayFile {
  name: string;
  raw: unknown;
}

/** Load `src/packs/<pack>/catalog.json` and bind it to the registered pack. */
export function loadCatalog(packId: string): { targets: Target[] } {
  const pack = getPack(packId);
  const { url } = catalogLocation(pack.id);
  const raw: unknown = JSON.parse(readFileSync(url, "utf8"));
  return parseCatalog(pack.id, raw);
}

/**
 * Every registered pack's catalog plus every `<overlayDir>/*.json` (same
 * schema, `packId` naming a registered pack). Refuses duplicate target or
 * course ids across files, a dep or course entry naming an unknown target, a
 * dependency cycle and a course that mixes disciplines.
 *
 * S-169: `approvedRelations` adds the learner-approved prerequisites to the
 * targets' `deps`, so every reader of `deps` (map, gaps, course order, review)
 * sees them. Only `approved` `prerequisite` rows join; a proposed relation is
 * display-only, and a relation that would create a cycle is ignored here.
 */
export function loadCatalogSet(overlayDir?: string, approvedRelations?: readonly ConceptRelation[]): CatalogSet {
  const documents: CatalogDocument[] = registeredPacks().map((pack) => {
    const { url, label } = catalogLocation(pack.id);
    const raw: unknown = JSON.parse(readFileSync(url, "utf8"));
    return readCatalogDocument(pack.id, raw, `catalog '${label}'`);
  });

  for (const overlay of readOverlays(overlayDir)) {
    const where = `overlay '${overlay.name}'`;
    const declaredPackId = asRecord(overlay.raw, where)["packId"];
    if (typeof declaredPackId !== "string" || declaredPackId.trim() === "") {
      throw new Error(`${where}: 'packId' must name a registered pack`);
    }
    documents.push(readCatalogDocument(declaredPackId, overlay.raw, where));
  }

  // Ids are collected across every file first: a dep may point at a target of
  // another file and the overlay may extend a repository course.
  const knownIds = new Set<string>();
  for (const document of documents) {
    for (const targetId of collectTargetIds(document)) {
      if (knownIds.has(targetId)) {
        throw new Error(`catalog set: duplicate targetId '${targetId}'`);
      }
      knownIds.add(targetId);
    }
  }

  const targets = documents.flatMap((document) =>
    document.targets.map((entry, index) =>
      parseTarget(document.pack, entry, `${document.where}.targets[${index}]`, knownIds),
    ),
  );

  const relatedTargets =
    approvedRelations === undefined ? targets : mergeValidatedRelations(targets, approvedRelations);

  const courseIds = new Set<string>();
  const courses: Course[] = [];
  for (const document of documents) {
    document.courses.forEach((entry, index) => {
      const course = parseCourse(entry, `${document.where}.courses[${index}]`);
      if (courseIds.has(course.courseId)) {
        throw new Error(`catalog set: duplicate courseId '${course.courseId}'`);
      }
      courseIds.add(course.courseId);
      courses.push(course);
    });
  }

  validateCourses(courses, relatedTargets);
  validateDependencyCycles(relatedTargets);

  return { targets: relatedTargets, courses };
}

/**
 * S-169 — merges the approved prerequisite relations into `deps`. Unknown
 * targets, self-relations and relations that would close a cycle are ignored;
 * an already present dep is not repeated. Returns an unchanged copy when
 * nothing changes, so an unmodified catalog is not rewritten in place.
 */
export function mergeValidatedRelations(targets: readonly Target[], relations: readonly ConceptRelation[]): Target[] {
  const known = new Set(targets.map((target) => target.targetId));
  const deps = new Map<string, string[]>(targets.map((target) => [target.targetId, [...(target.deps ?? [])]]));
  const added = new Map<string, string[]>();

  for (const relation of relations) {
    if (relation.status !== "approved" || relation.kind !== "prerequisite") continue;
    if (!known.has(relation.from) || !known.has(relation.to)) continue;
    if (relation.from === relation.to) continue;

    const current = deps.get(relation.to) ?? [];
    if (current.includes(relation.from)) continue;
    if (wouldCycle(deps, relation.from, relation.to)) continue;

    current.push(relation.from);
    deps.set(relation.to, current);
    const extra = added.get(relation.to) ?? [];
    extra.push(relation.from);
    added.set(relation.to, extra);
  }

  if (added.size === 0) return [...targets];
  return targets.map((target) => {
    const extra = added.get(target.targetId);
    return extra === undefined ? target : { ...target, deps: [...(target.deps ?? []), ...extra] };
  });
}

/**
 * Validate an already-parsed catalog file against `packId`. Exported so tests
 * (and future importers) can reject malformed catalogs without writing a file.
 * Keeps returning only `targets`: existing callers do not know about courses.
 */
export function parseCatalog(packId: string, raw: unknown): { targets: Target[] } {
  const document = readCatalogDocument(packId, raw, "catalog");
  const knownIds = collectTargetIds(document);
  return {
    targets: document.targets.map((entry, index) =>
      parseTarget(document.pack, entry, `catalog.targets[${index}]`, knownIds),
    ),
  };
}

function readCatalogDocument(packId: string, raw: unknown, where: string): CatalogDocument {
  const pack = getPack(packId);
  const catalog = asRecord(raw, where);

  const declaredPackId = requireString(catalog, "packId", where);
  if (declaredPackId !== pack.id) {
    throw new Error(`${where}: packId '${declaredPackId}' does not match registered pack '${pack.id}'`);
  }

  const declaredVersion = requireString(catalog, "version", where);
  if (declaredVersion !== pack.version) {
    throw new Error(
      `${where}: version '${declaredVersion}' does not match registered pack '${pack.id}@${pack.version}'`,
    );
  }

  const rawTargets = catalog["targets"];
  if (!Array.isArray(rawTargets)) throw new Error(`${where}: 'targets' must be an array`);

  const rawCourses = catalog["courses"] ?? [];
  if (!Array.isArray(rawCourses)) throw new Error(`${where}: 'courses' must be an array`);

  return {
    pack,
    targets: rawTargets.map((entry, index) => asRecord(entry, `${where}.targets[${index}]`)),
    courses: rawCourses.map((entry, index) => asRecord(entry, `${where}.courses[${index}]`)),
    where,
  };
}

function readOverlays(overlayDir: string | undefined): OverlayFile[] {
  // A profile without an overlay directory simply contributes nothing (S-57).
  if (overlayDir === undefined || overlayDir === "" || !existsSync(overlayDir)) return [];
  return readdirSync(overlayDir)
    .filter((name) => name.endsWith(".json"))
    .sort()
    .map((name) => ({
      name,
      raw: JSON.parse(readFileSync(join(overlayDir, name), "utf8")) as unknown,
    }));
}

/** Reads every targetId of a file and refuses a duplicate inside it. */
function collectTargetIds(document: CatalogDocument): Set<string> {
  const ids = new Set<string>();
  document.targets.forEach((entry, index) => {
    const targetId = requireString(entry, "targetId", `${document.where}.targets[${index}]`);
    if (ids.has(targetId)) {
      throw new Error(`catalog: duplicate targetId '${targetId}'`);
    }
    ids.add(targetId);
  });
  return ids;
}

function parseTarget(
  pack: DomainPack,
  entry: Record<string, unknown>,
  where: string,
  knownIds: ReadonlySet<string>,
): Target {
  const targetId = requireString(entry, "targetId", where);
  const statement = requireString(entry, "statement", where);

  const retention = entry["retention"];
  if (!isRetention(retention)) {
    throw new Error(`${where}: 'retention' must be one of ${RETENTIONS.join(", ")}`);
  }

  const rawSlots = entry["requiredSlots"] ?? pack.defaultSlots(retention);
  if (!Array.isArray(rawSlots)) throw new Error(`${where}: 'requiredSlots' must be an array`);

  const requiredSlots: SlotKind[] = rawSlots.map((slot, slotIndex) => {
    if (!isSlotKind(slot)) {
      throw new Error(`${where}: requiredSlots[${slotIndex}] is not a slot kind`);
    }
    return slot;
  });

  const allowedSlots = pack.defaultSlots(retention);
  for (const slot of requiredSlots) {
    if (!allowedSlots.includes(slot)) {
      throw new Error(
        `${where}: requiredSlots [${requiredSlots.join(", ")}] is not a subset of ` +
          `pack.defaultSlots(${retention}) [${allowedSlots.join(", ")}]`,
      );
    }
  }

  const rawCues = entry["hiddenCues"] ?? [];
  if (!Array.isArray(rawCues) || rawCues.some((cue) => typeof cue !== "string")) {
    throw new Error(`${where}: 'hiddenCues' must be an array of strings`);
  }
  const hiddenCues = rawCues as string[];

  const publicParameters = asRecord(entry["publicParameters"] ?? {}, `${where}.publicParameters`);

  const lineage = parseLineage(entry, targetId, knownIds, where);

  const domainId = entry["domainId"] ?? pack.id;
  if (domainId !== pack.id) {
    throw new Error(`${where}: domainId '${String(domainId)}' does not match registered pack '${pack.id}'`);
  }

  const domainVersion = entry["domainVersion"] ?? pack.version;
  if (domainVersion !== pack.version) {
    throw new Error(
      `${where}: domainVersion '${String(domainVersion)}' does not match registered pack version '${pack.version}'`,
    );
  }

  const discipline = entry["discipline"] === undefined ? undefined : requireString(entry, "discipline", where);
  const deps = parseDeps(entry, targetId, knownIds, where);
  const skills = parseSkills(entry, where);
  const relations = parseRelations(entry, targetId, knownIds, where);
  const sourceIds = optionalStringArray(entry, "sourceIds", where);

  return {
    targetId,
    statement,
    domainId: pack.id,
    domainVersion: pack.version,
    retention,
    requiredSlots,
    hiddenCues,
    publicParameters,
    ...(lineage ? { lineage } : {}),
    ...(discipline === undefined ? {} : { discipline }),
    ...(deps === undefined ? {} : { deps }),
    ...(sourceIds === undefined ? {} : { sourceIds }),
    ...(skills === undefined ? {} : { skills }),
    ...(relations === undefined ? {} : { relations }),
  };
}

/** Optional dependencies: every entry names another known target of the set. */
function parseDeps(
  entry: Record<string, unknown>,
  targetId: string,
  knownIds: ReadonlySet<string>,
  where: string,
): string[] | undefined {
  const deps = optionalStringArray(entry, "deps", where);
  if (deps === undefined) return undefined;

  for (const dep of deps) {
    if (dep === targetId) {
      throw new Error(`${where}: deps must not point to the target itself ('${targetId}')`);
    }
    if (!knownIds.has(dep)) {
      throw new Error(`${where}: deps '${dep}' is not a known targetId`);
    }
  }
  return deps;
}

/** Optional transversal skills: valid ids, no duplicate inside the target. */
function parseSkills(entry: Record<string, unknown>, where: string): string[] | undefined {
  const skills = optionalStringArray(entry, "skills", where);
  if (skills === undefined) return undefined;

  const seen = new Set<string>();
  skills.forEach((skill, index) => {
    if (!SKILL_ID.test(skill)) {
      throw new Error(`${where}: skills[${index}] '${skill}' is not a valid skill id`);
    }
    if (seen.has(skill)) {
      throw new Error(`${where}: duplicate skill '${skill}'`);
    }
    seen.add(skill);
  });
  return skills;
}

/**
 * Optional typed relations. `prerequisite` is never spelled here: `deps` is
 * its single source. A relation names another known target, never itself.
 */
function parseRelations(
  entry: Record<string, unknown>,
  targetId: string,
  knownIds: ReadonlySet<string>,
  where: string,
): TargetRelation[] | undefined {
  const rawRelations = entry["relations"];
  if (rawRelations === undefined) return undefined;
  if (!Array.isArray(rawRelations)) throw new Error(`${where}: 'relations' must be an array`);

  const seen = new Set<string>();
  return rawRelations.map((value, index) => {
    const relation = asRecord(value, `${where}.relations[${index}]`);
    const kind = relation["kind"];
    if (kind === "prerequisite") {
      throw new Error(`${where}: relations[${index}].kind 'prerequisite' is not allowed; use deps`);
    }
    if (typeof kind !== "string" || !(RELATION_KINDS as readonly string[]).includes(kind)) {
      throw new Error(`${where}: relations[${index}].kind must be one of ${RELATION_KINDS.join(", ")}`);
    }
    const target = requireString(relation, "target", `${where}.relations[${index}]`);
    if (target === targetId) {
      throw new Error(`${where}: relations[${index}] must not point to the target itself ('${targetId}')`);
    }
    if (!knownIds.has(target)) {
      throw new Error(`${where}: relations[${index}].target '${target}' is not a known targetId`);
    }
    const key = `${kind}:${target}`;
    if (seen.has(key)) {
      throw new Error(`${where}: duplicate relation '${kind}' to '${target}'`);
    }
    seen.add(key);
    return { kind: kind as RelationKind, target };
  });
}

function parseCourse(entry: Record<string, unknown>, where: string): Course {
  const courseId = requireString(entry, "courseId", where);
  const title = requireString(entry, "title", where);
  const discipline = requireString(entry, "discipline", where);
  const targets = optionalStringArray(entry, "targets", where);
  if (targets === undefined) throw new Error(`${where}: 'targets' must be an array of strings`);
  return { courseId, title, discipline, targets };
}

/**
 * A course is an ordered list of known targets of one discipline. The course's
 * own discipline must match every target that declares one, so mixing
 * Cristalografia and Aritmética in one course is refused.
 */
function validateCourses(courses: readonly Course[], targets: readonly Target[]): void {
  const byId = new Map(targets.map((target) => [target.targetId, target]));

  for (const course of courses) {
    for (const targetId of course.targets) {
      const target = byId.get(targetId);
      if (!target) {
        throw new Error(`catalog set: course '${course.courseId}' names unknown target '${targetId}'`);
      }
      if (target.discipline !== undefined && target.discipline !== course.discipline) {
        throw new Error(
          `catalog set: course '${course.courseId}' mixes disciplines: ` +
            `target '${targetId}' is '${target.discipline}', the course is '${course.discipline}'`,
        );
      }
    }
  }
}

/** DFS over `deps`; a target that reaches itself is a cycle. */
function validateDependencyCycles(targets: readonly Target[]): void {
  const deps = new Map(targets.map((target) => [target.targetId, target.deps ?? []]));
  const status = new Map<string, "visiting" | "done">();
  const stack: string[] = [];

  const visit = (targetId: string): void => {
    const current = status.get(targetId);
    if (current === "done") return;
    if (current === "visiting") {
      const start = stack.indexOf(targetId);
      const path = [...stack.slice(start), targetId].join(" -> ");
      throw new Error(`catalog set: dependency cycle: ${path}`);
    }

    status.set(targetId, "visiting");
    stack.push(targetId);
    for (const dep of deps.get(targetId) ?? []) visit(dep);
    stack.pop();
    status.set(targetId, "done");
  };

  for (const targetId of deps.keys()) visit(targetId);
}

/**
 * Optional catalog lineage: a derived practice points at the original target
 * of the same catalog. Unknown parents and self-references are refused.
 */
function parseLineage(
  entry: Record<string, unknown>,
  targetId: string,
  knownIds: ReadonlySet<string>,
  where: string,
): { readonly from: string } | undefined {
  const rawLineage = entry["lineage"];
  if (rawLineage === undefined) return undefined;

  const lineage = asRecord(rawLineage, `${where}.lineage`);
  const from = requireString(lineage, "from", `${where}.lineage`);
  if (from === targetId) {
    throw new Error(`${where}: lineage.from must not point to the target itself ('${targetId}')`);
  }
  if (!knownIds.has(from)) {
    throw new Error(`${where}: lineage.from '${from}' is not another targetId of this catalog`);
  }
  return { from };
}
