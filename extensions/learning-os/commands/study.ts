/** `/study`: bind a catalog target and start the exercise; list targets by discipline. */
import type { ExtensionContext } from "@earendil-works/pi-coding-agent";

import { Harness } from "../../../src/core/controller.ts";
import { blockingGaps } from "../../../src/core/gaps.ts";
import { objectiveMet } from "../../../src/core/policy.ts";
import type { Target } from "../../../src/core/types.ts";
import { categoryCounts, categoryCountsText } from "../../../src/ingestion/reading-items.ts";
import { type CatalogSet, loadCatalogSet } from "../../../src/packs/catalog.ts";
import { READING_CATEGORIES, READING_ID, type ReadingCategory } from "../../../src/packs/reading/index.ts";
import { getPack } from "../../../src/packs/registry.ts";
import { blockedReason, syncGaps } from "../gaps-sync.ts";
import { type LearningOsRuntime, suspendIdleExercise } from "../runtime.ts";
import { COMMANDS } from "./names.ts";

const DEFAULT_PACK_ID = "crystallography.cubic-bragg";

export function register(rt: LearningOsRuntime): void {
  rt.pi.registerCommand(COMMANDS.study, {
    description:
      "Start a catalog target or a chapter: /study [targetId] | /study <fonte> --chapter <n> " +
      "[--pack id] [--retention fluente|consultar|descartar]",
    handler: async (args, ctx) => {
      // S-231: loading an exercise suspends the previous one first if it was idle.
      if ((args ?? "").trim() !== "") suspendIdleExercise(rt, ctx);
      const { targetId, packId, retention, chapterOrd, invalidChapter } = parseStudyArgs(args ?? "");
      try {
        if (invalidChapter) {
          ctx.ui.notify("Learning_OS: informe o capítulo: /study <fonte> --chapter <n>.", "error");
          return;
        }
        if (chapterOrd !== null) {
          if (!targetId) {
            ctx.ui.notify("Learning_OS: informe a fonte: /study <fonte> --chapter <n>.", "error");
            return;
          }
          startChapter(rt, ctx, targetId, chapterOrd, retention);
          return;
        }
        if (!targetId) {
          listTargets(rt, ctx);
          return;
        }

        const catalog = loadCatalogSet(rt.paths.catalogDir);
        const pack = getPack(packId ?? DEFAULT_PACK_ID);
        const chosen = catalog.targets.find(
          (candidate) => candidate.targetId === targetId && (packId === null || candidate.domainId === pack.id),
        );
        if (!chosen) {
          ctx.ui.notify(`Learning_OS: alvo '${targetId}' não existe no catálogo de ${pack.id}.`, "error");
          return;
        }

        // S-72: a confirmed gap in the deps closure refuses the target before
        // anything is created. The target where the gap was found stays free.
        const gaps = syncGaps(rt);
        const blocking = blockingGaps(chosen, catalog, gaps);
        const gap = blocking[0];
        if (gap) {
          ctx.ui.notify(`Learning_OS: alvo bloqueado: ${blockedReason(gap, catalog)} ou use /remediate.`, "error");
          return;
        }

        startTarget(rt, ctx, chosen, retention);
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error);
        ctx.ui.notify(`Learning_OS: ${message}`, "error");
      }
    },
  });
}

/**
 * Starts a catalog target for `/study <targetId>` and `/next` — one routine, so
 * the course command never copies the start behaviour. `--retention` only
 * narrows the slots through the pack's own `defaultSlots` rule.
 */
export function startTarget(
  rt: LearningOsRuntime,
  ctx: ExtensionContext,
  chosen: Target,
  retention: Target["retention"] | null = null,
): void {
  const pack = getPack(chosen.domainId);
  const target: Target =
    retention === null || retention === chosen.retention
      ? chosen
      : { ...chosen, retention, requiredSlots: pack.defaultSlots(retention) };

  const sessionId = `s-${Date.now().toString(36)}`;
  rt.session = { harness: Harness.begin(pack, rt.store, sessionId, target), target };
  rt.refreshUi(ctx);
  rt.pi.sendUserMessage(
    `Novo alvo ${target.targetId} (${target.retention}): ${target.statement}\nPacote: ${pack.label}. Comece pela orientação: qual é a pergunta condutora e qual bloco ler primeiro?`,
  );
}

/**
 * `/study <fonte> --chapter n` — binds the chapter's first unmastered target in
 * category order (reconhecer → aplicar → relacionar) through the same
 * `startTarget` every other start uses. A chapter with no targets points at the
 * generator; a finished chapter points at the next one.
 */
