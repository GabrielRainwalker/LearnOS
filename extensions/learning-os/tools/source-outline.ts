/** `source_outline`: a source's block ids and locators, never its text (S-67). */
import type { AgentToolResult } from "@earendil-works/pi-coding-agent";
import { Type } from "typebox";

import type { LearningOsRuntime } from "../runtime.ts";

export interface SourceOutlineBlock {
  blockId: string;
  locator: string;
}

/**
 * `learningOsSource` keeps the result subject to the `context` strip, and
 * `learningOsHidden` names what is hidden so the generalized hook (S-68) can
 * recognise this result as source metadata.
 */
export interface SourceOutlineDetails {
  learningOsSource: true;
  learningOsHidden: { kind: "source" };
  sourceId: string;
  blocks: SourceOutlineBlock[];
}

function outlineDetails(sourceId: string, blocks: SourceOutlineBlock[] = []): SourceOutlineDetails {
  return { learningOsSource: true, learningOsHidden: { kind: "source" }, sourceId, blocks };
}

export function register(rt: LearningOsRuntime): void {
  rt.pi.registerTool({
    name: "source_outline",
    label: "Source outline",
    description:
      "List a source's blocks by id and locator, without their text. Use it to choose which pages to read, then call source_read only for the blocks you cite. Blocked by the harness while the source is closed.",
    promptSnippet:
      "source_outline: block ids and locators of one source, never its text; unavailable while the source is closed.",
    parameters: Type.Object({
      sourceId: Type.String({ description: "Id of the source corpus." }),
    }),
    async execute(_id, params): Promise<AgentToolResult<SourceOutlineDetails>> {
      if (!rt.session) {
        return {
          content: [{ type: "text", text: "REJECTED: no active target." }],
          details: outlineDetails(params.sourceId),
        };
      }
      const s = rt.session.harness.snapshot();
      if (s.sourceVisibility === "hidden") {
        // The tool_call hook already vetoes the call; this is the second gate.
        return {
          content: [{ type: "text", text: `BLOCKED: source is closed (phase ${s.phase}).` }],
          details: outlineDetails(params.sourceId),
        };
      }
      if (!rt.evidence.getSource(params.sourceId)) {
        return {
          content: [{ type: "text", text: `No source '${params.sourceId}' in the evidence store.` }],
          details: outlineDetails(params.sourceId),
        };
      }

      const blocks = rt.evidence.listBlocks(params.sourceId).map(({ blockId, locator }) => ({ blockId, locator }));
      return {
        content: [{ type: "text", text: blocks.map((block) => `${block.blockId} · ${block.locator}`).join("\n") }],
        details: outlineDetails(params.sourceId, blocks),
      };
    },
  });
}
