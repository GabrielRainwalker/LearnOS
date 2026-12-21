/**
 * `/sync` — export, import and status of the two-computer bundle (S-164).
 *
 * All learner-facing text is pt-BR. Import replaces both databases and never
 * merges (ADR-018 §1), so it is refused while an exercise is loaded in this Pi
 * session; the stores must be closed before the files change. A conflict is
 * resolved by the learner: `--keep remote` replaces this side, `--keep local`
 * re-exports it, and the replaced side stays in the backups.
 */
import type { ExtensionContext } from "@earendil-works/pi-coding-agent";

import {
  applyImport,
  assertOutsideGit,
  exportBundle,
  newestBundle,
  prepareImport,
  preserveBundle,
  readLocalClock,
  readSyncState,
  type SyncClock,
  type SyncDecision,
  type SyncPaths,
  summarizeLearnerDatabase,
} from "../../../../src/state/sync.ts";
import { action, notice, technical, usage } from "../../notice.ts";
import type { LearningOsRuntime } from "../../runtime.ts";
import { closeStores, openStores } from "../../stores.ts";

const USAGE = usage("/sync export [pasta] | /sync import [pasta] [--keep remote|local] | /sync status [pasta]");

const REFUSED_WHILE_STUDYING = notice(
  "Feche a outra sessão do Pi antes de importar.",
  action("Fechar o exercício", "/close"),
);

export function register(rt: LearningOsRuntime): void {
  rt.pi.registerCommand("sync", {
    description: "Progresso entre dois computadores: exportar, importar ou ver o estado.",
    handler: async (args, ctx) => {
      const parsed = parseArgs(args ?? "");
      try {
        switch (parsed.action) {
          case "export":
            exportCommand(rt, parsed.folder, ctx);
            return;
          case "import":
            importCommand(rt, parsed.folder, parsed.keep, ctx);
            return;
          case "status":
            statusCommand(rt, parsed.folder, ctx);
            return;
          default:
            ctx.ui.notify(USAGE, "info");
        }
      } catch (error) {
        ctx.ui.notify(notice("Não consegui sincronizar.", technical(messageOf(error))), "error");
      }
    },
  });
}

type SyncAction = "export" | "import" | "status" | "usage";
type Keep = "local" | "remote";

interface ParsedArgs {
  action: SyncAction;
  folder: string;
  keep: Keep | null;
}

function parseArgs(args: string): ParsedArgs {
  const tokens = args
    .trim()
    .split(/\s+/)
    .filter((token) => token.length > 0);
  if (tokens.length === 0) return { action: "usage", folder: "", keep: null };

  const [verb, ...rest] = tokens;
  if (verb !== "export" && verb !== "import" && verb !== "status") {
    return { action: "usage", folder: "", keep: null };
  }

  let folder = "";
  let keep: Keep | null = null;
  for (let index = 0; index < rest.length; index++) {
    const token = rest[index];
    if (token === undefined) continue;
    if (token === "--keep") {
      const value = rest[index + 1];
      if (value !== "local" && value !== "remote") return { action: "usage", folder: "", keep: null };
      keep = value;
      index++;
      continue;
    }
    if (token.startsWith("--keep=")) {
      const value = token.slice("--keep=".length);
      if (value !== "local" && value !== "remote") return { action: "usage", folder: "", keep: null };
      keep = value;
      continue;
    }
    if (token.startsWith("-")) return { action: "usage", folder: "", keep: null };
    if (folder !== "") return { action: "usage", folder: "", keep: null };
    folder = stripQuotes(token);
  }

  if (verb === "status" && keep !== null) return { action: "usage", folder: "", keep: null };
  if (verb !== "import" && keep !== null) return { action: "usage", folder: "", keep: null };
  return { action: verb, folder, keep };
}

