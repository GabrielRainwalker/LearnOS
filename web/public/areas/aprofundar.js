/**
 * S-227 — the plain-words, hairline-list screen: the page header belongs to the
 * shell (S-222), lists use the S-253 `.rule-list` separators and labels use
 * `.kicker`; the area stylesheet keeps layout only.
 *
 * Only an unlocked subject can open a comparison: the button sends `/deepen
 * <target>`; a locked one shows what unlocks it in plain words, offers
 * `/study <target>`, and never offers a comparison. The synthesis is shown as
 * three separate sections (what the learner already knows, what the other
 * sources add, where the sources diverge), each claim with the locator of every
 * source it cites. "Abrir e aprovar" goes through `/approve-synthesis`, and
 * "Praticar o que é novo" through `/deepen practice`.
 *
 * The page never writes pedagogical state: every action goes through
 * `/api/input`, exactly like the other areas.
 */
export const AREA_ID = "aprofundar";
export const PLACEHOLDER_SPEC = "S-160";

const SESSION_TOKEN =
  typeof window === "undefined" || typeof window.location?.href !== "string"
    ? ""
    : (new URL(window.location.href).searchParams.get("t") ?? "");
const MODULE_SUFFIX = SESSION_TOKEN.length > 0 ? `?t=${encodeURIComponent(SESSION_TOKEN)}` : "";
const ui = await import(`../ui.js${MODULE_SUFFIX}`);
const noticeFormat = await import(`../shell/notice-format.js${MODULE_SUFFIX}`);

const SECTIONS = [
  { kind: "common", label: "O que você já sabe" },
  { kind: "added", label: "O que as outras fontes acrescentam" },
  { kind: "divergence", label: "Onde as fontes divergem" },
];

const PHASE_LABELS = {
  formulate: "formular",
  first_solution: "primeira solução",
  critique: "crítica",
  revision: "revisão",
  evaluation: "avaliação",
  closed: "encerrada",
};

const ENTRY_LABELS = {
  question: "pergunta",
  first_solution: "primeira solução",
  critique: "crítica",
  revision: "revisão",
  evaluation: "avaliação",
};

const SYNTHESIS_STATUS_LABELS = {
  draft: "rascunho",
  approved: "aprovada",
  rejected: "recusada",
};

const CANDIDATE_MODE_LABELS = {
  suggest: "sugestão",
  search: "busca",
};

const CANDIDATE_STATUS_LABELS = {
  proposed: "à espera de decisão",
  approved: "aprovada",
  rejected: "recusada",
};

function plainLabel(map, value, fallback) {
  return map[value] ?? fallback;
}

/**
 * S-200 — `EXPLORATION_LINE` in `extensions/learning-os/widget.ts`, published
 * verbatim through `/api/widget`. Free conversation lives in Pi's memory, so
 * the status line is the only structured-enough signal the router can read.
 */
const EXPLORATION_STATUS_PREFIX = "modo exploração";

function element(documentRef, tag, className, text) {
  const node = documentRef.createElement(tag);
  if (className) node.className = className;
  if (text !== undefined) node.textContent = text;
  return node;
}

function button(documentRef, label, onClick, dataCommand, kind = "secondary") {
  const node = ui.button(documentRef, { label, kind, className: "area-action", onClick });
  return markCommand(node, dataCommand);
}

/** S-197 — the command the control sends, in the map's `data-command` form. */
function markCommand(node, command) {
  if (typeof command === "string" && command.trim().length > 0) {
    node.setAttribute("data-command", command.trim().replace(/^\/+/, ""));
  }
  return node;
}

function sectionTitle(documentRef, text) {
  return element(documentRef, "h2", "card__title aprofundar-section-title", text);
}

function actionFor(view, label) {
  return (view.actions ?? []).find((action) => action !== null && typeof action === "object" && action.label === label);
}

