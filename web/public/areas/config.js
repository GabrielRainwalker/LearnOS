/**
 * S-142 — the Configurações area (client-side, S-132).
 *
 * The model picker, the provider key rows and the optional feature toggles.
 * The key value only travels from the password field to the handler; it is
 * never stored in the view model and never rendered back.
 */

function domElement(documentRef, tag, className, text) {
  const node = documentRef.createElement(tag);
  if (className) node.className = className;
  if (text !== undefined) node.textContent = text;
  return node;
}
const IMAGE_INPUT = "image";

/**
 * S-132 — groups catalog entries by model id. The same id offered by two
 * providers is one group with two provider choices (S-131 returns one entry
 * per provider). A group reads images when any of its entries does.
 *
 * @returns {{ id: string, label: string, image: boolean, reasoning: boolean,
 *   providers: { provider: string, label: string }[] }[]}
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
    const group = groups.get(model.id) ?? { id: model.id, label, image: false, reasoning: false, providers: [] };
    if (Array.isArray(model.input) && model.input.includes(IMAGE_INPUT)) group.image = true;
    if (model.reasoning === true) group.reasoning = true;
    if (!group.providers.some((entry) => entry.provider === model.provider)) {
      group.providers.push({ provider: model.provider, label: providerLabels.get(model.provider) ?? model.provider });
    }
    groups.set(model.id, group);
  }

  const grouped = [...groups.values()];
  for (const group of grouped) {
    group.providers.sort((left, right) => left.provider.localeCompare(right.provider));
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

/**
 * The searchable model list: grouped rows, a provider `<select>` only when the
 * id has several providers, the "usar como padrão" checkbox and "Aplicar".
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
  let selectedId = initialModelId(groups, catalog);

  container.replaceChildren();
  const search = domElement(documentRef, "input", "model-search");
  search.type = "search";
  search.placeholder = "buscar modelo";
  search.autocomplete = "off";
  const list = domElement(documentRef, "div", "model-list");
  const note = domElement(documentRef, "p", "area-note", "");
  const defaultToggle = domElement(documentRef, "input", "model-default");
  defaultToggle.type = "checkbox";
  const defaultLabel = domElement(documentRef, "label", "model-default-label");
  defaultLabel.append(defaultToggle, domElement(documentRef, "span", undefined, "usar como padrão"));
  const applyButton = domElement(documentRef, "button", "model-apply", "Aplicar");
  applyButton.type = "button";
  const footer = domElement(documentRef, "div", "model-footer");
  footer.append(defaultLabel, applyButton);

  const renderList = () => {
    list.replaceChildren();
    radios.clear();
    selects.clear();
    const visible = filterModelGroups(groups, search.value);
    for (const group of visible) {
      const row = domElement(documentRef, "div", "model-row");
      const radio = domElement(documentRef, "input", "model-radio");
      radio.type = "radio";
      radio.name = "model-choice";
      radio.value = group.id;
      radio.checked = group.id === selectedId;
      radio.addEventListener("change", () => {
        selectedId = group.id;
        note.textContent = "";
      });
      radios.set(group.id, radio);
      row.append(radio, domElement(documentRef, "span", "model-name", `${group.label} · ${group.id}`));
      if (group.image) row.append(domElement(documentRef, "span", "tag image", "lê imagem"));

      if (group.providers.length > 1) {
        const select = domElement(documentRef, "select", "model-provider");
        for (const entry of group.providers) {
          const option = domElement(documentRef, "option", undefined, `${entry.label} (${entry.provider})`);
          option.value = entry.provider;
          select.append(option);
        }
        if (chosen !== null && chosen.id === group.id && typeof chosen.provider === "string") {
          select.value = chosen.provider;
        }
        selects.set(group.id, select);
        row.append(select);
      } else {
        row.append(domElement(documentRef, "span", "model-provider-name", group.providers[0]?.provider ?? "—"));
      }
      list.append(row);
    }
    if (visible.length === 0) list.append(domElement(documentRef, "p", "area-note", "nenhum modelo encontrado."));
  };

  const select = (id) => {
    if (!groups.some((group) => group.id === id)) return false;
    selectedId = id;
    const radio = radios.get(id);
    if (radio !== undefined) radio.checked = true;
    note.textContent = "";
    return true;
  };

  const apply = async () => {
    const group = groups.find((entry) => entry.id === selectedId) ?? groups[0];
    if (group === undefined) {
      note.textContent = "escolha um modelo.";
      return null;
    }
    const providerSelect = selects.get(group.id);
    const provider = providerSelect !== undefined ? providerSelect.value : group.providers[0]?.provider;
    if (typeof provider !== "string" || provider.length === 0) {
      note.textContent = "escolha um provedor.";
      return null;
    }
    const choice = { provider, modelId: group.id, makeDefault: defaultToggle.checked === true };
    note.textContent = "aplicando…";
    try {
      const result = typeof handlers.apply === "function" ? await handlers.apply(choice) : undefined;
      note.textContent = `modelo ${choice.provider}/${choice.modelId} aplicado${choice.makeDefault ? " e salvo como padrão" : ""}.`;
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
  renderList();
  container.append(search, list, footer, note);

  return { groups, select, apply };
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
  const label =
    typeof current.label === "string" && current.label.length > 0 ? current.label : String(current.id ?? "");
  head.append(domElement(documentRef, "span", "key-provider", label));
  const status = domElement(documentRef, "span", "key-status", keyStatus(current));
  head.append(status);

  const input = domElement(documentRef, "input", "key-input");
  input.type = "password";
  input.autocomplete = "off";
  input.placeholder =
    typeof current.env === "string" && current.env.length > 0 ? `nova chave (${current.env})` : "nova chave";
  const save = domElement(documentRef, "button", "key-save", "Salvar");
  save.type = "button";
  const remove = domElement(documentRef, "button", "key-remove", "Remover");
  remove.type = "button";
  const note = domElement(documentRef, "p", "area-note", "");
  element.append(head, input, save, remove, note);

  const saveValue = async () => {
    const value = typeof input.value === "string" ? input.value : "";
    if (value.trim().length === 0) return null;
    save.disabled = true;
    note.textContent = "";
    try {
      const result = typeof handlers.save === "function" ? await handlers.save(String(current.id), value) : null;
      input.value = "";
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
    note.textContent = "";
    try {
      const result = typeof handlers.remove === "function" ? await handlers.remove(String(current.id)) : null;
      input.value = "";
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

/**
 * The Configuração area: model picker, one key row per provider and the
 * optional feature toggles. Pure rendering; `boot()` supplies the fetch-backed
 * handlers. The key value only travels from the field to the handler.
 */
