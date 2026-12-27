/**
 * S-271 — stopping Pi kills its whole process tree.
 *
 * The spawner and the process-kill call are injected so both platform paths run
 * on every CI without starting a real child.
 */
import assert from "node:assert/strict";
import type { ChildProcess, SpawnOptions } from "node:child_process";
import { EventEmitter } from "node:events";
import { describe, it } from "node:test";

import { PiRpc, type PiRpcOptions } from "../../web/pi-rpc.ts";

class FakeChild extends EventEmitter {
  pid = 4242;
  exitCode: number | null = null;
  signalCode: string | null = null;
  killed = false;
  stdout = new EventEmitter();
  stderr = new EventEmitter();
  stdin = {
    writable: true,
    end(): void {
      // A child that ignores stdin end keeps running until the tree is killed.
    },
  };

  kill(): boolean {
    this.killed = true;
    return true;
  }

  unref(): void {
    // Nothing to unreference in the fake process.
  }
}

interface SpawnCall {
  command: string;
  args: string[];
  options: SpawnOptions;
}

function fakeSpawner(calls: SpawnCall[]): NonNullable<PiRpcOptions["spawnChild"]> {
  return (command, args, options) => {
    calls.push({ command, args: [...args], options });
    return new FakeChild() as unknown as ChildProcess;
  };
}

describe("S-271 — Pi process tree", () => {
  it("on win32, a child that ignores stdin end is stopped with taskkill /T /F on its pid, without a shell", async () => {
    const calls: SpawnCall[] = [];
    const pi = new PiRpc({
      workspace: process.cwd(),
      bin: "fake-pi",
      env: {},
      platform: "win32",
      spawnChild: fakeSpawner(calls),
      stopGraceMs: 10,
    });
    assert.equal(calls.length, 1, "Pi was spawned once");
    assert.equal(calls[0]?.options.shell, false, "Pi itself is never spawned through a shell");
    assert.notEqual(calls[0]?.options.detached, true, "Windows kills the tree with taskkill, not a group");

    await pi.dispose();

    const taskkill = calls.find((call) => call.command === "taskkill");
    assert.ok(taskkill, "taskkill was spawned after the grace period");
    assert.deepEqual(taskkill.args, ["/PID", "4242", "/T", "/F"]);
    assert.equal(taskkill.options.shell, false, "taskkill runs without a shell");
  });

  it("elsewhere, Pi runs in its own process group and the group is killed", async () => {
    const calls: SpawnCall[] = [];
    const kills: { pid: number; signal: NodeJS.Signals }[] = [];
    const pi = new PiRpc({
      workspace: process.cwd(),
      bin: "fake-pi",
      env: {},
      platform: "linux",
      spawnChild: fakeSpawner(calls),
      killProcess: (pid, signal) => {
        kills.push({ pid, signal });
      },
      stopGraceMs: 10,
    });
    assert.equal(calls.length, 1, "Pi was spawned once");
    assert.equal(calls[0]?.options.detached, true, "Pi leads its own process group");
    assert.equal(calls[0]?.options.shell, false, "Pi is never spawned through a shell");

    await pi.dispose();

    assert.deepEqual(kills, [{ pid: -4242, signal: "SIGKILL" }], "the whole group is killed");
  });
});
