/**
 * `synthesis_read` (S-90): the latest approved synthesis, only while the source
 * is visible.
 *
 * The synthesis is derived from the source, so invariant 3 hides it with the
 * source: the `tool_call` hook vetoes the call exactly like `source_read`, and
 * `details.learningOsHidden` makes the `context` hook drop an earlier result
 * when the source closes. Drafts are never served; every successful read
 * records the exposed version in the learner store.
 */
import type { AgentToolResult } from "@earendil-works/pi-coding-agent";
import { Type } from "typebox";

import type { SynthesisVersion } from "../../../src/state/evidence-store.ts";
import { synthesisText } from "../commands/sources/synthesis.ts";
import type { LearningOsRuntime } from "../runtime.ts";

export interface SynthesisReadDetails {
  learningOsSource: true;
  learningOsHidden: { kind: "source" };
  synthesisId?: string;
  version?: number;
}

function detailsOf(version?: SynthesisVersion): SynthesisReadDetails {
  return {
    learningOsSource: true,
    learningOsHidden: { kind: "source" },
    ...(version === undefined ? {} : { synthesisId: version.synthesisId, version: version.version }),
  };
}

export function register(rt: LearningOsRuntime): void {
  rt.pi.registerTool({
    name: "synthesis_read",
    label: "Synthesis",
    description:
      "Read the latest approved synthesis of a target: each statement with its support status and the locators it cites, never source text. Blocked by the harness while the source is closed; drafts are never served.",
    promptSnippet:
      "synthesis_read: the latest approved synthesis with locators and status; unavailable while the source is closed.",
    parameters: Type.Object({
      targetId: Type.Optional(Type.String({ description: "Target id; defaults to the current target." })),
    }),
    async execute(_id, params): Promise<AgentToolResult<SynthesisReadDetails>> {
      if (!rt.session) {
        return {
          content: [{ type: "text", text: "REJECTED: no active target." }],
          details: detailsOf(),
        };
      }
      const state = rt.session.harness.snapshot();
      if (state.sourceVisibility === "hidden") {
        // The tool_call hook already vetoes the call; this is the second gate.
        return {
          content: [{ type: "text", text: `BLOCKED: source is closed (phase ${state.phase}).` }],
          details: detailsOf(),
        };
      }

      const targetId = params.targetId ?? state.target.targetId;
      const version = rt.evidence.latestApproved(targetId);
      if (version === null) {
        return {
          content: [{ type: "text", text: "sem síntese aprovada" }],
          details: detailsOf(),
        };
      }

      rt.store.recordSynthesisExposure({
        sessionId: state.sessionId,
        synthesisId: version.synthesisId,
        version: version.version,
        via: "tool",
      });
      return {
        content: [{ type: "text", text: synthesisText(rt, version) }],
        details: detailsOf(version),
      };
    },
  });
}
