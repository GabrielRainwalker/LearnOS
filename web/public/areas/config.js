/**
 * S-142 — the Configurações area (client-side, S-132).
 *
 * The model picker, the provider key rows and the optional feature toggles.
 * The key value only travels from the password field to the handler; it is
 * never stored in the view model and never rendered back.
 *
 * S-148 adds the V3.2 sections: the routine week grid, "Dados e backups",
 * the appearance choice, the budget limits with "Restaurar padrão" and the
 * profile list. Every edit is an existing command; the page itself writes
 * nothing. `renderConfigArea` loads the read-only `config.*` views when it
 * runs in a live browser and keeps the placeholders in the unit tests.
 */
// S-173 — a static relative import carries no session token: the browser would
// ask for `notify.js` and `shell.js` without one and receive 401. Load both
// dynamically with the same `?t=` suffix the shell uses, and load
// `module-suffix.js` the same way so it can build that suffix for the area.
const SESSION_TOKEN =
  typeof window === "undefined" || typeof window.location?.href !== "string"
    ? ""
    : (new URL(window.location.href).searchParams.get("t") ?? "");
const MODULE_SUFFIX = SESSION_TOKEN.length > 0 ? `?t=${encodeURIComponent(SESSION_TOKEN)}` : "";
const locationRef = typeof window === "undefined" ? undefined : window.location;
const { moduleSuffix } = await import(`../module-suffix.js${MODULE_SUFFIX}`);
const {
  browserRemindersEnabled,
  permissionState,
  requestReminderPermission,
  setBrowserRemindersEnabled,
  startBrowserReminders,
  stopBrowserReminders,
} = await import(`../notify.js${moduleSuffix(locationRef)}`);
const { applyTheme } = await import(`../shell.js${moduleSuffix(locationRef)}`);
const ui = await import(`../ui.js${moduleSuffix(locationRef)}`);
const noticeFormat = await import(`../shell/notice-format.js${moduleSuffix(locationRef)}`);
const { formatUsd } = await import(`./progresso.js${moduleSuffix(locationRef)}`);

function formatDateText(value) {
  if (typeof value !== "string" || value.length === 0) return value;
  const match = /^(\d{4})-(\d{2})-(\d{2})$/u.exec(value);
  if (match !== null) {
    return new Intl.DateTimeFormat("pt-BR", {
      day: "2-digit",
      month: "2-digit",
      year: "numeric",
      timeZone: "UTC",
    }).format(new Date(Date.UTC(Number(match[1]), Number(match[2]) - 1, Number(match[3]))));
  }
  const ms = Date.parse(value);
  if (!Number.isFinite(ms)) return value;
  return new Intl.DateTimeFormat("pt-BR", {
    day: "2-digit",
    month: "2-digit",
    year: "numeric",
    hour: "2-digit",
    minute: "2-digit",
    hour12: false,
    timeZone: "UTC",
  }).format(new Date(ms));
}

function domElement(documentRef, tag, className, text) {
  const node = documentRef.createElement(tag);
  if (className) node.className = className;
  if (text !== undefined) node.textContent = text;
  return node;
}

/** The tests' smallest fake nodes have no `setAttribute`; the browser always does. */
function setAttributeSafe(node, name, value) {
  if (node !== null && node !== undefined && typeof node.setAttribute === "function") {
    node.setAttribute(name, value);
  }
}

function removeAttributeSafe(node, name) {
  if (node !== null && node !== undefined && typeof node.removeAttribute === "function") {
    node.removeAttribute(name);
  }
}

/** S-197 — the command the control sends, in the map's `data-command` form. */
function markCommand(node, command) {
  if (typeof command === "string" && command.trim().length > 0) {
    setAttributeSafe(node, "data-command", command.trim().replace(/^\/+/, ""));
  }
  return node;
}

const CONFIG_SUBCOMMANDS = [
  "set",
  "clear",
  "exception",
  "list",
  "verify",
  "restore",
  "export",
  "import",
  "status",
  "ics",
  "auto",
];

/** S-197 — the map key of a command: the first token, plus a known subcommand. */
function commandFamily(command) {
  const tokens = String(command ?? "")
    .trim()
    .replace(/^\/+/, "")
    .split(/\s+/u);
  const first = tokens[0] ?? "";
  const second = tokens[1] ?? "";
  return CONFIG_SUBCOMMANDS.includes(second) ? `${first} ${second}` : first;
}
const IMAGE_INPUT = "image";

/** S-148 — the opcional S-157 reads. Mirrors `web/config.ts`. */
export const VIDEO_ON_DEMAND_KEY = "feature.videoOnDemand";
export const VIDEO_ON_DEMAND_LABEL = "Vídeo sob demanda";

/** S-271 — the opt-out switch in Configurações › Recursos, off by default. */
export const KEEP_RUNNING_KEY = "feature.keepRunningOnClose";
export const KEEP_RUNNING_LABEL = "Continuar rodando quando eu fechar o navegador";
export const KEEP_RUNNING_NOTE = "Feche pelo ícone da bandeja (Encerrar) quando quiser parar.";

/** S-228 — the nine Configurações sections, in the order of the V3.7 canvas. */
export const CONFIG_SECTIONS = [
  { id: "modelo", label: "Modelo e chaves" },
  { id: "rotina", label: "Rotina" },
  { id: "lembretes", label: "Lembretes" },
  { id: "backup", label: "Backup" },
  { id: "dois-computadores", label: "Dois computadores" },
  { id: "orcamento", label: "Orçamento" },
  { id: "perfis", label: "Perfis" },
  { id: "recursos", label: "Recursos" },
  { id: "sobre", label: "Sobre" },
];

const CONFIG_SECTION_ALIASES = {
  "modelo-e-chaves": "modelo",
  chaves: "modelo",
  "dados-e-backups": "backup",
  backups: "backup",
  computadores: "dois-computadores",
  orcamento: "orcamento",
  "recursos-opcionais": "recursos",
  opcionais: "recursos",
  aparencia: "recursos",
};

function configHashOf(documentRef) {
  const raw = documentRef?.defaultView?.location?.hash ?? globalThis.window?.location?.hash ?? "";
  return typeof raw === "string" ? raw : "";
}

/** S-228 — `#/config/<secao>` opens that section; no hash opens Modelo e chaves. */
export function configSectionFromHash(hash) {
  const match = /^#\/config\/([^/?#]+)/u.exec(typeof hash === "string" ? hash : "");
  if (match === null) return "modelo";
  const raw = match[1].toLowerCase();
  const slug = CONFIG_SECTION_ALIASES[raw] ?? raw;
  return CONFIG_SECTIONS.some((section) => section.id === slug) ? slug : "modelo";
}

/** S-260 — the last section viewed, kept in localStorage behind try/catch. */
export const CONFIG_LAST_SECTION_KEY = "learning-os.config.section";

function configStorage(documentRef) {
  try {
    const view = documentRef?.defaultView;
    if (view?.localStorage !== undefined && view?.localStorage !== null) return view.localStorage;
    if (typeof globalThis.window !== "undefined" && globalThis.window?.localStorage !== undefined) {
      return globalThis.window.localStorage;
    }
  } catch {
    return null;
  }
  return null;
}

function readLastConfigSection(documentRef) {
  try {
    const storage = configStorage(documentRef);
    if (storage === null || typeof storage.getItem !== "function") return null;
    const stored = storage.getItem(CONFIG_LAST_SECTION_KEY);
    if (typeof stored === "string" && CONFIG_SECTIONS.some((section) => section.id === stored)) return stored;
  } catch {
    // Private mode or a blocked storage: fall back to the first section.
  }
  return null;
}

function rememberConfigSection(documentRef, id) {
  try {
    const storage = configStorage(documentRef);
    if (storage === null || typeof storage.setItem !== "function") return;
    storage.setItem(CONFIG_LAST_SECTION_KEY, String(id));
  } catch {
    // The page still works when localStorage throws.
  }
}

function initialConfigSection(documentRef) {
  const hash = configHashOf(documentRef);
  if (typeof hash !== "string" || hash.length === 0 || /^#\/config\/?$/u.test(hash)) {
    return readLastConfigSection(documentRef) ?? "modelo";
  }
  return configSectionFromHash(hash);
}

/** Brazilian week order used by `/routine`; Monday first. */
const WEEK_DAYS = [
  { key: "seg", label: "segunda", weekday: 1 },
  { key: "ter", label: "terça", weekday: 2 },
  { key: "qua", label: "quarta", weekday: 3 },
  { key: "qui", label: "quinta", weekday: 4 },
  { key: "sex", label: "sexta", weekday: 5 },
  { key: "sáb", label: "sábado", weekday: 6 },
  { key: "dom", label: "domingo", weekday: 0 },
];

const THEME_KEY = "learning-os.theme";

/**
 * S-179 — catalog ids that share one `auth.json` entry. `moonshotai` is the id
 * Pi bundles and `moonshot` is the one `models.json` declares; both use the
 * same key, so the page paints one row with both labels.
 */
export const AUTH_PROVIDER_ALIASES = { moonshotai: "moonshot" };

export function authProviderId(provider) {
  return AUTH_PROVIDER_ALIASES[provider] ?? provider;
}

/** One row per `auth.json` id, keeping every catalog label and the first hint. */
export function providerRows(providers) {
  const rows = new Map();
  for (const provider of Array.isArray(providers) ? providers : []) {
    if (provider === null || typeof provider !== "object" || typeof provider.id !== "string") continue;
    const id = authProviderId(provider.id);
    const label = typeof provider.label === "string" && provider.label.length > 0 ? provider.label : provider.id;
    const existing = rows.get(id);
    if (existing === undefined) {
      const labels = Array.isArray(provider.labels)
        ? provider.labels.filter((entry) => typeof entry === "string" && entry.length > 0)
        : [];
      if (!labels.includes(label)) labels.push(label);
      rows.set(id, {
        ...provider,
        id,
        label: labels[0] ?? label,
        labels,
        keyConfigured: provider.keyConfigured === true,
        keyHint: typeof provider.keyHint === "string" ? provider.keyHint : null,
        env: typeof provider.env === "string" ? provider.env : null,
      });
      continue;
    }
    for (const entry of [label, ...(Array.isArray(provider.labels) ? provider.labels : [])]) {
      if (typeof entry === "string" && entry.length > 0 && !existing.labels.includes(entry)) {
        existing.labels.push(entry);
      }
    }
    existing.keyConfigured = existing.keyConfigured || provider.keyConfigured === true;
    if (existing.keyHint === null && typeof provider.keyHint === "string") existing.keyHint = provider.keyHint;
    if (existing.env === null && typeof provider.env === "string") existing.env = provider.env;
  }
  return [...rows.values()].sort((left, right) => left.id.localeCompare(right.id));
}

/**
 * S-228 — provider ids declared in `models.json` that still have no key. The
 * catalog's `modelsJson.providers` is the source; `missing_provider` issues
 * and `fromModelsJson` flags keep older payloads working.
 */
export function missingKeyProviders(catalog) {
  if (catalog === null || typeof catalog !== "object") return [];
  const providers = Array.isArray(catalog.providers) ? catalog.providers : [];
  const configured = new Set();
  for (const provider of providers) {
    if (provider !== null && typeof provider === "object" && provider.keyConfigured === true) {
      if (typeof provider.id === "string") configured.add(authProviderId(provider.id));
    }
  }
  const check = catalog.modelsJson !== null && typeof catalog.modelsJson === "object" ? catalog.modelsJson : null;
  const declared = [];
  const add = (value) => {
    if (typeof value !== "string") return;
    const id = value.trim();
    if (id.length === 0 || declared.includes(id)) return;
    declared.push(id);
  };
  if (check !== null && Array.isArray(check.providers)) {
    for (const id of check.providers) add(id);
  }
  if (check !== null && Array.isArray(check.issues)) {
    for (const issue of check.issues) {
      if (issue !== null && typeof issue === "object" && issue.kind === "missing_provider") add(issue.provider);
    }
  }
  for (const provider of providers) {
    if (provider !== null && typeof provider === "object" && provider.fromModelsJson === true) add(provider.id);
  }
  if (declared.length === 0) {
    // Older fixtures carry only the provider rows; every unconfigured row is
    // a candidate when there is no models.json metadata to narrow it down.
    for (const provider of providers) {
      if (provider !== null && typeof provider === "object" && provider.keyConfigured !== true) add(provider.id);
    }
  }
  return declared.filter((id) => !configured.has(id) && !configured.has(authProviderId(id)));
}

/**
 * S-182 — whether one catalog entry carries a usable price. An absent `cost`
 * is unknown (older payloads omit it); `null`, `priced: false` or an object
 * with no rate is explicitly unpriced.
 */
function modelPriceState(model) {
  if (model.priced === false || model.cost === null) return "unpriced";
  if (typeof model.cost !== "object" || model.cost === null) return model.cost === undefined ? "unknown" : "unpriced";
  const rates = [model.cost.input, model.cost.output, model.cost.cacheRead, model.cost.cacheWrite];
  return rates.some((rate) => typeof rate === "number") ? "priced" : "unpriced";
}

/**
 * S-132 — groups catalog entries by model id. The same id offered by two
 * providers is one group with two provider choices (S-131 returns one entry
 * per provider). A group reads images when any of its entries does.
 *
 * S-182 — `unpriced` is true when every entry names no price, so the picker
 * can warn beside the model that the budget cannot count its spending.
 *
 * S-207 — `pricedProviders` lists the providers of the same id that carry a
 * price, so the picker can steer an unpriced choice to a priced twin.
 *
 * @returns {{ id: string, label: string, image: boolean, reasoning: boolean,
 *   unpriced: boolean, providers: { provider: string, label: string }[],
 *   pricedProviders: string[] }[]}
 */
export function modelGroups(models, providers = []) {
  const providerLabels = new Map();
  for (const entry of Array.isArray(providers) ? providers : []) {
    if (entry !== null && typeof entry === "object" && typeof entry.id === "string") {
      providerLabels.set(entry.id, typeof entry.label === "string" && entry.label.length > 0 ? entry.label : entry.id);
    }
  }

  const groups = new Map();
  for (const model of Array.isArray(models) ? models : []) {
    if (model === null || typeof model !== "object") continue;
    if (typeof model.id !== "string" || typeof model.provider !== "string") continue;
    const label = typeof model.label === "string" && model.label.length > 0 ? model.label : model.id;
    const group = groups.get(model.id) ?? {
      id: model.id,
      label,
      image: false,
      reasoning: false,
      unpriced: false,
      entries: 0,
      unpricedEntries: 0,
      providers: [],
      // S-207 — the providers of the same model id that carry a usable price.
      pricedProviders: [],
      cost: null,
    };
    if (Array.isArray(model.input) && model.input.includes(IMAGE_INPUT)) group.image = true;
    if (model.reasoning === true) group.reasoning = true;
    group.entries += 1;
    if (modelPriceState(model) === "priced" && group.cost === null) {
      group.cost = {
        input: model.cost?.input ?? null,
        output: model.cost?.output ?? null,
      };
    }
    if (modelPriceState(model) === "priced" && !group.pricedProviders.includes(model.provider)) {
      group.pricedProviders.push(model.provider);
    }
    if (modelPriceState(model) === "unpriced") group.unpricedEntries += 1;
    if (!group.providers.some((entry) => entry.provider === model.provider)) {
      group.providers.push({ provider: model.provider, label: providerLabels.get(model.provider) ?? model.provider });
    }
    groups.set(model.id, group);
  }

  const grouped = [...groups.values()];
  for (const group of grouped) {
    group.unpriced = group.entries > 0 && group.unpricedEntries === group.entries;
    delete group.entries;
    delete group.unpricedEntries;
    group.providers.sort((left, right) => left.provider.localeCompare(right.provider));
    group.pricedProviders.sort((left, right) => left.localeCompare(right));
  }
  grouped.sort((left, right) => left.label.localeCompare(right.label) || left.id.localeCompare(right.id));
  return grouped;
}

/** Pure client-side filtering of the catalog: no request per keystroke. */
export function filterModelGroups(groups, query) {
  const needle = typeof query === "string" ? query.trim().toLowerCase() : "";
  if (needle.length === 0) return groups;
  return groups.filter((group) => {
    const haystack = [group.id, group.label, ...group.providers.map((entry) => `${entry.provider} ${entry.label}`)]
      .join(" ")
      .toLowerCase();
    return haystack.includes(needle);
  });
}

/** S-187 — "US$ 3 / US$ 15 por 1M", or null when the model has no price. */
export function modelPriceLabel(group) {
  const cost = group !== null && typeof group === "object" ? group.cost : null;
  if (cost === null || typeof cost !== "object") return "sem preço";
  const input = typeof cost.input === "number" ? cost.input : null;
  const output = typeof cost.output === "number" ? cost.output : null;
  if (input === null && output === null) return "sem preço";
  return `US$ ${input ?? "—"} / US$ ${output ?? "—"} por 1M`;
}

/** The provider labels, keyed by catalog id; the id never doubles the label. */
export function providerLabelMap(providers) {
  const map = new Map();
  for (const provider of Array.isArray(providers) ? providers : []) {
    if (provider !== null && typeof provider === "object" && typeof provider.id === "string") {
      const label = typeof provider.label === "string" && provider.label.length > 0 ? provider.label : provider.id;
      map.set(provider.id, label);
    }
  }
  return map;
}

