/**
 * S-166 — the Concursos review screen and the upload route.
 *
 * The draft is the JSON the import leaves beside the PDF; the view builder and
 * the page renderer are both real. The screen shows each object with the
 * edital's own words and page, and removing one changes the accept command.
 * The upload route is classified `pi`, so only Pi reads the edital.
 */
import assert from "node:assert/strict";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, it } from "node:test";
import { SqliteEvidenceStore } from "../../src/state/evidence-store.ts";
import { SqliteLearnerStore } from "../../src/state/learner-store.ts";
import { WEB_ROUTES } from "../../web/server.ts";
import { type ConcursosEditalDraftView, concursosEditalDraft } from "../../web/views/concursos.ts";

const DRAFT_ID = "concurso-edital-2026";
const DRAFT = {
  version: 1,
  draftId: DRAFT_ID,
  editalPath: "/tmp/edital.pdf",
  createdAt: "2026-12-02T10:00:00.000Z",
  fields: {
    title: "Concurso de Tecnologia 2026",
    board: "CEBRASPE",
    year: 2026,
    durationMinutes: 240,
    optionsPerQuestion: 5,
    sections: [{ id: "objetivas", label: "Objetivas", kind: "multiple_choice", count: 40 }],
  },
  objects: [
    {
      skill: "redes",
      label: "Redes de computadores",
      quote: "conhecimentos de redes de computadores",
      page: 3,
    },
    {
      skill: "banco_dados",
      label: "Banco de dados",
      quote: "banco de dados relacional",
      page: 7,
    },
  ],
  dropped: [
    {
      skill: "inventado",
      label: "Inventado",
      quote: "uma frase que não existe",
      page: 9,
    },
  ],
  conflicts: ["durationMinutes"],
  rules: [
    {
      key: "wrongPenalty",
      value: 1,
      origin: { kind: "learner", ref: "uma errada anula uma certa" },
    },
  ],
  droppedRules: [],
  costUsd: 0.02,
  pages: 8,
};

interface FakeNode {
  tag: string;
  className: string;
  textContent: string;
  value: string;
  type: string;
  checked: boolean;
  hidden: boolean;
  attrs: Record<string, string>;
  children: FakeNode[];
  listeners: Record<string, ((event?: Record<string, unknown>) => void)[]>;
  append(...nodes: FakeNode[]): void;
  replaceChildren(...nodes: FakeNode[]): void;
  setAttribute(name: string, value: string): void;
  addEventListener(type: string, listener: (event?: Record<string, unknown>) => void): void;
  dispatch(type: string, event?: Record<string, unknown>): void;
  click(): void;
}

interface FakeDocument {
  body: FakeNode;
  createElement(tag: string): FakeNode;
}

interface ConcursosModule {
  renderConcursosView(
    view: unknown,
    body: FakeNode,
    actions: FakeNode,
    documentRef: FakeDocument,
    handlers?: Record<string, unknown>,
  ): void;
  editalAcceptCommand(profileId: string, edits?: { remove?: string[]; rename?: Record<string, string> }): string;
}

const CONCURSOS_URL = new URL("../../web/public/areas/concursos.js", import.meta.url).href;

function fakeNode(tag: string): FakeNode {
  const node: FakeNode = {
    tag,
    className: "",
    textContent: "",
    value: "",
    type: "",
    checked: false,
    hidden: false,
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
    addEventListener(type: string, listener: (event?: Record<string, unknown>) => void): void {
      const list = this.listeners[type] ?? [];
      list.push(listener);
      this.listeners[type] = list;
    },
    dispatch(type: string, event?: Record<string, unknown>): void {
      for (const listener of this.listeners[type] ?? []) listener(event);
    },
    click(): void {
      this.dispatch("click", { type: "click" });
    },
  };
  return node;
}

function fakeDocument(): FakeDocument {
  return { body: fakeNode("body"), createElement: (tag: string) => fakeNode(tag) };
}

function installGlobals(document: FakeDocument): void {
  const globals = globalThis as unknown as {
    document: FakeDocument;
    window: { location: { href: string; hash: string } };
  };
  globals.document = document;
  globals.window = { location: { href: "http://127.0.0.1:1/?t=session", hash: "#/concursos/visao" } };
}

function allNodes(node: FakeNode): FakeNode[] {
  return [node, ...node.children.flatMap(allNodes)];
}

function byClass(node: FakeNode, className: string): FakeNode[] {
  return allNodes(node).filter((child) => child.className.split(/\s+/).includes(className));
}

function textOf(node: FakeNode): string {
  return [node.textContent, ...node.children.map(textOf)].join(" ");
}

async function loadConcursos(): Promise<ConcursosModule> {
  return (await import(CONCURSOS_URL)) as ConcursosModule;
}

const BANK_BUILD_URL = new URL("../../extensions/learning-os/bank-build.ts", import.meta.url).href;

/** The command module imports Pi for its context; load it at run time, as the runtime tests do. */
interface BankBuildModule {
  runFromEdital(rt: unknown, ctx: unknown, tokens: readonly string[]): Promise<void>;
}

