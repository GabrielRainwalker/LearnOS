/**
 * S-201 — Revisões and Configurações without commands: reminders, backup, sync
 * and budget.
 *
 * The area modules are plain ES modules; the S-178 DOM shim gives them the
 * browser surface they use. Every assertion reads the command the control put
 * on `onCommand`; no test reaches into Pi or the databases.
 */
import assert from "node:assert/strict";
import { before, describe, it } from "node:test";

import { COMMAND_MAP, type CommandMapEntry, commandKey } from "../../web/command-map.ts";
import { createDom, type DomShim, installDom, type ShimElement, type ShimResponse } from "./dom-shim.ts";

interface ReviewsModule {
  renderReviews(view: unknown, body: ShimElement, onCommand: (command: string) => void): void;
}

interface ConfigModule {
  readonly ICS_DOWNLOAD_POLL_MS: number;
  renderBackupsSection(
    view: unknown,
    container: ShimElement,
    documentRef: unknown,
    handlers?: { onCommand?: (command: string) => void },
  ): unknown;
  renderSyncSection(
    view: unknown,
    container: ShimElement,
    documentRef: unknown,
    handlers?: { onCommand?: (command: string) => void },
  ): unknown;
  renderBudgetSection(
    view: unknown,
    container: ShimElement,
    documentRef: unknown,
    handlers?: { onCommand?: (command: string) => void },
  ): unknown;
}

const PAGE_HREF = "http://127.0.0.1:9/?t=s201-config";

let dom: DomShim;
let revisoes: ReviewsModule;
let config: ConfigModule;

function allNodes(root: ShimElement): ShimElement[] {
  return [root, ...root.children.flatMap(allNodes)];
}

function textOf(node: ShimElement): string {
  return [node.textContent, ...node.children.map(textOf)].join(" ");
}

function buttonByText(root: ShimElement, label: string): ShimElement {
  const found = allNodes(root).find((node) => node.tag.toLowerCase() === "button" && node.textContent.trim() === label);
  assert.ok(found !== undefined, `missing button '${label}'`);
  return found;
}

function byClass(root: ShimElement, className: string): ShimElement[] {
  return allNodes(root).filter((node) => node.classList.contains(className));
}

function click(node: ShimElement): void {
  node.dispatchEvent({ type: "click" });
}

function recorder(): { sent: string[]; onCommand: (command: string) => void } {
  const sent: string[] = [];
  return { sent, onCommand: (command) => sent.push(command) };
}

function mapEntry(command: string, sub: string): CommandMapEntry {
  const entry = COMMAND_MAP.find((candidate) => candidate.command === command && candidate.sub === sub);
  assert.ok(entry !== undefined, `/${command} ${sub}`.trim());
  return entry;
}

const REMINDERS = {
  path: "/dados/learning-os.ics",
  assetUrl: "/api/figure/calendar-asset",
  settings: { icsAuto: false },
  status: "Lembretes\narquivo .ics: /dados/learning-os.ics (existe)\nreescrita automática: desligada",
};

const REVIEWS = {
  area: "reviews",
  due: [],
  routine: null,
  disciplines: ["Cristalografia"],
  reminders: REMINDERS,
  actions: [],
};

const BACKUP_RECENT = {
  backupId: "learner-20261211T120000Z-manual",
  kind: "learner",
  file: "/dados/backups/learner-20261211T120000Z-manual.sqlite",
  sha256: "0".repeat(64),
  bytes: 8192,
  createdAt: "2026-12-11T12:00:00.000Z",
  reason: "manual",
};

const BACKUP_OLDER = {
  backupId: "learner-20261210T090000Z-pre-restore",
  kind: "learner",
  file: "/dados/backups/learner-20261210T090000Z-pre-restore.sqlite",
  sha256: "1".repeat(64),
  bytes: 4096,
  createdAt: "2026-12-10T09:00:00.000Z",
  reason: "pre-restore",
};

const BACKUPS = {
  area: "config.backups",
  folder: "/dados",
  last: BACKUP_RECENT,
  records: [BACKUP_RECENT, BACKUP_OLDER],
  actions: [],
};

const SYNC_ACTIONS = [
  { label: "Exportar agora", command: "/sync export" },
  { label: "Trazer do outro computador", command: "/sync import" },
];

