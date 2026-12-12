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
    if (provider !== null && typeof provider === "object" && provider.id === providerId) {
      return provider.keyConfigured === true;
    }
  }
  return false;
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

function initialModelId(groups, catalog) {
  const chosen = chosenModel(catalog);
  if (chosen !== null) {
    const match = groups.find(
      (group) => group.id === chosen.id && group.providers.some((entry) => entry.provider === chosen.provider),
    );
    if (match !== undefined) return match.id;
  }
  return groups[0]?.id ?? null;
}

/** S-207 — why the unpriced choice was replaced by its priced twin. */
export const PRICED_TWIN_NOTE = "este tem preço; o orçamento funciona";

/** S-207 — the warning before a model with no price can serve the tutor. */
export const UNPRICED_MODEL_CONFIRM = "sem preço o orçamento não consegue limitar gastos; usar mesmo assim?";

/**
 * The searchable model list: grouped rows, a provider `<select>` only when the
 * id has several providers and "Aplicar". S-207 removes the "usar como padrão"
 * switch: every choice is saved as the default, so it survives a restart.
 * Returns the groups and an `apply()` that hands the choice to the page.
 */
export function renderModelPicker(container, catalog, documentRef, handlers = {}) {
  const models = catalog !== null && typeof catalog === "object" && Array.isArray(catalog.models) ? catalog.models : [];
  const providers =
    catalog !== null && typeof catalog === "object" && Array.isArray(catalog.providers) ? catalog.providers : [];
  const groups = modelGroups(models, providers);
  const chosen = chosenModel(catalog);
  const radios = new Map();
  const selects = new Map();
  const selectedProviders = new Map();
  let selectedId = initialModelId(groups, catalog);
  let opened = false;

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

  const providerFor = (group) =>
    selectedProviders.get(group.id) ??
    (chosen !== null && chosen.id === group.id && typeof chosen.provider === "string"
      ? chosen.provider
      : groupProvider(group, providers));

  const fieldLabel = () => {
    const group = groups.find((entry) => entry.id === selectedId) ?? null;
    return modelFieldLabel(group, providers, group === null ? undefined : providerFor(group));
  };

  container.replaceChildren();
  const current = ui.button(documentRef, {
    label: fieldLabel(),
    kind: "secondary",
    className: "combobox__current model-current",
    onClick: () => toggle(),
  });
  setAttributeSafe(current, "aria-haspopup", "listbox");
  setAttributeSafe(current, "aria-expanded", "false");

  const panel = domElement(documentRef, "div", "combobox__panel model-dropdown");
  panel.hidden = true;
  const search = ui.input(documentRef, {
    type: "search",
    className: "input combobox__search model-search",
    placeholder: "buscar modelo",
    autocomplete: "off",
  });
  const list = domElement(documentRef, "div", "combobox__list model-list");
  const note = domElement(documentRef, "p", "area-note", "");
  if (pricedTwin !== null) note.textContent = PRICED_TWIN_NOTE;
  const applyButton = ui.button(documentRef, { label: "Aplicar", kind: "primary", className: "model-apply" });
  const footer = domElement(documentRef, "div", "model-footer");
  footer.append(applyButton);

  const close = () => {
    opened = false;
    panel.hidden = true;
    setAttributeSafe(current, "aria-expanded", "false");
  };
  const open = () => {
    opened = true;
    panel.hidden = false;
    setAttributeSafe(current, "aria-expanded", "true");
    if (typeof search.focus === "function") search.focus();
  };
  const toggle = () => (opened ? close() : open());

  const updateCurrent = () => {
    current.textContent = fieldLabel();
  };

  /** S-187 — the key field appears right below the model of a provider without key. */
  const keyEditor = (group, provider) => {
    if (typeof handlers.key?.save !== "function") return null;
    const box = domElement(documentRef, "div", "model-key");
    const input = ui.input(documentRef, {
      type: "password",
      className: "input model-key-input",
      autocomplete: "off",
      placeholder: "nova chave",
    });
    const save = ui.button(documentRef, {
      label: "Salvar e usar",
      kind: "primary",
      className: "model-key-save",
      onClick: () => {
        const value = typeof input.value === "string" ? input.value : "";
        if (value.trim().length === 0) return;
        selectedId = group.id;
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
    return box;
  };

  const providerSection = (provider, rows, collapsed) => {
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
    for (const row of rows) body.append(row);
    box.append(body);
    return box;
  };

  const modelRow = (group, provider) => {
    const row = ui.radioCard(documentRef, {
      label: group.label,
      name: "model-choice",
      value: group.id,
      checked: group.id === selectedId,
      className: "model-row",
      inputClassName: "model-radio",
      onChange: () => {
        selectedId = group.id;
        selectedProviders.set(group.id, provider);
        note.textContent = "";
        updateCurrent();
        renderList();
        if (providerConfigured(provider, providers)) close();
      },
    });
    radios.set(group.id, row.control);
    // S-187 — the id once, in the technical line, never beside the provider.
    row.append(domElement(documentRef, "span", "sep", " "), domElement(documentRef, "span", "model-id", group.id));
    // S-179 — the catalog provider id stays visible next to every model.
    row.append(
      domElement(documentRef, "span", "sep", " "),
      domElement(documentRef, "span", "model-provider-ids", group.providers.map((entry) => entry.provider).join(" · ")),
    );
    row.append(
      domElement(documentRef, "span", "sep", " "),
      domElement(documentRef, "span", "model-price", modelPriceLabel(group)),
    );
    if (group.image) row.append(domElement(documentRef, "span", "tag image", "lê imagem"));
    if (group.unpriced) {
      const tag = domElement(documentRef, "span", "tag unpriced", modelPriceLabel(group));
      tag.title = "o orçamento não está contando o gasto deste modelo";
      row.append(tag);
    }

    if (group.providers.length > 1) {
      const select = ui.select(documentRef, {
        className: "model-provider",
        onChange: () => {
          selectedProviders.set(group.id, select.value);
          updateCurrent();
          renderList();
        },
      });
      for (const entry of group.providers) {
        const option = domElement(
          documentRef,
          "option",
          undefined,
          `${providerDisplayLabel(entry.provider, providers)} (${entry.provider})`,
        );
        option.value = entry.provider;
        select.append(option);
      }
      select.value = provider;
      selects.set(group.id, select);
      row.append(select);
    }

    if (!providerConfigured(provider, providers)) {
      const editor = keyEditor(group, provider);
      if (editor !== null) {
        const wrapper = domElement(documentRef, "div", "model-row-wrap");
        wrapper.append(row, editor);
        return wrapper;
      }
    }
    return row;
  };

  const renderList = () => {
    list.replaceChildren();
    radios.clear();
    selects.clear();
    const visible = filterModelGroups(groups, search.value);
    const byProvider = new Map();
    for (const group of visible) {
      const provider = providerFor(group);
      const rows = byProvider.get(provider) ?? [];
      rows.push(modelRow(group, provider));
      byProvider.set(provider, rows);
    }

    const configured = providers
      .filter((provider) => provider !== null && typeof provider === "object" && provider.keyConfigured === true)
      .map((provider) => provider.id);
    const others = [...byProvider.keys()].filter((provider) => !configured.includes(provider));
    const ordered = [
      ...configured.filter((provider) => byProvider.has(provider)),
      ...others.sort((left, right) =>
        providerDisplayLabel(left, providers).localeCompare(providerDisplayLabel(right, providers)),
      ),
    ];

    let configuredShown = 0;
    for (const provider of ordered) {
      const rows = byProvider.get(provider) ?? [];
      const collapsed = !configured.includes(provider);
      if (!collapsed) configuredShown += 1;
      list.append(providerSection(provider, rows, collapsed));
    }
    if (configuredShown === 0 && ordered.length === 0) {
      list.append(domElement(documentRef, "p", "area-note", "nenhum modelo encontrado."));
    }
  };

  const select = (id) => {
    if (!groups.some((group) => group.id === id)) return false;
    selectedId = id;
    const radio = radios.get(id);
    if (radio !== undefined) radio.checked = true;
    note.textContent = "";
    updateCurrent();
    return true;
  };

  const choose = (provider, id) => {
    const group = groups.find((entry) => entry.id === id);
    if (group === undefined) return null;
    selectedId = id;
    selectedProviders.set(id, provider);
    updateCurrent();
    renderList();
    if (providerConfigured(provider, providers)) close();
    return typeof list.querySelector === "function" ? (list.querySelector(".model-key") ?? null) : null;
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

  const apply = async () => {
    const group = groups.find((entry) => entry.id === selectedId) ?? groups[0];
    if (group === undefined) {
      note.textContent = "escolha um modelo.";
      return null;
    }
    const providerSelect = selects.get(group.id);
    const provider = providerSelect !== undefined ? providerSelect.value : providerFor(group);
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
      note.textContent = `modelo ${choice.provider}/${choice.modelId} aplicado e salvo.`;
      return result ?? choice;
    } catch (error) {
      note.textContent = `falha ao aplicar: ${String(error)}`;
      return null;
    }
  };

  search.addEventListener("input", renderList);
  applyButton.addEventListener("click", () => {
    void apply();
  });
  panel.append(ui.field(documentRef, { label: "Buscar modelo", control: search }), list, footer, note);
  renderList();
  container.append(current, panel);

  return {
    groups,
    select,
    apply,
    choose,
    open,
    close,
    toggle,
    panel,
    search,
    current,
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

/**
 * One provider row: status, password field and Salvar/Remover. After Salvar
 * the field is cleared and only the masked hint from the server is shown.
 */
export function renderKeyRow(provider, handlers = {}, documentRef) {
  let current =
    provider !== null && typeof provider === "object"
      ? provider
      : { id: "", label: "", keyConfigured: false, keyHint: null, env: null };
  const element = domElement(documentRef, "div", "key-row");
  const head = domElement(documentRef, "div", "key-head");
  const labels =
    Array.isArray(current.labels) && current.labels.length > 0
      ? current.labels.filter((entry) => typeof entry === "string" && entry.length > 0)
      : [];
  const label =
    labels.length > 0
      ? labels.join(" · ")
      : typeof current.label === "string" && current.label.length > 0
        ? current.label
        : String(current.id ?? "");
  head.append(domElement(documentRef, "span", "key-provider", label));
  const status = domElement(documentRef, "span", "key-status", keyStatus(current));
  head.append(domElement(documentRef, "span", "sep", " "), status);

  const input = ui.input(documentRef, {
    type: "password",
    className: "input key-input",
    autocomplete: "off",
    placeholder:
      typeof current.env === "string" && current.env.length > 0 ? `nova chave (${current.env})` : "nova chave",
  });
  const save = ui.button(documentRef, { label: "Salvar", className: "key-save" });
  const change = ui.button(documentRef, { label: "trocar", kind: "quiet", className: "key-change" });
  const remove = ui.button(documentRef, { label: "remover", className: "key-remove" });
  const note = domElement(documentRef, "p", "area-note", "");
  const editor = ui.field(documentRef, { label: "Nova chave", control: input, className: "key-editor" });
  element.append(head, editor, save, change, remove, note);
  if (current.keyConfigured === true) {
    editor.hidden = true;
    save.hidden = true;
    change.addEventListener("click", () => {
      editor.hidden = !editor.hidden;
      save.hidden = editor.hidden;
    });
  }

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
      status.textContent = keyStatus(current);
      return result;
    } catch (error) {
      note.textContent = `falha ao salvar: ${String(error)}`;
      return null;
    } finally {
      save.disabled = false;
    }
  };

  const removeValue = async () => {
    remove.disabled = true;
    note.textContent = "reiniciando o Pi para atualizar as chaves…";
    try {
      const result = typeof handlers.remove === "function" ? await handlers.remove(String(current.id)) : null;
      input.value = "";
      note.textContent = "";
      current = { ...current, keyConfigured: false, keyHint: null };
      status.textContent = keyStatus(current);
      return result;
    } catch (error) {
      note.textContent = `falha ao remover: ${String(error)}`;
      return null;
    } finally {
      remove.disabled = false;
    }
  };

  save.addEventListener("click", () => {
    void saveValue();
  });
  remove.addEventListener("click", () => {
    void removeValue();
  });

  return { element, input, status, note, save: saveValue, remove: removeValue };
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
 * The "Rotina" week grid: minutes per day and the future exceptions. Editing a
 * day sends `/routine set <dia> <início>-<fim>` (or `/routine clear <dia>` for
 * zero minutes); "Adicionar exceção" sends `/routine exception <data> …`.
 */
export function renderRoutineSection(view, container, documentRef, handlers = {}) {
  container.replaceChildren();
  const onCommand = commandOf(handlers);
  const days = new Map();
  if (view === null || typeof view !== "object") {
    container.append(ui.loading(documentRef, { label: "carregando rotina…" }));
    return { days, addException: () => null };
  }

  const timeZone = typeof view.timeZone === "string" && view.timeZone.length > 0 ? view.timeZone : "UTC";
  const weekly = typeof view.weeklyMinutes === "number" ? view.weeklyMinutes : 0;
  container.append(domElement(documentRef, "p", "area-note", `${timeZone} · ${weekly} min por semana`));

  const grid = domElement(documentRef, "div", "routine-grid");
  const given = Array.isArray(view.days) ? view.days.filter((day) => day !== null && typeof day === "object") : [];
  // S-191 — the design is always a seven-day week. A partial view still paints
  // every day: the missing ones read zero minutes and can be filled in.
  const listed = WEEK_DAYS.map((fallback) => {
    const match = given.find(
      (day) => day.key === fallback.key || (typeof day.key !== "string" && day.weekday === fallback.weekday),
    );
    return match === undefined ? { ...fallback, minutes: 0 } : { ...fallback, ...match };
  });
  for (const day of listed) {
    if (day === null || typeof day !== "object") continue;
    const fallback = WEEK_DAYS.find((entry) => entry.weekday === day.weekday) ?? WEEK_DAYS[0];
    const key = typeof day.key === "string" && day.key.length > 0 ? day.key : fallback.key;
    const row = domElement(documentRef, "div", "routine-day");
    const startInput = markCommand(
      ui.input(documentRef, {
        type: "text",
        className: "input routine-start",
        value: typeof day.start === "string" ? day.start : "19:00",
        placeholder: "HH:MM",
      }),
      "routine set",
    );
    const minutesInput = markCommand(
      ui.input(documentRef, {
        type: "number",
        className: "input routine-minutes",
        min: 0,
        step: 5,
        value: String(typeof day.minutes === "number" ? day.minutes : 0),
      }),
      "routine set",
    );

    const save = () => {
      const minutes = Math.max(0, Math.round(Number(minutesInput.value)));
      if (!Number.isFinite(minutes)) return null;
      const start = clockOf(startInput.value) ?? clockOf(day.start) ?? clockOf("19:00");
      const formatted = `${String(Math.floor(start / 60)).padStart(2, "0")}:${String(start % 60).padStart(2, "0")}`;
      if (minutes <= 0) {
        onCommand(`/routine clear ${key}`);
        return `/routine clear ${key}`;
      }
      const end = addMinutes(formatted, minutes);
      const command = `/routine set ${key} ${formatted}-${end}`;
      onCommand(command);
      return command;
    };

    minutesInput.addEventListener("change", save);
    startInput.addEventListener("change", save);
    row.append(
      domElement(documentRef, "span", "routine-day-label", typeof day.label === "string" ? day.label : key),
      ui.field(documentRef, { label: "Início", control: startInput, className: "routine-start-field" }),
      ui.field(documentRef, { label: "Minutos", control: minutesInput, className: "routine-minutes-field" }),
    );
    grid.append(row);
    days.set(key, { row, startInput, minutesInput, save });
  }
  container.append(grid);

  const exceptions = domElement(documentRef, "ul", "routine-exceptions");
  for (const entry of Array.isArray(view.exceptions) ? view.exceptions : []) {
    const text = typeof entry.text === "string" ? entry.text : "—";
    exceptions.append(domElement(documentRef, "li", "routine-exception-line", `${entry.date} · ${text}`));
  }
  container.append(exceptions);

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

  return { days, addException };
}

/**
 * "Dados e backups": the data folder, the last backup, "Fazer backup agora"
 * and the records. A restore is sent only after the in-page confirmation.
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
  container.append(domElement(documentRef, "p", "area-note", `pasta de dados: ${folder}`));

  const toolbar = domElement(documentRef, "div", "backup-toolbar");
  const backupButton = markCommand(
    ui.button(documentRef, {
      label: "Fazer backup agora",
      className: "backup-now",
      onClick: () => onCommand("/backup"),
    }),
    "backup",
  );
  const listButton = markCommand(
    ui.button(documentRef, {
      label: "Listar backups",
      className: "backup-refresh",
      onClick: () => onCommand("/backup list"),
    }),
    "backup list",
  );
  const folderButton = ui.button(documentRef, { label: "Trocar pasta", className: "backup-folder" });
  const folderNote = domElement(documentRef, "p", "area-note", "");
  folderButton.addEventListener("click", () => {
    folderNote.textContent =
      "Para trocar a pasta, feche o Learning_OS e abra de novo com LEARNING_OS_DATA_DIR apontando " +
      "para a nova pasta; esta página não move os dados.";
  });
  toolbar.append(backupButton, listButton, folderButton);
  container.append(toolbar, folderNote);

  const last = view.last;
  container.append(
    domElement(
      documentRef,
      "p",
      "backup-last",
      last === null || last === undefined
        ? "último backup: nenhum"
        : `último backup: ${last.backupId} · ${last.createdAt} · ${last.bytes} bytes`,
    ),
  );

  const list = domElement(documentRef, "ul", "backup-list");
  const rows = new Map();
  const boxes = new Map();

  const confirm = (backupId) => {
    const command = `/backup restore ${backupId}`;
    onCommand(command);
    const box = boxes.get(backupId);
    if (box !== undefined && typeof box.remove === "function") box.remove();
    boxes.delete(backupId);
    return command;
  };

  const restore = (backupId) => {
    const record = records.find((entry) => entry.backupId === backupId);
    const row = rows.get(backupId);
    if (record === undefined || row === undefined) return null;
    const previous = boxes.get(backupId);
    if (previous !== undefined && typeof previous.remove === "function") previous.remove();
    const box = domElement(documentRef, "div", "backup-confirm");
    box.append(
      domElement(
        documentRef,
        "p",
        "area-note",
        `Restaurar ${record.backupId}? O estado atual vai primeiro para um backup pré-restauração (pre-restore).`,
      ),
    );
    const yes = markCommand(
      ui.button(documentRef, {
        label: "Confirmar restauração",
        kind: "primary",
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

  for (const record of records) {
    const row = domElement(documentRef, "li", "backup-record");
    row.append(
      domElement(
        documentRef,
        "span",
        "backup-line",
        `${record.backupId} · ${record.kind} · ${record.bytes} bytes · ${record.createdAt} · ${record.reason}`,
      ),
    );
    const verify = markCommand(
      ui.button(documentRef, {
        label: "Verificar",
        className: "backup-verify",
        onClick: () => onCommand(`/backup verify ${record.backupId}`),
      }),
      "backup verify",
    );
    const button = markCommand(
      ui.button(documentRef, {
        label: "Restaurar",
        className: "backup-restore",
        onClick: () => restore(record.backupId),
      }),
      "backup restore",
    );
    row.append(verify, button);
    rows.set(record.backupId, row);
    list.append(row);
  }
  container.append(list);

  return { records, restore, confirm };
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
      `último sync: ${typeof view.lastSync === "string" && view.lastSync.length > 0 ? view.lastSync : "nunca"}`,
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

  const toolbar = domElement(documentRef, "div", "sync-toolbar");
  const saveButton = ui.button(documentRef, { label: "Salvar", className: "sync-save" });
  const save = () => {
    const settings = {
      folder: String(folderInput.value ?? "").trim(),
      autoExport: autoExportInput.control.checked === true,
    };
    if (typeof handlers.save !== "function") {
      note.textContent = "a pasta não foi salva.";
      return null;
    }
    try {
      const result = handlers.save(settings);
      if (result !== null && typeof result === "object" && typeof result.then === "function") {
        result.catch((error) => {
          note.textContent = `falha ao salvar: ${String(error)}`;
        });
      }
      note.textContent = "pasta e exportação ao sair salvos.";
      return settings;
    } catch (error) {
      note.textContent = `falha ao salvar: ${String(error)}`;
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
        `Este computador (${String(local.deviceName ?? device)}): ${Number(local.sessions ?? 0)} sessões · última atividade ${String(local.at ?? "nunca")}.`,
      ),
      domElement(
        documentRef,
        "p",
        "area-note sync-conflict-remote",
        `Outro computador (${String(remote.deviceName ?? "o outro")}): ${Number(remote.sessions ?? 0)} sessões · pacote de ${String(remote.at ?? "data desconhecida")}.`,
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
        kind: "primary",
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
  const list = domElement(documentRef, "ul", "profile-list");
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
      note.textContent = "nome inválido: use letras minúsculas, números e hífen (até 32).";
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
 * "Orçamento": the saved limits, the current spend, the fields and
 * "Atualizar o orçamento". Only session and month have a harness limit
 * (`src/core/budget.ts`); the day amount is spend, never a limit, so no field
 * sends a `/budget set day` the command would refuse. S-201 keeps
 * `/budget reset` out of the web: it is an operator command (`terminalOnly` in
 * the map).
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

  const grid = domElement(documentRef, "div", "budget-grid");
  const sessionInput = ui.input(documentRef, {
    type: "number",
    className: "input budget-session",
    step: 0.05,
    min: 0,
    value: String(limits.sessionUsd ?? defaults.sessionUsd),
  });
  const monthInput = ui.input(documentRef, {
    type: "number",
    className: "input budget-month",
    step: 1,
    min: 0,
    value: String(limits.monthUsd ?? defaults.monthUsd),
  });

  grid.append(
    ui.field(documentRef, {
      label: "Limite por sessão (US$)",
      hint: "o tutor para quando a sessão passa deste valor",
      control: sessionInput,
      className: "budget-field",
    }),
    ui.field(documentRef, {
      label: "Limite por mês (US$)",
      hint: "o tutor para quando o mês passa deste valor",
      control: monthInput,
      className: "budget-field",
    }),
  );
  container.append(grid);
  container.append(
    domElement(
      documentRef,
      "p",
      "area-note budget-usage",
      `gasto: sessão US$ ${usd(usage.sessionUsd)} · hoje US$ ${usd(usage.dayUsd)} · mês US$ ${usd(usage.monthUsd)}`,
    ),
  );

  const toolbar = domElement(documentRef, "div", "budget-toolbar");
  const saveButton = markCommand(
    ui.button(documentRef, { label: "Salvar limites", className: "budget-save" }),
    "budget set",
  );
  const refreshButton = markCommand(
    ui.button(documentRef, {
      label: "Atualizar o orçamento",
      className: "budget-refresh",
      onClick: () => onCommand("/budget"),
    }),
    "budget",
  );
  container.append(toolbar);

  const save = () => {
    const commands = [];
    const session = Number(sessionInput.value);
    if (Number.isFinite(session) && session >= 0) commands.push(`/budget set session ${session}`);
    const month = Number(monthInput.value);
    if (Number.isFinite(month) && month >= 0) commands.push(`/budget set month ${month}`);
    for (const command of commands) onCommand(command);
    return commands;
  };
  saveButton.addEventListener("click", save);
  toolbar.append(saveButton, refreshButton);

  container.append(
    domElement(
      documentRef,
      "p",
      "area-note",
      `padrão: sessão US$ ${usd(defaults.sessionUsd)} · mês US$ ${usd(defaults.monthUsd)}`,
    ),
  );

  return { sessionInput, monthInput, save };
}

/** `0.5` → `0,50`; the learner's decimal comma, two places. */
function usd(value) {
  const number = Number(value);
  return Number.isFinite(number) ? number.toFixed(2).replace(".", ",") : "—";
}

/** "Aparência": claro, escuro or igual ao sistema (S-142 `applyTheme`). */
export function renderAppearanceSection(current, container, documentRef, handlers = {}) {
  container.replaceChildren();
  const select = ui.select(documentRef, { className: "select theme-select" });
  for (const choice of [
    { value: "light", label: "claro" },
    { value: "dark", label: "escuro" },
    { value: "system", label: "igual ao sistema" },
  ]) {
    const option = domElement(documentRef, "option", undefined, choice.label);
    option.value = choice.value;
    select.append(option);
  }
  select.value = current === "light" || current === "dark" ? current : "system";

  const choose = (choice) => {
    const value = choice === "light" || choice === "dark" ? choice : "system";
    select.value = value;
    if (typeof handlers.theme === "function") handlers.theme(value);
    else applyTheme(value, documentRef);
    return value;
  };
  select.addEventListener("change", () => choose(select.value));
  container.append(ui.field(documentRef, { label: "Tema", control: select }));
  return { select, choose };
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

/**
 * S-167 — "Lembretes": the generated .ics file, the automatic rewrite and the
 * browser permission. The page writes nothing itself: `ics` and `auto` are
 * slash commands, and the browser permission is display only.
 *
 * S-201 — the section lives in Revisões: "Baixar calendário (.ics)" sends
 * `/remind ics` and downloads the file through the asset URL the view carries,
 * the switch answers `/remind auto on|off` and the status line shows the
 * `/remind status` text. The two phone sentences explain how to import it.
 */
export function renderRemindersSection(view, container, documentRef, handlers = {}) {
  container.replaceChildren();
  const onCommand = commandOf(handlers);
  const data = view !== null && typeof view === "object" ? view : {};
  const viewRef = documentRef?.defaultView ?? globalThis;
  const path = typeof data.path === "string" && data.path.length > 0 ? data.path : "learning-os.ics";
  const settings = data.settings !== null && typeof data.settings === "object" ? data.settings : {};
  const statusText =
    typeof data.status === "string" && data.status.length > 0
      ? data.status
      : typeof data.statusText === "string" && data.statusText.length > 0
        ? data.statusText
        : `arquivo do calendário: ${path}`;
  const assetUrl = typeof data.assetUrl === "string" ? data.assetUrl : "";

  container.append(domElement(documentRef, "p", "area-note", `arquivo do calendário: ${path}`));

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

  const toolbar = domElement(documentRef, "div", "reminder-toolbar");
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
  const browserButton = ui.button(documentRef, { label: "", className: "reminder-browser" });
  const status = domElement(documentRef, "p", "area-note reminder-status", statusText);
  const permission = domElement(documentRef, "p", "area-note reminder-permission", "");
  toolbar.append(generate, statusButton, browserButton);
  container.append(toolbar, status, permission);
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

  const phone = domElement(documentRef, "div", "reminder-phone-help");
  phone.append(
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

  const setBrowserLabel = () => {
    const on = browserRemindersEnabled(viewRef);
    browserButton.textContent = on ? "Desativar lembretes no navegador" : "Ativar lembretes no navegador";
    if (!on) permission.textContent = "";
  };

  const enable = async () => {
    const answer =
      typeof handlers.permission === "function"
        ? await handlers.permission()
        : await requestReminderPermission(viewRef);
    if (answer !== "granted") {
      permission.textContent = "permissão não concedida — o navegador não mostrará lembretes.";
      return answer;
    }
    setBrowserRemindersEnabled(viewRef, true);
    if (typeof handlers.start === "function") await handlers.start();
    else await startBrowserReminders(viewRef);
    permission.textContent = "lembretes ligados enquanto esta aba estiver aberta.";
    setBrowserLabel();
    return answer;
  };

  const disable = () => {
    setBrowserRemindersEnabled(viewRef, false);
    if (typeof handlers.stop === "function") handlers.stop();
    else stopBrowserReminders();
    setBrowserLabel();
    permission.textContent = "lembretes do navegador desligados.";
    return false;
  };

  browserButton.addEventListener("click", () => {
    if (browserRemindersEnabled(viewRef)) disable();
    else void enable();
  });

  setBrowserLabel();
  if (browserRemindersEnabled(viewRef) && permissionState(viewRef) === "granted") {
    permission.textContent = "lembretes ligados enquanto esta aba estiver aberta.";
  }

  return {
    auto: autoBox,
    generate,
    download: downloadIcs,
    browser: browserButton,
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
      note.textContent = `não foi possível encerrar: ${String(error)}`;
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

/**
 * The Configuração area: model picker, key rows, the V3.2 sections and the
 * optional feature toggles. Pure rendering; `boot()` supplies the fetch-backed
 * handlers. The key value only travels from the field to the handler.
 *
 * In a live browser the routine, backup, profile and budget payloads are read
 * from `/api/view/config.*`; the unit tests pass them in `config` instead.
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

  const modelsJsonCard = renderModelsJsonCard(data.modelsJson, documentRef, { copyPath: handlers.copyPath });
  if (modelsJsonCard !== null) body.append(modelsJsonCard);

  const modelSection = domElement(documentRef, "section", "area-group config-block");
  modelSection.append(domElement(documentRef, "h3", undefined, "Modelo do tutor"));
  const modelBody = domElement(documentRef, "div", "config-model");
  modelSection.append(modelBody);
  let model = renderModelPicker(modelBody, config, documentRef, handlers.model ?? {});
  body.append(modelSection);

  const keySection = domElement(documentRef, "section", "area-group config-block");
  keySection.append(domElement(documentRef, "h3", undefined, "Chaves de API"));
  const keys = new Map();
  if (providerList.length === 0)
    keySection.append(domElement(documentRef, "p", "area-note", "nenhum provedor conhecido."));
  for (const provider of providerList) {
    const row = renderKeyRow(provider, handlers.key ?? {}, documentRef);
    keys.set(String(provider.id), row);
    // S-187 — the list shows only providers that already have a key.
    if (provider.keyConfigured === true) keySection.append(row.element);
  }

  const missing = providerList.filter((provider) => provider.keyConfigured !== true);
  const addKey = ui.button(documentRef, {
    label: "Adicionar chave de outro provedor",
    kind: "secondary",
    className: "key-add",
  });
  const addPicker = domElement(documentRef, "div", "key-add-picker");
  addPicker.hidden = true;
  const picker = ui.combobox(documentRef, {
    placeholder: "buscar provedor",
    groups: [
      {
        id: "with-key",
        label: "com chave",
        items: providerList
          .filter((provider) => provider.keyConfigured === true)
          .map((provider) => ({
            id: String(provider.id),
            label: providerDisplayLabel(String(provider.id), providerList),
          })),
      },
      {
        id: "others",
        label: "outros provedores",
        collapsed: true,
        items: missing.map((provider) => ({
          id: String(provider.id),
          label: providerDisplayLabel(String(provider.id), providerList),
        })),
      },
    ],
    onSelect: (item) => {
      const row = keys.get(String(item.id));
      if (row === undefined) return;
      addPicker.hidden = true;
      if (row.element.parentNode === null || row.element.parentNode === undefined) {
        if (typeof keySection.insertBefore === "function") keySection.insertBefore(row.element, addKey);
        else keySection.append(row.element);
      }
    },
  });
  addPicker.append(picker);
  addKey.addEventListener("click", () => {
    addPicker.hidden = !addPicker.hidden;
  });
  keySection.append(addKey, addPicker);
  if (missing.length === 0) addKey.hidden = true;
  keySection.append(
    domElement(
      documentRef,
      "p",
      "area-note",
      "a chave é gravada apenas no auth.json local e nunca é exibida de volta.",
    ),
  );
  body.append(keySection);

  const routineSection = domElement(documentRef, "section", "area-group config-block");
  routineSection.append(domElement(documentRef, "h3", undefined, "Rotina"));
  const routineBody = domElement(documentRef, "div", "config-routine");
  routineSection.append(routineBody);
  body.append(routineSection);
  const routine = renderRoutineSection(data.routine ?? null, routineBody, documentRef, { onCommand });

  const backupSection = domElement(documentRef, "section", "area-group config-block");
  backupSection.append(domElement(documentRef, "h3", undefined, "Dados e backups"));
  const backupBody = domElement(documentRef, "div", "config-backups");
  backupSection.append(backupBody);
  body.append(backupSection);
  const backups = renderBackupsSection(data.backups ?? null, backupBody, documentRef, { onCommand });

  const syncSection = domElement(documentRef, "section", "area-group config-block");
  syncSection.append(domElement(documentRef, "h3", undefined, "Dois computadores"));
  const syncBody = domElement(documentRef, "div", "config-sync");
  syncSection.append(syncBody);
  body.append(syncSection);
  const sync = renderSyncSection(data.sync ?? null, syncBody, documentRef, { onCommand, save: handlers.sync?.save });

  const appearanceSection = domElement(documentRef, "section", "area-group config-block");
  appearanceSection.append(domElement(documentRef, "h3", undefined, "Aparência"));
  const appearanceBody = domElement(documentRef, "div", "config-appearance");
  appearanceSection.append(appearanceBody);
  body.append(appearanceSection);
  const appearance = renderAppearanceSection(
    typeof data.theme === "string" ? data.theme : currentTheme(documentRef),
    appearanceBody,
    documentRef,
    { theme: handlers.theme },
  );

  const budgetSection = domElement(documentRef, "section", "area-group config-block");
  budgetSection.append(domElement(documentRef, "h3", undefined, "Orçamento"));
  const budgetBody = domElement(documentRef, "div", "config-budget");
  budgetSection.append(budgetBody);
  body.append(budgetSection);
  const budget = renderBudgetSection(data.budget ?? null, budgetBody, documentRef, { onCommand });

  const profileSection = domElement(documentRef, "section", "area-group config-block");
  profileSection.append(domElement(documentRef, "h3", undefined, "Perfis"));
  const profileBody = domElement(documentRef, "div", "config-profiles");
  profileSection.append(profileBody);
  body.append(profileSection);
  const profiles = renderProfilesSection(data.profiles ?? null, profileBody, documentRef, { onCommand });

  const featureSection = domElement(documentRef, "section", "area-group config-block");
  featureSection.append(domElement(documentRef, "h3", undefined, "Opcionais"));
  const featureBody = domElement(documentRef, "div", "config-features");
  featureSection.append(featureBody);
  body.append(featureSection);
  const toggles = renderFeatureToggles(featureList, featureBody, documentRef, handlers.feature ?? {});

  const shutdownSection = domElement(documentRef, "section", "area-group config-block");
  shutdownSection.append(domElement(documentRef, "h3", undefined, "Sistema"));
  const shutdownBody = domElement(documentRef, "div", "config-system");
  shutdownSection.append(shutdownBody);
  body.append(shutdownSection);
  const shutdown = renderShutdownSection(shutdownBody, documentRef, { shutdown: handlers.shutdown });

  const result = {
    model,
    keys,
    toggles,
    routine,
    backups,
    sync,
    appearance,
    budget,
    profiles,
    shutdown,
    modelsJsonCard,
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
              title: "não carregou",
              text: `falha ao carregar ${area}: ${String(error)}`,
              action: again,
            }),
          );
        });
    };
    if (data.routine === undefined || data.routine === null) {
      refresh(
        "config.rotina",
        (payload) => {
          result.routine = renderRoutineSection(payload, routineBody, documentRef, { onCommand });
        },
        routineBody,
      );
    }
    if (data.backups === undefined || data.backups === null) {
      refresh(
        "config.backups",
        (payload) => {
          result.backups = renderBackupsSection(payload, backupBody, documentRef, { onCommand });
        },
        backupBody,
      );
    }
    if (data.sync === undefined || data.sync === null) {
      refresh(
        "config.sync",
        (payload) => {
          result.sync = renderSyncSection(payload, syncBody, documentRef, { onCommand, save: handlers.sync?.save });
        },
        syncBody,
      );
    }
    if (data.budget === undefined || data.budget === null) {
      refresh(
        "config.orcamento",
        (payload) => {
          result.budget = renderBudgetSection(payload, budgetBody, documentRef, { onCommand });
        },
        budgetBody,
      );
    }
    if (data.profiles === undefined || data.profiles === null) {
      refresh(
        "config.perfis",
        (payload) => {
          result.profiles = renderProfilesSection(payload, profileBody, documentRef, { onCommand });
        },
        profileBody,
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
