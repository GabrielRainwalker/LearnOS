/**
 * S-36 — evidence → `UAT_RESULTADOS.{md,json}`.
 *
 * `uat:auto` writes TAP, `meta.json`, `run.log` and the per-scenario evidence;
 * this module is the only place that decides a scenario status. It is pure
 * (plus file I/O) and never calls Pi or a model.
 */
import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

import { redact } from "./redact.ts";
import { HUMAN_ITEMS, SCENARIOS, type UatHumanItem, type UatScenario, type UatStatus } from "./scenarios.ts";

export type TestStatus = "passed" | "failed" | "skipped" | "todo" | "cancelled" | "missing";

export interface TapResult {
  name: string;
  status: TestStatus;
}

export interface HumanAnswer {
  nota: number;
  obs?: string;
}

export type HumanAnswers = Readonly<Record<string, HumanAnswer>>;

/** All of H1-H17 scored (`concluida`) is not the same as the human UAT being approved. */
export type HumanEvaluation = "pendente" | "concluida";

/** The explicit, final human call, read from the `decisao` key of `human.json`. */
export interface HumanDecision {
  resultado: "aprovado" | "reprovado";
  obs?: string;
}

export type HumanOverall = "pendente" | "aprovado" | "reprovado";

export interface ScenarioReport {
  id: string;
  title: string;
  status: UatStatus;
  human: string | null;
  tests: TapResult[];
  evidence: readonly unknown[];
  log: string;
  /** Live scenarios only: the `uat:live` outcome the status was taken from, or null when it never ran. */
  live?: LiveScenarioOutcome | null;
}

/** One entry of `live/results.json`, written by `npm run uat:live` (S-37). */
export interface LiveScenarioOutcome {
  status: UatStatus;
  failures: readonly string[];
  notes: readonly string[];
  transcriptPath?: string;
}

export interface HumanItemReport {
  id: string;
  title: string;
  status: "respondido" | "pendente_humano";
  nota: number | null;
  obs: string | null;
  note: string | null;
  requiresLive: boolean;
}

export interface UatReport {
  generatedAt: string;
  meta: Record<string, unknown>;
  /** Are all of H1-H17 scored? Says nothing about approval. */
  humanEvaluation: HumanEvaluation;
  /** The recorded human decision, or null while there is none. */
  humanDecision: HumanDecision | null;
  /** `aprovado`/`reprovado` only with a complete evaluation AND an explicit decision; otherwise `pendente`. */
  humanOverall: HumanOverall;
  /** Scores of 1-2 are surfaced next to the decision, never turned into one. */
  humanWarnings: string[];
  human: HumanItemReport[];
  scenarios: ScenarioReport[];
}

export interface BuildReportInput {
  meta?: Record<string, unknown>;
  tap: ReadonlyMap<string, TestStatus>;
  evidence?: Readonly<Record<string, readonly unknown[]>>;
  answers?: HumanAnswers;
  decision?: HumanDecision | null;
  liveAvailable?: boolean;
  logPath?: string;
  generatedAt?: string;
  /** `live/results.json` by scenario id; absent when `uat:live` did not run in this results dir. */
  live?: Readonly<Record<string, LiveScenarioOutcome>>;
}

export interface GenerateReportOptions {
  /** Results dir; latest under `uat-results/` when omitted. */
  dir?: string;
  cwd?: string;
  env?: NodeJS.ProcessEnv;
}

const TAP_LINE = /^\s*(not ok|ok)\s+\d+\s+-\s+(.*)$/;
const TAP_DIRECTIVE = /\s+#\s*(SKIP|TODO|CANCELLED)\b.*$/i;

/** Status precedence when the same test name appears more than once. */
const SEVERITY: Readonly<Record<TestStatus, number>> = {
  passed: 0,
  skipped: 1,
  todo: 2,
  cancelled: 3,
  missing: 4,
  failed: 5,
};

function mergeStatus(current: TestStatus | undefined, next: TestStatus): TestStatus {
  if (!current) return next;
  return SEVERITY[next] > SEVERITY[current] ? next : current;
}

