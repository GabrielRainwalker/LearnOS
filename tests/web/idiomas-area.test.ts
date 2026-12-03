/**
 * S-158 — the Idiomas area: languages, the language list and Escuta.
 *
 * Escuta follows ADR-017 §4: the embedded segment is the stimulus and stays
 * available during the attempt; the transcript is a source and appears only
 * after the answer, with the block that supports the answer marked. The area
 * module is a plain ES module, so the test drives it with a tiny fake document
 * (the same style as `tests/web/biblioteca-area.test.ts`).
 */
import assert from "node:assert/strict";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, it } from "node:test";

import { Harness } from "../../src/core/controller.ts";
import type { Target } from "../../src/core/types.ts";
import { LANGUAGE_EN_ID, languageEnPack, setListeningKeyResolver } from "../../src/packs/language-en/index.ts";
import { listeningKeyResolver, SqliteEvidenceStore } from "../../src/state/evidence-store.ts";
import { SqliteLearnerStore } from "../../src/state/learner-store.ts";
import { ensureProfile, profilePaths } from "../../src/state/profiles.ts";
import type { IdiomasEscutaView, IdiomasView } from "../../web/views/idiomas.ts";
import { loadView } from "../../web/views.ts";

interface FakeNode {
  tag: string;
  className: string;
  textContent: string;
  href: string;
  value: string;
  type: string;
  selected: boolean;
  hidden: boolean;
  attrs: Record<string, string>;
  children: FakeNode[];
  listeners: Record<string, (() => void)[]>;
  append(...nodes: FakeNode[]): void;
  replaceChildren(...nodes: FakeNode[]): void;
  setAttribute(name: string, value: string): void;
  addEventListener(type: string, listener: () => void): void;
  remove(): void;
  dispatch(type: string): void;
}

interface FakeDocument {
  createElement(tag: string): FakeNode;
}

interface FakePlayer {
  src: string;
  currentTime: number;
  playbackRate: number;
  paused: boolean;
  played: number;
  play(): void;
}

interface IdiomasModule {
  SLOW_RATE: number;
  renderIdiomas(view: IdiomasView, body: FakeNode, onCommand: (command: string) => void): void;
  renderEscuta(
    view: IdiomasEscutaView,
    body: FakeNode,
    handlers: { onCommand: (command: string) => void; player?: FakePlayer },
  ): void;
  setPlaybackRate(player: FakePlayer, rate: number): number;
}

const IDIOMAS_URL = new URL("../../web/public/areas/idiomas.js", import.meta.url).href;
const SEGMENT_ID = "listening-1";
const TRANSCRIPT_SOURCE = "transcript-1";
const ITEM_ID = "listen-turbines";
const TRANSCRIPT = "Tidal turbines stand on the sea floor and turn with the moving water.";

const TARGET: Target = {
  targetId: ITEM_ID,
  statement: "Ouça o trecho e escreva a frase pedida, com a legenda fechada.",
  domainId: LANGUAGE_EN_ID,
  domainVersion: languageEnPack.version,
  retention: "consultar",
  requiredSlots: ["closed_production"],
  hiddenCues: [],
  publicParameters: { kind: "listening", segmentId: SEGMENT_ID, itemId: ITEM_ID },
};

function fakeNode(tag: string): FakeNode {
  return {
    tag,
    className: "",
    textContent: "",
    href: "",
    value: "",
    type: "",
    selected: false,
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
    addEventListener(type: string, listener: () => void): void {
      const list = this.listeners[type] ?? [];
      list.push(listener);
      this.listeners[type] = list;
    },
    remove(): void {},
    dispatch(type: string): void {
      for (const listener of this.listeners[type] ?? []) listener();
    },
  };
}

function installGlobals(hash = "#/idiomas"): { document: FakeDocument; location: { hash: string } } {
  const document = {
    createElement(tag: string): FakeNode {
      return fakeNode(tag);
    },
  };
  const location = { hash };
  const globals = globalThis as unknown as { document: FakeDocument; window: { location: { hash: string } } };
  globals.document = document;
  globals.window = { location };
  return { document, location };
}

function allNodes(node: FakeNode): FakeNode[] {
  return [node, ...node.children.flatMap(allNodes)];
}

function textOf(node: FakeNode): string {
  if (node.hidden) return "";
  return [node.textContent, ...node.children.map(textOf)].join(" ");
}

