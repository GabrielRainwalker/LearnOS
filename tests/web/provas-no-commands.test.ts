/**
 * S-199 — Provas without commands.
 *
 * The top of Provas imports an exam by dropping its PDF, prefills the name and
 * year from the file name and sends the ordinary `/bank import` or `/bank build`
 * with the inbox paths. The build shows the S-128 estimate before any paid call.
 * Each bank card lists its questions, regions, similar questions and removal;
 * removal names the simulations that still reference the bank. Shipped edital
 * profiles are listed by name and the server resolves their paths; a profile
 * JSON reaches `/api/upload` as kind `profile`.
 */
import assert from "node:assert/strict";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { before, describe, it } from "node:test";

import { SqliteEvidenceStore } from "../../src/state/evidence-store.ts";
import { SqliteLearnerStore } from "../../src/state/learner-store.ts";
import { ensureProfile, profilePaths } from "../../src/state/profiles.ts";
import { loadView, type ProvasBancosView, type ProvasPerfisView } from "../../web/views.ts";
import { createDom, installDom, type ShimElement } from "./dom-shim.ts";

const CONCURSOS_URL = new URL("../../web/public/areas/concursos.js", import.meta.url).href;
const PAGE_HREF = "http://127.0.0.1:9/?t=s199-provas";
const PROVA_PATH = "/dados/inbox/20261211-120000-enade-2023-prova.pdf";
const PROFILE_PATH = "/dados/inbox/20261211-120002-enade-2024-perfil.json";
const SHIPPED_PATH = "/repo/tests/fixtures/profiles/enade-ecomp-2026.json";

const PDF_TWO_PAGES = [
  "%PDF-1.4",
  "1 0 obj << /Type /Page /Parent 2 0 R >> endobj",
  "2 0 obj << /Type /Pages /Count 2 >> endobj",
  "%%EOF",
  "",
].join("\n");

interface FakeFile {
  name: string;
  arrayBuffer(): Promise<ArrayBuffer>;
}

interface UploadBody {
  name: string;
  kind: string;
  base64: string;
}

interface ConcursosModule {
  renderConcursosView(
    view: unknown,
    body: ShimElement,
    actions: ShimElement,
    documentRef: unknown,
    handlers?: Record<string, unknown>,
  ): void;
  examFieldsFromFileName(name: string): { name: string; year: string };
  pdfPageCountFromBytes(bytes: Uint8Array): number;
  buildEstimateFor(input: Record<string, unknown>): {
    pages: number;
    calls: number;
    priced: boolean;
    usd: number | null;
  };
  buildEstimateText(result: Record<string, unknown>): string;
  removeBankConfirmText(bank: Record<string, unknown>): string;
}

let concursos: ConcursosModule;

before(async () => {
  if (typeof globalThis.btoa !== "function") {
    globalThis.btoa = (value: string) => Buffer.from(value, "binary").toString("base64");
  }
  const dom = createDom({ href: PAGE_HREF, hash: "#/concursos/provas" });
  installDom(dom);
  concursos = (await import(CONCURSOS_URL)) as ConcursosModule;
});

function fileOf(name: string, text = PDF_TWO_PAGES): FakeFile {
  const bytes = Uint8Array.from(Buffer.from(text, "utf8"));
  return {
    name,
    async arrayBuffer(): Promise<ArrayBuffer> {
      return bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) as ArrayBuffer;
    },
  };
}

function tick(): Promise<void> {
  return new Promise((resolve) => setImmediate(resolve));
}

async function settle(): Promise<void> {
  for (let step = 0; step < 12; step += 1) await tick();
}

interface UploadedRequest {
  url: string;
  body: UploadBody | null;
}

