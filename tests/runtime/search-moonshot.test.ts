/**
 * S-162 — the Moonshot Formula API adapter and the link checker.
 *
 * The tests pin the documented order (tools, chat, fibers, final chat), the
 * verbatim copy of `name` and `arguments`, the encrypted fiber result passed
 * back unchanged, both loop limits, the budget/ledger task and the rule that a
 * dead link never becomes a candidate. `fetch` is always injected.
 */
import assert from "node:assert/strict";
import { describe, it } from "node:test";

const SEARCH_URL = new URL("../../extensions/learning-os/search-moonshot.ts", import.meta.url).href;
const LINK_URL = new URL("../../extensions/learning-os/link-check.ts", import.meta.url).href;
const FINDER_URL = new URL("../../extensions/learning-os/source-finder.ts", import.meta.url).href;

interface FoundSource {
  title: string;
  author?: string;
  locator?: string;
  url?: string;
  why: string;
}

interface Usage {
  input?: number;
  output?: number;
  cacheRead?: number;
  cacheWrite?: number;
  totalTokens?: number;
  cost?: { total?: number };
  note?: string;
}

interface LinkStatus {
  url: string;
  ok: boolean;
  finalUrl?: string;
  reason?: string;
}

interface AdapterModule {
  moonshotSearchAdapter(deps: {
    fetch: typeof fetch;
    baseUrl: string;
    apiKey: () => Promise<string | undefined>;
    modelId: string;
    record: (usage: { fibers: number; usage: Usage }) => void;
    beforeFiber?: () => void;
    recordChat?: (usage: Usage) => void;
    onDropped?: (dropped: readonly LinkStatus[]) => void;
  }): (subject: string, ctx: { profileId?: string; exclude: readonly FoundSource[] }) => Promise<FoundSource[]>;
}

interface LinkModule {
  checkLink(url: string, deps: { fetch: typeof fetch; timeoutMs?: number }): Promise<LinkStatus>;
  filterLiveLinks(
    found: readonly FoundSource[],
    deps: { fetch: typeof fetch },
  ): Promise<{ live: FoundSource[]; dropped: LinkStatus[] }>;
}

interface FinderModule {
  searchFinder(
    rt: unknown,
    ctx: unknown,
    options?: { fetch?: typeof fetch },
  ): {
    find(subject: string, ctx: { exclude: readonly FoundSource[] }): Promise<FoundSource[]>;
  };
}

let searchModule: Promise<AdapterModule> | undefined;
let linkModule: Promise<LinkModule> | undefined;

function loadSearch(): Promise<AdapterModule> {
  searchModule ??= import(SEARCH_URL) as Promise<AdapterModule>;
  return searchModule;
}

function loadLink(): Promise<LinkModule> {
  linkModule ??= import(LINK_URL) as Promise<LinkModule>;
  return linkModule;
}

const SENTINEL_VALUE = "fake-provider-value";
const TOOL = {
  type: "function",
  function: {
    name: "web_search",
    description: "Search the web",
    parameters: { type: "object", properties: { query: { type: "string" } }, required: ["query"] },
  },
};
const FINAL_ANSWER = JSON.stringify([
  { title: "Cristalografia", url: "https://example.org/cristalografia.pdf", why: "capítulo inicial" },
]);

type Call = { method: string; url: string; body: unknown };

interface Network {
  fetch: typeof fetch;
  calls: Call[];
}

function network(handler: (method: string, url: string, body: unknown) => Response | Promise<Response>): Network {
  const calls: Call[] = [];
  const impl = (async (input: string | URL | Request, init?: RequestInit) => {
    const url = String(input);
    const method = init?.method ?? "GET";
    const body = typeof init?.body === "string" ? JSON.parse(init.body) : undefined;
    calls.push({ method, url, body });
    return handler(method, url, body);
  }) as typeof fetch;
  return { fetch: impl, calls };
}

function json(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json" },
  });
}