function startChapter(
  rt: LearningOsRuntime,
  ctx: ExtensionContext,
  sourceId: string,
  chapterOrd: number,
  retention: Target["retention"] | null,
): void {
  const source = rt.evidence.getSource(sourceId);
  if (source === null) {
    ctx.ui.notify(`Learning_OS: fonte '${sourceId}' não encontrada no acervo.`, "error");
    return;
  }

  const chapters = rt.evidence.chapters(sourceId);
  if (chapters.length === 0) {
    ctx.ui.notify(
      `Learning_OS: a fonte '${sourceId}' ainda não tem capítulos. ` +
        `Defina a lista com /library chapters ${sourceId} --auto (ou --set) e repita o comando.`,
      "error",
    );
    return;
  }

  const chapter = chapters.find((candidate) => candidate.ord === chapterOrd);
  if (chapter === undefined) {
    ctx.ui.notify(
      `Learning_OS: o capítulo ${chapterOrd} não existe em '${sourceId}'; ` +
        `capítulos: ${chapters.map((candidate) => candidate.ord).join(", ")}. ` +
        `Use /library chapters ${sourceId} para ver a lista.`,
      "error",
    );
    return;
  }

  const targets = chapterCatalogTargets(loadCatalogSet(rt.paths.catalogDir), sourceId, chapter.ord);
  if (targets.length === 0) {
    // S-183 — a category is a target only with two items; say which are short.
    const counts = categoryCounts(rt.evidence.readingItems({ sourceId, chapterOrd: chapter.ord, status: "active" }));
    const state = categoryCountsText(counts);
    const short = counts.some((entry) => entry.count < entry.threshold);
    ctx.ui.notify(
      `Learning_OS: o capítulo ${chapter.ord} de '${sourceId}' ainda não tem alvos.\n` +
        (short
          ? `${state}: faltam itens para virar alvo; rode de novo para completar.\n`
          : `${state}: itens suficientes; rode de novo para gravar os alvos.\n`) +
        `Gere os itens com /library items ${sourceId} --chapter ${chapter.ord}.`,
      "error",
    );
    return;
  }

  const filled = rt.store.filledSlotsByTarget();
  const chosen = targets.find(
    (target) =>
      !objectiveMet(
        target,
        (filled.get(target.targetId) ?? []).map((slot) => ({ slot })),
      ),
  );

  if (chosen === undefined) {
    const next = chapters.find((candidate) => candidate.ord > chapter.ord);
    ctx.ui.notify(
      `Learning_OS: capítulo ${chapter.ord} concluído — todos os alvos foram cumpridos.\n` +
        (next === undefined
          ? `Este é o último capítulo de '${sourceId}'.`
          : `Próximo: /study ${sourceId} --chapter ${next.ord} (${next.title}).`),
      "info",
    );
    return;
  }

  startTarget(rt, ctx, chosen, retention);
}

/** The chapter's S-139 targets, in category order; other packs are left alone. */
function chapterCatalogTargets(catalog: CatalogSet, sourceId: string, chapterOrd: number): Target[] {
  const order = new Map<ReadingCategory, number>(READING_CATEGORIES.map((category, index) => [category, index]));

  return catalog.targets
    .filter((target) => {
      if (target.domainId !== READING_ID) return false;
      const parameters = target.publicParameters;
      return parameters["sourceId"] === sourceId && parameters["chapterOrd"] === chapterOrd;
    })
    .sort((left, right) => categoryRank(left, order) - categoryRank(right, order));
}

function categoryRank(target: Target, order: ReadonlyMap<ReadingCategory, number>): number {
  const category = target.publicParameters["category"];
  return typeof category === "string" && order.has(category as ReadingCategory)
    ? (order.get(category as ReadingCategory) ?? READING_CATEGORIES.length)
    : READING_CATEGORIES.length;
}

/** Lists every catalog target grouped by discipline, marking a met objective. */
function listTargets(rt: LearningOsRuntime, ctx: ExtensionContext): void {
  const { targets } = loadCatalogSet(rt.paths.catalogDir);
  const filled = rt.store.filledSlotsByTarget();

  const byDiscipline = new Map<string, Target[]>();
  for (const target of targets) {
    const discipline = target.discipline ?? "Sem disciplina";
    const group = byDiscipline.get(discipline) ?? [];
    group.push(target);
    byDiscipline.set(discipline, group);
  }

  const rows = [...byDiscipline.entries()].flatMap(([discipline, group]) =>
    group.map((target) => {
      const slots = filled.get(target.targetId) ?? [];
      const met = objectiveMet(
        target,
        slots.map((slot) => ({ slot })),
      );
      return `${discipline} → ${target.targetId} · ${target.statement}${met ? " · ✓" : ""}`;
    }),
  );

  ctx.ui.notify(`Learning_OS: alvos por disciplina (✓ = objetivo cumprido)\n${rows.join("\n")}`, "info");
}

function parseStudyArgs(args: string): {
  targetId: string;
  packId: string | null;
  retention: Target["retention"] | null;
  chapterOrd: number | null;
  invalidChapter: boolean;
} {
  let packId: string | null = null;
  let retention: Target["retention"] | null = null;
  let chapterOrd: number | null = null;
  let invalidChapter = false;
  const words: string[] = [];
  const tokens = args.trim().split(/\s+/);
  for (let i = 0; i < tokens.length; i++) {
    const t = tokens[i] ?? "";
    if (t === "--pack" && tokens[i + 1]) packId = tokens[++i] ?? packId;
    else if (t === "--retention" && tokens[i + 1]) {
      const r = tokens[++i];
      if (r === "fluente" || r === "consultar" || r === "descartar") retention = r;
    } else if (t === "--chapter") {
      const raw = tokens[++i];
      const parsed = raw === undefined ? Number.NaN : Number(raw);
      if (!Number.isInteger(parsed) || parsed < 1) invalidChapter = true;
      else chapterOrd = parsed;
    } else if (t) words.push(t);
  }
  return { targetId: words.join(" "), packId, retention, chapterOrd, invalidChapter };
}