const SYNC_IDLE = {
  area: "config.sync",
  deviceName: "PC do Gabriel",
  folder: "",
  autoExport: false,
  lastSync: null,
  status: "no_folder",
  statusText: "pasta de sync não configurada",
  conflict: null,
  error: null,
  actions: SYNC_ACTIONS,
};

const SYNC_CONFLICT = {
  ...SYNC_IDLE,
  status: "conflict",
  statusText: "os dois lados mudaram (conflito)",
  conflict: {
    local: { deviceName: "PC do Gabriel", at: "2026-12-10T10:00:00.000Z", sessions: 7 },
    remote: { deviceName: "Notebook", at: "2026-12-11T08:00:00.000Z", sessions: 3 },
  },
};

const BUDGET = {
  area: "config.orcamento",
  limits: { sessionUsd: 0.5, monthUsd: 10 },
  defaults: { sessionUsd: 0.5, monthUsd: 10 },
  usage: { sessionUsd: 0.25, dayUsd: 1.1, monthUsd: 4.3 },
  actions: [{ label: "Atualizar o orçamento", command: "/budget" }],
};

before(async () => {
  dom = createDom({ href: PAGE_HREF, hash: "#/revisoes" });
  installDom(dom);
  revisoes = (await import(new URL("../../web/public/areas/revisoes.js", import.meta.url).href)) as ReviewsModule;
  config = (await import(new URL("../../web/public/areas/config.js", import.meta.url).href)) as ConfigModule;
});

