/**
 * S-221 — the `/api/config/*` routes: Pi's model catalog, the live/default
 * model, API keys in Pi's auth.json and the known optional feature toggles.
 */
import { SqliteLearnerStore } from "../../src/state/learner-store.ts";
import {
  authFilePath,
  type CatalogView,
  checkModelsJson,
  keyHint,
  knownProvider,
  knownProviderIds,
  type ModelRef,
  mergeAuth,
  mergeCatalog,
  mergeDefaultModel,
  modelsFilePath,
  settingsFilePath,
  writeJsonAtomic,
} from "../config.ts";
import { PiProcessExitedError } from "../pi-rpc.ts";
import {
  isRecord,
  type RouteContext,
  type RouteEntry,
  readJsonBody,
  readModelsFile,
  readOptionalJson,
  refuse,
  type ServerContext,
  sendJson,
  writeSse,
} from "./session.ts";

const MODEL_READY_POLL_MS = 150;

function configPaths(ctx: ServerContext): { auth: string; settings: string; models: string } {
  return {
    auth: authFilePath(ctx.env),
    settings: settingsFilePath(ctx.env),
    models: modelsFilePath(ctx.env),
  };
}

/**
 * S-131: the catalog is the authenticated RPC list plus every provider and
 * model in the user's `models.json`.
 */
export async function loadCatalogView(ctx: ServerContext): Promise<CatalogView> {
  const paths = configPaths(ctx);
  let rpcModels: unknown[] = [];
  try {
    rpcModels = await ctx.pi.getAvailableModels();
  } catch {
    rpcModels = [];
  }
  const modelsFile = await readModelsFile(paths.models);
  const view = mergeCatalog(rpcModels, [], modelsFile.value);
  const listedProviders = new Set<string>();
  for (const entry of rpcModels) {
    if (isRecord(entry) && typeof entry["provider"] === "string") listedProviders.add(entry["provider"]);
  }
  view.modelsJson = checkModelsJson(modelsFile.text, paths.models, [...listedProviders]);
  const known = new Set(view.providers.map((provider) => provider.id));
  for (const provider of knownProviderIds()) {
    if (!known.has(provider)) view.providers.push(knownProvider(provider));
  }
  view.providers.sort((a, b) => a.id.localeCompare(b.id));
  const auth = await readOptionalJson(paths.auth);
  view.providers = view.providers.map((provider) => {
    const credential = isRecord(auth) ? auth[provider.id] : undefined;
    let keyConfigured = false;
    let hint: string | null = null;
    if (isRecord(credential)) {
      const stored = credential["key"];
      if (credential["type"] === "api_key" && typeof stored === "string" && stored.trim().length > 0) {
        keyConfigured = true;
        hint = keyHint(stored);
      } else if (typeof credential["type"] === "string") {
        keyConfigured = true;
      }
    }
    if (!keyConfigured && provider.env !== null) {
      const value = ctx.env[provider.env];
      if (typeof value === "string" && value.trim().length > 0) keyConfigured = true;
    }
    return { ...provider, keyConfigured, keyHint: hint };
  });

  try {
    const state = await ctx.pi.getState();
    const model = state?.["model"];
    if (isRecord(model)) {
      const provider = model["provider"];
      const id = model["id"];
      if (typeof provider === "string" && typeof id === "string") {
        view.current = { provider, id } satisfies ModelRef;
      }
    }
  } catch {
    // Pi may be starting or gone; the catalog still answers.
  }

  const settings = await readOptionalJson(paths.settings);
  if (isRecord(settings)) {
    const provider = settings["defaultProvider"];
    const id = settings["defaultModel"];
    if (typeof provider === "string" && typeof id === "string") view.default = { provider, id };
  }
  return view;
}

/**
 * S-264 — the pt-BR notice for a model the child does not know yet. The
 * catalog's display name is shown; the bare id is only the fallback when the
 * catalog has no name for that model.
 */