function chatWithCalls(calls: { id: string; name: string; arguments: string }[]): Response {
  return json({
    choices: [
      {
        message: {
          role: "assistant",
          content: "",
          tool_calls: calls.map((call) => ({ id: call.id, type: "function", function: call })),
        },
      },
    ],
  });
}

function finalChat(content: string): Response {
  return json({ choices: [{ message: { role: "assistant", content } }] });
}

function fiberSucceeded(output: string, usage?: unknown): Response {
  return json({ status: "succeeded", context: { encrypted_output: output }, ...(usage ? { usage } : {}) });
}

function adapterFor(
  networkImpl: Network,
  overrides: Partial<{
    record: (usage: { fibers: number; usage: Usage }) => void;
    beforeFiber: () => void;
    recordChat: (usage: Usage) => void;
    onDropped: (dropped: readonly LinkStatus[]) => void;
  }> = {},
): Promise<(subject: string, ctx: { exclude: readonly FoundSource[] }) => Promise<FoundSource[]>> {
  return loadSearch().then(({ moonshotSearchAdapter }) =>
    moonshotSearchAdapter({
      fetch: networkImpl.fetch,
      baseUrl: "https://api.moonshot.ai/v1",
      apiKey: async () => SENTINEL_VALUE,
      modelId: "kimi-k3",
      record: overrides.record ?? (() => {}),
      ...(overrides.beforeFiber ? { beforeFiber: overrides.beforeFiber } : {}),
      ...(overrides.recordChat ? { recordChat: overrides.recordChat } : {}),
      ...(overrides.onDropped ? { onDropped: overrides.onDropped } : {}),
    }),
  );
}

