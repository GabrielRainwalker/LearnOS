/**
 * S-181 — every helper call carries a time limit, progress and cancellation.
 *
 * The wrapper is imported dynamically: `extensions/` is type-checked by the Pi
 * side, and the test only needs the runtime shape. The last test reads the
 * extension tree, so a new helper cannot quietly call the registry directly.
 */
import assert from "node:assert/strict";
import { mkdtempSync, readdirSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, before, beforeEach, describe, it } from "node:test";
import { fileURLToPath } from "node:url";

interface HelperModule {
  completeWithLimits(ctx: unknown, model: unknown, request: unknown, opts: Record<string, unknown>): Promise<unknown>;
  HelperTimeout: new (timeoutMs: number) => Error;
  HelperCancelled: new () => Error;
  requestHelperCancel(): void;
  resetHelperCancel(): void;
  helperTimeoutMs(env: Readonly<Record<string, string | undefined>>, override?: number, kind?: string): number;
  DEFAULT_HELPER_TIMEOUT_MS: number;
}

const HELPER_URL = new URL("../../extensions/learning-os/helper-call.ts", import.meta.url).href;
/** S-193 — a real filesystem path; `.pathname` would be `C:\C:\…%20…` on Windows. */
const EXTENSIONS_DIR = fileURLToPath(new URL("../../extensions/", import.meta.url));

let cached: Promise<HelperModule> | null = null;

function loadHelper(): Promise<HelperModule> {
  if (cached === null) cached = import(HELPER_URL) as Promise<HelperModule>;
  return cached;
}

const REQUEST = { messages: [{ role: "user", content: "gere algo", timestamp: 0 }] };

function fakeContext(
  complete: (model: unknown, request: unknown, options?: unknown) => Promise<unknown>,
  statuses: (string | undefined)[],
): unknown {
  return {
    modelRegistry: { complete },
    signal: undefined,
    ui: {
      setStatus(key: string, text: string | undefined): void {
        assert.equal(key, "learning-os");
        statuses.push(text);
      },
    },
  };
}

function message(text: string): unknown {
  return {
    role: "assistant",
    content: [{ type: "text", text }],
    usage: { input: 1, output: 1, cacheRead: 0, cacheWrite: 0 },
  };
}

function extensionFiles(dir: string): string[] {
  const files: string[] = [];
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const path = join(dir, entry.name);
    if (entry.isDirectory()) files.push(...extensionFiles(path));
    else if (entry.name.endsWith(".ts")) files.push(path);
  }
  return files;
}

