/**
 * S-237 — the adaptive commands speak plain pt-BR: no slash commands, internal
 * terms, ISO dates, dot money or `Learning_OS: ` prefix in learner text, and
 * every next step offered by a notice is an action line.
 */
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, it } from "node:test";

import { type CopyFinding, REPO_ROOT, scanSource } from "./helpers/copy-voice.ts";

const ADAPTIVE_FILES = [
  "extensions/learning-os/commands/adaptive/budget.ts",
  "extensions/learning-os/commands/adaptive/exam.ts",
  "extensions/learning-os/commands/adaptive/explore.ts",
  "extensions/learning-os/commands/adaptive/investigate.ts",
  "extensions/learning-os/commands/adaptive/map.ts",
  "extensions/learning-os/commands/adaptive/portfolio.ts",
  "extensions/learning-os/commands/adaptive/progress.ts",
  "extensions/learning-os/commands/adaptive/remediate.ts",
  "extensions/learning-os/commands/adaptive/route.ts",
  "extensions/learning-os/commands/adaptive/rubric.ts",
  "extensions/learning-os/commands/adaptive/usage-command.ts",
  "extensions/learning-os/exam-rules-propose.ts",
  "extensions/learning-os/exam-clock.ts",
] as const;

function sourceOf(path: string): string {
  return readFileSync(join(REPO_ROOT, path), "utf8");
}

function findingsOf(path: string): CopyFinding[] {
  return scanSource(path, sourceOf(path));
}

describe("S-237 — adaptive copy voice", () => {
  it("adaptive files have no inline slash command in learner text", () => {
    for (const path of ADAPTIVE_FILES) {
      const commands = findingsOf(path).filter((finding) => finding.kind === "command");
      assert.deepEqual(
        commands.map((finding) => `${path}:${finding.line} ${finding.match}`),
        [],
        `${path} keeps slash commands outside an action line`,
      );
    }
  });

  it("adaptive files have no internal term, ISO date or dot money in learner text", () => {
    for (const path of ADAPTIVE_FILES) {
      const findings = findingsOf(path).filter(
        (finding) =>
          finding.kind === "internal" ||
          finding.kind === "date" ||
          finding.kind === "money" ||
          finding.kind === "prefix",
      );
      assert.deepEqual(
        findings.map((finding) => `${path}:${finding.line} ${finding.kind} ${finding.match}`),
        [],
        `${path} speaks plain pt-BR without internal terms, dates, dot money or the prefix`,
      );
    }
  });

  it("adaptive notices that offer a next step carry it as an action line", () => {
    const exam = sourceOf("extensions/learning-os/commands/adaptive/exam.ts");
    assert.match(exam, /action\("Concordo", "\/exam confirm"\)/u);
    assert.match(exam, /action\("Discordo", "\/exam contest"\)/u);
    assert.match(exam, /action\("Próxima questão", "\/exam next"\)/u);
    assert.match(exam, /action\("Ver concursos", "\/concurso list"\)/u);
    assert.match(exam, /action\("Importar um banco", "\/bank import"\)/u);

    const investigate = sourceOf("extensions/learning-os/commands/adaptive/investigate.ts");
    assert.match(investigate, /action\("Ver a investigação", "\/investigate status"\)/u);
    assert.match(investigate, /action\("Encerrar a investigação", "\/investigate close"\)/u);

    const explore = sourceOf("extensions/learning-os/commands/adaptive/explore.ts");
    assert.match(explore, /action\("Voltar ao tutor guiado", "\/explore stop"\)/u);

    const map = sourceOf("extensions/learning-os/commands/adaptive/map.ts");
    assert.match(map, /action\("Ver as relações", "\/map relations"\)/u);

    const rules = sourceOf("extensions/learning-os/exam-rules-propose.ts");
    assert.match(rules, /action\("Confirmar as regras", `\/concurso rules confirm \$\{profileId\}`\)/u);
  });
});
