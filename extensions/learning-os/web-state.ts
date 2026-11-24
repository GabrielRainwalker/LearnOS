/**
 * S-113 — the harness state the web server reads before serving source material.
 *
 * `refreshUi` runs after every state change; it publishes `{ phase,
 * sourceVisibility, sessionId, targetId, updatedAt }` to
 * `<profile>/.web-state.json`. The write is atomic (temp file plus rename) so the
 * server never reads a half-written file. A missing, malformed or stale file is
 * `hidden` on the server side: the gate fails closed.
 */
import { randomBytes } from "node:crypto";
import { mkdirSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";

import type { LearningOsRuntime } from "./runtime.ts";

export const WEB_STATE_FILE = ".web-state.json";

export interface WebState {
  phase: string | null;
  sourceVisibility: "visible" | "hidden";
  sessionId: string | null;
  targetId: string | null;
  updatedAt: string;
}

/** The state the harness has right now. Without a session nothing is visible. */
export function webStateFor(rt: LearningOsRuntime, now: Date = new Date()): WebState {
  const snapshot = rt.session?.harness.snapshot();
  if (snapshot === undefined) {
    return {
      phase: null,
      sourceVisibility: "hidden",
      sessionId: null,
      targetId: null,
      updatedAt: now.toISOString(),
    };
  }
  return {
    phase: snapshot.phase,
    sourceVisibility: snapshot.sourceVisibility,
    sessionId: snapshot.sessionId,
    targetId: snapshot.target.targetId,
    updatedAt: now.toISOString(),
  };
}

/**
 * Publishes the current harness state to the profile. It is called even without
 * a UI, because the web server runs in another process and has no other way to
 * see the harness.
 */
export function writeWebState(rt: LearningOsRuntime, now: Date = new Date()): void {
  // Hook-only fixtures in the runtime tests omit the data paths; the web state
  // is optional, so publishing is a no-op there instead of an exception.
  const directory = (rt as { paths?: { dir?: unknown } }).paths?.dir;
  if (typeof directory !== "string" || directory.length === 0) return;
  const target = join(directory, WEB_STATE_FILE);
  const temporary = join(directory, `${WEB_STATE_FILE}.${process.pid}.${randomBytes(8).toString("hex")}.tmp`);
  try {
    mkdirSync(directory, { recursive: true });
    writeFileSync(temporary, `${JSON.stringify(webStateFor(rt, now))}\n`, { encoding: "utf8", mode: 0o600 });
    renameSync(temporary, target);
  } catch {
    // The web is optional: a failed publish leaves the old file (or none), and
    // the server treats both as hidden.
    rmSync(temporary, { force: true });
  }
}
