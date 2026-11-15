/**
 * Regression: the `apiKey` of `examples/learner-workspace/models.json`.
 *
 * Pi 1.5 treats a bare `OPENCODE_GO_API_KEY` as a literal string, so the first
 * live runs sent `Authorization: Bearer OPENCODE_GO_API_KEY` and got
 * `401 Invalid credential`. The documented syntax is `$NAME` / `${NAME}`.
 *
 * - The static test always runs.
 * - The wire test needs Pi (`LEARNING_OS_RUNTIME_TESTS=1`). It uses a fake key and a
 *   loopback HTTP server: no external network, no real credential.
 */
import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, it } from "node:test";

import { loadPiRuntime } from "../runtime/stub-model.ts";

const RUNTIME = process.env.LEARNING_OS_RUNTIME_TESTS === "1";
const EXAMPLE = new URL("../../examples/learner-workspace/models.json", import.meta.url);
const FAKE_KEY = "fake-uat-key-0000";

interface ModelsFile {
  providers: Record<string, { apiKey?: string; baseUrl?: string } & Record<string, unknown>>;
}

function readExample(): ModelsFile {
  return JSON.parse(readFileSync(EXAMPLE, "utf8")) as ModelsFile;
}

interface CompletingRuntime {
  getModel(providerId: string, modelId: string): unknown;
  completeSimple(model: unknown, context: unknown, options: unknown): Promise<{ stopReason?: string }>;
}

describe("examples/learner-workspace/models.json — apiKey syntax", () => {
  it("every apiKey uses $NAME / ${NAME} interpolation or !command, never a bare env var name", () => {
    const providers = Object.entries(readExample().providers);
    assert.ok(providers.length > 0);
    for (const [id, provider] of providers) {
      if (provider.apiKey === undefined) continue;
      assert.match(
        provider.apiKey,
        /^(\$\{[A-Z][A-Z0-9_]*\}|\$[A-Z][A-Z0-9_]*|!.+)$/,
        `provider '${id}': apiKey '${provider.apiKey}' would be sent as a literal credential`,
      );
    }
  });

  it("Pi sends 'Bearer <value of the env var>' for opencode-go, never the variable name", {
    skip: !RUNTIME,
  }, async () => {
    const previous = process.env["OPENCODE_GO_API_KEY"];
    const seen: Array<string | undefined> = [];
    const server = createServer((request, response) => {
      seen.push(request.headers.authorization);
      request.resume();
      response.writeHead(401, { "content-type": "application/json" });
      response.end(JSON.stringify({ type: "authentication_error", message: "Invalid credential" }));
    });
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    const dir = mkdtempSync(join(tmpdir(), "uat-apikey-"));
    try {
      process.env["OPENCODE_GO_API_KEY"] = FAKE_KEY;
      const provider = readExample().providers["opencode-go"];
      assert.ok(provider, "the example has an opencode-go provider");
      const port = (server.address() as AddressInfo).port;
      writeFileSync(
        join(dir, "models.json"),
        JSON.stringify({ providers: { "opencode-go": { ...provider, baseUrl: `http://127.0.0.1:${port}/v1` } } }),
        "utf8",
      );

      const { pi } = await loadPiRuntime();
      const { ModelRuntime } = pi as unknown as {
        ModelRuntime: { create(options: Record<string, unknown>): Promise<CompletingRuntime> };
      };
      const runtime = await ModelRuntime.create({
        authPath: join(dir, "auth.json"),
        modelsPath: join(dir, "models.json"),
        refreshOnCreate: false,
      });
      const model = runtime.getModel("opencode-go", "glm-5.3-flash");
      assert.ok(model, "glm-5.3-flash is configured");
      await runtime.completeSimple(
        model,
        { systemPrompt: "x", messages: [{ role: "user", content: "hi", timestamp: Date.now() }] },
        {},
      );

      assert.deepEqual(seen, [`Bearer ${FAKE_KEY}`]);
    } finally {
      server.close();
      rmSync(dir, { recursive: true, force: true });
      if (previous === undefined) delete process.env["OPENCODE_GO_API_KEY"];
      else process.env["OPENCODE_GO_API_KEY"] = previous;
    }
  });
});
