/**
 * Exercise catalogs: versioned JSON data, one file per domain pack.
 *
 * A target and its item parameters are authored as data, never inferred from
 * CLI text. The loader refuses a catalog that names another pack version or a
 * target that widens the slots its pack allows (docs/specs/S-05.md).
 */
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

import type { Retention, SlotKind, Target } from "../core/types.ts";

/**
 * The part of a domain pack a catalog needs. Declared structurally so
 * `src/state` keeps its dependency on `src/core` only (AGENTS.md); the caller
 * resolves the pack (for example via `getPack`) and hands it in.
 */
export interface CatalogPack {
  readonly id: string;
  readonly version: string;
  defaultSlots(retention: Retention): readonly SlotKind[];
}

const RETENTIONS: readonly Retention[] = ["descartar", "consultar", "fluente"];

const SLOT_KINDS: readonly SlotKind[] = [
  "closed_production",
  "distinction",
  "new_item_execution",
  "unlabelled_selection",
  "later_retrieval",
];

export class CatalogError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "CatalogError";
  }
}

/**
 * Load the catalog of a registered pack from `src/packs/<pack>/catalog.json`.
 *
 * The pack id is dotted (`crystallography.cubic-bragg`); its catalog lives in
 * the directory named by the first segment, which is also what a second pack
 * (`arithmetic.integer-addition`) will use. The pack itself is passed by the
 * caller: this module never reaches into `src/packs`.
 */
export function loadCatalog(packId: string, pack: CatalogPack): { targets: Target[] } {
  if (packId !== pack.id) {
    throw new CatalogError(`catalog: requested pack '${packId}' but got '${pack.id}'`);
  }
  const directory = pack.id.split(".")[0];
  if (!directory) throw new CatalogError(`catalog: pack '${pack.id}' has no catalog directory`);

  const path = fileURLToPath(new URL(`../packs/${directory}/catalog.json`, import.meta.url));
  let raw: unknown;
  try {
    raw = JSON.parse(readFileSync(path, "utf8")) as unknown;
  } catch (error) {
    throw new CatalogError(`catalog: cannot read '${path}': ${(error as Error).message}`);
  }

  return { targets: validateCatalog(pack, raw) };
}

/** Validate a parsed catalog file against the registered pack that owns it. */
export function validateCatalog(pack: CatalogPack, raw: unknown): Target[] {
  const file = asRecord(raw, "catalog");
  const packId = file["packId"];
  const packVersion = file["packVersion"];
  if (packId !== pack.id) {
    throw new CatalogError(`catalog: packId '${String(packId)}' does not match registered pack '${pack.id}'`);
  }
  if (packVersion !== pack.version) {
    throw new CatalogError(
      `catalog: packVersion '${String(packVersion)}' does not match registered version '${pack.version}'`,
    );
  }

  const entries = file["targets"];
  if (!Array.isArray(entries)) throw new CatalogError("catalog: targets must be an array");

  const seen = new Set<string>();
  return entries.map((entry, index) => readTarget(pack, entry, index, seen));
}

function readTarget(pack: CatalogPack, raw: unknown, index: number, seen: Set<string>): Target {
  const where = `catalog target #${index + 1}`;
  const record = asRecord(raw, where);
  const targetId = requiredString(record, "targetId", where);
  if (seen.has(targetId)) throw new CatalogError(`${where}: duplicate targetId '${targetId}'`);
  seen.add(targetId);

  const idWhere = `catalog target '${targetId}'`;
  const statement = requiredString(record, "statement", idWhere);
  const domainId = requiredString(record, "domainId", idWhere);
  const domainVersion = requiredString(record, "domainVersion", idWhere);
  if (domainId !== pack.id) {
    throw new CatalogError(`${idWhere}: domainId '${domainId}' does not match registered pack '${pack.id}'`);
  }
  if (domainVersion !== pack.version) {
    throw new CatalogError(
      `${idWhere}: domainVersion '${domainVersion}' does not match registered version '${pack.version}'`,
    );
  }

  const retention = readRetention(record["retention"], idWhere);
  const requiredSlots = readSlots(record["requiredSlots"], idWhere);
  const allowedSlots = pack.defaultSlots(retention);
  const widened = requiredSlots.filter((slot) => !allowedSlots.includes(slot));
  if (widened.length > 0) {
    throw new CatalogError(
      `${idWhere}: requiredSlots [${widened.join(", ")}] are not a subset of pack.defaultSlots('${retention}') [${allowedSlots.join(", ")}]`,
    );
  }

  return {
    targetId,
    statement,
    domainId,
    domainVersion,
    retention,
    requiredSlots,
    hiddenCues: readStringArray(record["hiddenCues"], `${idWhere}: hiddenCues`),
    publicParameters: asRecord(record["publicParameters"], `${idWhere}: publicParameters`),
  };
}

function asRecord(value: unknown, where: string): Record<string, unknown> {
  if (typeof value !== "object" || value === null || Array.isArray(value)) {
    throw new CatalogError(`${where}: expected an object`);
  }
  return value as Record<string, unknown>;
}

function requiredString(record: Record<string, unknown>, key: string, where: string): string {
  const value = record[key];
  if (typeof value !== "string" || value.trim() === "") {
    throw new CatalogError(`${where}: ${key} must be a non-empty string`);
  }
  return value;
}

function readRetention(value: unknown, where: string): Retention {
  if (typeof value !== "string" || !RETENTIONS.includes(value as Retention)) {
    throw new CatalogError(`${where}: retention must be one of ${RETENTIONS.join(", ")}`);
  }
  return value as Retention;
}

function readSlots(value: unknown, where: string): SlotKind[] {
  if (!Array.isArray(value)) throw new CatalogError(`${where}: requiredSlots must be an array`);
  const slots = value.map((slot): SlotKind => {
    if (typeof slot !== "string" || !SLOT_KINDS.includes(slot as SlotKind)) {
      throw new CatalogError(`${where}: unknown slot '${String(slot)}'`);
    }
    return slot as SlotKind;
  });
  if (new Set(slots).size !== slots.length) throw new CatalogError(`${where}: requiredSlots has duplicates`);
  return slots;
}

function readStringArray(value: unknown, where: string): string[] {
  if (!Array.isArray(value) || value.some((item) => typeof item !== "string")) {
    throw new CatalogError(`${where} must be an array of strings`);
  }
  return value as string[];
}
