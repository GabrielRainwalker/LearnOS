/**
 * Data lane registry (V2.1 §3).
 *
 * A command that touches learner data (profiles, notes, backup) adds its file
 * here and one line below. No other lane and no root file changes.
 */
import type { LearningOsRuntime } from "../../runtime.ts";

export const DATA_COMMANDS: readonly string[] = [];

export function registerDataCommands(_rt: LearningOsRuntime): void {}
