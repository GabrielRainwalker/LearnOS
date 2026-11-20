/**
 * Adaptive lane registry (V2.2 §1).
 *
 * A command that adapts the exercise to the learner (`/plan`, `/review`) adds
 * its file here and one line below. No other lane and no root file changes.
 */
import type { LearningOsRuntime } from "../../runtime.ts";

export const ADAPTIVE_COMMANDS: readonly string[] = [];

export function registerAdaptiveCommands(_rt: LearningOsRuntime): void {
  // Empty until the first adaptive command lands.
}
