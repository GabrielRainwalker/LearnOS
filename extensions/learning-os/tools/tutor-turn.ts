/** `tutor_turn`: the tutor's single output channel. */
import { Type } from "typebox";

import type { LearningOsRuntime } from "../runtime.ts";
import { kindPtBr, parametersPtBr, stateLine } from "../widget.ts";

export function register(rt: LearningOsRuntime): void {
  rt.pi.registerTool({
    name: "tutor_turn",
    label: "Tutor turn",
    description:
      "Emit the single pedagogical action of this turn. The harness validates it, decides phase and source visibility, and renders only `instruction` to the learner. Exactly one order per turn.",
    promptSnippet: "tutor_turn: the only way to speak to the learner; one action, one instruction.",
    parameters: Type.Object({
      phase: Type.String({ description: "Phase you believe the harness is in." }),
      actionKind: Type.Union(
        ["orient", "read", "attempt", "hint", "retry", "vary", "select_model", "stop", "advance"].map((v) =>
          Type.Literal(v),
        ),
      ),
      instruction: Type.String({ description: "The one order, in the learner's language." }),
      sourceVisibility: Type.Union([Type.Literal("visible"), Type.Literal("hidden")]),
      hintLevel: Type.Union(["none", "H0", "H1", "H2", "H3", "H4", "reveal"].map((v) => Type.Literal(v))),
      diagnosis: Type.Union([
        Type.Null(),
        ...["sem_modelo", "sem_acesso", "sem_execucao", "sem_selecao"].map((v) => Type.Literal(v)),
      ]),
      internalNotes: Type.Optional(Type.String()),
    }),
    async execute(_id, params, _signal, _onUpdate, ctx) {
      if (!rt.session) {
        return {
          content: [{ type: "text", text: "REJECTED: no active target. Ask the learner to run /study." }],
          details: {},
        };
      }
      const session = rt.session;
      const decision = session.harness.acceptTurn(params);
      rt.refreshUi(ctx);
      switch (decision.status) {
        case "accepted":
        case "replaced": {
          // The pack already replaced `currentItem`; show the learner and the
          // tutor the item the next attempt will be verified against.
          const varies = decision.turn.actionKind === "vary" || decision.turn.actionKind === "select_model";
          const item = varies ? session.harness.snapshot().currentItem : null;
          if (item) {
            ctx.ui.notify(`Novo item (${kindPtBr(item.kind)}): ${parametersPtBr(item.publicParameters)}.`, "info");
          }
          const newItemLine = item ? `\nNEW ITEM ${item.kind}: ${JSON.stringify(item.publicParameters)}` : "";
          return {
            content: [
              {
                type: "text",
                text: `ACCEPTED (${decision.status}). Rendered to learner: "${decision.instruction}". ${stateLine(rt)}${newItemLine}`,
              },
            ],
            details: { decision },
          };
        }
        case "rejected":
          return {
            content: [
              { type: "text", text: `REJECTED. Fix and emit one tutor_turn again.\n- ${decision.errors.join("\n- ")}` },
            ],
            details: { decision },
          };
        case "terminate":
          return {
            content: [{ type: "text", text: `SESSION ENDED by the harness: ${decision.errors.join("; ")}` }],
            details: { decision },
            terminate: true,
          };
      }
    },
  });
}
