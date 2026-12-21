/**
 * Learning_OS — Pi extension entry point (composition only; S-54).
 *
 * The authority lives in ../../src (no Pi imports there). This file builds the
 * runtime and calls each module's register in the same order as before the
 * split:
 *  - tools: `tutor_turn`, `study_status`, `source_read`, `source_outline`;
 *  - hooks: veto, state injection, context stripping, attempts, restart notice;
 *  - commands: `/study`, `/study-resume`, `/close`, `/status`, `/contest`,
 *    `/contest-decide`, `/retrieve`;
 *  - lane registries: data, sources, course, adaptive.
 *
 * A new command goes in its lane folder and that lane's `index.ts`, never here.
 */
import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";

import { registerAdaptiveCommands } from "./commands/adaptive/index.ts";
import { register as registerCloseCommand } from "./commands/close.ts";
import { register as registerContestCommand } from "./commands/contest.ts";
import { registerCourseCommands } from "./commands/course/index.ts";
import { registerDataCommands } from "./commands/data/index.ts";
import { register as registerRetentionCommand } from "./commands/retention.ts";
import { register as registerRetrieveCommand } from "./commands/retrieve.ts";
import { registerSourcesCommands } from "./commands/sources/index.ts";
import { register as registerStatusCommand } from "./commands/status.ts";
import { register as registerStudyCommand } from "./commands/study.ts";
import { register as registerStudyResumeCommand } from "./commands/study-resume.ts";
import { register as registerHooks } from "./hooks.ts";
import type { LearningOsRuntime } from "./runtime.ts";
import { openStores, resolveDataPaths } from "./stores.ts";
import { register as registerInvestigationNoteTool } from "./tools/investigation-note.ts";
import { register as registerReadingPlanTool } from "./tools/reading-plan.ts";
import { register as registerRetentionPickTool } from "./tools/retention-pick.ts";
import { register as registerSourceOutlineTool } from "./tools/source-outline.ts";
import { register as registerSourceReadTool } from "./tools/source-read.ts";
import { register as registerStudyStatusTool } from "./tools/study-status.ts";
import { register as registerSynthesisReadTool } from "./tools/synthesis-read.ts";
import { register as registerTutorTurnTool } from "./tools/tutor-turn.ts";
import { register as registerUsageListener } from "./usage.ts";
import { refreshUi } from "./widget.ts";

export { LEARNING_OS_COMMANDS } from "./commands/names.ts";

export default function learningOs(pi: ExtensionAPI) {
  // Pedagogical state survives a restart: SQLite under the resolved data dir.
  const paths = resolveDataPaths();
  const { store, evidence } = openStores(paths);
  const rt: LearningOsRuntime = {
    pi,
    paths,
    store,
    evidence,
    session: null,
    refreshUi: (ctx) => refreshUi(rt, ctx),
  };

  // Tools, then hooks, then commands — the pre-split registration order.
  registerTutorTurnTool(rt);
  registerStudyStatusTool(rt);
  registerSourceReadTool(rt);
  registerSourceOutlineTool(rt);
  registerReadingPlanTool(rt);
  registerRetentionPickTool(rt);
  registerSynthesisReadTool(rt);
  registerInvestigationNoteTool(rt);

  registerHooks(rt);
  registerUsageListener(rt);

  registerStudyCommand(rt);
  registerStudyResumeCommand(rt);
  registerCloseCommand(rt);
  registerStatusCommand(rt);
  registerContestCommand(rt);
  registerRetrieveCommand(rt);
  registerRetentionCommand(rt);

  // V2.1 lanes last; they are empty until their specs land.
  registerDataCommands(rt);
  registerSourcesCommands(rt);
  registerCourseCommands(rt);
  // V2.2 adaptive lane (S-67).
  registerAdaptiveCommands(rt);
}