/** Parses the TAP written by `node --test --test-reporter=tap`. */
export function parseTap(text: string): Map<string, TestStatus> {
  const results = new Map<string, TestStatus>();
  for (const line of text.split(/\r?\n/)) {
    const match = line.match(TAP_LINE);
    if (!match) continue;
    const ok = match[1] === "ok";
    let name = (match[2] ?? "").trim();
    let status: TestStatus = ok ? "passed" : "failed";
    const directive = name.match(TAP_DIRECTIVE);
    if (directive) {
      const kind = (directive[1] ?? "").toUpperCase();
      if (kind === "SKIP") status = "skipped";
      else if (kind === "TODO") status = "todo";
      else status = "cancelled";
      name = name.slice(0, directive.index).trim();
    }
    if (!name) continue;
    results.set(name, mergeStatus(results.get(name), status));
  }
  return results;
}

/** Per-test results of a scenario, including tests absent from the TAP. */
export function testResultsFor(scenario: UatScenario, tap: ReadonlyMap<string, TestStatus>): TapResult[] {
  return scenario.tests.map((name) => ({ name, status: tap.get(name) ?? "missing" }));
}

/**
 * `falhou` if any mapped test failed; `bloqueado` if any was skipped/todo,
 * absent from the TAP, or cancelled; `aprovado` if all passed and there is no
 * `human` item; `pendente_humano` if all passed and a human item is unanswered.
 */
export function statusForScenario(
  scenario: UatScenario,
  tap: ReadonlyMap<string, TestStatus>,
  humanAnswered: boolean,
): UatStatus {
  const tests = testResultsFor(scenario, tap);
  if (tests.some((test) => test.status === "failed")) return "falhou";
  if (tests.some((test) => test.status !== "passed")) return "bloqueado";
  if (scenario.human && !humanAnswered) return "pendente_humano";
  return "aprovado";
}

/** A live scenario has no deterministic test: its proof is the `uat:live` run (S-37). */
export function isLiveScenario(scenario: UatScenario): boolean {
  return scenario.tests.length === 0;
}

/**
 * The status of a live scenario comes from its `uat:live` outcome, never from
 * its (empty) test list: `falhou`/`bloqueado` are kept as they are; a clean run
 * is `pendente_humano` until its human item is answered. Automation alone never
 * yields `aprovado`; that still needs the human decision (`scenarioStatusWithDecision`).
 */
export function statusForLiveScenario(live: LiveScenarioOutcome | undefined, humanAnswered: boolean): UatStatus {
  if (!live) return "pendente_humano";
  if (live.status === "falhou" || live.status === "bloqueado") return live.status;
  return humanAnswered ? "aprovado" : "pendente_humano";
}

function validAnswer(answer: HumanAnswer | undefined): answer is HumanAnswer {
  return (
    answer !== undefined &&
    Number.isInteger(answer.nota) &&
    answer.nota >= 1 &&
    answer.nota <= 5 &&
    (answer.obs === undefined || typeof answer.obs === "string")
  );
}

function answerForHumanItem(item: UatHumanItem, answers: HumanAnswers): HumanAnswer | undefined {
  if (validAnswer(answers[item.id])) return answers[item.id];
  // The human file may be keyed by the scenario id instead of the item id.
  for (const scenario of SCENARIOS) {
    if (scenario.human !== item.id) continue;
    const answer = answers[scenario.id];
    if (validAnswer(answer)) return answer;
  }
  return undefined;
}

/** A scenario's human item is answered only when its answer is valid (and the live transcript exists, for H1–H3). */
export function scenarioHumanAnswered(
  scenario: UatScenario,
  answers: HumanAnswers = {},
  liveAvailable = false,
): boolean {
  if (!scenario.human) return true;
  const item = HUMAN_ITEMS.find((candidate) => candidate.id === scenario.human);
  if (item?.requiresLive && !liveAvailable) return false;
  if (validAnswer(answers[scenario.id])) return true;
  return item ? validAnswer(answerForHumanItem(item, answers)) : false;
}

