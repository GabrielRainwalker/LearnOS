/**
 * Sources lane registry (V2.1 §3).
 *
 * A command that reads sources or figures (`/figure`, `/library`) adds its file
 * here and one line below. No other lane and no root file changes.
 */
import type { LearningOsRuntime } from "../../runtime.ts";
import {
  APPROVE_SYNTHESIS_COMMAND,
  REJECT_SYNTHESIS_COMMAND,
  register as registerApproveSynthesisCommand,
} from "./approve-synthesis.ts";
import { BANK_COMMAND, register as registerBankCommand } from "./bank.ts";
import { CONCURSO_COMMAND, register as registerConcursoCommand } from "./concurso.ts";
import { COVERAGE_COMMAND, register as registerCoverageCommand } from "./coverage.ts";
import { DEEPEN_COMMAND, register as registerDeepenCommand } from "./deepen.ts";
import { FIGURE_COMMAND, register as registerFigureCommand } from "./figure.ts";
import { LIBRARY_COMMAND, register as registerLibraryCommand } from "./library.ts";
import { LISTENING_COMMAND, register as registerListeningCommand } from "./listening.ts";
import { register as registerSourcesCommand, SOURCES_COMMAND } from "./sources.ts";
import { register as registerSynthesisCommand, SYNTHESIS_COMMAND } from "./synthesis.ts";
import { register as registerSynthesizeCommand, SYNTHESIZE_COMMAND } from "./synthesize.ts";
import { register as registerVideoCommand, VIDEO_COMMAND } from "./video.ts";

export const SOURCES_COMMANDS: readonly string[] = [
  FIGURE_COMMAND,
  LIBRARY_COMMAND,
  SYNTHESIZE_COMMAND,
  APPROVE_SYNTHESIS_COMMAND,
  REJECT_SYNTHESIS_COMMAND,
  COVERAGE_COMMAND,
  DEEPEN_COMMAND,
  SYNTHESIS_COMMAND,
  VIDEO_COMMAND,
  BANK_COMMAND,
  CONCURSO_COMMAND,
  SOURCES_COMMAND,
  LISTENING_COMMAND,
];

export function registerSourcesCommands(rt: LearningOsRuntime): void {
  registerFigureCommand(rt);
  registerLibraryCommand(rt);
  registerSynthesizeCommand(rt);
  registerApproveSynthesisCommand(rt);
  registerCoverageCommand(rt);
  registerDeepenCommand(rt);
  registerSynthesisCommand(rt);
  registerVideoCommand(rt);
  registerBankCommand(rt);
  registerConcursoCommand(rt);
  registerSourcesCommand(rt);
  registerListeningCommand(rt);
}
