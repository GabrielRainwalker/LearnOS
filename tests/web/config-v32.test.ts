/**
 * S-148 — the V3.2 Configurações sections the V3.2 shell adds:
 * the routine week grid, "Dados e backups", the appearance choice, the budget
 * limits and the profile list. The area module is a plain ES module, so these
 * tests drive it with the same tiny fake document the other web tests use.
 *
 * The video flag is defined once in `web/config.ts` (default off) and the page
 * adds it to the list the `config` features route returns; the toggle handler
 * is the one `app.js` wires to `POST /api/config/features`.
 */
import assert from "node:assert/strict";
import { describe, it } from "node:test";

import { VIDEO_ON_DEMAND_FEATURE, withFeatureDefaults } from "../../web/config.ts";

interface FakeNode {
  tag: string;
  className: string;
  textContent: string;
  value: string;
  checked: boolean;
  type: string;
  min: string;
  step: string;
  placeholder: string;
  children: FakeNode[];
  parent: FakeNode | null;
  listeners: Record<string, (() => void)[]>;
  append(...nodes: FakeNode[]): void;
  replaceChildren(...nodes: FakeNode[]): void;
  addEventListener(type: string, listener: () => void): void;
  dispatch(type: string): void;
  remove(): void;
}

interface FakeDocument {
  createElement(tag: string): FakeNode;
}

interface RoutineDayHandle {
  startInput: FakeNode;
  endInput: FakeNode;
  switchInput: FakeNode;
  save(): string | null;
}

interface RoutineSection {
  days: Map<string, RoutineDayHandle>;
  addException(): string | null;
}

interface BackupSection {
  records: { backupId: string }[];
  restore(backupId: string): FakeNode | null;
  confirm(backupId: string): string;
}

interface ProfileSection {
  profiles: { name: string; active: boolean }[];
  switchTo(name: string): string;
  create(): string | null;
}

interface ConfigArea {
  toggles: Map<string, FakeNode>;
}

interface ConfigModule {
  renderRoutineSection(
    view: unknown,
    container: FakeNode,
    documentRef: FakeDocument,
    handlers?: { onCommand?: (command: string) => void },
  ): RoutineSection;
  renderBackupsSection(
    view: unknown,
    container: FakeNode,
    documentRef: FakeDocument,
    handlers?: { onCommand?: (command: string) => void },
  ): BackupSection;
  renderProfilesSection(
    view: unknown,
    container: FakeNode,
    documentRef: FakeDocument,
    handlers?: { onCommand?: (command: string) => void },
  ): ProfileSection;
  renderConfigArea(
    config: unknown,
    body: FakeNode,
    documentRef: FakeDocument,
    handlers?: { feature?: { set?: (key: string, enabled: boolean) => unknown } },
  ): ConfigArea;
}

const CONFIG_URL = new URL("../../web/public/areas/config.js", import.meta.url).href;