/** The short human block: H1–H17, scored 1–5. */
export function humanItemsReport(answers: HumanAnswers = {}, liveAvailable = false): HumanItemReport[] {
  return HUMAN_ITEMS.map((item) => {
    const answer = answerForHumanItem(item, answers);
    const requiresLive = item.requiresLive;
    if (requiresLive && !liveAvailable) {
      return {
        id: item.id,
        title: item.title,
        status: "pendente_humano",
        nota: answer?.nota ?? null,
        obs: answer?.obs ?? null,
        note: "rode `npm run uat:live`",
        requiresLive,
      };
    }
    if (validAnswer(answer)) {
      return {
        id: item.id,
        title: item.title,
        status: "respondido",
        nota: answer.nota,
        obs: answer.obs ?? null,
        note: null,
        requiresLive,
      };
    }
    return {
      id: item.id,
      title: item.title,
      status: "pendente_humano",
      nota: null,
      obs: null,
      note: requiresLive ? "rode `npm run uat:live`" : "preencha `uat-results/human.json`",
      requiresLive,
    };
  });
}

/** `concluida` when every human item is scored (and H1-H3 and H7-H17 have their live transcripts). */
export function humanEvaluationStatus(answers: HumanAnswers = {}, liveAvailable = false): HumanEvaluation {
  return humanItemsReport(answers, liveAvailable).every((item) => item.status === "respondido")
    ? "concluida"
    : "pendente";
}

/**
 * The overall human line. Scores alone never approve: it is `pendente` until the
 * evaluation is complete AND a human recorded an explicit decision. A decision
 * recorded before the evaluation is complete is ignored.
 */
export function overallHumanStatus(
  answers: HumanAnswers = {},
  liveAvailable = false,
  decision?: HumanDecision | null,
): HumanOverall {
  if (humanEvaluationStatus(answers, liveAvailable) !== "concluida") return "pendente";
  return decision?.resultado ?? "pendente";
}

const LOW_SCORE = 2;

/** One line per scored item at or below 2/5, shown beside the decision. */
export function humanWarnings(answers: HumanAnswers = {}, liveAvailable = false): string[] {
  return humanItemsReport(answers, liveAvailable)
    .filter((item) => item.status === "respondido" && item.nota !== null && item.nota <= LOW_SCORE)
    .map((item) => `${item.id}: nota ${item.nota}/5`);
}

/** A scenario with a human item is approved or failed only by the overall human decision, never by a score. */
function scenarioStatusWithDecision(status: UatStatus, scenario: UatScenario, overall: HumanOverall): UatStatus {
  if (status !== "aprovado" || !scenario.human) return status;
  if (overall === "aprovado") return "aprovado";
  return overall === "reprovado" ? "falhou" : "pendente_humano";
}

export function buildReport(input: BuildReportInput): UatReport {
  const answers = input.answers ?? {};
  const liveAvailable = input.liveAvailable ?? false;
  const decision = input.decision ?? null;
  const overall = overallHumanStatus(answers, liveAvailable, decision);
  // A `uat:live` results dir has no TAP: it reports only the live scenarios, so the
  // deterministic ones are not shown as `bloqueado` for want of tests that never ran there.
  const liveOnly = input.meta?.["kind"] === "live";
  const listed = SCENARIOS.filter((scenario) => !liveOnly || isLiveScenario(scenario));
  const scenarios: ScenarioReport[] = listed.map((scenario) => {
    const answered = scenarioHumanAnswered(scenario, answers, liveAvailable);
    const live = isLiveScenario(scenario) ? input.live?.[scenario.id] : undefined;
    const base = isLiveScenario(scenario)
      ? statusForLiveScenario(live, answered)
      : statusForScenario(scenario, input.tap, answered);
    return {
      id: scenario.id,
      title: scenario.title,
      status: scenarioStatusWithDecision(base, scenario, overall),
      human: scenario.human ?? null,
      tests: testResultsFor(scenario, input.tap),
      evidence: input.evidence?.[scenario.id] ?? [],
      log: input.logPath ?? "",
      ...(isLiveScenario(scenario) ? { live: live ?? null } : {}),
    };
  });

  return {
    generatedAt: input.generatedAt ?? new Date().toISOString(),
    meta: input.meta ?? {},
    humanEvaluation: humanEvaluationStatus(answers, liveAvailable),
    humanDecision: decision,
    humanOverall: overall,
    humanWarnings: humanWarnings(answers, liveAvailable),
    human: humanItemsReport(answers, liveAvailable),
    scenarios,
  };
}

function statusPtBr(status: UatStatus): string {
  switch (status) {
    case "aprovado":
      return "aprovado";
    case "falhou":
      return "falhou";
    case "bloqueado":
      return "bloqueado";
    case "pendente_humano":
      return "pendente humano";
  }
}