function buttonByText(root: FakeNode, label: string): FakeNode {
  const found = allNodes(root).find((node) => node.tag === "button" && node.textContent === label);
  assert.ok(found !== undefined, `missing button '${label}'`);
  return found;
}

function seedAudio(evidence: SqliteEvidenceStore): void {
  evidence.addSource({
    sourceId: TRANSCRIPT_SOURCE,
    hash: "sha256:transcript",
    role: "primary",
    authority: 1,
    lineage: "independent",
    title: "Palestra — transcrição",
  });
  evidence.addBlocks(TRANSCRIPT_SOURCE, [
    {
      blockId: "b-1",
      locator: "00:45–00:52",
      verbatim: TRANSCRIPT,
      extractionConfidence: "high",
    },
    {
      blockId: "b-2",
      locator: "00:52–01:02",
      verbatim: "The strongest currents arrive twice a day.",
      extractionConfidence: "high",
    },
  ]);
  evidence.addListeningSegment({
    segmentId: SEGMENT_ID,
    lang: "en",
    url: "https://www.youtube.com/watch?v=abc123",
    startSec: 45,
    endSec: 150,
    title: "Tidal power",
    level: "B1",
    transcriptSourceId: TRANSCRIPT_SOURCE,
  });
  evidence.addListeningItems([
    {
      itemId: ITEM_ID,
      segmentId: SEGMENT_ID,
      prompt: "Ditado: escreva a frase que você ouve entre 00:45 e 00:52.",
      key: { answer: TRANSCRIPT },
      quote: TRANSCRIPT,
    },
  ]);
}

function writeState(dir: string, sessionId: string): void {
  writeFileSync(
    join(dir, ".web-state.json"),
    `${JSON.stringify({
      phase: "Diagnose",
      sourceVisibility: "hidden",
      sessionId,
      targetId: ITEM_ID,
      updatedAt: new Date().toISOString(),
    })}\n`,
  );
}

async function loadIdiomas(): Promise<IdiomasModule> {
  return (await import(IDIOMAS_URL)) as IdiomasModule;
}

function fakePlayer(): FakePlayer {
  return {
    src: "https://www.youtube.com/embed/abc123?start=45&end=150",
    currentTime: 45,
    playbackRate: 1,
    paused: true,
    played: 0,
    play(): void {
      this.paused = false;
      this.played += 1;
    },
  };
}

