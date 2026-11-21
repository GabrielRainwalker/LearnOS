/**
 * S-76 — the dependency rule of AGENTS.md, enforced.
 *
 * `src/core` imports nothing outside itself, not even a type: that is what
 * keeps the core testable without a runtime and reusable by a future web UI.
 * `src/state`, `src/packs` and `src/ingestion` never reach for the Pi bridge,
 * and `src/packs` and `src/ingestion` never reach for each other.
 */
import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { dirname, isAbsolute, join, relative, resolve, sep } from "node:path";
import { describe, it } from "node:test";
import { fileURLToPath } from "node:url";

const SRC = fileURLToPath(new URL("../../src/", import.meta.url));

/** Every `.ts` file under a directory, recursively. */
function tsFiles(dir: string): string[] {
  return readdirSync(dir, { recursive: true, encoding: "utf8" })
    .filter((entry) => entry.endsWith(".ts"))
    .map((entry) => join(dir, entry));
}

/**
 * Every `import`/`export … from` specifier and every side-effect `import "…"`
 * in a file. The patterns are anchored to a line start (the statement or the
 * `from` line that closes a wrapped clause) so a `from` inside a string, as in
 * `requireString(lineage, "from", …)`, is not mistaken for a module.
 */
function specifiersOf(file: string): string[] {
  const text = readFileSync(file, "utf8");
  const found = new Set<string>();
  const patterns = [
    // `import … from "x"` / `export … from "x"`, on one line or wrapped.
    /^\s*(?:import|export)\b[^;"'`]*?\bfrom\s*["']([^"']+)["']/gm,
    // Side-effect `import "x"`.
    /^\s*import\s*["']([^"']+)["']/gm,
    // Dynamic `import("x")`.
    /\bimport\s*\(\s*["']([^"']+)["']\s*\)/g,
  ];
  for (const pattern of patterns) {
    for (const match of text.matchAll(pattern)) {
      const specifier = match[1];
      if (specifier !== undefined) found.add(specifier);
    }
  }
  return [...found];
}

/** True when `specifier`, read from `file`, resolves inside `dir`. */
function resolvesInside(file: string, specifier: string, dir: string): boolean {
  if (!specifier.startsWith(".")) return false;
  const target = resolve(dirname(file), specifier);
  const fromRoot = relative(dir, target);
  return fromRoot !== ".." && !fromRoot.startsWith(`..${sep}`) && !isAbsolute(fromRoot);
}

function violations(files: readonly string[], rule: (file: string, specifier: string) => boolean): string[] {
  const offenders: string[] = [];
  for (const file of files) {
    for (const specifier of specifiersOf(file)) {
      if (rule(file, specifier)) offenders.push(`${relative(SRC, file)} -> ${specifier}`);
    }
  }
  return offenders;
}

describe("S-76 — dependency rule", () => {
  it("no file in src/core imports from outside src/core, types included", () => {
    const core = join(SRC, "core");
    const offenders = violations(
      tsFiles(core),
      (file, specifier) => !specifier.startsWith("node:") && !resolvesInside(file, specifier, core),
    );
    assert.deepEqual(offenders, [], "src/core may only import itself and node: built-ins");
  });

  it("src/state, src/packs and src/ingestion never import extensions/ or a Pi package", () => {
    const offenders = violations(
      ["state", "packs", "ingestion"].flatMap((area) => tsFiles(join(SRC, area))),
      (file, specifier) => !specifier.startsWith("node:") && !resolvesInside(file, specifier, SRC),
    );
    assert.deepEqual(offenders, [], "only relative modules inside src/ and node: built-ins are allowed here");
  });

  it("src/packs and src/ingestion import core but not each other, except ingestion → state", () => {
    const allowed: Readonly<Record<string, readonly string[]>> = {
      packs: ["core"],
      ingestion: ["core", "state"],
    };
    const offenders = violations(
      Object.keys(allowed).flatMap((area) => tsFiles(join(SRC, area))),
      (file, specifier) => {
        if (specifier.startsWith("node:")) return false;
        if (!specifier.startsWith(".")) return true;
        const area = relative(SRC, file).split(sep)[0] ?? "";
        const target = relative(SRC, resolve(dirname(file), specifier));
        if (target === ".." || target.startsWith(`..${sep}`)) return true;
        const top = target.split(sep)[0] ?? "";
        return top !== area && !(allowed[area] ?? []).includes(top);
      },
    );
    assert.deepEqual(offenders, [], "packs import core only; ingestion imports core and state only");
  });
});
