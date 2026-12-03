/**
 * S-148 — read-only data for the V3.2 Configurações screen.
 *
 * The page never writes through these builders: every button sends an existing
 * command (`/routine`, `/backup`, `/budget`, `/profile`) through `/api/input`.
 * The builders only mirror the read shapes of the stores and of the backup
 * files; they never open a database of their own (the caller owns the handle).
 *
 * `config.rotina` and `config.backups` are the two screens the spec names.
 * `config.perfis` and `config.orcamento` carry the small read-only state the
 * same page needs (the profile list and the saved limits) so the browser does
 * not have to guess them. All four are read-only.
 */
import { hostname } from "node:os";
import { dirname } from "node:path";
import type { DatabaseSync, SQLOutputValue } from "node:sqlite";

import { type BudgetLimits, DEFAULT_LIMITS } from "../../src/core/budget.ts";
import type { Routine, RoutineException, Slot, Weekday } from "../../src/core/routine.ts";
import { dayKey } from "../../src/core/usage.ts";
import { type BackupRecord, listBackups } from "../../src/state/backup.ts";
import { listProfiles, type ProfilePaths } from "../../src/state/profiles.ts";
import { decideImport, newestBundle, readLocalClock, type SyncDecision } from "../../src/state/sync.ts";

import { readSyncSettings, readSyncStateIfPresent } from "../config.ts";
import type { ViewAction } from "./index.ts";

type Row = Record<string, SQLOutputValue>;

/** Brazilian week order: Monday first, Sunday last (as `/routine` prints it). */
const WEEK_ORDER: readonly Weekday[] = [1, 2, 3, 4, 5, 6, 0];

const DAY_SHORT: Readonly<Record<Weekday, string>> = {
  0: "dom",
  1: "seg",
  2: "ter",
  3: "qua",
  4: "qui",
  5: "sex",
  6: "sáb",
};

const DAY_LABEL: Readonly<Record<Weekday, string>> = {
  0: "domingo",
  1: "segunda",
  2: "terça",
  3: "quarta",
  4: "quinta",
  5: "sexta",
  6: "sábado",
};

const BUDGET_SESSION_KEY = "budget.sessionUsd";
const BUDGET_MONTH_KEY = "budget.monthUsd";

/** One weekday of the minutes grid. */
export interface ConfigRoutineDayLine {
  weekday: Weekday;
  key: string;
  label: string;
  /** Sum of the day's slots, in minutes. */
  minutes: number;
  slots: Slot[];
  /** Earliest start and latest end, for the one-slot edit the grid sends. */
  start: string | null;
  end: string | null;
  text: string;
}

export interface ConfigRoutineExceptionLine {
  date: string;
  minutes: number;
  slots: Slot[];
  text: string;
}

export interface ConfigRoutineView {
  area: "config.rotina";
  timeZone: string;
  days: ConfigRoutineDayLine[];
  weeklyMinutes: number;
  exceptions: ConfigRoutineExceptionLine[];
  actions: ViewAction[];
}

export interface ConfigBackupsView {
  area: "config.backups";
  last: BackupRecord | null;
  /** The learner data folder; shown, never moved by the page. */
  folder: string;
  records: BackupRecord[];
  actions: ViewAction[];
}

export interface ConfigProfileLine {
  name: string;
  active: boolean;
}

export interface ConfigProfilesView {
  area: "config.perfis";
  active: string;
  profiles: ConfigProfileLine[];
  actions: ViewAction[];
}

export interface ConfigBudgetView {
  area: "config.orcamento";
  limits: BudgetLimits;
  defaults: BudgetLimits;
  actions: ViewAction[];
}

/** S-165 — the `/sync status` state, as the "Dois computadores" section shows it. */
export type ConfigSyncStatus =
  | "no_folder"
  | "no_bundle"
  | "import"
  | "nothing_new"
  | "local_newer"
  | "conflict"
  | "foreign_profile"
  | "error";

export interface ConfigSyncView {
  area: "config.sync";
  /** `sync.json`'s device name; the hostname before the first export or import. */
  deviceName: string;
  folder: string;
  autoExport: boolean;
  /** Newest bundle's `exportedAt`, or null when the folder has no bundle yet. */
  lastSync: string | null;
  status: ConfigSyncStatus;
  statusText: string;
  error: string | null;
  actions: ViewAction[];
}

export type ConfigSubView =
  | ConfigRoutineView
  | ConfigBackupsView
  | ConfigProfilesView
  | ConfigBudgetView
  | ConfigSyncView;

