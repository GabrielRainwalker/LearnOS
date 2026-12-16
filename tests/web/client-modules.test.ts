/**
 * S-220 — the web client split: app.js is the entry point, the shell modules
 * keep every former export, the module graph loads with the token, areas get
 * their own tokenised stylesheet link and the design-rules helper flags the
 * V3.6 §4 violations.
 */
import assert from "node:assert/strict";
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, before, describe, it } from "node:test";

import { type RunningWebServer, startWebServer } from "../../web/server.ts";
import {
  createDom,
  type DomShim,
  installDom,
  type ShimDocument,
  type ShimElement,
  type ShimFetch,
  type ShimResponse,
} from "./dom-shim.ts";
import { assertDesignRules } from "./helpers/design-rules.ts";

const APP_URL = new URL("../../web/public/app.js", import.meta.url).href;
const APP_FILE = new URL("../../web/public/app.js", import.meta.url);

const FORMER_EXPORTS = [
  "storedThemeChoice",
  "applyInitialTheme",
  "versionBannerNotice",
  "MENU",
  "PALETTE_AREAS",
  "PALETTE_COMMANDS",
  "COMMAND_FOCUS_MS",
  "paletteKey",
  "commandControls",
  "openCommandArea",
  "attachAreaCommandPalette",
  "AREAS",
  "PROVAS_TABS",
  "initialState",
  "reduce",
  "visibleWidgetLines",
  "dismissToast",
  "TOAST_TTL_MS",
  "expireToasts",
  "assistantError",
  "errorHint",
  "markdownBlocks",
  "renderMarkdown",
  "renderMessageBody",
  "SOURCE_MASK",
  "TECHNICAL_LABEL",
  "renderedInstruction",
  "carryMessageDetails",
  "attemptNoticeText",
  "scheduleNoticeText",
  "noticesFromDetails",
  "learnerTextWithoutNotices",
  "learnerTranscript",
  "transcriptText",
  "shortStatusText",
  "headerStatusText",
  "roleLabel",
  "renderMessage",
  "renderPlainText",
  "echoLearnerCommand",
  "applyPiRecord",
  "renderMessageWithLevel",
  "renderMapSvg",
  "renderDisciplines",
  "renderLibrary",
  "renderProgress",
  "renderReviews",
  "provasTabFor",
  "examCommand",
  "renderExamForm",
  "examRemainingMs",
  "examClockText",
  "examHeaderText",
  "updateExamHeader",
  "examLineCount",
  "reviewPrompt",
  "renderExamCard",
  "renderExamReport",
  "renderProvasView",
  "modelGroups",
  "filterModelGroups",
  "renderModelPicker",
  "keyStatus",
  "renderKeyRow",
  "renderConfigArea",
  "modelChipLabel",
  "renderAreaView",
  "AREA_CONTEXT",
  "contextForArea",
  "SESSION_IDLE_MS",
  "sessionIdle",
  "idleSessionLines",
  "idleSessionActions",
  "SESSION_HASH",
  "CONCURSOS_HASH",
  "isSessionHash",
  "sessionLocation",
  "estudarMaterialId",
  "estudarMaterialHash",
  "estudarMaterialHeader",
  "materialOpeningPlan",
  "materialStream",
  "storeMaterialStream",
  "clearMaterialStream",
  "applyMaterialRecord",
  "materialTranscript",
  "collapseQuestionNotice",
  "plainContextForArea",
  "renderContextColumn",
];

const FAKE_PI = `#!/usr/bin/env node
process.stdin.resume();
process.stdin.on("data", () => {});
process.stdin.on("end", () => process.exit(0));
`;

function isModulePath(specifier: string): boolean {
  return (
    specifier.startsWith("./") ||
    specifier.startsWith("../") ||
    specifier.startsWith("/") ||
    specifier.startsWith("http://") ||
    specifier.startsWith("https://")
  );
}