function fakeNode(tag: string): FakeNode {
  const node: FakeNode = {
    tag,
    className: "",
    textContent: "",
    value: "",
    checked: false,
    type: "",
    min: "",
    step: "",
    placeholder: "",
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

async function loadConfigModule(): Promise<ConfigModule> {
  return (await import(CONFIG_URL)) as ConfigModule;
}

function routineView(): unknown {
  return {
    area: "config.rotina",
    timeZone: "UTC",
    now: "2026-12-01T12:00:00.000Z",
    weeklyMinutes: 60,
    days: [
      {
        weekday: 1,
        key: "seg",
        label: "segunda",
        minutes: 60,
        slots: [{ start: "19:00", end: "20:00" }],
        start: "19:00",
        end: "20:00",
        text: "19:00–20:00",
      },
      { weekday: 2, key: "ter", label: "terça", minutes: 0, slots: [], start: null, end: null, text: "—" },
    ],
    exceptions: [{ date: "2026-12-10", minutes: 0, slots: [], text: "—" }],
    actions: [],
  };
}

function backupRecord(backupId: string): {
  backupId: string;
  kind: "learner";
  file: string;
  sha256: string;
  bytes: number;
  createdAt: string;
  reason: "manual";
} {
  return {
    backupId,
    kind: "learner",
    file: `/tmp/${backupId}.sqlite`,
    sha256: "0".repeat(64),
    bytes: 4096,
    createdAt: "2026-11-30T12:00:00.000Z",
    reason: "manual",
  };
}

describe("S-148 — Configurações V3.2", () => {
  it("the routine grid sends /routine set for an edited day", async () => {
    const config = await loadConfigModule();
    const body = fakeNode("div");
    const commands: string[] = [];
    const section = config.renderRoutineSection(routineView(), body, fakeDocument(), {
      onCommand: (command) => commands.push(command),
    });

    const monday = section.days.get("seg");
    assert.ok(monday, "the Monday row is rendered");
    assert.equal(monday.startInput.value, "19:00");
    assert.equal(monday.endInput.value, "20:00");

    monday.endInput.value = "21:00";
    monday.endInput.dispatch("change");
    assert.deepEqual(commands, [], "changes wait for Salvar rotina");
    buttonByText(body, "Salvar rotina").dispatch("click");
    assert.deepEqual(commands, ["/routine set seg 19:00-21:00"]);

    monday.switchInput.checked = false;
    monday.switchInput.dispatch("change");
    buttonByText(body, "Salvar rotina").dispatch("click");
    assert.deepEqual(commands.at(-1), "/routine clear seg");

    assert.match(textOf(body), /Adicionar exceção/);
    assert.match(textOf(body), /10\/12\/2026/);
  });

  it("restore asks for confirmation before sending /backup restore", async () => {
    const config = await loadConfigModule();
    const body = fakeNode("div");
    const commands: string[] = [];
    const record = backupRecord("learner-20261130T120000Z-manual");
    const section = config.renderBackupsSection(
      {
        area: "config.backups",
        last: record,
        folder: "/home/learner/LearningOS",
        records: [record],
      },
      body,
      fakeDocument(),
      { onCommand: (command) => commands.push(command) },
    );

    assert.equal(section.records.length, 1);
    assert.match(textOf(body), /pasta de dados: \/home\/learner\/LearningOS/);
    assert.match(textOf(body), /12:00 — Feito por você/);
    assert.doesNotMatch(textOf(body), /learner-20261130T120000Z-manual/);

    buttonByText(body, "Restaurar").dispatch("click");
    assert.deepEqual(commands, [], "nothing is sent before the confirmation");
    assert.match(textOf(body), /Antes, o estado atual vira um backup 'Antes de restaurar'/);

    const confirmButton = allNodes(body).find((node) => node.className.split(/\s+/u).includes("backup-confirm-yes"));
    assert.ok(confirmButton, "the confirmation offers Restaurar");
    confirmButton.dispatch("click");
    assert.deepEqual(commands, ["/backup restore learner-20261130T120000Z-manual"]);

    buttonByText(body, "Fazer backup agora").dispatch("click");
    assert.deepEqual(commands.at(-1), "/backup", "the backup button sends /backup");

    buttonByText(body, "Trocar pasta").dispatch("click");
    assert.match(textOf(body), /LEARNING_OS_DATA_DIR/);
  });

  it("videoOnDemand is off by default and toggles through the features route", async () => {
    assert.equal(VIDEO_ON_DEMAND_FEATURE.key, "feature.videoOnDemand");
    assert.equal(VIDEO_ON_DEMAND_FEATURE.defaultEnabled, false);

    const routeFeatures = [
      { key: "feature.scanner", label: "Serviço de digitalização", enabled: true },
      { key: "feature.calendarSync", label: "Lembrete de sincronização do calendário", enabled: false },
      { key: "feature.routing", label: "Roteamento por fase", enabled: false },
      { key: "feature.budgetMonthlyWarning", label: "Aviso do limite mensal de orçamento", enabled: false },
    ];
    const merged = withFeatureDefaults(routeFeatures);
    const listed = merged.find((feature) => feature.key === "feature.videoOnDemand");
    assert.ok(listed, "the route payload plus the web defaults lists the video flag");
    assert.equal(listed.enabled, false, "off by default");

    const config = await loadConfigModule();
    const body = fakeNode("div");
    const sent: { key: string; enabled: boolean }[] = [];
    const page = config.renderConfigArea(
      { providers: [], models: [], current: null, default: null, features: merged },
      body,
      fakeDocument(),
      {
        // Exactly the handler `app.js` wires to POST /api/config/features.
        feature: {
          set: (key, enabled) => {
            sent.push({ key, enabled });
          },
        },
      },
    );

    const video = page.toggles.get("feature.videoOnDemand");
    assert.ok(video, "the Opcionais section renders the video toggle");
    assert.equal(video.checked, false);

    video.checked = true;
    video.dispatch("change");
    await Promise.resolve();
    assert.deepEqual(sent, [{ key: "feature.videoOnDemand", enabled: true }]);
  });

  it("the profile list switches with /profile <nome>", async () => {
    const config = await loadConfigModule();
    const body = fakeNode("div");
    const commands: string[] = [];
    const section = config.renderProfilesSection(
      {
        area: "config.perfis",
        active: "enade",
        profiles: [
          { name: "default", active: false },
          { name: "enade", active: true },
        ],
        actions: [],
      },
      body,
      fakeDocument(),
      { onCommand: (command) => commands.push(command) },
    );

    assert.equal(section.profiles.length, 2);
    assert.match(textOf(body), /enade/);
    assert.match(textOf(body), /ativo/);

    buttonByText(body, "Usar este").dispatch("click");
    assert.deepEqual(commands, ["/profile default"]);

    const input = allNodes(body).find((node) => node.className === "profile-new");
    assert.ok(input, "the create field is rendered");
    input.value = "novo-perfil";
    buttonByText(body, "Criar perfil").dispatch("click");
    assert.deepEqual(commands.at(-1), "/profile novo-perfil");
  });
});
