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

const SESSION_TOKEN =
  typeof window === "undefined" || typeof window.location?.href !== "string"
    ? ""
    : (new URL(window.location.href).searchParams.get("t") ?? "");
const MODULE_SUFFIX = SESSION_TOKEN.length > 0 ? `?t=${encodeURIComponent(SESSION_TOKEN)}` : "";
const ui = await import(`../ui.js${MODULE_SUFFIX}`);
const noticeFormat = await import(`../shell/notice-format.js${MODULE_SUFFIX}`);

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
  return ui.button(documentRef, { label, className: "area-action", onClick });
}

/** S-197/S-200 — the exact command the control sends, as the map spells it. */
function markCommand(node, command) {
  if (typeof command === "string" && command.trim().length > 0) {
    node.setAttribute("data-command", command.trim().replace(/^\/+/u, ""));
  }
  return node;
}

function commandButton(documentRef, label, command, onClick) {
  return markCommand(
    ui.button(documentRef, {
      label,
      className: "area-action",
      onClick,
    }),
    command,
  );
}

/** One command argument: quoted only when it would otherwise split into tokens. */
function commandArgument(value) {
  const text = String(value ?? "")
    .trim()
    .replace(/"/gu, "'");
  if (text === "") return "";
  return /[\s"]/u.test(text) ? `"${text}"` : text;
}

function controlValue(control) {
  return control !== null && typeof control === "object" && typeof control.value === "string"
    ? control.value.trim()
    : "";
}

const DEFAULT_LANGUAGE_LABELS = {
  en: "Inglês",
  pt: "Português",
  es: "Espanhol",
};

function languageLabelOf(languages, code) {
  const wanted = String(code ?? "").trim();
  const list = Array.isArray(languages) ? languages : [];
  const found = list.find(
    (language) => language !== null && typeof language === "object" && String(language.id ?? "") === wanted,
  );
  if (found !== undefined) return String(found.label ?? found.id ?? wanted);
  return DEFAULT_LANGUAGE_LABELS[wanted] ?? wanted;
}

function languageCodeOf(languages, value) {
  const text = String(value ?? "").trim();
  const list = Array.isArray(languages) ? languages : [];
  const byCode = list.find(
    (language) =>
      language !== null &&
      typeof language === "object" &&
      String(language.id ?? "").toLocaleLowerCase("pt-BR") === text.toLocaleLowerCase("pt-BR"),
  );
  if (byCode !== undefined) return String(byCode.id ?? text);
  const byLabel = list.find(
    (language) =>
      language !== null &&
      typeof language === "object" &&
      String(language.label ?? "").toLocaleLowerCase("pt-BR") === text.toLocaleLowerCase("pt-BR"),
  );
  if (byLabel !== undefined) return String(byLabel.id ?? text);
  const fallback = Object.entries(DEFAULT_LANGUAGE_LABELS).find(
    ([, label]) => label.toLocaleLowerCase("pt-BR") === text.toLocaleLowerCase("pt-BR"),
  );
  return fallback?.[0] ?? text;
}

/** "0 cartão(ões) vencido(s)" → "0 cartões vencidos"; counts use ui.plural. */
function normalizeCounts(text) {
  let value = String(text ?? "");
  value = value.replace(/(\d+)\s+cartão\(ões\)\s+vencido\(s\)/gu, (_, count) =>
    ui.plural(Number(count), "cartão vencido", "cartões vencidos"),
  );
  value = value.replace(/(\d+)\s+cartão\(ões\)/gu, (_, count) => ui.plural(Number(count), "cartão", "cartões"));
  value = value.replace(/(\d+)\s+vencido\(s\)/gu, (_, count) => ui.plural(Number(count), "vencido", "vencidos"));
  value = value.replace(/(\d+)\s+item\(ns\)/gu, (_, count) => ui.plural(Number(count), "item", "itens"));
  value = value.replace(/(\d+)\s+pergunta\(ões\)/gu, (_, count) => ui.plural(Number(count), "pergunta", "perguntas"));
  return value;
}

function sessionBlockParts(detail, kind) {
  let text = normalizeCounts(detail);
  if (kind === "vocabulary") {
    text = text.replace(/(\d+)\s+cartões vencidos/gu, "$1 cartões").replace(/(\d+)\s+cartão vencido/gu, "$1 cartão");
  }
  const match = /^(.*?)\s*·\s*(\d+\s*min)\s*$/u.exec(text);
  if (match === null) return { text, time: "" };
  return { text: match[1], time: match[2] };
}

/** S-230 — the transcript upload kind and the three extensions it accepts. */
export const TRANSCRIPT_KIND = "transcript";
export const TRANSCRIPT_ACCEPT = ".txt,.srt,.vtt";

export function transcriptUploadKind(name) {
  const lower = String(name ?? "").toLowerCase();
  if (lower.endsWith(".txt") || lower.endsWith(".srt") || lower.endsWith(".vtt")) return TRANSCRIPT_KIND;
  return null;
}

function base64OfBytes(bytes) {
  let binary = "";
  for (let offset = 0; offset < bytes.length; offset += 0x8000) {
    binary += String.fromCharCode(...bytes.subarray(offset, offset + 0x8000));
  }
  return btoa(binary);
}

/** S-230 — sends a transcript through S-198's `/api/upload` and returns the inbox path. */
export async function uploadTranscriptFile(file, documentRef = globalThis.document) {
  const bytes = new Uint8Array(await file.arrayBuffer());
  const token = tokenOf(documentRef?.defaultView ?? null);
  const fetchFn = documentRef?.defaultView?.fetch ?? globalThis.fetch;
  const headers = { "Content-Type": "application/json" };
  if (token.length > 0) headers["X-Learning-OS-Token"] = token;
  const response = await fetchFn("/api/upload", {
    method: "POST",
    headers,
    body: JSON.stringify({ name: file.name, kind: TRANSCRIPT_KIND, base64: base64OfBytes(bytes) }),
  });
  let payload = null;
  try {
    payload = await response.json();
  } catch {
    payload = null;
  }
  if (!response.ok) {
    const message =
      payload !== null && typeof payload === "object" && typeof payload.error === "string"
        ? payload.error
        : `resposta ${response.status}`;
    throw new Error(message);
  }
  return payload !== null && typeof payload === "object" && typeof payload.path === "string" ? payload.path : "";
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

/**
 * S-200/S-230 — "Listening": the segments and their items plus the form that
 * sends `/listening add`. The transcript is uploaded as kind `transcript`
 * through S-198's `/api/upload`; the inbox path goes into the command, never a
 * typed file path.
 */
export function renderListeningSection(view, body, onCommand, documentRef = globalThis.document) {
  const section = element(documentRef, "section", "idiomas-listening-admin");
  const languages = Array.isArray(view.languages) ? view.languages : [];
  const segments = Array.isArray(view.listeningSegments) ? view.listeningSegments : [];
  const initialLangCode = String(view.selected ?? "en");

  const url = ui.input(documentRef, { className: "input idiomas-listening-url", ariaLabel: "Link do trecho" });
  const interval = ui.input(documentRef, {
    className: "input idiomas-listening-interval",
    placeholder: "00:45-02:30",
    ariaLabel: "Intervalo do trecho",
  });
  const lang = ui.input(documentRef, {
    className: "input idiomas-listening-lang",
    value: languageLabelOf(languages, initialLangCode),
    ariaLabel: "Idioma",
  });
  const title = ui.input(documentRef, { className: "input idiomas-listening-title-input", ariaLabel: "Título" });

  const form = element(documentRef, "div", "idiomas-listening-form");
  form.hidden = true;

  const focusUrl = () => {
    if (typeof url.focus === "function") url.focus();
    if (typeof url.scrollIntoView === "function") url.scrollIntoView();
  };
  const openForm = () => {
    form.hidden = false;
    focusUrl();
  };
  const closeForm = () => {
    form.hidden = true;
  };

  const heading = element(documentRef, "div", "idiomas-section-heading");
  heading.append(
    sectionTitle(documentRef, "Escuta"),
    commandButton(documentRef, "Listar trechos", "/listening", () => onCommand("/listening")),
  );
  if (segments.length > 0) {
    heading.append(
      ui.button(documentRef, {
        label: "Adicionar trecho",
        kind: "secondary",
        className: "area-action idiomas-listening-add-open",
        onClick: openForm,
      }),
    );
  }
  section.append(heading);

  if (segments.length === 0) {
    const empty = element(documentRef, "div", "idiomas-empty");
    empty.append(element(documentRef, "p", "area-note idiomas-empty-text", "Nenhum trecho de escuta ainda."));
    empty.append(
      ui.button(documentRef, {
        label: "Adicionar trecho",
        kind: "primary",
        className: "idiomas-listening-add-open",
        onClick: openForm,
      }),
    );
    section.append(empty);
  }
  const list = element(documentRef, "ul", "rule-list idiomas-listening-list");
  for (const segment of segments) {
    const row = element(documentRef, "li", "list-row idiomas-listening");
    row.setAttribute("data-segment", segment.segmentId);
    row.append(element(documentRef, "strong", "list-row__title idiomas-listening-title", segment.title));
    row.append(
      element(
        documentRef,
        "span",
        "list-row__meta area-note",
        `${languageLabelOf(languages, segment.lang)} · ${intervalText(segment.startSec, segment.endSec)} · ${ui.plural(segment.itemCount, "item", "itens")}`,
      ),
    );
    row.append(
      commandButton(documentRef, "Gerar itens", "/listening items", () =>
        onCommand(`/listening items ${segment.segmentId}`),
      ),
    );
    list.append(row);
  }
  section.append(list);

  let uploadedTranscript = "";
  let uploadAttempted = false;
  const transcript = ui.input(documentRef, {
    type: "file",
    className: "input idiomas-listening-transcript-path visually-hidden",
    ariaLabel: "Arquivo da transcrição",
  });
  transcript.accept = TRANSCRIPT_ACCEPT;
  const status = element(documentRef, "p", "area-note idiomas-transcript-status", "");
  status.hidden = true;
  const setStatus = (message, error = false) => {
    status.hidden = message.length === 0;
    status.className = error ? "toast error idiomas-transcript-status" : "area-note idiomas-transcript-status";
    status.textContent = message;
  };
  const handleTranscript = async (file) => {
    if (file === null || file === undefined) return;
    uploadAttempted = true;
    if (transcriptUploadKind(file.name) === null) {
      setStatus("Não aceito esse tipo de arquivo. Envie .txt, .srt ou .vtt.", true);
      return;
    }
    setStatus("enviando transcrição…");
    try {
      const path = await uploadTranscriptFile(file, documentRef);
      if (path === "") {
        setStatus(
          noticeFormat.clientErrorNotice(
            "Não consegui enviar a transcrição. Tente de novo.",
            "a resposta não trouxe o caminho do arquivo",
          ),
          true,
        );
        return;
      }
      uploadedTranscript = path;
      setStatus("transcrição pronta");
    } catch (error) {
      setStatus(noticeFormat.clientErrorNotice("Não consegui enviar a transcrição. Tente de novo.", error), true);
    }
  };
  const openTranscript = markCommand(
    ui.button(documentRef, {
      label: "Abrir arquivo",
      kind: "secondary",
      className: "area-action idiomas-transcript-open",
      onClick: () => {
        if (typeof transcript.click === "function") transcript.click();
      },
    }),
    "/listening add",
  );
  transcript.addEventListener("change", () => {
    const files = transcript.files;
    const first = files !== undefined && files !== null ? files[0] : undefined;
    void handleTranscript(first);
  });

  const transcriptField = element(documentRef, "div", "field idiomas-transcript-field");
  transcriptField.append(element(documentRef, "span", "field__label", "Transcrição"));
  const drop = element(documentRef, "div", "idiomas-transcript-drop");
  const dropTitle = element(
    documentRef,
    "p",
    "area-note idiomas-transcript-drop-title",
    "Solte aqui a transcrição (.txt, .srt ou .vtt) ou abra o arquivo.",
  );
  const transcriptActions = element(documentRef, "div", "idiomas-transcript-actions");
  transcriptActions.append(openTranscript, transcript, status);
  drop.append(dropTitle, transcriptActions);
  drop.addEventListener("dragover", (event) => {
    if (typeof event?.preventDefault === "function") event.preventDefault();
    if (typeof drop.classList?.add === "function") drop.classList.add("idiomas-transcript-drop-active");
  });
  drop.addEventListener("dragleave", () => {
    if (typeof drop.classList?.remove === "function") drop.classList.remove("idiomas-transcript-drop-active");
  });
  drop.addEventListener("drop", (event) => {
    if (typeof event?.preventDefault === "function") event.preventDefault();
    if (typeof drop.classList?.remove === "function") drop.classList.remove("idiomas-transcript-drop-active");
    const files = event?.dataTransfer?.files;
    void handleTranscript(files !== undefined && files !== null ? files[0] : undefined);
  });
  transcriptField.append(drop);

  const submit = markCommand(
    ui.button(documentRef, {
      label: "Adicionar trecho",
      kind: "secondary",
      className: "area-action idiomas-listening-add-submit",
      onClick: () => {
        const transcriptPath =
          uploadedTranscript.length > 0 ? uploadedTranscript : uploadAttempted ? "" : controlValue(transcript);
        if (transcriptPath === "") return;
        const transcriptArgument =
          uploadedTranscript.length > 0
            ? `"${uploadedTranscript.replaceAll('"', "'")}"`
            : commandArgument(transcriptPath);
        const rawLang = controlValue(lang);
        const langCode = languageCodeOf(languages, rawLang === "" ? initialLangCode : rawLang);
        const pieces = [
          "/listening add",
          commandArgument(controlValue(url)),
          commandArgument(controlValue(interval)),
          "--lang",
          commandArgument(langCode),
          "--transcript",
          transcriptArgument,
        ];
        if (controlValue(title) !== "") pieces.push("--title", commandArgument(controlValue(title)));
        onCommand(pieces.join(" "));
      },
    }),
    "/listening add",
  );
  const cancel = ui.button(documentRef, {
    label: "Cancelar",
    kind: "quiet",
    className: "idiomas-listening-cancel",
    onClick: closeForm,
  });
  const formActions = element(documentRef, "div", "idiomas-form-actions");
  formActions.append(submit, cancel);

  form.append(ui.field(documentRef, { label: "Link do trecho", control: url }));
  form.append(ui.field(documentRef, { label: "Intervalo (mm:ss-mm:ss)", control: interval }));
  form.append(ui.field(documentRef, { label: "Idioma", control: lang }));
  form.append(transcriptField);
  form.append(ui.field(documentRef, { label: "Título (opcional)", control: title }));
  form.append(formActions);
  section.append(form);
  body.append(section);
}

/** S-200 — "Vídeo": add by link, open, list. Nothing is downloaded or embedded. */
export function renderVideoSection(view, body, onCommand, documentRef = globalThis.document) {
  const section = element(documentRef, "section", "idiomas-video-admin");
  const heading = element(documentRef, "div", "idiomas-section-heading");
  heading.append(
    sectionTitle(documentRef, "Vídeo"),
    commandButton(documentRef, "Listar vídeos", "/video", () => onCommand("/video")),
  );
  section.append(heading);

  const url = ui.input(documentRef, { className: "input idiomas-video-url", ariaLabel: "Link do vídeo" });
  const interval = ui.input(documentRef, {
    className: "input idiomas-video-interval",
    placeholder: "00:45-02:30",
    ariaLabel: "Intervalo do vídeo",
  });
  const title = ui.input(documentRef, { className: "input idiomas-video-title-input", ariaLabel: "Título do vídeo" });
  const provenance = ui.input(documentRef, {
    className: "input idiomas-video-provenance",
    ariaLabel: "Procedência do vídeo",
  });

  const focusUrl = () => {
    if (typeof url.focus === "function") url.focus();
    if (typeof url.scrollIntoView === "function") url.scrollIntoView();
  };

  const videos = Array.isArray(view.videos) ? view.videos : [];
  if (videos.length === 0) {
    const empty = element(documentRef, "div", "idiomas-empty");
    empty.append(element(documentRef, "p", "area-note idiomas-empty-text", "nenhum segmento de vídeo ainda."));
    empty.append(
      ui.button(documentRef, {
        label: "adicionar o primeiro vídeo",
        kind: "quiet",
        className: "idiomas-first-action",
        onClick: focusUrl,
      }),
    );
    section.append(empty);
  }
  const list = element(documentRef, "ul", "rule-list idiomas-video-list");
  for (const video of videos) {
    const row = element(documentRef, "li", "list-row idiomas-video");
    row.setAttribute("data-segment", video.segmentId);
    row.append(element(documentRef, "strong", "list-row__title idiomas-video-title", video.title));
    row.append(
      element(
        documentRef,
        "span",
        "list-row__meta area-note",
        `${intervalText(video.startSec, video.endSec)} · ${video.provenance}`,
      ),
    );
    row.append(commandButton(documentRef, "Abrir", "/video open", () => onCommand(`/video open ${video.segmentId}`)));
    list.append(row);
  }
  section.append(list);

  section.append(ui.field(documentRef, { label: "Link do vídeo", control: url }));
  section.append(ui.field(documentRef, { label: "Intervalo (mm:ss-mm:ss)", control: interval }));
  section.append(ui.field(documentRef, { label: "Título", control: title }));
  section.append(ui.field(documentRef, { label: "Procedência", control: provenance }));
  section.append(
    commandButton(documentRef, "Adicionar vídeo", "/video add", () => {
      const pieces = [
        "/video add",
        commandArgument(controlValue(url)),
        commandArgument(controlValue(interval)),
        "--title",
        commandArgument(controlValue(title)),
        "--prov",
        commandArgument(controlValue(provenance)),
      ];
      onCommand(pieces.join(" "));
    }),
  );
  body.append(section);
}

/** Draws the language select, the section tabs and the Hoje/Vocabulário tabs. */
export function renderIdiomas(view, body, onCommand, documentRef = globalThis.document) {
  body.replaceChildren();

  const header = element(documentRef, "div", "idiomas-header");
  const languages = Array.isArray(view.languages) ? view.languages : [];
  const languageGroup = element(documentRef, "div", "idiomas-language-group");
  const languageChoice = ui.choiceChips(documentRef, {
    items: languages
      .filter((language) => language !== null && typeof language === "object")
      .map((language) => ({ value: String(language.id ?? ""), label: String(language.label ?? language.id ?? "") })),
    value: view.selected,
    ariaLabel: "Idioma",
    className: "idiomas-language",
  });
  languageGroup.append(
    languageChoice.element,
    ui.button(documentRef, {
      label: view.addLanguageLabel ?? ADD_LANGUAGE_LABEL,
      kind: "quiet",
      className: "idiomas-add-language",
    }),
  );
  header.append(languageGroup);

  if (typeof view.streakDays === "number" && view.streakDays > 0) {
    header.append(element(documentRef, "span", "idiomas-streak", `${view.streakDays} dias seguidos`));
  }

  // S-187 — the S-176 tabs component, not five anchors running together.
  const activeTab = currentTab(documentRef);
  const nav = ui.tabs(documentRef, {
    items: TABS.map((tab) => ({ id: tab.id, label: tab.label, href: `#/idiomas/${tab.id}` })),
    active: activeTab,
    ariaLabel: "Seções de idiomas",
    className: "idiomas-tabs",
  });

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
  const list = element(documentRef, "ul", "rule-list idiomas-session-list");
  for (const block of view.session ?? []) {
    const row = element(documentRef, "li", "list-row idiomas-block");
    const parts = sessionBlockParts(block.detail, block.kind);
    const text = element(documentRef, "div", "idiomas-block-text");
    text.append(
      element(documentRef, "span", "list-row__title idiomas-row-label", block.label),
      element(documentRef, "span", "sep", " · "),
      element(documentRef, "span", "list-row__meta idiomas-row-value idiomas-block-detail", parts.text),
    );
    row.append(text);
    const side = element(documentRef, "div", "idiomas-block-side");
    if (parts.time !== "") {
      side.append(
        element(documentRef, "span", "sep", " · "),
        element(documentRef, "span", "idiomas-block-time", parts.time),
      );
    }
    if (typeof block.command === "string" && block.command !== "") {
      const action = block.kind === "vocabulary" ? "Revisar" : block.kind === "reading" ? "Ler" : "Ouvir";
      side.append(commandButton(documentRef, action, block.command, () => onCommand(block.command)));
    }
    if (side.children.length > 0) row.append(side);
    list.append(row);
  }
  session.append(list);

  const vocabulary = element(documentRef, "section", "idiomas-vocabulary");
  const facts = element(documentRef, "dl", "idiomas-facts");
  const due = Number(view.vocabulary?.due ?? 0);
  facts.append(
    element(documentRef, "dt", undefined, "Cartões vencidos"),
    element(documentRef, "dd", "idiomas-row-value", ui.plural(due, "cartão vencido", "cartões vencidos")),
  );
  vocabulary.append(sectionTitle(documentRef, "Vocabulário"), facts);
  const words = element(documentRef, "ul", "rule-list idiomas-word-list");
  for (const word of view.vocabulary?.words ?? []) {
    const row = element(documentRef, "li", "list-row idiomas-word");
    row.append(element(documentRef, "span", "idiomas-word-text", word.text));
    if (word.origin === "mistake") {
      row.append(
        element(documentRef, "span", "sep", " · "),
        element(documentRef, "span", "area-note", "veio de um erro"),
      );
    }
    if (typeof word.segmentTitle === "string") {
      row.append(
        element(documentRef, "span", "sep", " · "),
        element(documentRef, "span", "area-note", word.segmentTitle),
      );
    }
    words.append(row);
  }
  vocabulary.append(words);

  body.append(header, nav, session, vocabulary);
  renderListeningSection(view, body, onCommand, documentRef);
  renderVideoSection(view, body, onCommand, documentRef);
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

  const answer = ui.input(documentRef, { type: "text", className: "input escuta-answer", ariaLabel: "Resposta" });
  questionSection.append(ui.field(documentRef, { label: "Resposta", control: answer }));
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

  body.replaceChildren(ui.loading(doc, { onRetry: () => void reload() }));
  const tab = currentTab(doc);
  const player = { playbackRate: 1, currentTime: 0 };
  const onCommand = (command) => {
    void sendCommand(doc, token, command).then(() => reload());
  };

  const showPortugues = async (sourceId) => {
    const path =
      sourceId === undefined
        ? "/api/view/idiomas.portugues"
        : `/api/view/idiomas.portugues?source=${encodeURIComponent(sourceId)}`;
    const view = await requestJson(doc, token, withToken(path, token));
    renderPortugues(
      view,
      body,
      {
        onCommand,
        onSwitch: (next) => {
          void showPortugues(next).catch((error) => {
            body.replaceChildren(
              element(
                doc,
                "p",
                "toast error",
                noticeFormat.clientErrorNotice("Não consegui abrir outro texto. Tente de novo.", error),
              ),
            );
          });
        },
      },
      doc,
    );
  };

  const reload = async () => {
    try {
      if (tab === "escuta") {
        const escuta = await requestJson(doc, token, withToken("/api/view/idiomas.escuta", token));
        renderEscuta(escuta, body, { onCommand, player }, doc);
        return;
      }
      if (tab === "textos") {
        // The Portuguese text screen is served when the area is offered; until
        // then the tab keeps the general Idiomas payload instead of an error.
        try {
          await showPortugues();
          return;
        } catch {
          // fall through to the general view
        }
      }
      const idiomas = await requestJson(doc, token, withToken("/api/view/idiomas", token));
      renderIdiomas(idiomas, body, onCommand, doc);
    } catch (error) {
      body.replaceChildren(
        element(
          doc,
          "p",
          "toast error",
          noticeFormat.clientErrorNotice("Não consegui carregar a área. Tente de novo.", error),
        ),
      );
    }
  };

  void reload();
  return body;
}

/** S-159 — "Textos": interpretation with the text closed, and the weekly writing. */
export const PORTUGUES_SPEC = "S-159";

function paragraphList(documentRef, paragraphs) {
  const list = element(documentRef, "ol", "portugues-paragraphs");
  for (const paragraph of paragraphs) {
    const item = element(documentRef, "li", "portugues-paragraph");
    item.append(
      element(documentRef, "span", "portugues-locator", `${paragraph.ord}.`),
      element(documentRef, "span", "portugues-paragraph-text", paragraph.text),
    );
    list.append(item);
  }
  return list;
}

/**
 * Draws one Portuguese text. While the text is open the page shows the numbered
 * paragraphs and the two actions; "Fechar o texto e responder" hides the text and
 * shows the first question, one at a time, and the answers leave as one numbered
 * production (the format the pack parses). The text never comes back inside the
 * page: only a closed source would be shown again.
 */
export function renderPortugues(view, body, handlers = {}, documentRef = globalThis.document) {
  body.replaceChildren();
  const onCommand = typeof handlers.onCommand === "function" ? handlers.onCommand : () => {};
  const onSwitch = typeof handlers.onSwitch === "function" ? handlers.onSwitch : () => {};
  const questions = Array.isArray(view.questions) ? view.questions : [];
  const others = Array.isArray(view.others) ? view.others : [];
  const answers = [];
  let closed = view.closed === true;
  let index = 0;

  const section = element(documentRef, "section", "portugues-text-section");
  const heading = element(documentRef, "div", "portugues-heading");
  heading.append(
    sectionTitle(documentRef, "Interpretação · texto de opinião"),
    element(
      documentRef,
      "span",
      "area-note",
      `${view.text.title} · ${view.text.paragraphCount} parágrafos · ${view.text.wordCount} palavras · fecha quando você começar a responder`,
    ),
  );

  const textBox = element(documentRef, "div", "portugues-body");
  textBox.append(paragraphList(documentRef, view.text.paragraphs ?? []));

  const controls = element(documentRef, "div", "portugues-controls");
  const closeButton = button(documentRef, "Fechar o texto e responder", () => {
    closed = true;
    paint();
  });
  const swapButton = button(documentRef, "Trocar por outro texto", () => {
    const next = others[0];
    if (next !== undefined) onSwitch(next.sourceId);
  });
  controls.append(closeButton, swapButton);

  section.append(
    heading,
    textBox,
    controls,
    element(
      documentRef,
      "p",
      "area-note",
      "Depois: 4 perguntas de interpretação e uma de leitura crítica (qual é a tese e qual argumento é mais fraco).",
    ),
  );

  const questionsSection = element(documentRef, "section", "portugues-questions");

  const paintQuestion = () => {
    questionsSection.replaceChildren();
    const question = questions[index];
    if (question === undefined) return;
    const critical = question.role === "critical";
    questionsSection.append(
      element(
        documentRef,
        "p",
        "area-note",
        `Pergunta ${question.position} de ${questions.length}${critical ? " · leitura crítica" : ""}`,
      ),
      element(documentRef, "p", "portugues-question-prompt", question.prompt),
    );
    if (Array.isArray(question.options) && question.options.length > 0) {
      const options = element(documentRef, "ol", "portugues-options");
      for (const option of question.options) options.append(element(documentRef, "li", undefined, option));
      questionsSection.append(options);
    }
    const answer = ui.input(documentRef, {
      type: "text",
      className: "input portugues-answer",
      value: answers[index] ?? "",
      ariaLabel: "Resposta",
    });
    questionsSection.append(ui.field(documentRef, { label: "Resposta", control: answer }));
    const last = index === questions.length - 1;
    questionsSection.append(
      button(documentRef, last ? "Responder" : "Próxima pergunta", () => {
        answers[index] = typeof answer.value === "string" ? answer.value.trim() : "";
        if (!last) {
          index += 1;
          paintQuestion();
          return;
        }
        const written = answers.map((value, position) => `${position + 1}. ${value ?? ""}`).join("\n");
        onCommand(written);
      }),
    );
    questionsSection.append(
      element(
        documentRef,
        "p",
        "area-note",
        "As respostas vão juntas, com o texto fechado; ele só volta depois da correção.",
      ),
    );
  };

  const paint = () => {
    textBox.hidden = closed;
    closeButton.hidden = closed;
    questionsSection.hidden = !closed;
    if (closed) paintQuestion();
  };

  const writingSection = element(documentRef, "section", "portugues-writing");
  const writing = view.writing ?? null;
  if (writing !== null) {
    writingSection.append(
      sectionTitle(documentRef, "Escrita da semana"),
      element(
        documentRef,
        "p",
        "area-note",
        `até ${writing.maxLines} linhas · correção automática (${writing.source === "edital" ? "critérios do edital" : "critérios do material"})`,
      ),
    );
    if (Array.isArray(writing.criteria) && writing.criteria.length > 0) {
      const criteria = element(documentRef, "ul", "portugues-criteria");
      for (const criterion of writing.criteria) {
        criteria.append(element(documentRef, "li", undefined, criterion.title));
      }
      writingSection.append(criteria);
    }
    const essay = ui.textarea(documentRef, {
      className: "textarea portugues-essay",
      ariaLabel: "Texto da semana",
    });
    writingSection.append(ui.field(documentRef, { label: "Texto da semana", control: essay }));
    writingSection.append(
      button(documentRef, "Enviar a redação", () => {
        const written = typeof essay.value === "string" ? essay.value.trim() : "";
        if (written !== "") onCommand(written);
      }),
    );
    writingSection.append(element(documentRef, "p", "area-note", writing.note ?? "nota formativa, não oficial"));
  }

  body.append(section, questionsSection, writingSection);
  paint();
  return body;
}
