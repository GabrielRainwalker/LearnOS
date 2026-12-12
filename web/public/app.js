/**
 * S-142 — the V3.2 web shell: menu, hash router, SSE and the chat column.
 *
 * The page was one 2,300-line module. The screen specs that follow each own an
 * area file under `web/public/areas/`, so they never edit the same file. This
 * module keeps the wiring (the three columns, SSE, `/api/input`, the exam card)
 * and re-exports every symbol the existing tests and pages import today.
 *
 * Static files require the session token (S-110), and native ES imports do not
 * carry it. The shell therefore imports its modules dynamically with the same
 * `?t=` suffix the page used to import `app.js`; each area is a plain module.
 */

const SESSION_TOKEN = typeof window === "undefined" ? "" : (new URL(window.location.href).searchParams.get("t") ?? "");
const MODULE_SUFFIX = SESSION_TOKEN.length > 0 ? `?t=${encodeURIComponent(SESSION_TOKEN)}` : "";

const shell = await import(`./shell.js${MODULE_SUFFIX}`);

/**
 * S-181 — the stored theme wins over the browser preference and is applied as
 * soon as this module runs, before the first paint. S-191 makes claro the
 * default and migrates the old `system` choice once, before the first read.
 */
export function storedThemeChoice(doc = globalThis.document) {
  return shell.storedThemeChoice(doc);
}

export function applyInitialTheme(doc = globalThis.document) {
  shell.migrateTheme(doc);
  const choice = storedThemeChoice(doc);
  shell.applyTheme(choice, doc);
  return choice;
}

if (typeof document !== "undefined") applyInitialTheme(document);

/**
 * S-217 — what the top banner says for a `/api/version` answer.
 *
 * Pure so a test can read it without a browser. `null` means the page loaded the
 * code that is on disk. Only the launcher can restart the server (it watches
 * exit code 75), so without it the text asks for `npm run web` and no button is
 * offered. During a study attempt or a simulation the button asks first.
 */
export function versionBannerNotice(version) {
  if (version === null || typeof version !== "object" || version.stale !== true) return null;
  const launched = version.launcher === true;
  if (!launched) {
    return {
      text: "há uma versão nova do Learning_OS (git pull feito). feche e rode npm run web de novo",
      action: null,
      confirm: null,
    };
  }
  return {
    text: "há uma versão nova do Learning_OS (git pull feito).",
    action: "Reiniciar agora",
    confirm: version.busy === true ? "a sessão é retomada de onde parou" : null,
  };
}

const math = await import(`./math.js${MODULE_SUFFIX}`);
const markdown = await import(`./markdown.js${MODULE_SUFFIX}`);
const widgetCard = await import(`./widget-card.js${MODULE_SUFFIX}`);
const estudar = await import(`./areas/estudar.js${MODULE_SUFFIX}`);
const biblioteca = await import(`./areas/biblioteca.js${MODULE_SUFFIX}`);
const aprofundar = await import(`./areas/aprofundar.js${MODULE_SUFFIX}`);
const concursos = await import(`./areas/concursos.js${MODULE_SUFFIX}`);
const idiomas = await import(`./areas/idiomas.js${MODULE_SUFFIX}`);
const percursos = await import(`./areas/percursos.js${MODULE_SUFFIX}`);
const revisoes = await import(`./areas/revisoes.js${MODULE_SUFFIX}`);
const progresso = await import(`./areas/progresso.js${MODULE_SUFFIX}`);
const caderno = await import(`./areas/caderno.js${MODULE_SUFFIX}`);
const inicio = await import(`./areas/inicio.js${MODULE_SUFFIX}`);
const config = await import(`./areas/config.js${MODULE_SUFFIX}`);
const ui = await import(`./ui.js${MODULE_SUFFIX}`);
const uiDialog = await import(`./ui-dialog.js${MODULE_SUFFIX}`);

/** The V3.2 menu, re-exported so a page can read it without importing the shell. */
export const MENU = shell.MENU;

/**
 * S-197 — the browser-side copy of `web/command-map.ts`.
 *
 * The static server only serves `web/public/`, so the palette cannot import the
 * TypeScript map. This table is the palette's view of the map; the map test and
 * `tests/web/palette.test.ts` keep the two in agreement.
 */
