/**
 * S-160 — the Aprofundar area: unlocked subjects, comparison sources and the
 * comparative synthesis.
 *
 * Only an unlocked subject can open a comparison: the button sends `/deepen
 * <target>`; a locked one shows why and sends nothing. The synthesis is shown
 * as three separate sections (what the learner already knows, what the other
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

const SECTIONS = [
  { kind: "common", label: "O que você já sabe" },
  { kind: "added", label: "O que as outras fontes acrescentam" },
  { kind: "divergence", label: "Onde as fontes divergem" },
];

function element(documentRef, tag, className, text) {
  const node = documentRef.createElement(tag);
  if (className) node.className = className;
  if (text !== undefined) node.textContent = text;
  return node;
}

function button(documentRef, label, onClick, dataCommand) {
  const node = ui.button(documentRef, { label, className: "area-action", onClick });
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
  return element(documentRef, "h2", "area-section-title", text);
}

function actionFor(view, label) {
  return (view.actions ?? []).find((action) => action !== null && typeof action === "object" && action.label === label);
}

/** Draws the subject list. A locked subject carries its reason, never a command. */
export function renderSubjects(view, body, onCommand, documentRef = globalThis.document) {
  const section = element(documentRef, "section", "aprofundar-subjects");
  section.append(sectionTitle(documentRef, "Assuntos liberados"));

  for (const subject of view.subjects ?? []) {
    const row = element(
      documentRef,
      "div",
      subject.comparisonOpen ? "aprofundar-subject open" : "aprofundar-subject locked",
    );
    row.append(element(documentRef, "strong", "aprofundar-subject-title", subject.statement || subject.targetId));
    row.append(
      element(
        documentRef,
        "span",
        subject.comparisonOpen ? "aprofundar-subject-note open" : "aprofundar-subject-note locked",
        subject.comparisonOpen ? "fluente · liberado" : (subject.reason ?? "bloqueado"),
      ),
    );
    if (subject.comparisonOpen) {
      row.append(button(documentRef, "Comparar fontes", () => onCommand(`/deepen ${subject.targetId}`), "deepen"));
    }
    section.append(row);
  }

  if ((view.subjects ?? []).length === 0) {
    section.append(
      element(
        documentRef,
        "p",
        "area-note",
        "Nenhum assunto liberado ainda: um assunto só libera quando você fica fluente nele em Estudar.",
      ),
    );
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
  section.append(heading);

  if ((view.sources ?? []).length === 0) {
    section.append(element(documentRef, "p", "area-note", "Nenhuma fonte importada para este assunto."));
  }

  const list = element(documentRef, "ul", "aprofundar-source-list");
  for (const source of view.sources ?? []) {
    const item = element(documentRef, "li", "aprofundar-source");
    item.append(element(documentRef, "strong", undefined, source.title ?? source.sourceId));
    item.append(element(documentRef, "span", "aprofundar-tag", source.role === "base" ? "base" : "comparação"));
    item.append(element(documentRef, "span", "area-note", source.label));
    if (source.inSynthesis) item.append(element(documentRef, "span", "aprofundar-tag ok", "na síntese"));
    list.append(item);
  }
  section.append(list);

  if ((view.candidates ?? []).length > 0) {
    const candidates = element(documentRef, "ul", "aprofundar-candidate-list");
    for (const candidate of view.candidates) {
      const item = element(documentRef, "li", "aprofundar-candidate");
      item.append(
        element(documentRef, "span", undefined, candidate.title ?? `${candidate.candidateId} (título oculto)`),
      );
      item.append(element(documentRef, "span", "aprofundar-tag", candidate.mode));
      item.append(element(documentRef, "span", "aprofundar-tag", candidate.status));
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
  heading.append(element(documentRef, "span", "aprofundar-tag", synthesis.status));
  if (synthesis.status === "draft") {
    const approve = actionFor(view, "Abrir e aprovar");
    heading.append(
      button(
        documentRef,
        "Abrir e aprovar",
        () => {
          onCommand(approve ? approve.command : `/approve-synthesis ${synthesis.synthesisId}`);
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
    block.append(element(documentRef, "h3", "aprofundar-section-title", definition.label));
    const list = element(documentRef, "ol", "aprofundar-claim-list");
    for (const statement of group.statements) {
      const item = element(documentRef, "li", "aprofundar-claim");
      item.append(element(documentRef, "p", "aprofundar-claim-text", statement.text || "—"));
      for (const locator of statement.locators ?? []) {
        item.append(
          element(
            documentRef,
            "span",
            "aprofundar-locator",
            `${locator.title ?? locator.sourceId} · ${locator.locator}`,
          ),
        );
      }
      if (statement.flagged) item.append(element(documentRef, "span", "aprofundar-tag warn", "marcada"));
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
  renderSubjects(view, body, onCommand, documentRef);
  renderSources(view, body, onCommand, documentRef);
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
      renderAprofundar(payload, body, onCommand, doc);
    } catch (error) {
      body.replaceChildren(element(doc, "p", "toast error", `falha ao carregar a área: ${String(error)}`));
    }
  };

  void reload();
  return body;
}
