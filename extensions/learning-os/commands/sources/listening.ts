/**
 * `/listening` (S-158) — Escuta: a real segment of a talk, its transcript as a
 * source, and deterministic listening items.
 *
 * The transcript is imported as a source whose blocks carry time locators, so
 * `visibilityForPhase` hides it exactly as it hides a book (invariant 3). The
 * audio link is the stimulus and stays available during the attempt (ADR-017
 * §4). Nothing is scraped or downloaded: the learner supplies the file, or
 * copies the host's official captions.
 *
 * Items are checked before they reach the EvidenceStore, as ADR-016 asks:
 * every quote is a verbatim substring of the transcript, the prompt does not
 * contain the answer, and an independent solve of the quote must agree with the
 * key. The key itself never enters a target (only the item id does).
 */
import { createHash, randomUUID } from "node:crypto";
import {
  copyFileSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { basename, join } from "node:path";

import type { ExtensionCommandContext } from "@earendil-works/pi-coding-agent";
import type { Target } from "../../../../src/core/types.ts";
import { mergeIntoOverlay } from "../../../../src/ingestion/catalog-overlay.ts";
import { loadCatalogSet } from "../../../../src/packs/catalog.ts";
import {
  LANGUAGE_EN_ID,
  LANGUAGE_EN_VERSION,
  type ListeningKey,
  setListeningKeyResolver,
} from "../../../../src/packs/language-en/index.ts";
import {
  type EvidenceBlockInput,
  type ListeningSegment,
  type ListeningSegmentInput,
  listeningKeyResolver,
  type SqliteEvidenceStore,
} from "../../../../src/state/evidence-store.ts";
import { notice, technical, usage } from "../../notice.ts";
import type { LearningOsRuntime } from "../../runtime.ts";
import { formatVideoTime, parseInterval } from "./video.ts";

export const LISTENING_COMMAND = "listening";

const USAGE = usage(
  '/listening add <url> <mm:ss>-<mm:ss> --lang <código> --transcript <arquivo> [--title "<título>"] [--level B1] | ' +
    "/listening items <trecho> [--n 4] | " +
    "/listening [<idioma>]",
);

/** Hosts whose official embed is accepted for a listening segment (S-155). */
const ACCEPTED_VIDEO_HOSTS: ReadonlySet<string> = new Set([
  "youtube.com",
  "www.youtube.com",
  "m.youtube.com",
  "music.youtube.com",
  "youtu.be",
  "www.youtu.be",
  "vimeo.com",
  "www.vimeo.com",
  "player.vimeo.com",
]);

/** True when the link points at a host the official embed accepts. */
export function acceptedVideoHost(url: string): boolean {
  try {
    return ACCEPTED_VIDEO_HOSTS.has(new URL(url).hostname.toLowerCase());
  } catch {
    return false;
  }
}

export function register(rt: LearningOsRuntime): void {
  // The pack verifies against the EvidenceStore, never against model text. The
  // wrapper reads `rt.evidence` at call time, so a profile switch (S-57) reaches
  // the new store without reinstalling anything.
  setListeningKeyResolver({
    key: (itemId) => listeningKeyResolver(rt.evidence).key(itemId),
    prompt: (itemId) => listeningKeyResolver(rt.evidence).prompt(itemId),
    pool: (segmentId) => listeningKeyResolver(rt.evidence).pool(segmentId),
  });

  rt.pi.registerCommand("listening", {
    description:
      "Escuta: adiciona um trecho real com a transcrição como fonte, gera itens verificados e lista os " +
      "trechos. A legenda fica oculta durante a resposta e aparece depois, com o trecho marcado.",
    handler: async (args, ctx) => {
      const tokens = tokenize(args ?? "");
      const action = tokens[0];

      if (action === "add") {
        addSegment(rt, ctx, tokens.slice(1));
        return;
      }
      if (action === "items") {
        addItems(rt, ctx, tokens.slice(1));
        return;
      }
      if (action?.startsWith("--")) {
        ctx.ui.notify(USAGE, "error");
        return;
      }
      listSegments(rt, ctx, tokens);
    },
  });
}

/** Minimal shell-like tokenizer: double quotes group, no shell expansion. */
export function tokenize(raw: string): string[] {
  const tokens: string[] = [];
  let current = "";
  let quoted = false;
  let started = false;

  for (const char of raw) {
    if (char === '"') {
      quoted = !quoted;
      started = true;
      continue;
    }
    if (!quoted && /\s/u.test(char)) {
      if (started) {
        tokens.push(current);
        current = "";
        started = false;
      }
      continue;
    }
    current += char;
    started = true;
  }
  if (started) tokens.push(current);
  return tokens;
}

// ---------------------------------------------------------------------------
// Transcript → blocks with time locators
// ---------------------------------------------------------------------------

export interface TranscriptBlock {
  blockId: string;
  locator: string;
  verbatim: string;
}

const BRACKETED = /^\[([0-9]{1,4}:[0-5]\d)(?:\s*[-–]\s*([0-9]{1,4}:[0-5]\d))?\]\s*(.+)$/u;
const VTT_TIME =
  /^(?:([0-9]{1,4}):)?([0-5]\d):([0-5]\d)[.,][0-9]{3}\s*-->\s*(?:([0-9]{1,4}):)?([0-5]\d):([0-5]\d)[.,][0-9]{3}/u;

function vttSeconds(hours: string | undefined, minutes: string, seconds: string): number {
  return Number(hours ?? 0) * 3600 + Number(minutes) * 60 + Number(seconds);
}

function vttClock(totalSeconds: number): string {
  return formatVideoTime(totalSeconds);
}

/**
 * Parses a transcript file into blocks. Two shapes are understood:
 * `[00:45] text` / `[00:45–00:52] text` lines, and WebVTT/SRT cues
 * (`00:00:45.000 --> 00:01:02.000`). Any other non-empty line is a block whose
 * locator is its line number. Blank lines and cue headers are ignored.
 */
export function parseTranscript(text: string): TranscriptBlock[] {
  const blocks: TranscriptBlock[] = [];
  const lines = text.split(/\r?\n/u);
  let pendingLocator: string | null = null;

  for (let index = 0; index < lines.length; index += 1) {
    const line = (lines[index] ?? "").trim();
    if (line === "" || /^WEBVTT/iu.test(line) || /^NOTE\b/u.test(line) || /^\d+$/u.test(line)) {
      pendingLocator = null;
      continue;
    }
    if (line.includes("-->")) {
      const match = VTT_TIME.exec(line);
      if (match) {
        const start = vttSeconds(match[1], match[2] ?? "0", match[3] ?? "0");
        const end = vttSeconds(match[4], match[5] ?? "0", match[6] ?? "0");
        pendingLocator = `${vttClock(start)}–${vttClock(end)}`;
      }
      continue;
    }

    const bracketed = BRACKETED.exec(line);
    if (bracketed) {
      const start = bracketed[1] ?? "";
      const end = bracketed[2];
      const verbatim = (bracketed[3] ?? "").trim();
      if (verbatim !== "") {
        blocks.push({
          blockId: `t-${blocks.length + 1}`,
          locator: end === undefined ? start : `${start}–${end}`,
          verbatim,
        });
      }
      continue;
    }

    if (pendingLocator !== null) {
      blocks.push({ blockId: `t-${blocks.length + 1}`, locator: pendingLocator, verbatim: line });
      pendingLocator = null;
      continue;
    }

    blocks.push({ blockId: `t-${blocks.length + 1}`, locator: `linha ${index + 1}`, verbatim: line });
  }

  return blocks;
}

// ---------------------------------------------------------------------------
// Items: generate, check, store
// ---------------------------------------------------------------------------

export interface ListeningCandidate {
  prompt: string;
  key: ListeningKey;
  quote: string;
}

export interface DiscardedListeningItem {
  prompt: string;
  reason: string;
}

export interface ListeningCheck {
  kept: ListeningCandidate[];
  discarded: DiscardedListeningItem[];
}

/** Whitespace-normalized, the way a quote and a transcription are compared. */
export function normalizeListeningText(text: string): string {
  return text.normalize("NFKC").replace(/\s+/gu, " ").trim();
}

/**
 * The independent solve: the quote alone must yield the key. A dictation item's
 * answer is the quoted sentence; a shorter answer must be contained in it. The
 * solver never sees the key's source, only the verbatim quote.
 */
export function solveListeningQuote(quote: string): string {
  return normalizeListeningText(quote);
}

/**
 * ADR-016 checks before anything is stored: a verbatim quote from the
 * transcript, a prompt that does not give the answer away, and an independent
 * solve that agrees with the key. The reason of each discarded item is kept for
 * the command's report.
 */
export function keepListeningItems(
  candidates: readonly ListeningCandidate[],
  blocks: readonly Pick<EvidenceBlockInput, "blockId" | "verbatim">[],
): ListeningCheck {
  const kept: ListeningCandidate[] = [];
  const discarded: DiscardedListeningItem[] = [];
  const seen = new Set<string>();

  for (const candidate of candidates) {
    const quote = normalizeListeningText(candidate.quote);
    const prompt = normalizeListeningText(candidate.prompt);
    const answer = normalizeListeningText(candidate.key.answer);

    if (quote === "" || !blocks.some((block) => normalizeListeningText(block.verbatim).includes(quote))) {
      discarded.push({ prompt: candidate.prompt, reason: "invalid_citation" });
      continue;
    }
    if (answer === "") {
      discarded.push({ prompt: candidate.prompt, reason: "invalid_key" });
      continue;
    }
    const forms = [answer, ...(candidate.key.accepted ?? []).map(normalizeListeningText)];
    if (prompt === "" || forms.some((form) => form !== "" && prompt.includes(form))) {
      discarded.push({ prompt: candidate.prompt, reason: "give_away" });
      continue;
    }
    const solved = solveListeningQuote(candidate.quote);
    if (!forms.some((form) => form !== "" && solved.includes(form))) {
      discarded.push({ prompt: candidate.prompt, reason: "solver_disagreed" });
      continue;
    }
    if (seen.has(prompt)) {
      discarded.push({ prompt: candidate.prompt, reason: "duplicate" });
      continue;
    }
    seen.add(prompt);
    kept.push({ prompt: candidate.prompt.trim(), key: candidate.key, quote: candidate.quote.trim() });
  }

  return { kept, discarded };
}

/**
 * Deterministic dictation items: one per transcript block, up to `n`. The
 * prompt names the locator and never repeats the sentence, so the transcript
 * stays hidden while the learner answers.
 */
export function generateListeningItems(
  blocks: readonly Pick<EvidenceBlockInput, "blockId" | "locator" | "verbatim">[],
  n = 4,
): ListeningCandidate[] {
  const candidate = blocks.filter((block) => normalizeListeningText(block.verbatim) !== "").slice(0, Math.max(0, n));
  return candidate.map((block, index) => {
    const accepted = [block.verbatim.trim()];
    const noFinalPeriod = block.verbatim.replace(/[.!?]+$/u, "").trim();
    if (noFinalPeriod !== "" && noFinalPeriod !== block.verbatim) accepted.push(noFinalPeriod);
    return {
      prompt: `Ditado ${index + 1}: escreva a frase que você ouve em ${block.locator}.`,
      key: { answer: block.verbatim.trim(), accepted },
      quote: block.verbatim.trim(),
    };
  });
}

interface AddArgs {
  url: string;
  startSec: number;
  endSec: number;
  lang: string;
  transcript: string;
  title?: string;
  level?: string;
}

function addSegment(rt: LearningOsRuntime, ctx: ExtensionCommandContext, tokens: readonly string[]): void {
  const parsed = parseAddTokens(tokens);
  if (typeof parsed === "string") {
    ctx.ui.notify(`${parsed}\n${USAGE}`, "error");
    return;
  }

  let transcript: string;
  try {
    transcript = readFileSync(parsed.transcript, "utf8");
  } catch (error) {
    ctx.ui.notify(notice("Não consegui ler a transcrição.", technical(messageOf(error))), "error");
    return;
  }
  const blocks = parseTranscript(transcript);
  if (blocks.length === 0) {
    ctx.ui.notify("A transcrição está vazia; nada foi importado.", "error");
    return;
  }

  const segmentId = `listening-${randomUUID()}`;
  const sourceId = `transcript-${randomUUID()}`;
  const title = parsed.title ?? basename(parsed.transcript, ".txt");

  try {
    rt.evidence.addSource({
      sourceId,
      hash: `sha256:${createHash("sha256").update(transcript).digest("hex")}`,
      role: "primary",
      authority: 1,
      lineage: "independent",
      title: `${title} — transcrição`,
      origin: basename(parsed.transcript),
    });
    rt.evidence.addBlocks(
      sourceId,
      blocks.map((block) => ({
        blockId: block.blockId,
        locator: block.locator,
        verbatim: block.verbatim,
        extractionConfidence: "high" as const,
      })),
    );

    const input: ListeningSegmentInput = {
      segmentId,
      lang: parsed.lang,
      url: parsed.url,
      startSec: parsed.startSec,
      endSec: parsed.endSec,
      title,
      transcriptSourceId: sourceId,
      ...(parsed.level === undefined ? {} : { level: parsed.level }),
    };
    const stored = rt.evidence.addListeningSegment(input);
    ctx.ui.notify(
      `trecho ${stored.segmentId} adicionado · ${stored.title} · ` +
        `${formatVideoTime(stored.startSec)}-${formatVideoTime(stored.endSec)} · ${blocks.length} blocos de transcrição.`,
      "info",
    );
  } catch (error) {
    ctx.ui.notify(notice("Não consegui adicionar o trecho.", technical(messageOf(error))), "error");
  }
}

function parseAddTokens(tokens: readonly string[]): AddArgs | string {
  const positional: string[] = [];
  const values = new Map<string, string>();

  for (let index = 0; index < tokens.length; index += 1) {
    const token = tokens[index];
    if (token === undefined) continue;
    if (token === "--lang" || token === "--transcript" || token === "--title" || token === "--level") {
      const value = tokens[index + 1];
      if (value === undefined) return `falta o valor de ${token}.`;
      values.set(token.slice(2), value);
      index += 1;
      continue;
    }
    if (token.startsWith("--")) return `opção inválida '${token}'.`;
    positional.push(token);
  }

  const [url, interval] = positional;
  if (url === undefined || interval === undefined || positional.length > 2) {
    return "informe a URL e o intervalo <mm:ss>-<mm:ss>.";
  }
  if (!/^https:/iu.test(url)) return "a URL do trecho precisa ser https.";
  const times = parseInterval(interval);
  if (times === null) return `intervalo inválido '${interval}'; use <mm:ss>-<mm:ss> com início < fim.`;

  const lang = values.get("lang");
  if (lang === undefined || lang.trim() === "") return "informe o idioma com --lang.";
  const transcript = values.get("transcript");
  if (transcript === undefined || transcript.trim() === "") return "informe o arquivo da transcrição com --transcript.";

  const title = values.get("title");
  const level = values.get("level");
  return {
    url,
    startSec: times.startSec,
    endSec: times.endSec,
    lang: lang.trim().toLowerCase(),
    transcript,
    ...(title === undefined ? {} : { title }),
    ...(level === undefined ? {} : { level }),
  };
}

function addItems(rt: LearningOsRuntime, ctx: ExtensionCommandContext, tokens: readonly string[]): void {
  const segmentId = tokens[0];
  const n = readCount(tokens.slice(1));
  if (segmentId === undefined || n === null) {
    ctx.ui.notify(USAGE, "error");
    return;
  }
  const segment = rt.evidence.getListeningSegment(segmentId);
  if (segment === null) {
    ctx.ui.notify(notice("Não encontrei esse trecho.", technical(`trecho: ${segmentId}`)), "error");
    return;
  }

  const blocks = rt.evidence.listBlocks(segment.transcriptSourceId);
  if (blocks.length === 0) {
    ctx.ui.notify(`O trecho '${segmentId}' não tem transcrição; nada foi gerado.`, "error");
    return;
  }

  const existing = rt.evidence.listeningItems(segmentId);
  const existingPrompts = new Set(existing.map((item) => normalizeListeningText(item.prompt)));
  const candidates = generateListeningItems(blocks, n).filter(
    (candidate) => !existingPrompts.has(normalizeListeningText(candidate.prompt)),
  );
  const { kept, discarded } = keepListeningItems(candidates, blocks);

  const inputs = kept.map((candidate, index) => ({
    itemId: `${segmentId}-i${existing.length + index + 1}`,
    segmentId,
    prompt: candidate.prompt,
    key: candidate.key,
    quote: candidate.quote,
  }));
  let stored: { itemId: string; prompt: string }[] = [];
  try {
    stored = rt.evidence.addListeningItems(inputs).map((item) => ({ itemId: item.itemId, prompt: item.prompt }));
  } catch (error) {
    ctx.ui.notify(notice("Não consegui gravar os itens.", technical(messageOf(error))), "error");
    return;
  }

  if (stored.length === 0) {
    ctx.ui.notify(
      `Nenhum item novo para '${segmentId}'; ` +
        `${discarded.length} descartado(s)${discarded.length > 0 ? `: ${discardReasons(discarded)}` : ""}.`,
      "info",
    );
    return;
  }

  try {
    writeListeningOverlay(
      rt,
      segment,
      stored.map((item) => item.itemId),
    );
  } catch (error) {
    ctx.ui.notify(
      notice(
        "Os itens foram gravados, mas não consegui registrar os objetivos de prática.",
        technical(messageOf(error)),
      ),
      "error",
    );
    return;
  }

  const lines = [
    `${stored.length} item(ns) de escuta em '${segment.title}' (${segment.lang}).`,
    ...stored.map((item) => `${item.itemId} · ${item.prompt}`),
  ];
  if (discarded.length > 0) lines.push(`Descartados: ${discardReasons(discarded)}.`);
  ctx.ui.notify(lines.join("\n"), "info");
}

function readCount(tokens: readonly string[]): number | null {
  if (tokens.length === 0) return 4;
  if (tokens.length === 2 && tokens[0] === "--n") {
    const value = Number(tokens[1]);
    return Number.isInteger(value) && value > 0 ? value : null;
  }
  return null;
}

function discardReasons(discarded: readonly DiscardedListeningItem[]): string {
  return discarded.map((item) => `${item.reason} (${item.prompt})`).join("; ");
}

/**
 * One target per listening item so `/study` can bind it; the target carries the
 * segment and item ids, never the key. The file lives in the profile overlay.
 */
function writeListeningOverlay(rt: LearningOsRuntime, segment: ListeningSegment, itemIds: readonly string[]): void {
  const targets: Target[] = itemIds.map((itemId) => ({
    targetId: itemId,
    statement: `Escrever a frase ouvida no trecho "${segment.title}", com a legenda fechada.`,
    domainId: LANGUAGE_EN_ID,
    domainVersion: LANGUAGE_EN_VERSION,
    retention: "consultar",
    requiredSlots: ["closed_production"],
    hiddenCues: [],
    publicParameters: { kind: "listening", segmentId: segment.segmentId, itemId },
    sourceIds: [segment.transcriptSourceId],
    discipline: "Inglês",
    skills: ["en-listening"],
  }));
  if (targets.length === 0) return;

  const fileName = `${segment.segmentId}.${LANGUAGE_EN_ID}.json`;
  const filePath = join(rt.paths.catalogDir, fileName);
  const existing = existsSync(filePath) ? readFileSync(filePath, "utf8") : null;
  const candidate = mergeIntoOverlay(existing, LANGUAGE_EN_ID, targets);
  validationProblem(rt.paths.catalogDir, fileName, candidate);

  mkdirSync(rt.paths.catalogDir, { recursive: true });
  writeFileSync(filePath, candidate, "utf8");
}

function validationProblem(catalogDir: string, fileName: string, candidate: string): void {
  const dir = mkdtempSync(join(tmpdir(), "learning-os-listening-overlay-"));
  try {
    for (const name of overlayFiles(catalogDir)) {
      if (name === fileName) continue;
      copyFileSync(join(catalogDir, name), join(dir, name));
    }
    writeFileSync(join(dir, fileName), candidate, "utf8");
    loadCatalogSet(dir);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

function overlayFiles(catalogDir: string): string[] {
  if (!existsSync(catalogDir)) return [];
  return readdirSync(catalogDir).filter((name) => name.endsWith(".json"));
}

function listSegments(rt: LearningOsRuntime, ctx: ExtensionCommandContext, tokens: readonly string[]): void {
  if (tokens.length > 1) {
    ctx.ui.notify(USAGE, "error");
    return;
  }
  const lang = tokens[0];
  const segments = rt.evidence.listListeningSegments(lang === undefined ? {} : { lang });
  if (segments.length === 0) {
    const scope = lang === undefined ? "" : ` em '${lang}'`;
    ctx.ui.notify(`Nenhum trecho de escuta${scope}.`, "info");
    return;
  }
  ctx.ui.notify(segments.map(formatSegmentLine).join("\n"), "info");
}

function formatSegmentLine(segment: ListeningSegment): string {
  const interval = `${formatVideoTime(segment.startSec)}-${formatVideoTime(segment.endSec)}`;
  const level = segment.level === undefined ? "" : ` · ${segment.level}`;
  return `${segment.segmentId} · ${segment.title} · ${segment.lang}${level} · ${interval} · ${segment.url}`;
}

function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}
