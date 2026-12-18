/**
 * S-131 — configuration helpers shared by the web server and its tests.
 *
 * The web server never keeps a key in memory longer than one request and never
 * returns one. `mergeAuth` edits Pi's own `auth.json`, which is the only place a
 * key is written (ADR-015); `keyHint` is the only derived form the UI may show.
 *
 * Catalog source: Pi 1.5.2's RPC `get_available_models` and `pi --list-models`
 * list the models whose providers already have credentials, not the whole
 * bundled catalog. This module therefore merges those authenticated models with
 * every provider and model declared in the user's `models.json` and accepts a
 * typed provider/model pair when the learner knows one that is not listed.
 */
import { randomBytes } from "node:crypto";
import { existsSync, mkdirSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { basename, dirname, join } from "node:path";
import type { DatabaseSync } from "node:sqlite";

import { DEFAULT_REMINDER_SETTINGS, normalizeReminderSettings, type ReminderSettings } from "../src/core/reminders.ts";
import { readSyncState, type SyncState, syncStatePath } from "../src/state/sync.ts";

export interface CatalogProvider {
  id: string;
  label: string;
  keyConfigured: boolean;
  /** "…1234" for a stored API key; null for OAuth or no credential. */
  keyHint: string | null;
  /** The environment variable Pi accepts for this provider, when known. */
  env: string | null;
  /** S-179 — every catalog label that resolves to this `auth.json` id. */
  labels?: string[];
  /** S-228 — the provider was declared in the learner's `models.json`. */
  fromModelsJson?: boolean;
}

/** S-228 — USD per million tokens, as Pi's catalog and `models.json` carry it. */
export interface ModelCost {
  input?: number;
  output?: number;
  cacheRead?: number;
  cacheWrite?: number;
  [key: string]: number | undefined;
}

export interface CatalogModel {
  provider: string;
  id: string;
  label: string;
  reasoning: boolean;
  input: string[];
  /** S-228 — carried through so the page can show the real price. */
  cost?: ModelCost | null;
  priced?: boolean;
}

export interface ModelRef {
  provider: string;
  id: string;
}

export interface CatalogView {
  providers: CatalogProvider[];
  models: CatalogModel[];
  current: ModelRef | null;
  default: ModelRef | null;
  /** S-215 — the result of parsing Pi's `models.json` before showing the catalog. */
  modelsJson?: ModelsJsonCheck | undefined;
}

/**
 * S-215 — one reason the learner must look at `models.json`. The sentence is
 * already worded for the page; `line`, `column`, `provider` and `env` stay
 * structured so tests and future controls can use them. No key value is ever
 * part of an issue: only a provider id and a `$NAME` environment variable.
 */
export interface ModelsJsonIssue {
  kind: "invalid_json" | "missing_provider";
  /** The pt-BR card sentence. */
  text: string;
  /** 1-based line of the parse error; null for a provider issue. */
  line: number | null;
  /** 1-based column of the parse error; null for a provider issue. */
  column: number | null;
  /** The provider id for a missing-provider issue; null for invalid JSON. */
  provider: string | null;
  /** The environment variable Pi accepts for the provider, when it is known. */
  env: string | null;
}

/** S-215 — what the config view carries about `models.json`. */
export interface ModelsJsonCheck {
  /** The absolute path the card offers to copy. */
  path: string;
  issues: ModelsJsonIssue[];
  /** S-228 — every provider id the parsed file declares (empty for invalid JSON). */
  providers: string[];
}

/** Provider ids Pi ships with and the environment variable of each (docs/providers.md). */
const PROVIDER_ENV: Readonly<Record<string, string>> = {
  anthropic: "ANTHROPIC_API_KEY",
  "ant-ling": "ANT_LING_API_KEY",
  openai: "OPENAI_API_KEY",
  deepseek: "DEEPSEEK_API_KEY",
  nvidia: "NVIDIA_API_KEY",
  google: "GEMINI_API_KEY",
  "github-copilot": "COPILOT_GITHUB_TOKEN",
  mistral: "MISTRAL_API_KEY",
  groq: "GROQ_API_KEY",
  cerebras: "CEREBRAS_API_KEY",
  xai: "XAI_API_KEY",
  openrouter: "OPENROUTER_API_KEY",
  "vercel-ai-gateway": "AI_GATEWAY_API_KEY",
  zai: "ZAI_API_KEY",
  "zai-coding-cn": "ZAI_CODING_CN_API_KEY",
  opencode: "OPENCODE_API_KEY",
  radius: "RADIUS_API_KEY",
  typesafe: "TYPESAFE_API_KEY",
  huggingface: "HF_TOKEN",
  fireworks: "FIREWORKS_API_KEY",
  together: "TOGETHER_API_KEY",
  baseten: "BASETEN_API_KEY",
  "kimi-coding": "KIMI_API_KEY",
  meta: "META_API_KEY",
  minimax: "MINIMAX_API_KEY",
  "minimax-cn": "MINIMAX_CN_API_KEY",
  moonshot: "MOONSHOT_API_KEY",
  "qwen-token-plan": "QWEN_TOKEN_PLAN_API_KEY",
  "qwen-token-plan-cn": "QWEN_TOKEN_PLAN_CN_API_KEY",
  xiaomi: "XIAOMI_API_KEY",
  "xiaomi-token-plan-cn": "XIAOMI_TOKEN_PLAN_CN_API_KEY",
  "xiaomi-token-plan-ams": "XIAOMI_TOKEN_PLAN_AMS_API_KEY",
  "xiaomi-token-plan-sgp": "XIAOMI_TOKEN_PLAN_SGP_API_KEY",
  azure: "AZURE_OPENAI_API_KEY",
  "cloudflare-ai-gateway": "CLOUDFLARE_API_KEY",
  "cloudflare-workers-ai": "CLOUDFLARE_API_KEY",
  moonshotai: "MOONSHOT_API_KEY",
  "moonshotai-cn": "MOONSHOT_API_KEY",
  "openai-codex": "OPENAI_API_KEY",
  "opencode-go": "OPENCODE_API_KEY",
  "qwen-token-plan-individual": "QWEN_TOKEN_PLAN_API_KEY",
  "qwen-token-plan-individual-cn": "QWEN_TOKEN_PLAN_CN_API_KEY",
};

const PROVIDER_LABEL: Readonly<Record<string, string>> = {
  anthropic: "Anthropic",
  "ant-ling": "Ant Ling",
  openai: "OpenAI",
  deepseek: "DeepSeek",
  nvidia: "NVIDIA NIM",
  google: "Google Gemini",
  "github-copilot": "GitHub Copilot",
  mistral: "Mistral",
  groq: "Groq",
  cerebras: "Cerebras",
  xai: "xAI",
  openrouter: "OpenRouter",
  "vercel-ai-gateway": "Vercel AI Gateway",
  zai: "ZAI Coding Plan",
  "zai-coding-cn": "ZAI Coding Plan (China)",
  opencode: "OpenCode",
  radius: "Radius",
  typesafe: "TypeSafe",
  huggingface: "Hugging Face",
  fireworks: "Fireworks",
  together: "Together AI",
  baseten: "Baseten",
  "kimi-coding": "Kimi For Coding",
  meta: "Meta",
  minimax: "MiniMax",
  "minimax-cn": "MiniMax (China)",
  moonshot: "Moonshot AI",
  "qwen-token-plan": "Qwen Token Plan",
  "qwen-token-plan-cn": "Qwen Token Plan (China)",
  xiaomi: "Xiaomi MiMo",
  "xiaomi-token-plan-cn": "Xiaomi MiMo Token Plan (China)",
  "xiaomi-token-plan-ams": "Xiaomi MiMo Token Plan (Amsterdam)",
  "xiaomi-token-plan-sgp": "Xiaomi MiMo Token Plan (Singapore)",
  azure: "Azure OpenAI",
  "amazon-bedrock": "Amazon Bedrock",
  "cloudflare-ai-gateway": "Cloudflare AI Gateway",
  "cloudflare-workers-ai": "Cloudflare Workers AI",
  "google-vertex": "Google Vertex AI",
  moonshotai: "Moonshot AI",
  "moonshotai-cn": "Moonshot AI (China)",
  "openai-codex": "OpenAI Codex",
  "opencode-go": "OpenCode Go",
  "qwen-token-plan-individual": "Qwen Token Plan Individual",
  "qwen-token-plan-individual-cn": "Qwen Token Plan Individual (China)",
};

/**
 * S-179 — catalog ids that Pi authenticates with the same `auth.json` entry.
 * `moonshotai` is the id Pi bundles; `moonshot` is the one the learner's
 * `models.json` declares. Both use `MOONSHOT_API_KEY`, and saving a key twice
 * for the same credential is what produced two identical rows.
 */
const AUTH_PROVIDER_ALIASES: Readonly<Record<string, string>> = {
  moonshotai: "moonshot",
};

/** The `auth.json` id for a catalog provider. */
export function authProviderId(provider: string): string {
  return AUTH_PROVIDER_ALIASES[provider] ?? provider;
}

/** The environment variable Pi accepts for a provider, when the id is known. */
export function providerEnv(provider: string): string | null {
  return PROVIDER_ENV[provider] ?? null;
}

/** A readable provider label; unknown ids fall back to the id itself. */
export function providerLabel(provider: string): string {
  return PROVIDER_LABEL[provider] ?? provider;
}

/**
 * Every provider id Pi ships with. The bundled model catalog has no
 * unauthenticated listing in Pi 1.5.2, but these ids are stable, so a fresh
 * install still shows a provider row where the first key can be saved.
 */
export function knownProviderIds(): string[] {
  return Object.keys(PROVIDER_LABEL)
    .filter((provider) => authProviderId(provider) === provider)
    .sort();
}

/** A provider row with no credential yet. */
export function knownProvider(provider: string): CatalogProvider {
  return {
    id: provider,
    label: providerLabel(provider),
    keyConfigured: false,
    keyHint: null,
    env: providerEnv(provider),
  };
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function nonEmpty(value: unknown): string | null {
  if (typeof value !== "string") return null;
  const trimmed = value.trim();
  return trimmed.length === 0 ? null : trimmed;
}

/**
 * Merges one provider's API key into Pi's `auth.json` shape, keeping every other
 * provider and every OAuth credential. `null` removes exactly that provider.
 */
export function mergeAuth(existing: unknown, provider: string, key: string | null): Record<string, unknown> {
  const merged: Record<string, unknown> = isRecord(existing) ? { ...existing } : {};
  if (key === null) {
    delete merged[provider];
    return merged;
  }
  const trimmed = key.trim();
  const previous = merged[provider];
  merged[provider] = {
    ...(isRecord(previous) ? previous : {}),
    type: "api_key",
    key: trimmed,
  };
  return merged;
}

/** Only the last four characters of a saved key; short keys reveal nothing. */
export function keyHint(key: string): string {
  const trimmed = key.trim();
  if (trimmed.length < 8) return "…";
  return `…${trimmed.slice(-4)}`;
}

/** S-228 — keeps only the numeric rates of a `cost` value; null stays null. */
function costFromRaw(value: unknown): ModelCost | null | undefined {
  if (value === undefined) return undefined;
  if (value === null) return null;
  if (!isRecord(value)) return undefined;
  const cost: ModelCost = {};
  for (const [key, rate] of Object.entries(value)) {
    if (typeof rate === "number" && Number.isFinite(rate)) cost[key] = rate;
  }
  return cost;
}

function modelFromRaw(raw: unknown, providerFallback?: string): CatalogModel | null {
  if (!isRecord(raw)) return null;
  const provider = nonEmpty(raw["provider"]) ?? providerFallback ?? null;
  const id = nonEmpty(raw["id"]) ?? nonEmpty(raw["model"]);
  if (provider === null || id === null) return null;
  const label = nonEmpty(raw["name"]) ?? nonEmpty(raw["label"]) ?? id;
  const input = Array.isArray(raw["input"])
    ? raw["input"].filter((entry): entry is string => typeof entry === "string")
    : [];
  const cost = costFromRaw(raw["cost"]);
  const model: CatalogModel = {
    provider,
    id,
    label,
    reasoning: raw["reasoning"] === true,
    input,
  };
  if (cost !== undefined) model.cost = cost;
  if (raw["priced"] === false) model.priced = false;
  return model;
}

/**
 * Merges the authenticated models Pi reports over RPC, an optional catalog array
 * and the user's `models.json`. One entry per provider and model id: the same id
 * offered by two providers appears twice, once under each provider.
 */
export function mergeCatalog(rpcModels: unknown[], catalog: unknown[], userModelsJson: unknown): CatalogView {
  const providers = new Map<string, CatalogProvider>();
  const models = new Map<string, CatalogModel>();

  const addProvider = (id: string, label?: string | null, fromModelsJson = false): void => {
    const authId = authProviderId(id);
    const resolvedLabel = nonEmpty(label) ?? providerLabel(id);
    const existing = providers.get(authId);
    if (existing !== undefined) {
      const labels = existing.labels ?? [existing.label];
      if (!labels.includes(resolvedLabel)) labels.push(resolvedLabel);
      existing.labels = labels;
      if (fromModelsJson) existing.fromModelsJson = true;
      return;
    }
    const provider: CatalogProvider = {
      id: authId,
      label: resolvedLabel,
      labels: [resolvedLabel],
      keyConfigured: false,
      keyHint: null,
      env: providerEnv(id) ?? providerEnv(authId),
    };
    if (fromModelsJson) provider.fromModelsJson = true;
    providers.set(authId, provider);
  };

  const addModel = (raw: unknown, providerFallback?: string, fromModelsJson = false): void => {
    const model = modelFromRaw(raw, providerFallback);
    if (model === null) return;
    addProvider(model.provider, null, fromModelsJson);
    const key = `${model.provider}/${model.id}`;
    if (!models.has(key)) models.set(key, model);
  };

  for (const raw of rpcModels) addModel(raw);
  for (const raw of catalog) addModel(raw);

  if (Array.isArray(userModelsJson)) {
    for (const raw of userModelsJson) addModel(raw, undefined, true);
  } else if (isRecord(userModelsJson)) {
    const declared = userModelsJson["providers"];
    if (isRecord(declared)) {
      for (const [providerId, config] of Object.entries(declared)) {
        if (!isRecord(config)) continue;
        addProvider(providerId, nonEmpty(config["name"]), true);
        const entries = config["models"];
        if (!Array.isArray(entries)) continue;
        for (const raw of entries) addModel(raw, providerId, true);
      }
    }
  }

  return {
    providers: [...providers.values()].sort((a, b) => a.id.localeCompare(b.id)),
    models: [...models.values()].sort((a, b) =>
      a.provider === b.provider ? a.id.localeCompare(b.id) : a.provider.localeCompare(b.provider),
    ),
    current: null,
    default: null,
  };
}

/** Pi's settings with the chosen default model, keeping every other setting. */
export function mergeDefaultModel(settings: unknown, provider: string, modelId: string): Record<string, unknown> {
  return {
    ...(isRecord(settings) ? settings : {}),
    defaultProvider: provider,
    defaultModel: modelId,
  };
}

/** The agent directory Pi uses, from `PI_CODING_AGENT_DIR` or `~/.pi/agent`. */
export function agentDirectory(env: NodeJS.ProcessEnv): string {
  const configured = nonEmpty(env["PI_CODING_AGENT_DIR"]);
  return configured ?? join(homedir(), ".pi", "agent");
}

export function authFilePath(env: NodeJS.ProcessEnv): string {
  return join(agentDirectory(env), "auth.json");
}

export function settingsFilePath(env: NodeJS.ProcessEnv): string {
  return join(agentDirectory(env), "settings.json");
}

export function modelsFilePath(env: NodeJS.ProcessEnv): string {
  return join(agentDirectory(env), "models.json");
}

/** The `$NAME` of an `apiKey` value, or null for a literal value we must not read. */
function envNameFromApiKey(value: unknown): string | null {
  if (typeof value !== "string") return null;
  const trimmed = value.trim();
  const match = /^\$([A-Za-z_][A-Za-z0-9_]*)$/u.exec(trimmed);
  return match?.[1] ?? null;
}

/** Every provider id `models.json` declares, with the env var it names for the key. */
function modelsJsonProviders(value: unknown): Array<{ id: string; env: string | null }> {
  const found = new Map<string, string | null>();
  const add = (id: unknown, config: unknown): void => {
    if (typeof id !== "string") return;
    const trimmed = id.trim();
    if (trimmed.length === 0) return;
    const env = isRecord(config) ? envNameFromApiKey(config["apiKey"]) : null;
    if (!found.has(trimmed)) found.set(trimmed, env);
  };

  if (isRecord(value)) {
    const declared = value["providers"];
    if (isRecord(declared)) {
      for (const [id, config] of Object.entries(declared)) add(id, config);
    } else if (Array.isArray(declared)) {
      for (const config of declared) {
        if (isRecord(config)) add(config["id"], config);
      }
    }
  } else if (Array.isArray(value)) {
    for (const config of value) {
      if (isRecord(config)) add(config["provider"], config);
    }
  }

  return [...found].map(([id, env]) => ({ id, env }));
}

/** The 1-based line and column of a character position in JSON text. */
function lineAndColumn(text: string, position: number): { line: number; column: number } {
  const clamped = Math.max(0, Math.min(position, text.length));
  const before = text.slice(0, clamped);
  const line = before.split("\n").length;
  const column = clamped - before.lastIndexOf("\n");
  return { line, column };
}

/** The JSON.parse position, stripped of V8's own `(line … column …)` suffix. */
function jsonErrorDetail(text: string, error: unknown): { line: number; column: number; message: string } {
  const raw = error instanceof Error ? error.message : String(error);
  const at = /at position (\d+)/u.exec(raw);
  const position = at?.[1] === undefined ? 0 : Number(at[1]);
  const { line, column } = lineAndColumn(text, position);
  const message = raw.replace(/\s+at position \d+(?:\s+\(line \d+ column \d+\))?\s*$/u, "").trim() || raw;
  return { line, column, message };
}

/**
 * S-215 — parses Pi's `models.json` and explains exactly what Pi is ignoring.
 *
 * `text` is null when the file does not exist: that is not a problem, Pi then
 * uses the bundled catalog. `catalogProviders` is the provider set from
 * `get_available_models`; null skips the provider check (the server-start pass,
 * before Pi has answered). Key values are never read: a literal `apiKey` stays
 * inside this function and only a `$NAME` becomes an `env`.
 */
export function checkModelsJson(
  text: string | null,
  path: string,
  catalogProviders: readonly string[] | null = null,
): ModelsJsonCheck {
  const issues: ModelsJsonIssue[] = [];
  if (text === null) return { path, issues, providers: [] };

  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch (error) {
    const detail = jsonErrorDetail(text, error);
    issues.push({
      kind: "invalid_json",
      text:
        `o arquivo models.json tem um erro na linha ${detail.line}, coluna ${detail.column}: ${detail.message}; ` +
        "enquanto isso, o Pi ignora o arquivo inteiro (modelos e preços)",
      line: detail.line,
      column: detail.column,
      provider: null,
      env: null,
    });
    return { path, issues, providers: [] };
  }

  const providers = modelsJsonProviders(parsed);
  if (catalogProviders === null) {
    return { path, issues, providers: providers.map((provider) => provider.id) };
  }

  const known = new Set<string>();
  for (const provider of catalogProviders) {
    known.add(provider);
    known.add(authProviderId(provider));
  }
  for (const [alias, canonical] of Object.entries(AUTH_PROVIDER_ALIASES)) {
    if (known.has(canonical)) known.add(alias);
  }

  for (const provider of providers) {
    if (known.has(provider.id) || known.has(authProviderId(provider.id))) continue;
    const env = provider.env ?? providerEnv(provider.id);
    issues.push({
      kind: "missing_provider",
      text:
        `o provedor ${provider.id} está no models.json mas o Pi não o listou: confira a chave` +
        `${env === null ? "" : ` (${env})`} em Chaves de API`,
      line: null,
      column: null,
      provider: provider.id,
      env,
    });
  }

  return { path, issues, providers: providers.map((provider) => provider.id) };
}

/** The file the reminder settings live in, next to the learner data. */
export const REMINDER_SETTINGS_FILE = "reminders.json";

/** S-167 — "Lembretes" defaults; both options start off. */
export const DEFAULT_REMINDERS: ReminderSettings = { ...DEFAULT_REMINDER_SETTINGS };

/** Reads a stored `reminders` object; malformed values fall back per field. */
export function reminderSettingsFrom(value: unknown): ReminderSettings {
  return normalizeReminderSettings(value);
}

/** Applies one toggle, keeping the other reminder option as it was. */
export function mergeReminderSettings(existing: unknown, patch: Partial<ReminderSettings>): ReminderSettings {
  return normalizeReminderSettings({ ...normalizeReminderSettings(existing), ...patch });
}

/**
 * S-148 — an optional feature the web layer knows by default, before (or
 * without) a store row. `defaultEnabled` is the value the page shows when the
 * feature was never toggled; `feature.videoOnDemand` is off, as S-157 expects.
 */
export interface DefaultFeatureFlag {
  key: string;
  label: string;
  defaultEnabled: boolean;
}

/** The shape `GET/POST /api/config/features` exchanges. */
export interface FeatureToggleLine {
  key: string;
  label: string;
  enabled: boolean;
}

/** S-148: "Vídeo sob demanda", off by default and read by S-157. */
export const VIDEO_ON_DEMAND_FEATURE: DefaultFeatureFlag = {
  key: "feature.videoOnDemand",
  label: "Vídeo sob demanda",
  defaultEnabled: false,
};

/** The flags the web page adds to the store's own list, in display order. */
export const WEB_DEFAULT_FEATURES: readonly DefaultFeatureFlag[] = [VIDEO_ON_DEMAND_FEATURE];

/**
 * Adds the web-layer defaults to the features the route returned. A key the
 * store already knows wins, so toggling a default feature works as soon as the
 * store registers it; a missing key is listed with its default (off).
 */
export function withFeatureDefaults(
  features: readonly FeatureToggleLine[],
  defaults: readonly DefaultFeatureFlag[] = WEB_DEFAULT_FEATURES,
): FeatureToggleLine[] {
  const known = new Set(features.map((feature) => feature.key));
  return [
    ...features.map((feature) => ({ key: feature.key, label: feature.label, enabled: feature.enabled })),
    ...defaults
      .filter((feature) => !known.has(feature.key))
      .map((feature) => ({ key: feature.key, label: feature.label, enabled: feature.defaultEnabled })),
  ];
}

/**
 * S-165 — the synced-folder choice. Both values live in the S-62 `settings`
 * table, next to every other learner preference; no schema change is needed.
 * `autoExport` is off until the learner turns it on, so a fresh profile never
 * writes a bundle behind their back.
 */
export interface SyncSettings {
  folder: string;
  autoExport: boolean;
}

export const SYNC_FOLDER_SETTING = "sync.folder";
export const SYNC_AUTO_EXPORT_SETTING = "sync.autoExport";

const DEFAULT_SYNC_SETTINGS: SyncSettings = { folder: "", autoExport: false };

/** Reads `{ folder, autoExport }`; a missing or unreadable table means the defaults. */
export function readSyncSettings(db: Pick<DatabaseSync, "prepare"> | null): SyncSettings {
  if (db === null) return { ...DEFAULT_SYNC_SETTINGS };
  try {
    const rows = db
      .prepare("SELECT key, value FROM settings WHERE key IN (?, ?)")
      .all(SYNC_FOLDER_SETTING, SYNC_AUTO_EXPORT_SETTING) as Array<Record<string, unknown>>;
    const settings = { ...DEFAULT_SYNC_SETTINGS };
    for (const row of rows) {
      const key = String(row["key"]);
      const value = String(row["value"]);
      if (key === SYNC_FOLDER_SETTING) settings.folder = value.trim();
      if (key === SYNC_AUTO_EXPORT_SETTING) settings.autoExport = value === "true" || value === "1";
    }
    return settings;
  } catch {
    return { ...DEFAULT_SYNC_SETTINGS };
  }
}

/**
 * Writes only the fields the learner changed. The settings table is the sole
 * source of truth, so the start check, the shutdown export and the web page all
 * read the same values.
 */
export function saveSyncSettings(
  db: Pick<DatabaseSync, "prepare">,
  settings: { folder?: string; autoExport?: boolean },
): SyncSettings {
  const write = db.prepare(
    `INSERT INTO settings (key, value) VALUES (?, ?)
     ON CONFLICT(key) DO UPDATE SET value = excluded.value`,
  );
  if (settings.folder !== undefined) write.run(SYNC_FOLDER_SETTING, settings.folder.trim());
  if (settings.autoExport !== undefined) write.run(SYNC_AUTO_EXPORT_SETTING, settings.autoExport ? "true" : "false");
  return readSyncSettings(db);
}

/**
 * S-165 — reads `sync.json` only when it already exists. The read-only views
 * must not create a device identity just because a page was opened; the first
 * export or import creates it.
 */
export function readSyncStateIfPresent(dataDir: string): SyncState | null {
  return existsSync(syncStatePath(dataDir)) ? readSyncState(dataDir) : null;
}

/**
 * Writes JSON through a temporary file in the same directory, then `rename`.
 * A failed write leaves the previous file untouched; the mode is 0o600 where
 * the platform supports it.
 */
export function writeJsonAtomic(path: string, value: unknown): void {
  const directory = dirname(path);
  const temporary = join(directory, `.${basename(path)}.${process.pid}.${randomBytes(8).toString("hex")}.tmp`);
  try {
    mkdirSync(directory, { recursive: true });
    writeFileSync(temporary, `${JSON.stringify(value, null, 2)}\n`, { encoding: "utf8", mode: 0o600 });
    renameSync(temporary, path);
  } catch (error) {
    rmSync(temporary, { force: true });
    throw error;
  }
}