function referenceUrls(source: string, base: URL, token: string): URL[] {
  const urls: URL[] = [];
  for (const match of source.matchAll(/\bimport\s*\(\s*`([^`]*)`\s*\)/g)) {
    const template = match[1];
    if (template === undefined) continue;
    const interpolation = template.indexOf("${");
    const literal = interpolation === -1 ? template : template.slice(0, interpolation);
    if (!isModulePath(literal)) continue;
    const url = new URL(literal, base);
    if (interpolation !== -1) url.searchParams.set("t", token);
    urls.push(url);
  }
  for (const match of source.matchAll(/\bimport\s*\(\s*["']([^"']+)["']\s*\)/g)) {
    const specifier = match[1];
    if (specifier !== undefined && isModulePath(specifier)) urls.push(new URL(specifier, base));
  }
  return urls;
}

async function loadModuleGraph(origin: string, token: string): Promise<Map<string, number>> {
  const queue: URL[] = [new URL(`/?t=${token}`, origin)];
  const statuses = new Map<string, number>();
  while (queue.length > 0) {
    const url = queue.shift();
    if (url === undefined) break;
    if (statuses.has(url.pathname)) continue;
    const response = await fetch(url);
    statuses.set(url.pathname, response.status);
    assert.equal(response.status, 200, `${url.pathname} must load with the token, got ${response.status}`);
    queue.push(...referenceUrls(await response.text(), url, token));
  }
  return statuses;
}

function reply(status: number, payload: unknown): ShimResponse {
  return {
    ok: status >= 200 && status < 300,
    status,
    json: async () => payload,
    text: async () => JSON.stringify(payload),
  };
}

function element(doc: ShimDocument, tag: string, id?: string): ShimElement {
  const node = doc.createElement(tag);
  if (id !== undefined) node.id = id;
  return node;
}

function buildShell(doc: ShimDocument): { areaBody: ShimElement } {
  const header = element(doc, "header");
  const connection = element(doc, "span", "connection");
  header.append(connection);

  const main = element(doc, "main", "main-column");
  const menu = element(doc, "nav", "menu");
  const conversation = element(doc, "section", "conversation");
  const widgetSection = element(doc, "section", "widget");
  const widget = element(doc, "div", "widget");
  widgetSection.append(widget);
  const toasts = element(doc, "div", "toasts");
  const footer = element(doc, "footer");
  const form = element(doc, "form", "input-form");
  const field = element(doc, "textarea", "text");
  const submit = element(doc, "button");
  submit.type = "submit";
  submit.textContent = "Enviar";
  form.append(field, submit);
  footer.append(form);
  const contextColumn = element(doc, "div", "context-column");
  const areaView = element(doc, "section", "area-view");
  const areaHeading = element(doc, "h2", "area-title");
  const areaBody = element(doc, "div", "area-body");
  const areaActions = element(doc, "div", "area-actions");
  areaView.append(areaHeading, areaBody, areaActions);

  main.append(menu, conversation, widgetSection, toasts, footer, contextColumn, areaView);
  doc.body.append(header, main);
  return { areaBody };
}

async function settle(): Promise<void> {
  for (let step = 0; step < 40; step += 1) {
    await new Promise<void>((resolve) => setImmediate(resolve));
  }
}

describe("S-220 — split web client", () => {
  let tempDir = "";
  let running: RunningWebServer | null = null;

  before(async () => {
    tempDir = mkdtempSync(join(tmpdir(), "learning-os-s220-"));
    const workspace = join(tempDir, "workspace");
    const profileDir = join(tempDir, "profile");
    mkdirSync(workspace, { recursive: true });
    mkdirSync(profileDir, { recursive: true });
    const fakePi = join(tempDir, "fake-pi.mjs");
    writeFileSync(fakePi, FAKE_PI, "utf8");
    chmodSync(fakePi, 0o755);
    running = await startWebServer({ port: 0, workspace, dataDir: tempDir, profileDir, piBin: fakePi });
  });

  after(async () => {
    if (running !== null) await running.close();
    rmSync(tempDir, { recursive: true, force: true });
  });

  it("app.js is under 400 lines and every former export is still importable from it", async () => {
    const source = readFileSync(APP_FILE, "utf8");
    const lines = source.split("\n").length - (source.endsWith("\n") ? 1 : 0);
    assert.ok(lines < 400, `app.js must stay under 400 lines, got ${lines}`);

    const app = (await import(APP_URL)) as Record<string, unknown>;
    for (const name of FORMER_EXPORTS) {
      assert.ok(name in app, `${name} must still be exported from app.js`);
      assert.notEqual(app[name], undefined, `${name} must have a value`);
    }
  });

  it("the whole module graph loads through the server with the token", async () => {
    assert.ok(running !== null, "the server must be running");
    const statuses = await loadModuleGraph(`http://127.0.0.1:${running.port}`, running.token);
    for (const path of [
      "/app.js",
      "/shell/header.js",
      "/shell/banners.js",
      "/shell/palette.js",
      "/shell/stream.js",
      "/shell/material.js",
      "/shell/context.js",
      "/shell/router.js",
    ]) {
      assert.equal(statuses.get(path), 200, `${path} must be reached and answer 200`);
    }
    for (const path of ["/app.js", "/shell/header.js", "/shell/router.js"]) {
      const response = await fetch(new URL(path, `http://127.0.0.1:${running.port}`));
      assert.equal(response.status, 401, `${path} stays behind the token gate`);
    }
  });

  it("an area css file is linked when its area opens and removed when it closes", async () => {
    const href = "http://127.0.0.1:9/?t=css-token";
    const fetchStub: ShimFetch = async (input) => {
      const url = new URL(typeof input === "string" ? input : input.href, href);
      if (url.pathname === "/areas/inicio.css") return reply(200, "body {}");
      if (url.pathname === "/api/version") return reply(200, { stale: false });
      if (url.pathname === "/api/widget") return reply(200, { widget: [], status: null });
      if (url.pathname === "/api/view/estudar.capitulos") {
        return reply(200, { area: "estudar.capitulos", sources: [], continueCards: [], concursosInProgress: 0 });
      }
      return reply(404, {});
    };
    const dom: DomShim = createDom({ href, hash: "#/estudar", fetch: fetchStub });
    buildShell(dom.document);
    installDom(dom);

    const url = new URL(APP_URL);
    url.searchParams.set("case", "area-css");
    await import(url.href);
    await settle();

    dom.window.location.hash = "#/inicio";
    dom.window.dispatchEvent({ type: "hashchange" });
    await settle();

    const links = dom.document.querySelectorAll("link");
    const areaLink = links.find((link) => String(link.getAttribute("href") ?? link.href).includes("/areas/inicio.css"));
    assert.ok(areaLink, "opening Início links its area stylesheet");
    assert.equal(areaLink.getAttribute("rel"), "stylesheet");
    const linkedHref = String(areaLink.getAttribute("href") ?? areaLink.href);
    assert.match(linkedHref, /\?t=css-token$/, "the stylesheet link carries the session token (S-173)");

    dom.window.location.hash = "#/estudar";
    dom.window.dispatchEvent({ type: "hashchange" });
    await settle();

    const remaining = dom.document
      .querySelectorAll("link")
      .filter((link) => String(link.getAttribute("href") ?? link.href).includes("/areas/inicio.css"));
    assert.deepEqual(remaining, [], "closing the area removes its stylesheet link");
  });

  it("assertDesignRules flags a raw code, an ISO date, dot money, two primary buttons and a native select", () => {
    const { document: doc } = createDom();

    const root = (build: (parent: ShimElement) => void): ShimElement => {
      const container = doc.createElement("div");
      build(container);
      return container;
    };

    const raw = root((container) => {
      const note = doc.createElement("p");
      note.textContent = "o gargalo é sem_modelo";
      container.append(note);
    });
    assert.throws(() => assertDesignRules(raw, { area: "teste" }), /raw id or internal code/i);

    const iso = root((container) => {
      const note = doc.createElement("p");
      note.textContent = "vence em 2026-12-10T20:01:05.923Z";
      container.append(note);
    });
    assert.throws(() => assertDesignRules(iso, { area: "teste" }), /ISO timestamp/i);

    const money = root((container) => {
      const note = doc.createElement("p");
      note.textContent = "custo US$ 1.25";
      container.append(note);
    });
    assert.throws(() => assertDesignRules(money, { area: "teste" }), /dot-decimal money/i);

    const primary = root((container) => {
      const card = doc.createElement("article");
      card.className = "card";
      for (const label of ["Salvar", "Enviar"]) {
        const button = doc.createElement("button");
        button.className = "button--primary";
        button.textContent = label;
        card.append(button);
      }
      container.append(card);
    });
    assert.throws(() => assertDesignRules(primary, { area: "teste" }), /more than one primary action/i);

    const select = root((container) => {
      const control = doc.createElement("select");
      container.append(control);
    });
    assert.throws(() => assertDesignRules(select, { area: "teste" }), /native <select>/i);

    const clean = root((container) => {
      const card = doc.createElement("article");
      card.className = "card";
      const button = doc.createElement("button");
      button.className = "button--primary";
      button.textContent = "Continuar";
      const code = doc.createElement("code");
      code.textContent = "sem_modelo";
      const technical = doc.createElement("section");
      technical.className = "technical-entries";
      const technicalText = doc.createElement("p");
      technicalText.textContent = "2026-12-10T20:01:05.923Z · US$ 1.25";
      technical.append(technicalText);
      card.append(button, code, technical);
      container.append(card);
    });
    assert.doesNotThrow(() => assertDesignRules(clean, { area: "teste" }));
  });
});
