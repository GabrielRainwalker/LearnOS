/**
 * S-254 — parallel queue status writes share one serialized status lane.
 *
 * Every refresh → write → push sequence on the status clone runs under withStatusLock, a push that
 * meets a lock file or a non-fast-forward is retried with a fresh refresh, and the end-of-run
 * catch-up pushes every status written during the run (or reports the specs that stayed behind).
 */
import assert from "node:assert/strict";
import { describe, it } from "node:test";

import { catchUpStatus, pushStatusWithRetry, runStatusSequence, withStatusLock } from "../../scripts/scheduler.ts";

const delay = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

describe("S-254 — queue status writes are serialized", () => {
  it("two workers writing status at the same time never run git in the status clone concurrently", async () => {
    let gitBusy = 0;
    let gitOverlap = false;
    let activeSequence = 0;
    let maxActiveSequence = 0;
    const events: string[] = [];

    const enterGit = () => {
      if (gitBusy > 0) gitOverlap = true;
      gitBusy++;
    };

    const worker = (id: string) =>
      runStatusSequence({
        refresh: () => {
          activeSequence++;
          maxActiveSequence = Math.max(maxActiveSequence, activeSequence);
          enterGit(); // refresh runs git fetch/checkout synchronously
          events.push(`${id}:refresh`);
          gitBusy--;
        },
        write: () => events.push(`${id}:write`),
        push: async () => {
          enterGit(); // the shipper container runs git in the same status clone
          events.push(`${id}:push`);
          await delay(15);
          events.push(`${id}:push-done`);
          gitBusy--;
          activeSequence--;
          return true;
        },
      });

    await Promise.all([worker("a"), worker("b"), worker("c")]);

    assert.equal(maxActiveSequence, 1, "only one refresh → write → push sequence ran at a time");
    assert.equal(gitOverlap, false, "no worker ran git in the status clone while another push was in git");
    for (const id of ["a", "b", "c"]) {
      const start = events.indexOf(`${id}:refresh`);
      assert.ok(start >= 0, `${id} ran`);
      assert.deepEqual(
        events.slice(start, start + 4),
        [`${id}:refresh`, `${id}:write`, `${id}:push`, `${id}:push-done`],
        `${id}'s sequence was not interleaved`,
      );
    }
  });

  it("a push that meets a lock file is retried with a fresh refresh", async () => {
    const events: string[] = [];
    const pushes = () => events.filter((event) => event.startsWith("push:")).length;
    const lockFailure =
      'RESULT {"outcome":"error","detail":"fatal: Unable to create \'.workers/.status/.git/index.lock\': File exists."}';

    const ok = await pushStatusWithRetry({
      push: async () => {
        events.push(`push:${pushes() + 1}`);
        return pushes() < 3 ? { ok: false, out: lockFailure } : { ok: true, out: 'RESULT {"outcome":"pushed"}' };
      },
      refresh: () => events.push(`refresh:${pushes() + 1}`),
      warn: () => assert.fail("a successful retry must not warn"),
    });

    assert.equal(ok, true);
    assert.deepEqual(events, ["push:1", "refresh:2", "push:2", "refresh:3", "push:3"]);

    // A non-fast-forward takes the same retry path.
    const retries: string[] = [];
    let attempt = 0;
    const nff = await pushStatusWithRetry({
      push: async () => {
        attempt++;
        retries.push(`push:${attempt}`);
        return attempt === 1
          ? { ok: false, out: "! [rejected] HEAD -> develop (non-fast-forward)" }
          : { ok: true, out: 'RESULT {"outcome":"pushed"}' };
      },
      refresh: () => retries.push(`refresh:${attempt}`),
      warn: () => assert.fail("a successful retry must not warn"),
    });
    assert.equal(nff, true);
    assert.deepEqual(retries, ["push:1", "refresh:1", "push:2"]);

    // Retried at most 3 times; another failure keeps the single warning.
    let lockAttempts = 0;
    let refreshes = 0;
    const warnings: string[] = [];
    const exhausted = await pushStatusWithRetry({
      push: async () => {
        lockAttempts++;
        return { ok: false, out: lockFailure };
      },
      refresh: () => refreshes++,
      warn: (message) => warnings.push(message),
    });
    assert.equal(exhausted, false);
    assert.equal(lockAttempts, 4, "initial push + 3 retries");
    assert.equal(refreshes, 3, "one fresh refresh per retry");
    assert.equal(warnings.length, 1);

    let otherAttempts = 0;
    let otherRefreshes = 0;
    const otherWarnings: string[] = [];
    const otherFailure = await pushStatusWithRetry({
      push: async () => {
        otherAttempts++;
        return { ok: false, out: 'RESULT {"outcome":"error","detail":"permission denied"}' };
      },
      refresh: () => otherRefreshes++,
      warn: (message) => otherWarnings.push(message),
    });
    assert.equal(otherFailure, false);
    assert.equal(otherAttempts, 1, "a non-lock failure is not retried");
    assert.equal(otherRefreshes, 0);
    assert.equal(otherWarnings.length, 1, "the existing warning is kept");
  });

  it("the end-of-run catch-up pushes every status written during the run", async () => {
    const written = new Map<string, { status: "done" | "blocked" }>([
      ["S-901", { status: "done" }],
      ["S-902", { status: "blocked" }],
    ]);
    const local = new Map<string, "done" | "blocked">();
    let pushed = new Map<string, "done" | "blocked">();

    const caughtUp = await catchUpStatus({
      written,
      refresh: () => {
        // Like refreshStatusRepo after a reset: re-apply every status this run wrote.
        local.clear();
        for (const [id, entry] of written) local.set(id, entry.status);
      },
      push: async () => {
        pushed = new Map(local);
        return true;
      },
      onDevelop: () => new Map(pushed),
    });

    assert.equal(caughtUp.ok, true);
    assert.deepEqual(caughtUp.missing, []);
    assert.deepEqual(Object.fromEntries(pushed), { "S-901": "done", "S-902": "blocked" });

    const failed = await catchUpStatus({
      written,
      refresh: () => {},
      push: async () => false,
      onDevelop: () =>
        new Map<string, "done" | "running">([
          ["S-901", "done"],
          ["S-902", "running"],
        ]),
    });
    assert.equal(failed.ok, false);
    assert.deepEqual(failed.missing, ["S-902"], "only the status that did not reach develop is named");

    const afterFailure = await withStatusLock(() => "free");
    assert.equal(afterFailure, "free", "a failed catch-up still releases the status lane");
  });
});
