/** `tutor_turn`: the tutor's single output channel. */
import { Type } from "typebox";

import {
  INVESTIGATION_OUTCOMES,
  type InvestigationAction,
  isInvestigationOutcome,
} from "../../../src/core/investigation.ts";
import { isSingleInstruction, narratesMastery } from "../../../src/core/tutor-turn.ts";
import type { InvestigationRecord, InvestigationResult } from "../../../src/state/learner-store.ts";
import { isExploring } from "../commands/adaptive/explore.ts";
import type { LearningOsRuntime } from "../runtime.ts";
import { kindPtBr, parametersPtBr, stateLine } from "../widget.ts";

/** S-106: the tutor's actions inside an investigation, never in an exercise. */
const INVESTIGATION_ACTION_KINDS: readonly InvestigationAction[] = [
  "ask_question",
  "critique",
  "request_revision",
  "evaluate",
  "close",
];

interface ToolResponse {
  content: Array<{ type: "text"; text: string }>;
  details: Record<string, unknown>;
}

export function register(rt: LearningOsRuntime): void {
  rt.pi.registerTool({
    name: "tutor_turn",
    label: "Tutor turn",
    description:
      "Emit the single pedagogical action of this turn. The harness validates it, decides the session stage and source visibility, and renders only `instruction` to the learner. Exactly one order per turn. In an investigation use only ask_question, critique, request_revision, evaluate or close.",
    promptSnippet:
      "tutor_turn: the only way to speak to the learner; one action, one instruction. In an investigation: ask_question, critique, request_revision, evaluate, close.",
    parameters: Type.Object({
      phase: Type.String({ description: "Phase you believe the harness is in." }),
      actionKind: Type.Union(
        [
          "orient",
          "read",
          "attempt",
          "hint",
          "retry",
          "vary",
          "select_model",
          "stop",
          "advance",
          ...INVESTIGATION_ACTION_KINDS,
        ].map((v) => Type.Literal(v)),
      ),
      instruction: Type.String({ description: "The one order, in the learner's language." }),
      sourceVisibility: Type.Union([Type.Literal("visible"), Type.Literal("hidden")]),
      hintLevel: Type.Union(["none", "H0", "H1", "H2", "H3", "H4", "reveal"].map((v) => Type.Literal(v))),
      diagnosis: Type.Union([
        Type.Null(),
        ...["sem_modelo", "sem_acesso", "sem_execucao", "sem_selecao"].map((v) => Type.Literal(v)),
      ]),
      /** S-106: required for the investigation `evaluate` action. */
      investigationOutcome: Type.Optional(Type.Union(INVESTIGATION_OUTCOMES.map((outcome) => Type.Literal(outcome)))),
      /** S-106: the learner explicitly lets the evaluation skip a revision. */
      skipRevision: Type.Optional(Type.Boolean()),
      internalNotes: Type.Optional(Type.String()),
    }),
    async execute(_id, params, _signal, _onUpdate, ctx) {
      // An exercise in progress is the active session. With none attached, an
      // open investigation takes over and only its five actions are accepted.
      // `/investigate` detaches the exercise, so the two never compete by
      // accident: reattaching it with `/study-resume` pauses the investigation.
      if (!rt.session) {
        const investigation = rt.store.activeInvestigation();
        if (investigation) return investigationTurn(rt, investigation, params as unknown as Record<string, unknown>);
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
            // S-185: the page reads the instruction from this structured field,
            // so an instruction with inner quotes is not cut at the first quote.
            details: { decision, rendered: decision.instruction },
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

  // S-106: the learner's side of an open investigation. In `formulate` and
  // `first_solution` the next message is the first solution, stored before any
  // critique; in `critique`/`revision` it is a new revision row, never an edit.
  // An exercise in progress wins because `/investigate` detaches it; a tutor
  // can never write the learner's text itself, only the harness does it here.
  rt.pi.on("input", async (event) => {
    const text = typeof event.text === "string" ? event.text : "";
    if (!text || text.startsWith("/")) return undefined;
    if (rt.session !== null || isExploring(rt)) return undefined;

    const investigation = rt.store.activeInvestigation();
    if (!investigation) return undefined;

    const at = new Date().toISOString();
    if (investigation.phase === "formulate" || investigation.phase === "first_solution") {
      rt.store.recordInvestigationFirstSolution(investigation.investigationId, text, at);
    } else if (investigation.phase === "critique" || investigation.phase === "revision") {
      rt.store.recordInvestigationRevision(investigation.investigationId, text, at);
    }
    return undefined;
  });
}

/**
 * One investigation turn. The store is the authority: it refuses a critique
 * before the first solution, an evaluation without a critique/revision, and an
 * outcome outside the four. Every refusal is written to the refusal log, so it
 * survives the turn and the process.
 */
function investigationTurn(
  rt: LearningOsRuntime,
  investigation: InvestigationRecord,
  raw: Record<string, unknown>,
): ToolResponse {
  const at = new Date().toISOString();
  const id = investigation.investigationId;
  const action = raw["actionKind"];
  if (!isInvestigationAction(action)) {
    return refuse(
      rt,
      id,
      "tutor_turn",
      `'${String(action)}' is not an investigation action; use ${INVESTIGATION_ACTION_KINDS.join(", ")}`,
      at,
    );
  }

  const instruction = typeof raw["instruction"] === "string" ? raw["instruction"].trim() : "";
  if (instruction.length === 0) return refuse(rt, id, action, "instruction must be a non-empty string", at);
  if (!isSingleInstruction(instruction)) {
    return refuse(rt, id, action, "instruction contains more than one order", at);
  }
  if (narratesMastery(instruction)) {
    return refuse(rt, id, action, "instruction narrates mastery; the harness writes slots, not prose", at);
  }

  let result: InvestigationResult;
  switch (action) {
    case "ask_question":
      result = rt.store.askInvestigationQuestion(id, instruction, at);
      break;
    case "critique":
      result = rt.store.recordInvestigationCritique(id, instruction, at);
      break;
    case "request_revision":
      result = rt.store.requestInvestigationRevision(id, instruction, at);
      break;
    case "evaluate": {
      const outcome = raw["investigationOutcome"];
      if (!isInvestigationOutcome(outcome)) {
        return refuse(rt, id, action, `evaluate requires the outcome: ${INVESTIGATION_OUTCOMES.join(" | ")}`, at);
      }
      result = rt.store.recordInvestigationEvaluation(id, outcome, instruction, at, raw["skipRevision"] === true);
      break;
    }
    case "close":
      result = rt.store.closeInvestigation(id, at);
      break;
  }

  if (!result.ok) {
    return {
      content: [
        {
          type: "text",
          text: `REJECTED. Fix and emit one tutor_turn again.\n- ${result.errors.join("\n- ")}`,
        },
      ],
      details: { errors: result.errors },
    };
  }

  const updated = result.investigation;
  const entries = rt.store.listInvestigationEntries(updated.investigationId);
  return {
    content: [
      {
        type: "text",
        text: `ACCEPTED (investigation ${updated.phase}). Rendered to learner: "${instruction}". Entries: ${
          entries.map((entry) => entry.kind).join(", ") || "none"
        }.`,
      },
    ],
    details: { investigation: updated, rendered: instruction },
  };
}

function isInvestigationAction(value: unknown): value is InvestigationAction {
  return typeof value === "string" && (INVESTIGATION_ACTION_KINDS as readonly string[]).includes(value);
}

function refuse(
  rt: LearningOsRuntime,
  investigationId: string,
  action: string,
  reason: string,
  at: string,
): ToolResponse {
  rt.store.logInvestigationRefusal(investigationId, action, reason, at);
  return {
    content: [{ type: "text", text: `REJECTED. Fix and emit one tutor_turn again.\n- ${reason}` }],
    details: { errors: [reason] },
  };
}
