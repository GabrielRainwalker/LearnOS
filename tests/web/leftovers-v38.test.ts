/**
 * S-276 — leftovers seen in Chromium: Caderno shows each note once, button
 * groups have a gap, the settings menu reads the same data as its sections,
 * Início's Abrir is text-sized on the row and Progresso uses plural.
 */
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { before, describe, it } from "node:test";

import { createDom, type DomShim, installDom, type ShimElement } from "./dom-shim.ts";

interface CadernoModule {
  renderCaderno(
    view: unknown,
    body: ShimElement,
    onCommand: (command: string) => void,
    doc: DomShim["document"],
    options?: Record<string, unknown>,
  ): ShimElement;
}

interface ConfigModule {
  renderConfigArea(config: unknown, body: ShimElement, doc: unknown, handlers?: unknown): unknown;
  renderBackupsSection(view: unknown, body: ShimElement, doc: unknown, handlers?: unknown): unknown;
  renderRemindersSection(view: unknown, body: ShimElement, doc: unknown, handlers?: unknown): unknown;
}

interface InicioModule {
  renderInicio(view: unknown, body: ShimElement, onCommand: (command: string) => void, doc: DomShim["document"]): void;
}

interface ProgressoModule {
  renderProgress(view: unknown, body: ShimElement, onCommand?: (command: string) => void): void;
}

const CADERNO_URL = new URL("../../web/public/areas/caderno.js", import.meta.url).href;
const CONFIG_URL = new URL("../../web/public/areas/config.js", import.meta.url).href;
const INICIO_URL = new URL("../../web/public/areas/inicio.js", import.meta.url).href;
const PROGRESSO_URL = new URL("../../web/public/areas/progresso.js", import.meta.url).href;
const CADERNO_CSS = new URL("../../web/public/areas/caderno.css", import.meta.url);
const COMPONENTS_CSS = new URL("../../web/public/components.css", import.meta.url);
const CONFIG_CSS = new URL("../../web/public/areas/config.css", import.meta.url);
const REVISOES_CSS = new URL("../../web/public/areas/revisoes.css", import.meta.url);
const INICIO_CSS = new URL("../../web/public/areas/inicio.css", import.meta.url);
const PAGE_HREF = "http://127.0.0.1:9/?t=leftovers-v38";

const NOTE_TEXT = "Lei de Bragg: os planos difratam o feixe.";
const META_TEXT = "Cristalografia · cap. 2 · Difração · 04/03 09:05";

let caderno: CadernoModule;
let config: ConfigModule;
let inicio: InicioModule;
let progresso: ProgressoModule;
let initialDom: DomShim;

function allNodes(root: ShimElement): ShimElement[] {
  return [root, ...root.children.flatMap(allNodes)];
}

function byClass(root: ShimElement, className: string): ShimElement[] {
  return allNodes(root).filter((node) => node.classList.contains(className));
}

function buttonByText(root: ShimElement, label: string): ShimElement | undefined {
  return allNodes(root).find((node) => node.tag.toLowerCase() === "button" && node.textContent.trim() === label);
}

function cssBlock(css: string, selector: string): string {
  const start = css.indexOf(selector);
  assert.notEqual(start, -1, `missing ${selector}`);
  const open = css.indexOf("{", start);
  const close = css.indexOf("}", open);
  assert.ok(open !== -1 && close !== -1, `unterminated ${selector}`);
  return css.slice(open + 1, close);
}

function note(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    at: "2026-03-04T09:05",
    text: NOTE_TEXT,
    targetId: "bragg",
    phase: null,
    file: "/tmp/notas/2026-03-04.md",
    target: {
      targetId: "bragg",
      statement: "Demonstre a Lei de Bragg.",
      discipline: "Física",
      sourceId: "manual",
      sourceTitle: "Cristalografia",
      chapterOrd: 2,
      chapterTitle: "Difração",
    },
    ...overrides,
  };
}

function cadernoView(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    area: "caderno",
    notes: [note()],
    query: "",
    targetId: null,
    total: 1,
    folder: "/dados/learning-os/notas",
    exportPath: "/api/notebook/export",
    targets: [{ targetId: "bragg", statement: "Demonstre a Lei de Bragg.", discipline: "Física" }],
    actions: [],
    ...overrides,
  };
}

