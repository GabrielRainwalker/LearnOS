/**
 * S-165 web — the "Dois computadores" section and the Início notice.
 *
 * The folder and `autoExport` are written to the S-62 `settings` table; the
 * page only sends existing commands. "Trazer" is an explicit choice: it sends
 * `/sync import`, never an implicit import while the page is loading.
 */
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { describe, it } from "node:test";

import { SqliteLearnerStore } from "../../src/state/learner-store.ts";
import { ensureProfile, profilePaths } from "../../src/state/profiles.ts";
import { readSyncSettings, saveSyncSettings } from "../../web/config.ts";
import { configSyncView } from "../../web/views/config.ts";

interface FakeNode {
  tag: string;
  className: string;
  textContent: string;
  value: string;
  checked: boolean;
  type: string;
  hidden: boolean;
  attrs: Record<string, string>;
  children: FakeNode[];
  parent: FakeNode | null;
  listeners: Record<string, (() => void)[]>;
  append(...nodes: FakeNode[]): void;
  replaceChildren(...nodes: FakeNode[]): void;
  setAttribute(name: string, value: string): void;
  addEventListener(type: string, listener: () => void): void;
  dispatch(type: string): void;
  remove(): void;
}

interface FakeDocument {
  createElement(tag: string): FakeNode;
}

interface ConfigArea {
  sync: {
    folderInput: FakeNode;
    autoExportInput: FakeNode;
    save(): unknown;
  };
}

interface ConfigModule {
  renderConfigArea(
    config: unknown,
    body: FakeNode,
    documentRef: FakeDocument,
    handlers?: {
      onCommand?: (command: string) => void;
      sync?: { save?: (settings: { folder: string; autoExport: boolean }) => unknown };
    },
  ): ConfigArea;
}

interface InicioModule {
  renderInicio(view: unknown, body: FakeNode, onCommand: (command: string) => void, documentRef?: FakeDocument): void;
}

const CONFIG_URL = new URL("../../web/public/areas/config.js", import.meta.url).href;
const INICIO_URL = new URL("../../web/public/areas/inicio.js", import.meta.url).href;

function fakeNode(tag: string): FakeNode {
  const node: FakeNode = {
    tag,
    className: "",
    textContent: "",
    value: "",
    checked: false,
    type: "",
    hidden: false,
    attrs: {},
    children: [],
    parent: null,
    listeners: {},
    append(...nodes: FakeNode[]): void {
      for (const child of nodes) {
        child.parent = node;
        node.children.push(child);
      }
    },
    replaceChildren(...nodes: FakeNode[]): void {
      for (const child of node.children) child.parent = null;
      node.children = [];
      node.append(...nodes);
    },
    setAttribute(name: string, value: string): void {
      node.attrs[name] = value;
    },
    addEventListener(type: string, listener: () => void): void {
      const list = node.listeners[type] ?? [];
      list.push(listener);
      node.listeners[type] = list;
    },
    dispatch(type: string): void {
      for (const listener of node.listeners[type] ?? []) listener();
    },
    remove(): void {
      if (node.parent === null) return;
      const index = node.parent.children.indexOf(node);
      if (index >= 0) node.parent.children.splice(index, 1);
      node.parent = null;
    },
  };
  return node;
}

function fakeDocument(): FakeDocument {
  return {
    createElement(tag: string): FakeNode {
      return fakeNode(tag);
    },
  };
}

function allNodes(node: FakeNode): FakeNode[] {
  return [node, ...node.children.flatMap(allNodes)];
}

function textOf(node: FakeNode): string {
  return [node.textContent, ...node.children.map(textOf)].join("\n");
}

function buttonByText(root: FakeNode, label: string): FakeNode {
  const found = allNodes(root).find((node) => node.tag === "button" && node.textContent === label);
  assert.ok(found !== undefined, `missing button '${label}'`);
  return found;
}

async function loadModule<T>(url: string): Promise<T> {
  return (await import(url)) as T;
}