export const PALETTE_AREAS = {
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

export const PALETTE_COMMANDS = [
  { command: "study", sub: "", label: "Estudar o capítulo", area: "biblioteca", status: "web" },
  { command: "study-resume", sub: "", label: "Retomar o exercício", area: "estudar", status: "terminalOnly" },
  { command: "close", sub: "", label: "Fechar a fonte", area: "estudar", status: "terminalOnly" },
  { command: "status", sub: "", label: "Ver o painel", area: "estudar", status: "terminalOnly" },
  { command: "contest", sub: "", label: "Contestar a correção", area: "estudar", status: "web" },
  { command: "contest-decide", sub: "", label: "Decidir a contestação", area: "estudar", status: "terminalOnly" },
  { command: "retrieve", sub: "", label: "Abrir a recuperação vencida", area: "revisoes", status: "web" },
  { command: "backup", sub: "", label: "Fazer backup agora", area: "config", status: "web" },
  { command: "backup", sub: "list", label: "Listar backups", area: "config", status: "web" },
  { command: "backup", sub: "verify", label: "Verificar backup", area: "config", status: "web" },
  { command: "backup", sub: "restore", label: "Restaurar backup", area: "config", status: "web" },
  { command: "profile", sub: "", label: "Perfis de aprendiz", area: "config", status: "web" },
  { command: "note", sub: "", label: "Nova nota", area: "caderno", status: "web" },
  { command: "note", sub: "edit", label: "Editar a nota", area: "caderno", status: "web" },
  { command: "note", sub: "delete", label: "Apagar a nota", area: "caderno", status: "web" },
  { command: "scan", sub: "", label: "Digitalizar uma resposta", area: "caderno", status: "web" },
  { command: "scan", sub: "confirm", label: "Confirmar a transcrição", area: "caderno", status: "web" },
  { command: "scan", sub: "edit", label: "Editar a transcrição", area: "caderno", status: "web" },
  { command: "scan", sub: "discard", label: "Descartar a digitalização", area: "caderno", status: "web" },
  { command: "routine", sub: "", label: "Rotina de estudo", area: "config", status: "terminalOnly" },
  { command: "routine", sub: "set", label: "Salvar o horário do dia", area: "config", status: "web" },
  { command: "routine", sub: "clear", label: "Limpar o horário do dia", area: "config", status: "terminalOnly" },
  { command: "routine", sub: "exception", label: "Adicionar exceção", area: "config", status: "web" },
  { command: "hoje", sub: "", label: "Plano de hoje", area: "inicio", status: "web" },
  { command: "sync", sub: "", label: "Dois computadores", area: "config", status: "terminalOnly" },
  { command: "sync", sub: "export", label: "Exportar agora", area: "config", status: "web" },
  { command: "sync", sub: "import", label: "Trazer do outro computador", area: "config", status: "web" },
  { command: "sync", sub: "status", label: "Estado do sync", area: "config", status: "web" },
  { command: "remind", sub: "", label: "Lembretes", area: "revisoes", status: "terminalOnly" },
  { command: "remind", sub: "ics", label: "Baixar o calendário (.ics)", area: "revisoes", status: "web" },
  { command: "remind", sub: "auto", label: "Atualizar sozinho a cada sessão", area: "revisoes", status: "web" },
  { command: "remind", sub: "status", label: "Estado dos lembretes", area: "revisoes", status: "web" },
  { command: "figure", sub: "", label: "Abrir a figura", area: "biblioteca", status: "web" },
  { command: "figure", sub: "approve", label: "Usar como estímulo", area: "biblioteca", status: "web" },
  { command: "figure", sub: "revoke", label: "Retirar o estímulo", area: "biblioteca", status: "web" },
  { command: "library", sub: "", label: "Listar as fontes", area: "biblioteca", status: "web" },
  { command: "library", sub: "import", label: "Importar arquivo", area: "biblioteca", status: "web" },
  { command: "library", sub: "figures", label: "Figuras da fonte", area: "biblioteca", status: "web" },
  { command: "library", sub: "classify", label: "Classificar a fonte", area: "biblioteca", status: "web" },
  { command: "library", sub: "review", label: "Revisar os itens", area: "biblioteca", status: "web" },
  { command: "library", sub: "chapters", label: "Dividir em capítulos", area: "biblioteca", status: "web" },
  { command: "library", sub: "items", label: "Gerar perguntas", area: "biblioteca", status: "web" },
  { command: "library", sub: "reextract", label: "Reprocessar o texto", area: "biblioteca", status: "web" },
  { command: "synthesize", sub: "", label: "Gerar a síntese", area: "aprofundar", status: "web" },
  { command: "approve-synthesis", sub: "", label: "Abrir e aprovar a síntese", area: "aprofundar", status: "web" },
  { command: "reject-synthesis", sub: "", label: "Rejeitar a síntese", area: "aprofundar", status: "web" },
  { command: "coverage", sub: "", label: "Ver a cobertura", area: "biblioteca", status: "web" },
  { command: "deepen", sub: "", label: "Comparar fontes", area: "aprofundar", status: "web" },
  { command: "deepen", sub: "status", label: "Estado da comparação", area: "aprofundar", status: "web" },
  { command: "deepen", sub: "practice", label: "Praticar o que é novo", area: "aprofundar", status: "web" },
  { command: "synthesis", sub: "", label: "Ver a síntese", area: "aprofundar", status: "web" },
  { command: "video", sub: "", label: "Vídeos", area: "idiomas", status: "web" },
  { command: "video", sub: "add", label: "Adicionar um vídeo", area: "idiomas", status: "web" },
  { command: "video", sub: "open", label: "Abrir o vídeo", area: "idiomas", status: "web" },
  { command: "bank", sub: "", label: "Listar os bancos", area: "concursos", status: "web" },
  { command: "bank", sub: "import", label: "Importar prova", area: "concursos", status: "web" },
  { command: "bank", sub: "build", label: "Montar banco", area: "concursos", status: "web" },
  { command: "bank", sub: "generate", label: "Gerar questões parecidas", area: "concursos", status: "web" },
  { command: "bank", sub: "show", label: "Ver questões", area: "concursos", status: "web" },
  { command: "bank", sub: "regions", label: "Gerar recortes da prova", area: "concursos", status: "web" },
  { command: "bank", sub: "remove", label: "Remover banco", area: "concursos", status: "web" },
  { command: "concurso", sub: "", label: "Listar os concursos", area: "concursos", status: "terminalOnly" },
  { command: "concurso", sub: "list", label: "Listar os concursos", area: "concursos", status: "terminalOnly" },
  { command: "concurso", sub: "add", label: "Adicionar concurso", area: "concursos", status: "web" },
  { command: "concurso", sub: "from-edital", label: "Aceitar objetos do edital", area: "concursos", status: "web" },
  { command: "concurso", sub: "show", label: "Edital do concurso", area: "concursos", status: "web" },
  { command: "concurso", sub: "link", label: "Ligar banco ao concurso", area: "concursos", status: "terminalOnly" },
  { command: "concurso", sub: "study", label: "Estudar objeto do edital", area: "concursos", status: "web" },
  { command: "concurso", sub: "rules", label: "Regras do edital", area: "concursos", status: "web" },
  { command: "sources", sub: "", label: "Fontes do assunto", area: "aprofundar", status: "terminalOnly" },
  { command: "sources", sub: "find", label: "Procurar livros e artigos", area: "aprofundar", status: "web" },
  { command: "sources", sub: "candidates", label: "Candidatos a fonte", area: "aprofundar", status: "web" },
  { command: "sources", sub: "list", label: "Listar candidatos", area: "aprofundar", status: "web" },
  { command: "sources", sub: "approve", label: "Aprovar a fonte", area: "aprofundar", status: "web" },
  { command: "sources", sub: "reject", label: "Recusar a fonte", area: "aprofundar", status: "web" },
  { command: "listening", sub: "", label: "Escuta", area: "idiomas", status: "web" },
  { command: "listening", sub: "add", label: "Adicionar um trecho", area: "idiomas", status: "web" },
  { command: "listening", sub: "items", label: "Gerar itens", area: "idiomas", status: "web" },
  { command: "next", sub: "", label: "Próximo alvo", area: "percursos", status: "web" },
  { command: "map", sub: "", label: "Mapa de pré-requisitos", area: "percursos", status: "web" },
  { command: "map", sub: "suggest", label: "Sugerir relações", area: "percursos", status: "web" },
  { command: "map", sub: "relations", label: "Relações aprovadas", area: "percursos", status: "web" },
  { command: "progress", sub: "", label: "Visão geral", area: "progresso", status: "web" },
  { command: "remediate", sub: "", label: "Abrir a remediação", area: "estudar", status: "web" },
  { command: "usage", sub: "", label: "Uso e custo", area: "progresso", status: "web" },
  { command: "budget", sub: "", label: "Orçamento", area: "config", status: "web" },
  { command: "budget", sub: "set", label: "Salvar os limites", area: "config", status: "web" },
  { command: "budget", sub: "reset", label: "Restaurar o orçamento padrão", area: "config", status: "terminalOnly" },
  { command: "explore", sub: "", label: "Conversa livre", area: "aprofundar", status: "web" },
  { command: "explore", sub: "stop", label: "Voltar ao tutor guiado", area: "aprofundar", status: "web" },
  { command: "route", sub: "", label: "Rota por fase", area: "percursos", status: "terminalOnly" },
  { command: "route", sub: "set", label: "Definir a rota de uma fase", area: "percursos", status: "terminalOnly" },
  { command: "route", sub: "clear", label: "Limpar a rota de uma fase", area: "percursos", status: "terminalOnly" },
  { command: "rubric", sub: "", label: "Rubrica da resposta", area: "progresso", status: "web" },
  { command: "investigate", sub: "", label: "Investigar", area: "aprofundar", status: "web" },
  { command: "investigate", sub: "status", label: "Estado da investigação", area: "aprofundar", status: "web" },
  { command: "investigate", sub: "close", label: "Encerrar a investigação", area: "aprofundar", status: "web" },
  { command: "investigate", sub: "prediction", label: "Primeira solução", area: "aprofundar", status: "web" },
  { command: "portfolio", sub: "", label: "Portfólio", area: "progresso", status: "web" },
  { command: "exam", sub: "", label: "Iniciar simulado", area: "concursos", status: "web" },
  { command: "exam", sub: "submit", label: "Entregar simulado", area: "concursos", status: "web" },
  { command: "exam", sub: "history", label: "Histórico de simulados", area: "concursos", status: "web" },
  { command: "exam", sub: "report", label: "Relatório do simulado", area: "concursos", status: "web" },
  { command: "exam", sub: "regrade", label: "Corrigir simulado", area: "concursos", status: "web" },
  { command: "exam", sub: "confirm", label: "Confirmar o diagnóstico", area: "estudar", status: "web" },
  { command: "exam", sub: "contest", label: "Contestar o diagnóstico", area: "estudar", status: "web" },
  { command: "exam", sub: "next", label: "Próxima questão", area: "estudar", status: "web" },
];

/** S-197 — how long the picked control stays outlined. */
export const COMMAND_FOCUS_MS = 2000;

/** The `data-command` value of a palette entry. */
export function paletteKey(entry) {
  return typeof entry?.sub === "string" && entry.sub.length > 0 ? `${entry.command} ${entry.sub}` : entry.command;
}

/** Every element carrying `data-command`, in document order. */
export function commandControls(documentRef, key) {
  const found = [];
  const visit = (node) => {
    for (const child of node?.children ?? []) {
      if (typeof child.getAttribute === "function" && child.getAttribute("data-command") !== null) {
        found.push(child);
      }
      visit(child);
    }
  };
  visit(documentRef?.documentElement ?? documentRef?.body ?? null);
  const wanted = String(key ?? "");
  const exact = found.filter((node) => node.getAttribute("data-command") === wanted);
  if (exact.length > 0) return exact;
  return found.filter((node) => String(node.getAttribute("data-command") ?? "").startsWith(`${wanted} `));
}

/**
 * S-197 — navigates to an area and focuses the control that sends `entry`.
 * The control is scrolled into view, focused and outlined for two seconds.
 * Returns the control, or `null` when the area did not render one.
 */
export async function openCommandArea(documentRef, entry, options = {}) {
  const key = paletteKey(entry);
  if (typeof options.navigate === "function") await options.navigate(entry.area, key);
  else if (documentRef?.defaultView?.location) documentRef.defaultView.location.hash = `#/${entry.area}`;
  const node = commandControls(documentRef, key)[0] ?? null;
  if (node === null || node === undefined) return null;

  if (typeof node.scrollIntoView === "function") node.scrollIntoView({ block: "center" });
  if (typeof node.focus === "function") node.focus();
  if (node.style !== undefined && node.style !== null) {
    node.style.outline = "2px solid var(--accent)";
    node.style.outlineOffset = "2px";
  }
  if (typeof node.classList?.add === "function") node.classList.add("command-focus");
  const timers = options.timers ?? globalThis;
  if (typeof timers?.setTimeout === "function") {
    const handle = timers.setTimeout(() => {
      if (node.style !== undefined && node.style !== null) {
        node.style.outline = "";
        node.style.outlineOffset = "";
      }
      if (typeof node.classList?.remove === "function") node.classList.remove("command-focus");
    }, COMMAND_FOCUS_MS);
    if (handle !== null && typeof handle === "object" && typeof handle.unref === "function") handle.unref();
  }
  return node;
}

function appendPaletteChild(host, ...children) {
  if (typeof host.append === "function") host.append(...children);
  else for (const child of children) host.appendChild(child);
}

function setPaletteAttribute(node, name, value) {
  if (typeof node.setAttribute === "function") node.setAttribute(name, value);
}

/**
 * S-197 — the "/" palette with the Portuguese name, the area and the raw
 * command. Picking a line still completes the text; a `web` line also offers
 * "abrir na área", which navigates and focuses the control instead of sending.
 */
export function attachAreaCommandPalette(textarea, fetchCommands, doc = globalThis.document, settings = {}) {
  if (textarea === null || typeof textarea !== "object" || typeof textarea.addEventListener !== "function") {
    return () => undefined;
  }
  const documentRef = doc ?? (typeof document === "undefined" ? null : document);
  if (documentRef === null || typeof documentRef.createElement !== "function") return () => undefined;

  const catalog = Array.isArray(settings.catalog) ? settings.catalog : PALETTE_COMMANDS;
  const listbox = documentRef.createElement("div");
  listbox.className = "command-palette";
  listbox.hidden = true;
  setPaletteAttribute(listbox, "role", "listbox");
  setPaletteAttribute(listbox, "aria-label", "comandos disponíveis");
  const host = textarea.parentElement ?? documentRef.body ?? null;
  if (host !== null) appendPaletteChild(host, listbox);
  setPaletteAttribute(textarea, "aria-expanded", "false");

  let cached = null;
  let loading = false;
  let matches = [];
  let active = 0;
  let open = false;
  let generation = 0;

  const fieldValue = () => (typeof textarea.value === "string" ? textarea.value : "");
  const eligible = () => fieldValue().startsWith("/") && !/[\s\r\n\t]/.test(fieldValue().slice(1));
  const close = () => {
    open = false;
    matches = [];
    active = 0;
    listbox.hidden = true;
    if (typeof listbox.replaceChildren === "function") listbox.replaceChildren();
    setPaletteAttribute(textarea, "aria-expanded", "false");
  };

  const load = async () => {
    if (cached !== null) return cached;
    if (loading || typeof fetchCommands !== "function") return [];
    loading = true;
    try {
      const result = await fetchCommands();
      const commands = Array.isArray(result)
        ? result
        : result !== null && typeof result === "object" && Array.isArray(result.commands)
          ? result.commands
          : [];
      const names = new Set(
        commands
          .map((command) => (typeof command === "string" ? command : command?.name))
          .filter((name) => typeof name === "string" && name.length > 0),
      );
      cached = catalog.filter((entry) => names.has(entry.command));
    } catch {
      cached = [];
    } finally {
      loading = false;
    }
    return cached ?? [];
  };

  const filter = (typed) => {
    const text = typeof typed === "string" ? typed : "";
    const query = (text.startsWith("/") ? text.slice(1) : text).toLowerCase();
    const prefix = [];
    const substring = [];
    for (const entry of cached ?? []) {
      const name = paletteKey(entry).toLowerCase();
      if (name.startsWith(query)) prefix.push(entry);
      else if (name.includes(query)) substring.push(entry);
    }
    return [...prefix, ...substring];
  };

  const choose = (entry) => {
    if (entry === undefined) return;
    const next = `/${paletteKey(entry)} `;
    textarea.value = next;
    if (typeof textarea.setSelectionRange === "function") textarea.setSelectionRange(next.length, next.length);
    close();
  };

  const markActive = () => {
    matches.forEach((_entry, index) => {
      const node = listbox.children?.[index];
      if (node !== undefined) setPaletteAttribute(node, "aria-selected", index === active ? "true" : "false");
    });
  };

  const paint = () => {
    if (typeof listbox.replaceChildren === "function") listbox.replaceChildren();
    const nodes = matches.map((entry, index) => {
      const option = documentRef.createElement("div");
      option.className = "command-option";
      option.id = `command-palette-option-${generation}-${index}`;
      setPaletteAttribute(option, "role", "option");
      setPaletteAttribute(option, "aria-selected", index === 0 ? "true" : "false");

      const name = documentRef.createElement("span");
      name.className = "command-name";
      name.textContent = entry.label;
      const area = documentRef.createElement("span");
      area.className = "command-description";
      area.textContent = PALETTE_AREAS[entry.area] ?? entry.area;
      const raw = documentRef.createElement("span");
      raw.className = "command-usage";
      raw.textContent = `/${paletteKey(entry)}`;
      appendPaletteChild(option, name, area, raw);

      if (entry.status === "web" && settings.onOpenArea !== false) {
        const openButton = documentRef.createElement("button");
        openButton.className = "command-open-area";
        openButton.type = "button";
        openButton.textContent = "abrir na área";
        openButton.addEventListener("click", (event) => {
          if (typeof event?.stopPropagation === "function") event.stopPropagation();
          close();
          void openCommandArea(documentRef, entry, settings);
        });
        appendPaletteChild(option, openButton);
      }
      option.addEventListener("click", () => choose(entry));
      return option;
    });
    if (typeof listbox.append === "function") listbox.append(...nodes);
    else for (const node of nodes) listbox.appendChild(node);
    markActive();
    listbox.hidden = false;
    open = true;
    setPaletteAttribute(textarea, "aria-expanded", "true");
  };

  const refresh = async () => {
    generation += 1;
    const request = generation;
    if (!eligible()) {
      close();
      return;
    }
    const entries = await load();
    if (request !== generation || !eligible()) return;
    matches = filter(fieldValue());
    if (matches.length === 0) {
      close();
      return;
    }
    active = 0;
    paint();
  };

  const stop = (event) => {
    if (typeof event.preventDefault === "function") event.preventDefault();
    if (typeof event.stopPropagation === "function") event.stopPropagation();
    if (typeof event.stopImmediatePropagation === "function") event.stopImmediatePropagation();
  };

  const onKeyDown = (event) => {
    if (!open) return;
    if (event.key === "ArrowDown" || event.key === "ArrowUp") {
      stop(event);
      const step = event.key === "ArrowDown" ? 1 : -1;
      active = (active + step + matches.length) % matches.length;
      markActive();
      return;
    }
    if (event.key === "Enter" || (event.key === "Tab" && !event.shiftKey)) {
      stop(event);
      choose(matches[active]);
      return;
    }
    if (event.key === "Escape") {
      stop(event);
      close();
    }
  };

  const onInput = () => void refresh();
  textarea.addEventListener("keydown", onKeyDown, true);
  textarea.addEventListener("input", onInput);

  return () => {
    textarea.removeEventListener("keydown", onKeyDown, true);
    textarea.removeEventListener("input", onInput);
    close();
    if (typeof listbox.remove === "function") listbox.remove();
    else if (listbox.parentNode !== null && listbox.parentNode !== undefined) {
      listbox.parentNode.removeChild?.(listbox);
    }
    if (typeof textarea.removeAttribute === "function") textarea.removeAttribute("aria-expanded");
  };
}

/**
 * The old S-112 menu ids, kept for callers that still speak in view names.
 * `config` is client-side; the other four are `/api/view/<id>` suffixes.
 */
export const AREAS = [
  { id: "disciplines", label: "Disciplinas e percursos" },
  { id: "library", label: "Biblioteca" },
  { id: "provas", label: "Provas e concursos" },
  { id: "progress", label: "Progresso" },
  { id: "reviews", label: "Revisões" },
  { id: "config", label: "Configuração" },
];

export const PROVAS_TABS = concursos.PROVAS_TABS;

// The chat side (S-111/S-113), moved to `areas/estudar.js`.
export const initialState = estudar.initialState;
export const reduce = estudar.reduce;
export const visibleWidgetLines = estudar.visibleWidgetLines;
export const dismissToast = estudar.dismissToast;

/**
 * S-187 — an error toast is transient: it closes after eight seconds or with
 * "×", and it never becomes a pinned line of the context column.
 */
export const TOAST_TTL_MS = 8000;

/** Drops the toasts older than `TOAST_TTL_MS`; pure, so the page and tests agree. */
export function expireToasts(state, now = Date.now()) {
  if (state === null || typeof state !== "object" || !Array.isArray(state.toasts)) return state;
  const kept = state.toasts.filter(
    (toast) => typeof toast?.createdAt !== "number" || now - toast.createdAt < TOAST_TTL_MS,
  );
  return kept.length === state.toasts.length ? state : { ...state, toasts: kept };
}
export const assistantError = estudar.assistantError;
export const errorHint = estudar.errorHint;
export const markdownBlocks = estudar.markdownBlocks;
export const renderMarkdown = estudar.renderMarkdown;
export const renderMessageBody = estudar.renderMessageBody;

/** S-184 — the only text that replaces an entry carrying source blocks. */
export const SOURCE_MASK = "trecho da fonte (fechado)";

/** S-184 — the internals stay behind this label, off by default. */
export const TECHNICAL_LABEL = "detalhes técnicos";

/**
 * S-185 — the harness writes the rendered instruction into the accepted
 * `tutor_turn` result's structured `details`. The page reads that field, so an
 * instruction with inner quotes reaches the learner whole; the prose line stays
 * in the tool result for the model.
 */
export function renderedInstruction(message) {
  const details = message !== null && typeof message === "object" ? message.details : null;
  const rendered = details !== null && typeof details === "object" ? details.rendered : null;
  const instruction = typeof rendered === "string" ? rendered.trim() : "";
  return instruction.length > 0 ? instruction : null;
}

/** S-185 — the view role that corresponds to a Pi record role. */
function viewRole(role) {
  if (role === "user") return "learner";
  if (role === "assistant") return "tutor";
  return typeof role === "string" ? role : null;
}

/**
 * S-185 — `reduce` builds the learner-facing projection, which has no room for
 * tool details. The SSE path copies the record's structured `details` onto the
 * message it produced, so the page reads `details.rendered` and the harness
 * notices instead of parsing prose.
 */
export function carryMessageDetails(state, record) {
  if (record === null || typeof record !== "object") return state;
  const message = record.message;
  if (message === null || typeof message !== "object") return state;
  const details = message.details;
  if (details === null || typeof details !== "object") return state;
  const role = viewRole(message.role);
  const messages = state !== null && typeof state === "object" && Array.isArray(state.messages) ? state.messages : [];
  const last = messages[messages.length - 1];
  if (role === null || last === undefined || last === null || typeof last !== "object" || last.role !== role) {
    return state;
  }
  const next = messages.slice();
  next[messages.length - 1] = { ...last, details };
  return { ...state, messages: next };
}

/** S-185 — the learner-facing name of the hint an attempt was recorded under. */
const ATTEMPT_HINT_LABELS = {
  none: "sem ajuda",
  H0: "sem ajuda",
  H1: "pista 1",
  H2: "pista 2",
  H3: "pista 3",
  H4: "pista 4",
  reveal: "com a resposta revelada",
};

/** S-185 — the learner-facing name of a filled mastery slot. */
const SLOT_NOTICE_LABELS = {
  closed_production: "produção fechada",
  new_item_execution: "item novo",
  later_retrieval: "recuperação",
};

/** S-185 — "resposta conferida: certa · sem ajuda · vaga preenchida: item novo". */
export function attemptNoticeText(attempt) {
  if (attempt === null || typeof attempt !== "object") return null;
  const verifier = attempt.verifierOk === true ? "certa" : "incorreta";
  const parts = [`resposta conferida: ${verifier}`];
  const hint = ATTEMPT_HINT_LABELS[attempt.hintLevel];
  parts.push(typeof hint === "string" ? hint : "sem ajuda");
  if (typeof attempt.slot === "string" && attempt.slot.length > 0) {
    parts.push(`vaga preenchida: ${SLOT_NOTICE_LABELS[attempt.slot] ?? attempt.slot}`);
  }
  return parts.join(" · ");
}

/** S-185 — "revisão marcada: qui 10/12, 18:10", in the learner's local time. */
export function scheduleNoticeText(schedule) {
  const dueAt = schedule !== null && typeof schedule === "object" ? schedule.dueAt : null;
  if (typeof dueAt !== "string" || dueAt.length === 0) return null;
  return `revisão marcada: ${estudar.formatReview(dueAt)}`;
}

/** S-185 — the learner-facing notices the harness attached to a message. */
export function noticesFromDetails(details) {
  const notices = details !== null && typeof details === "object" ? details.learningOsNotices : null;
  if (notices === null || typeof notices !== "object") return [];
  const entries = [];
  if (notices.unrecorded === true) {
    entries.push({
      role: "system",
      text: "resposta não registrada como tentativa",
      plain: true,
      level: "warning",
      streaming: false,
      error: null,
    });
  }
  const attempt = attemptNoticeText(notices.attempt);
  if (attempt !== null) {
    entries.push({ role: "system", text: attempt, plain: true, level: "info", streaming: false, error: null });
  }
  const schedule = scheduleNoticeText(notices.schedule);
  if (schedule !== null) {
    entries.push({ role: "system", text: schedule, plain: true, level: "info", streaming: false, error: null });
  }
  return entries;
}

/** S-185 — the learner's own text, without the internal notice lines appended. */
export function learnerTextWithoutNotices(message) {
  const text = message !== null && typeof message === "object" && typeof message.text === "string" ? message.text : "";
  const details = message !== null && typeof message === "object" ? message.details : null;
  const notices = details !== null && typeof details === "object" ? details.learningOsNotices : null;
  const appended = notices !== null && typeof notices === "object" ? notices.appended : null;
  if (typeof appended !== "string" || appended.length === 0 || !text.endsWith(appended)) return text;
  return text.slice(0, text.length - appended.length).trimEnd();
}

/** S-185 — "Novo item (isomorfo): sourceId = …" is an internal line. */
const NEW_ITEM_NOTICE = /^Novo item \([^)]*\):/u;

