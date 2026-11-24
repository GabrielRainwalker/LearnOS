/**
 * Data lane registry (V2.1 §3).
 *
 * A command that touches learner data (profiles, notes, backup) adds its file
 * here and one line below. No other lane and no root file changes.
 */
import type { LearningOsRuntime } from "../../runtime.ts";
import { register as registerBackupCommand } from "./backup.ts";
import { register as registerNoteCommand } from "./note.ts";
import { register as registerProfileCommand } from "./profile.ts";
import { register as registerRoutineCommand } from "./routine.ts";
import { register as registerScanCommand } from "./scan.ts";

export const DATA_COMMANDS: readonly string[] = ["backup", "profile", "note", "scan", "routine"];

export function registerDataCommands(rt: LearningOsRuntime): void {
  registerBackupCommand(rt);
  registerProfileCommand(rt);
  registerNoteCommand(rt);
  registerScanCommand(rt);
  registerRoutineCommand(rt);
}
