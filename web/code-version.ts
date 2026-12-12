/**
 * S-217 — the code version the running server loaded.
 *
 * The version is the commit `.git/HEAD` names. It is read from the files
 * themselves (`.git/HEAD`, the ref file, `packed-refs`): a version probe never
 * spawns `git`, so it stays cheap enough for a 60 s check. A checkout without a
 * readable `.git` falls back to a hash of the mtimes of `web/`, `extensions/`
 * and `src/`.
 */
import { createHash } from "node:crypto";
import { type Dirent, readdirSync, readFileSync, statSync } from "node:fs";
import { isAbsolute, join, relative } from "node:path";

/** Where the version came from. */
export type CodeVersionSource = "git" | "mtimes";

export interface CodeVersion {
  /** `git:<sha>` or `mtimes:<sha256>`. */
  version: string;
  source: CodeVersionSource;
}

/** The trees the mtime fallback watches; the version is about code, not data. */
const MTIME_ROOTS = ["web", "extensions", "src"] as const;

const SHA = /^[0-9a-f]{40}(?:[0-9a-f]{24})?$/i;

function readText(path: string): string | null {
  try {
    return readFileSync(path, "utf8");
  } catch {
    return null;
  }
}

/**
 * `.git` is a directory in a normal checkout and a `gitdir:` file in a linked
 * worktree. Returns the directory holding `HEAD`, or null when there is none.
 */
function gitDir(root: string): string | null {
  const path = join(root, ".git");
  try {
    const stat = statSync(path);
    if (stat.isDirectory()) return path;
    if (!stat.isFile()) return null;
    const content = readText(path);
    const match = content === null ? null : /^gitdir:\s*(.+)$/m.exec(content.trim());
    const target = match?.[1]?.trim();
    if (target === undefined) return null;
    return isAbsolute(target) ? target : join(root, target);
  } catch {
    return null;
  }
}

/** A linked worktree keeps its refs and `packed-refs` in the common dir. */
function commonGitDir(dir: string): string {
  const content = readText(join(dir, "commondir"));
  const target = content?.trim();
  if (target === undefined || target.length === 0) return dir;
  return isAbsolute(target) ? target : join(dir, target);
}

function packedRef(dir: string, ref: string): string | null {
  const content = readText(join(dir, "packed-refs"));
  if (content === null) return null;
  for (const line of content.split(/\r?\n/)) {
    if (line.length === 0 || line.startsWith("#") || line.startsWith("^")) continue;
    const [sha, name] = line.trim().split(/\s+/);
    if (sha !== undefined && name === ref && SHA.test(sha)) return sha.toLowerCase();
  }
  return null;
}

/**
 * The commit `.git/HEAD` points at, or null when the checkout is unreadable.
 * A detached HEAD holds the commit itself; otherwise the ref file wins and
 * `packed-refs` answers only when the ref file is absent.
 */
export function readHeadCommit(root: string): string | null {
  const dir = gitDir(root);
  if (dir === null) return null;
  const head = readText(join(dir, "HEAD"));
  if (head === null) return null;
  const trimmed = head.trim();
  if (SHA.test(trimmed)) return trimmed.toLowerCase();
  const ref = /^ref:\s*(\S+)$/.exec(trimmed)?.[1];
  if (ref === undefined) return null;

  const direct = readText(join(dir, ...ref.split("/")))?.trim();
  if (direct !== undefined && SHA.test(direct)) return direct.toLowerCase();
  return packedRef(dir, ref) ?? packedRef(commonGitDir(dir), ref);
}

function walkFiles(root: string): string[] {
  const files: string[] = [];
  const visit = (path: string): void => {
    let entries: Dirent[];
    try {
      entries = readdirSync(path, { withFileTypes: true });
    } catch {
      return;
    }
    for (const entry of entries) {
      const child = join(path, entry.name);
      if (entry.isDirectory()) visit(child);
      else if (entry.isFile()) files.push(child);
    }
  };
  visit(root);
  return files.sort();
}

/**
 * A stable hash of the mtimes (and sizes) under `web/`, `extensions/` and
 * `src/`. Missing trees contribute nothing; a partly copied repository still
 * gets a version instead of an error.
 */
export function hashMtimes(root: string): string {
  const hash = createHash("sha256");
  for (const name of MTIME_ROOTS) {
    for (const file of walkFiles(join(root, name))) {
      try {
        const stat = statSync(file);
        hash.update(relative(root, file));
        hash.update("\0");
        hash.update(String(stat.mtimeMs));
        hash.update("\0");
        hash.update(String(stat.size));
        hash.update("\n");
      } catch {
        // A file that vanished between readdir and stat is simply absent.
      }
    }
  }
  return `mtimes:${hash.digest("hex")}`;
}

/** The version to compare at start and again on every check. */
export function readCodeVersion(root: string): CodeVersion {
  const commit = readHeadCommit(root);
  if (commit !== null) return { version: `git:${commit}`, source: "git" };
  return { version: hashMtimes(root), source: "mtimes" };
}