export function modelNoticeText(model: ModelRef, catalog: CatalogView | null = null): string {
  const models = Array.isArray(catalog?.models) ? catalog.models : [];
  const entry = models.find((candidate) => candidate.provider === model.provider && candidate.id === model.id);
  const label = typeof entry?.label === "string" ? entry.label.trim() : "";
  const shown = label.length > 0 && label !== model.id ? label : model.id;
  return `O ${shown} ainda não está disponível. Confira a chave em Configurações.`;
}

function announceModelNotice(ctx: ServerContext, message: string | null): void {
  ctx.config.modelNotice = message;
  if (message === null) return;
  for (const client of ctx.sseClients) writeSse(client, "model_notice", { message });
}

function beforeDeadline<T>(work: Promise<T>, deadline: number): Promise<T | undefined> {
  const remaining = deadline - Date.now();
  if (remaining <= 0) return Promise.resolve(undefined);
  return new Promise<T | undefined>((resolve, reject) => {
    const timer = setTimeout(() => resolve(undefined), remaining);
    timer.unref();
    work.then(
      (value) => {
        clearTimeout(timer);
        resolve(value);
      },
      (error: unknown) => {
        clearTimeout(timer);
        reject(error);
      },
    );
  });
}

function waitForTurn(ms: number): Promise<void> {
  return new Promise((resolve) => {
    setTimeout(resolve, ms);
  });
}

async function listsModel(ctx: ServerContext, model: ModelRef): Promise<boolean> {
  const models = await ctx.pi.getAvailableModels();
  return models.some((entry) => isRecord(entry) && entry["provider"] === model.provider && entry["id"] === model.id);
}

/** S-206 — waits for the restarted child to answer `get_state` and list the pending model. */
async function waitForModel(ctx: ServerContext, model: ModelRef): Promise<boolean> {
  const deadline = Date.now() + ctx.modelReadyTimeoutMs;
  let answered = false;
  while (!answered && !ctx.pi.exited && Date.now() < deadline) {
    const state = await beforeDeadline(ctx.pi.getState(), deadline).catch(() => undefined);
    if (state !== undefined) {
      answered = true;
      break;
    }
    if (Date.now() < deadline) await waitForTurn(MODEL_READY_POLL_MS);
  }
  if (!answered) return false;
  while (!ctx.pi.exited && Date.now() < deadline) {
    const listed = await beforeDeadline(listsModel(ctx, model), deadline).catch(() => undefined);
    if (listed === true) return true;
    if (listed === undefined) return false;
    await waitForTurn(MODEL_READY_POLL_MS);
  }
  return false;
}

/**
 * S-174 — a saved or removed key changes what Pi can authenticate, and Pi
 * reads auth.json only at startup. Restart the child, wait for it to load its
 * catalog, apply a model that was waiting for that credential, then publish
 * the new catalog over SSE.
 */
export async function restartPi(ctx: ServerContext): Promise<void> {
  const paths = configPaths(ctx);
  await ctx.pi.restart();
  ctx.commands.cache = null;
  const pending = ctx.config.pendingModel;
  if (pending !== null) {
    if (!(await waitForModel(ctx, pending))) {
      announceModelNotice(ctx, modelNoticeText(pending, await loadCatalogView(ctx)));
    } else {
      try {
        await ctx.pi.setModel(pending.provider, pending.id);
        const settings = await readOptionalJson(paths.settings);
        writeJsonAtomic(paths.settings, mergeDefaultModel(settings, pending.provider, pending.id));
        ctx.config.pendingModel = null;
        announceModelNotice(ctx, null);
      } catch {
        announceModelNotice(ctx, modelNoticeText(pending, await loadCatalogView(ctx)));
      }
    }
  }
  const catalog = await loadCatalogView(ctx);
  for (const client of ctx.sseClients) writeSse(client, "models_changed", catalog);
}