function setup(options: { paths?: Record<string, string> } = {}): {
  dom: ReturnType<typeof createDom>;
  uploads: UploadBody[];
  requests: UploadedRequest[];
} {
  const uploads: UploadBody[] = [];
  const requests: UploadedRequest[] = [];
  const paths = options.paths ?? {};
  const dom = createDom({
    href: PAGE_HREF,
    hash: "#/concursos/provas",
    fetch: async (input, init) => {
      const url = String(input);
      let body: UploadBody | null = null;
      if (url.startsWith("/api/upload")) {
        body = JSON.parse(String(init?.["body"] ?? "{}")) as UploadBody;
        uploads.push(body);
      }
      requests.push({ url, body });
      if (url.startsWith("/api/upload")) {
        return jsonResponse(200, { path: paths["upload"] ?? PROVA_PATH });
      }
      if (url.startsWith("/api/concurso/profile")) {
        return jsonResponse(200, { path: paths["shipped"] ?? SHIPPED_PATH });
      }
      return jsonResponse(404, {});
    },
  });
  installDom(dom);
  return { dom, uploads, requests };
}

function jsonResponse(
  status: number,
  payload: unknown,
): {
  ok: boolean;
  status: number;
  json(): Promise<unknown>;
  text(): Promise<string>;
} {
  return {
    ok: status >= 200 && status < 300,
    status,
    json: async () => payload,
    text: async () => JSON.stringify(payload),
  };
}

function allNodes(node: ShimElement): ShimElement[] {
  return [node, ...node.children.flatMap(allNodes)];
}

function byClass(root: ShimElement, className: string): ShimElement[] {
  return allNodes(root).filter((node) => node.classList.contains(className));
}

function byText(root: ShimElement, text: string): ShimElement | undefined {
  return allNodes(root).find((node) => node.tag.toLowerCase() === "button" && node.textContent === text);
}

function textOf(node: ShimElement): string {
  return [node.textContent, ...node.children.map(textOf)].join(" ");
}

function drop(body: ShimElement, files: FakeFile[]): void {
  const zone = byClass(body, "provas-drop")[0];
  assert.ok(zone !== undefined, "Provas has a drop zone");
  zone.dispatchEvent({
    type: "drop",
    preventDefault: () => undefined,
    dataTransfer: { files },
  } as never);
}

function chooseFile(input: ShimElement, file: FakeFile): void {
  (input as unknown as { files: FakeFile[] }).files = [file];
  input.dispatchEvent({ type: "change" });
}

function bancosView(overrides: Record<string, unknown> = {}): ProvasBancosView & Record<string, unknown> {
  return {
    area: "provas.bancos",
    banks: [
      {
        bankId: "enade-2023",
        origin: "official",
        board: "INEP/ENADE",
        year: 2023,
        profileId: "enade-2023-profile",
        questionCount: 2,
        stats: {
          total: 2,
          byKind: { multiple_choice: 2 },
          bySkill: { ce_redes: 2 },
          withoutKey: 0,
          withFigures: 1,
        },
        hasPdf: true,
        attemptCount: 3,
      },
    ],
    concursoProfiles: [{ profileId: "enade-2023-profile", title: "ENADE 2023" }],
    selectedProfileId: "enade-2023-profile",
    learnerProfiles: ["default", "gabriel"],
    activeLearnerProfile: "default",
    shippedProfiles: [{ profileId: "enade-ecomp-2026", title: "ENADE 2026 — Engenharia de Computação" }],
    buildEstimate: {
      callsPerPage: 3,
      tokensPerCall: 1500,
      model: "moonshot/kimi-k3",
      inputPerMTok: 3,
      outputPerMTok: 15,
    },
    actions: [],
    ...overrides,
  } as ProvasBancosView & Record<string, unknown>;
}

function perfisView(overrides: Record<string, unknown> = {}): ProvasPerfisView & Record<string, unknown> {
  return {
    area: "provas.perfis",
    profiles: [],
    concursoProfiles: [{ profileId: "enade-2023-profile", title: "ENADE 2023" }],
    selectedProfileId: "enade-2023-profile",
    learnerProfiles: ["default"],
    activeLearnerProfile: "default",
    shippedProfiles: [{ profileId: "enade-ecomp-2026", title: "ENADE 2026 — Engenharia de Computação" }],
    buildEstimate: {
      callsPerPage: 3,
      tokensPerCall: 1500,
      model: null,
      inputPerMTok: null,
      outputPerMTok: null,
    },
    actions: [],
    ...overrides,
  } as ProvasPerfisView & Record<string, unknown>;
}

