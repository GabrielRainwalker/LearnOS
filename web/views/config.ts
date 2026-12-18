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
import { readFileSync } from "node:fs";
import { hostname } from "node:os";
import { basename, dirname, join, resolve } from "node:path";
import type { DatabaseSync, SQLOutputValue } from "node:sqlite";
import { fileURLToPath } from "node:url";

import { DEFAULT_LIMITS } from "../../src/core/budget.ts";
import { normalizeReminderSettings, type ReminderSettings } from "../../src/core/reminders.ts";
import type { Routine, RoutineException, Slot, Weekday } from "../../src/core/routine.ts";
import { dayKey, monthKey } from "../../src/core/usage.ts";
import { type BackupRecord, listBackups } from "../../src/state/backup.ts";
import { resolveDataDir } from "../../src/state/data-dir.ts";
import { listProfiles, type ProfilePaths } from "../../src/state/profiles.ts";
import {
  decideImport,
  newestBundle,
  readLocalClock,
  type SyncDecision,
  summarizeLearnerDatabase,
} from "../../src/state/sync.ts";

import { readHeadCommit } from "../code-version.ts";
import { readSyncSettings, readSyncStateIfPresent } from "../config.ts";
import type { ViewAction } from "./index.ts";
import type { ViewBuilder } from "./registry.ts";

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

/** S-228 — one link of the "Sobre" section, pointing into `docs/`. */
export interface ConfigSobreLink {
  label: string;
  href: string;
}

/** S-228 — version, commit, data folder, Pi and Node, plus the docs links. */
export interface ConfigSobreView {
  version: string;
  commit: string | null;
  dataFolder: string;
  /** Alias matching the other config views' data-folder field. */
  folder: string;
  piVersion: string;
  nodeVersion: string;
  links: ConfigSobreLink[];
  /** Alias for the same docs links. */
  docs: ConfigSobreLink[];
}

/** S-228 — the "Lembretes" section reads the same shape Revisões already uses. */
export interface ConfigRemindersView {
  path: string;
  assetUrl?: string;
  settings: ReminderSettings;
  status: string;
  actions: ViewAction[];
}

