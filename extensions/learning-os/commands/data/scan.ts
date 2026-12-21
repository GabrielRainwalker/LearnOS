/**
 * `/scan` (S-92) — a scanned answer in a closed attempt.
 *
 * `/scan <arquivo>` stores the image (S-91) and asks the vision helper for a
 * transcription. The learner sees that transcription and either confirms it
 * (`/scan confirm`) or replaces it (`/scan edit <texto>`); only confirmed text
 * is submitted, through the same `captureAttempt` as a typed answer.
 *
 * `/scan discard` drops the pending transcription and records nothing.
 * `/scan --model <provedor/modelo>` stores the `helper.vision` setting.
 */
import type { ExtensionCommandContext } from "@earendil-works/pi-coding-agent";
import { captureAttempt, markScanSubmission } from "../../hooks.ts";
import { action, notice, technical, usage } from "../../notice.ts";
import type { LearningOsRuntime } from "../../runtime.ts";
import {
  confirmPendingScan,
  discardPendingScan,
  editPendingScan,
  pendingScan,
  scanAnswer,
  writeVisionModel,
} from "../../vision-helper.ts";

const USAGE = usage(
  "/scan <arquivo> numa tentativa fechada | /scan confirm | /scan edit <texto> | " +
    "/scan discard | /scan --model <provedor/modelo>",
);

export function register(rt: LearningOsRuntime): void {
  rt.pi.registerCommand("scan", {
    description:
      "Digitaliza a resposta de uma tentativa fechada: guarda a imagem, transcreve com a leitura de visão " +
      "e só envia o texto depois de confirmar.",
    handler: async (args, ctx) => {
      const text = (args ?? "").trim();
      if (text === "") {
        ctx.ui.notify(USAGE, "info");
        return;
      }

      const separator = text.search(/\s/);
      const verb = separator === -1 ? text : text.slice(0, separator);
      const rest = separator === -1 ? "" : text.slice(separator).trim();

      if (verb === "--model") {
        if (rest === "") {
          ctx.ui.notify(usage("/scan --model <provedor/modelo>"), "error");
          return;
        }
        writeVisionModel(rt.paths.learnerDb, rest);
        ctx.ui.notify(
          notice("Modelo de visão definido.", technical(`modelo: ${rest} · configuração: helper.vision`)),
          "info",
        );
        return;
      }

      try {
        if (verb === "confirm") {
          confirm(rt, ctx);
          return;
        }
        if (verb === "edit") {
          edit(rt, ctx, rest);
          return;
        }
        if (verb === "discard") {
          discard(rt, ctx);
          return;
        }
      } catch (error) {
        ctx.ui.notify(notice("Não consegui digitalizar a resposta.", technical(messageOf(error))), "error");
        return;
      }

      if (rest !== "") {
        ctx.ui.notify(USAGE, "error");
        return;
      }

      const result = await scanAnswer(rt, ctx, verb);
      ctx.ui.notify(result.message, result.kind === "ok" ? "info" : "error");
      if (result.kind === "ok") rt.refreshUi(ctx);
    },
  });
}

/**
 * Confirmation follows the typed path exactly: `captureAttempt` records the
 * attempt, then the tutor receives the same transformed text the `input` hook
 * would have produced. The one-shot guard stops the hook capturing it twice.
 */
function confirm(rt: LearningOsRuntime, ctx: ExtensionCommandContext): void {
  const pending = pendingScan(rt);
  if (pending === null) {
    ctx.ui.notify(
      notice("Não há transcrição pendente.", action("Digitalizar uma resposta", "/scan <arquivo>")),
      "error",
    );
    return;
  }

  const confirmed = confirmPendingScan(rt);
  const transformed = captureAttempt(rt, ctx, confirmed.text);
  if (transformed === null) {
    ctx.ui.notify("A tentativa já não está aberta; nada foi enviado ao tutor.", "error");
    return;
  }

  markScanSubmission(rt);
  rt.pi.sendUserMessage(transformed);
  ctx.ui.notify("Tentativa registrada a partir da transcrição confirmada.", "info");
}

function edit(rt: LearningOsRuntime, ctx: ExtensionCommandContext, text: string): void {
  if (text === "") {
    ctx.ui.notify(usage("/scan edit <texto>"), "error");
    return;
  }
  const pending = editPendingScan(rt, text);
  ctx.ui.notify(pending.text, "info");
}

function discard(rt: LearningOsRuntime, ctx: ExtensionCommandContext): void {
  discardPendingScan(rt);
  ctx.ui.notify("transcrição descartada; nenhuma tentativa foi registrada.", "info");
}

function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}
