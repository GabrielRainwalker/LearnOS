/**
 * S-155 runtime — `/sources` with the real evidence store and command, a fake
 * finder and a fake `fetch`. The web and the helper model never run here.
 *
 * The tests pin the ADR-017 §1–2 rules: a result is only a candidate until the
 * learner approves it, search exists only when the provider declares native web
 * search, a direct PDF is downloaded and imported only on approval, and a
 * rejected candidate never comes back for the same subject.
 */
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, it } from "node:test";

import { DEFAULT_LIMITS } from "../../src/core/budget.ts";
import { SqliteEvidenceStore } from "../../src/state/evidence-store.ts";
import { SqliteLearnerStore } from "../../src/state/learner-store.ts";
import { pdfBuffer } from "../fixtures/pdf/make-pdf.ts";

interface FoundSource {
  title: string;
  author?: string;
  locator?: string;
  url?: string;
  why: string;
}

interface SourceFinderLike {
  mode: "suggest" | "search";
  find(subject: string, ctx: { profileId?: string; exclude: readonly FoundSource[] }): Promise<FoundSource[]>;
}

interface CommandDefinition {
  description?: string;
  handler(args: string | undefined, ctx: unknown): Promise<void>;
}

interface Paths {
  profile: string;
  dir: string;
  learnerDb: string;
  evidenceDb: string;
  sourcesDir: string;
  figuresDir: string;
  notesDir: string;
  backupsDir: string;
  catalogDir: string;
}

interface FakeRuntime {
  pi: { registerCommand(name: string, definition: CommandDefinition): void };
  paths: Paths;
  store: SqliteLearnerStore;
  evidence: SqliteEvidenceStore;
  session: null;
  refreshUi(): void;
}

interface FinderCall {
  subject: string;
  ctx: { profileId?: string; exclude: readonly FoundSource[] };
}

interface FinderStub {
  readonly finder: SourceFinderLike;
  readonly calls: FinderCall[];
}

interface StubContext {
  readonly notifications: string[];
  readonly ctx: unknown;
}

function withTempDir(run: (dir: string) => Promise<void>): Promise<void> {
  const dir = mkdtempSync(join(tmpdir(), "learnos-s155-runtime-"));
  return run(dir).finally(() => rmSync(dir, { recursive: true, force: true }));
}

function openRuntime(dir: string): FakeRuntime {
  return {
    pi: { registerCommand: () => {} },
    paths: {
      profile: "default",
      dir,
      learnerDb: join(dir, "learner.sqlite"),
      evidenceDb: join(dir, "evidence.sqlite"),
      sourcesDir: join(dir, "sources"),
      figuresDir: join(dir, "figures"),
      notesDir: join(dir, "notes"),
      backupsDir: join(dir, "backups"),
      catalogDir: join(dir, "catalog"),
    },
    store: new SqliteLearnerStore(join(dir, "learner.sqlite")),
    evidence: new SqliteEvidenceStore(join(dir, "evidence.sqlite")),
    session: null,
    refreshUi: () => {},
  };
}

function stubContext(webSearch = false): StubContext {
  const notifications: string[] = [];
  const model = {
    provider: "stub",
    id: "source-finder",
    api: "stub-source",
    name: "Stub source finder",
    cost: { input: 1, output: 2, cacheRead: 0, cacheWrite: 0 },
    ...(webSearch ? { compat: { webSearch: true } } : {}),
  };
  const ctx = {
    hasUI: true,
    cwd: process.cwd(),
    model,
    ui: {
      setStatus: () => {},
      setWidget: () => {},
      notify: (message: string) => {
        notifications.push(message);
      },
      confirm: async () => true,
    },
    modelRegistry: {
      find: () => model,
      async complete() {
        throw new Error("this test injects a finder and never calls the helper model");
      },
    },
  };
  return { notifications, ctx };
}

