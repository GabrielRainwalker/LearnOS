/**
 * S-131 — pure configuration helpers: `auth.json` merge/masking, catalog merge
 * and the `settings.json` default model. No file is written here.
 */
import assert from "node:assert/strict";
import { describe, it } from "node:test";

import { keyHint, mergeAuth, mergeCatalog } from "../../web/config.ts";

describe("mergeAuth", () => {
  it("mergeAuth keeps other providers and oauth credentials", () => {
    const existing = {
      anthropic: { type: "oauth", access: "oauth-sentinel", refresh: "refresh-sentinel" },
      openai: { type: "api_key", key: "old-value-1111" },
      ollama: { type: "api_key", key: "ollama" },
    };

    const merged = mergeAuth(existing, "openai", "novo-valor-2222");

    assert.deepEqual(merged["anthropic"], { type: "oauth", access: "oauth-sentinel", refresh: "refresh-sentinel" });
    assert.deepEqual(merged["ollama"], { type: "api_key", key: "ollama" });
    assert.deepEqual(merged["openai"], { type: "api_key", key: "novo-valor-2222" });
    assert.deepEqual(existing["openai"], { type: "api_key", key: "old-value-1111" }, "the input object is not mutated");
  });

  it("mergeAuth with null removes only that provider", () => {
    const existing = {
      anthropic: { type: "oauth", access: "oauth-sentinel" },
      openai: { type: "api_key", key: "old-value-1111" },
    };

    const merged = mergeAuth(existing, "openai", null);

    assert.deepEqual(merged, { anthropic: { type: "oauth", access: "oauth-sentinel" } });
    assert.deepEqual(Object.keys(existing).sort(), ["anthropic", "openai"], "the input object is not mutated");
  });
});

describe("keyHint", () => {
  it("keyHint shows only the last four characters", () => {
    assert.equal(keyHint("valor-falso-de-teste-4417"), "…4417");
    assert.equal(keyHint("12345678"), "…5678");
    assert.equal(keyHint("1234567"), "…");
  });
});

describe("mergeCatalog", () => {
  it("mergeCatalog lists the same model id once per provider", () => {
    const rpcModels = [
      {
        provider: "moonshot",
        id: "kimi-k3",
        name: "Kimi K3",
        reasoning: true,
        input: ["text", "image"],
      },
      {
        provider: "openrouter",
        id: "kimi-k3",
        name: "Kimi K3 via OpenRouter",
        reasoning: true,
        input: ["text"],
      },
    ];
    const catalog = [
      { provider: "moonshot", id: "kimi-k3", name: "Kimi K3 (catalog)" },
      { provider: "moonshot", id: "kimi-k2", name: "Kimi K2" },
    ];
    const userModels = {
      providers: {
        moonshot: { name: "Moonshot AI", models: [{ id: "kimi-k3" }, { id: "kimi-k2" }] },
        local: { name: "Local", models: [{ id: "qwen3" }] },
      },
    };

    const view = mergeCatalog(rpcModels, catalog, userModels);

    const kimi = view.models.filter((model) => model.id === "kimi-k3");
    assert.deepEqual(
      kimi.map((model) => model.provider),
      ["moonshot", "openrouter"],
      "one entry per provider, never a duplicate for the same provider",
    );
    assert.deepEqual(
      view.models.filter((model) => model.provider === "moonshot").map((model) => model.id),
      ["kimi-k2", "kimi-k3"],
    );
    assert.deepEqual(
      view.providers.map((provider) => provider.id),
      ["local", "moonshot", "openrouter"],
    );
    assert.equal(view.models.find((model) => model.provider === "local")?.id, "qwen3");
  });
});
