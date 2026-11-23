/**
 * Sources lane registry (V2.1 §3).
 *
 * A command that reads sources or figures (`/figure`, `/library`) adds its file
 * here and one line below. No other lane and no root file changes.
 */
import type { LearningOsRuntime } from "../../runtime.ts";
import { FIGURE_COMMAND, register as registerFigureCommand } from "./figure.ts";
import { LIBRARY_COMMAND, register as registerLibraryCommand } from "./library.ts";
import { register as registerSynthesizeCommand, SYNTHESIZE_COMMAND } from "./synthesize.ts";

export const SOURCES_COMMANDS: readonly string[] = [FIGURE_COMMAND, LIBRARY_COMMAND, SYNTHESIZE_COMMAND];

export function registerSourcesCommands(rt: LearningOsRuntime): void {
  registerFigureCommand(rt);
  registerLibraryCommand(rt);
  registerSynthesizeCommand(rt);
}
