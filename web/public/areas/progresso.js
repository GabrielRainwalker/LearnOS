/**
 * S-142 — the Progresso area.
 *
 * Recurrences, gaps, portfolio and usage. Read-only: the server computes the
 * counts, the page only formats them.
 */

function element(tag, className, text) {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text !== undefined) node.textContent = text;
  return node;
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
export function renderProgress(view, body) {
  body.append(
    appendList(
      "Recorrências",
      (view.recurrences ?? []).map(
        (entry) => `${entry.skill} · ${entry.diagnosis} · ${entry.attempts} tentativas · ${entry.sessions} sessões`,
      ),
    ),
  );
  body.append(
    appendList(
      "Lacunas",
      (view.gaps ?? []).map(
        (entry) => `${entry.skill} · ${entry.diagnosis} · ${entry.attempts} tentativas · aberta em ${entry.openedAt}`,
      ),
    ),
  );

  const portfolio = view.portfolio ?? {};
  const counts = (portfolio.counts ?? []).map((count) => `${count.label}: ${count.value}`);
  const closed = (portfolio.closed ?? []).map(
    (investigation) =>
      `${investigation.investigationId} · ${investigation.question} · ${investigation.outcome ?? "sem avaliação"}`,
  );
  body.append(appendList("Portfólio", [...counts, ...closed]));

  const usage = view.usage ?? {};
  const money = (totals) => `US$ ${Number(totals?.costUsd ?? 0).toFixed(2)} · ${totals?.requests ?? 0} requisições`;
  body.append(
    appendList("Uso", [`sessão: ${money(usage.session)}`, `hoje: ${money(usage.day)}`, `mês: ${money(usage.month)}`]),
  );
}
