/**
 * The single source of the slash-command names this extension registers.
 *
 * A Learning_OS command must never shadow a Pi built-in slash command (S-35):
 * `/resume` was Pi's session picker, so the exercise resume is `/study-resume`.
 * `tests/runtime/command-names-runtime.test.ts` fails if a name collides again.
 *
 * The three lane lists stay out of this file (V2.1 §3): a lane adds its command
 * to its own `index.ts` without editing a file the other lanes also edit.
 */
import { ADAPTIVE_COMMANDS } from "./adaptive/index.ts";
import { COURSE_COMMANDS } from "./course/index.ts";
import { DATA_COMMANDS } from "./data/index.ts";
import { SOURCES_COMMANDS } from "./sources/index.ts";

export const COMMANDS = {
  study: "study",
  resume: "study-resume",
  close: "close",
  status: "status",
  contest: "contest",
  contestDecide: "contest-decide",
  retrieve: "retrieve",
  retention: "retention",
} as const;

/** Every slash-command name the extension registers, in registration order. */
export const LEARNING_OS_COMMANDS: readonly string[] = [
  ...Object.values(COMMANDS),
  ...DATA_COMMANDS,
  ...SOURCES_COMMANDS,
  ...COURSE_COMMANDS,
  ...ADAPTIVE_COMMANDS,
];