describe("S-162 — Moonshot web search", () => {
  it("runs tools, fibers and the final answer in the documented order", async () => {
    const calls = [{ id: "web_search:0", name: "web_search", arguments: '{"query":"cristalografia"}' }];
    let chat = 0;
    const net = network((method, url) => {
      if (method === "GET" && url.endsWith("/formulas/moonshot/web-search:latest/tools")) {
        return json({ tools: [TOOL] });
      }
      if (method === "POST" && url.endsWith("/chat/completions")) {
        chat += 1;
        return chat === 1 ? chatWithCalls(calls) : finalChat(FINAL_ANSWER);
      }
      if (method === "POST" && url.endsWith("/formulas/moonshot/web-search:latest/fibers")) {
        return fiberSucceeded("----MOONSHOT ENCRYPTED----");
      }
      if (method === "HEAD") return new Response(null, { status: 200 });
      throw new Error(`unexpected request ${method} ${url}`);
    });

    const adapter = await adapterFor(net);
    const found = await adapter("cristalografia", { exclude: [] });

    assert.deepEqual(
      net.calls.slice(0, 4).map((call) => `${call.method} ${call.url}`),
      [
        "GET https://api.moonshot.ai/v1/formulas/moonshot/web-search:latest/tools",
        "POST https://api.moonshot.ai/v1/chat/completions",
        "POST https://api.moonshot.ai/v1/formulas/moonshot/web-search:latest/fibers",
        "POST https://api.moonshot.ai/v1/chat/completions",
      ],
    );
    assert.equal(net.calls[4]?.method, "HEAD", "the returned link is checked after the final answer");
    assert.equal(found.length, 1);
    assert.equal(found[0]?.url, "https://example.org/cristalografia.pdf");
  });

  it("copies the tool call name and arguments verbatim into the fiber", async () => {
    const rawArguments = ' { "query" : "redes   cúbicas" } ';
    let chat = 0;
    const net = network((method, url) => {
      if (method === "GET") return json({ tools: [TOOL] });
      if (url.endsWith("/chat/completions")) {
        chat += 1;
        return chat === 1
          ? chatWithCalls([{ id: "call-1", name: "web_search", arguments: rawArguments }])
          : finalChat("[]");
      }
      if (url.endsWith("/fibers")) return fiberSucceeded("encrypted");
      return new Response(null, { status: 200 });
    });

    const adapter = await adapterFor(net);
    await adapter("redes", { exclude: [] });

    const fiber = net.calls.find((call) => call.url.endsWith("/fibers"));
    assert.ok(fiber);
    assert.deepEqual(fiber.body, { name: "web_search", arguments: rawArguments });
  });

  it("passes encrypted_output back to the model unchanged", async () => {
    const encrypted = "----MOONSHOT ENCRYPTED BEGIN----abc+/=----MOONSHOT ENCRYPTED END----";
    let chat = 0;
    const net = network((method, url) => {
      if (method === "GET") return json({ tools: [TOOL] });
      if (url.endsWith("/chat/completions")) {
        chat += 1;
        return chat === 1
          ? chatWithCalls([{ id: "web_search:9", name: "web_search", arguments: '{"query":"x"}' }])
          : finalChat("[]");
      }
      if (url.endsWith("/fibers")) return fiberSucceeded(encrypted);
      throw new Error("unexpected");
    });

    const adapter = await adapterFor(net);
    await adapter("x", { exclude: [] });

    const secondChat = net.calls.filter((call) => call.url.endsWith("/chat/completions"))[1];
    assert.ok(secondChat);
    const messages = (secondChat.body as { messages: Record<string, unknown>[] }).messages;
    const toolMessage = messages.find((message) => message["role"] === "tool");
    assert.ok(toolMessage);
    assert.equal(toolMessage["content"], encrypted);
    assert.equal(toolMessage["tool_call_id"], "web_search:9");
  });

  it("stops after four rounds or six fibers", async () => {
    let chat = 0;
    const net = network((method, url) => {
      if (method === "GET") return json({ tools: [TOOL] });
      if (url.endsWith("/chat/completions")) {
        chat += 1;
        return chatWithCalls([{ id: `call-${chat}`, name: "web_search", arguments: `{"query":"r${chat}"}` }]);
      }
      if (url.endsWith("/fibers")) return fiberSucceeded("encrypted");
      throw new Error("unexpected");
    });

    const adapter = await adapterFor(net);
    const found = await adapter("limites", { exclude: [] });

    assert.deepEqual(found, [], "no final answer before the round limit");
    assert.equal(net.calls.filter((call) => call.url.endsWith("/chat/completions")).length, 4);
    assert.equal(net.calls.filter((call) => call.url.endsWith("/fibers")).length, 4);

    let chats = 0;
    const six = network((method, url) => {
      if (method === "GET") return json({ tools: [TOOL] });
      if (url.endsWith("/chat/completions")) {
        chats += 1;
        return chatWithCalls(
          [0, 1, 2].map((index) => ({
            id: `c${chats}-${index}`,
            name: "web_search",
            arguments: `{"query":"q${chats}-${index}"}`,
          })),
        );
      }
      if (url.endsWith("/fibers")) return fiberSucceeded("encrypted");
      throw new Error("unexpected");
    });

    const adapter2 = await adapterFor(six);
    await adapter2("limites", { exclude: [] });
    assert.equal(six.calls.filter((call) => call.url.endsWith("/fibers")).length, 6);
  });

  it("each fiber is budget-checked and recorded as web_search", async () => {
    const finderModule = (await import(FINDER_URL)) as FinderModule;
    const records: Record<string, unknown>[] = [];
    const events: Record<string, unknown>[] = [];
    const usages: Usage[] = [];
    let chats = 0;
    let fiberCalls = 0;
    let before = 0;

    const store = {
      getBudgetLimits: () => ({ sessionUsd: 1, monthUsd: 10 }),
      usageTotals: () => ({
        requests: records.length,
        inputTokens: 0,
        outputTokens: 0,
        costUsd: records.reduce((sum, record) => sum + Number(record["costUsd"] ?? 0), 0),
        unpricedRequests: 0,
      }),
      recordModelUsage: (record: Record<string, unknown>) => {
        records.push(record);
      },
      appendBudgetEvent: (event: Record<string, unknown>) => {
        events.push(event);
      },
    };
    const model = {
      provider: "moonshot",
      id: "kimi-k3",
      baseUrl: "https://api.moonshot.ai/v1",
      compat: { webSearch: true },
      cost: { input: 1, output: 2, cacheRead: 0, cacheWrite: 0 },
    };

    const net = network((method, url) => {
      if (method === "GET") return json({ tools: [TOOL] });
      if (url.endsWith("/chat/completions")) {
        chats += 1;
        return chats === 1
          ? chatWithCalls([
              { id: "web_search:0", name: "web_search", arguments: '{"query":"a"}' },
              { id: "web_search:1", name: "web_search", arguments: '{"query":"b"}' },
            ])
          : finalChat("[]");
      }
      if (url.endsWith("/fibers")) {
        fiberCalls += 1;
        return fiberSucceeded("encrypted", { input: 10, output: 2, cost: { total: 0.5 } });
      }
      throw new Error("unexpected");
    });

    const adapter = await adapterFor(net, {
      record: (entry) => {
        usages.push(entry.usage);
      },
      beforeFiber: () => {
        before += 1;
      },
    });
    await adapter("orçamento", { exclude: [] });

    assert.equal(before, 2, "the budget gate runs before each fiber");
    assert.equal(usages.length, 2);
    assert.equal(usages[0]?.cost?.total, 0.5);

    // Now the ledger path, through `searchFinder`, refuses the second fiber.
    const ledgerStore = {
      ...store,
      getBudgetLimits: () => ({ sessionUsd: 1, monthUsd: 10 }),
      usageTotals: () => ({
        requests: records.length,
        inputTokens: 0,
        outputTokens: 0,
        costUsd: records.reduce((sum, record) => sum + Number(record["costUsd"] ?? 0), 0),
        unpricedRequests: 0,
      }),
      recordModelUsage: (record: Record<string, unknown>) => {
        records.push(record);
      },
      appendBudgetEvent: (event: Record<string, unknown>) => {
        events.push(event);
      },
    };
    records.length = 0;
    events.length = 0;
    let ledgerChats = 0;
    let ledgerFibers = 0;
    const ledgerNet = network((method, url) => {
      if (method === "GET") return json({ tools: [TOOL] });
      if (url.endsWith("/chat/completions")) {
        ledgerChats += 1;
        return ledgerChats === 1
          ? chatWithCalls([
              { id: "web_search:0", name: "web_search", arguments: '{"query":"a"}' },
              { id: "web_search:1", name: "web_search", arguments: '{"query":"b"}' },
            ])
          : finalChat("[]");
      }
      if (url.endsWith("/fibers")) {
        ledgerFibers += 1;
        return fiberSucceeded("encrypted", { cost: { total: 5 } });
      }
      throw new Error("unexpected");
    });
    const finder = finderModule.searchFinder(
      { store: ledgerStore, session: null },
      { model, modelRegistry: { getApiKeyForProvider: async () => SENTINEL_VALUE }, ui: { notify: () => {} } },
      { fetch: ledgerNet.fetch },
    );

    await assert.rejects(finder.find("orçamento", { exclude: [] }), /limite de gasto/);
    assert.equal(ledgerFibers, 1, "the second fiber never runs after the budget is spent");
    assert.equal(records.length, 2, "one chat row and one fiber row");
    assert.deepEqual(
      records.map((record) => record["task"]),
      ["web_search", "web_search"],
    );
    assert.equal(records[1]?.["costUsd"], 5);
    assert.match(String(events[0]?.["detail"] ?? ""), /task=web_search/);
    assert.equal(fiberCalls, 2);
  });

  it("checkLink accepts 2xx and 3xx over https and drops the rest", async () => {
    const { checkLink } = await loadLink();

    const ok = network((_method, url) => {
      if (url === "https://example.org/ok") return new Response(null, { status: 204 });
      throw new Error("unexpected");
    });
    assert.deepEqual(await checkLink("https://example.org/ok", { fetch: ok.fetch }), {
      url: "https://example.org/ok",
      ok: true,
      finalUrl: "https://example.org/ok",
    });

    const redirected = network((_method, url) => {
      if (url === "https://example.org/a") {
        return new Response(null, { status: 302, headers: { location: "/b" } });
      }
      if (url === "https://example.org/b") return new Response(null, { status: 200 });
      throw new Error("unexpected");
    });
    assert.deepEqual(await checkLink("https://example.org/a", { fetch: redirected.fetch }), {
      url: "https://example.org/a",
      ok: true,
      finalUrl: "https://example.org/b",
    });

    const fallback = network((method, url) => {
      if (method === "HEAD") return new Response(null, { status: 405 });
      if (url === "https://example.org/range") return new Response(null, { status: 206 });
      throw new Error("unexpected");
    });
    assert.equal((await checkLink("https://example.org/range", { fetch: fallback.fetch })).ok, true);

    const notHttps = network(() => {
      throw new Error("must not be called");
    });
    const insecure = await checkLink("http://example.org/a", { fetch: notHttps.fetch });
    assert.equal(insecure.ok, false);
    assert.equal(insecure.reason, "not_https");
    assert.equal(notHttps.calls.length, 0);

    const missing = network(() => new Response(null, { status: 404 }));
    const gone = await checkLink("https://example.org/gone", { fetch: missing.fetch });
    assert.equal(gone.ok, false);
    assert.equal(gone.reason, "status");

    const loop = network((_method, url) => {
      const step = Number(new URL(url).pathname.slice(2));
      return new Response(null, { status: 302, headers: { location: `/r${step + 1}` } });
    });
    const long = await checkLink("https://example.org/r0", { fetch: loop.fetch });
    assert.equal(long.ok, false);
    assert.equal(long.reason, "too_many_redirects");

    const stalled = network(() => new Promise<Response>(() => {}));
    const timed = await checkLink("https://example.org/slow", { fetch: stalled.fetch, timeoutMs: 10 });
    assert.equal(timed.ok, false);
    assert.equal(timed.reason, "timeout");

    const broken = network(() => {
      throw new TypeError("connection refused");
    });
    const offline = await checkLink("https://example.org/offline", { fetch: broken.fetch });
    assert.equal(offline.ok, false);
    assert.equal(offline.reason, "network");
  });

  it("dead links are dropped and counted before candidates are stored", async () => {
    const droppedLinks: LinkStatus[] = [];
    const net = network((method, url) => {
      if (method === "GET" && url.endsWith("/formulas/moonshot/web-search:latest/tools")) {
        return json({ tools: [TOOL] });
      }
      if (url.endsWith("/chat/completions")) {
        return finalChat(
          JSON.stringify([
            { title: "Viva", url: "https://example.org/live", why: "abre" },
            { title: "Morta", url: "https://example.org/dead", why: "não abre" },
            { title: "Livro", why: "sem URL" },
          ]),
        );
      }
      if (method === "HEAD" && url === "https://example.org/live") return new Response(null, { status: 200 });
      if (method === "HEAD" || method === "GET") return new Response(null, { status: 404 });
      throw new Error(`unexpected ${method} ${url}`);
    });

    const adapter = await adapterFor(net, {
      onDropped: (dropped) => {
        droppedLinks.push(...dropped);
      },
    });
    const found = await adapter("links", { exclude: [] });

    assert.deepEqual(
      found.map((source) => source.title),
      ["Viva", "Livro"],
      "only live links and book suggestions remain",
    );
    assert.equal(droppedLinks.length, 1);
    assert.equal(droppedLinks[0]?.url, "https://example.org/dead");
    assert.equal(droppedLinks[0]?.reason, "status");
  });
});
