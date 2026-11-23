/**
 * S-108 runtime — `/portfolio` and the contestable counts.
 *
 * The Pi host is the small fake used by the other runtime tests; the harness,
 * the SQLite stores and the adaptive/contest commands are real. The portfolio
 * reads only recorded events: closed investigations, completed targets and the
 * counts of observed habits.
 */
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, it } from "node:test";

import { PORTFOLIO_CONTEST_SCOPE } from "../../src/core/portfolio.ts";
import type { SqliteEvidenceStore } from "../../src/state/evidence-store.ts";
import { SqliteLearnerStore } from "../../src/state/learner-store.ts";

interface Paths {
  dataDir: string;
  profile: string;
  dir: string;
  learnerDb: string;
  evidenceDb: string;
  sourcesDir: string;
  figuresDir: string;
  notesDir: string;
  backupsDir: string;
  catalogDir: string;
  profileLocked: boolean;
}

interface CommandDefinition {
  description?: string;
  handler(args: string | undefined, ctx: unknown): Promise<void>;
}

interface FakeRuntime {
  pi: {
    registerCommand(name: string, definition: CommandDefinition): void;
    sendUserMessage(text: string): void;
  };
  paths: Paths;
  store: SqliteLearnerStore;
  evidence: SqliteEvidenceStore;
  session: null;
  refreshUi(ctx: unknown): void;
}

interface StoresModule {
  resolveDataPaths(env: Record<string, string | undefined>): Paths;
  openStores(paths: Paths): { store: SqliteLearnerStore; evidence: SqliteEvidenceStore };
}

interface AdaptiveModule {
  registerAdaptiveCommands(rt: FakeRuntime): void;
}

interface RegisterModule {
  register(rt: FakeRuntime): void;
}

interface CapturedUi {
  ctx: unknown;
  notifications: string[];
}

async function loadModule<T>(path: string): Promise<T> {
  const url = new URL(`../../extensions/learning-os/${path}`, import.meta.url).href;
  return (await import(url)) as T;
}

function captureUi(): CapturedUi {
  const notifications: string[] = [];
  return {
    notifications,
    ctx: {
      hasUI: false,
      cwd: process.cwd(),
      ui: {
        setStatus: () => {},
        setWidget: () => {},
        notify: (message: string) => {
          notifications.push(message);
        },
      },
    },
  };
}

async function withRuntime(
  run: (context: { rt: FakeRuntime; commands: Map<string, CommandDefinition> }) => Promise<void>,
): Promise<void> {
  const dir = mkdtempSync(join(tmpdir(), "learnos-portfolio-runtime-"));
  const stores = await loadModule<StoresModule>("stores.ts");
  const paths = stores.resolveDataPaths({
    LEARNING_OS_DATA_DIR: dir,
    LEARNING_OS_PROFILE_DIR: dir,
  });
  const handles = stores.openStores(paths);

  const commands = new Map<string, CommandDefinition>();
  const rt: FakeRuntime = {
    pi: {
      registerCommand(name, definition) {
        commands.set(name, definition);
      },
      sendUserMessage: () => {},
    },
    paths,
    store: handles.store,
    evidence: handles.evidence,
    session: null,
    refreshUi: () => {},
  };

  (await loadModule<AdaptiveModule>("commands/adaptive/index.ts")).registerAdaptiveCommands(rt);
  (await loadModule<RegisterModule>("commands/contest.ts")).register(rt);

  try {
    await run({ rt, commands });
  } finally {
    handles.store.close();
    handles.evidence.close();
    rmSync(dir, { recursive: true, force: true });
  }
}

function command(commands: Map<string, CommandDefinition>, name: string): CommandDefinition {
  const definition = commands.get(name);
  assert.ok(definition, `/${name} is registered`);
  return definition;
}

function lastMessage(ui: CapturedUi): string {
  return ui.notifications.at(-1) ?? "";
}

function lineWith(message: string, needle: string): string {
  const line = message.split("\n").find((candidate) => candidate.includes(needle));
  assert.ok(line, `the portfolio has a line mentioning '${needle}':\n${message}`);
  return line;
}

/** One closed investigation: question, first solution, critique, revisions, evaluation. */
function seedClosedInvestigation(
  rt: FakeRuntime,
  question: string,
  outcome: "sustentada" | "promissora" | "refutada" | "inconclusiva",
  revisions: number,
): string {
  const investigation = rt.store.openInvestigation(question, "2026-11-20T10:00:00.000Z");
  const id = investigation.investigationId;
  assert.equal(rt.store.recordInvestigationFirstSolution(id, "Primeira solução.", "2026-11-20T10:05:00.000Z").ok, true);
  assert.equal(
    rt.store.recordInvestigationCritique(id, "Falta a condição de Bragg.", "2026-11-20T10:10:00.000Z").ok,
    true,
  );
  for (let index = 1; index <= revisions; index += 1) {
    assert.equal(
      rt.store.recordInvestigationRevision(id, `Revisão ${index}: explicito o fator n.`, "2026-11-20T10:15:00.000Z").ok,
      true,
    );
  }
  assert.equal(
    rt.store.recordInvestigationEvaluation(id, outcome, "A revisão responde à crítica.", "2026-11-20T10:20:00.000Z").ok,
    true,
  );
  assert.equal(rt.store.closeInvestigation(id, "2026-11-20T10:25:00.000Z").ok, true);
  return id;
}