function systemNoticePtBr(text) {
  return NEW_ITEM_NOTICE.test(text) ? "nova pergunta do mesmo capítulo" : null;
}

/**
 * S-185 — the echo is dropped once Pi's own record of the same message arrives.
 * The comparison uses the learner's text without the appended notices, because
 * the record carries them and the echo does not.
 */
function echoRepeatsLater(messages, index) {
  const echo = messages[index];
  const text = learnerTextWithoutNotices(echo);
  for (let later = index + 1; later < messages.length; later += 1) {
    const message = messages[later];
    if (message !== null && typeof message === "object" && message.role === "learner") {
      if (learnerTextWithoutNotices(message) === text) return true;
    }
  }
  return false;
}

/**
 * S-184/S-185 — the learner sees the accepted turn's rendered instruction, the
 * learner's own messages and system notices. Tool results, assistant narration
 * (including the `<learning_os_state>` block) and custom entries are internal.
 * Internal attempt/schedule lines become pt-BR notices; their originals stay in
 * the technical list.
 */
export function learnerTranscript(state) {
  const messages = state !== null && typeof state === "object" && Array.isArray(state.messages) ? state.messages : [];
  const visible = [];
  const technical = [];
  const accepted = messages.some(
    (message) =>
      message !== null &&
      typeof message === "object" &&
      message.role === "toolResult" &&
      renderedInstruction(message) !== null,
  );

  messages.forEach((message, index) => {
    if (message === null || typeof message !== "object") return;
    if (message.role === "learner") {
      // S-185 — one entry per message: the S-181 echo and the transcript record
      // are the same line, so the record wins when it arrives.
      if (message.echo === true && echoRepeatsLater(messages, index)) return;
      const notices = noticesFromDetails(message.details);
      const text = learnerTextWithoutNotices(message);
      if (notices.length === 0 && text === message.text) {
        visible.push({ ...message, plain: true });
        return;
      }
      if (text.length > 0) visible.push({ ...message, text, plain: true });
      for (const notice of notices) visible.push(notice);
      // The original English lines stay available under "detalhes técnicos".
      technical.push({ ...message, plain: true });
      return;
    }
    const text = typeof message.text === "string" ? message.text : "";
    if (message.role === "system" && !text.includes("<learning_os_state>")) {
      const translated = systemNoticePtBr(text);
      if (translated !== null) {
        technical.push({ ...message, plain: true });
        visible.push({
          role: "system",
          text: translated,
          plain: true,
          level: message.level,
          streaming: false,
          error: null,
        });
        return;
      }
      visible.push({ ...message, plain: true });
      return;
    }
    if (message.role === "tutor" && !accepted) {
      // Before the first accepted turn there is nothing rendered yet; the
      // tutor's opening text is all the learner has to read.
      visible.push(message);
      return;
    }

    technical.push(message);
    if (message.role === "toolResult") {
      const instruction = renderedInstruction(message);
      if (instruction !== null) visible.push({ role: "tutor", text: instruction, streaming: false, error: null });
    }
  });

  return { visible, technical };
}

/**
 * S-184 — an entry carrying source blocks is replaced while the source is
 * hidden and comes back when it is visible again. The stored text is never
 * destroyed, so the restore needs no second copy.
 */
export function transcriptText(message, sourceVisibility) {
  const text = message !== null && typeof message === "object" && typeof message.text === "string" ? message.text : "";
  if (message !== null && typeof message === "object" && message.source === true && sourceVisibility !== "visible") {
    return SOURCE_MASK;
  }
  return text;
}

/** S-181 — the system's own messages are labelled in pt-BR, not "system". */
const ROLE_LABELS = { learner: "você", tutor: "tutor", system: "sistema" };

/**
 * S-195 — the header's short form of the S-181 status line, shown on every
 * area: the label and the call count, without the elapsed clock.
 */
export function shortStatusText(status) {
  if (typeof status !== "string") return null;
  const parts = status
    .split(" · ")
    .map((part) => part.trim())
    .filter((part) => part.length > 0);
  if (parts.length === 0) return null;
  return parts.slice(0, 2).join(" · ");
}

/**
 * S-207 — the header never repeats the engine's status line. A harness status
 * becomes plain words ("estudando · fonte fechada", "lendo · fonte aberta",
 * "treino em andamento"); the raw `fase=`/`fonte=` line stays in the technical
 * card. Any other status keeps the S-195 short form.
 */
export function headerStatusText(status, session = null) {
  if (session !== null && typeof session === "object" && session.mode === "diagnostic") {
    return "treino em andamento";
  }
  return widgetCard.headerStatusText(status) ?? shortStatusText(status);
}

export function roleLabel(role) {
  if (typeof role === "string" && Object.hasOwn(ROLE_LABELS, role)) return ROLE_LABELS[role];
  return typeof role === "string" && role.length > 0 ? role : "sistema";
}

/**
 * One view message as an article. It keeps the module's own label table, so a
 * system notice says "sistema"; every other piece comes from `estudar.js`.
 */
export function renderMessage(message, documentRef) {
  const rendered = estudar.renderMessage(message, documentRef);
  const who = whoNode(rendered.element);
  if (who !== null) who.textContent = roleLabel(message !== null && typeof message === "object" ? message.role : null);
  return rendered;
}

/**
 * S-185 — notices are plain text: markdown must not eat identifiers such as
 * `new_item_execution`, and an internal line must stay readable as it was
 * written. One paragraph per line keeps the breaks.
 */
export function renderPlainText(body, text, documentRef) {
  body.replaceChildren();
  for (const line of String(text ?? "").split(/\r?\n/u)) {
    const node = documentRef.createElement("p");
    node.textContent = line;
    body.append(node);
  }
}

function whoNode(article) {
  if (article === null || typeof article !== "object") return null;
  for (const child of article.children ?? []) {
    if (child !== null && typeof child === "object" && child.className === "who") return child;
  }
  if (typeof article.querySelector === "function") return article.querySelector(".who");
  return null;
}

/**
 * S-181 — the learner's own command is echoed as a "você" message before any
 * result. RPC mode does not reliably emit the user record for a slash command,
 * so the page adds the line it just sent; a repeated identical record is not
 * echoed twice.
 */
export function echoLearnerCommand(state, text) {
  if (typeof text !== "string" || text.trim().length === 0) return state;
  const command = text.trimEnd();
  const last = state.messages[state.messages.length - 1];
  if (last !== undefined && last.role === "learner" && last.text === command) return state;
  return {
    ...state,
    // S-185 — the echo is flagged so the transcript can drop it once Pi's own
    // record of the same message arrives.
    messages: [...state.messages, { role: "learner", text: command, streaming: false, error: null, echo: true }],
  };
}

/** The three levels a `notify` record can carry; anything else is neutral. */
function notifyLevel(type) {
  return type === "error" || type === "warning" ? type : "info";
}

/**
 * S-179 — a Pi record plus the conversation copy of a `notify`. The extension
 * UI request used to become a toast only; command results and errors now stay
 * in the chat as a system message with their level.
 */
export function applyPiRecord(state, record, session = null) {
  // S-194 — a pinned question is already on screen; the notice collapses to one line.
  const effective =
    record !== null && typeof record === "object" && record.method === "notify" && typeof record.message === "string"
      ? { ...record, message: collapseQuestionNotice(record.message, session) }
      : record;
  const next = carryMessageDetails(reduce(state, effective), effective);
  if (
    effective === null ||
    typeof effective !== "object" ||
    effective.type !== "extension_ui_request" ||
    effective.method !== "notify" ||
    typeof effective.message !== "string" ||
    effective.message.length === 0
  ) {
    return next;
  }
  const level = notifyLevel(effective.notifyType);
  return {
    ...next,
    // The conversation carries info and warning; only an error keeps the toast.
    toasts: level === "error" ? next.toasts : state.toasts,
    messages: [...next.messages, { role: "system", text: effective.message, streaming: false, error: null, level }],
  };
}

/** A view message as an article; the system notice keeps its level class. */
export function renderMessageWithLevel(message, documentRef) {
  const rendered = renderMessage(message, documentRef);
  if (message !== null && typeof message === "object" && typeof message.level === "string") {
    rendered.element.classList.add("system-notice", `level-${message.level}`);
  }
  return rendered;
}

// The area renderers, moved to one module per area.
export const renderMapSvg = percursos.renderMapSvg;
export const renderDisciplines = percursos.renderDisciplines;
export const renderLibrary = biblioteca.renderLibrary;
export const renderProgress = progresso.renderProgress;
export const renderReviews = revisoes.renderReviews;

// Concursos, the exam card and the configuration page.
export const provasTabFor = concursos.provasTabFor;
export const examCommand = concursos.examCommand;
export const renderExamForm = concursos.renderExamForm;
export const examRemainingMs = concursos.examRemainingMs;
export const examClockText = concursos.examClockText;
export const examHeaderText = concursos.examHeaderText;
export const updateExamHeader = concursos.updateExamHeader;
export const examLineCount = concursos.examLineCount;
export const reviewPrompt = concursos.reviewPrompt;
export const renderExamCard = concursos.renderExamCard;
export const renderExamReport = concursos.renderExamReport;
export const renderProvasView = concursos.renderProvasView;
export const modelGroups = config.modelGroups;
export const filterModelGroups = config.filterModelGroups;
export const renderModelPicker = config.renderModelPicker;
export const keyStatus = config.keyStatus;
export const renderKeyRow = config.renderKeyRow;
export const renderConfigArea = config.renderConfigArea;
export const modelChipLabel = config.modelChipLabel;

/**
 * Areas with no screen yet: the router paints the module's "em breve"
 * placeholder instead of asking the server for a view it does not have.
 */
const PLACEHOLDERS = {
  inicio,
  aprofundar,
  idiomas,
  caderno,
};

/** Menu ids whose payload comes from `GET /api/view/<area>`. */
const AREA_VIEWS = {
  // S-209 — the area opens on the bookshelf, not the old one-column list.
  biblioteca: "materials",
  percursos: "disciplines",
  progresso: "progress",
  revisoes: "reviews",
};

/** The area-level "construir" button goes to a plain `<button>`. */
function element(tag, className, text) {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text !== undefined) node.textContent = text;
  return node;
}

/**
 * S-143 — every prose block the tutor wrote goes through KaTeX. Markdown has
 * already decided the structure, so this only rewrites the text of paragraphs
 * and list items; code blocks keep their literal `$`.
 */
function renderMathBlocks(root) {
  for (const node of root.querySelectorAll("p, li")) {
    if (node.closest("pre") !== null) continue;
    const text = node.textContent;
    if (typeof text !== "string" || !text.includes("$")) continue;
    node.replaceChildren(math.renderMath(text, document));
  }
}

function appendActions(container, actions, onCommand) {
  for (const action of actions ?? []) {
    if (action !== null && typeof action === "object" && typeof action.command === "string") {
      const button = ui.button(document, {
        label: action.label,
        className: "area-action",
        onClick: () => onCommand(action.command),
      });
      container.append(button);
    }
  }
}

