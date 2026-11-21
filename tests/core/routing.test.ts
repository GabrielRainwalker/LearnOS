/**
 * S-83 — per-phase routing, pure.
 *
 * A route is `provider/id` plus an optional thinking level. Parsing is the
 * only gate between the stored JSON and the extension, so it refuses anything
 * that is not exactly a known phase mapped to a well-formed route.
 */
import assert from "node:assert/strict";
import { describe, it } from "node:test";

import { parseRouting, routeFor } from "../../src/core/routing.ts";

describe("S-83 — routing", () => {
  it("parseRouting refuses unknown phases, malformed model ids and unknown thinking levels", () => {
    const valid = parseRouting(
      JSON.stringify({
        Target: { model: "cheap/tutor" },
        Diagnose: { model: "reasoner/tutor", thinking: "high" },
      }),
    );
    assert.deepEqual(valid, {
      Target: { model: "cheap/tutor" },
      Diagnose: { model: "reasoner/tutor", thinking: "high" },
    });

    const refused: readonly string[] = [
      "not json",
      "null",
      "[]",
      JSON.stringify({ UnknownPhase: { model: "cheap/tutor" } }),
      JSON.stringify({ Target: null }),
      JSON.stringify({ Target: { model: "no-slash" } }),
      JSON.stringify({ Target: { model: "/missing-provider" } }),
      JSON.stringify({ Target: { model: "missing-model/" } }),
      JSON.stringify({ Target: { model: 42 } }),
      JSON.stringify({ Target: { model: "cheap/tutor", thinking: "maximum" } }),
      JSON.stringify({ Target: { model: "cheap/tutor", thinking: null } }),
    ];
    for (const json of refused) {
      assert.throws(() => parseRouting(json), /routing:/, `refuses ${json}`);
    }
  });

  it("routeFor returns null for a phase with no route", () => {
    const routing = parseRouting(JSON.stringify({ Diagnose: { model: "reasoner/tutor", thinking: "medium" } }));

    assert.deepEqual(routeFor(routing, "Diagnose"), { model: "reasoner/tutor", thinking: "medium" });
    assert.equal(routeFor(routing, "Input"), null);
    assert.equal(routeFor({}, "Target"), null);
  });
});
