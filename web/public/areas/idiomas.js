/**
 * S-158 — the Idiomas area: languages, today's session, vocabulary and Escuta.
 *
 * Escuta follows ADR-017 §4. The segment is the stimulus and plays in the
 * official embed while the learner answers; "Mais devagar" changes only the
 * playback rate, never the link or the playhead. The transcript appears only
 * after the answer, with the block that supports it marked. The page never
 * writes pedagogical state: every action goes through `/api/input`.
 */
export const AREA_ID = "idiomas";
export const PLACEHOLDER_SPEC = "S-158";

/** The rate "Mais devagar" applies. Lower is slower; the link never changes. */
export const SLOW_RATE = 0.8;

export const ADD_LANGUAGE_LABEL = "+ adicionar idioma";

const TABS = [
  { id: "sessao", label: "Hoje" },
  { id: "vocabulario", label: "Vocabulário" },
  { id: "escuta", label: "Escuta" },
  { id: "textos", label: "Textos" },
  { id: "progresso", label: "Progresso" },
];

const ACCEPTED_VIDEO_HOSTS = new Set([
  "youtube.com",
  "www.youtube.com",
  "m.youtube.com",
  "music.youtube.com",
  "youtu.be",
  "www.youtu.be",
  "vimeo.com",
  "www.vimeo.com",
  "player.vimeo.com",
]);

export function acceptedVideoHost(url) {
  try {
    return ACCEPTED_VIDEO_HOSTS.has(new URL(url).hostname.toLowerCase());
  } catch {
    return false;
  }
}

