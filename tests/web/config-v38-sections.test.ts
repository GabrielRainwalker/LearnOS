/**
 * S-261 — Configurações (2/2): routine by rows, readable backups, decimal-comma
 * budget limits and the reminders laid out with real controls.
 */
import assert from "node:assert/strict";
import { describe, it } from "node:test";

interface FakeNode {
  tag: string;
  className: string;
  textContent: string;
  value: string;
  checked: boolean;
  disabled: boolean;
  hidden: boolean;
  open: boolean;
  type: string;
  min: string;
  step: string;
  placeholder: string;
  name: string;
  id: string;
  title: string;
  href: string;
  attrs: Record<string, string>;
  children: FakeNode[];
  parent: FakeNode | null;
  listeners: Record<string, ((event?: unknown) => unknown)[]>;
  append(...nodes: FakeNode[]): void;
  appendChild(child: FakeNode): void;
  replaceChildren(...nodes: FakeNode[]): void;
  setAttribute(name: string, value: string): void;
  getAttribute(name: string): string | null;
  removeAttribute(name: string): void;
  addEventListener(type: string, listener: (event?: unknown) => unknown): void;
  dispatch(type: string, event?: unknown): void;
  remove(): void;
  focus(): void;
  contains(node: FakeNode): boolean;
}

interface FakeDocument {
  createElement(tag: string): FakeNode;
  addEventListener(type: string, listener: (event?: unknown) => unknown): void;
  removeEventListener(type: string, listener: (event?: unknown) => unknown): void;
  defaultView?: {
    location: { hash: string };
    localStorage?: {
      getItem(name: string): string | null;
      setItem(name: string, value: string): void;
    };
  };
}

interface ConfigModule {
  renderRoutineSection(view: unknown, container: FakeNode, documentRef: FakeDocument, handlers?: unknown): unknown;
  renderBackupsSection(view: unknown, container: FakeNode, documentRef: FakeDocument, handlers?: unknown): unknown;
  renderBudgetSection(view: unknown, container: FakeNode, documentRef: FakeDocument, handlers?: unknown): unknown;
  renderRemindersSection(view: unknown, container: FakeNode, documentRef: FakeDocument, handlers?: unknown): unknown;
}

const CONFIG_URL = new URL("../../web/public/areas/config.js", import.meta.url).href;

let cached: Promise<ConfigModule> | null = null;
function loadConfig(): Promise<ConfigModule> {
  if (cached === null) cached = import(CONFIG_URL) as Promise<ConfigModule>;
  return cached;
}

function fakeNode(tag: string): FakeNode {
  const node: FakeNode = {
    tag,
    className: "",
    textContent: "",
    value: "",
    checked: false,
    disabled: false,
    hidden: false,
    open: false,
    type: "",
    min: "",
    step: "",
    placeholder: "",
    name: "",
    id: "",
    title: "",
    href: "",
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
    appendChild(child: FakeNode): void {
      node.append(child);
    },
    replaceChildren(...nodes: FakeNode[]): void {
      for (const child of node.children) child.parent = null;
      node.children = [];
      node.append(...nodes);
    },
    setAttribute(name: string, value: string): void {
      node.attrs[name] = String(value);
    },
    getAttribute(name: string): string | null {
      return node.attrs[name] ?? null;
    },
    removeAttribute(name: string): void {
      delete node.attrs[name];
    },
    addEventListener(type: string, listener: (event?: unknown) => unknown): void {
      const list = node.listeners[type] ?? [];
      list.push(listener);
      node.listeners[type] = list;
    },
    dispatch(type: string, event?: unknown): void {
      for (const listener of [...(node.listeners[type] ?? [])]) {
        listener(event ?? { preventDefault: () => undefined });
      }
    },
    remove(): void {
      if (node.parent === null) return;
      const index = node.parent.children.indexOf(node);
      if (index >= 0) node.parent.children.splice(index, 1);
      node.parent = null;
    },
    focus(): void {
      // The fake document has no focus.
    },
    contains(candidate: FakeNode): boolean {
      if (candidate === node) return true;
      return node.children.some((child) => child.contains(candidate));
    },
  };
  return node;
}

