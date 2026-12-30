/**
 * S-220 — messages and transcript: the transcript projection, notices, role
 * labels, message renderers and the chat column. Moved from `app.js` with no
 * behaviour change.
 */

const SESSION_TOKEN =
  typeof window === "undefined" || typeof window.location?.href !== "string"
    ? ""
    : (new URL(window.location.href).searchParams.get("t") ?? "");
const MODULE_SUFFIX = SESSION_TOKEN.length > 0 ? `?t=${encodeURIComponent(SESSION_TOKEN)}` : "";

const estudar = await import(`../areas/estudar.js${MODULE_SUFFIX}`);
const markdown = await import(`../markdown.js${MODULE_SUFFIX}`);
const math = await import(`../math.js${MODULE_SUFFIX}`);
const ui = await import(`../ui.js${MODULE_SUFFIX}`);
const uiDialog = await import(`../ui-dialog.js${MODULE_SUFFIX}`);
const widgetCard = await import(`../widget-card.js${MODULE_SUFFIX}`);
const noticeFormat = await import(`./notice-format.js${MODULE_SUFFIX}`);

export const assistantError = estudar.assistantError;
export const errorHint = estudar.errorHint;
export const markdownBlocks = estudar.markdownBlocks;
export const renderMarkdown = estudar.renderMarkdown;
export const renderMessageBody = estudar.renderMessageBody;

/** S-184 — the only text that replaces an entry carrying source blocks. */
export const SOURCE_MASK = "trecho da fonte (fechado)";

/** S-271 — shown when the server already stopped before a late reconnect. */
export const SERVER_CLOSED_MESSAGE = "O Learning_OS foi fechado. Abra pelo atalho para continuar.";

/** S-184 — the internals stay behind this label, off by default. */
export const TECHNICAL_LABEL = "detalhes técnicos";

/** S-250 — the leading zero-width marker the extension puts on tutor kickoffs. */
export const KICKOFF_MARKER = "\u200B";

/** S-250 — the quiet action of every provider-error sentence. */
export const PROVIDER_ERROR_ACTION = { label: "Configurações", command: "#/config" };

/** S-250 — the provider failure kind that drives both the sentence and the header. */
export function providerErrorKind(raw) {
  const text = typeof raw === "string" ? raw : String(raw ?? "");
  const lower = text.toLowerCase();
  if (
    /\b(?:401|403)\b/u.test(text) ||
    /unauthori[sz]ed|forbidden|authentication|invalid[ _-]?api[ _-]?key|chave[^.\n]*inv[áa]lida/iu.test(text)
  ) {
    return "key";
  }
  const has402 = /\b402\b/u.test(text);
  const has429 = /\b429\b/u.test(text);
  const quota = /insufficient|quota|balance|saldo/iu.test(text);
  if (has402 || (has429 && quota)) return "balance";
  if (has429) return "rate";
  if (
    /\b5\d\d\b/u.test(text) ||
    /network|fetch failed|econn|enotfound|etimedout|timed?[ _-]?out|timeout|connection|socket|offline|unreachable|\bdns\b|aborted/iu.test(
      lower,
    )
  ) {
    return "down";
  }
  return "unknown";
}

/** S-250 — masks account and organisation ids, including inside technical details. */
export function maskSensitiveIds(text) {
  return String(text ?? "")
    .replace(/\b(org|ak)-[A-Za-z0-9][A-Za-z0-9._-]*/gu, "$1-…")
    .replace(/\b(sk)-[A-Za-z0-9][A-Za-z0-9._-]*/gu, "$1-…");
}

function providerNameOf(provider, raw) {
  if (typeof provider === "string" && provider.trim().length > 0) return provider.trim();
  const lower = String(raw ?? "").toLowerCase();
  for (const candidate of ["moonshotai", "moonshot", "openai", "anthropic", "deepseek", "google", "openrouter"]) {
    if (lower.includes(candidate)) return candidate;
  }
  return null;
}

/**
 * S-250 — one provider failure as the learner reads it: a plain pt-BR sentence,
 * a quiet Configurações action and the masked raw text behind details.
 */
export function providerErrorPresentation(error, provider = null, options = {}) {
  if (
    error !== null &&
    typeof error === "object" &&
    Array.isArray(error.details) &&
    error.action !== null &&
    typeof error.action === "object" &&
    typeof error.kind === "string"
  ) {
    return {
      kind: error.kind,
      sentence: typeof error.message === "string" ? error.message : String(error.sentence ?? ""),
      action: { ...error.action },
      details: error.details.slice(),
      raw: typeof error.raw === "string" ? error.raw : "",
    };
  }
  const raw =
    typeof error === "string"
      ? error
      : error !== null && typeof error === "object" && typeof error.message === "string"
        ? error.message
        : "";
  const kind = providerErrorKind(raw);
  const name = providerNameOf(provider, raw);
  const subject = name ?? "seu provedor";
  let sentence;
  if (kind === "key") {
    sentence = `A chave de ${subject} foi recusada. Confira em Configurações › Tutor.`;
  } else if (kind === "balance") {
    sentence = `A conta de ${subject} está sem saldo. Recarregue ou escolha outro modelo em Configurações.`;
  } else if (kind === "rate") {
    sentence = "Muitas chamadas seguidas. Espere um minuto e tente de novo.";
  } else if (kind === "down") {
    sentence =
      name === null
        ? "Seu provedor não respondeu. Tente de novo em instantes."
        : `${name} não respondeu. Tente de novo em instantes.`;
  } else {
    sentence = "O tutor não conseguiu responder.";
  }
  const masked = maskSensitiveIds(raw);
  const details = [];
  if (masked.trim().length > 0) details.push(masked);
  const legacyHint =
    options !== null && typeof options === "object" && typeof error?.hint === "string" ? error.hint.trim() : "";
  if (
    options !== null &&
    typeof options === "object" &&
    options.includeLegacyHint === true &&
    legacyHint.length > 0 &&
    !details.includes(legacyHint)
  ) {
    details.push(legacyHint);
  }
  return { kind, sentence, action: { ...PROVIDER_ERROR_ACTION }, details, raw: masked };
}