export interface ConfigRoutineView {
  area: "config.rotina";
  timeZone: string;
  days: ConfigRoutineDayLine[];
  weeklyMinutes: number;
  exceptions: ConfigRoutineExceptionLine[];
  actions: ViewAction[];
  /** S-228 — the Sobre payload rides on the routine view so no new route is needed. */
  sobre?: ConfigSobreView;
  /** S-228 — the reminder status for the Lembretes section. */
  reminders?: ConfigRemindersView;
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

/** S-201 — the two limits the Orçamento fields set; the harness has no day limit. */
export interface ConfigBudgetLimits {
  sessionUsd: number;
  monthUsd: number;
}

/** S-201 — what `/budget` prints as the current spend. */
export interface ConfigBudgetUsage {
  sessionUsd: number;
  dayUsd: number;
  monthUsd: number;
}

export interface ConfigBudgetView {
  area: "config.orcamento";
  limits: ConfigBudgetLimits;
  defaults: ConfigBudgetLimits;
  usage: ConfigBudgetUsage;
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

/** S-201 — one side of a conflict as the dialog shows it. */
export interface ConfigSyncSide {
  deviceName: string;
  /** ISO timestamp of the side's last activity or of the bundle. */
  at: string | null;
  /** Attempts in that side's learner database. */
  sessions: number;
}

export interface ConfigSyncConflict {
  local: ConfigSyncSide;
  remote: ConfigSyncSide;
}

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
  /** S-201 — both sides when `status` is `conflict`; null otherwise. */
  conflict: ConfigSyncConflict | null;
  error: string | null;
  actions: ViewAction[];
}

export type ConfigSubView =
  | ConfigRoutineView
  | ConfigBackupsView
  | ConfigProfilesView
  | ConfigBudgetView
  | ConfigSyncView;

function nonEmptyString(value: unknown): string | null {
  if (typeof value !== "string") return null;
  const trimmed = value.trim();
  return trimmed.length === 0 ? null : trimmed;
}

function repoRoot(): string {
  return fileURLToPath(new URL("../../", import.meta.url));
}

function readPackageVersion(path: string): string | null {
  try {
    const parsed = JSON.parse(readFileSync(path, "utf8")) as unknown;
    if (parsed === null || typeof parsed !== "object") return null;
    return nonEmptyString((parsed as Record<string, unknown>)["version"]);
  } catch {
    return null;
  }
}

const PI_PACKAGE_PATH = join("@earendil-works", "pi-coding-agent", "package.json");

/** S-228 — the installed Pi package version, without spawning a process. */
function piVersionOf(env: NodeJS.ProcessEnv, root: string): string {
  const explicit = nonEmptyString(env["LEARNING_OS_PI_VERSION"]) ?? nonEmptyString(env["PI_VERSION"]);
  if (explicit !== null) return explicit;

  const candidates: string[] = [];
  const bin = nonEmptyString(env["LEARNING_OS_PI_BIN"]);
  if (bin !== null) {
    let current = dirname(resolve(bin));
    for (let depth = 0; depth < 8; depth += 1) {
      candidates.push(join(current, "package.json"));
      const parent = dirname(current);
      if (parent === current) break;
      current = parent;
    }
  }

  const localRoots = new Set<string>([root, process.cwd()]);
  for (const base of localRoots) {
    let current = resolve(base);
    for (let depth = 0; depth < 6; depth += 1) {
      candidates.push(join(current, "node_modules", PI_PACKAGE_PATH));
      const parent = dirname(current);
      if (parent === current) break;
      current = parent;
    }
  }

  const globalRoots: string[] = [];
  const appData = nonEmptyString(env["APPDATA"]);
  if (appData !== null) globalRoots.push(join(appData, "npm", "node_modules"));
  const prefix = nonEmptyString(env["npm_config_prefix"]) ?? nonEmptyString(env["NPM_CONFIG_PREFIX"]);
  if (prefix !== null) globalRoots.push(join(prefix, "lib", "node_modules"));
  const execDir = dirname(process.execPath);
  const execPrefix = basename(execDir) === "bin" ? dirname(execDir) : execDir;
  globalRoots.push(join(execPrefix, "lib", "node_modules"));
  for (const globalRoot of globalRoots) candidates.push(join(globalRoot, PI_PACKAGE_PATH));

  for (const candidate of candidates) {
    const version = readPackageVersion(candidate);
    if (version !== null) return version;
  }
  return "não detectada";
}

/**
 * S-228 — the "Sobre" data: package version, git commit (read without spawning
 * git), data folder, installed Pi version, Node version and the docs links.
 */
export function configSobreView(
  paths: Pick<ProfilePaths, "dir"> | null,
  env: NodeJS.ProcessEnv = process.env,
  root: string = repoRoot(),
): ConfigSobreView {
  const dataFolder = paths === null ? resolveDataDir(env) : dataDirectory(paths);
  const packageVersion = readPackageVersion(join(root, "package.json")) ?? "desconhecida";
  const commit = readHeadCommit(root);
  const links: ConfigSobreLink[] = [
    {
      label: "Plano V3.6",
      href: "https://github.com/GabrielRainwalker/LearnOS/blob/develop/docs/plans/learning-os-v3.6.md",
    },
    {
      label: "Guia de voz",
      href: "https://github.com/GabrielRainwalker/LearnOS/blob/develop/docs/design/v3.7/voz.md",
    },
  ];
  return {
    version: packageVersion,
    commit,
    dataFolder,
    folder: dataFolder,
    piVersion: piVersionOf(env, root),
    nodeVersion: process.version,
    links,
    docs: links,
  };
}

/** S-228 — the Lembretes status read from `<dataDir>/reminders.json` and the .ics file. */
export function configRemindersView(
  paths: Pick<ProfilePaths, "dir"> | null,
  env: NodeJS.ProcessEnv = process.env,
): ConfigRemindersView {
  const dataDir = paths === null ? resolveDataDir(env) : dataDirectory(paths);
  let settings: ReminderSettings = normalizeReminderSettings(null);
  try {
    settings = normalizeReminderSettings(JSON.parse(readFileSync(join(dataDir, "reminders.json"), "utf8")));
  } catch {
    settings = normalizeReminderSettings(null);
  }
  const path = join(dataDir, "learning-os.ics");
  return {
    path,
    settings,
    status: `reescrita automática: ${settings.icsAuto ? "ligada" : "desligada"}`,
    actions: [],
  };
}

/** The minutes grid, Monday first, with the exceptions from today on. */
export function configRoutineView(
  learner: DatabaseSync | null,
  now: Date = new Date(),
  timeZone: string = "UTC",
  paths: Pick<ProfilePaths, "dir"> | null = null,
  env: NodeJS.ProcessEnv = process.env,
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
    sobre: configSobreView(paths, env),
    reminders: configRemindersView(paths, env),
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
    actions: [
      { label: "Fazer backup agora", command: "/backup" },
      { label: "Listar backups", command: "/backup list" },
    ],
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

/** S-201 — the saved limits, the current spend and the fields the page sets. */
export function configBudgetView(
  learner: DatabaseSync | null,
  now: Date = new Date(),
  timeZone: string = "UTC",
): ConfigBudgetView {
  return {
    area: "config.orcamento",
    limits: {
      sessionUsd: budgetSetting(learner, BUDGET_SESSION_KEY, DEFAULT_LIMITS.sessionUsd),
      monthUsd: budgetSetting(learner, BUDGET_MONTH_KEY, DEFAULT_LIMITS.monthUsd),
    },
    defaults: { sessionUsd: DEFAULT_LIMITS.sessionUsd, monthUsd: DEFAULT_LIMITS.monthUsd },
    usage: budgetUsage(learner, now, timeZone),
    actions: [{ label: "Atualizar o orçamento", command: "/budget" }],
  };
}

/** What `/budget` reports as spent: this session, today and this month. */
function budgetUsage(learner: DatabaseSync | null, now: Date, timeZone: string): ConfigBudgetUsage {
  const spent: ConfigBudgetUsage = { sessionUsd: 0, dayUsd: 0, monthUsd: 0 };
  if (learner === null) return spent;

  let rows: Row[];
  try {
    rows = learner.prepare("SELECT at, session_id, cost_usd FROM model_usage ORDER BY id").all() as Row[];
  } catch {
    return spent;
  }
  const latest = learner
    .prepare("SELECT session_id FROM exercises ORDER BY updated_at DESC, session_id LIMIT 1")
    .get() as Row | undefined;
  const sessionId = latest === undefined || latest["session_id"] === null ? null : String(latest["session_id"]);
  const today = dayKey(now.toISOString(), timeZone);
  const month = monthKey(now.toISOString(), timeZone);

  for (const row of rows) {
    if (row["cost_usd"] === null || row["cost_usd"] === undefined) continue;
    const cost = Number(row["cost_usd"]);
    if (!Number.isFinite(cost)) continue;
    const at = String(row["at"]);
    if (sessionId !== null && String(row["session_id"] ?? "") === sessionId) spent.sessionUsd += cost;
    if (dayKey(at, timeZone) === today) spent.dayUsd += cost;
    if (monthKey(at, timeZone) === month) spent.monthUsd += cost;
  }
  spent.sessionUsd = roundUsd(spent.sessionUsd);
  spent.dayUsd = roundUsd(spent.dayUsd);
  spent.monthUsd = roundUsd(spent.monthUsd);
  return spent;
}

function roundUsd(value: number): number {
  return Math.round(value * 1e12) / 1e12;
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
  const deviceName = state?.deviceName ?? hostname();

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

  const conflict =
    status === "conflict" && bundle !== null
      ? conflictSides(paths, bundle.directory, bundle.manifest.deviceName, bundle.manifest.exportedAt, deviceName)
      : null;

  return {
    area: "config.sync",
    deviceName,
    folder,
    autoExport: settings.autoExport,
    lastSync: bundle?.manifest.exportedAt ?? null,
    status,
    statusText: syncStatusText(status),
    conflict,
    error,
    actions: [
      { label: "Exportar agora", command: `/sync export${folderCommand(folder)}` },
      { label: "Trazer do outro computador", command: `/sync import${folderCommand(folder)}` },
    ],
  };
}

/** S-201 — both sides of a conflict: computer, date and sessions (attempts). */
function conflictSides(
  paths: Pick<ProfilePaths, "learnerDb">,
  bundleDirectory: string,
  remoteDevice: string,
  remoteExportedAt: string,
  localDevice: string,
): ConfigSyncConflict {
  const local = summarizeLearnerDatabase(paths.learnerDb);
  const remote = summarizeLearnerDatabase(join(bundleDirectory, "learner.db"));
  return {
    local: { deviceName: localDevice, at: local.lastActivity, sessions: local.attempts },
    remote: { deviceName: remoteDevice, at: remoteExportedAt, sessions: remote.attempts },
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

export const views: Record<string, ViewBuilder> = {
  "config.rotina": ({ databases, now, timeZone, paths }) => configRoutineView(databases.learner, now, timeZone, paths),
  "config.backups": ({ paths }) => configBackupsView(paths),
  "config.perfis": ({ paths }) => configProfilesView(paths),
  "config.orcamento": ({ databases }) => configBudgetView(databases.learner),
  "config.sync": ({ databases, paths }) => configSyncView(databases.learner, paths),
};
