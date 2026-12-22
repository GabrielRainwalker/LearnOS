/**
 * S-230 — Idiomas without file paths, and a Caderno that explains itself when
 * closed: V3.7 tokens and lists, transcript uploads, empty-list actions, the
 * closed Caderno panel and the design-rule gate for both areas.
 */
import assert from "node:assert/strict";
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { request as httpRequest } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { before, describe, it } from "node:test";

import { loadCatalogSet } from "../../src/packs/catalog.ts";
import { MAX_TRANSCRIPT_BYTES } from "../../web/routes/uploads.ts";
import { type RunningWebServer, startWebServer } from "../../web/server.ts";
import { CADERNO_CLOSED_WHEN, CADERNO_CLOSED_WHY, CadernoClosedError, caderno } from "../../web/views/caderno.ts";
import { createDom, installDom, type ShimDocument, type ShimElement, type ShimResponse } from "./dom-shim.ts";
import { assertDesignRules } from "./helpers/design-rules.ts";

interface IdiomasModule {
  TRANSCRIPT_ACCEPT: string;
  renderIdiomas(
    view: unknown,
    body: ShimElement,
    onCommand: (command: string) => void,
    doc?: ShimDocument,
  ): ShimElement;
  renderEscuta(
    view: unknown,
    body: ShimElement,
    handlers?: { onCommand?: (command: string) => void },
    doc?: ShimDocument,
  ): ShimElement;
}

interface CadernoModule {
  CLOSED_LABEL: string;
  CLOSED_WHY: string;
  CLOSED_WHEN: string;
  CLOSED_ACTION_LABEL: string;
  renderCaderno(
    view: unknown,
    body: ShimElement,
    onCommand: (command: string) => void,
    doc?: ShimDocument,
    options?: Record<string, unknown>,
  ): ShimElement;
  renderCadernoClosed(body: ShimElement, doc?: ShimDocument, destination?: string): ShimElement;
  render(body: ShimElement, doc?: ShimDocument, options?: Record<string, unknown>): ShimElement;
}

interface FakeFile {
  name: string;
  arrayBuffer(): Promise<ArrayBuffer>;
}

const IDIOMAS_URL = new URL("../../web/public/areas/idiomas.js", import.meta.url).href;
const CADERNO_URL = new URL("../../web/public/areas/caderno.js", import.meta.url).href;
const APP_CSS = new URL("../../web/public/app.css", import.meta.url);
const COMPONENTS_CSS = new URL("../../web/public/components.css", import.meta.url);
const IDIOMAS_CSS = new URL("../../web/public/areas/idiomas.css", import.meta.url);
const PAGE_HREF = "http://127.0.0.1:9/?t=s230-v36";

let idiomas: IdiomasModule;
let cadernoModule: CadernoModule;

function reply(status: number, payload: unknown): ShimResponse {
  return {
    ok: status >= 200 && status < 300,
    status,
    json: async () => payload,
    text: async () => JSON.stringify(payload),
  };
}

function allNodes(root: ShimElement): ShimElement[] {
  return [root, ...root.children.flatMap(allNodes)];
}

function byClass(root: ShimElement, className: string): ShimElement[] {
  return allNodes(root).filter((node) => node.classList.contains(className));
}

function buttonByText(root: ShimElement, label: string): ShimElement | undefined {
  return allNodes(root).find((node) => node.tag.toLowerCase() === "button" && node.textContent.trim() === label);
}

function linkByText(root: ShimElement, label: string): ShimElement | undefined {
  return allNodes(root).find((node) => node.tag.toLowerCase() === "a" && node.textContent.trim() === label);
}

function tick(): Promise<void> {
  return new Promise((resolve) => setImmediate(resolve));
}

async function settle(): Promise<void> {
  for (let step = 0; step < 20; step += 1) await tick();
}

function textOf(node: ShimElement): string {
  return node.textContent;
}