describe("S-165 — Dois computadores", () => {
  it("the Dois computadores section saves the folder and autoExport", async () => {
    const dataDir = mkdtempSync(join(tmpdir(), "learning-os-config-sync-"));
    const paths = profilePaths(dataDir, "default");
    ensureProfile(paths);
    new SqliteLearnerStore(paths.learnerDb).close();
    const db = new DatabaseSync(paths.learnerDb);
    try {
      const config = await loadModule<ConfigModule>(CONFIG_URL);
      const body = fakeNode("div");
      const commands: string[] = [];
      const folder = join(dataDir, "OneDrive", "LearningOS");
      const page = config.renderConfigArea(
        {
          providers: [],
          models: [],
          current: null,
          default: null,
          features: [],
          sync: {
            area: "config.sync",
            deviceName: "PC do Gabriel",
            folder: "",
            autoExport: false,
            lastSync: null,
            status: "no_folder",
            statusText: "pasta de sync não configurada",
            error: null,
            actions: [
              { label: "Exportar agora", command: "/sync export" },
              { label: "Importar agora", command: "/sync import" },
            ],
          },
        },
        body,
        fakeDocument(),
        {
          onCommand: (command) => commands.push(command),
          sync: { save: (settings) => saveSyncSettings(db, settings) },
        },
      );

      const text = textOf(body);
      assert.match(text, /Dois computadores/);
      assert.match(text, /este computador: PC do Gabriel/);
      assert.match(text, /Exportar agora/);
      assert.match(text, /Importar agora/);
      assert.match(text, /Exportar ao sair/);

      page.sync.folderInput.value = ` ${folder} `;
      page.sync.autoExportInput.checked = true;
      buttonByText(body, "Salvar").dispatch("click");

      assert.deepEqual(readSyncSettings(db), { folder, autoExport: true });
      const rows = db.prepare("SELECT key, value FROM settings WHERE key LIKE 'sync.%' ORDER BY key").all() as Array<{
        key: string;
        value: string;
      }>;
      assert.deepEqual(
        rows.map((row) => [row.key, row.value]),
        [
          ["sync.autoExport", "true"],
          ["sync.folder", folder],
        ],
        "the settings live in the S-62 table",
      );

      const readOnly = new DatabaseSync(paths.learnerDb, { readOnly: true });
      try {
        const view = configSyncView(readOnly, paths);
        assert.equal(view.folder, folder, "the view reads the saved folder");
        assert.equal(view.autoExport, true);
        assert.equal(view.status, "no_bundle", "the folder has no bundle yet");
        assert.ok(view.deviceName.length > 0);
      } finally {
        readOnly.close();
      }
    } finally {
      db.close();
      rmSync(dataDir, { recursive: true, force: true });
    }
  });

  it("Trazer sends /sync import", async () => {
    const inicio = await loadModule<InicioModule>(INICIO_URL);
    const body = fakeNode("div");
    const commands: string[] = [];
    inicio.renderInicio(
      {
        greeting: "Boa tarde",
        dateLabel: "quinta, 3 de dezembro",
        routine: null,
        plan: [],
        plannedMinutes: 0,
        minutesAvailable: 0,
        concurso: null,
        resume: null,
        week: [],
        actions: [],
        sync: {
          kind: "import",
          deviceName: "Notebook",
          exportedAt: "2026-12-03T09:00:00.000Z",
          message: "Há progresso mais novo do Notebook (03/12/2026, 09:00). Trazer agora?",
          actions: [{ label: "Trazer", command: "/sync import" }],
        },
      },
      body,
      (command) => commands.push(command),
      fakeDocument(),
    );

    assert.match(textOf(body), /Há progresso mais novo do Notebook/);
    assert.match(textOf(body), /Agora não/);

    buttonByText(body, "Trazer").dispatch("click");
    assert.deepEqual(commands, ["/sync import"]);

    buttonByText(body, "Agora não").dispatch("click");
    assert.deepEqual(commands, ["/sync import"], "Agora não sends nothing");
    assert.doesNotMatch(textOf(body), /Há progresso mais novo/);
  });
});
