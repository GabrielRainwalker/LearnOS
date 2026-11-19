/**
 * Data lane registry (V2.1 §3).
 *
 * A command that touches learner data (profiles, notes, backup) adds its file
 * here and one line below. No other lane and no root file changes.
 */
import type { LearningOsRuntime } from "../../runtime.ts";
import { register as registerBackupCommand } from "./backup.ts";

export const DATA_COMMANDS: readonly string[] = ["backup"];

export function registerDataCommands(rt: LearningOsRuntime): void {
  registerBackupCommand(rt);
}
