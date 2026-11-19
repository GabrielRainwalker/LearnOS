/**
 * Sources lane registry (V2.1 §3).
 *
 * A command that reads sources or figures (`/figure`, `/library`) adds its file
 * here and one line below. No other lane and no root file changes.
 */
import type { LearningOsRuntime } from "../../runtime.ts";
import { LIBRARY_COMMAND, register as registerLibraryCommand } from "./library.ts";

export const SOURCES_COMMANDS: readonly string[] = [LIBRARY_COMMAND];

export function registerSourcesCommands(rt: LearningOsRuntime): void {
  registerLibraryCommand(rt);
}
