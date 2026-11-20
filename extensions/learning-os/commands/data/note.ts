/**
 * `/note <texto>` — append a timestamped entry to the learner's Markdown
 * notebook (S-58).
 *
 * The notebook belongs to the learner: `/note` is allowed in every phase,
 * including ClosedAttempt. It never calls `sendUserMessage`, starts no model
 * run and is not an attempt (it is a command, so the `input` hook never sees
 * it). With no text it shows today's file and how many entries it has.
 */
import { existsSync, readFileSync } from "node:fs";

import type { ExtensionContext } from "@earendil-works/pi-coding-agent";

import { appendNote, notebookFile } from "../../../../src/state/notebook.ts";
import type { LearningOsRuntime } from "../../runtime.ts";

export function register(rt: LearningOsRuntime): void {
  rt.pi.registerCommand("note", {
    description: "Caderno do aprendiz: /note <texto> escreve uma nota datada no perfil ativo.",
    handler: async (args, ctx) => {
      const text = (args ?? "").trim();
      const now = new Date();

      try {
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
        ctx.ui.notify(`Learning_OS: ${messageOf(error)}`, "error");
      }
    },
  });
}

function showToday(notesDir: string, now: Date, ctx: ExtensionContext): void {
  const file = notebookFile(notesDir, now);
  const entries = existsSync(file) ? countEntries(readFileSync(file, "utf8")) : 0;
  const label = entries === 1 ? "entrada" : "entradas";
  ctx.ui.notify(`Caderno de hoje: ${file} — ${entries} ${label}.`, "info");
}

function countEntries(content: string): number {
  return content.match(/^## /gm)?.length ?? 0;
}

function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}