export function renderConfigArea(config, body, documentRef, handlers = {}) {
  body.replaceChildren();
  const providerList =
    config !== null && typeof config === "object" && Array.isArray(config.providers) ? config.providers : [];
  const featureList =
    config !== null && typeof config === "object" && Array.isArray(config.features) ? config.features : [];

  const modelSection = domElement(documentRef, "section", "area-group config-block");
  modelSection.append(domElement(documentRef, "h3", undefined, "Modelo do tutor"));
  const model = renderModelPicker(modelSection, config, documentRef, handlers.model ?? {});
  body.append(modelSection);

  const keySection = domElement(documentRef, "section", "area-group config-block");
  keySection.append(domElement(documentRef, "h3", undefined, "Chaves de API"));
  const keys = new Map();
  if (providerList.length === 0)
    keySection.append(domElement(documentRef, "p", "area-note", "nenhum provedor conhecido."));
  for (const provider of providerList) {
    const row = renderKeyRow(provider, handlers.key ?? {}, documentRef);
    keys.set(String(provider.id), row);
    keySection.append(row.element);
  }
  keySection.append(
    domElement(
      documentRef,
      "p",
      "area-note",
      "a chave é gravada apenas no auth.json local e nunca é exibida de volta.",
    ),
  );
  body.append(keySection);

  const featureSection = domElement(documentRef, "section", "area-group config-block");
  featureSection.append(domElement(documentRef, "h3", undefined, "Opcionais"));
  const toggles = new Map();
  if (featureList.length === 0) {
    featureSection.append(domElement(documentRef, "p", "area-note", "nenhum opcional disponível."));
  }
  for (const feature of featureList) {
    const row = domElement(documentRef, "label", "toggle");
    const checkbox = domElement(documentRef, "input", "toggle-input");
    checkbox.type = "checkbox";
    checkbox.checked = feature !== null && typeof feature === "object" && feature.enabled === true;
    checkbox.addEventListener("change", () => {
      const set = handlers.feature?.set;
      if (typeof set !== "function") return;
      Promise.resolve(set(String(feature.key), checkbox.checked === true)).catch(() => {
        checkbox.checked = !checkbox.checked;
      });
    });
    row.append(
      checkbox,
      domElement(
        documentRef,
        "span",
        "toggle-label",
        feature !== null && typeof feature === "object" && typeof feature.label === "string"
          ? feature.label
          : String(feature?.key ?? ""),
      ),
    );
    if (feature !== null && typeof feature === "object") toggles.set(String(feature.key), checkbox);
    featureSection.append(row);
  }
  body.append(featureSection);

  return { model, keys, toggles };
}

/** "modelo: provider/id" for the header chip, or "modelo: —" before the catalog arrives. */
export function modelChipLabel(catalog) {
  const chosen = chosenModel(catalog);
  if (chosen === null || typeof chosen.provider !== "string") return "modelo: —";
  return `modelo: ${chosen.provider}/${chosen.id}`;
}