function providerErrorNoticeText(presentation) {
  const lines = [presentation.sentence];
  if (presentation.action !== null && typeof presentation.action === "object") {
    lines.push(`${noticeFormat.ACTION_MARK}${presentation.action.label}: ${presentation.action.command}`);
  }
  for (const detail of presentation.details ?? []) {
    lines.push(`${noticeFormat.DETAIL_MARK}${detail}`);
  }
  return lines.join("\n");
}

function renderProviderErrorBody(body, presentation, documentRef, onCommand) {
  return renderNoticeBody(body, providerErrorNoticeText(presentation), documentRef, onCommand);
}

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
  const hasDetails = details !== null && typeof details === "object";
  const provider = typeof message.provider === "string" && message.provider.trim().length > 0 ? message.provider : null;
  const model = typeof message.model === "string" && message.model.trim().length > 0 ? message.model : null;
  if (!hasDetails && provider === null && model === null) return state;
  const role = viewRole(message.role);
  const messages = state !== null && typeof state === "object" && Array.isArray(state.messages) ? state.messages : [];
  const last = messages[messages.length - 1];
  if (role === null || last === undefined || last === null || typeof last !== "object" || last.role !== role) {
    return state;
  }
  const next = messages.slice();
  next[messages.length - 1] = {
    ...last,
    ...(hasDetails ? { details } : {}),
    ...(provider !== null ? { provider } : {}),
    ...(model !== null ? { model } : {}),
  };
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