/** One command argument: quoted only when it would otherwise split into tokens. */
function commandArgument(value) {
  const text = String(value ?? "")
    .trim()
    .replace(/"/gu, "'");
  if (text === "") return "";
  return /[\s"]/u.test(text) ? `"${text}"` : text;
}

function fieldValue(control) {
  return control !== null && typeof control.value === "string" ? control.value.trim() : "";
}

/** S-200 — "Conversa livre" starts `/explore [tema]`; the banner only reads state. */
export function renderExplore(view, body, onCommand, documentRef = globalThis.document) {
  const section = element(documentRef, "section", "aprofundar-explore");
  section.append(sectionTitle(documentRef, "Conversa livre"));

  if (view.exploring === true) {
    const banner = element(documentRef, "div", "aprofundar-banner on");
    banner.append(
      element(documentRef, "strong", undefined, "conversa livre ligada"),
      element(documentRef, "span", "area-note", "o tutor não está seguindo um exercício agora"),
      button(documentRef, "Voltar ao tutor", () => onCommand("/explore stop"), "explore stop"),
    );
    section.append(banner);
  }

  const topic = ui.input(documentRef, { className: "input aprofundar-explore-topic", ariaLabel: "Tema" });
  section.append(ui.field(documentRef, { label: "Tema (opcional)", control: topic }));
  const actions = element(documentRef, "div", "aprofundar-form-actions");
  actions.append(
    button(
      documentRef,
      "Conversa livre",
      () => {
        const value = fieldValue(topic);
        onCommand(value === "" ? "/explore" : `/explore ${commandArgument(value)}`);
      },
      "explore",
      "primary",
    ),
  );
  section.append(actions);
  section.append(
    element(
      documentRef,
      "p",
      "area-note",
      "sem exercício ativo: as respostas aqui não contam como prática; o botão Voltar ao tutor encerra a conversa livre.",
    ),
  );
  body.append(section);
}

/** S-200 — the investigation card: start, first solution, status and close. */
export function renderInvestigate(view, body, onCommand, documentRef = globalThis.document) {
  const section = element(documentRef, "section", "aprofundar-investigate");
  section.append(sectionTitle(documentRef, "Investigar"));
  const investigation = view.investigation ?? null;

  if (investigation !== null && typeof investigation === "object") {
    const cardNode = element(documentRef, "article", "aprofundar-investigation-card open");
    cardNode.append(element(documentRef, "strong", undefined, investigation.question ?? investigation.investigationId));
    cardNode.append(
      element(
        documentRef,
        "span",
        "area-note",
        `etapa: ${plainLabel(PHASE_LABELS, investigation.phase, "em andamento")} · ${Number(investigation.entryCount ?? 0)} entrada(s)`,
      ),
    );
    if (investigation.lastEntry !== null && typeof investigation.lastEntry === "object") {
      cardNode.append(
        element(
          documentRef,
          "p",
          "aprofundar-investigation-last",
          `${plainLabel(ENTRY_LABELS, investigation.lastEntry.kind, "registro")}: ${investigation.lastEntry.text}`,
        ),
      );
    }

    const prediction = ui.textarea(documentRef, {
      className: "textarea aprofundar-investigation-prediction",
      ariaLabel: "Primeira solução",
    });
    cardNode.append(ui.field(documentRef, { label: "Sua primeira solução (previsão)", control: prediction }));
    // The first solution is the learner's own production, an utterance rather
    // than `/investigate prediction`: it carries no `data-command`. The map
    // entry stays on "Ver a previsão do tutor" below.
    cardNode.append(
      button(documentRef, "Enviar a primeira solução", () => {
        const value = fieldValue(prediction);
        if (value !== "") onCommand(value);
      }),
    );
    cardNode.append(button(documentRef, "Ver o estado", () => onCommand("/investigate status"), "investigate status"));
    cardNode.append(button(documentRef, "Encerrar", () => onCommand("/investigate close"), "investigate close"));
    section.append(cardNode);
  } else {
    const question = ui.input(documentRef, {
      className: "input aprofundar-investigate-question",
      ariaLabel: "Pergunta da investigação",
    });
    section.append(ui.field(documentRef, { label: "Pergunta", control: question }));
    const actions = element(documentRef, "div", "aprofundar-form-actions");
    actions.append(
      button(
        documentRef,
        "Investigar",
        () => {
          const value = fieldValue(question);
          onCommand(value === "" ? "/investigate" : `/investigate ${commandArgument(value)}`);
        },
        "investigate",
        "primary",
      ),
      button(
        documentRef,
        "Ver a previsão do tutor",
        () => onCommand("/investigate prediction"),
        "investigate prediction",
      ),
    );
    section.append(actions);
    section.append(
      element(
        documentRef,
        "p",
        "area-note",
        "a investigação não conta como prática: primeiro a sua solução, depois a crítica, a revisão e a avaliação.",
      ),
    );
  }

  body.append(section);
}

/** S-200 — the drafts list: approve, review or reject with a reason. */
export function renderSynthesisDesk(view, body, onCommand, documentRef = globalThis.document) {
  const section = element(documentRef, "section", "aprofundar-synthesis-desk");
  const heading = element(documentRef, "div", "aprofundar-section-heading");
  heading.append(sectionTitle(documentRef, "Sínteses"));
  heading.append(
    button(
      documentRef,
      "Gerar síntese",
      () => {
        const selected = view.selected;
        onCommand(selected ? `/synthesize ${selected}` : "/synthesize");
      },
      "synthesize",
    ),
  );
  heading.append(
    button(
      documentRef,
      "Ver a síntese aprovada",
      () => {
        const selected = view.selected;
        onCommand(selected ? `/synthesis ${selected}` : "/synthesis");
      },
      "synthesis",
    ),
  );
  section.append(heading);

  const drafts = Array.isArray(view.drafts) ? view.drafts : [];
  if (drafts.length === 0) {
    section.append(element(documentRef, "p", "area-note", "nenhum rascunho de síntese esperando decisão."));
    body.append(section);
    return;
  }

  const list = element(documentRef, "ul", "rule-list aprofundar-draft-list");
  const subjects = Array.isArray(view.subjects) ? view.subjects : [];
  for (const draft of drafts) {
    if (draft === null || typeof draft !== "object") continue;
    const row = element(documentRef, "li", "aprofundar-draft");
    row.setAttribute("data-synthesis", String(draft.synthesisId ?? ""));
    const subject = subjects.find(
      (candidate) => candidate !== null && typeof candidate === "object" && candidate.targetId === draft.targetId,
    );
    const title = subject?.statement || "Síntese";
    row.append(
      element(
        documentRef,
        "span",
        "aprofundar-draft-title",
        `${title} · versão ${draft.version} · ${draft.statementCount} afirmação(ões) · ${draft.flaggedCount} marcada(s)`,
      ),
    );

    const approve =
      Number(draft.flaggedCount ?? 0) > 0
        ? `/approve-synthesis ${draft.synthesisId} --confirm --accept-flagged`
        : `/approve-synthesis ${draft.synthesisId} --confirm`;
    row.append(button(documentRef, "Aprovar", () => onCommand(approve), "approve-synthesis"));
    row.append(
      button(documentRef, "Revisar", () => onCommand(`/approve-synthesis ${draft.synthesisId}`), "approve-synthesis"),
    );

    const reject = button(
      documentRef,
      "Rejeitar",
      () => openRejectReason(row, draft, onCommand, documentRef),
      "reject-synthesis",
    );
    row.append(reject);
    list.append(row);
  }
  section.append(list);
  section.append(
    element(documentRef, "p", "area-note", "rejeitar pede o motivo antes de enviar; o motivo fica anotado no caderno."),
  );
  body.append(section);
}

/** The S-180-style input the learner answers before `/reject-synthesis` is sent. */
function openRejectReason(row, draft, onCommand, documentRef) {
  const existing = row.querySelector?.(".aprofundar-reject-form");
  if (existing !== null && existing !== undefined) return;

  const form = element(documentRef, "div", "aprofundar-reject-form");
  form.setAttribute("role", "dialog");
  form.setAttribute("aria-label", `Motivo para rejeitar ${draft.synthesisId}`);
  const reason = ui.input(documentRef, {
    className: "input aprofundar-reject-reason",
    ariaLabel: "Motivo da rejeição",
  });
  form.append(ui.field(documentRef, { label: "Motivo da rejeição", control: reason }));
  form.append(
    button(
      documentRef,
      "Rejeitar mesmo assim",
      () => {
        const value = fieldValue(reason);
        if (value === "") return;
        onCommand(`/reject-synthesis ${draft.synthesisId} ${commandArgument(value)}`);
      },
      "reject-synthesis",
    ),
  );
  form.append(button(documentRef, "Cancelar", () => form.remove(), undefined));
  row.append(form);
  reason.focus?.();
}

/** Draws the subject list. A locked subject carries its reason, never a comparison command. */
export function renderSubjects(view, body, onCommand, documentRef = globalThis.document) {
  const section = element(documentRef, "section", "aprofundar-subjects");
  section.append(sectionTitle(documentRef, "Assuntos liberados"));

  const subjects = Array.isArray(view.subjects) ? view.subjects : [];
  const list = element(documentRef, "ul", "rule-list aprofundar-subject-list");
  for (const subject of subjects) {
    const row = element(
      documentRef,
      "li",
      subject.comparisonOpen ? "aprofundar-subject open" : "aprofundar-subject locked",
    );
    const actions = [];
    if (subject.comparisonOpen) {
      actions.push(button(documentRef, "Comparar fontes", () => onCommand(`/deepen ${subject.targetId}`), "deepen"));
      if (view.closed !== true) {
        actions.push(
          button(
            documentRef,
            "Estado da comparação",
            () => onCommand(`/deepen status ${subject.targetId}`),
            "deepen status",
          ),
        );
      }
    } else {
      actions.push(button(documentRef, "Estudar este", () => onCommand(`/study ${subject.targetId}`), "study"));
    }
    row.append(
      ui.actionRow(documentRef, {
        title: subject.statement || "Assunto",
        meta: subject.comparisonOpen
          ? "Liberado para aprofundar"
          : "Para liberar: acertar sem ajuda e com a fonte fechada, depois um item novo do mesmo tipo.",
        actions,
      }),
    );
    list.append(row);
  }
  if (subjects.length > 0) section.append(list);

  if (subjects.length === 0) {
    section.append(
      element(
        documentRef,
        "p",
        "area-note",
        "Nenhum assunto liberado ainda: um assunto só libera quando você acerta sem ajuda, com a fonte fechada, em Estudar.",
      ),
    );
    section.append(button(documentRef, "Ver a biblioteca", () => onCommand("/library"), "library"));
  }

  body.append(section);
}

/** Draws the approved library sources of the subject and the finder candidates. */
export function renderSources(view, body, onCommand, documentRef = globalThis.document) {
  const section = element(documentRef, "section", "aprofundar-sources");
  const heading = element(documentRef, "div", "aprofundar-section-heading");
  heading.append(sectionTitle(documentRef, "Fontes da comparação"));
  const find = actionFor(view, "Procurar livros e artigos");
  heading.append(
    button(
      documentRef,
      "Procurar livros e artigos",
      () => {
        onCommand(find ? find.command : `/sources find ${view.selected ?? ""} --mode suggest`);
      },
      "sources find",
    ),
  );
  const subject = view.selected ? ` ${view.selected}` : "";
  heading.append(
    button(documentRef, "Candidatos a fonte", () => onCommand(`/sources candidates${subject}`), "sources candidates"),
  );
  heading.append(button(documentRef, "Listar candidatos", () => onCommand(`/sources list${subject}`), "sources list"));
  section.append(heading);

  if ((view.sources ?? []).length === 0) {
    section.append(element(documentRef, "p", "area-note", "Nenhuma fonte importada para este assunto."));
  }

  const list = element(documentRef, "ul", "rule-list aprofundar-source-list");
  for (const source of view.sources ?? []) {
    const item = element(documentRef, "li", "aprofundar-source");
    item.append(element(documentRef, "strong", undefined, source.title ?? "Fonte sem título"));
    item.append(element(documentRef, "span", "kicker aprofundar-tag", source.role === "base" ? "base" : "comparação"));
    item.append(element(documentRef, "span", "area-note", source.label));
    if (source.inSynthesis) item.append(element(documentRef, "span", "kicker aprofundar-tag ok", "na síntese"));
    list.append(item);
  }
  section.append(list);

  if ((view.candidates ?? []).length > 0) {
    const candidates = element(documentRef, "ul", "rule-list aprofundar-candidate-list");
    for (const candidate of view.candidates) {
      const item = element(documentRef, "li", "aprofundar-candidate");
      item.append(element(documentRef, "span", undefined, candidate.title ?? "Título oculto"));
      item.append(
        element(
          documentRef,
          "span",
          "kicker aprofundar-tag",
          plainLabel(CANDIDATE_MODE_LABELS, candidate.mode, "busca"),
        ),
      );
      item.append(
        element(
          documentRef,
          "span",
          "kicker aprofundar-tag",
          plainLabel(CANDIDATE_STATUS_LABELS, candidate.status, "em análise"),
        ),
      );
      if (candidate.status === "proposed") {
        item.append(
          button(
            documentRef,
            "Aprovar fonte",
            () => onCommand(`/sources approve ${candidate.candidateId}`),
            "sources approve",
          ),
        );
        item.append(
          button(
            documentRef,
            "Recusar fonte",
            () => onCommand(`/sources reject ${candidate.candidateId}`),
            "sources reject",
          ),
        );
      }
      candidates.append(item);
    }
    section.append(candidates);
  }

  body.append(section);
}

/** Draws the newest synthesis version with one line and locators per claim. */
export function renderSynthesis(view, body, onCommand, documentRef = globalThis.document) {
  const section = element(documentRef, "section", "aprofundar-synthesis");
  const synthesis = view.synthesis;

  if (synthesis === null || synthesis === undefined) {
    section.append(sectionTitle(documentRef, "Síntese comparada"));
    section.append(
      element(
        documentRef,
        "p",
        "area-note",
        "Ainda não há síntese comparada; use Comparar fontes depois de liberar o assunto.",
      ),
    );
    body.append(section);
    return;
  }

  const heading = element(documentRef, "div", "aprofundar-section-heading");
  heading.append(sectionTitle(documentRef, `Síntese comparada · versão ${synthesis.version}`));
  heading.append(
    element(
      documentRef,
      "span",
      "kicker aprofundar-tag",
      plainLabel(SYNTHESIS_STATUS_LABELS, synthesis.status, "em revisão"),
    ),
  );
  if (synthesis.status === "draft") {
    const approve = actionFor(view, "Abrir e aprovar");
    const flagged = (synthesis.sections ?? []).some((group) =>
      (group.statements ?? []).some((statement) => statement.flagged === true),
    );
    heading.append(
      button(
        documentRef,
        "Abrir e aprovar",
        () => {
          if (approve) {
            onCommand(`${approve.command} --confirm${flagged ? " --accept-flagged" : ""}`);
            return;
          }
          onCommand(`/approve-synthesis ${synthesis.synthesisId} --confirm${flagged ? " --accept-flagged" : ""}`);
        },
        "approve-synthesis",
      ),
    );
  }
  if (synthesis.status === "approved") {
    const redo = actionFor(view, "Refazer com as fontes novas");
    heading.append(
      button(
        documentRef,
        "Refazer com as fontes novas",
        () => {
          onCommand(redo ? redo.command : `/deepen ${view.selected ?? ""}`);
        },
        "deepen",
      ),
    );
  }
  section.append(heading);

  if (view.closed) {
    section.append(
      element(
        documentRef,
        "p",
        "area-note",
        `${synthesis.statementCount} afirmação(ões) guardada(s); abra a fonte para ver o texto e os locais.`,
      ),
    );
  }

  for (const definition of SECTIONS) {
    const group = (synthesis.sections ?? []).find((sectionView) => sectionView.kind === definition.kind);
    if (group === undefined || group.statements.length === 0) continue;

    const block = element(documentRef, "div", `aprofundar-section ${definition.kind}`);
    block.append(element(documentRef, "h3", "kicker aprofundar-section-title", definition.label));
    const list = element(documentRef, "ol", "rule-list aprofundar-claim-list");
    for (const statement of group.statements) {
      const item = element(documentRef, "li", "aprofundar-claim");
      item.append(element(documentRef, "p", "aprofundar-claim-text", statement.text || "—"));
      for (const locator of statement.locators ?? []) {
        item.append(
          element(
            documentRef,
            "span",
            "aprofundar-locator",
            `${locator.title ?? "Fonte sem título"} · ${locator.locator}`,
          ),
        );
      }
      if (statement.flagged) item.append(element(documentRef, "span", "kicker aprofundar-tag warn", "marcada"));
      list.append(item);
    }
    block.append(list);
    section.append(block);
  }

  if (synthesis.status === "approved") {
    const practice = actionFor(view, "Praticar o que é novo");
    const footer = element(documentRef, "div", "aprofundar-practice");
    footer.append(
      button(
        documentRef,
        "Praticar o que é novo",
        () => {
          onCommand(practice ? practice.command : `/deepen practice ${view.selected ?? ""}`);
        },
        "deepen practice",
      ),
    );
    footer.append(
      element(
        documentRef,
        "span",
        "area-note",
        "perguntas só sobre o que as outras fontes acrescentam, com a fonte fechada",
      ),
    );
    section.append(footer);
  }

  body.append(section);
}

export function renderAprofundar(view, body, onCommand, documentRef = globalThis.document) {
  body.replaceChildren();
  renderExplore(view, body, onCommand, documentRef);
  renderInvestigate(view, body, onCommand, documentRef);
  renderSubjects(view, body, onCommand, documentRef);
  renderSources(view, body, onCommand, documentRef);
  renderSynthesisDesk(view, body, onCommand, documentRef);
  renderSynthesis(view, body, onCommand, documentRef);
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

function selectedOf(documentRef) {
  try {
    const hash = documentRef?.defaultView?.location?.hash ?? globalThis.location?.hash ?? "";
    const match = /^#\/aprofundar(?:\/([^/?#]+))?/u.exec(hash);
    return match?.[1] === undefined ? "" : decodeURIComponent(match[1]);
  } catch {
    return "";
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
 * The router hook. With a live browser session it reads `/api/view/aprofundar`;
 * without one it paints a short note instead of failing.
 */
export function render(body, documentRef = globalThis.document) {
  const doc = documentRef ?? globalThis.document;
  const view = doc?.defaultView ?? null;
  const token = view === null ? "" : tokenOf(view);
  if (view === null || typeof view.fetch !== "function" || token === "") {
    body.replaceChildren();
    const section = element(doc, "section", "area-placeholder");
    section.append(
      element(doc, "h3", undefined, "em breve"),
      element(
        doc,
        "p",
        "area-note",
        `Abra esta área no navegador com a sessão ativa para ver o Aprofundar (spec ${PLACEHOLDER_SPEC}).`,
      ),
    );
    body.append(section);
    return body;
  }

  body.replaceChildren(ui.loading(doc, { onRetry: () => void reload() }));
  const selected = selectedOf(doc);
  const path = selected === "" ? "/api/view/aprofundar" : `/api/view/aprofundar?id=${encodeURIComponent(selected)}`;
  const onCommand = (command) => {
    void sendCommand(doc, token, command).then(() => reload());
  };

  const reload = async () => {
    try {
      const payload = await requestJson(doc, token, withToken(path, token));
      // S-200 — free conversation lives in Pi's memory, never in SQLite; the
      // status line it publishes is the only thing the server can read.
      try {
        const widget = await requestJson(doc, token, withToken("/api/widget", token));
        const lines = Array.isArray(widget?.widget) ? widget.widget : [];
        payload.exploring =
          (typeof widget?.status === "string" && widget.status.startsWith(EXPLORATION_STATUS_PREFIX)) ||
          lines.some((line) => typeof line === "string" && line.startsWith(EXPLORATION_STATUS_PREFIX));
      } catch {
        payload.exploring = false;
      }
      renderAprofundar(payload, body, onCommand, doc);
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