function finderStub(mode: "suggest" | "search", results: readonly FoundSource[]): FinderStub {
  const calls: FinderCall[] = [];
  return {
    calls,
    finder: {
      mode,
      async find(subject, ctx) {
        calls.push({ subject, ctx: structuredClone({ ...ctx }) });
        return results.map((source) => ({ ...source }));
      },
    },
  };
}

type FetchCall = { url: string };

function fakeFetch(handler: (url: string) => Response | Promise<Response>): {
  fetch: typeof globalThis.fetch;
  calls: FetchCall[];
} {
  const calls: FetchCall[] = [];
  const implementation = (async (input: string | URL | Request) => {
    const url = String(input);
    calls.push({ url });
    return handler(url);
  }) as typeof globalThis.fetch;
  return { fetch: implementation, calls };
}

async function run(
  rt: FakeRuntime,
  stub: StubContext,
  dependencies: { finders?: Partial<Record<"suggest" | "search", SourceFinderLike>>; fetch?: typeof fetch },
  args: string,
): Promise<void> {
  let registered: CommandDefinition | undefined;
  rt.pi.registerCommand = (_name, definition) => {
    registered = definition;
  };
  const url = new URL("../../extensions/learning-os/commands/sources/sources.ts", import.meta.url).href;
  const module = (await import(url)) as {
    register(runtime: unknown, deps?: unknown): void;
    isDirectPdfUrl(url: string | undefined): boolean;
  };
  module.register(rt, dependencies);
  assert.ok(registered, "the sources command was registered");
  await registered.handler(args, stub.ctx);
}

function seedCandidate(
  rt: FakeRuntime,
  overrides: Partial<Parameters<SqliteEvidenceStore["addSourceCandidates"]>[0][number]> = {},
) {
  const [candidate] = rt.evidence.addSourceCandidates([
    {
      subject: "estruturas cristalinas",
      mode: "search",
      title: "Cristalografia",
      author: "Cullity",
      locator: "cap. 2",
      url: "https://example.org/cristalografia.pdf",
      ...overrides,
    },
  ]);
  assert.ok(candidate, "the candidate was stored");
  return candidate;
}