/** The minutes grid, Monday first, with the exceptions from today on. */
export function configRoutineView(
  learner: DatabaseSync | null,
  now: Date = new Date(),
  timeZone: string = "UTC",
): ConfigRoutineView {
  const stored = readRoutine(learner);
  const routineTimeZone = stored?.timeZone ?? timeZone;
  const week = stored?.week ?? {};
  const days = WEEK_ORDER.map((weekday): ConfigRoutineDayLine => {
    const slots = week[weekday] ?? [];
    return {
      weekday,
      key: DAY_SHORT[weekday],
      label: DAY_LABEL[weekday],
      minutes: minutesOf(slots),
      slots: slots.map((slot) => ({ ...slot })),
      start: firstStart(slots),
      end: lastEnd(slots),
      text: formatSlots(slots),
    };
  });

  const today = dayKey(now.toISOString(), routineTimeZone);
  const exceptions = readExceptions(learner)
    .filter((entry) => entry.date >= today)
    .map(
      (entry): ConfigRoutineExceptionLine => ({
        date: entry.date,
        minutes: minutesOf(entry.slots),
        slots: entry.slots.map((slot) => ({ ...slot })),
        text: formatSlots(entry.slots),
      }),
    );

  return {
    area: "config.rotina",
    timeZone: routineTimeZone,
    days,
    weeklyMinutes: days.reduce((total, day) => total + day.minutes, 0),
    exceptions,
    actions: [{ label: "rotina no terminal", command: "/routine" }],
  };
}

/** The data folder and the newest backups, newest first. Read-only. */
export function configBackupsView(paths: Pick<ProfilePaths, "dir" | "backupsDir">): ConfigBackupsView {
  const records = listBackups(paths.backupsDir);
  return {
    area: "config.backups",
    last: records[0] ?? null,
    folder: dataDirectory(paths),
    records,
    actions: [{ label: "Fazer backup agora", command: "/backup" }],
  };
}

/** Every profile directory on disk plus the active one, sorted. */
export function configProfilesView(paths: Pick<ProfilePaths, "dir" | "profile">): ConfigProfilesView {
  const dataDir = dataDirectory(paths);
  const names = [...new Set([...listProfiles(dataDir), paths.profile])].sort();
  return {
    area: "config.perfis",
    active: paths.profile,
    profiles: names.map((name) => ({ name, active: name === paths.profile })),
    actions: [{ label: "perfis no terminal", command: "/profile" }],
  };
}

/** The saved limits and the shipped defaults the "Restaurar padrão" restores. */
export function configBudgetView(learner: DatabaseSync | null): ConfigBudgetView {
  return {
    area: "config.orcamento",
    limits: {
      sessionUsd: budgetSetting(learner, BUDGET_SESSION_KEY, DEFAULT_LIMITS.sessionUsd),
      monthUsd: budgetSetting(learner, BUDGET_MONTH_KEY, DEFAULT_LIMITS.monthUsd),
    },
    defaults: { ...DEFAULT_LIMITS },
    actions: [
      { label: "orçamento no terminal", command: "/budget" },
      { label: "Restaurar padrão", command: "/budget reset" },
    ],
  };
}

/**
 * S-165 — "Dois computadores": this device, the saved folder, the last bundle
 * and the same classification `/sync status` prints. Read-only: the page saves
 * the settings through the S-62 table and every action is an existing command.
 */
export function configSyncView(
  learner: DatabaseSync | null,
  paths: Pick<ProfilePaths, "dir" | "profile" | "learnerDb" | "evidenceDb">,
  env: NodeJS.ProcessEnv = process.env,
): ConfigSyncView {
  const settings = readSyncSettings(learner);
  const folder = settings.folder === "" ? (env["LEARNING_OS_SYNC_DIR"]?.trim() ?? "") : settings.folder;
  const dataDir = dataDirectory(paths);
  let state: ReturnType<typeof readSyncStateIfPresent> = null;
  try {
    state = readSyncStateIfPresent(dataDir);
  } catch {
    state = null;
  }

  let bundle: ReturnType<typeof newestBundle> = null;
  let status: ConfigSyncStatus = folder === "" ? "no_folder" : "no_bundle";
  let error: string | null = null;
  if (folder !== "") {
    try {
      bundle = newestBundle(folder);
      if (bundle !== null) {
        const decision: SyncDecision = decideImport(
          { clock: readLocalClock(paths), base: state?.base ?? null, profile: paths.profile },
          bundle.manifest,
        );
        status = decision.kind;
      }
    } catch (caught) {
      status = "error";
      error = caught instanceof Error ? caught.message : String(caught);
    }
  }

  return {
    area: "config.sync",
    deviceName: state?.deviceName ?? hostname(),
    folder,
    autoExport: settings.autoExport,
    lastSync: bundle?.manifest.exportedAt ?? null,
    status,
    statusText: syncStatusText(status),
    error,
    actions: [
      { label: "Exportar agora", command: `/sync export${folderCommand(folder)}` },
      { label: "Importar agora", command: `/sync import${folderCommand(folder)}` },
    ],
  };
}