export function providerDisplayLabel(providerId, providers) {
  const label = providerLabelMap(providers).get(providerId);
  const id = String(providerId ?? "");
  if (typeof label !== "string" || label.length === 0) return id;
  // "moonshotai moonshotai" happens when the label only repeats the id.
  return label === id ? id : label;
}

function providerConfigured(providerId, providers) {
  for (const provider of Array.isArray(providers) ? providers : []) {
    if (
      provider !== null &&
      typeof provider === "object" &&
      (provider.id === providerId ||
        authProviderId(String(provider.id ?? "")) === authProviderId(String(providerId ?? "")))
    ) {
      if (provider.keyConfigured === true) return true;
    }
  }
  return false;
}

/** Walks child elements in both the browser and the hand-made test nodes. */
function childNodesOf(node) {
  return node === null || node === undefined ? [] : Array.from(node.children ?? []);
}

function findNodeByClass(root, className) {
  for (const child of childNodesOf(root)) {
    if (
      String(child.className ?? "")
        .split(/\s+/u)
        .includes(className)
    )
      return child;
    const nested = findNodeByClass(child, className);
    if (nested !== null) return nested;
  }
  return null;
}

function findNodesByClass(root, className) {
  const found = [];
  for (const child of childNodesOf(root)) {
    if (
      String(child.className ?? "")
        .split(/\s+/u)
        .includes(className)
    )
      found.push(child);
    found.push(...findNodesByClass(child, className));
  }
  return found;
}

function modelEntryDetail(model, configured) {
  if (!configured) return "sem chave";
  const parts = [];
  if (Array.isArray(model.input) && model.input.includes(IMAGE_INPUT)) parts.push("lê imagens");
  if (modelPriceState(model) === "priced") {
    const input = typeof model.cost?.input === "number" ? formatUsd(model.cost.input) : "—";
    const output = typeof model.cost?.output === "number" ? formatUsd(model.cost.output) : "—";
    parts.push(`US$ ${input} entrada · US$ ${output} saída por milhão de tokens`);
  } else {
    parts.push("sem preço informado");
  }
  return parts.join(" · ");
}

function modelPickerEntries(catalog) {
  const models = catalog !== null && typeof catalog === "object" && Array.isArray(catalog.models) ? catalog.models : [];
  const providers =
    catalog !== null && typeof catalog === "object" && Array.isArray(catalog.providers) ? catalog.providers : [];
  const configuredProviders = providers
    .filter((provider) => provider !== null && typeof provider === "object" && provider.keyConfigured === true)
    .map((provider) => providerDisplayLabel(provider.id, providers));
  const others = providers
    .filter((provider) => provider !== null && typeof provider === "object" && provider.keyConfigured !== true)
    .map((provider) => providerDisplayLabel(provider.id, providers))
    .sort((left, right) => left.localeCompare(right));
  const order = [...configuredProviders, ...others];
  const byProvider = new Map();
  const seen = new Set();
  for (const model of models) {
    if (
      model === null ||
      typeof model !== "object" ||
      typeof model.id !== "string" ||
      typeof model.provider !== "string"
    ) {
      continue;
    }
    const key = `${model.provider}\u0000${model.id}`;
    if (seen.has(key)) continue;
    seen.add(key);
    const groupLabel = providerDisplayLabel(model.provider, providers);
    const list = byProvider.get(groupLabel) ?? [];
    const configured = providerConfigured(model.provider, providers);
    const label = typeof model.label === "string" && model.label.length > 0 ? model.label : "modelo";
    list.push({
      value: key,
      label,
      detail: modelEntryDetail(model, configured),
      group: groupLabel,
      disabled: !configured,
      provider: model.provider,
      modelId: model.id,
    });
    byProvider.set(groupLabel, list);
  }
  const orderedGroups = [
    ...order.filter((group) => byProvider.has(group)),
    ...[...byProvider.keys()]
      .filter((group) => !order.includes(group))
      .sort((left, right) => left.localeCompare(right)),
  ];
  const items = [];
  for (const group of orderedGroups) {
    const entries = byProvider.get(group) ?? [];
    entries.sort((left, right) => left.label.localeCompare(right.label) || left.modelId.localeCompare(right.modelId));
    items.push(...entries);
  }
  return { items, byProvider };
}

/** The provider a model row is filed under: one with a key when possible. */
function groupProvider(group, providers) {
  const configured = group.providers.find((entry) => providerConfigured(entry.provider, providers));
  return (configured ?? group.providers[0])?.provider ?? "";
}

/** S-187 — the closed cell: label · provider · image · price, never repeated. */
export function modelFieldLabel(group, providers, providerOverride) {
  if (group === null || typeof group !== "object") return "nenhum modelo";
  const parts = [group.label ?? group.id];
  const provider =
    typeof providerOverride === "string" && providerOverride.length > 0
      ? providerOverride
      : groupProvider(group, providers);
  if (provider.length > 0) parts.push(providerDisplayLabel(provider, providers));
  if (group.image === true) parts.push("lê imagem");
  parts.push(modelPriceLabel(group));
  return parts.join(" · ");
}

function chosenModel(catalog) {
  if (catalog === null || typeof catalog !== "object") return null;
  const chosen = catalog.current ?? catalog.default;
  return chosen !== null && typeof chosen === "object" && typeof chosen.id === "string" ? chosen : null;
}

/** S-207 — why the unpriced choice was replaced by its priced twin. */
export const PRICED_TWIN_NOTE = "este tem preço; o orçamento funciona";

/** S-207 — the warning before a model with no price can serve the tutor. */
export const UNPRICED_MODEL_CONFIRM = "sem preço o orçamento não consegue limitar gastos; usar mesmo assim?";

/**
 * The model picker: one grouped listbox of models by provider, with the price
 * and the image flag in each option's detail. A model whose provider has no key
 * is listed disabled as "sem chave"; the id is never shown.
 *
 * S-207 keeps every choice as the default; the S-260 listbox replaces the old
 * native provider select.
 */
export function renderModelPicker(container, catalog, documentRef, handlers = {}) {
  const models = catalog !== null && typeof catalog === "object" && Array.isArray(catalog.models) ? catalog.models : [];
  const providers =
    catalog !== null && typeof catalog === "object" && Array.isArray(catalog.providers) ? catalog.providers : [];
  const groups = modelGroups(models, providers);
  const chosen = chosenModel(catalog);
  const selectedProviders = new Map();

  // S-207 — when the chosen provider has no price but the same id does
  // elsewhere, preselect the priced twin instead of the silent unpriced one.
  const chosenGroup =
    chosen === null ? undefined : groups.find((group) => group.id === chosen.id && group.providers.length > 0);
  const pricedTwin =
    chosenGroup !== undefined &&
    typeof chosen?.provider === "string" &&
    !chosenGroup.pricedProviders.includes(chosen.provider) &&
    chosenGroup.pricedProviders.length > 0
      ? chosenGroup.pricedProviders[0]
      : null;
  if (pricedTwin !== null && chosenGroup !== undefined) selectedProviders.set(chosenGroup.id, pricedTwin);

  const providerForGroup = (group) => {
    if (group === null || group === undefined) return "";
    if (selectedProviders.has(group.id)) return selectedProviders.get(group.id);
    if (chosen !== null && chosen.id === group.id && typeof chosen.provider === "string") return chosen.provider;
    return groupProvider(group, providers);
  };

  const { items } = modelPickerEntries(catalog);
  const initialGroup = chosen !== null ? (chosenGroup ?? groups[0] ?? null) : (groups[0] ?? null);
  let selectedId = initialGroup?.id ?? items[0]?.modelId ?? null;
  const preferredProvider = initialGroup !== null ? providerForGroup(initialGroup) : "";
  const initialEntry =
    items.find((item) => item.modelId === selectedId && item.provider === preferredProvider) ??
    items.find((item) => item.modelId === selectedId) ??
    items[0] ??
    null;
  let selectedProvider = initialEntry?.provider ?? preferredProvider;
  if (initialEntry !== null) selectedId = initialEntry.modelId;
  let committedKey = initialEntry?.value ?? "";

  const legacyFieldLabel = () => {
    const group = groups.find((entry) => entry.id === selectedId) ?? null;
    const provider = group === null ? "" : selectedProvider || providerForGroup(group);
    return modelFieldLabel(group, providers, provider.length > 0 ? provider : undefined);
  };
  const currentLabel = () => {
    const group = groups.find((entry) => entry.id === selectedId) ?? null;
    if (group === null) return "nenhum modelo";
    return typeof group.label === "string" && group.label.length > 0 ? group.label : group.id;
  };
  const currentDetail = () => {
    const group = groups.find((entry) => entry.id === selectedId) ?? null;
    if (group === null) return "";
    const provider = selectedProvider || providerForGroup(group);
    const parts = [];
    if (provider.length > 0) parts.push(providerDisplayLabel(provider, providers));
    const entry =
      items.find((candidate) => candidate.modelId === selectedId && candidate.provider === provider) ??
      items.find((candidate) => candidate.modelId === selectedId);
    if (entry !== undefined && typeof entry.detail === "string" && entry.detail.length > 0) {
      parts.push(entry.detail);
    } else {
      const model =
        models.find((candidate) => candidate?.provider === provider && candidate?.id === selectedId) ??
        models.find((candidate) => candidate?.id === selectedId);
      if (model !== undefined && model !== null) {
        parts.push(modelEntryDetail(model, providerConfigured(provider, providers)));
      }
    }
    return parts.join(" · ");
  };

  container.replaceChildren();
  const controller = ui.listbox(documentRef, {
    items: items.map((item) => ({
      value: item.value,
      label: item.label,
      detail: item.detail,
      group: item.group,
    })),
    value: committedKey,
    className: "model-picker",
    onChange: (value) => {
      const entry = items.find((item) => item.value === value);
      if (entry === undefined) return;
      if (entry.disabled) {
        if (typeof rawSetValue === "function") rawSetValue(committedKey);
        updateTrigger();
        updateDetail();
        updateLegacyCurrent();
        return;
      }
      selectedId = entry.modelId;
      selectedProvider = entry.provider;
      committedKey = entry.value;
      selectedProviders.set(entry.modelId, entry.provider);
      const shim = providerShims.get(entry.modelId);
      if (shim !== undefined) shim.value = entry.provider;
      opened = false;
      legacyPanel.hidden = true;
      updateTrigger();
      updateDetail();
      updateLegacyCurrent();
      void apply({ successText: `Modelo alterado para ${entry.label}` });
    },
  });
  const rawSetValue = controller.setValue;
  const trigger = findNodeByClass(controller.element, "listbox__button");
  const panel = findNodeByClass(controller.element, "listbox__panel");
  if (trigger !== null && trigger !== undefined) {
    trigger.className = `${trigger.className} model-trigger`.trim();
  }
  const optionNodes = findNodesByClass(panel, "listbox__option");
  items.forEach((item, index) => {
    const option = optionNodes[index];
    if (option === undefined) return;
    if (item.disabled) {
      option.disabled = true;
      setAttributeSafe(option, "aria-disabled", "true");
      option.className = `${option.className} listbox__option--disabled`.trim();
    }
  });

  const legacy = domElement(documentRef, "div", "technical model-legacy");
  legacy.hidden = true;
  setAttributeSafe(legacy, "data-technical", "");
  const legacyCurrent = domElement(documentRef, "span", "combobox__current", legacyFieldLabel());
  const legacyPanel = domElement(documentRef, "div", "combobox__panel");
  legacyPanel.hidden = true;
  const detail = domElement(documentRef, "p", "area-note model-detail model-current", "");

  const providerShims = new Map();
  for (const group of groups) {
    if (group.providers.length <= 1) continue;
    const shim = domElement(documentRef, "div", "model-provider");
    shim.hidden = true;
    shim.value = providerForGroup(group);
    for (const entry of group.providers) {
      const child = domElement(
        documentRef,
        "span",
        "model-provider-option",
        providerDisplayLabel(entry.provider, providers),
      );
      child.value = entry.provider;
      shim.append(child);
    }
    providerShims.set(group.id, shim);
    legacy.append(shim);
  }

  const updateTrigger = () => {
    if (trigger !== null && trigger !== undefined) trigger.textContent = currentLabel();
  };
  const updateDetail = () => {
    detail.textContent = currentDetail();
  };
  const updateLegacyCurrent = () => {
    legacyCurrent.textContent = legacyFieldLabel();
  };

  const configuredIds = providers
    .filter((provider) => provider !== null && typeof provider === "object" && provider.keyConfigured === true)
    .map((provider) => provider.id);
  const byProvider = new Map();
  for (const group of groups) {
    const provider = providerForGroup(group) || groupProvider(group, providers);
    const rows = byProvider.get(provider) ?? [];
    rows.push(group);
    byProvider.set(provider, rows);
  }
  const others = [...byProvider.keys()].filter((provider) => !configuredIds.includes(provider));
  const ordered = [
    ...configuredIds.filter((provider) => byProvider.has(provider)),
    ...others.sort((left, right) =>
      providerDisplayLabel(left, providers).localeCompare(providerDisplayLabel(right, providers)),
    ),
  ];
  const legacyGroup = (provider, legacyRows, collapsed) => {
    const box = collapsed
      ? domElement(documentRef, "details", "combobox__others")
      : domElement(documentRef, "section", "combobox__group");
    if (collapsed) {
      box.append(domElement(documentRef, "summary", "combobox__group-title", "outros provedores"));
      box.open = false;
    } else {
      box.append(domElement(documentRef, "h4", "combobox__group-title", providerDisplayLabel(provider, providers)));
    }
    const body = domElement(documentRef, "div", "combobox__group-body");
    if (collapsed) {
      body.append(domElement(documentRef, "h4", "combobox__group-title", providerDisplayLabel(provider, providers)));
    }
    for (const group of legacyRows) {
      const row = domElement(documentRef, "div", "model-row");
      row.append(domElement(documentRef, "span", "model-row-label", group.label));
      if (group.image === true) row.append(domElement(documentRef, "span", "tag image", "lê imagem"));
      row.append(domElement(documentRef, "span", "model-price", modelPriceLabel(group)));
      row.append(domElement(documentRef, "span", "sep", " "), domElement(documentRef, "code", "model-id", group.id));
      row.append(
        domElement(documentRef, "span", "sep", " "),
        domElement(
          documentRef,
          "code",
          "model-provider-ids",
          group.providers.map((entry) => entry.provider).join(" · "),
        ),
      );
      body.append(row);
    }
    box.append(body);
    return box;
  };
  for (const provider of ordered) {
    const legacyRows = byProvider.get(provider) ?? [];
    legacyPanel.append(legacyGroup(provider, legacyRows, !configuredIds.includes(provider)));
  }
  legacy.append(legacyCurrent, legacyPanel);

  const note = domElement(documentRef, "p", "area-note model-note", "");
  if (pricedTwin !== null) note.textContent = PRICED_TWIN_NOTE;
  container.append(controller.element, detail, note, legacy);

  let opened = false;
  if (trigger !== null && trigger !== undefined) {
    trigger.addEventListener("click", () => {
      opened = trigger.getAttribute("aria-expanded") === "true";
      legacyPanel.hidden = !opened;
    });
  }
  const close = () => {
    opened = false;
    legacyPanel.hidden = true;
    controller.close();
  };
  const open = () => {
    opened = true;
    legacyPanel.hidden = false;
    controller.open();
  };
  const toggle = () => (opened ? close() : open());
  updateTrigger();
  updateDetail();
  updateLegacyCurrent();

  const legacyKeyEditor = (group, provider) => {
    if (typeof handlers.key?.save !== "function") return null;
    const previous = findNodeByClass(legacyPanel, "model-key");
    if (previous !== null && typeof previous.remove === "function") previous.remove();
    const box = domElement(documentRef, "div", "model-key");
    const input = ui.input(documentRef, {
      type: "password",
      className: "input model-key-input",
      autocomplete: "off",
      placeholder: "nova chave",
    });
    const save = ui.button(documentRef, {
      label: "Salvar e usar",
      kind: "secondary",
      className: "model-key-save",
      onClick: () => {
        const value = typeof input.value === "string" ? input.value : "";
        if (value.trim().length === 0) return;
        selectedId = group.id;
        selectedProvider = provider;
        selectedProviders.set(group.id, provider);
        void Promise.resolve(handlers.key.save(provider, value)).then(() => apply());
      },
    });
    box.append(
      ui.field(documentRef, {
        label: `Chave de ${providerDisplayLabel(provider, providers)}`,
        control: input,
        className: "model-key-field",
      }),
      save,
    );
    legacyPanel.append(box);
    return box;
  };

  const syncSelection = (provider, id) => {
    const entry = items.find((item) => item.provider === provider && item.modelId === id);
    if (entry === undefined) return;
    committedKey = entry.value;
    if (typeof rawSetValue === "function") rawSetValue(entry.value);
    const shim = providerShims.get(id);
    if (shim !== undefined) shim.value = provider;
  };

  const select = (id) => {
    const group = groups.find((entry) => entry.id === id);
    if (group === undefined) return false;
    selectedId = group.id;
    selectedProvider = providerForGroup(group);
    selectedProviders.set(group.id, selectedProvider);
    syncSelection(selectedProvider, selectedId);
    updateTrigger();
    updateDetail();
    updateLegacyCurrent();
    return true;
  };

  const choose = (provider, id) => {
    const group = groups.find((entry) => entry.id === id);
    if (group === undefined) return null;
    selectedId = id;
    selectedProvider = provider;
    selectedProviders.set(id, provider);
    syncSelection(provider, id);
    updateTrigger();
    updateDetail();
    updateLegacyCurrent();
    if (providerConfigured(provider, providers)) {
      close();
      void apply({ successText: `Modelo alterado para ${group.label}` });
      return null;
    }
    open();
    return legacyKeyEditor(group, provider);
  };

  // S-207 — the S-180-style confirmation before a priced-less model takes over.
  const confirmFn =
    typeof handlers.confirm === "function"
      ? (message) => handlers.confirm(message) === true
      : typeof documentRef?.defaultView?.confirm === "function"
        ? (message) => documentRef.defaultView.confirm(message) === true
        : typeof globalThis.window?.confirm === "function"
          ? (message) => globalThis.window.confirm(message) === true
          : () => true;

  const apply = async (options = {}) => {
    const successText =
      typeof options?.successText === "string" && options.successText.length > 0
        ? options.successText
        : "Modelo aplicado e salvo.";
    const group = groups.find((entry) => entry.id === selectedId) ?? groups[0];
    if (group === undefined) {
      note.textContent = "escolha um modelo.";
      return null;
    }
    const shim = providerShims.get(group.id);
    const provider =
      typeof shim?.value === "string" && shim.value.length > 0
        ? shim.value
        : (selectedProviders.get(group.id) ?? providerForGroup(group));
    if (typeof provider !== "string" || provider.length === 0) {
      note.textContent = "escolha um provedor.";
      return null;
    }
    // S-207 — no provider of this id carries a price, so the budget cannot
    // count the spending. The learner confirms or picks another model.
    if (group.pricedProviders.length === 0 && confirmFn(UNPRICED_MODEL_CONFIRM) !== true) {
      note.textContent = "modelo não aplicado.";
      return null;
    }
    const choice = { provider, modelId: group.id, makeDefault: true };
    note.textContent = "aplicando…";
    try {
      const result = typeof handlers.apply === "function" ? await handlers.apply(choice) : undefined;
      note.textContent = successText;
      return result ?? choice;
    } catch (error) {
      note.textContent = noticeFormat.clientErrorNotice("Não consegui aplicar o modelo. Tente de novo.", error);
      return null;
    }
  };

  return {
    groups,
    select,
    apply,
    choose,
    open,
    close,
    toggle,
    panel,
    search: trigger,
    current: trigger,
    detail,
    listbox: controller,
    isOpen: () => opened,
  };
}