describe("S-155 runtime — source candidates", () => {
  it("suggest stores proposed candidates and imports nothing", async () => {
    await withTempDir(async (dir) => {
      const rt = openRuntime(dir);
      const stub = stubContext();
      const finder = finderStub("suggest", [
        {
          title: "Elements of X-ray Diffraction",
          author: "B. D. Cullity",
          locator: "cap. 1-3",
          url: "https://example.org/cullity.pdf",
          why: "base do assunto",
        },
        { title: "Introdução à Cristalografia", why: "leitura curta" },
      ]);
      const network = fakeFetch(() => {
        throw new Error("nothing may be downloaded here");
      });
      try {
        await run(
          rt,
          stub,
          { finders: { suggest: finder.finder }, fetch: network.fetch },
          "find estruturas cristalinas",
        );

        const candidates = rt.evidence.listSourceCandidates();
        assert.equal(candidates.length, 2);
        assert.deepEqual(
          candidates.map((candidate) => candidate.status),
          ["proposed", "proposed"],
        );
        assert.equal(candidates[0]?.subject, "estruturas cristalinas");
        assert.equal(candidates[0]?.mode, "suggest");
        assert.equal(candidates.find((candidate) => candidate.title === "Introdução à Cristalografia")?.url, undefined);
        assert.deepEqual(rt.evidence.listSources(), [], "no source enters the corpus before approval");
        assert.equal(network.calls.length, 0, "suggest never touches the web");
        assert.match(stub.notifications.at(-1) ?? "", /2 candidato\(s\) proposto\(s\)/);
      } finally {
        rt.store.close();
        rt.evidence.close();
      }
    });
  });

  it("search refuses when the provider does not declare web search", async () => {
    await withTempDir(async (dir) => {
      const rt = openRuntime(dir);
      const stub = stubContext(false);
      const finder = finderStub("search", [{ title: "Nunca", why: "não deveria ser chamado" }]);
      try {
        await run(rt, stub, { finders: { search: finder.finder } }, "find cristalografia --mode search");

        assert.equal(finder.calls.length, 0, "the finder is not called without the flag");
        assert.deepEqual(rt.evidence.listSourceCandidates(), []);
        const notice = stub.notifications.at(-1) ?? "";
        assert.match(notice, /busca na web indisponível/);
        assert.match(notice, /compat\.webSearch/);
        assert.match(notice, /--mode suggest/);
      } finally {
        rt.store.close();
        rt.evidence.close();
      }
    });
  });

  it("search refuses when the provider has no adapter even with the flag", async () => {
    await withTempDir(async (dir) => {
      const rt = openRuntime(dir);
      const stub = stubContext(true);
      const network = fakeFetch(() => {
        throw new Error("a refused search must not open a connection");
      });
      try {
        await run(rt, stub, { fetch: network.fetch }, "find cristalografia --mode search");

        assert.deepEqual(rt.evidence.listSourceCandidates(), []);
        assert.equal(network.calls.length, 0, "no adapter means no request");
        const notice = stub.notifications.at(-1) ?? "";
        assert.match(notice, /web_search_unavailable/);
        assert.match(notice, /busca na web indisponível/);
        assert.match(notice, /não tem adaptador de busca/);
        assert.match(notice, /--mode suggest/);
      } finally {
        rt.store.close();
        rt.evidence.close();
      }
    });
  });

  it("approving a direct PDF downloads and imports it with provenance", async () => {
    await withTempDir(async (dir) => {
      const rt = openRuntime(dir);
      const stub = stubContext();
      const candidate = seedCandidate(rt);
      const bytes = pdfBuffer([["Rede cubica."], ["Lei de Bragg."]]);
      const network = fakeFetch(
        () =>
          new Response(bytes, {
            status: 200,
            headers: {
              "content-type": "application/pdf",
              "content-length": String(bytes.byteLength),
            },
          }),
      );
      try {
        await run(rt, stub, { fetch: network.fetch }, `approve ${candidate.candidateId}`);

        assert.equal(network.calls.length, 1, "exactly the approved URL is fetched");
        assert.equal(network.calls[0]?.url, "https://example.org/cristalografia.pdf");
        const decided = rt.evidence.getSourceCandidate(candidate.candidateId);
        assert.equal(decided?.status, "approved");
        assert.ok(decided?.decidedAt);

        const sources = rt.evidence.listSources();
        assert.equal(sources.length, 1, "the PDF became a source");
        const source = sources[0];
        assert.ok(source);
        assert.equal(source.sourceId, "cristalografia");
        assert.equal(source.title, "Cristalografia");
        assert.match(source.origin ?? "", /found_by: search/);
        assert.match(source.origin ?? "", /https:\/\/example\.org\/cristalografia\.pdf/);
        assert.ok(rt.evidence.listBlocks(source.sourceId).length > 0, "the source has verbatim blocks");
        assert.match(stub.notifications.at(-1) ?? "", /aprovado e importado/);
      } finally {
        rt.store.close();
        rt.evidence.close();
      }
    });
  });

  it("approving a non-PDF candidate marks it as a reading-list entry", async () => {
    await withTempDir(async (dir) => {
      const rt = openRuntime(dir);
      const stub = stubContext();
      const candidate = seedCandidate(rt, {
        title: "Página sobre redes",
        url: "https://example.org/pagina",
      });
      const network = fakeFetch(() => {
        throw new Error("a reading-list entry must not be downloaded");
      });
      try {
        await run(rt, stub, { fetch: network.fetch }, `approve ${candidate.candidateId}`);

        assert.equal(network.calls.length, 0);
        assert.equal(rt.evidence.getSourceCandidate(candidate.candidateId)?.status, "approved");
        assert.deepEqual(rt.evidence.listSources(), []);
        assert.match(stub.notifications.at(-1) ?? "", /lista de leitura/);
      } finally {
        rt.store.close();
        rt.evidence.close();
      }
    });
  });

  it("a rejected candidate is not proposed again for the same subject", async () => {
    await withTempDir(async (dir) => {
      const rt = openRuntime(dir);
      const stub = stubContext();
      const repeated: FoundSource = {
        title: "Cristalografia",
        author: "Cullity",
        locator: "cap. 2",
        url: "https://example.org/cristalografia.pdf",
        why: "já recusado",
      };
      const finder = finderStub("suggest", [repeated]);
      try {
        await run(rt, stub, { finders: { suggest: finder.finder } }, "find estruturas cristalinas");
        const [first] = rt.evidence.listSourceCandidates();
        assert.ok(first);
        await run(rt, stub, {}, `reject ${first.candidateId}`);
        assert.equal(rt.evidence.getSourceCandidate(first.candidateId)?.status, "rejected");

        await run(rt, stub, { finders: { suggest: finder.finder } }, "find estruturas cristalinas");

        const candidates = rt.evidence.listSourceCandidates({ subject: "estruturas cristalinas" });
        assert.equal(candidates.length, 1, "the rejected row is not proposed twice");
        assert.equal(candidates[0]?.status, "rejected");
        assert.equal(finder.calls.length, 2, "the finder ran once per request");
        assert.deepEqual(
          finder.calls[1]?.ctx.exclude.map((source) => source.title),
          ["Cristalografia"],
          "the rejected source is passed as an exclusion",
        );
        assert.match(stub.notifications.at(-1) ?? "", /Nenhum candidato novo/);
      } finally {
        rt.store.close();
        rt.evidence.close();
      }
    });
  });

  it("nothing is downloaded before approval", async () => {
    await withTempDir(async (dir) => {
      const rt = openRuntime(dir);
      const stub = stubContext();
      const finder = finderStub("suggest", [
        {
          title: "Cristalografia",
          url: "https://example.org/cristalografia.pdf",
          why: "PDF direto, mas ainda não aprovado",
        },
      ]);
      const network = fakeFetch(() => {
        throw new Error("a finder must not download anything");
      });
      try {
        await run(rt, stub, { finders: { suggest: finder.finder }, fetch: network.fetch }, "find cristalografia");
        await run(rt, stub, { fetch: network.fetch }, "candidates");

        assert.equal(network.calls.length, 0, "no fetch before approval");
        assert.deepEqual(rt.evidence.listSources(), []);
        const [candidate] = rt.evidence.listSourceCandidates();
        assert.equal(candidate?.status, "proposed");
        assert.match(stub.notifications.at(-1) ?? "", /proposed/);
        assert.match(stub.notifications.at(-1) ?? "", /cristalografia\.pdf/);
      } finally {
        rt.store.close();
        rt.evidence.close();
      }
    });
  });

  it("the finder call is refused when the budget is exhausted", async () => {
    await withTempDir(async (dir) => {
      const rt = openRuntime(dir);
      const stub = stubContext();
      const finder = finderStub("suggest", [{ title: "Cristalografia", why: "não deveria ser chamado" }]);
      try {
        rt.store.recordModelUsage({
          at: new Date().toISOString(),
          sessionId: null,
          task: "tutor_turn",
          provider: "stub",
          model: "tutor",
          inputTokens: 0,
          outputTokens: 0,
          cacheReadTokens: 0,
          cacheWriteTokens: 0,
          costUsd: DEFAULT_LIMITS.sessionUsd,
        });

        await run(rt, stub, { finders: { suggest: finder.finder } }, "find cristalografia");

        assert.equal(finder.calls.length, 0, "the refusal stops before the finder");
        assert.deepEqual(rt.evidence.listSourceCandidates(), []);
        assert.match(stub.notifications.at(-1) ?? "", /orçamento da sessão esgotado/);
      } finally {
        rt.store.close();
        rt.evidence.close();
      }
    });
  });
});