function metaLine(report: UatReport): string {
  const meta = report.meta;
  const fields = ["commit", "piVersion", "node", "os", "model", "startedAt", "endedAt", "exitCode"]
    .filter((key) => meta[key] !== undefined)
    .map((key) => `${key}: ${String(meta[key])}`);
  const budget = budgetLine(meta["budget"]);
  if (budget) fields.push(budget);
  return fields.join(" · ");
}

/** `uat:live` writes the whole run's budget and usage into `meta.budget`; the deterministic run has none. */
function budgetLine(value: unknown): string | undefined {
  if (value === null || typeof value !== "object" || Array.isArray(value)) return undefined;
  const budget = value as Record<string, unknown>;
  const usage = budget["usage"];
  if (usage === null || typeof usage !== "object") return undefined;
  const used = usage as Record<string, unknown>;
  if (typeof budget["maxRequests"] !== "number" || typeof used["requests"] !== "number") return undefined;
  const tokens = (Number(used["inputTokens"]) || 0) + (Number(used["outputTokens"]) || 0);
  const requests = `${String(used["requests"])}/${String(budget["maxRequests"])} requisições`;
  return `orçamento da execução: ${requests}, ${tokens}/${String(budget["maxTokens"])} tokens`;
}

/** The pt-BR Markdown rendering, one section per checklist step, human block last. */
export function renderMarkdown(report: UatReport): string {
  const lines: string[] = ["# UAT — Resultados", ""];
  const meta = metaLine(report);
  if (meta) lines.push(meta, "");
  lines.push(`Gerado em ${report.generatedAt}.`, "");
  const evaluation = report.humanEvaluation === "concluida" ? "concluída" : "pendente";
  lines.push(
    `**UAT humana: ${report.humanOverall}** · avaliação: ${evaluation} · decisão final: ${report.humanDecision?.resultado ?? "pendente"}`,
    "",
  );

  if (report.meta.blockedReason !== undefined) {
    lines.push(`> Bloqueado: ${String(report.meta.blockedReason)}`, "");
  }

  for (const scenario of report.scenarios) {
    lines.push(`## ${scenario.title}`, "");
    lines.push(`**Status:** ${statusPtBr(scenario.status)}`, "");
    if (scenario.live !== undefined) {
      renderLive(lines, scenario.live);
    } else {
      lines.push("| Teste | Resultado |", "| --- | --- |");
      for (const test of scenario.tests) {
        lines.push(`| ${escapeCell(test.name)} | ${test.status} |`);
      }
      lines.push("");
    }
    if (scenario.evidence.length > 0) {
      lines.push("<details><summary>Evidência SQLite</summary>", "", "```json");
      lines.push(JSON.stringify(scenario.evidence, null, 2));
      lines.push("```", "", "</details>", "");
    }
    if (scenario.log) lines.push(`Log: \`${scenario.log}\``, "");
  }

  lines.push(`## UAT humana: ${report.humanOverall}`, "");
  lines.push("| Item | Nota (1–5) | Observação |", "| --- | --- | --- |");
  for (const item of report.human) {
    const nota = item.nota === null ? "—" : String(item.nota);
    const obs = item.obs ?? item.note ?? "";
    lines.push(`| (${item.id}) ${escapeCell(item.title)} | ${nota} | ${escapeCell(obs)} |`);
  }
  lines.push("");
  lines.push(`**Avaliação:** ${evaluation}.`, "");
  for (const warning of report.humanWarnings) lines.push(`> Atenção — ${warning}`, "");
  if (report.humanEvaluation !== "concluida") {
    lines.push(
      "A UAT humana continua pendente até que todos os itens acima sejam respondidos em `uat-results/human.json`.",
    );
    if (report.humanDecision) {
      lines.push("", "A decisão registrada foi ignorada: a avaliação ainda não está concluída.");
    }
  } else if (report.humanDecision) {
    const obs = report.humanDecision.obs ? ` — ${escapeCell(report.humanDecision.obs)}` : "";
    lines.push(`**Decisão final (humana):** ${report.humanDecision.resultado}${obs}`);
  } else {
    lines.push(
      'Avaliação concluída, mas a UAT humana segue pendente: notas não aprovam. Registre `"decisao": { "resultado": "aprovado" | "reprovado" }` em `uat-results/human.json`.',
    );
  }
  lines.push("");

  return lines.join("\n");
}

