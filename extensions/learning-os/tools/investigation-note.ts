/**
 * `investigation_note` (S-107): the solution the AI predicts, written once,
 * after the learner's first solution.
 *
 * The note is a tool result, so it lives in the session like any other result
 * and is tagged `details.learningOsHidden: { kind: "expected_solution" }`. The
 * `context` hook hides that kind while the investigation is in `evaluation`, so
 * the turn that evaluates never sees the prediction
 * (docs/plans/learning-os-v2.4-v2.5-w.md, S-107). After `/investigate close`
 * the kind is no longer hidden and the learner reads the text with
 * `/investigate prediction`, which scans the session for this result.
 *
 * The prediction is tutor content, not pedagogical state: the phase lives in
 * the LearnerStore; only the text lives here.
 */
import type { AgentToolResult } from "@earendil-works/pi-coding-agent";
import { Type } from "typebox";

import { hasFirstSolution } from "../../../src/core/investigation.ts";
import { readExpectedSolutionNote } from "../commands/adaptive/investigate.ts";
import type { LearningOsRuntime } from "../runtime.ts";

/** The marker the `context` hook reads; the prediction itself stays in `details`. */
export interface InvestigationNoteDetails {
  learningOsHidden: { kind: "expected_solution" };
  investigationId: string;
  /** The verbatim prediction, so `/investigate prediction` can print it after close. */
  prediction: string;
}

/** Predictions already written in this process; the session is the durable record. */
const writtenThisProcess = new Set<string>();

function rejected(reason: string): AgentToolResult<Record<string, unknown>> {
  return { content: [{ type: "text", text: `REJECTED: ${reason}` }], details: {} };
}

export function register(rt: LearningOsRuntime): void {
  rt.pi.registerTool({
    name: "investigation_note",
    label: "Investigation prediction",
    description:
      "Write once, after the learner's first solution, the solution you predict is good for this investigation. The note is hidden from the evaluating turn and the learner can read it after /investigate close. Refused before the first solution and refused a second time.",
    promptSnippet:
      "investigation_note: your predicted solution, once, after the learner's first solution; hidden during evaluation.",
    parameters: Type.Object({
      kind: Type.Literal("expected_solution"),
      text: Type.String({
        description: "The predicted solution, written for later comparison, never for the evaluation.",
      }),
    }),
    async execute(
      _id,
      params,
      _signal,
      _onUpdate,
      ctx,
    ): Promise<AgentToolResult<InvestigationNoteDetails | Record<string, unknown>>> {
      const investigation = rt.store.activeInvestigation();
      if (!investigation) {
        return rejected("no open investigation; the prediction belongs to /investigate.");
      }

      const id = investigation.investigationId;
      const entries = rt.store.listInvestigationEntries(id);
      if (!hasFirstSolution(entries)) {
        return rejected("the prediction can only be written after the learner's first solution is recorded.");
      }

      const text = params.text.trim();
      if (text.length === 0) return rejected("the prediction must not be empty.");

      if (writtenThisProcess.has(id) || readExpectedSolutionNote(ctx, id) !== null) {
        return rejected("the prediction is already written and never changes.");
      }

      writtenThisProcess.add(id);
      const details: InvestigationNoteDetails = {
        learningOsHidden: { kind: "expected_solution" },
        investigationId: id,
        prediction: text,
      };
      return {
        content: [{ type: "text", text: `Predicted solution recorded (hidden from the evaluation):\n${text}` }],
        details,
      };
    },
  });
}