/** "configurada · …1234" or "não configurada"; the full value is never available. */
export function keyStatus(provider) {
  if (provider !== null && typeof provider === "object" && provider.keyConfigured === true) {
    const hint = typeof provider.keyHint === "string" && provider.keyHint.length > 0 ? provider.keyHint : "…";
    return `configurada · ${hint}`;
  }
  return "não configurada";
}

function providerRowLabel(provider) {
  const labels =
    Array.isArray(provider?.labels) && provider.labels.length > 0
      ? provider.labels.filter((entry) => typeof entry === "string" && entry.length > 0)
      : [];
  if (labels.length > 0) return labels.join(" · ");
  if (typeof provider?.label === "string" && provider.label.length > 0) return provider.label;
  return String(provider?.id ?? "");
}

/** S-260 — the chip states: Funcionando, Recusada, Sem saldo, Não testada. */
export function providerStatusChip(provider) {
  const fields = [
    provider?.status,
    provider?.keyStatus,
    provider?.callStatus,
    provider?.lastCallStatus,
    provider?.lastStatus,
    provider?.modelState,
    provider?.lastError,
    provider?.error,
    provider?.notice,
    provider?.message,
    provider?.statusCode,
    provider?.httpStatus,
    provider?.lastHttpStatus,
    provider?.lastStatusCode,
    provider?.code,
  ];
  const lastCall = provider?.lastCall ?? provider?.lastRequest ?? provider?.lastResult;
  if (lastCall !== null && typeof lastCall === "object") {
    fields.push(
      lastCall.status,
      lastCall.code,
      lastCall.statusCode,
      lastCall.kind,
      lastCall.tone,
      lastCall.label,
      lastCall.message,
      lastCall.text,
      lastCall.error,
    );
  }
  const raw = fields
    .filter((value) => value !== undefined && value !== null)
    .map((value) => (typeof value === "object" ? JSON.stringify(value) : String(value)))
    .join(" ");
  const lower = raw.toLowerCase();
  if (/\b402\b|\b429\b/u.test(lower)) {
    return { label: "Sem saldo", tone: "warn" };
  }
  if (/saldo|balance|quota/u.test(lower)) return { label: "Sem saldo", tone: "warn" };
  if (/recus|reject|error|erro|invalid|inválid|\b401\b|\b403\b|auth|expirad/u.test(lower)) {
    return { label: "Recusada", tone: "error" };
  }
  if (/funcion|\bok\b|success|sucesso|\b200\b|conectad|valid/u.test(lower)) {
    return { label: "Funcionando", tone: "ok" };
  }
  if (/nao testada|não testada|untested|muted|pendente/u.test(lower)) {
    return { label: "Não testada", tone: "muted" };
  }
  if (provider?.ok === true || provider?.keyValid === true || provider?.keyWorking === true) {
    return { label: "Funcionando", tone: "ok" };
  }
  if (provider?.untested === true || provider?.tested === false) {
    return { label: "Não testada", tone: "muted" };
  }
  return { label: "Não testada", tone: "muted" };
}

function keyEndingText(provider) {
  const hint = typeof provider?.keyHint === "string" ? provider.keyHint.trim() : "";
  if (hint.length === 0) return "";
  const ending = hint.replace(/^[….\s]+/u, "");
  return ending.length > 0 ? `termina em ${ending}` : "";
}

function paintStatusChip(chip, status) {
  if (chip === null || chip === undefined) return;
  chip.className = `status-chip status-chip--${status.tone}`;
  const label = findNodeByClass(chip, "status-chip__label");
  if (label !== null) label.textContent = status.label;
}

/**
 * S-260 — one provider row: an actionRow with the provider name, a status
 * chip, the masked ending, the primary action and a "Mais ações" menu. Changing
 * or adding a key opens an inline password row with Salvar and Cancelar; the
 * field is never shown before that.
 */
export function renderKeyRow(provider, handlers = {}, documentRef) {
  let current =
    provider !== null && typeof provider === "object"
      ? provider
      : { id: "", label: "", keyConfigured: false, keyHint: null, env: null };
  const configured = current.keyConfigured === true;
  const wrapper = domElement(documentRef, "div", "key-row-wrap");
  const legacyStatus = domElement(documentRef, "span", "key-status", keyStatus(current));
  const note = domElement(documentRef, "p", "area-note key-note", "");
  const endingNode = domElement(documentRef, "span", "key-ending", keyEndingText(current));
  const statusInfo = providerStatusChip(current);
  const chip = ui.statusChip(documentRef, { label: statusInfo.label, tone: statusInfo.tone });

  const input = ui.input(documentRef, {
    type: "password",
    className: "input key-input",
    autocomplete: "off",
    placeholder:
      typeof current.env === "string" && current.env.length > 0 ? `nova chave (${current.env})` : "nova chave",
  });
  const save = ui.button(documentRef, { label: "Salvar", kind: "secondary", className: "key-save" });
  const cancel = ui.button(documentRef, { label: "Cancelar", kind: "quiet", className: "key-cancel" });
  const editor = ui.field(documentRef, { label: "Nova chave", control: input, className: "key-editor" });
  const editorRow = domElement(documentRef, "div", "key-editor-row");
  editorRow.hidden = true;
  input.hidden = true;
  setAttributeSafe(editorRow, "hidden", "");
  editorRow.append(editor, save, cancel);

  const closeEditor = () => {
    editorRow.hidden = true;
    input.hidden = true;
    setAttributeSafe(editorRow, "hidden", "");
  };
  const openEditor = () => {
    editorRow.hidden = false;
    input.hidden = false;
    removeAttributeSafe(editorRow, "hidden");
    if (typeof input.focus === "function") input.focus();
  };

  const saveValue = async () => {
    const value = typeof input.value === "string" ? input.value : "";
    if (value.trim().length === 0) return null;
    save.disabled = true;
    // S-174 — the server restarts Pi before answering, so this note marks the
    // window in which the new key is not usable yet.
    note.textContent = "reiniciando o Pi para usar a nova chave…";
    try {
      const result = typeof handlers.save === "function" ? await handlers.save(String(current.id), value) : null;
      input.value = "";
      note.textContent = "";
      const hint =
        result !== null && typeof result === "object" && typeof result.keyHint === "string" ? result.keyHint : "…";
      current = { ...current, keyConfigured: true, keyHint: hint };
      legacyStatus.textContent = keyStatus(current);
      endingNode.textContent = keyEndingText(current);
      paintStatusChip(chip, providerStatusChip(current));
      closeEditor();
      return result;
    } catch (error) {
      note.textContent = noticeFormat.clientErrorNotice("Não consegui salvar a chave. Tente de novo.", error);
      return null;
    } finally {
      save.disabled = false;
    }
  };

  const removeValue = async () => {
    note.textContent = "reiniciando o Pi para atualizar as chaves…";
    try {
      const result = typeof handlers.remove === "function" ? await handlers.remove(String(current.id)) : null;
      input.value = "";
      note.textContent = "";
      current = { ...current, keyConfigured: false, keyHint: null };
      legacyStatus.textContent = keyStatus(current);
      endingNode.textContent = "";
      closeEditor();
      return result;
    } catch (error) {
      note.textContent = noticeFormat.clientErrorNotice("Não consegui remover a chave. Tente de novo.", error);
      return null;
    } finally {
      save.disabled = false;
    }
  };

  save.addEventListener("click", () => {
    void saveValue();
  });
  cancel.addEventListener("click", () => {
    input.value = "";
    closeEditor();
  });

  const actions = [];
  if (configured) {
    const testHandler = [handlers.test, handlers.check, handlers.testKey].find(
      (candidate) => typeof candidate === "function",
    );
    if (testHandler !== undefined) {
      const testButton = ui.button(documentRef, {
        label: "Testar",
        kind: "primary",
        className: "key-test",
        onClick: () => {
          void Promise.resolve(testHandler(String(current.id))).then((result) => {
            if (result === null || result === undefined) return;
            const next =
              typeof result === "object"
                ? { ...current, lastCallStatus: result }
                : { ...current, lastCallStatus: result };
            paintStatusChip(chip, providerStatusChip(next));
          });
        },
      });
      actions.push(testButton);
    } else {
      actions.push(
        ui.button(documentRef, {
          label: "Trocar",
          kind: "primary",
          className: "key-change",
          onClick: openEditor,
        }),
      );
    }
    actions.push(
      ui.overflowMenu(documentRef, {
        label: "Mais ações",
        items: [
          { label: "Trocar chave", onClick: openEditor },
          {
            label: "Remover chave",
            danger: true,
            onClick: () => {
              void removeValue();
            },
          },
        ],
      }),
    );
  } else {
    actions.push(
      ui.button(documentRef, {
        label: "Adicionar chave",
        kind: "secondary",
        className: "key-add-row",
        onClick: openEditor,
      }),
    );
  }

  const row = ui.actionRow(documentRef, { title: providerRowLabel(current), actions });
  row.className = "action-row key-row config-key-row";
  const textBox = findNodeByClass(row, "action-row__text") ?? childNodesOf(row)[0] ?? null;
  if (textBox !== null) {
    const state = domElement(documentRef, "span", "key-state");
    if (configured) {
      state.append(chip, domElement(documentRef, "span", "sep", " "), endingNode);
    } else {
      state.append(domElement(documentRef, "span", "key-missing", "sem chave"));
      setAttributeSafe(state, "data-muted", "");
    }
    textBox.append(domElement(documentRef, "span", "sep", " "), state);
  }
  row.append(editorRow);
  wrapper.append(row, note);

  return {
    element: wrapper,
    row,
    input,
    status: legacyStatus,
    chip,
    ending: endingNode,
    note,
    save: saveValue,
    remove: removeValue,
    openEditor,
    closeEditor,
  };
}

/** S-148 — the video feature is listed even before the store knows its key. */
export function withVideoOnDemand(features) {
  const list = Array.isArray(features) ? features : [];
  if (list.some((feature) => feature !== null && typeof feature === "object" && feature.key === VIDEO_ON_DEMAND_KEY)) {
    return list;
  }
  return [...list, { key: VIDEO_ON_DEMAND_KEY, label: VIDEO_ON_DEMAND_LABEL, enabled: false }];
}

function addMinutes(start, minutes) {
  const parsed = clockOf(start);
  if (parsed === null) return null;
  const total = Math.min(23 * 60 + 59, parsed + Math.max(0, Math.round(minutes)));
  return `${String(Math.floor(total / 60)).padStart(2, "0")}:${String(total % 60).padStart(2, "0")}`;
}

/** `9:5` → `09:05`; anything outside a clock is `null`. */
function clockOf(value) {
  const match = /^(\d{1,2}):(\d{2})$/.exec(String(value ?? "").trim());
  if (match === null) return null;
  const hours = Number(match[1]);
  const minutes = Number(match[2]);
  if (!Number.isInteger(hours) || !Number.isInteger(minutes) || hours > 23 || minutes > 59) return null;
  return hours * 60 + minutes;
}

/** `90` → `1 h 30 min`; zero-level units are omitted. */
export function formatDuration(minutes) {
  const total = Number.isFinite(minutes) ? Math.max(0, Math.round(minutes)) : 0;
  const hours = Math.floor(total / 60);
  const rest = total % 60;
  if (hours > 0 && rest > 0) return `${hours} h ${rest} min`;
  if (hours > 0) return `${hours} h`;
  return `${rest} min`;
}

const TIME_ZONE_LABELS = {
  "America/Sao_Paulo": "Horário de Brasília",
  "America/Bahia": "Horário de Brasília",
  "America/Fortaleza": "Horário de Fortaleza",
  "America/Recife": "Horário de Recife",
  "America/Belem": "Horário de Belém",
  "America/Manaus": "Horário de Manaus",
  "America/Cuiaba": "Horário de Cuiabá",
  "America/Porto_Velho": "Horário de Porto Velho",
  "America/Rio_Branco": "Horário do Acre",
  "America/Noronha": "Horário de Noronha",
};

/** Plain words for a time zone; the IANA id only lives inside the details. */
export function timeZoneLabel(zone) {
  if (typeof zone !== "string" || zone.length === 0) return "Horário local";
  if (Object.hasOwn(TIME_ZONE_LABELS, zone)) return TIME_ZONE_LABELS[zone];
  if (zone === "UTC" || zone === "Etc/UTC") return "Horário UTC";
  return "Horário local";
}

function resolvedTimeZone() {
  try {
    const zone = Intl.DateTimeFormat().resolvedOptions().timeZone;
    if (typeof zone === "string" && zone.length > 0) return zone;
  } catch {
    // Fall back to UTC below.
  }
  return "UTC";
}

function learnerTimeZoneOf(view, handlers = {}) {
  const candidates = [view?.timeZone, handlers?.timeZone, view?.routine?.timeZone];
  for (const candidate of candidates) {
    if (typeof candidate === "string" && candidate.length > 0) return candidate;
  }
  return resolvedTimeZone();
}

function dateValue(value) {
  if (value instanceof Date) return Number.isNaN(value.getTime()) ? null : value;
  if (typeof value === "string" || typeof value === "number") {
    const parsed = new Date(value);
    return Number.isNaN(parsed.getTime()) ? null : parsed;
  }
  return null;
}

function dateKeyInZone(date, timeZone) {
  try {
    const parts = new Intl.DateTimeFormat("en-CA", {
      timeZone,
      year: "numeric",
      month: "2-digit",
      day: "2-digit",
    }).formatToParts(date);
    const values = {};
    for (const part of parts) {
      if (part.type !== "literal") values[part.type] = part.value;
    }
    if (values.year && values.month && values.day) return `${values.year}-${values.month}-${values.day}`;
  } catch {
    // Fall through to UTC.
  }
  return date.toISOString().slice(0, 10);
}

function clockText(totalMinutes) {
  const bounded = Math.max(0, Math.min(23 * 60 + 59, Math.round(totalMinutes)));
  return `${String(Math.floor(bounded / 60)).padStart(2, "0")}:${String(bounded % 60).padStart(2, "0")}`;
}

function normalizedClock(value, fallback) {
  const parsed = clockOf(value);
  if (parsed !== null) return clockText(parsed);
  const fallbackParsed = clockOf(fallback);
  return clockText(fallbackParsed ?? 19 * 60);
}

function commandOf(handlers) {
  return typeof handlers.onCommand === "function" ? handlers.onCommand : () => {};
}

/** S-201 — the folder token of a `/sync` command; one token even with spaces. */
function folderArgument(folder) {
  const value = typeof folder === "string" ? folder.trim() : "";
  if (value === "") return "";
  return /\s/u.test(value) ? ` "${value.replaceAll('"', '\\"')}"` : ` ${value}`;
}