function renderLive(lines: string[], live: LiveScenarioOutcome | null): void {
  if (!live) {
    lines.push("Cenário live: não executado neste diretório; rode `npm run uat:live`.", "");
    return;
  }
  lines.push(`Cenário live (\`uat:live\`): ${statusPtBr(live.status)}.`, "");
  for (const failure of live.failures) lines.push(`- Falha: ${escapeCell(failure)}`);
  for (const note of live.notes) lines.push(`- Nota: ${escapeCell(note)}`);
  if (live.failures.length > 0 || live.notes.length > 0) lines.push("");
  if (live.transcriptPath) lines.push(`Transcrição: \`${live.transcriptPath}\``, "");
}

function escapeCell(text: string): string {
  return text.replace(/\|/g, "\\|").replace(/\r?\n/g, " ");
}

function latestResultsDir(cwd: string): string | undefined {
  const base = join(cwd, "uat-results");
  if (!existsSync(base)) return undefined;
  const entries = readdirSync(base, { withFileTypes: true })
    .filter((entry) => entry.isDirectory())
    .map((entry) => entry.name)
    .sort()
    .reverse();
  return entries[0] ? join(base, entries[0]) : undefined;
}

function readJson(path: string): Record<string, unknown> | undefined {
  if (!existsSync(path)) return undefined;
  try {
    const parsed: unknown = JSON.parse(readFileSync(path, "utf8"));
    return parsed !== null && typeof parsed === "object" && !Array.isArray(parsed)
      ? (parsed as Record<string, unknown>)
      : undefined;
  } catch {
    return undefined;
  }
}

interface HumanFile {
  answers: HumanAnswers;
  decision: HumanDecision | null;
}

function readHumanDecision(raw: Record<string, unknown>, env: NodeJS.ProcessEnv): HumanDecision | null {
  const value = raw.decisao;
  if (value === null || typeof value !== "object" || Array.isArray(value)) return null;
  const record = value as Record<string, unknown>;
  if (record.resultado !== "aprovado" && record.resultado !== "reprovado") return null;
  const obs = typeof record.obs === "string" ? redact(record.obs, env) : undefined;
  return obs === undefined ? { resultado: record.resultado } : { resultado: record.resultado, obs };
}

function readHumanFile(dir: string, cwd: string, env: NodeJS.ProcessEnv): HumanFile {
  const candidates = [
    join(cwd, "uat-results", "human.json"),
    join(dirname(dir), "human.json"),
    join(dir, "human.json"),
  ];
  for (const candidate of candidates) {
    if (!existsSync(candidate)) continue;
    const raw = readJson(candidate);
    if (!raw) continue;
    const answers: Record<string, HumanAnswer> = {};
    for (const [id, value] of Object.entries(raw)) {
      if (id === "decisao") continue;
      if (value === null || typeof value !== "object" || Array.isArray(value)) continue;
      const record = value as Record<string, unknown>;
      const nota = record.nota;
      if (typeof nota !== "number" || !Number.isInteger(nota) || nota < 1 || nota > 5) continue;
      const obs = typeof record.obs === "string" ? redact(record.obs, env) : undefined;
      answers[id] = obs === undefined ? { nota } : { nota, obs };
    }
    return { answers, decision: readHumanDecision(raw, env) };
  }
  return { answers: {}, decision: null };
}

function readEvidence(dir: string, env: NodeJS.ProcessEnv): Record<string, unknown[]> {
  const evidence: Record<string, unknown[]> = {};
  if (!existsSync(dir)) return evidence;
  for (const name of readdirSync(dir).sort()) {
    if (!name.endsWith(".jsonl")) continue;
    const scenarioId = name.slice(0, -".jsonl".length);
    const entries: unknown[] = [];
    for (const line of readFileSync(join(dir, name), "utf8").split(/\r?\n/)) {
      if (!line.trim()) continue;
      try {
        entries.push(JSON.parse(redact(line, env)));
      } catch {
        entries.push({ raw: redact(line, env) });
      }
    }
    evidence[scenarioId] = entries;
  }
  return evidence;
}