function exportCommand(rt: LearningOsRuntime, requested: string, ctx: ExtensionContext): void {
  const folder = resolveFolder(requested, ctx);
  if (folder === null) return;

  try {
    const result = exportBundle({ ...pathsOf(rt), folder });
    ctx.ui.notify(
      `Pacote exportado em ${result.directory} (learner ${result.manifest.clock.learner}, evidence ${result.manifest.clock.evidence}).`,
      "info",
    );
  } catch (error) {
    ctx.ui.notify(notice("Não consegui exportar o pacote.", technical(messageOf(error))), "error");
  }
}

function importCommand(rt: LearningOsRuntime, requested: string, keep: Keep | null, ctx: ExtensionContext): void {
  const folder = resolveFolder(requested, ctx);
  if (folder === null) return;

  const paths = pathsOf(rt);
  try {
    assertOutsideGit(folder);
    const prepared = prepareImport(paths, folder);

    if (prepared.decision.kind === "conflict") {
      if (keep === "local") {
        preserveBundle(paths, prepared.bundle);
        const result = exportBundle({ ...paths, folder });
        ctx.ui.notify(
          `Conflito: este lado foi reexportado em ${result.directory}. O outro lado ficou nos backups.`,
          "info",
        );
        return;
      }
      if (keep !== "remote") {
        showConflict(rt, prepared, ctx);
        return;
      }
    }

    if (prepared.decision.kind !== "import" && !(keep === "remote" && prepared.decision.kind === "conflict")) {
      ctx.ui.notify(decisionMessage(prepared.decision, prepared.bundle.manifest.deviceName), "info");
      return;
    }

    if (rt.session) {
      ctx.ui.notify(REFUSED_WHILE_STUDYING, "error");
      return;
    }

    closeStores(rt);
    let failure: string | null = null;
    try {
      applyImport(paths, prepared.bundle);
    } catch (error) {
      failure = messageOf(error);
    }

    try {
      const stores = openStores(rt.paths);
      rt.store = stores.store;
      rt.evidence = stores.evidence;
    } catch (error) {
      ctx.ui.notify(notice("Não consegui reabrir os bancos.", technical(messageOf(error))), "error");
      return;
    }
    rt.refreshUi(ctx);

    if (failure) {
      ctx.ui.notify(notice("Não consegui concluir a importação.", technical(failure)), "error");
      return;
    }
    ctx.ui.notify(
      `Pacote de ${prepared.bundle.manifest.deviceName} importado (learner ${prepared.bundle.manifest.clock.learner}, evidence ${prepared.bundle.manifest.clock.evidence}).`,
      "info",
    );
  } catch (error) {
    ctx.ui.notify(notice("Não consegui importar o pacote.", technical(messageOf(error))), "error");
  }
}

function statusCommand(rt: LearningOsRuntime, requested: string, ctx: ExtensionContext): void {
  const paths = pathsOf(rt);
  const state = readSyncState(paths.dataDir);
  const local = readLocalClock(paths);
  const lines = [
    `Computador: ${state.deviceName} (${state.deviceId})`,
    `Perfil: ${paths.profile}`,
    `Último sync: ${state.base === null ? "nunca" : `${clockText(state.base)}`}`,
    `Este lado: ${clockText(local)}`,
  ];

  const folder = requested.trim() === "" ? configuredFolder() : requested;
  if (folder === "") {
    lines.push(
      notice(
        "Pasta de sync não configurada.",
        action("Ver o estado do sync", "/sync status <pasta>"),
        technical("configuração: defina LEARNING_OS_SYNC_DIR"),
      ),
    );
    ctx.ui.notify(lines.join("\n"), "info");
    return;
  }

  try {
    assertOutsideGit(folder);
    const bundle = newestBundle(folder);
    if (bundle === null) {
      lines.push(`Pasta de sync: ${folder} (nenhum pacote)`);
      ctx.ui.notify(lines.join("\n"), "info");
      return;
    }

    const decision = prepareImport(paths, folder).decision;
    lines.push(
      `Pacote: ${bundle.manifest.deviceName}, ${bundle.manifest.exportedAt}, ${clockText(bundle.manifest.clock)}`,
    );
    lines.push(`Estado: ${statusText(decision)}`);
    ctx.ui.notify(lines.join("\n"), "info");
  } catch (error) {
    ctx.ui.notify(notice("Não consegui ler o estado do sync.", technical(messageOf(error))), "error");
  }
}

