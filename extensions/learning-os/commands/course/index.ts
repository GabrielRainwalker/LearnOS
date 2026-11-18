/**
 * Course lane registry (V2.1 §3).
 *
 * A command that walks the course (`/next`, `/study` by discipline) adds its
 * file here and one line below. No other lane and no root file changes.
 */
import type { LearningOsRuntime } from "../../runtime.ts";

export const COURSE_COMMANDS: readonly string[] = [];

export function registerCourseCommands(_rt: LearningOsRuntime): void {}