async function loadBankBuild(): Promise<BankBuildModule> {
  return (await import(BANK_BUILD_URL)) as BankBuildModule;
}

interface DraftFixture {
  dir: string;
  cleanup(): void;
}

function writeDraftFixture(): DraftFixture {
  const dir = mkdtempSync(join(tmpdir(), "learning-os-s166-web-"));
  const draftPath = join(dir, "edital-draft.json");
  writeFileSync(draftPath, JSON.stringify({ ...DRAFT, editalPath: join(dir, "edital.pdf") }), "utf8");
  writeFileSync(join(dir, "edital-drafts.json"), JSON.stringify({ [DRAFT_ID]: draftPath }), "utf8");
  return {
    dir,
    cleanup(): void {
      rmSync(dir, { recursive: true, force: true });
    },
  };
}

describe("S-166 — Concursos from edital", () => {
  it("the review screen shows each object with its quote and page", async () => {
    const fixture = writeDraftFixture();
    try {
      const view: ConcursosEditalDraftView = concursosEditalDraft(null, fixture.dir, DRAFT_ID);
      assert.equal(view.objects.length, 2);
      assert.equal(view.objects[0]?.quote, "conhecimentos de redes de computadores");
      assert.equal(view.objects[0]?.page, 3);

      installGlobals(fakeDocument());
      const concursos = await loadConcursos();
      const document = fakeDocument();
      const body = fakeNode("body");
      const actions = fakeNode("aside");
      concursos.renderConcursosView(view, body, actions, document, { onCommand: () => {} });

      const text = textOf(body);
      assert.match(text, /Concurso de Tecnologia 2026/);
      assert.match(text, /conhecimentos de redes de computadores/);
      assert.match(text, /página 3/);
      assert.match(text, /banco de dados relacional/);
      assert.match(text, /página 7/);
      assert.match(text, /rascunho/);
      assert.match(text, /uma errada anula uma certa/, "the rules show their origin");
      assert.match(text, /durationMinutes/, "the conflict is visible for the learner");
    } finally {
      fixture.cleanup();
    }
  });

  it("removing an object before accept leaves it out of the profile", async () => {
    const fixture = writeDraftFixture();
    const store = new SqliteLearnerStore(":memory:");
    const evidence = new SqliteEvidenceStore(":memory:");
    try {
      installGlobals(fakeDocument());
      const concursos = await loadConcursos();
      const document = fakeDocument();
      const body = fakeNode("body");
      const actions = fakeNode("aside");
      const commands: string[] = [];
      const view = concursosEditalDraft(null, fixture.dir, DRAFT_ID);
      concursos.renderConcursosView(view, body, actions, document, {
        onCommand: (command: string) => commands.push(command),
      });

      const removers = byClass(body, "edital-object-remove");
      assert.equal(removers.length, 2);
      removers[0]?.click();
      byClass(body, "edital-accept")[0]?.click();
      const command = commands.at(-1) ?? "";
      assert.match(command, new RegExp(`/concurso from-edital accept ${DRAFT_ID}`));
      assert.match(command, /--remove redes/);

      const rt = {
        pi: { registerCommand: () => {}, on: () => {}, sendUserMessage: () => {} },
        paths: {
          profile: "default",
          dir: fixture.dir,
          learnerDb: join(fixture.dir, "learner.sqlite"),
          evidenceDb: join(fixture.dir, "evidence.sqlite"),
          sourcesDir: join(fixture.dir, "sources"),
          figuresDir: join(fixture.dir, "figures"),
          notesDir: join(fixture.dir, "notes"),
          backupsDir: join(fixture.dir, "backups"),
          catalogDir: join(fixture.dir, "catalog"),
          dataDir: fixture.dir,
          profileLocked: true,
        },
        store,
        evidence,
        session: null,
        refreshUi: () => {},
      };
      const ctx = {
        hasUI: false,
        cwd: process.cwd(),
        ui: { setStatus: () => {}, setWidget: () => {}, notify: () => {} },
      };
      await (await loadBankBuild()).runFromEdital(rt, ctx, command.split(" ").slice(2));

      const profile = evidence.getProfile(DRAFT_ID);
      assert.ok(profile, "accept created the profile");
      assert.deepEqual(
        profile.knowledge.map((entry) => entry.skill),
        ["banco_dados"],
        "the removed object is not in the profile",
      );
      assert.equal(profile.knowledge[0]?.quote, "banco de dados relacional");
      assert.equal(profile.knowledge[0]?.page, 7);
    } finally {
      store.close();
      evidence.close();
      fixture.cleanup();
    }
  });

  it("the upload route is classified as pi", () => {
    const route = WEB_ROUTES.find((entry) => entry.pattern === "/api/concurso/edital");
    assert.ok(route, "the upload route is in the table");
    assert.equal(route.method, "POST");
    assert.equal(route.access, "pi", "only Pi reads the edital");
    assert.equal(route.closure, "none");
  });
});