const LIVE_STATUSES: ReadonlySet<string> = new Set(["aprovado", "falhou", "bloqueado", "pendente_humano"]);

/** Reads `live/results.json`. A malformed entry is skipped, so its scenario stays `pendente_humano`, never `aprovado`. */
function readLiveResults(dir: string, env: NodeJS.ProcessEnv): Record<string, LiveScenarioOutcome> | undefined {
  const raw = readJson(join(dir, "results.json"));
  if (!raw || !Array.isArray(raw["scenarios"])) return undefined;
  const strings = (value: unknown): string[] =>
    Array.isArray(value)
      ? value.filter((item): item is string => typeof item === "string").map((item) => redact(item, env))
      : [];
  const live: Record<string, LiveScenarioOutcome> = {};
  for (const entry of raw["scenarios"] as unknown[]) {
    if (entry === null || typeof entry !== "object") continue;
    const record = entry as Record<string, unknown>;
    if (typeof record["id"] !== "string" || typeof record["status"] !== "string") continue;
    if (!LIVE_STATUSES.has(record["status"])) continue;
    const outcome: LiveScenarioOutcome = {
      status: record["status"] as UatStatus,
      failures: strings(record["failures"]),
      notes: strings(record["notes"]),
    };
    if (typeof record["transcriptPath"] === "string") outcome.transcriptPath = record["transcriptPath"];
    live[record["id"]] = outcome;
  }
  return live;
}

function hasLiveTranscripts(dir: string): boolean {
  if (!existsSync(dir)) return false;
  return readdirSync(dir, { withFileTypes: true }).some(
    (entry) => entry.isFile() && (entry.name.endsWith(".md") || entry.name.endsWith(".txt")),
  );
}

/** Rebuilds the report from an existing results dir (latest by default). */
export function generateReport(options: GenerateReportOptions = {}): UatReport {
  const cwd = options.cwd ?? process.cwd();
  const env = options.env ?? process.env;
  const dir = options.dir ? resolve(cwd, options.dir) : latestResultsDir(cwd);
  if (!dir) throw new Error("no uat-results directory; run `npm run uat:auto` first");
  if (!existsSync(dir)) throw new Error(`results directory does not exist: ${dir}`);

  const meta = readJson(join(dir, "meta.json")) ?? {};
  const tapText = existsSync(join(dir, "tap.txt")) ? readFileSync(join(dir, "tap.txt"), "utf8") : "";
  const human = readHumanFile(dir, cwd, env);
  const live = readLiveResults(join(dir, "live"), env);
  const report = buildReport({
    meta,
    tap: parseTap(redact(tapText, env)),
    evidence: readEvidence(join(dir, "evidence"), env),
    answers: human.answers,
    decision: human.decision,
    liveAvailable: hasLiveTranscripts(join(dir, "live")),
    logPath: join(dir, "run.log"),
    ...(live === undefined ? {} : { live }),
  });

  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, "UAT_RESULTADOS.json"), `${redact(JSON.stringify(report, null, 2), env)}\n`, "utf8");
  writeFileSync(join(dir, "UAT_RESULTADOS.md"), redact(renderMarkdown(report), env), "utf8");
  return report;
}

export function reportExitCode(report: UatReport): number {
  return report.scenarios.some((scenario) => scenario.status === "falhou" || scenario.status === "bloqueado") ? 1 : 0;
}

function isMain(): boolean {
  const entry = process.argv[1];
  if (!entry) return false;
  return resolve(entry) === fileURLToPath(import.meta.url);
}

if (isMain()) {
  try {
    const requested = process.argv[2];
    const report = generateReport(requested === undefined ? {} : { dir: requested });
    const failed = report.scenarios.filter(
      (scenario) => scenario.status === "falhou" || scenario.status === "bloqueado",
    );
    process.stdout.write(
      `${failed.length === 0 ? "UAT automática sem falhas" : `${failed.length} cenário(s) falhou/bloqueou`}; ` +
        `UAT humana: ${report.humanOverall}.\n`,
    );
    process.exitCode = reportExitCode(report);
  } catch (error) {
    process.stderr.write(`${error instanceof Error ? error.message : String(error)}\n`);
    process.exitCode = 2;
  }
}
