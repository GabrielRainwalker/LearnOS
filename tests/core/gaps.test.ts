/**
 * S-72 — the confirmed gap rule (D1) and the block over `deps`, pure.
 *
 * `openGaps` reads the recurrences of S-70 plus the append-only gap events;
 * `blockingGaps` walks only the `deps` closure of a target, so the target where
 * the gap was found and every unrelated target stay free.
 */
import assert from "node:assert/strict";
import { describe, it } from "node:test";

import { blockingGaps, GAP_DIAGNOSES, type Gap, type GapEvent, openGaps } from "../../src/core/gaps.ts";
import type { Recurrence, RecurrenceAttemptDetail } from "../../src/core/recurrence.ts";
import type { Diagnosis, Target } from "../../src/core/types.ts";

function detail(attemptId: string, sessionId: string, at: string): RecurrenceAttemptDetail {
  return { attemptId, sessionId, at };
}

function recurrence(
  skill: string,
  diagnosis: Diagnosis,
  options: {
    attempts?: string[];
    sessions?: number;
    lastAt?: string;
    attemptDetails?: RecurrenceAttemptDetail[];
  } = {},
): Recurrence {
  const attempts = options.attempts ?? ["a-1", "a-2"];
  const lastAt = options.lastAt ?? "2026-11-19T12:00:00.000Z";
  return {
    skill,
    diagnosis,
    attempts,
    sessions: options.sessions ?? 2,
    lastAt,
    attemptDetails:
      options.attemptDetails ?? attempts.map((attemptId, index) => detail(attemptId, `s-${index + 1}`, lastAt)),
  };
}

function event(
  kind: GapEvent["kind"],
  skill: string,
  diagnosis: Diagnosis,
  at: string,
  options: Partial<GapEvent> = {},
): GapEvent {
  return {
    at,
    kind,
    skill,
    diagnosis,
    reason: options.reason ?? (kind === "opened" ? "confirmed" : "retest_passed"),
    attemptIds: options.attemptIds ?? [],
  };
}

function target(targetId: string, options: { skills?: string[]; deps?: string[] } = {}): Target {
  return {
    targetId,
    statement: `Alvo ${targetId}`,
    domainId: "test.pack",
    domainVersion: "1.0.0",
    retention: "consultar",
    requiredSlots: ["closed_production"],
    hiddenCues: [],
    publicParameters: {},
    ...(options.skills ? { skills: options.skills } : {}),
    ...(options.deps ? { deps: options.deps } : {}),
  };
}

