/**
 * S-142 — the Revisões area.
 *
 * Due retrievals and the routine. Every action is an existing command.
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
export function renderReviews(view, body, onCommand) {
  const due = view.due ?? [];
  const section = element("section", "area-group");
  section.append(element("h3", undefined, "Revisões devidas"));
  if (due.length === 0) {
    section.append(element("p", "area-note", "nenhuma recuperação devida."));
  } else {
    const list = element("ul", "target-list");
    for (const entry of due) {
      const item = element("li", "target");
      item.append(element("span", "target-line", `${entry.targetId} · ${entry.question} · desde ${entry.dueAt}`));
      const buttons = element("span", "target-actions");
      appendActions(buttons, entry.actions, onCommand);
      item.append(buttons);
      list.append(item);
    }
    section.append(list);
  }
  body.append(section);

  const routine = view.routine;
  const routineSection = element("section", "area-group");
  routineSection.append(element("h3", undefined, "Rotina"));
  if (routine === null || routine === undefined) {
    routineSection.append(element("p", "area-note", "nenhuma rotina definida."));
  } else {
    const next = routine.next;
    routineSection.append(
      element(
        "p",
        "area-note",
        next
          ? `próximo bloco: ${next.date} · ${next.slot.start}-${next.slot.end} (${routine.timeZone})`
          : `sem bloco nas próximas duas semanas (${routine.timeZone}).`,
      ),
    );
  }
  body.append(routineSection);
}