/**
 * S-261/S-267 — the "Rotina" section as one row per weekday (Monday first): a
 * switch, one line per stored slot when the day is on, and the summed duration.
 * "Salvar rotina" sends the existing `/routine set`/`/routine clear` commands
 * for the days edited since the last save, keeping every line of the day.
 */
export function renderRoutineSection(view, container, documentRef, handlers = {}) {
  container.replaceChildren();
  const onCommand = commandOf(handlers);
  const days = new Map();
  if (view === null || typeof view !== "object") {
    container.append(ui.loading(documentRef, { label: "carregando rotina…" }));
    return { days, addException: () => null, save: () => [] };
  }

  const timeZone = typeof view.timeZone === "string" && view.timeZone.length > 0 ? view.timeZone : "UTC";
  const nowRef = dateValue(view.now) ?? dateValue(handlers.now) ?? new Date();
  const todayKey = dateKeyInZone(nowRef, timeZone);
  const given = Array.isArray(view.days) ? view.days.filter((day) => day !== null && typeof day === "object") : [];
  const listed = WEEK_DAYS.map((fallback) => {
    const match = given.find(
      (day) => day.key === fallback.key || (typeof day.key !== "string" && day.weekday === fallback.weekday),
    );
    return match === undefined ? { ...fallback, minutes: 0 } : { ...fallback, ...match };
  });

  const dirtyKeys = new Set();
  const unsavedNode = domElement(documentRef, "span", "routine-unsaved", "");
  unsavedNode.hidden = true;
  setAttributeSafe(unsavedNode, "hidden", "");
  const weeklyNode = domElement(documentRef, "p", "routine-weekly-total", "");
  const syncUnsaved = () => {
    if (dirtyKeys.size > 0) {
      unsavedNode.textContent = "alterações não salvas";
      unsavedNode.hidden = false;
      removeAttributeSafe(unsavedNode, "hidden");
    } else {
      unsavedNode.textContent = "";
      unsavedNode.hidden = true;
      setAttributeSafe(unsavedNode, "hidden", "");
    }
  };
  const markDirty = () => syncUnsaved();

  const entries = [];
  const minutesOfSlot = (slot) => {
    const start = clockOf(slot?.start);
    const end = clockOf(slot?.end);
    if (start === null || end === null || end <= start) return 0;
    return end - start;
  };
  const minutesOfState = (state) => {
    if (!state.on) return 0;
    return state.slots.reduce((sum, slot) => sum + minutesOfSlot(slot), 0);
  };
  const updateWeekly = (override) => {
    const total =
      override !== undefined ? override : entries.reduce((sum, entry) => sum + minutesOfState(entry.state), 0);
    weeklyNode.textContent = total > 0 ? `${formatDuration(total)} por semana` : "Nenhum horário definido";
    return total;
  };
  const slotErrors = (state) => {
    const errors = state.slots.map(() => "");
    const valid = [];
    state.slots.forEach((slot, index) => {
      const start = clockOf(slot.start);
      const end = clockOf(slot.end);
      if (start === null || end === null || end <= start) {
        errors[index] = "O fim vem antes do início";
        return;
      }
      valid.push({ index, start, end });
    });
    for (let left = 0; left < valid.length; left += 1) {
      for (let right = left + 1; right < valid.length; right += 1) {
        const first = valid[left];
        const second = valid[right];
        if (first === undefined || second === undefined) continue;
        if (first.start < second.end && second.start < first.end) {
          if (errors[first.index].length === 0) errors[first.index] = "Horários se sobrepõem";
          if (errors[second.index].length === 0) errors[second.index] = "Horários se sobrepõem";
        }
      }
    }
    return errors;
  };
  const paintSlotErrors = (state, errors) => {
    state.slotInputs.forEach((slotView, index) => {
      const message = errors[index] ?? "";
      slotView.errorNode.textContent = message;
      slotView.errorNode.hidden = message.length === 0;
      if (message.length === 0) setAttributeSafe(slotView.errorNode, "hidden", "");
      else removeAttributeSafe(slotView.errorNode, "hidden");
    });
  };

  const addSlot = (entry) => {
    const { state, key } = entry;
    const lastEnd = normalizedClock(state.slots.at(-1)?.end, "19:00");
    const nextStart = addMinutes(lastEnd, 60) ?? "23:59";
    const nextEnd = addMinutes(nextStart, 60) ?? "23:59";
    state.slots.push({ start: nextStart, end: nextEnd });
    dirtyKeys.add(key);
    paintDay(entry);
    markDirty();
    updateWeekly();
  };
  const removeSlot = (entry, index) => {
    const { state, key } = entry;
    state.slots.splice(index, 1);
    if (state.slots.length === 0) state.on = false;
    dirtyKeys.add(key);
    paintDay(entry);
    markDirty();
    updateWeekly();
  };

  const paintDay = (entry) => {
    const { state, row, fields, duration, key } = entry;
    row.className = state.on ? "routine-day" : "routine-day routine-day--off";
    if (state.switchInput !== null) state.switchInput.checked = state.on;
    fields.replaceChildren();
    state.slotInputs = [];
    if (state.on) {
      if (state.slots.length === 0) state.slots = [{ start: "19:00", end: "20:00" }];
      state.slots.forEach((slot, index) => {
        const slotNode = domElement(documentRef, "div", "routine-slot");
        const startInput = markCommand(
          ui.input(documentRef, {
            type: "time",
            className: "input routine-start routine-time",
            value: slot.start,
          }),
          "routine set",
        );
        const endInput = markCommand(
          ui.input(documentRef, {
            type: "time",
            className: "input routine-end routine-time",
            value: slot.end,
          }),
          "routine set",
        );
        const errorNode = domElement(documentRef, "span", "routine-slot-error", "");
        errorNode.hidden = true;
        setAttributeSafe(errorNode, "hidden", "");
        const onTime = () => {
          slot.start = startInput.value;
          slot.end = endInput.value;
          dirtyKeys.add(key);
          paintSlotErrors(state, slotErrors(state));
          duration.textContent = formatDuration(minutesOfState(state));
          markDirty();
          updateWeekly();
        };
        startInput.addEventListener("input", onTime);
        startInput.addEventListener("change", onTime);
        endInput.addEventListener("input", onTime);
        endInput.addEventListener("change", onTime);
        const removeButton = ui.button(documentRef, {
          label: "Remover",
          kind: "quiet",
          className: "routine-remove-slot",
          onClick: () => removeSlot(entry, index),
        });
        slotNode.append(
          ui.field(documentRef, { label: "Início", control: startInput, className: "routine-start-field" }),
          ui.field(documentRef, { label: "Fim", control: endInput, className: "routine-end-field" }),
          removeButton,
          errorNode,
        );
        fields.append(slotNode);
        state.slotInputs.push({ startInput, endInput, errorNode });
      });
      fields.append(
        ui.button(documentRef, {
          label: "Adicionar horário",
          className: "routine-add-slot",
          onClick: () => addSlot(entry),
        }),
      );
    }
    duration.textContent = state.on ? formatDuration(minutesOfState(state)) : "";
    paintSlotErrors(state, state.on ? slotErrors(state) : []);
  };

  const grid = domElement(documentRef, "div", "routine-grid");
  for (const day of listed) {
    if (day === null || typeof day !== "object") continue;
    const fallback = WEEK_DAYS.find((entry) => entry.weekday === day.weekday) ?? WEEK_DAYS[0];
    const key = typeof day.key === "string" && day.key.length > 0 ? day.key : fallback.key;
    const minutesValue = typeof day.minutes === "number" && Number.isFinite(day.minutes) ? day.minutes : 0;
    const rawSlots = Array.isArray(day.slots)
      ? day.slots.filter((slot) => slot !== null && typeof slot === "object")
      : [];
    const on = minutesValue > 0 || rawSlots.length > 0;
    const start = normalizedClock(typeof day.start === "string" ? day.start : rawSlots[0]?.start, "19:00");
    const derivedEnd = addMinutes(start, minutesValue > 0 ? minutesValue : 60) ?? "20:00";
    const end = normalizedClock(typeof day.end === "string" ? day.end : rawSlots.at(-1)?.end, derivedEnd);
    let slots = rawSlots.map((slot, index) => ({
      start: normalizedClock(slot.start, index === 0 ? start : "19:00"),
      end: normalizedClock(slot.end, index === 0 ? end : "20:00"),
    }));
    if (slots.length === 0 && minutesValue > 0) slots = [{ start, end }];
    const pauseSource = [day.breakMinutes, ...rawSlots.map((slot) => slot.breakMinutes)].find(
      (value) => typeof value === "number" && Number.isFinite(value),
    );
    const pause = pauseSource === undefined ? null : Math.max(0, Math.round(pauseSource));
    const label = typeof day.label === "string" && day.label.length > 0 ? day.label : fallback.label;
    const row = domElement(documentRef, "div", on ? "routine-day" : "routine-day routine-day--off");
    const labelNode = domElement(documentRef, "span", "routine-day-label", label);
    const state = { on, slots, pause, slotInputs: [], switchInput: null };
    const switchRow = ui.switchControl(documentRef, {
      label: "estudo neste dia",
      className: "routine-day-switch",
      inputClassName: "toggle-input routine-day-switch-input",
      checked: on,
      onChange: (checked) => {
        state.on = checked === true;
        if (state.on && state.slots.length === 0) state.slots.push({ start: "19:00", end: "20:00" });
        dirtyKeys.add(key);
        paintDay(entry);
        markDirty();
        updateWeekly();
      },
    });
    state.switchInput = switchRow.control;
    const fields = domElement(documentRef, "div", "routine-day-fields");
    const duration = domElement(documentRef, "span", "routine-day-duration", "");
    const entry = {
      key,
      row,
      labelNode,
      fields,
      duration,
      state,
      switchControl: switchRow,
    };
    row.append(labelNode, switchRow, fields, duration);
    paintDay(entry);
    grid.append(row);
    entries.push(entry);
    days.set(key, {
      row,
      get startInput() {
        return state.slotInputs[0]?.startInput ?? null;
      },
      get endInput() {
        return state.slotInputs[0]?.endInput ?? null;
      },
      get switchInput() {
        return state.switchInput;
      },
      get minutesInput() {
        return state.slotInputs[0]?.startInput ?? null;
      },
      get slotInputs() {
        return state.slotInputs.map((slotView) => ({
          startInput: slotView.startInput,
          endInput: slotView.endInput,
        }));
      },
      save: () => {
        const commands = saveSelected([entry]);
        return commands[0] ?? null;
      },
    });
  }

  const saveEntries = (selected) => {
    const commands = [];
    for (const entry of selected) {
      if (!dirtyKeys.has(entry.key)) continue;
      if (!entry.state.on) {
        commands.push(`/routine clear ${entry.key}`);
        dirtyKeys.delete(entry.key);
        continue;
      }
      const errors = slotErrors(entry.state);
      paintSlotErrors(entry.state, errors);
      if (errors.some((message) => message.length > 0)) continue;
      const ordered = [...entry.state.slots]
        .map((slot) => ({
          start: clockText(clockOf(slot.start) ?? 19 * 60),
          end: clockText(clockOf(slot.end) ?? 20 * 60),
        }))
        .sort((left, right) => (clockOf(left.start) ?? 0) - (clockOf(right.start) ?? 0));
      if (ordered.length === 0) continue;
      const ranges = ordered.map((slot) => `${slot.start}-${slot.end}`).join(",");
      const pause = entry.state.pause === null ? "" : ` --pausa ${entry.state.pause}`;
      commands.push(`/routine set ${entry.key} ${ranges}${pause}`);
      dirtyKeys.delete(entry.key);
    }
    for (const command of commands) onCommand(command);
    return commands;
  };
  const saveSelected = (selected) => {
    const commands = saveEntries(selected);
    syncUnsaved();
    return commands;
  };

  updateWeekly(
    typeof view.weeklyMinutes === "number" && Number.isFinite(view.weeklyMinutes)
      ? view.weeklyMinutes
      : entries.reduce((sum, entry) => sum + minutesOfState(entry.state), 0),
  );
  container.append(grid);

  const copyButton = markCommand(
    ui.button(documentRef, {
      label: "Copiar para os dias úteis",
      className: "routine-copy-weekdays",
      onClick: () => {
        const source = entries.find((entry) => entry.key === "seg") ?? entries[0];
        if (source === undefined) return;
        const weekdays = new Set(["seg", "ter", "qua", "qui", "sex"]);
        for (const entry of entries) {
          if (!weekdays.has(entry.key) || entry === source) continue;
          entry.state.on = source.state.on;
          entry.state.slots = source.state.slots.map((slot) => ({ ...slot }));
          entry.state.pause = source.state.pause;
          if (entry.state.on && entry.state.slots.length === 0) {
            entry.state.slots.push({ start: "19:00", end: "20:00" });
          }
          if (entry.state.switchInput !== null) entry.state.switchInput.checked = entry.state.on;
          dirtyKeys.add(entry.key);
          paintDay(entry);
        }
        markDirty();
        updateWeekly();
      },
    }),
    "routine set",
  );

  const footer = domElement(documentRef, "div", "routine-footer");
  const timeZoneRow = domElement(documentRef, "div", "routine-timezone-row");
  const plainZone = timeZoneLabel(timeZone);
  timeZoneRow.append(
    domElement(documentRef, "span", "routine-timezone-label", "Fuso horário"),
    domElement(documentRef, "span", "routine-timezone-value", plainZone),
  );
  const timeZoneDetails = domElement(documentRef, "details", "routine-timezone-details technical");
  timeZoneDetails.open = false;
  timeZoneDetails.append(
    domElement(documentRef, "summary", "routine-timezone-summary", "Detalhes do fuso horário"),
    domElement(documentRef, "p", "area-note", `${plainZone} (${timeZone})`),
  );
  timeZoneRow.append(timeZoneDetails);
  footer.append(copyButton, weeklyNode, timeZoneRow, unsavedNode);

  const saveButton = markCommand(
    ui.button(documentRef, {
      label: "Salvar rotina",
      kind: "primary",
      className: "routine-save",
      onClick: () => {
        const commands = saveSelected(entries);
        return commands;
      },
    }),
    "routine",
  );
  footer.append(saveButton);
  container.append(footer);

  const futureExceptions = (Array.isArray(view.exceptions) ? view.exceptions : []).filter((entry) => {
    if (entry === null || typeof entry !== "object") return false;
    const date = typeof entry.date === "string" ? entry.date : "";
    if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) return false;
    return date >= todayKey;
  });
  if (futureExceptions.length > 0) {
    container.append(domElement(documentRef, "h3", "config-subheading routine-exceptions-title", "Exceções"));
    const exceptions = domElement(documentRef, "ul", "rule-list routine-exceptions");
    for (const entry of futureExceptions) {
      const text = typeof entry.text === "string" ? entry.text : "—";
      exceptions.append(
        domElement(
          documentRef,
          "li",
          "routine-exception-line",
          `${formatDateText(String(entry.date ?? ""))} · ${text}`,
        ),
      );
    }
    container.append(exceptions);
  }

  const form = domElement(documentRef, "div", "routine-exception-form");
  const dateInput = ui.input(documentRef, { type: "date", className: "input exception-date" });
  const exceptionStart = ui.input(documentRef, {
    type: "text",
    className: "input exception-start",
    value: "19:00",
  });
  const exceptionMinutes = ui.input(documentRef, {
    type: "number",
    className: "input exception-minutes",
    min: 0,
    step: 5,
    value: "60",
  });
  const addButton = markCommand(
    ui.button(documentRef, { label: "Adicionar exceção", className: "exception-add" }),
    "routine exception",
  );

  const addException = () => {
    const date = String(dateInput.value ?? "").trim();
    if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) return null;
    const minutes = Math.max(0, Math.round(Number(exceptionMinutes.value)));
    if (!Number.isFinite(minutes)) return null;
    if (minutes <= 0) {
      onCommand(`/routine exception ${date} none`);
      return `/routine exception ${date} none`;
    }
    const start = clockOf(exceptionStart.value) ?? clockOf("19:00");
    const formatted = `${String(Math.floor(start / 60)).padStart(2, "0")}:${String(start % 60).padStart(2, "0")}`;
    const command = `/routine exception ${date} ${formatted}-${addMinutes(formatted, minutes)}`;
    onCommand(command);
    return command;
  };

  addButton.addEventListener("click", addException);
  form.append(
    ui.field(documentRef, { label: "Data", control: dateInput }),
    ui.field(documentRef, { label: "Início", control: exceptionStart }),
    ui.field(documentRef, { label: "Minutos", control: exceptionMinutes }),
    addButton,
  );
  container.append(form);

  const save = () => saveSelected(entries);
  return { days, addException, save };
}

/** S-261 — one plain label per BackupReason; an unknown reason falls back. */
export const BACKUP_REASON_LABELS = Object.freeze({
  manual: "Feito por você",
  "pre-migration": "Antes de atualizar o banco",
  "pre-repair": "Antes de um reparo",
  "pre-restore": "Antes de restaurar",
  "pre-profile-move": "Antes de mudar o perfil",
  "pre-sync": "Antes de sincronizar",
});