/** The official embed URL of a segment, limited to its interval. */
export function embedUrl(url, startSec, endSec) {
  let parsed;
  try {
    parsed = new URL(url);
  } catch {
    return url;
  }
  const host = parsed.hostname.toLowerCase();
  if (host === "youtu.be" || host === "www.youtu.be") {
    const id = parsed.pathname.replace(/^\//u, "");
    return id === "" ? url : `https://www.youtube.com/embed/${id}?start=${startSec}&end=${endSec}&rel=0`;
  }
  if (
    ACCEPTED_VIDEO_HOSTS.has(host) &&
    (host.includes("youtube") || host === "vimeo.com" || host === "www.vimeo.com")
  ) {
    if (host.includes("youtube")) {
      const id = parsed.searchParams.get("v");
      if (id !== null && id !== "") {
        return `https://www.youtube.com/embed/${id}?start=${startSec}&end=${endSec}&rel=0`;
      }
    }
    const match = /\/(\d+)/u.exec(parsed.pathname);
    if (match?.[1] !== undefined) {
      return `https://player.vimeo.com/video/${match[1]}#t=${startSec}s`;
    }
  }
  return url;
}

/** Slower playback only: the segment link and the playhead stay untouched. */
export function setPlaybackRate(player, rate) {
  const next = typeof rate === "number" && Number.isFinite(rate) && rate > 0 ? rate : SLOW_RATE;
  if (player !== null && typeof player === "object") player.playbackRate = next;
  return next;
}

/** "Ouvir de novo": the same segment, from the same start, never a new link. */
export function replay(player, startSec) {
  if (player === null || typeof player !== "object") return;
  if (typeof startSec === "number" && Number.isFinite(startSec)) player.currentTime = startSec;
  if (typeof player.play === "function") player.play();
}

function element(documentRef, tag, className, text) {
  const node = documentRef.createElement(tag);
  if (className) node.className = className;
  if (text !== undefined) node.textContent = text;
  return node;
}

function button(documentRef, label, onClick) {
  const node = element(documentRef, "button", "area-action", label);
  node.type = "button";
  node.addEventListener("click", onClick);
  return node;
}

function link(documentRef, label, href, className = "area-action") {
  const node = element(documentRef, "a", className, label);
  node.href = href;
  return node;
}

function intervalText(startSec, endSec) {
  const clock = (seconds) => {
    const value = Number(seconds);
    if (!Number.isFinite(value) || value < 0) return "0:00";
    return `${Math.floor(value / 60)}:${String(Math.floor(value % 60)).padStart(2, "0")}`;
  };
  return `${clock(startSec)}–${clock(endSec)}`;
}

function renderPlaceholder(body, documentRef) {
  body.replaceChildren();
  const section = element(documentRef, "section", "area-placeholder");
  section.append(
    element(documentRef, "h3", undefined, "em breve"),
    element(documentRef, "p", "area-note", `Esta área ainda não tem tela; a spec ${PLACEHOLDER_SPEC} a preenche.`),
  );
  body.append(section);
  return body;
}

function sectionTitle(documentRef, text) {
  return element(documentRef, "h2", "area-section-title", text);
}

/** Draws the language select, the section tabs and the Hoje/Vocabulário tabs. */
export function renderIdiomas(view, body, onCommand, documentRef = globalThis.document) {
  body.replaceChildren();

  const header = element(documentRef, "div", "idiomas-header");
  const label = element(documentRef, "label", undefined, "Idioma");
  const select = element(documentRef, "select", "idiomas-language");
  for (const language of view.languages ?? []) {
    const option = element(documentRef, "option", undefined, language.label);
    option.value = language.id;
    if (language.id === view.selected) option.selected = true;
    select.append(option);
  }
  const add = element(documentRef, "option", undefined, view.addLanguageLabel ?? ADD_LANGUAGE_LABEL);
  add.value = "__add";
  select.append(add);
  header.append(label, select);

  if (typeof view.streakDays === "number" && view.streakDays > 0) {
    header.append(element(documentRef, "span", "idiomas-streak", `${view.streakDays} dias seguidos`));
  }

  const nav = element(documentRef, "nav", "idiomas-tabs");
  for (const tab of TABS) {
    const active = tab.id === "sessao";
    nav.append(link(documentRef, tab.label, `#/idiomas/${tab.id}`, active ? "idiomas-tab active" : "idiomas-tab"));
  }

  const session = element(documentRef, "section", "idiomas-session");
  session.append(
    sectionTitle(documentRef, "Sessão de hoje"),
    element(
      documentRef,
      "p",
      "area-note",
      view.noLookup === false
        ? `cerca de ${view.minutes ?? 20} minutos`
        : `cerca de ${view.minutes ?? 20} minutos · sem consulta durante as respostas`,
    ),
  );
  const list = element(documentRef, "ul", "idiomas-session-list");
  for (const block of view.session ?? []) {
    const row = element(documentRef, "li", "idiomas-block");
    const text = element(documentRef, "div", "idiomas-block-text");
    text.append(
      element(documentRef, "strong", undefined, block.label),
      element(documentRef, "span", "area-note", block.detail),
    );
    row.append(text);
    if (typeof block.command === "string" && block.command !== "") {
      const action = block.kind === "vocabulary" ? "Revisar" : block.kind === "reading" ? "Ler" : "Ouvir";
      row.append(button(documentRef, action, () => onCommand(block.command)));
    }
    list.append(row);
  }
  session.append(list);

  const vocabulary = element(documentRef, "section", "idiomas-vocabulary");
  vocabulary.append(
    sectionTitle(documentRef, "Vocabulário"),
    element(documentRef, "p", "area-note", `${view.vocabulary?.due ?? 0} palavra(s) vencida(s)`),
  );
  const words = element(documentRef, "ul", "idiomas-word-list");
  for (const word of view.vocabulary?.words ?? []) {
    const row = element(documentRef, "li", "idiomas-word");
    row.append(element(documentRef, "span", "idiomas-word-text", word.text));
    if (word.origin === "mistake") row.append(element(documentRef, "span", "area-note", "veio de um erro"));
    if (typeof word.segmentTitle === "string") {
      row.append(element(documentRef, "span", "area-note", word.segmentTitle));
    }
    words.append(row);
  }
  vocabulary.append(words);

  body.append(header, nav, session, vocabulary);
  return body;
}

function renderEmbed(container, segment, documentRef, player) {
  if (player !== undefined && player !== null) {
    container.append(element(documentRef, "div", "escuta-player", "[player oficial embutido · só o trecho]"));
    return;
  }
  if (acceptedVideoHost(segment.url)) {
    const frame = element(documentRef, "iframe", "escuta-embed");
    frame.setAttribute("title", `Trecho de ${segment.title}`);
    frame.setAttribute("src", embedUrl(segment.url, segment.start_s, segment.end_s));
    frame.setAttribute("allow", "autoplay; encrypted-media; picture-in-picture");
    container.append(frame);
    return;
  }
  const fallback = link(documentRef, "Abrir o trecho", segment.url, "escuta-embed-link");
  fallback.setAttribute("rel", "noopener noreferrer");
  fallback.setAttribute("target", "_blank");
  container.append(fallback);
}

/**
 * Draws Escuta. Before the answer `view.transcript` is null and the page shows
 * only the segment, the item and the hidden-caption notice. After the answer it
 * lists the transcript blocks and marks the supporting one.
 */
export function renderEscuta(view, body, handlers = {}, documentRef = globalThis.document) {
  body.replaceChildren();
  const onCommand = typeof handlers.onCommand === "function" ? handlers.onCommand : () => {};

  const segmentSection = element(documentRef, "section", "escuta-segment");
  const heading = element(documentRef, "div", "escuta-segment-heading");
  heading.append(
    sectionTitle(documentRef, view.segment.title),
    element(
      documentRef,
      "span",
      "area-note",
      `trecho ${intervalText(view.segment.start_s, view.segment.end_s)}${view.segment.level ? ` · nível ${view.segment.level}` : ""}`,
    ),
  );
  segmentSection.append(heading);
  renderEmbed(segmentSection, view.segment, documentRef, handlers.player);

  const controls = element(documentRef, "div", "escuta-controls");
  controls.append(
    button(documentRef, "Ouvir de novo", () => replay(handlers.player, view.segment.start_s)),
    button(documentRef, "Mais devagar", () => setPlaybackRate(handlers.player, SLOW_RATE)),
    element(
      documentRef,
      "span",
      view.answered ? "escuta-caption open" : "escuta-caption",
      view.answered ? "legenda liberada" : "legenda escondida até você responder",
    ),
  );
  segmentSection.append(controls);
  segmentSection.append(
    element(
      documentRef,
      "p",
      "area-note",
      "fonte: canal ou site · encontrado pela IA, aprovado por você · nada é baixado",
    ),
  );

  const questionSection = element(documentRef, "section", "escuta-questions");
  questionSection.append(sectionTitle(documentRef, view.answered ? "Legenda" : "Responda sem a legenda"));
  questionSection.append(element(documentRef, "p", "escuta-prompt", view.item.prompt));
  if (Array.isArray(view.item.options) && view.item.options.length > 0) {
    const options = element(documentRef, "ol", "escuta-options");
    for (const option of view.item.options) {
      options.append(element(documentRef, "li", undefined, option));
    }
    questionSection.append(options);
  }

  const answer = element(documentRef, "input", "escuta-answer");
  answer.type = "text";
  answer.setAttribute("aria-label", "Resposta");
  questionSection.append(answer);
  questionSection.append(
    button(documentRef, "Responder e ver a legenda", () => {
      const written = typeof answer.value === "string" ? answer.value.trim() : "";
      if (written !== "") onCommand(written);
    }),
  );
  questionSection.append(
    element(
      documentRef,
      "p",
      "area-note",
      "Depois de responder, a legenda aparece com o trecho de cada resposta marcado. Palavras erradas vão para o vocabulário.",
    ),
  );

  body.append(segmentSection, questionSection);

  if (view.transcript !== null && view.transcript !== undefined) {
    const transcript = element(documentRef, "section", "escuta-transcript");
    transcript.append(sectionTitle(documentRef, "Transcrição"));
    const list = element(documentRef, "ol", "escuta-blocks");
    for (const block of view.transcript.blocks ?? []) {
      const row = element(documentRef, "li", block.marked ? "escuta-block marked" : "escuta-block");
      row.append(
        element(documentRef, "span", "area-note", block.locator),
        element(documentRef, "span", "escuta-block-text", block.verbatim),
      );
      if (block.marked) row.append(element(documentRef, "strong", "escuta-mark", "trecho da resposta"));
      list.append(row);
    }
    transcript.append(list);
    body.append(transcript);
  }

  return body;
}

function tokenOf(view) {
  try {
    const href = view?.location?.href ?? view?.location?.toString?.() ?? "";
    return new URL(href).searchParams.get("t") ?? "";
  } catch {
    return "";
  }
}

function currentTab(documentRef) {
  try {
    const hash = documentRef?.defaultView?.location?.hash ?? globalThis.location?.hash ?? "";
    const match = /^#\/idiomas(?:\/([a-z]+))?/u.exec(hash);
    return match?.[1] ?? "sessao";
  } catch {
    return "sessao";
  }
}

function withToken(path, token) {
  return `${path}${path.includes("?") ? "&" : "?"}t=${encodeURIComponent(token)}`;
}

async function requestJson(documentRef, token, path) {
  const response = await documentRef.defaultView.fetch(path, {
    headers: { "X-Learning-OS-Token": token },
  });
  if (!response.ok) throw new Error(`resposta ${response.status}`);
  return response.json();
}

function sendCommand(documentRef, token, command) {
  return documentRef.defaultView.fetch("/api/input", {
    method: "POST",
    headers: { "Content-Type": "application/json", "X-Learning-OS-Token": token },
    body: JSON.stringify({ text: command }),
  });
}

/**
 * The router hook. With a live browser session it reads `/api/view/idiomas`
 * (and `idiomas.escuta` on the Escuta tab); without one it keeps the placeholder.
 */
export function render(body, documentRef = globalThis.document) {
  const doc = documentRef ?? globalThis.document;
  const view = doc?.defaultView ?? null;
  const token = view === null ? "" : tokenOf(view);
  if (view === null || typeof view.fetch !== "function" || token === "") {
    return renderPlaceholder(body, doc);
  }

  body.replaceChildren(element(doc, "p", "area-note", "carregando…"));
  const tab = currentTab(doc);
  const player = { playbackRate: 1, currentTime: 0 };
  const onCommand = (command) => {
    void sendCommand(doc, token, command).then(() => reload());
  };

  const reload = async () => {
    try {
      if (tab === "escuta") {
        const escuta = await requestJson(doc, token, withToken("/api/view/idiomas.escuta", token));
        renderEscuta(escuta, body, { onCommand, player }, doc);
        return;
      }
      const idiomas = await requestJson(doc, token, withToken("/api/view/idiomas", token));
      renderIdiomas(idiomas, body, onCommand, doc);
    } catch (error) {
      body.replaceChildren(element(doc, "p", "toast error", `falha ao carregar a área: ${String(error)}`));
    }
  };

  void reload();
  return body;
}
