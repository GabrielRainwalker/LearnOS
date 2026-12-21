/**
 * S-197 — the command map: every command and subcommand has a place in the web.
 *
 * The map is the contract the area specs (S-198…S-202) filled in. `status` says
 * whether the control exists today (`web`) or whether the command stays in the
 * terminal because it is an operator or fallback action (`terminalOnly`, with a
 * pt-BR `reason`). No entry is left `planned` after S-203.
 *
 * `tests/web/command-map.test.ts` imports the extension with the S-189 Pi shim,
 * collects every registered command and every subcommand named by its usage
 * string, and fails when one is missing here. It also renders each area with
 * fixture views and checks that every `web` entry has a control carrying
 * `data-command` in that area.
 *
 * The browser cannot import this TypeScript module (the static server only
 * serves `web/public/`), so `web/public/app.js` keeps the small palette table.
 * `tests/web/palette.test.ts` keeps the two in agreement for the bare commands.
 */

import { COMMAND_MAP as aprofundarMap } from "./command-map/aprofundar.ts";
import { COMMAND_MAP as bibliotecaMap } from "./command-map/biblioteca.ts";
import { COMMAND_MAP as cadernoMap } from "./command-map/caderno.ts";
import { COMMAND_MAP as concursosMap } from "./command-map/concursos.ts";
import { COMMAND_MAP as configMap } from "./command-map/config.ts";
import { COMMAND_MAP as estudarMap } from "./command-map/estudar.ts";
import { COMMAND_MAP as idiomasMap } from "./command-map/idiomas.ts";
import { COMMAND_MAP as inicioMap } from "./command-map/inicio.ts";
import { COMMAND_MAP as percursosMap } from "./command-map/percursos.ts";
import { COMMAND_MAP as progressoMap } from "./command-map/progresso.ts";
import { COMMAND_MAP as revisoesMap } from "./command-map/revisoes.ts";

/** One area of the side menu (`MENU` in `web/public/shell.js`). */
export type CommandArea =
  | "inicio"
  | "estudar"
  | "biblioteca"
  | "aprofundar"
  | "concursos"
  | "idiomas"
  | "percursos"
  | "revisoes"
  | "progresso"
  | "caderno"
  | "config";

/** Where a command lives in the web. */
export type CommandStatus = "web" | "planned" | "terminalOnly";

export interface CommandMapEntry {
  /** The registered command, without the leading slash (`"library"`). */
  command: string;
  /** The subcommand, or `""` for the command itself. */
  sub: string;
  /** The area that owns the control. */
  area: CommandArea;
  /** The Portuguese label of the control, as the learner reads it. */
  control: string;
  status: CommandStatus;
  /** Why an operator or fallback command stays in the terminal (pt-BR). */
  reason?: string;
}

/** The learner-facing area names the palette and the map test use. */
export const AREA_LABELS: Readonly<Record<CommandArea, string>> = {
  inicio: "Início",
  estudar: "Estudar",
  biblioteca: "Biblioteca",
  aprofundar: "Aprofundar",
  concursos: "Concursos",
  idiomas: "Idiomas",
  percursos: "Percursos",
  revisoes: "Revisões",
  progresso: "Progresso",
  caderno: "Caderno",
  config: "Configurações",
};

/** The `data-command` value of an entry: `library import`, or just `library`. */
export function commandKey(entry: Pick<CommandMapEntry, "command" | "sub">): string {
  return entry.sub.length > 0 ? `${entry.command} ${entry.sub}` : entry.command;
}

/**
 * One entry per command and subcommand. The order follows the registration
 * order in `extensions/learning-os/index.ts`, then the lane registries.
 */

const AREA_MAPS: readonly (readonly CommandMapEntry[])[] = [
  inicioMap,
  estudarMap,
  bibliotecaMap,
  aprofundarMap,
  concursosMap,
  idiomasMap,
  percursosMap,
  revisoesMap,
  progressoMap,
  cadernoMap,
  configMap,
];

/**
 * The original registration/lane order; area maps are the source of truth and
 * this list keeps the palette's visible order unchanged.
 */
const ORDER: readonly string[] = [
  "study",
  "study-resume",
  "close",
  "status",
  "contest",
  "contest-decide",
  "retrieve",
  "retention",
  "retention decide",
  "retention tidy",
  "backup",
  "backup list",
  "backup verify",
  "backup restore",
  "profile",
  "note",
  "note edit",
  "note delete",
  "scan",
  "scan confirm",
  "scan edit",
  "scan discard",
  "routine",
  "routine set",
  "routine clear",
  "routine exception",
  "hoje",
  "sync",
  "sync export",
  "sync import",
  "sync status",
  "remind",
  "remind ics",
  "remind auto",
  "remind status",
  "figure",
  "figure approve",
  "figure revoke",
  "library",
  "library import",
  "library figures",
  "library classify",
  "library review",
  "library chapters",
  "library items",
  "library prepare",
  "library reextract",
  "library cover",
  "synthesize",
  "approve-synthesis",
  "reject-synthesis",
  "coverage",
  "deepen",
  "deepen status",
  "deepen practice",
  "synthesis",
  "video",
  "video add",
  "video open",
  "bank",
  "bank import",
  "bank build",
  "bank generate",
  "bank show",
  "bank regions",
  "bank remove",
  "concurso",
  "concurso list",
  "concurso add",
  "concurso from-edital",
  "concurso show",
  "concurso link",
  "concurso study",
  "concurso rules",
  "sources",
  "sources find",
  "sources candidates",
  "sources list",
  "sources approve",
  "sources reject",
  "listening",
  "listening add",
  "listening items",
  "next",
  "map",
  "map suggest",
  "map relations",
  "progress",
  "remediate",
  "usage",
  "budget",
  "budget set",
  "budget reset",
  "explore",
  "explore stop",
  "route",
  "route set",
  "route clear",
  "rubric",
  "investigate",
  "investigate status",
  "investigate close",
  "investigate prediction",
  "portfolio",
  "exam",
  "exam submit",
  "exam history",
  "exam report",
  "exam regrade",
  "exam confirm",
  "exam contest",
  "exam next",
];

const byKey = new Map<string, CommandMapEntry>();
for (const entry of AREA_MAPS.flatMap((entries) => entries)) byKey.set(commandKey(entry), entry);
const orderedKeys = new Set(ORDER);
const ordered = ORDER.flatMap((key) => {
  const entry = byKey.get(key);
  return entry === undefined ? [] : [entry];
});
const extras = AREA_MAPS.flatMap((entries) => entries).filter((entry) => !orderedKeys.has(commandKey(entry)));

export const COMMAND_MAP: readonly CommandMapEntry[] = [...ordered, ...extras];