export function backupReasonLabel(reason) {
  return typeof reason === "string" && Object.hasOwn(BACKUP_REASON_LABELS, reason)
    ? BACKUP_REASON_LABELS[reason]
    : "Cópia de segurança";
}

const BACKUP_KIND_LABELS = {
  learner: "Seu progresso",
  evidence: "Seus materiais",
};

export function backupKindLabel(kind) {
  return typeof kind === "string" && Object.hasOwn(BACKUP_KIND_LABELS, kind)
    ? BACKUP_KIND_LABELS[kind]
    : "Cópia de segurança";
}

function relativeDayHeading(iso, nowRef, timeZone) {
  const raw = ui.formatRelativeDay(iso, nowRef, timeZone);
  if (raw === "hoje") return "Hoje";
  if (raw === "ontem") return "Ontem";
  if (raw === "anteontem") return "Anteontem";
  return raw;
}

/**
 * S-261 — backups grouped by relative day. Each backup is one `actionRow`
 * with the time and plain reason as title, the kind and size in KB as meta,
 * and the technical details hidden until "Mostrar arquivo". A restore is sent
 * only after the in-page confirmation.
 */
export function renderBackupsSection(view, container, documentRef, handlers = {}) {
  container.replaceChildren();
  const onCommand = commandOf(handlers);
  if (view === null || typeof view !== "object") {
    container.append(ui.loading(documentRef, { label: "carregando backups…" }));
    return { records: [], restore: () => null, confirm: () => null };
  }

  const records = Array.isArray(view.records) ? view.records : [];
  const folder = typeof view.folder === "string" ? view.folder : "—";
  const nowRef = dateValue(view.now) ?? dateValue(handlers.now) ?? new Date();
  const timeZone = learnerTimeZoneOf(view, handlers);
  container.append(
    domElement(
      documentRef,
      "p",
      "area-note backup-folder-note",
      "Os backups ficam na pasta de dados deste computador.",
    ),
  );

  const toolbar = domElement(documentRef, "div", "backup-toolbar button-group");
  const backupButton = markCommand(
    ui.button(documentRef, {
      label: "Fazer backup agora",
      kind: "primary",
      className: "backup-now",
      onClick: () => onCommand("/backup"),
    }),
    "backup",
  );
  const folderButton = ui.button(documentRef, { label: "Trocar pasta", className: "backup-folder" });
  const folderNote = domElement(documentRef, "p", "area-note", "");
  folderButton.addEventListener("click", () => {
    folderNote.textContent =
      "Para trocar a pasta, feche o Learning_OS e abra de novo com LEARNING_OS_DATA_DIR apontando " +
      "para a nova pasta; esta página não move os dados.";
  });
  toolbar.append(backupButton, folderButton);
  const backupsTechnical = domElement(documentRef, "details", "config-technical backup-technical");
  backupsTechnical.open = false;
  backupsTechnical.append(
    domElement(documentRef, "summary", "config-technical__summary", "Detalhes técnicos"),
    domElement(documentRef, "p", "area-note backup-folder-path", `pasta de dados: ${folder}`),
  );
  // The list is on the page; the command map still reaches the same player
  // through a hidden compatibility control, never a visible command button.
  const legacyList = markCommand(domElement(documentRef, "span", "backup-compat-command", ""), "backup list");
  legacyList.hidden = true;
  setAttributeSafe(legacyList, "hidden", "");
  legacyList.addEventListener("click", () => onCommand("/backup list"));
  container.append(toolbar, folderNote, backupsTechnical, legacyList);

  const last = view.last;
  let lastText = "último backup: nenhum";
  if (last !== null && last !== undefined && typeof last === "object") {
    const createdAt = String(last.createdAt ?? "");
    const day = ui.formatRelativeDay(createdAt, nowRef, timeZone);
    const time = ui.formatTime(createdAt, timeZone);
    const reason = backupReasonLabel(last.reason);
    const kind = backupKindLabel(last.kind);
    const size = ui.formatBytes(last.bytes);
    const when = time.length > 0 ? `${day || "data desconhecida"} às ${time}` : day || "data desconhecida";
    lastText = `último backup: ${when} — ${reason} · ${kind} · ${size}`;
  }
  container.append(domElement(documentRef, "p", "backup-last", lastText));

  const groupsRoot = domElement(documentRef, "div", "backup-groups");
  const rows = new Map();
  const boxes = new Map();
  const allRecords = [...records].filter((record) => record !== null && typeof record === "object");
  allRecords.sort((left, right) => String(right.createdAt ?? "").localeCompare(String(left.createdAt ?? "")));

  const confirm = (backupId) => {
    const command = `/backup restore ${backupId}`;
    onCommand(command);
    const box = boxes.get(backupId);
    if (box !== undefined && typeof box.remove === "function") box.remove();
    boxes.delete(backupId);
    return command;
  };

  const restore = (backupId) => {
    const record = allRecords.find((entry) => entry.backupId === backupId);
    const row = rows.get(backupId);
    if (record === undefined || row === undefined) return null;
    const previous = boxes.get(backupId);
    if (previous !== undefined && typeof previous.remove === "function") previous.remove();
    const createdAt = String(record.createdAt ?? "");
    const day = ui.formatRelativeDay(createdAt, nowRef, timeZone) || "data desconhecida";
    const time = ui.formatTime(createdAt, timeZone) || "—";
    const box = domElement(documentRef, "div", "backup-confirm");
    box.append(
      domElement(
        documentRef,
        "p",
        "area-note",
        `Restaurar o backup de ${day} às ${time}? Antes, o estado atual vira um backup 'Antes de restaurar', para você poder voltar.`,
      ),
    );
    const yes = markCommand(
      ui.button(documentRef, {
        label: "Restaurar",
        className: "backup-confirm-yes",
        onClick: () => confirm(backupId),
      }),
      "backup restore",
    );
    const no = ui.button(documentRef, {
      label: "Cancelar",
      className: "backup-confirm-no",
      onClick: () => {
        if (typeof box.remove === "function") box.remove();
        boxes.delete(backupId);
      },
    });
    box.append(yes, no);
    boxes.set(backupId, box);
    row.append(box);
    return box;
  };

  const groups = new Map();
  for (const record of allRecords) {
    const createdAt = String(record.createdAt ?? "");
    const heading = relativeDayHeading(createdAt, nowRef, timeZone) || "Sem data";
    const dateKey = ui.formatRelativeDay(createdAt, nowRef, timeZone) || heading;
    let group = groups.get(dateKey);
    if (group === undefined) {
      const section = domElement(documentRef, "section", "backup-day");
      section.append(domElement(documentRef, "h3", "backup-day__title", heading));
      const list = domElement(documentRef, "div", "rule-list backup-list");
      section.append(list);
      group = { section, list };
      groups.set(dateKey, group);
      groupsRoot.append(section);
    }

    const time = ui.formatTime(createdAt, timeZone);
    const title = time.length > 0 ? `${time} — ${backupReasonLabel(record.reason)}` : backupReasonLabel(record.reason);
    const meta = `${backupKindLabel(record.kind)} · ${ui.formatBytes(record.bytes)}`;
    const fileLine = domElement(documentRef, "code", "backup-file technical", "");
    fileLine.hidden = true;
    setAttributeSafe(fileLine, "hidden", "");
    const revealFile = () => {
      const file = typeof record.file === "string" && record.file.length > 0 ? record.file : record.backupId;
      fileLine.textContent = `${record.backupId} · ${file} · ${record.bytes} bytes · ${record.reason}`;
      fileLine.hidden = false;
      removeAttributeSafe(fileLine, "hidden");
      return fileLine;
    };
    const restoreButton = markCommand(
      ui.button(documentRef, {
        label: "Restaurar",
        className: "backup-restore",
        onClick: () => restore(record.backupId),
      }),
      "backup restore",
    );
    const menu = ui.overflowMenu(documentRef, {
      label: "Mais ações",
      items: [
        {
          label: "Verificar",
          onClick: () => onCommand(`/backup verify ${record.backupId}`),
        },
        { label: "Mostrar arquivo", onClick: revealFile },
      ],
    });
    const menuItems = findNodesByClass(menu, "overflow-menu__item");
    for (const item of menuItems) {
      if (item.textContent.trim() === "Verificar") markCommand(item, "backup verify");
    }
    const row = ui.actionRow(documentRef, { title, meta, actions: [restoreButton, menu] });
    row.className = "action-row backup-record";
    const textBox = findNodeByClass(row, "action-row__text");
    if (textBox !== null) textBox.append(fileLine);
    rows.set(record.backupId, row);
    group.list.append(row);
  }
  container.append(groupsRoot);

  return { records, restore, confirm, revealFile: (backupId) => rows.get(backupId) ?? null };
}

/**
 * S-165 — "Dois computadores": this device, the saved folder, "Exportar ao
 * sair", the last sync, the `/sync status` state and the two existing commands.
 * The folder and the checkbox are saved in the S-62 settings table through the
 * `save` handler; every other button is a command like the other sections.
 */
export function renderSyncSection(view, container, documentRef, handlers = {}) {
  container.replaceChildren();
  const onCommand = commandOf(handlers);
  const note = domElement(documentRef, "p", "area-note", "");
  if (view === null || typeof view !== "object") {
    container.append(ui.loading(documentRef, { label: "carregando dois computadores…" }));
    return { folderInput: null, autoExportInput: null, save: () => null };
  }

  const device =
    typeof view.deviceName === "string" && view.deviceName.length > 0 ? view.deviceName : "este computador";
  const folder = typeof view.folder === "string" ? view.folder : "";
  const autoExport = view.autoExport === true;

  container.append(domElement(documentRef, "p", "area-note", `este computador: ${device}`));
  container.append(
    domElement(
      documentRef,
      "p",
      "area-note",
      `último sync: ${typeof view.lastSync === "string" && view.lastSync.length > 0 ? formatDateText(view.lastSync) : "nunca"}`,
    ),
  );
  container.append(
    domElement(
      documentRef,
      "p",
      "sync-status",
      `estado: ${typeof view.statusText === "string" ? view.statusText : "—"}`,
    ),
  );

  const folderInput = ui.input(documentRef, {
    type: "text",
    className: "input sync-folder",
    placeholder: "por exemplo, uma pasta do OneDrive ou do Google Drive",
    value: folder,
  });
  container.append(ui.field(documentRef, { label: "Pasta sincronizada", control: folderInput }));

  const autoExportInput = ui.switchControl(documentRef, {
    label: "Exportar ao sair",
    className: "toggle sync-auto-export",
    inputClassName: "toggle-input",
    checked: autoExport,
  });
  container.append(autoExportInput);

  const toolbar = domElement(documentRef, "div", "sync-toolbar button-group");
  const saveButton = ui.button(documentRef, { label: "Salvar", className: "sync-save" });
  const save = () => {
    const settings = {
      folder: String(folderInput.value ?? "").trim(),
      autoExport: autoExportInput.control.checked === true,
    };
    if (typeof handlers.save !== "function") {
      note.textContent = "Não salvei a pasta. Tente de novo.";
      return null;
    }
    try {
      const result = handlers.save(settings);
      if (result !== null && typeof result === "object" && typeof result.then === "function") {
        result.catch((error) => {
          note.textContent = noticeFormat.clientErrorNotice("Não consegui salvar a pasta. Tente de novo.", error);
        });
      }
      note.textContent = "Pasta e exportação ao sair salvas.";
      return settings;
    } catch (error) {
      note.textContent = noticeFormat.clientErrorNotice("Não consegui salvar a pasta. Tente de novo.", error);
      return null;
    }
  };
  saveButton.addEventListener("click", save);
  toolbar.append(saveButton);

  const actions = Array.isArray(view.actions) ? view.actions : [];
  for (const action of actions) {
    if (action === null || typeof action !== "object" || typeof action.command !== "string") continue;
    const button = markCommand(
      ui.button(documentRef, {
        label: action.label,
        className: "sync-action",
        onClick: () => onCommand(action.command),
      }),
      commandFamily(action.command),
    );
    toolbar.append(button);
  }

  /** S-201 — the conflict dialog: both sides, then `/sync import --keep local|remote`. */
  let conflictDialog = null;
  const closeConflict = () => {
    if (conflictDialog !== null && typeof conflictDialog.remove === "function") conflictDialog.remove();
    conflictDialog = null;
  };
  const chooseConflict = (command) => {
    closeConflict();
    onCommand(command);
    return command;
  };
  const conflictCommand = (keep) => `/sync import${folderArgument(folder)} --keep ${keep}`;
  const conflict = view.conflict !== null && typeof view.conflict === "object" ? view.conflict : null;
  const openConflict = () => {
    if (conflict === null) {
      note.textContent = "nenhum conflito agora: nada a resolver.";
      return null;
    }
    closeConflict();
    const local = conflict.local !== null && typeof conflict.local === "object" ? conflict.local : {};
    const remote = conflict.remote !== null && typeof conflict.remote === "object" ? conflict.remote : {};
    const card = ui.card(documentRef, {
      title: "Conflito: os dois computadores mudaram",
      className: "sync-conflict-dialog",
    });
    setAttributeSafe(card, "role", "dialog");
    setAttributeSafe(card, "aria-modal", "true");
    card.append(
      domElement(
        documentRef,
        "p",
        "area-note sync-conflict-local",
        `Este computador (${String(local.deviceName ?? device)}): ${Number(local.sessions ?? 0)} sessões · última atividade ${typeof local.at === "string" && local.at.length > 0 ? formatDateText(local.at) : "nunca"}.`,
      ),
      domElement(
        documentRef,
        "p",
        "area-note sync-conflict-remote",
        `Outro computador (${String(remote.deviceName ?? "o outro")}): ${Number(remote.sessions ?? 0)} sessões · pacote de ${typeof remote.at === "string" && remote.at.length > 0 ? formatDateText(remote.at) : "data desconhecida"}.`,
      ),
    );
    const keepLocal = markCommand(
      ui.button(documentRef, {
        label: "Manter este computador",
        kind: "primary",
        className: "sync-conflict-keep-local",
        onClick: () => chooseConflict(conflictCommand("local")),
      }),
      "sync import",
    );
    const keepRemote = markCommand(
      ui.button(documentRef, {
        label: "Trazer o outro computador",
        kind: "secondary",
        className: "sync-conflict-keep-remote",
        onClick: () => chooseConflict(conflictCommand("remote")),
      }),
      "sync import",
    );
    const cancel = ui.button(documentRef, {
      label: "Cancelar",
      className: "sync-conflict-cancel",
      onClick: () => closeConflict(),
    });
    card.append(keepLocal, keepRemote, cancel);
    conflictDialog = card;
    container.append(card);
    return card;
  };

  const statusButton = markCommand(
    ui.button(documentRef, {
      label: "Ver estado do sync",
      className: "sync-status-refresh",
      onClick: () => onCommand("/sync status"),
    }),
    "sync status",
  );
  const conflictButton = markCommand(
    ui.button(documentRef, {
      label: "Resolver o conflito",
      className: "sync-conflict-open",
      onClick: () => openConflict(),
    }),
    "sync import",
  );
  conflictButton.disabled = view.status !== "conflict";
  toolbar.append(statusButton, conflictButton);
  container.append(toolbar, note);

  if (typeof view.error === "string" && view.error.length > 0) {
    container.append(domElement(documentRef, "p", "area-note toast error", view.error));
  }

  return {
    folderInput,
    autoExportInput: autoExportInput.control,
    save,
    openConflict,
    chooseConflict,
  };
}

/** "Perfis": the list, "Usar este" (`/profile <nome>`) and "Criar perfil". */
export function renderProfilesSection(view, container, documentRef, handlers = {}) {
  container.replaceChildren();
  const onCommand = commandOf(handlers);
  if (view === null || typeof view !== "object") {
    container.append(ui.loading(documentRef, { label: "carregando perfis…" }));
    return { profiles: [], switchTo: () => null, create: () => null };
  }

  const profiles = Array.isArray(view.profiles) ? view.profiles : [];
  const list = domElement(documentRef, "ul", "rule-list profile-list");
  for (const profile of profiles) {
    if (profile === null || typeof profile !== "object") continue;
    const name = String(profile.name ?? "");
    if (name.length === 0) continue;
    const row = domElement(documentRef, "li", "profile-row");
    row.append(domElement(documentRef, "strong", "profile-name", name));
    if (profile.active === true) {
      row.append(domElement(documentRef, "span", "profile-active", "ativo"));
    } else {
      const use = markCommand(
        ui.button(documentRef, {
          label: "Usar este",
          className: "profile-use",
          onClick: () => onCommand(`/profile ${name}`),
        }),
        "profile",
      );
      row.append(use);
    }
    list.append(row);
  }
  container.append(list);

  const form = domElement(documentRef, "div", "profile-form");
  const nameInput = ui.input(documentRef, { type: "text", className: "profile-new", placeholder: "nome" });
  const createButton = markCommand(
    ui.button(documentRef, { label: "Criar perfil", className: "profile-create" }),
    "profile",
  );
  const note = domElement(documentRef, "p", "area-note", "");
  const create = () => {
    const name = String(nameInput.value ?? "")
      .trim()
      .toLowerCase();
    if (!/^[a-z0-9][a-z0-9-]{0,31}$/.test(name)) {
      note.textContent = "Use letras minúsculas, números e hífen (até 32).";
      return null;
    }
    onCommand(`/profile ${name}`);
    return `/profile ${name}`;
  };
  createButton.addEventListener("click", create);
  form.append(ui.field(documentRef, { label: "Nome do perfil", control: nameInput }), createButton);
  container.append(form, note);

  return {
    profiles,
    switchTo: (name) => {
      const command = `/profile ${name}`;
      onCommand(command);
      return command;
    },
    create,
  };
}