function fakeDocument(): FakeDocument {
  const values = new Map<string, string>();
  return {
    createElement: (tag: string) => fakeNode(tag),
    addEventListener: () => undefined,
    removeEventListener: () => undefined,
    defaultView: {
      location: { hash: "#/config" },
      localStorage: {
        getItem: (name: string) => values.get(name) ?? null,
        setItem: (name: string, value: string) => {
          values.set(name, String(value));
        },
      },
    },
  };
}

function allNodes(root: FakeNode): FakeNode[] {
  return [root, ...root.children.flatMap(allNodes)];
}

function hasClass(node: FakeNode, className: string): boolean {
  return node.className.split(/\s+/u).includes(className);
}

function byClass(root: FakeNode, className: string): FakeNode[] {
  return allNodes(root).filter((node) => hasClass(node, className));
}

function textOf(node: FakeNode): string {
  return [node.textContent, ...node.children.map(textOf)].filter((part) => part.length > 0).join(" ");
}

function buttonByText(root: FakeNode, label: string): FakeNode {
  const found = allNodes(root).find((node) => node.tag === "button" && node.textContent.trim() === label);
  assert.ok(found !== undefined, `missing button '${label}'`);
  return found;
}

function routineFixture(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    area: "config.rotina",
    timeZone: "America/Sao_Paulo",
    weeklyMinutes: 90,
    days: [
      {
        weekday: 1,
        key: "seg",
        label: "segunda",
        minutes: 90,
        slots: [{ start: "19:00", end: "20:30" }],
        start: "19:00",
        end: "20:30",
        text: "19:00–20:30",
      },
      { weekday: 2, key: "ter", label: "terça", minutes: 0, slots: [], start: null, end: null, text: "—" },
    ],
    exceptions: [],
    actions: [],
    ...overrides,
  };
}

function backupRecord(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    backupId: "learner-20261226T231000Z-pre-migration",
    kind: "learner",
    file: "/dados/backups/learner-20261226T231000Z-pre-migration.sqlite",
    sha256: "0".repeat(64),
    bytes: 290816,
    createdAt: "2026-12-26T23:10:00.000Z",
    reason: "pre-migration",
    ...overrides,
  };
}