function render(
  view: unknown,
  dom: ReturnType<typeof createDom>,
  commands: string[],
): { body: ShimElement; actions: ShimElement } {
  const body = dom.document.createElement("div");
  const actions = dom.document.createElement("div");
  concursos.renderConcursosView(view, body, actions, dom.document, {
    open: () => undefined,
    onCommand: (command: string) => commands.push(command),
    figureUrl: (assetId: string) => `/api/figure/${assetId}`,
  });
  return { body, actions };
}

function profileFixture(name: string): { dataDir: string; cleanup(): void } {
  const dataDir = mkdtempSync(join(tmpdir(), `learning-os-s199-${name}-`));
  const paths = profilePaths(dataDir, "default");
  ensureProfile(paths);
  writeFileSync(join(dataDir, "active-profile"), "default\n", "utf8");
  const evidence = new SqliteEvidenceStore(paths.evidenceDb);
  const learner = new SqliteLearnerStore(paths.learnerDb);
  evidence.close();
  learner.close();
  return {
    dataDir,
    cleanup(): void {
      rmSync(dataDir, { recursive: true, force: true });
    },
  };
}

describe("S-199 — Provas without commands", () => {
  it("dropping an exam pdf fills the form from the file name", async () => {
    const { dom, uploads } = setup();
    const { body } = render(bancosView(), dom, []);

    drop(body, [fileOf("enade-2023-prova.pdf")]);
    await settle();

    assert.equal(uploads.length, 1, "the exam goes to the generic upload route");
    assert.equal(uploads[0]?.kind, "pdf");
    assert.equal(uploads[0]?.name, "enade-2023-prova.pdf");

    const name = byClass(body, "provas-import-name")[0];
    const year = byClass(body, "provas-import-year")[0];
    assert.ok(name !== undefined, "the form has an exam name");
    assert.ok(year !== undefined, "the form has a year");
    assert.equal(name.value, "ENADE 2023", "the name is prefilled from the file name");
    assert.equal(year.value, "2023");

    assert.deepEqual(concursos.examFieldsFromFileName("enade-2019-gabarito.pdf"), {
      name: "ENADE 2019",
      year: "2019",
    });
    assert.equal(concursos.pdfPageCountFromBytes(Uint8Array.from(Buffer.from(PDF_TWO_PAGES))), 2);
  });

  it("Só texto sends bank import with the inbox paths", async () => {
    const { dom, uploads } = setup();
    const commands: string[] = [];
    const { body } = render(bancosView(), dom, commands);

    drop(body, [fileOf("enade-2023-prova.pdf")]);
    await settle();
    const gabarito = byClass(body, "provas-gabarito-input")[0];
    assert.ok(gabarito !== undefined, "the answer key is optional and has its own control");
    chooseFile(gabarito, fileOf("enade-2023-gabarito.pdf"));
    await settle();

    assert.equal(uploads.length, 2, "both PDFs land in the inbox");
    assert.equal(uploads[1]?.name, "enade-2023-gabarito.pdf");

    const send = byClass(body, "provas-text-only")[0];
    assert.ok(send !== undefined, "Só texto is offered");
    send.dispatchEvent({ type: "click" });

    assert.deepEqual(commands, [`/bank import "${PROVA_PATH}"`], "the free path sends the ordinary import");
  });

  it("Montar banco shows the cost estimate and sends bank build only after confirm", async () => {
    const { dom } = setup();
    const commands: string[] = [];
    const { body } = render(bancosView(), dom, commands);

    drop(body, [fileOf("enade-2023-prova.pdf")]);
    await settle();

    const confirmations: string[] = [];
    let answer = false;
    dom.window.confirm = (message: string) => {
      confirmations.push(message);
      return answer;
    };

    const build = byClass(body, "provas-build")[0];
    assert.ok(build !== undefined, "Montar banco is offered");
    build.dispatchEvent({ type: "click" });
    await settle();

    assert.deepEqual(commands, [], "nothing is sent before the confirmation");
    assert.equal(confirmations.length, 1);
    const estimate = byClass(body, "provas-build-estimate")[0];
    assert.ok(estimate !== undefined, "the estimate card is shown");
    assert.match(textOf(estimate), /6 chamada\(s\) em 2 página\(s\)/u);
    assert.match(textOf(estimate), /US\$ 0,16/u, "pages × calls × model price with a decimal comma");
    assert.match(confirmations[0] ?? "", /US\$ 0,16/u);

    answer = true;
    build.dispatchEvent({ type: "click" });
    await settle();

    assert.deepEqual(commands, [
      `/bank build --prova "${PROVA_PATH}" --id enade-2023 --year 2023 --profile enade-2023-profile`,
    ]);
    assert.equal(concursos.buildEstimateFor({ pages: 2, estimate: bancosView().buildEstimate }).calls, 6);
  });

  it("Remover banco names the attempts that reference it", async () => {
    const { dom } = setup();
    const commands: string[] = [];
    const { body } = render(bancosView(), dom, commands);

    const messages: string[] = [];
    dom.window.confirm = (message: string) => {
      messages.push(message);
      return true;
    };

    const remove = byClass(body, "provas-bank-remove")[0];
    assert.ok(remove !== undefined, "the bank card offers removal");
    remove.dispatchEvent({ type: "click" });

    assert.equal(messages.length, 1);
    assert.match(messages[0] ?? "", /3 simulados referenciam/u, "the confirm names the attempts");
    assert.match(messages[0] ?? "", /continuam legíveis/u, "the attempts stay readable");
    assert.deepEqual(commands, ["/bank remove enade-2023"]);

    const none = concursos.removeBankConfirmText({ bankId: "vazio", attemptCount: 0 });
    assert.match(none, /Nenhum simulado referencia/u);
  });

  it("shipped profiles are listed by name and added without a path", async () => {
    const fixture = profileFixture("shipped");
    try {
      const paths = profilePaths(fixture.dataDir, "default");
      const view = loadView(paths, "provas.perfis") as ProvasPerfisView;
      const shipped = view.shippedProfiles.find((profile) => profile.profileId === "enade-ecomp-2026");
      assert.ok(shipped !== undefined, "the fixture profile is shipped");
      assert.ok(
        view.shippedProfiles.every((profile) => !("path" in profile)),
        "the payload carries no path",
      );

      const { dom, requests } = setup({ paths: { shipped: SHIPPED_PATH } });
      const commands: string[] = [];
      const { body } = render(view, dom, commands);

      assert.ok(textOf(body).includes("ENADE 2026 — Engenharia de Computação"), "listed by title");
      assert.ok(!textOf(body).includes("tests/fixtures"), "never by path");

      const add = byText(body, "Adicionar perfil");
      assert.ok(add !== undefined, "Adicionar perfil is offered");
      add.dispatchEvent({ type: "click" });

      const choice = byText(body, shipped.title);
      assert.ok(choice !== undefined, "the shipped profile appears by name");
      choice.dispatchEvent({ type: "click" });
      await settle();

      assert.equal(requests[0]?.url, "/api/concurso/profile?name=enade-ecomp-2026");
      assert.deepEqual(commands, [`/concurso add "${SHIPPED_PATH}"`], "the server resolved the path");
    } finally {
      fixture.cleanup();
    }
  });

  it("a profile json upload is added", async () => {
    const { dom, uploads } = setup({ paths: { upload: PROFILE_PATH } });
    const commands: string[] = [];
    const { body } = render(perfisView(), dom, commands);

    const add = byText(body, "Adicionar perfil");
    assert.ok(add !== undefined);
    add.dispatchEvent({ type: "click" });

    const fileInput = byClass(body, "provas-profile-file")[0];
    assert.ok(fileInput !== undefined, "de um arquivo offers the JSON picker");
    chooseFile(fileInput, fileOf("enade-2024.json", '{"profileId":"enade-2024"}'));
    await settle();

    assert.equal(uploads.length, 1);
    assert.equal(uploads[0]?.kind, "profile");
    assert.equal(uploads[0]?.name, "enade-2024.json");
    assert.deepEqual(commands, [`/concurso add "${PROFILE_PATH}"`]);
  });
});