/**
 * S-261 — "Orçamento": each limit is an `actionRow` with its value in decimal
 * comma and an "Alterar" action that opens the inline field. Only session and
 * month have a harness limit (`src/core/budget.ts`); the day amount is spend,
 * never a limit, so no field sends a `/budget set day` the command would refuse.
 */
export function renderBudgetSection(view, container, documentRef, handlers = {}) {
  container.replaceChildren();
  const onCommand = commandOf(handlers);
  const limits =
    view !== null && typeof view === "object" && view.limits !== null && typeof view.limits === "object"
      ? view.limits
      : { sessionUsd: 0.5, monthUsd: 10 };
  const defaults =
    view !== null && typeof view === "object" && view.defaults !== null && typeof view.defaults === "object"
      ? view.defaults
      : { sessionUsd: 0.5, monthUsd: 10 };
  const usage =
    view !== null && typeof view === "object" && view.usage !== null && typeof view.usage === "object"
      ? view.usage
      : { sessionUsd: 0, dayUsd: 0, monthUsd: 0 };

  const definitions = [
    {
      key: "session",
      label: "Limite por sessão",
      value: limits.sessionUsd ?? defaults.sessionUsd,
      inputClass: "input budget-session",
      step: 0.05,
    },
    {
      key: "month",
      label: "Limite por mês",
      value: limits.monthUsd ?? defaults.monthUsd,
      inputClass: "input budget-month",
      step: 1,
    },
  ];
  const inputs = new Map();
  const limitList = domElement(documentRef, "div", "budget-limits");
  for (const definition of definitions) {
    const number = Number(definition.value);
    const input = ui.input(documentRef, {
      type: "number",
      className: definition.inputClass,
      step: definition.step,
      min: 0,
      value: String(definition.value),
    });
    inputs.set(definition.key, input);
    const editor = domElement(documentRef, "div", "budget-limit-editor");
    editor.hidden = true;
    setAttributeSafe(editor, "hidden", "");
    const saveOne = () => {
      const raw = String(input.value ?? "")
        .trim()
        .replace(",", ".");
      const parsed = Number(raw);
      if (!Number.isFinite(parsed) || parsed < 0) return null;
      const command = `/budget set ${definition.key} ${parsed}`;
      onCommand(command);
      input.value = String(parsed);
      const valueNode = findNodeByClass(row, "action-row__value");
      if (valueNode !== null) valueNode.textContent = `US$ ${usd(parsed)}`;
      editor.hidden = true;
      setAttributeSafe(editor, "hidden", "");
      return command;
    };
    const saveButton = markCommand(
      ui.button(documentRef, { label: "Salvar", className: "budget-limit-save", onClick: saveOne }),
      "budget set",
    );
    const cancelButton = ui.button(documentRef, {
      label: "Cancelar",
      className: "budget-limit-cancel",
      onClick: () => {
        editor.hidden = true;
        setAttributeSafe(editor, "hidden", "");
      },
    });
    editor.append(
      ui.field(documentRef, { label: `${definition.label} (US$)`, control: input }),
      saveButton,
      cancelButton,
    );
    const alterButton = markCommand(
      ui.button(documentRef, {
        label: "Alterar",
        className: "budget-limit-alter",
        onClick: () => {
          editor.hidden = false;
          removeAttributeSafe(editor, "hidden");
          if (typeof input.focus === "function") input.focus();
        },
      }),
      "budget",
    );
    const row = ui.actionRow(documentRef, {
      title: definition.label,
      value: `US$ ${usd(Number.isFinite(number) ? number : 0)}`,
      actions: [alterButton],
    });
    row.className = "action-row budget-limit-row";
    const wrapper = domElement(documentRef, "div", "budget-limit");
    wrapper.append(row, editor);
    limitList.append(wrapper);
  }
  container.append(limitList);
  container.append(
    domElement(
      documentRef,
      "p",
      "area-note budget-usage",
      `gasto: sessão US$ ${usd(usage.sessionUsd)} · hoje US$ ${usd(usage.dayUsd)} · mês US$ ${usd(usage.monthUsd)}`,
    ),
  );
  const monthLimit = Number(limits.monthUsd ?? defaults.monthUsd);
  const monthSpent = Number(usage.monthUsd);
  container.append(
    ui.progressBar(documentRef, {
      className: "budget-spending",
      label: "Gasto do mês",
      value: Number.isFinite(monthLimit) && monthLimit > 0 && Number.isFinite(monthSpent) ? monthSpent / monthLimit : 0,
      detail: `US$ ${usd(monthSpent)} de US$ ${usd(monthLimit)} no mês`,
    }),
  );
  container.append(
    domElement(
      documentRef,
      "p",
      "area-note",
      `padrão: sessão US$ ${usd(defaults.sessionUsd)} · mês US$ ${usd(defaults.monthUsd)}`,
    ),
  );

  const sessionInput = inputs.get("session");
  const monthInput = inputs.get("month");
  const save = () => {
    const commands = [];
    for (const definition of definitions) {
      const input = inputs.get(definition.key);
      const parsed = Number(
        String(input?.value ?? "")
          .trim()
          .replace(",", "."),
      );
      if (Number.isFinite(parsed) && parsed >= 0) {
        commands.push(`/budget set ${definition.key} ${parsed}`);
      }
    }
    for (const command of commands) onCommand(command);
    return commands;
  };
  return { sessionInput, monthInput, save };
}

/** `0.5` → `0,50`; the learner's decimal comma, two places. */
function usd(value) {
  const number = Number(value);
  return Number.isFinite(number) ? formatUsd(number) : "—";
}

/** "Aparência": claro, escuro or igual ao sistema, as the V3.7 segmented control. */
export function renderAppearanceSection(current, container, documentRef, handlers = {}) {
  container.replaceChildren();
  const normalizeChoice = (choice) => (choice === "light" || choice === "dark" ? choice : "system");
  let active = normalizeChoice(current);
  const group = domElement(documentRef, "div", "config-segmented");
  setAttributeSafe(group, "role", "radiogroup");
  setAttributeSafe(group, "aria-label", "Tema");
  const buttons = new Map();

  const paint = () => {
    for (const [value, button] of buttons) {
      const selected = value === active;
      button.className = ["btn", "btn--quiet", "config-segmented__option", selected ? "is-active" : ""]
        .filter((part) => part.length > 0)
        .join(" ");
      setAttributeSafe(button, "role", "radio");
      setAttributeSafe(button, "aria-checked", selected ? "true" : "false");
    }
  };

  const choose = (choice) => {
    active = normalizeChoice(choice);
    paint();
    if (typeof handlers.theme === "function") handlers.theme(active);
    else applyTheme(active, documentRef);
    return active;
  };

  for (const choice of [
    { value: "light", label: "claro" },
    { value: "dark", label: "escuro" },
    { value: "system", label: "igual ao sistema" },
  ]) {
    const button = ui.button(documentRef, {
      label: choice.label,
      kind: "quiet",
      className: "config-segmented__option",
      onClick: () => choose(choice.value),
    });
    buttons.set(choice.value, button);
    group.append(button);
  }
  paint();
  container.append(ui.field(documentRef, { label: "Tema", control: group }));
  return { group, buttons, choose };
}

function currentTheme(documentRef) {
  try {
    const stored =
      documentRef?.defaultView?.localStorage?.getItem(THEME_KEY) ?? globalThis.localStorage?.getItem(THEME_KEY);
    return stored === "light" || stored === "dark" ? stored : "system";
  } catch {
    return "system";
  }
}

/** S-261 — the reminder status never repeats the calendar-file line. */
function statusWithoutCalendarLine(value) {
  if (typeof value !== "string" || value.length === 0) return "";
  return value
    .split(/\r?\n/u)
    .filter((line) => !line.includes("arquivo do calendário:"))
    .join("\n")
    .trim();
}

/**
 * S-167/S-201/S-261 — "Lembretes": one "Calendário" row with the download
 * action, the automatic rewrite switch, the browser-reminder switch and a closed
 * "Como pôr no celular" disclosure. The calendar file wording appears only
 * inside that disclosure. `ics` and `auto` remain slash commands.
 */
export function renderRemindersSection(view, container, documentRef, handlers = {}) {
  container.replaceChildren();
  const onCommand = commandOf(handlers);
  const data = view !== null && typeof view === "object" ? view : {};
  const viewRef = documentRef?.defaultView ?? globalThis;
  const path = typeof data.path === "string" && data.path.length > 0 ? data.path : "learning-os.ics";
  const fileName =
    path
      .split(/[\\/]/u)
      .filter((part) => part.length > 0)
      .at(-1) ?? path;
  const settings = data.settings !== null && typeof data.settings === "object" ? data.settings : {};
  const rawStatus =
    typeof data.status === "string" && data.status.length > 0
      ? data.status
      : typeof data.statusText === "string" && data.statusText.length > 0
        ? data.statusText
        : "";
  const statusText = statusWithoutCalendarLine(rawStatus);
  const assetUrl = typeof data.assetUrl === "string" ? data.assetUrl : "";

  let downloading = false;
  const download = assetUrl.length === 0 ? null : domElement(documentRef, "a", "reminder-download", "");
  if (download !== null) {
    download.href = assetUrl;
    setAttributeSafe(download, "download", "learning-os.ics");
    download.hidden = true;
  }
  const generate = markCommand(
    ui.button(documentRef, {
      label: "Baixar calendário (.ics)",
      className: "reminder-generate",
      onClick: () => {
        void downloadIcs();
      },
    }),
    "remind ics",
  );
  const statusButton = markCommand(
    ui.button(documentRef, {
      label: "Ver estado dos lembretes",
      className: "reminder-status-button",
      onClick: () => onCommand("/remind status"),
    }),
    "remind status",
  );
  const calendarRow = domElement(documentRef, "div", "reminder-calendar-row");
  const calendarActions = domElement(documentRef, "div", "reminder-calendar-actions button-group");
  calendarActions.append(generate, statusButton);
  calendarRow.append(domElement(documentRef, "span", "reminder-calendar-title", "Calendário"), calendarActions);
  container.append(calendarRow);

  const autoRow = ui.switchControl(documentRef, {
    label: "Atualizar sozinho a cada sessão",
    className: "toggle reminder-auto",
    inputClassName: "toggle-input reminder-auto-input",
    checked: settings.icsAuto === true,
    onChange: (checked) => {
      onCommand(`/remind auto ${checked === true ? "on" : "off"}`);
    },
  });
  const autoBox = markCommand(autoRow.control, "remind auto");
  container.append(autoRow);

  const permission = domElement(documentRef, "p", "area-note reminder-permission", "");
  const browserSwitch = ui.switchControl(documentRef, {
    label: "Lembretes no navegador",
    className: "toggle reminder-browser",
    inputClassName: "toggle-input reminder-browser-input",
    checked: browserRemindersEnabled(viewRef),
    onChange: (checked) => {
      if (checked === true) {
        void enable().then((answer) => {
          if (answer !== "granted") browserSwitch.control.checked = false;
        });
      } else {
        disable();
      }
    },
  });
  container.append(browserSwitch, permission);

  const status = domElement(documentRef, "p", "area-note reminder-status", statusText);
  container.append(status);
  if (download !== null) container.append(download);

  /**
   * S-201 — `/remind ics` writes the file before the result notice; the hidden
   * link must not be clicked in the same tick. Poll the asset route until its
   * `Last-Modified` is newer than the click, for at most ten seconds.
   */
  const downloadIcs = async () => {
    if (downloading) return null;
    downloading = true;
    generate.disabled = true;
    const clickedAt = Date.now();
    onCommand("/remind ics");
    if (download === null) {
      downloading = false;
      generate.disabled = false;
      return "/remind ics";
    }
    try {
      const fresh = await waitForFreshAsset(viewRef, assetUrl, clickedAt);
      if (fresh) downloadClick(download);
    } finally {
      downloading = false;
      generate.disabled = false;
    }
    return "/remind ics";
  };

  const phone = domElement(documentRef, "details", "reminder-phone-help");
  phone.open = false;
  phone.append(
    domElement(documentRef, "summary", "reminder-phone-help__summary", "Como pôr no celular"),
    domElement(documentRef, "div", "area-note reminder-calendar-file", `arquivo do calendário: ${fileName}`),
    domElement(
      documentRef,
      "p",
      "area-note",
      "No Android, abra o arquivo .ics no Google Agenda e toque em “Adicionar à agenda”.",
    ),
    domElement(
      documentRef,
      "p",
      "area-note",
      "No iPhone, abra o arquivo .ics no app Calendário e toque em “Adicionar tudo”.",
    ),
  );
  container.append(phone);

  const enable = async () => {
    const answer =
      typeof handlers.permission === "function"
        ? await handlers.permission()
        : await requestReminderPermission(viewRef);
    if (answer !== "granted") {
      browserSwitch.control.checked = false;
      permission.textContent = "permissão não concedida — o navegador não mostrará lembretes.";
      return answer;
    }
    setBrowserRemindersEnabled(viewRef, true);
    if (typeof handlers.start === "function") await handlers.start();
    else await startBrowserReminders(viewRef);
    browserSwitch.control.checked = true;
    permission.textContent = "lembretes ligados enquanto esta aba estiver aberta.";
    return answer;
  };

  const disable = () => {
    setBrowserRemindersEnabled(viewRef, false);
    if (typeof handlers.stop === "function") handlers.stop();
    else stopBrowserReminders();
    browserSwitch.control.checked = false;
    permission.textContent = "lembretes do navegador desligados.";
    return false;
  };

  if (browserRemindersEnabled(viewRef) && permissionState(viewRef) === "granted") {
    permission.textContent = "lembretes ligados enquanto esta aba estiver aberta.";
  }

  return {
    auto: autoBox,
    generate,
    download: downloadIcs,
    browser: browserSwitch.control,
    browserSwitch,
    status,
    permission,
    enable,
    disable,
  };
}

/** S-201 — how often the .ics asset route is polled while `/remind ics` runs. */
export const ICS_DOWNLOAD_POLL_MS = 250;
const ICS_DOWNLOAD_TIMEOUT_MS = 10_000;