describe("S-261 — Configurações V3.8 sections", () => {
  it("the routine has one row per weekday with a switch and inline times when on", async () => {
    const config = await loadConfig();
    const body = fakeNode("div");
    config.renderRoutineSection(routineFixture(), body, fakeDocument(), { onCommand: () => {} });
    const rows = byClass(body, "routine-day");
    assert.equal(rows.length, 7, "seven weekday rows");
    const labels = rows.map((row) => byClass(row, "routine-day-label")[0]?.textContent ?? "");
    assert.deepEqual(labels, ["segunda", "terça", "quarta", "quinta", "sexta", "sábado", "domingo"]);
    for (const row of rows) {
      const toggle = allNodes(row).find((node) => node.getAttribute("role") === "switch");
      assert.ok(toggle, "every row has a switch");
      assert.match(textOf(row), /estudo neste dia/u);
    }
    const monday = rows[0]!;
    const mondayInputs = allNodes(monday).filter((node) => node.tag === "input" && node.type === "time");
    assert.equal(mondayInputs.length, 2, "the on day has two inline time inputs");
    assert.equal(mondayInputs[0]?.value, "19:00");
    assert.equal(mondayInputs[1]?.value, "20:30");
    assert.match(textOf(monday), /1 h 30 min/u, "the row computes the duration");
    const tuesday = rows[1]!;
    assert.equal(allNodes(tuesday).filter((node) => node.tag === "input" && node.type === "time").length, 0);
    const tuesdaySwitch = allNodes(tuesday).find((node) => node.getAttribute("role") === "switch")!;
    tuesdaySwitch.checked = true;
    tuesdaySwitch.dispatch("change");
    assert.equal(
      allNodes(tuesday).filter((node) => node.tag === "input" && node.type === "time").length,
      2,
      "turning the day on shows its time inputs",
    );
  });

  it("the routine shows the weekly total and Copiar para os dias úteis", async () => {
    const config = await loadConfig();
    const body = fakeNode("div");
    const view = routineFixture({
      weeklyMinutes: 240,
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
      ],
    });
    config.renderRoutineSection(view, body, fakeDocument(), { onCommand: () => {} });
    assert.match(textOf(body), /4 h por semana/u);
    const copy = buttonByText(body, "Copiar para os dias úteis");
    const monday = byClass(body, "routine-day")[0]!;
    const times = allNodes(monday).filter((node) => node.tag === "input" && node.type === "time");
    times[0]!.value = "08:00";
    times[0]!.dispatch("change");
    times[1]!.value = "09:30";
    times[1]!.dispatch("change");
    assert.match(textOf(body), /1 h 30 min/u);
    copy.dispatch("click");
    const thursday = byClass(body, "routine-day")[3]!;
    const thursdayTimes = allNodes(thursday).filter((node) => node.tag === "input" && node.type === "time");
    assert.equal(thursdayTimes.length, 2, "copy turns a weekday on");
    assert.equal(thursdayTimes[0]?.value, "08:00");
    assert.equal(thursdayTimes[1]?.value, "09:30");
  });

  it("an edited routine shows alterações não salvas until saved", async () => {
    const config = await loadConfig();
    const body = fakeNode("div");
    const commands: string[] = [];
    config.renderRoutineSection(routineFixture(), body, fakeDocument(), {
      onCommand: (command: string) => commands.push(command),
    });
    assert.doesNotMatch(textOf(body), /alterações não salvas/u);
    const monday = byClass(body, "routine-day")[0]!;
    const times = allNodes(monday).filter((node) => node.tag === "input" && node.type === "time");
    times[0]!.value = "18:00";
    times[0]!.dispatch("change");
    assert.match(textOf(body), /alterações não salvas/u);
    assert.deepEqual(commands, [], "nothing is sent before Salvar rotina");
    buttonByText(body, "Salvar rotina").dispatch("click");
    assert.deepEqual(commands, ["/routine set seg 18:00-20:30"]);
    assert.doesNotMatch(textOf(body), /alterações não salvas/u);
  });

  it("backups are grouped by relative day", async () => {
    const config = await loadConfig();
    const body = fakeNode("div");
    const now = "2026-12-26T15:00:00.000Z";
    const records = [
      backupRecord({
        backupId: "learner-20261227T010000Z-manual",
        file: "/dados/backups/learner-20261227T010000Z-manual.sqlite",
        createdAt: "2026-12-27T01:00:00.000Z",
        reason: "manual",
      }),
      backupRecord({
        backupId: "learner-20261225T231000Z-manual",
        file: "/dados/backups/learner-20261225T231000Z-manual.sqlite",
        createdAt: "2026-12-25T23:10:00.000Z",
        reason: "manual",
      }),
      backupRecord({
        backupId: "learner-20261215T120000Z-manual",
        file: "/dados/backups/learner-20261215T120000Z-manual.sqlite",
        createdAt: "2026-12-15T12:00:00.000Z",
        reason: "manual",
      }),
    ];
    config.renderBackupsSection(
      { area: "config.backups", folder: "/dados", last: records[0], records, now, timeZone: "America/Sao_Paulo" },
      body,
      fakeDocument(),
      { onCommand: () => {} },
    );
    const headings = byClass(body, "backup-day__title").map((node) => node.textContent);
    assert.deepEqual(headings, ["Hoje", "Ontem", "ter 15/12"]);
  });

  it("a backup row reads time, reason label, owner and size in KB", async () => {
    const config = await loadConfig();
    const body = fakeNode("div");
    const record = backupRecord();
    config.renderBackupsSection(
      {
        area: "config.backups",
        folder: "/dados",
        last: record,
        records: [record],
        now: "2026-12-26T15:00:00.000Z",
        timeZone: "America/Sao_Paulo",
      },
      body,
      fakeDocument(),
      { onCommand: () => {} },
    );
    const row = byClass(body, "backup-record")[0]!;
    assert.ok(hasClass(row, "action-row"), "each backup is one actionRow");
    assert.equal(byClass(row, "action-row__title")[0]?.textContent, "20:10 — Antes de atualizar o banco");
    assert.equal(byClass(row, "action-row__meta")[0]?.textContent, "Seu progresso · 284 KB");
    const evidence = backupRecord({ backupId: "evidence-1", kind: "evidence", reason: "manual" });
    const second = fakeNode("div");
    config.renderBackupsSection(
      {
        area: "config.backups",
        folder: "/dados",
        last: evidence,
        records: [evidence],
        now: "2026-12-26T15:00:00.000Z",
        timeZone: "America/Sao_Paulo",
      },
      second,
      fakeDocument(),
      { onCommand: () => {} },
    );
    assert.match(textOf(second), /Seus materiais · 284 KB/u);
  });

  it("every BackupReason has a label and an unknown one falls back", async () => {
    const config = await loadConfig();
    const labels: Record<string, string> = {
      manual: "Feito por você",
      "pre-migration": "Antes de atualizar o banco",
      "pre-repair": "Antes de um reparo",
      "pre-restore": "Antes de restaurar",
      "pre-profile-move": "Antes de mudar o perfil",
      "pre-sync": "Antes de sincronizar",
      desconhecido: "Cópia de segurança",
    };
    const records = Object.keys(labels).map((reason, index) =>
      backupRecord({
        backupId: `learner-reason-${index}`,
        file: `/dados/backups/learner-reason-${index}.sqlite`,
        reason,
      }),
    );
    const body = fakeNode("div");
    config.renderBackupsSection(
      {
        area: "config.backups",
        folder: "/dados",
        last: records[0],
        records,
        now: "2026-12-26T15:00:00.000Z",
        timeZone: "America/Sao_Paulo",
      },
      body,
      fakeDocument(),
      { onCommand: () => {} },
    );
    for (const [reason, label] of Object.entries(labels)) {
      assert.ok(textOf(body).includes(label), `${reason} maps to '${label}'`);
    }
  });

  it("the backup id and byte count appear only after Mostrar arquivo", async () => {
    const config = await loadConfig();
    const body = fakeNode("div");
    const record = backupRecord();
    config.renderBackupsSection(
      {
        area: "config.backups",
        folder: "/dados",
        last: record,
        records: [record],
        now: "2026-12-26T15:00:00.000Z",
        timeZone: "America/Sao_Paulo",
      },
      body,
      fakeDocument(),
      { onCommand: () => {} },
    );
    const before = textOf(body);
    assert.doesNotMatch(before, /learner-20261226T231000Z-pre-migration/u);
    assert.doesNotMatch(before, /290816 bytes/u);
    assert.doesNotMatch(before, /\bpre-migration\b/u);
    buttonByText(body, "Mostrar arquivo").dispatch("click");
    const after = textOf(body);
    assert.match(after, /learner-20261226T231000Z-pre-migration/u);
    assert.match(after, /290816 bytes/u);
  });

  it("the restore confirmation names the time and the Antes de restaurar backup", async () => {
    const config = await loadConfig();
    const body = fakeNode("div");
    const commands: string[] = [];
    const record = backupRecord();
    config.renderBackupsSection(
      {
        area: "config.backups",
        folder: "/dados",
        last: record,
        records: [record],
        now: "2026-12-26T15:00:00.000Z",
        timeZone: "America/Sao_Paulo",
      },
      body,
      fakeDocument(),
      { onCommand: (command: string) => commands.push(command) },
    );
    byClass(body, "backup-restore")[0]!.dispatch("click");
    assert.deepEqual(commands, [], "nothing is sent before the confirmation");
    const confirmation = byClass(body, "backup-confirm")[0]!;
    assert.equal(
      byClass(confirmation, "area-note")[0]?.textContent,
      "Restaurar o backup de hoje às 20:10? Antes, o estado atual vira um backup 'Antes de restaurar', para você poder voltar.",
    );
    const buttons = allNodes(confirmation).filter((node) => node.tag === "button");
    assert.deepEqual(
      buttons.map((node) => node.textContent),
      ["Restaurar", "Cancelar"],
    );
    for (const button of buttons) {
      assert.equal(hasClass(button, "btn--primary"), false, "the confirmation has no default button");
    }
    byClass(confirmation, "backup-confirm-yes")[0]!.dispatch("click");
    assert.deepEqual(commands, [`/backup restore ${String(record["backupId"])}`]);
  });

  it("budget values use a decimal comma and Alterar in the row", async () => {
    const config = await loadConfig();
    const body = fakeNode("div");
    const commands: string[] = [];
    config.renderBudgetSection(
      {
        area: "config.orcamento",
        limits: { sessionUsd: 1.25, monthUsd: 10 },
        defaults: { sessionUsd: 0.5, monthUsd: 10 },
        usage: { sessionUsd: 0.25, dayUsd: 1.1, monthUsd: 4.3 },
        actions: [],
      },
      body,
      fakeDocument(),
      { onCommand: (command: string) => commands.push(command) },
    );
    const rows = byClass(body, "action-row");
    assert.equal(rows.length, 2, "one action row per limit");
    assert.match(textOf(body), /US\$ 1,25/u);
    assert.equal(
      allNodes(body).some((node) => node.tag === "button" && node.textContent.trim() === "Atualizar o orçamento"),
      false,
      "the separate refresh command button is gone",
    );
    for (const row of rows) {
      const alter = buttonByText(row, "Alterar");
      assert.ok(hasClass(byClass(row, "action-row__actions")[0]!, "action-row__actions"));
      assert.ok(alter);
    }
    buttonByText(rows[0]!, "Alterar").dispatch("click");
    const sessionInput = byClass(body, "budget-session")[0]!;
    const editor = byClass(body, "budget-limit-editor")[0]!;
    assert.equal(editor.hidden, false);
    sessionInput.value = "2,5";
    buttonByText(editor, "Salvar").dispatch("click");
    assert.deepEqual(commands, ["/budget set session 2.5"]);
    assert.match(textOf(rows[0]!), /US\$ 2,50/u);
  });

  it("reminders render the download, two switches and a closed Como pôr no celular", async () => {
    const config = await loadConfig();
    const body = fakeNode("div");
    config.renderRemindersSection(
      {
        path: "learning-os.ics",
        settings: { icsAuto: false },
        status: "reescrita automática: desligada",
      },
      body,
      fakeDocument(),
      { onCommand: () => {} },
    );
    const calendarRow = byClass(body, "reminder-calendar-row")[0]!;
    assert.ok(calendarRow);
    assert.equal(byClass(calendarRow, "reminder-calendar-title")[0]?.textContent, "Calendário");
    assert.ok(buttonByText(calendarRow, "Baixar calendário (.ics)"));
    const switches = allNodes(body).filter((node) => node.getAttribute("role") === "switch");
    assert.equal(switches.length, 2, "the automatic rewrite and browser switches are two switches");
    assert.match(textOf(body), /Atualizar sozinho a cada sessão/u);
    const help = byClass(body, "reminder-phone-help")[0]!;
    assert.equal(help.tag, "details");
    assert.equal(help.open, false, "the phone help starts closed");
    assert.equal(byClass(help, "reminder-phone-help__summary")[0]?.textContent, "Como pôr no celular");
    assert.match(textOf(help), /Android/u);
    assert.match(textOf(help), /iPhone/u);
    const calendarLine = /arquivo do calendário: learning-os\.ics/gu;
    assert.equal(textOf(body).match(calendarLine)?.length, 1, "the calendar wording appears once");
    assert.equal(textOf(help).match(calendarLine)?.length, 1, "and lives inside the disclosure");
  });
});