/** Draws one `/api/view/<area>` payload with `textContent` only. */
export function renderAreaView(view, body, actions, onCommand, loadMap, options = {}) {
  body.replaceChildren();
  actions.replaceChildren();
  if (view === null || typeof view !== "object") {
    body.append(element("p", "area-note", "vista indisponível."));
    return;
  }

  if (view.area === "disciplines") renderDisciplines(view, body, onCommand, loadMap);
  else if (view.area === "library" || view.area === "materials") renderLibrary(view, body, onCommand, options);
  else if (view.area === "progress") renderProgress(view, body, onCommand);
  else if (view.area === "reviews") renderReviews(view, body, onCommand);
  else body.append(element("p", "area-note", "vista desconhecida."));

  appendActions(actions, view.actions, onCommand);
}

/** The short "o que é esta área" shown in the context column. */
export const AREA_CONTEXT = {
  inicio: {
    title: "Início",
    lines: ["O plano de hoje, a rotina e o que está mais perto de vencer."],
  },
  estudar: { title: "Estudar", lines: [] },
  biblioteca: {
    title: "Biblioteca",
    lines: ["Seus livros e capítulos, as sínteses e o que ainda falta importar."],
  },
  aprofundar: {
    title: "Aprofundar",
    lines: ["Comparar fontes de um assunto já fluente e revisar a síntese."],
  },
  concursos: {
    title: "Concursos",
    lines: ["Edital, objetos de conhecimento, provas e simulados do concurso escolhido."],
  },
  idiomas: {
    title: "Idiomas",
    lines: ["A sessão de hoje, o vocabulário e a escuta com legenda escondida."],
  },
  percursos: {
    title: "Percursos",
    lines: ["Alvos por disciplina, percursos e o mapa de pré-requisitos."],
  },
  revisoes: {
    title: "Revisões",
    lines: ["As recuperações devidas e a rotina da semana."],
  },
  progresso: {
    title: "Progresso",
    lines: ["Evidência por capítulo, por concurso e por habilidade."],
  },
  caderno: {
    title: "Caderno",
    lines: ["Suas notas, ligadas ao alvo ou capítulo que você estuda."],
  },
  config: {
    title: "Configurações",
    lines: ["Modelo, chaves, rotina, lembretes, backups e limites de orçamento."],
  },
};

/**
 * The context the design shows while a target is open: the harness status (phase,
 * visibility, hint and slots) plus the widget lines (target and chapter). Every
 * other area gets a short explanation, so the column is never empty.
 */
export function contextForArea(area, state = {}) {
  // S-187 — the harness card belongs to Estudar or to an active session. On
  // Início, a finished exam's "fase Target" never leaks into the column.
  const status = state !== null && typeof state === "object" ? state.status : null;
  const widget = state !== null && typeof state === "object" && Array.isArray(state.widget) ? state.widget : [];
  const studyLines = [];
  if (typeof status === "string" && status.trim().length > 0) studyLines.push(status);
  for (const line of widget) {
    if (typeof line === "string" && line.trim().length > 0) studyLines.push(line);
  }
  if (area === "estudar" || (state?.sessionActive === true && studyLines.length > 0)) {
    const lines = studyLines.length > 0 ? studyLines : [];
    if (lines.length === 0) {
      lines.push("Nenhum alvo em aberto. Abra um capítulo na Biblioteca ou envie /study <alvo>.");
    }
    return { title: "Estudar", lines };
  }
  const known = AREA_CONTEXT[area];
  if (known !== undefined) return { title: known.title, lines: known.lines.slice() };
  return {
    title: "Área",
    lines: ["Esta área ainda não tem contexto próprio; o tutor mostra o estado no chat."],
  };
}

/**
 * S-192 — a diagnostic or exam session with no activity for 12 h is not "being
 * studied now": the side panel offers to resume or close it instead. Activity
 * older than this (or never recorded, which is the same absence of evidence)
 * means the page must not claim the learner is studying.
 */
export const SESSION_IDLE_MS = 12 * 60 * 60 * 1000;

/** True when the last recorded activity is older than 12 h (or unknown). */
export function sessionIdle(lastActivityAt, now = Date.now()) {
  if (typeof lastActivityAt !== "number" || !Number.isFinite(lastActivityAt)) return true;
  return now - lastActivityAt > SESSION_IDLE_MS;
}

/** S-192 — the plain sentence the side panel shows for a stale session. */
export function idleSessionLines(view = {}) {
  const kind = view?.mode === "diagnostic" ? "treino diagnóstico" : "simulado";
  return [`Há um ${kind} sem atividade há mais de 12 h.`, "retomar para continuar ou encerrar para fechar a sessão."];
}

/** S-192 — the two existing commands that resume or close the stale session. */
export function idleSessionActions() {
  return [
    { label: "retomar", command: "/exam next" },
    { label: "encerrar", command: "/exam submit" },
  ];
}

/** S-194 — the one hash a running session has, under Concursos. */
export const SESSION_HASH = "#/concursos/sessao";

/** S-194 — "voltar para Concursos" leaves the session running and shows its overview. */
export const CONCURSOS_HASH = "#/concursos";

/** True while the page is showing the session pane rather than an area. */
export function isSessionHash(hash) {
  return typeof hash === "string" && hash.startsWith(SESSION_HASH);
}

/**
 * S-194 — a diagnostic training and a simulated exam belong to Concursos, not
 * to Estudar. The conversation pane stays the one place turns happen; only the
 * menu highlight, the header and the hash change. A study session is Estudar.
 */
export function sessionLocation(view) {
  const mode = view !== null && typeof view === "object" ? view.mode : null;
  if (mode === "diagnostic") {
    return { area: "concursos", header: "Concursos › Treino diagnóstico", hash: SESSION_HASH };
  }
  if (mode === "simulation") {
    return { area: "concursos", header: "Concursos › Simulado", hash: SESSION_HASH };
  }
  return { area: "estudar", header: "Estudar", hash: "#/estudar" };
}

/**
 * S-211 — `#/estudar/<sourceId>` names one material; `#/estudar` is the picker.
 * The id is a route segment, never a query, so going from one material to
 * another repaints the screen instead of keeping the first one.
 */
export function estudarMaterialId(hash) {
  const raw = typeof hash === "string" ? hash : "";
  const match = /^#\/estudar\/([^/?#]+)/u.exec(raw);
  if (match === null || match[1] === undefined) return null;
  try {
    return decodeURIComponent(match[1]);
  } catch {
    return match[1];
  }
}

/** S-211 — the URL of one material's study screen. */
export function estudarMaterialHash(sourceId) {
  return `#/estudar/${encodeURIComponent(String(sourceId ?? ""))}`;
}

/** S-211 — the header reads "Estudar › <título>". */
export function estudarMaterialHeader(sourceId, title) {
  const name = typeof title === "string" && title.trim().length > 0 ? title.trim() : String(sourceId ?? "").trim();
  return name.length > 0 ? `Estudar › ${name}` : "Estudar";
}

/**
 * S-211 — what opening a material does. A stored session with an unfinished
 * exercise is resumed for that session; otherwise the visible stream starts
 * empty and `/study <sourceId>` opens it. Pi's RPC `new_session` has no
 * passthrough in this web bridge, so the fallback ADR-020 §4 allows is used:
 * one Pi session, a visible conversation keyed by material, and the history
 * read from the LearnerStore.
 */
export function materialOpeningPlan(source) {
  const sourceId = typeof source?.sourceId === "string" ? source.sourceId : "";
  const candidate = source?.resumeSessionId ?? source?.sessionId ?? null;
  const sessionId = typeof candidate === "string" && candidate.length > 0 ? candidate : null;
  const hash = estudarMaterialHash(sourceId);
  const header = estudarMaterialHeader(sourceId, source?.title);
  if (sessionId !== null) {
    return {
      sourceId,
      sessionId,
      hash,
      header,
      newSession: false,
      clearStream: false,
      conversation: "resume",
      command: `/study-resume ${sessionId}`,
    };
  }
  return {
    sourceId,
    sessionId: null,
    hash,
    header,
    newSession: false,
    clearStream: true,
    conversation: "fresh",
    command: `/study ${sourceId}`,
  };
}

/** S-211 — the conversation of one material, or null when it has none yet. */
export function materialStream(streams, sourceId) {
  if (!(streams instanceof Map) || typeof sourceId !== "string" || sourceId.length === 0) return null;
  return streams.get(sourceId) ?? null;
}

/** S-211 — stores one material's conversation without touching the others. */
export function storeMaterialStream(streams, sourceId, next) {
  const map = streams instanceof Map ? new Map(streams) : new Map();
  if (typeof sourceId === "string" && sourceId.length > 0) map.set(sourceId, next);
  return map;
}

/** S-211 — a material opened without a stored session starts with an empty stream. */
export function clearMaterialStream(streams, sourceId) {
  return storeMaterialStream(streams, sourceId, initialState());
}

/** S-211 — appends one Pi record to one material; another material is untouched. */
export function applyMaterialRecord(streams, sourceId, record, session = null) {
  const stream = materialStream(streams, sourceId) ?? initialState();
  return storeMaterialStream(streams, sourceId, applyPiRecord(stream, record, session));
}

/** S-211 — the visible messages of one material, never of another. */
export function materialTranscript(streams, sourceId) {
  const stream = materialStream(streams, sourceId);
  return stream === null ? [] : learnerTranscript(stream).visible;
}

/**
 * S-194 — while a question is pinned, the system notice in the stream must not
 * repeat the statement. It collapses to one line; the pinned card is the only
 * full copy. Text that is not a question notice comes back untouched.
 */
export function collapseQuestionNotice(text, session = null) {
  if (typeof text !== "string" || text.trim().length === 0) return text;
  const active = session !== null && typeof session === "object";
  if (!active || (session.mode !== "diagnostic" && session.mode !== "simulation")) return text;
  const questionLine = text
    .split("\n")
    .map((line) => line.trim())
    .find((line) => /^Questão\s+\d+\s*\/\s*\d+/u.test(line));
  const match = questionLine === undefined ? null : /^Questão\s+(\d+)\s*\/\s*(\d+)/u.exec(questionLine);
  if (match === null) return text;
  const detail =
    session.mode === "diagnostic"
      ? session.step === "retest"
        ? "reteste sem ajuda, fonte fechada"
        : "treino sem ajuda, fonte fechada"
      : "simulado em andamento";
  return `Questão ${match[1]}/${match[2]} · ${detail}`;
}

/**
 * S-191 — the same context in the learner's words. The engine's phase, visibility
 * tokens and allowed actions stay in `contextForArea` (the technical record);
 * the right column only shows what is happening and what to do next.
 */
export function plainContextForArea(area, state = {}) {
  // S-192 — a stale session is offered on every area, never drawn as "Estudando".
  if (state !== null && typeof state === "object" && state.sessionIdle === true) {
    return { title: "Sessão parada", lines: idleSessionLines(state.idleSession ?? {}) };
  }
  if (area === "estudar") {
    return { title: "Estudar", lines: widgetCard.plainPanel(state).lines };
  }
  const known = AREA_CONTEXT[area];
  if (known !== undefined) return { title: known.title, lines: known.lines.slice() };
  return {
    title: "Área",
    lines: ["Esta área ainda não tem contexto próprio; o tutor mostra o estado no chat."],
  };
}

/**
 * Paints the context column for `area`, following the live state. While a
 * session runs the widget card above is the single session card, so this host
 * stays empty; every other area gets one plain-language card.
 */
export function renderContextColumn(container, area, state = {}, doc = globalThis.document) {
  if (container === null || container === undefined || typeof container.replaceChildren !== "function") {
    return container;
  }
  container.replaceChildren();
  if (state?.sessionActive === true) return container;

  const documentRef = doc ?? globalThis.document;
  const context = plainContextForArea(area, state);
  const card = ui.card(documentRef, { title: context.title, className: "context-area" });
  for (const line of context.lines) {
    const row = documentRef.createElement("p");
    row.className = "context-area__line";
    row.textContent = line;
    card.append(row);
  }
  // S-192 — resuming or closing a stale session is one click from any area.
  if (state?.sessionIdle === true) {
    for (const action of idleSessionActions()) {
      card.append(
        ui.button(documentRef, {
          label: action.label,
          kind: action.label === "retomar" ? "primary" : "secondary",
          className: "area-action context-area__action",
          onClick: () => {
            if (typeof state.onCommand === "function") state.onCommand(action.command);
          },
        }),
      );
    }
  }
  container.append(card);
  return container;
}

/** Inserts `node` immediately before `reference`, with or without `before()`. */
function placeBefore(reference, node) {
  if (typeof reference.before === "function") {
    reference.before(node);
    return;
  }
  const parent = reference.parentNode;
  if (parent !== null && parent !== undefined) {
    if (typeof parent.insertBefore === "function") parent.insertBefore(node, reference);
    else if (typeof parent.appendChild === "function") parent.appendChild(node);
  }
}

