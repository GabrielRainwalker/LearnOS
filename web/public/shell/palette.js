/**
 * S-220 — the command palette: the browser-side command table, the `/` palette
 * and "abrir na área". Moved from `app.js` (S-197) with no behaviour change.
 */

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
  { command: "retention", sub: "", label: "Guardar para lembrar", area: "estudar", status: "terminalOnly" },
  {
    command: "retention",
    sub: "decide",
    label: "Guardar para lembrar",
    area: "estudar",
    status: "terminalOnly",
  },
  { command: "retention", sub: "tidy", label: "Não revisar mais", area: "revisoes", status: "terminalOnly" },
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
  { command: "library", sub: "prepare", label: "Preparar o livro", area: "biblioteca", status: "web" },
  { command: "library", sub: "reextract", label: "Reprocessar o texto", area: "biblioteca", status: "web" },
  { command: "library", sub: "cover", label: "Escolher a capa", area: "biblioteca", status: "web" },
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
    await load();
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