describe("S-108 runtime — portfolio", () => {
  it("/portfolio lists closed investigations with outcome and revisions", async () => {
    await withRuntime(async ({ rt, commands }) => {
      const open = seedClosedInvestigation(rt, "Por que o céu é azul?", "inconclusiva", 2);

      // An investigation still open is not a closed entry of the portfolio.
      rt.store.openInvestigation("Como medir o espaçamento d?", "2026-11-21T10:00:00.000Z");

      const ui = captureUi();
      await command(commands, "portfolio").handler("", ui.ctx);
      const message = lastMessage(ui);

      const line = lineWith(message, "Por que o céu é azul?");
      assert.match(line, /resultado: inconclusiva/);
      assert.match(line, /revisões: 2/, "the number of revisions is listed");
      assert.ok(line.includes(open), "the closed investigation is identified by its recorded id");
      assert.match(line, /aberta: 2026-11-20T10:00:00.000Z/);
      assert.match(line, /encerrada: 2026-11-20T10:25:00.000Z/);
      assert.doesNotMatch(message, /Como medir o espaçamento d\?/, "an open investigation stays out of the portfolio");

      // The counts are listed with their evidence ids and neutral labels.
      assert.match(message, /primeiras soluções revisadas após crítica: 1/);
      assert.match(message, /investigações encerradas como inconclusivas: 1/);
      assert.match(message, new RegExp(`evidências: ${open}`));
    });
  });

  it("a contested count is hidden until decided and stays hidden when upheld", async () => {
    await withRuntime(async ({ rt, commands }) => {
      seedClosedInvestigation(rt, "A difração depende do espaçamento?", "inconclusiva", 1);

      const before = captureUi();
      await command(commands, "portfolio").handler("", before.ctx);
      assert.match(
        lineWith(lastMessage(before), "inconclusivas"),
        /investigações encerradas como inconclusivas: 1/,
        "the recorded count is visible before any contest",
      );

      // The learner contests the count; it hides while the host has not decided.
      const contested = captureUi();
      await command(commands, "contest").handler(
        "--portfolio inconclusive-investigations O registro não corresponde ao que aconteceu.",
        contested.ctx,
      );
      assert.match(lastMessage(contested), /inconclusive-investigations/);
      const pending = rt.store.listContests(PORTFOLIO_CONTEST_SCOPE);
      assert.equal(pending.length, 1, "the portfolio contest is recorded apart from the session contests");
      assert.equal(pending[0]?.outcome, "pending");

      const whilePending = captureUi();
      await command(commands, "portfolio").handler("", whilePending.ctx);
      const pendingLine = lineWith(lastMessage(whilePending), "inconclusivas");
      assert.match(pendingLine, /\(contestado\)/, "a pending contest hides the value");
      assert.doesNotMatch(pendingLine, /: 1/, "the value is not printed while the contest is pending");
      assert.doesNotMatch(pendingLine, /evidências:/, "the evidence list does not leak the count either");

      // A rejected contest reveals the count again.
      const rejected = captureUi();
      await command(commands, "contest-decide").handler(
        `${pending[0]?.contestId} rejected a justificativa não se sustenta.`,
        rejected.ctx,
      );
      assert.equal(rt.store.getContest(pending[0]?.contestId ?? "")?.outcome, "rejected");
      const afterRejection = captureUi();
      await command(commands, "portfolio").handler("", afterRejection.ctx);
      assert.match(lineWith(lastMessage(afterRejection), "inconclusivas"), /: 1/, "a rejected contest reveals it");

      // A second contest is upheld: the count stays hidden, including after a restart.
      await command(commands, "contest").handler(
        "--portfolio inconclusive-investigations A contagem ainda está errada.",
        captureUi().ctx,
      );
      const second = rt.store.listContests(PORTFOLIO_CONTEST_SCOPE).filter((contest) => contest.outcome === "pending");
      assert.equal(second.length, 1);
      const upheld = captureUi();
      await command(commands, "contest-decide").handler(
        `${second[0]?.contestId} upheld o host reconhece o erro no registro.`,
        upheld.ctx,
      );
      assert.equal(rt.store.getContest(second[0]?.contestId ?? "")?.outcome, "upheld");

      const reopened = new SqliteLearnerStore(rt.paths.learnerDb);
      const original = rt.store;
      try {
        rt.store = reopened;
        const afterRestart = captureUi();
        await command(commands, "portfolio").handler("", afterRestart.ctx);
        const upheldLine = lineWith(lastMessage(afterRestart), "inconclusivas");
        assert.match(upheldLine, /\(contestado\)/, "an upheld contest keeps the count hidden");
        assert.doesNotMatch(upheldLine, /: 1/);
      } finally {
        rt.store = original;
        reopened.close();
      }

      // The evidence rows themselves are kept: the investigations still exist.
      const investigations = rt.store.listInvestigations();
      assert.equal(investigations.length, 1);
      assert.equal(investigations[0]?.outcome, "inconclusiva");
    });
  });
});