function boot() {
  const token = new URL(window.location.href).searchParams.get("t") ?? "";
  let state = initialState();
  let showTechnical = false;

  const conversation = document.getElementById("conversation");
  const widget = document.getElementById("widget");
  const toasts = document.getElementById("toasts");
  const connection = document.getElementById("connection");
  const form = document.getElementById("input-form");
  const field = document.getElementById("text");
  if (
    conversation === null ||
    widget === null ||
    toasts === null ||
    connection === null ||
    form === null ||
    field === null
  ) {
    return;
  }

  /**
   * S-217 — the top banner for "the code on disk is newer than the code this
   * process loaded". It never reloads on its own: with the launcher the button
   * asks `/api/restart` (exit 75, the launcher starts it again); without the
   * launcher the text asks for `npm run web` and no button exists.
   */
  let versionBanner = document.getElementById("version-banner");
  if (versionBanner === null) {
    versionBanner = document.createElement("section");
    versionBanner.id = "version-banner";
    // The page body is the three-column grid; the banner rides above the main
    // column so it never adds a fourth grid item.
    versionBanner.className = "notice notice--warning version-banner";
    versionBanner.setAttribute("role", "status");
    (document.getElementById("main-column") ?? document.body).prepend(versionBanner);
  }
  versionBanner.hidden = true;

  const showVersionNotice = (version) => {
    const notice = versionBannerNotice(version);
    versionBanner.replaceChildren();
    versionBanner.hidden = notice === null;
    if (notice === null) return;
    const text = document.createElement("span");
    text.className = "notice__text";
    text.textContent = notice.text;
    versionBanner.append(text);
    if (notice.action === null) return;
    const restart = ui.button(document, {
      label: notice.action,
      kind: "primary",
      className: "version-restart",
      onClick: async () => {
        if (notice.confirm !== null && !window.confirm(notice.confirm)) return;
        restart.disabled = true;
        try {
          await fetch("/api/restart", { method: "POST", headers: { "X-Learning-OS-Token": token } });
        } catch {
          restart.disabled = false;
        }
      },
    });
    versionBanner.append(restart);
  };

  const checkVersion = async () => {
    try {
      const response = await fetch("/api/version", { headers: { "X-Learning-OS-Token": token } });
      if (!response.ok) return;
      showVersionNotice(await response.json());
    } catch {
      // A missed check is not a version change; the next tick tries again.
    }
  };

  // S-175/S-197 — typing `/` opens Pi's command list with the Portuguese name,
  // the area and "abrir na área"; choosing still only completes the text.
  const fetchCommands = async () => {
    const response = await fetch("/api/commands", { headers: { "X-Learning-OS-Token": token } });
    if (!response.ok) return { commands: [] };
    return response.json();
  };
  const navigateToArea = async (area) => {
    if (currentArea !== area) {
      window.location.hash = `#/${area}`;
      await showArea(area);
    }
  };
  attachAreaCommandPalette(field, fetchCommands, document, { navigate: navigateToArea });

  // S-113: index.html is fixed, so the viewer owns a section it creates itself.
  let viewer = document.getElementById("source-viewer");
  if (viewer === null) {
    viewer = document.createElement("section");
    viewer.id = "source-viewer";
    viewer.className = "viewer";
    viewer.setAttribute("aria-label", "fonte");
    const context = document.getElementById("context-column") ?? document.querySelector("main");
    context?.append(viewer);
  }

  // S-134: the exam card lives in the conversation area; while a simulation
  // runs it replaces the free chat (`.exam-active` hides the messages).
  const examHost = document.createElement("section");
  examHost.id = "exam-card";
  examHost.className = "exam-card-host";
  examHost.hidden = true;

  // S-184 — the chat column has its own host so the exam card and the end
  // screen keep their place when the transcript is rebuilt.
  const messagesHost = document.createElement("section");
  messagesHost.id = "conversation-messages";
  conversation.append(messagesHost, examHost);

  // S-211 — with no active session Estudar opens on "Continuar de onde parou".
  const materialHomeHost = document.createElement("section");
  materialHomeHost.id = "estudar-home";
  materialHomeHost.className = "estudar-home";
  materialHomeHost.setAttribute("aria-label", "continuar de onde parou");
  materialHomeHost.hidden = true;
  conversation.prepend(materialHomeHost);

  // S-184 — internals are off by default; the toggle only controls the view,
  // never what Pi or the harness record.
  const detailsToggle = ui.button(document, {
    label: TECHNICAL_LABEL,
    kind: "quiet",
    className: "details-toggle",
    onClick: () => {
      showTechnical = !showTechnical;
      detailsToggle.setAttribute("aria-pressed", String(showTechnical));
      renderConversation();
      renderWidget();
    },
  });
  detailsToggle.id = "details-toggle";
  detailsToggle.setAttribute("aria-pressed", "false");
  // S-187 — "detalhes técnicos" is a small toggle at the bottom of Estudar,
  // not a permanent control at the top of every area.
  conversation.append(detailsToggle);

  // S-184 — the pinned question (and the Gate summary) live above the input.
  const studyHost = document.createElement("section");
  studyHost.id = "study-current";
  studyHost.setAttribute("aria-label", "pergunta em aberto");
  studyHost.hidden = true;
  placeBefore(form, studyHost);

  // S-203 — the scanned transcription card lives beside the pinned question, so
  // the learner confirms, edits or discards it without typing a command.
  const scanHost = document.createElement("section");
  scanHost.id = "scan-pending";
  scanHost.className = "scan-pending";
  scanHost.setAttribute("aria-label", "transcrição digitalizada");
  scanHost.hidden = true;
  placeBefore(form, scanHost);

  const setConnection = (text) => {
    connection.textContent = text;
  };

  const contextColumn = document.getElementById("context-column");
  let contextHost = document.getElementById("context-area-host");
  if (contextHost === null) {
    contextHost = document.createElement("section");
    contextHost.id = "context-area-host";
    contextHost.setAttribute("aria-label", "Contexto da área");
    contextColumn?.prepend(contextHost);
  }
  // S-211 — the material side column (last attempts, gaps, full history).
  let materialSideHost = document.getElementById("estudar-material-side");
  if (materialSideHost === null) {
    materialSideHost = document.createElement("section");
    materialSideHost.id = "estudar-material-side";
    materialSideHost.setAttribute("aria-label", "Este material");
    materialSideHost.hidden = true;
    contextColumn?.prepend(materialSideHost);
  }
  let currentArea = "estudar";
  // S-211 — the open material and one conversation per material (ADR-020 §4).
  let studyMaterialId = null;
  let materialStreams = new Map();
  let materialIndex = null;
  let areaView = null;
  // S-187 — the study state card is a session card, not a permanent fixture.
  let studyActive = false;
  let examActive = false;
  // S-194 — a diagnostic or exam session belongs to Concursos; `detached` means
  // the learner pressed "voltar para Concursos" and the overview shows the card.
  let activeSessionView = null;
  let sessionDetached = false;
  // S-192 — a stale diagnostic/exam session is offered, not claimed as current.
  // `null` activity means no evidence of activity: treated as idle, never as
  // "Estudando" (the review found a day-old diagnostic pinned on every area).
  const SESSION_ACTIVITY_KEY = "learning-os.session-activity";
  const storedSessionActivity = () => {
    try {
      const raw = window.localStorage?.getItem(SESSION_ACTIVITY_KEY);
      const parsed = raw === undefined || raw === null ? null : JSON.parse(raw);
      if (
        parsed !== null &&
        typeof parsed === "object" &&
        typeof parsed.key === "string" &&
        typeof parsed.marker === "string" &&
        typeof parsed.at === "number"
      ) {
        return parsed;
      }
    } catch {
      // A malformed record is the same as no record.
    }
    return null;
  };
  let sessionActivity = storedSessionActivity();
  let idleSessionView = null;
  const sessionKeyOf = (view) => `${view?.mode ?? "simulation"}:${view?.examId ?? ""}`;
  const sessionMarkerOf = (view) => `${sessionKeyOf(view)}:${view?.index ?? 0}:${view?.step ?? ""}`;
  const rememberSession = (view) => {
    sessionActivity = { key: sessionKeyOf(view), marker: sessionMarkerOf(view), at: Date.now() };
    idleSessionView = null;
    try {
      window.localStorage?.setItem(SESSION_ACTIVITY_KEY, JSON.stringify(sessionActivity));
    } catch {
      // Display only: storage full or disabled keeps the in-memory record.
    }
  };
  /** Activity for this very session, or null when this page never saw it move. */
  const sessionActivityFor = (view) => {
    if (sessionActivity === null || sessionActivity.key !== sessionKeyOf(view)) return null;
    return sessionActivity.at;
  };
  const sessionIsIdle = (view) => sessionIdle(sessionActivityFor(view));
  /** Records movement of the session the page is looking at. */
  const observeSession = (view) => {
    const key = sessionKeyOf(view);
    if (sessionActivity === null || sessionActivity.key !== key) return;
    if (sessionActivity.marker !== sessionMarkerOf(view)) rememberSession(view);
  };
  const contextState = () => ({
    ...state,
    sessionActive: studyActive || examActive,
    sessionIdle: idleSessionView !== null,
    idleSession: idleSessionView,
    onCommand: (command) => void send(command),
  });
  const widgetSection =
    typeof widget.closest === "function" ? widget.closest(".widget") : (widget.parentElement ?? widget);

  // S-180 — extension commands block on confirm/select/input/editor. The modal
  // queue answers `/api/ui-response`; a page opened after the request loads the
  // pending list below, and the stream opens each new dialog in arrival order.
  const dialogHost = document.createElement("section");
  dialogHost.id = "ui-dialogs";
  dialogHost.setAttribute("aria-label", "diálogo");
  document.body.append(dialogHost);

  const answerDialog = async (id, payload) => {
    try {
      const response = await fetch("/api/ui-response", {
        method: "POST",
        headers: { "Content-Type": "application/json", "X-Learning-OS-Token": token },
        body: JSON.stringify({ id, ...payload }),
      });
      if (response.status === 503) setConnection("Pi encerrou");
    } catch {
      // The modal already closed; Pi's own timeout remains the last resort.
    }
  };

  const dialogs = uiDialog.createDialogQueue({
    document,
    ui,
    container: dialogHost,
    respond: (id, payload) => void answerDialog(id, payload),
  });

  const loadPendingDialogs = async () => {
    try {
      const response = await fetch("/api/ui-pending", { headers: { "X-Learning-OS-Token": token } });
      if (!response.ok) return;
      const payload = await response.json();
      const pending =
        payload !== null && typeof payload === "object" && Array.isArray(payload.dialogs) ? payload.dialogs : [];
      for (const dialog of pending) {
        if (dialog !== null && typeof dialog === "object") {
          dialogs.enqueue({ ...dialog, type: "extension_ui_request" });
        }
      }
    } catch {
      // SSE still delivers live dialogs; a failed snapshot is only a missed replay.
    }
  };

  // S-132: the header shows the current model; clicking it opens the same
  // picker as the Configuração area.
  const modelChip = ui.button(document, {
    label: "modelo: —",
    kind: "quiet",
    className: "model-chip",
    onClick: () => {
      void showArea("config");
    },
  });
  modelChip.id = "model-chip";
  modelChip.title = "escolher modelo";
  const headerStatus = element("span", "header-status");
  headerStatus.id = "header-status";
  headerStatus.hidden = true;
  // S-215 — a broken models.json is a warning in the header until it parses.
  const modelsJsonWarning = element("span", "models-json-warning");
  modelsJsonWarning.id = "models-json-warning";
  modelsJsonWarning.hidden = true;
  modelsJsonWarning.setAttribute("role", "alert");
  const headerElement = document.querySelector("header");
  if (headerElement !== null) headerElement.insertBefore(modelChip, connection);
  if (headerElement !== null) headerElement.insertBefore(headerStatus, connection);
  if (headerElement !== null) headerElement.insertBefore(modelsJsonWarning, connection);

  // S-194 — while a diagnostic training or a simulation runs, the header says
  // where the learner is and offers the way back to the Concursos overview.
  const sessionCrumbLabel = document.createElement("span");
  sessionCrumbLabel.className = "session-crumb__label";
  const sessionCrumb = document.createElement("span");
  sessionCrumb.id = "session-crumb";
  sessionCrumb.className = "session-crumb";
  sessionCrumb.hidden = true;
  const backToConcursos = ui.button(document, {
    label: "voltar para Concursos",
    kind: "quiet",
    className: "session-back",
    onClick: () => {
      sessionDetached = true;
      window.location.hash = CONCURSOS_HASH;
      void showArea("concursos");
    },
  });
  sessionCrumb.append(sessionCrumbLabel, backToConcursos);
  if (headerElement !== null) headerElement.insertBefore(sessionCrumb, connection);

  // S-187 — the composer lives in Estudar only. Every other area gets a small
  // "/" button in the header; the one-line command bar stays closed by default.
  const commandToggle = ui.button(document, {
    label: "/",
    kind: "quiet",
    className: "command-toggle",
    onClick: () => commandBar.toggle(),
  });
  commandToggle.setAttribute("aria-label", "abrir barra de comando");
  commandToggle.setAttribute("aria-expanded", "false");
  const commandBar = ui.commandBar(document, {
    onSubmit: (text) => {
      commandToggle.setAttribute("aria-expanded", "false");
      void send(text);
    },
  });
  attachAreaCommandPalette(commandBar.input, fetchCommands, document, { navigate: navigateToArea });
  if (headerElement !== null) headerElement.append(commandToggle, commandBar);
  commandToggle.addEventListener("click", () => {
    commandToggle.setAttribute("aria-expanded", String(commandBar.isOpen()));
  });

  // S-187 — the footer is the Estudar composer; every other area hides it.
  const footerElement = typeof form.closest === "function" ? form.closest("footer") : form.parentElement;

  // S-142 — theme: light, dark or the same as the system. Display only.
  const themeLabel = { light: "claro", dark: "escuro", system: "sistema" };
  const readThemeChoice = () => shell.storedThemeChoice(document);
  let themeChoice = readThemeChoice();
  const themeButton = ui.button(document, {
    label: "",
    kind: "quiet",
    className: "theme-toggle",
    onClick: () => {
      themeChoice = shell.THEMES[(shell.THEMES.indexOf(themeChoice) + 1) % shell.THEMES.length] ?? "system";
      shell.applyTheme(themeChoice);
      paintThemeLabel();
    },
  });
  themeButton.id = "theme-toggle";
  themeButton.title = "escolher tema";
  const paintThemeLabel = () => {
    themeButton.textContent = `tema: ${themeLabel[themeChoice] ?? "sistema"}`;
  };
  shell.applyTheme(themeChoice);
  paintThemeLabel();
  if (headerElement !== null) headerElement.append(themeButton);

  /** Every source URL carries the session token; none is an in-memory object URL. */
  const sourceUrl = (path) => `${path}?t=${encodeURIComponent(token)}`;

  const renderSources = () => {
    if (viewer === null) return;
    viewer.replaceChildren();
    const elements = state.sourceVisibility === "visible" ? state.sourceElements : [];
    viewer.hidden = elements.length === 0;
    for (const source of elements) {
      const image = document.createElement("img");
      image.className = "source-element";
      image.src = source.src;
      image.alt = source.kind === "page" ? `página ${source.page} de ${source.sourceId}` : `figura ${source.assetId}`;
      image.loading = "eager";
      image.decoding = "sync";
      image.addEventListener("error", () => {
        // A 403 means the harness closed the source between the event and the load.
        image.remove();
      });
      viewer.append(image);
    }
  };

  // The viewer follows the page URL (`?source=<id>&page=<n>` or `?figure=<id>`).
  const params = new URL(window.location.href).searchParams;
  const requestedSources = [];
  const requestedSource = params.get("source");
  if (requestedSource !== null && requestedSource.length > 0) {
    const requestedPage = Number(params.get("page") ?? "1");
    const page = Number.isSafeInteger(requestedPage) && requestedPage > 0 ? requestedPage : 1;
    requestedSources.push({
      kind: "page",
      sourceId: requestedSource,
      page,
      src: sourceUrl(`/api/source/${encodeURIComponent(requestedSource)}/page/${page}.png`),
    });
  }
  const requestedFigure = params.get("figure");
  if (requestedFigure !== null && requestedFigure.length > 0) {
    requestedSources.push({
      kind: "figure",
      assetId: requestedFigure,
      src: sourceUrl(`/api/figure/${encodeURIComponent(requestedFigure)}`),
    });
  }

  /** S-184 — a technical role, in the learner's language. */
  const technicalLabel = (role) => {
    if (role === "toolResult") return "ferramenta";
    if (role === "custom") return "interno";
    if (role === "tutor") return "tutor";
    return roleLabel(role);
  };

  /**
   * S-184 — one transcript entry. Visible text is markdown rendered with
   * `textContent`; source-bearing entries are replaced while the source is
   * hidden. The stored text is untouched, so the next render restores it.
   */
  const renderTranscriptEntry = (message, technical) => {
    const article = document.createElement("article");
    article.className = `message ${message.role}${technical ? " technical" : ""}${message.error ? " error" : ""}`;
    const who = document.createElement("div");
    who.className = "who";
    who.textContent = technical ? technicalLabel(message.role) : roleLabel(message.role);
    const body = document.createElement("div");
    body.className = "body";
    article.append(who, body);

    if (message.error !== null && message.error !== undefined) {
      renderMessageBody(body, message, document);
    } else if (message.plain === true) {
      renderPlainText(body, transcriptText(message, state.sourceVisibility), document);
    } else {
      markdown.renderMarkdown(body, transcriptText(message, state.sourceVisibility), document);
      renderMathBlocks(body);
    }
    return article;
  };

  const renderConversation = () => {
    // S-211 — while a material is open, its keyed stream is the only source of
    // messages; the global stream never leaks another material into this pane.
    const transcript = learnerTranscript(activeMaterialState());
    messagesHost.replaceChildren();
    for (const message of transcript.visible) {
      messagesHost.append(renderTranscriptEntry(message, false));
    }
    if (showTechnical && transcript.technical.length > 0) {
      const technical = document.createElement("section");
      technical.className = "technical-entries";
      technical.setAttribute("aria-label", TECHNICAL_LABEL);
      for (const message of transcript.technical) {
        technical.append(renderTranscriptEntry(message, true));
      }
      messagesHost.append(technical);
    }
    conversation.scrollTop = conversation.scrollHeight;
  };

  // S-179 — the widget is a formatted card (target, phase, budget), not raw lines.
  // S-187 — it only appears while a session is actually running.
  // S-191 — that one card speaks plain Portuguese; the parsed engine rows are
  // only shown under "detalhes técnicos".
  const renderWidget = () => {
    const visible = studyActive || examActive;
    if (widgetSection !== null && widgetSection !== undefined) widgetSection.hidden = !visible;
    widgetCard.renderWidgetCard(widget, { status: state.status, lines: state.widget }, document, {
      technical: showTechnical,
    });
  };

  // S-187 — a toast is transient: one timer closes whatever reaches eight
  // seconds. A successful close cancels the timer, so nothing stays pinned.
  let toastTimer = null;
  const renderToasts = () => {
    if (toastTimer !== null) clearTimeout(toastTimer);
    toastTimer = null;
    state = expireToasts(state);
    toasts.replaceChildren();
    let nextExpiry = null;
    for (const toast of state.toasts) {
      const item = document.createElement("div");
      item.className = `toast ${toast.type}`;
      const text = document.createElement("span");
      text.textContent = toast.message;
      const close = ui.button(document, {
        label: "×",
        kind: "quiet",
        className: "toast-close",
        onClick: () => {
          state = dismissToast(state, toast.id);
          renderToasts();
        },
      });
      close.setAttribute("aria-label", "fechar");
      item.append(text, close);
      toasts.append(item);
      if (typeof toast.createdAt === "number") {
        const expiry = toast.createdAt + TOAST_TTL_MS;
        if (nextExpiry === null || expiry < nextExpiry) nextExpiry = expiry;
      }
    }
    if (nextExpiry !== null) {
      toastTimer = setTimeout(
        () => {
          toastTimer = null;
          state = expireToasts(state);
          renderToasts();
        },
        Math.max(0, nextExpiry - Date.now()),
      );
      if (toastTimer !== null && typeof toastTimer === "object" && typeof toastTimer.unref === "function") {
        toastTimer.unref();
      }
    }
  };

  const render = () => {
    renderConversation();
    renderWidget();
    renderToasts();
    renderSources();
    renderContextColumn(contextHost, currentArea, contextState(), document);
    // S-211 — the home cards belong to Estudar with no session and no open
    // material; the side column belongs to the open material.
    const homeVisible =
      currentArea === "estudar" &&
      !conversation.hidden &&
      !studyActive &&
      !examActive &&
      studyMaterialId === null &&
      (activeSessionView === null || !sessionDetached);
    materialHomeHost.hidden = !homeVisible;
    materialSideHost.hidden = currentArea !== "estudar" || conversation.hidden || studyMaterialId === null;
    const headerText = headerStatusText(state.status, activeSessionView);
    headerStatus.textContent = headerText ?? "";
    headerStatus.hidden = headerText === null;
    if (currentArea === "biblioteca" && areaView !== null) {
      renderAreaView(areaView, areaBody, areaActions, (command) => void send(command), loadMap, {
        status: state.status,
        onCancel: () => void abortRun(),
      });
    }
  };

  const notifyLocally = (message, type) => {
    state = applyPiRecord(state, {
      type: "extension_ui_request",
      method: "notify",
      message,
      notifyType: type,
    });
    render();
  };

  // S-181 — while a command runs the learner can cancel it. The button sends
  // Pi's RPC `abort`; it disappears when the agent settles or Pi exits.
  const cancelButton = ui.button(document, {
    label: "Cancelar",
    kind: "secondary",
    className: "cancel-run",
    onClick: () => {
      void abortRun();
    },
  });
  cancelButton.hidden = true;
  form.append(cancelButton);

  const abortRun = async () => {
    cancelButton.disabled = true;
    try {
      const response = await fetch("/api/abort", {
        method: "POST",
        headers: { "X-Learning-OS-Token": token },
      });
      if (!response.ok) {
        const body = await response.json().catch(() => null);
        const detail =
          body !== null && typeof body === "object" && typeof body.error === "string"
            ? body.error
            : `cancelamento ${response.status}`;
        if (response.status === 503) setConnection("Pi encerrou");
        notifyLocally(detail, "error");
      }
    } catch (error) {
      notifyLocally(`falha ao cancelar: ${String(error)}`, "error");
    } finally {
      cancelButton.disabled = false;
    }
  };

  const send = async (text) => {
    // S-181 — the command is the learner's message; it appears before the result.
    // S-192 — answering, resuming or closing a stale session is activity again.
    if (idleSessionView !== null) rememberSession(idleSessionView);
    // S-211 — the echo belongs to the open material's conversation, not to the
    // global stream another material would show.
    if (studyMaterialId !== null) {
      const stream = materialStream(materialStreams, studyMaterialId) ?? initialState();
      materialStreams = storeMaterialStream(materialStreams, studyMaterialId, echoLearnerCommand(stream, text));
    } else {
      state = echoLearnerCommand(state, text);
    }
    render();
    cancelButton.hidden = false;
    try {
      const response = await fetch("/api/input", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "X-Learning-OS-Token": token,
        },
        body: JSON.stringify({ text }),
      });
      if (!response.ok) {
        const body = await response.json().catch(() => null);
        const detail =
          body !== null && typeof body === "object" && typeof body.error === "string"
            ? body.error
            : `input ${response.status}`;
        if (response.status === 503) setConnection("Pi encerrou");
        notifyLocally(detail, "error");
        cancelButton.hidden = true;
      }
    } catch (error) {
      notifyLocally(`falha ao enviar: ${String(error)}`, "error");
      cancelButton.hidden = true;
    }
  };

  /**
   * S-184 — the page reads `study.current` after every change. During a closed
   * attempt (or `Vary`) the item is pinned with its options; at `Gate` the
   * S-145 end screen replaces it. A reading error only hides the host: the
   * chat keeps working with whatever Pi already sent.
   */
  const refreshStudy = async () => {
    try {
      // S-186: a diagnostic training is pinned here too, like an S-184 item.
      const diagnosticResponse = await fetch("/api/view/exam.current", {
        headers: { "X-Learning-OS-Token": token },
      });
      if (diagnosticResponse.ok) {
        const diagnosticView = await diagnosticResponse.json();
        if (
          diagnosticView !== null &&
          typeof diagnosticView === "object" &&
          diagnosticView.mode === "diagnostic" &&
          typeof diagnosticView.examId === "string"
        ) {
          observeSession(diagnosticView);
          if (sessionIsIdle(diagnosticView)) {
            // S-192 — a day-old training is not "being studied" on every area:
            // the side panel offers retomar/encerrar instead of a pinned prompt.
            idleSessionView = diagnosticView;
            activeSessionView = null;
            studyActive = false;
            studyHost.hidden = true;
            studyHost.replaceChildren();
            render();
            return;
          }
          if (idleSessionView !== null) {
            idleSessionView = null;
            renderContextColumn(contextHost, currentArea, contextState(), document);
          }
          // S-194 — a training belongs to Concursos. Estudar and the overview
          // show the "continuar treino" card instead of the pinned question.
          activeSessionView = diagnosticView;
          if (sessionDetached) {
            studyActive = false;
            showContinueTraining(diagnosticView);
            renderWidget();
            return;
          }
          showSessionChrome(diagnosticView);
          estudar.renderDiagnosticPinned(diagnosticView, studyHost, document, (command) => void send(command), {
            figureUrl: (assetId) => sourceUrl(`/api/figure/${encodeURIComponent(assetId)}`),
            pageUrl: (sourceId, page) =>
              sourceUrl(`/api/source/${encodeURIComponent(sourceId)}/page/${encodeURIComponent(page)}.png`),
          });
          studyHost.hidden = false;
          studyActive = true;
          renderWidget();
          return;
        }
      }
      if (activeSessionView !== null && activeSessionView.mode === "diagnostic") {
        activeSessionView = null;
        sessionDetached = false;
      }
      const response = await fetch("/api/view/study.current", {
        headers: { "X-Learning-OS-Token": token },
      });
      if (!response.ok) {
        studyActive = false;
        studyHost.hidden = true;
        studyHost.replaceChildren();
        renderWidget();
        return;
      }
      const view = await response.json();
      if (idleSessionView !== null) {
        idleSessionView = null;
        renderContextColumn(contextHost, currentArea, contextState(), document);
      }
      if (view !== null && typeof view === "object" && view.phase === "Gate" && view.fim !== null) {
        if (view.fim.visible === true) {
          estudar.renderFim(view.fim, studyHost, document, (command) => void send(command));
          studyHost.hidden = false;
          studyActive = false;
          renderWidget();
          return;
        }
      }
      if (view !== null && typeof view === "object" && (view.phase === "ClosedAttempt" || view.phase === "Vary")) {
        estudar.renderPinnedItem(view, studyHost, document, (letter) => void send(letter));
        studyActive = true;
        renderWidget();
        for (const node of studyHost.querySelectorAll(".study-pinned-prompt, .study-option")) {
          const text = node.textContent;
          if (typeof text === "string" && text.includes("$")) {
            node.replaceChildren(math.renderMath(text, document));
          }
        }
        return;
      }
      studyActive = false;
      studyHost.hidden = true;
      studyHost.replaceChildren();
      renderWidget();
    } catch {
      studyActive = false;
      studyHost.hidden = true;
      studyHost.replaceChildren();
      renderWidget();
    }
  };

  // S-115 + S-187: scanning is optional and now lives in the composer's "+"
  // menu, not as a permanent "Digitalizar" button. The server answers 404 while
  // LEARNING_OS_NAPS2 is unset, so the menu entry stays hidden.
  let scanning = false;
  // S-203 — the next non-error notify after `/scan` is the transcription.
  let awaitingScan = false;
  let scanAreaHost = null;
  const showScanCard = (text) => {
    const mount = currentArea === "caderno" ? document.createElement("section") : scanHost;
    if (currentArea === "caderno") {
      if (scanAreaHost !== null && typeof scanAreaHost.remove === "function") scanAreaHost.remove();
      scanAreaHost = mount;
      mount.className = "scan-pending caderno-scan-pending";
      areaBody.prepend(mount);
    }
    caderno.renderScanCard(mount, { text }, document, (command) => {
      mount.replaceChildren();
      mount.hidden = true;
      void send(command);
    });
    mount.hidden = false;
  };
  const scan = async () => {
    if (scanning) return;
    scanning = true;
    awaitingScan = true;
    try {
      const response = await fetch("/api/scan", {
        method: "POST",
        headers: { "X-Learning-OS-Token": token },
      });
      if (!response.ok) {
        awaitingScan = false;
        const body = await response.json().catch(() => null);
        const detail =
          body !== null && typeof body === "object" && typeof body.error === "string"
            ? body.error
            : `digitalização ${response.status}`;
        if (response.status === 503) setConnection("Pi encerrou");
        notifyLocally(detail, "error");
        return;
      }
      notifyLocally("página digitalizada; confira a transcrição abaixo", "info");
    } catch (error) {
      awaitingScan = false;
      notifyLocally(`falha ao digitalizar: ${String(error)}`, "error");
    } finally {
      scanning = false;
    }
  };

  const composerExtras = estudar.renderComposerExtras(document, { onScan: () => void scan() });
  const submitNode = typeof form.querySelector === "function" ? form.querySelector("button") : null;
  if (submitNode !== null && typeof form.insertBefore === "function") {
    form.insertBefore(composerExtras.element, submitNode);
  } else {
    form.append(composerExtras.element);
  }

  const loadScanner = async () => {
    try {
      const response = await fetch("/api/scan", { headers: { "X-Learning-OS-Token": token } });
      composerExtras.setScanEnabled(response.ok);
    } catch {
      composerExtras.setScanEnabled(false);
    }
  };

  // S-142 — the menu and the area panel already exist in index.html; the
  // router only paints them. The three columns are CSS, not DOM creation.
  const menu = document.getElementById("menu");
  const areaPanel = document.getElementById("area-view");
  const areaHeading = document.getElementById("area-title");
  const areaBody = document.getElementById("area-body");
  const areaActions = document.getElementById("area-actions");
  if (areaPanel === null || areaHeading === null || areaBody === null || areaActions === null) return;
  if (menu !== null) shell.renderMenu(menu, null);

  const showConversation = () => {
    areaPanel.hidden = true;
    conversation.hidden = false;
    form.hidden = conversation.classList.contains("exam-active");
    if (footerElement !== null && footerElement !== undefined) footerElement.hidden = false;
    commandToggle.hidden = true;
    commandBar.close();
    commandToggle.setAttribute("aria-expanded", "false");
    if (menu !== null) shell.renderMenu(menu, "estudar");
    currentArea = "estudar";
    sessionCrumb.hidden = true;
    backToConcursos.hidden = false;
    // S-194 — a training keeps running under Concursos; Estudar offers the card.
    if (activeSessionView !== null) showContinueTraining(activeSessionView);
    renderWidget();
    renderContextColumn(contextHost, currentArea, contextState(), document);
    // S-211 — the picker when nothing is open, the side column when a material is.
    if (studyMaterialId === null) {
      materialSideHost.hidden = true;
      materialSideHost.replaceChildren();
      void refreshEstudarHome();
    } else {
      materialHomeHost.hidden = true;
      void refreshMaterialSide();
    }
    setConnection("conectado");
  };

  /**
   * S-194 — the session pane: the same conversation column, but Concursos owns
   * the menu highlight, the header and the hash. Turns still happen here.
   */
  const showSessionChrome = (view) => {
    const location = sessionLocation(view);
    areaPanel.hidden = true;
    conversation.hidden = false;
    form.hidden = view.mode === "simulation" || conversation.classList.contains("exam-active");
    if (footerElement !== null && footerElement !== undefined) footerElement.hidden = false;
    commandToggle.hidden = true;
    commandBar.close();
    commandToggle.setAttribute("aria-expanded", "false");
    if (menu !== null) shell.renderMenu(menu, location.area);
    currentArea = location.area;
    sessionCrumbLabel.textContent = location.header;
    backToConcursos.hidden = false;
    sessionCrumb.hidden = false;
    renderWidget();
    renderContextColumn(contextHost, currentArea, contextState(), document);
    setConnection("conectado");
    if (window.location.hash !== location.hash && !sessionDetached) window.location.hash = location.hash;
  };

  /** S-194 — back to the session pane, keeping the session running. */
  const resumeSession = (view) => {
    sessionDetached = false;
    window.location.hash = SESSION_HASH;
    showSessionChrome(view);
    void refreshStudy();
    void refreshExam();
  };

  /** S-194 — the card that keeps the session reachable after it was left. */
  const showContinueTraining = (view) => {
    if (view === null || typeof view !== "object") return;
    concursos.renderContinueTraining(view, studyHost, document, {
      resume: () => resumeSession(view),
    });
    studyHost.hidden = false;
  };

  /** S-211 — the conversation of the material on screen, or the global one. */
  const activeMaterialState = () => {
    if (studyMaterialId === null) return state;
    return materialStream(materialStreams, studyMaterialId) ?? state;
  };

  /** S-211 — the continue cards and the shelf come from `estudar.capitulos`. */
  const loadMaterialIndex = async () => {
    try {
      const response = await fetch("/api/view/estudar.capitulos", {
        headers: { "X-Learning-OS-Token": token },
      });
      if (!response.ok) throw new Error(`vista ${response.status}`);
      const view = await response.json();
      materialIndex = view !== null && typeof view === "object" ? view : null;
    } catch {
      materialIndex = { area: "estudar.capitulos", sources: [], continueCards: [], concursosInProgress: 0 };
    }
    return materialIndex;
  };

  /** S-211 — the side column reads the S-210 history of this material only. */
  const refreshMaterialSide = async () => {
    if (studyMaterialId === null || currentArea !== "estudar" || conversation.hidden) {
      materialSideHost.hidden = true;
      materialSideHost.replaceChildren();
      return;
    }
    const sourceId = studyMaterialId;
    materialSideHost.hidden = false;
    materialSideHost.replaceChildren();
    try {
      const query = JSON.stringify({ sourceId, limit: 5 });
      const response = await fetch(`/api/view/material.history?q=${encodeURIComponent(query)}`, {
        headers: { "X-Learning-OS-Token": token },
      });
      if (!response.ok) throw new Error(`histórico ${response.status}`);
      const history = await response.json();
      if (studyMaterialId !== sourceId) return;
      estudar.renderMaterialSide(history, materialSideHost, document);
    } catch {
      if (studyMaterialId === sourceId) materialSideHost.hidden = true;
    }
  };

  /** S-211 — "Continuar de onde parou": cards, shelf and the Concursos card. */
  const refreshEstudarHome = async () => {
    const visible = () =>
      currentArea === "estudar" &&
      !conversation.hidden &&
      !studyActive &&
      !examActive &&
      studyMaterialId === null &&
      (activeSessionView === null || !sessionDetached);
    if (!visible()) {
      materialHomeHost.hidden = true;
      return;
    }
    const view = await loadMaterialIndex();
    if (!visible()) {
      materialHomeHost.hidden = true;
      return;
    }
    estudar.renderContinue(view, materialHomeHost, document, {
      open: (source) => void openMaterial(source),
      concursos: () => {
        window.location.hash = CONCURSOS_HASH;
        void showArea("concursos");
      },
    });
    materialHomeHost.hidden = false;
  };

  /** S-211 — opening a material resumes its stored session or starts a fresh one. */
  const openMaterial = async (source) => {
    const plan = materialOpeningPlan(source);
    if (plan.sourceId.length === 0) return;
    studyMaterialId = plan.sourceId;
    materialIndex = null;
    if (plan.clearStream || materialStream(materialStreams, plan.sourceId) === null) {
      materialStreams = clearMaterialStream(materialStreams, plan.sourceId);
    }
    // The hash change this call causes is already routed; the picker must not
    // open the same material a second time.
    routed = `estudar/${plan.sourceId}`;
    if (window.location.hash !== plan.hash) window.location.hash = plan.hash;
    showConversation();
    // S-211 — the header names the material: "Estudar › <título>".
    sessionCrumbLabel.textContent = plan.header;
    backToConcursos.hidden = true;
    sessionCrumb.hidden = false;
    render();
    await send(plan.command);
  };

  /** S-211 — a URL that names a material opens it with the shelf's own data. */
  const openMaterialId = async (sourceId) => {
    const view = materialIndex ?? (await loadMaterialIndex());
    const sources = view !== null && typeof view === "object" && Array.isArray(view.sources) ? view.sources : [];
    const source = sources.find((candidate) => candidate?.sourceId === sourceId) ?? {
      sourceId,
      title: sourceId,
      resumeSessionId: null,
    };
    await openMaterial(source);
  };

  const loadMap = async (courseId, container, onCommand) => {
    try {
      const response = await fetch(`/api/view/map?course=${encodeURIComponent(courseId)}`, {
        headers: { "X-Learning-OS-Token": token },
      });
      if (!response.ok) throw new Error(`mapa ${response.status}`);
      const payload = await response.json();
      container.replaceChildren(renderMapSvg(payload.layout, document, onCommand));
    } catch (error) {
      container.replaceChildren(element("p", "area-note", `mapa indisponível: ${String(error)}`));
    }
  };

  let catalog = null;

  /** S-215 — the header repeats the card's sentence while models.json is broken. */
  const modelsJsonWarningTextOf = (view) => {
    if (view === null || typeof view !== "object") return null;
    const check = view.modelsJson;
    if (check === null || check === undefined || typeof check !== "object") return null;
    if (!Array.isArray(check.issues)) return null;
    const lines = check.issues
      .filter((issue) => issue !== null && typeof issue === "object" && typeof issue.text === "string")
      .map((issue) => issue.text);
    return lines.length === 0 ? null : lines.join(" ");
  };

  const updateModelsJsonWarning = () => {
    const text = modelsJsonWarningTextOf(catalog);
    modelsJsonWarning.textContent = text ?? "";
    modelsJsonWarning.hidden = text === null;
    modelsJsonWarning.title = text ?? "";
  };

  const updateModelChip = () => {
    modelChip.textContent = modelChipLabel(catalog);
    updateModelsJsonWarning();
  };

  const configRequest = async (path, method, payload) => {
    const response = await fetch(path, {
      method,
      headers: { "Content-Type": "application/json", "X-Learning-OS-Token": token },
      body: JSON.stringify(payload),
    });
    const result = await response.json().catch(() => null);
    if (!response.ok) {
      const detail =
        result !== null && typeof result === "object" && typeof result.error === "string"
          ? result.error
          : `configuração ${response.status}`;
      throw new Error(detail);
    }
    return result;
  };

  const loadCatalog = async () => {
    const response = await fetch("/api/config/models", { headers: { "X-Learning-OS-Token": token } });
    if (!response.ok) throw new Error(`catálogo ${response.status}`);
    return response.json();
  };

  const loadFeatures = async () => {
    const response = await fetch("/api/config/features", { headers: { "X-Learning-OS-Token": token } });
    if (!response.ok) throw new Error(`opcionais ${response.status}`);
    return response.json();
  };

  const refreshCatalog = async () => {
    try {
      catalog = await loadCatalog();
    } catch {
      catalog = null;
    }
    updateModelChip();
  };

  /** S-132: the Configuração area is client-side; `/api/view` has no `config`. */
  const showConfigArea = async () => {
    try {
      const [catalogView, featuresView] = await Promise.all([loadCatalog(), loadFeatures()]);
      catalog = catalogView;
      updateModelChip();
      renderConfigArea(
        {
          ...catalogView,
          features: Array.isArray(featuresView.features) ? featuresView.features : [],
        },
        areaBody,
        document,
        {
          model: {
            apply: async (choice) => {
              const result = await configRequest("/api/config/model", "POST", choice);
              await refreshCatalog();
              return result;
            },
          },
          key: {
            save: (provider, value) => configRequest("/api/config/key", "POST", { provider, key: value }),
            remove: (provider) => configRequest("/api/config/key", "DELETE", { provider }),
          },
          feature: {
            set: (feature, enabled) => configRequest("/api/config/features", "POST", { key: feature, enabled }),
          },
        },
      );
    } catch (error) {
      areaBody.replaceChildren(
        areaError(`falha ao carregar a configuração: ${String(error)}`, () => void showArea("config")),
      );
    }
  };

  /** S-133: the tab bar and every payload come from `/api/view/provas.<tab>`. */
  const showProvasArea = async (viewId, id) => {
    conversation.hidden = true;
    areaPanel.hidden = false;
    areaHeading.textContent = "Concursos";
    areaBody.replaceChildren(loadingFor(() => void showProvasArea(viewId, id)));
    areaActions.replaceChildren();
    if (menu !== null) shell.renderMenu(menu, "concursos");
    currentArea = "concursos";
    renderContextColumn(contextHost, currentArea, contextState(), document);
    const query = typeof id === "string" && id.length > 0 ? `?id=${encodeURIComponent(id)}` : "";
    try {
      const response = await fetch(`/api/view/${encodeURIComponent(viewId)}${query}`, {
        headers: { "X-Learning-OS-Token": token },
      });
      if (!response.ok) throw new Error(`vista ${response.status}`);
      const view = await response.json();
      renderProvasView(view, areaBody, areaActions, document, {
        open: (nextView, nextId) => void showProvasArea(nextView, nextId),
        onCommand: (command) => void send(command),
        figureUrl: (assetId) => sourceUrl(`/api/figure/${encodeURIComponent(assetId)}`),
      });
      // S-194 — a running session stays reachable from the overview.
      if (activeSessionView !== null) {
        const cardHost = document.createElement("div");
        cardHost.className = "continue-training-host";
        concursos.renderContinueTraining(activeSessionView, cardHost, document, {
          resume: () => resumeSession(activeSessionView),
        });
        areaBody.prepend(cardHost);
      }
    } catch (error) {
      areaBody.replaceChildren(
        areaError(`falha ao carregar a área: ${String(error)}`, () => void showProvasArea(viewId, id)),
      );
    }
  };

  /**
   * S-134 — the conversation area follows the live exam. Every SSE update and
   * the local clock refresh from `/api/view/exam.current`; after submission the
   * route answers 409 and the same host shows the stored report.
   */
  let lastExamId = null;
  let examQuestionIndex = 0;
  let examClockTimer = null;
  let examRecord = null;
  let examReportShown = false;

  const clearExamClock = () => {
    if (examClockTimer !== null) clearInterval(examClockTimer);
    examClockTimer = null;
  };

  const hideExamCard = () => {
    clearExamClock();
    examRecord = null;
    examActive = false;
    examHost.replaceChildren();
    examHost.hidden = true;
    conversation.classList.remove("exam-active");
    form.hidden = currentArea !== "estudar";
    renderWidget();
  };

  const showExamCard = (view) => {
    // S-186 — a diagnostic training is pinned by Estudar, not drawn as a
    // timed simulation card.
    if (view.mode === "diagnostic") {
      hideExamCard();
      return;
    }
    // S-192 — an exam with no activity for 12 h is a leftover, not a running
    // simulation; the side panel offers retomar/encerrar instead.
    observeSession(view);
    if (sessionIsIdle(view)) {
      idleSessionView = view;
      hideExamCard();
      render();
      return;
    }
    if (idleSessionView !== null) {
      idleSessionView = null;
      renderContextColumn(contextHost, currentArea, contextState(), document);
    }
    // A refresh for the same question must not replace the card: the learner
    // may be halfway through a discursive answer.
    if (examRecord !== null && lastExamId === view.examId && examQuestionIndex === view.index) {
      updateExamHeader(examRecord, view);
      return;
    }
    lastExamId = view.examId;
    examQuestionIndex = view.index;
    examReportShown = false;
    examActive = true;
    examHost.hidden = false;
    conversation.classList.add("exam-active");
    form.hidden = true;
    renderWidget();
    examRecord = renderExamCard(examHost, view, document, {
      onInput: (text) => {
        void send(text);
        // The harness records the answer asynchronously; one delayed refresh
        // moves the card to the next question even if no SSE frame arrives.
        setTimeout(() => void refreshExam(), 400);
      },
      confirm: (text) => window.confirm(text),
      figureUrl: (assetId) => sourceUrl(`/api/figure/${encodeURIComponent(assetId)}`),
    });
    clearExamClock();
    const tick = () => updateExamHeader(examRecord, view);
    examClockTimer = setInterval(tick, 1000);
    tick();
  };

  const showExamReport = (report) => {
    clearExamClock();
    examRecord = null;
    examReportShown = true;
    examActive = false;
    examHost.hidden = false;
    conversation.classList.remove("exam-active");
    form.hidden = currentArea !== "estudar";
    renderExamReport(examHost, report, document, {
      onInput: (text) => void send(text),
      open: (viewId) => void showProvasArea(viewId),
    });
  };

  const refreshExam = async () => {
    try {
      const response = await fetch("/api/view/exam.current", {
        headers: { "X-Learning-OS-Token": token },
      });
      if (response.ok) {
        const view = await response.json();
        if (view !== null && typeof view === "object" && typeof view.examId === "string") {
          // S-194 — a simulation lives under Concursos; the overview and Estudar
          // offer "continuar treino" instead of the timed card.
          if (view.mode === "simulation") {
            activeSessionView = view;
            if (sessionDetached) {
              hideExamCard();
              showContinueTraining(view);
              return;
            }
            showSessionChrome(view);
          }
          showExamCard(view);
          return;
        }
        if (activeSessionView !== null && activeSessionView.mode === "simulation") {
          activeSessionView = null;
          sessionDetached = false;
        }
        hideExamCard();
        return;
      }
      if (response.status === 409 && lastExamId !== null) {
        if (examReportShown) return;
        const stored = await fetch(`/api/view/provas.simulado?id=${encodeURIComponent(lastExamId)}`, {
          headers: { "X-Learning-OS-Token": token },
        });
        if (stored.ok) {
          const payload = await stored.json();
          if (
            payload !== null &&
            typeof payload === "object" &&
            payload.result !== null &&
            payload.result !== undefined
          ) {
            showExamReport(payload.result);
            return;
          }
        }
      }
      hideExamCard();
    } catch {
      hideExamCard();
    }
  };

  /** The loading row every area starts with; it becomes an error with retry. */
  const loadingFor = (retry) => ui.loading(document, { onRetry: retry });

  /** A failed area keeps a retry button instead of only an error string. */
  const areaError = (message, retry) => {
    const again = ui.button(document, { label: "tentar de novo", kind: "primary", onClick: retry });
    return ui.notice(document, {
      kind: "warning",
      title: "falha ao carregar a área",
      text: message,
      action: again,
    });
  };

  /**
   * S-209 — `#/biblioteca` asks for the `materials` shelf. A server built before
   * that view only knows `library`, so the fallback keeps the area usable.
   */
  const fetchView = async (viewArea) => {
    const response = await fetch(`/api/view/${encodeURIComponent(viewArea)}`, {
      headers: { "X-Learning-OS-Token": token },
    });
    if (response.status !== 404 || viewArea !== "materials") return response;
    return fetch("/api/view/library", { headers: { "X-Learning-OS-Token": token } });
  };

  const showArea = async (area) => {
    // S-203 — the scanned transcription card belongs to the area that asked for
    // it; leaving that area drops it.
    if (area !== "caderno" && scanAreaHost !== null) {
      if (typeof scanAreaHost.remove === "function") scanAreaHost.remove();
      scanAreaHost = null;
    }
    // S-211 — the home cards, the material side column and its header crumb are
    // Estudar's.
    if (area !== "estudar") {
      materialHomeHost.hidden = true;
      materialSideHost.hidden = true;
      sessionCrumb.hidden = true;
      backToConcursos.hidden = false;
    }
    // S-194 — leaving the session pane for an area keeps the session running
    // behind the "continuar treino" card.
    if (activeSessionView !== null && !isSessionHash(window.location.hash)) sessionDetached = true;
    if (area === "estudar") {
      showConversation();
      return;
    }
    const label = MENU.find((entry) => entry.id === area)?.label ?? area;
    areaView = null;
    conversation.hidden = true;
    areaPanel.hidden = false;
    // S-187 — the composer is Estudar's; other areas ask for a command only
    // through the header's "/" button.
    form.hidden = true;
    if (footerElement !== null && footerElement !== undefined) footerElement.hidden = true;
    commandToggle.hidden = false;
    commandBar.close();
    commandToggle.setAttribute("aria-expanded", "false");
    areaHeading.textContent = label;
    areaBody.replaceChildren(loadingFor(() => void showArea(area)));
    areaActions.replaceChildren();
    if (menu !== null) shell.renderMenu(menu, area);
    currentArea = area;
    renderWidget();
    renderContextColumn(contextHost, currentArea, contextState(), document);
    if (area === "config") {
      await showConfigArea();
      return;
    }
    if (area === "concursos") {
      await showProvasArea("provas.perfis");
      return;
    }
    if (area === "caderno") {
      // S-203 — the page's scan button uses the same card and transcript flow as
      // the Estudar composer, so the area cannot end in a command hint.
      caderno.render(areaBody, document, { onScan: () => void scan() });
      return;
    }
    const placeholder = PLACEHOLDERS[area];
    if (placeholder !== undefined) {
      placeholder.render(areaBody, document);
      return;
    }
    const viewArea = AREA_VIEWS[area] ?? area;
    try {
      const response = await fetchView(viewArea);
      if (!response.ok) throw new Error(`vista ${response.status}`);
      const view = await response.json();
      areaView = view;
      renderAreaView(view, areaBody, areaActions, (command) => void send(command), loadMap, {
        status: state.status,
        onCancel: () => void abortRun(),
        // S-209 — `#/biblioteca/<sourceId>` opens that material's page.
        materialId: biblioteca.materialIdFromHash(window.location.hash),
        figureUrl: (assetId) => sourceUrl(`/api/figure/${encodeURIComponent(assetId)}`),
      });
    } catch (error) {
      areaBody.replaceChildren(areaError(String(error), () => void showArea(area)));
    }
  };

  /** `#/provas/...` is the old hash; it now lives under Concursos. */
  const canonicalHash = (hash) =>
    hash.startsWith("#/provas") ? `#/concursos/provas${hash.slice("#/provas".length)}` : hash;

  let routed = null;
  const route = () => {
    // S-187 — the stored theme is display state, not a one-time first paint:
    // navigating back to a screen keeps "claro" even when the system is dark.
    applyInitialTheme(document);
    const hash = window.location.hash;
    const canonical = canonicalHash(hash);
    if (canonical !== hash) {
      window.location.replace(canonical);
      void showArea("concursos");
      return;
    }
    // The discipline filter appends `?d=…` to the hash; the query is display
    // state, not a route segment.
    const queryIndex = hash.indexOf("?");
    const routeHash = queryIndex === -1 ? hash : hash.slice(0, queryIndex);
    const next = shell.routeFor(routeHash);
    // S-194 — `#/concursos/sessao` is the live training/simulation pane.
    if (isSessionHash(hash) && activeSessionView !== null) {
      const sessionKey = `sessao/${sessionKeyOf(activeSessionView)}`;
      if (sessionKey === routed) return;
      routed = sessionKey;
      resumeSession(activeSessionView);
      return;
    }
    // S-209 — `#/biblioteca/<sourceId>` is a page of the Biblioteca area; the
    // source id is part of the route, so going from one material to another
    // repaints the page instead of keeping the first one on screen.
    // S-211 — `#/estudar/<sourceId>` is the same idea for the study screen.
    const materialId = next.area === "biblioteca" ? biblioteca.materialIdFromHash(routeHash) : null;
    const studiedId = next.area === "estudar" ? estudarMaterialId(routeHash) : null;
    const key =
      next.area === "biblioteca"
        ? `biblioteca/${materialId ?? ""}`
        : next.area === "estudar"
          ? `estudar/${studiedId ?? ""}`
          : `${next.area}/${next.tab ?? ""}`;
    if (key === routed) return;
    routed = key;
    if (next.area === "estudar") {
      if (studiedId === null) {
        // The picker: no material is open, but no stored exercise ends either.
        studyMaterialId = null;
        void showArea("estudar");
      } else {
        void openMaterialId(studiedId);
      }
      return;
    }
    void showArea(next.area);
  };
  window.addEventListener("hashchange", route);
  window.addEventListener("pageshow", () => applyInitialTheme(document));

  form.addEventListener("submit", (event) => {
    event.preventDefault();
    const text = field.value;
    if (text.trim().length === 0) return;
    field.value = "";
    void send(text);
  });

  field.addEventListener("keydown", (event) => {
    if (event.key === "Enter" && !event.shiftKey && !event.isComposing) {
      event.preventDefault();
      form.requestSubmit();
    }
  });

  const stream = new EventSource(`/api/events?t=${encodeURIComponent(token)}`);
  stream.addEventListener("open", () => {
    setConnection("conectado");
    // A page opened after a command asked something still sees the dialog.
    void loadPendingDialogs();
  });
  stream.addEventListener("pi", (message) => {
    let record;
    try {
      record = JSON.parse(message.data);
    } catch {
      return;
    }
    if (uiDialog.isDialogRequest(record)) dialogs.enqueue(record);
    // S-203 — `/scan` answers with a notify carrying the transcription; that is
    // what the confirm/edit/discard card shows, not a command hint.
    if (
      awaitingScan &&
      record !== null &&
      typeof record === "object" &&
      record.method === "notify" &&
      typeof record.message === "string"
    ) {
      awaitingScan = false;
      if (record.notifyType !== "error") showScanCard(record.message);
    }
    if (record.type === "agent_settled") cancelButton.hidden = true;
    if (studyMaterialId !== null) {
      // S-211 — the record lands in the open material's stream; the widget,
      // status and visibility it carries still belong to the one Pi session, so
      // they are copied to the shared state and never bring the messages with them.
      const next = applyPiRecord(
        materialStream(materialStreams, studyMaterialId) ?? initialState(),
        record,
        activeSessionView,
      );
      materialStreams = storeMaterialStream(materialStreams, studyMaterialId, next);
      state = {
        ...state,
        widget: next.widget,
        status: next.status,
        toasts: next.toasts,
        nextToastId: next.nextToastId,
        piExited: next.piExited,
        sourceVisibility: next.sourceVisibility,
        sourceElements: next.sourceElements,
      };
    } else {
      state = applyPiRecord(state, record, activeSessionView);
    }
    render();
    void refreshExam();
    void refreshStudy();
  });
  /**
   * S-206 — after any restart the header shows the model the child reports in
   * `get_state` (the catalog's `current`), never the model that was requested.
   */
  stream.addEventListener("models_changed", (message) => {
    let payload;
    try {
      payload = JSON.parse(message.data);
    } catch {
      return;
    }
    if (payload === null || typeof payload !== "object") return;
    catalog = payload;
    updateModelChip();
  });
  /**
   * S-206 — the chosen model is still unknown to Pi; the notice is pt-BR and
   * explains which key to check, instead of leaving another model unexplained.
   */
  stream.addEventListener("model_notice", (message) => {
    let payload;
    try {
      payload = JSON.parse(message.data);
    } catch {
      return;
    }
    if (payload !== null && typeof payload === "object" && typeof payload.message === "string") {
      notifyLocally(payload.message, "warning");
    }
  });
  stream.addEventListener("visibility", (message) => {
    let payload;
    try {
      payload = JSON.parse(message.data);
    } catch {
      return;
    }
    state = reduce(state, { type: "visibility", sourceVisibility: payload.sourceVisibility });
    if (state.sourceVisibility === "visible" && requestedSources.length > 0 && state.sourceElements.length === 0) {
      state = reduce(state, { type: "source", elements: requestedSources });
    }
    renderSources();
    void refreshExam();
    void refreshStudy();
  });
  stream.addEventListener("pi_exit", () => {
    stream.close();
    dialogs.close();
    cancelButton.hidden = true;
    state = reduce(state, { type: "pi_exit" });
    setConnection("Pi encerrou");
    render();
  });
  stream.addEventListener("error", () => {
    setConnection("reconectando…");
  });

  const loadWidget = async () => {
    try {
      const response = await fetch("/api/widget", { headers: { "X-Learning-OS-Token": token } });
      if (!response.ok) return;
      const snapshot = await response.json();
      if (Array.isArray(snapshot.widget)) {
        state = reduce(state, { type: "extension_ui_request", method: "setWidget", widgetLines: snapshot.widget });
      }
      state = reduce(state, {
        type: "extension_ui_request",
        method: "setStatus",
        statusText: snapshot.status,
      });
      renderWidget();
      render();
    } catch (error) {
      // SSE is the primary source; a failed snapshot is only a missed refresh.
      setConnection(`widget indisponível (${String(error)})`);
    }
  };

  setConnection("conectando…");
  render();
  route();
  void checkVersion();
  // The check is not a reason for a test process to stay alive (S-217).
  const versionTimer = setInterval(() => void checkVersion(), 60_000);
  if (versionTimer !== null && typeof versionTimer === "object" && typeof versionTimer.unref === "function") {
    versionTimer.unref();
  }
  void loadWidget();
  void loadScanner();
  void refreshCatalog();
  void refreshExam();
  void refreshStudy();
}

if (typeof window !== "undefined" && typeof document !== "undefined") {
  if (document.readyState === "loading") {
    document.addEventListener("DOMContentLoaded", boot, { once: true });
  } else {
    boot();
  }
}
