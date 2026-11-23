/** `study_status`: read-only view of the structured state. */
import { Type } from "typebox";

import { publicVerification } from "../../../src/core/leaks.ts";
import { allowedActions, objectiveMet } from "../../../src/core/policy.ts";
import { recurring } from "../../../src/core/recurrence.ts";
import type { CurrentItem } from "../../../src/core/types.ts";
import { syncGaps } from "../gaps-sync.ts";
import type { LearningOsRuntime } from "../runtime.ts";

/** The learner-facing item view: only what the pack already made public (invariant 4). */
function currentItemView(item: CurrentItem): {
  itemId: string;
  kind: string;
  publicParameters: Record<string, unknown>;
} {
  return { itemId: item.itemId, kind: item.kind, publicParameters: { ...item.publicParameters } };
}

/** One source named by the target; an unknown id stays listed as missing (S-67). */
interface SourceView {
  sourceId: string;
  title?: string;
  edition?: string;
  missing?: true;
}

function sourcesView(rt: LearningOsRuntime, sourceIds: readonly string[] | undefined): SourceView[] {
  if (sourceIds === undefined) return [];
  return sourceIds.map((sourceId) => {
    const source = rt.evidence.getSource(sourceId);
    if (!source) return { sourceId, missing: true };
    return {
      sourceId,
      ...(source.title === undefined ? {} : { title: source.title }),
      ...(source.edition === undefined ? {} : { edition: source.edition }),
    };
  });
}

export function register(rt: LearningOsRuntime): void {
  rt.pi.registerTool({
    name: "study_status",
    label: "Study status",
    description: "Read the structured learner state (phase, visibility, hint, slots, last verification). Read-only.",
    parameters: Type.Object({}),
    async execute() {
      if (!rt.session) return { content: [{ type: "text", text: "no active target" }], details: {} };
      const s = rt.session.harness.snapshot();
      const last = s.attempts.at(-1);
      // Hypotheses, not labels (S-70): only the top three that touch the
      // current target's skills. Nothing is blocked from here.
      const skills = new Set(s.target.skills ?? []);
      const recurringView = recurring(rt.store.closedAttemptsForRecurrence())
        .filter((entry) => skills.has(entry.skill))
        .slice(0, 3);
      // Open gaps on the current target's own skills (S-72). A gap in another
      // target only enters the view through `/map` or the refusal of /study.
      const gaps = syncGaps(rt).filter((gap) => skills.has(gap.skill));
      const approved = rt.evidence.latestApproved(s.target.targetId);
      const view = {
        target: s.target.statement,
        sources: sourcesView(rt, s.target.sourceIds),
        // The latest approved synthesis, if any: the tutor reads its statements
        // with `synthesis_read` while the source is visible (S-90). A draft is
        // never named here.
        synthesis: approved === null ? null : { synthesisId: approved.synthesisId, version: approved.version },
        currentItem: currentItemView(s.currentItem),
        retention: s.target.retention,
        phase: s.phase,
        sourceVisibility: s.sourceVisibility,
        hintLevel: s.hintLevel,
        allowedActions: allowedActions(s.phase),
        slotsFilled: s.slots.map((x) => x.slot),
        slotsRequired: s.target.requiredSlots,
        objectiveMet: objectiveMet(s.target, s.slots),
        lastAttempt: last
          ? {
              verification: last.verification ? publicVerification(last.verification) : undefined,
              hintLevel: last.hintLevel,
              diagnosis: last.diagnosis ?? null,
            }
          : null,
        lastDiagnosis: s.lastDiagnosis,
        // Recurring diagnoses on the current target's skills, as hypotheses
        // with their supporting attempts (S-70).
        recurring: recurringView,
        // Confirmed gaps on the current target's own skills (S-72), with the
        // attempts that support each one.
        gaps,
        // Pending and decided contests: the tutor may read the justification and
        // propose a rationale, but the decision is recorded by the host.
        contests: rt.store.listContests(s.sessionId),
      };
      return { content: [{ type: "text", text: JSON.stringify(view, null, 2) }], details: view };
    },
  });
}