describe("S-158 — Idiomas area", () => {
  it("the escuta view never includes the transcript before the answer", () => {
    const dataDir = mkdtempSync(join(tmpdir(), "learning-os-s158-escuta-closed-"));
    try {
      const paths = profilePaths(dataDir, "default");
      ensureProfile(paths);
      const evidence = new SqliteEvidenceStore(paths.evidenceDb);
      try {
        seedAudio(evidence);
      } finally {
        evidence.close();
      }

      const view = loadView(paths, "idiomas.escuta", { id: SEGMENT_ID }) as unknown as IdiomasEscutaView;
      assert.equal(view.area, "idiomas.escuta");
      assert.equal(view.answered, false);
      assert.equal(view.transcript, null, "no transcript before the answer");
      assert.equal(view.supportingQuote, null);
      assert.deepEqual(view.segment, {
        segmentId: SEGMENT_ID,
        url: "https://www.youtube.com/watch?v=abc123",
        start_s: 45,
        end_s: 150,
        title: "Tidal power",
        lang: "en",
        level: "B1",
      });
      assert.match(view.item.prompt, /Ditado/);
      assert.equal(view.item.options, undefined);

      const serialized = JSON.stringify(view);
      assert.equal(serialized.includes(TRANSCRIPT), false, "the transcript text is not in the payload");
      assert.equal(serialized.includes("Tidal turbines"), false);
      assert.equal(serialized.includes("blockId"), false, "no block of the transcript leaks before the answer");
    } finally {
      rmSync(dataDir, { recursive: true, force: true });
    }
  });

  it("after the answer the supporting quote is marked", () => {
    const dataDir = mkdtempSync(join(tmpdir(), "learning-os-s158-escuta-open-"));
    try {
      const paths = profilePaths(dataDir, "default");
      ensureProfile(paths);
      const evidence = new SqliteEvidenceStore(paths.evidenceDb);
      const learner = new SqliteLearnerStore(paths.learnerDb);
      try {
        seedAudio(evidence);
        setListeningKeyResolver(listeningKeyResolver(evidence));

        const harness = Harness.begin(languageEnPack, learner, "s158-escuta", TARGET);
        harness.acceptTurn({
          phase: "Target",
          actionKind: "read",
          instruction: "Ouça o trecho antes de responder.",
          sourceVisibility: "visible",
          hintLevel: "none",
          diagnosis: null,
        });
        harness.acceptTurn({
          phase: "Input",
          actionKind: "attempt",
          instruction: "Responda com a legenda fechada.",
          sourceVisibility: "visible",
          hintLevel: "none",
          diagnosis: null,
        });
        harness.submitAttempt(TRANSCRIPT);
      } finally {
        setListeningKeyResolver(null);
        learner.close();
        evidence.close();
      }
      writeState(paths.dir, "s158-escuta");

      const view = loadView(paths, "idiomas.escuta", { id: SEGMENT_ID }) as unknown as IdiomasEscutaView;
      assert.equal(view.answered, true);
      assert.ok(view.transcript, "the transcript appears after the answer");
      assert.equal(view.transcript.sourceId, TRANSCRIPT_SOURCE);
      assert.equal(view.transcript.blocks.length, 2);

      const marked = view.transcript.blocks.filter((block) => block.marked);
      assert.equal(marked.length, 1, "exactly the block that supports the answer is marked");
      assert.equal(marked[0]?.blockId, "b-1");
      assert.match(marked[0]?.verbatim ?? "", /Tidal turbines stand/);
      assert.equal(marked[0]?.locator, "00:45–00:52");
      assert.equal(view.supportingQuote, TRANSCRIPT, "the supporting quote is the stored key's quote");

      const unmarked = view.transcript.blocks.find((block) => block.blockId === "b-2");
      assert.equal(unmarked?.marked, false);
    } finally {
      rmSync(dataDir, { recursive: true, force: true });
    }
  });

  it("Mais devagar changes only the playback rate", async () => {
    installGlobals();
    const idiomas = await loadIdiomas();
    const player = fakePlayer();
    const before = { src: player.src, currentTime: player.currentTime, played: player.played };

    const view = {
      area: "idiomas.escuta",
      segment: {
        segmentId: SEGMENT_ID,
        url: "https://www.youtube.com/watch?v=abc123",
        start_s: 45,
        end_s: 150,
        title: "Tidal power",
        lang: "en",
        level: "B1",
      },
      item: { itemId: ITEM_ID, prompt: "Ditado: escreva a frase que você ouve entre 00:45 e 00:52." },
      answered: false,
      transcript: null,
      supportingQuote: null,
      actions: [],
    } satisfies IdiomasEscutaView;

    const body = fakeNode("div");
    idiomas.renderEscuta(view, body, { onCommand: () => {}, player });
    buttonByText(body, "Mais devagar").dispatch("click");

    assert.equal(idiomas.SLOW_RATE < 1, true);
    assert.equal(player.playbackRate, idiomas.SLOW_RATE);
    assert.equal(player.src, before.src, "slower does not change the segment link");
    assert.equal(player.currentTime, before.currentTime, "slower does not move the playhead");
    assert.equal(player.played, before.played, "slower does not start a new playback");
    assert.equal(textOf(body).includes(TRANSCRIPT), false, "slower never reveals the hidden transcript");
  });

  it("the language list offers adicionar idioma", async () => {
    const dataDir = mkdtempSync(join(tmpdir(), "learning-os-s158-languages-"));
    try {
      const paths = profilePaths(dataDir, "default");
      ensureProfile(paths);
      const view = loadView(paths, "idiomas") as unknown as IdiomasView;

      assert.deepEqual(
        view.languages.map((language) => language.id),
        ["en", "pt", "es"],
      );
      assert.equal(view.languages[0]?.label, "Inglês");
      assert.equal(view.languages[1]?.label, "Português");
      assert.equal(view.languages[2]?.label, "Espanhol");
      assert.equal(view.addLanguageLabel, "+ adicionar idioma");

      installGlobals();
      const idiomas = await loadIdiomas();
      const body = fakeNode("div");
      idiomas.renderIdiomas(view, body, () => {});
      const text = textOf(body);
      assert.match(text, /\+ adicionar idioma/);
      assert.match(text, /Inglês/);
      assert.match(text, /Português/);
    } finally {
      rmSync(dataDir, { recursive: true, force: true });
    }
  });
});
