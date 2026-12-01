/**
 * S-142 — the Aprofundar area placeholder.
 *
 * The screen itself is S-160; this file only holds the seat so the menu and
 * the router are complete. S-160 replaces the `render` body and nothing else.
 */
export const AREA_ID = "aprofundar";
export const PLACEHOLDER_SPEC = "S-160";

export function render(body, documentRef = globalThis.document) {
  body.replaceChildren();
  const section = documentRef.createElement("section");
  section.className = "area-placeholder";
  const title = documentRef.createElement("h3");
  title.textContent = "em breve";
  const note = documentRef.createElement("p");
  note.className = "area-note";
  note.textContent = `Esta área ainda não tem tela; a spec ${PLACEHOLDER_SPEC} a preenche.`;
  section.append(title, note);
  body.append(section);
  return body;
}
