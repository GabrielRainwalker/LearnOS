/**
 * Adaptive lane registry (V2.2 §1).
 *
 * A command that adapts the exercise to the learner (`/map`, `/progress`)
 * adds its file here and one line below. No other lane and no root file
 * changes.
 */
import type { LearningOsRuntime } from "../../runtime.ts";
import { MAP_COMMAND, register as registerMapCommand } from "./map.ts";
import { PROGRESS_COMMAND, register as registerProgressCommand } from "./progress.ts";

export const ADAPTIVE_COMMANDS: readonly string[] = [MAP_COMMAND, PROGRESS_COMMAND];

export function registerAdaptiveCommands(rt: LearningOsRuntime): void {
  registerMapCommand(rt);
  registerProgressCommand(rt);
}
