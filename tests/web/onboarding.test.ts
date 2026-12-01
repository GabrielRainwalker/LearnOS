/**
 * S-149 — guided first use on Início.
 *
 * The four steps are derived from what already exists: the chosen model in Pi's
 * config, the S-94 routine in the learner store and the sources/chapters in the
 * evidence store. Nothing is stored for the guide itself; the only client-side
 * preference is "dismissed", which lives in `localStorage`.
 *
 * The area module is a plain ES module, so the renderer is driven with the same
 * tiny fake document the other web tests use.
 */
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { describe, it } from "node:test";

import type { CatalogSet } from "../../src/packs/catalog.ts";
import { loadCatalogSet } from "../../src/packs/catalog.ts";
import { SqliteEvidenceStore } from "../../src/state/evidence-store.ts";
import { SqliteLearnerStore } from "../../src/state/learner-store.ts";
import { ensureProfile, type ProfilePaths, profilePaths } from "../../src/state/profiles.ts";
import { type InicioView, inicioView } from "../../web/views/inicio.ts";

interface FakeNode {
  tag: string;
  className: string;
  textContent: string;
  href: string;
  value: string;
  type: string;
  attrs: Record<string, string>;
  children: FakeNode[];
  listeners: Record<string, (() => void)[]>;
  append(...nodes: FakeNode[]): void;
  replaceChildren(...nodes: FakeNode[]): void;
  setAttribute(name: string, value: string): void;
  addEventListener(type: string, listener: () => void): void;
  dispatch(type: string): void;
}

interface FakeDocument {
  createElement(tag: string): FakeNode;
}

interface InicioModule {
  renderInicio(view: InicioView, body: FakeNode, onCommand: (command: string) => void, doc?: FakeDocument): void;
}

const INICIO_URL = new URL("../../web/public/areas/inicio.js", import.meta.url).href;
const NOW = new Date("2026-11-30T12:00:00.000Z");

interface Fixture {
  paths: ProfilePaths;
  agentDir: string;
  env: NodeJS.ProcessEnv;
  catalog: CatalogSet;
  learner<T>(work: (store: SqliteLearnerStore) => T): T;
  evidence<T>(work: (store: SqliteEvidenceStore) => T): T;
  view(): InicioView;
  writeModelConfig(): void;
  cleanup(): void;
}

function fakeNode(tag: string): FakeNode {
  return {
    tag,
    className: "",
    textContent: "",
    href: "",
    value: "",
    type: "",
    attrs: {},
    children: [],
    listeners: {},
    append(...nodes: FakeNode[]): void {
      this.children.push(...nodes);
    },
    replaceChildren(...nodes: FakeNode[]): void {
      this.children = nodes;
    },
    setAttribute(name: string, value: string): void {
      this.attrs[name] = value;
    },
    addEventListener(type: string, listener: () => void): void {
      const list = this.listeners[type] ?? [];
      list.push(listener);
      this.listeners[type] = list;
    },
    dispatch(type: string): void {
      for (const listener of this.listeners[type] ?? []) listener();
    },
  };
}

function fakeDocument(): FakeDocument {
  return {
    createElement(tag: string): FakeNode {
      return fakeNode(tag);
    },
  };
}

function textOf(node: FakeNode): string {
  return [node.textContent, ...node.children.map(textOf)].join(" ");
}

function allNodes(node: FakeNode): FakeNode[] {
  return [node, ...node.children.flatMap(allNodes)];
}

function buttonByText(root: FakeNode, label: string): FakeNode {
  const found = allNodes(root).find((node) => node.tag === "button" && node.textContent === label);
  assert.ok(found !== undefined, `missing button '${label}'`);
  return found;
}

async function loadInicio(): Promise<InicioModule> {
  return (await import(INICIO_URL)) as InicioModule;
}

function makeFixture(): Fixture {
  const dataDir = mkdtempSync(join(tmpdir(), "learning-os-onboarding-"));
  const paths = profilePaths(dataDir, "default");
  ensureProfile(paths);
  const agentDir = join(dataDir, "agent");
  mkdirSync(agentDir, { recursive: true });

  // The stores create the schema; the test then reads them through the same
  // read-only shape `buildView` uses.
  new SqliteLearnerStore(paths.learnerDb).close();
  new SqliteEvidenceStore(paths.evidenceDb).close();

  const env: NodeJS.ProcessEnv = { PI_CODING_AGENT_DIR: agentDir };

  return {
    paths,
    agentDir,
    env,
    catalog: loadCatalogSet(),
    learner<T>(work: (store: SqliteLearnerStore) => T): T {
      const store = new SqliteLearnerStore(paths.learnerDb);
      try {
        return work(store);
      } finally {
        store.close();
      }
    },
    evidence<T>(work: (store: SqliteEvidenceStore) => T): T {
      const store = new SqliteEvidenceStore(paths.evidenceDb);
      try {
        return work(store);
      } finally {
        store.close();
      }
    },
    view(): InicioView {
      const learner = new DatabaseSync(paths.learnerDb, { readOnly: true });
      const evidence = new DatabaseSync(paths.evidenceDb, { readOnly: true });
      try {
        return inicioView(learner, evidence, this.catalog, NOW, "UTC", this.env);
      } finally {
        learner.close();
        evidence.close();
      }
    },
    writeModelConfig(): void {
      writeFileSync(
        join(this.agentDir, "settings.json"),
        JSON.stringify({ defaultProvider: "openrouter", defaultModel: "kimi-k3" }),
        "utf8",
      );
      writeFileSync(
        join(this.agentDir, "auth.json"),
        JSON.stringify({ openrouter: { type: "api_key", key: "chave-local-de-teste" } }),
        "utf8",
      );
    },
    cleanup(): void {
      rmSync(dataDir, { recursive: true, force: true });
    },
  };
}

