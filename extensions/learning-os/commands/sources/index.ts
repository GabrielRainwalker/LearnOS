/**
 * Sources lane registry (V2.1 §3).
 *
 * A command that reads sources or figures (`/figure`, `/library`) adds its file
 * here and one line below. No other lane and no root file changes.
 */
import type { LearningOsRuntime } from "../../runtime.ts";

export const SOURCES_COMMANDS: readonly string[] = [];

export function registerSourcesCommands(_rt: LearningOsRuntime): void {}