function configFixture(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    providers: [
      {
        id: "moonshot",
        label: "Moonshot AI",
        labels: ["Moonshot AI"],
        keyConfigured: true,
        keyHint: "…1234",
        env: "MOONSHOT_API_KEY",
      },
    ],
    models: [
      {
        provider: "moonshot",
        id: "kimi-k3",
        label: "Kimi K3",
        reasoning: true,
        input: ["text"],
        cost: { input: 3, output: 15 },
      },
    ],
    current: { provider: "moonshot", id: "kimi-k3" },
    default: { provider: "moonshot", id: "kimi-k3" },
    features: [],
    routine: {
      area: "config.rotina",
      timeZone: "America/Sao_Paulo",
      weeklyMinutes: 240,
      days: [],
      exceptions: [],
      actions: [],
    },
    reminders: {
      path: "learning-os.ics",
      settings: { icsAuto: false },
      status: "reescrita automática: desligada",
      actions: [],
    },
    backups: {
      area: "config.backups",
      folder: "/tmp/dados",
      last: {
        backupId: "learner-20261226T231000Z-pre-migration",
        kind: "learner",
        file: "/tmp/dados/learner-20261226T231000Z-pre-migration.sqlite",
        sha256: "0".repeat(64),
        bytes: 290816,
        createdAt: "2026-12-26T23:10:00.000Z",
        reason: "pre-migration",
      },
      records: [],
      now: "2026-12-26T15:00:00.000Z",
      timeZone: "America/Sao_Paulo",
      actions: [],
    },
    sync: {
      deviceName: "este computador",
      folder: "",
      autoExport: false,
      lastSync: null,
      status: "no_folder",
      statusText: "pasta de sync não configurada",
      conflict: null,
      error: null,
      actions: [],
    },
    budget: {
      limits: { sessionUsd: 0.5, monthUsd: 10 },
      defaults: { sessionUsd: 0.5, monthUsd: 10 },
      usage: { sessionUsd: 0, dayUsd: 0, monthUsd: 0 },
      actions: [],
    },
    profiles: {
      active: "gabriel",
      profiles: [{ name: "gabriel", active: true }],
      actions: [],
    },
    theme: "light",
    sobre: {
      version: "3.8.0",
      commit: "abc1234",
      dataFolder: "/tmp/dados",
      piVersion: "1.5.2",
      nodeVersion: "v22.13.0",
      links: [],
    },
    ...overrides,
  };
}

function navValue(body: ShimElement, label: string): string | null {
  const item = byClass(body, "config-nav__item").find(
    (candidate) => byClass(candidate, "config-nav__link")[0]?.textContent.trim() === label,
  );
  assert.ok(item !== undefined, `missing menu item ${label}`);
  const value = byClass(item, "config-nav__value")[0];
  return value === undefined ? null : value.textContent.trim();
}

before(async () => {
  initialDom = createDom({ href: PAGE_HREF, hash: "#/inicio" });
  installDom(initialDom);
  caderno = (await import(CADERNO_URL)) as CadernoModule;
  config = (await import(CONFIG_URL)) as ConfigModule;
  inicio = (await import(INICIO_URL)) as InicioModule;
  progresso = (await import(PROGRESSO_URL)) as ProgressoModule;
});

