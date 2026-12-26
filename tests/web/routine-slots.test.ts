/**
 * S-267 — routine rows keep every time range of a day.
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

function buttonIn(root: FakeNode, label: string): FakeNode {
  return buttonByText(root, label);
}

function timeInputs(root: FakeNode): FakeNode[] {
  return allNodes(root).filter((node) => node.tag === "input" && node.type === "time");
}

function timeValues(root: FakeNode): string[] {
  return timeInputs(root).map((input) => input.value);
}

function dayFixture(
  weekday: number,
  key: string,
  label: string,
  slots: Record<string, unknown>[],
): Record<string, unknown> {
  const minutes = slots.reduce((total, slot) => {
    const [startHour, startMinute] = String(slot.start ?? "00:00")
      .split(":")
      .map(Number);
    const [endHour, endMinute] = String(slot.end ?? "00:00")
      .split(":")
      .map(Number);
    const start = (startHour ?? 0) * 60 + (startMinute ?? 0);
    const end = (endHour ?? 0) * 60 + (endMinute ?? 0);
    return total + Math.max(0, end - start);
  }, 0);
  return {
    weekday,
    key,
    label,
    minutes,
    slots,
    start: slots[0]?.start ?? null,
    end: slots.at(-1)?.end ?? null,
    text: "",
  };
}

function routineView(days: Record<string, unknown>[], weeklyMinutes: number): Record<string, unknown> {
  return {
    area: "config.rotina",
    timeZone: "America/Sao_Paulo",
    weeklyMinutes,
    days,
    exceptions: [],
    actions: [],
  };
}

function offDays(): Record<string, unknown>[] {
  return [
    dayFixture(2, "ter", "terça", []),
    dayFixture(3, "qua", "quarta", []),
    dayFixture(4, "qui", "quinta", []),
    dayFixture(5, "sex", "sexta", []),
    dayFixture(6, "sáb", "sábado", []),
    dayFixture(0, "dom", "domingo", []),
  ];
}

describe("S-267 — routine slots", () => {
  it("a day with two slots shows two lines and the sum as its duration", async () => {
    const config = await loadConfig();
    const body = fakeNode("div");
    const monday = dayFixture(1, "seg", "segunda", [
      { start: "07:00", end: "08:00" },
      { start: "19:00", end: "21:00" },
    ]);
    config.renderRoutineSection(routineView([monday, ...offDays()], 180), body, fakeDocument(), {
      onCommand: () => {},
    });

    const row = byClass(body, "routine-day")[0]!;
    const lines = byClass(row, "routine-slot");
    assert.equal(lines.length, 2, "one line per slot");
    assert.deepEqual(timeValues(lines[0]!), ["07:00", "08:00"]);
    assert.deepEqual(timeValues(lines[1]!), ["19:00", "21:00"]);
    assert.equal(byClass(row, "routine-day-duration")[0]?.textContent, "3 h");
    assert.match(textOf(body), /3 h por semana/u);
  });

  it("editing one line saves every line of that day, sorted", async () => {
    const config = await loadConfig();
    const body = fakeNode("div");
    const commands: string[] = [];
    const monday = dayFixture(1, "seg", "segunda", [
      { start: "19:00", end: "21:00" },
      { start: "07:00", end: "08:00" },
    ]);
    config.renderRoutineSection(routineView([monday, ...offDays()], 180), body, fakeDocument(), {
      onCommand: (command: string) => commands.push(command),
    });

    const row = byClass(body, "routine-day")[0]!;
    const lines = byClass(row, "routine-slot");
    const endInput = timeInputs(lines[0]!)[1]!;
    endInput.value = "22:00";
    endInput.dispatch("change");
    assert.deepEqual(commands, [], "changes wait for Salvar rotina");
    buttonByText(body, "Salvar rotina").dispatch("click");
    assert.deepEqual(commands, ["/routine set seg 07:00-08:00,19:00-22:00"]);
  });

  it("Adicionar horário adds a line after the last end and Remover drops it", async () => {
    const config = await loadConfig();
    const body = fakeNode("div");
    const monday = dayFixture(1, "seg", "segunda", [{ start: "19:00", end: "20:00" }]);
    config.renderRoutineSection(routineView([monday, ...offDays()], 60), body, fakeDocument(), {
      onCommand: () => {},
    });

    const row = byClass(body, "routine-day")[0]!;
    assert.equal(byClass(row, "routine-slot").length, 1);
    buttonByText(row, "Adicionar horário").dispatch("click");
    const lines = byClass(row, "routine-slot");
    assert.equal(lines.length, 2, "a line is added");
    assert.deepEqual(timeValues(lines[1]!), ["21:00", "22:00"], "prefilled one hour after the last end");
    assert.equal(byClass(row, "routine-day-duration")[0]?.textContent, "2 h");
    buttonIn(lines[1]!, "Remover").dispatch("click");
    const remaining = byClass(row, "routine-slot");
    assert.equal(remaining.length, 1, "Remover drops the line");
    assert.deepEqual(timeValues(remaining[0]!), ["19:00", "20:00"]);
  });

  it("removing the last line turns the day off and saves /routine clear", async () => {
    const config = await loadConfig();
    const body = fakeNode("div");
    const commands: string[] = [];
    const monday = dayFixture(1, "seg", "segunda", [{ start: "19:00", end: "20:00" }]);
    config.renderRoutineSection(routineView([monday, ...offDays()], 60), body, fakeDocument(), {
      onCommand: (command: string) => commands.push(command),
    });

    const row = byClass(body, "routine-day")[0]!;
    buttonIn(byClass(row, "routine-slot")[0]!, "Remover").dispatch("click");
    assert.match(row.className, /\broutine-day--off\b/u);
    assert.equal(timeInputs(row).length, 0, "the off day shows no time inputs");
    assert.match(textOf(body), /alterações não salvas/u);
    buttonByText(body, "Salvar rotina").dispatch("click");
    assert.deepEqual(commands, ["/routine clear seg"]);
  });

  it("overlapping or inverted lines block saving that day with a plain message", async () => {
    const config = await loadConfig();
    const body = fakeNode("div");
    const commands: string[] = [];
    const monday = dayFixture(1, "seg", "segunda", [
      { start: "07:00", end: "08:00" },
      { start: "09:00", end: "10:00" },
    ]);
    const tuesday = dayFixture(2, "ter", "terça", [{ start: "18:00", end: "19:00" }]);
    config.renderRoutineSection(routineView([monday, tuesday, ...offDays().slice(1)], 180), body, fakeDocument(), {
      onCommand: (command: string) => commands.push(command),
    });

    const rows = byClass(body, "routine-day");
    const mondayRow = rows[0]!;
    const tuesdayRow = rows[1]!;
    const mondayLines = byClass(mondayRow, "routine-slot");
    const secondStart = timeInputs(mondayLines[1]!)[0]!;
    secondStart.value = "07:30";
    secondStart.dispatch("change");
    assert.match(textOf(mondayRow), /Horários se sobrepõem/u);
    assert.match(textOf(mondayLines[1]!), /Horários se sobrepõem/u, "the message sits next to the offending line");

    const tuesdayEnd = timeInputs(tuesdayRow)[1]!;
    tuesdayEnd.value = "20:00";
    tuesdayEnd.dispatch("change");
    buttonByText(body, "Salvar rotina").dispatch("click");
    assert.deepEqual(commands, ["/routine set ter 18:00-20:00"], "only the invalid day is withheld");
    assert.match(textOf(body), /alterações não salvas/u, "the unsaved state stays");

    const secondEnd = timeInputs(mondayLines[1]!)[1]!;
    secondEnd.value = "07:00";
    secondEnd.dispatch("change");
    assert.match(textOf(mondayRow), /O fim vem antes do início/u);
    buttonByText(body, "Salvar rotina").dispatch("click");
    assert.deepEqual(commands, ["/routine set ter 18:00-20:00"], "the invalid day is still not sent");
    assert.match(textOf(body), /alterações não salvas/u);
  });

  it("Copiar para os dias úteis copies every Monday line", async () => {
    const config = await loadConfig();
    const body = fakeNode("div");
    const monday = dayFixture(1, "seg", "segunda", [
      { start: "07:00", end: "08:00" },
      { start: "19:00", end: "21:00" },
    ]);
    config.renderRoutineSection(routineView([monday, ...offDays()], 180), body, fakeDocument(), {
      onCommand: () => {},
    });

    buttonByText(body, "Copiar para os dias úteis").dispatch("click");
    const rows = byClass(body, "routine-day");
    for (const index of [1, 2, 3, 4]) {
      const lines = byClass(rows[index]!, "routine-slot");
      assert.equal(lines.length, 2, "every weekday gets both lines");
      assert.deepEqual(timeValues(lines[0]!), ["07:00", "08:00"]);
      assert.deepEqual(timeValues(lines[1]!), ["19:00", "21:00"]);
    }
    assert.equal(byClass(rows[5]!, "routine-slot").length, 0, "Saturday stays off");
    assert.equal(byClass(rows[6]!, "routine-slot").length, 0, "Sunday stays off");
  });

  it("a day's pause is repeated in the saved command", async () => {
    const config = await loadConfig();
    const body = fakeNode("div");
    const commands: string[] = [];
    const monday = dayFixture(1, "seg", "segunda", [
      { start: "07:00", end: "08:00", breakMinutes: 10 },
      { start: "19:00", end: "21:00", breakMinutes: 10 },
    ]);
    config.renderRoutineSection(routineView([monday, ...offDays()], 180), body, fakeDocument(), {
      onCommand: (command: string) => commands.push(command),
    });

    const row = byClass(body, "routine-day")[0]!;
    const secondEnd = timeInputs(byClass(row, "routine-slot")[1]!)[1]!;
    secondEnd.value = "22:00";
    secondEnd.dispatch("change");
    buttonByText(body, "Salvar rotina").dispatch("click");
    assert.deepEqual(commands, ["/routine set seg 07:00-08:00,19:00-22:00 --pausa 10"]);
  });
});