describe("S-181 — helper calls have a limit, progress and cancellation", () => {
  let dataDir = "";

  before(() => {
    dataDir = mkdtempSync(join(tmpdir(), "learnos-s181-"));
    process.env["LEARNING_OS_DATA_DIR"] = dataDir;
  });

  after(() => {
    delete process.env["LEARNING_OS_DATA_DIR"];
    rmSync(dataDir, { recursive: true, force: true });
  });

  beforeEach(async () => {
    const helper = await loadHelper();
    helper.resetHelperCancel();
  });

  it("a call that passes the timeout becomes a visible refusal", async () => {
    const helper = await loadHelper();
    const statuses: (string | undefined)[] = [];
    const ctx = fakeContext(() => new Promise<never>(() => undefined), statuses);

    // A command reports the failure as a refusal instead of leaving the screen
    // silent, exactly as `completeText` in the helper commands does.
    const run = async (): Promise<{ refused?: string }> => {
      try {
        await helper.completeWithLimits(ctx, { provider: "fake", id: "slow" }, REQUEST, {
          label: "gerando itens",
          step: { n: 1, of: 1 },
          timeoutMs: 20,
        });
        return {};
      } catch (error) {
        return { refused: error instanceof Error ? error.message : String(error) };
      }
    };

    const outcome = await run();
    assert.match(outcome.refused ?? "", /a chamada ao modelo passou de 1 s/);
    assert.equal(statuses.at(-1), undefined, "the status is cleared even after a timeout");
  });

  it("status shows the label and step and is cleared at the end", async () => {
    const helper = await loadHelper();
    const statuses: (string | undefined)[] = [];
    const ctx = fakeContext(async () => message("pronto"), statuses);

    const result = await helper.completeWithLimits(ctx, { provider: "fake", id: "fast" }, REQUEST, {
      label: "gerando itens",
      step: { n: 2, of: 8 },
    });

    assert.deepEqual(result, message("pronto"));
    const shown = statuses.filter((text): text is string => typeof text === "string");
    assert.ok(shown.length > 0, "at least one status line was sent");
    assert.ok(
      shown.every((text) => text.includes("gerando itens")),
      "every line carries the label",
    );
    assert.ok(
      shown.some((text) => text.includes("chamada 2 de ~8")),
      "the line carries the step",
    );
    assert.ok(
      shown.every((text) => /\d+:\d{2}$/.test(text)),
      "the line carries the elapsed clock",
    );
    assert.equal(statuses.at(-1), undefined, "the status is cleared at the end");
  });

  it("cancel stops before the next call", async () => {
    const helper = await loadHelper();
    let calls = 0;
    const statuses: (string | undefined)[] = [];
    const ctx = fakeContext(async () => {
      calls += 1;
      return message("pronto");
    }, statuses);

    await helper.completeWithLimits(ctx, { provider: "fake", id: "fast" }, REQUEST, {
      label: "gerando itens",
      step: { n: 1, of: 2 },
    });
    helper.requestHelperCancel();

    await assert.rejects(
      helper.completeWithLimits(ctx, { provider: "fake", id: "fast" }, REQUEST, {
        label: "gerando itens",
        step: { n: 2, of: 2 },
      }),
      (error: unknown) => error instanceof helper.HelperCancelled,
    );
    assert.equal(calls, 1, "the cancelled call never reached the model");
  });

  it("generation calls get 600 s and solve calls 180 s unless the env overrides", async () => {
    const helper = await loadHelper();

    for (const kind of ["generate", "extract", "synthesis"]) {
      assert.equal(helper.helperTimeoutMs({}, undefined, kind), 600_000, `${kind} reads a whole chapter`);
    }
    for (const kind of ["solve", "classify", "rubric", "chapters"]) {
      assert.equal(helper.helperTimeoutMs({}, undefined, kind), 180_000, `${kind} answers from a short prompt`);
    }

    assert.equal(
      helper.helperTimeoutMs({ LEARNING_OS_HELPER_TIMEOUT_S: "42" }, undefined, "generate"),
      42_000,
      "the env overrides the generation limit",
    );
    assert.equal(
      helper.helperTimeoutMs({ LEARNING_OS_HELPER_TIMEOUT_S: "42" }, undefined, "solve"),
      42_000,
      "the env overrides the solve limit",
    );
    assert.equal(helper.helperTimeoutMs({}, 25, "generate"), 25, "an explicit per-call override still wins");
  });

  it("the timeout message tells how to raise the limit", async () => {
    const helper = await loadHelper();
    const statuses: (string | undefined)[] = [];
    const ctx = fakeContext(() => new Promise<never>(() => undefined), statuses);

    const timeoutOf = async (kind: string): Promise<Error> => {
      try {
        await helper.completeWithLimits(ctx, { provider: "fake", id: "slow" }, REQUEST, {
          label: "gerando itens",
          kind,
          timeoutMs: 20,
        });
        assert.fail(`the ${kind} call should have timed out`);
      } catch (error) {
        assert.ok(error instanceof Error, "the timeout is an error");
        return error;
      }
    };

    const generation = await timeoutOf("generate");
    assert.match(generation.message, /LEARNING_OS_HELPER_TIMEOUT_S/, "the message names the env variable");
    assert.match(generation.message, /--n/, "the generation message suggests fewer items");
    assert.match(generation.message, /capítulo|seção/, "the generation message suggests a smaller scope");

    const solve = await timeoutOf("solve");
    assert.match(solve.message, /LEARNING_OS_HELPER_TIMEOUT_S/, "every timeout says how to raise the limit");
  });

  it("no extension file calls modelRegistry.complete directly", async () => {
    const helper = await loadHelper();
    const root = EXTENSIONS_DIR;
    const offenders: string[] = [];
    for (const file of extensionFiles(root)) {
      if (file.endsWith("helper-call.ts")) continue;
      if (/\bmodelRegistry\.complete\s*\(/.test(readFileSync(file, "utf8"))) {
        offenders.push(file.slice(root.length));
      }
    }
    assert.deepEqual(offenders, [], "every helper call goes through completeWithLimits");
    assert.match(
      readFileSync(new URL("../../extensions/learning-os/helper-call.ts", import.meta.url), "utf8"),
      /modelRegistry\.complete\s*\(/,
      "the wrapper is the one place that calls the registry",
    );
    assert.equal(helper.DEFAULT_HELPER_TIMEOUT_MS, 180_000, "the default limit is 180 s");
    assert.equal(helper.helperTimeoutMs({ LEARNING_OS_HELPER_TIMEOUT_S: "12" }), 12_000);
    assert.equal(helper.helperTimeoutMs({}), 180_000);
  });
});
