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

function domElement(documentRef, tag, className, text) {
  const node = documentRef.createElement(tag);
  if (className) node.className = className;
  if (text !== undefined) node.textContent = text;
  return node;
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
    container.append(domElement(documentRef, "p", "area-note", "carregando rotina…"));
    return { days, addException: () => null };
  }

  const timeZone = typeof view.timeZone === "string" && view.timeZone.length > 0 ? view.timeZone : "UTC";
  const weekly = typeof view.weeklyMinutes === "number" ? view.weeklyMinutes : 0;
  container.append(domElement(documentRef, "p", "area-note", `${timeZone} · ${weekly} min por semana`));

  const grid = domElement(documentRef, "div", "routine-grid");
  const listed = Array.isArray(view.days) && view.days.length > 0 ? view.days : WEEK_DAYS;
  for (const day of listed) {
    if (day === null || typeof day !== "object") continue;
    const fallback = WEEK_DAYS.find((entry) => entry.weekday === day.weekday) ?? WEEK_DAYS[0];
    const key = typeof day.key === "string" && day.key.length > 0 ? day.key : fallback.key;
    const row = domElement(documentRef, "div", "routine-day");
    const startInput = domElement(documentRef, "input", "routine-start");
    startInput.type = "text";
    startInput.value = typeof day.start === "string" ? day.start : "19:00";
    startInput.placeholder = "HH:MM";
    const minutesInput = domElement(documentRef, "input", "routine-minutes");
    minutesInput.type = "number";
    minutesInput.min = "0";
    minutesInput.step = "5";
    minutesInput.value = String(typeof day.minutes === "number" ? day.minutes : 0);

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
      startInput,
      minutesInput,
      domElement(documentRef, "span", "routine-day-unit", "min"),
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
  const dateInput = domElement(documentRef, "input", "exception-date");
  dateInput.type = "date";
  const exceptionStart = domElement(documentRef, "input", "exception-start");
  exceptionStart.type = "text";
  exceptionStart.value = "19:00";
  const exceptionMinutes = domElement(documentRef, "input", "exception-minutes");
  exceptionMinutes.type = "number";
  exceptionMinutes.min = "0";
  exceptionMinutes.step = "5";
  exceptionMinutes.value = "60";
  const addButton = domElement(documentRef, "button", "exception-add", "Adicionar exceção");
  addButton.type = "button";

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
  form.append(dateInput, exceptionStart, exceptionMinutes, addButton);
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
    container.append(domElement(documentRef, "p", "area-note", "carregando backups…"));
    return { records: [], restore: () => null, confirm: () => null };
  }

  const records = Array.isArray(view.records) ? view.records : [];
  const folder = typeof view.folder === "string" ? view.folder : "—";
  container.append(domElement(documentRef, "p", "area-note", `pasta de dados: ${folder}`));

  const toolbar = domElement(documentRef, "div", "backup-toolbar");
  const backupButton = domElement(documentRef, "button", "backup-now", "Fazer backup agora");
  backupButton.type = "button";
  backupButton.addEventListener("click", () => onCommand("/backup"));
  const folderButton = domElement(documentRef, "button", "backup-folder", "Trocar pasta");
  folderButton.type = "button";
  const folderNote = domElement(documentRef, "p", "area-note", "");
  folderButton.addEventListener("click", () => {
    folderNote.textContent =
      "Para trocar a pasta, feche o Learning_OS e abra de novo com LEARNING_OS_DATA_DIR apontando " +
      "para a nova pasta; esta página não move os dados.";
  });
  toolbar.append(backupButton, folderButton);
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
        `Restaurar ${record.backupId}? O estado atual será substituído após um backup pré-restauração.`,
      ),
    );
    const yes = domElement(documentRef, "button", "backup-confirm-yes", "Confirmar restauração");
    yes.type = "button";
    yes.addEventListener("click", () => confirm(backupId));
    const no = domElement(documentRef, "button", "backup-confirm-no", "Cancelar");
    no.type = "button";
    no.addEventListener("click", () => {
      if (typeof box.remove === "function") box.remove();
      boxes.delete(backupId);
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
    const button = domElement(documentRef, "button", "backup-restore", "Restaurar");
    button.type = "button";
    button.addEventListener("click", () => restore(record.backupId));
    row.append(button);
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
    container.append(domElement(documentRef, "p", "area-note", "carregando dois computadores…"));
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

  const folderLabel = domElement(documentRef, "label", "sync-field", "Pasta sincronizada");
  const folderInput = domElement(documentRef, "input", "sync-folder");
  folderInput.type = "text";
  folderInput.placeholder = "por exemplo, uma pasta do OneDrive ou do Google Drive";
  folderInput.value = folder;
  folderLabel.append(folderInput);
  container.append(folderLabel);

  const toggle = domElement(documentRef, "label", "toggle sync-auto-export");
  const autoExportInput = domElement(documentRef, "input", "toggle-input");
  autoExportInput.type = "checkbox";
  autoExportInput.checked = autoExport;
  toggle.append(autoExportInput, domElement(documentRef, "span", "toggle-label", "Exportar ao sair"));
  container.append(toggle);

  const toolbar = domElement(documentRef, "div", "sync-toolbar");
  const saveButton = domElement(documentRef, "button", "sync-save", "Salvar");
  saveButton.type = "button";
  const save = () => {
    const settings = {
      folder: String(folderInput.value ?? "").trim(),
      autoExport: autoExportInput.checked === true,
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
    const button = domElement(documentRef, "button", "sync-action", action.label);
    button.type = "button";
    button.addEventListener("click", () => onCommand(action.command));
    toolbar.append(button);
  }
  container.append(toolbar, note);

  if (typeof view.error === "string" && view.error.length > 0) {
    container.append(domElement(documentRef, "p", "area-note toast error", view.error));
  }

  return { folderInput, autoExportInput, save };
}

/** "Perfis": the list, "Usar este" (`/profile <nome>`) and "Criar perfil". */
export function renderProfilesSection(view, container, documentRef, handlers = {}) {
  container.replaceChildren();
  const onCommand = commandOf(handlers);
  if (view === null || typeof view !== "object") {
    container.append(domElement(documentRef, "p", "area-note", "carregando perfis…"));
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
      const use = domElement(documentRef, "button", "profile-use", "Usar este");
      use.type = "button";
      use.addEventListener("click", () => onCommand(`/profile ${name}`));
      row.append(use);
    }
    list.append(row);
  }
  container.append(list);

  const form = domElement(documentRef, "div", "profile-form");
  const nameInput = domElement(documentRef, "input", "profile-new");
  nameInput.type = "text";
  nameInput.placeholder = "nome";
  const createButton = domElement(documentRef, "button", "profile-create", "Criar perfil");
  createButton.type = "button";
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
  form.append(nameInput, createButton);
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

/** "Orçamento": the saved limits, "Salvar limites" and "Restaurar padrão". */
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

  const grid = domElement(documentRef, "div", "budget-grid");
  const sessionInput = domElement(documentRef, "input", "budget-session");
  sessionInput.type = "number";
  sessionInput.step = "0.05";
  sessionInput.min = "0";
  sessionInput.value = String(limits.sessionUsd ?? defaults.sessionUsd);
  const monthInput = domElement(documentRef, "input", "budget-month");
  monthInput.type = "number";
  monthInput.step = "1";
  monthInput.min = "0";
  monthInput.value = String(limits.monthUsd ?? defaults.monthUsd);

  const sessionLabel = domElement(documentRef, "label", "budget-field", "Limite por sessão (US$)");
  sessionLabel.append(sessionInput);
  const monthLabel = domElement(documentRef, "label", "budget-field", "Limite por mês (US$)");
  monthLabel.append(monthInput);
  grid.append(sessionLabel, monthLabel);
  container.append(grid);

  const toolbar = domElement(documentRef, "div", "budget-toolbar");
  const saveButton = domElement(documentRef, "button", "budget-save", "Salvar limites");
  saveButton.type = "button";
  const resetButton = domElement(documentRef, "button", "budget-reset", "Restaurar padrão");
  resetButton.type = "button";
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
  const reset = () => {
    onCommand("/budget reset");
    return "/budget reset";
  };
  saveButton.addEventListener("click", save);
  resetButton.addEventListener("click", reset);
  toolbar.append(saveButton, resetButton);

  container.append(
    domElement(
      documentRef,
      "p",
      "area-note",
      `padrão: sessão US$ ${defaults.sessionUsd} · mês US$ ${defaults.monthUsd}`,
    ),
  );

  return { sessionInput, monthInput, save, reset };
}

/** "Aparência": claro, escuro or igual ao sistema (S-142 `applyTheme`). */
export function renderAppearanceSection(current, container, documentRef, handlers = {}) {
  container.replaceChildren();
  const select = domElement(documentRef, "select", "theme-select");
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
  container.append(select);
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
 */
export function renderRemindersSection(view, container, documentRef, handlers = {}) {
  container.replaceChildren();
  const onCommand = commandOf(handlers);
  const data = view !== null && typeof view === "object" ? view : {};
  const viewRef = documentRef?.defaultView ?? globalThis;
  const path = typeof data.path === "string" && data.path.length > 0 ? data.path : "learning-os.ics";
  const settings = data.settings !== null && typeof data.settings === "object" ? data.settings : {};

  container.append(domElement(documentRef, "p", "area-note", `arquivo do calendário: ${path}`));

  const autoRow = domElement(documentRef, "label", "toggle reminder-auto");
  const autoBox = domElement(documentRef, "input", "toggle-input");
  autoBox.type = "checkbox";
  autoBox.checked = settings.icsAuto === true;
  autoBox.addEventListener("change", () => {
    onCommand(`/remind auto ${autoBox.checked === true ? "on" : "off"}`);
  });
  autoRow.append(autoBox, domElement(documentRef, "span", "toggle-label", "Reescrever o .ics a cada sessão"));
  container.append(autoRow);

  const toolbar = domElement(documentRef, "div", "reminder-toolbar");
  const generate = domElement(documentRef, "button", "reminder-generate", "Gerar arquivo .ics agora");
  generate.type = "button";
  generate.addEventListener("click", () => onCommand("/remind ics"));
  const browserButton = domElement(documentRef, "button", "reminder-browser", "");
  browserButton.type = "button";
  const status = domElement(documentRef, "p", "area-note", "");
  toolbar.append(generate, browserButton);
  container.append(toolbar, status);

  const setBrowserLabel = () => {
    const on = browserRemindersEnabled(viewRef);
    browserButton.textContent = on ? "Desativar lembretes no navegador" : "Ativar lembretes no navegador";
    if (!on) status.textContent = "";
  };

  const enable = async () => {
    const permission =
      typeof handlers.permission === "function"
        ? await handlers.permission()
        : await requestReminderPermission(viewRef);
    if (permission !== "granted") {
      status.textContent = "permissão não concedida — o navegador não mostrará lembretes.";
      return permission;
    }
    setBrowserRemindersEnabled(viewRef, true);
    if (typeof handlers.start === "function") await handlers.start();
    else await startBrowserReminders(viewRef);
    status.textContent = "lembretes ligados enquanto esta aba estiver aberta.";
    setBrowserLabel();
    return permission;
  };

  const disable = () => {
    setBrowserRemindersEnabled(viewRef, false);
    if (typeof handlers.stop === "function") handlers.stop();
    else stopBrowserReminders();
    setBrowserLabel();
    status.textContent = "lembretes do navegador desligados.";
    return false;
  };

  browserButton.addEventListener("click", () => {
    if (browserRemindersEnabled(viewRef)) disable();
    else void enable();
  });

  setBrowserLabel();
  if (browserRemindersEnabled(viewRef) && permissionState(viewRef) === "granted") {
    status.textContent = "lembretes ligados enquanto esta aba estiver aberta.";
  }

  return { auto: autoBox, generate, browser: browserButton, status, enable, disable };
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
    const row = domElement(documentRef, "label", "toggle");
    const checkbox = domElement(documentRef, "input", "toggle-input");
    checkbox.type = "checkbox";
    checkbox.checked = feature.enabled === true;
    checkbox.addEventListener("change", () => {
      const set = handlers.set;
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
        typeof feature.label === "string" && feature.label.length > 0 ? feature.label : String(feature.key ?? ""),
      ),
    );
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
  const providerList = Array.isArray(data.providers) ? data.providers : [];
  const featureList = Array.isArray(data.features) ? data.features : [];
  const live = liveContext(documentRef);
  const onCommand =
    typeof handlers.onCommand === "function"
      ? handlers.onCommand
      : live === null
        ? () => {}
        : (command) => void sendCommand(documentRef, live.token, command);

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

  const routineSection = domElement(documentRef, "section", "area-group config-block");
  routineSection.append(domElement(documentRef, "h3", undefined, "Rotina"));
  const routineBody = domElement(documentRef, "div", "config-routine");
  routineSection.append(routineBody);
  body.append(routineSection);
  const routine = renderRoutineSection(data.routine ?? null, routineBody, documentRef, { onCommand });

  const reminderSection = domElement(documentRef, "section", "area-group config-block");
  reminderSection.append(domElement(documentRef, "h3", undefined, "Lembretes"));
  const reminderBody = domElement(documentRef, "div", "config-reminders");
  reminderSection.append(reminderBody);
  body.append(reminderSection);
  const reminders = renderRemindersSection(data.reminders ?? null, reminderBody, documentRef, {
    onCommand,
    ...(handlers.reminder ?? {}),
  });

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

  const result = { model, keys, toggles, routine, reminders, backups, sync, appearance, budget, profiles };

  if (live !== null) {
    // S-174 — after a key restart the server publishes the new catalog.
    watchModels(documentRef, (next) => {
      if (next === null || typeof next !== "object") return;
      model = renderModelPicker(modelBody, next, documentRef, handlers.model ?? {});
      result.model = model;
    });

    const refresh = (area, apply) => {
      void loadViewPayload(documentRef, live.token, area)
        .then(apply)
        .catch(() => {
          // The placeholder stays; the page already says "carregando…".
        });
    };
    if (data.routine === undefined || data.routine === null) {
      refresh("config.rotina", (payload) => {
        result.routine = renderRoutineSection(payload, routineBody, documentRef, { onCommand });
      });
    }
    if (data.backups === undefined || data.backups === null) {
      refresh("config.backups", (payload) => {
        result.backups = renderBackupsSection(payload, backupBody, documentRef, { onCommand });
      });
    }
    if (data.sync === undefined || data.sync === null) {
      refresh("config.sync", (payload) => {
        result.sync = renderSyncSection(payload, syncBody, documentRef, { onCommand, save: handlers.sync?.save });
      });
    }
    if (data.budget === undefined || data.budget === null) {
      refresh("config.orcamento", (payload) => {
        result.budget = renderBudgetSection(payload, budgetBody, documentRef, { onCommand });
      });
    }
    if (data.profiles === undefined || data.profiles === null) {
      refresh("config.perfis", (payload) => {
        result.profiles = renderProfilesSection(payload, profileBody, documentRef, { onCommand });
      });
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
