/**
 * S-274 — the Chromium smoke test: every polish screen opens without a page or
 * console error, shows its marker text, and leaves a screenshot at both sizes.
 */
import assert from "node:assert/strict";
import { existsSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { after, before, describe, it } from "node:test";
import { SCREEN_MARKERS } from "../web/fixtures/polish/routes.ts";
import {
  BROWSER_SHOTS_DIR,
  browserSkipReason,
  closeHarness,
  openScreen,
  type ScreenViewport,
  screenName,
  shot,
} from "./harness.ts";

const VIEWPORTS: ScreenViewport[] = [
  { width: 1366, height: 768 },
  { width: 1440, height: 900 },
];

interface Observation {
  hash: string;
  viewport: ScreenViewport;
  text: string;
  errors: string[];
  shotFile: string;
}

const observations: Observation[] = [];
const skip = browserSkipReason() ?? false;

async function waitFor(predicate: () => boolean, timeoutMs = 5_000): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (predicate()) return;
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
  throw new Error("timed out waiting for the condition");
}

before(async () => {
  if (skip !== false) return;
  for (const viewport of VIEWPORTS) {
    for (const hash of Object.keys(SCREEN_MARKERS)) {
      const { page, errors } = await openScreen(hash, viewport);
      try {
        const text = String(
          await page.evaluate(`(() => {
            const body = document.body;
            if (!body) return "";
            const values = Array.from(body.querySelectorAll("input, textarea, select"))
              .map((node) => node.value || "")
              .join("\\n");
            return (body.innerText || "") + "\\n" + values;
          })()`),
        );
        const shotFile = await shot(page, screenName(hash));
        observations.push({ hash, viewport, text, errors, shotFile });
      } finally {
        await page.close();
      }
    }
  }
});

after(async () => {
  await closeHarness();
});

describe("S-274 — Chromium smoke test", () => {
  it("every screen opens in Chromium without a page error or a console error", { skip }, () => {
    const failures: string[] = [];
    for (const observation of observations) {
      if (observation.errors.length > 0) {
        failures.push(
          `${observation.hash} ${observation.viewport.width}x${observation.viewport.height}: ${observation.errors.join("; ")}`,
        );
      }
    }
    assert.deepEqual(failures, [], failures.join("\n"));
    assert.equal(
      observations.length,
      Object.keys(SCREEN_MARKERS).length * VIEWPORTS.length,
      "every screen opened at both window sizes",
    );
  });

  it("every screen shows its marker text", { skip }, () => {
    const failures: string[] = [];
    for (const observation of observations) {
      const markers = SCREEN_MARKERS[observation.hash] ?? [];
      for (const marker of markers) {
        if (!observation.text.includes(marker)) {
          failures.push(
            `${observation.hash} ${observation.viewport.width}x${observation.viewport.height}: missing marker "${marker}"`,
          );
        }
      }
    }
    assert.deepEqual(failures, [], failures.join("\n"));
  });

  it("an uncaught error in an area makes the smoke test fail", { skip }, async () => {
    const { page, errors } = await openScreen("#/inicio", { width: 1366, height: 768 });
    try {
      await page.evaluate("setTimeout(() => { throw new Error('smoke sentinel error'); }, 0)");
      await waitFor(() => errors.some((entry) => entry.includes("smoke sentinel error")));
      assert.ok(
        errors.some((entry) => entry.includes("smoke sentinel error")),
        "the harness reports an uncaught page error",
      );
    } finally {
      await page.close();
    }
  });

  it("a screenshot of every screen is written at 1366x768 and 1440x900", { skip }, () => {
    const expected = new Set<string>();
    for (const viewport of VIEWPORTS) {
      for (const hash of Object.keys(SCREEN_MARKERS)) {
        expected.add(join(BROWSER_SHOTS_DIR, `${viewport.width}-${screenName(hash)}.png`));
      }
    }
    const failures: string[] = [];
    for (const observation of observations) {
      if (!expected.has(observation.shotFile)) {
        failures.push(`${observation.hash}: unexpected screenshot path ${observation.shotFile}`);
      }
      if (!existsSync(observation.shotFile)) {
        failures.push(`${observation.hash}: missing screenshot ${observation.shotFile}`);
        continue;
      }
      if (statSync(observation.shotFile).size === 0) {
        failures.push(`${observation.hash}: empty screenshot ${observation.shotFile}`);
      }
      if (
        observation.shotFile !==
        join(BROWSER_SHOTS_DIR, `${observation.viewport.width}-${screenName(observation.hash)}.png`)
      ) {
        failures.push(`${observation.hash}: screenshot is not named by its width`);
      }
    }
    const written = new Set(observations.map((observation) => observation.shotFile));
    for (const file of expected) {
      if (!existsSync(file)) failures.push(`missing screenshot ${file}`);
      if (!written.has(file)) failures.push(`no screen wrote ${file}`);
    }
    assert.deepEqual(failures, [], failures.join("\n"));
  });

  it("the Docker image and package.json pin the same Playwright version", () => {
    const packageJson = JSON.parse(readFileSync(new URL("../../package.json", import.meta.url), "utf8")) as {
      devDependencies?: Record<string, string>;
    };
    const dockerfile = readFileSync(new URL("../../docker/Dockerfile", import.meta.url), "utf8");
    const packageVersion = packageJson.devDependencies?.playwright ?? "";
    assert.notEqual(packageVersion, "", "package.json declares playwright as a devDependency");
    assert.match(packageVersion, /^\d+\.\d+\.\d+$/u, "playwright is pinned to an exact version (no caret)");
    const match = /^ARG\s+PLAYWRIGHT_VERSION=([^\s#]+)/mu.exec(dockerfile);
    assert.ok(match !== null, "docker/Dockerfile declares ARG PLAYWRIGHT_VERSION");
    assert.equal(match?.[1], packageVersion, "the Docker image and package.json pin the same Playwright version");
    assert.equal(packageVersion, "1.66.1");
  });
});
