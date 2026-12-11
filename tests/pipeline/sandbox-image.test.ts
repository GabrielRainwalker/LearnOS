import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { describe, it } from "node:test";

/**
 * S-193 — `* text=auto` checks these files out with CRLF on Windows; every
 * regex below is written against LF, so the text is normalized first.
 */
const read = (path: string): string =>
  readFileSync(new URL(`../../${path}`, import.meta.url), "utf8").replaceAll("\r\n", "\n");

/** `volume:/home/agent/...` pairs mounted into every agent container by the scheduler. */
function schedulerVolumes(): Array<[string, string]> {
  const block = read("scripts/scheduler.ts").match(/const AGENT_VOLUMES = \[([\s\S]*?)\];/)?.[1] ?? "";
  return [...block.matchAll(/"(learnos-[\w-]+):(\/home\/agent\/[^"]+)"/g)].map((m) => [m[1] ?? "", m[2] ?? ""]);
}

describe("sandbox image: every volume mount point exists in the image, owned by agent", () => {
  it("the scheduler mounts at least the npm cache and the OpenCode dirs", () => {
    const mounts = schedulerVolumes().map(([, dir]) => dir);
    assert.ok(mounts.includes("/home/agent/.npm"), mounts.join(", "));
    assert.ok(mounts.length >= 6, mounts.join(", "));
  });

  it("the Dockerfile creates every mount point before chown -R agent:agent (else a new volume is root-owned)", () => {
    const dockerfile = read("docker/Dockerfile");
    const mkdir = dockerfile.match(/mkdir -p ([^\\\n]+)/)?.[1] ?? "";
    assert.match(dockerfile, /mkdir -p [^\n]+\\\n\s*&& chown -R agent:agent \/home\/agent/);
    for (const [volume, dir] of schedulerVolumes()) {
      assert.ok(mkdir.split(/\s+/).includes(dir), `${dir} (volume ${volume}) is not created in docker/Dockerfile`);
    }
  });

  it("docker/compose.yml mounts the same volumes at the same paths", () => {
    const compose = read("docker/compose.yml");
    for (const [volume, dir] of schedulerVolumes()) {
      assert.ok(compose.includes(`${volume}:${dir}`), `${volume}:${dir} missing from docker/compose.yml`);
    }
  });

  it("the entrypoint checks every mounted dir and names its volume", () => {
    const entrypoint = read("docker/entrypoint.sh");
    for (const [volume, dir] of schedulerVolumes()) {
      const rel = dir.replace("/home/agent/", "");
      assert.ok(entrypoint.includes(`${volume}:${rel}`), `entrypoint does not check ${volume}:${rel}`);
    }
    assert.match(entrypoint, /LEARNOS_SANDBOX_BROKEN/);
  });
});
