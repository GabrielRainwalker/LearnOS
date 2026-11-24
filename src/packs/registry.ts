import { arithmeticPack } from "./arithmetic/index.ts";
import { crystallographyPack } from "./crystallography/index.ts";
import { derivationPack } from "./derivation/index.ts";
import { languageEnPack } from "./language-en/index.ts";
import type { DomainPack } from "./pack.ts";

const packs = new Map<string, DomainPack>();

export function registerPack(pack: DomainPack): void {
  packs.set(`${pack.id}@${pack.version}`, pack);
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
  return [...packs.values()];
}

registerPack(crystallographyPack);
registerPack(arithmeticPack);
registerPack(derivationPack);
registerPack(languageEnPack);