function showConflict(rt: LearningOsRuntime, prepared: ReturnType<typeof prepareImport>, ctx: ExtensionContext): void {
  const local = summarizeLearnerDatabase(rt.paths.learnerDb);
  const remote = summarizeLearnerDatabase(`${prepared.bundle.directory}/learner.db`);
  ctx.ui.notify(
    [
      "Conflito: este computador e o outro mudaram desde o último sync.",
      `Este: ${local.attempts} tentativas, última atividade ${local.lastActivity ?? "nunca"}, ${clockText(prepared.localClock)}.`,
      `Outro: ${remote.attempts} tentativas, última atividade ${remote.lastActivity ?? "nunca"}, pacote de ${prepared.bundle.manifest.exportedAt}, ${clockText(prepared.bundle.manifest.clock)}.`,
      notice(
        "Escolha qual lado manter.",
        action("Trazer o pacote do outro", "/sync import --keep remote"),
        action("Manter este computador", "/sync import --keep local"),
      ),
    ].join("\n"),
    "info",
  );
}

function decisionMessage(decision: SyncDecision, deviceName: string): string {
  switch (decision.kind) {
    case "import":
      return notice(`Há progresso mais novo de ${deviceName}.`, action("Trazer o progresso", "/sync import"));
    case "nothing_new":
      return "Nada novo: o pacote e este computador estão no mesmo ponto.";
    case "local_newer":
      return "Este computador está mais novo que o pacote; nada foi importado.";
    case "conflict":
      return "Conflito: os dois lados mudaram. Use --keep remote ou --keep local.";
    case "foreign_profile":
      return "O pacote é de outro perfil; importação recusada.";
  }
}

function statusText(decision: SyncDecision): string {
  switch (decision.kind) {
    case "import":
      return "só o outro lado mudou (importe para trazer)";
    case "nothing_new":
      return "nada mudou desde o último sync";
    case "local_newer":
      return "só este lado mudou";
    case "conflict":
      return "os dois lados mudaram (conflito)";
    case "foreign_profile":
      return "o pacote é de outro perfil";
  }
}

function resolveFolder(requested: string, ctx: ExtensionContext): string | null {
  const folder = requested.trim() === "" ? configuredFolder() : requested.trim();
  if (folder === "") {
    ctx.ui.notify(
      notice(
        "Informe a pasta do pacote.",
        action("Exportar para uma pasta", "/sync export <pasta>"),
        action("Importar de uma pasta", "/sync import <pasta>"),
        technical("configuração: defina LEARNING_OS_SYNC_DIR"),
      ),
      "error",
    );
    return null;
  }
  return folder;
}

function configuredFolder(): string {
  return process.env["LEARNING_OS_SYNC_DIR"]?.trim() ?? "";
}

function pathsOf(rt: LearningOsRuntime): SyncPaths {
  return {
    dataDir: rt.paths.dataDir,
    profile: rt.paths.profile,
    learnerDb: rt.paths.learnerDb,
    evidenceDb: rt.paths.evidenceDb,
    backupsDir: rt.paths.backupsDir,
  };
}

function clockText(clock: SyncClock): string {
  return `learner ${clock.learner}, evidence ${clock.evidence}`;
}

function stripQuotes(value: string): string {
  if (
    value.length >= 2 &&
    ((value.startsWith('"') && value.endsWith('"')) || (value.startsWith("'") && value.endsWith("'")))
  ) {
    return value.slice(1, -1);
  }
  return value;
}

function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}
