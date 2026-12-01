/**
 * S-142 — the Biblioteca area.
 *
 * Source list, syntheses and videos, all with `textContent`: the server decides
 * what is visible, the page never reconstructs source material.
 */

function element(tag, className, text) {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text !== undefined) node.textContent = text;
  return node;
}
function actionButton(action, onCommand) {
  const button = element("button", "area-action", action.label);
  button.type = "button";
  button.addEventListener("click", () => onCommand(action.command));
  return button;
}

function appendActions(container, actions, onCommand) {
  for (const action of actions ?? []) {
    if (action !== null && typeof action === "object" && typeof action.command === "string") {
      container.append(actionButton(action, onCommand));
    }
  }
}

function appendList(title, lines) {
  const section = element("section", "area-group");
  section.append(element("h3", undefined, title));
  if (lines.length === 0) {
    section.append(element("p", "area-note", "nada registrado."));
    return section;
  }
  const list = element("ul", "area-list");
  for (const line of lines) {
    list.append(element("li", undefined, line));
  }
  section.append(list);
  return section;
}
export function renderLibrary(view, body, onCommand) {
  const closed = view.closed === true;
  body.append(
    element("p", "area-note", closed ? "fonte fechada: apenas ids e contagens." : "fonte visível: material completo."),
  );

  for (const source of view.sources ?? []) {
    const card = element("article", "library-source");
    const title = typeof source.title === "string" ? ` · ${source.title}` : "";
    card.append(element("h3", undefined, `${source.sourceId}${title}`));
    const pages = typeof source.pages === "number" ? `${source.pages} páginas · ` : "";
    card.append(
      element(
        "p",
        "area-note",
        `${pages}${source.blocks} blocos · ${source.figureCount} figuras${typeof source.edition === "string" ? ` · ${source.edition}` : ""}`,
      ),
    );
    if (Array.isArray(source.figureList) && source.figureList.length > 0) {
      const list = element("ul", "area-list");
      for (const figure of source.figureList) {
        list.append(element("li", undefined, `${figure.assetId} · ${figure.figureClass} · ${figure.locator ?? "—"}`));
      }
      card.append(list);
    }
    const buttons = element("span", "target-actions");
    appendActions(buttons, source.actions, onCommand);
    card.append(buttons);
    body.append(card);
  }

  const synthesisLines = (view.syntheses ?? []).map((synthesis) => {
    const head = `${synthesis.synthesisId} · ${synthesis.targetId} · v${synthesis.version} · ${synthesis.status} · ${synthesis.statementCount} afirmações`;
    if (!Array.isArray(synthesis.statementList)) return head;
    return `${head}\n${synthesis.statementList.map((statement) => `— ${statement.text}`).join("\n")}`;
  });
  body.append(appendList("Sínteses", synthesisLines));

  if (view.videoCount > 0) {
    const lines = Array.isArray(view.videos)
      ? view.videos.map((video) => `${video.segmentId} · ${video.title} · ${video.startSec}-${video.endSec}s`)
      : [`${view.videoCount} vídeos (fonte fechada)`];
    body.append(appendList("Vídeos", lines));
  }
}
