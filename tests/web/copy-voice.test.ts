/**
 * S-236 — the copy lint finds commands, internal terms, dates, money and the
 * `Learning_OS: ` prefix in learner-facing pt-BR literals, and every file with
 * findings is pinned in exactly one group allowlist with its exact count.
 */
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { describe, it } from "node:test";

import {
  type CopyFinding,
  listScannedFiles,
  readAllowlists,
  scanRepository,
  scanSource,
} from "./helpers/copy-voice.ts";

function literalSource(text: string): string {
  return `const message = ${JSON.stringify(text)};`;
}

function scanLiteral(text: string): CopyFinding[] {
  return scanSource("synthetic.ts", literalSource(text));
}

function matched(findings: CopyFinding[], kind: CopyFinding["kind"]): string[] {
  return findings.filter((finding) => finding.kind === kind).map((finding) => finding.match);
}

describe("S-236 — copy voice lint", () => {
  it("command names come from LEARNING_OS_COMMANDS, not a hard-coded list", async () => {
    const namesUrl = new URL("../../extensions/learning-os/commands/names.ts", import.meta.url).href;
    const { LEARNING_OS_COMMANDS } = (await import(namesUrl)) as { LEARNING_OS_COMMANDS: readonly string[] };

    const helper = readFileSync(new URL("./helpers/copy-voice.ts", import.meta.url), "utf8");
    assert.match(helper, /extensions\/learning-os\/commands\/names\.ts/u);
    assert.match(helper, /\bLEARNING_OS_COMMANDS\b/u);

    assert.ok(LEARNING_OS_COMMANDS.length > 0);
    for (const name of LEARNING_OS_COMMANDS) {
      const findings = scanLiteral(`Não use /${name} para continuar.`);
      assert.ok(
        findings.some((finding) => finding.kind === "command" && finding.match === `/${name}`),
        `/${name} from LEARNING_OS_COMMANDS must be found as an inline command`,
      );
    }

    assert.deepEqual(
      scanLiteral("Não use /comando-que-nao-existe para continuar.").filter((finding) => finding.kind === "command"),
      [],
      "a name outside LEARNING_OS_COMMANDS is not an inline command",
    );
  });

  it("an inline slash command in a pt-BR literal is a finding", () => {
    const findings = scanLiteral("Não use /study agora; isso é só um aviso.");
    assert.deepEqual(matched(findings, "command"), ["/study"]);
    assert.equal(findings.length, 1, "the matched command is one finding");
    assert.equal(findings[0]?.file, "synthetic.ts");
    assert.match(findings[0]?.text ?? "", /\/study/u);

    assert.deepEqual(scanLiteral("Um aviso comum sem comandos."), [], "clean pt-BR text has no findings");
    assert.deepEqual(scanLiteral("/study"), [], "a short literal without pt-BR words is not learner text");
  });

  it("literals passed to action, technical or usage are exempt", () => {
    const source = [
      `const exemptAction = action("Abrir /study com helper", "/study");`,
      `const exemptTechnical = technical("helper slot /library targetId");`,
      `const exemptUsage = usage("/study <fonte> com para phase");`,
      `console.error("Learning_OS: não use /study com helper");`,
      `// use /study com helper targetId`,
      `const flagged = "não use /study com helper";`,
    ].join("\n");

    const findings = scanSource("synthetic.ts", source);
    assert.ok(findings.length > 0, "the control literal is scanned");
    assert.deepEqual(
      [...new Set(findings.map((finding) => finding.text))],
      ["não use /study com helper"],
      "only the non-exempt literal produces findings",
    );
  });

  it("internal terms, ISO dates, dot money and the Learning_OS prefix are findings", () => {
    const terms = scanLiteral("Não use helper com targetId, sem_modelo, slot, rubric, setting e phase.");
    const internal = matched(terms, "internal");
    for (const term of ["helper", "targetId", "sem_modelo", "slot", "rubric", "setting", "phase"]) {
      assert.ok(
        internal.some((match) => match.toLowerCase() === term.toLowerCase()),
        `${term} must be an internal-term finding`,
      );
    }
    assert.ok(
      matched(scanLiteral("Não use moonshotai/kimi-k3 para começar."), "internal").includes("moonshotai/kimi-k3"),
      "a provider/model id is an internal-term finding",
    );

    assert.deepEqual(matched(scanLiteral("A prova fica para 2026-12-17, sem pressa."), "date"), ["2026-12-17"]);
    assert.deepEqual(matched(scanLiteral("O gasto foi de US$ 1.25 neste mês."), "money"), ["US$ 1.25"]);
    assert.deepEqual(matched(scanLiteral("Learning_OS: não foi possível salvar o arquivo."), "prefix"), [
      "Learning_OS: ",
    ]);
  });

  it("every file with findings is in exactly one allowlist with its exact count", () => {
    const byFile = scanRepository();
    const scanned = new Set(listScannedFiles());
    const entriesByPath = new Map<string, { group: string; count: number }[]>();

    for (const entry of readAllowlists()) {
      assert.ok(scanned.has(entry.path), `allowlist path ${entry.path} must be a scanned file`);
      const list = entriesByPath.get(entry.path) ?? [];
      list.push({ group: entry.group, count: entry.count });
      entriesByPath.set(entry.path, list);
    }

    for (const [path, entries] of entriesByPath) {
      assert.equal(
        entries.length,
        1,
        `${path} must be in exactly one allowlist (found in ${entries.map((entry) => entry.group).join(", ")})`,
      );
      assert.ok(Number.isInteger(entries[0]?.count) && (entries[0]?.count ?? -1) >= 0, `${path} has a valid count`);
    }

    for (const [path, findings] of Object.entries(byFile)) {
      const entries = entriesByPath.get(path) ?? [];
      if (findings.length === 0) {
        if (entries.length > 0) {
          assert.equal(entries[0]?.count, 0, `${path} has no findings but its allowlist expects ${entries[0]?.count}`);
        }
        continue;
      }
      assert.equal(entries.length, 1, `${path} has ${findings.length} finding(s) and must be in exactly one allowlist`);
      assert.equal(
        entries[0]?.count,
        findings.length,
        `${path} allowlist count must equal its ${findings.length} finding(s)`,
      );
    }
  });
});