describe("S-276 — Chromium leftovers", () => {
  it("a recent note appears once in Caderno, with one origin line", () => {
    const dom = createDom({ href: PAGE_HREF, hash: "#/caderno" });
    installDom(dom);
    const body = dom.document.createElement("div");
    caderno.renderCaderno(cadernoView(), body, () => {}, dom.document);

    const text = body.textContent;
    assert.equal(text.split(NOTE_TEXT).length - 1, 1, "the note text appears once");
    const metas = byClass(body, "caderno-note-meta");
    assert.equal(metas.length, 1, "one muted origin line");
    assert.equal(metas[0]?.textContent, META_TEXT);
    assert.equal(text.split(META_TEXT).length - 1, 1, "the origin line appears once");

    const noteButton = byClass(body, "caderno-note")[0];
    assert.ok(noteButton !== undefined && noteButton.tag.toLowerCase() === "button");
    noteButton.dispatchEvent({ type: "click" });
    assert.equal(byClass(body, "caderno-note-meta").length, 1, "clicking the note keeps it once");

    const second = dom.document.createElement("div");
    caderno.renderCaderno(
      cadernoView({ notes: [note(), note({ at: "2026-03-05T08:00", text: "Quicksort: pior caso." })] }),
      second,
      () => {},
      dom.document,
    );
    const buttons = byClass(second, "caderno-note");
    assert.equal(buttons.length, 2);
    buttons[1]?.dispatchEvent({ type: "click" });
    assert.ok(byClass(second, "caderno-note")[1]?.classList.contains("selected"), "clicking opens the note");
  });

  it("Caderno has no second title and keeps the notes folder inside Detalhes técnicos", () => {
    const dom = createDom({ href: PAGE_HREF, hash: "#/caderno" });
    installDom(dom);
    const body = dom.document.createElement("div");
    caderno.renderCaderno(cadernoView(), body, () => {}, dom.document);

    assert.equal(
      allNodes(body).some((node) => node.tag.toLowerCase() === "h3" && node.textContent.trim() === "Caderno"),
      false,
      "no second Caderno title inside the area",
    );
    assert.equal(
      body.textContent.includes("suas anotações, ligadas ao que você estuda"),
      false,
      "the loose description is gone",
    );
    const search = byClass(body, "caderno-search-field")[0];
    const filter = byClass(body, "caderno-filter-target")[0];
    const header = byClass(body, "caderno-header")[0];
    assert.ok(search !== undefined && filter !== undefined && header !== undefined);
    assert.equal(search.parentElement, header, "the search field sits in the header row");
    assert.equal(filter.parentElement, header, "the subject filter shares the header row");
    const headerRule = cssBlock(readFileSync(CADERNO_CSS, "utf8"), ".caderno-header");
    assert.match(headerRule, /align-items:\s*flex-end/u, "the row aligns at the bottom");
    assert.match(headerRule, /display:\s*flex/u);
    assert.match(headerRule, /flex-wrap:\s*wrap/u);

    const details = allNodes(body).find(
      (node) =>
        node.tag.toLowerCase() === "details" &&
        byClass(node, "caderno-folder-summary").some((summary) => summary.textContent === "Detalhes técnicos"),
    );
    assert.ok(details !== undefined, "the folder is in Detalhes técnicos");
    assert.equal(details.open, false, "the disclosure starts closed");
    assert.match(details.textContent, /\/dados\/learning-os\/notas/u);
    assert.doesNotMatch(body.textContent.replace(details.textContent, ""), /\/dados\/learning-os\/notas/u);
  });

  it("the button groups of Caderno, Backup and Lembretes share a class with a gap", () => {
    const dom = createDom({ href: PAGE_HREF, hash: "#/config" });
    installDom(dom);

    const cadernoBody = dom.document.createElement("div");
    caderno.renderCaderno(cadernoView(), cadernoBody, () => {}, dom.document);
    const notesButton = buttonByText(cadernoBody, "Nova nota");
    const scanButton = buttonByText(cadernoBody, "Anexar foto ou scan");
    const exportLink = byClass(cadernoBody, "caderno-export")[0];
    assert.ok(notesButton && scanButton && exportLink);
    assert.equal(notesButton.parentElement, exportLink.parentElement, "Caderno actions share one group");
    assert.equal(scanButton.parentElement, exportLink.parentElement);

    const backupBody = dom.document.createElement("div");
    config.renderBackupsSection(
      {
        area: "config.backups",
        folder: "/tmp/dados",
        last: null,
        records: [],
        actions: [],
      },
      backupBody,
      dom.document,
      { onCommand: () => {} },
    );
    const backupNow = buttonByText(backupBody, "Fazer backup agora");
    const folderButton = buttonByText(backupBody, "Trocar pasta");
    assert.ok(backupNow && folderButton);
    assert.equal(backupNow.parentElement, folderButton.parentElement, "Backup actions share one group");

    const remindersBody = dom.document.createElement("div");
    config.renderRemindersSection(
      {
        path: "learning-os.ics",
        settings: { icsAuto: false },
        status: "reescrita automática: desligada",
      },
      remindersBody,
      dom.document,
      { onCommand: () => {} },
    );
    const download = buttonByText(remindersBody, "Baixar calendário (.ics)");
    const status = buttonByText(remindersBody, "Ver estado dos lembretes");
    assert.ok(download && status);
    assert.equal(download.parentElement, status.parentElement, "Lembretes actions share one group");

    const groups = [notesButton.parentElement, backupNow.parentElement, download.parentElement];
    const shared = groups[0]?.className
      .split(/\s+/u)
      .filter((token) => token.length > 0 && groups.every((group) => group?.classList.contains(token)));
    assert.ok(shared !== undefined && shared.length > 0, "the three groups share a class");
    const groupClass = shared[0];
    assert.ok(groupClass !== undefined);
    const rule = cssBlock(readFileSync(COMPONENTS_CSS, "utf8"), `.${groupClass}`);
    assert.match(rule, /gap:\s*var\(--space-2\)/u, "components.css gives the group a gap");
    assert.match(rule, /flex-wrap:\s*wrap/u, "components.css lets the group wrap");
    for (const cssPath of [CADERNO_CSS, CONFIG_CSS, REVISOES_CSS]) {
      assert.doesNotMatch(
        readFileSync(cssPath, "utf8"),
        new RegExp(`\\.${groupClass}\\s*\\{`, "u"),
        `${cssPath.pathname} does not define a second .${groupClass}`,
      );
    }
  });

  it("the settings menu shows the last backup and the weekly total from the same data as the sections", () => {
    const dom = createDom({ href: PAGE_HREF, hash: "#/config" });
    installDom(dom);
    const body = dom.document.createElement("div");
    config.renderConfigArea(configFixture(), body, dom.document);

    assert.equal(navValue(body, "Rotina"), "4 h por semana");
    assert.equal(navValue(body, "Backup"), "último: hoje, 20:10");
    const routine = byClass(body, "config-routine")[0];
    assert.ok(routine !== undefined);
    assert.match(routine.textContent, /4 h por semana/u);
    const backup = byClass(body, "config-backups")[0];
    assert.ok(backup !== undefined);
    assert.match(backup.textContent, /último backup: hoje às 20:10/u);
  });

  it("the settings menu shows no value before the data has loaded", () => {
    const dom = createDom({ href: PAGE_HREF, hash: "#/config" });
    installDom(dom);
    const body = dom.document.createElement("div");
    config.renderConfigArea(
      configFixture({
        routine: undefined,
        reminders: undefined,
        backups: undefined,
        sync: undefined,
        budget: undefined,
        profiles: undefined,
        sobre: undefined,
      }),
      body,
      dom.document,
    );

    assert.equal(navValue(body, "Rotina"), null, "Rotina shows nothing before loading");
    assert.equal(navValue(body, "Backup"), null, "Backup shows nothing before loading");
    assert.equal(navValue(body, "Lembretes"), null, "Lembretes shows nothing before loading");
    assert.equal(navValue(body, "Dois computadores"), null);
    assert.equal(navValue(body, "Orçamento"), null);
    const nav = byClass(body, "config-nav")[0];
    assert.ok(nav !== undefined);
    assert.doesNotMatch(nav.textContent, /sem backup|não definida/u);
  });

  it("the Hoje items have a text-sized Abrir on the item's line", () => {
    const dom = createDom({ href: PAGE_HREF, hash: "#/inicio" });
    installDom(dom);
    const body = dom.document.createElement("div");
    inicio.renderInicio(
      {
        area: "inicio",
        date: "2026-12-14",
        dateLabel: "segunda, 14 de dezembro",
        greeting: "Boa tarde",
        routine: { timeZone: "UTC", minutes: 120, slots: [], exception: false, label: "19:00–21:00" },
        plan: [{ kind: "continue", label: "Continuar · cap. 2", minutes: 30, command: "/study livro" }],
        plannedMinutes: 30,
        minutesAvailable: 120,
        concurso: null,
        resume: null,
        week: [],
        actions: [],
      },
      body,
      () => {},
      dom.document,
    );

    const item = byClass(body, "inicio-block")[0];
    assert.ok(item !== undefined);
    const open = buttonByText(item, "Abrir");
    assert.ok(open !== undefined);
    assert.equal(open.parentElement, item, "Abrir is on the item's own line");
    assert.equal(byClass(item, "inicio-block-label").length, 1);
    assert.equal(byClass(item, "inicio-block-minutes").length, 1);
    assert.equal(open.parentElement?.children.at(-1), open, "Abrir is at the right of the line");
    const css = readFileSync(INICIO_CSS, "utf8");
    const rule = cssBlock(css, ".inicio-block-open");
    assert.match(rule, /width:\s*auto/u, "Abrir is text-sized");
    assert.match(rule, /justify-self:\s*end/u, "Abrir sits at the right");
  });

  it("one finished material reads 1 material concluído", () => {
    const dom = createDom({ href: PAGE_HREF, hash: "#/progresso/estudo" });
    installDom(dom);
    const body = dom.document.createElement("div");
    const finishedBook = {
      sourceId: "livro-a",
      title: "Estruturas de dados",
      chapters: [
        {
          number: 1,
          title: "Introdução",
          byCategory: {
            reconhecer: { met: 1, total: 1 },
            aplicar: { met: 1, total: 1 },
            relacionar: { met: 1, total: 1 },
          },
        },
      ],
    };
    progresso.renderProgress({ estudo: [finishedBook] }, body, () => {});

    const summary = byClass(body, "progress-finished-summary")[0];
    assert.equal(summary?.textContent, "1 material concluído");
  });
});