describe("S-201 — Revisões and Configurações without commands", () => {
  it("lembretes downloads the ics and toggles auto", () => {
    dom.window.location.hash = "#/revisoes";
    const body = dom.document.createElement("div");
    const run = recorder();
    revisoes.renderReviews(REVIEWS, body, run.onCommand);

    const download = byClass(body, "reminder-download")[0];
    assert.ok(download !== undefined, "the .ics asset link is rendered");
    assert.equal(download.href, REMINDERS.assetUrl, "the download uses the asset route");
    assert.equal(download.getAttribute("download"), "learning-os.ics");

    click(buttonByText(body, "Baixar calendário (.ics)"));
    assert.ok(run.sent.includes("/remind ics"), "baixar sends /remind ics");

    const auto = byClass(body, "reminder-auto-input")[0];
    assert.ok(auto !== undefined, "the auto switch is rendered");
    auto.checked = true;
    auto.dispatchEvent({ type: "change" });
    assert.ok(run.sent.includes("/remind auto on"));
    auto.checked = false;
    auto.dispatchEvent({ type: "change" });
    assert.ok(run.sent.includes("/remind auto off"));

    click(buttonByText(body, "Ver estado dos lembretes"));
    assert.ok(run.sent.includes("/remind status"), "the status button asks for /remind status");
    assert.equal(buttonByTextOrNull(body, "Lembretes"), null, "the section title is not a bare-command button");

    const text = textOf(body);
    assert.match(text, /reescrita automática: desligada/u, "the status line shows the /remind status text");
    assert.match(text, /Android/u, "the help explains the phone import on Android");
    assert.match(text, /iPhone/u, "the help explains the phone import on iPhone");

    for (const sub of ["ics", "auto", "status"]) {
      assert.equal(mapEntry("remind", sub).status, "web");
      assert.equal(mapEntry("remind", sub).area, "revisoes");
    }
    assert.equal(mapEntry("remind", "").status, "terminalOnly", "a bare /remind only duplicates the status button");
  });

  it("the ics is downloaded only after the command finishes", async () => {
    const previousFetch = dom.window.fetch;
    let requests = 0;
    const beforeClick = new Date(Date.now() - 60_000).toUTCString();
    const afterClick = new Date(Date.now() + 60_000).toUTCString();
    dom.window.fetch = async () => {
      requests += 1;
      return {
        ok: true,
        status: 200,
        headers: {
          get: (name: string) =>
            String(name).toLowerCase() === "last-modified" ? (requests === 1 ? beforeClick : afterClick) : null,
        },
        json: async () => ({}),
        text: async () => "",
      } as unknown as ShimResponse;
    };
    try {
      const body = dom.document.createElement("div");
      const run = recorder();
      revisoes.renderReviews(REVIEWS, body, run.onCommand);
      const download = byClass(body, "reminder-download")[0];
      assert.ok(download !== undefined);
      let downloaded = 0;
      download.addEventListener("click", () => {
        downloaded += 1;
      });

      click(buttonByText(body, "Baixar calendário (.ics)"));
      assert.ok(run.sent.includes("/remind ics"), "the command is sent first");
      assert.equal(downloaded, 0, "the link is not clicked in the same tick as the command");

      await new Promise((resolve) => setTimeout(resolve, config.ICS_DOWNLOAD_POLL_MS * 3));
      assert.ok(requests >= 2, "the asset route is polled until the file is newer");
      assert.equal(downloaded, 1, "the download starts once the file is fresh");
    } finally {
      dom.window.fetch = previousFetch;
    }
  });

  it("backup lists, creates and verifies; restore confirms pre-restore first", () => {
    const body = dom.document.createElement("div");
    const run = recorder();
    config.renderBackupsSection(BACKUPS, body, dom.document, { onCommand: run.onCommand });

    const text = textOf(body);
    assert.match(text, /12:00 — Feito por você/u, "each backup shows its time and plain reason");
    assert.match(text, /Seu progresso · 8 KB/u, "each backup shows its owner and size in KB");
    assert.doesNotMatch(text, /8192 bytes/u, "the raw byte count stays hidden");
    assert.doesNotMatch(text, new RegExp(BACKUP_RECENT.backupId, "u"), "the backup id stays hidden");

    assert.equal(
      allNodes(body).some(
        (node) => node.tag.toLowerCase() === "button" && node.textContent.trim() === "Listar backups",
      ),
      false,
      "Listar backups is no longer a command button",
    );
    click(buttonByText(body, "Fazer backup agora"));
    assert.ok(run.sent.includes("/backup"));

    click(buttonByText(body, "Verificar"));
    assert.ok(run.sent.includes(`/backup verify ${BACKUP_RECENT.backupId}`));

    click(buttonByText(body, "Restaurar"));
    assert.equal(run.sent.filter((command) => command.startsWith("/backup restore")).length, 0);
    assert.match(
      textOf(body),
      /Antes, o estado atual vira um backup 'Antes de restaurar'/u,
      "the confirm says the current state becomes an Antes de restaurar backup",
    );
    const confirm = allNodes(body).find((node) => node.classList.contains("backup-confirm-yes"));
    assert.ok(confirm !== undefined, "the confirmation has a Restaurar button");
    click(confirm);
    assert.ok(run.sent.includes(`/backup restore ${BACKUP_RECENT.backupId}`));

    for (const sub of ["list", "verify", "restore"]) {
      assert.equal(mapEntry("backup", sub).status, "web");
    }
  });

  it("sync export and import buttons send the commands", () => {
    const body = dom.document.createElement("div");
    const run = recorder();
    config.renderSyncSection(SYNC_IDLE, body, dom.document, { onCommand: run.onCommand });

    click(buttonByText(body, "Exportar agora"));
    click(buttonByText(body, "Trazer do outro computador"));
    assert.deepEqual(run.sent, ["/sync export", "/sync import"]);

    click(buttonByText(body, "Ver estado do sync"));
    assert.ok(run.sent.includes("/sync status"));
    assert.equal(buttonByTextOrNull(body, "Dois computadores"), null, "the section title is not a bare-command button");

    for (const sub of ["export", "import", "status"]) {
      assert.equal(mapEntry("sync", sub).status, "web");
    }
    assert.equal(mapEntry("sync", "").status, "terminalOnly", "a bare /sync only prints the usage text");
    assert.equal(
      COMMAND_MAP.some((entry) => entry.command === "sync" && entry.sub === "conflict"),
      false,
    );
    assert.ok(
      allNodes(body).some((node) => node.getAttribute("data-command") === commandKey(mapEntry("sync", "import"))),
    );
  });

  it("a sync conflict opens a dialog with both sides", () => {
    const body = dom.document.createElement("div");
    const run = recorder();
    config.renderSyncSection(SYNC_CONFLICT, body, dom.document, { onCommand: run.onCommand });

    click(buttonByText(body, "Resolver o conflito"));
    assert.deepEqual(run.sent, [], "opening the dialog sends nothing yet");
    const text = textOf(body);
    assert.match(text, /PC do Gabriel/u, "the dialog names this computer");
    assert.match(text, /Notebook/u, "the dialog names the other computer");
    assert.match(text, /7 sessões/u, "the local session count is shown");
    assert.match(text, /3 sessões/u, "the remote session count is shown");
    assert.match(text, /10\/12\/2026, 10:00/u, "the local date is shown in plain pt-BR");
    assert.match(text, /11\/12\/2026, 08:00/u, "the remote date is shown in plain pt-BR");

    click(buttonByText(body, "Manter este computador"));
    assert.deepEqual(run.sent, ["/sync import --keep local"]);

    const second = dom.document.createElement("div");
    const runRemote = recorder();
    config.renderSyncSection(SYNC_CONFLICT, second, dom.document, { onCommand: runRemote.onCommand });
    click(buttonByText(second, "Resolver o conflito"));
    click(buttonByText(second, "Trazer o outro computador"));
    assert.deepEqual(runRemote.sent, ["/sync import --keep remote"]);
  });

  it("the conflict buttons send sync import --keep local|remote", () => {
    const body = dom.document.createElement("div");
    const run = recorder();
    config.renderSyncSection(SYNC_CONFLICT, body, dom.document, { onCommand: run.onCommand });
    click(buttonByText(body, "Resolver o conflito"));

    const keepLocal = buttonByTextOrNull(body, "Manter este computador");
    const keepRemote = buttonByTextOrNull(body, "Trazer o outro computador");
    assert.ok(keepLocal !== null);
    assert.ok(keepRemote !== null);
    assert.equal(keepLocal!.getAttribute("data-command"), "sync import");
    assert.equal(keepRemote!.getAttribute("data-command"), "sync import");

    click(keepLocal!);
    click(buttonByText(body, "Resolver o conflito"));
    click(buttonByText(body, "Trazer o outro computador"));
    assert.deepEqual(run.sent, ["/sync import --keep local", "/sync import --keep remote"]);

    const withFolder = dom.document.createElement("div");
    const runFolder = recorder();
    config.renderSyncSection({ ...SYNC_CONFLICT, folder: "/dados sync" }, withFolder, dom.document, {
      onCommand: runFolder.onCommand,
    });
    click(buttonByText(withFolder, "Resolver o conflito"));
    click(buttonByText(withFolder, "Manter este computador"));
    assert.deepEqual(runFolder.sent, ['/sync import "/dados sync" --keep local'], "the saved folder is passed");
  });

  it("budget limits are set from fields", () => {
    const body = dom.document.createElement("div");
    const run = recorder();
    config.renderBudgetSection(BUDGET, body, dom.document, { onCommand: run.onCommand });

    const text = textOf(body);
    assert.match(text, /gasto: sessão US\$ 0,25/u, "the current session use is shown");
    assert.match(text, /hoje US\$ 1,10/u, "the current day use is shown");
    assert.match(text, /mês US\$ 4,30/u, "the current month use is shown");

    const limits = byClass(body, "budget-limit");
    assert.equal(limits.length, 2, "one row per budget limit");
    byClass(body, "budget-session")[0]!.value = "0.75";
    click(buttonByText(limits[0]!, "Alterar"));
    click(buttonByText(limits[0]!, "Salvar"));
    byClass(body, "budget-month")[0]!.value = "15";
    click(buttonByText(limits[1]!, "Alterar"));
    click(buttonByText(limits[1]!, "Salvar"));
    assert.deepEqual(run.sent, ["/budget set session 0.75", "/budget set month 15"]);
    assert.equal(
      run.sent.some((command) => command.startsWith("/budget set day")),
      false,
      "no field sends the day period, which /budget does not accept",
    );

    assert.equal(buttonByTextOrNull(body, "Atualizar o orçamento"), null, "the refresh command button is gone");
    assert.equal(buttonByTextOrNull(body, "Restaurar padrão"), null, "reset stays out of the web");

    assert.equal(mapEntry("budget", "").status, "web");
    assert.equal(mapEntry("budget", "set").status, "web");
    assert.equal(mapEntry("budget", "reset").status, "terminalOnly");
  });
});

function buttonByTextOrNull(root: ShimElement, label: string): ShimElement | null {
  return (
    allNodes(root).find((node) => node.tag.toLowerCase() === "button" && node.textContent.trim() === label) ?? null
  );
}
