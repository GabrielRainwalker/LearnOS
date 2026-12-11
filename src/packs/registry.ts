import { arithmeticPack } from "./arithmetic/index.ts";
import { crystallographyPack } from "./crystallography/index.ts";
import { derivationPack } from "./derivation/index.ts";
import { examSimulationPack } from "./exam-simulation.ts";
import { languageEnPack } from "./language-en/index.ts";
import { languageEsPack } from "./language-es/index.ts";
import { languagePtPack } from "./language-pt/index.ts";
import type { DomainPack } from "./pack.ts";
import { readingPack } from "./reading/index.ts";

const packs = new Map<string, DomainPack>();

/**
 * Packs with no `catalog.json`: `registeredPacks` is the catalog enumeration
 * (src/packs/catalog.ts), so a runtime-only pack such as `exam.simulation`
 * stays reachable through `getPack` without demanding catalog data.
 */
const withoutCatalog = new Set<string>();

export interface RegisterPackOptions {
  /** False for a pack that has no catalog and must not be enumerated as one. */
  catalog?: boolean;
}

export function registerPack(pack: DomainPack, options: RegisterPackOptions = {}): void {
  const key = `${pack.id}@${pack.version}`;
  packs.set(key, pack);
  if (options.catalog === false) withoutCatalog.add(key);
}

export function getPack(id: string, version?: string): DomainPack {
  if (version) {
    const exact = packs.get(`${id}@${version}`);
    if (exact) return exact;
  }
  const latest = [...packs.values()].filter((p) => p.id === id).sort((a, b) => b.version.localeCompare(a.version))[0];
  if (!latest) throw new Error(`unknown domain pack: ${id}${version ? "@" + version : ""}`);
  return latest;
}

export function registeredPacks(): readonly DomainPack[] {
  return [...packs.entries()].filter(([key]) => !withoutCatalog.has(key)).map(([, pack]) => pack);
}

registerPack(crystallographyPack);
registerPack(arithmeticPack);
registerPack(derivationPack);
registerPack(languageEnPack);
registerPack(languageEsPack);
// S-159 — `language.pt` has no static catalog: each approved text (and the
// week's writing) becomes a target in the profile's own overlay, so the pack is
// reachable through `getPack` without contributing repository entries.
registerPack(languagePtPack, { catalog: false });
registerPack(readingPack);
registerPack(examSimulationPack, { catalog: false });