describe("S-72 — confirmed gaps", () => {
  it("a gap opens only with sem_modelo or sem_acesso on the same skill in two attempts from two sessions", () => {
    assert.deepEqual([...GAP_DIAGNOSES].sort(), ["sem_acesso", "sem_modelo"]);

    const gaps = openGaps(
      [
        recurrence("dhkl-cubic", "sem_modelo", {
          attempts: ["m-1", "m-2"],
          lastAt: "2026-11-19T12:00:00.000Z",
        }),
        recurrence("bragg-law", "sem_acesso", {
          attempts: ["a-1", "a-2"],
          lastAt: "2026-11-19T13:00:00.000Z",
        }),
        // One session with two attempts is not enough.
        recurrence("two-theta", "sem_modelo", { attempts: ["t-1", "t-2"], sessions: 1 }),
        // Two sessions with one attempt is not enough.
        recurrence("reciprocal-lattice", "sem_acesso", { attempts: ["r-1"], sessions: 1 }),
        // Another skill does not combine with the first one.
        recurrence("cell-parameter", "sem_modelo", { attempts: ["c-1"], sessions: 1 }),
      ],
      [],
    );

    assert.deepEqual(
      gaps.map((gap) => [gap.skill, gap.diagnosis, gap.attempts, gap.sessions, gap.openedAt]),
      [
        ["dhkl-cubic", "sem_modelo", ["m-1", "m-2"], 2, "2026-11-19T12:00:00.000Z"],
        ["bragg-law", "sem_acesso", ["a-1", "a-2"], 2, "2026-11-19T13:00:00.000Z"],
      ],
    );
  });

  it("sem_execucao and sem_selecao never open a gap", () => {
    const gaps = openGaps(
      [
        recurrence("dhkl-cubic", "sem_execucao"),
        recurrence("bragg-law", "sem_selecao"),
        recurrence("two-theta", "sem_execucao", { attempts: ["x-1", "x-2", "x-3"], sessions: 3 }),
      ],
      [],
    );

    assert.deepEqual(gaps, []);
  });

  it("a closed event keeps the gap closed until fresh evidence meets D1 again", () => {
    const skill = "dhkl-cubic";
    const before = [
      recurrence(skill, "sem_modelo", {
        attempts: ["a-1", "a-2"],
        lastAt: "2026-11-19T12:30:00.000Z",
        attemptDetails: [
          detail("a-1", "s-1", "2026-11-19T12:00:00.000Z"),
          detail("a-2", "s-2", "2026-11-19T12:30:00.000Z"),
        ],
      }),
    ];
    const closed = event("closed", skill, "sem_modelo", "2026-11-19T13:00:00.000Z", {
      attemptIds: ["a-2"],
    });

    assert.deepEqual(openGaps(before, [closed]), [], "the retest closed the confirmed gap");

    const oneSlip = [
      recurrence(skill, "sem_modelo", {
        attempts: ["a-1", "a-2", "a-3"],
        lastAt: "2026-11-19T14:00:00.000Z",
        attemptDetails: [
          detail("a-1", "s-1", "2026-11-19T12:00:00.000Z"),
          detail("a-2", "s-2", "2026-11-19T12:30:00.000Z"),
          detail("a-3", "s-3", "2026-11-19T14:00:00.000Z"),
        ],
      }),
    ];
    assert.deepEqual(openGaps(oneSlip, [closed]), [], "one slip after remediation does not reopen it");

    const freshEvidence = [
      recurrence(skill, "sem_modelo", {
        attempts: ["a-1", "a-2", "a-3", "a-4"],
        lastAt: "2026-11-19T14:30:00.000Z",
        attemptDetails: [
          detail("a-1", "s-1", "2026-11-19T12:00:00.000Z"),
          detail("a-2", "s-2", "2026-11-19T12:30:00.000Z"),
          detail("a-3", "s-3", "2026-11-19T14:00:00.000Z"),
          detail("a-4", "s-4", "2026-11-19T14:30:00.000Z"),
        ],
      }),
    ];
    const gaps = openGaps(freshEvidence, [closed]);
    assert.equal(gaps.length, 1);
    assert.equal(gaps[0]?.openedAt, "2026-11-19T14:30:00.000Z", "two fresh sessions reopened it");
    assert.deepEqual(gaps[0]?.attempts, ["a-3", "a-4"], "only the attempts after the closing count");
    assert.equal(gaps[0]?.sessions, 2);

    // A closing for another diagnosis or skill does not close this gap.
    assert.equal(
      openGaps(before, [
        event("closed", skill, "sem_acesso", "2026-11-19T13:00:00.000Z"),
        event("closed", "bragg-law", "sem_modelo", "2026-11-19T13:00:00.000Z"),
      ]).length,
      1,
    );
  });

  it("one qualifying attempt after a closed event does not reopen the gap", () => {
    const skill = "dhkl-cubic";
    const closed = event("closed", skill, "sem_modelo", "2026-11-19T13:00:00.000Z");
    const gaps = openGaps(
      [
        recurrence(skill, "sem_modelo", {
          attempts: ["a-1", "a-2", "a-3"],
          lastAt: "2026-11-19T14:00:00.000Z",
          attemptDetails: [
            detail("a-1", "s-1", "2026-11-19T12:00:00.000Z"),
            detail("a-2", "s-2", "2026-11-19T12:30:00.000Z"),
            detail("a-3", "s-3", "2026-11-19T14:00:00.000Z"),
          ],
        }),
      ],
      [closed],
    );

    assert.deepEqual(gaps, [], "the two attempts before the closing no longer count");
  });

  it("two qualifying attempts in two sessions after a closed event reopen it, counting only those attempts", () => {
    const skill = "dhkl-cubic";
    const closed = event("closed", skill, "sem_modelo", "2026-11-19T13:00:00.000Z");
    const gaps = openGaps(
      [
        recurrence(skill, "sem_modelo", {
          attempts: ["a-1", "a-2", "a-3", "a-4"],
          lastAt: "2026-11-19T14:30:00.000Z",
          attemptDetails: [
            detail("a-1", "s-1", "2026-11-19T12:00:00.000Z"),
            detail("a-2", "s-2", "2026-11-19T12:30:00.000Z"),
            detail("a-3", "s-3", "2026-11-19T14:00:00.000Z"),
            detail("a-4", "s-4", "2026-11-19T14:30:00.000Z"),
          ],
        }),
      ],
      [closed],
    );

    assert.deepEqual(
      gaps.map((gap) => [gap.skill, gap.diagnosis, gap.attempts, gap.sessions, gap.openedAt]),
      [[skill, "sem_modelo", ["a-3", "a-4"], 2, "2026-11-19T14:30:00.000Z"]],
    );
  });

  it("two attempts after the closing but in the same session do not reopen it", () => {
    const skill = "dhkl-cubic";
    const closed = event("closed", skill, "sem_modelo", "2026-11-19T13:00:00.000Z");
    const gaps = openGaps(
      [
        recurrence(skill, "sem_modelo", {
          attempts: ["a-1", "a-2", "a-3", "a-4"],
          lastAt: "2026-11-19T14:30:00.000Z",
          attemptDetails: [
            detail("a-1", "s-1", "2026-11-19T12:00:00.000Z"),
            detail("a-2", "s-2", "2026-11-19T12:30:00.000Z"),
            detail("a-3", "s-3", "2026-11-19T14:00:00.000Z"),
            detail("a-4", "s-3", "2026-11-19T14:30:00.000Z"),
          ],
        }),
      ],
      [closed],
    );

    assert.deepEqual(gaps, [], "two attempts in one session are below D1");
  });

  it("without a closed event the D1 count is unchanged", () => {
    const skill = "dhkl-cubic";
    const gaps = openGaps(
      [
        recurrence(skill, "sem_modelo", {
          attempts: ["a-1", "a-2", "a-3"],
          lastAt: "2026-11-19T12:30:00.000Z",
          attemptDetails: [
            detail("a-1", "s-1", "2026-11-19T12:00:00.000Z"),
            detail("a-2", "s-2", "2026-11-19T12:15:00.000Z"),
            detail("a-3", "s-2", "2026-11-19T12:30:00.000Z"),
          ],
        }),
      ],
      [],
    );

    assert.deepEqual(
      gaps.map((gap) => [gap.attempts, gap.sessions, gap.openedAt]),
      [[["a-1", "a-2", "a-3"], 2, "2026-11-19T12:30:00.000Z"]],
    );
  });

  it("blockingGaps blocks dependants of the gap's targets and never the target itself or unrelated targets", () => {
    const gapSkill = "dhkl-cubic";
    const gap: Gap = {
      skill: gapSkill,
      diagnosis: "sem_modelo",
      attempts: ["a-1", "a-2"],
      sessions: 2,
      openedAt: "2026-11-19T12:00:00.000Z",
    };
    const root = target("root", { skills: [gapSkill] });
    const child = target("child", { skills: [gapSkill], deps: ["root"] });
    const grandchild = target("grandchild", { deps: ["child"] });
    const unrelated = target("unrelated", { skills: ["other-skill"] });
    const cousin = target("cousin", { skills: [gapSkill] });
    const catalog = { targets: [root, child, grandchild, unrelated, cousin] };

    assert.deepEqual(blockingGaps(root, catalog, [gap]), [], "the target where the gap was found stays free");
    assert.deepEqual(blockingGaps(child, catalog, [gap]), [gap], "a direct dependant is blocked");
    assert.deepEqual(blockingGaps(grandchild, catalog, [gap]), [gap], "the closure is transitive");
    assert.deepEqual(blockingGaps(unrelated, catalog, [gap]), [], "an unrelated target stays free");
    assert.deepEqual(blockingGaps(cousin, catalog, [gap]), [], "sharing the skill without a dep is not a block");
    assert.deepEqual(blockingGaps(child, catalog, []), [], "no open gap blocks nothing");
  });
});
