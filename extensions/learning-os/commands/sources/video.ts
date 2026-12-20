/**
 * `/video` (S-100): add, list and open video segments.
 *
 * A video segment is evidence: `https:` link, interval in whole seconds, title
 * and provenance (who published it, where it was found). It can be attached to
 * catalog targets. The command never downloads, embeds or transcribes anything:
 * `open` only hands the link to the system browser, and only while the source
 * is visible (invariant 3 — the harness snapshot decides visibility).
 */
import { randomUUID } from "node:crypto";
import type { ExtensionCommandContext } from "@earendil-works/pi-coding-agent";

import { loadCatalogSet } from "../../../../src/packs/catalog.ts";
import type { VideoSegment, VideoSegmentInput } from "../../../../src/state/evidence-store.ts";
import { openUrl } from "../../figure-exports.ts";
import { notice, technical, usage } from "../../notice.ts";
import type { LearningOsRuntime } from "../../runtime.ts";
import { tokenize } from "./library.ts";

export const VIDEO_COMMAND = "video";

const USAGE = usage(
  '/video add <url> <mm:ss>-<mm:ss> --title "<título>" --prov "<procedência>" [--target <id>] | ' +
    "/video [<alvo>] | /video open <segmento>",
);

export function register(rt: LearningOsRuntime): void {
  rt.pi.registerCommand("video", {
    description:
      "Segmentos de vídeo como evidência: adiciona link, intervalo, título e procedência, lista e " +
      "abre no navegador enquanto a fonte estiver visível. Nada é baixado.",
    handler: async (args, ctx) => {
      const tokens = tokenize(args ?? "");
      const action = tokens[0];

      if (action === "add") {
        addSegment(rt, ctx, tokens.slice(1));
        return;
      }
      if (action === "open") {
        openSegment(rt, ctx, tokens.slice(1));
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

interface AddArgs {
  url: string;
  startSec: number;
  endSec: number;
  title: string;
  provenance: string;
  targetIds: string[];
}

function addSegment(rt: LearningOsRuntime, ctx: ExtensionCommandContext, tokens: readonly string[]): void {
  const parsed = parseAddTokens(tokens);
  if (typeof parsed === "string") {
    ctx.ui.notify(`${parsed}\n${USAGE}`, "error");
    return;
  }

  // The store cannot import the catalog, so the command hands it the known ids.
  const input: VideoSegmentInput = {
    segmentId: `video-${randomUUID()}`,
    url: parsed.url,
    startSec: parsed.startSec,
    endSec: parsed.endSec,
    title: parsed.title,
    provenance: parsed.provenance,
    targetIds: parsed.targetIds,
  };

  try {
    const knownTargetIds = loadCatalogSet(rt.paths.catalogDir).targets.map((target) => target.targetId);
    const stored = rt.evidence.addVideoSegment(input, knownTargetIds);
    ctx.ui.notify(`segmento ${stored.segmentId} adicionado · ${formatSegmentLine(stored)}`, "info");
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    ctx.ui.notify(notice("Não consegui adicionar o segmento.", technical(message)), "error");
  }
}

function parseAddTokens(tokens: readonly string[]): AddArgs | string {
  const positional: string[] = [];
  let title: string | null = null;
  let provenance: string | null = null;
  const targetIds: string[] = [];

  for (let index = 0; index < tokens.length; index++) {
    const token = tokens[index];
    if (token === undefined) continue;
    if (token === "--title" || token === "--prov" || token === "--target") {
      const value = tokens[index + 1];
      if (value === undefined) return `falta o valor de ${token}.`;
      index += 1;
      if (token === "--title") title = value;
      else if (token === "--prov") provenance = value;
      else targetIds.push(value);
      continue;
    }
    if (token.startsWith("--")) return `opção inválida '${token}'.`;
    positional.push(token);
  }

  const [url, interval] = positional;
  if (url === undefined || interval === undefined || positional.length > 2) {
    return "informe a URL e o intervalo <mm:ss>-<mm:ss>.";
  }
  const times = parseInterval(interval);
  if (times === null) return `intervalo inválido '${interval}'; use <mm:ss>-<mm:ss> com início < fim.`;
  if (title === null || title.trim() === "") return "informe o título com --title.";
  if (provenance === null || provenance.trim() === "") return "informe a procedência com --prov.";

  return {
    url,
    startSec: times.startSec,
    endSec: times.endSec,
    title,
    provenance,
    targetIds,
  };
}

/** `mm:ss-mm:ss`, with `ss < 60`; minutes may exceed 59 for long talks. */
export function parseInterval(value: string): { startSec: number; endSec: number } | null {
  const match = /^(\d{1,4}):([0-5]\d)-(\d{1,4}):([0-5]\d)$/.exec(value.trim());
  if (!match) return null;
  const startSec = Number(match[1]) * 60 + Number(match[2]);
  const endSec = Number(match[3]) * 60 + Number(match[4]);
  return endSec > startSec ? { startSec, endSec } : null;
}

export function formatVideoTime(totalSeconds: number): string {
  const minutes = Math.floor(totalSeconds / 60);
  const seconds = totalSeconds % 60;
  return `${minutes}:${String(seconds).padStart(2, "0")}`;
}

/** One listing line: id, title, interval, the link itself and its provenance. */
export function formatSegmentLine(segment: VideoSegment): string {
  const interval = `${formatVideoTime(segment.startSec)}-${formatVideoTime(segment.endSec)}`;
  const targets = segment.targetIds.length > 0 ? ` · objetivos: ${segment.targetIds.join(", ")}` : "";
  return `${segment.segmentId} · ${segment.title} · ${interval} · ${segment.url} · ${segment.provenance}${targets}`;
}

function listSegments(rt: LearningOsRuntime, ctx: ExtensionCommandContext, tokens: readonly string[]): void {
  if (tokens.length > 1) {
    ctx.ui.notify(USAGE, "error");
    return;
  }
  const targetId = tokens[0];
  const segments = rt.evidence.listVideoSegments(targetId);
  if (segments.length === 0) {
    const scope = targetId === undefined ? "" : ` para o objetivo '${targetId}'`;
    ctx.ui.notify(`Nenhum segmento de vídeo${scope}.`, "info");
    return;
  }
  ctx.ui.notify(segments.map(formatSegmentLine).join("\n"), "info");
}

function openSegment(rt: LearningOsRuntime, ctx: ExtensionCommandContext, tokens: readonly string[]): void {
  const segmentId = tokens[0];
  if (segmentId === undefined || tokens.length > 1) {
    ctx.ui.notify(USAGE, "error");
    return;
  }

  const segment = rt.evidence.getVideoSegment(segmentId);
  if (segment === null) {
    ctx.ui.notify(notice("Não encontrei esse segmento.", technical(`segmento: ${segmentId}`)), "error");
    return;
  }

  // The video is source material: the harness snapshot, never the argument,
  // decides whether it may be opened.
  if (rt.session && rt.session.harness.snapshot().sourceVisibility === "hidden") {
    ctx.ui.notify("fonte fechada — o vídeo volta quando a fonte reabrir", "error");
    return;
  }

  const link = videoLink(segment);
  try {
    openUrl(link);
    ctx.ui.notify(`Abrindo ${segment.title} · ${link}`, "info");
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    ctx.ui.notify(notice("Não consegui abrir o vídeo.", technical(message)), "error");
  }
}

/**
 * The URL handed to the browser. YouTube links get `t=<start>s` so the player
 * starts at the segment; every other URL is opened exactly as stored.
 */
export function videoLink(segment: Pick<VideoSegment, "url" | "startSec">): string {
  let parsed: URL;
  try {
    parsed = new URL(segment.url);
  } catch {
    return segment.url;
  }
  if (!YOUTUBE_HOSTS.has(parsed.hostname.toLowerCase())) return segment.url;
  parsed.searchParams.set("t", `${segment.startSec}s`);
  return parsed.toString();
}

const YOUTUBE_HOSTS: ReadonlySet<string> = new Set([
  "youtube.com",
  "www.youtube.com",
  "m.youtube.com",
  "music.youtube.com",
  "youtu.be",
  "www.youtu.be",
]);