function syncStatusText(status: ConfigSyncStatus): string {
  switch (status) {
    case "no_folder":
      return "pasta de sync não configurada";
    case "no_bundle":
      return "nenhum pacote na pasta";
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
    case "error":
      return "não foi possível ler a pasta de sync";
  }
}

/** The folder argument stays one token even when the path has spaces. */
function folderCommand(folder: string): string {
  if (folder === "") return "";
  return /\s/.test(folder) ? ` "${folder.replaceAll('"', '\\"')}"` : ` ${folder}`;
}

/** `<dataDir>/profiles/<name>` → `<dataDir>`. */
function dataDirectory(paths: Pick<ProfilePaths, "dir">): string {
  return dirname(dirname(paths.dir));
}

function readRoutine(learner: DatabaseSync | null): Routine | null {
  if (learner === null) return null;
  try {
    const row = learner.prepare("SELECT json FROM routine WHERE id = 1").get() as Row | undefined;
    if (row === undefined) return null;
    const parsed = JSON.parse(String(row["json"])) as Routine;
    return parsed !== null && typeof parsed === "object" ? parsed : null;
  } catch {
    return null;
  }
}

function readExceptions(learner: DatabaseSync | null): RoutineException[] {
  if (learner === null) return [];
  try {
    const rows = learner.prepare("SELECT date, json FROM routine_exceptions ORDER BY date").all() as Row[];
    return rows.flatMap((row): RoutineException[] => {
      try {
        const stored = JSON.parse(String(row["json"])) as RoutineException;
        if (stored === null || typeof stored !== "object" || !Array.isArray(stored.slots)) return [];
        return [{ date: String(row["date"]), slots: stored.slots }];
      } catch {
        return [];
      }
    });
  } catch {
    return [];
  }
}

function budgetSetting(learner: DatabaseSync | null, key: string, fallback: number): number {
  if (learner === null) return fallback;
  try {
    const row = learner.prepare("SELECT value FROM settings WHERE key = ?").get(key) as Row | undefined;
    if (row === undefined) return fallback;
    const value = Number(row["value"]);
    return Number.isFinite(value) && value >= 0 ? value : fallback;
  } catch {
    return fallback;
  }
}

function minutesOf(slots: readonly Slot[]): number {
  return slots.reduce((total, slot) => total + slotMinutes(slot), 0);
}

function slotMinutes(slot: Slot): number {
  const start = clockMinutes(slot.start);
  const end = clockMinutes(slot.end);
  if (start === null || end === null) return 0;
  return Math.max(0, end - start);
}

function clockMinutes(value: string): number | null {
  const match = /^(\d{2}):(\d{2})$/.exec(value);
  if (match === null) return null;
  const hours = Number(match[1]);
  const minutes = Number(match[2]);
  if (!Number.isInteger(hours) || !Number.isInteger(minutes) || hours > 23 || minutes > 59) return null;
  return hours * 60 + minutes;
}

function firstStart(slots: readonly Slot[]): string | null {
  const starts = slots
    .map((slot) => slot.start)
    .filter((start) => clockMinutes(start) !== null)
    .sort();
  return starts[0] ?? null;
}

function lastEnd(slots: readonly Slot[]): string | null {
  const ends = slots
    .map((slot) => slot.end)
    .filter((end) => clockMinutes(end) !== null)
    .sort();
  return ends.at(-1) ?? null;
}

function formatSlots(slots: readonly Slot[]): string {
  if (slots.length === 0) return "—";
  return slots
    .map((slot) => {
      const pause = slot.breakMinutes === undefined ? "" : ` (pausa ${slot.breakMinutes})`;
      return `${slot.start}–${slot.end}${pause}`;
    })
    .join(", ");
}