function sleepFor(viewRef, ms) {
  if (viewRef !== null && viewRef !== undefined && typeof viewRef.setTimeout === "function") {
    return new Promise((resolve) => viewRef.setTimeout(resolve, ms));
  }
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function modifiedTime(response) {
  const headers = response !== null && typeof response === "object" ? response.headers : null;
  const value =
    headers !== null && headers !== undefined && typeof headers.get === "function"
      ? headers.get("Last-Modified")
      : null;
  const time = Date.parse(String(value ?? ""));
  return Number.isFinite(time) ? time : null;
}

async function assetModified(viewRef, url) {
  if (viewRef === null || viewRef === undefined || typeof viewRef.fetch !== "function") return null;
  try {
    const response = await viewRef.fetch(url, { cache: "no-store" });
    if (response === null || typeof response !== "object" || response.ok !== true) return null;
    return modifiedTime(response);
  } catch {
    return null;
  }
}

/**
 * S-201 — true once the asset route reports a file written after `clickedAt`.
 * `Last-Modified` has one-second precision, so a write in the click's own
 * second counts as fresh. A missing header or a failed request keeps polling;
 * the wait is bounded.
 */
async function waitForFreshAsset(viewRef, url, clickedAt, timeoutMs = ICS_DOWNLOAD_TIMEOUT_MS) {
  const deadline = Date.now() + timeoutMs;
  const freshSince = Math.floor(clickedAt / 1000) * 1000;
  for (;;) {
    const modified = await assetModified(viewRef, url);
    if (modified !== null && modified >= freshSince) return true;
    if (Date.now() >= deadline) return false;
    await sleepFor(viewRef, ICS_DOWNLOAD_POLL_MS);
  }
}

/** S-201 — a browser click on the hidden asset link starts the .ics download. */
function downloadClick(link) {
  if (typeof link.click === "function") {
    link.click();
    return link;
  }
  if (typeof link.dispatchEvent === "function") link.dispatchEvent({ type: "click" });
  return link;
}

/** One toggle per optional feature; the handler is the config features route. */
export function renderFeatureToggles(features, container, documentRef, handlers = {}) {
  container.replaceChildren();
  const toggles = new Map();
  const list = withVideoOnDemand(features);
  if (list.length === 0) {
    container.append(domElement(documentRef, "p", "area-note", "nenhum opcional disponível."));
  }
  for (const feature of list) {
    if (feature === null || typeof feature !== "object") continue;
    const row = ui.switchControl(documentRef, {
      label: typeof feature.label === "string" && feature.label.length > 0 ? feature.label : String(feature.key ?? ""),
      className: "toggle",
      inputClassName: "toggle-input",
      checked: feature.enabled === true,
      onChange: (checked) => {
        const set = handlers.set;
        if (typeof set !== "function") return;
        Promise.resolve(set(String(feature.key), checked === true)).catch(() => {
          checkbox.checked = !checkbox.checked;
        });
      },
    });
    const checkbox = row.control;
    toggles.set(String(feature.key), checkbox);
    container.append(row);
    if (feature.key === KEEP_RUNNING_KEY) {
      container.append(domElement(documentRef, "p", "area-note keep-running-note", KEEP_RUNNING_NOTE));
    }
  }
  return toggles;
}

function tokenOf(href) {
  try {
    return new URL(href).searchParams.get("t") ?? "";
  } catch {
    return "";
  }
}

function liveContext(documentRef) {
  const view = documentRef?.defaultView;
  if (view === null || view === undefined || typeof view.fetch !== "function") return null;
  const token = tokenOf(view.location?.href ?? "");
  return token.length === 0 ? null : { view, token };
}

/**
 * S-174 — the shell owns the main SSE stream, but it is not the Configuração
 * area's file. The area therefore listens on its own stream for
 * `models_changed` and re-renders the model list when Pi has restarted with a
 * new key. One stream per page; the callback follows the latest render.
 */
let modelsStream = null;
let modelsChanged = null;

function watchModels(documentRef, onChange) {
  modelsChanged = onChange;
  if (modelsStream !== null) return;
  const view = documentRef?.defaultView;
  if (view === null || view === undefined || typeof view.EventSource !== "function") return;
  const token = tokenOf(view.location?.href ?? "");
  if (token.length === 0) return;
  const stream = new view.EventSource(`/api/events?t=${encodeURIComponent(token)}`);
  modelsStream = stream;
  stream.addEventListener("models_changed", (message) => {
    let payload;
    try {
      payload = JSON.parse(message.data);
    } catch {
      return;
    }
    if (payload !== null && typeof payload === "object" && typeof modelsChanged === "function") modelsChanged(payload);
  });
}

async function loadViewPayload(documentRef, token, area) {
  const response = await documentRef.defaultView.fetch(`/api/view/${area}`, {
    headers: { "X-Learning-OS-Token": token },
  });
  if (!response.ok) throw new Error(`vista ${response.status}`);
  return response.json();
}

async function sendCommand(documentRef, token, command) {
  await documentRef.defaultView.fetch("/api/input", {
    method: "POST",
    headers: { "Content-Type": "application/json", "X-Learning-OS-Token": token },
    body: JSON.stringify({ text: command }),
  });
}

/**
 * S-202 — "Encerrar o Learning_OS": posts to `/api/shutdown`, which runs
 * "Exportar ao sair" (S-165) and then stops Pi and the server. The click asks
 * for confirmation first; the token only travels in the request header.
 */
export function renderShutdownSection(container, documentRef, handlers = {}) {
  container.replaceChildren();
  const live = liveContext(documentRef);
  const note = domElement(documentRef, "p", "area-note", "");
  const button = ui.button(documentRef, {
    label: "Encerrar o Learning_OS",
    kind: "primary",
    className: "shutdown-app",
  });
  // The product name's underscore is a wordmark, not an internal code.
  setAttributeSafe(button, "data-technical", "");

  const stop = async () => {
    if (typeof handlers.shutdown === "function") {
      await handlers.shutdown();
    } else if (live !== null) {
      const response = await live.view.fetch("/api/shutdown", {
        method: "POST",
        headers: { "X-Learning-OS-Token": live.token },
      });
      if (response.ok !== true) throw new Error(`o servidor respondeu ${response.status}`);
    }
    note.textContent = "Learning_OS encerrado; o progresso foi salvo antes de fechar.";
    return true;
  };

  button.addEventListener("click", () => {
    const confirm = documentRef?.defaultView?.confirm;
    if (
      typeof confirm === "function" &&
      confirm("Encerrar o Learning_OS? O progresso é salvo antes de fechar.") !== true
    ) {
      return;
    }
    Promise.resolve(stop()).catch((error) => {
      note.textContent = noticeFormat.clientErrorNotice("Não consegui encerrar o Learning_OS. Tente de novo.", error);
    });
  });
  container.append(button, note);
  return { button, stop };
}

/**
 * S-215 — the "models.json" card. Pi ignores a broken file completely, so the
 * page shows the parse error (line and column) or every provider the file
 * declares that Pi did not list. The card offers the path to copy; it never
 * shows an `apiKey` value, only the `$NAME` the file declares.
 *
 * Returns null when the file has no problem, which is what keeps the valid
 * case empty.
 */
export const MODELS_JSON_CARD_CLASS = "models-json-card";

export function renderModelsJsonCard(check, documentRef, handlers = {}) {
  if (check === null || typeof check !== "object") return null;
  const issues = Array.isArray(check.issues)
    ? check.issues.filter((issue) => issue !== null && typeof issue === "object" && typeof issue.text === "string")
    : [];
  if (issues.length === 0) return null;

  const path = typeof check.path === "string" ? check.path : "";
  const copyPath = async () => {
    if (typeof handlers.copyPath === "function") {
      await handlers.copyPath(path);
      return;
    }
    const clipboard = documentRef?.defaultView?.navigator?.clipboard;
    if (clipboard === null || clipboard === undefined || typeof clipboard.writeText !== "function") return;
    await clipboard.writeText(path);
  };
  const copy = ui.button(documentRef, {
    label: "copiar caminho",
    kind: "secondary",
    className: "models-json-copy",
    onClick: () => {
      Promise.resolve(copyPath()).catch(() => undefined);
    },
  });
  const card = ui.notice(documentRef, {
    kind: "error",
    title: "models.json",
    text: issues.map((issue) => issue.text).join("\n"),
    action: copy,
    className: MODELS_JSON_CARD_CLASS,
  });
  // The design system has no red notice; the card is red because Pi is ignoring
  // the whole file. Inline so no other area's stylesheet changes.
  if (card.style !== undefined && card.style !== null && typeof card.style === "object") {
    card.style.background = "color-mix(in srgb, var(--error) 9%, var(--surface))";
    card.style.borderColor = "var(--error)";
    card.style.borderLeftColor = "var(--error)";
  }
  if (path.length > 0) card.title = path;
  return card;
}

/** S-228 — the links the "Sobre" section shows when the view carries none. */
const SOBRE_DEFAULT_LINKS = [
  {
    label: "Plano V3.6",
    href: "https://github.com/GabrielRainwalker/LearnOS/blob/develop/docs/plans/learning-os-v3.6.md",
  },
  {
    label: "Guia de voz",
    href: "https://github.com/GabrielRainwalker/LearnOS/blob/develop/docs/design/v3.7/voz.md",
  },
];

function stringValue(...values) {
  for (const value of values) {
    if (typeof value === "string" && value.trim().length > 0) return value.trim();
  }
  return "—";
}

function sobreLinksOf(data) {
  const raw = Array.isArray(data.links) ? data.links : Array.isArray(data.docs) ? data.docs : [];
  const links = [];
  for (const entry of raw) {
    if (entry === null || typeof entry !== "object") continue;
    const label = typeof entry.label === "string" ? entry.label : "";
    const href = typeof entry.href === "string" ? entry.href : typeof entry.url === "string" ? entry.url : "";
    if (label.length > 0 && href.length > 0) links.push({ label, href });
  }
  return links.length > 0 ? links : SOBRE_DEFAULT_LINKS;
}

/**
 * S-228 — "Sobre": version, commit, data folder (with "copiar caminho"), Pi
 * and Node versions, and the links to the plan and the guide in `docs/`.
 */
export function renderSobreSection(view, container, documentRef, handlers = {}) {
  container.replaceChildren();
  const data = view !== null && typeof view === "object" ? view : {};
  const version = stringValue(data.version);
  const commit = stringValue(data.commit, data.commitShort);
  const folder = stringValue(data.dataFolder, data.folder, data.dataDir);
  const piVersion = stringValue(data.piVersion, data.pi);
  const nodeVersion = stringValue(data.nodeVersion, data.node);

  const copyPath = async () => {
    if (typeof handlers.copyPath === "function") {
      await handlers.copyPath(folder);
      return;
    }
    const clipboard =
      documentRef?.defaultView?.navigator?.clipboard ??
      (typeof globalThis.navigator === "object" ? globalThis.navigator.clipboard : undefined);
    if (clipboard === null || clipboard === undefined || typeof clipboard.writeText !== "function") return;
    await clipboard.writeText(folder);
  };
  const copy = ui.button(documentRef, {
    label: "copiar caminho",
    kind: "secondary",
    className: "sobre-copy",
    onClick: () => {
      Promise.resolve(copyPath()).catch(() => undefined);
    },
  });

  const list = domElement(documentRef, "ul", "rule-list sobre-list");
  const row = (label, value, extra) => {
    const item = domElement(documentRef, "li", "sobre-row");
    item.append(domElement(documentRef, "span", "sobre-label", label));
    item.append(domElement(documentRef, "code", "sobre-value", value));
    if (extra !== undefined && extra !== null) item.append(extra);
    list.append(item);
  };
  row("versão", version);
  row("commit", commit);
  row("pasta de dados", folder, copy);
  row("versão do Pi", piVersion);
  row("versão do Node", nodeVersion);
  container.append(list);

  const links = domElement(documentRef, "p", "sobre-links");
  const entries = sobreLinksOf(data);
  entries.forEach((entry, index) => {
    if (index > 0) links.append(domElement(documentRef, "span", "sep", " · "));
    const link = domElement(documentRef, "a", "sobre-link", entry.label);
    link.href = entry.href;
    links.append(link);
  });
  container.append(links);
  return { copy, links: entries };
}

function timeZoneOf(data) {
  const zone = data?.routine?.timeZone;
  if (typeof zone === "string" && zone.length > 0) return zone;
  try {
    const resolved = Intl.DateTimeFormat().resolvedOptions().timeZone;
    if (typeof resolved === "string" && resolved.length > 0) return resolved;
  } catch {
    // Fall back to UTC below.
  }
  return "UTC";
}

function routineWeeklyMinutesOf(routine) {
  if (routine === null || typeof routine !== "object") return 0;
  if (typeof routine.weeklyMinutes === "number" && Number.isFinite(routine.weeklyMinutes)) {
    return Math.max(0, routine.weeklyMinutes);
  }
  const days = Array.isArray(routine.days) ? routine.days : [];
  return days.reduce((sum, day) => {
    if (day === null || typeof day !== "object") return sum;
    const slots = Array.isArray(day.slots) ? day.slots.filter((slot) => slot !== null && typeof slot === "object") : [];
    if (slots.length > 0) {
      return (
        sum +
        slots.reduce((slotSum, slot) => {
          const start = clockOf(slot.start);
          const end = clockOf(slot.end);
          return slotSum + (start !== null && end !== null && end > start ? end - start : 0);
        }, 0)
      );
    }
    return sum + (typeof day.minutes === "number" && Number.isFinite(day.minutes) ? Math.max(0, day.minutes) : 0);
  }, 0);
}

function menuValueOf(data, id, now = new Date()) {
  const providers = Array.isArray(data?.providers) ? data.providers : [];
  const models = Array.isArray(data?.models) ? data.models : [];
  if (id === "modelo") {
    const chosen = chosenModel(data);
    if (chosen !== null) {
      const entry = models.find(
        (model) =>
          model !== null && typeof model === "object" && model.provider === chosen.provider && model.id === chosen.id,
      );
      if (typeof entry?.label === "string" && entry.label.length > 0) return entry.label;
      const group = modelGroups(models, providers).find((candidate) => candidate.id === chosen.id);
      if (typeof group?.label === "string" && group.label.length > 0) return group.label;
    }
    const first = modelGroups(models, providers)[0];
    return typeof first?.label === "string" && first.label.length > 0 ? first.label : "não escolhido";
  }
  if (id === "rotina") {
    const routine = data?.routine;
    if (routine === null || typeof routine !== "object") return "";
    const weekly = routineWeeklyMinutesOf(routine);
    return weekly > 0 ? `${formatDuration(weekly)} por semana` : "não definida";
  }
  if (id === "lembretes") {
    const reminders = data?.reminders;
    if (reminders === null || typeof reminders !== "object") return "";
    const settings = reminders.settings !== null && typeof reminders.settings === "object" ? reminders.settings : {};
    return settings.icsAuto === true ? "automáticos" : "desligados";
  }
  if (id === "backup") {
    const backups = data?.backups;
    if (backups === null || typeof backups !== "object") return "";
    const last = backups.last;
    if (last !== null && typeof last === "object" && typeof last.createdAt === "string" && last.createdAt.length > 0) {
      const reference = dateValue(backups.now) ?? now;
      const zone = learnerTimeZoneOf(backups, { timeZone: timeZoneOf(data) });
      const day = ui.formatRelativeDay(last.createdAt, reference, zone);
      const time = ui.formatTime(last.createdAt, zone);
      if (typeof day === "string" && day.length > 0) {
        return typeof time === "string" && time.length > 0 ? `último: ${day}, ${time}` : `último: ${day}`;
      }
    }
    return "sem backup";
  }
  if (id === "dois-computadores") {
    const sync = data?.sync;
    if (sync === null || typeof sync !== "object") return "";
    const folder = sync.folder;
    return typeof folder === "string" && folder.length > 0 ? "pasta configurada" : "não configurado";
  }
  if (id === "orcamento") {
    const budget = data?.budget;
    if (budget === null || typeof budget !== "object") return "";
    const month = budget.limits?.monthUsd ?? budget.defaults?.monthUsd;
    return typeof month === "number" && Number.isFinite(month) ? `US$ ${usd(month)} por mês` : "sem limite";
  }
  if (id === "perfis") {
    const active = data?.profiles?.active;
    let name = typeof active === "string" ? active.trim() : "";
    if (name.length === 0) {
      const profiles = Array.isArray(data?.profiles?.profiles) ? data.profiles.profiles : [];
      const match = profiles.find(
        (profile) => profile !== null && typeof profile === "object" && profile.active === true,
      );
      name = typeof match?.name === "string" ? match.name.trim() : "";
    }
    if (name.length === 0) return "";
    return name === "default" ? "Perfil padrão" : name;
  }
  if (id === "recursos") {
    const theme = data?.theme;
    if (theme === "light") return "claro";
    if (theme === "dark") return "escuro";
    return "igual ao sistema";
  }
  if (id === "sobre") {
    const version = data?.sobre?.version;
    return typeof version === "string" && version.trim().length > 0 ? version.trim() : "";
  }
  return "";
}

/**
 * The Configuração area: the nine V3.7 sections, model picker, key rows and the
 * optional feature toggles. Pure rendering; `boot()` supplies the fetch-backed
 * handlers. The key value only travels from the field to the handler.
 *
 * S-260 — the side menu shows one section at a time (`#/config/<section>`), with
 * the current value under each label. In a live browser the routine, backup,
 * profile and budget payloads are read from `/api/view/config.*`; the unit
 * tests pass them in `config` instead.
 */
export function renderConfigArea(config, body, documentRef, handlers = {}) {
  body.replaceChildren();
  const data = config !== null && typeof config === "object" ? config : {};
  const providerList = providerRows(Array.isArray(data.providers) ? data.providers : []);
  const featureList = Array.isArray(data.features) ? data.features : [];
  const live = liveContext(documentRef);
  const onCommand =
    typeof handlers.onCommand === "function"
      ? handlers.onCommand
      : live === null
        ? () => {}
        : (command) => void sendCommand(documentRef, live.token, command);

  const layout = domElement(documentRef, "div", "config-layout");
  const nav = domElement(documentRef, "nav", "config-nav");
  setAttributeSafe(nav, "aria-label", "Seções");
  const content = domElement(documentRef, "div", "config-content");
  layout.append(nav, content);
  body.append(layout);

  const navLinks = new Map();
  const sections = new Map();
  const activate = (requested) => {
    const resolved = CONFIG_SECTIONS.some((section) => section.id === requested) ? requested : "modelo";
    for (const [id, entry] of navLinks) {
      const selected = id === resolved;
      entry.link.className = selected ? "config-nav__link is-active" : "config-nav__link";
      entry.item.className = selected ? "config-nav__item is-active" : "config-nav__item";
      if (selected) setAttributeSafe(entry.link, "aria-current", "true");
      else removeAttributeSafe(entry.link, "aria-current");
    }
    for (const [id, section] of sections) {
      const selected = id === resolved;
      section.className = selectedClass(id === resolved);
      section.hidden = !selected;
      if (selected) removeAttributeSafe(section, "hidden");
      else setAttributeSafe(section, "hidden", "");
    }
    rememberConfigSection(documentRef, resolved);
    return resolved;
  };
  const selectedClass = (selected) => (selected ? "config-section config-section--active" : "config-section");
  const now = new Date();
  const menuData = { ...data };
  const goTo = (id, event) => {
    if (event !== null && event !== undefined && typeof event.preventDefault === "function") event.preventDefault();
    const view = documentRef?.defaultView;
    if (view !== undefined && view !== null && view.location !== undefined) {
      view.location.hash = `#/config/${id}`;
    } else if (typeof globalThis.window !== "undefined" && globalThis.window?.location !== undefined) {
      globalThis.window.location.hash = `#/config/${id}`;
    }
    activate(id);
    const target = sections.get(id);
    if (target !== undefined && typeof target.scrollIntoView === "function") {
      target.scrollIntoView({ block: "start" });
    }
  };
  const setNavValue = (id, valueText) => {
    const entry = navLinks.get(id);
    if (entry === undefined) return;
    const text = typeof valueText === "string" ? valueText.trim() : "";
    if (text.length === 0) {
      if (entry.value !== null && entry.value !== undefined) {
        if (typeof entry.value.remove === "function") entry.value.remove();
        else if (
          entry.value.parentNode !== null &&
          entry.value.parentNode !== undefined &&
          typeof entry.value.parentNode.removeChild === "function"
        ) {
          entry.value.parentNode.removeChild(entry.value);
        } else {
          entry.value.textContent = "";
        }
      }
      entry.value = null;
      return;
    }
    if (entry.value === null || entry.value === undefined) {
      entry.value = domElement(documentRef, "span", "config-nav__value", text);
      entry.value.addEventListener("click", entry.go);
      entry.item.append(entry.value);
      return;
    }
    entry.value.textContent = text;
  };
  const refreshNav = (...ids) => {
    for (const id of ids) setNavValue(id, menuValueOf(menuData, id, now));
  };
  for (const meta of CONFIG_SECTIONS) {
    const item = domElement(documentRef, "div", "config-nav__item");
    const link = domElement(documentRef, "a", "config-nav__link", meta.label);
    link.href = `#/config/${meta.id}`;
    const go = (event) => goTo(meta.id, event);
    link.addEventListener("click", go);
    item.append(link);
    navLinks.set(meta.id, { link, value: null, item, go });
    nav.append(item);
    setNavValue(meta.id, menuValueOf(menuData, meta.id, now));
  }
  const addSection = (id) => {
    const meta = CONFIG_SECTIONS.find((section) => section.id === id) ?? { id, label: id };
    const section = domElement(documentRef, "section", "config-section");
    section.id = `config-${id}`;
    const titleId = `config-${id}-title`;
    const heading = domElement(documentRef, "h2", "config-section__title card__title", meta.label);
    heading.id = titleId;
    setAttributeSafe(section, "aria-labelledby", titleId);
    const sectionBody = domElement(documentRef, "div", "config-section__body");
    section.append(heading, sectionBody);
    content.append(section);
    sections.set(id, section);
    return sectionBody;
  };

  // S-215 — the red card only for an invalid models.json; it lives inside the
  // closed Detalhes técnicos disclosure at the bottom of Modelo e chaves.
  const rawModelsJson = data.modelsJson !== null && typeof data.modelsJson === "object" ? data.modelsJson : null;
  const invalidCheck =
    rawModelsJson === null
      ? null
      : {
          ...rawModelsJson,
          issues: Array.isArray(rawModelsJson.issues)
            ? rawModelsJson.issues.filter(
                (issue) => issue !== null && typeof issue === "object" && issue.kind === "invalid_json",
              )
            : [],
        };
  const modelsJsonCard = renderModelsJsonCard(invalidCheck, documentRef, { copyPath: handlers.copyPath });

  const modelSection = addSection("modelo");
  modelSection.append(domElement(documentRef, "h3", "config-subheading", "Modelo do tutor"));
  const modelBody = domElement(documentRef, "div", "config-model");
  modelSection.append(modelBody);
  let model = renderModelPicker(modelBody, config, documentRef, handlers.model ?? {});

  const keysGroup = domElement(documentRef, "div", "config-keys");
  keysGroup.append(domElement(documentRef, "h3", "config-subheading", "Chaves de API"));
  const keys = new Map();
  const rowsHost = domElement(documentRef, "div", "config-keys-rows");
  keysGroup.append(rowsHost);
  if (providerList.length === 0) {
    keysGroup.append(domElement(documentRef, "p", "area-note", "nenhum provedor conhecido."));
  }
  const rowElements = new Map();
  for (const provider of providerList) {
    const row = renderKeyRow(provider, handlers.key ?? {}, documentRef);
    keys.set(String(provider.id), row);
    rowElements.set(String(provider.id), row.element);
  }

  const chosenProvider = chosenModel(data)?.provider;
  const isSelectedProvider = (provider) =>
    typeof chosenProvider === "string" &&
    chosenProvider.length > 0 &&
    authProviderId(String(provider.id ?? "")) === authProviderId(chosenProvider);
  const listedProviders = providerList.filter(
    (provider) => provider.keyConfigured === true || isSelectedProvider(provider),
  );
  const listedIds = new Set(listedProviders.map((provider) => String(provider.id)));
  const appendedRows = new Set();
  const appendKeyRow = (provider) => {
    const id = String(provider.id);
    const element = rowElements.get(id);
    if (element === undefined || appendedRows.has(id)) return;
    appendedRows.add(id);
    rowsHost.append(element);
  };
  for (const provider of listedProviders) appendKeyRow(provider);

  const otherProviders = providerList
    .filter((provider) => !listedIds.has(String(provider.id)))
    .slice()
    .sort((left, right) => {
      const leftLabel = providerDisplayLabel(String(left.id), providerList);
      const rightLabel = providerDisplayLabel(String(right.id), providerList);
      return leftLabel.localeCompare(rightLabel) || String(left.id).localeCompare(String(right.id));
    });

  const addKey = ui.button(documentRef, {
    label: "Adicionar chave de outro provedor",
    kind: "secondary",
    className: "key-add",
  });
  const addPicker = domElement(documentRef, "div", "key-add-picker");
  addPicker.hidden = true;
  if (otherProviders.length === 0) addKey.hidden = true;

  const revealKeyRow = (providerId) => {
    const wanted = String(providerId);
    const provider =
      providerList.find((candidate) => String(candidate.id) === wanted) ??
      providerList.find((candidate) => authProviderId(String(candidate.id)) === authProviderId(wanted));
    if (provider === undefined) return null;
    appendKeyRow(provider);
    const row = keys.get(String(provider.id)) ?? keys.get(authProviderId(wanted));
    if (row === undefined) return null;
    addPicker.hidden = true;
    if (typeof row.openEditor === "function") row.openEditor();
    else if (row.input !== undefined && row.input !== null && typeof row.input.focus === "function") row.input.focus();
    return row;
  };

  let pickerOpen = false;
  let pickerQuery = "";
  let listController = null;
  const handledKeyEvents = typeof WeakSet === "function" ? new WeakSet() : null;
  const normalizeKeyText = (value) =>
    String(value ?? "")
      .toLocaleLowerCase("pt-BR")
      .normalize("NFD")
      .replace(/\p{Diacritic}/gu, "");
  const closeOtherProviders = () => {
    pickerOpen = false;
    pickerQuery = "";
    addPicker.hidden = true;
    if (listController !== null && typeof listController.close === "function") listController.close();
    listController = null;
  };
  const onPickerKeyDown = (event) => {
    if (handledKeyEvents !== null) {
      if (handledKeyEvents.has(event)) return;
      handledKeyEvents.add(event);
    }
    if (event === null || event === undefined || event.ctrlKey || event.metaKey || event.altKey) return;
    const key = typeof event.key === "string" ? event.key : "";
    if (key.length === 1 && key !== " ") {
      pickerQuery += key;
      if (typeof event.preventDefault === "function") event.preventDefault();
      renderOtherProviderList();
      return;
    }
    if (key === "Backspace" && pickerQuery.length > 0) {
      pickerQuery = pickerQuery.slice(0, -1);
      if (typeof event.preventDefault === "function") event.preventDefault();
      renderOtherProviderList();
    }
  };
  addPicker.addEventListener("keydown", onPickerKeyDown);
  const renderOtherProviderList = () => {
    if (!pickerOpen) return;
    const needle = normalizeKeyText(pickerQuery);
    const matches = otherProviders.filter((provider) =>
      normalizeKeyText(providerDisplayLabel(String(provider.id), providerList)).includes(needle),
    );
    const controller = ui.listbox(documentRef, {
      items: matches.map((provider) => ({
        value: String(provider.id),
        label: providerDisplayLabel(String(provider.id), providerList),
      })),
      className: "key-add-listbox",
      onChange: (value) => {
        closeOtherProviders();
        revealKeyRow(String(value));
      },
    });
    addPicker.replaceChildren(controller.element);
    const triggerNode = findNodeByClass(controller.element, "listbox__button");
    const panelNode = findNodeByClass(controller.element, "listbox__panel");
    const nodes = [
      controller.element,
      triggerNode,
      panelNode,
      ...findNodesByClass(controller.element, "listbox__option"),
    ].filter((node) => node !== null && node !== undefined);
    for (const node of nodes) node.addEventListener("keydown", onPickerKeyDown);
    listController = controller;
    addPicker.hidden = false;
    controller.open();
  };
  addKey.addEventListener("click", () => {
    if (pickerOpen) {
      closeOtherProviders();
      return;
    }
    pickerOpen = true;
    pickerQuery = "";
    renderOtherProviderList();
  });

  const missingKeyIds = missingKeyProviders(data);
  const technical = domElement(documentRef, "details", "config-technical");
  technical.open = false;
  technical.append(domElement(documentRef, "summary", "config-technical__summary", "Detalhes técnicos"));
  technical.append(
    domElement(
      documentRef,
      "p",
      "area-note config-technical__note",
      "As chaves ficam em auth.json; os provedores e modelos em models.json.",
    ),
  );
  if (missingKeyIds.length > 0) {
    const line = domElement(documentRef, "p", "area-note missing-key-line");
    line.append(
      domElement(
        documentRef,
        "span",
        "missing-key-label",
        `provedores no models.json sem chave: ${missingKeyIds.join(", ")}`,
      ),
    );
    line.append(domElement(documentRef, "span", "sep", " "));
    for (const providerId of missingKeyIds) {
      const addButton = ui.button(documentRef, {
        label: "adicionar chave",
        kind: "quiet",
        className: "missing-key-add",
        onClick: () => revealKeyRow(providerId),
      });
      addButton.title = `adicionar chave para ${providerId}`;
      line.append(addButton);
    }
    technical.append(line);
  }
  if (modelsJsonCard !== null) technical.append(modelsJsonCard);

  keysGroup.append(addKey, addPicker);
  keysGroup.append(
    domElement(
      documentRef,
      "p",
      "area-note key-privacy",
      "A chave fica só neste computador e nunca é mostrada de novo.",
    ),
  );
  modelSection.append(keysGroup, technical);

  const routineBody = addSection("rotina");
  const routineContainer = domElement(documentRef, "div", "config-routine");
  routineBody.append(routineContainer);
  const routine = renderRoutineSection(data.routine ?? null, routineContainer, documentRef, { onCommand });

  const reminderBody = addSection("lembretes");
  const reminderContainer = domElement(documentRef, "div", "config-reminders");
  reminderBody.append(reminderContainer);
  let reminders = renderRemindersSection(data.reminders ?? null, reminderContainer, documentRef, { onCommand });

  const backupBody = addSection("backup");
  const backupContainer = domElement(documentRef, "div", "config-backups");
  backupBody.append(backupContainer);
  let backups = renderBackupsSection(data.backups ?? null, backupContainer, documentRef, {
    onCommand,
    timeZone: timeZoneOf(data),
  });

  const syncBody = addSection("dois-computadores");
  const syncContainer = domElement(documentRef, "div", "config-sync");
  syncBody.append(syncContainer);
  let sync = renderSyncSection(data.sync ?? null, syncContainer, documentRef, {
    onCommand,
    save: handlers.sync?.save,
  });

  const budgetBody = addSection("orcamento");
  const budgetContainer = domElement(documentRef, "div", "config-budget");
  budgetBody.append(budgetContainer);
  let budget = renderBudgetSection(data.budget ?? null, budgetContainer, documentRef, { onCommand });

  const profileBody = addSection("perfis");
  const profileContainer = domElement(documentRef, "div", "config-profiles");
  profileBody.append(profileContainer);
  let profiles = renderProfilesSection(data.profiles ?? null, profileContainer, documentRef, { onCommand });

  const resourcesBody = addSection("recursos");
  resourcesBody.append(domElement(documentRef, "h3", "config-subheading", "Aparência"));
  const appearanceBody = domElement(documentRef, "div", "config-appearance");
  resourcesBody.append(appearanceBody);
  const appearance = renderAppearanceSection(
    typeof data.theme === "string" ? data.theme : currentTheme(documentRef),
    appearanceBody,
    documentRef,
    { theme: handlers.theme },
  );
  resourcesBody.append(domElement(documentRef, "h3", "config-subheading", "Opcionais"));
  const featureBody = domElement(documentRef, "div", "config-features");
  resourcesBody.append(featureBody);
  const toggles = renderFeatureToggles(featureList, featureBody, documentRef, handlers.feature ?? {});
  resourcesBody.append(domElement(documentRef, "h3", "config-subheading", "Sistema"));
  const shutdownBody = domElement(documentRef, "div", "config-system");
  resourcesBody.append(shutdownBody);
  const shutdown = renderShutdownSection(shutdownBody, documentRef, { shutdown: handlers.shutdown });

  const sobreBody = addSection("sobre");
  const sobreContainer = domElement(documentRef, "div", "config-sobre");
  sobreBody.append(sobreContainer);
  let sobre = renderSobreSection(data.sobre ?? null, sobreContainer, documentRef, { copyPath: handlers.copyPath });

  const current = activate(initialConfigSection(documentRef));
  const activeSection = sections.get(current);
  if (activeSection !== undefined && typeof activeSection.scrollIntoView === "function") {
    activeSection.scrollIntoView({ block: "start" });
  }

  const result = {
    model,
    keys,
    toggles,
    routine,
    reminders,
    backups,
    sync,
    appearance,
    budget,
    profiles,
    shutdown,
    sobre,
    modelsJsonCard,
    sections,
  };

  if (live !== null) {
    // S-174 — after a key restart the server publishes the new catalog.
    watchModels(documentRef, (next) => {
      if (next === null || typeof next !== "object") return;
      model = renderModelPicker(modelBody, next, documentRef, handlers.model ?? {});
      result.model = model;
    });

    const refresh = (area, apply, container) => {
      const retry = () => refresh(area, apply, container);
      container.replaceChildren(ui.loading(documentRef, { onRetry: retry }));
      void loadViewPayload(documentRef, live.token, area)
        .then(apply)
        .catch((error) => {
          const again = ui.button(documentRef, { label: "tentar de novo", kind: "primary", onClick: retry });
          container.replaceChildren(
            ui.notice(documentRef, {
              kind: "warning",
              title: "Não consegui carregar esta parte.",
              text: noticeFormat.clientErrorNotice("Tente de novo.", error),
              action: again,
            }),
          );
        });
    };
    if (data.routine === undefined || data.routine === null) {
      refresh(
        "config.rotina",
        (payload) => {
          result.routine = renderRoutineSection(payload, routineContainer, documentRef, { onCommand });
          menuData.routine = payload;
          refreshNav("rotina");
          if (payload !== null && typeof payload === "object") {
            if (payload.reminders !== undefined && payload.reminders !== null) {
              reminders = renderRemindersSection(payload.reminders, reminderContainer, documentRef, { onCommand });
              result.reminders = reminders;
              menuData.reminders = payload.reminders;
              refreshNav("lembretes");
            }
            if (payload.sobre !== undefined && payload.sobre !== null) {
              sobre = renderSobreSection(payload.sobre, sobreContainer, documentRef, {
                copyPath: handlers.copyPath,
              });
              result.sobre = sobre;
              menuData.sobre = payload.sobre;
              refreshNav("sobre");
            }
          }
          if (menuData.backups !== undefined && menuData.backups !== null) refreshNav("backup");
        },
        routineContainer,
      );
    }
    if (data.backups === undefined || data.backups === null) {
      refresh(
        "config.backups",
        (payload) => {
          backups = renderBackupsSection(payload, backupContainer, documentRef, {
            onCommand,
            timeZone: timeZoneOf(menuData),
          });
          result.backups = backups;
          menuData.backups = payload;
          refreshNav("backup");
        },
        backupContainer,
      );
    }
    if (data.sync === undefined || data.sync === null) {
      refresh(
        "config.sync",
        (payload) => {
          sync = renderSyncSection(payload, syncContainer, documentRef, { onCommand, save: handlers.sync?.save });
          result.sync = sync;
          menuData.sync = payload;
          refreshNav("dois-computadores");
        },
        syncContainer,
      );
    }
    if (data.budget === undefined || data.budget === null) {
      refresh(
        "config.orcamento",
        (payload) => {
          budget = renderBudgetSection(payload, budgetContainer, documentRef, { onCommand });
          result.budget = budget;
          menuData.budget = payload;
          refreshNav("orcamento");
        },
        budgetContainer,
      );
    }
    if (data.profiles === undefined || data.profiles === null) {
      refresh(
        "config.perfis",
        (payload) => {
          profiles = renderProfilesSection(payload, profileContainer, documentRef, { onCommand });
          result.profiles = profiles;
          menuData.profiles = payload;
          refreshNav("perfis");
        },
        profileContainer,
      );
    }
  }

  return result;
}

/** "modelo: provider/id" for the header chip, or "modelo: —" before the catalog arrives. */
export function modelChipLabel(catalog) {
  const chosen = chosenModel(catalog);
  if (chosen === null || typeof chosen.provider !== "string") return "modelo: —";
  return `modelo: ${chosen.provider}/${chosen.id}`;
}