function onboardingOf(view: InicioView): NonNullable<InicioView["onboarding"]> {
  assert.ok(view.onboarding !== undefined, "the view carries the S-149 onboarding payload");
  return view.onboarding;
}

function doneById(view: InicioView): Record<string, boolean> {
  return Object.fromEntries(onboardingOf(view).steps.map((step) => [step.id, step.done]));
}

describe("S-149 — guided first use", () => {
  it("a fresh profile shows the four steps", async () => {
    const fixture = makeFixture();
    try {
      const view = fixture.view();
      assert.deepEqual(
        onboardingOf(view).steps.map((step) => step.id),
        ["model", "routine", "source", "chapter"],
      );
      assert.deepEqual(
        onboardingOf(view).steps.map((step) => step.done),
        [false, false, false, false],
        "nothing is done on a fresh profile",
      );

      const inicio = await loadInicio();
      const body = fakeNode("div");
      inicio.renderInicio(view, body, () => {}, fakeDocument());
      const text = textOf(body);

      assert.match(text, /Primeiro uso/);
      assert.match(text, /passo 1 de 4/);
      assert.match(text, /Modelo e chave/);
      assert.match(text, /Sua rotina/);
      assert.match(text, /Primeiro material/);
      assert.match(text, /Pronto/);
      assert.match(text, /Pular por enquanto/);
      assert.doesNotMatch(text, /Hoje ·/, "the guide replaces the plan");
    } finally {
      fixture.cleanup();
    }
  });

  it("each step is derived from existing state, not stored", () => {
    const fixture = makeFixture();
    try {
      assert.deepEqual(doneById(fixture.view()), {
        model: false,
        routine: false,
        source: false,
        chapter: false,
      });

      fixture.learner((store) => {
        store.setRoutine({
          timeZone: "UTC",
          week: { 1: [{ start: "19:00", end: "21:00" }] },
        });
      });
      assert.deepEqual(doneById(fixture.view()), {
        model: false,
        routine: true,
        source: false,
        chapter: false,
      });

      fixture.evidence((store) => {
        store.addSource({
          sourceId: "livro-a",
          hash: "hash-livro-a",
          role: "primary",
          authority: 1,
          lineage: "independent",
          title: "Estruturas de dados",
          pages: 60,
        });
      });
      assert.deepEqual(doneById(fixture.view()), {
        model: false,
        routine: true,
        source: true,
        chapter: false,
      });

      fixture.evidence((store) => {
        store.setChapters("livro-a", [{ ord: 1, title: "Capítulo 1", startPage: 1, endPage: 60, origin: "manual" }]);
      });
      assert.deepEqual(doneById(fixture.view()), {
        model: false,
        routine: true,
        source: true,
        chapter: true,
      });

      fixture.writeModelConfig();
      assert.deepEqual(
        doneById(fixture.view()),
        { model: true, routine: true, source: true, chapter: true },
        "the model step reads Pi's settings and credential, not a new store",
      );

      const learner = new DatabaseSync(fixture.paths.learnerDb, { readOnly: true });
      try {
        const rows = learner.prepare("SELECT key FROM settings WHERE key LIKE '%onboarding%'").all() as {
          key: string;
        }[];
        assert.deepEqual(rows, [], "the guide keeps no pedagogical state of its own");
      } finally {
        learner.close();
      }
    } finally {
      fixture.cleanup();
    }
  });

  it("skipping a step moves to the next one", async () => {
    const fixture = makeFixture();
    try {
      const inicio = await loadInicio();
      const body = fakeNode("div");
      inicio.renderInicio(fixture.view(), body, () => {}, fakeDocument());

      assert.match(textOf(body), /passo 1 de 4/);
      buttonByText(body, "Pular por enquanto").dispatch("click");
      assert.match(textOf(body), /passo 2 de 4/);
      assert.match(textOf(body), /Sua rotina/);
      assert.doesNotMatch(textOf(body), /passo 1 de 4/);
    } finally {
      fixture.cleanup();
    }
  });

  it("with all steps done Início shows the plan", async () => {
    const fixture = makeFixture();
    try {
      fixture.learner((store) => {
        store.setRoutine({
          timeZone: "UTC",
          week: { 1: [{ start: "19:00", end: "21:00" }] },
        });
      });
      fixture.evidence((store) => {
        store.addSource({
          sourceId: "livro-a",
          hash: "hash-livro-a",
          role: "primary",
          authority: 1,
          lineage: "independent",
          title: "Estruturas de dados",
          pages: 60,
        });
        store.setChapters("livro-a", [{ ord: 1, title: "Capítulo 1", startPage: 1, endPage: 60, origin: "manual" }]);
      });
      fixture.writeModelConfig();

      const view = fixture.view();
      assert.deepEqual(doneById(view), { model: true, routine: true, source: true, chapter: true });

      const inicio = await loadInicio();
      const body = fakeNode("div");
      inicio.renderInicio(view, body, () => {}, fakeDocument());
      const text = textOf(body);

      assert.doesNotMatch(text, /Primeiro uso/, "the finished guide disappears");
      assert.doesNotMatch(text, /Pular por enquanto/);
      assert.match(text, /Hoje ·/, "the plan is back");
    } finally {
      fixture.cleanup();
    }
  });
});