/** S-215 — Pi silently ignores a `models.json` it cannot parse; report it once at start. */
export async function checkModelsFileOnStart(ctx: ServerContext): Promise<void> {
  const paths = configPaths(ctx);
  const modelsFile = await readModelsFile(paths.models);
  for (const issue of checkModelsJson(modelsFile.text, paths.models, null).issues) {
    console.error(`models.json: ${issue.text}`);
  }
}

/** S-206 — the launcher starts Pi with the settings' default model; notices a mismatch. */
export async function checkStartupModel(ctx: ServerContext): Promise<void> {
  const paths = configPaths(ctx);
  const settings = await readOptionalJson(paths.settings);
  if (!isRecord(settings)) return;
  const provider = settings["defaultProvider"];
  const id = settings["defaultModel"];
  if (typeof provider !== "string" || provider.length === 0) return;
  if (typeof id !== "string" || id.length === 0) return;
  const deadline = Date.now() + ctx.modelReadyTimeoutMs;
  const state = await beforeDeadline(ctx.pi.getState(), deadline).catch(() => undefined);
  if (state === undefined || ctx.isClosing()) return;
  const model = state["model"];
  if (isRecord(model) && model["provider"] === provider && model["id"] === id) return;
  announceModelNotice(ctx, modelNoticeText({ provider, id }, await loadCatalogView(ctx)));
}

async function readConfigBody(ctx: RouteContext): Promise<Record<string, unknown> | null> {
  let body: unknown;
  try {
    body = await readJsonBody(ctx.req);
  } catch {
    sendJson(ctx.res, 400, { error: "expected a JSON object" });
    return null;
  }
  if (!isRecord(body)) {
    sendJson(ctx.res, 400, { error: "expected a JSON object" });
    return null;
  }
  return body;
}

