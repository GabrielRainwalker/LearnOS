/**
 * S-36 — throwaway directories for the deterministic UAT run.
 *
 * The child test processes write SQLite, Pi auth and evidence; they must never
 * touch the learner's real data. Both directories live under `os.tmpdir()` and
 * are removed by `run-auto.ts` after the evidence is copied out.
 */
import { mkdirSync, mkdtempSync, realpathSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { isAbsolute, join, relative, resolve } from "node:path";

import { resolveDataDir } from "../../src/state/data-dir.ts";

export interface IsolatedDirs {
  dataDir: string;
  agentDir: string;
  root: string;
}

function isInside(base: string, candidate: string): boolean {
  const rel = relative(base, candidate);
  return rel === "" || (!rel.startsWith("..") && !isAbsolute(rel));
}

function canonical(path: string): string {
  try {
    return realpathSync(path);
  } catch {
    return resolve(path);
  }
}

/** Paths the runner must never reuse, whatever the parent environment says. */
function forbiddenPaths(env: NodeJS.ProcessEnv): Set<string> {
  return new Set([
    canonical(resolveDataDir({}, process.platform)),
    canonical(resolveDataDir(env, process.platform)),
    canonical(join(homedir(), ".pi", "agent")),
  ]);
}

/**
 * Fresh temp dirs for LEARNING_OS_DATA_DIR and PI_CODING_AGENT_DIR under os.tmpdir().
 * Throws if either resolves to the learner's real data dir (src/state/data-dir.ts default),
 * to an existing LEARNING_OS_DATA_DIR from the parent env, to ~/.pi/agent, or outside os.tmpdir().
 */
export function makeIsolatedDirs(env: NodeJS.ProcessEnv): IsolatedDirs {
  const tempRoot = canonical(tmpdir());
  const forbidden = forbiddenPaths(env);

  for (const name of ["LEARNING_OS_DATA_DIR", "PI_CODING_AGENT_DIR"] as const) {
    const configured = env[name]?.trim();
    if (!configured) continue;
    const path = canonical(resolve(configured));
    if (!isInside(tempRoot, path)) {
      throw new Error(`${name} from the parent env is outside ${tempRoot}: ${path}`);
    }
    if (forbidden.has(path)) {
      throw new Error(`${name} from the parent env points at learner data: ${path}`);
    }
  }

  const root = canonical(mkdtempSync(join(tempRoot, "learning-os-uat-")));
  const dataDir = join(root, "data");
  const agentDir = join(root, "agent");
  mkdirSync(dataDir, { recursive: true });
  mkdirSync(agentDir, { recursive: true });

  for (const path of [dataDir, agentDir]) {
    if (!isInside(tempRoot, path)) throw new Error(`isolated path is outside ${tempRoot}: ${path}`);
    if (forbidden.has(path)) throw new Error(`isolated path points at learner data: ${path}`);
  }

  return { dataDir, agentDir, root };
}
