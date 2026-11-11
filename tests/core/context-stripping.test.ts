/**
 * S-04: source blocks disappear from the model context while the source is hidden
 * (docs/architecture/source-ingestion-and-provenance.md, "Duas vistas").
 *
 * The filter is pure and lives in src/core so the harness can be tested without
 * a Pi runtime.
 */
import assert from "node:assert/strict";
import { describe, it } from "node:test";

import { stripSourceMessages } from "../../src/core/context.ts";

describe("stripSourceMessages", () => {
  it("removes source tool results when hidden and keeps them when visible", () => {
    type TestMessage = { role: string; content: unknown; toolName?: string; details?: unknown };
    const learner: TestMessage = { role: "user", content: "Qual é o d_hkl?" };
    const source: TestMessage = {
      role: "toolResult",
      toolName: "source_read",
      content: [{ type: "text", text: "1/d² = (h² + k² + l²)/a²" }],
      details: { learningOsSource: true, sourceId: "crystallography-notes", blockId: "b1" },
    };
    const otherTool: TestMessage = {
      role: "toolResult",
      toolName: "study_status",
      content: [{ type: "text", text: "phase=Input" }],
      details: { phase: "Input" },
    };
    const messages = [learner, source, otherTool];

    assert.deepEqual(stripSourceMessages(messages, true), [learner, otherTool]);
    assert.deepEqual(stripSourceMessages(messages, false), messages);
    // The input is never mutated in place.
    assert.deepEqual(messages, [learner, source, otherTool]);
  });
});