function fileOf(name: string, text: string): FakeFile {
  const bytes = new TextEncoder().encode(text);
  return {
    name,
    async arrayBuffer(): Promise<ArrayBuffer> {
      return bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength);
    },
  };
}

const IDIOMAS_VIEW = {
  area: "idiomas",
  selected: "en",
  languages: [
    { id: "en", label: "Inglês", available: true },
    { id: "pt", label: "Português", available: true },
  ],
  addLanguageLabel: "+ adicionar idioma",
  session: [
    { kind: "vocabulary", label: "Vocabulário", detail: "2 cartões vencidos · 6 min", command: null },
    {
      kind: "listening",
      label: "Escuta",
      detail: "Tidal power · 2 perguntas · 7 min",
      command: "/listening items listening-1",
    },
  ],
  minutes: 20,
  noLookup: true,
  streakDays: 2,
  vocabulary: {
    due: 1,
    words: [{ text: "turbine", origin: "mistake", segmentTitle: "Tidal power" }],
  },
  readings: [],
  listening: null,
  listeningSegments: [
    {
      segmentId: "listening-1",
      title: "Tidal power",
      lang: "en",
      startSec: 45,
      endSec: 150,
      url: "https://www.youtube.com/watch?v=abc123",
      level: "B1",
      itemCount: 2,
    },
  ],
  videos: [
    {
      segmentId: "video-1",
      title: "Tidal power",
      url: "https://www.youtube.com/watch?v=abc123",
      startSec: 45,
      endSec: 150,
      provenance: "palestra",
      targetIds: [],
    },
  ],
  actions: [],
};

const EMPTY_IDIOMAS_VIEW = {
  ...IDIOMAS_VIEW,
  session: [],
  listeningSegments: [],
  videos: [],
};

const CADERNO_VIEW = {
  area: "caderno",
  notes: [
    {
      at: "2026-03-04T09:05",
      text: "Lei de Bragg: os planos difratam o feixe.",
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
    },
  ],
  query: "",
  targetId: null,
  total: 1,
  folder: "/tmp/notas",
  exportPath: "/api/notebook/export",
  targets: [{ targetId: "bragg", statement: "Demonstre a Lei de Bragg.", discipline: "Física" }],
  actions: [],
};

function cssBlock(css: string, selector: string): string {
  const start = css.indexOf(selector);
  assert.notEqual(start, -1, `missing ${selector}`);
  const open = css.indexOf("{", start);
  const close = css.indexOf("}", open);
  assert.ok(open !== -1 && close !== -1, `unterminated ${selector}`);
  return css.slice(open + 1, close);
}

before(async () => {
  const dom = createDom({ href: PAGE_HREF, hash: "#/idiomas" });
  installDom(dom);
  idiomas = (await import(IDIOMAS_URL)) as IdiomasModule;
  cadernoModule = (await import(CADERNO_URL)) as CadernoModule;
});