async function handleConfig(ctx: RouteContext): Promise<void> {
  const { req, res, url, pi } = ctx;
  const pathname = url.pathname;
  const paths = configPaths(ctx);

  if (pathname === "/api/config/models") {
    if (req.method !== "GET") {
      await refuse(req, res, 405, { error: "method not allowed" });
      return;
    }
    try {
      sendJson(res, 200, await loadCatalogView(ctx));
    } catch (error) {
      const message = error instanceof Error ? error.message : "catalog failed";
      sendJson(res, 502, { error: message });
    }
    return;
  }

  if (pathname === "/api/config/model") {
    if (req.method !== "POST") {
      await refuse(req, res, 405, { error: "method not allowed" });
      return;
    }
    const body = await readConfigBody(ctx);
    if (body === null) return;
    const provider = typeof body["provider"] === "string" ? body["provider"].trim() : "";
    const modelId = typeof body["modelId"] === "string" ? body["modelId"].trim() : "";
    const makeDefault = body["makeDefault"];
    if (provider.length === 0 || modelId.length === 0) {
      sendJson(res, 400, { error: "provider and modelId are required" });
      return;
    }
    if (makeDefault !== undefined && typeof makeDefault !== "boolean") {
      sendJson(res, 400, { error: "makeDefault must be a boolean" });
      return;
    }
    try {
      await pi.setModel(provider, modelId);
      if (makeDefault === true) {
        const settings = await readOptionalJson(paths.settings);
        writeJsonAtomic(paths.settings, mergeDefaultModel(settings, provider, modelId));
      }
      sendJson(res, 200, { ok: true });
    } catch (error) {
      if (error instanceof PiProcessExitedError || pi.exited) {
        sendJson(res, 503, { error: "pi process has exited" });
        return;
      }
      if (makeDefault === true) ctx.config.pendingModel = { provider, id: modelId };
      const message = error instanceof Error ? error.message : "pi rejected the model";
      sendJson(res, 502, { error: message });
    }
    return;
  }

  if (pathname === "/api/config/key") {
    if (req.method === "POST") {
      const body = await readConfigBody(ctx);
      if (body === null) return;
      const provider = typeof body["provider"] === "string" ? body["provider"].trim() : "";
      const provided = typeof body["key"] === "string" ? body["key"].trim() : "";
      if (provider.length === 0 || provided.length === 0) {
        sendJson(res, 400, { error: "provider and key are required" });
        return;
      }
      const view = await loadCatalogView(ctx);
      if (!view.providers.some((candidate) => candidate.id === provider)) {
        sendJson(res, 400, { error: `unknown provider '${provider}'` });
        return;
      }
      try {
        const existing = await readOptionalJson(paths.auth);
        writeJsonAtomic(paths.auth, mergeAuth(existing, provider, provided));
      } catch {
        sendJson(res, 500, { error: "could not write auth.json" });
        return;
      }
      try {
        await restartPi(ctx);
      } catch {
        sendJson(res, 500, { error: "auth.json was saved but Pi did not restart" });
        return;
      }
      sendJson(res, 200, { ok: true, keyHint: keyHint(provided) });
      return;
    }
    if (req.method === "DELETE") {
      const body = await readConfigBody(ctx);
      if (body === null) return;
      const provider = typeof body["provider"] === "string" ? body["provider"].trim() : "";
      if (provider.length === 0) {
        sendJson(res, 400, { error: "provider is required" });
        return;
      }
      const existing = await readOptionalJson(paths.auth);
      const view = await loadCatalogView(ctx);
      const stored = isRecord(existing) && Object.hasOwn(existing, provider);
      if (!stored && !view.providers.some((candidate) => candidate.id === provider)) {
        sendJson(res, 400, { error: `unknown provider '${provider}'` });
        return;
      }
      try {
        writeJsonAtomic(paths.auth, mergeAuth(existing, provider, null));
      } catch {
        sendJson(res, 500, { error: "could not write auth.json" });
        return;
      }
      try {
        await restartPi(ctx);
      } catch {
        sendJson(res, 500, { error: "auth.json was saved but Pi did not restart" });
        return;
      }
      sendJson(res, 200, { ok: true });
      return;
    }
    await refuse(req, res, 405, { error: "method not allowed" });
    return;
  }

  if (pathname === "/api/config/features") {
    if (req.method === "GET") {
      const store = new SqliteLearnerStore(ctx.learnerDbPath);
      try {
        sendJson(res, 200, { features: store.listFeatureToggles() });
      } finally {
        store.close();
      }
      return;
    }
    if (req.method === "POST") {
      const body = await readConfigBody(ctx);
      if (body === null) return;
      const feature = body["key"];
      const enabled = body["enabled"];
      if (typeof feature !== "string" || feature.trim().length === 0 || typeof enabled !== "boolean") {
        sendJson(res, 400, { error: "key and enabled are required" });
        return;
      }
      const store = new SqliteLearnerStore(ctx.learnerDbPath);
      try {
        if (!store.setFeatureToggle(feature, enabled)) {
          sendJson(res, 400, { error: `unknown feature '${feature}'` });
          return;
        }
        sendJson(res, 200, { ok: true });
      } finally {
        store.close();
      }
      return;
    }
    await refuse(req, res, 405, { error: "method not allowed" });
    return;
  }

  await refuse(req, res, 404, { error: "not found" });
}

export const routes: readonly RouteEntry[] = [
  {
    method: "GET",
    match: "/api/config/models",
    handler: handleConfig,
    classification: { access: "config", closure: "none" },
  },
  {
    method: "POST",
    match: "/api/config/model",
    handler: handleConfig,
    classification: { access: "config", closure: "none" },
  },
  {
    method: "POST",
    match: "/api/config/key",
    handler: handleConfig,
    classification: { access: "config", closure: "none" },
  },
  {
    method: "DELETE",
    match: "/api/config/key",
    handler: handleConfig,
    classification: { access: "config", closure: "none" },
  },
  {
    method: "GET",
    match: "/api/config/features",
    handler: handleConfig,
    classification: { access: "config", closure: "none" },
  },
  {
    method: "POST",
    match: "/api/config/features",
    handler: handleConfig,
    classification: { access: "config", closure: "none" },
  },
];
