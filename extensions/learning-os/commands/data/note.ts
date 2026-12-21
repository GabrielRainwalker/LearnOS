/**
 * `/note <texto>` — append a timestamped entry to the learner's Markdown
 * notebook (S-58); `/note edit <id> <texto>` and `/note delete <id>` change one
 * entry in its daily file (S-170).
 *
 * The notebook belongs to the learner: `/note` is allowed in every phase,
 * including ClosedAttempt. Editing and deleting follow the S-150 closure and
 * are refused while the source is hidden or a simulation runs. The command
 * never calls `sendUserMessage`, starts no model run and is not an attempt (it
 * is a command, so the `input` hook never sees it). With no text it shows
 * today's file and how many entries it has.
 */
import { existsSync, readFileSync } from "node:fs";

import type { ExtensionContext } from "@earendil-works/pi-coding-agent";
import { appendNote, deleteNote, editNote, notebookFile, purgeTrash } from "../../../../src/state/notebook.ts";
import { action, notice, technical } from "../../notice.ts";
import type { LearningOsRuntime } from "../../runtime.ts";

const CLOSED_MESSAGE = "o caderno fecha junto com a fonte";
const TRASH_DAYS = 30;

export function register(rt: LearningOsRuntime): void {
  rt.pi.registerCommand("note", {
    description: "Caderno do aprendiz: escreva, edite ou apague entradas do perfil ativo.",
    handler: async (args, ctx) => {
      const text = (args ?? "").trim();
      const now = new Date();

      try {
        purgeTrash(rt.paths.notesDir, now, TRASH_DAYS);

        const edit = /^edit[ \t]+(\S+)[ \t]+([\s\S]+)$/.exec(text);
        if (edit !== null) {
          if (notebookClosed(rt)) {
            refuse(ctx);
            return;
          }
          const note = editNote(rt.paths.notesDir, edit[1] ?? "", (edit[2] ?? "").trim());
          ctx.ui.notify(`editado em ${note.file}`, "info");
          return;
        }

        const remove = /^delete[ \t]+(\S+)[ \t]*$/.exec(text);
        if (remove !== null) {
          if (notebookClosed(rt)) {
            refuse(ctx);
            return;
          }
          const { trashedTo } = deleteNote(rt.paths.notesDir, remove[1] ?? "", now);
          ctx.ui.notify(`apagado; cópia na lixeira: ${trashedTo}`, "info");
          return;
        }

        if (/^(edit|delete)(?:[ \t]|$)/.test(text)) {
          ctx.ui.notify(
            notice(
              "Não entendi esse pedido do caderno.",
              action("Editar uma entrada", "/note edit <id> <texto>"),
              action("Apagar uma entrada", "/note delete <id>"),
            ),
            "error",
          );
          return;
        }

        if (!text) {
          showToday(rt.paths.notesDir, now, ctx);
          return;
        }
        const session = rt.session;
        const file = appendNote(rt.paths.notesDir, {
          at: now,
          text,
          ...(session ? { targetId: session.target.targetId, phase: session.harness.phase } : {}),
        });
        ctx.ui.notify(`anotado em ${file}`, "info");
      } catch (error) {
        ctx.ui.notify(notice("Não consegui salvar a anotação.", technical(messageOf(error))), "error");
      }
    },
  });
}

/**
 * S-150/S-170 — the notebook closes with the source, exactly as the web view
 * and export do. Appending a new note stays allowed in every phase (S-58).
 */
function notebookClosed(rt: LearningOsRuntime): boolean {
  const session = rt.session;
  if (session === null) return false;
  const state = session.harness.snapshot();
  return state.sourceVisibility === "hidden" || state.mode === "exam_simulation";
}

function refuse(ctx: ExtensionContext): void {
  ctx.ui.notify(notice(`Não dá para mudar agora: ${CLOSED_MESSAGE}.`, technical("423")), "error");
}

function showToday(notesDir: string, now: Date, ctx: ExtensionContext): void {
  const file = notebookFile(notesDir, now);
  const entries = existsSync(file) ? countEntries(file) : 0;
  const label = entries === 1 ? "entrada" : "entradas";
  const trash = existsSync(`${notesDir}/.trash`) ? " A lixeira guarda as apagadas por 30 dias." : "";
  ctx.ui.notify(`Caderno de hoje: ${file} — ${entries} ${label}.${trash}`, "info");
}

function countEntries(file: string): number {
  return readFileSync(file, "utf8").match(/^## /gm)?.length ?? 0;
}

function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}