describe("S-230 — Idiomas and Caderno in V3.7", () => {
  it("the area follows the V3.7 tokens: serif page title, hairline lists, at most one primary button per block", () => {
    const appCss = readFileSync(APP_CSS, "utf8");
    const componentsCss = readFileSync(COMPONENTS_CSS, "utf8");
    const idiomasCss = readFileSync(IDIOMAS_CSS, "utf8");

    const pageTitle = cssBlock(appCss, "header h1");
    assert.match(pageTitle, /font-family:\s*var\(--font-serif\)/u);
    assert.match(pageTitle, /font-size:\s*var\(--text-title\)/u);
    const sectionTitle = cssBlock(idiomasCss, ".area-section-title");
    assert.match(sectionTitle, /font-family:\s*var\(--font-serif\)/u);
    assert.match(sectionTitle, /font-size:\s*var\(--text-section\)/u);

    const ruleList = cssBlock(componentsCss, ".rule-list > *");
    assert.match(ruleList, /border-top:\s*1px solid var\(--rule\)/u);
    assert.doesNotMatch(idiomasCss, /#[0-9a-fA-F]{3,8}\b/u, "the area CSS has no literal colours");
    assert.doesNotMatch(idiomasCss, /\b(?:rgb|hsl)a?\(/iu, "the area CSS has no literal colours");
    for (const match of idiomasCss.matchAll(
      /^\s*(?:color|background(?:-color)?|font-family|font-size):\s*([^;]+);/gmu,
    )) {
      assert.match(match[1] ?? "", /var\(--/u, "colour and type come from tokens");
    }

    const dom = createDom({ href: PAGE_HREF, hash: "#/idiomas" });
    installDom(dom);
    const body = dom.document.createElement("div");
    idiomas.renderIdiomas(IDIOMAS_VIEW, body, () => {}, dom.document);

    const lists = byClass(body, "rule-list");
    assert.ok(lists.length >= 4, "the session, vocabulary, listening and video lists are hairline lists");
    for (const list of lists) {
      assert.equal(list.tag.toLowerCase(), "ul");
    }
    for (const section of allNodes(body).filter((node) => node.tag.toLowerCase() === "section")) {
      const primaries = allNodes(section).filter(
        (node) =>
          node.classList.contains("btn--primary") ||
          node.classList.contains("btn-primary") ||
          node.classList.contains("primary"),
      );
      assert.ok(primaries.length <= 1, "at most one primary button per block");
    }
  });

  it("a listening transcript is added by upload, never by a typed path", async () => {
    if (typeof globalThis.btoa !== "function") {
      globalThis.btoa = (value: string) => Buffer.from(value, "binary").toString("base64");
    }
    const uploads: { name: string; kind: string; base64: string }[] = [];
    const inboxPath = "/dados/inbox/20261211-120000-aula.vtt";
    const dom = createDom({
      href: PAGE_HREF,
      hash: "#/idiomas",
      fetch: async (input, init) => {
        const url = String(input);
        if (url.startsWith("/api/upload")) {
          uploads.push(JSON.parse(String(init?.["body"] ?? "{}")) as { name: string; kind: string; base64: string });
          return reply(200, { path: inboxPath });
        }
        return reply(404, {});
      },
    });
    installDom(dom);
    const body = dom.document.createElement("div");
    const commands: string[] = [];
    idiomas.renderIdiomas(EMPTY_IDIOMAS_VIEW, body, (command) => commands.push(command), dom.document);

    assert.equal(textOf(body).includes("Transcrição (caminho)"), false, "no typed transcript path field");
    const typed = allNodes(body).filter(
      (node) => node.tag.toLowerCase() === "input" && node.type === "text" && node.className.includes("transcript"),
    );
    assert.deepEqual(typed, [], "the transcript is never a text input");

    const fileInput = allNodes(body).find(
      (node) =>
        node.tag.toLowerCase() === "input" &&
        node.type === "file" &&
        node.classList.contains("idiomas-listening-transcript-path"),
    );
    assert.ok(fileInput, "the picker is a file input");
    const picker = fileInput as unknown as { accept?: string; click?: () => void };
    assert.equal(picker.accept, idiomas.TRANSCRIPT_ACCEPT);
    assert.equal(picker.accept, ".txt,.srt,.vtt");
    assert.match(fileInput.className, /\bvisually-hidden\b/u);

    let clicked = 0;
    picker.click = () => {
      clicked += 1;
    };
    const open = buttonByText(body, "Abrir arquivo");
    assert.ok(open, "there is an Abrir arquivo control");
    open.dispatchEvent({ type: "click" });
    assert.equal(clicked, 1, "Abrir arquivo opens the file input");

    const transcript = "WEBVTT\n\n00:00:45.000 --> 00:00:52.000\nTidal turbines turn with the water.";
    const zone = byClass(body, "idiomas-transcript-drop")[0];
    assert.ok(zone, "the transcript has a drop zone");
    zone.dispatchEvent({
      type: "drop",
      preventDefault: () => undefined,
      dataTransfer: { files: [fileOf("aula.vtt", transcript)] },
    } as never);
    await settle();

    assert.equal(uploads.length, 1, "the drop goes through the generic upload route");
    assert.equal(uploads[0]?.kind, "transcript");
    assert.equal(uploads[0]?.name, "aula.vtt");
    assert.equal(Buffer.from(uploads[0]?.base64 ?? "", "base64").toString("utf8"), transcript);

    const control = (selector: string): ShimElement => {
      const found = body.querySelector(selector);
      assert.ok(found !== null, `missing ${selector}`);
      return found;
    };
    control(".idiomas-listening-url").value = "https://www.youtube.com/watch?v=abc123";
    control(".idiomas-listening-interval").value = "00:45-02:30";
    control(".idiomas-listening-lang").value = "en";
    const openForm = byClass(body, "idiomas-listening-add-open")[0];
    assert.ok(openForm, "the empty state offers Adicionar trecho");
    openForm.dispatchEvent({ type: "click" });
    const add = byClass(body, "idiomas-listening-add-submit")[0];
    assert.ok(add, "the form offers Adicionar trecho");
    add.dispatchEvent({ type: "click" });

    assert.deepEqual(commands, [
      `/listening add https://www.youtube.com/watch?v=abc123 00:45-02:30 --lang en --transcript "${inboxPath}"`,
    ]);
  });

  it("the transcript upload kind accepts txt, srt and vtt up to 5 MB and nothing else", async () => {
    const dir = mkdtempSync(join(tmpdir(), "learning-os-s230-upload-"));
    const workspace = join(dir, "workspace");
    const dataDir = join(dir, "data");
    const profileDir = join(dir, "profile");
    mkdirSync(workspace, { recursive: true });
    mkdirSync(profileDir, { recursive: true });
    const fakePi = join(dir, "fake-pi.mjs");
    writeFileSync(
      fakePi,
      '#!/usr/bin/env node\nprocess.stdin.resume();\nprocess.stdin.on("end", () => process.exit(0));\n',
      "utf8",
    );
    chmodSync(fakePi, 0o755);
    const running: RunningWebServer = await startWebServer({
      port: 0,
      workspace,
      dataDir,
      profileDir,
      piBin: fakePi,
    });
    const origin = `http://127.0.0.1:${running.port}`;
    const upload = (name: string, kind: string, bytes: Buffer) =>
      postJson(origin, "/api/upload", running.token, {
        name,
        kind,
        base64: bytes.toString("base64"),
      });
    try {
      for (const [name, text] of [
        ["aula.txt", "linha da transcrição"],
        ["aula.srt", "1\n00:00:01,000 --> 00:00:02,000\nfala"],
        ["aula.vtt", "WEBVTT\n\n00:00:01.000 --> 00:00:02.000\nfala"],
      ] as const) {
        const response = await upload(name, "transcript", Buffer.from(text, "utf8"));
        assert.equal(response.status, 200, `${name} is accepted as a transcript`);
        assert.equal(typeof response.body["path"], "string");
      }
      assert.equal(readdirSync(join(dataDir, "inbox")).length, 3);

      const wrongExtension = await upload("livro.pdf", "transcript", Buffer.from("%PDF-1.4", "utf8"));
      assert.equal(wrongExtension.status, 415, "a transcript must be txt, srt or vtt");
      assert.equal(wrongExtension.body["error"], "tipo de arquivo não aceito");
      assert.equal(readdirSync(join(dataDir, "inbox")).length, 3, "the refusal writes nothing");

      const invalidUtf8 = await upload("aula.txt", "transcript", Buffer.from([0xff, 0xfe, 0x00, 0x80]));
      assert.equal(invalidUtf8.status, 400, "a transcript must be UTF-8");
      assert.equal(invalidUtf8.body["error"], "a transcrição precisa estar em UTF-8");
      assert.equal(readdirSync(join(dataDir, "inbox")).length, 3);

      const atLimit = await upload("limite.txt", "transcript", Buffer.alloc(MAX_TRANSCRIPT_BYTES, 0x61));
      assert.equal(atLimit.status, 200, "exactly 5 MB is accepted");
      const overLimit = await upload("grande.txt", "transcript", Buffer.alloc(MAX_TRANSCRIPT_BYTES + 1, 0x61));
      assert.equal(overLimit.status, 413, "one byte over 5 MB is refused");
      assert.equal(readdirSync(join(dataDir, "inbox")).length, 4, "the oversized file is not written");

      const pdf = await upload("livro.pdf", "pdf", Buffer.from("%PDF-1.4\n", "utf8"));
      assert.equal(pdf.status, 200, "the other upload kinds stay unchanged");
      assert.ok(existsSync(String(pdf.body["path"])));
    } finally {
      await running.close();
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("empty Idiomas lists offer the first action", () => {
    const dom = createDom({ href: PAGE_HREF, hash: "#/idiomas" });
    installDom(dom);
    const body = dom.document.createElement("div");
    idiomas.renderIdiomas(EMPTY_IDIOMAS_VIEW, body, () => {}, dom.document);

    const empty = byClass(body, "idiomas-empty");
    assert.ok(empty.length >= 2, "the empty listening and video lists offer an action");
    const listeningEmpty = empty.find((node) => node.textContent.includes("Nenhum trecho de escuta ainda."));
    assert.ok(listeningEmpty, "the listening empty state is shown");
    const firstListening = byClass(listeningEmpty, "idiomas-listening-add-open")[0];
    assert.ok(firstListening, "the listening empty state has its action right next to it");
    assert.equal(buttonByText(listeningEmpty, "Adicionar trecho"), firstListening);
    const videoEmpty = empty.find((node) => node.textContent.includes("nenhum segmento de vídeo ainda."));
    assert.ok(videoEmpty);
    assert.ok(buttonByText(videoEmpty, "adicionar o primeiro vídeo"));

    const url = body.querySelector(".idiomas-listening-url");
    assert.ok(url !== null);
    let focused = 0;
    url.focus = () => {
      focused += 1;
    };
    firstListening.dispatchEvent({ type: "click" });
    assert.equal(focused, 1, "the first action takes the learner to the listening form");
  });

  it("a closed Caderno says why, when it reopens and where to go", async () => {
    const dom = createDom({
      href: PAGE_HREF,
      hash: "#/caderno",
      fetch: async (input) => {
        const url = new URL(String(input), PAGE_HREF);
        if (url.pathname === "/api/view/caderno") {
          return reply(423, { error: "o caderno fecha junto com a fonte" });
        }
        if (url.pathname === "/api/view/exam.current") {
          return reply(200, { mode: "diagnostic", examId: "treino-1" });
        }
        return reply(404, {});
      },
    });
    installDom(dom);
    const body = dom.document.createElement("div");
    cadernoModule.render(body, dom.document);
    await settle();

    const text = textOf(body);
    assert.match(text, new RegExp(CADERNO_CLOSED_WHY.replace(/[.*+?^${}()|[\]\\]/gu, "\\$&"), "u"));
    assert.match(text, new RegExp(CADERNO_CLOSED_WHEN.replace(/[.*+?^${}()|[\]\\]/gu, "\\$&"), "u"));
    assert.match(text, /a fonte está fechada porque há uma tentativa \(ou treino\) em andamento/u);
    assert.match(text, /volta quando você responder ou encerrar/u);
    assert.equal(text.includes("lei de bragg"), false, "no note text or title leaks while closed");

    const toTraining = linkByText(body, "ir para a tentativa");
    assert.ok(toTraining, "one action goes back to the attempt");
    assert.equal(toTraining.href, "#/concursos/treinar");
    assert.equal(toTraining.getAttribute("data-destination"), "concursos");

    const studyBody = dom.document.createElement("div");
    cadernoModule.renderCadernoClosed(studyBody, dom.document, "estudar");
    const toStudy = linkByText(studyBody, "ir para a tentativa");
    assert.ok(toStudy);
    assert.equal(toStudy.href, "#/estudar");
    assert.equal(byClass(studyBody, "caderno-notes-list").length, 0, "S-150 hides the note list and titles");

    const closed = () =>
      caderno(
        "/tmp/notas-nao-lidas",
        null,
        loadCatalogSet(),
        { phase: "ClosedAttempt", sourceVisibility: "hidden", sessionId: "s-1", targetId: null, updatedAt: null },
        true,
      );
    assert.throws(
      closed,
      (error: unknown) =>
        error instanceof CadernoClosedError &&
        error.status === 423 &&
        error.destination === "concursos" &&
        error.message === "o caderno fecha junto com a fonte",
    );
  });

  it("Idiomas and Caderno pass the design rules", () => {
    const dom = createDom({ href: PAGE_HREF, hash: "#/idiomas" });
    installDom(dom);

    const idiomasBody = dom.document.createElement("div");
    idiomas.renderIdiomas(IDIOMAS_VIEW, idiomasBody, () => {}, dom.document);
    assertDesignRules(idiomasBody, { area: "idiomas" });

    const emptyIdiomas = dom.document.createElement("div");
    idiomas.renderIdiomas(EMPTY_IDIOMAS_VIEW, emptyIdiomas, () => {}, dom.document);
    assertDesignRules(emptyIdiomas, { area: "idiomas" });

    const escutaBody = dom.document.createElement("div");
    idiomas.renderEscuta(
      {
        area: "idiomas.escuta",
        segment: {
          segmentId: "listening-1",
          url: "https://www.youtube.com/watch?v=abc123",
          start_s: 45,
          end_s: 150,
          title: "Tidal power",
          lang: "en",
          level: "B1",
        },
        item: { itemId: "item-1", prompt: "Ditado: escreva a frase que você ouve." },
        answered: false,
        transcript: null,
        supportingQuote: null,
        actions: [],
      },
      escutaBody,
      { onCommand: () => {} },
      dom.document,
    );
    assertDesignRules(escutaBody, { area: "idiomas" });

    const cadernoBody = dom.document.createElement("div");
    cadernoModule.renderCaderno(CADERNO_VIEW, cadernoBody, () => {}, dom.document, { token: "s230-v36" });
    assertDesignRules(cadernoBody, { area: "caderno" });

    const emptyCaderno = dom.document.createElement("div");
    cadernoModule.renderCaderno({ ...CADERNO_VIEW, notes: [], total: 0 }, emptyCaderno, () => {}, dom.document);
    assertDesignRules(emptyCaderno, { area: "caderno" });

    const closedCaderno = dom.document.createElement("div");
    cadernoModule.renderCadernoClosed(closedCaderno, dom.document, "estudar");
    assertDesignRules(closedCaderno, { area: "caderno" });
  });
});

/** POSTs one JSON body and reads the JSON answer. */
function postJson(
  origin: string,
  path: string,
  token: string,
  body: unknown,
): Promise<{ status: number; body: Record<string, unknown> }> {
  return new Promise((resolve, reject) => {
    const request = httpRequest(
      new URL(path, origin),
      {
        method: "POST",
        headers: { "Content-Type": "application/json", "X-Learning-OS-Token": token },
      },
      (response) => {
        const chunks: Buffer[] = [];
        response.on("data", (chunk: Buffer) => chunks.push(chunk));
        response.on("end", () => {
          const text = Buffer.concat(chunks).toString("utf8");
          let parsed: Record<string, unknown> = {};
          try {
            parsed = text.length > 0 ? (JSON.parse(text) as Record<string, unknown>) : {};
          } catch {
            parsed = {};
          }
          resolve({ status: response.statusCode ?? 0, body: parsed });
        });
      },
    );
    request.setTimeout(20_000, () => request.destroy(new Error("request timed out")));
    request.on("error", reject);
    request.end(JSON.stringify(body));
  });
}
