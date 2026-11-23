/**
 * Adaptive lane registry (V2.2 §1).
 *
 * A command that adapts the exercise to the learner (`/map`, `/progress`)
 * adds its file here and one line below. No other lane and no root file
 * changes.
 */
import type { LearningOsRuntime } from "../../runtime.ts";
import { BUDGET_COMMAND, register as registerBudgetCommand } from "./budget.ts";
import { EXAM_COMMAND, register as registerExamCommand } from "./exam.ts";
import { EXPLORE_COMMAND, register as registerExploreCommand } from "./explore.ts";
import { INVESTIGATE_COMMAND, register as registerInvestigateCommand } from "./investigate.ts";
import { MAP_COMMAND, register as registerMapCommand } from "./map.ts";
import { PORTFOLIO_COMMAND, register as registerPortfolioCommand } from "./portfolio.ts";
import { PROGRESS_COMMAND, register as registerProgressCommand } from "./progress.ts";
import { REMEDIATE_COMMAND, register as registerRemediateCommand } from "./remediate.ts";
import { ROUTE_COMMAND, register as registerRouteCommand } from "./route.ts";
import { RUBRIC_COMMAND, register as registerRubricCommand } from "./rubric.ts";
import { register as registerUsageCommand, USAGE_COMMAND } from "./usage-command.ts";

export const ADAPTIVE_COMMANDS: readonly string[] = [
  MAP_COMMAND,
  PROGRESS_COMMAND,
  REMEDIATE_COMMAND,
  USAGE_COMMAND,
  BUDGET_COMMAND,
  EXPLORE_COMMAND,
  ROUTE_COMMAND,
  RUBRIC_COMMAND,
  INVESTIGATE_COMMAND,
  PORTFOLIO_COMMAND,
  EXAM_COMMAND,
];

export function registerAdaptiveCommands(rt: LearningOsRuntime): void {
  registerMapCommand(rt);
  registerProgressCommand(rt);
  registerRemediateCommand(rt);
  registerUsageCommand(rt);
  registerBudgetCommand(rt);
  registerExploreCommand(rt);
  registerRouteCommand(rt);
  registerRubricCommand(rt);
  registerInvestigateCommand(rt);
  registerPortfolioCommand(rt);
  registerExamCommand(rt);
}