/** S-185/S-241 — "resposta conferida: certa · sem ajuda · etapa preenchida: aplicar em um caso novo". */
export function attemptNoticeText(attempt) {
  if (attempt === null || typeof attempt !== "object") return null;
  const verifier = attempt.verifierOk === true ? "certa" : "incorreta";
  const parts = [`resposta conferida: ${verifier}`];
  const hint = ATTEMPT_HINT_LABELS[attempt.hintLevel];
  parts.push(typeof hint === "string" ? hint : "sem ajuda");
  if (typeof attempt.slot === "string" && attempt.slot.length > 0) {
    const label = estudar.SLOT_LABELS?.[attempt.slot];
    parts.push(`etapa preenchida: ${typeof label === "string" ? label : "outra etapa"}`);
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

/** S-250 — "Exercício <id> retomado (fase Target)." is an internal line. */
const RESUME_NOTICE = /^(?:Learning_OS:\s*)?Exerc[ií]cio\s+(\S+)\s+retomado\s+\(fase\s+([^)]+)\)\.?\s*$/u;

function chapterLabelFromTargetId(targetId) {
  const match = /(?:^|[-_])cap(?:itulo)?[-_]?(\d+)(?:$|[-_])/iu.exec(String(targetId ?? ""));
  if (match?.[1] !== undefined) return `Capítulo ${Number(match[1])}`;
  return "onde você parou";
}

function systemNoticePtBr(text, context = null) {
  if (NEW_ITEM_NOTICE.test(text)) return "nova pergunta do mesmo capítulo";
  const resume = RESUME_NOTICE.exec(String(text ?? "").trim());
  if (resume !== null) {
    const fromContext =
      context !== null &&
      typeof context === "object" &&
      typeof context.chapterTitle === "string" &&
      context.chapterTitle.trim().length > 0
        ? context.chapterTitle.trim()
        : null;
    const chapter = fromContext ?? chapterLabelFromTargetId(resume[1]);
    return `Voltando a: ${chapter}`;
  }
  return null;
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
export function learnerTranscript(state, context = null) {
  const messages = state !== null && typeof state === "object" && Array.isArray(state.messages) ? state.messages : [];
  const visible = [];
  const technical = [];
  const actionEchoes = [];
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
      // S-250 — a slash command from a button is an action line, never a VOCÊ bubble.
      if (typeof message.text === "string" && actionEchoes.length > 0) {
        const at = actionEchoes.indexOf(message.text);
        if (at !== -1) {
          actionEchoes.splice(at, 1);
          return;
        }
      }
      if (typeof message.text === "string" && message.text.startsWith(KICKOFF_MARKER)) {
        const details = message.details;
        const text = message.text.slice(KICKOFF_MARKER.length);
        technical.push({ ...message, text, ...(details ? { details } : {}), plain: true });
        return;
      }
      // S-250 — the extension's tutor kickoff is machinery, not the learner talking.
      if (
        message.details !== null &&
        typeof message.details === "object" &&
        message.details.learningOsKickoff === true
      ) {
        const text = typeof message.text === "string" ? message.text : "";
        technical.push({ ...message, text, plain: true });
        return;
      }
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
    if (message.role === "action") {
      const label = typeof message.text === "string" ? message.text.trim() : "";
      if (label.length === 0) return;
      if (typeof message.command === "string" && message.command.length > 0) actionEchoes.push(message.command);
      visible.push({ ...message, text: label, plain: true, quiet: true });
      return;
    }
    const text = typeof message.text === "string" ? message.text : "";
    if (message.role === "system") {
      if (text.includes("<learning_os_state>")) {
        technical.push(message);
        return;
      }
      // S-250 — an empty system record is not a bubble.
      if (text.trim().length === 0) return;
      const translated = systemNoticePtBr(text, context);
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
    if (message.role === "tutor" && message.error !== null && message.error !== undefined) {
      const presentation = providerErrorPresentation(message.error, message.provider, { includeLegacyHint: false });
      visible.push({
        ...message,
        role: "tutor",
        text: presentation.sentence,
        plain: true,
        streaming: false,
        error: { ...presentation, message: presentation.sentence, hint: null },
      });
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
const ROLE_LABELS = { learner: "você", tutor: "tutor", system: "sistema", action: "ação" };

export function roleLabel(role) {
  if (typeof role === "string" && Object.hasOwn(ROLE_LABELS, role)) return ROLE_LABELS[role];
  return typeof role === "string" && role.length > 0 ? role : "sistema";
}

/**
 * One view message as an article. It keeps the module's own label table, so a
 * system notice says "sistema"; every other piece comes from `estudar.js`.
 */
export function renderMessage(message, documentRef, onCommand) {
  const rendered = estudar.renderMessage(message, documentRef);
  const who = whoNode(rendered.element);
  if (who !== null) who.textContent = roleLabel(message !== null && typeof message === "object" ? message.role : null);
  if (
    message !== null &&
    typeof message === "object" &&
    message.role === "system" &&
    (message.error === null || message.error === undefined)
  ) {
    renderNoticeBody(rendered.body, typeof message.text === "string" ? message.text : "", documentRef, onCommand);
  } else if (message !== null && typeof message === "object" && message.error !== null && message.error !== undefined) {
    const presentation = providerErrorPresentation(message.error, message.provider, { includeLegacyHint: true });
    renderProviderErrorBody(rendered.body, presentation, documentRef, onCommand);
  }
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

/**
 * S-236 — a notice shows its sentence, one quiet button per action line and,
 * when present, a closed "Detalhes técnicos" block. Every text node goes
 * through `textContent`; clicking a button sends the line's command through
 * `onCommand`, which the chat wires to the same send path as the palette.
 */
export function renderNoticeBody(body, text, documentRef, onCommand) {
  const parsed = noticeFormat.parseNotice(text);
  if (parsed.text.length > 0) renderPlainText(body, parsed.text, documentRef);
  else body.replaceChildren();
  for (const entry of parsed.actions) {
    const button = ui.button(documentRef, {
      label: entry.label,
      kind: "quiet",
      className: "notice-action",
      onClick: () => {
        if (typeof onCommand === "function" && entry.command.length > 0) onCommand(entry.command);
      },
    });
    body.append(button);
  }
  if (parsed.details.length > 0) {
    const details = documentRef.createElement("details");
    details.className = "notice-details";
    details.open = false;
    const summary = documentRef.createElement("summary");
    summary.textContent = "Detalhes técnicos";
    details.append(summary);
    for (const detail of parsed.details) {
      const line = documentRef.createElement("p");
      line.className = "notice-detail";
      line.textContent = detail;
      details.append(line);
    }
    body.append(details);
  }
  return parsed;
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

/** S-250 — a button's command is a quiet action line carrying the button's label. */
export function echoActionCommand(state, label, command = null) {
  if (typeof label !== "string" || label.trim().length === 0) return state;
  return {
    ...state,
    messages: [
      ...state.messages,
      {
        role: "action",
        text: label.trim(),
        ...(typeof command === "string" && command.length > 0 ? { command } : {}),
        streaming: false,
        error: null,
        quiet: true,
        plain: true,
      },
    ],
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
  // S-279 — a Pi record never decides source visibility. Only the visibility
  // and pi_exit events do; source elements still come from Pi records and are
  // dropped while the source is hidden.
  const sourceVisibility =
    state !== null && typeof state === "object" && state.sourceVisibility === "visible" ? "visible" : "hidden";
  const previousElements =
    state !== null && typeof state === "object" && Array.isArray(state.sourceElements) ? state.sourceElements : [];
  const isSourceRecord = effective !== null && typeof effective === "object" && effective.type === "source";
  const reduced = estudar.reduce(
    state !== null && typeof state === "object" ? { ...state, sourceVisibility } : estudar.initialState(),
    effective,
  );
  const next = carryMessageDetails(reduced, effective);
  const elements = isSourceRecord ? next.sourceElements : previousElements;
  const withSource = {
    ...next,
    sourceVisibility,
    sourceElements: sourceVisibility === "visible" && Array.isArray(elements) ? elements : [],
  };
  if (
    effective === null ||
    typeof effective !== "object" ||
    effective.type !== "extension_ui_request" ||
    effective.method !== "notify" ||
    typeof effective.message !== "string" ||
    effective.message.length === 0
  ) {
    return withSource;
  }
  const level = notifyLevel(effective.notifyType);
  return {
    ...withSource,
    // The conversation carries info and warning; only an error keeps the toast.
    toasts: level === "error" ? withSource.toasts : state.toasts,
    messages: [
      ...withSource.messages,
      { role: "system", text: effective.message, streaming: false, error: null, level },
    ],
  };
}

function materialStreamOf(runtime, streams, sourceId) {
  if (typeof runtime.materialStream === "function") return runtime.materialStream(streams, sourceId);
  if (streams instanceof Map && typeof sourceId === "string" && sourceId.length > 0)
    return streams.get(sourceId) ?? null;
  return null;
}

function storeMaterialStreamFor(runtime, streams, sourceId, next) {
  if (typeof runtime.storeMaterialStream === "function") {
    return runtime.storeMaterialStream(streams, sourceId, next);
  }
  const map = streams instanceof Map ? new Map(streams) : new Map();
  if (typeof sourceId === "string" && sourceId.length > 0) map.set(sourceId, next);
  return map;
}

/**
 * S-279 — applies one Pi record to the open conversation (one material or the
 * shared conversation) while the page keeps a single source state: the record
 * never changes sourceVisibility, and source elements only survive while the
 * source is visible.
 */
export function routePiRecord(runtime, record, materialId = runtime.studyMaterialId) {
  if (materialId !== null && materialId !== undefined) {
    const current = materialStreamOf(runtime, runtime.materialStreams, materialId) ?? estudar.initialState();
    const next = applyPiRecord(current, record, runtime.activeSessionView);
    runtime.materialStreams = storeMaterialStreamFor(runtime, runtime.materialStreams, materialId, next);
    let page = runtime.state !== null && typeof runtime.state === "object" ? runtime.state : estudar.initialState();
    if (record !== null && typeof record === "object" && record.type === "source") {
      page = estudar.reduce({ ...page, sourceVisibility: page.sourceVisibility }, record);
    }
    const visibility = page.sourceVisibility === "visible" ? "visible" : "hidden";
    runtime.state = {
      ...page,
      widget: next.widget,
      status: next.status,
      toasts: next.toasts,
      nextToastId: next.nextToastId,
      piExited: next.piExited,
      sourceVisibility: visibility,
      sourceElements: visibility === "visible" && Array.isArray(page.sourceElements) ? page.sourceElements : [],
    };
    return next;
  }
  runtime.state = applyPiRecord(runtime.state, record, runtime.activeSessionView);
  if (runtime.state.sourceVisibility !== "visible") {
    runtime.state = { ...runtime.state, sourceElements: [] };
  }
  return runtime.state;
}

/**
 * S-222 — a notice is part of the current Pi session, not a replay from a
 * previous page load. The seen marker lives in sessionStorage (localStorage
 * fallback) and clears when a new Pi session starts; any storage failure is
 * treated as no marker, never as an error.
 */
export const NOTICE_SEEN_PREFIX = "learning-os.notice-seen.";

export function noticeSeenKey(message) {
  const text = typeof message === "string" ? message : String(message ?? "");
  let hash = 2166136261;
  for (let index = 0; index < text.length; index += 1) {
    hash ^= text.charCodeAt(index);
    hash = Math.imul(hash, 16777619);
  }
  return `${NOTICE_SEEN_PREFIX}${(hash >>> 0).toString(36)}`;
}

function noticeStorage(runtime) {
  try {
    return (
      runtime?.window?.sessionStorage ??
      runtime?.window?.localStorage ??
      globalThis.sessionStorage ??
      globalThis.localStorage ??
      null
    );
  } catch {
    return null;
  }
}

export function noticeWasShown(runtime, message) {
  try {
    return noticeStorage(runtime)?.getItem(noticeSeenKey(message)) === "1";
  } catch {
    return false;
  }
}

export function rememberNoticeShown(runtime, message) {
  try {
    noticeStorage(runtime)?.setItem(noticeSeenKey(message), "1");
    return true;
  } catch {
    return false;
  }
}

export function clearSeenNotices(runtime) {
  try {
    const storage = noticeStorage(runtime);
    if (storage === null || storage === undefined) return false;
    if (typeof storage.length === "number" && typeof storage.key === "function") {
      const keys = [];
      for (let index = 0; index < storage.length; index += 1) {
        const key = storage.key(index);
        if (typeof key === "string" && key.startsWith(NOTICE_SEEN_PREFIX)) keys.push(key);
      }
      for (const key of keys) storage.removeItem(key);
    }
    return true;
  } catch {
    return false;
  }
}

/** A view message as an article; the system notice keeps its level class. */
export function renderMessageWithLevel(message, documentRef, onCommand) {
  const rendered = renderMessage(message, documentRef, onCommand);
  if (message !== null && typeof message === "object" && typeof message.level === "string") {
    rendered.element.classList.add("system-notice", `level-${message.level}`);
  }
  return rendered;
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
 * S-143 — every prose block the tutor wrote goes through KaTeX. Markdown has
 * already decided the structure, so this only rewrites the text of paragraphs
 * and list items; code blocks keep their literal `$`.
 */
function renderMathBlocks(root, documentRef) {
  for (const node of root.querySelectorAll("p, li")) {
    if (node.closest("pre") !== null) continue;
    const text = node.textContent;
    if (typeof text !== "string" || !text.includes("$")) continue;
    node.replaceChildren(math.renderMath(text, documentRef));
  }
}

/**
 * Mounts the conversation column: the source viewer, message host, exam host,
 * the S-211 material home host, the technical-details toggle and their
 * renderers. The DOM order is the S-142/S-184/S-211 one.
 */
export function mountChat(runtime) {
  const { document, window, token } = runtime;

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
  runtime.conversation.append(messagesHost, examHost);

  // S-211 — with no active session Estudar opens on "Continuar de onde parou".
  const materialHomeHost = document.createElement("section");
  materialHomeHost.id = "estudar-home";
  materialHomeHost.className = "estudar-home";
  materialHomeHost.setAttribute("aria-label", "continuar de onde parou");
  materialHomeHost.hidden = true;
  runtime.conversation.prepend(materialHomeHost);

  // S-184 — internals are off by default; the toggle only controls the view,
  // never what Pi or the harness record.
  const detailsToggle = ui.button(document, {
    label: TECHNICAL_LABEL,
    kind: "quiet",
    className: "details-toggle",
    onClick: () => {
      runtime.showTechnical = !runtime.showTechnical;
      detailsToggle.setAttribute("aria-pressed", String(runtime.showTechnical));
      runtime.renderConversation();
      runtime.renderWidget();
    },
  });
  detailsToggle.id = "details-toggle";
  detailsToggle.setAttribute("aria-pressed", "false");
  // S-187 — "detalhes técnicos" is a small toggle at the bottom of Estudar,
  // not a permanent control at the top of every area.
  runtime.conversation.append(detailsToggle);

  runtime.viewer = viewer;
  runtime.examHost = examHost;
  runtime.messagesHost = messagesHost;
  runtime.materialHomeHost = materialHomeHost;
  runtime.detailsToggle = detailsToggle;

  /** Every source URL carries the session token; none is an in-memory object URL. */
  const sourceUrl = (path) => `${path}?t=${encodeURIComponent(token)}`;
  runtime.sourceUrl = sourceUrl;

  const renderSources = () => {
    if (runtime.viewer === null) return;
    runtime.viewer.replaceChildren();
    const elements = runtime.state.sourceVisibility === "visible" ? runtime.state.sourceElements : [];
    runtime.viewer.hidden = elements.length === 0;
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
      runtime.viewer.append(image);
    }
  };
  runtime.renderSources = renderSources;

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
  runtime.requestedSources = requestedSources;

  /** S-184 — a technical role, in the learner's language. */
  const technicalLabel = (role) => {
    if (role === "toolResult") return "ferramenta";
    if (role === "custom") return "interno";
    if (role === "tutor") return "tutor";
    return roleLabel(role);
  };

  /** S-250 — a notice action either navigates to an area or sends its command. */
  const runChatAction = (command) => {
    if (typeof command === "string" && command.startsWith("#/")) {
      try {
        if (window !== null && window !== undefined && window.location !== undefined) {
          window.location.hash = command;
        }
      } catch {
        // A navigation failure leaves the page intact.
      }
      if (typeof runtime.showArea === "function" && command.startsWith("#/config")) void runtime.showArea("config");
      return;
    }
    if (typeof runtime.send === "function") void runtime.send(command);
  };

  /**
   * S-184 — one transcript entry. Visible text is markdown rendered with
   * `textContent`; source-bearing entries are replaced while the source is
   * hidden. The stored text is untouched, so the next render restores it.
   */
  const renderTranscriptEntry = (message, technical) => {
    const article = document.createElement("article");
    const quiet = message.role === "action" || message.quiet === true ? " quiet" : "";
    article.className = `message ${message.role}${technical ? " technical" : ""}${message.error ? " error" : ""}${quiet}`;
    const who = document.createElement("div");
    who.className = "who";
    who.textContent = technical ? technicalLabel(message.role) : roleLabel(message.role);
    const body = document.createElement("div");
    body.className = "body";
    article.append(who, body);

    const text = transcriptText(message, runtime.state.sourceVisibility);
    if (message.error !== null && message.error !== undefined) {
      const presentation = providerErrorPresentation(message.error, message.provider, { includeLegacyHint: true });
      renderProviderErrorBody(body, presentation, document, runChatAction);
    } else if (message.role === "system" && (message.plain === true || typeof message.level === "string")) {
      if (typeof message.level === "string") article.classList.add("system-notice", `level-${message.level}`);
      renderNoticeBody(body, text, document, runChatAction);
    } else if (message.role === "action" || message.plain === true) {
      renderPlainText(body, text, document);
    } else {
      markdown.renderMarkdown(body, text, document);
      renderMathBlocks(body, document);
    }
    return article;
  };

  const renderConversation = () => {
    // S-211 — while a material is open, its keyed stream is the only source of
    // messages; the global stream never leaks another material into this pane.
    const transcript = learnerTranscript(runtime.activeMaterialState());
    runtime.messagesHost.replaceChildren();
    for (const message of transcript.visible) {
      runtime.messagesHost.append(renderTranscriptEntry(message, false));
    }
    if (runtime.showTechnical && transcript.technical.length > 0) {
      const technical = document.createElement("section");
      technical.className = "technical-entries";
      technical.setAttribute("aria-label", TECHNICAL_LABEL);
      for (const message of transcript.technical) {
        technical.append(renderTranscriptEntry(message, true));
      }
      runtime.messagesHost.append(technical);
    }
    runtime.conversation.scrollTop = runtime.conversation.scrollHeight;
  };
  runtime.renderConversation = renderConversation;

  // S-179 — the widget is a formatted card (target, phase, budget), not raw lines.
  // S-187 — it only appears while a session is actually running.
  // S-191 — that one card speaks plain Portuguese; the parsed engine rows are
  // only shown under "detalhes técnicos".
  const widgetSection =
    typeof runtime.widget.closest === "function"
      ? runtime.widget.closest(".widget")
      : (runtime.widget.parentElement ?? runtime.widget);
  const renderWidget = () => {
    const activeView = runtime.activeSessionView;
    const detachedTraining =
      activeView !== null &&
      typeof activeView === "object" &&
      activeView.mode === "diagnostic" &&
      (runtime.sessionDetached === true || (runtime.currentArea !== "concursos" && runtime.currentArea !== "estudar"));
    const visible = (runtime.studyActive || runtime.examActive) && !detachedTraining;
    if (widgetSection !== null && widgetSection !== undefined) widgetSection.hidden = !visible;
    // S-222 — a hidden session card keeps no stale empty-state copy in the shell.
    if (!visible) {
      if (
        runtime.widget !== null &&
        runtime.widget !== undefined &&
        typeof runtime.widget.replaceChildren === "function"
      ) {
        runtime.widget.replaceChildren();
      }
      return;
    }
    widgetCard.renderWidgetCard(
      runtime.widget,
      { status: runtime.state.status, lines: runtime.state.widget },
      document,
      {
        technical: runtime.showTechnical,
      },
    );
  };
  runtime.renderWidget = renderWidget;
}

/**
 * S-180 — the modal dialog queue and its replay of pending dialogs on load.
 */
export function mountDialogs(runtime) {
  const { document, token } = runtime;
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
      if (response.status === 503) runtime.setConnection("Pi encerrou");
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

  runtime.dialogs = dialogs;
  runtime.loadPendingDialogs = loadPendingDialogs;
  return { dialogs, loadPendingDialogs };
}

/** S-250 — the label a clicked button contributes to the quiet action line. */
function actionLabelForButton(node) {
  if (node === null || node === undefined) return "ação";
  let label = "";
  if (typeof node.getAttribute === "function") {
    const aria = node.getAttribute("aria-label");
    if (typeof aria === "string" && aria.trim().length > 0) label = aria.trim();
  }
  if (label.length === 0) label = String(node.textContent ?? "").trim();
  if (label.length === 0 && typeof node.title === "string" && node.title.trim().length > 0) label = node.title.trim();
  if (label.length === 0) label = "ação";
  if (label === "Estudar" && typeof node.closest === "function" && typeof node.querySelector === "function") {
    const row = node.closest(".library-chapter");
    if (row !== null && row !== undefined) {
      const line = row.querySelector(".library-chapter-line");
      const chapter = line === null || line === undefined ? "" : String(line.textContent ?? "").trim();
      if (chapter.length > 0) {
        const short = chapter.split(" · ").slice(0, 2).join(" · ");
        if (short.length > 0) return `Estudar · ${short}`;
      }
    }
  }
  return label;
}

const capturedActionDocuments = new WeakSet();

/**
 * S-181/S-211 — the composer's cancel button, input send/echo and local notices.
 */
export function mountInput(runtime) {
  const { document, token, form } = runtime;
  let pendingAction = null;
  const composer = { pending: false };
  const field =
    runtime.field ?? (typeof document?.getElementById === "function" ? document.getElementById("text") : null);
  let composerFocused = false;
  let userTurnRunning = false;

  const setClassToken = (node, token, on) => {
    if (node === null || node === undefined) return;
    if (typeof node.classList?.toggle === "function") {
      node.classList.toggle(token, on === true);
      return;
    }
    const tokens = String(node.className ?? "")
      .split(/\s+/u)
      .filter((part) => part.length > 0 && part !== token);
    if (on === true) tokens.push(token);
    node.className = tokens.join(" ");
  };

  const syncComposerState = () => {
    if (form === null || form === undefined) return;
    const filled = field !== null && field !== undefined && typeof field.value === "string" && field.value.length > 0;
    setClassToken(form, "composer--focused", composerFocused);
    setClassToken(form, "composer--filled", filled);
  };

  if (field !== null && field !== undefined && typeof field.addEventListener === "function") {
    field.addEventListener("focus", () => {
      composerFocused = true;
      syncComposerState();
    });
    field.addEventListener("blur", () => {
      composerFocused = false;
      syncComposerState();
    });
    field.addEventListener("input", syncComposerState);
    field.addEventListener("change", syncComposerState);
  }
  syncComposerState();

  // S-250 — any button created in this document reports its label before its
  // click handler runs; send() turns that into a quiet action line.
  if (
    document !== null &&
    document !== undefined &&
    typeof document.createElement === "function" &&
    !capturedActionDocuments.has(document)
  ) {
    capturedActionDocuments.add(document);
    const originalCreateElement = document.createElement;
    document.createElement = function patchedCreateElement(tag, ...args) {
      const node = originalCreateElement.call(this, tag, ...args);
      if (
        String(tag).toLowerCase() === "button" &&
        node !== null &&
        node !== undefined &&
        typeof node.addEventListener === "function"
      ) {
        const originalAddEventListener = node.addEventListener;
        node.addEventListener = function patchedButtonAddEventListener(type, listener, options) {
          if (type === "click" && typeof listener === "function") {
            return originalAddEventListener.call(
              this,
              "click",
              function capturedButtonClick(event) {
                pendingAction = { label: actionLabelForButton(node), at: Date.now() };
                composer.pending = false;
                return listener.call(this, event);
              },
              options,
            );
          }
          return originalAddEventListener.call(this, type, listener, options);
        };
      }
      return node;
    };
  }

  // S-250 — only text submitted in the composer is the learner's message.
  if (form !== null && form !== undefined && typeof form.addEventListener === "function") {
    form.addEventListener("submit", () => {
      composer.pending = true;
      pendingAction = null;
      setTimeout(() => {
        composer.pending = false;
        syncComposerState();
      }, 0);
    });
  }

  const notifyLocally = (message, type) => {
    runtime.state = applyPiRecord(runtime.state, {
      type: "extension_ui_request",
      method: "notify",
      message,
      notifyType: type,
    });
    runtime.render();
  };
  runtime.notifyLocally = notifyLocally;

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
  runtime.cancelButton = cancelButton;
  const resetCancel = () => {
    userTurnRunning = false;
    cancelButton.hidden = true;
  };
  runtime.resetCancel = resetCancel;
  runtime.hideCancelForReading = () => {
    if (!userTurnRunning) cancelButton.hidden = true;
  };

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
        if (response.status === 503) runtime.setConnection("Pi encerrou");
        notifyLocally(
          noticeFormat.clientErrorNotice("Não consegui cancelar o pedido. Tente de novo.", detail),
          "error",
        );
      }
    } catch (error) {
      notifyLocally(noticeFormat.clientErrorNotice("Não consegui cancelar o pedido. Tente de novo.", error), "error");
    } finally {
      cancelButton.disabled = false;
    }
  };
  runtime.abortRun = abortRun;

  const send = async (text, options = null) => {
    const fromComposer =
      (options !== null && typeof options === "object" && options.composer === true) || composer.pending === true;
    composer.pending = false;
    const action =
      !fromComposer && pendingAction !== null && Date.now() - pendingAction.at <= 15_000 ? pendingAction : null;
    pendingAction = null;
    // S-181 — text from the composer is the learner's message; a button command
    // is a quiet action line before the result (S-250).
    // S-192 — answering, resuming or closing a stale session is activity again.
    if (runtime.idleSessionView !== null) runtime.session.rememberSession(runtime.idleSessionView);
    userTurnRunning = fromComposer || action !== null;
    const echoFor = (state) => {
      if (fromComposer) return echoLearnerCommand(state, text);
      if (action !== null) return echoActionCommand(state, action.label, text);
      return state;
    };
    // S-211 — the echo belongs to the open material's conversation, not to the
    // global stream another material would show.
    if (runtime.studyMaterialId !== null) {
      const stream = runtime.materialStream(runtime.materialStreams, runtime.studyMaterialId) ?? estudar.initialState();
      runtime.materialStreams = runtime.storeMaterialStream(
        runtime.materialStreams,
        runtime.studyMaterialId,
        echoFor(stream),
      );
    } else {
      runtime.state = echoFor(runtime.state);
    }
    if (
      typeof runtime.noteExamEvent === "function" &&
      /^\/(?:exam|contest-decide)\b/u.test(String(text ?? "").trim())
    ) {
      runtime.noteExamEvent();
    }
    runtime.render();
    const reading = document?.body?.classList?.contains?.("estudar-reading") === true;
    cancelButton.hidden = reading && !userTurnRunning;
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
        if (response.status === 503) runtime.setConnection("Pi encerrou");
        notifyLocally(
          noticeFormat.clientErrorNotice("Não consegui enviar sua mensagem. Tente de novo.", detail),
          "error",
        );
        resetCancel();
      }
    } catch (error) {
      notifyLocally(noticeFormat.clientErrorNotice("Não consegui enviar sua mensagem. Tente de novo.", error), "error");
      resetCancel();
    }
  };
  runtime.send = send;
  return { notifyLocally, abortRun, send };
}

/**
 * S-250 — a balance or key failure becomes the header's model-chip state; a
 * later successful assistant call clears it.
 */
export function noteProviderOutcome(runtime, record) {
  if (
    record === null ||
    typeof record !== "object" ||
    record.type !== "message_end" ||
    record.message === null ||
    typeof record.message !== "object" ||
    record.message.role !== "assistant"
  ) {
    return;
  }
  const message = record.message;
  const raw = typeof message.errorMessage === "string" ? message.errorMessage : "";
  const failed = message.stopReason === "error" || raw.trim().length > 0;
  const current = runtime.headerState !== null && typeof runtime.headerState === "object" ? runtime.headerState : {};
  const refresh = () => {
    if (
      runtime.header !== null &&
      runtime.header !== undefined &&
      typeof runtime.header.updateModelChip === "function"
    ) {
      runtime.header.updateModelChip();
    } else if (typeof runtime.updateHeaderChrome === "function") {
      runtime.updateHeaderChrome();
    }
  };
  if (failed) {
    const kind = providerErrorKind(raw);
    if (kind === "balance" || kind === "key") {
      runtime.headerState = {
        ...current,
        modelState: kind === "balance" ? "sem saldo" : "chave recusada",
      };
      refresh();
    }
    return;
  }
  const succeeded =
    message.stopReason === undefined ||
    message.stopReason === "stop" ||
    message.stopReason === "toolUse" ||
    message.stopReason === "length";
  const stale =
    typeof current.modelState === "string" &&
    (current.modelState.includes("sem saldo") || current.modelState.includes("chave recusada"));
  if (succeeded && stale) {
    const next = { ...current };
    delete next.modelState;
    runtime.headerState = next;
    refresh();
  }
}

function isExamEventRecord(record) {
  if (record === null || typeof record !== "object") return false;
  if (typeof record.type === "string" && record.type.toLowerCase().startsWith("exam")) return true;
  return (
    record.type === "extension_ui_request" &&
    record.method === "notify" &&
    typeof record.message === "string" &&
    /simulado|treino diagn[oó]stico|exame/iu.test(record.message)
  );
}

/**
 * S-142 — the SSE stream, its per-event handlers and the initial widget snapshot.
 */
export function attachStream(runtime) {
  const { token } = runtime;
  // S-250 — drop the material wrapper's sequential page refresh; the core
  // refresh loads the pages in the same coalesced cycle.
  if (typeof runtime.refreshStudyCore === "function") runtime.refreshStudy = runtime.refreshStudyCore;
  const stream = new EventSource(`/api/events?t=${encodeURIComponent(token)}`);
  stream.addEventListener("open", () => {
    runtime.setConnection("conectado");
    // A page opened after a command asked something still sees the dialog.
    void runtime.loadPendingDialogs();
  });
  stream.addEventListener("pi", (message) => {
    let record;
    try {
      record = JSON.parse(message.data);
    } catch {
      return;
    }
    if (
      record !== null &&
      typeof record === "object" &&
      (record.type === "session" || record.type === "session_start" || record.type === "new_session")
    ) {
      clearSeenNotices(runtime);
    }
    noteProviderOutcome(runtime, record);
    if (isExamEventRecord(record) && typeof runtime.noteExamEvent === "function") runtime.noteExamEvent();
    if (uiDialog.isDialogRequest(record)) runtime.dialogs.enqueue(record);
    // S-203 — `/scan` answers with a notify carrying the transcription; that is
    // what the confirm/edit/discard card shows, not a command hint.
    if (
      runtime.awaitingScan &&
      record !== null &&
      typeof record === "object" &&
      record.method === "notify" &&
      typeof record.message === "string"
    ) {
      runtime.awaitingScan = false;
      if (record.notifyType !== "error") runtime.showScanCard(record.message);
    }
    if (record.type === "agent_settled") {
      if (typeof runtime.resetCancel === "function") runtime.resetCancel();
      else runtime.cancelButton.hidden = true;
    }
    if (
      typeof runtime.capturePiRecordForMaterialOpen === "function" &&
      runtime.capturePiRecordForMaterialOpen(record) === true
    ) {
      // S-279 — a record that arrives while a material opens belongs to that
      // opening; openMaterial routes it once the server answers.
      runtime.render();
      void runtime.refreshExam();
      void runtime.refreshStudy();
      return;
    }
    routePiRecord(runtime, record);
    runtime.render();
    void runtime.refreshExam();
    void runtime.refreshStudy();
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
    // S-222 — a restarted Pi session starts with a clean notice replay marker.
    clearSeenNotices(runtime);
    runtime.catalog = payload;
    runtime.header.updateModelChip();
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
      // S-222 — the server replays its last model notice on reload; only a
      // notice from the current Pi session is shown once.
      if (noticeWasShown(runtime, payload.message)) return;
      rememberNoticeShown(runtime, payload.message);
      runtime.headerState = {
        ...(runtime.headerState !== null && typeof runtime.headerState === "object" ? runtime.headerState : {}),
        modelState: payload.message,
      };
      runtime.notifyLocally(payload.message, "warning");
      if (typeof runtime.updateHeaderChrome === "function") runtime.updateHeaderChrome();
    }
  });
  stream.addEventListener("visibility", (message) => {
    let payload;
    try {
      payload = JSON.parse(message.data);
    } catch {
      return;
    }
    runtime.state = estudar.reduce(runtime.state, {
      type: "visibility",
      sourceVisibility: payload.sourceVisibility,
    });
    if (
      runtime.state.sourceVisibility === "visible" &&
      runtime.requestedSources.length > 0 &&
      runtime.state.sourceElements.length === 0
    ) {
      runtime.state = estudar.reduce(runtime.state, { type: "source", elements: runtime.requestedSources });
    }
    runtime.renderSources();
    void runtime.refreshExam();
    void runtime.refreshStudy();
  });
  stream.addEventListener("pi_exit", () => {
    stream.close();
    runtime.dialogs.close();
    if (typeof runtime.resetCancel === "function") runtime.resetCancel();
    else runtime.cancelButton.hidden = true;
    runtime.state = estudar.reduce(runtime.state, { type: "pi_exit" });
    runtime.setConnection("Pi encerrou");
    runtime.render();
  });
  /**
   * S-271 — after a late reconnect (a sleeping laptop, for instance) the
   * server may already have exited because no page was open. A failed version
   * probe replaces the raw network failure with the closed-server message.
   */
  const probeServer = async () => {
    try {
      const view = runtime.window ?? globalThis;
      const fetchFn = typeof view?.fetch === "function" ? view.fetch.bind(view) : globalThis.fetch;
      if (typeof fetchFn !== "function") return;
      await fetchFn("/api/version", { headers: { "X-Learning-OS-Token": token } });
    } catch {
      runtime.setConnection(SERVER_CLOSED_MESSAGE);
    }
  };
  stream.addEventListener("error", () => {
    runtime.setConnection("reconectando…");
    void probeServer();
  });

  const loadWidget = async () => {
    try {
      const response = await fetch("/api/widget", { headers: { "X-Learning-OS-Token": token } });
      if (!response.ok) return;
      const snapshot = await response.json();
      if (Array.isArray(snapshot.widget)) {
        runtime.state = estudar.reduce(runtime.state, {
          type: "extension_ui_request",
          method: "setWidget",
          widgetLines: snapshot.widget,
        });
      }
      runtime.state = estudar.reduce(runtime.state, {
        type: "extension_ui_request",
        method: "setStatus",
        statusText: snapshot.status,
      });
      runtime.renderWidget();
      runtime.render();
    } catch {
      // S-271 — SSE is the primary source; a failed snapshot after the server
      // stopped shows the closed state, never a raw network error.
      runtime.setConnection(SERVER_CLOSED_MESSAGE);
    }
  };
  runtime.loadWidget = loadWidget;
  return { stream, loadWidget };
}
