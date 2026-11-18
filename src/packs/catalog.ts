/**
 * Versioned exercise catalog (S-05).
 *
 * Targets and their items are data files next to the pack that owns them:
 * `src/packs/<pack>/catalog.json`. The loader validates the file against the
 * registered pack id/version and refuses a target that asks for slots the pack
 * does not grant for its retention. `src/packs` may import `src/core` only.
 */
import { readFileSync } from "node:fs";
import type { Retention, SlotKind, Target } from "../core/types.ts";
import type { DomainPack } from "./pack.ts";
import { getPack } from "./registry.ts";

const RETENTIONS: readonly Retention[] = ["descartar", "consultar", "fluente"];

const SLOT_KINDS: readonly SlotKind[] = [
  "closed_production",
  "distinction",
  "new_item_execution",
  "unlabelled_selection",
  "later_retrieval",
];

/**
 * The catalog directory is the pack's family name: `crystallography.cubic-bragg`
 * lives in `src/packs/crystallography/catalog.json`. A pack id without a dot is
 * also accepted as a directory name.
 */
function catalogDirectory(packId: string): string {
  const separator = packId.indexOf(".");
  return separator === -1 ? packId : packId.slice(0, separator);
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

function isRetention(value: unknown): value is Retention {
  return typeof value === "string" && (RETENTIONS as readonly string[]).includes(value);
}

function isSlotKind(value: unknown): value is SlotKind {
  return typeof value === "string" && (SLOT_KINDS as readonly string[]).includes(value);
}

/** Load `src/packs/<pack>/catalog.json` and bind it to the registered pack. */
export function loadCatalog(packId: string): { targets: Target[] } {
  const pack = getPack(packId);
  const url = new URL(`./${catalogDirectory(pack.id)}/catalog.json`, import.meta.url);
  const raw: unknown = JSON.parse(readFileSync(url, "utf8"));
  return parseCatalog(pack.id, raw);
}

/**
 * Validate an already-parsed catalog file against `packId`. Exported so tests
 * (and future importers) can reject malformed catalogs without writing a file.
 */
export function parseCatalog(packId: string, raw: unknown): { targets: Target[] } {
  const pack = getPack(packId);
  const catalog = asRecord(raw, "catalog");

  const declaredPackId = requireString(catalog, "packId", "catalog");
  if (declaredPackId !== pack.id) {
    throw new Error(`catalog: packId '${declaredPackId}' does not match registered pack '${pack.id}'`);
  }

  const declaredVersion = requireString(catalog, "version", "catalog");
  if (declaredVersion !== pack.version) {
    throw new Error(
      `catalog: version '${declaredVersion}' does not match registered pack '${pack.id}@${pack.version}'`,
    );
  }

  const rawTargets = catalog["targets"];
  if (!Array.isArray(rawTargets)) throw new Error("catalog: 'targets' must be an array");

  // Lineage needs every targetId up front, so ids are collected before parsing.
  const entries = rawTargets.map((entry, index) => asRecord(entry, `catalog.targets[${index}]`));
  const knownIds = new Set(
    entries.map((entry, index) => requireString(entry, "targetId", `catalog.targets[${index}]`)),
  );

  const seen = new Set<string>();
  const targets = entries.map((entry, index) => {
    const target = parseTarget(pack, entry, index, knownIds);
    if (seen.has(target.targetId)) {
      throw new Error(`catalog: duplicate targetId '${target.targetId}'`);
    }
    seen.add(target.targetId);
    return target;
  });

  return { targets };
}

function parseTarget(
  pack: DomainPack,
  entry: Record<string, unknown>,
  index: number,
  knownIds: ReadonlySet<string>,
): Target {
  const where = `catalog.targets[${index}]`;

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
  };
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
