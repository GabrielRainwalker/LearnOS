/**
 * `/synthesize <targetId>` (S-88): draft a multi-source synthesis with a helper.
 *
 * The draft is never shown here: the learner reviews it with
 * `/approve-synthesis <id>` (S-89). `--model <p/m>` stores the helper's model
 * (setting `helper.synthesize`) and makes no call by itself.
 */
import type { ExtensionCommandContext } from "@earendil-works/pi-coding-agent";

import { parseHelperModel } from "../../classify-helper.ts";
import { action, notice, technical, usage } from "../../notice.ts";
import type { LearningOsRuntime } from "../../runtime.ts";
import { synthesizeTarget, writeSynthesisModel } from "../../synthesis-helper.ts";
import { tokenize } from "./library.ts";

export const SYNTHESIZE_COMMAND = "synthesize";

const USAGE = usage(
  "/synthesize <alvo> [--model <provedor/modelo>] — " +
    "rascunha uma síntese a partir dos blocos das fontes do alvo; " +
    "/synthesize --model <provedor/modelo> define o modelo da síntese.",
);

export function register(rt: LearningOsRuntime): void {
  rt.pi.registerCommand("synthesize", {
    description:
      "Rascunha uma síntese multifonte do objetivo, cita blocos reais e " +
      "guarda como rascunho para revisão. --model define o modelo.",
    handler: async (args, ctx) => {
      await handleSynthesize(rt, ctx, tokenize(args ?? ""));
    },
  });
}

async function handleSynthesize(
  rt: LearningOsRuntime,
  ctx: ExtensionCommandContext,
  tokens: readonly string[],
): Promise<void> {
  let targetId: string | undefined;
  let model: string | undefined;

  for (let index = 0; index < tokens.length; index++) {
    const token = tokens[index];
    if (token === undefined) continue;
    if (token === "--model") {
      const value = tokens[index + 1];
      if (value === undefined) {
        ctx.ui.notify(USAGE, "error");
        return;
      }
      index += 1;
      model = value;
      continue;
    }
    if (token.startsWith("--")) {
      ctx.ui.notify(notice(`Opção inválida: ${token}.`, USAGE), "error");
      return;
    }
    if (targetId !== undefined) {
      ctx.ui.notify(USAGE, "error");
      return;
    }
    targetId = token;
  }

  if (model !== undefined) {
    if (parseHelperModel(model) === null) {
      ctx.ui.notify(notice("Não entendi esse modelo.", technical(`modelo: ${model}`), USAGE), "error");
      return;
    }
    writeSynthesisModel(rt.paths.learnerDb, model);
    if (targetId === undefined) {
      ctx.ui.notify(
        notice(
          "Modelo da síntese definido.",
          action("Rascunhar uma síntese", "/synthesize <alvo>"),
          technical(`modelo: ${model}`),
        ),
        "info",
      );
      return;
    }
  }

  if (targetId === undefined) {
    ctx.ui.notify(USAGE, "error");
    return;
  }

  const result = await synthesizeTarget(rt, ctx, targetId);
  ctx.ui.notify(result.message, result.kind === "ok" ? "info" : "error");
}
